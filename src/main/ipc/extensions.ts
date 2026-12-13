import { ipcMain } from 'electron'
import { browserToolsInfo } from '../../computer/browser-agent'
import { clearAlwaysAllow, computerState, resetComputerSession, setAutoApprove, setComputerEnabled, setFullAccess } from '../../computer/control'
import { devToolsInfo } from '../../computer/devtools'
import { eyesToolsInfo } from '../../computer/eyes'
import { accountLogin, accountsStatus, getFullAutonomy, setFullAutonomy, type AcctKind } from '../../core/cli-agent'
import { claudeCliStatus, claudePersonalLogin, getClaudeAcctCfg, setClaudeAcctCfg } from '../../core/cli-models'
import { DEFAULT_ALLOWED, classifyApp } from '../../core/hands-guard'
import { readJson, writeJson } from '../../core/json-store'
import { freeUsage } from '../../core/model-health'
import { APPROVED_LOCAL_ORCHESTRATORS } from '../../core/orchestrator'
import { readState, toggleIn } from '../../core/state'
import { addCustomTool, listCustomTools, removeCustomTool } from '../../core/workspace'
import { addMCPServer, listMCPServers, loadMCPConfig, removeMCPServer, testMCPServer, toggleMCPServer } from '../../mcp/client'
import { importServers, parseAny, scanSources } from '../../mcp/import'
import { importPlugins, scanPlugins } from '../../mcp/plugins'
import { lintSkill } from '../../skills/lint'
import { createSkill, deleteSkill, isValidSkillName, listSkillDetails, loadSkill } from '../../skills/loader'
import { AVAILABLE_TOOLS } from '../../tools/file-tools'

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const skillView = (s: NonNullable<Awaited<ReturnType<typeof loadSkill>>>): { name: string; description: string; content: string; enabled: boolean } => ({
  name: s.name,
  description: s.description,
  content: s.content,
  enabled: s.enabled
})

