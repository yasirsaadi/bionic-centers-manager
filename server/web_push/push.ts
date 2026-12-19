// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl).
//
//  • المفتاحان (VAPID) يولّدهما الخادمُ مرّةً ويحفظهما في `system_settings` — `INSERT … ON CONFLICT DO NOTHING` ثمّ قراءة، فمثيلان معاً يتّفقان.
//  • الإرسالُ بعد التزام تسليم الصندوق (`deliverInboxOnce`) لكلّ جهازٍ لصاحب الإشعار، **لا يُنتظر ولا يُسقط شيئاً**، بمهلةٍ وبعددٍ محدود معاً.
//  • ما تقول خدمةُ الدفع إنّه انتهى (٤٠٤/٤١٠) يُمحى؛ وغيرُه من الفشل يُعدّ (`failures`) ويُمحى بعد عشرين فشلاً متتالياً.
//  • المحتوى مشفَّرٌ للجهاز (معيارُ Web Push) — خدمةُ غوغل أو آبل تنقله ولا تقرؤه.
import webpush from "web-push";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { publicBaseUrl } from "../patient_telegram/config";
import type { PushPayload } from "@shared/web_push";

const SETTING_KEY = "web_push_vapid";
const SEND_TIMEOUT_MS = 10_000;
const CONCURRENCY = 6;
const MAX_FAILURES = 20;
export const MAX_DEVICES_PER_USER = 10;

interface Vapid { publicKey: string; privateKey: string }
let cached: Vapid | null = null;

function parseVapid(v: unknown): Vapid | null {
  try {
    const o = typeof v === "string" ? JSON.parse(v) : v;
    if (o && typeof o.publicKey === "string" && typeof o.privateKey === "string" && o.publicKey && o.privateKey) return { publicKey: o.publicKey, privateKey: o.privateKey };
  } catch { /* تالف */ }
  return null;
}

