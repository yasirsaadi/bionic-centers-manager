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
import {
  LEGACY_DAY_BEFORE_KEY, LEGACY_SAME_DAY_KEY, REMINDER_DAYS_MAX, baghdadDayDiff, reminderPlan, resolveReminderRules,
} from "@shared/appointment_reminders";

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
export async function appointmentNoticeTx(ex: Ex, appointmentId: number, kind: AppointmentNoticeKind, stamp: string,
  opts: { daysLeft?: number; ruleKey?: string } = {}): Promise<PendingPush | null> {
  const a = await appointmentRow(ex, appointmentId);
  if (!a) return null;
  const text = appointmentNoticeText(kind, {
    patientName: String(a.patient_name), kind: String(a.kind), kindNote: a.kind_note, scheduledAt: new Date(a.scheduled_at),
    branchName: a.branch_name ?? null, department: String(a.department), sessionPay: a.session_pay ?? null, daysLeft: opts.daysLeft,
  });
  //  **التذكيرُ ببصمة وقت الموعد** (مراجعةُ البوابة): موعدٌ غُيّر وقتُه يُعاد تسليحُ تذكيره (`reminded_*` ⟵ NULL) — ببصمةٍ ثابتة كان
  //  يصطدم بتذكير الوقت القديم فيسقط صامتاً. والقاعدتان القديمتان ببصمتهما القديمة (فلا يتكرّر ما أُرسل قبل §4.iu)، وغيرُهما بمفتاح القاعدة.
  const ts = new Date(a.scheduled_at).getTime();
  const legacy = opts.ruleKey === undefined || opts.ruleKey === LEGACY_DAY_BEFORE_KEY || opts.ruleKey === LEGACY_SAME_DAY_KEY;
  const reminder = kind === "day_before" || kind === "same_day" || kind === "reminder";
  const dedupeKey = !reminder ? `appt:${appointmentId}:${kind}:${stamp}`
    : legacy ? `appt:${appointmentId}:${opts.ruleKey === LEGACY_SAME_DAY_KEY ? "same_day" : opts.ruleKey === LEGACY_DAY_BEFORE_KEY ? "day_before" : kind}:${ts}`
    : `appt:${appointmentId}:r:${opts.ruleKey}:${ts}`;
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
// **قواعدُ كلّ مريضٍ وكلّ موعد** (§4.iu): القواعدُ النافذة من `resolveReminderRules` (تخصيصُ الموعد ⟵ إعدادُ المريض ⟵ الافتراضيّ —
// قبل الموعد بيومٍ ٧:٠٠ مساءً وفي يومه ٨:٠٠ صباحاً، كما كان). وكلُّ قاعدةٍ تُطلَق مرّةً لكلّ وقت موعد (`patient_appointment_reminder_sends`):
//   • حين تحين لحظتُها، والموعدُ ما زال محدَّداً وقادماً؛
//   • **وفي يوم لحظتها وحده** (بعد منتصف ليل بغداد فاتت — كما كان: «غداً» لا يصل صباحَ الموعد بعد تعطّل)؛
//   • **ولا لقاعدةٍ فاتت لحظتُها قبل آخر تغيير** — إنشاءُ الموعد أو تأجيلُه أو تغييرُ تذكيراته (`reminders_armed_at`)، أو تغييرُ إعداد المريض
//     لموعدٍ يرثه (`patient_reminder_settings.updated_at`): لا دفعةَ تذكيراتٍ ماضية بعد التعديل؛
//   • وإن حانت قاعدتان معاً (بعد تعطّل) يُرسَل الأحدثُ وحده، والأقدمُ يُعلَّم «تُخطّي».
// والقاعدتان القديمتان تكتبان عمودَي `reminded_*` كما كانا، ويُعدّ أيُّهما مُرسَلاً إن كُتب (نسخةٌ قديمة من الخادم أثناء النشر).

/** لحظةُ منتصف ليل بغداد بعد اليوم الذي فيه `at`. */
const baghdadDayEnd = (at: Date): Date => {
  const b = new Date(at.getTime() + 3 * 3600_000);
  return new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() + 1, -3, 0));
};