export function registerExtensionsHandlers(): void {
  ipcMain.handle('computer:get', () => computerState())
  ipcMain.handle('computer:set', (_e, on: unknown) => {
    setComputerEnabled(on === true)
    return computerState()
  })
  ipcMain.handle('computer:apps:get', () => ({ defaults: DEFAULT_ALLOWED, extra: readJson<{ apps?: string[] }>('hands-allowed.json', {}).apps ?? [] }))
  ipcMain.handle('computer:apps:set', (_e, list: unknown) => {
    const apps = Array.isArray(list)
      ? [...new Set(list.map((x) => String(x).trim().toLowerCase().replace(/\.exe$/, '')).filter((x) => /^[a-z0-9._+\- ]{1,60}$/.test(x) && classifyApp(x) !== 'blocked'))].slice(0, 100)
      : []
    writeJson('hands-allowed.json', { apps })
    return { defaults: DEFAULT_ALLOWED, extra: apps }
  })
  ipcMain.handle('computer:setFull', (_e, on: unknown) => {
    setFullAccess(on === true)
    return computerState()
  })
  ipcMain.handle('computer:reset', () => {
    resetComputerSession()
    return computerState()
  })
  ipcMain.handle('computer:clearAlways', () => {
    clearAlwaysAllow()
    return computerState()
  })
  ipcMain.handle('computer:setAuto', (_e, on: unknown) => {
    setAutoApprove(on === true)
    return computerState()
  })

  ipcMain.handle('skills:list', async () => (await listSkillDetails()).map(skillView))
  ipcMain.handle('skills:get', async (_e, name: unknown) => {
    const s = isValidSkillName(name) ? await loadSkill(name) : null
    return s ? skillView(s) : null
  })
  ipcMain.handle('skills:create', async (_e, name: unknown, content: unknown) => {
    try {
      return { ok: true, skill: skillView(await createSkill(String(name ?? '').trim(), String(content ?? ''))) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('skills:lint', (_e, content: unknown) => (typeof content === 'string' ? lintSkill(content.slice(0, 200000)) : []))
  ipcMain.handle('skills:delete', async (_e, name: unknown) => isValidSkillName(name) && deleteSkill(name))
  ipcMain.handle('skills:toggle', (_e, name: unknown) => (isValidSkillName(name) ? toggleIn('disabledSkills', name) : null))

  ipcMain.handle('mcp:list', () => listMCPServers())
  ipcMain.handle('mcp:get', async (_e, name: unknown) => (await listMCPServers()).find((s) => s.name === name) ?? null)
  ipcMain.handle('mcp:add', async (_e, server: unknown) => {
    try {
      return { ok: true, server: await addMCPServer(server as never) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('mcp:remove', (_e, name: unknown) => typeof name === 'string' && removeMCPServer(name))
  ipcMain.handle('mcp:toggle', (_e, name: unknown) => (typeof name === 'string' ? toggleMCPServer(name) : null))
  ipcMain.handle('mcp:test', async (_e, name: unknown) => {
    const s = (await loadMCPConfig()).servers.find((x) => x.name === name)
    return s ? testMCPServer(s) : { ok: false, message: 'السيرفر مو موجود' }
  })
  ipcMain.handle('mcp:scan', () => scanSources())
  ipcMain.handle('plugins:scan', () => scanPlugins().map((p) => ({ id: p.id, name: p.name, origin: p.origin, version: p.version, skills: p.skills, mcp: p.mcp.map((m) => m.name), remoteMcp: p.remoteMcp })))
  ipcMain.handle('plugins:import', (_e, ids: unknown) => importPlugins(Array.isArray(ids) ? ids.map(String) : []))
  ipcMain.handle('mcp:parse', (_e, text: unknown) => parseAny(String(text ?? '')))
  ipcMain.handle('mcp:import', (_e, servers: unknown) => importServers(Array.isArray(servers) ? (servers as never[]) : []))

  ipcMain.handle('tools:list', () => {
    const disabled = readState().disabledTools
    return [
      ...AVAILABLE_TOOLS.map((t) => ({ ...t, custom: false, enabled: !disabled.includes(t.name) })),
      ...[...devToolsInfo(), ...eyesToolsInfo(), ...browserToolsInfo()].map((t) => ({ ...t, custom: false, enabled: !disabled.includes(t.name) })),
      ...listCustomTools().map((t) => ({ ...t, custom: true, enabled: !disabled.includes(t.name) }))
    ]
  })
  ipcMain.handle('tools:toggle', (_e, name: unknown) =>
    typeof name === 'string' &&
    (AVAILABLE_TOOLS.some((t) => t.name === name) || [...devToolsInfo(), ...eyesToolsInfo(), ...browserToolsInfo()].some((t) => t.name === name) || listCustomTools().some((t) => t.name === name))
      ? toggleIn('disabledTools', name)
      : null
  )
  ipcMain.handle('tools:add', (_e, tool: unknown) => {
    try {
      return { ok: true, tool: addCustomTool(tool as never, [...AVAILABLE_TOOLS.map((t) => t.name), ...devToolsInfo().map((t) => t.name), ...eyesToolsInfo().map((t) => t.name), ...browserToolsInfo().map((t) => t.name)]) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('tools:remove', (_e, name: unknown) => typeof name === 'string' && removeCustomTool(name))

  ipcMain.handle('accounts:status', () => accountsStatus())
  ipcMain.handle('accounts:login', (_e, k: unknown) => accountLogin(k === 'gemini' || k === 'codex' || k === 'claude' ? (k as AcctKind) : 'gemini'))
  ipcMain.handle('agentMode:get', () => getFullAutonomy())
  ipcMain.handle('agentMode:set', (_e, v: unknown) => setFullAutonomy(v === true))
  ipcMain.handle('claudeAcct:get', async () => ({ cfg: getClaudeAcctCfg(), work: await claudeCliStatus('work'), personal: await claudeCliStatus('personal') }))
  ipcMain.handle('claudeAcct:set', (_e, p: unknown) => {
    const o = (p ?? {}) as { active?: string; auto?: boolean }
    return setClaudeAcctCfg({ ...(o.active === 'work' || o.active === 'personal' ? { active: o.active } : {}), ...(typeof o.auto === 'boolean' ? { auto: o.auto } : {}) })
  })
  ipcMain.handle('claudeAcct:login', () => claudePersonalLogin())

  ipcMain.handle('status:get', async () => {
    let ollama = false
    let localOrchestrator = false
    try {
      const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) })
      const j = (await r.json()) as { models?: { name: string }[] }
      ollama = true
      localOrchestrator = !!j.models?.some((m) => APPROVED_LOCAL_ORCHESTRATORS.some((p) => m.name === p || m.name.startsWith(p.split(':')[0] + ':')))
    } catch {
      /* ollama not running */
    }
    const servers = await listMCPServers()
    return {
      key: !!process.env.OPENROUTER_API_KEY,
      ollama,
      localOrchestrator,
      mcpOn: servers.filter((s) => s.enabled !== false).length,
      mcpTotal: servers.length,
      free: freeUsage()
    }
  })
}