export async function getVapidKeys(): Promise<Vapid> {
  if (cached) return cached;
  const read = async () => {
    const r = await db.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${SETTING_KEY}`);
    return parseVapid((r.rows[0] as any)?.setting_value ?? null);
  };
  let v = await read();
  if (!v) {
    const gen = webpush.generateVAPIDKeys();
    await db.execute(sql`
      INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${SETTING_KEY}, ${JSON.stringify(gen)}, NOW())
      ON CONFLICT (setting_key) DO NOTHING`);
    v = await read();
  }
  if (!v) throw new Error("web push keys unavailable");
  cached = v;
  return v;
}

export function vapidSubject(): string {
  return publicBaseUrl() ?? "mailto:notifications@bionic-centers.app";
}

export interface PushTarget { id: number; endpoint: string; p256dh: string; auth: string }
export type PushSender = (t: PushTarget, payload: string, vapid: Vapid) => Promise<{ statusCode: number }>;

const realSender: PushSender = async (t, payload, vapid) => {
  const r = await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, {
    TTL: 24 * 60 * 60, urgency: "high", timeout: SEND_TIMEOUT_MS,
    vapidDetails: { subject: vapidSubject(), publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  });
  return { statusCode: r.statusCode };
};
let sender: PushSender = realSender;
/** للاختبار وحده: خدمةُ الدفع مُعترَضة. */
export function setPushSenderForTest(s: PushSender | null): void { sender = s ?? realSender; }

/** يرسل كلَّ إشعارٍ إلى أجهزة صاحبه. يُرجع عددَ الإرسالات الناجحة. لا يرمي. */
export async function sendPushes(items: { userId: number; payload: PushPayload }[]): Promise<number> {
  return (await sendPushesDetailed(items)).ok;
}

/**
 * مثلُ `sendPushes` ومعه **عددُ ما فشل فشلاً عابراً** (`failed` — خطأُ شبكةٍ أو خادمِ الدفع؛ لا الجهازُ الميّت ٤٠٤/٤١٠ فذاك محوٌ لا إعادة،
 * وتعثّرُ الدفعة كلِّها فشلٌ واحدٌ على الأقلّ) — لمن يعيد ما لم يصل (§4.hu).
 */
export async function sendPushesDetailed(items: { userId: number; payload: PushPayload }[],
  /** للإعادة: هذه الأجهزةُ وحدها (أرقامُ صفوف `staff_push_subscriptions`) — فمَن وصله الإشعارُ لا يُنبَّه ثانيةً. */
  opts: { onlySubIds?: ReadonlySet<number> } = {}): Promise<{ ok: number; failed: number; failedSubIds: number[] }> {
  if (!items.length) return { ok: 0, failed: 0, failedSubIds: [] };
  let ok = 0;
  let failed = 0;
  const failedSubIds: number[] = [];
  try {
    const users = Array.from(new Set(items.map((i) => i.userId)));
    const subs = await db.execute(sql`
      SELECT id, user_id, endpoint, p256dh, auth FROM staff_push_subscriptions
       WHERE user_id IN (${sql.join(users.map((u) => sql`${u}`), sql`, `)})`);
    const byUser = new Map<number, PushTarget[]>();
    for (const r of subs.rows as any[]) {
      if (opts.onlySubIds && !opts.onlySubIds.has(Number(r.id))) continue;
      const list = byUser.get(Number(r.user_id)) ?? [];
      list.push({ id: Number(r.id), endpoint: String(r.endpoint), p256dh: String(r.p256dh), auth: String(r.auth) });
      byUser.set(Number(r.user_id), list);
    }
    if (!byUser.size) return { ok: 0, failed: 0, failedSubIds: [] };
    const sends: { target: PushTarget; payload: PushPayload }[] = [];
    for (const it of items) for (const t of byUser.get(it.userId) ?? []) sends.push({ target: t, payload: it.payload });
    const out = await deliverToTargets("staff_push_subscriptions", sends);
    ok = out.ok; failed = out.failed; failedSubIds.push(...out.failedSubIds);
  } catch {
    failed = Math.max(failed, 1);
    console.error("[web-push] batch failed");
  }
  return { ok, failed, failedSubIds };
}

/** نوعُ الجهاز من وصف المتصفّح — للسجلّ وحده. */
export function deviceKind(ua: string | null | undefined): string {
  const u = String(ua ?? "");
  if (/iPhone|iPod/.test(u)) return "iphone";
  if (/iPad/.test(u)) return "ipad";
  if (/Android/.test(u)) return "android";
  if (/Macintosh/.test(u)) return "mac";
  if (/Windows/.test(u)) return "windows";
  return u ? "other" : "unknown";
}

/** جدولا الاشتراك — الموظّفُ والمريض (بوابةُ المريض، ترحيل ٢٢٤): الإرسالُ نفسُه والمحوُ نفسُه. */
type SubTable = "staff_push_subscriptions" | "patient_push_subscriptions";

/**
 * **الإرسالُ إلى أجهزةٍ بعينها** — مشتركٌ بين الموظّف والمريض: ٤٠٤/٤١٠ يمحو الاشتراك، وغيرُه يُعدّ ويُمحى بعد عشرين فشلاً متتالياً.
 * يرمي إن تعذّر المفتاحان (يلتقطه المنادي).
 */
async function deliverToTargets(table: SubTable, sends: { target: PushTarget; payload: PushPayload }[]): Promise<{ ok: number; failed: number; failedSubIds: number[] }> {
  let ok = 0;
  let failed = 0;
  const failedSubIds: number[] = [];
  if (!sends.length) return { ok, failed, failedSubIds };
  const T = sql.raw(table);
  const vapid = await getVapidKeys();
  const jobs = sends.map(({ target: t, payload }) => async () => {
    try {
      const r = await sender(t, JSON.stringify(payload), vapid);
      if (r.statusCode >= 200 && r.statusCode < 300) {
        ok++;
        await db.execute(table === "staff_push_subscriptions"
          ? sql`UPDATE ${T} SET last_success_at = now(), failures = 0 WHERE id = ${t.id}`
          : sql`UPDATE ${T} SET failures = 0 WHERE id = ${t.id}`);
      }
    } catch (err: any) {
      const code = Number(err?.statusCode ?? 0);
      if (code === 404 || code === 410) {
        //  **أثرٌ في السجلّ لكلّ جهازٍ يُمحى** (طلبُ المالك ٢٠٢٦-١٢-١٩ «تنطفئ إشعاراتُ الآيفون»): كان المحوُ صامتاً فلا يُعرف متى انقطع جهازٌ ولماذا.
        //  رقمُ الصفّ والحسابُ ونوعُ الجهاز وحدها — لا عنوانَ ولا مفتاح.
        const gone = await db.execute(table === "staff_push_subscriptions"
          ? sql`DELETE FROM ${T} WHERE id = ${t.id} RETURNING user_id AS owner, user_agent`
          : sql`DELETE FROM ${T} WHERE id = ${t.id} RETURNING device_id AS owner, NULL::text AS user_agent`).catch(() => null);
        const row = (gone?.rows?.[0] ?? null) as any;
        if (row) console.warn(`[web-push] device removed by push service (${code}) table=${table} sub=${t.id} owner=${row.owner} device=${deviceKind(row.user_agent)}`);
      } else {
        failed++;
        failedSubIds.push(t.id);
        await db.execute(sql`DELETE FROM ${T} WHERE id = ${t.id} AND failures + 1 >= ${MAX_FAILURES}`).catch(() => undefined);
        await db.execute(sql`UPDATE ${T} SET failures = failures + 1 WHERE id = ${t.id}`).catch(() => undefined);
        console.error(`[web-push] send failed (${code || (err?.name ?? "error")})`);
      }
    }
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
  return { ok, failed, failedSubIds };
}

/**
 * **إشعارُ المريض إلى هواتفه** (بوابةُ المريض): كلُّ جهازٍ نشِط (غيرُ مُخرَج ولا منتهٍ) لكلّ مريضٍ مذكور. لا يرمي، ويُرجع عددَ ما وصل.
 */
export async function sendPatientPushes(items: { patientId: number; payload: PushPayload }[]): Promise<number> {
  if (!items.length) return 0;
  try {
    const ids = Array.from(new Set(items.map((i) => i.patientId)));
    const subs = await db.execute(sql`
      SELECT s.id, d.patient_id, s.endpoint, s.p256dh, s.auth
        FROM patient_push_subscriptions s JOIN patient_portal_devices d ON d.id = s.device_id
       WHERE d.patient_id IN (${sql.join(ids.map((u) => sql`${u}`), sql`, `)})
         AND d.revoked_at IS NULL AND d.expires_at > now()`);
    const byPatient = new Map<number, PushTarget[]>();
    for (const r of subs.rows as any[]) {
      const list = byPatient.get(Number(r.patient_id)) ?? [];
      list.push({ id: Number(r.id), endpoint: String(r.endpoint), p256dh: String(r.p256dh), auth: String(r.auth) });
      byPatient.set(Number(r.patient_id), list);
    }
    const sends: { target: PushTarget; payload: PushPayload }[] = [];
    //  جهازٌ واحد لا يُنبَّه مرّتين بالإشعار نفسِه (عائلةٌ على هاتفٍ واحد بأكثر من دخول).
    const seen = new Set<string>();
    for (const it of items) for (const t of byPatient.get(it.patientId) ?? []) {
      const k = `${t.endpoint}|${it.payload.id}|${it.payload.tag ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      sends.push({ target: t, payload: it.payload });
    }
    return (await deliverToTargets("patient_push_subscriptions", sends)).ok;
  } catch {
    console.error("[web-push] patient batch failed");
    return 0;
  }
}

