// **كلفةُ Bionic AI** (§4.he — C4/C5): ما استهلكته كلُّ وظيفةٍ **بعد كلّ جولة**، والحدُّ الشهريّ الذي يضعه المالك، وتنبيهُه عند ٨٠٪ و١٠٠٪.
//
//  • `addJobUsageDelta` — جملةُ `UPDATE` واحدة **تجمع** الجولةَ إلى `cost_usage` و`cost_usd` (لا تكتب المجموعَ من الذاكرة): عاملٌ سُرقت وظيفتُه أو
//    استئنافٌ بعد إخفاقٍ لا يعدّ جولةً مرّتين ولا يمحو جولةً عدّها غيرُه. ونقاطُ الاستئناف (`checkpoint.usage`) تبقى لمنطق الوظيفة ولا تدخل الكلفة.
//  • ما قبل ترحيل ٢٠٢: `cost_usage` فارغ ⟵ يُقرأ تقديراً من `result.usage` (أو `checkpoint.usage`)، والوظيفةُ الجارية لحظةَ النشر تُبذر منه
//    عند أوّل أخذٍ لها (`seedLegacyCostTx`) ثمّ تجمع جولاتِها فوقه.
//  • وشهرُ الإنفاق (`cost_by_month`، ترحيل ٢٠٣) يُجمع في الجملة نفسِها — فالحدُّ الشهريّ يقرأ ما أُنفق في الشهر لا ما أُنشئ فيه (مراجعةُ Codex على #782).
//  • الحدُّ الشهريّ (`system_settings`، افتراضُه ١٨٠ دولاراً): بلوغُه يردّ بدءَ وظيفةٍ جديدة لغير المسؤول (`costCapBlockTx`)، والمسؤولُ يبدأ.
//    والتنبيهُ مرّةً لكلّ عتبةٍ في الشهر (`INSERT … ON CONFLICT DO NOTHING RETURNING` — عاملان معاً لا يرسلان اثنين).
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import {
  AI_CAP_REACHED_TEXT, AI_MONTHLY_CAP_KEY, baghdadMonthBounds, baghdadMonthOf, capLevelsReached, costUsdOf, legacyCostUsage, parseMonthlyCap,
  totalUsage, USAGE_KEYS, usageUsd, zeroUsage, type CostUsage, type TurnUsage,
} from "@shared/ai_pricing";
import type { AgentRole } from "./model";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const ROLES: readonly AgentRole[] = ["writer", "reviewer", "auditor"];

/** شهرُ بغداد لإنشاء الوظيفة — في SQL، بالقاعدة نفسِها التي يكتب بها ترحيلُ ٢٠٣ ما قبله (`baghdadMonthOf`). */
const CREATED_MONTH = sql.raw(`to_char((created_at AT TIME ZONE 'UTC') + interval '3 hours', 'YYYY-MM')`);
/** ما في `cost_by_month` قبل الجولة — وصفٌّ بلا عمودٍ وله كلفة (كُتب قبل ٢٠٣ ولم يمسّه الترحيل) يبدأ بها في شهر إنشائه. */
const BY_MONTH_BASE = sql`COALESCE(cost_by_month, CASE WHEN COALESCE(cost_usd, 0) > 0 THEN jsonb_build_object(${CREATED_MONTH}, cost_usd) ELSE '{}'::jsonb END)`;

/**
 * **جولةٌ تُجمع إلى كلفة الوظيفة** — ذرّيّاً في القاعدة: إلى الدور (`cost_usage`) والمجموع (`cost_usd`) **وشهر بغداد لحظةَ الكتابة** (`cost_by_month` —
 * ترحيل ٢٠٣، مراجعةُ Codex على #782) في جملةٍ واحدة. و`at` للاختبار وحده.
 */
export async function addJobUsageDelta(jobId: number, role: AgentRole, d: TurnUsage, ex: any = db, at: Date = new Date()): Promise<void> {
  if (!ROLES.includes(role)) return;
  const delta: Record<string, number> = {};
  for (const k of USAGE_KEYS) delta[k] = Number(d[k]) || 0;
  const usd = usageUsd(d);
  const month = baghdadMonthOf(at);
  await ex.execute(sql`UPDATE physio_agent_jobs SET
      cost_usage = jsonb_set(COALESCE(cost_usage, '{}'::jsonb), ARRAY[${role}::text],
        (SELECT jsonb_object_agg(k, COALESCE((cost_usage -> ${role}::text ->> k)::numeric, 0) + (${JSON.stringify(delta)}::jsonb ->> k)::numeric)
           FROM jsonb_object_keys(${JSON.stringify(delta)}::jsonb) AS k)),
      cost_usd = COALESCE(cost_usd, 0) + ${usd},
      cost_by_month = ${BY_MONTH_BASE} || jsonb_build_object(${month}::text, COALESCE((${BY_MONTH_BASE} ->> ${month}::text)::numeric, 0) + ${usd}::numeric)
    WHERE id = ${jobId}`);
}

