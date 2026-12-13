export type Complexity = 'simple' | 'medium' | 'complex'
export type TaskType = 'chat' | 'code' | 'analysis' | 'translation' | 'media' | 'automation'

export interface PlanStep {
  title: string
  recommendedRole: 'executor' | 'reviewer' | 'local'
  needsTools: boolean
}

export interface OrchestrationPlan {
  complexity: Complexity
  taskType: TaskType
  summary: string
  needsTools: boolean
  needsWebSearch: boolean
  allowWeaker?: boolean
  reasoning: string
  modelTier: 'TIER_1_FREE' | 'TIER_2_CHEAP' | 'TIER_3_EXPENSIVE'
  steps: PlanStep[]
  suggestedSkill?: string
  suggestedExecutor?: string
  orchestratorModel?: string
  orchestratorError?: string
  reviewRequired?: boolean
}
