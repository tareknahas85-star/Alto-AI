import { ipcMain } from 'electron'
import { getMasterMemory, clearGeneral, updateProjectMemory } from '../../core/master-memory'
import { clearModelBlock } from '../../core/model-health'
import { orchestratorCandidates, orchestratorTargetFor, probeOrchestrator } from '../../core/orchestrator'
import { getPrefs, setPrefs } from '../../core/prefs'

export function registerOrchestratorHandlers(): void {
  ipcMain.handle('orchestrator:get', () => {
    const p = getPrefs()
    return { model: p.orchestratorModel, planning: p.orchestratorPlanning, recommended: '' }
  })

  ipcMain.handle('orchestrator:candidates', () => orchestratorCandidates())

  ipcMain.handle('orchestrator:set', (_e, v: unknown) => {
    if (typeof v === 'string') {
      const next = setPrefs({ orchestratorModel: v })
      return { model: next.orchestratorModel, planning: next.orchestratorPlanning }
    }
    const o = (v ?? {}) as { model?: unknown; planning?: unknown }
    const next = setPrefs({
      ...(typeof o.model === 'string' ? { orchestratorModel: o.model } : {}),
      ...(typeof o.planning === 'boolean' ? { orchestratorPlanning: o.planning } : {})
    })
    return { model: next.orchestratorModel, planning: next.orchestratorPlanning }
  })

  ipcMain.handle('orchestrator:probe', async (_e, candidateId?: unknown) => {
    const id = typeof candidateId === 'string' ? candidateId : getPrefs().orchestratorModel
    if (id) {
      clearModelBlock(id)
      const t = orchestratorTargetFor(id)
      if (t?.kind === 'api') clearModelBlock(t.modelId)
    }
    return probeOrchestrator(typeof candidateId === 'string' ? candidateId : undefined)
  })

  // Master memory (cross-project durable knowledge; filename preserved for backwards compatibility)
  ipcMain.handle('mm:get', () => getMasterMemory())
  ipcMain.handle('mm:update', (_e, id: unknown, patch: unknown) =>
    typeof id === 'string' && patch && typeof patch === 'object' ? updateProjectMemory(id, patch as never) : false
  )
  ipcMain.handle('mm:clearGeneral', () => {
    clearGeneral()
    return true
  })
}
