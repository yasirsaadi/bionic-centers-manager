// **التحديثُ الحيّ لكلّ مستخدم — بلا «ريفريش»** (§4.cy — ٢٠٢٦-١٠-٠٩).
//
// طلبُ المالك: «اعمل كلَّ ما في التطبيق يتحدّث بدون ريفريش ولكلّ مستخدمٍ مهما كان — الريفريش ننساه غالباً وتضيع علينا أمورٌ كثيرة».
// وكان القانونُ (§4.an) يحدّث شاشةَ مَن كتب في الحال، وشاشةَ زميله **حين يعود إلى النافذة** فقط؛ والنسخةُ الجديدة من التطبيق لا تصل
// صفحةً مفتوحة إلّا بتحديثٍ يدويّ.
//
// فالخادمُ هنا:
//   • **بعد كلّ كتابةٍ تنجح** (`POST`/`PUT`/`PATCH`/`DELETE` على `/api/…` بردٍّ دون ٤٠٠) يُرسل **إشارةً بلا بيانات** — «تغيّر شيء» —
//     إلى كلّ صفحةٍ مفتوحة، فتعيد كلُّ صفحةٍ جلبَ ما تعرضه **بصلاحيات صاحبها** (فلا يصل أحداً ما ليس له).
//   • **مجمَّعةً**: كتاباتُ الثانية الواحدة إشارةٌ واحدة — فلا عاصفةَ طلبات من حلقةٍ تكتب مراراً.
//   • **ومعها رقمُ نسخة الخادم** عند كلّ اتصال: النشرُ يُعيد تشغيله، فتعود الصفحاتُ فتقرأ رقماً جديداً وتعرف أنّ نسخةً أحدث وصلت.
//   • **ونبضةٌ كلّ ٢٥ ثانية**: الوسيطُ أمام الخادم يقطع الاتصالَ الصامت بعد نحو ١٠٠ ثانية.
//
// **وحدودُه المعروفة**: الإشارةُ في ذاكرة نسخةٍ واحدة من الخادم (وهذا حالُ الإنتاج اليوم)؛ ونسختان تحتاجان قناةً مشتركة. وما يكتبه مؤقّتٌ
// في الخادم (لا طلبٌ من متصفّح) لا يُرسل إشارة — يصل الشاشةَ عند الكتابة التالية أو العودة إلى النافذة كما كان.
import fs from "fs";
import path from "path";
import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import { getSession } from "../sessions_module/permissions";

export const LIVE_HEARTBEAT_MS = 25_000;
export const LIVE_BATCH_MS = 1_000;
export const LIVE_ORIGIN_HEADER = "x-live-origin";

/**
 * كتاباتٌ **لا تغيّر بياناتِ عملٍ تُعرَض في شاشةِ غيرك** — فلا تُحرّك شاشاتِ الجميع. مرآةُ قائمة الواجهة (`LIVE_REFRESH_EXEMPT`
 * في `client/src/lib/queryClient.ts`)، ومعها الدخولُ وتبديلُ الفرع وكلمةُ المرور (تغيّر جلسةَ صاحبها وحده)، وأسئلةُ المساعد التي
 * تُجيب بنصٍّ ولا تكتب حرفاً (فُحصت في `routes.ts`: ردُّها `res.json` بلا إدراجٍ ولا تحديث)، وبطاقةُ المريض في تلغرام (قراءةٌ بـ`POST`).
 * **ولا يُضاف هنا ما يكتب** — ولو كان نادراً: الويب هوك يربط المريضَ بتلغرام والاستقبالُ ينظر إلى ملفّه لحظتَها.
 */
