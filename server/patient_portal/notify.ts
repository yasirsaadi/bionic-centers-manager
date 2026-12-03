// **إشعاراتُ المواعيد للمريض** (البندان ٧ و٨): صفٌّ في صندوقه، وإشعارُ هاتفٍ لكلّ جهازٍ نشِط لكلّ فردٍ من عائلته على الرقم نفسِه
// (الكلُّ يرى ملفّات الكلّ — البند ٦). **والنصُّ يذكر القسم**. والإرسالُ بعد التزام المعاملة ولا يُنتظر.
//
// والتذكير: قبل الموعد بيومٍ الساعة ٧ مساءً، وفي يومه الساعة ٨ صباحاً (بتوقيت بغداد) — للمحدَّد وحده، ومرّةً واحدة (`reminded_*`)،
// ولا لموعدٍ مضى، ولا لموعدٍ حُدّد بعد ساعة تذكيره (إشعارُ التحديد وصله للتوّ).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { sendPatientPushes } from "../web_push/push";
import { appointmentNoticeText, baghdadParts, branchPhrase, firstName, PORTAL_PATH, type AppointmentNoticeKind } from "@shared/patient_portal";
import { seriesNoticeText } from "@shared/appointment_series";
import { familyOfTx, isPortalEligibleTx } from "./eligibility";
import { insertInboxTx, portalNow } from "./store";
import { relabelPhysioQueueTx } from "./physio_queue";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

export interface PendingPush { patientIds: number[]; inboxId: number; text: string; tag: string }

async function appointmentRow(ex: Ex, id: number) {
  const [r] = await rowsOf<any>(ex, sql`
    SELECT a.*, p.name AS patient_name, b.name AS branch_name
      FROM patient_appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN branches b ON b.id = a.branch_id
     WHERE a.id = ${id}`);
  return r ?? null;
}

/**
 * يكتب صفَّ الصندوق داخل المعاملة ويُرجع ما يُرسَل بعد الالتزام (أو `null` إن سبق بالبصمة نفسِها).
 * `stamp` يميّز إشعارات التحديد والتغيير المتتالية.
 */
export async function appointmentNoticeTx(ex: Ex, appointmentId: number, kind: AppointmentNoticeKind, stamp: string): Promise<PendingPush | null> {
  const a = await appointmentRow(ex, appointmentId);
  if (!a) return null;
  const text = appointmentNoticeText(kind, {
    patientName: String(a.patient_name), kind: String(a.kind), kindNote: a.kind_note, scheduledAt: new Date(a.scheduled_at),
    branchName: a.branch_name ?? null, department: String(a.department), sessionPay: a.session_pay ?? null,
  });
  //  **التذكيرُ ببصمة وقت الموعد** (مراجعةُ البوابة): موعدٌ غُيّر وقتُه يُعاد تسليحُ تذكيره (`reminded_*` ⟵ NULL) — ببصمةٍ ثابتة كان
  //  يصطدم بتذكير الوقت القديم فيسقط صامتاً.
  const reminder = kind === "day_before" || kind === "same_day";
  const dedupeKey = reminder ? `appt:${appointmentId}:${kind}:${new Date(a.scheduled_at).getTime()}` : `appt:${appointmentId}:${kind}:${stamp}`;
  const inboxId = await insertInboxTx(ex, { patientId: Number(a.patient_id), kind: `appointment_${kind}`, text, appointmentId, dedupeKey });
  if (inboxId == null) return null;
  //  **ولا إشعارَ هاتفٍ لمن خرج من الأهلية** (إبطالُ بيعه الوحيد مثلاً): أجهزتُه القديمة يردّها الخادمُ بـ٤٠١، ولا تصلها نصوصُه —
  //  ولا تصل عائلتَه عن ملفٍّ لا تراه. (صفُّ الصندوق يُكتب كما كان: لا يقرؤه أحدٌ ما دام غيرَ مؤهَّل.)
  if (!(await isPortalEligibleTx(ex, Number(a.patient_id)))) return null;
  const family = await familyOfTx(ex, Number(a.patient_id));
  const ids = Array.from(new Set([Number(a.patient_id), ...family.map((f) => f.id)]));
  return { patientIds: ids, inboxId, text, tag: `portal-appt-${appointmentId}` };
}