/** ما بعد «الآن» على اليوم نفسِه — يقابل القاعدةَ القديمة: التأجيلُ بعد ساعة التذكير لا يُطلقه (إشعارُ «التغيير» يكفي). */
export function reminderResetAfterReschedule(scheduledAt: Date, now: Date): { dayBeforeServed: boolean; sameDayServed: boolean } {
  const [db1, sd] = [LEGACY_DAY_BEFORE_KEY, LEGACY_SAME_DAY_KEY].map((k) =>
    reminderPlan(resolveReminderRules(null, null).rules, scheduledAt).find((x) => x.key === k)?.at ?? null);
  //  القاعدةُ التي لا لحظةَ لها قبل الموعد (موعدٌ قبل الثامنة) «فاتت» بمعنى أنّها لن تُطلَق.
  const served = (at: Date | null) => at == null || now.getTime() >= at.getTime();
  return { dayBeforeServed: served(db1), sameDayServed: served(sd) };
}

export interface ReminderCandidate {
  id: number; scheduled_at: string | Date; created_at: string | Date; reminders_armed_at: string | Date | null;
  reminder_rules: unknown; reminded_day_before_at: string | Date | null; reminded_same_day_at: string | Date | null;
  s_enabled: boolean | null; s_rules: unknown; s_updated_at: string | Date | null; has_setting: boolean;
}

/**
 * **ما يُطلَق الآن لموعد** — خالصٌ إلّا من `sent` (مفاتيحُ ما أُرسل لهذا الوقت). `fire` الأحدثُ لحظةً، و`skip` ما حان معه قبله.
 */
export function dueReminders(c: ReminderCandidate, sent: ReadonlySet<string>, now: Date): { fire: string | null; skip: string[] } {
  const scheduledAt = new Date(c.scheduled_at);
  if (scheduledAt.getTime() <= now.getTime()) return { fire: null, skip: [] };
  const override = c.reminder_rules;
  const setting = c.has_setting ? { enabled: c.s_enabled !== false, rules: c.s_rules } : null;
  const resolved = resolveReminderRules(setting, override);
  const armed = Math.max(
    new Date(c.created_at).getTime(),
    c.reminders_armed_at ? new Date(c.reminders_armed_at).getTime() : 0,
    //  إعدادُ المريض يحكم ما يرثه وحده.
    override == null && c.s_updated_at ? new Date(c.s_updated_at).getTime() : 0,
  );
  const isSent = (key: string) => sent.has(key)
    || (key === LEGACY_DAY_BEFORE_KEY && c.reminded_day_before_at != null)
    || (key === LEGACY_SAME_DAY_KEY && c.reminded_same_day_at != null);
  const due = reminderPlan(resolved.rules, scheduledAt).filter((p) =>
    p.at.getTime() <= now.getTime() && p.at.getTime() > armed && now.getTime() < baghdadDayEnd(p.at).getTime() && !isSent(p.key));
  if (!due.length) return { fire: null, skip: [] };
  const last = due[due.length - 1];
  return { fire: last.key, skip: due.slice(0, -1).map((p) => p.key) };
}

const candidateSelect = sql`
  SELECT a.id, a.scheduled_at, a.created_at, a.reminders_armed_at, a.reminder_rules, a.reminded_day_before_at, a.reminded_same_day_at,
         s.enabled AS s_enabled, s.rules AS s_rules, s.updated_at AS s_updated_at, (s.patient_id IS NOT NULL) AS has_setting
    FROM patient_appointments a
    JOIN patients p ON p.id = a.patient_id
    LEFT JOIN patient_reminder_settings s ON s.patient_id = a.patient_id`;