const BROADCAST_EXEMPT: RegExp[] = [
  /^\/api\/ai\/chat$/,
  /^\/api\/guidance\/expense$/,
  /^\/api\/admin\/operation-reversal\/preview$/,
  //  §4.hb — «راجِع البوّابات والفرق» على تعديل خطّة Opus: قراءةٌ وحدها لا تكتب شيئاً.
  /^\/api\/physio\/plans\/\d+\/opus-edit\/preview$/,
  /^\/api\/verify-branch$/,
  /^\/api\/verify-admin$/,
  /^\/api\/auth\/switch-branch$/,
  /^\/api\/auth\/change-password$/,
  /^\/api\/ai\/(categorize-expense|monthly-report|survey-reply|smart-audit|explain-anomaly)$/,
  /^\/api\/patient-card\/me$/,
  /^\/api\/live\//,
  //  «حسناً» على تحيّة اليوم (§4.dp) — يكتب يومَ صاحبه وحده، ولا يُعرض في شاشة أحد.
  /^\/api\/greeting\/seen$/,
  //  ترتيبُ الشريط الجانبيّ (§4.ed) — قائمةُ صاحبه وحده، وأجهزتُه الأخرى تصلها إشارتُها (`notifyUser`).
  /^\/api\/sidebar-order$/,
  //  §4.he — الحفظُ التلقائيّ لمسوّدة المعاينة (كلَّ ثانيةٍ ونصف وهو يكتب): لا تُعرض المسوّدةُ في شاشة غيره بمحتواها، فلا تُحرَّك شاشاتُ الجميع
  //  مع كلّ ضغطة. (إنشاؤها وتجاهلُها وطلبُ Bionic AI والتوقيعُ كتاباتٌ تُشار.)
  /^\/api\/physio\/exam-drafts\/\d+$/,
  //  ترحيل ٢١١ — «قرأتُه» و«قراءة الكلّ» في صندوق الإشعارات: صندوقُ صاحبه وحده، وأجهزتُه الأخرى تصلها إشارتُها (`notifyUser(…, "inbox")`).
  /^\/api\/inbox\/(\d+\/read|read-all)$/,
  //  ترحيل ٢١٢ — تفعيلُ إشعارات الهاتف على جهازه وإيقافُها: جهازُه وحده، لا تعرضه شاشةُ أحد.
  /^\/api\/push\/(subscribe|unsubscribe)$/,
  //  §4.hu — تشغيلُ «الوارد المباشر» على شاشة قفل المسؤول: إعدادُ صاحبه وحده، لا تعرضه شاشةُ أحد.
  /^\/api\/live-income-push$/,
  //  بوابةُ المريض (ترحيل ٢٢٤) — دخولُ المريض وخروجُه وإشعاراتُ هاتفه وقراءةُ صندوقه: لا تعرضها شاشةُ موظّف.
  //  (ومواعيدُ الموظّفين `/api/appointments` كتاباتٌ تُشار — شاشةُ الاستقبال الأخرى تتحدّث.)
  /^\/api\/portal\//,
];

/** **أهذه كتابةٌ تستحقّ إشارةً للجميع؟** — دالّةٌ خالصة. */
export function isBroadcastWrite(method: string, rawPath: string): boolean {
  const m = String(method ?? "").toUpperCase();
  if (m !== "POST" && m !== "PUT" && m !== "PATCH" && m !== "DELETE") return false;
  const p = String(rawPath ?? "").split("?")[0].split("#")[0];
  if (!p.startsWith("/api/")) return false;
  return !BROADCAST_EXEMPT.some((re) => re.test(p));
}

interface LiveClient { res: Response; origin: string | null; userId: number | null }
const clients = new Set<LiveClient>();
let pendingOrigins: Set<string> | null = null;
let batchTimer: ReturnType<typeof setTimeout> | null = null;

/** يُجمِّع الإشاراتِ ضمن النافذة ثمّ يرسلها مرّةً واحدة لكلّ صفحةٍ مفتوحة، ومعها مَن كتب (لتتجاهل صفحتُه صداها). */
export function notifyChange(origin: string | null): void {
  if (!pendingOrigins) pendingOrigins = new Set();
  pendingOrigins.add(origin ?? "");
  if (batchTimer) return;
  batchTimer = setTimeout(flushChanges, LIVE_BATCH_MS);
}

function flushChanges() {
  batchTimer = null;
  const origins = Array.from(pendingOrigins ?? []);
  pendingOrigins = null;
  if (!origins.length) return;
  const frame = `event: changed\ndata: ${JSON.stringify({ at: Date.now(), origins })}\n\n`;
  for (const c of Array.from(clients)) write(c, frame);
}

/**
 * **إشارةٌ لصفحات حسابٍ واحد** (§4.dp — مراجعةُ Codex): «حسناً» على تحيّة اليوم تخصّ صاحبَها وحده، فلا تُحرّك شاشاتِ الجميع — لكنّ جهازَه الآخر
 * يجب أن يعرف فتُغلق تحيّتُه المفتوحة. حدثٌ مسمّى (`event`) تتعامل معه الواجهةُ مباشرةً، لا «changed» الذي تؤجّله النافذةُ المفتوحة.
 */
