// **أرقامُ «الوارد المباشر اليوم»** — مصدرٌ واحد للوحة (`GET /api/dashboard/live-revenue`) ولإشعار شاشة القفل (§4.hu):
// ما قبضه كلُّ فرعٍ اليوم فعلاً (صفوفُ `payments`) بيوم بغداد كما يحدّه `getDailyCashSummary`، بلا مريض «المحذوفات»، وكلُّ فرعٍ
// له سطرٌ ولو صفراً، بترتيب العرض الواحد (§4.gt)، والمجموعُ جمعُ السطور نفسِها.
// **والواردُ ما دخل وحده** (طلبُ المالك ٢٠٢٦-١٢-٢٢): الاسترجاعُ (صفٌّ سالب) لا يُخصم منه — يُعزل في `refunded` موجباً. والصافي في دفتر القاصة والتقارير.
//
// **وتفصيلُ الفرع** (§4.ic — `computeLiveIncomeDetail`): سطورُ الصفوف نفسِها بشرطٍ واحد (`liveIncomeWhere`) مع المجموع — فمجموعُ السطور رقمُ الفرع بالدينار.
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { branches, patientCases, patients, payments } from "@shared/schema";
import { belongsToActivePatientSql } from "../patients/active_patient";
import { sortBranchesForDisplay } from "@shared/branch_order";
import type { LiveIncomeSnapshot } from "@shared/live_income_push";
import { baghdadClock } from "@shared/live_income_push";
import { partialPayment, type LiveIncomeDetail, type PartialCaseFacts } from "@shared/live_income_detail";

function baghdadDay(now: Date) {
  const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  return { today, dayStart: new Date(`${today}T00:00:00+03:00`), dayEnd: new Date(`${today}T23:59:59.999+03:00`) };
}

/**
 * **شرطُ «الوارد المباشر» الواحد** — للمجموع وللتفصيل معاً (والاستعلامان يربطان `patient_cases` بـ`LEFT JOIN` على `payments.case_id`):
 * يومُ بغداد، وبلا «المحذوفات»، و`physio` ⟵ حالةُ علاجٍ طبيعي وحدها (§4.hw)، و`branchIds` ⟵ هذه الفروع وحدها.
 */
function liveIncomeWhere(o: { dayStart: Date; dayEnd: Date; physio: boolean; branchIds: readonly number[] | null }): SQL {
  const conds: SQL[] = [belongsToActivePatientSql("payments"), gte(payments.date, o.dayStart), lte(payments.date, o.dayEnd)];
  if (o.physio) conds.push(eq(patientCases.caseType, "physiotherapy"));
  if (o.branchIds) conds.push(inArray(payments.branchId, o.branchIds as number[]));
  return and(...conds)!;
}

async function sumsByBranch(where: SQL) {
  const sums = await db.select({
    branchId: payments.branchId,
    income: sql<string>`COALESCE(SUM(${payments.amount}) FILTER (WHERE ${payments.amount} > 0), 0)`,
    refunded: sql<string>`COALESCE(-SUM(${payments.amount}) FILTER (WHERE ${payments.amount} < 0), 0)`,
  })
    .from(payments)
    .leftJoin(patientCases, eq(patientCases.id, payments.caseId))
    .where(where)
    .groupBy(payments.branchId);
  const byBranch = new Map<number, { today: number; refunded: number }>();
  for (const s of sums) if (s.branchId != null) byBranch.set(s.branchId, { today: Number(s.income) || 0, refunded: Number(s.refunded) || 0 });
  return byBranch;
}

function toSnapshot(date: string, now: Date, list: { id: number; name: string }[], byBranch: Awaited<ReturnType<typeof sumsByBranch>>): LiveIncomeSnapshot & { asOf: string } {
  const rows = list.map((b) => ({ id: b.id, name: b.name, ...(byBranch.get(b.id) ?? { today: 0, refunded: 0 }) }));
  return {
    date, asOf: now.toISOString(), branches: rows,
    total: rows.reduce((s, r) => s + r.today, 0), refundedTotal: rows.reduce((s, r) => s + r.refunded, 0),
  };
}

