// تقاريرُ المساعد التشغيلية والمالية — **الأرقامُ من الخادم دائماً**.
//
// ══ المبدأ الحاكم (القسم د من المهمّة) ═══════════════════════════════════
// كلُّ حسابٍ رقميّ — عدٌّ، مجموعٌ، مقارنةُ فترتين — يقع **في هذا الملفّ**
// لا في النموذج. النموذج يُلخِّص حقائق جاهزة، ولا يُطلَب منه حسابُ شيء.
// وفشلُ قراءةٍ يُعاد صراحةً `{ ok:false }` — لا يُحوَّل صمتاً إلى صفر.
//
// ══ النطاقُ يُحسم هنا لا في التسجيل ═══════════════════════════════════════
// `requestedBranchId` (من مدخل النموذج) لا يُعتمَد إلا حين يكون المستخدم
// مسؤولاً فعلاً — وإلا يبقى محصوراً بـ`operationalBranches`/`financeBranchId`
// من الجلسة، بصرف النظر عمّا طلبه. نفسُ قاعدة `enforceBranchAccess` تماماً.

import { NON_ATTENDANCE_VISIT_DETAILS } from "@shared/daily_report_scope";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../../db";
import { storage } from "../../storage";
import { patients, visits, branches } from "@shared/schema";
import { activePatientDrizzle, belongsToActivePatientSql } from "../../patients/active_patient";
import { REPORT_ROW_LABELS } from "@shared/service_taxonomy";
import * as medical from "../../medical/store";

// ══ نطاقُ التاريخ — حدٌّ أقصى، لا افتراضَ صامت لمدىً غير مطلوب ═══════════

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function todayInBaghdad(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(new Date());
}

/**
 * صيغةٌ صحيحة **وتاريخٌ موجودٌ فعلاً** — `DATE_RE` وحدها كانت تقبل
 * `2026-02-31` (٣١ شباط لا يوجد). `Date.UTC` يفيض الشهر/اليوم الزائد إلى
 * الشهر التالي صامتاً بدل أن يرفض، فالمقارنةُ بعد البناء (أعاد المكوّناتُ
 * نفسَها التي أُدخلت؟) هي الكاشفُ الوحيد للفيضان.
 */
function isRealCalendarDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export type DateRangeResult =
  | { ok: true; start: string; end: string }
  | { ok: false; error: string };

/**
 * يحسم `start`/`end`: تاريخٌ واحدٌ فقط ⟶ يوماً واحداً. **غيابٌ** (المفتاحُ
 * غيرُ موجودٍ في الطلب، أو `null` صريحة) ⟶ اليوم (بتقويم بغداد) كالمعتاد.
 * **ومدىً أطول من `maxDays` يُرفَض صراحةً** — لا يُقصَّر صامتاً فيبدو
 * تقريراً كاملاً وهو جزءٌ منه فقط.
 *
 * ══ الحضورُ المشوَّه لا يُقرأ غياباً بعد اليوم (تصحيحٌ — مراجعةٌ حيّة) ══
 * كان `typeof v === "string" && DATE_RE.test(v)` الفاشل يسقط صامتاً إلى
 * `null` ⟶ فتُقرأ قيمةٌ **مُرسَلة صراحةً** (نصٌّ مشوَّه، `2026-02-31`
 * الشكليّة، رقمٌ، بوليان) كأنها لم تُطلَب أصلاً، فتحلّ محلَّها `اليوم` أو
 * التاريخُ الآخر صامتاً — طلبٌ لفترةٍ محدَّدة يتحوّل بصمتٍ إلى فترةٍ لم
 * تُطلَب. الآن: **مفتاحٌ حاضرٌ بقيمةٍ لا تصلح تاريخاً حقيقياً ⟶ خطأٌ
 * صريح**، لا استبدالاً.
 */
