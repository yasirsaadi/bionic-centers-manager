// **قيودُ المعاينة ضدّ بنود الخطّة** — طبقةُ الخادم فوق `shared/physio_constraint_gate.ts` (واقعةُ المقترح ١٣ للسجلّ الاصطناعي ٣٢٩٠):
//   • `examConstraintsOfRow` — قيودُ المعاينة الحيّة: خانتُها ونصوصُها الحرّة (التشخيصُ والشكوى والنتائجُ والخطّةُ والملاحظات) وأجوبةُ Bionic AI.
//   • `constraintCards` — نصوصُ البطاقات كاملةً من المكتبة (الوضعيةُ والخطواتُ والتلميحاتُ والأسهلُ والأصعبُ والأداةُ وملاحظةُ الجرعة).
//   • `constraintGateEntries` — مدخلاتُ سجلّ البوّابات المانعة لنسخةٍ كاملة؛ تُستعمل في كتابة Bionic AI وفي كلّ نسخة (`applyEditGates`).
import { sql } from "drizzle-orm";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import type { QaRound } from "@shared/physio_agent";
import type { GateLogEntry } from "@shared/physio_agent_gates";
import {
  CONSTRAINT_UNVERIFIED_CODE, CONSTRAINT_VIOLATION_CODE, constraintVerdict, examConstraints,
  type ConstraintCardTexts, type ConstraintSnapshotView, type ConstraintVerdict, type ExamConstraint,
} from "@shared/physio_constraint_gate";
import type { ExamRow } from "./context";

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);

/** النصوصُ التي يُقرأ منها القيد — نصوصُ المعاينة كلُّها وأجوبةُ Bionic AI عليها. */
export const examConstraintTexts = (exam: Pick<ExamRow, "diagnosis" | "chiefComplaint" | "clinicalFindings" | "notes"> & { plan?: string | null },
  qa: readonly QaRound[] = []): (string | null)[] =>
  [exam.diagnosis, exam.chiefComplaint, exam.clinicalFindings, exam.plan ?? null, exam.notes, ...qa.flatMap((r) => (r.answers ?? []).map((x) => x.answer ?? null))];

/** سليم Q7 (§4.iq) — ومعها القيودُ الافتراضية بعد العملية (`protocolDefaultConstraintsForCode`) يومَ `asOf` (اليوم افتراضاً) ورمزِ البروتوكول إن عُرف. */
export function examConstraintsOfRow(exam: (ExamRow & { plan?: string | null }) | null, qa: readonly QaRound[] = [],
  opts: { protocolCode?: string | null; asOf?: string } = {}): ExamConstraint[] {
  if (!exam || exam.cancelled) return [];
  return examConstraints(readStoredAssessment(exam.assessment), examConstraintTexts(exam, qa), opts);
}

export async function constraintCards(ex: any, ids: readonly number[]): Promise<Map<number, ConstraintCardTexts>> {
  const out = new Map<number, ConstraintCardTexts>();
  const uniq = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
  if (!uniq.length) return out;
  for (const r of rows(await ex.execute(sql`SELECT id, name_ar, name_en, start_position, start_position_en, steps, steps_en, cues, cues_en, easier, easier_en,
      harder, harder_en, equipment, equipment_en, dose_note, dose_note_en, stop_if, stop_if_en, region, movement_tags FROM physio_exercises WHERE id IN (${sql.join(uniq.map((i) => sql`${i}`), sql`, `)})`))) {
    out.set(Number(r.id), {
      nameAr: r.name_ar ?? null, nameEn: r.name_en ?? null, startPosition: r.start_position ?? null, startPositionEn: r.start_position_en ?? null,
      steps: r.steps ?? null, stepsEn: r.steps_en ?? null, cues: r.cues ?? null, cuesEn: r.cues_en ?? null, easier: r.easier ?? null, easierEn: r.easier_en ?? null,
      harder: r.harder ?? null, harderEn: r.harder_en ?? null, equipment: r.equipment ?? null, equipmentEn: r.equipment_en ?? null,
      doseNote: r.dose_note ?? null, doseNoteEn: r.dose_note_en ?? null, stopIf: r.stop_if ?? null, stopIfEn: r.stop_if_en ?? null,
      //  §4.iq — المنطقةُ تقرّر «لم يُتحقَّق» للقيود الجديدة، والوسومُ مخالفةٌ مباشرة (ترحيل ٢٣٤).
      region: r.region ?? null, movementTags: Array.isArray(r.movement_tags) ? r.movement_tags.map(String) : [],
    });
  }
  return out;
}

/** أسئلةُ Bionic AI وأجوبتُها على الخطّة (وظيفتُها) — تدخل نصَّ القيود كما تدخل بوّابةَ النصّ. */
export async function planJobQa(ex: any, plan: Record<string, any>): Promise<QaRound[]> {
  if (!plan?.agent_job_id) return [];
  const r = rows(await ex.execute(sql`SELECT qa FROM physio_agent_jobs WHERE id = ${plan.agent_job_id}`))[0];
  return Array.isArray(r?.qa) ? r.qa : [];
}

/** **مدخلاتُ السجلّ المانعة** — لكلّ بندٍ مخالف أو لم يُتحقَّق منه، بسببه وطريق تصحيحه. `violationsOnly` لجولات الكاتب (المراجعةُ للمعتمِد). */
export function constraintGateEntries(v: ConstraintVerdict, opts: { violationsOnly?: boolean } = {}): GateLogEntry[] {
  return v.findings.filter((f) => !opts.violationsOnly || f.kind === "violation").map((f) => ({
    code: f.kind === "violation" ? CONSTRAINT_VIOLATION_CODE : CONSTRAINT_UNVERIFIED_CODE, kind: "blocking" as const, target: f.target,
    reasonAr: `${f.reasonAr} — التصحيح: ${f.fixAr}`,
  }));
}

export function verdictOf(snapshot: ConstraintSnapshotView, constraints: readonly ExamConstraint[], cards: ReadonlyMap<number, ConstraintCardTexts>): ConstraintVerdict {
  return constraintVerdict(snapshot, constraints, cards);
}
