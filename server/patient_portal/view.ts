// **ما يراه المريض في البوابة** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ١٢) — قراءةٌ محضة:
//   • البطاقةُ التي اعتمدها المالك لتلغرام (`buildPatientCard` — `PATIENT_VISIBLE_FIELDS`) كما هي.
//   • جلساتُ العلاج الطبيعي: المدفوعُ والمهدى منفصلين (`physioPaidGiftSplit`).
//   • المواعيد: القادمةُ ثمّ آخرُ عشرٍ مضت — بلا مَن حدّدها ولا سببِ إلغائه.
//   • تمارينُ البيت لمرحلة الخطّة الحالية: الاسمُ وتكرارُ البيت وخطواتُ البطاقة وصورُها (ملفّاتٌ عامّة في `/physio-exercises/`).
// **ولا يُقرأ هنا** نصُّ المعاينة ولا ملاحظاتُ الطبيب ولا أسماءُ الموظّفين ولا الخصوماتُ ولا الكلفُ الداخلية ولا أسبابُ التوقّف ولا الكفيل
// ولا شيءٌ من Bionic AI ولا مجاميعُ الدفعات.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { buildPatientCard } from "../patient_card/store";
import { physioSessionStateTx } from "../patient_refunds/store";
import { getPlanPhases } from "../physio_plans/store";
import { homeSheetDefaultPhase, homeSheetDefaultExercises, stepLines } from "@shared/physio_home_sheet";
import { homeDoseAr } from "@shared/physio_exercise_dose";
import { physioPaidGiftLines, physioPaidGiftSplit, physioPaidGiftTotals } from "@shared/physio_paid_gift";
import {
  APPOINTMENT_DEPARTMENT_LABELS, APPOINTMENT_STATUS_LABELS, appointmentKindText, baghdadParts, branchPhrase,
  isAppointmentDepartment, isAppointmentStatus,
} from "@shared/patient_portal";
import { portalNow } from "./store";

const rows = async <T = any>(q: any): Promise<T[]> => ((await db.execute(q)).rows ?? []) as T[];

export interface PortalAppointment {
  id: number; kind: string; title: string; department: string; departmentLabel: string | null;
  branchName: string | null; scheduledAt: string; day: string; weekday: string; dm: string; time: string;
  patientNote: string | null; status: string; statusLabel: string; sessionPay: string | null;
}

export function portalAppointmentOf(r: any): PortalAppointment {
  const at = new Date(r.scheduled_at);
  const p = baghdadParts(at);
  const dep = String(r.department);
  const st = String(r.status);
  return {
    id: Number(r.id), kind: String(r.kind), title: appointmentKindText(String(r.kind), r.kind_note ?? null, r.session_pay ?? null), sessionPay: r.session_pay ?? null,
    department: dep, departmentLabel: isAppointmentDepartment(dep) && dep !== "general" ? APPOINTMENT_DEPARTMENT_LABELS[dep] : null,
    branchName: r.branch_name ? branchPhrase(String(r.branch_name)) : null,
    scheduledAt: at.toISOString(), day: p.ymd, weekday: p.weekday, dm: p.dm, time: p.time12,
    patientNote: r.patient_note ?? null, status: st, statusLabel: isAppointmentStatus(st) ? APPOINTMENT_STATUS_LABELS[st] : st,
  };
}

export async function portalAppointments(patientId: number): Promise<{ upcoming: PortalAppointment[]; past: PortalAppointment[] }> {
  const now = portalNow();
  const sel = sql`SELECT a.id, a.kind, a.kind_note, a.session_pay, a.department, a.scheduled_at, a.patient_note, a.status, b.name AS branch_name
                    FROM patient_appointments a LEFT JOIN branches b ON b.id = a.branch_id`;
  const upcoming = await rows(sql`${sel} WHERE a.patient_id = ${patientId} AND a.status = 'scheduled' AND a.scheduled_at >= ${now}
                                   ORDER BY a.scheduled_at ASC, a.id ASC LIMIT 50`);
  const past = await rows(sql`${sel} WHERE a.patient_id = ${patientId} AND NOT (a.status = 'scheduled' AND a.scheduled_at >= ${now})
                               ORDER BY a.scheduled_at DESC, a.id DESC LIMIT 10`);
  return { upcoming: upcoming.map(portalAppointmentOf), past: past.map(portalAppointmentOf) };
}

/** قسمُ العلاج الطبيعيّ للمريض (المفتوحُ أوّلاً ثمّ الأحدث) — تعريفٌ واحد لصفحة المريض ولنافذة مواعيد البكج. */
export async function physioCaseOfTx(ex: any, patientId: number): Promise<{ id: number; branchId: number | null; status: string } | null> {
  const r = await ex.execute(sql`
    SELECT id, branch_id, status FROM patient_cases WHERE patient_id = ${patientId} AND case_type = 'physiotherapy'
     ORDER BY (status = 'active') DESC, id DESC LIMIT 1`);
  const c = (r.rows ?? [])[0];
  return c ? { id: Number(c.id), branchId: c.branch_id == null ? null : Number(c.branch_id), status: String(c.status) } : null;
}

