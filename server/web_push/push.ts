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
    const jobs: (() => Promise<void>)[] = [];
    if (!byUser.size) return { ok: 0, failed: 0, failedSubIds: [] };
    const vapid = await getVapidKeys();
    for (const it of items) {
      for (const t of byUser.get(it.userId) ?? []) {
        jobs.push(async () => {
          try {
            const r = await sender(t, JSON.stringify(it.payload), vapid);
            if (r.statusCode >= 200 && r.statusCode < 300) {
              ok++;
              await db.execute(sql`UPDATE staff_push_subscriptions SET last_success_at = now(), failures = 0 WHERE id = ${t.id}`);
            }
          } catch (err: any) {
            const code = Number(err?.statusCode ?? 0);
            if (code === 404 || code === 410) {
              await db.execute(sql`DELETE FROM staff_push_subscriptions WHERE id = ${t.id}`).catch(() => undefined);
            } else {
              failed++;
              failedSubIds.push(t.id);
              await db.execute(sql`
                DELETE FROM staff_push_subscriptions WHERE id = ${t.id} AND failures + 1 >= ${MAX_FAILURES}`).catch(() => undefined);
              await db.execute(sql`UPDATE staff_push_subscriptions SET failures = failures + 1 WHERE id = ${t.id}`).catch(() => undefined);
              console.error(`[web-push] send failed (${code || (err?.name ?? "error")})`);
            }
          }
        });
      }
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
      while (next < jobs.length) await jobs[next++]();
    }));
  } catch {
    failed = Math.max(failed, 1);
    console.error("[web-push] batch failed");
  }
  return { ok, failed, failedSubIds };
}

// ══ الاشتراك — لصاحب الجلسة وحده ═══════════════════════════════════════════════════════════════════
/** الجهازُ يتبع آخرَ مَن فعّله عليه: العنوانُ فريد، فحسابٌ آخر على الجهاز نفسِه يأخذه. */
export async function saveSubscription(userId: number, s: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent: string | null): Promise<void> {
  await db.execute(sql`
    INSERT INTO staff_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
    VALUES (${userId}, ${s.endpoint}, ${s.keys.p256dh}, ${s.keys.auth}, ${userAgent ? userAgent.slice(0, 300) : null})
    ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
      user_agent = EXCLUDED.user_agent, updated_at = now(), failures = 0`);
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