/** **إشعارٌ واحد لمواعيد البكج كلِّها** (القرار ٤): عددُها ومدفوعُها ومهداها وأوّلُها وآخرُها — والتذكيران لكلّ موعدٍ كما هما. */
export async function appointmentSeriesNoticeTx(ex: Ex, seriesKey: string, opts: { rescheduled?: boolean } = {}): Promise<PendingPush | null> {
  const list = await rowsOf<any>(ex, sql`
    SELECT a.*, p.name AS patient_name, b.name AS branch_name
      FROM patient_appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN branches b ON b.id = a.branch_id
     WHERE a.series_key = ${seriesKey} AND a.status = 'scheduled' ORDER BY a.scheduled_at, a.id`);
  if (!list.length) return null;
  const first = list[0], last = list[list.length - 1];
  const f = baghdadParts(new Date(first.scheduled_at)), l = baghdadParts(new Date(last.scheduled_at));
  const text = seriesNoticeText({
    firstName: firstName(first.patient_name), count: list.length,
    paid: list.filter((r) => r.session_pay === "paid").length, gift: list.filter((r) => r.session_pay === "gift").length,
    first: { weekday: f.weekday, dm: f.dm, time12: f.time12 }, last: { weekday: l.weekday, dm: l.dm },
    branchPhrase: first.branch_name ? branchPhrase(String(first.branch_name)) : "",
    rescheduled: opts.rescheduled === true,
  });
  const patientId = Number(first.patient_id);
  const inboxId = await insertInboxTx(ex, { patientId, kind: "appointment_series", text, appointmentId: Number(first.id), dedupeKey: `appt_series:${seriesKey}` });
  if (inboxId == null) return null;
  if (!(await isPortalEligibleTx(ex, patientId))) return null;
  const family = await familyOfTx(ex, patientId);
  return { patientIds: Array.from(new Set([patientId, ...family.map((x) => x.id)])), inboxId, text, tag: `portal-series-${seriesKey}` };
}

/** «أطلق ولا تنتظر» — بعد الالتزام. */
export function firePortalPush(p: PendingPush | null): void {
  if (!p) return;
  void sendPatientPushes(p.patientIds.map((patientId) => ({
    patientId, payload: { id: p.inboxId, title: "مراكز د. ياسر الساعدي", body: p.text, url: PORTAL_PATH, tag: p.tag },
  }))).catch(() => console.error("[portal] push failed"));
}

// ══ التذكير ═════════════════════════════════════════════════════════════════════════════════════════════════
const DAY_BEFORE_HOUR = 19;
const SAME_DAY_HOUR = 8;

/** لحظةُ «HH:00» بتوقيت بغداد في يوم بغداد `ymd`. */
const baghdadAt = (ymd: string, hour: number): Date => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour - 3, 0));
};
const nextYmd = (ymd: string): string => baghdadParts(new Date(baghdadAt(ymd, 12).getTime() + 24 * 3600_000)).ymd;

/**
 * **بعد تغيير وقت الموعد**: أيُّ التذكيرين فات موعدُه للوقت الجديد — فإشعارُ «التغيير» الذي يصل الآن يغني عنه
 * (القاعدةُ نفسُها للموعد الذي حُدّد بعد ساعة تذكيره: `created_at < j.at`). وما لم يفُت يُعاد تسليحُه.
 */
