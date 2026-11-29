// **الدفعةُ المصحَّحة تعود إلى قسمها** (طلبُ المالك ٢٠٢٦-١١-٢٩، §4.hh): «حين يتم تصحيح مبلغ مدفوع من أي موضع يجب أن يتصلح ببقية
// المواضع كي لا يظهر خلل في الحسابات».
//
// بطاقةُ القسم تجمع دفعاتِه وحدها (`case_id` — `paymentCountsOnCase`)، فدفعةٌ بلا قسم (أو على قسم مريضٍ آخر) يُصحَّح مبلغُها فيتحرّك
// السجلُّ والقيدُ والدفترُ والإجماليّ — **ولا تتحرّك البطاقة**. فكاتبُ التصحيح الواحد (`applyCorrectionWriteTx` — التصحيحُ المباشر والاعتماد)
// ينادي هذا قبل قيدها الجديد، وبابُ «انسبها إلى قسمها» للمسؤول كذلك:
//   ١. الدفعةُ على قسمٍ من أقسام صاحبها ⟵ لا شيء (لا مزامنةَ ولا كتابة).
//   ٢. وإلّا: قسمُ مريضٍ آخر يُفكّ أوّلاً، ثمّ **`syncPatientCases`** — تفتح القسمَ الذي يقوله وسمُها إن لم يكن (الوسمُ إشارةٌ صلبة)،
//      وتنسب الصفوفَ بلا قسم بقاعدتها (§4.bg: «المزامنةُ تضمن أن لكلّ دفعةٍ حالة») — ثمّ `resolveCaseId` بوسمها شبكةَ أمان.
//   ٣. وسطرُ تدقيقٍ بالقديم والجديد. وكلُّه في معاملة المُنادي وتحت أقفاله (٩١٩ ثمّ صفُّ المريض ثمّ صفُّ الدفعة) — فشلٌ يُسقطها كلَّها.
import { sql } from "drizzle-orm";
import { storage } from "../storage";
import { logAudit } from "../accounting/ledger";

export interface RehomeResult { from: number | null; to: number | null; changed: boolean }

const rowsOf = (r: any): any[] => (r?.rows ?? []) as any[];

/** على قسمٍ من أقسام صاحبها؟ */
export async function paymentHomeTx(tx: any, paymentId: number): Promise<{ patientId: number; caseId: number | null; tag: string | null; branchId: number | null; homed: boolean } | null> {
  const [r] = rowsOf(await tx.execute(sql`
    SELECT p.patient_id, p.case_id, p.payment_treatment_type, p.branch_id, c.patient_id AS case_patient_id
      FROM payments p LEFT JOIN patient_cases c ON c.id = p.case_id
     WHERE p.id = ${paymentId}`));
  if (!r) return null;
  const caseId = r.case_id == null ? null : Number(r.case_id);
  return {
    patientId: Number(r.patient_id), caseId, tag: r.payment_treatment_type ?? null,
    branchId: r.branch_id == null ? null : Number(r.branch_id),
    homed: caseId != null && r.case_patient_id != null && Number(r.case_patient_id) === Number(r.patient_id),
  };
}

export async function rehomePaymentCaseTx(tx: any, paymentId: number, ctx: {
  actorUserId: number | null; actorName: string | null; why: string;
}): Promise<RehomeResult> {
  const h = await paymentHomeTx(tx, paymentId);
  if (!h) return { from: null, to: null, changed: false };
  if (h.homed) return { from: h.caseId, to: h.caseId, changed: false };

  if (h.caseId != null) await tx.execute(sql`UPDATE payments SET case_id = NULL WHERE id = ${paymentId}`);
  await storage.syncPatientCases(h.patientId, tx);
  let after = await paymentHomeTx(tx, paymentId);
  if (after && after.caseId == null) {
    const id = await storage.resolveCaseId(h.patientId, { tag: h.tag }, tx);
    if (id) {
      await tx.execute(sql`UPDATE payments SET case_id = ${id} WHERE id = ${paymentId}`);
      after = await paymentHomeTx(tx, paymentId);
    }
  }
  const to = after?.caseId ?? null;
  const changed = to !== h.caseId;
  if (changed) {
    await logAudit({
      entityType: "payment", entityId: paymentId, action: "update",
      userId: ctx.actorUserId, userName: ctx.actorName, branchId: h.branchId,
      oldValues: { caseId: h.caseId }, newValues: { caseId: to },
      notes: h.caseId == null
        ? `نُسبت الدفعة (كانت بلا قسم) إلى القسم #${to ?? "—"} — ${ctx.why}`
        : `نُقلت الدفعة من قسم مريضٍ آخر (#${h.caseId}) إلى القسم #${to ?? "—"} — ${ctx.why}`,
      tx,
    });
  }
  return { from: h.caseId, to, changed };
}
