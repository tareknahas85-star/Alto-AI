import { useEffect, useRef, useState, type ReactElement } from 'react'
import { FolderOpen } from 'lucide-react'
import type { AttachmentInfo, ChatMode, ProjectInfo, StoredMessage } from '../preload/index.d'
import { CostDashboard } from './CostDashboard'
import { Markdown } from './Markdown'
import { encodeMediaMsg } from '../core/media-msg'
import { MediaPanel } from './MediaPanel'
import { ComposerBar } from './chat/ComposerBar'
import { AgentPanel, Avatar, MessageCard } from './chat/MessageCard'
import { AGENT_TAG, playSpeech, stopSpeech, type AgentCard } from './chat/speech'
import { StatusBar } from './chat/StatusBar'
import { StatusChips } from './chat/StatusChips'
import { startLiveAudio } from './live-audio'
import { startWake } from './wake-audio'
import { Chip } from './components/ui'

type ChatMessage = StoredMessage
type Pending = { typed: string; shown: string; toModel: string }

const fmtSize = (n: number): string => (n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB')
const attBlock = (a: AttachmentInfo): string =>
  '--- ' + a.name + ' [' + a.kind + ', ' + fmtSize(a.size) + ']\npath: ' + a.path + '\n' + (a.text ?? '') + (a.note ? '\n[ملاحظة] ' + a.note : '')

const TEMPLATES: { label: string; text: string }[] = [
  { label: '✉️ راجع إيميل', text: 'راجعلي هالإيميل قبل ما ابعتو: دقّق اللغة والنبرة واقترحلي تعديلات.\n\n' },
  { label: '📊 تقرير Excel', text: 'اعملي ملف Excel فيه جدول وملخص ورسم بياني للبيانات التالية:\n\n' },
  { label: '📄 مستند Word', text: 'اكتبلي مستند Word رسمي عن:\n\n' },
  { label: '📽️ عرض PowerPoint', text: 'جهزلي عرض PowerPoint عن:\n\n' },
  { label: '📎 لخّص ملف', text: 'لخصلي الملف المرفق بنقاط واضحة وطلعلي القرارات والمهام.\n\n' },
  { label: '⚙️ سكربت PowerShell', text: 'اكتبلي سكربت PowerShell يعمل التالي:\n\n' }
]

export function ChatWindow({
  tabId,
  active,
  conversationId,
  initialMessages,
  project,
  mode,
  onModeChange,
  onBusy,
  onSaved
}: {
  tabId: string
  active: boolean
  conversationId: string | null
  initialMessages: ChatMessage[]
  project: ProjectInfo | null
  mode: ChatMode
  onModeChange: (m: ChatMode) => void
  onBusy: (b: boolean) => void
  onSaved: (id: string, title?: string) => void
}): ReactElement {
  const draftKey = 'air.draft.v1.' + tabId
  const orchestratorKey = (k: string): string => 'air.orchestrator.v1.' + tabId + '.' + k
  const legacyMasterKey = (k: string): string => 'air.master.v1.' + tabId + '.' + k
  const [orchTick, setOrchTick] = useState(0)
  const orchestratorFor = (k: string): boolean => {
    try {
      const v = localStorage.getItem(orchestratorKey(k)) ?? localStorage.getItem(legacyMasterKey(k))
      if (v === '1') return true
      if (v === '0') return false
    } catch {
      /* ignore */
    }
    return k !== 'auto'
  }
  void orchTick

  const [input, setInput] = useState(() => {
    try {
      return localStorage.getItem(draftKey) ?? ''
    } catch {
      return ''
    }
  })
  useEffect(() => {
    try {
      if (input) localStorage.setItem(draftKey, input)
      else localStorage.removeItem(draftKey)
    } catch {
      /* storage unavailable */
    }
  }, [input, draftKey])

  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages)
  const [loading, setLoading] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const convIdRef = useRef<string | null>(conversationId)
  const [progress, setProgress] = useState('')
  const [agents, setAgents] = useState<AgentCard[]>([])
  const [elapsed, setElapsed] = useState(0)
  const [atts, setAtts] = useState<AttachmentInfo[]>([])
  const [dragOver, setDragOver] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const lastTypedRef = useRef('')
  const [prep, setPrep] = useState(0)
  const [queue, setQueue] = useState<Pending[]>([])
  const [queuePaused, setQueuePaused] = useState(false)
  const [choice, setChoice] = useState(false)
  const [injected, setInjected] = useState<string[]>([])
  const injectedRef = useRef<ChatMessage[]>([])
  const [rec, setRec] = useState(false)
  const [media, setMedia] = useState<{ kind: 'image' | 'video' | 'audio'; prompt?: string; exclude?: string } | null>(null)
  const recRef = useRef<MediaRecorder | null>(null)

  const addAtts = (list: AttachmentInfo[]): void => setAtts((a) => [...a, ...list.filter((x) => !a.some((y) => y.path === x.path))])

  const toggleRec = async (): Promise<void> => {
    if (recRef.current) {
      recRef.current.stop()
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mr = new MediaRecorder(stream)
      const chunks: Blob[] = []
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        recRef.current = null
        setRec(false)
        if (!chunks.length) return
        setPrep((n) => n + 1)
        try {
          const blob = new Blob(chunks, { type: 'audio/webm' })
          const [a] = await window.api.attach.savePasted('voice-' + Date.now() + '.webm', await blob.arrayBuffer(), project?.id ?? null)
          const txt = a?.text?.trim()
          if (txt) setInput((v) => (v ? v + ' ' : '') + txt)
          else addAtts(a ? [a] : [])
        } finally {
          setPrep((n) => Math.max(0, n - 1))
        }
      }
      recRef.current = mr
      mr.start()
      setRec(true)
    } catch (e) {
      console.warn('mic failed', e)
    }
  }

  const [talk, setTalk] = useState<'' | 'listen' | 'think' | 'speak'>('')
  const talkOn = useRef(false)
  const talkStream = useRef<MediaStream | null>(null)
  const skipSpeech = useRef<(() => void) | null>(null)
  const liveStop = useRef<(() => void) | null>(null)
  const [wakeOn, setWakeOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem('wakeWord') === '1'
    } catch {
      return false
    }
  })
  const [wakeErr, setWakeErr] = useState('')
  const [wakeInfo, setWakeInfo] = useState('')
  const toggleTalkRef = useRef<() => Promise<void>>(async () => undefined)
  useEffect(() => {
    try {
      window.api.orb.state(talk || (wakeOn ? 'wake' : ''))
    } catch {
      /* ignore */
    }
  }, [talk, wakeOn])

  const lastReplyRef = useRef('')
  const lastUserRef = useRef('')
  const messagesRef = useRef(messages)
  const sendVoiceRef = useRef<(t: string) => Promise<void>>(async () => undefined)
  const runRequestRef = useRef<(retry: boolean, base: ChatMessage[], retryMode?: ChatMode, allowWeaker?: boolean) => Promise<void>>(async () => undefined)

  const sendVoice = async (txt: string): Promise<void> => {
    const toModel = txt + '\n\n[وضع محادثة صوتية: جاوب بالشامي بجمل قصيرة وطبيعية متل الحكي، بدون جداول أو قوائم أو رموز أو روابط.]'
    lastTypedRef.current = txt
    lastUserRef.current = toModel
    const withUser = [...messagesRef.current, { role: 'user' as const, content: txt, at: Date.now() }]
    setMessages(withUser)
    await runRequestRef.current(false, withUser)
  }

  const listenOnce = async (): Promise<string> => {
    const stream = talkStream.current
    if (!stream) return ''
    const ctx = new AudioContext()
    const an = ctx.createAnalyser()
    an.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Float32Array(an.fftSize)
    const level = (): number => {
      an.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      return Math.sqrt(sum / buf.length)
    }
    const mr = new MediaRecorder(stream)
    const chunks: Blob[] = []
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    mr.start(250)
    const t0 = Date.now()
    let floor = 0
    let n = 0
    let voiced = 0
    let speechAt = 0
    let lastVoice = 0
    while (talkOn.current) {
      await new Promise((r) => setTimeout(r, 60))
      const lvl = level()
      const now = Date.now()
      if (now - t0 < 400) {
        floor = (floor * n + lvl) / (n + 1)
        n++
        continue
      }
      const thr = Math.max(0.02, floor * 2.5)
      if (lvl > thr) {
        voiced += 60
        lastVoice = now
        if (!speechAt && voiced >= 180) speechAt = now
      } else if (!speechAt) voiced = 0
      if (speechAt && now - lastVoice > 1300) break
      if (speechAt && now - speechAt > 60000) break
      if (!speechAt && now - t0 > 25000) break
    }
    await new Promise<void>((r) => {
      mr.onstop = () => r()
      try {
        mr.stop()
      } catch {
        r()
      }
    })
    void ctx.close()
    if (!speechAt || !talkOn.current || !chunks.length) return ''
    const blob = new Blob(chunks, { type: 'audio/webm' })
    const r = await window.api.voice.transcribe(await blob.arrayBuffer())
    return r.ok ? (r.text ?? '').trim() : ''
  }

  const talkLoop = async (): Promise<void> => {
    while (talkOn.current) {
      setTalk('listen')
      const txt = await listenOnce()
      if (!talkOn.current) break
      if (txt.length < 3) continue
      setTalk('think')
      lastReplyRef.current = ''
      await sendVoiceRef.current(txt)
      if (!talkOn.current) break
      const reply = lastReplyRef.current
      lastReplyRef.current = ''
      if (reply && !reply.startsWith('Error:')) {
        setTalk('speak')
        await playSpeech(reply, skipSpeech)
      }
    }
    setTalk('')
  }

  const stopTalk = (): void => {
    talkOn.current = false
    liveStop.current?.()
    liveStop.current = null
    skipSpeech.current?.()
    stopSpeech()
    talkStream.current?.getTracks().forEach((t) => t.stop())
    talkStream.current = null
    setTalk('')
  }

  const toggleTalk = async (): Promise<void> => {
    if (talkOn.current) {
      if (loading) void window.api.cancelChat(tabId)
      stopTalk()
      return
    }
    if (loading) return
    if (await window.api.live.available()) {
      setTalk('think')
      const lr = await startLiveAudio({
        onTool: async (request) => {
          lastReplyRef.current = ''
          await sendVoiceRef.current(request + '\n\n[بعد التنفيذ تأكّد فعلياً من النتيجة (قائمة العمليات أو لقطة للشاشة) وبلّغ بصدق إذا ما نجح.]')
          return lastReplyRef.current || 'تم التنفيذ بدون ردّ نصي'
        },
        onState: (s) => setTalk(s),
        onTurn: (u, m) => {
          const at = Date.now()
          const add: ChatMessage[] = []
          if (u) add.push({ role: 'user', content: u, at })
          if (m) add.push({ role: 'assistant', content: m, at })
          if (add.length) setMessages([...messagesRef.current, ...add])
        },
        onClose: (msg) => {
          if (!talkOn.current) return
          stopTalk()
          setMessages([...messagesRef.current, { role: 'assistant', content: msg, at: Date.now() }])
        }
      })
      if (lr.ok) {
        talkOn.current = true
        liveStop.current = lr.stop
        return
      }
      setTalk('')
      setMessages([...messagesRef.current, { role: 'assistant', content: 'تعذّر Gemini Live (' + (lr.error ?? '') + '). رح استعمل الوضع المحلي.', at: Date.now() }])
    }
    try {
      talkStream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      console.warn('mic failed', e)
      return
    }
    talkOn.current = true
    void window.api.voice.warm()
    void talkLoop()
  }

  useEffect(() => () => {
    talkOn.current = false
    liveStop.current?.()
    talkStream.current?.getTracks().forEach((t) => t.stop())
  }, [])

  useEffect(() => {
    messagesRef.current = messages
    sendVoiceRef.current = sendVoice
    toggleTalkRef.current = toggleTalk
  })

  useEffect(() => {
    if (!wakeOn || !active || talk) return
    let stop: (() => void) | null = null
    let dead = false
    void startWake(() => {
      if (!talkOn.current) void toggleTalkRef.current()
    }, setWakeInfo).then((r) => {
      if (dead) {
        r.stop()
        return
      }
      if (!r.ok) {
        setWakeErr(r.error ?? 'تعذّر تشغيل كلمة التنبيه')
        setWakeOn(false)
        try {
          localStorage.setItem('wakeWord', '0')
        } catch {
          /* ignore */
        }
        return
      }
      setWakeErr('')
      stop = r.stop
    })
    return () => {
      dead = true
      stop?.()
    }
  }, [wakeOn, active, talk])

  const pickFiles = async (): Promise<void> => {
    try {
      setPrep((n) => n + 1)
      addAtts(await window.api.attach.pick(project?.id ?? null))
    } catch (e) {
      console.warn('attach pick failed', e)
    } finally {
      setPrep((n) => Math.max(0, n - 1))
    }
  }

  const addFiles = async (files: File[]): Promise<void> => {
    setPrep((n) => n + 1)
    try {
      const paths: string[] = []
      for (const f of files) {
        const p = window.api.attach.pathFor(f)
        if (p) paths.push(p)
        else addAtts(await window.api.attach.savePasted(f.name || 'pasted-' + Date.now() + '.png', await f.arrayBuffer(), project?.id ?? null))
      }
      if (paths.length) addAtts(await window.api.attach.prepare(paths, project?.id ?? null))
    } finally {
      setPrep((n) => Math.max(0, n - 1))
    }
  }

  useEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 160) + 'px'
  }, [input])

  useEffect(
    () =>
      window.api.onProgress((id, t) => {
        if (id !== tabId) return
        const m = AGENT_TAG.exec(t)
        if (!m) return setProgress(t)
        const [, engine, role, text] = m
        setProgress(text)
        const nowMs = Date.now()
        setAgents((prev) => {
          const key = engine + '|' + role
          const i = prev.findIndex((a) => a.key === key)
          if (i < 0) return [...prev, { key, engine, role, last: text, at: nowMs, started: nowMs, n: 1 }]
          const next = prev.slice()
          next[i] = { ...next[i], last: text, at: nowMs, n: next[i].n + 1 }
          return next
        })
      }),
    [tabId]
  )

  useEffect(() => {
    onBusy(loading)
  }, [loading, onBusy])

  const [picker, setPicker] = useState<{ value: string; label: string; tier: string; keyed?: boolean }[]>([])
  const [roleList, setRoleList] = useState<{ value: string; label: string; tier?: string }[]>([])
  const [needsChoice, setNeedsChoice] = useState(false)
  const [policyRefused, setPolicyRefused] = useState(false)
  const [freeWait, setFreeWait] = useState<{ sec: number; kind?: string } | null>(null)
  const [skillCard, setSkillCard] = useState<{ tools: string[]; request: string; answer: string; name: string; msg: string } | null>(null)
  const [effort, setEffortUi] = useState('auto')
  const [roles, setRolesUi] = useState<{ executor: string; reviewer: string }>({ executor: 'auto', reviewer: 'auto' })

  useEffect(() => {
    window.api.roles.get().then((r) => setRolesUi({ executor: r.executor, reviewer: r.reviewer })).catch(() => undefined)
    window.api.effort.get().then(setEffortUi).catch(() => undefined)
    window.api.modelPicker().then(setPicker).catch(() => undefined)
    window.api.roleCandidates().then(setRoleList).catch(() => undefined)
  }, [active])

  useEffect(() => {
    if (!loading) return
    const t0 = Date.now()
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500)
    return () => {
      clearInterval(id)
      setElapsed(0)
    }
  }, [loading])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  const persist = async (msgs: ChatMessage[]): Promise<void> => {
    try {
      const saved = await window.api.conversations.save({
        id: convIdRef.current ?? undefined,
        messages: msgs,
        projectId: project?.id ?? null
      })
      convIdRef.current = saved.id
      onSaved(saved.id, saved.title)
    } catch (e) {
      console.warn('save conversation failed', e)
    }
  }

  const streamRef = useRef('')
  const partialRef = useRef('')
  const [streamText, setStreamText] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [retryNote, setRetryNote] = useState('')

  useEffect(
    () =>
      window.api.onStream((id, kind, t) => {
        if (id !== tabId) return
        if (kind === 'reset') {
          if (streamRef.current.trim()) partialRef.current = streamRef.current
          streamRef.current = ''
          setStreamText('')
        } else if (t) {
          streamRef.current += t
          partialRef.current = streamRef.current
          setStreamText(streamRef.current)
        }
      }),
    [tabId]
  )

  const runRequest = async (retry: boolean, base: ChatMessage[], retryMode?: ChatMode, allowWeaker?: boolean): Promise<void> => {
    setProgress('')
    setAgents([])
    setStreamText('')
    streamRef.current = ''
    partialRef.current = ''
    setRetryNote('')
    setNeedsChoice(false)
    setPolicyRefused(false)
    setFreeWait(null)
    setSkillCard(null)
    setLoading(true)
    if (!retry) await persist(base)
    let next: ChatMessage[] = base
    try {
      const opts = {
        tabId,
        projectId: project?.id ?? null,
        mode: retryMode ?? mode,
        orchestrator: orchestratorFor((retryMode ?? mode).kind),
        ...(allowWeaker ? { allowWeaker: true } : {})
      }
      const r = retry
        ? await window.api.retryChat(opts)
        : await window.api.chat(
            lastUserRef.current,
            base.slice(0, -1).map((m) => ({ role: m.role, content: m.content })),
            opts
          )
      if (r.needsChoice) setNeedsChoice(true)
      if (r.policyRefused) setPolicyRefused(true)
      if (r.freeOnly && r.waitSec && r.waitSec > 0) setFreeWait({ sec: Math.min(r.waitSec, 3600), kind: r.waitKind })
      if (r.skillHint && !r.cancelled) {
        const slug = (lastUserRef.current.match(/[A-Za-z0-9]+/g) ?? []).slice(0, 4).join('-').toLowerCase().slice(0, 40)
        setSkillCard({ tools: r.skillHint.tools, request: lastUserRef.current, answer: r.content, name: slug || 'task-' + Date.now().toString(36), msg: '' })
      }
      if (r.cancelled) {
        const partial = streamRef.current.trim() ? streamRef.current : partialRef.current
        if (partial.trim()) {
          next = [...base, { role: 'assistant', content: partial + '\n\n_⏹ انوقف_', at: Date.now() }]
        } else if (retry) {
          next = base
        } else {
          setInput(lastTypedRef.current)
          next = base.slice(0, -1)
        }
      } else if (retry && r.failed) {
        setRetryNote(r.content)
        next = base
      } else if (retry) {
        next = [...base.slice(0, -1), { role: 'assistant', content: r.content, meta: r.meta, at: Date.now(), pin: opts.mode.kind === 'model' }]
      } else {
        next = [...base, { role: 'assistant', content: r.content, meta: r.meta, at: Date.now(), pin: opts.mode.kind === 'model' }]
      }
    } catch (e) {
      next = [...base, { role: 'assistant', content: 'Error: ' + (e instanceof Error ? e.message : String(e)), at: Date.now() }]
    }
    setStreamText('')
    streamRef.current = ''
    lastReplyRef.current = next.length && next[next.length - 1].role === 'assistant' ? next[next.length - 1].content : ''
    if (injectedRef.current.length) {
      const inj = injectedRef.current
      injectedRef.current = []
      setInjected([])
      const lastM = next[next.length - 1]
      next = next !== base && lastM?.role === 'assistant' ? [...next.slice(0, -1), ...inj, lastM] : [...next, ...inj]
    }
    setMessages(next)
    setLoading(false)
    if (next.length && next !== base) void persist(next)
    void window.api.takeLeftover(tabId).then((left) => {
      if (left.length) setQueue((q) => [...left.map((x) => ({ typed: x, shown: x, toModel: x })), ...q])
    })
  }
  useEffect(() => {
    runRequestRef.current = runRequest
  })

  useEffect(() => {
    if (!freeWait || loading) return
    if (freeWait.sec <= 0) {
      const id = setTimeout(() => {
        setFreeWait(null)
        void runRequestRef.current(true, messagesRef.current)
      }, 0)
      return () => clearTimeout(id)
    }
    const id = setTimeout(() => setFreeWait((w) => (w ? { ...w, sec: w.sec - 1 } : null)), 1000)
    return () => clearTimeout(id)
  }, [freeWait, loading])

  const buildMsg = (): Pending => {
    const typed = input.trim() ? input : 'حلل الملفات المرفقة وقلي شو فيها.'
    const shown = atts.length ? typed + '\n\n' + atts.map((a) => '📎 ' + a.path).join('\n') : typed
    const toModel = atts.length ? (typed + '\n\n[ملفات مرفقة من المستخدم]\n' + atts.map(attBlock).join('\n\n')).slice(0, 70000) : typed
    return { typed, shown, toModel }
  }

  const sendMsg = async (m: Pending): Promise<void> => {
    lastTypedRef.current = m.typed
    lastUserRef.current = m.toModel
    const withUser = [...messages, { role: 'user' as const, content: m.shown, at: Date.now() }]
    setMessages(withUser)
    await runRequest(false, withUser)
  }

  const handleSend = async (): Promise<void> => {
    if ((!input.trim() && !atts.length) || prep > 0) return
    if (loading) {
      setChoice(true)
      return
    }
    const m = buildMsg()
    setInput('')
    setAtts([])
    await sendMsg(m)
  }

  const queueIt = (): void => {
    const m = buildMsg()
    setQueue((q) => [...q, m])
    setInput('')
    setAtts([])
    setChoice(false)
    setQueuePaused(false)
  }

  const sendNow = async (): Promise<void> => {
    const m = buildMsg()
    setChoice(false)
    const ok = await window.api.injectChat(tabId, m.toModel)
    setInput('')
    setAtts([])
    if (!ok) {
      setQueue((q) => [...q, m])
      return
    }
    injectedRef.current = [...injectedRef.current, { role: 'user', content: m.shown + '\n\n_↪ انبعتت أثناء الشغل_', at: Date.now() }]
    setInjected((x) => [...x, m.typed])
  }

  useEffect(() => {
    if (!loading && !queuePaused && queue.length && prep === 0) {
      const [m, ...rest] = queue
      const id = setTimeout(() => {
        setQueue(rest)
        void sendMsg(m)
      }, 0)
      return () => clearTimeout(id)
    }
    return undefined
  }, [loading, queue, queuePaused]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleRetry = async (retryMode?: ChatMode, allowWeaker?: boolean): Promise<void> => {
    if (loading) return
    setRetrying(true)
    await runRequest(true, messages, retryMode, allowWeaker)
    setRetrying(false)
  }

  const handleResume = async (): Promise<void> => {
    if (loading) return
    const t = 'كمّل من وين وقفت، وما تعيد اللي خلص.'
    lastTypedRef.current = t
    lastUserRef.current = t
    const w = [...messages, { role: 'user' as const, content: t, at: Date.now() }]
    setMessages(w)
    await runRequest(false, w)
  }

  const handleStop = (): void => {
    if (queue.length) setQueuePaused(true)
    void window.api.cancelChat(tabId)
  }

  return (
    <div className={`${active ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col bg-bg text-fg`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-outline bg-surface px-4 py-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">{project ? 'ملف المشروع' : 'محادثة'}</span>
          {project && (
            <Chip cls="bg-primary/15 text-primary">
              <FolderOpen size={12} /> {project.name}
            </Chip>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusChips />
        </div>
      </header>
      <div className="pt-3">
        <CostDashboard messages={messages} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
          {messages.length === 0 && !loading && (
            <div className="pt-16 text-center">
              <p className="text-sm text-muted">جرب: مرحبا كيفك (بسيط ← مجاني) | اكتبلي فانكشن بايثون ترتب مصفوفة (معقد ← خطة + موديل مناسب)</p>
              <div className="mx-auto mt-4 flex max-w-xl flex-wrap justify-center gap-2">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.label}
                    onClick={() => {
                      setInput(t.text)
                      taRef.current?.focus()
                    }}
                    className="rounded-full border border-outline bg-surface px-3 py-1.5 text-xs hover:bg-surface2"
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, i) =>
            retrying && i === messages.length - 1 ? null : (
              <MessageCard
                key={i}
                msg={msg}
                isLast={i === messages.length - 1}
                loading={loading}
                retryNote={retryNote}
                onRetry={() => void handleRetry()}
                onResume={() => void handleResume()}
                onMediaRetry={(r) => setMedia({ kind: r.k, prompt: r.q, exclude: r.i })}
              />
            )
          )}

          {loading && streamText && (
            <div className="flex gap-3">
              <Avatar />
              <div className="min-w-0 flex-1 rounded-card border border-outline bg-surface p-4 shadow-card">
                <Markdown text={streamText} />
                <span className="inline-block h-4 w-1.5 animate-pulse bg-primary align-middle" />
              </div>
            </div>
          )}

          {loading && !streamText && (
            <div className="flex items-center gap-3">
              <Avatar />
              <div className="flex items-center gap-2 text-sm text-muted">
                <span>{progress || 'عم يشتغل…'}</span>
                <span className="flex gap-1">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" style={{ animationDelay: `${i * 150}ms` }} />
                  ))}
                </span>
              </div>
            </div>
          )}
          {loading && agents.length > 0 && (
            <div className="flex justify-center">
              <AgentPanel agents={agents} />
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div
        className="bg-bg px-4 pb-4 pt-2"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDragOver(true)
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          setDragOver(false)
          void addFiles(Array.from(e.dataTransfer.files))
        }}
      >
        {skillCard && !loading && (
          <div className="mx-auto mb-2 max-w-3xl rounded-card border border-primary/40 bg-primary/5 p-3 text-xs">
            <div className="mb-2 font-medium">المهمة كانت من {skillCard.tools.length} خطوات (أدوات). بدك أحفظها كسكيل لتتكرر أسهل؟</div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                dir="ltr"
                value={skillCard.name}
                onChange={(e) => setSkillCard({ ...skillCard, name: e.target.value })}
                placeholder="skill-name"
                className="w-48 rounded-lg border border-outline bg-bg px-2 py-1"
              />
              <button
                className="rounded-full bg-primary px-3 py-1 text-white"
                onClick={async () => {
                  const uniq = [...new Set(skillCard.tools)]
                  const body = [
                    '# ' + skillCard.request.slice(0, 80),
                    '',
                    'استعمل هالسكيل لطلبات مشابهة لـ: ' + skillCard.request.slice(0, 300),
                    '',
                    'الأدوات اللي اشتغلت المرة الماضية بالترتيب: ' + skillCard.tools.join(' ← '),
                    '',
                    'الأدوات المميزة: ' + uniq.join('، '),
                    '',
                    'مثال على الناتج:',
                    skillCard.answer.slice(0, 600),
                    '',
                    '(مسودة انحفظت من محادثة؛ عدّلها من صفحة السكيلز.)'
                  ].join('\n')
                  const r = await window.api.skills.create(skillCard.name.trim(), body)
                  if (r.ok) setSkillCard(null)
                  else setSkillCard({ ...skillCard, msg: r.error ?? 'فشل الحفظ' })
                }}
              >
                احفظ كسكيل
              </button>
              <button className="rounded-full px-3 py-1 text-muted hover:bg-surface2" onClick={() => setSkillCard(null)}>
                لا، شكراً
              </button>
              {skillCard.msg && <span className="text-danger">{skillCard.msg}</span>}
            </div>
          </div>
        )}

        {freeWait && !loading && (
          <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center justify-between gap-2 rounded-card border border-primary/40 bg-primary/5 p-3 text-xs">
            <span>
              ⏳ المشروع مضبوط «مجاني فقط». إعادة المحاولة تلقائياً خلال <b>{freeWait.sec}s</b> {freeWait.kind ? `(${freeWait.kind})` : ''}
            </span>
            <button className="rounded-full border border-outline px-3 py-1 text-muted hover:bg-surface2" onClick={() => setFreeWait(null)}>
              إلغاء الانتظار
            </button>
          </div>
        )}

        {needsChoice && !loading && (
          <div className="mx-auto mb-2 max-w-3xl rounded-card border border-warning/50 bg-warning/10 p-3 text-xs">
            <div className="mb-2 font-medium">
              {policyRefused
                ? 'الموديلات القوية مشغولة، والطلب معقد فما نزّلناه تلقائياً.'
                : mode.kind === 'model'
                  ? 'الموديل المحدد ما رد.'
                  : 'الموديلات المجانية خلصت أو ما ردت.'}{' '}
              شو بتحب نعمل؟
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {policyRefused ? (
                <button className="rounded-full bg-warning px-3 py-1 text-white" onClick={() => void handleRetry({ kind: 'auto' }, true)}>
                  ⬇️ موافق، كمّل بموديل أخف (جواب أسرع وأقل جودة)
                </button>
              ) : (
                <button className="rounded-full bg-primary px-3 py-1 text-white" onClick={() => void handleRetry({ kind: 'auto' })}>
                  ⚡ موافق، كمّل بالمدفوع (تلقائي) — مرة وحدة
                </button>
              )}
              <select
                className="rounded-full border border-outline bg-surface px-2 py-1"
                value=""
                onChange={(e) => e.target.value && void handleRetry({ kind: 'model', id: e.target.value })}
              >
                <option value="">🎯 اختار موديل…</option>
                {picker.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label} ({p.tier === 'LOCAL' ? 'محلي' : p.tier === 'TIER_1_FREE' ? 'مجاني' : p.tier === 'SUBSCRIPTION' ? 'اشتراكك' : 'مدفوع'})
                  </option>
                ))}
              </select>
              {mode.kind !== 'free' && (
                <button className="rounded-full border border-outline px-3 py-1" onClick={() => void handleRetry({ kind: 'free' })}>
                  🆓 جرّب المجاني
                </button>
              )}
              <button className="rounded-full px-3 py-1 text-muted hover:bg-surface2" onClick={() => setNeedsChoice(false)}>
                لا، خلص
              </button>
            </div>
          </div>
        )}

        <ComposerBar
          active={active}
          loading={loading}
          prep={prep}
          dragOver={dragOver}
          input={input}
          setInput={setInput}
          taRef={taRef}
          atts={atts}
          setAtts={setAtts}
          addFiles={addFiles}
          pickFiles={pickFiles}
          mode={mode}
          onModeChange={onModeChange}
          picker={picker}
          roleList={roleList}
          roles={roles}
          onRoleChange={(patch) => {
            const nextRoles = { ...roles, ...patch }
            setRolesUi(nextRoles)
            void window.api.roles.set(patch).catch(() => undefined)
          }}
          effort={effort}
          onEffortChange={(v) => {
            setEffortUi(v)
            void window.api.effort.set(v).catch(() => undefined)
          }}
          orchestratorOn={orchestratorFor(mode.kind)}
          onToggleOrchestrator={(on) => {
            try {
              localStorage.setItem(orchestratorKey(mode.kind), on ? '1' : '0')
            } catch {
              /* ignore */
            }
            setOrchTick((n) => n + 1)
          }}
          talk={talk}
          skipSpeech={() => skipSpeech.current?.()}
          toggleTalk={toggleTalk}
          wakeOn={wakeOn}
          wakeErr={wakeErr}
          wakeInfo={wakeInfo}
          toggleWake={() => {
            const v = !wakeOn
            setWakeOn(v)
            setWakeErr('')
            try {
              localStorage.setItem('wakeWord', v ? '1' : '0')
            } catch {
              /* ignore */
            }
          }}
          rec={rec}
          toggleRec={toggleRec}
          openMedia={(kind) => setMedia({ kind })}
          handleSend={handleSend}
          handleStop={handleStop}
          choice={choice}
          setChoice={setChoice}
          sendNow={sendNow}
          queueIt={queueIt}
          injected={injected}
          queue={queue}
          queuePaused={queuePaused}
          setQueuePaused={setQueuePaused}
          removeQueued={(idx) => setQueue((qq) => qq.filter((_, j) => j !== idx))}
        />
        <StatusBar loading={loading} progress={progress} elapsed={elapsed} messages={messages} />
        {media && (
          <MediaPanel
            key={media.kind + (media.exclude ?? '')}
            kind={media.kind}
            initialPrompt={media.prompt}
            excludeId={media.exclude}
            onClose={() => setMedia(null)}
            onResult={(kind, prompt, r) => {
              if (!r.ok || !r.path) return
              const at = Date.now()
              const next: ChatMessage[] = [
                ...messages,
                { role: 'user', content: (kind === 'image' ? 'ولّد صورة: ' : kind === 'video' ? 'ولّد فيديو: ' : 'حوّل لصوت: ') + prompt, at },
                { role: 'assistant', content: encodeMediaMsg({ k: kind, p: r.path, m: r.model ?? '', i: r.modelId ?? '', q: prompt, c: r.color }), at }
              ]
              setMessages(next)
              void persist(next)
            }}
          />
        )}
      </div>
    </div>
  )
}
