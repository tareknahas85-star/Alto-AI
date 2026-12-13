import { readJson, writeJson } from './json-store'
import { CODEX_CLI, GEMINI_CLI } from './cli-agent'
import { subscriptionEnginesEnabled } from './feature-flags'
import { CUSTOM_PREFIX } from './custom-models'

// Per-role engine preference: manager, executor and reviewer. 'auto' keeps the built-in order.
// الدور ممكن يكون موديل مخصص من مزوّد عنده مفتاح: 'custom:<id>'.
export type RoleEngine = 'auto' | typeof GEMINI_CLI | 'cli:claude' | typeof CODEX_CLI | `${typeof CUSTOM_PREFIX}${string}` | `${string}/${string}`
export type Roles = { manager: RoleEngine; executor: RoleEngine; reviewer: RoleEngine }

const BASE_ENGINES = new Set<string>(['auto', GEMINI_CLI, 'cli:claude', CODEX_CLI])
const pick = (v: unknown): RoleEngine => {
  if (typeof v !== 'string') return 'auto'
  const sub = subscriptionEnginesEnabled()
  if (v === 'auto') return 'auto'
  if (
    sub &&
    (BASE_ENGINES.has(v) || v.startsWith('cli:claude:') || v.startsWith('cli:codex:'))
  ) {
    return v as RoleEngine
  }
  if (
    (v.startsWith(CUSTOM_PREFIX) && v.length > CUSTOM_PREFIX.length) ||
    /^(apinex:|nvidia:)?[a-z0-9._-]+\/[^\s]+$/i.test(v)
  ) {
    return v as RoleEngine
  }
  return 'auto'
}

export function getRoles(): Roles {
  const raw = readJson<Partial<Roles>>('roles.json', {})
  return { manager: pick(raw.manager), executor: pick(raw.executor), reviewer: pick(raw.reviewer) }
}

export function setRoles(next: Partial<Roles>): Roles {
  const cur = getRoles()
  const merged: Roles = {
    manager: pick(next.manager ?? cur.manager),
    executor: pick(next.executor ?? cur.executor),
    reviewer: pick(next.reviewer ?? cur.reviewer),
  }
  writeJson('roles.json', merged)
  return merged
}