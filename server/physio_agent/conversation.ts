// **حلقةُ محادثة Opus** (§4.ha، الفقرتان ٣.٢ و٣.٣) — طلبٌ بالبثّ، والتفكيرُ `adaptive` بلا عرض، والعمقُ `high` للكاتب والمراجع و`xhigh` للمدقّق
// (§4.he C2: المراجعُ نزل إلى `high` — كلفةُ جولاته على الإنتاج كانت تقارب الكاتب؛ و`max_tokens` ≥ ٦٤ ألفاً باقٍ)، و`tool_choice: auto` (القسريُّ ٤٠٠ على Opus 5.5)، والأدواتُ ثابتة. ومحتوى المساعد يُعاد **كما هو حرفاً**
// (التفكيرُ ونتائجُ البحث)، و`pause_turn` يُكمَل بلا رسالة مستخدمٍ زائدة، و`refusal` نهائيٌّ لا يُعاد ولا تُنفَّذ أداتُه، و`max_tokens` يُعاد مرّةً بسقفٍ أعلى.
import Anthropic from "@anthropic-ai/sdk";
import { MODEL_OPUS } from "../ai/provider";
import { findQueryLeaks, type IdentifierSet } from "@shared/physio_agent_privacy";
import { CONTEXT_SOFT_LIMIT_TOKENS, isNoWebMode, normalizeSourceUrl, webBudgetFor, webHardCapFor, type WebMode } from "@shared/physio_agent";
import { AgentFatal, AgentStop, callModel, type AgentRole } from "./model";
import { SYSTEM, NUDGE, BUDGET_NOTE, MULTI_TERMINAL_ERROR, TRUNCATION_NOTE } from "./prompts";
import { READ_TOOLS, runReadTool, TERMINALS, TOOLS_BY_MODE } from "./tools";

export const MAX_TURNS = 80;
export const MAX_PAUSES = 20;
export const MAX_NUDGES = 2;

/** مهلُ الإعادة داخل التشغيل ±١٠٪ — **قصيرةٌ** لانقطاع الاتّصال و٥xx (٥ ث · ١٥ ث · ٤٥ ث · دقيقتان)، **وطويلةٌ** للحِمل الزائد وحدّ المعدّل
 *  (٤٢٩ · ٥٢٩: ٢٠ ث · دقيقة · ٣ د · ٨ د) — والعددُ واحدٌ فيهما. تُستبدل في الاختبار (المصفوفةُ نفسُها للاثنين). */
export const SHORT_RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000];
export const LONG_RETRY_DELAYS_MS = [20_000, 60_000, 180_000, 480_000];
let retrySchedules = { short: SHORT_RETRY_DELAYS_MS, long: LONG_RETRY_DELAYS_MS };
export function setRetryDelaysForTests(d: number[] | null): void { retrySchedules = d ? { short: d, long: d } : { short: SHORT_RETRY_DELAYS_MS, long: LONG_RETRY_DELAYS_MS }; }
export const retryDelays = () => retrySchedules.long;

/** هل الخطأُ حِملٌ زائد أو حدُّ معدّل (٤٢٩ · ٥٢٩ · أو نوعُهما في منتصف البثّ)؟ — وحده يستحقّ المهلَ الطويلة. */
export function isOverloadOrRateLimit(e: unknown): boolean {
  for (const c of causeChain(e)) {
    if (!(c instanceof Anthropic.AnthropicError)) continue;
    const st = (c as any).status as number | undefined;
    if (st === 429 || st === 529) return true;
    const t = String((c as any).error?.error?.type ?? (c as any).error?.type ?? "");
    if (t === "overloaded_error" || t === "rate_limit_error") return true;
  }
  return false;
}
/** مهلةُ الإعادة رقم `attempt` (من صفر): القصيرةُ أو الطويلةُ بنوع الخطأ، و`retry-after` إن أُرسل وكان أطولَ يغلب. `null` ⟵ نفدت المحاولات. */
export function retryDelayMs(attempt: number, e: unknown, rand: () => number = Math.random): number | null {
  const sched = isOverloadOrRateLimit(e) ? retrySchedules.long : retrySchedules.short;
  if (attempt >= sched.length) return null;
  const base = sched[attempt] * (0.9 + rand() * 0.2);
  const ra = Number((e as any)?.headers?.get?.("retry-after") ?? (e as any)?.headers?.["retry-after"]);
  return Number.isFinite(ra) && ra * 1000 > base ? ra * 1000 : base;
}

