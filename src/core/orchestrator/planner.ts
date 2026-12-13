import OpenAI from 'openai'
import { getApiKey } from '../../store/secure-store'
import { skillCatalog } from '../../skills/loader'
import { runClaudeCli } from '../cli-models'
import { ORCHESTRATOR_MODELS } from '../config'
import { CUSTOM_PREFIX, listCustomModels } from '../custom-models'
import { isLocalBaseURL } from '../local-guard'
import { googleLoggedIn } from '../google-gemini'
import { googleNativeFetch } from '../google-native'
import { needsFreshInfo } from '../guidance'
import { hostOf } from '../hosts'
import { listOllamaModels, OLLAMA_BASE, ollamaState } from '../ollama'
import { getPrefs } from '../prefs'
import { isTrivialChat } from '../trivial'
import { APPROVED_LOCAL_ORCHESTRATORS, orchestratorTargetFor } from './clients'
import type { Complexity, OrchestrationPlan, PlanStep, TaskType } from './types'

const DEFAULT_GOOGLE_ORCHESTRATOR = 'gemini-2.5-flash'
const PLAN_TIMEOUT_MS = 18000

const ACTION_HINT =
  /```|[\\/]|https?:|\.\w{2,4}\b|ملف|مجلد|افتح|اكتب|اعمل|عدّل|عدل|احذف|ثبّت|ثبت|شغّل|شغل|نفّذ|نفذ|ابني|بني|صلّح|صلح|تطبيق|برنامج|سكريبت|create|write|open|run|edit|install|delete|fix|build|deploy|file|folder|code|script|app|project/i
const COMPLEX_HINT =
  /مشروع|معماري|خطة|خطوات|صمّم|صمم|برمجة كاملة|نظام|تطبيق كامل|scaffold|architecture|refactor|multi-step|migrate|database|backend|frontend/i

export const ORCHESTRATOR_SYSTEM_PROMPT = `You are the Alto AI Orchestrator. Analyze the user's request and produce a compact JSON execution plan.
Return ONLY valid JSON (no markdown fences, no prose) matching this exact schema:
{
  "complexity": "simple" | "medium" | "complex",
  "taskType": "chat" | "code" | "analysis" | "translation" | "media" | "automation",
  "summary": "one concise sentence summarizing the goal",
  "needsTools": boolean,
  "needsWebSearch": boolean,
  "allowWeaker": boolean,
  "reasoning": "short justification",
  "steps": [{ "title": "short actionable step", "recommendedRole": "executor" | "reviewer" | "local", "needsTools": boolean }],
  "suggestedSkill": "exact skill name from catalog or empty string",
  "reviewRequired": boolean
}
Guidelines:
- Keep steps empty ([]) for simple one-turn Q&A, translation, or casual chat.
- For medium/complex engineering, desktop automation, or multi-file work, include 2-5 concise ordered steps.
- Set needsTools=true if the user asks to create/edit/read files, run commands, build apps, inspect PC/Android, or use connectors.
- Set allowWeaker=true only when a lightweight model can safely handle it.`

function tierForComplexity(c: Complexity): OrchestrationPlan['modelTier'] {
  if (c === 'simple') return 'TIER_1_FREE'
  if (c === 'medium') return 'TIER_2_CHEAP'
  return 'TIER_3_EXPENSIVE'
}

export function ruleFallbackPlan(input: string, orchestratorModel = 'rules-fallback', orchestratorError?: string): OrchestrationPlan {
  const text = (input || '').trim()
  const needsTools = ACTION_HINT.test(text)
  const needsWebSearch = needsFreshInfo(text)
  const isComplex = COMPLEX_HINT.test(text) || text.length > 450
  const complexity: Complexity = isComplex ? 'complex' : needsTools || text.length > 140 ? 'medium' : 'simple'
  const taskType: TaskType = needsTools ? 'code' : needsWebSearch ? 'analysis' : 'chat'
  const steps: PlanStep[] =
    complexity === 'simple'
      ? []
      : [
          { title: 'فهم المتطلبات وفحص الحالة الحالية', recommendedRole: 'executor', needsTools },
          { title: 'تنفيذ المطلوب والتحقق من النتيجة', recommendedRole: 'executor', needsTools },
          ...(complexity === 'complex' ? [{ title: 'مراجعة نهائية للتأكد من الاكتمال', recommendedRole: 'reviewer' as const, needsTools: false }] : [])
        ]
  return {
    complexity,
    taskType,
    summary: text.slice(0, 120),
    needsTools,
    needsWebSearch,
    allowWeaker: complexity === 'simple' && !needsTools,
    reasoning: orchestratorError ? `fallback rule plan (${orchestratorError})` : 'rule-based fast plan',
    modelTier: tierForComplexity(complexity),
    steps,
    orchestratorModel,
    orchestratorError,
    reviewRequired: complexity === 'complex' && needsTools
  }
}

export function parsePlan(raw: string, fallbackInput: string, orchestratorModel = 'orchestrator'): OrchestrationPlan {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim()
  const match = /\{[\s\S]*\}/.exec(cleaned)
  if (!match) return ruleFallbackPlan(fallbackInput, orchestratorModel, 'invalid JSON from orchestrator')
  try {
    const j = JSON.parse(match[0]) as Record<string, unknown>
    const complexity: Complexity = j.complexity === 'complex' || j.complexity === 'medium' || j.complexity === 'simple' ? j.complexity : 'medium'
    const taskType: TaskType =
      j.taskType === 'chat' || j.taskType === 'code' || j.taskType === 'analysis' || j.taskType === 'translation' || j.taskType === 'media' || j.taskType === 'automation'
        ? j.taskType
        : 'chat'
    const needsTools = typeof j.needsTools === 'boolean' ? j.needsTools : ACTION_HINT.test(fallbackInput)
    const needsWebSearch = typeof j.needsWebSearch === 'boolean' ? j.needsWebSearch : needsFreshInfo(fallbackInput)
    const rawSteps = Array.isArray(j.steps) ? j.steps : []
    const steps: PlanStep[] = rawSteps
      .slice(0, 6)
      .map((s): PlanStep | null => {
        if (!s || typeof s !== 'object') return null
        const o = s as Record<string, unknown>
        const title = typeof o.title === 'string' ? o.title.trim().slice(0, 120) : ''
        if (!title) return null
        const role = o.recommendedRole === 'reviewer' || o.recommendedRole === 'local' ? o.recommendedRole : 'executor'
        return { title, recommendedRole: role, needsTools: typeof o.needsTools === 'boolean' ? o.needsTools : needsTools }
      })
      .filter((s): s is PlanStep => s !== null)
    const suggestedSkill = typeof j.suggestedSkill === 'string' && j.suggestedSkill.trim() ? j.suggestedSkill.trim() : undefined
    return {
      complexity,
      taskType,
      summary: typeof j.summary === 'string' && j.summary.trim() ? j.summary.trim().slice(0, 180) : fallbackInput.slice(0, 120),
      needsTools,
      needsWebSearch,
      allowWeaker: typeof j.allowWeaker === 'boolean' ? j.allowWeaker : complexity === 'simple' && !needsTools,
      reasoning: typeof j.reasoning === 'string' ? j.reasoning.slice(0, 240) : '',
      modelTier: tierForComplexity(complexity),
      steps,
      suggestedSkill,
      orchestratorModel,
      reviewRequired: typeof j.reviewRequired === 'boolean' ? j.reviewRequired : complexity === 'complex' && needsTools
    }
  } catch (e) {
    return ruleFallbackPlan(fallbackInput, orchestratorModel, e instanceof Error ? e.message : 'parse error')
  }
}

export function formatPlanPrompt(plan: OrchestrationPlan): string {
  if (!plan.steps.length) return ''
  const lines = plan.steps.map((s, idx) => `${idx + 1}. ${s.title}${s.needsTools ? ' [use tools]' : ''}`)
  return `\n\n[ORCHESTRATOR EXECUTION PLAN (${plan.complexity}${plan.suggestedSkill ? `, skill: ${plan.suggestedSkill}` : ''})]:\n${lines.join('\n')}`
}

async function runApiPlanner(client: OpenAI, modelId: string, promptText: string, extra?: Record<string, unknown>): Promise<string> {
  const res = await client.chat.completions.create(
    {
      model: modelId,
      messages: [
        { role: 'system', content: ORCHESTRATOR_SYSTEM_PROMPT },
        { role: 'user', content: promptText }
      ],
      temperature: 0.1,
      max_tokens: 700,
      ...(extra ?? {})
    } as never,
    { timeout: PLAN_TIMEOUT_MS, maxRetries: 0 }
  )
  return res.choices[0]?.message?.content ?? ''
}

async function pickLocalOllamaModel(): Promise<string | null> {
  if ((await ollamaState()) !== 'running') return null
  const models = await listOllamaModels().catch(() => [])
  for (const preferred of APPROVED_LOCAL_ORCHESTRATORS) {
    const found = models.find((m) => m === preferred || m.startsWith(preferred.split(':')[0] + ':'))
    if (found) return found
  }
  return models.find((m) => !/(1\.5b|1\.7b|2b|3b|embed)/i.test(m)) ?? null
}

async function buildPlannerInput(userPrompt: string, history?: { role: string; content: string }[]): Promise<string> {
  const skills = await skillCatalog().catch(() => [])
  const skillList = skills.length ? `\nAvailable skills: ${skills.map((s) => `${s.name} (${s.description.slice(0, 60)})`).join(', ')}` : ''
  const recent = (history ?? []).slice(-3).map((h) => `${h.role}: ${String(h.content ?? '').slice(0, 180)}`).join('\n')
  return `${recent ? `Recent context:\n${recent}\n\n` : ''}Current user request:\n${userPrompt.slice(0, 1500)}${skillList}`
}

export async function planRequest(
  userPrompt: string,
  history?: { role: string; content: string }[],
  opts?: { localOnly?: boolean; skipPlanning?: boolean }
): Promise<OrchestrationPlan> {
  if (isTrivialChat(userPrompt)) {
    return {
      complexity: 'simple',
      taskType: 'chat',
      summary: userPrompt.slice(0, 100),
      needsTools: false,
      needsWebSearch: needsFreshInfo(userPrompt),
      allowWeaker: true,
      reasoning: 'trivial fast-path',
      modelTier: 'TIER_1_FREE',
      steps: [],
      orchestratorModel: 'fast-path',
      reviewRequired: false
    }
  }

  const prefs = getPrefs()
  if (opts?.skipPlanning || !prefs.orchestratorPlanning) {
    return ruleFallbackPlan(userPrompt, 'direct-routing')
  }

  const plannerInput = await buildPlannerInput(userPrompt, history)

  if (opts?.localOnly) {
    const localModel = await pickLocalOllamaModel()
    if (localModel) {
      try {
        const localClient = new OpenAI({ baseURL: OLLAMA_BASE + '/v1', apiKey: 'ollama', timeout: PLAN_TIMEOUT_MS, maxRetries: 0 })
        const raw = await runApiPlanner(localClient, localModel, plannerInput, { reasoning_effort: 'none' })
        return parsePlan(raw, userPrompt, `ollama:${localModel}`)
      } catch (e) {
        return ruleFallbackPlan(userPrompt, `ollama:${localModel}`, e instanceof Error ? e.message : String(e))
      }
    }
    return ruleFallbackPlan(userPrompt, 'local-rules')
  }

  let pickedError: string | undefined
  const pickedId = prefs.orchestratorModel.trim()
  if (pickedId) {
    const target = orchestratorTargetFor(pickedId)
    if (target) {
      try {
        const raw =
          target.kind === 'cli'
            ? await runClaudeCli(`${ORCHESTRATOR_SYSTEM_PROMPT}\n\n${plannerInput}`, undefined, target.alias, PLAN_TIMEOUT_MS)
            : await runApiPlanner(target.client, target.modelId, plannerInput, target.isLocal ? { reasoning_effort: 'none' } : undefined)
        return parsePlan(raw, userPrompt, pickedId)
      } catch (e) {
        pickedError = `${target.label}: ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`
      }
    } else {
      pickedError = `الموديل المختار (${pickedId}) غير متاح`
    }
  }

  if (googleLoggedIn()) {
    try {
      const client = new OpenAI({ baseURL: hostOf('gemini'), apiKey: 'google-oauth', fetch: googleNativeFetch, timeout: PLAN_TIMEOUT_MS, maxRetries: 0 })
      const raw = await runApiPlanner(client, DEFAULT_GOOGLE_ORCHESTRATOR, plannerInput)
      const plan = parsePlan(raw, userPrompt, DEFAULT_GOOGLE_ORCHESTRATOR)
      if (pickedError) plan.orchestratorError = pickedError
      return plan
    } catch (e) {
      if (!pickedError) pickedError = `google-oauth: ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`
    }
  }

  const orKey = getApiKey('OPENROUTER_API_KEY')
  if (orKey) {
    const orClient = new OpenAI({ baseURL: hostOf('openrouter'), apiKey: orKey, dangerouslyAllowBrowser: true, timeout: PLAN_TIMEOUT_MS, maxRetries: 0 })
    for (const m of ORCHESTRATOR_MODELS) {
      try {
        const raw = await runApiPlanner(orClient, m, plannerInput)
        const plan = parsePlan(raw, userPrompt, m)
        if (pickedError) plan.orchestratorError = pickedError
        return plan
      } catch (e) {
        pickedError = `${m}: ${e instanceof Error ? e.message.slice(0, 70) : String(e)}`
      }
    }
  }

  const localModel = await pickLocalOllamaModel()
  if (localModel) {
    try {
      const localClient = new OpenAI({ baseURL: OLLAMA_BASE + '/v1', apiKey: 'ollama', timeout: PLAN_TIMEOUT_MS, maxRetries: 0 })
      const raw = await runApiPlanner(localClient, localModel, plannerInput, { reasoning_effort: 'none' })
      const plan = parsePlan(raw, userPrompt, `ollama:${localModel}`)
      if (pickedError) plan.orchestratorError = pickedError
      return plan
    } catch {
      /* fallback below */
    }
  }

  return ruleFallbackPlan(userPrompt, 'rules-fallback', pickedError)
}

export function orchestratorReviewer(): string | undefined {
  const picked = getPrefs().orchestratorModel.trim()
  if (picked) return picked
  return googleLoggedIn() ? DEFAULT_GOOGLE_ORCHESTRATOR : undefined
}

export type OrchestratorCandidate = { id: string; label: string; group: string }

export async function orchestratorCandidates(): Promise<OrchestratorCandidate[]> {
  const out: OrchestratorCandidate[] = [
    { id: '', label: `الافتراضي التلقائي (${googleLoggedIn() ? DEFAULT_GOOGLE_ORCHESTRATOR + ' عبر Google' : 'أسرع متاح'})`, group: 'افتراضي' }
  ]
  for (const m of listCustomModels()) {
    if (!m.enabled) continue
    const group = isLocalBaseURL(m.baseURL) ? 'محلي' : m.auth === 'google' ? 'Google' : 'مخصص'
    out.push({ id: CUSTOM_PREFIX + m.id, label: m.name, group })
  }
  if (getApiKey('OPENROUTER_API_KEY')) {
    for (const m of ORCHESTRATOR_MODELS) {
      out.push({ id: m, label: m, group: 'OpenRouter مجاني' })
    }
  }
  const ollama = await listOllamaModels().catch(() => [])
  for (const name of ollama) {
    if (!out.some((o) => o.label === name || o.id === 'ollama:' + name)) {
      out.push({ id: `ollama:${name}`, label: `${name} (Ollama)`, group: 'محلي' })
    }
  }
  return out
}

export async function probeOrchestrator(candidateId?: string): Promise<{ ok: boolean; model: string; ms: number; error?: string; summary?: string }> {
  const t0 = Date.now()
  const testPrompt = 'أنشئ ملف HTML بسيط فيه زر مرحبا بالعالم وتأكد أنه يفتح بدون أخطاء'
  try {
    const prev = getPrefs().orchestratorModel
    const id = candidateId !== undefined ? candidateId : prev
    const target = id ? orchestratorTargetFor(id) : null
    if (id && !target) {
      return { ok: false, model: id, ms: Date.now() - t0, error: 'الموديل المحدد غير متاح أو معطّل' }
    }
    const input = await buildPlannerInput(testPrompt)
    if (target) {
      const raw =
        target.kind === 'cli'
          ? await runClaudeCli(`${ORCHESTRATOR_SYSTEM_PROMPT}\n\n${input}`, undefined, target.alias, PLAN_TIMEOUT_MS)
          : await runApiPlanner(target.client, target.modelId, input, target.isLocal ? { reasoning_effort: 'none' } : undefined)
      const parsed = parsePlan(raw, testPrompt, id)
      return { ok: !parsed.orchestratorError, model: target.label, ms: Date.now() - t0, error: parsed.orchestratorError, summary: `${parsed.complexity} • ${parsed.steps.length} خطوات` }
    }
    const plan = await planRequest(testPrompt)
    return {
      ok: !plan.orchestratorError && plan.orchestratorModel !== 'rules-fallback',
      model: plan.orchestratorModel || 'unknown',
      ms: Date.now() - t0,
      error: plan.orchestratorError,
      summary: `${plan.complexity} • ${plan.steps.length} خطوات`
    }
  } catch (e) {
    return { ok: false, model: candidateId || getPrefs().orchestratorModel || 'default', ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) }
  }
}
