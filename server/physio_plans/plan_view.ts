// **الخطّةُ للطبيب وللمعالج** (§4.hy) — طبقةُ الخادم فوق `shared/physio_plan_view.ts`: من لقطةٍ (مسوّدة Bionic AI قبل التوقيع، أو الخطّةُ المنتظرة،
// أو النسخةُ المعتمَدة) ومن معاينتها — الخطّةُ مرتّبةً، وخلاصةُ الطبيب بخمس نقاط، وتنبيهاتُ الجرعة، وبنودُ القيود. قراءةٌ وحدها.
import { liveProtocolAlerts } from "@shared/physio_agent_gates";
import { sql } from "drizzle-orm";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import {
  V2_CORE_FIELDS, V2_RED_FLAGS, V2_SURGERY_TYPES, conditionOf, examMustAskBeforePlan, examUnknownSet, examV2Acuity, examV2MissingLabel, isExamV2, moduleFieldsOf, moduleOf,
  redFlagsOf, type V2Field,
} from "@shared/physio_exam_v2";
import { constraintVerdict } from "@shared/physio_constraint_gate";
import { protocolDefaultConstraintsForCode } from "@shared/physio_postop_defaults";
import { baghdadTodayYmd } from "@shared/visit_date";
import { buildExecSheet, buildPlanView, doctorSummary, doseChecks, shortPlan, shortWhole, therapistBrief, type ShortPlan, type TherapistBrief, type ExecSheet, type PlanView, type SummaryPoint, type DoseCheck } from "@shared/physio_plan_view";
import { EXERCISE_IMAGE_FILES, exerciseImageUrl } from "@shared/physio_exercise_media";
import { snapshotWithoutStaleVisits } from "@shared/physio_stale_visits";
import type { PlanSnapshot } from "@shared/physio_plan_versions";
import type { QaRound } from "@shared/physio_agent";
import { constraintCards, examConstraintsOfRow } from "../physio_agent/constraints";
import type { ExamRow } from "../physio_agent/context";

const rows = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);

/** قيمةُ خانةٍ بالعربية (الخيارُ باسمه، والرقمُ بوحدته). */
function valueAr(f: V2Field, v: unknown): string | null {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
  const opt = (x: unknown) => f.options?.find((o) => o.code === x)?.ar ?? String(x);
  if (Array.isArray(v)) return v.filter((x) => x !== "none").map(opt).join("، ") || null;
  if (typeof v === "number") return `${v}${f.unit ? ` ${f.unit}` : ""}`;
  return opt(v);
}
const MEASURED_CORE = ["painNow", "painWorstWeek", "irritability", "fac", "walkingAid"];

export interface PlanViewPayload {
  view: PlanView; summary: SummaryPoint[] | null; doseChecks: DoseCheck[] | null;
  /** §4.iw — **تنبيهاتٌ قصيرة أوّلَ الخطّة** بدل أسئلة Bionic AI — للجميع وللطباعة. */ alerts: string[];
  /** **ملخّصُ المعالج المبتدئ** (ملاحظةُ سليم ٢٠٢٦-١٢-٠٣) — للجميع، من الخطّة نفسِها. */ brief: TherapistBrief;
  /** §4.iw الجزء ٢ — **الخطّةُ المختصرة** (قرارُ المالك ٢٠٢٦-١٢-٠٥): ما يُعرض ويُطبع افتراضاً، والتفصيلُ خلف «التفاصيل». */ short: ShortPlan;
  /** §4.ia — **ورقةُ التنفيذ المختصرة** (الأقسامُ الأربعة) من الجدول الفعليّ — والطباعةُ تعرضها وحدها. */ exec: ExecSheet;
  findings: { target: string; kind: string; itemLabelAr: string }[];
  patient: { id: number; name: string | null; code: string | null }; branchName: string | null;
  exam: { diagnosis: string | null; chiefComplaint: string | null; signedAt: string | null; doctorName: string | null } | null;
}

