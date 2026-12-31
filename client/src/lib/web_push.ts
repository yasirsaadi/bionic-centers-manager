// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl) في المتصفّح: الدعمُ والتفعيلُ والإيقافُ والمزامنة.
// والتفعيلُ لا يكون إلّا من ضغطة الموظّف (شرطُ المتصفّحات)، وفي الآيفون والآيباد من التطبيق المفتوح من الشاشة الرئيسية وحده.
/** نقاطُ الموظّف (`/api/push/*`)، وصفحةُ المريض تمرّر `PORTAL_PUSH_BASE` — الجهازُ مربوطٌ بجهاز البوابة لا بحساب موظّف. */
export const STAFF_PUSH_BASE = "/api/push";
export const PORTAL_PUSH_BASE = "/api/portal/push";
export type PushSupport = "ok" | "unsupported" | "ios-home-screen";
export interface PushState { support: PushSupport; permission: NotificationPermission | "unsupported"; subscribed: boolean }

export function isIOS(): boolean {
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1);
}
export function isStandalone(): boolean {
  try { return window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true; } catch { return false; }
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  const has = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIOS() && !isStandalone()) return "ios-home-screen";
  return has ? "ok" : "unsupported";
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((r) => setTimeout(() => r(null), 8000)),
    ]);
    return reg ?? null;
  } catch { return null; }
}

export async function pushState(): Promise<PushState> {
  const support = pushSupport();
  if (support !== "ok") return { support, permission: "unsupported", subscribed: false };
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  return { support, permission: Notification.permission, subscribed: !!sub && Notification.permission === "granted" };
}

