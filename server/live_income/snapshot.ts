// **أرقامُ «الوارد المباشر اليوم»** — مصدرٌ واحد للوحة (`GET /api/dashboard/live-revenue`) ولإشعار شاشة القفل (§4.hu):
// ما قبضه كلُّ فرعٍ اليوم فعلاً (صفوفُ `payments`) بيوم بغداد كما يحدّه `getDailyCashSummary`، بلا مريض «المحذوفات»، وكلُّ فرعٍ
// له سطرٌ ولو صفراً، بترتيب العرض الواحد (§4.gt)، والمجموعُ جمعُ السطور نفسِها.
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { branches, patientCases, payments } from "@shared/schema";
import { belongsToActivePatientSql } from "../patients/active_patient";
import { sortBranchesForDisplay } from "@shared/branch_order";
import type { LiveIncomeSnapshot } from "@shared/live_income_push";

export async function computeLiveIncome(now: Date = new Date()): Promise<LiveIncomeSnapshot & { asOf: string }> {
  const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  const dayStart = new Date(`${today}T00:00:00+03:00`);
  const dayEnd = new Date(`${today}T23:59:59.999+03:00`);
  const [allBranches, sums] = await Promise.all([
    db.select({ id: branches.id, name: branches.name, temporarilyClosed: branches.temporarilyClosed }).from(branches).then(sortBranchesForDisplay),
    db.select({ branchId: payments.branchId, total: sql<string>`COALESCE(SUM(${payments.amount}), 0)` })
      .from(payments)
      .where(and(belongsToActivePatientSql("payments"), gte(payments.date, dayStart), lte(payments.date, dayEnd)))
      .groupBy(payments.branchId),
  ]);
  const byBranch = new Map<number, number>();
  for (const s of sums) if (s.branchId != null) byBranch.set(s.branchId, Number(s.total) || 0);
  const rows = allBranches.map((b) => ({ id: b.id, name: b.name, today: byBranch.get(b.id) ?? 0 }));
  return { date: today, asOf: now.toISOString(), branches: rows, total: rows.reduce((s, r) => s + r.today, 0) };
}

/**
 * **«الوارد المباشر للعلاج الطبيعي»** (§4.hw — طلبُ المالك لسليم): ما قُبض اليوم **على حالة علاجٍ طبيعي** (`payments.case_id` ⟵ `patient_cases.case_type`)
 * في الفروع المعطاة وحدها، بيوم بغداد نفسِه وبلا مريض «المحذوفات» — قاعدةُ «ربحية الخدمات» (§4.be): المقبوضُ الدفعاتُ الموسومةُ بحالةٍ من القسم،
 * والدفعةُ بلا قسم لا تُنسب تخميناً. والمحسوبُ للمسؤول (`computeLiveIncome`) كما هو.
 */
export async function computeLivePhysioIncome(branchIds: readonly number[], now: Date = new Date()): Promise<LiveIncomeSnapshot & { asOf: string }> {
  const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  if (!branchIds.length) return { date: today, asOf: now.toISOString(), branches: [], total: 0 };
  const dayStart = new Date(`${today}T00:00:00+03:00`);
  const dayEnd = new Date(`${today}T23:59:59.999+03:00`);
  const ids = Array.from(new Set(branchIds));
  const [list, sums] = await Promise.all([
    db.select({ id: branches.id, name: branches.name, temporarilyClosed: branches.temporarilyClosed }).from(branches)
      .where(inArray(branches.id, ids)).then(sortBranchesForDisplay),
    db.select({ branchId: payments.branchId, total: sql<string>`COALESCE(SUM(${payments.amount}), 0)` })
      .from(payments)
      .innerJoin(patientCases, eq(patientCases.id, payments.caseId))
      .where(and(belongsToActivePatientSql("payments"), eq(patientCases.caseType, "physiotherapy"), inArray(payments.branchId, ids),
        gte(payments.date, dayStart), lte(payments.date, dayEnd)))
      .groupBy(payments.branchId),
  ]);
  const byBranch = new Map<number, number>();
  for (const s of sums) if (s.branchId != null) byBranch.set(s.branchId, Number(s.total) || 0);
  const rows = list.map((b) => ({ id: b.id, name: b.name, today: byBranch.get(b.id) ?? 0 }));
  return { date: today, asOf: now.toISOString(), branches: rows, total: rows.reduce((s, r) => s + r.today, 0) };
}
