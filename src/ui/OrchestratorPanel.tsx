import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { OrchestratorCandidate } from '../preload/index.d'
import { Toggle, cardCls, ghostBtn, inputCls, primaryBtn } from './components/ui'

export function OrchestratorPanel(): ReactElement {
  const [model, setModel] = useState('')
  const [planning, setPlanning] = useState(true)
  const [cands, setCands] = useState<OrchestratorCandidate[]>([])
  const [q, setQ] = useState('')
  const [probing, setProbing] = useState(false)
  const [probeRes, setProbeRes] = useState<{ ok: boolean; model: string; ms: number; error?: string; summary?: string } | null>(null)

  const load = useCallback(async () => {
    const [cur, list] = await Promise.all([window.api.orchestrator.get(), window.api.orchestrator.candidates()])
    setModel(cur.model)
    setPlanning(cur.planning)
    setCands(list)
  }, [])

  useEffect(() => {
    let alive = true
    void Promise.all([window.api.orchestrator.get(), window.api.orchestrator.candidates()]).then(([cur, list]) => {
      if (!alive) return
      setModel(cur.model)
      setPlanning(cur.planning)
      setCands(list)
    })
    return () => {
      alive = false
    }
  }, [])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return cands
    return cands.filter((c) => c.label.toLowerCase().includes(needle) || c.id.toLowerCase().includes(needle) || c.group.toLowerCase().includes(needle))
  }, [cands, q])

  const groups = useMemo(() => {
    const map = new Map<string, OrchestratorCandidate[]>()
    for (const c of filtered) {
      const arr = map.get(c.group) ?? []
      arr.push(c)
      map.set(c.group, arr)
    }
    return [...map.entries()]
  }, [filtered])

  return (
    <section className={cardCls + ' mb-4 space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">الأوركستريتور (الموجّه والمخطّط الذكي)</h3>
          <p className="text-xs text-muted">
            بيحلل الطلب بسرعة، يخطط الخطوات للمهام المتوسطة والمعقدة، ويختار الموديل والسكيل والأدوات المناسبة.
          </p>
        </div>
        <button
          className={primaryBtn}
          disabled={probing}
          onClick={async () => {
            setProbing(true)
            setProbeRes(null)
            try {
              setProbeRes(await window.api.orchestrator.probe(model))
            } finally {
              setProbing(false)
            }
          }}
        >
          {probing ? 'جاري الاختبار…' : 'جرّب الأوركستريتور'}
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-outline bg-surface2 px-3 py-2 text-xs">
        <div>
          <div className="font-medium">تخطيط الخطوات للمهام المتوسطة والمعقدة</div>
          <div className="text-muted">الأسئلة البسيطة بتمر فوراً بدون تأخير. لما يتعطل بيشتغل التوجيه المباشر بالنظام الموحّد.</div>
        </div>
        <Toggle
          checked={planning}
          label="تفعيل التخطيط"
          onChange={async () => {
            const next = await window.api.orchestrator.set({ planning: !planning })
            setPlanning(next.planning)
          }}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted">موديل الأوركستريتور</label>
          <button className={ghostBtn + ' text-xs'} onClick={() => void load()}>
            تحديث القائمة
          </button>
        </div>
        <input className={inputCls} placeholder="ابحث عن موديل (اسم، مزوّد، محلي)…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select
          className={inputCls}
          value={model}
          onChange={async (e) => {
            const v = e.target.value
            const next = await window.api.orchestrator.set({ model: v })
            setModel(next.model)
          }}
        >
          {groups.map(([grp, items]) => (
            <optgroup key={grp} label={grp}>
              {items.map((c) => (
                <option key={c.id || '__auto'} value={c.id}>
                  {c.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      {probeRes && (
        <div className={'rounded-card border p-2.5 text-xs ' + (probeRes.ok ? 'border-success/40 bg-success/10 text-success' : 'border-danger/40 bg-danger/10 text-danger')}>
          <div className="font-medium">
            {probeRes.ok ? '✅ اشتغل' : '❌ فشل'} · {probeRes.model} · {probeRes.ms}ms
          </div>
          {probeRes.summary && <div className="mt-1 text-muted">النتيجة: {probeRes.summary}</div>}
          {probeRes.error && <div className="mt-1">السبب: {probeRes.error}</div>}
        </div>
      )}
    </section>
  )
}