export async function computeLiveIncome(now: Date = new Date()): Promise<LiveIncomeSnapshot & { asOf: string }> {
  const { today, dayStart, dayEnd } = baghdadDay(now);
  const [allBranches, byBranch] = await Promise.all([
    db.select({ id: branches.id, name: branches.name, temporarilyClosed: branches.temporarilyClosed }).from(branches).then(sortBranchesForDisplay),
    sumsByBranch(liveIncomeWhere({ dayStart, dayEnd, physio: false, branchIds: null })),
  ]);
  return toSnapshot(today, now, allBranches, byBranch);
}

/**
 * **«الوارد المباشر للعلاج الطبيعي»** (§4.hw — طلبُ المالك لسليم): ما قُبض اليوم **على حالة علاجٍ طبيعي** (`payments.case_id` ⟵ `patient_cases.case_type`)
 * في الفروع المعطاة وحدها، بيوم بغداد نفسِه وبلا مريض «المحذوفات» — قاعدةُ «ربحية الخدمات» (§4.be): المقبوضُ الدفعاتُ الموسومةُ بحالةٍ من القسم،
 * والدفعةُ بلا قسم لا تُنسب تخميناً. والمحسوبُ للمسؤول (`computeLiveIncome`) كما هو.
 */
export async function computeLivePhysioIncome(branchIds: readonly number[], now: Date = new Date()): Promise<LiveIncomeSnapshot & { asOf: string }> {
  const { today, dayStart, dayEnd } = baghdadDay(now);
  if (!branchIds.length) return { date: today, asOf: now.toISOString(), branches: [], total: 0, refundedTotal: 0 };
  const ids = Array.from(new Set(branchIds));
  const [list, byBranch] = await Promise.all([
    db.select({ id: branches.id, name: branches.name, temporarilyClosed: branches.temporarilyClosed }).from(branches)
      .where(inArray(branches.id, ids)).then(sortBranchesForDisplay),
    sumsByBranch(liveIncomeWhere({ dayStart, dayEnd, physio: true, branchIds: ids })),
  ]);
  return toSnapshot(today, now, list, byBranch);
}

/** حالُ أقسام الدفعات الآن (`partialPayment`): الكلفةُ وما دُفع عليها في كلّ الفروع والأيّام، وأفيها استرجاع، وما دفعه المريضُ بلا قسم. */
async function partialFacts(caseIds: number[]): Promise<Map<number, PartialCaseFacts>> {
  if (!caseIds.length) return new Map();
  const cases = await db.select({ id: patientCases.id, patientId: patientCases.patientId, cost: patientCases.cost, status: patientCases.status })
    .from(patientCases).where(inArray(patientCases.id, caseIds));
  const sums = await db.select({
    patientId: payments.patientId, caseId: payments.caseId,
    paid: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
    hasRefund: sql<boolean>`COALESCE(BOOL_OR(${payments.amount} < 0), false)`,
  }).from(payments).where(inArray(payments.patientId, Array.from(new Set(cases.map((c) => c.patientId)))))
    .groupBy(payments.patientId, payments.caseId);
  return new Map(cases.map((c) => {
    const own = sums.filter((s) => s.caseId === c.id);
    const loose = sums.find((s) => s.patientId === c.patientId && s.caseId === null);
    return [c.id, {
      cost: Number(c.cost) || 0, paid: own.reduce((t, s) => t + (Number(s.paid) || 0), 0), hasRefund: own.some((s) => s.hasRefund === true),
      unattributedPaid: Number(loose?.paid) || 0, closed: c.status === "closed",
    }];
  }));
}