export function notifyUser(userId: number | null | undefined, event: string): void {
  if (userId == null) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`;
  for (const c of Array.from(clients)) if (c.userId === Number(userId)) write(c, frame);
}

function write(c: LiveClient, frame: string) {
  try {
    c.res.write(frame);
    (c.res as any).flush?.();
  } catch {
    clients.delete(c);
  }
}

let cachedBuild: string | null | undefined;

/** يقرأ `<dir>/public/build-id.txt` — وبلا ملفٍّ أو بملفٍّ فارغ: لا رقم. */
export function readBuildIdFile(baseDir: string): string | null {
  try {
    const v = fs.readFileSync(path.resolve(baseDir, "public", "build-id.txt"), "utf8").trim();
    return v || null;
  } catch {
    return null;
  }
}

/**
 * **رقمُ النسخة** — يكتبه البناءُ نفسُه في `build-id.txt` بجانب الواجهة (`dist/public`، ومنها يخدمها `static.ts` بالمسار نفسِه)،
 * والواجهةُ تحمل الرقمَ ذاته (`__APP_BUILD__`). وفي التطوير لا رقم: صفحةٌ تُخدم من `vite` لا من بناءٍ له رقم.
 */
export function liveBuildId(): string | null {
  if (cachedBuild !== undefined) return cachedBuild;
  cachedBuild = process.env.NODE_ENV === "production"
    ? readBuildIdFile(typeof __dirname !== "undefined" ? __dirname : process.cwd())
    : null;
  return cachedBuild;
}

/**
 * **مستمعو «كتابةٌ نجحت»** في الخادم نفسِه — يُنادَون بعد كلّ كتابةٍ ناجحة على `/api/…` (ولو كانت مستثناةً من إشارة الشاشات)، بلا انتظار.
 * أوّلُهم مطابقةُ نسبة مستشفى العين (§4.fz): دفعةٌ تُضاف أو تُحذف أو تُصحَّح تغيّر عزلَ يومها. ولا يُنادَون لما يكتبه مؤقّتٌ في الخادم.
 */
const writeListeners: Array<() => void> = [];
export function onSuccessfulWrite(cb: () => void): void {
  writeListeners.push(cb);
}
function fireWriteListeners() {
  for (const cb of writeListeners) {
    try { cb(); } catch (e) { console.error("[live] write listener failed:", e); }
  }
}

/** وسيطُ الكتابة: يُركَّب قبل النقاط، ويُرسل الإشارةَ بعد أن ينتهي الردّ بنجاح. */
export const liveBroadcastMiddleware: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const p = req.originalUrl ?? req.url;
  const m = String(req.method ?? "").toUpperCase();
  if (writeListeners.length && (m === "POST" || m === "PUT" || m === "PATCH" || m === "DELETE") && String(p).startsWith("/api/")) {
    res.on("finish", () => { if (res.statusCode < 400) fireWriteListeners(); });
  }
  if (isBroadcastWrite(req.method, p)) {
    const origin = typeof req.get(LIVE_ORIGIN_HEADER) === "string" ? String(req.get(LIVE_ORIGIN_HEADER)).slice(0, 64) : null;
    res.on("finish", () => {
      if (res.statusCode < 400) notifyChange(origin);
    });
  }
  next();
};

/** `GET /api/live/stream` — اتصالُ الصفحة الدائم (لمن دخل وحده). */
export function registerLiveStream(app: Express, isAuthenticated: RequestHandler) {
  app.get("/api/live/stream", isAuthenticated, (req: Request, res: Response) => {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    //  `no-transform`: وسيطُ الضغط يتخطّاه فلا يحبس الإشارات في ذاكرته حتى يمتلئ.
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    (res as any).flushHeaders?.();
    const uid = Number(getSession(req)?.userId);
    const client: LiveClient = { res, origin: typeof req.query.origin === "string" ? req.query.origin.slice(0, 64) : null,
      userId: Number.isFinite(uid) && uid > 0 ? uid : null };
    clients.add(client);
    write(client, `retry: 3000\nevent: hello\ndata: ${JSON.stringify({ build: liveBuildId() })}\n\n`);
    const beat = setInterval(() => write(client, `: نبضة\n\n`), LIVE_HEARTBEAT_MS);
    const close = () => { clearInterval(beat); clients.delete(client); };
    req.on("close", close);
    res.on("close", close);
  });
}

/** للاختبار: عددُ الصفحات المتّصلة، وإفراغُ الدفعة المعلَّقة فوراً. */
export function liveClientCountForTest(): number { return clients.size; }
export function flushLiveForTest(): void { if (batchTimer) { clearTimeout(batchTimer); flushChanges(); } }
export function setLiveBuildForTest(v: string | null | undefined): void { cachedBuild = v; }
