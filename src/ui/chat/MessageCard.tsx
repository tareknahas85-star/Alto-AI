import { useEffect, useState, type ReactElement } from 'react'
import { Bot, Check, Copy, Loader2, Play, RotateCcw, Volume2 } from 'lucide-react'
import { brandOf, type Brand } from '../../core/brands'
import { parseMediaMsg, type MediaRef } from '../../core/media-msg'
import type { StoredMessage } from '../../preload/index.d'
import { FileChips } from '../FileChips'
import { Markdown } from '../Markdown'
import { MediaCard } from '../MediaCard'
import { useTheme } from '../ThemeContext'
import { Chip } from '../components/ui'
import eagle from '../../renderer/src/assets/syria-eagle.svg'
import { parseMeta, tierChip } from './meta'
import { speakText, stopSpeech, type AgentCard } from './speech'

const engineName = (e: string): string =>
  e.startsWith('cli:claude') ? 'Claude' + (/opus/i.test(e) ? ' Opus' : /sonnet/i.test(e) ? ' Sonnet' : '') : e === 'cli:gemini' ? 'Gemini' : e === 'cli:codex' ? 'Codex / GPT' : e

function BrandAvatar({ brand }: { brand: Brand }): ReactElement {
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: brand.color }} title={brand.label}>
      <svg viewBox="0 0 24 24" width="18" height="18" dangerouslySetInnerHTML={{ __html: brand.glyph }} />
    </div>
  )
}

export function Avatar({ model }: { model?: string; pin?: boolean } = {}): ReactElement {
  const { palette } = useTheme()
  const brand = brandOf(model)
  if (brand) return <BrandAvatar brand={brand} />
  if (palette === 'syrian') {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: '#054239' }}>
        <img src={eagle} alt="" className="h-6 w-6" draggable={false} />
      </div>
    )
  }
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-white">
      <Bot size={18} />
    </div>
  )
}