const NET_CODE = /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|ECONNABORTED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_)/;
/** سلسلةُ الأسباب كلُّها (`cause` بعد `cause`) — انقطاعُ المقبس في منتصف البثّ يصل ملفوفاً مرّتين (`AnthropicError("terminated")` ⟵ `TypeError` ⟵ `SocketError`). */
function causeChain(e: unknown): any[] {
  const out: any[] = [];
  for (let c: any = e, i = 0; c && i < 8; c = c.cause, i++) out.push(c);
  return out;
}
/** «الطلبُ أطول من النافذة» — ٤٠٠ لا يُعاد، وله رمزُه (`context_too_long`). */
export function isPromptTooLong(e: unknown): boolean {
  return e instanceof Anthropic.APIError && (e as any).status === 400 && /prompt is too long|too many tokens|context (window|length)/i.test(String((e as Error).message ?? ""));
}

/** **العابرُ يُعاد، والباقي نهائيّ** — ومنه خطأُ SSE في منتصف البثّ (`APIError` بلا `status`، من نوع الحِمل الزائد)، وانقطاعُ الاتّصال في منتصف البثّ
 *  (`AnthropicError` ليس `APIError`: «terminated» و«request ended without sending any chunks» و«stream ended without producing a Message»)،
 *  و٤٠٨ و٤٠٩ كما يعيدهما الـSDK نفسُه، و`x-should-retry` حين يُرسَل يغلب. */
export function isTransient(e: unknown): boolean {
  if (e instanceof Anthropic.APIUserAbortError) return false;
  if (e instanceof AgentFatal || e instanceof AgentStop) return false;
  if (e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.APIError) {
    const sr = (e as any).headers?.get?.("x-should-retry") ?? (e as any).headers?.["x-should-retry"];
    if (sr === "true") return true;
    if (sr === "false") return false;
    if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError) return true;
    const st = (e as any).status as number | undefined;
    if (st !== undefined && st !== null) return [408, 409, 429, 500, 502, 503, 504, 529].includes(st);
    const t = (e as any).error?.error?.type ?? (e as any).error?.type;
    return ["overloaded_error", "api_error", "rate_limit_error", "timeout_error"].includes(String(t));
  }
  //  خطأُ الـSDK بلا استجابة (انقطاعُ البثّ) — عابر.
  if (e instanceof Anthropic.AnthropicError) return true;
  //  خطأُ شبكةٍ من خارج الـSDK، في أيّ حلقةٍ من سلسلة الأسباب.
  return causeChain(e).some((c) => (typeof c?.code === "string" && NET_CODE.test(c.code)) || (c instanceof Error && /^terminated$|socket hang up|other side closed/i.test(c.message)));
}
/** **رصيدُ حساب Bionic AI نفد** (§4.he) — الخدمةُ تقولها ٤٠٢ أو `billing_error` أو ٤٠٠ «credit balance is too low». **يُفحص قبل العابر**:
 *  `x-should-retry` لا يجعل الفوترةَ إعادة، والإعادةُ لا تشحن رصيداً. */
//  §4.he (C3) — **وفي منتصف البثّ بلا رمز حالة**: خطأُ SSE يصل `APIError` بلا `status` (أو `AnthropicError` ملفوفاً)، ونوعُه أو نصُّه وحدهما يقولانه —
//  فتُفحص سلسلةُ الأسباب كلُّها بالنوع (`billing_error`) والنصّ («credit balance»، «billing»). وخطأٌ عاديٌّ من خارج الـSDK بهذا النصّ ليس من الخدمة فلا يُعدّ.
const CREDIT_TEXT = /credit balance|insufficient (credit|balance|funds)|billing/i;
export function isCreditExhausted(e: unknown): boolean {
  for (const c of causeChain(e)) {
    if (!(c instanceof Anthropic.AnthropicError)) continue;
    const st = (c as any).status as number | undefined;
    const t = String((c as any).error?.error?.type ?? (c as any).error?.type ?? "");
    const msg = `${String((c as Error).message ?? "")} ${String((c as any).error?.error?.message ?? (c as any).error?.message ?? "")}`;
    if (st === 402 || t === "billing_error") return true;
    if ((st === undefined || st === null || st === 400) && CREDIT_TEXT.test(msg)) return true;
  }
  return false;
}
/**
 * **حدُّ الإنفاق في لوحة المنصّة بلغ** (§4.he التكملة ٢) — نهائيٌّ كالرصيد النافد: الإعادةُ لا ترفع حدّاً. ثلاثةُ أشكال:
 *  ٤٠٠ `invalid_request_error` نصُّه يبدأ «You have reached your specified workspace API usage limits» (حدُّ مساحة العمل) أو
 *  «You have reached your specified API usage limits» (حدُّ المنظّمة)، و٤٢٩ برمز `enforced_spend_limit_reached` أو `rate_limit_error` يقول إنّه حدُّ إنفاق.
 *  والـ٤٢٩ العاديّ (حدُّ الرموز في الدقيقة) عابرٌ كما كان. **يُفحص قبل العابر** (و`x-should-retry` لا يغلبه)، وفي سلسلة الأسباب كلِّها (منتصفُ البثّ بلا رمز حالة).
 */
