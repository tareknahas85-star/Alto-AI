import fs from 'fs'
import OpenAI from 'openai'
import { dataFile } from '../json-store'
import { rotateLogFile } from '../log-rotate'
import { bumpFreeCount } from '../model-health'
import type { OrchestrationPlan } from '../orchestrator'
import { emitStream } from '../progress'

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function streamCompletion(
  client: OpenAI,
  params: { model: string; messages: OpenAI.Chat.ChatCompletionMessageParam[]; temperature: number; max_tokens: number } & Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ content: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; ms: number }> {
  const t0 = Date.now()
  let content = ''
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined
  let emitted = false
  const run = async (withUsage: boolean): Promise<void> => {
    if (/:free$|^openrouter\/free$/.test(String(params.model))) bumpFreeCount()
    const stream: any = await client.chat.completions.create(
      { ...params, stream: true, ...(withUsage ? { stream_options: { include_usage: true } } : {}) } as any,
      { signal }
    )
    for await (const chunk of stream) {
      const d = chunk?.choices?.[0]?.delta?.content
      if (typeof d === 'string' && d) {
        content += d
        emitted = true
        emitStream('chunk', d)
      }
      if (chunk?.usage) usage = chunk.usage
    }
  }
  try {
    await run(true)
  } catch (e) {
    const st = (e as { status?: number }).status
    if (!emitted && (st === 400 || st === 422) && !signal?.aborted) {
      content = ''
      await run(false)
    } else {
      if (emitted) emitStream('reset')
      throw e
    }
  }
  return { content, usage, ms: Date.now() - t0 }
}

export function loggedFailures(): { model: string; reason: string }[] {
  const arr: { model: string; reason: string }[] = []
  const push = arr.push.bind(arr)
  arr.push = (...items): number => {
    try {
      rotateLogFile(dataFile('router.log'))
      fs.appendFileSync(
        dataFile('router.log'),
        items.map((i) => new Date().toISOString() + ' ' + i.model + ' :: ' + i.reason.replace(/\s+/g, ' ')).join('\n') + '\n'
      )
    } catch {
      /* logging is best-effort */
    }
    return push(...items)
  }
  return arr
}

export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal || ms <= 0) return new Promise((r) => setTimeout(r, ms))
  if (signal.aborted) return Promise.resolve()
  return new Promise((r) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      r()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(t)
      r()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function calculateSavedCost(modelUsed: string, _plan: OrchestrationPlan): string {
  void _plan
  if (modelUsed.startsWith('ollama:')) return 'وفرت 100% - موديل محلي على جهازك'
  if (modelUsed.includes(':free')) return 'وفرت 100% - استخدمت موديل مجاني'
  if (modelUsed.includes('flash') || modelUsed.includes('mini')) return 'وفرت ~80% - استخدمت موديل رخيص'
  return 'استخدمت موديل قوي للمهام المعقدة'
}

let preCache: { q: string; at: number; text: string } | null = null

export async function preSearch(input: string): Promise<string> {
  const q = input.replace(/[؟?!.،]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!q) return ''
  if (preCache && preCache.q === q && Date.now() - preCache.at < 120000) return preCache.text
  let res = ''
  try {
    const { webSearch } = await import('../../computer/devtools')
    res = await webSearch(q, 6)
  } catch (e) {
    res = 'Error: ' + String((e as Error).message)
  }
  const text = /^Error|ما لقيت نتائج/.test(res)
    ? ''
    : '\n\nLIVE WEB RESULTS (fetched by the app just now, with each page date). Your memory is outdated for this question: answer ONLY from these results, prefer the newest dated ones, name the date, and say so if they do not answer it:\n' +
      res.slice(0, 6000)
  preCache = { q, at: Date.now(), text }
  return text
}
