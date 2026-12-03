// **بوابةُ المريض — الطبقةُ الصغيرة تحت المسارات**: الكودُ، والأجهزةُ، والمحاولاتُ، والصندوقُ (ترحيل ٢٢٤).
import { createHash, randomBytes, randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  PORTAL_DEVICE_DAYS, PORTAL_IP_MAX_FAILURES, PORTAL_LOCK_MINUTES, PORTAL_MAX_FAILURES, PORTAL_WINDOW_HOURS,
} from "@shared/patient_portal";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];
const E = (ex?: Ex | null): Ex => ex ?? (db as any);

// ══ الساعة — يحقنها الاختبار ═══════════════════════════════════════════════════════════════════════════════
let clock: () => Date = () => new Date();
export const portalNow = (): Date => clock();
/** للاختبار وحده: لحظةٌ ثابتة أو متقدّمة. */
export function setPortalClockForTest(fn: (() => Date) | null): void { clock = fn ?? (() => new Date()); }

const DAY_MS = 24 * 3600_000;
export const deviceExpiryFrom = (now: Date): Date => new Date(now.getTime() + PORTAL_DEVICE_DAYS * DAY_MS);

// ══ الكود ═══════════════════════════════════════════════════════════════════════════════════════════════════
const newCode = (avoid?: string | null): string => {
  for (;;) {
    const c = String(randomInt(0, 100_000)).padStart(5, "0");
    if (c !== avoid) return c;
  }
};

/** الكودُ الحاليّ — يُنشأ أوّلَ مرّة. (لا يُفحص هنا أهليةٌ: المنادي يفحص.) */
export async function ensurePortalCodeTx(ex: Ex | null | undefined, patientId: number, byUserId: number | null = null): Promise<string> {
  await E(ex).execute(sql`
    INSERT INTO patient_portal_access (patient_id, code, code_issued_at, code_issued_by)
    VALUES (${patientId}, ${newCode()}, ${portalNow()}, ${byUserId})
    ON CONFLICT (patient_id) DO NOTHING`);
  const [r] = await rowsOf<{ code: string }>(E(ex), sql`SELECT code FROM patient_portal_access WHERE patient_id = ${patientId}`);
  return String(r.code);
}

/** كودٌ جديد (بعد الدخول الناجح، أو «كود جديد» من الاستقبال) — غيرُ السابق. */
export async function rotatePortalCodeTx(ex: Ex | null | undefined, patientId: number, byUserId: number | null = null): Promise<string> {
  const [old] = await rowsOf<{ code: string }>(E(ex), sql`SELECT code FROM patient_portal_access WHERE patient_id = ${patientId} FOR UPDATE`);
  const code = newCode(old?.code ?? null);
  await E(ex).execute(sql`
    INSERT INTO patient_portal_access (patient_id, code, code_issued_at, code_issued_by)
    VALUES (${patientId}, ${code}, ${portalNow()}, ${byUserId})
    ON CONFLICT (patient_id) DO UPDATE SET code = EXCLUDED.code, code_issued_at = EXCLUDED.code_issued_at, code_issued_by = EXCLUDED.code_issued_by`);
  return code;
}

// ══ الأجهزة ═════════════════════════════════════════════════════════════════════════════════════════════════
export const hashToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");
export const newDeviceToken = (): string => randomBytes(32).toString("base64url");

/** وصفٌ قصير للجهاز من متصفّحه — «آيفون» · «أندرويد» · «حاسوب». */
export function deviceLabelFromUa(ua: string | null | undefined): string {
  const u = String(ua ?? "");
  if (/iPhone|iPad|iPod/i.test(u)) return /iPad/i.test(u) ? "آيباد" : "آيفون";
  if (/Android/i.test(u)) return "أندرويد";
  if (/Windows|Macintosh|Linux|CrOS/i.test(u)) return "حاسوب";
  return "جهاز";
}

export async function createDeviceTx(ex: Ex, patientId: number, label: string | null): Promise<{ id: number; token: string; expiresAt: Date }> {
  const token = newDeviceToken();
  const now = portalNow();
  const expiresAt = deviceExpiryFrom(now);
  const [r] = await rowsOf<{ id: number }>(ex, sql`
    INSERT INTO patient_portal_devices (patient_id, token_hash, label, created_at, last_used_at, expires_at)
    VALUES (${patientId}, ${hashToken(token)}, ${label}, ${now}, ${now}, ${expiresAt}) RETURNING id`);
  return { id: Number(r.id), token, expiresAt };
}

export interface DeviceRow { id: number; patientId: number; expiresAt: Date; lastUsedAt: Date; revokedAt: Date | null }

export async function deviceByToken(token: string): Promise<DeviceRow | null> {
  const [r] = await rowsOf<any>(db as any, sql`
    SELECT id, patient_id, expires_at, last_used_at, revoked_at FROM patient_portal_devices WHERE token_hash = ${hashToken(token)}`);
  if (!r) return null;
  return { id: Number(r.id), patientId: Number(r.patient_id), expiresAt: new Date(r.expires_at), lastUsedAt: new Date(r.last_used_at), revokedAt: r.revoked_at ? new Date(r.revoked_at) : null };
}

/** يُجدّد الانتهاءَ سنةً من الآن. */
export async function refreshDevice(id: number, now: Date): Promise<Date> {
  const exp = deviceExpiryFrom(now);
  await db.execute(sql`UPDATE patient_portal_devices SET expires_at = ${exp}, last_used_at = ${now} WHERE id = ${id} AND revoked_at IS NULL`);
  return exp;
}

export async function touchDevice(id: number, now: Date): Promise<void> {
  await db.execute(sql`UPDATE patient_portal_devices SET last_used_at = ${now} WHERE id = ${id} AND revoked_at IS NULL`);
}

