// **كلفةُ Bionic AI** (§4.he — C4/C5): ما استهلكته كلُّ وظيفةٍ **بعد كلّ جولة**، والحدُّ الشهريّ الذي يضعه المالك، وتنبيهُه عند ٨٠٪ و١٠٠٪.
//
//  • `addJobUsageDelta` — جملةُ `UPDATE` واحدة **تجمع** الجولةَ إلى `cost_usage` و`cost_usd` (لا تكتب المجموعَ من الذاكرة): عاملٌ سُرقت وظيفتُه أو
//    استئنافٌ بعد إخفاقٍ لا يعدّ جولةً مرّتين ولا يمحو جولةً عدّها غيرُه. ونقاطُ الاستئناف (`checkpoint.usage`) تبقى لمنطق الوظيفة ولا تدخل الكلفة.
//  • ما قبل ترحيل ٢٠٢: `cost_usage` فارغ ⟵ يُقرأ تقديراً من `result.usage` (أو `checkpoint.usage`)، والوظيفةُ الجارية لحظةَ النشر تُبذر منه
//    عند أوّل أخذٍ لها (`seedLegacyCostTx`) ثمّ تجمع جولاتِها فوقه.
//  • وشهرُ الإنفاق (`cost_by_month`، ترحيل ٢٠٣) يُجمع في الجملة نفسِها — فالحدُّ الشهريّ يقرأ ما أُنفق في الشهر لا ما أُنشئ فيه (مراجعةُ Codex على #782).
//  • ويومُ الإنفاق (`cost_by_day` — `{"YYYY-MM-DD": usd}` بيوم بغداد، ترحيل ٢٠٥) يُجمع فيها أيضاً — **وهو وحدَه ما يُقرأ**: الدورةُ الشهرية
//    (§4.he التكملة ٢ — تبدأ يومَ D من الشهر، الافتراضُ ٤) مجموعُ أيّامها، فتغييرُ D لا يُفسد ماضياً. و`cost_by_month` يبقى يُكتب تاريخاً لا يُقرأ.
//  • الحدُّ الشهريّ (`system_settings`، افتراضُه ١٨٠ دولاراً): بلوغُه في الدورة يردّ بدءَ وظيفةٍ جديدة لغير المسؤول (`costCapBlock`)، والمسؤولُ يبدأ.
//    والتنبيهُ مرّةً لكلّ عتبةٍ في الدورة (`INSERT … ON CONFLICT DO NOTHING RETURNING` — عاملان معاً لا يرسلان اثنين).
//  • وحدُّ الإنفاق في لوحة المنصّة أو الرصيدُ النافد (`api_spend_limit` · `api_credit`) يوقف الوظائفَ التلقائية ستَّ ساعات أو حتى أوّلِ جولةٍ تنجح
//    (`providerBlock`) — فلا حلقةَ إعاداتٍ تلقائية تصطدم بالحدّ نفسِه.
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import {
  AI_CAP_REACHED_TEXT, AI_CYCLE_DAY_KEY, AI_MONTHLY_CAP_KEY, baghdadDayOf, baghdadMonthOf, capLevelsReached, costUsdOf, cycleBounds, cycleOf, legacyCostUsage,
  parseCycleDay, parseMonthlyCap, totalUsage, USAGE_KEYS, usageUsd, zeroUsage, type CostUsage, type TurnUsage,
} from "@shared/ai_pricing";
import { JOB_ERROR_TEXTS, PROVIDER_BLOCK_HUMAN_EXEMPT, PROVIDER_BLOCKED_TRIGGERS, isActiveJobStatus } from "@shared/physio_agent";
import type { AgentRole } from "./model";
import { summarizeTiming } from "@shared/physio_agent_timing";
import { agentPathOf } from "@shared/physio_fast_path";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const ROLES: readonly AgentRole[] = ["writer", "reviewer", "auditor"];

/** شهرُ بغداد لإنشاء الوظيفة — في SQL، بالقاعدة نفسِها التي يكتب بها ترحيلُ ٢٠٣ ما قبله (`baghdadMonthOf`). */
const CREATED_MONTH = sql.raw(`to_char((created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM')`);
/** ما في `cost_by_month` قبل الجولة — وصفٌّ بلا عمودٍ وله كلفة (كُتب قبل ٢٠٣ ولم يمسّه الترحيل) يبدأ بها في شهر إنشائه. */
const BY_MONTH_BASE = sql`COALESCE(cost_by_month, CASE WHEN COALESCE(cost_usd, 0) > 0 THEN jsonb_build_object(${CREATED_MONTH}, cost_usd) ELSE '{}'::jsonb END)`;
/** يومُ بغداد لإنشاء الوظيفة — بالقاعدة نفسِها التي يكتب بها ترحيلُ ٢٠٥ ما قبله (`baghdadDayOf`). */
const CREATED_DAY = sql.raw(`to_char((created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM-DD')`);
/** ما في `cost_by_day` قبل الجولة — وصفٌّ بلا عمودٍ وله كلفة يبدأ بها في يوم إنشائه. */
const BY_DAY_BASE = sql`COALESCE(cost_by_day, CASE WHEN COALESCE(cost_usd, 0) > 0 THEN jsonb_build_object(${CREATED_DAY}, cost_usd) ELSE '{}'::jsonb END)`;

/**
 * **جولةٌ تُجمع إلى كلفة الوظيفة** — ذرّيّاً في القاعدة: إلى الدور (`cost_usage`) والمجموع (`cost_usd`) **وشهر بغداد لحظةَ الكتابة** (`cost_by_month` —
 * ترحيل ٢٠٣، مراجعةُ Codex على #782) في جملةٍ واحدة. و`at` للاختبار وحده.
 */