export function reminderResetAfterReschedule(scheduledAt: Date, now: Date): { dayBeforeServed: boolean; sameDayServed: boolean } {
  const day = baghdadParts(scheduledAt).ymd;
  const dayBeforeAt = new Date(baghdadAt(day, DAY_BEFORE_HOUR).getTime() - 24 * 3600_000);
  return { dayBeforeServed: now.getTime() >= dayBeforeAt.getTime(), sameDayServed: now.getTime() >= baghdadAt(day, SAME_DAY_HOUR).getTime() };
}

export interface AppointmentReminderResult { sent: { id: number; kind: "day_before" | "same_day" }[] }

export async function runAppointmentRemindersOnce(now: Date = portalNow()): Promise<AppointmentReminderResult> {
  const today = baghdadParts(now).ymd;
  const tomorrow = nextYmd(today);
  const sent: AppointmentReminderResult["sent"] = [];
  const jobs: { kind: "day_before" | "same_day"; day: string; at: Date }[] = [];
  //  «غداً» بعد السابعة مساءً، و«اليوم» بعد الثامنة صباحاً.
  if (now.getTime() >= baghdadAt(today, DAY_BEFORE_HOUR).getTime()) jobs.push({ kind: "day_before", day: tomorrow, at: baghdadAt(today, DAY_BEFORE_HOUR) });
  if (now.getTime() >= baghdadAt(today, SAME_DAY_HOUR).getTime()) jobs.push({ kind: "same_day", day: today, at: baghdadAt(today, SAME_DAY_HOUR) });
  for (const j of jobs) {
    const from = baghdadAt(j.day, 0), to = new Date(baghdadAt(j.day, 0).getTime() + 24 * 3600_000);
    const col = sql.raw(j.kind === "day_before" ? "reminded_day_before_at" : "reminded_same_day_at");
    const due = await rowsOf<{ id: number }>(db as any, sql`
      SELECT a.id FROM patient_appointments a JOIN patients p ON p.id = a.patient_id
       WHERE a.status = 'scheduled' AND p.deleted_at IS NULL AND a.${col} IS NULL
         AND a.scheduled_at >= ${from} AND a.scheduled_at < ${to} AND a.scheduled_at > ${now}
         AND a.created_at < ${j.at}
       ORDER BY a.scheduled_at, a.id`);
    for (const d of due) {
      try {
        const push = await db.transaction(async (tx) => {
          //  قفلُ المريض أوّلاً (الترتيبُ الواحد مع جدول البكج)، ثمّ فرزُ جلساته قبل نصّ التذكير — فبكجٌ جُدّد ولم تُرتَّب مواعيدُه
          //  لا يقول تذكيرُه «مهداة» لجلسةٍ صارت مدفوعة.
          await tx.execute(sql`SELECT p.id FROM patients p JOIN patient_appointments a ON a.patient_id = p.id WHERE a.id = ${d.id} FOR UPDATE OF p`);
          const claimed = await rowsOf<{ id: number; patient_id: number; kind: string }>(tx as any, sql`
            UPDATE patient_appointments SET ${col} = ${now} WHERE id = ${d.id} AND ${col} IS NULL AND status = 'scheduled' RETURNING id, patient_id, kind`);
          if (!claimed.length) return undefined;
          if (claimed[0].kind === "physio_session") await relabelPhysioQueueTx(tx as any, Number(claimed[0].patient_id));
          return appointmentNoticeTx(tx as any, Number(d.id), j.kind, "");
        });
        if (push === undefined) continue;
        //  `null`: لا صفَّ جديد (سبق بالبصمة) أو لا إشعارَ لغير المؤهَّل — يُحسب «أُرسل» ما كُتب صفُّه وحده.
        if (push !== null) sent.push({ id: Number(d.id), kind: j.kind });
        firePortalPush(push);
      } catch {
        console.error("[portal] reminder failed");
      }
    }
  }
  return { sent };
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startAppointmentReminders(): void {
  if (timer) return;
  const tick = () => { runAppointmentRemindersOnce(new Date()).catch(() => console.error("[portal] reminder cycle failed")); };
  timer = setInterval(tick, 60_000);
  setTimeout(tick, 20_000);
}