async function sentKeysTx(ex: Ex, ids: number[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!ids.length) return out;
  const rows = await rowsOf<{ appointment_id: number; rule_key: string; scheduled_at: string | Date }>(ex, sql`
    SELECT appointment_id, rule_key, scheduled_at FROM patient_appointment_reminder_sends
     WHERE appointment_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
  for (const r of rows) {
    const k = `${r.appointment_id}|${new Date(r.scheduled_at).getTime()}`;
    if (!out.has(k)) out.set(k, new Set());
    out.get(k)!.add(r.rule_key);
  }
  return out;
}
const sentFor = (m: Map<string, Set<string>>, c: { id: number; scheduled_at: string | Date }) =>
  m.get(`${c.id}|${new Date(c.scheduled_at).getTime()}`) ?? new Set<string>();

export interface AppointmentReminderResult { sent: { id: number; kind: string }[] }

/** نوعُ «أُرسل» في النتيجة: «day_before» و«same_day» للقاعدتين القديمتين (كما كانا)، ومفتاحُ القاعدة لغيرهما. */
const resultKind = (key: string) => key === LEGACY_DAY_BEFORE_KEY ? "day_before" : key === LEGACY_SAME_DAY_KEY ? "same_day" : key;

export async function runAppointmentRemindersOnce(now: Date = portalNow()): Promise<AppointmentReminderResult> {
  const sent: AppointmentReminderResult["sent"] = [];
  //  المرشّحون: المحدَّدُ القادمُ ضمن أبعد قاعدةٍ نسبية (١٤ يوماً + يوم)، وما خُصّص موعدُه (تاريخٌ مطلق قد يسبقه بأكثر).
  const horizon = new Date(now.getTime() + (REMINDER_DAYS_MAX + 2) * 24 * 3600_000);
  const cands = await rowsOf<ReminderCandidate>(db as any, sql`${candidateSelect}
     WHERE a.status = 'scheduled' AND p.deleted_at IS NULL AND a.scheduled_at > ${now}
       AND (a.scheduled_at < ${horizon} OR a.reminder_rules IS NOT NULL)
     ORDER BY a.scheduled_at, a.id`);
  const sentMap = await sentKeysTx(db as any, cands.map((c) => Number(c.id)));
  for (const c0 of cands) {
    if (!dueReminders(c0, sentFor(sentMap, c0), now).fire) continue;
    const id = Number(c0.id);
    try {
      const out = await db.transaction(async (tx) => {
        //  قفلُ المريض أوّلاً (الترتيبُ الواحد مع جدول البكج وتعديل التذكيرات)، ثمّ يُعاد الحسابُ تحته — فتعديلٌ وقع بين القراءة والقفل يحكم.
        await tx.execute(sql`SELECT p.id FROM patients p JOIN patient_appointments a ON a.patient_id = p.id WHERE a.id = ${id} FOR UPDATE OF p`);
        const [c] = await rowsOf<ReminderCandidate & { status: string; patient_id: number; kind: string }>(tx as any, sql`${candidateSelect}
           WHERE a.id = ${id} AND a.status = 'scheduled' AND p.deleted_at IS NULL`);
        if (!c) return undefined;
        const d = dueReminders(c, sentFor(await sentKeysTx(tx as any, [id]), c), now);
        if (!d.fire) return undefined;
        const at = new Date(c.scheduled_at);
        const claimed = await rowsOf(tx as any, sql`
          INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at, sent_at)
          VALUES (${id}, ${d.fire}, ${at}, ${now}) ON CONFLICT DO NOTHING RETURNING id`);
        if (!claimed.length) return undefined;
        for (const k of d.skip) {
          await tx.execute(sql`
            INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at, sent_at, skipped)
            VALUES (${id}, ${k}, ${at}, ${now}, true) ON CONFLICT DO NOTHING`);
        }
        //  القاعدتان القديمتان تكتبان عمودَيهما كما كانا.
        for (const k of [d.fire, ...d.skip]) {
          if (k === LEGACY_DAY_BEFORE_KEY) await tx.execute(sql`UPDATE patient_appointments SET reminded_day_before_at = COALESCE(reminded_day_before_at, ${now}) WHERE id = ${id}`);
          if (k === LEGACY_SAME_DAY_KEY) await tx.execute(sql`UPDATE patient_appointments SET reminded_same_day_at = COALESCE(reminded_same_day_at, ${now}) WHERE id = ${id}`);
        }
        const [meta] = await rowsOf<{ patient_id: number; kind: string }>(tx as any, sql`SELECT patient_id, kind FROM patient_appointments WHERE id = ${id}`);
        //  ثمّ فرزُ جلساته قبل نصّ التذكير — فبكجٌ جُدّد ولم تُرتَّب مواعيدُه لا يقول تذكيرُه «مهداة» لجلسةٍ صارت مدفوعة.
        if (meta.kind === "physio_session") await relabelPhysioQueueTx(tx as any, Number(meta.patient_id));
        //  النصُّ بما بقي فعلاً: «اليوم» · «غداً» · «بعد N أيام».
        const left = baghdadDayDiff(now, at);
        const noticeKind: AppointmentNoticeKind = left <= 0 ? "same_day" : left === 1 ? "day_before" : "reminder";
        const push = await appointmentNoticeTx(tx as any, id, noticeKind, "", { daysLeft: left, ruleKey: d.fire });
        return { push, key: d.fire };
      });
      if (out === undefined) continue;
      //  `push === null`: لا صفَّ جديد (سبق بالبصمة) أو لا إشعارَ لغير المؤهَّل — يُحسب «أُرسل» ما كُتب صفُّه وحده.
      if (out.push !== null) sent.push({ id, kind: resultKind(out.key) });
      firePortalPush(out.push);
    } catch {
      console.error("[portal] reminder failed");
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
