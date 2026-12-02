// **«الوارد المباشر» على شاشة قفل الهاتف** (طلبُ المالك ٢٠٢٦-١٢-٠٢ — §4.hu): بعد كلّ كتابةٍ ناجحة (`onSuccessfulWrite`) تُحسب أرقامُ
// اللوحة نفسُها (`computeLiveIncome`)، **وإن تغيّرت** يُرسل إشعارٌ واحد بوسمٍ ثابت (`LIVE_INCOME_PUSH_TAG`) فيحلّ محلَّ سابقه، إلى أجهزة
// المسؤولين الذين شغّلوه وحدهم (`system_settings.live_income_push_users`). **ولا يُنتظر** ولا يُسقط الكتابةَ إن فشل.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { onSuccessfulWrite } from "../live/updates";
import { sendPushes } from "../web_push/push";
import { computeLiveIncome } from "./snapshot";
import { LIVE_INCOME_PUSH_TAG, liveIncomePushText, liveIncomeSignature } from "@shared/live_income_push";

const SETTING_KEY = "live_income_push_users";
/** نافذةُ التجميع: أوّلُ كتابةٍ تفتحها وما بعدها داخلها لا يؤجّلها — فتتابعُ الكتابات لا يحبس الإشعار. */
export const LIVE_INCOME_WINDOW_MS = 3_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let lastSent: string | null = null;
let started = false;

function parseUsers(v: unknown): number[] {
  try {
    const arr = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(arr) ? Array.from(new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))) : [];
  } catch { return []; }
}

/** المسؤولون الذين شغّلوه — والحسابُ المعطَّل أو الذي لم يعد مسؤولاً لا يصله شيء ولو بقي في القائمة. */
export async function liveIncomeRecipients(): Promise<number[]> {
  const r = await db.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${SETTING_KEY}`);
  const ids = parseUsers((r.rows[0] as any)?.setting_value ?? null);
  if (!ids.length) return [];
  const ok = await db.execute(sql`
    SELECT id FROM system_users WHERE id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) AND is_active = true AND role = 'admin'`);
  return (ok.rows as any[]).map((x) => Number(x.id));
}

export async function liveIncomeEnabledFor(userId: number): Promise<boolean> {
  return (await liveIncomeRecipients()).includes(userId);
}

/** يشغّله لصاحبه أو يطفئه — قراءةٌ وكتابةٌ في معاملةٍ واحدة بقفل الصفّ، فمسؤولان معاً لا يمحو أحدُهما الآخر. */
export async function setLiveIncomeFor(userId: number, enabled: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${SETTING_KEY}, '[]', NOW())
      ON CONFLICT (setting_key) DO NOTHING`);
    const r = await tx.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${SETTING_KEY} FOR UPDATE`);
    const set = new Set(parseUsers((r.rows[0] as any)?.setting_value ?? null));
    if (enabled) set.add(userId); else set.delete(userId);
    await tx.execute(sql`
      UPDATE system_settings SET setting_value = ${JSON.stringify(Array.from(set))}, updated_at = NOW() WHERE setting_key = ${SETTING_KEY}`);
  });
}

/**
 * يحسب الأرقامَ ويرسلها إن تغيّرت (أو `force` — عند التشغيل وزرّ «أرسل الآن»). `onlyUser`: لصاحب الزرّ وحده.
 * يُرجع عددَ الإرسالات الناجحة. لا يرمي.
 */
export async function pushLiveIncome(opts: { force?: boolean; onlyUser?: number } = {}): Promise<number> {
  try {
    const users = opts.onlyUser != null ? [opts.onlyUser] : await liveIncomeRecipients();
    if (!users.length) return 0;
    const snap = await computeLiveIncome();
    const sig = liveIncomeSignature(snap);
    if (!opts.force && sig === lastSent) return 0;
    if (opts.onlyUser == null) lastSent = sig;
    const { title, body } = liveIncomePushText(snap);
    return await sendPushes(users.map((userId) => ({
      userId, payload: { id: 0, title, body, url: "/", tag: LIVE_INCOME_PUSH_TAG, silent: true },
    })));
  } catch (e) {
    console.error("[live-income] push failed:", e);
    return 0;
  }
}

export function startLiveIncomePush(): void {
  if (started) return;
  started = true;
  onSuccessfulWrite(() => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; void pushLiveIncome(); }, LIVE_INCOME_WINDOW_MS);
  });
}

/** للاختبار وحده. */
export function resetLiveIncomeForTest(): void { lastSent = null; if (timer) { clearTimeout(timer); timer = null; } }
export async function flushLiveIncomeForTest(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; await pushLiveIncome(); }
}