/** المدفوعُ والمهدى الباقيان في قسم العلاج الطبيعيّ — بقاعدة صفحة المريض نفسِها. */
export async function physioPaidGiftTotalsTx(ex: any, patientId: number, caseId: number) {
  const st = await physioSessionStateTx(ex, patientId, caseId);
  return physioPaidGiftTotals(physioPaidGiftSplit(st.state.map((r) => ({ treatmentType: r.treatmentType, bought: r.bought, done: r.done, freeKnown: r.freeKnown ?? 0 }))));
}

/** جلساتُ العلاج الطبيعي للمريض — المدفوعُ ثمّ المهدى، و`null` بلا قسم علاجٍ طبيعيّ أو بلا جلساتٍ مشتراة. */
export async function portalPhysio(patientId: number) {
  const c = await physioCaseOfTx(db as any, patientId);
  if (!c) return null;
  const st = await physioSessionStateTx(db as any, patientId, Number(c.id));
  const byType = physioPaidGiftSplit(st.state.map((r) => ({ treatmentType: r.treatmentType, bought: r.bought, done: r.done, freeKnown: r.freeKnown ?? 0 })))
    .filter((r) => r.bought > 0 || r.done > 0);
  if (!byType.length) return null;
  const totals = physioPaidGiftTotals(byType);
  return { byType, totals, lines: physioPaidGiftLines(totals) };
}

/** تمارينُ البيت لمرحلة الخطّة الجارية — مرحلةُ آخر جلسة (كورقة البيت)، وما يصلح للبيت منها. */
export async function portalHomeExercises(patientId: number) {
  const [plan] = await rows<{ id: number }>(sql`
    SELECT id FROM physio_plans WHERE patient_id = ${patientId} AND status = 'approved' ORDER BY id DESC LIMIT 1`);
  if (!plan) return null;
  const phases = await getPlanPhases(Number(plan.id));
  if (!phases.length) return null;
  const [cnt] = await rows<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM physio_plan_sessions WHERE plan_id = ${plan.id} AND cancelled_at IS NULL`);
  const pos = homeSheetDefaultPhase(phases as any[], Number(cnt?.n ?? 0));
  const phase: any = phases.find((p: any) => p.position === pos) ?? phases[0];
  const ids = new Set(homeSheetDefaultExercises(phase.exercises));
  const exercises = (phase.exercises as any[]).filter((e) => ids.has(e.exerciseId)).map((e) => {
    const dose = e.doseStructured ? homeDoseAr(e.home ?? null)
      : [e.sets ? `${e.sets} مجموعات` : null, e.reps ? `${e.reps} تكرار` : null, e.holdSeconds ? `ثبات ${e.holdSeconds} ثانية` : null].filter(Boolean).join(" × ") || null;
    const images = (Array.isArray(e.exercise?.images) ? e.exercise.images : [])
      .filter((i: any) => typeof i?.url === "string" && i.url.startsWith("/physio-exercises/"))
      .map((i: any) => ({ url: String(i.url), caption: i.captionAr ?? null }));
    return {
      id: Number(e.exerciseId), name: String(e.exercise?.nameAr ?? ""), dose,
      steps: stepLines(e.adaptedAr ?? e.exercise?.steps ?? null), stopIf: e.exercise?.stopIf ?? null, images,
    };
  });
  return { phaseName: phase.nameAr ?? phase.name ?? null, exercises };
}

export async function unreadCount(patientIds: number[]): Promise<number> {
  if (!patientIds.length) return 0;
  const [r] = await rows<{ n: number }>(sql`
    SELECT COUNT(DISTINCT CASE WHEN kind = 'broadcast' AND dedupe_key LIKE 'broadcast:%' THEN split_part(dedupe_key, ':', 2) ELSE 'row:' || id END)::int AS n
      FROM patient_inbox WHERE read_at IS NULL AND patient_id IN (${sql.join(patientIds.map((i) => sql`${i}`), sql`, `)})`);
  //  رسالةُ المالك الجماعية صفٌّ لكلّ فردٍ من العائلة (§4.il) — تُعدّ مرّةً واحدة.
  return Number(r?.n ?? 0);
}

export async function portalSelectedView(patientId: number) {
  const card = await buildPatientCard(patientId);
  if (!card) return null;
  const [physio, appointments, exercises] = await Promise.all([portalPhysio(patientId), portalAppointments(patientId), portalHomeExercises(patientId)]);
  return { card, physio, appointments, exercises };
}