const SPEND_LIMIT_TEXT = /^\s*You have reached your specified (workspace )?API usage limits/i;
const SPEND_LIMIT_429_TEXT = /spend(ing)? limit|usage limits?/i;
export function isSpendLimitReached(e: unknown): boolean {
  for (const c of causeChain(e)) {
    if (!(c instanceof Anthropic.AnthropicError)) continue;
    const st = (c as any).status as number | undefined;
    const body = (c as any).error;
    const inner = body?.error ?? body ?? {};
    const t = String(inner?.type ?? "");
    const code = String(inner?.error_code ?? body?.error_code ?? inner?.code ?? "");
    const apiMsg = String(inner?.message ?? "");
    const msgs = [apiMsg, String((c as Error).message ?? "").replace(/^\d{3}\s+/, "")];
    if (code === "enforced_spend_limit_reached") return true;
    if ((st === undefined || st === null || st === 400) && msgs.some((m) => SPEND_LIMIT_TEXT.test(m))) return true;
    if (st === 429 && t === "rate_limit_error" && (SPEND_LIMIT_TEXT.test(apiMsg) || SPEND_LIMIT_429_TEXT.test(apiMsg))) return true;
  }
  return false;
}
export class TransientExhausted extends Error {
  constructor(public last: unknown) { super(`transient error after retries: ${(last as any)?.message ?? last}`); }
}

export interface Usage { in: number; out: number; cacheRead: number; cacheWrite: number; turns: number }
export interface TraceEntry { role: AgentRole; turn: number; stop: string | null; tools: string[]; queries: string[]; urls: string[] }

export interface RunCtx {
  ids: IdentifierSet;
  signal: AbortSignal;
  /** يرمي `AgentStop` إن أُلغيت أو انتهت المهلة. */
  checkpoint(): void;
  sleep(ms: number): Promise<void>;
  usage: Record<AgentRole, Usage>;
  /** عدّادُ البحث **لكلّ دور** — فلا يأكل الكاتبُ ميزانيةَ المراجع والمدقّق. */
  web: Record<AgentRole, { searches: number; fetches: number }>;
  fetched: Set<string>;
  searched: Set<string>;
  trace: TraceEntry[];
  onResearch(): void;
  onRetry(role: AgentRole, attempt: number, e: unknown): void;
  /** رصدُ استعلام بحثٍ فيه هويّة — يُسجَّل ثمّ تفشل الوظيفة. */
  onPrivacyStop(kinds: string[]): Promise<void>;
  /** رفضٌ أوّل يُعاد — يُسجَّل في الأثر. */
  onRefusal?(role: AgentRole, details: unknown): void;
  /** §4.he (C4) — **بعد كلّ جولة** بـ`usage` كما وصل (يُحفظ في الحال: ما بعد آخر نقطة استئنافٍ كان يضيع مع الإخفاق). */
  /** `sentAt` — لحظةُ إرسال النداء الذي نجح (لا أوّلِ محاولة): يرفع منعَ المنصّة ما أُرسل بعده وحده (§4.he التكملة ٢). */
  onTurn?(role: AgentRole, usage: unknown, sentAt: Date): Promise<void> | void;
  /** §4.ib — زمنُ كلّ نداءٍ وكلّ أداة: أرقامٌ وأسماءٌ ثابتة وحدها، و`atMs` لحظةُ البدء بالمللي ثانية منذ ١٩٧٠ (يحوّلها المسارُ إلى ما منذ بدء التشغيل). */
  onTiming?(e: Record<string, unknown>): void;
  /** مجموعُ ما سُجّل من زمنٍ حتى الآن — فمعالجُ التقديم يُسجَّل صافياً مما سُجّل داخله (البوّاباتُ ومحادثةُ المراجع). */
  timingMark?(): number;
}

