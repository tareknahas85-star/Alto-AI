import fs from 'fs'
import type OpenAI from 'openai'
import type { Toolset } from '../../mcp/runtime'
import { takePendingImage } from '../../tools/android-tools'
import { mergeScanIntoReview, scanAppProject } from '../app-scan'
import { deadClaimedPorts } from '../claim-check'
import { installClaimWithoutProof } from '../claim-proof'
import { CODEX_CLI, ENGINE_ORDER, GEMINI_CLI, codexModelOf, geminiLoggedIn, isAgentEngine, runClaudeAgent, runCodexAgent, runGeminiAgent } from '../cli-agent'
import { buildCliPrompt, cliModelAlias, isCliModel, runClaudeCliEx } from '../cli-models'
import { slimOldContext } from '../context-slim'
import { COST_LABEL, costClassOf, getCostPolicy, makeCostGate, orderByCost } from '../cost-policy'
import { CUSTOM_PREFIX, getCustomModel } from '../custom-models'
import { isGoAhead } from '../delegation'
import { effortExtra, getEffort } from '../effort'
import { needsFreshInfo } from '../guidance'
import { lockToHandPick } from '../hand-pick'
import { dataFile } from '../json-store'
import { bumpFreeCount, modelBlockReason, noteModelFailure, noteModelOk, noteRateLimit, rateLimitWaitSec } from '../model-health'
import { isTinyModelId } from '../model-size'
import { isNativeRequest } from '../native-app-route'
import { netNote } from '../net-health'
import { formatPlanPrompt, orchestratorReviewer, resolveModelClient, type OrchestrationPlan } from '../orchestrator'
import { addStage, currentMode, currentSignal, emitAgent, emitProgress, emitStream, injectedSoFar, orchestratorOn, takeInjections } from '../progress'
import { BUILD_TEST_CLAIM, ENDS_WITH_STALL, REFUSES_TOOLS, WEAK_MODEL, hasBuildProof, looksLooping } from '../reply-quality'
import { independentReview, redoNote, repairFromReview, traceOf } from '../review'
import { getRoles } from '../roles'
import { strongPaidModels } from '../router'
import { appendRunLog, quarantineEmptyFragments } from '../run-report'
import { STRONG_WAIT_MAX_SEC, refuseDowngrade, strongRequiredFor } from '../strong-policy'
import { StuckTracker, stuckMessage } from '../stuck-guard'
import { foldSystemPrompt, needsNoSystem, noSystemRole } from '../system-fold'
import { textProtocol, textToolLoop } from '../text-tools'
import { recordEngineRun } from '../usage-log'
import { waitedTotal } from '../wait-clock'
import { buildProject, setRunProject } from '../workspace'
import {
  ACTION_REQ,
  AGENT_HINT,
  CANT_USE_TOOLS,
  PC_HINT,
  VERIFY_HINT,
  attemptFailure,
  capabilityBlock,
  isWeakForActions,
  markNoTools,
  noToolsNow,
  unverifiedClaimWarning
} from './prompts'
import { loggedFailures, preSearch, sleepUnlessAborted, streamCompletion } from './stream'

type CostGate = (model: string) => Promise<{ ok: boolean; reason?: string }>

export type FallbackResult = {
  content: string
  modelUsed: string
  success: boolean
  triedModels: string[]
  toolsUsed?: string[]
  usage?: { promptTokens: number; completionTokens: number; genMs: number; estimated: boolean }
  failures?: { model: string; reason: string }[]
  policyRefused?: boolean
  modelDetail?: string
  effort?: string
  engine?: string
  startedAt?: number
  toolCalls?: { name: string; key: string; out: string }[]
}

