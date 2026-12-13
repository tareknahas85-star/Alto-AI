import type { ReactElement, RefObject } from 'react'
import { ArrowUp, AudioLines, Check, Ear, Headphones, Image as ImageIcon, Loader2, Mic, Paperclip, Square, Video as VideoIcon, X } from 'lucide-react'
import type { AttachmentInfo, ChatMode } from '../../preload/index.d'
import { ModelPicker } from '../ModelPicker'

type PickerOpt = { value: string; label: string; tier: string; keyed?: boolean }
type RoleOpt = { value: string; label: string; tier?: string }

const CHAT_MODES: { id: 'chat' | 'project' | 'council'; label: string; hint: string; mode: ChatMode }[] = [
  { id: 'chat', label: '💬 محادثة عادية', hint: 'المجاني أولاً، وإذا فشل بتنتقل للمدفوع تلقائياً (بيصرف)', mode: { kind: 'free' } },
  { id: 'project', label: '🛠️ بناء مشروع', hint: 'منفّذ ومراجع من مزوّداتك (بمفاتيحك)', mode: { kind: 'auto' } },
  { id: 'council', label: '🏛️ المجلس', hint: 'نماذج مدفوعة بس، للمشاريع الكبيرة', mode: { kind: 'council' } }
]

const activeChatMode = (mode: ChatMode): string => (mode.kind === 'free' ? 'chat' : mode.kind === 'auto' ? 'project' : mode.kind === 'council' ? 'council' : '')

function pickerForMode<T extends { tier: string }>(mode: ChatMode, picker: T[]): T[] {
  if (mode.kind === 'council' && !mode.author && !mode.critic) return picker.filter((p) => p.tier !== 'TIER_1_FREE' && p.tier !== 'LOCAL' && p.tier !== 'SUBSCRIPTION')
  return picker
}