/** وظيفةٌ بلا كلفةٍ محفوظة (أُخذت أوّلَ مرّةٍ قبل الترحيل أو بعده) — تُبذر مرّةً: من استهلاكها القديم إن كان، وإلّا صفر. */
export async function seedLegacyCost(jobId: number, ex: any = db): Promise<void> {
  const r = rows(await ex.execute(sql`SELECT checkpoint, result FROM physio_agent_jobs WHERE id = ${jobId} AND cost_usage IS NULL`))[0];
  if (!r) return;
  const legacy = legacyCostUsage(r.checkpoint?.usage ? { ...r.checkpoint.usage, web: r.checkpoint.webCounts ?? r.checkpoint.usage?.web } : r.result?.usage) ?? {};
  //  والاستهلاكُ القديم يُنسب إلى شهر إنشاء الوظيفة (كما كان يُقرأ قبل ٢٠٣).
  const usd = costUsdOf(legacy);
  await ex.execute(sql`UPDATE physio_agent_jobs SET cost_usage = ${JSON.stringify(legacy)}::jsonb, cost_usd = ${usd},
      cost_by_month = CASE WHEN ${usd}::numeric > 0 THEN jsonb_build_object(${CREATED_MONTH}, ${usd}::numeric) ELSE '{}'::jsonb END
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

/**
 * **وظائفُ الشهر وما أنفقته فيه** — ما له `cost_by_month` بحصّة الشهر وحدها (ترحيل ٢٠٣ — وظيفةٌ عبرت منتصفَ ليل الشهر تُقسم بين الشهرين، مراجعةُ Codex
 * على #782)، وما قبل ٢٠٢ بلا عمود بتقديره كلِّه في شهر إنشائه كما كان.
 */
async function monthJobs(month: string, ex: any, cols: SQL): Promise<{ r: Record<string, any>; monthUsd: number }[]> {
  const b = baghdadMonthBounds(month);
  if (!b) return [];
  const list = rows(await ex.execute(sql`SELECT ${cols}, j.cost_by_month ->> ${month}::text AS month_usd FROM physio_agent_jobs j
    WHERE (j.cost_by_month -> ${month}::text) IS NOT NULL
       OR (j.cost_by_month IS NULL AND j.created_at >= ${b.start.toISOString()} AND j.created_at < ${b.end.toISOString()})`));
  return list.map((r) => ({ r, monthUsd: r.cost_by_month == null ? jobCostOf(r).usd : Number(r.month_usd) || 0 }));
}

/** ما أُنفق في شهر بغداد (`YYYY-MM`، افتراضُه الحاليّ) — **بشهر الإنفاق** لا بشهر إنشاء الوظيفة. */
export async function monthSpendUsd(month = baghdadMonthOf(new Date()), ex: any = db): Promise<number> {
  const list = await monthJobs(month, ex, sql`j.cost_usd, j.cost_usage, j.cost_by_month, j.result, j.checkpoint`);
  return list.reduce((s, x) => s + x.monthUsd, 0);
}

/** **الحدُّ الشهريّ** — بلغه الشهرُ ⟵ السبب (لغير المسؤول)، وإلّا `null`. و`at` للاختبار وحده. */
export async function costCapBlock(isAdmin: boolean, ex: any = db, at: Date = new Date()): Promise<{ code: "cost_cap"; reason: string } | null> {
  if (isAdmin) return null;
  const [spent, cap] = [await monthSpendUsd(baghdadMonthOf(at), ex), await monthlyCapUsd(ex)];
  return spent >= cap ? { code: "cost_cap", reason: AI_CAP_REACHED_TEXT } : null;
}

/** حساباتُ المسؤول الفعّالة. */
async function adminIds(ex: any): Promise<number[]> {
  return rows(await ex.execute(sql`SELECT id FROM system_users WHERE COALESCE(is_active, true) AND role = 'admin'`)).map((r) => Number(r.id));
}

/**
 * **تنبيهُ المسؤول بالعتبة** (٨٠٪ ثمّ ١٠٠٪ من الحدّ) — مرّةً لكلّ عتبةٍ في الشهر. يُعاد استعمالُ `physio_opus_plan_ready` (تنبيهاتُ Bionic AI التي يشترك فيها
 * المسؤولُ أصلاً) **موجَّهاً إلى المسؤول وحده** (`targetUserIds`) — فلا نوعَ جديدٌ يُضاف إلى أربعةٍ وثلاثين ولا يصل المشرفَ ما يخصّ الحساب.
 */
export async function costThresholdNotices(ex: any = db): Promise<number[]> {
  const month = baghdadMonthOf(new Date());
  const [spent, cap] = [await monthSpendUsd(month, ex), await monthlyCapUsd(ex)];
  const sent: number[] = [];
  for (const level of capLevelsReached(spent, cap)) {
    const key = `physio_agent_cost_notice_${month}_${level}`;
    const won = rows(await ex.execute(sql`INSERT INTO system_settings (setting_key, setting_value, updated_at) VALUES (${key}, ${new Date().toISOString()}, now())
      ON CONFLICT (setting_key) DO NOTHING RETURNING 1`)).length > 0;
    if (!won) continue;
    const targets = await adminIds(ex);
    if (targets.length) {
      await enqueueStaffEvent(ex, { event: "physio_opus_plan_ready", targetUserIds: targets, linkPath: "/physio/ai-cost",
        text: level >= 100
          ? `⚠️ ${AI_CAP_REACHED_TEXT} (${spent.toFixed(2)} من ${cap.toFixed(2)} دولار) — لا يبدأ غيرُك وظيفةً جديدة حتى أوّل الشهر أو ترفع الحدّ`
          : `⚠️ بلغت كلفةُ Bionic AI هذا الشهر ${level}٪ من الحدّ (${spent.toFixed(2)} من ${cap.toFixed(2)} دولار)` });
    }
    sent.push(level);
  }
  return sent;
}

/**
 * **صفحةُ «تكلفة Bionic AI»** (للمسؤول) — مجموعُ الشهر وعددُ الوظائف ومتوسّطُ الخطّة المكتملة وصفٌّ لكلّ وظيفة. ترحيل ٢٠٣: الصفُّ وظيفةٌ أنفقت في الشهر
 * و`usd` حصّتُه (فالمجموعُ مجموعُ الصفوف ويطابق الحدّ)، و`jobUsd` مجموعُ الوظيفة كلِّها — ومتوسّطُ الخطّة بمجموعها، والرموزُ للوظيفة كلِّها.
 */
export async function costReport(month = baghdadMonthOf(new Date()), ex: any = db) {
  if (!baghdadMonthBounds(month)) return null;
  const list = (await monthJobs(month, ex, sql`j.id, j.created_at, j.kind, j.trigger, j.status, j.error_code, j.exam_id, j.draft_id, j.base_job_id, j.cost_usd,
      j.cost_usage, j.cost_by_month, j.result, j.checkpoint,
      (SELECT p.patient_code FROM patients p WHERE p.id = j.patient_id) AS patient_code,
      EXISTS (SELECT 1 FROM physio_plans pl WHERE pl.agent_job_id = j.id) AS made_plan`)).sort((x, y) => Number(y.r.id) - Number(x.r.id));
  let total = 0, plans = 0, plansUsd = 0;
  const out = list.map(({ r, monthUsd }) => {
    const c = jobCostOf(r);
    total += monthUsd;
    const finishedPlan = Boolean(r.made_plan) || (r.status === "succeeded" && Boolean(r.result?.proposal?.accepted));
    if (finishedPlan) { plans += 1; plansUsd += c.usd; }
    const t = totalUsage(c.usage);
    return { jobId: Number(r.id), at: r.created_at, kind: r.kind, trigger: r.trigger, status: r.status, errorCode: r.error_code ?? null,
      patientCode: r.patient_code ?? null, examId: r.exam_id == null ? null : Number(r.exam_id), draftId: r.draft_id == null ? null : Number(r.draft_id),
      baseJobId: r.base_job_id == null ? null : Number(r.base_job_id), usd: Math.round(monthUsd * 10000) / 10000, jobUsd: Math.round(c.usd * 10000) / 10000, estimated: c.estimated,
      tokens: { in: t.in, out: t.out, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite5m + t.cacheWrite1h }, web: { searches: t.webSearches, fetches: t.webFetches },
      turns: t.turns, byRole: c.usage };
  });
  const cap = await monthlyCapUsd(ex);
  return { month, capUsd: cap, totalUsd: Math.round(total * 10000) / 10000, jobs: out.length, finishedPlans: plans,
    avgPerPlanUsd: plans ? Math.round((plansUsd / plans) * 10000) / 10000 : null, capReached: total >= cap, rows: out };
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
    : r.status === "failed" && r.error_code === "agent_declined" ? "declined" : r.status === "succeeded" ? "plan" : r.status === "failed" ? "failed" : String(r.status));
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