export async function addJobUsageDelta(jobId: number, role: AgentRole, d: TurnUsage, ex: any = db, at: Date = new Date()): Promise<void> {
  if (!ROLES.includes(role)) return;
  const delta: Record<string, number> = {};
  for (const k of USAGE_KEYS) delta[k] = Number(d[k]) || 0;
  const usd = usageUsd(d);
  const month = baghdadMonthOf(at), day = baghdadDayOf(at);
  //  مراجعةُ المرحلة (§4.he التكملة ٢): ما جمعه عاملٌ قديم بعد الترحيل في `cost_usd` وحده (نسخةُ النشر السابقة) يُردّ إلى يوم هذه الجولة قبلها.
  await healCostByDay(ex, sql`id = ${jobId}`, sql`${day}::text`);
  await ex.execute(sql`UPDATE physio_agent_jobs SET
      cost_usage = jsonb_set(COALESCE(cost_usage, '{}'::jsonb), ARRAY[${role}::text],
        (SELECT jsonb_object_agg(k, COALESCE((cost_usage -> ${role}::text ->> k)::numeric, 0) + (${JSON.stringify(delta)}::jsonb ->> k)::numeric)
           FROM jsonb_object_keys(${JSON.stringify(delta)}::jsonb) AS k)),
      cost_usd = COALESCE(cost_usd, 0) + ${usd},
      cost_by_day = ${BY_DAY_BASE} || jsonb_build_object(${day}::text, COALESCE((${BY_DAY_BASE} ->> ${day}::text)::numeric, 0) + ${usd}::numeric),
      cost_by_month = ${BY_MONTH_BASE} || jsonb_build_object(${month}::text, COALESCE((${BY_MONTH_BASE} ->> ${month}::text)::numeric, 0) + ${usd}::numeric)
    WHERE id = ${jobId}`);
}

/** أقلُّ فرقٍ يُردّ — `cost_usd` بستّ خاناتٍ عشرية والأيّامُ بلا تقريب، فما دون جزءٍ من عشرة آلاف من الدولار تقريبٌ لا جولة. */
const HEAL_MIN_USD = 0.0001;
/** مجموعُ أيّام `cost_by_day`. */
const DAY_SUM = sql.raw(`(SELECT COALESCE(SUM(v.value::numeric), 0) FROM jsonb_each_text(cost_by_day) v)`);
/**
 * **ما في `cost_usd` ولم يُكتب في يومٍ** (مراجعةُ المرحلة — §4.he التكملة ٢): ساعةَ النشر تبقى النسخةُ السابقة تعمل دقائق، ووظيفتُها الجارية تجمع
 * جولاتِها في `cost_usd` و`cost_by_month` وحدهما — فما بعد الترحيل يغيب عن الدورة والحدّ والتنبيه، ولا يعود (`BY_DAY_BASE` لا يقرأ `cost_usd` إلّا
 * لصفٍّ بلا عمود). فالفرقُ يُضاف إلى يومٍ: يومِ الجولة التالية (`addJobUsageDelta`) أو يومِ آخر تحديثٍ للوظيفة (`reconcileCostByDay` — للمصالِح الدوريّ).
 */
async function healCostByDay(ex: any, where: SQL, day: SQL): Promise<number> {
  const r = await ex.execute(sql`UPDATE physio_agent_jobs
      SET cost_by_day = cost_by_day || jsonb_build_object(${day}, COALESCE((cost_by_day ->> ${day})::numeric, 0) + (cost_usd - ${DAY_SUM}))
    WHERE ${where} AND cost_by_day IS NOT NULL AND cost_usd IS NOT NULL AND cost_usd - ${DAY_SUM} > ${HEAL_MIN_USD}`);
  return Number(r?.rowCount ?? 0);
}
/** **مصالحةُ `cost_by_day` بـ`cost_usd`** — كلُّ وظيفةٍ فرقُها إلى يوم بغداد لآخر تحديثٍ لها. يستدعيه المصالِحُ الدوريّ (`reconcilerScan`). */
export async function reconcileCostByDay(ex: any = db): Promise<number> {
  return healCostByDay(ex, sql`TRUE`, sql.raw(`to_char((COALESCE(updated_at, finished_at, created_at) AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM-DD')`));
}

/** وظيفةٌ بلا كلفةٍ محفوظة (أُخذت أوّلَ مرّةٍ قبل الترحيل أو بعده) — تُبذر مرّةً: من استهلاكها القديم إن كان، وإلّا صفر. */
export async function seedLegacyCost(jobId: number, ex: any = db): Promise<void> {
  const r = rows(await ex.execute(sql`SELECT checkpoint, result FROM physio_agent_jobs WHERE id = ${jobId} AND cost_usage IS NULL`))[0];
  if (!r) return;
  const legacy = legacyCostUsage(r.checkpoint?.usage ? { ...r.checkpoint.usage, web: r.checkpoint.webCounts ?? r.checkpoint.usage?.web } : r.result?.usage) ?? {};
  //  والاستهلاكُ القديم يُنسب إلى شهر إنشاء الوظيفة (كما كان يُقرأ قبل ٢٠٣).
  const usd = costUsdOf(legacy);
  await ex.execute(sql`UPDATE physio_agent_jobs SET cost_usage = ${JSON.stringify(legacy)}::jsonb, cost_usd = ${usd},
      cost_by_month = CASE WHEN ${usd}::numeric > 0 THEN jsonb_build_object(${CREATED_MONTH}, ${usd}::numeric) ELSE '{}'::jsonb END,
      cost_by_day = CASE WHEN ${usd}::numeric > 0 THEN jsonb_build_object(${CREATED_DAY}, ${usd}::numeric) ELSE '{}'::jsonb END
    WHERE id = ${jobId} AND cost_usage IS NULL`);
}

/** كلفةُ صفّ وظيفة — المحفوظةُ، وإلّا التقديرُ القديم (`estimated`). */
export function jobCostOf(r: Record<string, any>): { usd: number; usage: CostUsage; estimated: boolean } {
  if (r.cost_usage && typeof r.cost_usage === "object") return { usd: Number(r.cost_usd ?? costUsdOf(r.cost_usage)) || 0, usage: r.cost_usage, estimated: false };
  const legacy = legacyCostUsage(r.result?.usage) ?? legacyCostUsage(r.checkpoint?.usage ? { ...r.checkpoint.usage, web: r.checkpoint.webCounts } : null) ?? {};
  return { usd: costUsdOf(legacy), usage: legacy, estimated: true };
}