export async function revokeDeviceTx(ex: Ex | null | undefined, id: number, by: number | null, reason: string): Promise<boolean> {
  const r = await rowsOf(E(ex), sql`
    UPDATE patient_portal_devices SET revoked_at = ${portalNow()}, revoked_by = ${by}, revoke_reason = ${reason}
     WHERE id = ${id} AND revoked_at IS NULL RETURNING id`);
  //  ولا إشعارَ هاتفٍ بعد الخروج.
  await E(ex).execute(sql`DELETE FROM patient_push_subscriptions WHERE device_id = ${id}`);
  return r.length > 0;
}

/** أجهزةُ المريض النشطة (للموظّف) — بلا أيّ رمز. */
export async function listActiveDevices(patientId: number): Promise<{ id: number; label: string | null; createdAt: string; lastUsedAt: string; push: boolean }[]> {
  const now = portalNow();
  return (await rowsOf<any>(db as any, sql`
    SELECT d.id, d.label, d.created_at, d.last_used_at,
           EXISTS (SELECT 1 FROM patient_push_subscriptions s WHERE s.device_id = d.id) AS push
      FROM patient_portal_devices d
     WHERE d.patient_id = ${patientId} AND d.revoked_at IS NULL AND d.expires_at > ${now}
     ORDER BY d.last_used_at DESC, d.id DESC`)).map((r) => ({
      id: Number(r.id), label: r.label ?? null, createdAt: new Date(r.created_at).toISOString(),
      lastUsedAt: new Date(r.last_used_at).toISOString(), push: r.push === true,
    }));
}

export async function hasActiveDevice(patientId: number): Promise<boolean> {
  const r = await rowsOf(db as any, sql`
    SELECT 1 FROM patient_portal_devices WHERE patient_id = ${patientId} AND revoked_at IS NULL AND expires_at > ${portalNow()} LIMIT 1`);
  return r.length > 0;
}

// ══ المحاولات ═══════════════════════════════════════════════════════════════════════════════════════════════
export const phoneAttemptKey = (phone: string): string => `phone:${phone}`;
export const ipAttemptKey = (ip: string): string => `ip:${ip}`;
const maxFor = (key: string) => (key.startsWith("ip:") ? PORTAL_IP_MAX_FAILURES : PORTAL_MAX_FAILURES);

/** ثوانٍ باقية على أطول إيقافٍ قائم بين المفاتيح — و٠ بلا إيقاف. */
export async function lockedForSec(keys: string[], now: Date): Promise<number> {
  if (!keys.length) return 0;
  const rs = await rowsOf<{ locked_until: string }>(db as any, sql`
    SELECT locked_until FROM patient_portal_attempts
     WHERE key IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)}) AND locked_until IS NOT NULL AND locked_until > ${now}`);
  let ms = 0;
  for (const r of rs) ms = Math.max(ms, new Date(r.locked_until).getTime() - now.getTime());
  return Math.ceil(ms / 1000);
}

/** محاولةٌ خاطئة على مفتاح — يُرجع ما بقي من المحاولات وموعدَ الإيقاف إن وقع. */
export async function recordFailure(key: string, now: Date): Promise<{ left: number; lockedUntil: Date | null }> {
  const max = maxFor(key);
  return db.transaction(async (tx) => {
    await tx.execute(sql`INSERT INTO patient_portal_attempts (key, failures, window_started_at) VALUES (${key}, 0, ${now}) ON CONFLICT (key) DO NOTHING`);
    const [r] = await rowsOf<{ failures: number; window_started_at: string; locked_until: string | null }>(tx as any, sql`
      SELECT failures, window_started_at, locked_until FROM patient_portal_attempts WHERE key = ${key} FOR UPDATE`);
    const lockExpired = r.locked_until != null && new Date(r.locked_until).getTime() <= now.getTime();
    const windowOver = now.getTime() - new Date(r.window_started_at).getTime() > PORTAL_WINDOW_HOURS * 3600_000;
    let failures = lockExpired || windowOver ? 0 : Number(r.failures);
    const windowStart = lockExpired || windowOver ? now : new Date(r.window_started_at);
    failures += 1;
    let lockedUntil: Date | null = lockExpired ? null : (r.locked_until ? new Date(r.locked_until) : null);
    if (failures >= max) lockedUntil = new Date(now.getTime() + PORTAL_LOCK_MINUTES * 60_000);
    await tx.execute(sql`
      UPDATE patient_portal_attempts SET failures = ${failures}, window_started_at = ${windowStart}, locked_until = ${lockedUntil}
       WHERE key = ${key}`);
    return { left: Math.max(0, max - failures), lockedUntil };
  });
}

export async function resetAttemptsTx(ex: Ex, key: string): Promise<void> {
  await ex.execute(sql`DELETE FROM patient_portal_attempts WHERE key = ${key}`);
}

// ══ الصندوق ═════════════════════════════════════════════════════════════════════════════════════════════════
/** صفٌّ في صندوق المريض — مرّةً واحدة لكلّ بصمة. يُرجع رقمَه أو `null` إن سبق. */
export async function insertInboxTx(ex: Ex | null | undefined, p: { patientId: number; kind: string; text: string; appointmentId?: number | null; dedupeKey?: string | null }): Promise<number | null> {
  const [r] = await rowsOf<{ id: number }>(E(ex), sql`
    INSERT INTO patient_inbox (patient_id, kind, text, appointment_id, dedupe_key, created_at)
    VALUES (${p.patientId}, ${p.kind}, ${p.text}, ${p.appointmentId ?? null}, ${p.dedupeKey ?? null}, ${portalNow()})
    ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`);
  return r ? Number(r.id) : null;
}
