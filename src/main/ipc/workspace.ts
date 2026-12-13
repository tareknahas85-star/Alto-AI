import { BrowserWindow, dialog, ipcMain } from 'electron'
import fsp from 'fs/promises'
import { getCostPolicy, setCostPolicy } from '../../core/cost-policy'
import { deleteMemoryEntry, importMemory, listMemory, memoryPrompt, saveMemoryEntry, toggleMemoryEntry } from '../../core/memory'
import { listDirShallow } from '../../core/project-files'
import { addSchedule, listSchedules, removeSchedule, runScheduleNow, runningSchedules, updateSchedule } from '../../core/scheduler'
import {
  addProject,
  deleteConversation,
  getConversation,
  listConversations,
  listProjects,
  removeProject,
  renameConversation,
  saveConversation,
  setActiveProject,
  setConversationProject,
  setProjectConfidential,
  togglePinConversation
} from '../../core/workspace'

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function registerWorkspaceHandlers(): void {
  ipcMain.handle('memory:list', () => listMemory())
  ipcMain.handle('memory:save', (_e, e: unknown) => {
    try {
      return { ok: true, entry: saveMemoryEntry((e ?? {}) as never) }
    } catch (err) {
      return { ok: false, error: msg(err) }
    }
  })
  ipcMain.handle('memory:delete', (_e, id: unknown) => typeof id === 'string' && deleteMemoryEntry(id))
  ipcMain.handle('memory:toggle', (_e, id: unknown) => (typeof id === 'string' ? toggleMemoryEntry(id) : null))
  ipcMain.handle('memory:import', (_e, entries: unknown, source: unknown) =>
    Array.isArray(entries) ? importMemory(entries as never, typeof source === 'string' ? source : 'import') : 0
  )
  ipcMain.handle('memory:preview', () => memoryPrompt() ?? { text: '', count: 0, truncated: false })

  ipcMain.handle('conv:list', () => listConversations())
  ipcMain.handle('conv:get', (_e, id: unknown) => (typeof id === 'string' ? getConversation(id) : null))
  ipcMain.handle('conv:save', (_e, conv: unknown) => saveConversation((conv ?? {}) as never))
  ipcMain.handle('conv:delete', (_e, id: unknown) => typeof id === 'string' && deleteConversation(id))
  ipcMain.handle('conv:setProject', (_e, id: unknown, pid: unknown) =>
    typeof id === 'string' && (pid === null || typeof pid === 'string') ? setConversationProject(id, pid) : false
  )
  ipcMain.handle('conv:pin', (_e, id: unknown) => (typeof id === 'string' ? togglePinConversation(id) : null))
  ipcMain.handle('conv:rename', (_e, id: unknown, t: unknown) => typeof id === 'string' && typeof t === 'string' && renameConversation(id, t))
  ipcMain.handle('conv:search', (_e, q: unknown) => {
    const needle = typeof q === 'string' ? q.trim().toLowerCase() : ''
    if (!needle) return []
    const out: { id: string; snippet: string }[] = []
    for (const s of listConversations()) {
      const c = getConversation(s.id)
      if (!c) continue
      if (c.title.toLowerCase().includes(needle)) {
        out.push({ id: s.id, snippet: c.title })
        continue
      }
      const hit = c.messages.find((m) => m.content.toLowerCase().includes(needle))
      if (hit) {
        const i = hit.content.toLowerCase().indexOf(needle)
        out.push({ id: s.id, snippet: hit.content.slice(Math.max(0, i - 30), i + 60).replace(/\s+/g, ' ') })
      }
    }
    return out
  })
  ipcMain.handle('conv:export', async (event, id: unknown) => {
    const c = typeof id === 'string' ? getConversation(id) : null
    if (!c) return { ok: false, error: 'المحادثة مو موجودة' }
    const win = BrowserWindow.fromWebContents(event.sender)
    const safe = c.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'conversation'
    const opts = { defaultPath: safe + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }] }
    const r = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
    if (r.canceled || !r.filePath) return { ok: false, error: 'cancelled' }
    const body = c.messages.map((m) => (m.role === 'user' ? '## 🧑 أنت\n\n' : '## 🤖 المساعد\n\n') + m.content).join('\n\n---\n\n')
    await fsp.writeFile(r.filePath, `# ${c.title}\n\n${body}\n`, 'utf-8')
    return { ok: true, path: r.filePath }
  })

  ipcMain.handle('projects:list', () => listProjects())
  ipcMain.handle('projects:files', (_e, id: unknown) => {
    const p = typeof id === 'string' ? listProjects().projects.find((x) => x.id === id) : undefined
    return p ? { ok: true, items: listDirShallow(p.path) } : { ok: false, items: [] }
  })
  ipcMain.handle('projects:add', (_e, dir: unknown) => {
    try {
      return { ok: true, project: addProject(String(dir ?? '')) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('projects:pick', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const r = await (win ? dialog.showOpenDialog(win, { properties: ['openDirectory'] }) : dialog.showOpenDialog({ properties: ['openDirectory'] }))
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelled' }
    try {
      return { ok: true, project: addProject(r.filePaths[0]) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('projects:setConfidential', (_e, id: unknown, on: unknown) => typeof id === 'string' && setProjectConfidential(id, !!on))
  ipcMain.handle('projects:remove', (_e, id: unknown) => typeof id === 'string' && removeProject(id))
  ipcMain.handle('projects:setActive', (_e, id: unknown) => (id === null || typeof id === 'string' ? setActiveProject(id) : false))
  ipcMain.handle('projects:getCostPolicy', (_e, dir: unknown) => (typeof dir === 'string' && dir ? getCostPolicy(dir) : 'ask'))
  ipcMain.handle('projects:setCostPolicy', (_e, dir: unknown, policy: unknown) => {
    if (typeof dir !== 'string' || !dir) return 'ask'
    return setCostPolicy(policy === 'free-only' ? 'free-only' : 'ask', dir)
  })

  ipcMain.handle('schedules:list', () => ({ tasks: listSchedules(), running: runningSchedules() }))
  ipcMain.handle('schedules:add', (_e, t: unknown) => {
    try {
      return { ok: true, task: addSchedule((t ?? {}) as never) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('schedules:update', (_e, id: unknown, p: unknown) => {
    try {
      return typeof id === 'string' ? { ok: !!updateSchedule(id, (p ?? {}) as never) } : { ok: false }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('schedules:remove', (_e, id: unknown) => typeof id === 'string' && removeSchedule(id))
  ipcMain.handle('schedules:run', (_e, id: unknown) => {
    if (typeof id === 'string') void runScheduleNow(id)
    return typeof id === 'string'
  })
}
