export type Stats = {
  orchestratorMs?: number
  masterMs?: number
  execMs: number
  totalMs: number
  orchestrator?: string
  orchestratorModel?: string
  orchestratorError?: string
  master?: string
  masterModel?: string
  masterError?: string
  steps?: string[]
  complexity: string
  type: string
  promptTokens: number
  completionTokens: number
  tps: number
  est: boolean
  memory: number
  tools: string[]
  why?: string
  failures: { model: string; reason: string }[]
}

export type ParsedMeta = {
  model: string
  skill: string
  saved: string
  tried: string[]
  council: string
  tools: string[]
  stats: Stats | null
}

// meta looks like: "Model: X | Memory: n | Tools: t | Skill: Y | <saved text> | Tried: a -> b | Stats: {json}"
export function parseMeta(meta: string): ParsedMeta {
  const si = meta.indexOf(' | Stats: ')
  let stats: Stats | null = null
  if (si >= 0) {
    try {
      stats = JSON.parse(meta.slice(si + 10)) as Stats
    } catch {
      stats = null
    }
  }
  const out: ParsedMeta = { model: '', skill: '', saved: '', tried: [], council: '', tools: [], stats }
  for (const p of (si >= 0 ? meta.slice(0, si) : meta).split(' | ')) {
    const idx = p.indexOf(': ')
    const k = idx > 0 ? p.slice(0, idx) : ''
    const v = idx > 0 ? p.slice(idx + 2) : p
    if (k === 'Model') out.model = v
    else if (k === 'Skill') out.skill = v
    else if (k === 'Council') out.council = v
    else if (k === 'Tried') out.tried = v.split(' -> ').filter(Boolean)
    else if (k === 'Tools') out.tools = v === '-' ? [] : [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))]
    else if (k === 'Memory') continue
    else out.saved = p
  }
  return out
}

export const fmtMs = (ms: number): string => (ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms')

export function tierChip(saved: string): { label: string; cls: string } {
  if (saved.includes('اشتراكك')) return { label: 'اشتراكك', cls: 'bg-primary/15 text-primary' }
  if (saved.includes('مجاني')) return { label: 'مجاني', cls: 'bg-success/15 text-success' }
  if (saved.includes('رخيص')) return { label: 'رخيص', cls: 'bg-primary/15 text-primary' }
  if (saved.includes('مخصص')) return { label: 'مخصص', cls: 'bg-surface2 text-fg' }
  return { label: 'قوي', cls: 'bg-warning/20 text-warning' }
}

export function orchestratorDisplay(st: Stats | null | undefined): {
  label: string
  modelText: string
  ms: number
  error: string
} {
  if (!st) return { label: '', modelText: '', ms: 0, error: '' }
  const model = st.orchestratorModel || st.masterModel || st.orchestrator || st.master || ''
  const ms = st.orchestratorMs ?? st.masterMs ?? 0
  const error = st.orchestratorError ?? st.masterError ?? ''
  const label =
    model === 'fast-path'
      ? 'توجيه سريع'
      : model === 'direct-routing' || model === 'disabled'
        ? 'توجيه مباشر'
        : model === 'rules-fallback' || model === 'local-rules'
          ? 'قواعد احتياطية'
          : model.startsWith('ollama:')
            ? 'أوركستريتور محلي'
            : model
              ? 'الأوركستريتور: ' + model
              : 'الأوركستريتور'
  return { label, modelText: model, ms, error }
}
