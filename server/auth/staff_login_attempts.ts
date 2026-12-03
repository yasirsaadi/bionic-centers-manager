// **حدُّ محاولات دخول الموظّفين** (قرارُ المالك ٢٠٢٦-١٢-٠٣ — §4.ie). على نمط بوابة المريض (`patient_portal/store.ts`):
// المحاولةُ **تُحجز قبل فحص كلمة السر — ذرّياً** (المفاتيحُ تُقفل بترتيبٍ ثابت `FOR UPDATE`) فدفعةُ طلباتٍ متزامنة لا تتجاوز الحدّ،
// وتُعدّ فشلاً مسبقاً؛ والنجاحُ (أو كلمةُ سرٍّ صحيحة رُفضت لسببٍ آخر — فرعٌ مغلق مثلاً) يردّها.
//   • `user:<الاسم>|ip:<الجهاز>` — خمسٌ ثمّ إيقافُ ربع ساعة: لا يوقف موظّفاً حقيقياً على جهازه من جهازٍ آخر.
//   • `ip:<الجهاز>` — ثلاثون بأيّ أسماء في الساعة: لا يجرّب جهازٌ أسماءً كثيرة.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { STAFF_IP_MAX_FAILURES, STAFF_LOCK_MINUTES, STAFF_LOGIN_MAX_FAILURES, STAFF_WINDOW_MINUTES } from "@shared/staff_login";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

export interface StaffLoginKeys { user: string; ip: string }
export const staffLoginKeys = (username: string, ip: string | null | undefined): StaffLoginKeys => {
  const addr = String(ip ?? "unknown").slice(0, 80);
  return { user: `user:${String(username).slice(0, 120)}|ip:${addr}`, ip: `ip:${addr}` };
};
const maxFor = (key: string) => (key.startsWith("ip:") ? STAFF_IP_MAX_FAILURES : STAFF_LOGIN_MAX_FAILURES);

function stateOf(r: { failures: number; window_started_at: string; locked_until: string | null }, now: Date) {
  const lockExpired = r.locked_until != null && new Date(r.locked_until).getTime() <= now.getTime();
  const windowOver = now.getTime() - new Date(r.window_started_at).getTime() > STAFF_WINDOW_MINUTES * 60_000;
  const fresh = lockExpired || windowOver;
  return {
    failures: fresh ? 0 : Number(r.failures),
    windowStart: fresh ? now : new Date(r.window_started_at),
    lockedUntil: lockExpired || r.locked_until == null ? null : new Date(r.locked_until),
  };
}

export type StaffLoginSlot = { waitSec: number } | { left: number; lockedUntil: Date | null };

/** يحجز محاولة: `{ waitSec }` إن كان موقوفاً (بلا عدّ)، وإلّا كم بقي لهذا الاسم على هذا الجهاز وإيقافٌ إن بلغته هذه المحاولة. */
export async function reserveStaffLoginSlot(keys: StaffLoginKeys, now: Date = new Date()): Promise<StaffLoginSlot> {
  const ordered = [keys.ip, keys.user].sort();
  return db.transaction(async (tx) => {
    for (const k of ordered) {
      await tx.execute(sql`INSERT INTO staff_login_attempts (key, failures, window_started_at) VALUES (${k}, 0, ${now}) ON CONFLICT (key) DO NOTHING`);
    }
    const rows = await rowsOf<{ key: string; failures: number; window_started_at: string; locked_until: string | null }>(tx as any, sql`
      SELECT key, failures, window_started_at, locked_until FROM staff_login_attempts
       WHERE key IN (${sql.join(ordered.map((k) => sql`${k}`), sql`, `)}) ORDER BY key FOR UPDATE`);
    const st = new Map(rows.map((r) => [r.key, stateOf(r, now)]));
    let waitMs = 0;
    for (const v of Array.from(st.values())) if (v.lockedUntil) waitMs = Math.max(waitMs, v.lockedUntil.getTime() - now.getTime());
    if (waitMs > 0) return { waitSec: Math.ceil(waitMs / 1000) };
    const out: Record<string, { left: number; lockedUntil: Date | null }> = {};
    for (const k of ordered) {
      const v = st.get(k)!;
      const failures = v.failures + 1;
      const lockedUntil = failures >= maxFor(k) ? new Date(now.getTime() + STAFF_LOCK_MINUTES * 60_000) : null;
      await tx.execute(sql`UPDATE staff_login_attempts SET failures = ${failures}, window_started_at = ${v.windowStart}, locked_until = ${lockedUntil} WHERE key = ${k}`);
      out[k] = { left: Math.max(0, maxFor(k) - failures), lockedUntil };
    }
    const locks = Object.values(out).map((o) => o.lockedUntil).filter(Boolean) as Date[];
    return { left: Math.min(out[keys.user].left, out[keys.ip].left), lockedUntil: locks.length ? new Date(Math.max(...locks.map((d) => d.getTime()))) : null };
  });
}

/** كلمةُ السرّ صحيحة: الاسمُ على هذا الجهاز يبدأ من جديد، والجهازُ تُردّ إليه محاولتُه (وإيقافٌ أوقعته هي وحدها يُرفع). */
export async function refundStaffLoginSlot(keys: StaffLoginKeys): Promise<void> {
  await db.transaction(async (tx) => {
    //  بترتيب الحجز نفسِه — فلا جمودَ مع حجزٍ متزامن.
    for (const k of [keys.ip, keys.user].sort()) {
      if (k === keys.user) await tx.execute(sql`DELETE FROM staff_login_attempts WHERE key = ${k}`);
      else await tx.execute(sql`
        UPDATE staff_login_attempts SET failures = GREATEST(failures - 1, 0),
               locked_until = CASE WHEN failures - 1 < ${STAFF_IP_MAX_FAILURES} THEN NULL ELSE locked_until END
         WHERE key = ${k}`);
    }
  });
}

/** المسؤولُ غيّر كلمةَ سرّ الموظّف: إيقافُ اسمه يُرفع على كلّ جهاز. */
export async function clearStaffLoginLocks(username: string): Promise<void> {
  await db.execute(sql`DELETE FROM staff_login_attempts WHERE key LIKE ${`user:${String(username).toLowerCase().trim().replace(/[\\%_]/g, (c) => "\\" + c)}|ip:%`}`);
}