function keyBytes(b64: string): Uint8Array {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** اشتراكُ الجهاز بمفتاح الخادم الحاليّ — **وبمفتاحٍ آخر قديم يُلغى ويُجدَّد** (مراجعةُ ترحيل ٢١٢: كان يبقى مربوطاً بمفتاحٍ لا يعمل). */
async function currentSubscription(reg: ServiceWorkerRegistration, appKey: Uint8Array, base = STAFF_PUSH_BASE): Promise<PushSubscription> {
  const old = await reg.pushManager.getSubscription();
  if (old && sameKey(old.options?.applicationServerKey, appKey)) return old;
  if (old) {
    await post(`${base}/unsubscribe`, { endpoint: old.endpoint }).catch(() => undefined);
    await old.unsubscribe().catch(() => undefined);
  }
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
}

async function serverKey(base = STAFF_PUSH_BASE): Promise<Uint8Array | null> {
  try {
    const kr = await fetch(`${base}/public-key`, { credentials: "include" });
    if (!kr.ok) return null;
    return keyBytes(String((await kr.json()).publicKey));
  } catch { return null; }
}

async function post(path: string, body: unknown, keepalive = false): Promise<Response> {
  return fetch(path, { method: "POST", credentials: "include", keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

/** من ضغطة الموظّف وحدها. ⟵ `true` حين فُعّلت ووصلت الخادم. */
export async function enablePush(base = STAFF_PUSH_BASE): Promise<{ ok: true } | { ok: false; reason: "denied" | "unsupported" | "failed" }> {
  if (pushSupport() !== "ok") return { ok: false, reason: "unsupported" };
  const perm = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
  if (perm !== "granted") return { ok: false, reason: "denied" };
  try {
    const reg = await registration();
    if (!reg) return { ok: false, reason: "failed" };
    const appKey = await serverKey(base);
    if (!appKey) return { ok: false, reason: "failed" };
    const sub = await currentSubscription(reg, appKey, base);
    const r = await post(`${base}/subscribe`, sub.toJSON());
    if (r.ok) rememberOn(base, true);
    return r.ok ? { ok: true } : { ok: false, reason: "failed" };
  } catch { return { ok: false, reason: "failed" }; }
}

export async function disablePush(): Promise<void> {
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  rememberOn(STAFF_PUSH_BASE, false);
  if (!sub) return;
  await post("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}

/**
 * **علامةُ «فعّلها صاحبُ الجهاز»** (التكملة ٢ — ٢٠٢٦-١٢-٣٠، تكرّر انطفاءُ إشعارات آيفون المالك): تُكتب حين تنجح الربطُ وتُمحى بـ«إيقاف»
 * أو الخروج — فإن فُتح التطبيقُ والاشتراكُ زال والعلامةُ قائمة فقد أسقطه شيءٌ غيرُ صاحبه (الآيفونُ نفسُه، أو إذنُ الإشعارات).
 */
const ON_KEY = (base: string) => (base === STAFF_PUSH_BASE ? "bc_push_on" : `bc_push_on:${base}`);
export function rememberOn(base: string, on: boolean): void {
  try { if (on) localStorage.setItem(ON_KEY(base), "1"); else localStorage.removeItem(ON_KEY(base)); } catch { /* */ }
}
export function wasOn(base: string): boolean {
  try { return localStorage.getItem(ON_KEY(base)) === "1"; } catch { return false; }
}

export type PushDiagReason = "lost-restored" | "lost-needs-tap" | "not-granted" | "no-registration";
const reported = new Set<string>();
/** سطرٌ في سجلّ الخادم مرّةً لكلّ سببٍ في الصفحة — متى وبأيّ إذن زال الاشتراك. للموظّفين وحدهم. */
function reportDiag(base: string, reason: PushDiagReason): void {
  if (base !== STAFF_PUSH_BASE || reported.has(reason)) return;
  reported.add(reason);
  const permission = typeof Notification === "undefined" ? "unsupported" : Notification.permission;
  void post(`${base}/diag`, { reason, permission }).catch(() => undefined);
}

/**
 * نتيجةُ الربط عند الفتح: `linked` رُبط · `skip` لا شيءَ يُربط (لم يُفعَّل قطّ أو أُوقف بيد صاحبه) ·
 * `restored` زال الاشتراكُ فأُعيد بلا ضغطة · `needs-tap` زال ولم يُعَد — **يُعرض للموظّف شريطٌ بزرّ «أعِد التفعيل»**.
 */
export type PushSyncResult = "linked" | "skip" | "restored" | "needs-tap";

/** عند فتح التطبيق: جهازٌ مفعَّلٌ يُربط بصاحب الجلسة الحاليّة (حسابٌ آخر على الجهاز نفسِه يأخذه). لا يطلب إذناً. */
export async function syncPushOnLoad(base = STAFF_PUSH_BASE): Promise<PushSyncResult> {
  if (pushSupport() !== "ok") return "skip";
  const flagged = wasOn(base);
  if (Notification.permission !== "granted") {
    //  الإذنُ لم يعد ممنوحاً وصاحبُه فعّله: لا يُطلب إذنٌ بلا ضغطة — الشريطُ يطلبه.
    if (!flagged) return "skip";
    reportDiag(base, "not-granted");
    return "needs-tap";
  }
  const reg = await registration();
  if (!reg) { if (flagged) reportDiag(base, "no-registration"); return "skip"; }
  const existing = await reg.pushManager.getSubscription().catch(() => null);
  if (!existing) {
    if (!flagged) return "skip";
    //  **زال الاشتراكُ والإذنُ ممنوح** — يُعاد بلا ضغطة إن قبله المتصفّح، وإلّا فالشريط.
    try {
      const appKey = await serverKey(base);
      if (!appKey) return "skip";
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
      const r = await post(`${base}/subscribe`, sub.toJSON());
      if (!r.ok) throw new Error("subscribe");
      reportDiag(base, "lost-restored");
      return "restored";
    } catch {
      reportDiag(base, "lost-needs-tap");
      return "needs-tap";
    }
  }
  const appKey = await serverKey(base);
  if (!appKey) return "skip";
  try {
    const sub = await currentSubscription(reg, appKey, base);
    const r = await post(`${base}/subscribe`, sub.toJSON());
    if (r.ok) { rememberOn(base, true); return "linked"; }
  } catch { /* يُعاد في الفتح التالي */ }
  return "skip";
}

/**
 * قبل الخروج: يُفكّ الجهازُ عن الحساب في الخادم **وتُنتظر الإجابة** (مراجعةُ ترحيل ٢١٢: كان الخروجُ يسبقها فيُردّ الفكُّ بلا جلسة)؛
 * وإن لم يُفكّ لأيّ سبب يُلغى الاشتراكُ في المتصفّح نفسِه — فتردّ خدمةُ الدفع ٤١٠ ويمحو الخادمُ الصفّ — فلا تصل إشعاراتُه جهازاً تركه.
 */
export async function forgetPushOnLogout(): Promise<void> {
  try {
    if (pushSupport() !== "ok") return;
    //  الخروجُ فكٌّ مقصود — فلا يُعرض بعد الدخول التالي شريطُ «توقّفت».
    rememberOn(STAFF_PUSH_BASE, false);
    const reg = await Promise.race([navigator.serviceWorker.getRegistration(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 2000))]);
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (!sub) return;
    const r = await Promise.race([post("/api/push/unsubscribe", { endpoint: sub.endpoint }).then((x) => x.ok).catch(() => false),
      new Promise<boolean>((res) => setTimeout(() => res(false), 5000))]);
    if (!r) await sub.unsubscribe().catch(() => undefined);
  } catch { /* الخروجُ لا ينتظر أكثر */ }
}