export type TerminalResult =
  | { kind: "continue"; content: string; isError: boolean }
  | { kind: "done"; outcome: unknown };
export type TerminalHandler = (name: string, input: unknown, ctx: RunCtx) => Promise<TerminalResult>;

/** الطلب: التعليماتُ بعلامة تخزينٍ صريحة ساعةً (الأطولُ أوّلاً)، والذيلُ المتنامي بالتخزين التلقائيّ خمسَ دقائق — فكتابةُ أدوات الخادم (خمسُ دقائق)
 *  لا تأتي قبل علامةٍ أطول منها. وبعد انقطاعٍ (`max_tokens`): المراجعُ والمدقّقُ بسقفٍ مضاعف، والكاتبُ في سقفه الأعلى أصلاً — فيُضاف له «اختصر». */
export function requestBody(role: AgentRole, messages: Anthropic.MessageParam[], truncRetry: boolean, mode: WebMode = "out_of_library"): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: MODEL_OPUS,
    max_tokens: role === "writer" ? 128000 : 64000 * (truncRetry ? 2 : 1),
    thinking: { type: "adaptive", display: "omitted" },
    output_config: { effort: mode === "fast" && role === "writer" ? FAST_WRITER_EFFORT : EFFORT[role] },
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: SYSTEM[role], cache_control: { type: "ephemeral", ttl: "1h" } }],
    tools: TOOLS_BY_MODE[mode][role],
    tool_choice: { type: "auto" },
    messages: truncRetry ? withTruncationNote(messages) : messages,
  };
}
/** عمقُ التفكير لكلّ دور (§4.he C2): المراجعُ `high` كالكاتب، والمدقّقُ (خارج المكتبة وحده) `xhigh`. */
export const EFFORT: Record<AgentRole, "high" | "xhigh"> = { writer: "high", reviewer: "high", auditor: "xhigh" };
/** §4.hz — كاتبُ المسار السريع بعمقٍ أقلّ: بروتوكولٌ واحد محدَّد والبوّاباتُ تراجع — والقياسُ على الخادم يقرّر إن كان يكفي. */
export const FAST_WRITER_EFFORT = "medium" as const;

/** «اختصر» في آخر رسالة مستخدمٍ لم يُجَب عنها بعد — لا يمسّ ما قبلها (ربطُ التفكير بما سبق باقٍ). وفي الرسالة الأولى **قبل «كتلة التعديل»**:
 *  هي آخرُ كتلة نصٍّ فيها وحدها، والتعليماتُ لا تعدّها أصيلةً في غير موضعها. */
export function withTruncationNote(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") return messages;
  const content = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : [...(last.content as any[])];
  const note = { type: "text" as const, text: TRUNCATION_NOTE };
  const at = messages.length === 1 ? content.findIndex((b: any) => b?.type === "text" && String(b.text).startsWith(REVISION_BLOCK_OPEN)) : -1;
  const next = at >= 0 ? [...content.slice(0, at), note, ...content.slice(at)] : [...content, note];
  return [...messages.slice(0, -1), { role: "user", content: next }];
}
export const REVISION_BLOCK_OPEN = "<<REVISION BLOCK — issued by the server>>";

