// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl): قواعدُ خالصة يقرؤها الخادمُ والواجهة.
import { staffInboxLabel, safeInboxLink } from "./staff_inbox";

/**
 * **خدماتُ الدفع المعروفة وحدها** — الخادمُ يرسل إلى العنوان الذي يأتي به المتصفّح، فعنوانٌ غيرُها يُردّ (لا يُستعمل الخادمُ ليطلب عنواناً داخلياً
 * أو خارجياً يختاره المستخدم). غوغل (كروم وأندرويد وإيدج الجديد على كروميوم) · آبل (سفاري وآيفون/آيباد) · موزيلا · ويندوز.
 */
const PUSH_HOST_SUFFIXES = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

export function isAllowedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;
export interface PushSubscriptionInput { endpoint: string; keys: { p256dh: string; auth: string } }

/** ما يرسله المتصفّح (`PushSubscription.toJSON()`) — يُقبل أو يُردّ بسبب. */
export function parsePushSubscription(body: any): PushSubscriptionInput | { error: string } {
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (!isAllowedPushEndpoint(endpoint)) return { error: "عنوان خدمة الإشعارات غير مقبول" };
  if (typeof p256dh !== "string" || !B64URL.test(p256dh) || p256dh.length < 40 || p256dh.length > 200) return { error: "مفتاح الجهاز غير صالح" };
  if (typeof auth !== "string" || !B64URL.test(auth) || auth.length < 8 || auth.length > 100) return { error: "مفتاح الجهاز غير صالح" };
  return { endpoint, keys: { p256dh, auth } };
}

export interface PushPayload {
  id: number; title: string; body: string; url: string;
  /** وسمٌ ثابت يحلّ به الإشعارُ محلَّ سابقه (لوحةُ «الوارد المباشر» — §4.hu)؛ وبلاه وسمُ الصندوق `inbox-<id>`. */
  tag?: string;
  /** بلا صوت ولا اهتزاز — تحديثٌ لا تنبيه. */
  silent?: boolean;
  /** **يُنبّه ولو حلّ محلَّ سابقه بالوسم** (`renotify`)، وبصوتٍ ولو كانت نافذةُ التطبيق تبدو ظاهرة — «الوارد المباشر» بعد ملاحظة المالك
   *  ٢٠٢٦-١٢-٠٢: الصامتُ البديلُ لا يضيء شاشةَ الآيفون المقفول فلا يُرى حتى يُفتح التطبيق (§4.hu التكملة ٢). */
  alert?: boolean;
}

/**
 * **رأسُ الإشعار اسمُ الفرع** (المالك ٢٠٢٦-١١-٣٠: «رأسُ الإشعار لا يعجبني — فلا معنى لـ"كلّ مبلغ يدخل أيّ فرع"، والأصحّ فرعُ كربلاء وتحتها ما حدث»):
 * «فرع كربلاء» (والمركزُ باسمه كما هو)، وتحته النصُّ بلا « — فرع كربلاء» المكرَّر. **وبلا فرعٍ** (الملخّصاتُ) يبقى اسمُ النوع.
 */
export function pushBranchTitle(branchName: string | null | undefined): string | null {
  const n = typeof branchName === "string" ? branchName.trim() : "";
  if (!n) return null;
  return /^(فرع|مركز)\s/.test(n) ? n : `فرع ${n}`;
}

/**
 * **الفرعُ من نصّ الإشعار حين لا يحمله الصفّ** (مراجعةُ Codex على #807): أكثرُ التنبيهات — ومنها «كلُّ مبلغٍ يدخل» — تُكتب بلا `branch_id`
 * عمداً (هو نطاقُ المستلمين: وضعُه يغيّر مَن يصله)، لكنّ نصَّها يحمل « — فرع X» من `ctx`. فيُؤخذ أطولُ اسمِ فرعٍ معروفٍ يطابق العلامة.
 */
export function branchNameFromText(text: string, knownBranchNames: readonly string[] | null | undefined): string | null {
  let best: string | null = null;
  for (const raw of knownBranchNames ?? []) {
    const n = String(raw ?? "").trim();
    if (!n) continue;
    if (text.includes(` — فرع ${n}`) && (!best || n.length > best.length)) best = n;
  }
  return best;
}

/**
 * **اسمُ فرع الإشعار كما يُحفظ مع صفّه** (ترحيل ٢١٥): فرعُ `branch_id` إن وُجد، وإلّا من « — فرع X» في النصّ، وإلّا `''` (لا فرعَ — محسوم).
 */
export function inboxBranchName(text: string, branchIdName: string | null | undefined, knownBranchNames: readonly string[] | null | undefined): string {
  const byId = typeof branchIdName === "string" ? branchIdName.trim() : "";
  return byId || branchNameFromText(text, knownBranchNames) || "";
}

/**
 * **رأسُ الإشعار اسمُ الفرع وتحته ما حدث** — قاعدةٌ واحدة لإشعار الهاتف ونافذة الإشعار داخل التطبيق وقائمة الجرس (المالك ٢٠٢٦-١١-٣٠،
 * وذكّر ٢٠٢٦-١٢-٠١: «رجع يقول كلّ مبلغ يدخل» — كانت القاعدةُ في إشعار الهاتف وحده). وبلا فرعٍ يبقى اسمُ النوع والنصُّ كما هو.
 */
export function inboxDisplay(item: { eventType: string; text: string; branchName?: string | null; knownBranchNames?: readonly string[] | null }): { title: string; body: string } {
  const raw = item.text.replace(/\s+\n/g, "\n").trim();
  const name = (typeof item.branchName === "string" && item.branchName.trim()) ? item.branchName.trim() : branchNameFromText(raw, item.knownBranchNames);
  const branch = pushBranchTitle(name);
  let body = raw;
  if (branch && name) {
    //  العلامتان كلتاهما: « — فرع X» كما يكتبها `ctx` (ومنها « — فرع مركز …» للمركز)، و« — <الرأس>» كما هو.
    for (const m of [` — فرع ${name}`, ` — ${branch}`]) body = body.split(m).join("");
    body = body.replace(/\s+\n/g, "\n").trim() || raw;
  }
  return { title: branch ?? staffInboxLabel(item.eventType), body };
}

/** حمولةُ الإشعار — قصيرةٌ (حدُّ خدمات الدفع ٤ كيلوبايت) ورابطٌ داخليّ وحده. */
export function pushPayloadFor(item: {
  id: number; eventType: string; text: string; linkPath: string | null;
  branchName?: string | null; knownBranchNames?: readonly string[] | null;
}): PushPayload {
  const { title, body } = inboxDisplay(item);
  return {
    id: item.id,
    title,
    body: body.length > 300 ? `${body.slice(0, 297)}…` : body,
    url: safeInboxLink(item.linkPath) ?? "/",
  };
}
