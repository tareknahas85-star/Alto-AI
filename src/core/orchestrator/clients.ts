import OpenAI from 'openai'
import { getApiKey } from '../../store/secure-store'
import { apinexClient, apinexModelId, isApinexModel } from '../apinex'
import { cliModelAlias, isCliModel } from '../cli-models'
import { CUSTOM_PREFIX, clientForCustomModel, getCustomModel } from '../custom-models'
import type { EffortRoute } from '../effort'
import { hostOf } from '../hosts'
import { isLocalBaseURL } from '../local-guard'
import { isNvidiaModel, nvidiaClient, nvidiaModelId } from '../nvidia'
import { OLLAMA_BASE } from '../ollama'

export const APPROVED_LOCAL_ORCHESTRATORS = ['qwen3:8b', 'qwen3:14b', 'gemma3:12b'] as const
const ANTHROPIC_BASE = 'https://api.anthropic.com/v1/'

export type ResolvedModelClient = {
  client: OpenAI
  modelId: string
  route: EffortRoute
  isLocal: boolean
}

export function resolveModelClient(model: string): ResolvedModelClient {
  if (isApinexModel(model)) {
    return { client: apinexClient(), modelId: apinexModelId(model), route: 'custom', isLocal: false }
  }
  if (isNvidiaModel(model)) {
    return { client: nvidiaClient(), modelId: nvidiaModelId(model), route: 'custom', isLocal: false }
  }
  if (model.startsWith('hf:')) {
    return {
      client: new OpenAI({
        baseURL: hostOf('huggingface'),
        apiKey: getApiKey('HUGGINGFACE_API_KEY') || 'missing',
        timeout: 90000,
        maxRetries: 0
      }),
      modelId: model.slice(3),
      route: 'custom',
      isLocal: false
    }
  }
  if (model.startsWith('ollama:')) {
    return {
      client: new OpenAI({ baseURL: OLLAMA_BASE + '/v1', apiKey: 'ollama', timeout: 90000, maxRetries: 0 }),
      modelId: model.slice('ollama:'.length),
      route: 'custom',
      isLocal: true
    }
  }
  if (model.startsWith(CUSTOM_PREFIX)) {
    const m = getCustomModel(model.slice(CUSTOM_PREFIX.length))
    if (!m) throw new Error('custom model removed')
    const { client, modelId } = clientForCustomModel(m)
    return { client, modelId, route: 'custom', isLocal: isLocalBaseURL(m.baseURL) }
  }

  const bare = model.includes('/') ? model.split('/').slice(1).join('/') : model
  const anthropicKey = getApiKey('ANTHROPIC_API_KEY')
  if ((model.startsWith('anthropic/') || /^claude-/i.test(model)) && anthropicKey && !model.includes(':free')) {
    return {
      client: new OpenAI({ baseURL: ANTHROPIC_BASE, apiKey: anthropicKey, timeout: 90000, maxRetries: 0 }),
      modelId: bare,
      route: 'custom',
      isLocal: false
    }
  }

  const geminiKey = getApiKey('GEMINI_API_KEY')
  if (model.includes('gemini') && geminiKey && !model.includes(':free')) {
    return {
      client: new OpenAI({ apiKey: geminiKey, baseURL: hostOf('gemini'), timeout: 90000, maxRetries: 0 }),
      modelId: bare,
      route: 'gemini',
      isLocal: false
    }
  }

  const openaiKey = getApiKey('OPENAI_API_KEY')
  if ((model.includes('gpt') || /^o[134]-/i.test(bare)) && openaiKey && !model.includes(':free')) {
    return {
      client: new OpenAI({ apiKey: openaiKey, timeout: 90000, maxRetries: 0 }),
      modelId: bare,
      route: 'openai',
      isLocal: false
    }
  }

  return {
    client: new OpenAI({
      baseURL: hostOf('openrouter'),
      apiKey: getApiKey('OPENROUTER_API_KEY') || '',
      dangerouslyAllowBrowser: true,
      timeout: 90000,
      maxRetries: 0
    }),
    modelId: model,
    route: 'openrouter',
    isLocal: false
  }
}

export type OrchestratorTarget =
  | { kind: 'cli'; alias?: string; label: string }
  | { kind: 'api'; client: OpenAI; modelId: string; label: string; isLocal: boolean }

export function orchestratorTargetFor(id: string): OrchestratorTarget | null {
  const trimmed = id.trim()
  if (!trimmed) return null
  if (isCliModel(trimmed)) {
    return { kind: 'cli', alias: cliModelAlias(trimmed), label: trimmed }
  }
  if (trimmed.startsWith(CUSTOM_PREFIX)) {
    const m = getCustomModel(trimmed.slice(CUSTOM_PREFIX.length))
    if (!m || !m.enabled) return null
    const resolved = resolveModelClient(trimmed)
    return { kind: 'api', client: resolved.client, modelId: resolved.modelId, label: m.name, isLocal: resolved.isLocal }
  }
  const resolved = resolveModelClient(trimmed)
  return { kind: 'api', client: resolved.client, modelId: resolved.modelId, label: trimmed, isLocal: resolved.isLocal }
}