/**
 * **تفصيلُ فرعٍ واحد** (§4.ic): كلُّ صفٍّ يدخل رقمَ الفرع — ساعتُه ببغداد، ومبلغُه (والاسترجاعُ سالب)، وقسمُه ونوعُ علاجه، ومريضُه، ومَن سجّله
 * (`payments.created_by` — ترحيل ٢٢٥ — ثمّ أوّلُ سطر تدقيق `payment`/`create` ثمّ كاتبُ الزيارة التي أنشأته، وإلّا `null` ⟵ «غير معروف»). الأحدثُ أوّلاً.
 * `physio` ⟵ مالُ العلاج الطبيعيّ وحده كلوحته. والصفُّ بمبلغ صفر (الجلساتُ المُهداة) لا يُعرض. والمُنادي يحرس النطاق (أيُّ فرعٍ يحقّ للسائل).
 */
export async function computeLiveIncomeDetail(branchId: number, opts: { physio: boolean }, now: Date = new Date()): Promise<LiveIncomeDetail | null> {
  const { today, dayStart, dayEnd } = baghdadDay(now);
  const [b] = await db.select({ id: branches.id, name: branches.name }).from(branches).where(eq(branches.id, branchId));
  if (!b) return null;
  const staff = sql<string | null>`COALESCE(
    (SELECT su.display_name FROM system_users su WHERE su.id = ${payments.createdBy}),
    (SELECT COALESCE(su.display_name, a.user_name) FROM audit_log a LEFT JOIN system_users su ON su.id = a.user_id
      WHERE a.entity_type = 'payment' AND a.action = 'create' AND a.entity_id = ${payments.id} ORDER BY a.id LIMIT 1),
    (SELECT su.display_name FROM visits v JOIN system_users su ON su.id = v.created_by WHERE v.id = ${payments.visitId}))`;
  const list = await db.select({
    id: payments.id, date: payments.date, amount: payments.amount, patientId: payments.patientId,
    patientName: patients.name, patientCode: patients.patientCode, caseType: patientCases.caseType, caseId: patientCases.id,
    treatmentType: payments.paymentTreatmentType, sessionCount: payments.sessionCount, isFree: payments.isFreeSessions, staff,
  })
    .from(payments)
    .leftJoin(patientCases, eq(patientCases.id, payments.caseId))
    .innerJoin(patients, eq(patients.id, payments.patientId))
    .where(liveIncomeWhere({ dayStart, dayEnd, physio: opts.physio, branchIds: [branchId] }))
    .orderBy(desc(payments.date), desc(payments.id));
  // **الصفُّ الصفريّ لا يُعرض** (طلبُ المالك ٢٠٢٦-١٢-١٣ «لا تعرض الجلسات الصفرية بكل حالاتها»): جلساتُ الباكيت المُهداة وأيُّ صفٍّ بلا مبلغ
  // ليست وارداً — والمجموعُ لا يتغيّر بحذفها. والاسترجاعُ (سالب) يبقى صفّاً، ومجموعُه في `refunded` لا في `total`.
  const shown = list.filter((r) => (Number(r.amount) || 0) !== 0);
  const facts = await partialFacts(Array.from(new Set(shown.flatMap((r) => (r.caseId != null && Number(r.amount) > 0 ? [r.caseId] : [])))));
  const rows = shown.map((r) => {
    const at = r.date ? new Date(r.date) : null;
    return {
      partial: partialPayment({ ...r, amount: Number(r.amount) || 0 }, r.caseId != null ? facts.get(r.caseId) : null),
      id: r.id, at: at ? at.toISOString() : "", time: at ? baghdadClock(at) ?? "" : "", amount: Number(r.amount) || 0,
      patientId: r.patientId, patientName: r.patientName, patientCode: r.patientCode ?? null, caseType: r.caseType ?? null,
      treatmentType: r.treatmentType ?? null, sessionCount: r.sessionCount ?? null, isFree: r.isFree === true,
      staff: r.staff ? String(r.staff) : null,
    };
  });
  const refunded = rows.reduce((s, r) => s + (r.amount < 0 ? -r.amount : 0), 0);
  return { date: today, branch: { id: b.id, name: b.name }, rows, total: rows.reduce((s, r) => s + (r.amount > 0 ? r.amount : 0), 0), refunded };
}