const MAX_REPAIR_ROUNDS = 2
const FAST_GEMINI_API_MODEL = 'google/gemini-3.8-flash'
const FAST_Q_MAX_CHARS = 200
const FAST_ACTION_HINT =
  /```|[\\/]|https?:|\.\w{2,4}\b|ملف|مجلد|افتح|اكتب|اعمل|عدّل|عدل|احذف|ثبّت|ثبت|شغّل|شغل|نفّذ|نفذ|ابحث|ارسل|أرسل|create|write|open|run|edit|install|delete|fix|build|deploy|file|folder|code|script/i

function completionStatus(content: string): string {
  if (!/مراجعة مستقلة \(آلية\)/.test(content)) return 'غير مكتمل: ما في مراجعة مستقلة'
  if (/الحكم: FAIL/.test(content)) return 'غير مكتمل: المراجع رفض النتيجة'
  if (/الحكم: PASS/.test(content)) return 'مراجَع (PASS)، لازم فحص يدوي قبل الاعتماد'
  return 'غير متحقق: المراجعة ما رجعت حكم واضح'
}

function fastGeminiRoute(models: string[], userInput: string): string[] {
  const text = (userInput || '').trim()
  if (!models.includes(GEMINI_CLI) || !geminiLoggedIn() || !process.env.GEMINI_API_KEY) return models
  if (!text || text.length > FAST_Q_MAX_CHARS || FAST_ACTION_HINT.test(text)) return models
  return [FAST_GEMINI_API_MODEL, ...models.filter((m) => m !== GEMINI_CLI && m !== FAST_GEMINI_API_MODEL), GEMINI_CLI]
}

function customExecutorFirst(models: string[], toolset?: Toolset | null): string[] {
  const ex = getRoles().executor
  if (ex === 'auto' || !toolset?.defs.length || currentMode()?.kind !== 'auto') return models
  return [ex, ...models.filter((m) => m !== ex)]
}

export async function executeWithFallback(
  models: string[],
  userInput: string,
  plan: OrchestrationPlan,
  systemPrompt?: string,
  toolset?: Toolset | null,
  history: { role: 'user' | 'assistant'; content: string }[] = [],
  opts: { requireTools?: boolean; escalate?: boolean; costGate?: CostGate } = {}
): Promise<FallbackResult> {
  let list = customExecutorFirst(fastGeminiRoute(models, userInput), toolset)
  const isEng = (m: string): boolean => isCliModel(m) || isAgentEngine(m)

  {
    const md0 = currentMode()
    const locked = lockToHandPick(list, {
      executor: getRoles().executor,
      modeKind: md0?.kind,
      modeId: md0?.kind === 'model' ? md0.id : undefined,
      orchestratorOn: orchestratorOn()
    })
    if (locked) list = locked
  }

  const autoPc = !!toolset?.defs.some((d) => (d as { function?: { name?: string } }).function?.name?.startsWith('pc_'))
  if (autoPc) {
    const roleEx = getRoles().executor
    const strongSet = new Set(strongPaidModels())
    const weakId = (m: string): boolean => WEAK_MODEL.test(m.startsWith(CUSTOM_PREFIX) ? (getCustomModel(m.slice(CUSTOM_PREFIX.length))?.model ?? '') : m)
    if (roleEx !== 'auto' && weakId(roleEx)) emitProgress('المنفّذ المختار موديل خفيف: بنحترم اختيارك، والمراجع القوي بيتأكد من النتيجة ويطلب إعادة لو غلط.')
    const md = currentMode()
    const handPick = md?.kind === 'model' ? md.id : ''
    if (handPick && weakId(handPick)) emitProgress('الموديل المختار اسمو بيدل إنو خفيف/مجاني: بنحترم اختيارك، والمراجع بيتأكد من النتيجة.')
    const strongOnly = list.filter(
      (m) =>
        m === roleEx ||
        (!!handPick && m === handPick) ||
        isCliModel(m) ||
        isAgentEngine(m) ||
        costClassOf(m, isEng) === 'free' ||
        strongSet.has(m) ||
        (m.startsWith(CUSTOM_PREFIX) && !WEAK_MODEL.test(getCustomModel(m.slice(CUSTOM_PREFIX.length))?.model ?? 'flash'))
    )
    if (!strongOnly.length) {
      return {
        content:
          '❌ ما في موديل مناسب لتنفيذ مهمة بناء بأدوات الجهاز (الباقي بس موديلات مجانية أو خفيفة متل Flash وapinex، وهدول ما بينفّذوا بثقة). اختار من قائمة المنفّذ موديل Claude/GPT أو Gemini Pro وأعد الطلب.',
        modelUsed: 'none',
        success: false,
        triedModels: []
      }
    }
    list = strongOnly
    const withTools = list.filter((m) => !noToolsNow(m))
    if (withTools.length) list = [...withTools, ...list.filter((m) => noToolsNow(m))]
    try {
      fs.appendFileSync(dataFile('router.log'), new Date().toISOString() + ' PC-ORDER :: ' + list.join(' << ') + '\n')
    } catch {
      /* optional log */
    }
  }

  const md2 = currentMode()
  const exemptIds = new Set<string>([...(getRoles().executor !== 'auto' ? [getRoles().executor] : []), ...(md2?.kind === 'model' ? [md2.id] : [])])
  list = [...list.filter((m) => exemptIds.has(m)), ...orderByCost(list.filter((m) => !exemptIds.has(m)), isEng)]
  const costGate = makeCostGate({
    exempt: exemptIds,
    engine: isEng,
    policy: getCostPolicy(buildProject()?.path),
    ask: async (m) => {
      const { askPaidKey } = await import('../../computer/control')
      const real = m.startsWith(CUSTOM_PREFIX) ? (getCustomModel(m.slice(CUSTOM_PREFIX.length))?.model ?? m) : m
      return askPaidKey(
        'الخيارات المجانية والحساب الشخصي ما كمّلوا المهمة. بدك أكمل بمفتاح مدفوع؟',
        'الموديل الجاي: ' +
          real +
          ' (مفتاح API). ممكن يسحب من رصيدك. إذا رفضت بيوقف هون والحالة محفوظة بملفات المشروع، وبتقدر بعدها تختار أنت أي موديل مجاني/مدفوع من قائمة «الموديل» أو تستنى المجاني يرجع (3:00 صباحاً بتوقيت دمشق) وتكمّل.'
      )
    }
  })

  const planHint = orchestratorOn() ? formatPlanPrompt(plan) : ''
  const sysWithPlan = (systemPrompt || '') + planHint
  const r = await executeWithFallbackInner(list, userInput, plan, sysWithPlan, toolset, history, { ...opts, costGate })

  if (autoPc && r.success) {
    try {
      const dead = await deadClaimedPorts(r.content)
      if (dead.length) {
        r.content =
          '❌ تحقق البرنامج (مو من الموديل): الرد بيذكر ' + dead.map((p) => 'localhost:' + p).join('، ') + ' بس ما في أي سيرفر شغّال عليه فعلياً. اعتبر الرد غير مؤكد.\n\n' + r.content
        r.failures = [...(r.failures || []), ...dead.map((p) => ({ model: r.modelUsed, reason: 'ادّعى سيرفر شغّال على البورت ' + p + ' وهو مسكّر' }))]
      }
    } catch {
      /* best-effort */
    }
  }

  if (r.success && r.startedAt && r.modelUsed && !(r.engine ?? '').startsWith('cli:')) {
    recordEngineRun(r.modelUsed, (Date.now() - r.startedAt) / 60000)
  }

  try {
    const action = !!(toolset?.defs.length || opts.requireTools)
    const fails = r.failures || []
    const who = r.engine || r.modelUsed
    const longRun = !!who && !!r.startedAt && Date.now() - r.startedAt > 8 * 60 * 1000
    const rmode = currentMode()?.kind
    const reviewAllowed = rmode === 'auto' || rmode === 'council' || orchestratorOn()
    if (action && r.success && reviewAllowed && (longRun || autoPc || plan.reviewRequired) && who) {
      const ctx = {
        signal: currentSignal(),
        emit: emitProgress,
        effort: getEffort(),
        cwd: buildProject()?.path,
        reviewer: orchestratorOn() ? orchestratorReviewer() : undefined,
        trace: traceOf(r.toolCalls)
      }
      const reviewT0 = Date.now()
      const priorAsk = (history ?? [])
        .filter((m) => m.role === 'user')
        .slice(-5, -1)
        .map((m) => String(m.content ?? '').slice(0, 700))
        .join('\n---\n')
      const reviewTask = priorAsk
        ? userInput + '\n\n[EARLIER USER MESSAGES in this conversation, oldest first; the requirements (links, reference, exact-copy demands) may be here]:\n' + priorAsk
        : userInput
      const wantNative = isNativeRequest(reviewTask)
      let scan = ctx.cwd ? scanAppProject(ctx.cwd, r.startedAt ?? 0, wantNative) : null
      if (scan?.text) ctx.trace = (ctx.trace + '\n\n' + scan.text).slice(-18000)
      let rv = await independentReview(who, reviewTask, r.content, ctx)
      if (rv) rv = mergeScanIntoReview(rv, scan)
      const canRepair = who.startsWith('cli:') || isCliModel(who) || isAgentEngine(who)
      let rounds = 0
      for (let round = 1; rv && rv.verdict === 'FAIL' && rv.findings > 0 && round <= MAX_REPAIR_ROUNDS; round++) {
        if (canRepair) {
          const fx = await repairFromReview(who, userInput, rv, ctx)
          if (!fx) break
          r.content = r.content + '\n\n[تصليح بعد المراجعة]\n' + fx.text
        } else {
          emitProgress('المراجع رفض النتيجة، المنفّذ بيعيد الشغل (' + round + '/' + MAX_REPAIR_ROUNDS + ')')
          const redo = await executeWithFallbackInner(list, userInput + redoNote(rv), plan, sysWithPlan, toolset, history, { ...opts, costGate })
          if (!redo.success) break
          r.content = redo.content
          r.toolCalls = redo.toolCalls
          r.toolsUsed = redo.toolsUsed
        }
        rounds = round
        ctx.trace = traceOf(r.toolCalls)
        scan = ctx.cwd ? scanAppProject(ctx.cwd, r.startedAt ?? 0, wantNative) : null
        if (scan?.text) ctx.trace = (ctx.trace + '\n\n' + scan.text).slice(-18000)
        rv = mergeScanIntoReview((await independentReview(who, reviewTask, r.content, ctx)) ?? rv, scan)
      }
      addStage('مراجعة مستقلة', Date.now() - reviewT0)
      if (scan?.isAndroid) r.content += '\n\n---\nفحص البرنامج الفعلي لملفات المشروع (مو من الموديل):\n' + scan.text.replace(/^APP SCAN[^\n]*\n/, '')
      if (rv) {
        const top = rv.text
          .split('\n')
          .filter((l) => /^\s*FINDING\s*\[high\]/i.test(l))
          .slice(0, 3)
          .map((l) => '• ' + l.replace(/^\s*FINDING\s*\[high\]:?\s*/i, '').split('| evidence')[0].trim().slice(0, 170))
        r.content +=
          '\n\n---\nمراجعة مستقلة (' +
          rv.reviewer +
          (rv.independent ? '' : '، مو مستقل') +
          '): ' +
          (rv.verdict === 'FAIL' ? '❌ فشل' : rv.verdict === 'PASS' ? '✅ نجح' : '❓ غير محسوم') +
          ' — ' +
          rv.findings +
          ' ملاحظة (' +
          rv.high +
          ' خطيرة)' +
          (rounds ? ' — بعد ' + rounds + ' دورة تصليح' : !canRepair && rv.verdict === 'FAIL' ? ' — بدون تصليح تلقائي (المنفّذ ما عنده أدوات)' : '') +
          (top.length ? '\n' + top.join('\n') : '') +
          (rv.skipped?.length ? '\n⚠️ مراجع ما اشتغل قبلو: ' + rv.skipped.slice(0, 2).join(' | ') : '')
        if (rv.verdict === 'FAIL' && rv.findings === 0 && rv.high === 0) {
          r.failures = [...(r.failures || []), { model: rv.reviewer, reason: 'المراجعة المستقلة ما حسمت (فشل بدون ملاحظات واضحة)' }]
          r.content = 'ℹ️ المراجعة المستقلة ما قدرت تحسم (رجّعت "فشل" بدون ولا ملاحظة واضحة)، فما عملت تصليح تلقائي. راجع الرد بنفسك.\n\n' + r.content
        } else if (rv.verdict === 'FAIL' || rv.high > 0) {
          r.failures = [...(r.failures || []), { model: rv.reviewer, reason: 'المراجعة المستقلة: ' + rv.verdict + ' (' + rv.high + ' خطيرة)' }]
          r.content = '⚠️ تنبيه من البرنامج: المراجعة المستقلة فشّلت هالرد. أي "تم" أو "جاهز 100%" بالرد غير مؤكد، والتفاصيل بآخر الرد.\n\n' + r.content
        }
      }
    }
    const proj = action && r.success ? buildProject() : null
    if (proj && r.startedAt && fs.existsSync(proj.path)) {
      const moved = quarantineEmptyFragments(proj.path, r.startedAt)
      if (!longRun) {
        if (moved.length) r.content += '\n\n(نُقل ' + moved.length + ' ملف فاضي بأسماء شظايا للحجر: ' + moved.join(', ') + ')'
        return r
      }
      const mins = Math.round((Date.now() - r.startedAt) / 60000)
      const log =
        '## سجل التشغيل الآلي (من البرنامج مو من الموديل)\n' +
        '- حالة الإنجاز: ' +
        completionStatus(r.content) +
        '\n' +
        '- المدة الفعلية: ' +
        mins +
        ' دقيقة\n' +
        '- المحرّك اللي أنهى: ' +
        (r.modelDetail || r.engine || r.modelUsed) +
        '\n' +
        '- تحويلات/فشل (' +
        (r.failures || []).length +
        '):\n' +
        ((r.failures || []).slice(-10).map((x) => '  - ' + x.model + ': ' + x.reason.replace(/\s+/g, ' ').slice(0, 160)).join('\n') || '  - ما في') +
        '\n' +
        '- ملفات فاضية بأسماء شظايا نُقلت لـ _zero-byte-quarantine: ' +
        (moved.length ? moved.join(', ') : 'ما في') +
        '\n'
      const where = appendRunLog(proj.path, log)
      if (where) r.content += '\n\n(السجل الآلي انضاف لـ ' + where + (moved.length ? '، ونُقل ' + moved.length + ' ملف فاضي للحجر' : '') + ')'
    }
    void fails
  } catch {
    /* report is best-effort */
  }
  return r
}

async function executeWithFallbackInner(
  models: string[],
  userInput: string,
  plan: OrchestrationPlan,
  systemPrompt?: string,
  toolset?: Toolset | null,
  history: { role: 'user' | 'assistant'; content: string }[] = [],
  opts: { requireTools?: boolean; escalate?: boolean; costGate?: CostGate } = {}
): Promise<FallbackResult> {
  const orClient = resolveModelClient('openrouter/free').client
  const triedModels: string[] = []
  const isEng0 = (m: string): boolean => isCliModel(m) || isAgentEngine(m)
  const toolsUsed: string[] = []
  const signal = currentSignal()
  const failures: { model: string; reason: string }[] = loggedFailures()
  setRunProject(currentMode()?.kind === 'auto' ? userInput : '')

  const isStaleCustom = (m: string): boolean => m.startsWith(CUSTOM_PREFIX) && !getCustomModel(m.slice(CUSTOM_PREFIX.length))
  const queue = models.filter((m) => !isStaleCustom(m))
  const strongRequired = strongRequiredFor(!!plan.allowWeaker, plan.complexity, !!opts.requireTools)
  const strongSet = new Set(strongPaidModels())
  const isStrongOrTrusted = (m: string): boolean => strongSet.has(m) || isCliModel(m) || m.startsWith(CUSTOM_PREFIX)
  const strongInList = queue.filter(isStrongOrTrusted)
  let policyWaited = false
  let strongBlocked = false
  let handoff = ''
  let modelDetail = ''
  let effortApplied = ''
  const mkHandoff = (model: string, why: string, calls: { key: string; out: string }[]): string =>
    '\n\nHANDOFF: a previous model (' +
    model +
    ') worked on this request and did not finish (' +
    why +
    '). Actions it ran (some may already have taken effect, check before repeating): ' +
    calls
      .slice(-8)
      .map((c) => c.key.slice(0, 160) + ' => ' + c.out.slice(0, 160).replace(/\s+/g, ' '))
      .join(' | ') +
    '. Continue from the current state and finish the job.'
  let lastFailed: { content: string; model: string; reason: string } | null = null
  let freeLimitNoted = false
  let weakSkipped = false
  let strongFailed = false
  const MAX_INCOMPLETE = 4
  const MAX_CHAIN_MS = 25 * 60 * 1000
  const chainStart = Date.now()

  try {
    fs.appendFileSync(
      dataFile('router.log'),
      new Date().toISOString() +
        ' CHAIN :: in=' +
        models.length +
        ' [' +
        models.slice(0, 4).join(' << ') +
        '] mode=' +
        (currentMode()?.kind ?? '-') +
        ' tools=' +
        (toolset?.defs.length ?? 0) +
        ' queue=' +
        queue.length +
        ' [' +
        queue.slice(0, 6).join(' << ') +
        ']' +
        (queue.length > 6 ? ' ...' : '') +
        '\n'
    )
  } catch {
    /* optional */
  }

  while (queue.length) {
    const model = queue.shift() as string
    const incompleteN = failures.filter((f) => f.reason.startsWith('ما كمّل المهمة')).length
    if (lastFailed && (incompleteN >= MAX_INCOMPLETE || Date.now() - chainStart > MAX_CHAIN_MS)) {
      const mins = Math.round((Date.now() - chainStart) / 60000)
      failures.push({ model: 'وقفنا', reason: incompleteN + ' محاولات ما اكتملت خلال ' + mins + ' دقيقة، وقفنا بدل ما نكمّل السلسلة كلها. أعد المحاولة بموديل/محرّك بتختارو بإيدك، الحالة محفوظة بملفات المشروع.' })
      emitProgress('وقفنا بعد ' + incompleteN + ' محاولات ما اكتملت (' + mins + ' دقيقة)')
      break
    }

    if (strongRequired) {
      const busy = strongInList.filter((m) => rateLimitWaitSec(m) > 0 || failures.some((f) => f.model === m))
      if (refuseDowngrade(model, strongInList, busy, isStrongOrTrusted(model))) {
        const cooling = busy.filter((m) => rateLimitWaitSec(m) > 0)
        const waitSec = cooling.length ? Math.max(...cooling.map((m) => rateLimitWaitSec(m))) : 0
        if (!policyWaited && cooling.length === busy.length && waitSec > 0 && waitSec <= STRONG_WAIT_MAX_SEC) {
          policyWaited = true
          emitProgress('الموديلات القوية مشغولة، بنستنى ' + waitSec + ' ثانية ونرجع لها')
          await sleepUnlessAborted(waitSec * 1000, signal)
          if (signal?.aborted) break
          queue.unshift(...cooling)
          queue.push(model)
          continue
        }
        failures.push({ model, reason: 'موديل أضعف، ما نزلنا له: الطلب معقد والموديلات القوية مشغولة' })
        strongBlocked = true
        continue
      }
    }

    if (strongFailed && model.startsWith(CUSTOM_PREFIX)) {
      failures.push({ model, reason: 'تخطّيناه عمداً: المحرّكات القوية فشلت بنص مهمة تنفيذ طويلة، وموديل custom ما بيكمّلها لأنو خرّب شغل سابق. أعد المحاولة لما ترجع المحرّكات القوية (الحالة محفوظة بملفات المشروع و STATE.md).' })
      continue
    }

    const blocked = modelBlockReason(model)
    if (blocked === 'rate-limited') {
      failures.push({ model, reason: 'مشغول مؤقتاً (حد المزوّد)، ما جرّبناه لحد ما يخلص التبريد بعد ' + rateLimitWaitSec(model) + ' ثانية' })
      continue
    }
    if (blocked) {
      if (blocked === 'free-daily-limit' && !freeLimitNoted) {
        freeLimitNoted = true
        failures.push({ model: 'OpenRouter (مجاني)', reason: 'حد الطلبات المجانية اليومي خلص، البرنامج بيتخطى الموديلات المجانية لحد نص الليل UTC (بيفتح فوراً إذا ضفت 10$ رصيد على OpenRouter)' })
        emitProgress('الحد المجاني اليومي خلص — بتخطى الموديلات المجانية')
      }
      continue
    }

    const realId = model.startsWith(CUSTOM_PREFIX) ? getCustomModel(model.slice(CUSTOM_PREFIX.length))?.model ?? model : model
    if (toolset?.defs.length && isTinyModelId(realId)) {
      failures.push({ model, reason: 'موديل صغير (أقل من 4B) ما بيمسك الأدوات، تخطّيناه (الموديلات الصغيرة بس للأوامر البسيطة بدون أدوات، مو للشغل الحقيقي)' })
      continue
    }

    if ((toolset?.defs.length || opts.requireTools) && models.length > 1 && !isCliModel(model) && model !== getRoles().executor && costClassOf(model, isEng0) !== 'free' && isWeakForActions(model)) {
      failures.push({ model, reason: 'موديل ضعيف لمهام التنفيذ، تخطّيناه عمداً (ما بنخلي مهمة تنفيذ تنزل لموديل ما بيمسك الأدوات)' })
      weakSkipped = true
      continue
    }

    if (opts.costGate) {
      const g = await opts.costGate(model)
      if (!g.ok) {
        failures.push({ model, reason: g.reason ?? 'مفتاح مدفوع: ما انسمح' })
        continue
      }
    }

    triedModels.push(model)
    try {
      emitProgress('يجرّب: ' + (model.startsWith(CUSTOM_PREFIX) ? (getCustomModel(model.slice(CUSTOM_PREFIX.length))?.model ?? model) : model) + ' · ' + COST_LABEL[costClassOf(model, isEng0)])
      if (isCliModel(model)) {
        const t0 = Date.now()
        const alias = cliModelAlias(model)
        if (isAgentEngine(model) && (toolset?.defs.length || opts.requireTools)) {
          const engProg: string[] = []
          let engHandoff = ''
          const runEngine = (m: string): Promise<{ text: string; model?: string; tools: string[] }> => {
            const p = buildCliPrompt(undefined, history, userInput)
            if (currentMode()?.kind === 'auto') setRunProject(userInput)
            const proj = buildProject()
            const projDir = proj && fs.existsSync(proj.path) ? proj.path : undefined
            const base = {
              signal,
              cwd: projDir,
              system:
                (systemPrompt || '') +
                handoff +
                engHandoff +
                (projDir ? '\n\nPROJECT FOLDER (the only folder for this task: every file you read or write must be inside it; never use any other folder, and never create a new folder with the project name elsewhere): ' + projDir : ''),
              onProgress: (t: string): void => {
                engProg.push(t)
                if (engProg.length > 30) engProg.shift()
                emitAgent(m, 'منفّذ', t)
              }
            }
            return m === CODEX_CLI || codexModelOf(m)
              ? runCodexAgent(p, { ...base, model: codexModelOf(m) })
              : m === GEMINI_CLI
                ? runGeminiAgent(p, base)
                : runClaudeAgent(p, { ...base, model: m === model ? alias : undefined, effort: getEffort() })
          }

          let ar: { text: string; model?: string; tools: string[] } | null = null
          const roleExec = getRoles().executor
          const pickedByHand = currentMode()?.kind === 'model' && isAgentEngine(model)
          const execEngine = !pickedByHand && roleExec !== 'auto' && isAgentEngine(roleExec) ? roleExec : model
          let usedEng = execEngine
          let lastErr: unknown = null
          for (const eng of [execEngine, ...ENGINE_ORDER.filter((e) => e !== execEngine && !(e === 'cli:claude' && model.startsWith('cli:claude')))]) {
            try {
              if (eng !== model) emitProgress('جرّب محرّك تاني: ' + eng)
              ar = await runEngine(eng)
              usedEng = eng
              break
            } catch (e) {
              lastErr = e
              if (signal?.aborted) throw e
              failures.push({ model: eng, reason: String((e as Error).message).slice(0, 140) })
              engHandoff =
                '\n\nHANDOFF (engine switch): the previous engine (' +
                eng +
                ') stopped (' +
                String((e as Error).message).slice(0, 100) +
                ') in the middle of this same task. Its changes may already be on disk. FIRST read STATE.md in the project folder (if present) and inspect the real files; then continue from there. Do NOT restart from scratch and do NOT rewrite or shrink existing documents. Its last activity: ' +
                engProg
                  .slice(-12)
                  .map((x) => x.slice(0, 140).replace(/\s+/g, ' '))
                  .join(' | ') +
                '.'
            }
          }
          if (!ar) {
            handoff += engHandoff
            strongFailed = true
            throw lastErr instanceof Error ? lastErr : new Error('كل المحرّكات فشلت')
          }
          if (ar.model) modelDetail = ar.model
          toolsUsed.push(...ar.tools)
          emitStream('chunk', ar.text)
          return {
            content: ar.text,
            modelUsed: model,
            modelDetail,
            engine: usedEng,
            startedAt: t0,
            effort: getEffort() === 'auto' ? '' : getEffort(),
            success: true,
            triedModels,
            toolsUsed,
            failures,
            usage: { promptTokens: 0, completionTokens: Math.ceil(ar.text.length / 3.5), genMs: Date.now() - t0, estimated: true }
          }
        }

        const hasPc = !!toolset?.defs.some((d) => (d as { function?: { name?: string } }).function?.name?.startsWith('pc_'))
        const sysBase = (systemPrompt || '') + VERIFY_HINT + (hasPc ? PC_HINT + AGENT_HINT : '') + handoff
        if (toolset?.defs.length) {
          const sys = sysBase + capabilityBlock(model, toolset, false) + textProtocol(toolset)
          const r = await textToolLoop({
            toolset,
            maxRounds: hasPc ? 40 : 8,
            onTool: (n) => {
              emitProgress('أداة: ' + n)
              toolsUsed.push(n)
            },
            call: async (p) => {
              const r1 = await runClaudeCliEx(buildCliPrompt(undefined, history, userInput + p), signal, alias, 180000, getEffort(), sys)
              if (r1.model) modelDetail = r1.model
              return r1.text
            }
          })
          effortApplied = getEffort() === 'auto' ? '' : getEffort()
          let text = r.content
          const why = attemptFailure(r.calls, r.capHit, text, unverifiedClaimWarning(model, userInput, text, toolsUsed, toolset, false, false, history))
          if (why) {
            failures.push({ model, reason: 'ما كمّل المهمة (' + why + ')' })
            lastFailed = { content: text, model, reason: why }
            if (queue.length && opts.escalate !== false) {
              queue.sort((a, b) => Number(/claude/i.test(b)) - Number(/claude/i.test(a)))
              handoff = mkHandoff(model, why, r.calls)
              emitProgress('صعّد من ' + model + ' لموديل تاني: ' + why)
              continue
            }
            text = '⚠️ المهمة ما اكتملت (' + why + '). ما تعتمد على أي "تم" فيها.\n\n' + text
          }
          emitStream('chunk', text)
          return {
            content: text,
            modelUsed: model,
            modelDetail,
            effort: effortApplied,
            success: true,
            triedModels,
            toolsUsed,
            failures,
            usage: { promptTokens: 0, completionTokens: Math.ceil(text.length / 3.5), genMs: Date.now() - t0, estimated: true }
          }
        }

        const r0 = await runClaudeCliEx(buildCliPrompt(undefined, history, userInput), signal, alias, 180000, getEffort(), sysBase + capabilityBlock(model, null, false, true))
        const text = r0.text
        if (r0.model) modelDetail = r0.model
        effortApplied = getEffort() === 'auto' ? '' : getEffort()
        emitStream('chunk', text)
        const cliWarn = unverifiedClaimWarning(model, userInput, text, toolsUsed, null, false, true, history)
        return {
          content: cliWarn ? cliWarn + '\n\n' + text : text,
          modelUsed: model,
          modelDetail,
          effort: effortApplied,
          success: true,
          triedModels,
          toolsUsed,
          failures,
          usage: { promptTokens: 0, completionTokens: Math.ceil(text.length / 3.5), genMs: Date.now() - t0, estimated: true }
        }
      }

      let pt = 0
      let ct = 0
      let gen = 0
      let usageSeen = false
      const { client, modelId, route, isLocal } = resolveModelClient(model)
      let extra = effortExtra(modelId, route)
      if (isLocal) extra = { ...extra, reasoning_effort: 'none' }
      if (!model.startsWith(CUSTOM_PREFIX)) modelDetail = modelId
      effortApplied = Object.keys(extra).length ? getEffort() : ''
      const isEffortErr = (e: unknown): boolean => Object.keys(extra).length > 0 && [400, 422].includes((e as { status?: number })?.status ?? 0)
      let viaOr = false
      const chat = async (params: Record<string, unknown>): Promise<OpenAI.Chat.ChatCompletion> => {
        if (viaOr) return (await orClient.chat.completions.create({ ...params, model } as never, { signal })) as OpenAI.Chat.ChatCompletion
        if (route === 'openrouter' && (model.endsWith(':free') || model === 'openrouter/free')) bumpFreeCount()
        try {
          return (await client.chat.completions.create({ ...(noSystemRole.has(model) ? foldSystemPrompt(params) : params), ...extra } as never, { signal })) as OpenAI.Chat.ChatCompletion
        } catch (e) {
          if (needsNoSystem(e instanceof Error ? e.message : String(e)) && !noSystemRole.has(model)) {
            noSystemRole.add(model)
            return (await client.chat.completions.create({ ...foldSystemPrompt(params), ...extra } as never, { signal })) as OpenAI.Chat.ChatCompletion
          }
          if (route === 'gemini' && [400, 404].includes((e as { status?: number })?.status ?? 0) && !isEffortErr(e)) {
            viaOr = true
            extra = {}
            effortApplied = ''
            return (await orClient.chat.completions.create({ ...params, model } as never, { signal })) as OpenAI.Chat.ChatCompletion
          }
          if (!isEffortErr(e)) throw e
          extra = {}
          effortApplied = ''
          return (await client.chat.completions.create(params as never, { signal })) as OpenAI.Chat.ChatCompletion
        }
      }

      let toolsRejected = noToolsNow(model) && !!toolset?.defs.length
      let textMode = false
      const baseSystem =
        (systemPrompt || 'You are a helpful assistant.') +
        VERIFY_HINT +
        (toolset?.defs.some((d) => (d as { function?: { name?: string } }).function?.name?.startsWith('pc_')) ? PC_HINT + AGENT_HINT : '') +
        handoff
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        {
          role: 'system',
          content:
            baseSystem +
            capabilityBlock(model, toolset, toolsRejected) +
            `\n\nIDENTITY (set by the app, authoritative): this turn you are running as the model "${modelId}" inside the Alto AI app. If asked which model you are, answer with exactly this name. Never claim to be another model or company, and do not guess your identity from files or logs.`
        },
        ...history.map((h) => ({ role: h.role, content: h.content }) as OpenAI.Chat.ChatCompletionMessageParam),
        {
          role: 'user',
          content:
            userInput +
            (injectedSoFar().length ? '\n\n[ADDITIONAL INSTRUCTIONS THE USER SENT WHILE THIS TASK WAS RUNNING. They are part of the task, do them too]\n' + injectedSoFar().join('\n---\n') : '')
        }
      ]
      let useTools = !!toolset?.defs.length && !toolsRejected
      let content = ''
      let capHit = true
      let emptyNudges = 0
      let lengthNudges = 0
      const calls_: { name: string; key: string; out: string }[] = []
      const pcMode = !!toolset?.defs.some((d) => (d as { function?: { name?: string } }).function?.name?.startsWith('pc_'))
      let attemptStart = Date.now()
      let waitBase = waitedTotal()
      const activeMs = (): number => Date.now() - attemptStart - (waitedTotal() - waitBase)
      let resumes = 0
      const stuck = new StuckTracker()
      let lastProofAt = -1
      let wrapNudges = 0

      for (let round = 0; round < (pcMode ? 40 : 8); round++) {
        if (pcMode && useTools && calls_.length && resumes < 4 && (round >= 39 || activeMs() > 15 * 60 * 1000)) {
          resumes++
          round = 0
          attemptStart = Date.now()
          waitBase = waitedTotal()
          emitProgress('خلصت جولات/وقت هالدفعة، عم كمّل تلقائياً من وين وقفت (' + resumes + '/4)')
          try {
            fs.appendFileSync(dataFile('router.log'), new Date().toISOString() + ' ' + model + ' :: كمّل تلقائياً بعد نهاية الدفعة (' + resumes + '/4, أدوات=' + calls_.length + ')\n')
          } catch {
            /* ignore */
          }
          for (const m of messages) {
            if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 1500) {
              m.content = m.content.slice(0, 700) + ' …[shortened by the app to save context]… ' + m.content.slice(-500)
            }
          }
          messages.push({
            role: 'user',
            content:
              '[APP: the step/time budget of this batch ended. Continue from the CURRENT state and do NOT redo finished work. First check what already exists (files, builds, test results), then finish the remaining items of the original request, verify them with tools, and give the final honest summary.]'
          })
        }
        if (pcMode && activeMs() > 15 * 60 * 1000) {
          emitProgress('وصلنا للحد الزمني (15 دقيقة) لهالمحاولة، بوقّف وبعطيك التقرير')
          break
        }
        if (!useTools && toolset?.defs.length) {
          textMode = true
          const pre = needsFreshInfo(userInput) ? await preSearch(userInput) : ''
          const sys = baseSystem + capabilityBlock(model, toolset, false) + textProtocol(toolset) + pre
          const r = await textToolLoop({
            toolset,
            maxRounds: pcMode ? 40 : 8,
            onTool: (n) => {
              emitProgress('أداة: ' + n)
              toolsUsed.push(n)
            },
            call: async (p) => {
              const t1 = Date.now()
              const c = await chat({
                model: modelId,
                messages: [
                  { role: 'system', content: sys },
                  ...history.map((h) => ({ role: h.role, content: h.content }) as OpenAI.Chat.ChatCompletionMessageParam),
                  { role: 'user', content: userInput + p }
                ],
                temperature: 0.4,
                max_tokens: pcMode ? 8192 : 4000
              })
              gen += Date.now() - t1
              if (c.usage) {
                usageSeen = true
                pt += c.usage.prompt_tokens ?? 0
                ct += c.usage.completion_tokens ?? 0
              }
              return c.choices[0]?.message?.content || ''
            }
          })
          content = r.content
          capHit = r.capHit
          calls_.push(...r.calls)
          break
        }
        if (!useTools) {
          let r: { content: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; ms: number }
          try {
            r = await streamCompletion(client, { model: modelId, messages, temperature: 0.7, max_tokens: 1000, ...extra }, signal)
          } catch (e) {
            if (!isEffortErr(e)) throw e
            extra = {}
            effortApplied = ''
            r = await streamCompletion(client, { model: modelId, messages, temperature: 0.7, max_tokens: 1000 }, signal)
          }
          gen += r.ms
          if (r.usage) {
            usageSeen = true
            pt += r.usage.prompt_tokens ?? 0
            ct += r.usage.completion_tokens ?? 0
          }
          content = r.content
          capHit = false
          break
        }

        const injected = takeInjections()
        if (injected.length) {
          messages.push({
            role: 'user',
            content: '[NEW MESSAGE FROM THE USER, received while you were working. Take it into account now, adjust the plan if needed, and keep going with the current work]\n' + injected.join('\n---\n')
          })
          emitProgress('وصلت رسالة جديدة منك أثناء الشغل، عم آخدها بالاعتبار')
        }
        if (pcMode) slimOldContext(messages as never)
        let completion: OpenAI.Chat.ChatCompletion
        const t0 = Date.now()
        try {
          completion = await chat({
            model: modelId,
            messages,
            temperature: 0.7,
            max_tokens: pcMode ? 8192 : 4000,
            ...(useTools && toolset ? { tools: toolset.defs } : {})
          })
        } catch (err) {
          const status = (err as { status?: number }).status
          if (useTools && round === 0 && (status === 400 || status === 404 || status === 422)) {
            useTools = false
            toolsRejected = true
            markNoTools(model, (err as { message?: string })?.message ?? '')
            failures.push({ model, reason: 'ما بيدعم function calling — البرنامج بيشغّل الأدوات عنو' })
            round--
            continue
          }
          throw err
        }
        gen += Date.now() - t0
        if (completion.usage) {
          usageSeen = true
          pt += completion.usage.prompt_tokens ?? 0
          ct += completion.usage.completion_tokens ?? 0
        }
        const msg = completion.choices[0]?.message
        const calls = (msg?.tool_calls ?? []).filter((c) => c.type === 'function') as {
          id: string
          type: 'function'
          function: { name: string; arguments: string }
        }[]
        if (useTools && toolset && msg && calls.length) {
          messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls })
          let stuckMsg = ''
          for (const c of calls) {
            let args: Record<string, unknown> = {}
            try {
              args = JSON.parse(c.function.arguments || '{}')
            } catch {
              /* keep empty */
            }
            emitProgress('أداة: ' + c.function.name)
            toolsUsed.push(c.function.name)
            const tSecs = Number(args.timeout_seconds) || 0
            const toolCap = /^(pc_run|pc_job_)/.test(c.function.name) ? 1_900_000 : tSecs > 0 ? Math.min(1_900_000, tSecs * 1000 + 60_000) : 180_000
            let wdTimer: ReturnType<typeof setTimeout> | undefined
            const out = await Promise.race([
              toolset.call(c.function.name, args),
              new Promise<string>((resolve) => {
                wdTimer = setTimeout(
                  () => resolve(`Error: الأداة ${c.function.name} علّقت أكتر من ${Math.round(toolCap / 1000)} ثانية وتوقفت. ضيّق المدخلات (مسار/نمط أصغر) أو جرّب أداة تانية.`),
                  toolCap
                )
              })
            ]).finally(() => {
              if (wdTimer) clearTimeout(wdTimer)
            })
            calls_.push({ name: c.function.name, key: c.function.name + JSON.stringify(args), out })
            if (pcMode) {
              const sv = stuck.note(out)
              if (sv.level !== 'ok' && sv.sig) {
                stuckMsg = stuckMessage(sv.level, sv.sig, sv.count ?? 0)
                emitProgress(sv.level === 'stop' ? 'نفس الفشل تكرر ' + sv.count + ' مرات — طلبت منو يوقف ويقول الحقيقة' : 'نفس الفشل تكرر ' + sv.count + ' مرات — طلبت منو يغيّر الطريقة')
              }
            }
            messages.push({ role: 'tool', tool_call_id: c.id, content: out })
          }
          if (stuckMsg) messages.push({ role: 'user', content: stuckMsg })
          if (pcMode) {
            if (hasBuildProof(calls_.slice(-calls.length))) lastProofAt = calls_.length
            else if (lastProofAt >= 0 && wrapNudges < 2 && calls_.length - lastProofAt >= 8) {
              wrapNudges++
              lastProofAt = calls_.length
              messages.push({
                role: 'user',
                content:
                  '[APP: a build/test command already passed earlier in this task and you keep making extra calls. If every item of the original request is done, STOP calling tools now and write the final short summary (what was built, test result, how to run it). Only continue if an item of the request is still really missing or something truly failed.]'
              })
            }
          }
          const shot = takePendingImage()
          if (shot) messages.push({ role: 'user', content: [{ type: 'text', text: 'Current Android screen:' }, { type: 'image_url', image_url: { url: shot } }] })
          continue
        }

        if (useTools && lengthNudges < 4 && completion.choices[0]?.finish_reason === 'length' && !calls.length) {
          lengthNudges++
          emitProgress('الرد انقطع من الطول، عم أطلب منو يكتب على دفعات أصغر')
          if ((msg?.content ?? '').trim()) messages.push({ role: 'assistant', content: msg?.content ?? '' })
          messages.push({
            role: 'user',
            content:
              'Your last reply was cut off by the output length limit, so nothing from it was saved. Continue the task in SMALLER steps: write each file in pieces of at most ~150 lines (create the file with the first piece, then append the next pieces with your tools), run commands separately, and never put a whole large file in one reply. Do not repeat work that already succeeded: check with your tools what exists, then continue.'
          })
          continue
        }

        if (useTools && emptyNudges < 2 && !(msg?.content ?? '').trim()) {
          emptyNudges++
          emitProgress(calls_.length ? 'رد فاضي بعد الأدوات، عم أطلب منو يكمّل' : 'رد فاضي من أول خطوة، عم أعيد الطلب')
          messages.push({
            role: 'user',
            content: calls_.length
              ? 'Your last turn was empty. If the task is not finished, continue it with your tools. If it is finished, write the final answer for the user now: what was really done (from the tool results) and what is left.'
              : 'Your last turn was empty. Do the task now: use your tools to do it, or write the answer.'
          })
          continue
        }

        content = msg?.content || ''
        capHit = false
        break
      }

      if (capHit && calls_.length && (queue.length === 0 || opts.escalate === false)) {
        try {
          emitProgress('وصلنا لحد الخطوات، عم لخّص النتايج يلي وصلت')
          const log = calls_.slice(-12).map((c) => c.key.slice(0, 160) + ' => ' + c.out.slice(0, 700)).join('\n---\n')
          const fin = await chat({
            model: modelId,
            messages: [
              { role: 'system', content: baseSystem },
              {
                role: 'user',
                content:
                  userInput +
                  '\n\n[نتايج الأدوات يلي تنفذت حتى وصلنا للحد — هي مصدر الحقيقة]\n' +
                  log +
                  '\n\nلخّص للمستخدم بوضوح وبلغته: شو تم فعلاً حسب النتايج أعلاه (مع الأرقام والأسماء)، وشو لسا ما انعرف. لا تستدعي أي أداة.'
              }
            ],
            temperature: 0.3,
            max_tokens: 2500
          })
          const t = fin.choices[0]?.message?.content || ''
          if (t.trim()) {
            content = '⚠️ وصلنا لحد الخطوات قبل ما تخلص المهمة كاملة. هاي النتيجة يلي وصلنا إلها:\n\n' + t
            capHit = false
          }
        } catch {
          /* ignore */
        }
      }

      if (toolset && toolset.defs.length && (!toolsRejected || textMode)) {
        const why = attemptFailure(calls_, capHit, content, unverifiedClaimWarning(model, userInput, content, toolsUsed, toolset, toolsRejected && !textMode, false, history))
        if (why) {
          failures.push({ model, reason: 'ما كمّل المهمة (' + why + ')' })
          lastFailed = { content, model, reason: why }
          if (queue.length && opts.escalate !== false) {
            queue.sort((a, b) => Number(/claude/i.test(b)) - Number(/claude/i.test(a)))
            handoff = mkHandoff(model, why, calls_)
            emitProgress('صعّد من ' + model + ' لموديل أقوى: ' + why)
            continue
          }
        }
      }

      if (content && content.length < 400 && /to prevent abuse|free resource|too many requests|rate.?limit|quota (exceeded|exhausted)|insufficient (balance|quota|credit)|usage limit/i.test(content)) {
        failures.push({ model, reason: ('رد رفض: ' + content).slice(0, 90) })
        emitProgress('رفض ' + model + ' — ينتقل للتالي')
        continue
      }

      if (content && /<tool_call>|<arg_key>|<function_calls>|<invoke name=/i.test(content)) {
        failures.push({ model, reason: 'كتب استدعاء أداة كنص بدل ما ينفّذه' })
        emitProgress(model + ' كتب أداة كنص — ينتقل للتالي')
        continue
      }

      if (content) {
        if (looksLooping(content)) {
          failures.push({ model, reason: 'الموديل علق بحلقة تكرار (نفس الجملة مرات كتير)' })
          emitProgress(model + ' علق بتكرار — ينتقل للتالي')
          continue
        }
        if (pcMode && calls_.length === 0 && queue.length && opts.escalate !== false && REFUSES_TOOLS.test(content)) {
          failures.push({ model, reason: 'ادّعى إنو ما عنده أدوات مع إنو أدوات الجهاز متاحة (ما جرّب ولا أداة)' })
          queue.sort((a, b) => Number(/claude/i.test(b)) - Number(/claude/i.test(a)))
          handoff =
            '\n\nHANDOFF: a previous model (' +
            model +
            ') wrongly replied that it has no tools. You DO have PC-control tools (shell/PowerShell, files). Use them now to do the task; if something is missing (e.g. credentials), ask for exactly that item instead of telling the user to do it by hand.'
          emitProgress(model + ' قال ما عندي أدوات وهي متاحة — ينتقل لموديل أقوى')
          continue
        }
        if (pcMode && queue.length && opts.escalate !== false && (ACTION_REQ.test(userInput) || isGoAhead(userInput, history)) && ENDS_WITH_STALL.test(content.trim().slice(-220))) {
          failures.push({ model, reason: 'وقف عند سؤال (هل تريد أن أبدأ؟) بدل ما ينفّذ المهمة' })
          queue.sort((a, b) => Number(/claude/i.test(b)) - Number(/claude/i.test(a)))
          handoff =
            '\n\nHANDOFF: a previous model (' +
            model +
            ') stopped and asked the user whether to start instead of doing the task. Do NOT ask for permission: execute the task now with your tools and report what you actually did, with evidence.'
          emitProgress(model + ' وقف عند سؤال بدل التنفيذ — ينتقل لموديل تاني')
          continue
        }

        noteModelOk(model)
        const warn = unverifiedClaimWarning(model, userInput, content, toolsUsed, toolset, toolsRejected && !textMode, false, history)
        if (warn) content = warn + '\n\n' + content
        else if (!toolsUsed.length && !isCliModel(model) && ACTION_REQ.test(userInput) && CANT_USE_TOOLS.test(content)) {
          content =
            '⚠️ تنبيه من البرنامج (مو من الموديل): «' +
            model +
            '» قال إنو ما بقدر يستعمل أدوات الجهاز. السبب الأرجح إنو هالموديل ما بيدعم الأدوات (شائع بالمجاني). اختار موديل عليه علامة «🛠 أدوات» من القائمة وأعد الطلب. تفسيره تحت تخمين منو.\n\n' +
            content
          failures.push({ model, reason: 'رفض/ما قدر يستعمل الأدوات (غالباً ما بيدعمها)' })
        }
        if (pcMode && BUILD_TEST_CLAIM.test(content) && !hasBuildProof(calls_)) {
          content =
            '⚠️ تنبيه من البرنامج (مو من الموديل): الرد بيقول إنو البناء/الاختبار نجح، بس ما شفت أي أمر build أو test أو tsc انشغّل بهالجولة ناتجو نظيف. ما تعتمد على "✅" قبل ما تتأكد بنفسك (شغّل البناء وشوف الناتج).\n\n' +
            content
          failures.push({ model, reason: 'ادّعى نجاح البناء/الاختبار بدون دليل' })
        }
        if (pcMode && installClaimWithoutProof(content, calls_)) {
          content =
            '⚠️ تنبيه من البرنامج (مو من الموديل): في ادّعاء إنو المثبّت/التثبيت اشتغل، بس ما شفت بهالجولة أي أمر تثبيت انشغّل وطلع بكود خروج 0 (أو طلع بكود انهيار). ما تعتمد عالادعاء قبل ما تجرّب المثبّت بنفسك وتشوف كود الخروج.\n\n' +
            content
          failures.push({ model, reason: 'ادّعى إنو المثبّت اشتغل بدون دليل' })
        }

        return {
          content,
          modelUsed: model,
          modelDetail,
          effort: effortApplied,
          success: true,
          triedModels,
          toolsUsed,
          toolCalls: calls_,
          failures,
          usage: {
            promptTokens: pt,
            completionTokens: usageSeen ? ct : Math.ceil(content.length / 3.5),
            genMs: gen,
            estimated: !usageSeen
          }
        }
      }
      failures.push({ model, reason: 'رد فارغ' })
    } catch (error: unknown) {
      if (signal?.aborted) break
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 90)
      noteRateLimit(model, error)
      noteModelFailure(model, error instanceof Error ? error.message : String(error))
      failures.push({ model, reason })
      emitProgress('فشل ' + model + ' — ينتقل للتالي')
      continue
    }
  }

  if (strongBlocked && !toolsUsed.length) {
    return {
      content: '⏳ الطلب معقد والموديلات القوية مشغولة حالياً، ما نزّلناه لموديل أضعف عشان ما يطلع الجواب أقل من المطلوب. جرّب بعد دقيقة، أو اضغط زر "كمّل بموديل أخف" تحت إذا بدك جواب أسرع (بيكون أقل جودة).',
      modelUsed: 'none',
      success: false,
      triedModels,
      failures,
      policyRefused: true
    }
  }
  if (lastFailed) {
    return {
      content: '⚠️ المهمة ما اكتملت. آخر محاولة (' + lastFailed.model + ') وقفت لأنو: ' + lastFailed.reason + '. ما تعتمد على أي "تم" فيها.\n\n' + lastFailed.content,
      modelUsed: lastFailed.model,
      success: true,
      triedModels,
      toolsUsed,
      failures
    }
  }
  if (opts.requireTools && failures.length && failures.every((f) => /أدوات|الأدوات|function calling/.test(f.reason))) {
    return {
      content:
        '❌ ما بقدر نفّذ هالطلب: كل الموديلات المتاحة ما بتدعم الأدوات (تنفيذ/حفظ ملفات).\nالحل: اختار موديل بيدعمها (Claude عبر OpenRouter، أو Gemini/GPT بمفتاح) وفعّل "التحكم بالجهاز" وافتح المشروع.',
      modelUsed: 'none',
      success: false,
      triedModels,
      failures
    }
  }
  if (weakSkipped && (toolset?.defs.length || opts.requireTools)) {
    return {
      content:
        '❌ ما قدرت نفّذ المهمة: المحرّكات القوية فشلت أو مو متاحة، وما بدي أنزّلها لموديل ضعيف يخرّب الشغل أو يقلّك "تم" وهو ما نفّذ.\nشوف سبب فشل كل محرّك بالتفاصيل، وأعد المحاولة بعد ما ترجع الحسابات (Claude / ChatGPT / مفتاح Gemini).',
      modelUsed: 'none',
      success: false,
      triedModels,
      failures
    }
  }
  if (failures.length && failures.every((f) => /429|rate.?limit|too many|مشغول|overload/i.test(f.reason))) {
    return {
      content: '⏳ كل الموديلات المتاحة مشغولة أو وصلت حد المزوّد حالياً. جرّب بعد دقيقة أو دقيقتين، أو اختار موديل ثاني من الإعدادات.',
      modelUsed: 'none',
      success: false,
      triedModels,
      failures
    }
  }
  if (!failures.length) {
    failures.push({
      model: '(السلسلة)',
      reason: 'ما انجرّب ولا موديل: كل الموديلات انحجبت بصمت قبل المحاولة (حجب صحي/حد يومي/سياسة). الدخول=' + models.length + '، بالطابور=' + queue.length + '. شوف سطر CHAIN بـ router.log'
    })
  }
  const why = failures.slice(-6).map((f) => '• ' + f.model + ': ' + f.reason.replace(/\s+/g, ' ').slice(0, 220)).join('\n')
  const local = failures.some((f) => /ECONNREFUSED|ECONNRESET|fetch failed|Connection error|connect/i.test(f.reason))
  const net = await netNote(failures)
  return {
    content: '❌ ما قدرت أجاوب. أسباب الفشل:\n' + (why || '• ما في تفاصيل مسجّلة') + net + (local ? '\n\nإذا الموديل محلي (Ollama): تأكد إنو Ollama شغّال (افتح http://127.0.0.1:11434) وإنو الموديل محمّل.' : ''),
    modelUsed: 'none',
    success: false,
    triedModels,
    failures
  }
}
