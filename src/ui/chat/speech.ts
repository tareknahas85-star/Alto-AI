export type AgentCard = { key: string; engine: string; role: string; last: string; at: number; started: number; n: number }
export const AGENT_TAG = /^\u27e6([^|\u27e7]*)\|([^\u27e7]*)\u27e7\s*([\s\S]*)$/

let speaking: HTMLAudioElement | null = null
let speechToken = 0
let cancelPlay: (() => void) | null = null

export function stopSpeech(): void {
  speechToken++
  if (speaking) {
    speaking.pause()
    speaking = null
  }
  const c = cancelPlay
  cancelPlay = null
  if (c) c()
}

function playUrl(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const a = new Audio(url)
    speaking = a
    let ok = true
    const done = (): void => {
      if (speaking === a) speaking = null
      if (cancelPlay === fin) cancelPlay = null
      resolve(ok)
    }
    const fin = (): void => {
      ok = false
      done()
    }
    cancelPlay = fin
    a.onended = done
    a.onerror = () => {
      ok = false
      done()
    }
    void a.play().catch(() => {
      ok = false
      done()
    })
  })
}

export async function speakText(text: string, h: { onPlay?: () => void; onNote?: (n: string) => void } = {}): Promise<{ ok: boolean; error?: string }> {
  const my = ++speechToken
  const first = await window.api.voice.suaadStart(text)
  if (my !== speechToken) return { ok: true }
  if (first.ok && first.url) {
    h.onPlay?.()
    let cur = first
    while (cur.ok && cur.url && my === speechToken) {
      const pending = cur.id ? window.api.voice.suaadNext(cur.id) : null
      await playUrl(cur.url)
      if (!pending || my !== speechToken) {
        if (cur.id && my !== speechToken) void window.api.voice.suaadStop(cur.id)
        break
      }
      cur = await pending
      if (cur.done) break
    }
    return { ok: true }
  }
  const r = await window.api.voice.speak(text.slice(0, 1200))
  if (my !== speechToken) return { ok: true }
  if (!r.ok || !r.url) return { ok: false, error: r.error ?? 'ما قدرت أقرأ' }
  if (r.note) h.onNote?.(r.note)
  h.onPlay?.()
  await playUrl(r.url)
  return { ok: true }
}

export function playSpeech(text: string, skip: { current: (() => void) | null }): Promise<void> {
  return new Promise((resolve) => {
    skip.current = () => stopSpeech()
    void speakText(text.slice(0, 1200)).finally(() => {
      skip.current = null
      resolve()
    })
  })
}
