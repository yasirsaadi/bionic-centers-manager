// §4.iq (مراجعةٌ مستقلّة، البند ٠) — **قيودُ ما بعد العملية يومَ الجلسة**: الاعتمادُ يُعفي مرحلةً من قيدٍ ذي نهاية بتقدير «جلسةٍ في اليوم على الأكثر»،
// والتنفيذُ لا يضمن التقدير (مرحلةٌ يختارها المعالج، أو جلستان في يوم). فما يُعلَّم «نُفّذ» يُفحص بتاريخ الجلسة نفسِها — في الخطّة اليدوية وفي
// أجزاء خطّة Bionic AI — تحت قفل الخطّة، ومخالفتُه ٤٠٩ `postop_restriction_in_force` بالقيد ونهايته.
// §4.iv — وقيودُ المعاينة الصريحة كذلك (لا قيدُ ما بعد العملية وحده)، والرمزُ نفسُه للتوافق مع الواجهة.
import { sql } from "drizzle-orm";
import { POSTOP_RESTRICTION_IN_FORCE, postOpSessionBlock, type ConstraintSnapshotView } from "@shared/physio_constraint_gate";
import { constraintCards, planJobQa } from "../physio_agent/constraints";
import { loadExam, newestV2ExamId } from "../physio_agent/context";
import { assertNoEmergencyRedFlagTx, PlanError } from "./store";

const rowsOf = (r: any): any[] => (r?.rows ?? r ?? []) as any[];

export async function assertPostOpSessionTx(tx: any, planId: number, a: {
  sessionDate: string; phasePosition: number | null; doneExerciseIds: readonly number[]; doneDeviceIds: readonly number[];
}): Promise<void> {
  if (!a.doneExerciseIds.length && !a.doneDeviceIds.length) return;
  const plan = rowsOf(await tx.execute(sql`SELECT id, patient_id, protocol_id, out_of_library, agent_job_id FROM physio_plans WHERE id = ${planId}`))[0];
  if (!plan) return;
  //  §4.iv (مراجعةُ التحقّق) — علامةٌ طارئة «نعم» في المعاينة النافذة يومَ الجلسة: إحالةٌ لا علاج — لا جلسةَ في خطّةٍ قائمة (يدويةٍ أو Bionic AI).
  await assertNoEmergencyRedFlagTx(tx, Number(plan.patient_id), a.sessionDate);
  const code = plan.protocol_id && !plan.out_of_library
    ? rowsOf(await tx.execute(sql`SELECT code FROM physio_protocols WHERE id = ${plan.protocol_id}`))[0]?.code ?? null : null;
  const v2 = await newestV2ExamId(tx, Number(plan.patient_id));
  const live = v2 ? await loadExam(tx, v2) : null;
  const { examConstraintsUnion } = await import("../physio_agent/versions");
  const constraints = await examConstraintsUnion(tx, Number(plan.patient_id), live && !live.cancelled ? live : null, await planJobQa(tx, plan), code, a.sessionDate);
  //  §4.iv — كلُّ قيدٍ صريح نافذ (المعاينةُ والافتراضيّ)، لا الافتراضيُّ وحده: كان يعود هنا بلا فحصٍ إن لم يبقَ قيدٌ افتراضيّ.
  if (!constraints.length) return;

  const exIds = a.phasePosition == null ? [] : a.doneExerciseIds;
  const exRows = exIds.length ? rowsOf(await tx.execute(sql`SELECT ph.position, ph.name_ar AS phase_name, e.exercise_id, x.name_ar, x.name_en, e.dose_note, e.dose_note_en,
      e.note, e.note_en, e.adapted_ar FROM physio_plan_phase_exercises e JOIN physio_plan_phases ph ON ph.id = e.phase_id JOIN physio_exercises x ON x.id = e.exercise_id
     WHERE ph.plan_id = ${planId} AND ph.position = ${a.phasePosition} AND e.exercise_id IN (${sql.join(exIds.map((i) => sql`${i}`), sql`, `)})
     ORDER BY e.position, e.id`)) : [];
  const devRows = a.doneDeviceIds.length ? rowsOf(await tx.execute(sql`SELECT d.code, d.name_ar, l.variant_ar, l.parameters, l.parameters_en, l.note, l.note_en
      FROM physio_plan_devices l JOIN devices d ON d.id = l.device_id
     WHERE l.plan_id = ${planId} AND l.device_id IN (${sql.join(a.doneDeviceIds.map((i) => sql`${i}`), sql`, `)})`)) : [];
  const s: ConstraintSnapshotView = {
    devices: devRows.map((d) => ({ deviceCode: String(d.code), nameAr: d.variant_ar ? `${d.name_ar} — ${d.variant_ar}` : String(d.name_ar),
      parameters: d.parameters ?? null, parametersEn: d.parameters_en ?? null, note: d.note ?? null, noteEn: d.note_en ?? null, reasonAr: null })),
    phases: exRows.length ? [{ position: Number(exRows[0].position), nameAr: `المرحلة ${exRows[0].position}: ${exRows[0].phase_name}`, education: null, educationEn: null,
      notes: null, notesEn: null, sessionFrom: null,
      exercises: exRows.map((r) => ({ exerciseId: Number(r.exercise_id), nameAr: String(r.name_ar), nameEn: String(r.name_en ?? ""), doseNote: r.dose_note ?? null,
        doseNoteEn: r.dose_note_en ?? null, note: r.note ?? null, noteEn: r.note_en ?? null, adaptedAr: r.adapted_ar ?? null, card: null })) }] : [],
    texts: { homeProgramAr: null, homeProgramEn: null },
  };
  const block = postOpSessionBlock(s, constraints, await constraintCards(tx, exRows.map((r) => Number(r.exercise_id))), a.sessionDate);
  if (block) {
    throw new PlanError(409, block.textAr, POSTOP_RESTRICTION_IN_FORCE,
      { items: block.findings.map((f) => ({ target: f.target, itemLabelAr: f.itemLabelAr, constraints: f.constraints,
        sources: Array.from(new Set(constraints.filter((c) => f.constraints.includes(c.key)).map((c) => c.source))) })), sessionDate: a.sessionDate });
  }
}
