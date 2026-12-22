// **«الوارد المباشر» على شاشة قفل الهاتف** (طلبُ المالك ٢٠٢٦-١٢-٠٢ — §4.hu): بعد كلّ كتابةٍ ناجحة (`onSuccessfulWrite`) تُحسب أرقامُ
// اللوحة نفسُها (`computeLiveIncome`)، **وإن تغيّرت** يُرسل إشعارٌ واحد بوسمٍ ثابت (`LIVE_INCOME_PUSH_TAG`) فيحلّ محلَّ سابقه، إلى أجهزة
// المسؤولين الذين شغّلوه وحدهم (`system_settings.live_income_push_users`). **ولا يُنتظر** ولا يُسقط الكتابةَ إن فشل.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { onSuccessfulWrite } from "../live/updates";
import { sendPushesDetailed } from "../web_push/push";
import type { PushPayload } from "@shared/web_push";
import { computeLiveIncome } from "./snapshot";
import { LIVE_INCOME_PUSH_TAG, liveIncomeChange, liveIncomePushText, liveIncomeSignature } from "@shared/live_income_push";

const SETTING_KEY = "live_income_push_users";
/** نافذةُ التجميع: أوّلُ كتابةٍ تفتحها وما بعدها داخلها لا يؤجّلها — فتتابعُ الكتابات لا يحبس الإشعار. */
export const LIVE_INCOME_WINDOW_MS = 3_000;

let timer: ReturnType<typeof setTimeout> | null = null;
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
  //  «بلا أحد» بالمستلِمين الفعليّين (مسؤولٌ نشط) لا بالقائمة الخام — مراجعةُ Codex على #854: معطَّلٌ بقي فيها لا يجعلها «غير فارغة».
  const wasEmpty = enabled && (await liveIncomeRecipients()).filter((id) => id !== userId).length === 0;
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
  //  **أوّلُ مَن شغّله بعد فترةٍ بلا أحد** (مراجعةُ Codex على #853): الأساسُ لم يتحرّك فيها، فما قُبض أثناءها كان سيُقرأ «وارداً جديداً» مع أوّل كتابة — يُجدَّد الأساسُ الآن.
  if (enabled && wasEmpty) await seedLiveIncomeBaseline();
}

