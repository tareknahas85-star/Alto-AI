import { registerExtensionsHandlers } from './ipc/extensions'
import { registerModelsHandlers } from './ipc/models'
import { registerOrchestratorHandlers } from './ipc/orchestrator'
import { registerWorkspaceHandlers } from './ipc/workspace'

export function registerManagementHandlers(): void {
  registerOrchestratorHandlers()
  registerModelsHandlers()
  registerWorkspaceHandlers()
  registerExtensionsHandlers()
}
