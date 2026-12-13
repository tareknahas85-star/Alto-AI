import { useEffect, useState, type ReactElement } from 'react'
import { Chip } from '../components/ui'

export function StatusChips(): ReactElement | null {
  const [net, setNet] = useState<Awaited<ReturnType<typeof window.api.net.probe>> | null>(null)
  const [offline, setOffline] = useState(typeof navigator !== 'undefined' && !navigator.onLine)
  useEffect(() => {
    let alive = true
    const run = (force: boolean): void => {
      window.api.net.probe(force).then((x) => alive && setNet(x)).catch(() => undefined)
    }
    run(false)
    const id = setInterval(() => run(false), 30000)
    const on = (): void => {
      setOffline(false)
      run(true)
    }
    const off = (): void => setOffline(true)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])

  const [st, setSt] = useState<{
    key: boolean
    ollama: boolean
    localOrchestrator: boolean
    mcpOn: number
    mcpTotal: number
    free: { count: number; limit: number; limited: boolean }
  } | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      window.api.status().then((x) => alive && setSt(x)).catch(() => undefined)
    }
    load()
    const id = setInterval(load, 30000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])

  if (!st) return null
  const nv: { dot: string; label: string; tip: string } | null = offline
    ? { dot: 'bg-danger', label: 'النت مقطوع', tip: 'الجهاز مو متصل بالشبكة' }
    : !net
      ? null
      : {
          dot: net.verdict === 'ok' ? 'bg-success' : net.verdict === 'slow' ? 'bg-warning' : 'bg-danger',
          label:
            net.verdict === 'ok'
              ? 'النت شغّال'
              : net.verdict === 'slow'
                ? 'النت بطيء'
                : net.verdict === 'internet-down'
                  ? 'النت مقطوع'
                  : 'واقع: ' + net.down.join('، '),
          tip: net.message + '\n' + net.results.map((r) => r.name + ': ' + (r.ok ? r.ms + 'ms' : r.error ?? 'فشل')).join('\n')
        }
  const dot = (ok: boolean): string => (ok ? 'bg-success' : 'bg-danger')
  const item = (ok: boolean, label: string): ReactElement => (
    <Chip>
      <span className={`inline-block h-2 w-2 rounded-full ${dot(ok)}`} /> {label}
    </Chip>
  )
  return (
    <>
      {nv && (
        <span title={nv.tip}>
          <Chip>
            <span className={`inline-block h-2 w-2 rounded-full ${nv.dot}`} /> {nv.label}
          </Chip>
        </span>
      )}
      {item(st.key, 'OpenRouter')}
      {item(st.ollama, 'Ollama')}
      {item(st.localOrchestrator, 'أوركستريتور محلي')}
      {item(st.mcpTotal === 0 || st.mcpOn > 0, `MCP ${st.mcpOn}/${st.mcpTotal}`)}
      {item(
        !st.free.limited && st.free.count < st.free.limit - 5,
        st.free.limited ? '🆓 OpenRouter المجاني خلص اليوم (باقي المزودين شغّالين)' : `🆓 OpenRouter المجاني ${st.free.count}/${st.free.limit} اليوم`
      )}
    </>
  )
}
