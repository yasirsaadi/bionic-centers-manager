// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl) في المتصفّح: الدعمُ والتفعيلُ والإيقافُ والمزامنة.
// والتفعيلُ لا يكون إلّا من ضغطة الموظّف (شرطُ المتصفّحات)، وفي الآيفون والآيباد من التطبيق المفتوح من الشاشة الرئيسية وحده.
export type PushSupport = "ok" | "unsupported" | "ios-home-screen";
export interface PushState { support: PushSupport; permission: NotificationPermission | "unsupported"; subscribed: boolean }

function isIOS(): boolean {
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1);
}
function isStandalone(): boolean {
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

async function post(path: string, body: unknown, keepalive = false): Promise<Response> {
  return fetch(path, { method: "POST", credentials: "include", keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

/** من ضغطة الموظّف وحدها. ⟵ `true` حين فُعّلت ووصلت الخادم. */
export async function enablePush(): Promise<{ ok: true } | { ok: false; reason: "denied" | "unsupported" | "failed" }> {
  if (pushSupport() !== "ok") return { ok: false, reason: "unsupported" };
  const perm = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
  if (perm !== "granted") return { ok: false, reason: "denied" };
  try {
    const reg = await registration();
    if (!reg) return { ok: false, reason: "failed" };
    const kr = await fetch("/api/push/public-key", { credentials: "include" });
    if (!kr.ok) return { ok: false, reason: "failed" };
    const { publicKey } = await kr.json();
    const appKey = keyBytes(String(publicKey));
    let sub = await reg.pushManager.getSubscription();
    try {
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
    } catch {
      //  اشتراكٌ قديم بمفتاحٍ آخر — يُلغى ويُعاد.
      if (sub) await sub.unsubscribe().catch(() => undefined);
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
    }
    const r = await post("/api/push/subscribe", sub.toJSON());
    return r.ok ? { ok: true } : { ok: false, reason: "failed" };
  } catch { return { ok: false, reason: "failed" }; }
}

export async function disablePush(): Promise<void> {
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (!sub) return;
  await post("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}

/** عند فتح التطبيق: جهازٌ مفعَّلٌ يُربط بصاحب الجلسة الحاليّة (حسابٌ آخر على الجهاز نفسِه يأخذه). لا يطلب إذناً. */
export async function syncPushOnLoad(): Promise<void> {
  if (pushSupport() !== "ok" || Notification.permission !== "granted") return;
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (sub) await post("/api/push/subscribe", sub.toJSON()).catch(() => undefined);
}

/** قبل الخروج: يُفكّ الجهازُ عن الحساب في الخادم (إذنُ المتصفّح يبقى، والدخولُ التالي يربطه بصاحبه). */
export async function forgetPushOnLogout(): Promise<void> {
  try {
    if (pushSupport() !== "ok") return;
    const reg = await Promise.race([navigator.serviceWorker.getRegistration(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500))]);
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (sub) await Promise.race([post("/api/push/unsubscribe", { endpoint: sub.endpoint }, true), new Promise((r) => setTimeout(r, 1500))]);
  } catch { /* الخروجُ لا ينتظر */ }
}