export function AgentPanel({ agents }: { agents: AgentCard[] }): ReactElement | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  if (!agents.length) return null
  return (
    <div className="mt-2 w-full max-w-xl space-y-1.5">
      {agents.map((a) => {
        const idle = Math.max(0, Math.round((now - a.at) / 1000))
        const tone = idle < 60 ? 'bg-green-500' : idle < 180 ? 'bg-amber-500' : 'bg-red-500'
        return (
          <div key={a.key} className="flex items-start gap-2 rounded-xl border border-outline bg-surface px-3 py-1.5 text-[11px]">
            <span className={'mt-1 h-2 w-2 shrink-0 rounded-full ' + tone} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <b>{engineName(a.engine)}</b>
                <span className="text-muted">{a.role}</span>
                <span className="text-muted" dir="ltr">
                  {Math.round((now - a.started) / 60000)}m · {a.n} عملية
                </span>
                <span className={idle >= 180 ? 'text-warning' : 'text-muted'}>آخر نشاط قبل {idle}s</span>
              </div>
              <div className="truncate text-muted" dir="auto">
                {a.last}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function MsgFooter({ text, at }: { text: string; at?: number }): ReactElement {
  const [ok, setOk] = useState(false)
  const [say, setSay] = useState<'' | 'load' | 'play'>('')
  const [sayErr, setSayErr] = useState('')
  const speak = async (): Promise<void> => {
    if (say) {
      stopSpeech()
      setSay('')
      return
    }
    setSay('load')
    setSayErr('')
    const r = await speakText(text, { onPlay: () => setSay('play'), onNote: (n) => setSayErr(n) })
    setSay('')
    if (!r.ok) setSayErr(r.error ?? 'ما قدرت أقرأ')
  }
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setOk(true)
    setTimeout(() => setOk(false), 1500)
  }
  return (
    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted">
      <button onClick={copy} title="انسخ الرسالة كاملة" aria-label="انسخ الرسالة كاملة" className="rounded-full p-1 hover:bg-surface2">
        {ok ? <Check size={13} /> : <Copy size={13} />}
      </button>
      <button onClick={() => void speak()} title="اقرأ بصوت" aria-label="اقرأ بصوت" className="rounded-full p-1 hover:bg-surface2">
        {say === 'load' ? <Loader2 size={13} className="animate-spin" /> : <Volume2 size={13} className={say === 'play' ? 'text-primary' : ''} />}
      </button>
      {sayErr ? <span className="text-warning">{sayErr}</span> : null}
      {at ? <span>{new Date(at).toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })}</span> : null}
    </div>
  )
}

function ExecDetails({ meta }: { meta: string }): ReactElement {
  const m = parseMeta(meta)
  const st = m.stats
  const failures = st?.failures ?? []
  return (
    <details className="mt-3 rounded-lg border border-outline bg-surface2/60 p-3 text-[12px] leading-6">
      <summary className="cursor-pointer select-none font-semibold text-muted">
        🔍 شو صار بالخلفية {failures.length ? `(${failures.length} تحويل)` : '(بدون تحويلات)'}
      </summary>
      {st?.steps && st.steps.length > 0 && (
        <div className="mt-2 rounded-md border border-outline/60 bg-surface px-2.5 py-1.5 text-[11px]">
          <div className="font-semibold text-muted">خطة الأوركستريتور ({st.steps.length} خطوات):</div>
          <ol className="list-inside list-decimal">
            {st.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
        </div>
      )}
      <ul className="mt-2 space-y-1.5">
        {failures.map((f, i) => (
          <li key={i} className="flex gap-2">
            <span>❌</span>
            <span>
              <span dir="ltr" className="font-mono">
                {f.model}
              </span>{' '}
              — {f.reason}
            </span>
          </li>
        ))}
        <li className="flex gap-2">
          <span>✅</span>
          <span>
            الرد من{' '}
            <span dir="ltr" className="font-mono">
              {m.model}
            </span>
            {m.tools.length > 0 && ` · أدوات: ${m.tools.length}`}
          </span>
        </li>
      </ul>
      <div className="mt-2 text-muted">
        {st?.complexity && <span>التعقيد: {st.complexity} · </span>}
        {st?.totalMs ? <span>الوقت: {(st.totalMs / 1000).toFixed(1)}s · </span> : null}
        {m.saved && <span>{m.saved} · </span>}
        {st?.why && <span>السبب: {st.why}</span>}
      </div>
      {m.council && <div className="mt-1">🏛️ المجلس: {m.council}</div>}
    </details>
  )
}

function MetaBar({ meta }: { meta: string }): ReactElement {
  const m = parseMeta(meta)
  const t = tierChip(m.saved)
  const stepCount = m.stats?.steps?.length ?? 0
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Chip cls={t.cls}>{t.label}</Chip>
        <Chip>
          <span dir="ltr" style={{ color: brandOf(m.model)?.color }}>
            {m.model}
          </span>
        </Chip>
        {stepCount > 0 && <Chip cls="bg-primary/10 text-primary">خطة {stepCount} خطوات</Chip>}
        {m.skill && m.skill !== 'none' && <Chip cls="bg-primary/10 text-primary">{m.skill}</Chip>}
        {m.tools.length > 0 && (
          <Chip cls="bg-surface2 text-muted">
            <span title={m.tools.join('، ')} dir="ltr">
              🔧 {m.tools.slice(0, 3).map((x) => x.replace(/^mcp__/, '').replace(/__/g, ' › ')).join(' · ')}
              {m.tools.length > 3 ? `  +${m.tools.length - 3}` : ''}
            </span>
          </Chip>
        )}
        {m.council && <Chip cls="bg-primary/10 text-primary">🏛️ {m.council}</Chip>}
      </div>
      <ExecDetails meta={meta} />
    </>
  )
}

export function MessageCard({
  msg,
  isLast,
  loading,
  retryNote,
  onRetry,
  onResume,
  onMediaRetry
}: {
  msg: StoredMessage
  isLast: boolean
  loading: boolean
  retryNote: string
  onRetry: () => void
  onResume: () => void
  onMediaRetry: (r: MediaRef) => void
}): ReactElement {
  if (msg.role === 'user') {
    return (
      <div className="ms-auto w-fit max-w-[80%]">
        <div className="whitespace-pre-wrap rounded-3xl rounded-te-md bg-bubble px-4 py-3">{msg.content}</div>
        <MsgFooter text={msg.content} at={msg.at} />
      </div>
    )
  }
  const mm = parseMediaMsg(msg.content)
  return (
    <div className="flex gap-3">
      <Avatar model={msg.meta ? parseMeta(msg.meta).model : undefined} pin={msg.pin} />
      <div className="min-w-0 flex-1 rounded-card border border-outline bg-surface p-4 shadow-card">
        {mm ? <MediaCard mediaRef={mm.ref} text={mm.text} onRetry={onMediaRetry} /> : <Markdown text={msg.content} />}
        <FileChips text={msg.content} />
        {msg.meta && <MetaBar meta={msg.meta} />}
        <MsgFooter text={msg.content} at={msg.at} />
        {!msg.meta && isLast && !loading && (msg.content.trimEnd().endsWith('_⏹ انوقف_') || msg.content.startsWith('Error:')) && (
          <div className="mt-2 flex items-center gap-2">
            <button onClick={onResume} className="flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-[11px] text-white">
              <Play size={12} /> كمّل من وين وقفت
            </button>
          </div>
        )}
        {msg.meta && isLast && !loading && (
          <div className="mt-2 flex items-center gap-2">
            <button onClick={onRetry} className="flex items-center gap-1 rounded-full border border-outline px-3 py-1 text-[11px] text-muted hover:bg-surface2">
              <RotateCcw size={12} /> جرّب بموديل تاني
            </button>
            {retryNote && <span className="text-[11px] text-warning">{retryNote}</span>}
          </div>
        )}
      </div>
    </div>
  )
}
