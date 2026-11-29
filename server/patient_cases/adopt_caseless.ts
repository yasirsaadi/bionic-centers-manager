// **القسمُ الذي يُفتح يتبنّى ما سُجّل بلا قسم** (طلبُ المالك ٢٠٢٦-١١-٢٩، §4.hh).
//
// دفعةٌ تُسجَّل لمريضٍ لا قسمَ له بعد (`resolveCaseId` ⟵ `null`) تبقى `case_id = NULL` — فلا تعدّها بطاقةُ أيّ قسم ولو فُتح قسمُها
// غداً، ولا يتحرّك بتصحيحها «المدفوع/المتبقّي». فحين يُفتح قسمٌ (`ensureCaseTx` — البابُ الواحد لكلّ قسمٍ جديد) يتبنّى صفوفَ المريض
// بلا قسم **التي تقول قاعدةُ الإسناد نفسُها إنها له** (`resolveCaseIdFrom` · `caseAdoptsPayment` · `caseAdoptsVisit` في
// `shared/payment_case.ts`) — **ولا تخمينَ عبر الأنواع**: دفعةٌ وسمُها «أطراف صناعية» لا يتبنّاها قسمُ علاجٍ طبيعيّ، والفارغةُ لا يتبنّاها
// إلّا القسمُ الوحيد. وكلُّ دفعةٍ تُتبنّى بسطر تدقيق، والزياراتُ بسطرٍ على القسم.
//
// **لا كلفةَ تتحرّك** هنا: النسبةُ وحدها. **والقيدُ يتبع القسم** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩): حسابُ إيراد الدفعة يُقرأ من قسمها حين لا يقول
// وسمُها حساباً (بلا وسم، «روبوت»، …)، فدفعةٌ قُيّدت على 4900 وهي بلا قسم يُعاد قيدُها بحساب قسمها (`followPaymentJournalToCaseTx` — عكسٌ
// وقيدٌ جديد تحت نقطة حفظ؛ والفترةُ المغلقة تُبقي القديمَ ويقولها سطرُ التدقيق، ولا تمنع فتحَ القسم). ولا `FOR UPDATE` على القراءة —
// الكتابةُ تعيد الشرطَ (`case_id IS NULL`) فصفٌّ نسبه بابٌ آخر في اللحظة نفسِها لا يُكتب فوقه.
import { sql } from "drizzle-orm";
import { caseAdoptsPayment, caseAdoptsVisit } from "@shared/payment_case";
import { followPaymentJournalToCaseTx, type PaymentJournalFollowResult } from "../accounting/auto_journal";

/** ما فعله التبنّي بقيد الدفعة — يُلحق بسطر تدقيقها. */
export function journalFollowNote(j: PaymentJournalFollowResult): string {
  switch (j.status) {
    case "rebuilt": return ` — وأُعيد قيدُها بحساب إيراد قسمها (${j.from} ⟵ ${j.to})`;
    case "closed_period": return ` — وقيدُها بقي على ${j.from} لا ${j.to}: الفترةُ المحاسبيةُ لتاريخ ${j.entryDate} مغلقة`;
    case "skipped": return " — وقيدُها لم يُنقل إلى حساب قسمها (تعذّر القيدُ الجديد فبقي القديم)";
    default: return "";
  }
}

//  معاملةُ drizzle (القيدُ يكتب بمنشئها) — كلُّ مُنادٍ لـ`ensureCaseTx` يمرّر معاملته.
type Executor = { execute: (q: any) => Promise<any> };
const rowsOf = (r: any): any[] => (r?.rows ?? []) as any[];

export async function adoptCaselessRowsTx(
  tx: Executor,
  p: { patientId: number; caseId: number; caseType: string },
): Promise<{ paymentIds: number[]; visitIds: number[] }> {
  const pays = rowsOf(await tx.execute(sql`
    SELECT id, payment_treatment_type AS tag, branch_id FROM payments
     WHERE patient_id = ${p.patientId} AND case_id IS NULL ORDER BY id`));
  const vis = rowsOf(await tx.execute(sql`
    SELECT v.id, v.notes, v.treatment_type, ec.case_type AS service_type
      FROM visits v
      LEFT JOIN patient_device_episodes e ON e.id = v.device_episode_id
      LEFT JOIN patient_cases ec ON ec.id = e.case_id
     WHERE v.patient_id = ${p.patientId} AND v.case_id IS NULL AND v.deleted_at IS NULL ORDER BY v.id`));
  if (pays.length === 0 && vis.length === 0) return { paymentIds: [], visitIds: [] };

  const cases = rowsOf(await tx.execute(sql`SELECT id, case_type FROM patient_cases WHERE patient_id = ${p.patientId}`))
    .map((c) => ({ id: Number(c.id), caseType: String(c.case_type) }));
  const newCase = { id: p.caseId, caseType: p.caseType };

  const payIds = pays.filter((x) => caseAdoptsPayment(cases, newCase, x.tag)).map((x) => Number(x.id));
  const visIds = vis.filter((x) => caseAdoptsVisit(cases, newCase, {
    deviceServiceType: x.service_type ?? null, notes: x.notes ?? null, treatmentType: x.treatment_type ?? null,
  })).map((x) => Number(x.id));

  const adoptedPays = payIds.length === 0 ? [] : rowsOf(await tx.execute(sql`
    UPDATE payments SET case_id = ${p.caseId}
     WHERE id IN (${sql.join(payIds.map((id) => sql`${id}`), sql`, `)}) AND case_id IS NULL
     RETURNING id, branch_id, amount`));
  for (const r of adoptedPays) {
    const j = await followPaymentJournalToCaseTx(tx, Number(r.id), null, "نسبةُ الدفعة إلى قسمها عند فتحه");
    await tx.execute(sql`
      INSERT INTO audit_log (entity_type, entity_id, action, branch_id, old_values, new_values, notes)
      VALUES ('payment', ${Number(r.id)}, 'update', ${r.branch_id == null ? null : Number(r.branch_id)},
              ${JSON.stringify({ caseId: null })}, ${JSON.stringify({ caseId: p.caseId })},
              ${`نُسبت الدفعة (بلا قسم) إلى القسم #${p.caseId} عند فتحه — بوسمها، بلا تغييرٍ في مبلغها${journalFollowNote(j)}`})`);
  }
  const adoptedVis = visIds.length === 0 ? [] : rowsOf(await tx.execute(sql`
    UPDATE visits SET case_id = ${p.caseId}
     WHERE id IN (${sql.join(visIds.map((id) => sql`${id}`), sql`, `)}) AND case_id IS NULL
     RETURNING id`));
  if (adoptedVis.length > 0) {
    await tx.execute(sql`
      INSERT INTO audit_log (entity_type, entity_id, action, new_values, notes)
      VALUES ('patient_case', ${p.caseId}, 'update', ${JSON.stringify({ adoptedVisitIds: adoptedVis.map((r) => Number(r.id)) })},
              ${`نُسبت ${adoptedVis.length} زيارة بلا قسم إلى القسم عند فتحه`})`);
  }
  return { paymentIds: adoptedPays.map((r) => Number(r.id)), visitIds: adoptedVis.map((r) => Number(r.id)) };
}