function roleOptions(list: RoleOpt[]): ReactElement {
  const isAcct = (p: RoleOpt): boolean => p.tier === 'SUBSCRIPTION' && !/gemini|غووغل/i.test(p.label)
  const acct = list.filter(isAcct)
  const keyed = list.filter((p) => !isAcct(p))
  return (
    <>
      {keyed.length > 0 && (
        <optgroup label="🔑 بمفتاح API / محلي">
          {keyed.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label + (/(?:^|[-_/.:\s])(?:flash|lite|mini|nano|free)(?:$|[-_/.:\s])/i.test(p.label) ? ' ⚠️ خفيف' : '')}
            </option>
          ))}
        </optgroup>
      )}
      {acct.length > 0 && (
        <optgroup label="👤 حساب مسجل">
          {acct.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label + ' — حساب مسجل'}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
}

export function ComposerBar({
  active,
  loading,
  prep,
  dragOver,
  input,
  setInput,
  taRef,
  atts,
  setAtts,
  addFiles,
  pickFiles,
  mode,
  onModeChange,
  picker,
  roleList,
  roles,
  onRoleChange,
  effort,
  onEffortChange,
  orchestratorOn,
  onToggleOrchestrator,
  talk,
  skipSpeech,
  toggleTalk,
  wakeOn,
  wakeErr,
  wakeInfo,
  toggleWake,
  rec,
  toggleRec,
  openMedia,
  handleSend,
  handleStop,
  choice,
  setChoice,
  sendNow,
  queueIt,
  injected,
  queue,
  queuePaused,
  setQueuePaused,
  removeQueued
}: {
  active: boolean
  loading: boolean
  prep: number
  dragOver: boolean
  input: string
  setInput: (v: string) => void
  taRef: RefObject<HTMLTextAreaElement | null>
  atts: AttachmentInfo[]
  setAtts: (fn: (a: AttachmentInfo[]) => AttachmentInfo[]) => void
  addFiles: (fs: File[]) => Promise<void>
  pickFiles: () => Promise<void>
  mode: ChatMode
  onModeChange: (m: ChatMode) => void
  picker: PickerOpt[]
  roleList: RoleOpt[]
  roles: { executor: string; reviewer: string }
  onRoleChange: (patch: { executor?: string; reviewer?: string }) => void
  effort: string
  onEffortChange: (v: string) => void
  orchestratorOn: boolean
  onToggleOrchestrator: (on: boolean) => void
  talk: '' | 'listen' | 'think' | 'speak'
  skipSpeech: () => void
  toggleTalk: () => Promise<void>
  wakeOn: boolean
  wakeErr: string
  wakeInfo: string
  toggleWake: () => void
  rec: boolean
  toggleRec: () => Promise<void>
  openMedia: (kind: 'image' | 'video' | 'audio') => void
  handleSend: () => Promise<void>
  handleStop: () => void
  choice: boolean
  setChoice: (v: boolean) => void
  sendNow: () => Promise<void>
  queueIt: () => void
  injected: string[]
  queue: { typed: string }[]
  queuePaused: boolean
  setQueuePaused: (v: boolean) => void
  removeQueued: (idx: number) => void
}): ReactElement {
  const isAutoModel = mode.kind === 'free' || mode.kind === 'auto' || (mode.kind === 'council' && !mode.author && !mode.critic)

  return (
    <>
      <div className="mx-auto mb-1 flex max-w-3xl flex-wrap items-center gap-2 text-[11px] text-muted">
        <div className="flex overflow-hidden rounded-full border border-outline" role="radiogroup" aria-label="وضع المحادثة">
          {CHAT_MODES.map((b) => {
            const on = activeChatMode(mode) === b.id
            return (
              <button
                key={b.id}
                type="button"
                role="radio"
                aria-checked={on}
                title={b.hint}
                onClick={() => onModeChange(b.mode)}
                className={`px-3 py-0.5 ${on ? 'bg-primary/20 font-medium text-primary' : 'bg-surface text-fg hover:bg-surface2'}`}
              >
                {b.label}
              </button>
            )
          })}
        </div>
        <span>الموديل:</span>
        <ModelPicker mode={mode} picker={pickerForMode(mode, picker)} onModeChange={onModeChange} />
        <label
          className={`flex items-center gap-1 rounded-full border border-outline px-2 py-0.5 ${isAutoModel ? 'cursor-pointer text-fg' : 'cursor-not-allowed opacity-50'}`}
          title={
            isAutoModel
              ? mode.kind === 'auto'
                ? 'مطفي = دايماً قائمة المعقّد (الأقوى أولاً). شغّال = الأوركستريتور يخطط ويختار الأنسب.'
                : 'الأوركستريتور يحلل الطلب ويخطط ويختار الموديل الأنسب.'
              : 'الأوركستريتور متاح بس مع الاختيار «تلقائي»'
          }
        >
          <input type="checkbox" disabled={!isAutoModel} checked={isAutoModel && orchestratorOn} onChange={(e) => onToggleOrchestrator(e.target.checked)} />
          شغّل الأوركستريتور
        </label>
        {mode.kind === 'auto' && (
          <>
            <span>المنفّذ:</span>
            <select
              className="rounded-full border border-outline bg-surface px-2 py-0.5"
              value={roles.executor}
              title="المنفّذ: موديل من مزوّد عنده مفتاح، أو تلقائي"
              onChange={(e) => onRoleChange({ executor: e.target.value })}
            >
              <option value="auto">تلقائي</option>
              {roleOptions(roleList)}
            </select>
            <span>المراجع:</span>
            <select
              className="rounded-full border border-outline bg-surface px-2 py-0.5"
              value={roles.reviewer}
              title="المراجع: لازم يكون من عيلة مختلفة عن المنفّذ"
              onChange={(e) => onRoleChange({ reviewer: e.target.value })}
            >
              <option value="auto">تلقائي</option>
              {roleOptions(roleList)}
            </select>
          </>
        )}
        <span>التفكير:</span>
        <select
          className="rounded-full border border-outline bg-surface px-2 py-0.5"
          value={effort}
          title="مستوى التفكير لكل الجلسة، بينطبق على أي موديل بيدعمه"
          onChange={(e) => onEffortChange(e.target.value)}
        >
          <option value="auto">تلقائي</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="max">Max</option>
        </select>
        {mode.kind === 'council' && (mode.author || mode.critic) && (
          <>
            <span>الكاتب:</span>
            <select className="rounded-full border border-outline bg-surface px-2 py-0.5" value={mode.author ?? ''} onChange={(e) => onModeChange({ ...mode, author: e.target.value })}>
              {picker.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label} ({p.tier === 'TIER_1_FREE' ? 'مجاني' : p.tier === 'SUBSCRIPTION' ? 'اشتراكك' : 'مدفوع'})
                </option>
              ))}
            </select>
            <span>الناقد:</span>
            <select className="rounded-full border border-outline bg-surface px-2 py-0.5" value={mode.critic ?? ''} onChange={(e) => onModeChange({ ...mode, critic: e.target.value })}>
              {picker.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label} ({p.tier === 'TIER_1_FREE' ? 'مجاني' : p.tier === 'SUBSCRIPTION' ? 'اشتراكك' : 'مدفوع'})
                </option>
              ))}
            </select>
          </>
        )}
        {mode.kind !== 'free' && <span className="text-warning">ممكن يستهلك رصيدك</span>}
      </div>

      {prep > 0 && (
        <div className="mx-auto mb-1.5 flex max-w-3xl items-center gap-2 text-[11px] text-muted">
          <Loader2 size={12} className="animate-spin" /> عم يجهّز الملفات (تفريغ الصوت أو وصف الصور ممكن ياخد شوي)…
        </div>
      )}

      {atts.length > 0 && (
        <div className="mx-auto mb-1.5 flex max-w-3xl flex-wrap gap-1.5">
          {atts.map((a) => (
            <span key={a.path} title={a.note ?? a.path} className="flex items-center gap-1 rounded-full border border-outline bg-surface2 px-2.5 py-1 text-[11px]">
              <Paperclip size={11} />
              <span dir="ltr" className="max-w-[200px] truncate">
                {a.name}
              </span>
              {a.note && !a.text && <span className="text-warning">⚠</span>}
              <button aria-label="شيل المرفق" onClick={() => setAtts((x) => x.filter((y) => y.path !== a.path))} className="rounded-full p-0.5 hover:bg-outline">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div
        className={
          'mx-auto flex max-w-3xl items-end gap-2 rounded-3xl border bg-surface px-3 py-2 shadow-card focus-within:border-primary focus-within:shadow-glow ' +
          (dragOver ? 'border-primary' : 'border-outline')
        }
      >
        <button
          onClick={() => void pickFiles()}
          title="إرفاق ملفات (صوت، Office، صور، PDF، نصوص...)"
          aria-label="إرفاق ملفات"
          className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface2"
        >
          <Paperclip size={18} />
        </button>
        {talk && active && (
          <div className="fixed bottom-36 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-outline bg-surface px-4 py-2 text-sm shadow-lg" dir="rtl">
            <span className={'h-2.5 w-2.5 rounded-full ' + (talk === 'listen' ? 'animate-pulse bg-danger' : talk === 'think' ? 'animate-pulse bg-amber-500' : 'bg-green-500')} />
            <span>{talk === 'listen' ? 'عم سمعك... احكي' : talk === 'think' ? 'عم فكّر...' : 'عم احكي...'}</span>
            {talk === 'speak' && (
              <button onClick={skipSpeech} className="rounded-full border border-outline px-2 py-0.5 text-xs hover:bg-surface2">
                تخطّى
              </button>
            )}
            <button onClick={() => void toggleTalk()} className="rounded-full bg-danger px-2 py-0.5 text-xs text-white">
              وقّف المحادثة
            </button>
          </div>
        )}
        <button
          onClick={toggleWake}
          title={
            wakeErr ||
            (wakeOn ? 'كلمة التنبيه شغّالة: قول «سعاد» وبفتح المحادثة الصوتية (اضغط لتطفيها)' + (wakeInfo ? ' — ' + wakeInfo : '') : 'شغّل كلمة التنبيه (محلي): قول «سعاد» لفتح المحادثة الصوتية')
          }
          aria-label="كلمة التنبيه"
          className={'mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ' + (wakeErr ? 'text-danger' : wakeOn ? 'bg-green-500 text-white' : 'text-muted hover:bg-surface2')}
        >
          <Ear size={18} />
        </button>
        <button
          onClick={() => void toggleTalk()}
          title={talk ? 'وقّف المحادثة الصوتية' : 'محادثة صوتية (احكي معي وبرد عليك بصوت)'}
          aria-label="محادثة صوتية"
          className={'mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ' + (talk ? 'bg-danger text-white' : 'text-muted hover:bg-surface2')}
        >
          <Headphones size={18} />
        </button>
        <button
          onClick={() => void toggleRec()}
          title={rec ? 'وقّف التسجيل وفرّغو لنص' : 'فويس نوت (بيتفرّغ محلياً بـ Whisper)'}
          aria-label="تسجيل صوت"
          className={'mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ' + (rec ? 'animate-pulse bg-danger text-white' : 'text-muted hover:bg-surface2')}
        >
          <Mic size={18} />
        </button>
        {(['image', 'video', 'audio'] as const).map((k) => (
          <button
            key={k}
            onClick={() => openMedia(k)}
            title={k === 'image' ? 'توليد صورة' : k === 'video' ? 'توليد فيديو' : 'توليد صوت'}
            aria-label={k === 'image' ? 'توليد صورة' : k === 'video' ? 'توليد فيديو' : 'توليد صوت'}
            className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface2"
          >
            {k === 'image' ? <ImageIcon size={18} /> : k === 'video' ? <VideoIcon size={18} /> : <AudioLines size={18} />}
          </button>
        ))}
        <textarea
          ref={taRef}
          rows={1}
          dir="auto"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => {
            const fs = Array.from(e.clipboardData.files)
            if (fs.length) {
              e.preventDefault()
              void addFiles(fs)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void handleSend()
            }
          }}
          placeholder="اكتب طلبك هون… (Enter بيبعت، Shift+Enter سطر جديد)"
          className="max-h-40 flex-1 resize-none bg-transparent py-2 text-sm outline-none placeholder:text-muted"
        />
        {loading ? (
          <>
            {(input.trim() || atts.length > 0) && prep === 0 && (
              <button
                onClick={() => setChoice(true)}
                aria-label="ابعت رسالة أثناء الشغل"
                title="ابعت رسالة أثناء الشغل (دغري أو بالطابور)"
                className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-white"
              >
                <ArrowUp size={18} />
              </button>
            )}
            <button onClick={handleStop} aria-label="وقّف" title="وقّف الطلب" className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-danger text-white">
              <Square size={14} fill="currentColor" />
            </button>
          </>
        ) : (
          <button
            onClick={() => void handleSend()}
            disabled={(!input.trim() && !atts.length) || prep > 0}
            aria-label="ابعت"
            className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-white transition-opacity disabled:opacity-40"
          >
            <ArrowUp size={18} />
          </button>
        )}
      </div>

      {(choice || queue.length > 0 || injected.length > 0) && (
        <div className="mt-2 flex flex-col gap-1 text-xs" dir="rtl">
          {choice && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-outline bg-surface px-3 py-2">
              <span>الشغّال لسا ماشي، شو بدك بهالرسالة؟</span>
              <button onClick={() => void sendNow()} className="rounded-full bg-primary px-3 py-1 text-white">
                ابعتو دغري (بدون وقف)
              </button>
              <button onClick={queueIt} className="rounded-full border border-outline px-3 py-1 hover:bg-surface2">
                استنّى يخلص الشغّال
              </button>
              <button onClick={() => setChoice(false)} className="px-2 text-muted">
                إلغاء
              </button>
            </div>
          )}
          {injected.map((x, i) => (
            <div key={'inj' + i} className="flex items-center gap-2 rounded-lg bg-surface2 px-3 py-1">
              <Check size={12} className="text-green-600" />
              <span className="text-muted">انبعتت للشغّال:</span>
              <span className="flex-1 truncate">{x}</span>
            </div>
          ))}
          {queue.map((q, i) => (
            <div key={'q' + i} className="flex items-center gap-2 rounded-lg bg-surface2 px-3 py-1">
              <span className="text-muted">بالانتظار{queuePaused ? ' (متوقف)' : ''}:</span>
              <span className="flex-1 truncate">{q.typed}</span>
              {queuePaused && !loading && i === 0 && (
                <button onClick={() => setQueuePaused(false)} className="rounded-full border border-outline px-2 py-0.5 hover:bg-surface">
                  كمّل الطابور
                </button>
              )}
              <button onClick={() => removeQueued(i)} aria-label="إلغاء" className="text-muted hover:text-danger">
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
