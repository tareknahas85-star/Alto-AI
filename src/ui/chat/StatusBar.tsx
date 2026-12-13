import { useEffect, useState, type ReactElement } from 'react'
import { Loader2 } from 'lucide-react'
import { brandOf } from '../../core/brands'
import { fmtMs, orchestratorDisplay, parseMeta } from './meta'

export function StatusBar({
  loading,
  progress,
  elapsed,
  messages
}: {
  loading: boolean
  progress: string
  elapsed: number
  messages: { meta?: string }[]
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [act, setAct] = useState<{ id: string; title: string; prefix: string; running: boolean; tools: number; names: string[] }[]>([])
  useEffect(() => {
    if (!open) return
    let on = true
    const tick = (): void => {
      window.api.connectors.active().then((r) => on && setAct(r)).catch(() => undefined)
    }
    tick()
    const t = setInterval(tick, 3000)
    return () => {
      on = false
      clearInterval(t)
    }
  }, [open])

  const parsed = messages.filter((m) => m.meta).map((m) => parseMeta(m.meta as string))
  const last = parsed[parsed.length - 1]
  const st = last?.stats
  const orch = orchestratorDisplay(st)
  const withStats = parsed.filter((p) => p.stats)
  const totalTok = withStats.reduce((a, p) => a + (p.stats?.promptTokens ?? 0) + (p.stats?.completionTokens ?? 0), 0)
  const speeds = withStats.map((p) => p.stats?.tps ?? 0).filter((x) => x > 0)
  const avgTps = speeds.length ? speeds.reduce((a, x) => a + x, 0) / speeds.length : 0
  const failCount = withStats.reduce((a, p) => a + (p.stats?.failures.length ?? 0), 0)

  return (
    <div className="mx-auto mt-1 max-w-3xl">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded-xl px-3 py-1 text-start text-[11px] text-muted hover:bg-surface2"
      >
        {loading ? (
          <>
            <Loader2 size={12} className="animate-spin" />
            <span>{progress || 'عم يشتغل…'}</span>
            <span dir="ltr">{elapsed}s</span>
          </>
        ) : st && last ? (
          <>
            <span dir="ltr" title="الموديل اللي جاوب فعلاً" style={{ color: brandOf(last.model)?.color }}>
              جاوب: {last.model}
              {last.tried.length > 1 ? ` (بعد فشل ${last.tried.slice(0, -1).join(' ← ')})` : ''}
            </span>
            <span dir="ltr">⏱ {fmtMs(st.totalMs)}</span>
            <span dir="ltr">
              ⇅ {st.promptTokens || '—'}/{st.completionTokens}
              {st.est ? '~' : ''} tok
            </span>
            {st.tps > 0 && <span dir="ltr">⚡ {st.tps} t/s</span>}
            <span>{orch.label}</span>
            {st.steps && st.steps.length > 0 && <span>خطة {st.steps.length}</span>}
            {st.memory > 0 && <span>ذاكرة {st.memory}</span>}
            {st.tools.length > 0 && <span>أدوات {st.tools.length}</span>}
            {st.failures.length > 0 && <span className="text-warning">فشل {st.failures.length}</span>}
          </>
        ) : (
          <span>جاهز — ابعت طلب لتطلع الإحصاءات هون</span>
        )}
        <span className="ms-auto">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-1 rounded-card border border-outline bg-surface p-3 text-[11px] text-muted">
          {st ? (
            <>
              <div dir="ltr">
                orchestrator: {orch.modelText || 'auto'} · {fmtMs(orch.ms)} → {st.complexity}/{st.type}
              </div>
              {orch.error ? (
                <div dir="ltr" className="text-amber-600">
                  orchestrator fallback: {orch.error}
                </div>
              ) : null}
              {st.steps && st.steps.length > 0 && (
                <div className="rounded-lg bg-surface2/60 p-2 text-fg">
                  <div className="mb-1 font-semibold text-muted">خطة التنفيذ:</div>
                  <ol className="list-inside list-decimal space-y-0.5">
                    {st.steps.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ol>
                </div>
              )}
              <div dir="ltr">
                model: {fmtMs(st.execMs)} · in {st.promptTokens || '—'} · out {st.completionTokens}
                {st.est ? ' (estimated)' : ''} · {st.tps || '—'} t/s
              </div>
              {st.tools.length > 0 && <div dir="ltr">tools: {st.tools.join(', ')}</div>}
              {st.tools.length > 0 && st.why && <div>ليش هالأدوات؟ {st.why}. (بتقدر تنسّي البرنامج أي أداة من الإعدادات ← الذاكرة)</div>}
              {st.failures.map((f, i) => (
                <div key={i} dir="ltr" className="text-warning">
                  ✗ {f.model}: {f.reason}
                </div>
              ))}
            </>
          ) : (
            <div>ما في إحصاءات للرد الأخير.</div>
          )}
          <div className="border-t border-outline pt-1">
            <div className="mb-1 flex items-center gap-2">
              <span>الأدوات الشغّالة:</span>
              <button
                disabled={scanning}
                onClick={() => {
                  setScanning(true)
                  window.api.connectors
                    .active(true)
                    .then(setAct)
                    .catch(() => undefined)
                    .finally(() => setScanning(false))
                }}
                className="rounded-full border border-outline px-2 py-0.5 text-primary hover:bg-surface2 disabled:opacity-50"
              >
                {scanning ? 'عم أفحص…' : 'فحص / تحديث'}
              </button>
            </div>
            {act.length === 0 ? (
              <div>ما في موصلات مفعّلة.</div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {act.map((a) => {
                  const used = !!st?.tools.some((t) => t.startsWith(a.prefix))
                  return (
                    <span key={a.id} title={a.names.join(', ')} className={`rounded-full border px-2 py-0.5 ${used ? 'border-primary text-primary' : 'border-outline'}`}>
                      <span className={a.running ? 'text-success' : 'text-muted'}>●</span> {a.title} · {a.tools || '—'}
                      {used ? ' · استُعمل بآخر رد' : ''}
                    </span>
                  )
                })}
              </div>
            )}
          </div>
          <div className="border-t border-outline pt-1">
            الجلسة: {parsed.length} ردود · {totalTok} توكن · متوسط السرعة {avgTps ? avgTps.toFixed(1) : '—'} t/s · محاولات فاشلة {failCount}
          </div>
        </div>
      )}
    </div>
  )
}
