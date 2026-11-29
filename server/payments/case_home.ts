// **الدفعةُ المصحَّحة تعود إلى قسمها** (طلبُ المالك ٢٠٢٦-١١-٢٩، §4.hh): «حين يتم تصحيح مبلغ مدفوع من أي موضع يجب أن يتصلح ببقية
// المواضع كي لا يظهر خلل في الحسابات».
//
// بطاقةُ القسم تجمع دفعاتِه وحدها (`case_id` — `paymentCountsOnCase`)، فدفعةٌ بلا قسم (أو على قسم مريضٍ آخر) يُصحَّح مبلغُها فيتحرّك
// السجلُّ والقيدُ والدفترُ والإجماليّ — **ولا تتحرّك البطاقة**. فكاتبُ التصحيح الواحد (`applyCorrectionWriteTx` — التصحيحُ المباشر والاعتماد)
// ينادي هذا قبل قيدها الجديد، وبابُ «انسبها إلى قسمها» للمسؤول كذلك:
//   ١. الدفعةُ على قسمٍ من أقسام صاحبها ⟵ لا شيء (لا كتابة).
//   ٢. وإلّا: **قسمُها من أقسام صاحبها القائمة بوسمها** (`homeCaseIdForPayment` — قاعدةُ التبنّي نفسُها): الوسمُ يقول نوعاً ⟵ قسمُ نوعه إن
//      كان، والفارغُ ⟵ القسمُ الوحيد. **ولا شيءَ غيرَ صفّ هذه الدفعة يُكتب**: لا مزامنةَ أقسام (`syncPatientCases`) — كانت تفتح قسماً من
//      الوسم وترفع كلفةَ قسم الجهاز إلى مدفوعه وتسحب الفرقَ من قسم العلاج الطبيعيّ بلا قيدِ كلفةٍ ولا تدقيق (فتسقط جلساتُه المشتقّة من الكلفة)،
//      وتنسب دفعاتٍ أخرى بلا قسم بلا تدقيقٍ ولا إعادةِ قيد (تحقّقُ الفرع ٢٠٢٦-١١-٢٩) — ولا قسمٌ يُفتح ولا كلفةٌ تتحرّك.
//   ٣. لا قسمَ بوسمها ⟵ قسمُ مريضٍ آخر يُفكّ (ربطٌ خاطئٌ يعدّه مالُ ذاك القسم) وتبقى «بلا قسم» ظاهرةً بتحذيرها حتى يُفتح قسمُها فيتبنّاها.
//   ٤. وسطرُ تدقيقٍ بالقديم والجديد. وكلُّه في معاملة المُنادي وتحت أقفاله (صفُّ المريض ثمّ صفُّ الدفعة) — فشلٌ يُسقطها كلَّها.
import { sql } from "drizzle-orm";
import { homeCaseIdForPayment, noHomeCaseReason } from "@shared/payment_case";
import { logAudit } from "../accounting/ledger";

export interface RehomeResult {
  from: number | null; to: number | null; changed: boolean;
  /** لا قسمَ لها بوسمها — لماذا (نصٌّ عربيّ يردّه «انسبها إلى قسمها»). */
  reason: string | null;
}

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
  if (!h) return { from: null, to: null, changed: false, reason: null };
  if (h.homed) return { from: h.caseId, to: h.caseId, changed: false, reason: null };

  const cases = rowsOf(await tx.execute(sql`SELECT id, case_type FROM patient_cases WHERE patient_id = ${h.patientId} ORDER BY id`))
    .map((c) => ({ id: Number(c.id), caseType: String(c.case_type) }));
  const to = homeCaseIdForPayment(cases, h.tag);
  const reason = to == null ? noHomeCaseReason(cases, h.tag) : null;
  if (to !== h.caseId) await tx.execute(sql`UPDATE payments SET case_id = ${to} WHERE id = ${paymentId}`);
  const changed = to !== h.caseId;
  if (changed) {
    await logAudit({
      entityType: "payment", entityId: paymentId, action: "update",
      userId: ctx.actorUserId, userName: ctx.actorName, branchId: h.branchId,
      oldValues: { caseId: h.caseId }, newValues: { caseId: to },
      notes: h.caseId == null
        ? `نُسبت الدفعة (كانت بلا قسم) إلى القسم #${to} — ${ctx.why}`
        : to == null
          ? `فُكّت الدفعة من قسم مريضٍ آخر (#${h.caseId}) وبقيت بلا قسم — لا قسمَ لصاحبها بوسمها — ${ctx.why}`
          : `نُقلت الدفعة من قسم مريضٍ آخر (#${h.caseId}) إلى القسم #${to} — ${ctx.why}`,
      tx,
    });
  }
  return { from: h.caseId, to, changed, reason };
}