// ══ الاشتراك — لصاحب الجلسة وحده ═══════════════════════════════════════════════════════════════════
/** الجهازُ يتبع آخرَ مَن فعّله عليه: العنوانُ فريد، فحسابٌ آخر على الجهاز نفسِه يأخذه. */
export async function saveSubscription(userId: number, s: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent: string | null): Promise<void> {
  await db.execute(sql`
    INSERT INTO staff_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
    VALUES (${userId}, ${s.endpoint}, ${s.keys.p256dh}, ${s.keys.auth}, ${userAgent ? userAgent.slice(0, 300) : null})
    ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
      user_agent = EXCLUDED.user_agent, updated_at = now(), failures = 0`);
  //  **عنوانٌ واحد لهويّةٍ واحدة** (بوابةُ المريض): المتصفّحُ نفسُه بعاملِ خلفيةٍ واحد ومفتاحٍ واحد يعطي العنوانَ نفسَه للموظّف وللمريض —
  //  فالأحدثُ تفعيلاً يأخذه، ولا تصل إشعاراتُ مريضٍ هاتفَ الاستقبال بعد أن عاد إليه موظّفُه.
  await db.execute(sql`DELETE FROM patient_push_subscriptions WHERE endpoint = ${s.endpoint}`);
  //  حدٌّ لكلّ حساب (مراجعةُ ترحيل ٢١٢): الأحدثُ عشرةٌ وحدها، فلا يتضاعف كلُّ تنبيهٍ بعدد ما زُرع.
  await db.execute(sql`
    DELETE FROM staff_push_subscriptions WHERE user_id = ${userId} AND id NOT IN (
      SELECT id FROM staff_push_subscriptions WHERE user_id = ${userId} ORDER BY updated_at DESC, id DESC LIMIT ${MAX_DEVICES_PER_USER})`);
}

/** يفكّ جهازَه وحده — عنوانٌ لحسابٍ آخر لا يُمسّ. */
export async function removeSubscription(userId: number, endpoint: string): Promise<boolean> {
  const r = await db.execute(sql`DELETE FROM staff_push_subscriptions WHERE user_id = ${userId} AND endpoint = ${endpoint} RETURNING id`);
  return r.rows.length > 0;
}
