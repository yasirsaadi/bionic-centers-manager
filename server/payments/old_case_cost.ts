// **كلفةُ القسم القديم بعد نقل دفعةٍ منه** (§4.kl) — يناديه الكاتبُ الواحد للتصحيح (`applyCorrectionWriteTx`) بعد أن نقل الدفعةَ فعلاً،
// فالأرقامُ ممّا كُتب (والمزامنةُ قد تكون حرّكت الكلفةَ بنفسها) لا تخميناً في الشاشة. والسؤالُ خطأٌ يُسقط المعاملةَ كلَّها: لا نصفَ نقل.
import { sql } from "drizzle-orm";
import { costEntries } from "@shared/schema";
import {
  OLD_CASE_COST_QUESTION, oldCaseCostOptions, oldCaseCostQuestionText, oldCaseCostStamp,
  type OldCaseCostInput, type OldCaseCostQuestion,
} from "@shared/old_case_cost";
import { caseCostCaseLabel } from "@shared/payment_correction_access";
import { formatMoney } from "@shared/digits";
import { CorrectionError } from "./correction_common";
import { applyCaseCostEditTx, caseCostEditBlockTx } from "./case_cost_request";

interface CaseMoney { id: number; caseType: string; cost: number; paid: number; branchId: number }
export type CaseMoneySnapshot = Map<number, CaseMoney>;

export async function caseMoneyTx(tx: any, patientId: number): Promise<CaseMoneySnapshot> {
  const r: any = await tx.execute(sql`
    SELECT c.id, c.case_type, c.cost, COALESCE(c.branch_id, p.branch_id) AS branch_id,
           COALESCE((SELECT SUM(y.amount) FROM payments y WHERE y.case_id = c.id AND y.patient_id = c.patient_id), 0)::bigint AS paid
      FROM patient_cases c JOIN patients p ON p.id = c.patient_id
     WHERE c.patient_id = ${patientId}`);
  return new Map((r.rows ?? []).map((x: any) => [Number(x.id), {
    id: Number(x.id), caseType: String(x.case_type), cost: Number(x.cost) || 0, paid: Number(x.paid) || 0, branchId: Number(x.branch_id),
  }]));
}

/** معتمِدٌ بالتفويض (§4.jy) يعتمد النقلَ وحده: الكلفةُ لم يطلبها أحدٌ ولم يرَها المسؤول. */
export const OLD_CASE_COST_DELEGATED_MESSAGE =
  "تعديلُ كلفة القسم يحتاج اعتمادَ المسؤول — بعد النقل اطلبه من قلم «التكلفة» في بطاقة القسم.";

export async function settleOldCaseCostTx(tx: any, p: {
  patientId: number; oldCaseId: number | null; newCaseId: number | null; moved: number;
  before: CaseMoneySnapshot; input: OldCaseCostInput | undefined;
  actorUserId: number | null; actorName: string | null; delegated?: boolean;
}): Promise<string | null> {
  if (p.input === undefined || p.oldCaseId == null || p.newCaseId === p.oldCaseId || p.moved <= 0) return null;
  const was = p.before.get(p.oldCaseId);
  if (!was) return null;
  const after = await caseMoneyTx(tx, p.patientId);
  const now = after.get(p.oldCaseId);
  if (!now) return null;

  const figures = { costBefore: was.cost, paidBefore: was.paid, costNow: now.cost, paidNow: now.paid };
  if (!oldCaseCostOptions({ ...figures, blocked: false })) return null;

  let blocked: string | null = p.delegated ? OLD_CASE_COST_DELEGATED_MESSAGE : null;
  if (!blocked) {
    try { await caseCostEditBlockTx(tx, p.patientId, now.id, now.caseType); } catch (e) {
      if (!(e instanceof CorrectionError)) throw e;
      blocked = e.message;
    }
  }
  const options = oldCaseCostOptions({ ...figures, blocked: blocked !== null })!;
  const input = p.input;
  const seenNow = oldCaseCostStamp({ caseId: now.id, cost: now.cost, paid: now.paid, remainingBefore: was.cost - was.paid });
  const chosen = input === "ask" || input.seen !== seenNow ? undefined : options.find((o) => o.action === input.action && o.cost === input.cost);
  const label = caseCostCaseLabel(now.caseType);

  if (!chosen) {
    const v: any = await tx.execute(sql`SELECT COUNT(*)::int AS n FROM visits WHERE case_id = ${now.id} AND deleted_at IS NULL`);
    const next = p.newCaseId == null ? undefined : after.get(p.newCaseId);
    const question: OldCaseCostQuestion = {
      caseId: now.id, caseType: now.caseType, newCaseType: next?.caseType ?? null, moved: p.moved,
      cost: now.cost, paid: now.paid, remaining: now.cost - now.paid, remainingBefore: was.cost - was.paid,
      visits: Number(v.rows?.[0]?.n) || 0, blocked, options,
    };
    throw new CorrectionError(`${oldCaseCostQuestionText(question)} لم يُحفظ شيء بعد — اختر ما يُفعل بكلفته.`, 409, OLD_CASE_COST_QUESTION, { question });
  }
  if (chosen.action === "keep") return `أُبقيت كلفةُ قسم ${label} ${formatMoney(now.cost)} باختيار مَن نقل الدفعة`;

  await applyCaseCostEditTx(tx, {
    patientId: p.patientId, caseId: now.id, cost: chosen.cost,
    actor: { userId: p.actorUserId, userName: p.actorName }, notePrefix: "بعد نقل دفعةٍ إلى قسمٍ آخر — ",
  });

  //  **والكلفةُ التي رفعتها المزامنةُ على القسم الجديد بلا أن تُنقصها من غيره تدخل الإجماليّ الآن** (`syncPatientCases` لا تمسّه): كان
  //  الإجماليُّ يحمل كلفةَ القديم وحدها، فتصفيرُها كان يترك مريضاً إجماليُّه صفر وعلى قسمه الجديد كلفة.
  const next = p.newCaseId == null ? undefined : after.get(p.newCaseId);
  if (next) {
    const raised = next.cost - (p.before.get(next.id)?.cost ?? 0);
    let funded = 0;
    for (const c of Array.from(p.before.values())) {
      if (c.id !== next.id) funded += Math.max(0, c.cost - (after.get(c.id)?.cost ?? c.cost));
    }
    const missing = raised - funded;
    if (missing > 0) {
      await tx.execute(sql`UPDATE patients SET total_cost = COALESCE(total_cost, 0) + ${missing} WHERE id = ${p.patientId}`);
      await tx.insert(costEntries).values({
        patientId: p.patientId, branchId: next.branchId, amount: missing, source: "case_cost_edit", caseId: next.id,
        notes: `كلفةُ قسم ${caseCostCaseLabel(next.caseType)} بقدر الدفعة المنقولة إليه`,
      });
    }
  }
  return `كلفةُ قسم ${label}: ${formatMoney(now.cost)} ⟵ ${formatMoney(chosen.cost)}`;
}
