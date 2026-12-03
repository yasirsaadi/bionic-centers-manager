// **حدُّ محاولات دخول الموظّفين** (قرارُ المالك ٢٠٢٦-١٢-٠٣ — §4.ie). على نمط بوابة المريض (`patient_portal/store.ts`):
// المحاولةُ **تُحجز قبل فحص كلمة السرّ — ذرّياً** (المفاتيحُ تُقفل بترتيبٍ ثابت `FOR UPDATE`) فدفعةُ طلباتٍ متزامنة لا تتجاوز الحدّ،
// وتُعدّ فشلاً مسبقاً؛ وكلمةُ السرّ الصحيحة — أو خطأُ الخادم — يردّها. ثلاثةُ مفاتيح:
//   • `user:<الاسم>|ip:<الجهاز>` — خمسٌ ثمّ إيقافُ ربع ساعة (يُردّ ولو بكلمة السرّ الصحيحة).
//   • `acct:<الاسم>` — كلُّ الأجهزة: بعد عشرين في الساعة محاولةٌ واحدة في الدقيقة (تبطئةٌ لا قفل — لا يُغلق أحدٌ حسابَ غيره).
//   • `ip:<الجهاز>` — ثلاثون بأيّ أسماء: تُردّ الخاطئةُ بعدها، والصحيحةُ تمرّ (شبكةٌ مشتركة لا تُغلق على الجميع).
// وعنوانُ IPv6 يُجمع بشبكته (`/64`): الجهازُ الواحد يملك آلافَ العناوين فيها.
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  STAFF_ACCOUNT_SLOW_AFTER, STAFF_ACCOUNT_SLOW_SECONDS, STAFF_IP_MAX_FAILURES, STAFF_LOCK_MINUTES, STAFF_LOGIN_MAX_FAILURES, STAFF_WINDOW_MINUTES,
} from "@shared/staff_login";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

