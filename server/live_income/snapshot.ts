// **أرقامُ «الوارد المباشر اليوم»** — مصدرٌ واحد للوحة (`GET /api/dashboard/live-revenue`) ولإشعار شاشة القفل (§4.hu):
// ما قبضه كلُّ فرعٍ اليوم فعلاً (صفوفُ `payments`) بيوم بغداد كما يحدّه `getDailyCashSummary`، بلا مريض «المحذوفات»، وكلُّ فرعٍ
// له سطرٌ ولو صفراً، بترتيب العرض الواحد (§4.gt)، والمجموعُ جمعُ السطور نفسِها.
import { and, gte, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { branches, payments } from "@shared/schema";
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
