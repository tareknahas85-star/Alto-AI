import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { apinexRefreshNow } from '../../core/apinex'
import { ensureCatalogFresh, fetchOpenRouterModels, listCatalog, moveCatalogModel, resetCatalogEnabled, setCatalogEnabled, testOpenRouterKey } from '../../core/catalog'
import { getClaudeUsage, setClaudeCap } from '../../core/claude-usage'
import {
  addCustomModel,
  detectLocalModels,
  fetchRemoteModels,
  importRemoteModels,
  listAllCustomModelViews,
  listCustomModelViews,
  listDirectModelsForProvider,
  removeCustomModel,
  setCustomModelKey,
  setCustomModelPosition,
  setCustomModelPrice,
  testCustomModel,
  toggleCustomModel
} from '../../core/custom-models'
import { getEffort, setEffort } from '../../core/effort'
import { freeFirst, setFreeFirst } from '../../core/free-provider'
import { googleImportClientFile, googleLogin, googleLogout, googleSaveClient, googleStatus } from '../../core/google-gemini'
import { googleGenerateOnce, googleListModels } from '../../core/google-native'
import { HOST_DEFAULTS, hostOf, hostsInfo, setHost, type HostId } from '../../core/hosts'
import { localChatModel, setLocalChatModel } from '../../core/local-chat'
import { OLLAMA_DOWNLOAD_URL, SUGGESTED_OLLAMA_MODELS, deleteModel, ensureOllama, listOllamaModels, ollamaState, pullModel } from '../../core/ollama'
import { getRoles, setRoles } from '../../core/roles'
import { freeOnly, setFreeOnly } from '../../core/spend'
import { getEngineSeries } from '../../core/usage-log'
import { getApiKey } from '../../store/secure-store'

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function registerModelsHandlers(): void {
  ipcMain.handle('spend:get', () => freeOnly())
  ipcMain.handle('spend:set', (_e, on: unknown) => setFreeOnly(on !== false))
  ipcMain.handle('freeFirst:get', () => freeFirst())
  ipcMain.handle('freeFirst:set', (_e, v: unknown) => setFreeFirst(v === 'apinex' ? 'apinex' : 'openrouter'))
  ipcMain.handle('apinex:refresh', () => apinexRefreshNow())

  ipcMain.handle('models:list', () => listAllCustomModelViews())
  ipcMain.handle('models:direct', () => [...listDirectModelsForProvider('openai'), ...listDirectModelsForProvider('anthropic')])
  ipcMain.handle('models:detectLocal', () => detectLocalModels())
  ipcMain.handle('models:fetchRemote', (_e, id: unknown, all: unknown) =>
    typeof id === 'string' ? fetchRemoteModels(id, all === true) : { ok: false, error: 'bad id' }
  )
  ipcMain.handle('models:importRemote', (_e, id: unknown, ids: unknown) =>
    typeof id === 'string' && Array.isArray(ids)
      ? importRemoteModels(id, ids.filter((x): x is string | { id: string; free: boolean } => typeof x === 'string' || (!!x && typeof (x as { id?: unknown }).id === 'string')))
      : 0
  )
  ipcMain.handle('models:setPosition', (_e, id: unknown, last: unknown) =>
    typeof id === 'string' && typeof last === 'boolean' ? setCustomModelPosition(id, last) : false
  )
  ipcMain.handle('models:setKey', (_e, id: unknown, key: unknown) =>
    typeof id === 'string' && typeof key === 'string' ? setCustomModelKey(id, key) : false
  )
  ipcMain.handle('models:add', (_e, m: unknown) => {
    try {
      return { ok: true, model: addCustomModel((m ?? {}) as never) }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('models:remove', (_e, id: unknown) => typeof id === 'string' && removeCustomModel(id))
  ipcMain.handle('models:setPrice', (_e, id: unknown, pin: unknown, pout: unknown) => (typeof id === 'string' ? setCustomModelPrice(id, pin, pout) : false))
  ipcMain.handle('models:toggle', (_e, id: unknown) => (typeof id === 'string' ? toggleCustomModel(id) : null))
  ipcMain.handle('models:test', (_e, id: unknown) => (typeof id === 'string' ? testCustomModel(id) : { ok: false, message: 'id مو صالح' }))

  ipcMain.handle('ollama:status', async () => ({
    state: await ollamaState(),
    models: await listOllamaModels(),
    suggested: SUGGESTED_OLLAMA_MODELS,
    downloadUrl: OLLAMA_DOWNLOAD_URL,
    chatModel: localChatModel()
  }))
  ipcMain.handle('ollama:setChatModel', (_e, v: unknown) => setLocalChatModel(v))
  ipcMain.handle('ollama:start', () => ensureOllama())
  ipcMain.handle('ollama:openDownload', () => shell.openExternal(OLLAMA_DOWNLOAD_URL))
  ipcMain.handle('ollama:pull', async (e, name: unknown) => {
    if (typeof name !== 'string' || !name.trim()) return { ok: false, error: 'اسم الموديل فاضي' }
    const model = name.trim()
    try {
      await pullModel(model, (p) => e.sender.send('ollama:progress', { model, ...p }))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: msg(err) }
    }
  })
  ipcMain.handle('ollama:delete', async (_e, name: unknown) => {
    if (typeof name !== 'string' || !name.trim()) return { ok: false, error: 'اسم الموديل فاضي' }
    try {
      await deleteModel(name.trim())
      return { ok: true }
    } catch (err) {
      return { ok: false, error: msg(err) }
    }
  })

  ipcMain.handle('catalog:list', () => {
    ensureCatalogFresh()
    return listCatalog()
  })
  ipcMain.handle('catalog:reset', () => resetCatalogEnabled())
  ipcMain.handle('catalog:move', (_e, id: unknown, dir: unknown) => (typeof id === 'string' && (dir === 'up' || dir === 'down') ? moveCatalogModel(id, dir) : false))
  ipcMain.handle('catalog:test', () => testOpenRouterKey())
  ipcMain.handle('catalog:fetch', () => fetchOpenRouterModels())
  ipcMain.handle('catalog:setEnabled', (_e, ids: unknown, on: unknown) =>
    Array.isArray(ids) && typeof on === 'boolean' ? setCatalogEnabled(ids.filter((x): x is string => typeof x === 'string'), on) : 0
  )

  ipcMain.handle('hosts:get', () => hostsInfo())
  ipcMain.handle('hosts:set', (_e, id: unknown, url: unknown) =>
    typeof id === 'string' && id in HOST_DEFAULTS && typeof url === 'string' ? setHost(id as HostId, url) : { ok: false, error: 'bad input', value: '' }
  )

  ipcMain.handle('gemini:list', async () => {
    const key = getApiKey('GEMINI_API_KEY')
    if (!key) return { ok: false, error: 'ما في مفتاح Gemini محفوظ', models: [] }
    try {
      const r = await fetch(hostOf('gemini') + '/models', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(20000) })
      if (!r.ok) return { ok: false, error: r.status === 400 || r.status === 401 || r.status === 403 ? 'المفتاح مرفوض (' + r.status + ')' : 'خطأ ' + r.status, models: [] }
      const j = (await r.json()) as { data?: { id?: string }[] }
      const have = new Set(listCustomModelViews().filter((m) => /generativelanguage|googleapis/i.test(m.baseURL ?? '')).map((m) => m.model))
      const models = (j.data ?? [])
        .map((m) => String(m.id ?? '').replace(/^models\//, ''))
        .filter((id) => /^gemini/i.test(id) && !/embed|aqa|imagen|tts|veo|live|image|audio|robotics|computer-use/i.test(id))
        .sort()
        .map((id) => ({ id, added: have.has(id) }))
      return { ok: true, models }
    } catch (e) {
      return { ok: false, error: msg(e), models: [] }
    }
  })
  ipcMain.handle('gemini:import', (_e, ids: unknown) => {
    const key = getApiKey('GEMINI_API_KEY')
    if (!Array.isArray(ids)) return 0
    const have = new Set(listCustomModelViews().filter((m) => /generativelanguage|googleapis/i.test(m.baseURL ?? '')).map((m) => m.model))
    let n = 0
    for (const id of ids.filter((x): x is string => typeof x === 'string')) {
      if (have.has(id)) continue
      addCustomModel({ name: id, model: id, baseURL: hostOf('gemini'), apiKey: key, tier: /pro/i.test(id) ? 'TIER_3_EXPENSIVE' : 'TIER_2_CHEAP' })
      n++
    }
    return n
  })

  const importGoogleModels = async (): Promise<number> => {
    const have = new Set(listCustomModelViews().filter((m) => m.auth === 'google').map((m) => m.model))
    let n = 0
    for (const id of await googleListModels()) {
      if (have.has(id)) continue
      addCustomModel({ name: id + ' · حساب شخصي', model: id, baseURL: hostOf('gemini'), auth: 'google', tier: /pro/i.test(id) ? 'TIER_3_EXPENSIVE' : 'TIER_2_CHEAP' })
      n++
    }
    return n
  }
  ipcMain.handle('gauth:status', () => googleStatus())
  ipcMain.handle('gauth:saveClient', (_e, id: unknown, secret: unknown) => {
    try {
      googleSaveClient(String(id ?? ''), String(secret ?? ''))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('gauth:importFile', async () => {
    const opts = { title: 'اختار ملف client_secret.json', properties: ['openFile' as const], filters: [{ name: 'JSON', extensions: ['json'] }] }
    const w = BrowserWindow.getFocusedWindow()
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'انلغى' }
    try {
      await googleImportClientFile(r.filePaths[0])
      return { ok: true }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('gauth:login', async (_e, wide: unknown) => {
    try {
      await googleLogin(wide === true)
      let added = 0
      try {
        added = await importGoogleModels()
      } catch {
        /* manual pull still available */
      }
      return { ok: true, added }
    } catch (e) {
      return { ok: false, error: msg(e) }
    }
  })
  ipcMain.handle('gauth:logout', () => {
    googleLogout()
    return { ok: true }
  })
  ipcMain.handle('gauth:test', async () => {
    const steps: string[] = []
    try {
      const ids = await googleListModels()
      steps.push('القائمة: ' + ids.length + ' موديل')
      const ver = (x: string): number => Number(/gemini-(\d+(?:\.\d+)?)/i.exec(x)?.[1] ?? 0)
      const cands = ids.filter((x) => /flash/i.test(x) && !/lite|preview|exp|image|tts/i.test(x)).sort((x, y) => ver(y) - ver(x)).slice(0, 4)
      if (!cands.length) return { ok: false, message: 'ما في موديلات دردشة بالقائمة', steps }
      let pick = ''
      let txt = ''
      let lastErr = ''
      for (const c of cands) {
        try {
          txt = await googleGenerateOnce(c, 'قول: تمام')
          pick = c
          break
        } catch (e) {
          lastErr = c + ': ' + msg(e)
          steps.push('جرّبت ' + c + ' وما اشتغل')
        }
      }
      if (!pick) return { ok: false, message: 'رد الموديل: ' + lastErr, steps }
      steps.push('رد ' + pick + ': ' + txt.slice(0, 60))
      try {
        const n = await importGoogleModels()
        if (n) steps.push('انضافوا ' + n + ' موديل لقائمة الموديلات')
      } catch {
        /* ignore */
      }
      return { ok: true, message: 'اشتغل. ' + steps.join(' · '), steps }
    } catch (e) {
      return { ok: false, message: 'قائمة الموديلات: ' + msg(e), steps }
    }
  })
  ipcMain.handle('gauth:list', async () => {
    try {
      const have = new Set(listCustomModelViews().filter((m) => m.auth === 'google').map((m) => m.model))
      return { ok: true, models: (await googleListModels()).map((id) => ({ id, added: have.has(id) })) }
    } catch (e) {
      return { ok: false, error: msg(e), models: [] }
    }
  })
  ipcMain.handle('gauth:import', (_e, ids: unknown) => {
    if (!Array.isArray(ids)) return 0
    const have = new Set(listCustomModelViews().filter((m) => m.auth === 'google').map((m) => m.model))
    let n = 0
    for (const id of ids.filter((x): x is string => typeof x === 'string')) {
      if (have.has(id)) continue
      addCustomModel({ name: id + ' · حساب شخصي', model: id, baseURL: hostOf('gemini'), auth: 'google', tier: /pro/i.test(id) ? 'TIER_3_EXPENSIVE' : 'TIER_2_CHEAP' })
      n++
    }
    return n
  })

  ipcMain.handle('effort:get', () => getEffort())
  ipcMain.handle('effort:set', (_e, v: unknown) => setEffort(v))
  ipcMain.handle('roles:get', () => getRoles())
  ipcMain.handle('roles:set', (_e, v: unknown) => setRoles((v ?? {}) as Partial<ReturnType<typeof getRoles>>))
  ipcMain.handle('usage:series', () => getEngineSeries(14))
  ipcMain.handle('claudeUsage:get', () => getClaudeUsage())
  ipcMain.handle('claudeUsage:cap', (_e, v: unknown) => setClaudeCap((v ?? {}) as { capRuns?: number; capMinutes?: number }))
}