export function resolveDateRange(
  input: { startDate?: unknown; endDate?: unknown }, maxDays: number,
): DateRangeResult {
  const today = todayInBaghdad();

  const startField = input.startDate;
  const endField = input.endDate;
  //  ══ الغيابُ = `undefined` أو `null` صريحة فقط ══ — كلّ ما عداهما
  //  (بما فيه السلسلة الفارغة، الأرقام، البوليان، الكائنات) **حضورٌ** يجب
  //  أن يصلح تاريخاً أو يُرفَض، لا أن يُقرأ غياباً.
  const startPresent = startField !== undefined && startField !== null;
  const endPresent = endField !== undefined && endField !== null;

  if (startPresent && !(typeof startField === "string" && isRealCalendarDate(startField))) {
    return { ok: false, error: "startDate يجب أن يكون تاريخاً حقيقياً بصيغة YYYY-MM-DD" };
  }
  if (endPresent && !(typeof endField === "string" && isRealCalendarDate(endField))) {
    return { ok: false, error: "endDate يجب أن يكون تاريخاً حقيقياً بصيغة YYYY-MM-DD" };
  }

  const startRaw = startPresent ? (startField as string) : null;
  const endRaw = endPresent ? (endField as string) : null;
  const start = startRaw ?? endRaw ?? today;
  const end = endRaw ?? startRaw ?? today;
  if (start > end) return { ok: false, error: "تاريخ البداية يجب أن يسبق تاريخ النهاية أو يساويه" };
  const days = Math.floor(
    (new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86400000,
  ) + 1;
  if (days > maxDays) {
    return { ok: false, error: `المدى الزمنيّ المطلوب (${days} يوماً) أطول من الحدّ المسموح (${maxDays} يوماً) — اطلب فترةً أضيق` };
  }
  return { ok: true, start, end };
}

/** الفترةُ السابقة **بنفس الطول تماماً** — للمقارنة، تُحسب لا تُخمَّن. */
export function previousPeriod(start: string, end: string): { start: string; end: string } {
  const startMs = new Date(`${start}T00:00:00Z`).getTime();
  const endMs = new Date(`${end}T00:00:00Z`).getTime();
  const days = Math.floor((endMs - startMs) / 86400000) + 1;
  const prevEndMs = startMs - 86400000;
  const prevStartMs = prevEndMs - (days - 1) * 86400000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { start: iso(prevStartMs), end: iso(prevEndMs) };
}

/** فرعٌ واحدٌ يُعتمَد فقط للمسؤول — غيرُه يبقى على نطاقه دائماً. */
function effectiveScope(params: {
  operationalBranches: number[] | null; isAdmin: boolean; requestedBranchId: number | null;
}): number[] | null {
  if (params.isAdmin && params.requestedBranchId != null) return [params.requestedBranchId];
  return params.operationalBranches;
}

// ══ الفرقُ والنسبة — يُحسبان في الخادم دائماً، لا في النموذج (مراجعةٌ
// إنتاجية) ═══════════════════════════════════════════════════════════════
// كانت `comparison` تُرجع رقمَي الفترتين خاماً (الحاليّ والسابق) فتُرِك
// النموذجُ يطرحهما ويحسب النسبةَ بنفسه — وهذا ما رصدته المراجعةُ فعلياً،
// وهو مخالفةٌ صريحة لقاعدة «لا تحسب رقماً مالياً أو إحصائياً بنفسك».
// فصار **كلُّ** حقل مقارنة كائناً واحداً محسوباً بالكامل: `currentValue`
// و`previousValue` (للسياق) و`delta` (فرقٌ جاهز) و`percentChange` (نسبةٌ
// جاهزة). والنموذجُ **يرحّل** هذا الكائن، ولا يُطلَب منه حسابٌ إطلاقاً.
export interface MetricComparison {
  currentValue: number;
  previousValue: number;
  /** currentValue − previousValue — جاهزٌ، بلا طرحٍ من النموذج. */
  delta: number;
  /**
   * `(delta / |previousValue|) × 100`، بمنزلةٍ عشرية واحدة — أو `null` حين
   * `previousValue = 0` (لا مقامَ يُقسَم عليه، فلا نسبةَ ذاتَ معنى). **القسمةُ
   * على القيمة المطلَقة عمداً**: مقياسٌ قد يكون سالباً (`net` مثلاً) —
   * فتحسّنٌ من -50,000 إلى -20,000 (خسارةٌ أصغر) يجب أن يُقرأ +60% لا -60%،
   * وإلّا بدا تحسّناً حقيقياً وكأنه تراجع.
   */
  percentChange: number | null;
}

export function computeComparison(currentValue: number, previousValue: number): MetricComparison {
  const delta = currentValue - previousValue;
  const percentChange = previousValue === 0
    ? null
    : Math.round((delta / Math.abs(previousValue)) * 1000) / 10;
  return { currentValue, previousValue, delta, percentChange };
}

// ══ ١. المُلخَّص التشغيليّ (D2) ═══════════════════════════════════════════

export interface OperationalBranchBreakdown {
  branchId: number;
  branchName: string;
  newPatients: number;
  visits: number;
}

/**
 * مقارنةُ الفترة السابقة — **مقاييسُ الفترة الثلاثة فقط**. لا
 * `awaitingExamNow`/`manufacturingNow`/`activePhysiotherapyPatientsNow` هنا:
 * تلك حالةٌ الآن، وإدراجُها في مقارنةٍ تاريخية يوهم بأنها كانت كذلك في
 * الفترة السابقة — وهي لم تُقَس أصلاً في أيّ فترةٍ ماضية.
 *
 * **وكلُّ مقياسٍ `MetricComparison` كاملٌ محسوبٌ** — لا رقمَي فترتين خامَين
 * يُترَك النموذجُ يطرحهما (راجع التعليق فوق `computeComparison`).
 */
export interface OperationalPeriodComparison {
  start: string;
  end: string;
  metrics: {
    newPatients: MetricComparison;
    visits: MetricComparison;
    physiotherapySessions: MetricComparison;
  };
}

export interface OperationalSummaryResult {
  start: string;
  end: string;
  newPatients: number;
  visits: number;
  physiotherapySessions: number;
  awaitingExamNow: number;
  manufacturingNow: { activeBuilds: number; activeMaintenance: number; readyForFitting: number };
  /** مرضى العلاج الطبيعي ذوو الحالة النشطة **الآن** — ليست مقياسَ فترة. */
  activePhysiotherapyPatientsNow: number;
  byBranch: OperationalBranchBreakdown[] | null;
  /** الفترةُ السابقة بنفس الطول — فقط حين طُلبت (`compare: true`). */
  comparison: OperationalPeriodComparison | null;
}

export function branchScopeSql(col: string, scope: number[] | null) {
  if (scope === null) return sql`TRUE`;
  if (scope.length === 0) return sql`FALSE`;
  return sql`${sql.raw(col)} IN (${sql.join(scope.map((b) => sql`${b}`), sql`, `)})`;
}

/**
 * حدَّا مدىً بتوقيت بغداد — **نفسُ إزاحة `storage.getAccountingSummary`
 * بالحرف** (٣ ساعات، `baghdadDays: true`)، لا حسابٌ ثانٍ ينحرف عنه يوماً.
 *
 * ══ لماذا لازمة (تصحيحٌ — مراجعةٌ حيّة، مُثبَتٌ حيّاً) ═══════════════════
 * `patients.created_at` و`visits.visit_date` كلاهما `TIMESTAMP WITHOUT
 * TIME ZONE` يُكتَبان بـ`NOW()` على جلسةٍ توقيتُها `UTC` (لا `SET
 * timezone` في `server/db.ts`، ومُتحقَّقٌ منه حيّاً على القاعدة). فمقارنةُ
 * العمود مباشرةً بـ`'YYYY-MM-DD'::date` (بلا إزاحة، كما كانت هذه الدالّة
 * تفعل) تحسب حدودَ اليوم **بتوقيت UTC** لا بغداد — فحدثٌ وقع بين ٢١:٠٠
 * و٢٣:٥٩ بتوقيت UTC (= منتصف الليل حتى ٠٢:٥٩ بتوقيت بغداد، اليوم التالي)
 * يُنسَب إلى يومٍ خطأ. مريضٌ سُجّل ٠٠:٣٠ بتوقيت بغداد كان يظهر ضمن «الأمس»
 * لا «اليوم» — `test:ai-tools-reports` يثبت الفرق بمريضٍ حقيقيّ عند هذه
 * اللحظة بعينها.
 */
/**
 * **الحضورُ لا الشراء** — تعريفُ التقرير اليومي نفسُه (`NON_ATTENDANCE_VISIT_DETAILS`، §4.az): صفوفُ «خدمة جديدة» و«إضافة نوع حالة»
 * قيودُ شراءٍ وإدارة لا حضور. كان المساعدُ يعدّها زيارات فيجيب مديرَ بغداد عن أيلول بـ١٬٠٦٧ والتقريرُ أقلّ (٢٠٢٦-١٠-٠٣).
 */
export function attendanceOnlySql(col: string) {
  return sql`COALESCE(${sql.raw(col)}, '') <> ALL(${`{${NON_ATTENDANCE_VISIT_DETAILS.map((d) => `"${d}"`).join(",")}}`}::text[])`;
}

export function baghdadRangeBounds(start: string, end: string): { startTs: Date; endExclusiveTs: Date } {
  const BAGHDAD_MS = 3 * 60 * 60 * 1000;
  return {
    startTs: new Date(new Date(start).getTime() - BAGHDAD_MS),
    endExclusiveTs: new Date(new Date(end).getTime() + 24 * 60 * 60 * 1000 - BAGHDAD_MS),
  };
}

/** مقاييسُ الفترة الثلاثة (مرضى جدد، زيارات، جلسات علاج طبيعي) لمدىً واحد —
 *  دالّةٌ واحدة تُنادى للفترة الحالية، **وثانيةً للسابقة حين تُطلَب
 *  المقارنة** — لا نسخةَ SQL ثانية تنحرف عنها. */
async function countPeriodMetrics(
  scope: number[] | null, startTs: Date, endExclusiveTs: Date,
): Promise<{ newPatients: number; visits: number; physiotherapySessions: number }> {
  const [newPatientsR, visitsR, physioR] = await Promise.all([
    db.execute(sql`
      SELECT COUNT(*)::int AS n FROM patients
       WHERE deleted_at IS NULL AND ${branchScopeSql("branch_id", scope)}
         AND created_at >= ${startTs} AND created_at < ${endExclusiveTs}
    `),
    db.execute(sql`
      SELECT COUNT(*)::int AS n FROM visits
       WHERE deleted_at IS NULL AND ${branchScopeSql("branch_id", scope)}
         AND visit_date >= ${startTs} AND visit_date < ${endExclusiveTs}
         AND ${belongsToActivePatientSql("visits")}
         AND ${attendanceOnlySql("details")}
    `),
    //  **نفسُ تعريف `patient_lookup` للجلسة**: زيارةُ خيط العلاج الطبيعي
    //  وحده، بلا «خدمة جديدة» (قيدٌ ماليّ لا جلسة) ولا «استشارة طبية».
    db.execute(sql`
      SELECT COUNT(*)::int AS n
        FROM visits v
        JOIN patients p ON p.id = v.patient_id AND p.deleted_at IS NULL AND p.is_physiotherapy = TRUE
        JOIN patient_cases pc ON pc.id = v.case_id AND pc.case_type = 'physiotherapy'
       WHERE v.deleted_at IS NULL AND ${branchScopeSql("v.branch_id", scope)}
         AND v.visit_date >= ${startTs} AND v.visit_date < ${endExclusiveTs}
         --  ══ NULL-آمن — لا صيغة NOT(details = x OR notes LIKE y) ══
         --  زيارةٌ عاديةٌ بلا details/notes (الحالة الغالبة) تجعل تلك
         --  المقارنةَ NULL لا FALSE، وNOT NULL يبقى NULL — أي أن WHERE
         --  يستبعدها رغم أنها زيارةٌ حقيقية. أُمسكت حيّاً في
         --  test:ai-tools-reports (فحصٌ ب.7) قبل أن تصل الإنتاج.
         AND ${attendanceOnlySql("v.details")}
         AND COALESCE(v.notes, '') NOT LIKE 'خدمة جديدة:%'
         AND v.treatment_type IS DISTINCT FROM 'استشارة طبية'
    `),
  ]);
  return {
    newPatients: Number((newPatientsR.rows ?? [])[0]?.n ?? 0),
    visits: Number((visitsR.rows ?? [])[0]?.n ?? 0),
    physiotherapySessions: Number((physioR.rows ?? [])[0]?.n ?? 0),
  };
}

export async function getOperationalSummary(params: {
  operationalBranches: number[] | null;
  isAdmin: boolean;
  requestedBranchId: number | null;
  start: string;
  end: string;
  /** قارن مقاييسَ الفترة الثلاثة بالفترة السابقة بنفس الطول. */
  compare: boolean;
}): Promise<OperationalSummaryResult> {
  const scope = effectiveScope(params);
  const { start, end } = params;
  //  ══ حدَّا بغداد — **لا `::date` خامة بعد اليوم** على هذين العمودين ══
  const { startTs, endExclusiveTs } = baghdadRangeBounds(start, end);

  const [current, awaitingExamRows, manufacturingR, physioActiveR] = await Promise.all([
    countPeriodMetrics(scope, startTs, endExclusiveTs),
    //  ══ طابورٌ حيّ لا فترةٌ زمنية ══ — «الآن» لا «خلال المدى المطلوب».
    medical.getPendingExams(scope),
    db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE COALESCE(purpose, 'initial_build') = 'initial_build')::int AS active_builds,
        COUNT(*) FILTER (WHERE purpose = 'maintenance')::int AS active_maintenance,
        COUNT(*) FILTER (WHERE current_stage = 'ready_for_fitting')::int AS ready_for_fitting
      FROM prosthetic_work_orders
      WHERE status NOT IN ('completed','cancelled') AND ${branchScopeSql("branch_id", scope)}
        --  مرضى السلّة خارجَ العدّ — كلوحة التصنيع وقائمتها (2026-09-25).
        AND ${belongsToActivePatientSql("prosthetic_work_orders")}
    `),
    //  ══ مرضى علاجٍ طبيعيّ نشطون **الآن** — نفسُ حقيقة `my_worklist` بالحرف
    //  (`patients.is_physiotherapy = TRUE` + `patient_cases` بنوعٍ physiotherapy
    //  وحالةٍ active + غيرُ محذوف) — لا تعريفٌ ثانٍ. حالةٌ الآن لا مقياسَ
    //  فترة، فلا تدخل حساب المقارنة أدناه بحال.
    db.execute(sql`
      SELECT COUNT(*)::int AS n
        FROM patients p
        JOIN patient_cases pc ON pc.patient_id = p.id
         AND pc.case_type = 'physiotherapy' AND pc.status = 'active'
       WHERE p.deleted_at IS NULL AND p.is_physiotherapy = TRUE
         AND ${branchScopeSql("p.branch_id", scope)}
    `),
  ]);

  let byBranch: OperationalBranchBreakdown[] | null = null;
  if (params.isAdmin && params.requestedBranchId == null) {
    const allBranches = await storage.getBranches();
    const [newByBranch, visitsByBranch] = await Promise.all([
      db.execute(sql`
        SELECT branch_id, COUNT(*)::int AS n FROM patients
         WHERE deleted_at IS NULL AND created_at >= ${startTs} AND created_at < ${endExclusiveTs}
         GROUP BY branch_id
      `),
      //  ══ `deleted_at IS NULL` — **مطابقةً للعدّ الرئيسيّ أعلاه بالحرف**.
      //  زيارةٌ محذوفةٌ ناعماً (ترحيل ٠١١) لا تُحتسَب هنا كما لا تُحتسَب في
      //  `visits`/`countPeriodMetrics` — عدّادٌ واحد لا عدّادان ينحرفان.
      //  مُثبَتٌ حيّاً بزيارةٍ محذوفة في `test:ai-tools-reports`.
      db.execute(sql`
        SELECT branch_id, COUNT(*)::int AS n FROM visits
         WHERE deleted_at IS NULL AND visit_date >= ${startTs} AND visit_date < ${endExclusiveTs}
           AND ${belongsToActivePatientSql("visits")}
           AND ${attendanceOnlySql("details")}
         GROUP BY branch_id
      `),
    ]);
    const newMap = new Map<number, number>((newByBranch.rows ?? []).map((r: any) => [Number(r.branch_id), Number(r.n)]));
    const visitMap = new Map<number, number>((visitsByBranch.rows ?? []).map((r: any) => [Number(r.branch_id), Number(r.n)]));
    byBranch = allBranches.map((b) => ({
      branchId: b.id, branchName: b.name,
      newPatients: newMap.get(b.id) ?? 0, visits: visitMap.get(b.id) ?? 0,
    }));
  }

  let comparison: OperationalPeriodComparison | null = null;
  if (params.compare) {
    const prev = previousPeriod(start, end);
    const prevBounds = baghdadRangeBounds(prev.start, prev.end);
    const prevMetrics = await countPeriodMetrics(scope, prevBounds.startTs, prevBounds.endExclusiveTs);
    comparison = {
      start: prev.start, end: prev.end,
      metrics: {
        newPatients: computeComparison(current.newPatients, prevMetrics.newPatients),
        visits: computeComparison(current.visits, prevMetrics.visits),
        physiotherapySessions: computeComparison(current.physiotherapySessions, prevMetrics.physiotherapySessions),
      },
    };
  }

  const mfg = (manufacturingR.rows ?? [])[0] as any;
  return {
    start, end,
    ...current,
    awaitingExamNow: awaitingExamRows.length,
    manufacturingNow: {
      activeBuilds: Number(mfg?.active_builds ?? 0),
      activeMaintenance: Number(mfg?.active_maintenance ?? 0),
      readyForFitting: Number(mfg?.ready_for_fitting ?? 0),
    },
    activePhysiotherapyPatientsNow: Number((physioActiveR.rows ?? [])[0]?.n ?? 0),
    byBranch,
    comparison,
  };
}

// ══ ٢. المُلخَّص الماليّ (D3) — `storage.getAccountingSummary` وحدها ══════
//
// ══ المبيعاتُ ليست إيراداً حتى تُقبض (تصحيحٌ لاحق، مراجعةٌ حيّة) ══════════
// `storage.getAccountingSummary().totalRevenue` اسمٌ موروث مضلِّل: قيمتُه
// من دفتر الكلف (`cost_entries`) — أي **ما بِيع أو التزم به المريض**، ولو
// لم يُقبض ديناراً واحداً بعد. والمالُ المقبوضُ فعلاً هو `totalPaid`.
// والتقريرُ اليوميّ يطبّق هذه القاعدة أصلاً («الوارد» = كل المقبوض). فلا
// يجوز أن تُسمَّى قيمةُ `totalRevenue` «إيراداً» هنا — الاسمُ الموروث في
// `storage.ts` **لا يُعاد تسميته** (خارج نطاق هذه المهمّة)، لكنّ محوِّل
// المساعد يُصحِّح الدلالة عند الخروج فقط:
//   salesValue = totalRevenue   (قيمةُ المبيعات/الكلفة المسجَّلة، وليست نقداً)
//   revenue    = totalPaid      (الإيرادُ الفعليّ = النقد المقبوض فعلاً)
// فلا حقلَ اسمُه «revenue» يحمل قيمة `totalRevenue` بعد اليوم.
/**
 * مقاييسُ **الفترة** الأربعة وحدها — لا رقمَ «الآن». هذا الشكل، لا
 * `FinancialPeriodFigures` الأوسع، هو ما يصحّ لمقارنةٍ تاريخية: كلُّ حقلٍ
 * فيه قيمةٌ **وقعت** ضمن `start..end` بعينهما.
 */
export interface FinancialPeriodMetrics {
  start: string;
  end: string;
  /** قيمةُ المبيعات — قيودُ الكلفة المؤرَّخة في الفترة. **ليست نقداً مقبوضاً.** */
  salesValue: number;
  /** الإيرادُ الفعليّ — النقدُ المقبوضُ فعلاً في الفترة. القاعدة: لا إيراد بلا قبضٍ فعليّ. */
  revenue: number;
  expenses: number;
  /** الصافي = الإيرادُ الفعليّ (النقد المقبوض) ناقص المصاريف. */
  net: number;
  /**
   * ══ تصحيحٌ إنتاجيّ (القسم K من مهمّة التدريب) ══════════════════════════
   * = salesValue − revenue لهذه **الفترة بعينها** — «قيمةُ مبيعات الفترة
   * التي لم تتحوّل إلى قبضٍ فعليّ في نفس الفترة». محسوبةٌ هنا في الخادم لا
   * في النموذج: كان النموذج يطرح salesValue−revenue بنفسه عند سؤاله عن
   * الفرق، وهذا يخالف «لا تحسب رقماً مالياً بنفسك أبداً» صراحةً.
   *
   * **وليست** `outstandingLifetime` (رصيدٌ إجماليّ مستحقّ حتى الآن، مدى
   * الحياة، لا فترة) — مفهومان مختلفان لا يجوز خلطُهما: مبيعاتٌ لم تُقبَض
   * *هذه الفترة* تحديداً قد تخصّ ديناً قديماً سُدِّد جزءٌ منه الآن (فيصير
   * الفرقُ سالباً هنا — مقبوضٌ أكثر ممّا بِيع في الفترة نفسها، وهذا صحيحٌ
   * ومقصود، لا خطأ حساب) — بينما `outstandingLifetime` لا يتأثّر بأيّ فترة.
   */
  uncollectedSalesValue: number;
}

/**
 * قسمٌ واحد من التفصيل الماليّ.
 *
 * **والتسميةُ تتبع المحوِّل لا `storage.ts`** (راجع التعليق أعلى هذا القسم):
 * `salesValue` = ما بِيع (قيدُ كلفة) · `revenue` = ما قُبض نقداً. وفي
 * `shared/service_taxonomy.ts` يُسمّى الأوّلُ `revenue` والثاني `paid` —
 * فالمطابقةُ تقع في مكانٍ واحد (`departmentMoney` أدناه) ولا تتكرّر، وإلّا
 * قرأ النموذجُ «إيراد العلاج الطبيعي» فحصل على قيمة مبيعاته.
 */
export interface FinancialDepartmentMoney {
  /** الاسمُ العربيّ من `REPORT_ROW_LABELS` القانونية — لا معجمَ ثانٍ. */
  label: string;
  /** قيمةُ المبيعات — قيودُ الكلفة المؤرَّخة في الفترة. **ليست نقداً.** */
  salesValue: number;
  /**
   * النقدُ المقبوضُ فعلاً في الفترة.
   *
   * **و`null` غيابُ قياسٍ لا صفر**: «أجهزة قديمة — غير مقسَّمة» مبيعاتٌ
   * فقط بحكم مصدرها (`payments.case_id` مملوءةٌ منذ الطور الثالث فلا نظيرَ
   * لها في المقبوض)، وكتابةُ صفرٍ كانت ستدّعي قياساً لم يقع.
   */
  revenue: number | null;
}

/**
 * التفصيلُ بالأقسام — **خمسةُ دلاءٍ تُجمع فتساوي الإجماليّ إلى الدينار**:
 * `prosthetic + medical_support + physiotherapy + legacyDevicesUnsplit +
 * unclassified = salesValue` (وكذلك المقبوضُ للأربعة التي تقيسه).
 *
 * و**`devicesCombined` خارجَه عمداً** — تجميعٌ مشتقّ لا دلوٌ سادس، ولو
 * وُضع بينها لجمعها النموذجُ ستّاً فحسب مالَ الأجهزة مرّتين.
 */
export interface FinancialByDepartment {
  prosthetic: FinancialDepartmentMoney;
  medical_support: FinancialDepartmentMoney;
  physiotherapy: FinancialDepartmentMoney;
  /** مالُ أجهزةٍ مؤكَّد لم يُثبَت نوعُه — قديمٌ حصراً، ومبيعاتٌ فقط. */
  legacyDevicesUnsplit: FinancialDepartmentMoney;
  /** ما لم تحسمه علاقةٌ ولا مصدرٌ قاطع — يُعرَض ولا يُوزَّع ولا يُخمَّن. */
  unclassified: FinancialDepartmentMoney;
}

/**
 * ══ لماذا حالةٌ حاضرة لا تدخل مقارنةً تاريخية (تصحيحٌ — مراجعةٌ حيّة) ══
 * `getAccountingSummary` يعرّف `totalRemaining`/`collectionRate` صراحةً
 * أرقاماً **مدى الحياة حتى الآن** (كلفةٌ إجمالية ناقص مدفوعٍ إجماليّ، ونسبةُ
 * الثاني من الأوّل) — لا مقياسَ فترة. فحملُهما داخل `comparison` كان يوهم
 * أن «الرصيدَ المستحقّ» أو «نسبةَ التحصيل» كانا كذلك في الفترة السابقة، وهما
 * لم يُقاسا هناك أصلاً — رقمُ اليوم بعينه يُنسَب زوراً إلى الأمس. فبقيا في
 * `current`/`byBranch` (حالةٌ حاضرة، اسمُهما يقولها صراحةً) ولا يدخلان
 * `comparison` (فترةٌ تاريخية، مقاييسُها الأربعة فقط) إطلاقاً.
 */
export interface FinancialPeriodFigures extends FinancialPeriodMetrics {
  collectionRateLifetime: number; // **ليست فترةً** — نسبةٌ إجمالية حتى الآن (توثيقٌ صريح للحقل)
  outstandingLifetime: number; // **ليست فترةً** — رصيدٌ إجماليّ مستحقّ حتى الآن
  creditsLifetime: number;
  /** جلساتُ علاجٍ طبيعي لم تُحضر — ليست من الديون (§4.kg). */
  unattendedPhysioSessionsLifetime: number; // **ليست فترةً** — أرصدةُ المرضى الذين دفعوا أكثر من كلفتهم (تحتاج تسوية)
  /**
   * التفصيلُ بالأقسام **لهذه الفترة بعينها** — مقياسُ فترةٍ كبقيّة
   * `FinancialPeriodMetrics`، لا حالةً حاضرة.
   *
   * كان `storage.getAccountingSummary` يحسبه ويرميه المحوِّلُ، فسؤالٌ مشروع
   * («كم إيراد العلاج الطبيعي في كربلاء في آب؟») لا جواب له إلّا أن يخترعه
   * النموذج أو يعتذر عن رقمٍ موجودٍ في القاعدة.
   */
  byDepartment: FinancialByDepartment;
  /**
   * **تجميعٌ مشتقّ لا قسم**: الأطرافُ + المساندُ + القديمُ غيرُ المقسَّم.
   * يُعطى جاهزاً كي لا يجمع النموذجُ ثلاثةَ أرقامٍ بنفسه — ولا يُجمع مع
   * دلاء `byDepartment` أبداً (يحسب مالَ الأجهزة مرّتين).
   */
  devicesCombined: FinancialDepartmentMoney;
}

/**
 * مقارنةٌ ماليّة محسوبةٌ بالكامل — **الأربعةُ حقولٌ محسوبة، لا رقمَي
 * فترتين خامَين** (راجع التعليق فوق `computeComparison`). بلا
 * `outstandingLifetime`/`collectionRateLifetime` (راجع التعليق أعلاه
 * `FinancialPeriodFigures`) — لم تُقاسا في الفترة السابقة أصلاً.
 */
export interface FinancialMetricsComparison {
  start: string;
  end: string;
  metrics: {
    salesValue: MetricComparison;
    revenue: MetricComparison;
    expenses: MetricComparison;
    net: MetricComparison;
    /** غيرُ المُقبَض من مبيعات كلّ فترةٍ على حدة — محسوبةٌ كبقيّة المقاييس. */
    uncollectedSalesValue: MetricComparison;
  };
}

export interface FinancialSummaryResult {
  current: FinancialPeriodFigures;
  comparison: FinancialMetricsComparison | null;
  byBranch: (FinancialPeriodFigures & { branchId: number; branchName: string })[] | null;
}

/**
 * **نقطةُ المطابقة الوحيدة** بين تسمية `shared/service_taxonomy.ts`
 * (`revenue` = مبيعات · `paid` = نقد) وتسمية هذا المحوِّل (`salesValue` =
 * مبيعات · `revenue` = نقد). قَلبُها هنا يقلب كلَّ قسمٍ معاً فيُمسَك في
 * الاختبار، وتكرارُها كان سيقلب واحداً بالسهو فيمرّ.
 */
function departmentMoney(
  key: keyof FinancialByDepartment | "devicesCombined",
  d: { revenue: number; paid?: number },
  cashMeasured: boolean,
): FinancialDepartmentMoney {
  return {
    label: REPORT_ROW_LABELS[key] ?? key,
    salesValue: d.revenue,
    revenue: cashMeasured ? (d.paid ?? 0) : null,
  };
}

/** مُصدَّرةٌ للقطة الوضع الماليّ في `chat.ts` (§4.ba) — الدالّةُ نفسُها لا نسخةٌ ثانية. */
export async function summaryFor(branchId: number | undefined, start: string, end: string): Promise<FinancialPeriodFigures> {
  const s = await storage.getAccountingSummary(branchId, start, end, { baghdadDays: true });
  const dep = s.byDepartment;
  const salesValue = s.totalRevenue;
  const revenue = s.totalPaid;
  return {
    start, end,
    //  ══ لا تُبدَّل — `totalRevenue` (مبيعات/كلفة) و`totalPaid` (نقدٌ
    //  مقبوض) حقيقتان مختلفتان في `storage.ts` نفسِه (راجع تعليقه هناك:
    //  "totalPaid الوارد = payments … / totalRevenue المبيعات = cost-ledger
    //  entries …"). المحوِّلُ هنا يسمّيهما بصدقٍ للنموذج فقط.
    salesValue, revenue,
    expenses: s.totalExpenses,
    net: s.netProfit,
    //  ══ محسوبةٌ هنا لا في النموذج (القسم K) — راجع تعليق الحقل في الواجهة. ══
    uncollectedSalesValue: salesValue - revenue,
    collectionRateLifetime: s.collectionRate, outstandingLifetime: s.totalRemaining,
    //  البند ١٦ (§4.bf): أرصدةُ المرضى الدائنة — لا تُطرح من الديون. **ليست فترةً** كالدَّين.
    creditsLifetime: s.totalCredits,
    //  جلساتُ علاجٍ طبيعي لم تُحضر — ليست من الديون (§4.kg).
    unattendedPhysioSessionsLifetime: s.totalUnattended,
    byDepartment: {
      prosthetic: departmentMoney("prosthetic", dep.prosthetic, true),
      medical_support: departmentMoney("medical_support", dep.medical_support, true),
      physiotherapy: departmentMoney("physiotherapy", dep.physiotherapy, true),
      //  **مبيعاتٌ فقط** — لا نظيرَ مقبوضاً يُقاس، فـ`revenue` تصل `null`.
      legacyDevicesUnsplit: departmentMoney("legacyDevicesUnsplit", dep.legacyDevicesUnsplit, false),
      unclassified: departmentMoney("unclassified", dep.unclassified, true),
    },
    //  **من `s.rollups` لا بجمعٍ هنا** — التجميعُ معرَّفٌ مرّةً في
    //  `shared/service_taxonomy.ts: rollups`، ونسخةٌ ثانية تنحرف عنه يوماً.
    devicesCombined: departmentMoney("devicesCombined", s.rollups.devicesCombined, true),
  };
}

export async function getFinancialSummary(params: {
  isAdmin: boolean;
  /** نطاقُ الجلسة المالي — `null` = كلّ الفروع (مسؤولٌ بلا اختيار). */
  accessBranchId: number | null;
  requestedBranchId: number | null;
  start: string;
  end: string;
  compare: boolean;
}): Promise<FinancialSummaryResult> {
  //  **غيرُ المسؤول محصورٌ بفرعه الماليّ دائماً** — `requestedBranchId` لا
  //  يُقرأ له إطلاقاً، مطابقةً لـ`patient_finance`/`enforceBranchAccess`.
  const branchId = params.isAdmin
    ? (params.requestedBranchId ?? (params.accessBranchId ?? undefined))
    : (params.accessBranchId ?? undefined);

  const current = await summaryFor(branchId ?? undefined, params.start, params.end);

  let comparison: FinancialMetricsComparison | null = null;
  if (params.compare) {
    const prev = previousPeriod(params.start, params.end);
    const prevFull = await summaryFor(branchId ?? undefined, prev.start, prev.end);
    comparison = {
      start: prev.start, end: prev.end,
      metrics: {
        salesValue: computeComparison(current.salesValue, prevFull.salesValue),
        revenue: computeComparison(current.revenue, prevFull.revenue),
        expenses: computeComparison(current.expenses, prevFull.expenses),
        net: computeComparison(current.net, prevFull.net),
        uncollectedSalesValue: computeComparison(current.uncollectedSalesValue, prevFull.uncollectedSalesValue),
      },
    };
  }

  let byBranch: FinancialSummaryResult["byBranch"] = null;
  if (params.isAdmin && params.requestedBranchId == null) {
    const allBranches = await storage.getBranches();
    byBranch = await Promise.all(allBranches.map(async (b) => ({
      branchId: b.id, branchName: b.name,
      ...(await summaryFor(b.id, params.start, params.end)),
    })));
  }

  return { current, comparison, byBranch };
}