export async function monthlyCapUsd(ex: any = db): Promise<number> {
  const r = rows(await ex.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${AI_MONTHLY_CAP_KEY}`))[0];
  return parseMonthlyCap(r?.setting_value);
}
export async function setMonthlyCapUsd(value: unknown, ex: any = db): Promise<number> {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 100_000) throw new Error("cap_invalid");
  const v = Math.round(n * 100) / 100;
  await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${AI_MONTHLY_CAP_KEY}, ${String(v)}, now())
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`);
  return v;
}

/** **يومُ بداية الدورة الشهرية** (١–٢٨، الافتراضُ ٤ — يومُ تجدّد الرصيد الترويجيّ) من `system_settings`. */
export async function cycleDay(ex: any = db): Promise<number> {
  const r = rows(await ex.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${AI_CYCLE_DAY_KEY}`))[0];
  return parseCycleDay(r?.setting_value);
}
export async function setCycleDay(value: unknown, ex: any = db, at: Date = new Date()): Promise<number> {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 28) throw new Error("cycle_day_invalid");
  const before = await currentCycle(ex, at);
  await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${AI_CYCLE_DAY_KEY}, ${String(n)}, now())
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`);
  //  مراجعةُ المرحلة — **تغييرُ اليوم في منتصف الدورة لا يعيد تنبيهاً**: ما نُبِّه به في الدورة الجارية يُحمل إلى الدورة الجارية بيومها الجديد
  //  (تتداخلان على الإنفاق نفسِه) — فلا ٨٠٪ ولا ١٠٠٪ ثانيةً لِما قيل.
  const after = await currentCycle(ex, at);
  if (after.startDay !== before.startDay) {
    for (const level of [80, 100]) {
      await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at)
        SELECT ${noticeKey(after.startDay, level)}, setting_value, now() FROM system_settings WHERE setting_key = ${noticeKey(before.startDay, level)}
        ON CONFLICT (setting_key) DO NOTHING`);
    }
  }
  return n;
}
/** مفتاحُ تنبيه العتبة في الدورة التي تبدأ `startDay`. */
const noticeKey = (startDay: string, level: number) => `physio_agent_cost_notice_${startDay}_${level}`;
/** اليومُ السابق لـ`YYYY-MM-DD` (آخرُ يومٍ في الدورة قبل بداية التالية). */
const lastDayOf = (endDay: string) => new Date(Date.parse(`${endDay}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
/** الدورةُ الحاليّة (أو التي فيها `at`) بيومها المضبوط — `{cycle, day, ...حدّاها}`. */
export async function currentCycle(ex: any = db, at: Date = new Date()) {
  const day = await cycleDay(ex);
  const cycle = cycleOf(at, day);
  return { cycle, day, ...cycleBounds(cycle, day)! };
}

/**
 * **وظائفُ الدورة وما أنفقته فيها** — ما له `cost_by_day` بمجموع أيّام الدورة وحدها (ترحيل ٢٠٥ — وظيفةٌ عبرت حدَّ الدورة تُقسم بين الدورتين، وتغييرُ
 * يوم البداية يعيد القسمةَ بدقّة)، وما قبل ٢٠٢ بلا عمود بتقديره كلِّه في يوم إنشائه كما كان.
 */
async function cycleJobs(b: { start: Date; end: Date; startDay: string; endDay: string }, ex: any, cols: SQL): Promise<{ r: Record<string, any>; monthUsd: number }[]> {
  const list = rows(await ex.execute(sql`SELECT ${cols},
      (SELECT SUM(d.value::numeric) FROM jsonb_each_text(j.cost_by_day) d WHERE d.key >= ${b.startDay} AND d.key < ${b.endDay}) AS cycle_usd
    FROM physio_agent_jobs j
    WHERE (j.cost_by_day IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_object_keys(j.cost_by_day) k WHERE k >= ${b.startDay} AND k < ${b.endDay}))
       OR (j.cost_by_day IS NULL AND j.created_at >= ${b.start.toISOString()} AND j.created_at < ${b.end.toISOString()})`));
  return list.map((r) => ({ r, monthUsd: r.cost_by_day == null ? jobCostOf(r).usd : Number(r.cycle_usd) || 0 }));
}

/** ما أُنفق في الدورة (شهرُ بدايتها `YYYY-MM`، افتراضُها الحاليّة) — **بيوم الإنفاق** لا بيوم إنشاء الوظيفة. */
export async function cycleSpendUsd(cycle?: string, ex: any = db): Promise<number> {
  const day = await cycleDay(ex);
  const b = cycleBounds(cycle ?? cycleOf(new Date(), day), day);
  if (!b) return 0;
  const list = await cycleJobs(b, ex, sql`j.cost_usd, j.cost_usage, j.cost_by_day, j.result, j.checkpoint`);
  return list.reduce((s, x) => s + x.monthUsd, 0);
}

/** **الحدُّ الشهريّ** — بلغته الدورةُ التي فيها `at` ⟵ السبب (لغير المسؤول)، وإلّا `null`. و`at` للاختبار وحده. */
export async function costCapBlock(isAdmin: boolean, ex: any = db, at: Date = new Date()): Promise<{ code: "cost_cap"; reason: string } | null> {
  if (isAdmin) return null;
  const day = await cycleDay(ex);
  const [spent, cap] = [await cycleSpendUsd(cycleOf(at, day), ex), await monthlyCapUsd(ex)];
  return spent >= cap ? { code: "cost_cap", reason: AI_CAP_REACHED_TEXT } : null;
}

// ══ حدُّ المنصّة أو الرصيدُ النافد — لا تلقائيَّ ما دام قائماً (§4.he التكملة ٢) ═══════════════════════════════
export const PROVIDER_BLOCK_KEY = "physio_agent_provider_block";
export const PROVIDER_BLOCK_HOURS = 6;
export const PROVIDER_BLOCK_CODES = ["api_spend_limit", "api_credit"] as const;
/**
 * **صفُّ الوظيفة يوقفه المنع** — `providerBlockApplies` (`@shared/physio_agent`) بلغة SQL، من الثابتين نفسيهما (التكملة ٣): `claimOne` لا يأخذ ما وُضع
 * قبل المنع ما دام قائماً — يبقى في الطابور (لا يُلغى، فلا يضيع طلبٌ) ويُؤخذ حين يسقط المنعُ بستّ ساعاته أو بجولةٍ ناجحة. و`requested_by` فاعلُ الوضع.
 */
export function providerBlockedJobSql(alias = "physio_agent_jobs"): SQL {
  const t = sql.raw(`${alias}.trigger`), by = sql.raw(`${alias}.requested_by`);
  const list = (xs: readonly string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);
  return sql`(${t} IN (${list(PROVIDER_BLOCKED_TRIGGERS)}) AND NOT (${t} IN (${list(PROVIDER_BLOCK_HUMAN_EXEMPT)}) AND ${by} IS NOT NULL))`;
}
/**
 * وظيفةٌ انتهت بحدّ المنصّة أو بالرصيد ⟵ يُسجَّل الرمزُ ووقتُه. **ومنعٌ قائم لا يُمدَّد بتشغيلٍ أُخذ قبله** (`runStartedAt` — `locked_at` التشغيل؛ التكملة ٣):
 * وظائفُ كانت تعمل حين اصطدمت الأولى بالحدّ حادثةٌ واحدة، فلا تؤخّر كلُّ واحدةٍ منها السقوطَ ستَّ ساعاتٍ أخرى. وما أُخذ بعد المنع — والتلقائيُّ لا يُؤخذ
 * حينها، فهو ضغطةٌ أو توقيعٌ بيد إنسان — دليلٌ جديد أنّ الحدَّ باقٍ فيبدأ العدُّ منه. وبلا `runStartedAt` يُكتب كما كان.
 */
export async function setProviderBlock(code: string, ex: any = db, runStartedAt?: Date | null): Promise<void> {
  if (!(PROVIDER_BLOCK_CODES as readonly string[]).includes(code)) return;
  if (runStartedAt) {
    const cur = await providerBlock(ex);
    if (cur && new Date(runStartedAt).getTime() <= Date.parse(cur.since)) return;
  }
  const v = JSON.stringify({ code, at: new Date().toISOString() });
  await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${PROVIDER_BLOCK_KEY}, ${v}, now())
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`);
}
/**
 * جولةٌ نجحت ⟵ الخدمةُ تجيب: يُرفع المنع — **إن أُرسل نداؤها بعده** (`sentAt`): نداءُ وظيفةٍ أخرى أُرسل قبل أن تصطدم الأولى بالحدّ قد يعود ناجحاً
 * بعد المنع فلا يقول شيئاً عن الآن (مراجعةُ المرحلة). والحذفُ بالقيمة التي قُرئت — منعٌ أحدثُ كُتب بينهما يبقى. وبلا `sentAt` (الاختبار) يُرفع.
 */
export async function clearProviderBlock(ex: any = db, sentAt?: Date): Promise<void> {
  const run = async (tx: any) => {
    let gone = 0;
    if (!sentAt) {
      gone = Number((await tx.execute(sql`DELETE FROM system_settings WHERE setting_key = ${PROVIDER_BLOCK_KEY}`)).rowCount ?? 0);
    } else {
      const r = rows(await tx.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${PROVIDER_BLOCK_KEY}`))[0];
      if (!r) return;
      let at = NaN;
      try { at = Date.parse(String(JSON.parse(String(r.setting_value))?.at ?? "")); } catch { /* تالفٌ ⟵ يُرفع */ }
      if (Number.isFinite(at) && sentAt.getTime() <= at) return;
      gone = Number((await tx.execute(sql`DELETE FROM system_settings WHERE setting_key = ${PROVIDER_BLOCK_KEY} AND setting_value = ${String(r.setting_value)}`)).rowCount ?? 0);
    }
    //  التكملة ٣ — **وما تخطّاه المصالِحُ بسبب المنع يسقط معه** في المعاملة نفسِها: وإلّا بقيت معاينتُه ستَّ ساعاتٍ موقوفةً بعد رفعه.
    if (gone > 0) await tx.execute(sql`DELETE FROM physio_agent_reconcile_skips WHERE reason IN (${sql.join(PROVIDER_BLOCK_CODES.map((c) => sql`${c}`), sql`, `)})`);
  };
  await (ex === db ? db.transaction(run) : run(ex));
}
/** **المنعُ القائم** — آخرُ حدٍّ أو رصيدٍ نافدٍ منذ أقلَّ من ستّ ساعات ولم تنجح جولةٌ بعده ⟵ رمزُه ونصُّه، وإلّا `null`. */
export async function providerBlock(ex: any = db, at: Date = new Date()): Promise<{ code: string; reason: string; since: string; until: string } | null> {
  const r = rows(await ex.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${PROVIDER_BLOCK_KEY}`))[0];
  if (!r) return null;
  let v: any = null;
  try { v = JSON.parse(String(r.setting_value)); } catch { return null; }
  const t = Date.parse(String(v?.at ?? ""));
  if (!v || !(PROVIDER_BLOCK_CODES as readonly string[]).includes(String(v.code)) || !Number.isFinite(t)) return null;
  if (at.getTime() - t >= PROVIDER_BLOCK_HOURS * 3600_000) return null;
  return { code: String(v.code), reason: JOB_ERROR_TEXTS[String(v.code)] ?? String(v.code), since: new Date(t).toISOString(),
    until: new Date(t + PROVIDER_BLOCK_HOURS * 3600_000).toISOString() };
}

/** حساباتُ المسؤول الفعّالة. */
async function adminIds(ex: any): Promise<number[]> {
  return rows(await ex.execute(sql`SELECT id FROM system_users WHERE COALESCE(is_active, true) AND role = 'admin'`)).map((r) => Number(r.id));
}

/**
 * **تنبيهُ المسؤول بالعتبة** (٨٠٪ ثمّ ١٠٠٪ من الحدّ) — مرّةً لكلّ عتبةٍ في الشهر. يُعاد استعمالُ `physio_opus_plan_ready` (تنبيهاتُ Bionic AI التي يشترك فيها
 * المسؤولُ أصلاً) **موجَّهاً إلى المسؤول وحده** (`targetUserIds`) — فلا نوعَ جديدٌ يُضاف إلى أربعةٍ وثلاثين ولا يصل المشرفَ ما يخصّ الحساب.
 */
export async function costThresholdNotices(ex: any = db, at: Date = new Date()): Promise<number[]> {
  const c = await currentCycle(ex, at);
  const [spent, cap] = [await cycleSpendUsd(c.cycle, ex), await monthlyCapUsd(ex)];
  const sent: number[] = [];
  for (const level of capLevelsReached(spent, cap)) {
    //  المفتاحُ بيوم بداية الدورة (`YYYY-MM-DD`) — مرّةً لكلّ عتبةٍ في الدورة.
    const key = noticeKey(c.startDay, level);
    //  مراجعةُ المرحلة — **ما نُبِّه به قبل النشر بمفتاح الشهر** (`…_YYYY-MM_L`، شهرٌ يتداخل مع الدورة) لا يُعاد: يُكتب مفتاحُ الدورة بلا تنبيه.
    const legacy = Array.from(new Set([c.startDay.slice(0, 7), lastDayOf(c.endDay).slice(0, 7)])).map((m) => `physio_agent_cost_notice_${m}_${level}`);
    if (rows(await ex.execute(sql`SELECT 1 FROM system_settings WHERE setting_key IN (${sql.join(legacy.map((k) => sql`${k}`), sql`, `)}) LIMIT 1`)).length) {
      await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${key}, ${new Date().toISOString()}, now()) ON CONFLICT (setting_key) DO NOTHING`);
      continue;
    }
    const won = rows(await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${key}, ${new Date().toISOString()}, now())
      ON CONFLICT (setting_key) DO NOTHING RETURNING 1`)).length > 0;
    if (!won) continue;
    const targets = await adminIds(ex);
    if (targets.length) {
      await enqueueStaffEvent(ex, { event: "physio_opus_plan_ready", targetUserIds: targets, linkPath: "/physio/ai-cost",
        text: level >= 100
          ? `⚠️ ${AI_CAP_REACHED_TEXT} (${spent.toFixed(2)} من ${cap.toFixed(2)} دولار) — لا يبدأ غيرُك وظيفةً جديدة حتى بداية الدورة التالية (${c.endDay}) أو ترفع الحدّ`
          : `⚠️ بلغت كلفةُ Bionic AI في هذه الدورة (من ${c.startDay}) ${level}% من الحدّ (${spent.toFixed(2)} من ${cap.toFixed(2)} دولار)` });
    }
    sent.push(level);
  }
  return sent;
}

/**
 * **صفحةُ «تكلفة Bionic AI»** (للمسؤول) — مجموعُ الشهر وعددُ الوظائف ومتوسّطُ الخطّة المكتملة وصفٌّ لكلّ وظيفة. ترحيل ٢٠٣: الصفُّ وظيفةٌ أنفقت في الشهر
 * و`usd` حصّتُه (فالمجموعُ مجموعُ الصفوف ويطابق الحدّ)، و`jobUsd` مجموعُ الوظيفة كلِّها — ومتوسّطُ الخطّة بمجموعها، والرموزُ للوظيفة كلِّها.
 */
/**
 * **أجزاءُ زمن الوظيفة** (تقريرُ وكيل المتصفّح — «المدّة» كانت من الطلب إلى النهاية): الطابورُ (من الطلب إلى أوّل بدء — `started_at` يُكتب مرّةً)،
 * وانتظارُ أجوبة الفاحص (من كلّ سؤالٍ إلى جوابه — سطرُ `ask_questions` في السجلّ و`qa[].at`، وسؤالٌ بلا جوابٍ إلى نهاية الوظيفة)،
 * **والمعالجةُ** مجموعُ مدخلات `timing` (نداءاتُ النموذج وخطواتُ الخادم — لا يُحسب فيها زمنٌ مرّتين، §4.ib). `null` لما لا يُعرف.
 */
export function jobDurationParts(j: { createdAt: Date | string; startedAt?: Date | string | null; finishedAt?: Date | string | null;
  asks?: { round: number; at: Date | string }[]; qa?: { round?: number; at?: string }[] | null; timing?: unknown }):
  { totalMs: number | null; queueMs: number | null; waitingMs: number | null; processingMs: number | null } {
  const t = (d: Date | string | null | undefined) => (d == null ? NaN : new Date(d).getTime());
  const created = t(j.createdAt), started = t(j.startedAt), finished = t(j.finishedAt);
  const totalMs = Number.isFinite(created) && Number.isFinite(finished) ? Math.max(0, finished - created) : null;
  const queueMs = Number.isFinite(created) && Number.isFinite(started) ? Math.max(0, started - created) : null;
  let waitingMs: number | null = Number.isFinite(created) ? 0 : null;
  if (waitingMs !== null) {
    for (const a of j.asks ?? []) {
      const asked = t(a.at);
      const ans = (j.qa ?? []).find((r) => Number(r?.round) === Number(a.round));
      const end = ans?.at ? t(ans.at) : finished;
      if (Number.isFinite(asked) && Number.isFinite(end)) waitingMs += Math.max(0, end - asked);
    }
  }
  const s = summarizeTiming(j.timing);
  const processingMs = s ? s.modelMs + s.serverMs : null;
  return { totalMs, queueMs, waitingMs, processingMs };
}

export async function costReport(month?: string, ex: any = db) {
  const day = await cycleDay(ex);
  const current = cycleOf(new Date(), day);
  if (month === undefined) month = current;
  const b = cycleBounds(month, day);
  if (!b) return null;
  const list = (await cycleJobs(b, ex, sql`j.id, j.created_at, j.kind, j.trigger, j.status, j.error_code, j.exam_id, j.draft_id, j.base_job_id, j.cost_usd, j.fast_path, j.finished_at,
      j.started_at, j.qa, j.timing, j.cost_usage, j.cost_by_day, j.result, j.checkpoint,
      (SELECT p.patient_code FROM patients p WHERE p.id = j.patient_id) AS patient_code,
      j.patient_id, (SELECT p.name FROM patients p WHERE p.id = j.patient_id) AS patient_name`)).sort((x, y) => Number(y.r.id) - Number(x.r.id));
  let total = 0;
  const stats = await cyclePlanStats(b, ex);
  //  **ما انتهت إليه الوظيفة بالخطّة**: «خطّة» لوظيفةٍ وُلدت منها خطّةٌ فعلاً (سطرُ `create_by_agent` بـ`jobId`) — فاقتراحُ الاستمارة الذي لم يصر خطّةً
  //  «اقتراح»، و«أعِده»/التعديل «تعديل» — فلا تبدو ثلاثةُ صفوفٍ «كتب الخطّة» وعدّادُ «خططٌ اكتملت» (ولادات الخطط) واحد.
  const ids = list.map(({ r }) => Number(r.id)).filter(Number.isFinite);
  const bornOf = new Set<number>(ids.length ? rows(await ex.execute(sql`SELECT DISTINCT (a.new_values::jsonb->>'jobId')::int AS job_id FROM audit_log a
      WHERE a.entity_type = 'physio_plan' AND a.action = 'create_by_agent' AND (a.new_values::jsonb->>'jobId')::int IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`))
    .map((x) => Number(x.job_id)) : []);
  //  أوقاتُ أسئلة Bionic AI (سطرُ `ask_questions` لكلّ جولة) — لانتظار الأجوبة في «المدّة».
  const asksOf = new Map<number, { round: number; at: Date }[]>();
  if (ids.length) for (const a of rows(await ex.execute(sql`SELECT a.entity_id, (a.new_values::jsonb->>'round')::int AS round, (a.created_at AT TIME ZONE 'UTC') AS at FROM audit_log a
      WHERE a.entity_type = 'physio_agent_job' AND a.action = 'ask_questions' AND a.entity_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`))) {
    const k = Number(a.entity_id);
    asksOf.set(k, [...(asksOf.get(k) ?? []), { round: Number(a.round), at: new Date(a.at) }]);
  }
  const rowOutcome = (r: Record<string, any>): string | null => {
    if (isActiveJobStatus(r.status)) return null;
    const o = String(outcomeSummaryOf(r).outcome);
    if (o !== "plan" || r.kind === "eval" || bornOf.has(Number(r.id))) return o;
    if (r.kind === "revise") return "revised";
    return r.draft_id != null ? "proposal" : o;
  };
  const out = list.map(({ r, monthUsd }) => {
    const c = jobCostOf(r);
    total += monthUsd;
    const t = totalUsage(c.usage);
    return { jobId: Number(r.id), at: r.created_at, kind: r.kind, trigger: r.trigger, status: r.status, errorCode: r.error_code ?? null,
      //  اسمُ المريض بجانب رمزه (طلبُ المالك ٢٠٢٦-١٢-٠٣، §4.ig): الرمزُ وحده لا يُعرف به المريض.
      patientId: r.patient_id == null ? null : Number(r.patient_id), patientName: r.patient_name ?? null,
      patientCode: r.patient_code ?? null, examId: r.exam_id == null ? null : Number(r.exam_id), draftId: r.draft_id == null ? null : Number(r.draft_id),
      baseJobId: r.base_job_id == null ? null : Number(r.base_job_id),
      //  §4.hz — المسارُ السريع وزمنُ الوظيفة من طلبها إلى نهايتها (ما ينتظره الطبيب).
      fastPath: r.fast_path === true,
      //  §4.ix — الطريقُ: «من المكتبة مباشرةً» أم «بحثٌ أعمق» — ليُرى الفرقُ في الزمن والكلفة.
      path: agentPathOf(r.result, r.fast_path === true),
      //  §4.iy — قُبلت بالبوّابات الحتمية وحدها بقصد (البروتوكول أوّلاً): المراجعُ الثاني صفرٌ لأنه لم يُستدعَ لا لعطل.
      reviewSkipped: r.result?.reviewSkipped === "matched", durationMs: r.finished_at ? new Date(r.finished_at).getTime() - new Date(r.created_at).getTime() : null,
      //  أجزاءُ الزمن — «المدّة» الظاهرة المعالجةُ، والطابورُ وانتظارُ الأجوبة بخطٍّ أصغر (`durationMs` باقٍ: من الطلب إلى النهاية).
      ...(({ queueMs, waitingMs, processingMs }) => ({ queueMs, waitingMs, processingMs }))(jobDurationParts({ createdAt: r.created_at, startedAt: r.started_at,
        finishedAt: r.finished_at, asks: asksOf.get(Number(r.id)) ?? [], qa: Array.isArray(r.qa) ? r.qa : [], timing: r.timing })),
      usd: Math.round(monthUsd * 10000) / 10000, jobUsd: Math.round(c.usd * 10000) / 10000, estimated: c.estimated,
      tokens: { in: t.in, out: t.out, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite5m + t.cacheWrite1h }, web: { searches: t.webSearches, fetches: t.webFetches },
      turns: t.turns, byRole: c.usage,
      //  ما انتهت إليه (لا حالتُها في الطابور: التجربةُ تنتهي `succeeded` أيّاً كانت نتيجتُها) — والجاريةُ `null`.
      outcome: rowOutcome(r) };
  });
  const cap = await monthlyCapUsd(ex);
  //  مراجعةُ المرحلة — **منعُ التلقائيّ ظاهرٌ هنا** (ولو كشفته «أعِد التجربة» بلا تنبيه): رمزُه ونصُّه ومتى يسقط.
  const blocked = await providerBlock(ex);
  return { providerBlock: blocked, month, cycleDay: day, cycleStart: b.startDay, cycleEnd: b.endDay, currentCycle: current, capUsd: cap, totalUsd: Math.round(total * 10000) / 10000, jobs: out.length, finishedPlans: stats.plans,
    avgPerPlanUsd: stats.plans ? Math.round((stats.usd / stats.plans) * 10000) / 10000 : null, capReached: total >= cap, rows: out };
}

/**
 * **«خططٌ اكتملت» و«متوسّط الخطّة»** (§4.he التكملة ٥). **الخطّةُ ولادةُ خطّةٍ كتبها Bionic AI** — سطرُ `create_by_agent` في `audit_log` (لا يُحذف: فحذفُ الخطّة
 * بعدُ لا يُنقص عددَ دورةٍ مضت، وخطّةٌ ثانيةٌ على المعاينة نفسِها خطّةٌ ثانية) — **تُعدّ مرّةً واحدة في دورة ولادتها**، **وكلفتُها كلُّ ما أُنفق لأجلها** بلا التجارب:
 * وظيفةُ خطّتها (`plan_id` — «أعِده» والتعديلُ ولو على معاينةٍ أحدث) لها، وما سواها على معاينتها (والمسوّدةُ على المعاينة التي وُقّعت منها) لأوّل خطّةٍ وُلدت
 * عليها بعد بدء الوظيفة (الأسئلةُ والمحاولاتُ الفاشلة والكتابة)، وما بعد آخر خطّةٍ لآخرها. كانت تُعدّ بالوظيفة: التجربةُ التي كتبت خطّةً خطّة،
 * والمسوّدةُ وتبنّيها خطّتان، واقتراحُ مسوّدةٍ لم يصر خطّةً خطّة، و«أعِده» ينقل `agent_job_id` فتنتقل الخطّةُ معه. واقتراحُ الاستمارة لا يُعدّ حتى يصير خطّة.
 */
export type PlanBirth = { planId: number; examId: number; at: number };
export function planStatsOf(births: PlanBirth[], inCycle: Set<number>, jobs: { id: number; kind: string; examId: number | null; draftExamId: number | null; planId: number | null; at: number; usd: number }[]): { plans: number; usd: number } {
  const byPlan = new Map(births.map((b) => [b.planId, b]));
  const byExam = new Map<number, PlanBirth[]>();
  for (const b of births) byExam.set(b.examId, [...(byExam.get(b.examId) ?? []), b]);
  for (const list of Array.from(byExam.values())) list.sort((a, b) => a.at - b.at || a.planId - b.planId);
  const cost = new Map<number, number>();
  const seen = new Set<number>();
  for (const j of jobs) {
    if (j.kind === "eval" || seen.has(j.id)) continue;
    seen.add(j.id);
    let to: PlanBirth | undefined = j.planId != null ? byPlan.get(j.planId) : undefined;
    if (!to) {
      const list = byExam.get((j.draftExamId ?? j.examId) as number);
      if (list?.length) to = list.find((b) => b.at >= j.at) ?? list[list.length - 1];
    }
    if (to) cost.set(to.planId, (cost.get(to.planId) ?? 0) + j.usd);
  }
  let usd = 0;
  for (const id of Array.from(inCycle)) usd += cost.get(id) ?? 0;
  return { plans: inCycle.size, usd };
}
async function cyclePlanStats(b: { start: Date; end: Date }, ex: any): Promise<{ plans: number; usd: number }> {
  //  `audit_log.created_at` بلا منطقة (UTC) — فالحدّان بلا منطقة (كما في التحيّة §4.gw)، واللحظةُ تُقرأ UTC.
  const [s0, e0] = [b.start.toISOString().slice(0, 23), b.end.toISOString().slice(0, 23)];
  const born = rows(await ex.execute(sql`SELECT DISTINCT (a.new_values::jsonb->>'examId')::int AS exam_id FROM audit_log a
    WHERE a.entity_type = 'physio_plan' AND a.action = 'create_by_agent' AND a.created_at >= ${s0}::timestamp AND a.created_at < ${e0}::timestamp`))
    .map((r) => Number(r.exam_id)).filter(Number.isFinite);
  if (!born.length) return { plans: 0, usd: 0 };
  const exIds = sql.join(born.map((e) => sql`${e}`), sql`, `);
  const births: PlanBirth[] = rows(await ex.execute(sql`SELECT a.entity_id AS plan_id, (a.new_values::jsonb->>'examId')::int AS exam_id,
      (a.created_at AT TIME ZONE 'UTC') AS at, (a.created_at >= ${s0}::timestamp AND a.created_at < ${e0}::timestamp) AS in_cycle
    FROM audit_log a WHERE a.entity_type = 'physio_plan' AND a.action = 'create_by_agent' AND (a.new_values::jsonb->>'examId')::int IN (${exIds})`))
    .map((r) => ({ planId: Number(r.plan_id), examId: Number(r.exam_id), at: new Date(r.at).getTime(), inCycle: Boolean(r.in_cycle) }));
  const inCycle = new Set(births.filter((x: any) => x.inCycle).map((x) => x.planId));
  const planIds = sql.join(births.map((x) => sql`${x.planId}`), sql`, `);
  //  خطّةُ وظيفة «أعِده»/التعديل: `plan_id`، وإن حُذفت الخطّةُ (`ON DELETE SET NULL`) فمن سطر `enqueue_revise` في سجلّها (لا يُحذف) — فلا تتسرّب كلفتُها
  //  ولا تذهب لخطّةٍ أخرى على معاينتها (مراجعةُ التكملة ٥).
  const jobs = rows(await ex.execute(sql`SELECT x.* FROM (
      SELECT j.id, j.kind, j.exam_id, j.created_at, j.cost_usd, j.cost_usage, j.result, j.checkpoint, d.signed_exam_id AS draft_exam_id,
        COALESCE(j.plan_id, CASE WHEN j.kind = 'revise' THEN (SELECT (a.new_values::jsonb->>'planId')::int FROM audit_log a
          WHERE a.entity_type = 'physio_agent_job' AND a.entity_id = j.id AND a.action = 'enqueue_revise' ORDER BY a.id LIMIT 1) END) AS plan_ref
      FROM physio_agent_jobs j LEFT JOIN physio_exam_drafts d ON d.id = j.draft_id
      WHERE j.kind <> 'eval') x
    WHERE x.exam_id IN (${exIds}) OR x.draft_exam_id IN (${exIds}) OR x.plan_ref IN (${planIds})`));
  return planStatsOf(births, inCycle, jobs.map((r) => ({ id: Number(r.id), kind: String(r.kind), examId: r.exam_id == null ? null : Number(r.exam_id),
    draftExamId: r.draft_exam_id == null ? null : Number(r.draft_exam_id), planId: r.plan_ref == null ? null : Number(r.plan_ref),
    at: new Date(r.created_at).getTime(), usd: jobCostOf(r).usd })));
}
export { zeroUsage };

// ══ C6 — «أعِد التجربة بالإعدادات الحالية»: النتيجةُ جنباً إلى جنب ══════════════════════════════════════════════════
/** **ما انتهت إليه الوظيفة** — رفضٌ بنصّه، أو ما لم تسجّله المعاينة، أو أسئلة، أو خطّةٌ (البروتوكولُ والجلساتُ × في الأسبوع والأجهزة)، أو إخفاقٌ بسببه. */
export function outcomeSummaryOf(r: Record<string, any>): Record<string, any> {
  const res = (r.result ?? {}) as Record<string, any>;
  const planOf = (): Record<string, any> | null => {
    const g = res.proposal?.acceptedGated ?? res.proposal?.accepted ?? (Array.isArray(res.drafts) && res.drafts.length ? res.drafts[res.drafts.length - 1] : null);
    if (!g) return null;
    return { mode: g.mode ?? null, protocolId: g.protocolId ?? null, totalSessions: g.totalSessions ?? null, sessionsPerWeek: g.sessionsPerWeek ?? null,
      devices: (Array.isArray(g.devices) ? g.devices : []).map((d: any) => d?.deviceCode ?? null).filter(Boolean) };
  };
  const ev = res.eval?.outcome as string | undefined;
  const kind = ev ?? (r.status === "needs_exam_revision" ? "new_finding" : r.status === "needs_answers" ? "questions"
    : r.status === "failed" && (r.error_code === "agent_declined" || r.error_code === "revision_declined") ? "declined" : r.status === "succeeded" ? "plan" : r.status === "failed" ? "failed" : String(r.status));
  if (kind === "new_finding") return { outcome: kind, textAr: res.newFinding?.textAr ?? res.eval?.finding?.textAr ?? r.error ?? null };
  if (kind === "declined") return { outcome: kind, textAr: res.decline?.reasonAr ?? res.eval?.decline?.reasonAr ?? r.error ?? null };
  if (kind === "questions") return { outcome: kind, questions: (res.eval?.questions ?? r.questions ?? []).map((q: any) => q?.textAr ?? q?.text_ar ?? null) };
  if (kind === "plan") return { outcome: kind, plan: planOf() };
  return { outcome: kind, code: r.error_code ?? res.eval?.code ?? null };
}

/** **المقارنة** — الوظيفةُ الأصل وتجاربُها (`base_job_id`)، كلٌّ بنتيجته وكلفته ورموزه وبحثه. */
export async function evalComparison(jobId: number, ex: any = db) {
  const one = (r: Record<string, any>) => {
    const c = jobCostOf(r);
    const t = totalUsage(c.usage);
    return { jobId: Number(r.id), kind: r.kind, status: r.status, at: r.created_at, examId: r.exam_id == null ? null : Number(r.exam_id),
      sameExamContent: null as boolean | null, fingerprint: r.exam_fingerprint, outcome: outcomeSummaryOf(r),
      usd: Math.round(c.usd * 10000) / 10000, estimated: c.estimated, tokens: { in: t.in, out: t.out, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite5m + t.cacheWrite1h },
      web: { searches: t.webSearches, fetches: t.webFetches }, turns: t.turns };
  };
  const base = rows(await ex.execute(sql`SELECT * FROM physio_agent_jobs WHERE id = ${jobId}`))[0];
  if (!base) return null;
  const evals = rows(await ex.execute(sql`SELECT * FROM physio_agent_jobs WHERE kind = 'eval' AND base_job_id = ${jobId} ORDER BY id`)).map(one);
  const original = one(base);
  //  وظيفةُ مسوّدة بصمتُها بصمةُ المحتوى (`contentFingerprint`) والتجربةُ على المعاينة الموقّعة ببصمة المعاينة — فالمرجعُ وظيفةُ التبنّي على تلك المعاينة
  //  (ببصمة المعاينة لحظةَ التوقيع)، وبلاها لا يُحكم (`null`) بدل «تغيّرت» كاذبة.
  let ref: string | null = original.fingerprint;
  if (base.draft_id != null) {
    ref = rows(await ex.execute(sql`SELECT j.exam_fingerprint FROM physio_agent_jobs j JOIN physio_exam_drafts d ON d.signed_exam_id = j.exam_id
      WHERE d.id = ${base.draft_id} AND j.trigger = 'draft_adopted' ORDER BY j.id LIMIT 1`))[0]?.exam_fingerprint ?? null;
  }
  for (const e of evals) e.sameExamContent = ref === null ? null : e.fingerprint === ref;
  return { original, evals };
}