/** يحفظ أرقامَ الآن أساساً بلا إرسال — بالتسلسل نفسِه مع الإرسال. */
export function seedLiveIncomeBaseline(): Promise<unknown> {
  const run = chain.then(async () => {
    const snap = await computeLiveIncome();
    const amounts = Object.fromEntries(snap.branches.map((b) => [String(b.id), Math.round(Number(b.today) || 0)]));
    const v = JSON.stringify({ sig: liveIncomeSignature(snap), date: snap.date, amounts, basis: BASIS });
    await db.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${LAST_KEY}, ${v}, NOW())
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`);
  });
  chain = run.catch(() => 0);
  return run;
}

/**
 * يحسب الأرقامَ ويرسلها إن تغيّرت (أو `force` — زرُّ التشغيل وجهازٌ فُعّل للتوّ). `onlyUser`: لصاحب الزرّ وحده.
 * يُرجع عددَ الإرسالات الناجحة. لا يرمي.
 */
export function pushLiveIncome(opts: { force?: boolean; onlyUser?: number } = {}): Promise<number> {
  //  **بالتسلسل** (المراجعةُ المستقلّة): كلُّ إرسالٍ ينتظر الذي قبله، فلا يصل الهاتفَ مجموعٌ أقدم بعد أحدث فيبقى عليه.
  const run = chain.then(() => pushOnce(opts));
  chain = run.catch(() => 0);
  return run;
}
let chain: Promise<unknown> = Promise.resolve();

//  **آخرُ ما أُرسل محفوظٌ في القاعدة** (التكملة ٢ — ملاحظةُ المالك ٢٠٢٦-١٢-٠٢ «يعطي إشعاراً دون أن تأتي أيّ دفعة»): كان في ذاكرة الخادم فيُمحى مع كلّ نشرٍ
//  وإعادة تشغيل، فأوّلُ كتابةٍ بعدها — أيُّ كتابة — ترسل الأرقامَ نفسَها إشعاراً جديداً؛ ونسختان من الخادم ترسلان مرّتين. فصار صفّاً يُحجز بمقارنةٍ ذرّية.
const LAST_KEY = "live_income_push_last";
//  `basis`: الأرقامُ المحفوظة قبل ٢٠٢٦-١٢-٢٢ كانت صافيةً من الاسترجاع — ففرقُها عن الوارد بلا خصم ليس مبلغاً دخل. فما بلا الوسم «لا أساس» يُحفظ ولا يُرسل.
const BASIS = "income";
interface LastSent { sig: string; date: string; amounts: Record<string, number>; basis: string }
function parseLast(raw: unknown): LastSent | null {
  try {
    const o = typeof raw === "string" ? JSON.parse(raw) : raw;
    return o && o.basis === BASIS && typeof o.sig === "string" && typeof o.date === "string" && o.amounts && typeof o.amounts === "object" ? o : null;
  } catch { return null; }
}
async function readLast(): Promise<{ raw: string | null; last: LastSent | null }> {
  const r = await db.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${LAST_KEY}`);
  const raw = (r.rows[0] as any)?.setting_value ?? null;
  return { raw: raw == null ? null : String(raw), last: parseLast(raw) };
}
/** يحجز البصمةَ الجديدة إن لم يسبقه أحد إليها (نسخةٌ أخرى من الخادم) — وإلّا لا يُرسل. */
async function claimLast(prevRaw: string | null, next: LastSent): Promise<boolean> {
  const v = JSON.stringify(next);
  const r = prevRaw == null
    ? await db.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${LAST_KEY}, ${v}, NOW())
        ON CONFLICT (setting_key) DO NOTHING RETURNING setting_key`)
    : await db.execute(sql`UPDATE system_settings SET setting_value = ${v}, updated_at = NOW()
        WHERE setting_key = ${LAST_KEY} AND setting_value = ${prevRaw} RETURNING setting_key`);
  return r.rows.length > 0;
}

//  **الجهازُ الذي فاته الإشعارُ وحده يُعاد إليه** بعد دقيقةٍ ثمّ خمس — لا «مع الكتابة التالية» لكلّ الأجهزة: تلك كانت ترسل الأرقامَ نفسَها مع كلّ كتابةٍ
//  في التطبيق ما دام جهازٌ واحد يتعثّر، فيرنّ الهاتفُ بلا دفعة. والإرسالُ الجديد يُلغي الإعادةَ المعلَّقة (يحمل الأحدث إلى الأجهزة كلِّها).
const RETRY_DELAYS_MS = [60_000, 300_000];
let retryTimer: ReturnType<typeof setTimeout> | null = null;
//  **جيلُ الإرسال** (مراجعةُ Codex على #853): إعادةٌ من إرسالٍ أقدم لا تُرسل بعد أن بدأ أحدث — وإلّا حلّت أرقامُه القديمة محلَّ الجديدة بالوسم نفسِه.
let generation = 0;
function clearRetry() { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } }
/** `subIds` `null` ⟵ تعثّرت الدفعةُ كلُّها قبل الأجهزة (قراءةُ الاشتراكات أو المفتاحان) فتُعاد للجميع. */
function scheduleRetry(items: { userId: number; payload: PushPayload }[], subIds: number[] | null, attempt: number, gen: number, sig: string) {
  if (gen !== generation) return;
  clearRetry();
  if ((subIds && !subIds.length) || attempt >= RETRY_DELAYS_MS.length) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    chain = chain.then(async () => {
      if (gen !== generation) return;
      //  **ولا إعادةَ إن أرسلت نسخةٌ أخرى من الخادم أحدثَ منها** (مراجعةُ Codex على #854): آخرُ ما أُرسل في القاعدة المشتركة لا في ذاكرة هذه النسخة.
      if ((await readLast()).last?.sig !== sig) return;
      //  ومَن أطفأه في الانتظار لا يصله (مراجعةُ Codex على #853).
      const now = new Set(await liveIncomeRecipients());
      const still = items.filter((i) => now.has(i.userId));
      if (!still.length) return;
      const r = await sendPushesDetailed(still, subIds ? { onlySubIds: new Set(subIds) } : {});
      scheduleRetry(still, retrySet(r), attempt + 1, gen, sig);
    }).catch(() => 0);
  }, retryDelayForTest ?? RETRY_DELAYS_MS[attempt]);
}
const retrySet = (r: { failed: number; failedSubIds: number[] }): number[] | null => (r.failed > 0 && !r.failedSubIds.length ? null : r.failedSubIds);
let retryDelayForTest: number | null = null;

async function pushOnce(opts: { force?: boolean; onlyUser?: number }): Promise<number> {
  try {
    const users = opts.onlyUser != null ? [opts.onlyUser] : await liveIncomeRecipients();
    if (!users.length) return 0;
    const snap = await computeLiveIncome();
    const sig = liveIncomeSignature(snap);
    const { raw, last } = await readLast();
    const amounts = Object.fromEntries(snap.branches.map((b) => [String(b.id), Math.round(Number(b.today) || 0)]));
    let change: ReturnType<typeof liveIncomeChange> | null = null;
    if (opts.onlyUser == null) {
      if (!opts.force && last?.sig === sig) return 0;
      //  **لا أساسَ بعد** (أوّلُ نشرٍ لهذا الإصلاح — مراجعةُ Codex على #853): كلُّ ما قُبض اليوم كان سيُقرأ «وارداً جديداً» مع أوّل كتابة. فيُحفظ أساساً ولا يُرسل.
      if (!opts.force && !last) { await claimLast(raw, { sig, date: snap.date, amounts, basis: BASIS }); return 0; }
      //  **لا إشعارَ إلّا بمبلغٍ دخل** (طلبُ المالك ٢٠٢٦-١٢-٠٦ «اريده ان ياتي فقط حين يتم تحديث بدخول مبلغ»): فرعٌ زاد واردُه وحده يُرسل.
      //  النقصُ (حذفُ دفعةٍ أو تصحيحُها أو استرجاعٌ أو مريضٌ إلى «المحذوفات») ويومٌ جديد بأصفاره يُحفظان أساساً بلا إشعار — وأوّلُ مبلغٍ بعدهما يحمل المجموعَ الصحيح.
      change = liveIncomeChange(last, snap).filter((c) => c.delta > 0);
      if (!opts.force && !change.length) { await claimLast(raw, { sig, date: snap.date, amounts, basis: BASIS }); return 0; }
      if (!(await claimLast(raw, { sig, date: snap.date, amounts, basis: BASIS })) && !opts.force) return 0;
      clearRetry();
      generation++;
    }
    const { title, body } = liveIncomePushText(snap, snap.asOf, change);
    const items = users.map((userId) => ({ userId, payload: { id: 0, title, body, url: "/", tag: LIVE_INCOME_PUSH_TAG, alert: true } as PushPayload }));
    const r = await sendPushesDetailed(items);
    if (opts.onlyUser == null) scheduleRetry(items, retrySet(r), 0, generation, sig);
    return r.ok;
  } catch (e) {
    console.error("[live-income] push failed:", e);
    return 0;
  }
}

//  **ولا إشعارَ عند فتح التطبيق** (طلبُ المالك ٢٠٢٦-١٢-٠٦): كان «جهازٌ فُعّل للتوّ يأخذ الأرقامَ الآن» يُطلَق من `POST /api/push/subscribe`، وكلُّ فتحٍ
//  للتطبيق وكلُّ إعادة تحميل (ومنها إعادةُ التحميل بعد كلّ نشر — §4.cy) تستدعيه (`syncPushOnLoad`) — فيرنّ الهاتفُ بلا مبلغ، **وعلى أجهزة صاحبه كلِّها**:
//  فتحُ التطبيق على الحاسوب كان يرنّ الآيفونَ المقفول. أُزيل؛ والجهازُ الجديد يأخذ الأرقامَ مع أوّل مبلغٍ يدخل.

export function startLiveIncomePush(): void {
  if (started) return;
  started = true;
  onSuccessfulWrite(() => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; void pushLiveIncome(); }, LIVE_INCOME_WINDOW_MS);
  });
  //  **لا إشعارَ عند منتصف الليل** (التكملة ٢): كان يرسل أصفارَ اليوم الجديد فيرنّ الهاتفُ بلا دفعة — وسطرُ «آخر تحديث» بتاريخه يقول إنّ الإشعارَ من الأمس،
  //  وأوّلُ دفعةٍ في الصباح تبدّله.
}

/** للاختبار وحده. */
export async function resetLiveIncomeForTest(): Promise<void> {
  clearRetry(); if (timer) { clearTimeout(timer); timer = null; }
  await db.execute(sql`DELETE FROM system_settings WHERE setting_key = ${LAST_KEY}`);
}
export const retrySetForTest = retrySet;
export function setLiveIncomeRetryDelayForTest(ms: number | null): void { retryDelayForTest = ms; }
export async function flushLiveIncomeForTest(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; await pushLiveIncome(); }
}