async function callWithRetry(role: AgentRole, body: Anthropic.MessageCreateParamsNonStreaming, ctx: RunCtx, onSend: (at: Date) => void = () => {},
  meta: { attempts: number; firstTokenAt: number | null; lastSendAt: number } = { attempts: 0, firstTokenAt: null, lastSendAt: 0 }): Promise<Anthropic.Message> {
  for (let attempt = 0; ; attempt++) {
    ctx.checkpoint();
    try {
      onSend(new Date());
      meta.attempts = attempt + 1; meta.lastSendAt = Date.now(); meta.firstTokenAt = null;
      return await callModel({ role, body, signal: ctx.signal, onFirstToken: () => { meta.firstTokenAt ??= Date.now(); } }, ctx.ids);
    } catch (e) {
      if (e instanceof Anthropic.APIUserAbortError || ctx.signal.aborted) {
        const r = (ctx.signal as any).reason;
        throw r instanceof AgentStop ? r : new AgentStop("cancel");
      }
      if (isSpendLimitReached(e)) throw new AgentFatal("api_spend_limit", undefined, `${(e as any).status ?? ""} ${(e as Error).message}`.slice(0, 2000));
      if (isCreditExhausted(e)) throw new AgentFatal("api_credit", undefined, `${(e as any).status ?? ""} ${(e as Error).message}`.slice(0, 2000));
      if (!isTransient(e)) {
        if (e instanceof AgentFatal) throw e;
        if (isPromptTooLong(e)) throw new AgentFatal("context_too_long", undefined, String((e as Error).message).slice(0, 2000));
        if (e instanceof Anthropic.APIError) throw new AgentFatal("api_error", undefined, `${(e as any).status ?? ""} ${(e as Error).message}`.slice(0, 2000));
        throw e;
      }
      const wait = retryDelayMs(attempt, e);
      if (wait === null) throw new TransientExhausted(e);
      ctx.onRetry(role, attempt + 1, e);
      await ctx.sleep(wait);
    }
  }
}

function scanServerBlocks(role: AgentRole, msg: Anthropic.Message, ctx: RunCtx, turn: number): { queries: string[]; urls: string[]; sawServerTool: boolean } {
  const queries: string[] = [];
  const urls: string[] = [];
  let sawServerTool = false;
  for (const b of msg.content as any[]) {
    if (b.type === "server_tool_use") {
      sawServerTool = true;
      if (b.name === "web_search" && typeof b.input?.query === "string") queries.push(b.input.query);
      else if (b.name === "web_fetch" && typeof b.input?.url === "string") queries.push(b.input.url);
      //  أيُّ أداة خادمٍ أخرى (تنفيذُ شيفرةٍ يستدعي البحث) — مدخلُها كلُّه يُفحص للهويّة. (`allowed_callers: ["direct"]` يمنعها أصلاً.)
      else queries.push(JSON.stringify(b.input ?? null));
    } else if (b.type === "web_fetch_tool_result") {
      if (b.content?.type === "web_fetch_result" && typeof b.content.url === "string") { const u = normalizeSourceUrl(b.content.url); ctx.fetched.add(u); urls.push(u); }
    } else if (b.type === "web_search_tool_result") {
      if (Array.isArray(b.content)) for (const r of b.content) if (typeof r?.url === "string") ctx.searched.add(normalizeSourceUrl(r.url));
    }
  }
  void role; void turn;
  return { queries, urls, sawServerTool };
}