export async function planViewPayload(ex: any, a: {
  snapshot: PlanSnapshot; draft: boolean; version: number | null; versionAt: string | null; versionBy: string | null;
  exam: ExamRow | null; qa: readonly QaRound[]; patientId: number; branchId: number | null; startDay: string;
  /** للطبيب والمعتمِد وحدهما — لا تقاريرَ ولا استنتاجاتٍ في ورقة المعالج. */ forDoctor: boolean;
  assumptions?: readonly string[]; questionsPending?: number;
}): Promise<PlanViewPayload> {
  //  §4.iv — خطّةٌ أقصرُ من بروتوكولها لا تُعرض ولا تُطبع بزيارةٍ بعد آخرها («وفي الجلسة ٢٤: تمديد…» في خطّةٍ من ١٦) — ولو اعتُمدت قبل الإصلاح.
  const protoTotal = a.snapshot.protocolId ? Number(rows(await ex.execute(sql`SELECT total_sessions FROM physio_protocols WHERE id = ${a.snapshot.protocolId}`))[0]?.total_sessions ?? NaN) : NaN;
  const s = snapshotWithoutStaleVisits(a.snapshot, Number.isFinite(protoTotal) ? protoTotal : null);
  const ids = s.phases.flatMap((p) => p.exercises.map((x) => x.exerciseId));
  const cards = await constraintCards(ex, ids) as Map<number, any>;
  const uniq = Array.from(new Set(ids.filter((n) => n > 0)));
  if (uniq.length) for (const r of rows(await ex.execute(sql`SELECT id, home_suitable FROM physio_exercises WHERE id IN (${sql.join(uniq.map((i) => sql`${i}`), sql`, `)})`))) {
    const c = cards.get(Number(r.id)); if (c) c.homeSuitable = r.home_suitable !== false;
  }
  //  سليم Q7 (§4.iq) — ومعها القيودُ الافتراضية بعد العملية برمز البروتوكول، والمراحلُ من يوم بدء الخطّة (بجلسةٍ في اليوم على الأكثر).
  const protocolRow = s.protocolId ? rows(await ex.execute(sql`SELECT title_ar, code, status FROM physio_protocols WHERE id = ${s.protocolId}`))[0] ?? null : null;
  const constraints = examConstraintsOfRow(a.exam, a.qa, { protocolCode: protocolRow?.code ?? null });
  const verdict = constraintVerdict(s, constraints, cards, { startDay: a.startDay });
  const postOpCautions = a.exam && !a.exam.cancelled
    ? protocolDefaultConstraintsForCode(protocolRow?.code ?? null, readStoredAssessment(a.exam.assessment), { asOf: baghdadTodayYmd() }).cautions.map((c) => c.ar) : [];
  const assessment = a.exam ? readStoredAssessment(a.exam.assessment) : null;
  const v2 = isExamV2(assessment) ? assessment as any : null;
  const group = v2?.core?.group ?? null;
  //  الإحالةُ العاجلة على الورقة: علاماتُ الخطر الطارئة وفي اليوم نفسه لمجموعة المريض (والعامّةُ لكلّ مريض) — نصُّ السؤال مختصراً.
  const urgentReferral = V2_RED_FLAGS.filter((r) => (r.urgency === "emergency" || r.urgency === "same_day") && (!r.groups || (group && r.groups.includes(group))))
    .map((r) => `${r.questionAr.replace(/؟$/, "").slice(0, 110)} ⟵ ${r.actionAr.split(/[،,.]/)[0]}`);
  const protocolTitle = protocolRow?.title_ar ?? null;
  const view = buildPlanView({ snapshot: s, draft: a.draft, version: a.version, versionAt: a.versionAt, versionBy: a.versionBy, protocolTitle, cards, constraints,
    startDay: a.startDay, urgentReferral, cautions: postOpCautions });
  const pt = rows(await ex.execute(sql`SELECT p.name, p.patient_code, b.name AS branch FROM patients p LEFT JOIN branches b ON b.id = ${a.branchId} WHERE p.id = ${a.patientId}`))[0];
  let summary: SummaryPoint[] | null = null, checks: DoseCheck[] | null = null;
  //  §4.ia — سطرُ التشخيص المختصر للورقة: الحالةُ والجهةُ والمرحلةُ أو العمليةُ كما وثّقها الطبيب، ثمّ نصُّه الحرّ إن قصر.
  const diagnosisLine = (() => {
    const core = v2?.core ?? {}, mod = v2?.module ?? {};
    const condAr = conditionOf(group, mod.condition)?.ar ?? moduleOf(group)?.ar ?? null;
    const sideF = V2_CORE_FIELDS.find((f) => f.key === "side");
    const side = sideF && core.side ? valueAr(sideF, core.side) : null;
    const acuity = examV2Acuity(core, a.startDay);
    const surg = core.surgery === "yes" ? (V2_SURGERY_TYPES.find((o) => o.code === core.surgeryType)?.ar ?? "عملية") : null;
    const parts = [condAr, side ? `الجهة: ${side}` : null, surg ? `بعد ${surg}` : acuity?.ar ?? null].filter(Boolean);
    return parts.length ? parts.join(" — ") : shortWhole(a.exam?.diagnosis) ?? shortWhole(a.exam?.chiefComplaint);
  })();
  const exec = buildExecSheet({ snapshot: s, cards, diagnosisLine, findings: verdict.findings, draft: a.draft,
    extraBlockers: a.questionsPending ? [`${a.questionsPending} سؤالٌ من Bionic AI ينتظر الجواب`] : [],
    imageUrl: (key) => { const url = EXERCISE_IMAGE_FILES[key] ? exerciseImageUrl(key) : null; return url ? { key, url, credit: EXERCISE_IMAGE_FILES[key]?.credit ?? null } : null; } });
  if (a.forDoctor) {
    const core = v2?.core ?? {}, mod = v2?.module ?? {};
    const measured: { labelAr: string; value: string }[] = [];
    for (const k of MEASURED_CORE) { const f = V2_CORE_FIELDS.find((x) => x.key === k); const v = f ? valueAr(f, core[k]) : null; if (f && v) measured.push({ labelAr: f.ar, value: v }); }
    for (const f of moduleFieldsOf(group)) { if (measured.length >= 6) break; const v = valueAr(f, mod[f.key]); if (v && f.key !== "condition") measured.push({ labelAr: f.ar, value: v }); }
    //  أسماءُ الخانات بالعربية كلُّها (الوحدةُ والعلاماتُ أيضاً) — لا رمزٌ خامٌ إنكليزيّ.
    const unknown = Array.from(examUnknownSet(assessment)).map((k) => examV2MissingLabel(k, group));
    const mustAsk = examMustAskBeforePlan(assessment).map((k) => examV2MissingLabel(k, group));
    //  التشخيصُ كما اختاره الطبيب في الخانات: الحالةُ (أو المجموعة) ومرحلتُها والعمليةُ وأيّامُها.
    const condAr = conditionOf(group, mod.condition)?.ar ?? moduleOf(group)?.ar ?? null;
    const acuity = examV2Acuity(core, a.startDay);
    const surgAr = core.surgery === "yes" ? (V2_SURGERY_TYPES.find((o) => o.code === core.surgeryType)?.ar ?? "عملية") : null;
    const surgDays = surgAr && typeof core.surgeryDate === "string" ? Math.floor((Date.parse(a.startDay) - Date.parse(core.surgeryDate)) / 86400000) : null;
    const diagnosisStructured = condAr ? [condAr, acuity && !surgAr ? acuity.ar : null,
      surgAr ? `العملية: ${surgAr}${surgDays == null || surgDays < 0 ? "" : surgDays === 0 ? " (أُجريت اليوم)" : ` (منذ ${surgDays} ${surgDays === 1 ? "يوم" : surgDays <= 10 ? "أيّام" : "يوماً"})`}` : null].filter(Boolean).join(" — ") : null;
    checks = doseChecks(s, { irritability: core.irritability ?? null, painNow: core.painNow ?? null, painWorstWeek: core.painWorstWeek ?? null, fac: core.fac ?? null });
    //  §4.ia — ما يمنع الاعتمادَ من الجدول الفعليّ يصل خلاصةَ الطبيب بالنصّ نفسِه.
    checks.unshift(...exec.schedule.issues.map((x) => ({ severity: "warning" as const, textAr: x.kind === "blocking" ? `تنبيه: ${x.reasonAr}` : x.reasonAr }))); // §4.jk — تنبيهٌ لا يمنع
    summary = doctorSummary({
      diagnosis: a.exam?.diagnosis ?? null, chiefComplaint: a.exam?.chiefComplaint ?? null, diagnosisStructured, measured, protocolTitle, mode: s.mode,
      agentAssumptions: a.assumptions ?? [], missing: Array.from(new Set([...mustAsk, ...unknown])), redFlags: redFlagsOf(assessment),
      constraints, forbidden: view.forbidden, findings: verdict.findings, questionsPending: a.questionsPending ?? 0, doseChecks: checks, hasPlan: true,
    });
  }
  //  §4.ix (المراجعة) — تنبيهُ «البروتوكول لم يعتمده المشرف» يسقط حين اعتُمد بعد كتابة الخطّة.
  const alerts = liveProtocolAlerts(Array.isArray(s.alerts) ? s.alerts : [], protocolRow?.status ?? null);
  return {
    view, summary, doseChecks: checks, exec, brief: therapistBrief(view, exec), alerts, short: shortPlan(view, exec, alerts),
    findings: verdict.findings.map((f) => ({ target: f.target, kind: f.kind, itemLabelAr: f.itemLabelAr })),
    patient: { id: a.patientId, name: pt?.name ?? null, code: pt?.patient_code ?? null }, branchName: pt?.branch ?? null,
    exam: a.exam ? { diagnosis: a.exam.diagnosis, chiefComplaint: a.exam.chiefComplaint, signedAt: a.exam.signedAt, doctorName: a.exam.doctorName || null } : null,
  };
}