/** IPv4 كما هو، وIPv6 بأوّل أربع مجموعاتٍ منه (`/64`)، و`::ffff:1.2.3.4` ⟵ `1.2.3.4`. */
export function deviceKeyOf(ip: string | null | undefined): string {
  const raw = String(ip ?? "").trim().toLowerCase();
  if (!raw) return "unknown";
  const mapped = raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  if (!raw.includes(":")) return raw.slice(0, 64);
  const [head, tail = ""] = raw.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = raw.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return full.slice(0, 4).map((x) => (x || "0").replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export interface StaffLoginKeys { user: string; account: string; ip: string }
export const staffLoginKeys = (username: string, ip: string | null | undefined): StaffLoginKeys => {
  const name = String(username).slice(0, 120);
  const dev = deviceKeyOf(ip);
  return { user: `user:${name}|ip:${dev}`, account: `acct:${name}`, ip: `ip:${dev}` };
};

type Row = { key: string; failures: number; window_started_at: string; locked_until: string | null; last_failed_at: string | null };
function stateOf(r: Row, now: Date) {
  const lockExpired = r.locked_until != null && new Date(r.locked_until).getTime() <= now.getTime();
  const windowOver = now.getTime() - new Date(r.window_started_at).getTime() > STAFF_WINDOW_MINUTES * 60_000;
  const fresh = lockExpired || windowOver;
  return {
    failures: fresh ? 0 : Number(r.failures),
    windowStart: fresh ? now : new Date(r.window_started_at),
    lockedUntil: lockExpired || r.locked_until == null ? null : new Date(r.locked_until),
    lastFailedAt: r.last_failed_at ? new Date(r.last_failed_at) : null,
  };
}

export type StaffLoginSlot =
  | { waitSec: number; scope: "user" | "account" }
  | { left: number; lockedUntil: Date | null; ipLocked: boolean };

export async function reserveStaffLoginSlot(keys: StaffLoginKeys, now: Date = new Date()): Promise<StaffLoginSlot> {
  const ordered = [keys.account, keys.ip, keys.user].sort();
  return db.transaction(async (tx) => {
    for (const k of ordered) {
      await tx.execute(sql`INSERT INTO staff_login_attempts (key, failures, window_started_at) VALUES (${k}, 0, ${now}) ON CONFLICT (key) DO NOTHING`);
    }
    const rows = await rowsOf<Row>(tx as any, sql`
      SELECT key, failures, window_started_at, locked_until, last_failed_at FROM staff_login_attempts
       WHERE key IN (${sql.join(ordered.map((k) => sql`${k}`), sql`, `)}) ORDER BY key FOR UPDATE`);
    const st = new Map(rows.map((r) => [r.key, stateOf(r, now)]));
    const u = st.get(keys.user)!, a = st.get(keys.account)!, ip = st.get(keys.ip)!;
    if (u.lockedUntil) return { waitSec: Math.ceil((u.lockedUntil.getTime() - now.getTime()) / 1000), scope: "user" as const };
    if (a.failures >= STAFF_ACCOUNT_SLOW_AFTER && a.lastFailedAt) {
      const wait = a.lastFailedAt.getTime() + STAFF_ACCOUNT_SLOW_SECONDS * 1000 - now.getTime();
      if (wait > 0) return { waitSec: Math.ceil(wait / 1000), scope: "account" as const };
    }
    const ipLocked = ip.lockedUntil != null;
    //  الاسمُ على الجهاز: خمسٌ ثمّ القفل.
    const uf = u.failures + 1;
    const uLock = uf >= STAFF_LOGIN_MAX_FAILURES ? new Date(now.getTime() + STAFF_LOCK_MINUTES * 60_000) : null;
    await tx.execute(sql`UPDATE staff_login_attempts SET failures = ${uf}, window_started_at = ${u.windowStart}, locked_until = ${uLock}, last_failed_at = ${now} WHERE key = ${keys.user}`);
    //  الاسمُ من كلّ الأجهزة: عدٌّ ووقتُ آخر خطأ، بلا قفل.
    await tx.execute(sql`UPDATE staff_login_attempts SET failures = ${a.failures + 1}, window_started_at = ${a.windowStart}, last_failed_at = ${now} WHERE key = ${keys.account}`);
    //  الجهاز: لا يُعدّ وهو مقفول (فلا يمتدّ القفلُ بلا نهاية)، وإلّا ثلاثون ثمّ القفل.
    if (!ipLocked) {
      const f = ip.failures + 1;
      const lock = f >= STAFF_IP_MAX_FAILURES ? new Date(now.getTime() + STAFF_LOCK_MINUTES * 60_000) : null;
      await tx.execute(sql`UPDATE staff_login_attempts SET failures = ${f}, window_started_at = ${ip.windowStart}, locked_until = ${lock}, last_failed_at = ${now} WHERE key = ${keys.ip}`);
    }
    return { left: Math.max(0, STAFF_LOGIN_MAX_FAILURES - uf), lockedUntil: uLock, ipLocked };
  });
}

/** كلمةُ السرّ صحيحة (أو خطأُ خادم): الاسمُ على هذا الجهاز يبدأ من جديد، والاسمُ والجهازُ تُردّ إليهما هذه المحاولةُ وحدها. */
export async function refundStaffLoginSlot(keys: StaffLoginKeys, opts: { ipCounted: boolean }): Promise<void> {
  await db.transaction(async (tx) => {
    //  بترتيب الحجز نفسِه — فلا جمودَ مع حجزٍ متزامن.
    for (const k of [keys.account, keys.ip, keys.user].sort()) {
      if (k === keys.user) await tx.execute(sql`DELETE FROM staff_login_attempts WHERE key = ${k}`);
      else if (k === keys.account) await tx.execute(sql`UPDATE staff_login_attempts SET failures = GREATEST(failures - 1, 0) WHERE key = ${k}`);
      else if (opts.ipCounted) await tx.execute(sql`
        UPDATE staff_login_attempts SET failures = GREATEST(failures - 1, 0),
               locked_until = CASE WHEN failures - 1 < ${STAFF_IP_MAX_FAILURES} THEN NULL ELSE locked_until END
         WHERE key = ${k}`);
    }
  });
}

/** المسؤولُ غيّر كلمةَ سرّ الموظّف: إيقافُ اسمه وتبطئتُه تُرفعان على كلّ جهاز. */
export async function clearStaffLoginLocks(username: string): Promise<void> {
  const name = String(username).toLowerCase().trim();
  const esc = name.replace(/[\\%_]/g, (c) => "\\" + c);
  await db.execute(sql`DELETE FROM staff_login_attempts WHERE key LIKE ${`user:${esc}|ip:%`} OR key = ${`acct:${name}`}`);
}