/** **محادثةٌ واحدة حتى أداة إنهاء** — `outcome` ما أرجعه معالجُ الإنهاء. */
export async function runConversation(role: AgentRole, initialUser: string, ctx: RunCtx, onTerminal: TerminalHandler, finalBlocks: string[] = [],
  opts: { mode?: WebMode; attachments?: Anthropic.ContentBlockParam[]; cachedContext?: string } = {}): Promise<unknown> {
  //  §4.he (C1) — الأدواتُ والميزانيةُ بوضع المحادثة، **ثابتان طوالَها** (التخزينُ المؤقّت). المدقّقُ لخارج المكتبة دائماً.
  const mode: WebMode = role === "auditor" ? "out_of_library" : opts.mode ?? "out_of_library";
  const budget = webBudgetFor(role, mode);
  //  §4.ix — «لا بروتوكولَ يناسب» في وضع المكتبة و«البروتوكول أوّلاً» وحدهما.
  const terminalsHere = TERMINALS[role].filter((n) => (mode === "library" || mode === "matched" || n !== "request_out_of_library_research") && (mode !== "fast" || n !== "ask_questions"));
  //  §4.hb — «كتلةُ التعديل» من الخادم آخرَ كتلة نصٍّ في الرسالة الأولى وحدها (لا في JSON، ولا في رسالةٍ بعدها).
  //  §4.im — **مرفقاتُ المعاينة** (صورٌ وPDF) بعد السياق وقبل «كتلة التعديل»: تبقى كتلةُ التعديل آخرَ كتلة نصّ، والمرفقاتُ في الرسالة الأولى وحدها
  //  فتُخزَّن مع بادئتها وتُقرأ من المخزّن في كلّ دور.
  //  (المراجعة) **المرفقاتُ أوّلاً وبنقطة تخزين على آخرها**: نصُّ المراجع يتغيّر كلَّ جولة، فلو سبقها لأُعيدت كتابتُها في المخزّن بكلفتها في كلّ جولة.
  //  (الكلفة) **المراجعُ والمدقّقُ**: سياقُ المعاينة كتلةٌ ثابتة بنقطة تخزين ساعةً بعد المرفقات وقبل نصّ الجولة — فجولتُهما التالية تقرؤه من المخزّن
  //  (كان نصُّ الجولة يسبقه فيُكتب كلَّ جولة). ونقطتُه تشمل المرفقات قبلها، فلا نقطةَ على آخرها (خمسُ دقائق قبل ساعةٍ ممنوع).
  //  والمدقّقُ يُشغَّل مرّةً في الغالب وبادئتُه (نظامُه وأدواتُه) لا يشاركها المراجع ⟵ **خمسُ دقائق** (كتابتُها ١٫٢٥ لا ٢): الساعةُ للمراجع وحده.
  //  (خمسُ دقائق بعد نظامٍ بساعة مسموح: الأطولُ قبل الأقصر.)
  const ctxCache = role === "auditor" ? { type: "ephemeral" as const } : { type: "ephemeral" as const, ttl: "1h" as const };
  const ctxBlock = opts.cachedContext !== undefined ? [{ type: "text" as const, text: opts.cachedContext, cache_control: ctxCache }] : [];
  const att = (opts.attachments ?? []).map((b, i, all) => (i === all.length - 1 && !ctxBlock.length ? { ...b, cache_control: { type: "ephemeral" as const } } : b)) as Anthropic.ContentBlockParam[];
  let messages: Anthropic.MessageParam[] = [{ role: "user", content: [...att, ...ctxBlock, { type: "text", text: initialUser },
    ...finalBlocks.map((t) => ({ type: "text" as const, text: t }))] }];
  let pauses = 0, trunc = 0, nudges = 0, refusals = 0;
  for (let turn = 0; ; turn++) {
    if (turn >= MAX_TURNS) throw new AgentFatal("too_many_turns");
    ctx.checkpoint();
    let sentAt = new Date();
    const callStart = Date.now();
    const meta = { attempts: 0, firstTokenAt: null as number | null, lastSendAt: callStart };
    const msg = await callWithRetry(role, requestBody(role, messages, trunc > 0, mode), ctx, (at) => { sentAt = at; }, meta);
    //  §4.ib — النداءُ كلُّه (مع انتظار الإعادات)، وأوّلُ رمزٍ من المحاولة الناجحة، والرموزُ — أرقامٌ وحدها.
    ctx.onTiming?.({ k: "call", role, turn, atMs: callStart, ms: Date.now() - callStart, ttftMs: meta.firstTokenAt === null ? null : meta.firstTokenAt - meta.lastSendAt,
      attempts: meta.attempts, in: msg.usage?.input_tokens ?? 0, out: msg.usage?.output_tokens ?? 0, cr: msg.usage?.cache_read_input_tokens ?? 0,
      cw: msg.usage?.cache_creation_input_tokens ?? 0, stop: msg.stop_reason ?? "other", tools: (msg.content as any[]).filter((b) => b.type === "tool_use").length });
    await ctx.onTurn?.(role, msg.usage, sentAt);
    const u = ctx.usage[role];
    u.in += msg.usage?.input_tokens ?? 0; u.out += msg.usage?.output_tokens ?? 0; u.turns += 1;
    u.cacheRead += msg.usage?.cache_read_input_tokens ?? 0; u.cacheWrite += msg.usage?.cache_creation_input_tokens ?? 0;
    const web = ctx.web[role];
    web.searches += msg.usage?.server_tool_use?.web_search_requests ?? 0;
    web.fetches += msg.usage?.server_tool_use?.web_fetch_requests ?? 0;
    //  ما أُرسل في هذه الجولة كلُّه (المدخلُ غيرُ المخزَّن والمقروءُ والمكتوبُ من التخزين) — والسياقُ يكبر بكلّ صفحةٍ تُفتح.
    const contextTokens = (msg.usage?.input_tokens ?? 0) + (msg.usage?.cache_read_input_tokens ?? 0) + (msg.usage?.cache_creation_input_tokens ?? 0);
    const scan = scanServerBlocks(role, msg, ctx, turn);
    if (scan.sawServerTool) ctx.onResearch();
    const toolNames = (msg.content as any[]).filter((b) => b.type === "tool_use").map((b) => b.name);
    if (ctx.trace.length < 400) ctx.trace.push({ role, turn, stop: msg.stop_reason ?? null, tools: toolNames, queries: scan.queries.slice(0, 10), urls: scan.urls.slice(0, 10) });
    for (const q of scan.queries) {
      const kinds = findQueryLeaks(q, ctx.ids);
      if (kinds.length) { await ctx.onPrivacyStop(kinds); throw new AgentFatal("identifier_in_query", undefined, kinds.join(",")); }
    }
    if (web.searches > webHardCapFor(budget.searches, mode) || web.fetches > webHardCapFor(budget.fetches, mode)) throw new AgentFatal("research_budget", undefined, `${role}:${mode}`);
    //  المسارُ السريع بلا أدوات بحثٍ أصلاً — فلا «اكتفِ بالبحث» مع كلّ نتيجة (ميزانيتُه صفر) إلّا للسياق الطويل.
    const budgetReached = (!isNoWebMode(mode) && (web.searches >= budget.searches || web.fetches >= budget.fetches)) || contextTokens >= CONTEXT_SOFT_LIMIT_TOKENS;

    if (msg.stop_reason === "refusal") {
      //  المصنِّفُ قد يخطئ في النصّ الطبيّ — يُعاد الطلبُ نفسُه مرّةً، ثمّ نهائيّ بفئته.
      const details = (msg as any).stop_details ?? null;
      if (refusals++ < 1) { ctx.onRefusal?.(role, details); continue; }
      throw new AgentFatal("refusal", undefined, JSON.stringify({ role, category: details?.category ?? null, details }).slice(0, 2000));
    }
    if (msg.stop_reason === "pause_turn") {
      if (++pauses > MAX_PAUSES) throw new AgentFatal("paused_too_long");
      messages = [...messages, { role: "assistant", content: msg.content as any }];
      continue;
    }
    if (msg.stop_reason === "max_tokens") {
      if (trunc++ < 1) continue;
      throw new AgentFatal("output_truncated", undefined, role);
    }
    trunc = 0;
    const toolUses = (msg.content as any[]).filter((b) => b.type === "tool_use") as Anthropic.ToolUseBlock[];
    messages = [...messages, { role: "assistant", content: msg.content as any }];
    if (!toolUses.length) {
      if (nudges++ >= MAX_NUDGES) throw new AgentFatal("no_submission");
      messages = [...messages, { role: "user", content: [{ type: "text", text: budgetReached ? `${NUDGE[role]} ${BUDGET_NOTE}` : NUDGE[role] }] }];
      continue;
    }
    const terminals = toolUses.filter((t) => terminalsHere.includes(t.name));
    if (terminals.length > 1 || (terminals.length === 1 && toolUses.length > 1)) {
      messages = [...messages, { role: "user", content: toolUses.map((tu) => ({ type: "tool_result" as const, tool_use_id: tu.id, is_error: true, content: MULTI_TERMINAL_ERROR })) }];
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const tu of toolUses) {
      let content: string; let isError: boolean;
      const toolStart = Date.now();
      if (terminalsHere.includes(tu.name)) {
        const mark0 = ctx.timingMark?.() ?? 0;
        const r = await onTerminal(tu.name, tu.input, ctx);
        ctx.onTiming?.({ k: "step", step: "terminal", role, atMs: toolStart, ms: Math.max(0, Date.now() - toolStart - ((ctx.timingMark?.() ?? 0) - mark0)) });
        if (r.kind === "done") return r.outcome;
        content = r.content; isError = r.isError;
      } else if ((READ_TOOLS as readonly string[]).includes(tu.name)) {
        const r = await runReadTool(tu.name, tu.input);
        ctx.onTiming?.({ k: "step", step: "tool", role, tool: tu.name, atMs: toolStart, ms: Date.now() - toolStart });
        content = r.content; isError = r.isError;
      } else {
        content = `Unknown tool ${tu.name}.`; isError = true;
      }
      if (budgetReached) content = `${content}\n${BUDGET_NOTE}`;
      results.push({ type: "tool_result", tool_use_id: tu.id, content, ...(isError ? { is_error: true } : {}) });
    }
    messages = [...messages, { role: "user", content: results }];
  }
}
