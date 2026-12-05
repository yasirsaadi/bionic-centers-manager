// **بوابةُ المريض — المسارات** (قراراتُ المالك ٢٠٢٦-١٢-٠٣).
//
// ── للمريض (بلا جلسة موظّف — ملفُّ `bc_portal` وحده، `auth.ts`) ──
//   POST /api/portal/login                {name, phone, code} — الاسمُ الكامل ورقمُ الهاتف المسجّل والكودُ ذو الأرقام الخمسة
//   GET  /api/portal/me?patientId=        العائلةُ على الرقم نفسِه والملفُّ المختار (البطاقة · الجلسات · المواعيد · التمارين)
//   GET  /api/portal/inbox · POST /api/portal/inbox/read-all · POST /api/portal/inbox/:id/read
//   GET  /api/portal/push/public-key · POST /api/portal/push/subscribe · POST /api/portal/push/unsubscribe
//   POST /api/portal/logout
// ── للموظّف ──
//   GET  /api/patients/:patientId/portal                         الأهليةُ والكودُ والأجهزة (حارسُ بطاقة المريض — `resolvePatient`)
//   POST /api/patients/:patientId/portal/code                    كودٌ جديد
//   POST /api/patients/:patientId/portal/devices/:deviceId/revoke «إخراج» جهاز
//   GET/POST /api/patients/:patientId/appointments · PATCH /api/appointments/:id · POST /api/appointments/:id/status
//   GET  /api/appointments?branchId=&date=                        مواعيدُ فرعٍ في يومٍ (يومُ بغداد)
import { broadcastGroupOf } from "@shared/patient_broadcast";
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { patientPortalHost } from "./html";
import { db } from "../db";
import { storage } from "../storage";
import { logAudit } from "../accounting/ledger";
import { resolvePatient } from "../patient_contacts/routes";
import { scopeReachesPatient, sharedBranchIdsOf } from "../patients/branch_access";
import { closedBranchIds, BRANCH_CLOSED_MESSAGE } from "../branches/closure";
import { publicBaseUrl } from "../patient_telegram/config";
import { getVapidKeys } from "../web_push/push";
import { normalizePhone } from "@shared/phone";
import { digitsOnly } from "@shared/patient_search";
import { hasRole } from "@shared/user_roles";
import { parsePushSubscription } from "@shared/web_push";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  APPOINTMENT_KIND_NOTE_MAX, APPOINTMENT_PATIENT_NOTE_MAX, APPOINTMENT_REASON_MAX, APPOINTMENT_STATUS_LABELS,
  PORTAL_LOGIN_FAILED_MESSAGE, PORTAL_LOGIN_LOCKED_MESSAGE, PORTAL_PATH,
  appointmentKindText, baghdadMoment, baghdadParts, isAppointmentDepartment, isAppointmentKind, isAppointmentStatus,
  normalizePortalCode, portalNameKey, APPOINTMENT_DEPARTMENT_LABELS,
  APPOINTMENT_BRANCH_NOT_PATIENTS, APPOINTMENT_KIND_NOT_FOR_DEPARTMENT, appointmentKindsFor,
} from "@shared/patient_portal";
import { familyOfTx, isPortalEligibleTx, loginCandidatesTx } from "./eligibility";
import { clearPortalCookie, portalOf, requirePortalDevice, setPortalCookie } from "./auth";
import {
  createDeviceTx, deviceLabelFromUa, ensurePortalCodeTx, ipAttemptKey, listActiveDevices, phoneAttemptKey,
  portalNow, refundAttemptSlotTx, reserveAttemptSlot, revokeDeviceTx, rotatePortalCodeTx,
} from "./store";
import { portalSelectedView, unreadCount } from "./view";
import { appointmentNoticeTx, appointmentSeriesNoticeTx, firePortalPush, reminderResetAfterReschedule, type PendingPush } from "./notify";
import { randomUUID } from "crypto";
import { SERIES_MAX, isSessionPay, rescheduleCapacityOf } from "@shared/appointment_series";
import { physioQueueTx, relabelPhysioQueueTx, toScheduleOf } from "./physio_queue";
import { hasInviteGrant } from "./invite_notice";
import { notifyChange } from "../live/updates";
import {
  DEFAULT_REMINDER_RULES, LEGACY_DAY_BEFORE_KEY, LEGACY_SAME_DAY_KEY, appointmentReminderRuleIssue, parseReminderRules, reminderMomentLabel, reminderOverrideKeys,
  reminderPlan, resolveReminderRules, sameReminderOverride, type ReminderRule,
} from "@shared/appointment_reminders";
import { armingStatesTx, rearmAppointmentsTx } from "./reminder_arms";

const rowsOf = async <T = any>(ex: { execute: (q: any) => Promise<any> }, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];
const sessionOf = (req: Request): any => (req.session as any)?.branchSession ?? null;
const CANONICAL_ID = /^[1-9][0-9]{0,9}$/;
const idParam = (raw: unknown): number | null => (typeof raw === "string" && CANONICAL_ID.test(raw) ? Number(raw) : null);
const textOrNull = (v: unknown, max: number): string | null | undefined => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t) return null;
  return t.length > max ? undefined : t;
};
/** رابطُ صفحة المريض: نطاقُ المرضى إن ضُبط (§4.id التكملة ٨)، وإلّا عنوانُ الخادم العامّ. */
export const portalUrl = (): string => {
  const host = patientPortalHost();
  return host ? `https://${host}${PORTAL_PATH}` : `${publicBaseUrl() ?? ""}${PORTAL_PATH}`;
};

// ══ حارسُ المواعيد ═══════════════════════════════════════════════════════════════════════════════════════════
/** **مَن يحدّد المواعيد** (البند ٩): الاستقبالُ ومديرُ الفرع والمسؤول — لا المعالجُ ولا الطبيبُ ولا الخبير. */
export function mayManageAppointments(s: any): boolean {
  if (!s) return false;
  if (s.isAdmin) return true;
  //  **وحارسُ ملفّ المريض نفسُه** (`mayManageCommunication`): الاستقبالُ بلا «عرض المرضى» لا يرى أسماءَ المرضى وهواتفَهم من باب المواعيد.
  return hasRole(s, "branch_manager") || (hasRole(s, "reception") && s.permissions?.canViewPatients === true);
}

/**
 * **لا دخولَ للبوابة من موقعٍ آخر** (مراجعةُ البوابة — CSRF الدخول): نموذجٌ عابرُ المواقع كان يُدخل متصفّحَ الضحيّة بحساب المهاجم.
 * فكتاباتُ `/api/portal/*` تُردّ إن قال المتصفّحُ «cross-site» أو جاء أصلٌ غيرُ أصل الخادم.
 */
export function portalCrossSite(req: Request): boolean {
  if (String(req.get("sec-fetch-site") ?? "").toLowerCase() === "cross-site") return true;
  const origin = req.get("origin");
  if (!origin || origin === "null") return origin === "null";
  let host: string;
  try { host = new URL(origin).host.toLowerCase(); } catch { return true; }
  const own = [req.get("host"), req.get("x-forwarded-host")].filter(Boolean).flatMap((h) => String(h).split(",")).map((h) => h.trim().toLowerCase());
  return !own.includes(host);
}
const branchesOf = (s: any): number[] =>
  Array.isArray(s?.accessibleBranches) && s.accessibleBranches.length ? s.accessibleBranches.map(Number) : (s?.branchId ? [Number(s.branchId)] : []);
/** فرعُ الموعد من فروع الموظّف (والمسؤولُ كلُّها) وغيرُ مغلق. يُرجع رسالةَ المنع أو `null`. */
async function branchProblem(s: any, branchId: number): Promise<{ status: number; message: string } | null> {
  const [b] = await rowsOf(db as any, sql`SELECT id FROM branches WHERE id = ${branchId}`);
  if (!b) return { status: 400, message: "الفرع غير موجود" };
  if (!s.isAdmin && !branchesOf(s).includes(branchId)) return { status: 403, message: "غير مصرح لك بهذا الفرع" };
  if ((await closedBranchIds()).has(branchId)) return { status: 409, message: BRANCH_CLOSED_MESSAGE };
  return null;
}
/** الدورُ أوّلاً، ثمّ المريضُ (غيرُ محذوف)، ثمّ نطاقُ الفرع النشط — كباقي أبواب الملفّ. */
async function appointmentPatient(req: Request, res: Response, patientId: number | null): Promise<{ id: number; branchId: number; name: string | null; patientCode: string | null } | null> {
  const s = sessionOf(req);
  if (!mayManageAppointments(s)) { res.status(403).json({ message: "تحديد المواعيد للاستقبال ومدير الفرع" }); return null; }
  if (patientId == null) { res.status(400).json({ message: "معرّف مريض غير صالح" }); return null; }
  const p: any = await storage.getPatient(patientId);
  if (!p || p.deletedAt) { res.status(404).json({ message: "المريض غير موجود" }); return null; }
  const scope = s.isAdmin ? null : (s.branchId ? [Number(s.branchId)] : []);
  if (!(await scopeReachesPatient(scope, { id: p.id, branchId: p.branchId }))) { res.status(403).json({ message: "غير مصرح لك بهذا الفرع" }); return null; }
  return { id: p.id, branchId: p.branchId, name: p.name ?? null, patientCode: p.patientCode ?? null };
}

/** **فروعُ موعد المريض** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: «المريض ذي قار فلماذا يسمح له بفرع آخر»): موعدُ قسمٍ في فرع ذلك القسم وحده
 *  (`patient_cases.branch_id` — والعلاجُ الطبيعيّ لمريض بغداد في مركزه، §4.gq)، وقسمٌ بلا فرعٍ مكتوب أو «عام» ⟵ فرعُ التسجيل
 *  وما أُتيح له الملفّ (§4.t). ونطاقُ الموظّف فوق ذلك في `branchProblem`. */
async function appointmentBranchesFor(patient: { id: number; branchId: number }, caseBranchId: number | null): Promise<number[]> {
  if (caseBranchId) return [caseBranchId];
  const shared = await sharedBranchIdsOf(patient.id);
  return Array.from(new Set([Number(patient.branchId), ...shared].filter((b) => Number.isInteger(b) && b > 0)));
}

/** ما يُقترح ترتيبُه للبكج: قسمُ العلاج الطبيعيّ وفروعُه، والباقي مدفوعاً ومهدى بعد ما أخذه الطابورُ القائم (`physio_queue.ts`). */
async function seriesBaseTx(ex: any, patient: { id: number; branchId: number }) {
  const q = await physioQueueTx(ex, patient.id);
  if (!q) return null;
  return { caseId: q.caseId, caseClosed: q.caseClosed, branchIds: await appointmentBranchesFor(patient, q.caseBranchId),
    paidRemaining: q.paidRemaining, giftRemaining: q.giftRemaining, queued: q.queue.length, toSchedule: toScheduleOf(q),
    //  «تعديل ترتيب المواعيد»: الطابورُ القائم بأوقاته (تُفتح النافذةُ عليه) وما يتّسع له إعادةُ بنائه.
    queuedItems: q.queue.map((r) => { const p = baghdadParts(new Date(r.scheduledAt)); return { id: r.id, scheduledAt: r.scheduledAt, date: p.ymd, time: p.hhmm, sessionPay: r.pay, storedPay: r.current, branchId: r.branchId, patientNote: r.patientNote, stamp: queueStamp(r) }; }),
    rescheduleCapacity: rescheduleCapacityOf(q) };
}

/** بصمةُ موعدٍ في الطابور كما رآه الموظّف — وقتُه وفرعُه وملاحظتُه: زميلٌ غيّر أحدَها بعد فتح النافذة ⟵ ٤٠٩ لا كتابةٌ فوقه (المراجعةُ المستقلّة). */
const queueStamp = (r: { scheduledAt: string; branchId: number; patientNote: string | null }): string =>
  `${new Date(r.scheduledAt).getTime()}|${r.branchId}|${r.patientNote ?? ""}`;

/** سببُ إلغاء ما زاد وتعديلِ ما نُقل عند «تعديل ترتيب المواعيد». */
const SERIES_RESCHEDULE_REASON = "أُعيد ترتيب مواعيد البكج";

/** يعيد فرزَ الطابور ويكتب سطرَ تدقيقٍ لكلّ موعدٍ تغيّر فرزُه. المُنادي يحمل قفلَ المريض. */
async function relabelWithAuditTx(tx: any, req: Request, patientId: number, branchId: number, exclude: readonly number[] = []): Promise<Map<number, string | null>> {
  const changed = await relabelPhysioQueueTx(tx, patientId);
  for (const c of changed.filter((x) => !exclude.includes(x.id))) {
    await logAudit({ tx, entityType: "appointment", entityId: c.id, action: "session_pay", branchId,
      oldValues: { sessionPay: c.from }, newValues: { sessionPay: c.to }, notes: "فرزُ جلسات البكج بترتيب الزمن (المدفوعُ أوّلاً)", ...auditBase(req) });
  }
  return new Map(changed.map((c) => [c.id, c.to]));
}

interface AppointmentRules { department: string; branches: number[] }
interface AppointmentInput { branchId: number; scheduledAt: Date; kind: string; kindNote: string | null; patientNote: string | null }
function parseWhen(body: any, cur: any | null): Date | null {
  if (body?.date !== undefined || body?.time !== undefined) {
    //  في التعديل: الناقصُ منهما من الموعد الحاليّ (تغييرُ الساعة وحدها).
    const was = cur ? baghdadParts(new Date(cur.scheduled_at)) : null;
    return baghdadMoment(body?.date ?? was?.ymd, body?.time ?? was?.hhmm);
  }
  if (typeof body?.scheduledAt === "string") { const d = new Date(body.scheduledAt); return Number.isNaN(d.getTime()) ? null : d; }
  return null;
}

const staffAppointmentSelect = sql`
  SELECT a.*, b.name AS branch_name, p.name AS patient_name, p.patient_code, p.phone AS patient_phone,
         cu.display_name AS created_by_name, uu.display_name AS updated_by_name,
         rs.enabled AS rs_enabled, rs.rules AS rs_rules, (rs.patient_id IS NOT NULL) AS rs_has,
         (SELECT COALESCE(json_agg(x.rule_key ORDER BY x.rule_key), '[]'::json) FROM patient_appointment_reminder_sends x
           WHERE x.appointment_id = a.id AND x.scheduled_at = a.scheduled_at AND NOT x.skipped) AS sent_rule_keys
    FROM patient_appointments a
    JOIN patients p ON p.id = a.patient_id
    LEFT JOIN branches b ON b.id = a.branch_id
    LEFT JOIN patient_reminder_settings rs ON rs.patient_id = a.patient_id
    LEFT JOIN system_users cu ON cu.id = a.created_by
    LEFT JOIN system_users uu ON uu.id = a.updated_by`;
function staffAppointmentOf(r: any) {
  const at = new Date(r.scheduled_at);
  const p = baghdadParts(at);
  const dep = String(r.department);
  const st = String(r.status);
  return {
    id: Number(r.id), patientId: Number(r.patient_id), patientName: r.patient_name, patientCode: r.patient_code ?? null, patientPhone: r.patient_phone ?? null,
    caseId: r.case_id == null ? null : Number(r.case_id), branchId: Number(r.branch_id), branchName: r.branch_name ?? null,
    department: dep, departmentLabel: isAppointmentDepartment(dep) ? APPOINTMENT_DEPARTMENT_LABELS[dep] : dep,
    kind: String(r.kind), kindNote: r.kind_note ?? null, title: appointmentKindText(String(r.kind), r.kind_note ?? null, r.session_pay ?? null), sessionPay: r.session_pay ?? null,
    scheduledAt: at.toISOString(), day: p.ymd, time: p.hhmm, time12: p.time12, weekday: p.weekday,
    patientNote: r.patient_note ?? null, status: st, statusLabel: isAppointmentStatus(st) ? APPOINTMENT_STATUS_LABELS[st] : st,
    statusReason: r.status_reason ?? null, createdByName: r.created_by_name ?? null, createdAt: new Date(r.created_at).toISOString(),
    updatedByName: r.updated_by_name ?? null,
    reminders: appointmentReminderView(r),
  };
}

/** **تذكيراتُ الموعد للموظّف** (§4.iu): مصدرُها (الافتراضيّ · إعدادُ المريض · هذا الموعد)، وقواعدُه، ولحظاتُ إطلاقها. */
function appointmentReminderView(r: any) {
  const override = r.reminder_rules ?? null;
  const setting = r.rs_has ? { enabled: r.rs_enabled !== false, rules: r.rs_rules } : null;
  const resolved = resolveReminderRules(setting, override);
  const plan = reminderPlan(resolved.rules, new Date(r.scheduled_at));
  //  ما أُرسل لوقت الموعد الحاليّ (لا ما تُخطّي) — ومعه العمودان القديمان: نافذةُ الموعد تقول «أُرسل» كنافذة المريض.
  const sent = new Set<string>(Array.isArray(r.sent_rule_keys) ? r.sent_rule_keys.map(String) : []);
  if (r.reminded_day_before_at) sent.add(LEGACY_DAY_BEFORE_KEY);
  if (r.reminded_same_day_at) sent.add(LEGACY_SAME_DAY_KEY);
  return {
    mode: override == null ? "inherit" : (Array.isArray(override) && override.length === 0 ? "none" : "custom"),
    source: resolved.source, off: resolved.off,
    rules: override == null ? null : resolved.rules,
    effective: resolved.rules,
    //  ما يرثه الموعدُ لو عاد «كإعداد المريض» — يُعرض في النافذة أيّاً كان وضعُه الآن.
    patientEffective: resolveReminderRules(setting, null).rules,
    sentKeys: Array.from(sent).sort(),
    times: plan.map((x) => ({ key: x.key, at: x.at.toISOString(), label: reminderMomentLabel(x.at) })),
  };
}

const auditBase = (req: Request) => {
  const s = sessionOf(req);
  return { userId: s?.userId ?? null, userName: s?.displayName ?? null, ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null };
};

/** وضعُ إعداد المريض للتدقيق والمقارنة: «default» · «off» · «custom» بقواعده. */
function settingMode(row: { enabled: boolean; rules: unknown } | null): { mode: "default" | "off" | "custom"; rules: ReminderRule[] | null } {
  if (!row) return { mode: "default", rules: null };
  if (!row.enabled) return { mode: "off", rules: null };
  if (row.rules == null) return { mode: "default", rules: null };
  const p = parseReminderRules(row.rules, { allowAt: false });
  const rules = "rules" in p ? p.rules : [];
  return rules.length ? { mode: "custom", rules } : { mode: "off", rules: null };
}

/** **ما تعرضه نافذةُ «إعدادات التذكير»**: الإعدادُ، والافتراضيّ، ومَن غيّره ومتى، والمواعيدُ القادمة بتذكيراتها وما أُرسل منها. */
async function reminderSettingsView(patientId: number) {
  const [row] = await rowsOf(db as any, sql`SELECT enabled, rules, updated_by_name, updated_at FROM patient_reminder_settings WHERE patient_id = ${patientId}`);
  const mode = settingMode(row ?? null);
  const up = await rowsOf(db as any, sql`${staffAppointmentSelect}
     WHERE a.patient_id = ${patientId} AND a.status = 'scheduled' AND a.scheduled_at > ${portalNow()} ORDER BY a.scheduled_at, a.id LIMIT 5`);
  return {
    mode: mode.mode, rules: mode.rules, defaults: DEFAULT_REMINDER_RULES,
    updatedByName: row?.updated_by_name ?? null, updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    upcoming: up.map((r) => { const a = staffAppointmentOf(r); return { ...a, sentKeys: a.reminders.sentKeys }; }),
  };
}

export const APPOINTMENT_NOT_ELIGIBLE_MESSAGE = "المريض لم يشترِ شيئاً بعد — المواعيدُ لمن اشترى جهازاً أو جلسات";

export function registerPatientPortalRoutes(app: Express, isAuthenticated: any) {
  // ══════════════════════════════════════ للمريض ══════════════════════════════════════
  app.use("/api/portal", (req: Request, res: Response, next) => {
    if (req.method !== "GET" && req.method !== "HEAD" && portalCrossSite(req)) {
      return res.status(403).json({ error: "cross_site", message: "طلبٌ من موقعٍ آخر" });
    }
    next();
  });

  app.post("/api/portal/login", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    //  JSON وحده — نموذجُ HTML من موقعٍ آخر (بلا طلبٍ تمهيديّ) لا يصل.
    if (!req.is("application/json")) return res.status(415).json({ error: "json_required", message: "طلبٌ غير صالح" });
    try {
      const now = portalNow();
      const body = req.body ?? {};
      const phone = normalizePhone(typeof body.phone === "string" ? body.phone : "");
      const e164 = phone.ok ? phone.e164 : null;
      const phoneKey = phoneAttemptKey(e164 ?? `raw:${digitsOnly(String(body.phone ?? "")).slice(0, 20)}`);
      const ipKey = ipAttemptKey(String(req.ip ?? "unknown"));
      //  **المحاولةُ تُحجز قبل فحص الكود** (ذرّياً) — دفعةُ طلباتٍ متزامنة لا تتجاوز الحدَّ، والنجاحُ يردّها.
      const slot = await reserveAttemptSlot({ phone: phoneKey, ip: ipKey }, now);
      if ("waitSec" in slot) return res.status(429).json({ error: "portal_login_locked", message: PORTAL_LOGIN_LOCKED_MESSAGE, retryAfterSec: slot.waitSec });

      const code = normalizePortalCode(body.code);
      const nameKey = portalNameKey(typeof body.name === "string" ? body.name : "");
      let done: { token: string; patientId: number } | null = null;
      if (e164 && code && nameKey) {
        const matches = (await loginCandidatesTx(null, e164)).filter((c) => portalNameKey(c.name) === nameKey);
        for (const m of matches) {
          done = await db.transaction(async (tx) => {
            //  الكودُ يُقرأ مقفولاً: دخولان بالكود نفسِه في اللحظة نفسِها — الأوّلُ وحده ينجح (الكودُ لمرّةٍ واحدة).
            await ensurePortalCodeTx(tx as any, m.id);
            const [acc] = await rowsOf<{ code: string }>(tx as any, sql`SELECT code FROM patient_portal_access WHERE patient_id = ${m.id} FOR UPDATE`);
            if (!acc || acc.code !== code) return null;
            if (!(await isPortalEligibleTx(tx as any, m.id))) return null;
            await rotatePortalCodeTx(tx as any, m.id, null);
            const label = deviceLabelFromUa(req.get("user-agent"));
            const dev = await createDeviceTx(tx as any, m.id, label);
            await refundAttemptSlotTx(tx as any, { phone: phoneKey, ip: ipKey });
            await logAudit({
              tx, entityType: "patient", entityId: m.id, action: "portal_login", userId: null, userName: null,
              newValues: { deviceId: dev.id, label }, ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
            });
            return { token: dev.token, patientId: m.id };
          });
          if (done) break;
        }
      }
      if (done) {
        setPortalCookie(res, done.token);
        //  الكودُ تبدّل وجهازٌ دخل: ملفُّ المريض المفتوح عند الاستقبال يتحدّث (وإلّا قرأ للعائلة كوداً مستعمَلاً).
        notifyChange(null, { topics: ["patients"] });
        return res.json({ ok: true, patientId: done.patientId });
      }
      //  **رسالةٌ واحدة** لا تقول أيَّ حقلٍ أخطأ — والمحاولاتُ الباقيةُ على هذا الرقم.
      //  الفشلُ عُدَّ عند الحجز؛ وإن بلغ الحدَّ بهذه المحاولة فالإيقافُ من الآن.
      if (slot.lockedUntil) {
        return res.status(429).json({ error: "portal_login_locked", message: PORTAL_LOGIN_LOCKED_MESSAGE,
          retryAfterSec: Math.ceil((slot.lockedUntil.getTime() - now.getTime()) / 1000) });
      }
      return res.status(401).json({ error: "portal_login_failed", message: PORTAL_LOGIN_FAILED_MESSAGE, attemptsLeft: slot.phone.left });
    } catch {
      console.error("[portal] login failed");
      return res.status(500).json({ error: "failed", message: "تعذّر الدخول — حاول بعد قليل" });
    }
  });

  app.get("/api/portal/me", requirePortalDevice, async (req: Request, res: Response) => {
    try {
      const auth = portalOf(req);
      const family = await familyOfTx(null, auth.patientId);
      const wanted = req.query.patientId === undefined ? auth.patientId : idParam(String(req.query.patientId));
      if (wanted == null || !family.some((f) => f.id === wanted)) return res.status(403).json({ error: "forbidden", message: "هذا الملفّ غير متاح" });
      const selected = await portalSelectedView(wanted);
      if (!selected) return res.status(403).json({ error: "forbidden", message: "هذا الملفّ غير متاح" });
      const self = family.find((f) => f.id === auth.patientId)!;
      const [push] = await rowsOf(db as any, sql`SELECT 1 FROM patient_push_subscriptions WHERE device_id = ${auth.deviceId} LIMIT 1`);
      return res.json({
        self: { id: self.id, name: self.name },
        family: family.map((f) => ({ id: f.id, name: f.name, code: f.patientCode, relation: f.relation })),
        selectedId: wanted,
        selected,
        unread: await unreadCount(family.map((f) => f.id)),
        push: { subscribed: Boolean(push) },
      });
    } catch {
      console.error("[portal] me failed");
      return res.status(500).json({ error: "failed", message: "تعذّر تحميل الملفّ" });
    }
  });

  const familyIds = async (req: Request) => (await familyOfTx(null, portalOf(req).patientId)).map((f) => f.id);

  app.get("/api/portal/inbox", requirePortalDevice, async (req: Request, res: Response) => {
    try {
      const fam = await familyOfTx(null, portalOf(req).patientId);
      if (!fam.length) return res.json({ items: [], unread: 0 });
      const ids = fam.map((f) => f.id);
      const raw = await rowsOf(db as any, sql`
        SELECT id, patient_id, kind, text, appointment_id, created_at, read_at, dedupe_key FROM patient_inbox
         WHERE patient_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
         ORDER BY created_at DESC, id DESC LIMIT 200`);
      //  **رسالةُ المالك الجماعية مرّةً واحدة** (§4.il، مراجعةُ Codex على #889): صفٌّ لكلّ فردٍ من العائلة يُطوى هنا — مقروءةٌ إن قُرئت صفوفُها كلُّها.
      const groups = new Map<string, any>();
      const items: any[] = [];
      for (const r of raw) {
        const g = broadcastGroupOf(r.dedupe_key);
        if (!g) { items.push(r); continue; }
        const first = groups.get(g);
        if (!first) { groups.set(g, r); items.push(r); continue; }
        if (r.read_at == null) first.read_at = null;
      }
      items.splice(100);
      const nameOf = new Map(fam.map((f) => [f.id, f.name]));
      return res.json({
        items: items.map((r: any) => ({
          id: Number(r.id), patientId: Number(r.patient_id), patientName: nameOf.get(Number(r.patient_id)) ?? null, kind: r.kind, text: r.text,
          appointmentId: r.appointment_id == null ? null : Number(r.appointment_id), createdAt: new Date(r.created_at).toISOString(), read: r.read_at != null,
        })),
        unread: await unreadCount(ids),
      });
    } catch {
      return res.status(500).json({ error: "failed" });
    }
  });

  app.post("/api/portal/inbox/read-all", requirePortalDevice, async (req: Request, res: Response) => {
    const ids = await familyIds(req);
    if (ids.length) {
      await db.execute(sql`UPDATE patient_inbox SET read_at = ${portalNow()}
        WHERE read_at IS NULL AND patient_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
    }
    return res.json({ ok: true });
  });

  app.post("/api/portal/inbox/:id/read", requirePortalDevice, async (req: Request, res: Response) => {
    const id = idParam(req.params.id);
    if (id == null) return res.status(400).json({ error: "bad_id" });
    const ids = await familyIds(req);
    if (!ids.length) return res.status(404).json({ error: "not_found" });
    const r = await rowsOf(db as any, sql`UPDATE patient_inbox SET read_at = COALESCE(read_at, ${portalNow()})
      WHERE id = ${id} AND patient_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) RETURNING id, dedupe_key`);
    if (!r.length) return res.status(404).json({ error: "not_found" });
    //  ورسالةُ المالك الجماعية تُقرأ بصفوفها في العائلة كلِّها (تُطوى صفّاً واحداً في الصندوق).
    const g = broadcastGroupOf(r[0].dedupe_key);
    if (g) await db.execute(sql`UPDATE patient_inbox SET read_at = COALESCE(read_at, ${portalNow()})
      WHERE dedupe_key LIKE ${g + ":%"} AND patient_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
    return res.json({ ok: true });
  });

  app.get("/api/portal/push/public-key", requirePortalDevice, async (_req: Request, res: Response) => {
    try { return res.json({ publicKey: (await getVapidKeys()).publicKey }); } catch { return res.status(503).json({ error: "unavailable" }); }
  });

  app.post("/api/portal/push/subscribe", requirePortalDevice, async (req: Request, res: Response) => {
    const s = parsePushSubscription(req.body);
    if ("error" in s) return res.status(400).json({ error: "bad_subscription", message: s.error });
    const deviceId = portalOf(req).deviceId;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        INSERT INTO patient_push_subscriptions (device_id, endpoint, p256dh, auth, created_at)
        VALUES (${deviceId}, ${s.endpoint}, ${s.keys.p256dh}, ${s.keys.auth}, ${portalNow()})
        ON CONFLICT (endpoint) DO UPDATE SET device_id = EXCLUDED.device_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, failures = 0`);
      //  **والعنوانُ يترك حسابَ الموظّف على المتصفّح نفسِه** (العاملُ والمفتاحُ واحدان): الأحدثُ تفعيلاً يأخذه.
      await tx.execute(sql`DELETE FROM staff_push_subscriptions WHERE endpoint = ${s.endpoint}`);
      //  الجهازُ متصفّحٌ واحد: اشتراكٌ واحد له.
      await tx.execute(sql`DELETE FROM patient_push_subscriptions WHERE device_id = ${deviceId} AND endpoint <> ${s.endpoint}`);
    });
    return res.json({ ok: true });
  });

  app.post("/api/portal/push/unsubscribe", requirePortalDevice, async (req: Request, res: Response) => {
    const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : null;
    const deviceId = portalOf(req).deviceId;
    if (endpoint) await db.execute(sql`DELETE FROM patient_push_subscriptions WHERE device_id = ${deviceId} AND endpoint = ${endpoint}`);
    else await db.execute(sql`DELETE FROM patient_push_subscriptions WHERE device_id = ${deviceId}`);
    return res.json({ ok: true });
  });

  app.post("/api/portal/logout", requirePortalDevice, async (req: Request, res: Response) => {
    const auth = portalOf(req);
    await revokeDeviceTx(null, auth.deviceId, null, "logout");
    clearPortalCookie(res);
    return res.json({ ok: true });
  });

  // ══════════════════════════════════════ للموظّف ══════════════════════════════════════
  app.get("/api/patients/:patientId/portal", isAuthenticated, async (req: Request, res: Response) => {
    try {
      //  مَن حفظ الشراءَ للتوّ يرى نافذةَ «نزّل التطبيق للمريض» ولو لم يكن من حرّاس الملفّ (المحاسبُ يبيع الجزء — §4.go):
      //  إذنٌ قصير لهذا الموظّف وهذا المريض وحدهما، يكتبه الخادمُ مع ترويسة الدعوة.
      const sx = sessionOf(req);
      const pidParam = idParam(req.params.patientId);
      let patient: { id: number; branchId: number } | null = null;
      if (pidParam != null && hasInviteGrant(sx?.userId, pidParam)) {
        const gp: any = await storage.getPatient(pidParam);
        if (gp && !gp.deletedAt) patient = { id: gp.id, branchId: gp.branchId };
      }
      if (!patient) patient = await resolvePatient(req as any, res);
      if (!patient) return;
      const p: any = await storage.getPatient(patient.id);
      const eligible = !p?.deletedAt && (await isPortalEligibleTx(null, patient.id));
      const s = sessionOf(req);
      const code = eligible ? await ensurePortalCodeTx(null, patient.id, s?.userId ?? null) : null;
      const devices = eligible ? await listActiveDevices(patient.id) : [];
      return res.json({
        //  **`portalCode` لا `code`**: الاسمُ في `REDACTED_LOG_KEYS` فلا يُكتب الكودُ في سجلّ الطلبات.
        eligible, portalCode: code, url: portalUrl(), name: p?.name ?? null, phone: p?.phone ?? null,
        devices, activeDevices: devices.length,
      });
    } catch {
      console.error("[portal] staff info failed");
      return res.status(500).json({ message: "تعذّر قراءة بوابة المريض" });
    }
  });

  app.post("/api/patients/:patientId/portal/code", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await resolvePatient(req as any, res);
      if (!patient) return;
      if (!(await isPortalEligibleTx(null, patient.id))) return res.status(409).json({ message: "التطبيق يُفعَّل بعد الشراء" });
      const s = sessionOf(req);
      const code = await db.transaction(async (tx) => {
        const c = await rotatePortalCodeTx(tx as any, patient.id, s?.userId ?? null);
        await logAudit({ tx, entityType: "patient", entityId: patient.id, action: "portal_code_rotated", branchId: patient.branchId, ...auditBase(req) });
        return c;
      });
      return res.json({ portalCode: code });
    } catch {
      return res.status(500).json({ message: "تعذّر إصدار كود جديد" });
    }
  });

  app.post("/api/patients/:patientId/portal/devices/:deviceId/revoke", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await resolvePatient(req as any, res);
      if (!patient) return;
      const deviceId = idParam(req.params.deviceId);
      if (deviceId == null) return res.status(400).json({ message: "معرّف جهاز غير صالح" });
      const s = sessionOf(req);
      const ok = await db.transaction(async (tx) => {
        const [d] = await rowsOf(tx as any, sql`SELECT id FROM patient_portal_devices WHERE id = ${deviceId} AND patient_id = ${patient.id} FOR UPDATE`);
        if (!d) return null;
        const changed = await revokeDeviceTx(tx as any, deviceId, s?.userId ?? null, "staff");
        if (changed) {
          await logAudit({ tx, entityType: "patient", entityId: patient.id, action: "portal_device_revoked", branchId: patient.branchId,
            newValues: { deviceId }, ...auditBase(req) });
        }
        return changed;
      });
      if (ok === null) return res.status(404).json({ message: "الجهاز غير موجود" });
      return res.json({ ok: true, changed: ok });
    } catch {
      return res.status(500).json({ message: "تعذّر إخراج الجهاز" });
    }
  });

  // ── المواعيد ──
  app.get("/api/patients/:patientId/appointments", isAuthenticated, async (req: Request, res: Response) => {
    const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
    if (!patient) return;
    const rs = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.patient_id = ${patient.id} ORDER BY a.scheduled_at DESC, a.id DESC LIMIT 200`);
    return res.json({ appointments: rs.map(staffAppointmentOf) });
  });

  //  ما تعرضه نافذةُ «تحديد موعد»: لكلّ قسمٍ مفتوح فروعُه وأنواعُه، و«عام» — من القاعدة نفسِها التي يحرس بها الخادمُ الحفظ.
  app.get("/api/patients/:patientId/appointment-options", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      const cases = await rowsOf(db as any, sql`
        SELECT id, case_type, branch_id, status FROM patient_cases WHERE patient_id = ${patient.id} ORDER BY id`);
      const options: { value: string; caseId: number | null; department: string; label: string; closed: boolean; branchIds: number[]; kinds: readonly string[] }[] = [];
      for (const c of cases) {
        if (!isAppointmentDepartment(c.case_type) || c.case_type === "general") continue;
        options.push({ value: `case:${c.id}`, caseId: Number(c.id), department: String(c.case_type),
          label: `قسم ${APPOINTMENT_DEPARTMENT_LABELS[c.case_type as keyof typeof APPOINTMENT_DEPARTMENT_LABELS]}`, closed: c.status === "closed",
          branchIds: await appointmentBranchesFor(patient, c.branch_id != null ? Number(c.branch_id) : null), kinds: appointmentKindsFor(c.case_type) });
      }
      options.push({ value: "general", caseId: null, department: "general", label: "عام (بلا قسم)", closed: false,
        branchIds: await appointmentBranchesFor(patient, null), kinds: appointmentKindsFor("general") });
      return res.json({ options });
    } catch {
      console.error("[portal] appointment options failed");
      return res.status(500).json({ message: "تعذّر قراءة أقسام المريض" });
    }
  });

  //  **مواعيدُ البكج** (قراراتُ المالك ٢٠٢٦-١٢-٠٣): ما يُقترح ترتيبُه — الموظّفُ يرى الجدولَ ويصادق أو يغيّر قبل أيّ حفظ.
  app.get("/api/patients/:patientId/session-series-options", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      const base = await seriesBaseTx(db as any, patient);
      if (!base) return res.status(404).json({ message: "لا قسمَ علاجٍ طبيعيّ لهذا المريض" });
      //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — اسمُ المريض في النافذة التي تُفتح بعد الشراء (كانت بلا اسم).
      return res.json({ ...base, patientName: patient.name, patientCode: patient.patientCode });
    } catch {
      console.error("[portal] series options failed");
      return res.status(500).json({ message: "تعذّر قراءة جلسات المريض" });
    }
  });

  app.post("/api/patients/:patientId/appointments/series", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      const s = sessionOf(req);
      const body = req.body ?? {};
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) return res.status(400).json({ message: "لا مواعيد للحفظ" });
      if (items.length > SERIES_MAX) return res.status(400).json({ message: `أكثرُ ما يُرتَّب مرّةً واحدة ${SERIES_MAX} موعداً` });
      const branchId = Number(body.branchId);
      if (!Number.isInteger(branchId) || branchId <= 0) return res.status(400).json({ message: "اختر الفرع" });
      const bp = await branchProblem(s, branchId);
      if (bp) return res.status(bp.status).json({ message: bp.message });
      const patientNote = body.patientNote === undefined ? null : textOrNull(body.patientNote, APPOINTMENT_PATIENT_NOTE_MAX);
      if (patientNote === undefined) return res.status(400).json({ message: `ملاحظة المريض حتى ${APPOINTMENT_PATIENT_NOTE_MAX} حرف` });
      //  كلُّ موعدٍ يومٌ وساعةٌ صحيحان في المستقبل، بلا تكرار.
      //  **«تعديل ترتيب المواعيد»** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — للاستقبال والمدير والمسؤول، لا المريض): `replace` = الطابورُ القائم كما رآه الموظّف
      //  (`[{ id, stamp }]`) — يُعاد بناؤه كلُّه بالجدول الجديد: تُنقل مواعيدُه في مكانها (بترتيب الزمن) وما زاد منها يُلغى وما نقص يُضاف.
      //  ولا يُقبل إن تغيّر الطابورُ بعد فتح النافذة — موعدٌ أُضيف أو أُلغي أو حضر أو غيّر زميلٌ وقتَه أو فرعَه أو ملاحظتَه.
      const replace = body.replace !== undefined;
      const seenQueue: { id: number; stamp: string }[] = replace && Array.isArray(body.replace)
        ? body.replace.map((x: any) => ({ id: Number(x?.id), stamp: typeof x?.stamp === "string" ? x.stamp : "" })) : [];
      if (replace && (!Array.isArray(body.replace) || seenQueue.length === 0 || seenQueue.some((x) => !Number.isInteger(x.id) || x.id <= 0 || !x.stamp)
        || new Set(seenQueue.map((x) => x.id)).size !== seenQueue.length))
        return res.status(400).json({ message: "المواعيد المراد تعديلها غير صالحة" });
      //  في التعديل: بلا `patientNote` تبقى ملاحظةُ كلّ موعدٍ له (المراجعةُ المستقلّة)، وما يُضاف بلا ملاحظة.
      const keepNotes = replace && body.patientNote === undefined;
      const moments: Date[] = [];
      for (const it of items) {
        const at = baghdadMoment(it?.date, it?.time);
        if (!at) return res.status(400).json({ message: "يومٌ أو ساعةٌ غير صالحة في الجدول" });
        if (at.getTime() <= portalNow().getTime()) return res.status(400).json({ message: "في الجدول موعدٌ في وقتٍ مضى" });
        if (moments.some((m) => m.getTime() === at.getTime())) return res.status(400).json({ message: "موعدان في الوقت نفسِه" });
        if (it?.sessionPay !== undefined && !isSessionPay(it.sessionPay)) return res.status(400).json({ message: "فرزُ الجلسة غير صالح" });
        moments.push(at);
      }
      const out = await db.transaction(async (tx) => {
        //  قفلُ المريض: جدولان متزامنان لا يرتّبان الجلساتِ نفسَها مرّتين.
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        const base = await seriesBaseTx(tx as any, patient);
        if (!base) return { status: 404, message: "لا قسمَ علاجٍ طبيعيّ لهذا المريض" };
        if (base.caseClosed) return { status: 409, message: "قسمُ العلاج الطبيعيّ مغلق" };
        if (!base.branchIds.includes(branchId)) return { status: 400, message: APPOINTMENT_BRANCH_NOT_PATIENTS };
        //  الطابورُ القائم يُطابَق بما رآه الموظّف — موعدٌ أُضيف أو أُلغي أو حضر بعد فتح النافذة ⟵ ٤٠٩.
        const queuedNow = base.queuedItems;
        if (replace) {
          const key = (xs: { id: number; stamp: string }[]) => xs.map((x) => `${x.id}@${x.stamp}`).sort().join(",");
          if (key(seenQueue) !== key(queuedNow)) return { status: 409, message: "تغيّرت مواعيد المريض بعد فتح النافذة — أغلقها وافتحها ثانيةً" };
          //  **ولا يمسّ موعداً في فرعٍ خارج فروع الموظّف** — نقلاً أو إلغاءً — كتعديل الموعد الواحد وحالته (المراجعةُ المستقلّة).
          if (!s.isAdmin && queuedNow.some((r) => !branchesOf(s).includes(Number(r.branchId))))
            return { status: 403, message: "بين مواعيد المريض موعدٌ في فرعٍ خارج فروعك — يعدّله فرعُه أو المسؤول" };
        }
        const cap = replace ? base.rescheduleCapacity : base.toSchedule;
        const left = cap.paid + cap.gift;
        if (moments.length > left) return { status: 409, message: replace
          ? `الجلسات الباقية ${left} (${cap.paid} مدفوعة و${cap.gift} مهداة) — حدِّث النافذة`
          : `الباقي بلا موعد ${left} جلسة (${base.toSchedule.paid} مدفوعة و${base.toSchedule.gift} مهداة) — حدِّث النافذة` };
        const order = [...moments].sort((a, b) => a.getTime() - b.getTime());
        const seriesKey = randomUUID();
        const now = portalNow();
        const ids: number[] = [];
        const moved: number[] = [];
        //  التعديلُ في المكان: أوّلُ القائم بالزمن يأخذ أوّلَ الجديد — والتذكيرُ يُعاد تسليحُه لما تغيّر وقتُه (كتعديل الموعد الواحد).
        const reuse = replace ? queuedNow.slice(0, order.length) : [];
        for (let k = 0; k < reuse.length; k++) {
          const r = reuse[k], m = order[k];
          const [locked] = await rowsOf(tx as any, sql`SELECT * FROM patient_appointments WHERE id = ${r.id} FOR UPDATE`);
          const timeChanged = new Date(locked.scheduled_at).getTime() !== m.getTime();
          const re = reminderResetAfterReschedule(m, now);
          const dayBefore = timeChanged ? (re.dayBeforeServed ? now : null) : (locked.reminded_day_before_at ?? null);
          const sameDay = timeChanged ? (re.sameDayServed ? now : null) : (locked.reminded_same_day_at ?? null);
          await tx.execute(sql`
            UPDATE patient_appointments SET branch_id = ${branchId}, scheduled_at = ${m}, patient_note = ${keepNotes ? (locked.patient_note ?? null) : patientNote}, series_key = ${seriesKey},
                   updated_by = ${s.userId}, updated_at = ${now}, reminded_day_before_at = ${dayBefore}, reminded_same_day_at = ${sameDay},
                   reminders_armed_at = ${timeChanged ? now : (locked.reminders_armed_at ?? null)},
                   reminder_arms = ${timeChanged ? null : (locked.reminder_arms == null ? null : JSON.stringify(locked.reminder_arms))}::jsonb
             WHERE id = ${r.id}`);
          moved.push(r.id);
        }
        //  وما زاد من القائم على الجدول الجديد يُلغى بسببٍ مكتوب (بلا إشعار إلغاءٍ لكلٍّ منها — الإشعارُ الواحد يكفي).
        const dropped = replace ? queuedNow.slice(order.length) : [];
        for (const r of dropped) {
          await tx.execute(sql`UPDATE patient_appointments SET status = 'cancelled', status_reason = ${SERIES_RESCHEDULE_REASON}, updated_by = ${s.userId}, updated_at = ${now} WHERE id = ${r.id}`);
          await logAudit({ tx, entityType: "appointment", entityId: r.id, action: "status", branchId: r.branchId,
            oldValues: { status: "scheduled" }, newValues: { status: "cancelled", reason: SERIES_RESCHEDULE_REASON, seriesKey }, ...auditBase(req) });
        }
        for (const m of order.slice(reuse.length)) {
          const [row] = await rowsOf(tx as any, sql`
            INSERT INTO patient_appointments (patient_id, case_id, branch_id, department, kind, kind_note, scheduled_at, patient_note, status, created_by, created_at, session_pay, series_key)
            VALUES (${patient.id}, ${base.caseId}, ${branchId}, 'physiotherapy', 'physio_session', NULL, ${m}, ${patientNote}, 'scheduled', ${s.userId}, ${now}, NULL, ${seriesKey})
            RETURNING id`);
          ids.push(Number(row.id));
        }
        //  **الفرزُ بالطابور كلِّه** (مراجعةُ الفرع): المدفوعُ الباقي لأوائل المواعيد القادمة بالزمن — الجديدةِ والقائمة — ثمّ المهدى.
        const relabeled = await relabelPhysioQueueTx(tx as any, patient.id);
        const labels = await rowsOf<{ id: number; session_pay: string | null; scheduled_at: string }>(tx as any, sql`
          SELECT id, session_pay, scheduled_at FROM patient_appointments WHERE series_key = ${seriesKey} ORDER BY scheduled_at, id`);
        const before = new Map(reuse.map((r) => [r.id, r]));
        for (const l of labels.filter((x) => before.has(Number(x.id)))) {
          const was = before.get(Number(l.id))!;
          await logAudit({ tx, entityType: "appointment", entityId: Number(l.id), action: "update", branchId,
            oldValues: { branchId: was.branchId, scheduledAt: was.scheduledAt, patientNote: was.patientNote, sessionPay: was.storedPay },
            newValues: { branchId, scheduledAt: new Date(l.scheduled_at).toISOString(), patientNote: keepNotes ? was.patientNote : patientNote, sessionPay: l.session_pay, seriesKey, seriesSize: order.length },
            notes: SERIES_RESCHEDULE_REASON, ...auditBase(req) });
        }
        for (const l of labels.filter((x) => !before.has(Number(x.id)))) {
          await logAudit({ tx, entityType: "appointment", entityId: Number(l.id), action: "create", branchId,
            newValues: { patientId: patient.id, caseId: base.caseId, branchId, department: "physiotherapy", kind: "physio_session", sessionPay: l.session_pay,
              scheduledAt: new Date(l.scheduled_at).toISOString(), patientNote, seriesKey, seriesSize: order.length }, ...auditBase(req) });
        }
        //  وما تغيّر فرزُه من المواعيد القائمة يُدقَّق.
        for (const c of relabeled.filter((x) => !ids.includes(x.id) && !moved.includes(x.id))) {
          await logAudit({ tx, entityType: "appointment", entityId: c.id, action: "session_pay", branchId,
            oldValues: { sessionPay: c.from }, newValues: { sessionPay: c.to }, notes: "فرزُ جلسات البكج بترتيب الزمن (المدفوعُ أوّلاً)", ...auditBase(req) });
        }
        const push = await appointmentSeriesNoticeTx(tx as any, seriesKey, { rescheduled: replace });
        return { ids: [...moved, ...ids], push, replaced: replace };
      });
      if ("status" in out) return res.status(out.status as number).json({ message: out.message });
      firePortalPush(out.push);
      const rs = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.id IN (${sql.join(out.ids.map((i) => sql`${i}`), sql`, `)}) ORDER BY a.scheduled_at, a.id`);
      return res.status(out.replaced ? 200 : 201).json({ appointments: rs.map(staffAppointmentOf), count: out.ids.length, rescheduled: out.replaced });
    } catch {
      console.error("[portal] appointment series failed");
      return res.status(500).json({ message: "تعذّر حفظ المواعيد" });
    }
  });

  app.post("/api/patients/:patientId/appointments", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      const s = sessionOf(req);
      const body = req.body ?? {};
      //  القسمُ من حالة المريض إن ذُكرت، وإلّا المختار، و«عام» افتراضاً — وهو يحكم الفرعَ والنوع.
      let caseId: number | null = null;
      let caseBranchId: number | null = null;
      let department = "general";
      if (body.caseId !== undefined && body.caseId !== null) {
        const cid = Number(body.caseId);
        const [c] = Number.isInteger(cid) ? await rowsOf(db as any, sql`SELECT id, case_type, branch_id FROM patient_cases WHERE id = ${cid} AND patient_id = ${patient.id}`) : [];
        if (!c) return res.status(400).json({ message: "القسم غير موجود لهذا المريض" });
        caseId = Number(c.id);
        caseBranchId = c.branch_id != null ? Number(c.branch_id) : null;
        department = isAppointmentDepartment(c.case_type) ? String(c.case_type) : "general";
      } else if (body.department !== undefined) {
        if (!isAppointmentDepartment(body.department)) return res.status(400).json({ message: "القسم غير صالح" });
        department = body.department;
      }
      const input = await parseAppointmentBody(body, null, s, { department, branches: await appointmentBranchesFor(patient, caseBranchId) });
      if ("error" in input) return res.status(input.status).json({ message: input.error });
      const v = input.value;
      const out = await db.transaction(async (tx) => {
        //  قفلُ المريض أوّلاً (كجدول البكج) — فرزُ طابور الجلسات تحته.
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        //  **المواعيدُ لمن اشترى** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣) — بأهليّة تطبيق المريض نفسِها، تحت قفله.
        if (!(await isPortalEligibleTx(tx as any, patient.id))) return { notEligible: true as const };
        const [row] = await rowsOf(tx as any, sql`
          INSERT INTO patient_appointments (patient_id, case_id, branch_id, department, kind, kind_note, scheduled_at, patient_note, status, created_by, created_at)
          VALUES (${patient.id}, ${caseId}, ${v.branchId}, ${department}, ${v.kind}, ${v.kindNote}, ${v.scheduledAt}, ${v.patientNote}, 'scheduled',
                  ${s.userId}, ${portalNow()})
          RETURNING *`);
        //  جلسةُ علاجٍ طبيعيّ تدخل الطابور ⟵ فرزُه (والموعدُ الجديد يُدقَّق بفرزه في سطر إنشائه).
        const labels = v.kind === "physio_session" ? await relabelWithAuditTx(tx as any, req, patient.id, v.branchId, [Number(row.id)]) : new Map<number, string | null>();
        await logAudit({ tx, entityType: "appointment", entityId: Number(row.id), action: "create", branchId: v.branchId,
          newValues: { patientId: patient.id, caseId, branchId: v.branchId, department, kind: v.kind, kindNote: v.kindNote,
            scheduledAt: v.scheduledAt.toISOString(), patientNote: v.patientNote, ...(labels.has(Number(row.id)) ? { sessionPay: labels.get(Number(row.id)) } : {}) }, ...auditBase(req) });
        const push = await appointmentNoticeTx(tx as any, Number(row.id), "created", String(row.id));
        return { id: Number(row.id), push };
      });
      if ("notEligible" in out) return res.status(409).json({ code: "appointment_not_eligible", message: APPOINTMENT_NOT_ELIGIBLE_MESSAGE });
      firePortalPush(out.push);
      const [r] = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.id = ${out.id}`);
      return res.status(201).json({ appointment: staffAppointmentOf(r) });
    } catch {
      console.error("[portal] appointment create failed");
      return res.status(500).json({ message: "تعذّر حفظ الموعد" });
    }
  });

  app.patch("/api/appointments/:id", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = idParam(req.params.id);
      if (id == null) return res.status(400).json({ message: "معرّف غير صالح" });
      if (!mayManageAppointments(sessionOf(req))) return res.status(403).json({ message: "تحديد المواعيد للاستقبال ومدير الفرع" });
      const [cur] = await rowsOf(db as any, sql`SELECT * FROM patient_appointments WHERE id = ${id}`);
      if (!cur) return res.status(404).json({ message: "الموعد غير موجود" });
      const patient = await appointmentPatient(req, res, Number(cur.patient_id));
      if (!patient) return;
      const s = sessionOf(req);
      if (!s.isAdmin && !branchesOf(s).includes(Number(cur.branch_id))) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      const [cc] = cur.case_id != null ? await rowsOf(db as any, sql`SELECT branch_id FROM patient_cases WHERE id = ${cur.case_id}`) : [];
      const rules = { department: String(cur.department), branches: await appointmentBranchesFor(patient, cc?.branch_id != null ? Number(cc.branch_id) : null) };
      const input = await parseAppointmentBody(req.body ?? {}, cur, s, rules);
      if ("error" in input) return res.status(input.status).json({ message: input.error });
      const v = input.value;
      const out = await db.transaction(async (tx) => {
        //  قفلُ المريض قبل صفّ الموعد (الترتيبُ الواحد مع جدول البكج).
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        const [locked] = await rowsOf(tx as any, sql`SELECT * FROM patient_appointments WHERE id = ${id} FOR UPDATE`);
        if (locked.status !== "scheduled") return { error: "لا يُعدَّل إلّا الموعدُ المحدَّد" };
        const now = portalNow();
        //  الوقتُ تغيّر ⟵ التذكيرُ يُعاد تسليحُه — إلّا ما فات موعدُ تذكيره للوقت الجديد: إشعارُ «التغيير» يصل الآن فيكفي
        //  (كقاعدة الموعد الذي حُدّد بعد ساعة تذكيره).
        const moved = new Date(locked.scheduled_at).getTime() !== v.scheduledAt.getTime();
        const re = reminderResetAfterReschedule(v.scheduledAt, now);
        const dayBefore = moved ? (re.dayBeforeServed ? now : null) : (locked.reminded_day_before_at ?? null);
        const sameDay = moved ? (re.sameDayServed ? now : null) : (locked.reminded_same_day_at ?? null);
        await tx.execute(sql`
          UPDATE patient_appointments SET branch_id = ${v.branchId}, kind = ${v.kind}, kind_note = ${v.kindNote}, scheduled_at = ${v.scheduledAt},
                 patient_note = ${v.patientNote}, updated_by = ${s.userId}, updated_at = ${now},
                 reminded_day_before_at = ${dayBefore}, reminded_same_day_at = ${sameDay},
                 reminders_armed_at = ${moved ? now : (locked.reminders_armed_at ?? null)},
                 reminder_arms = ${moved ? null : (locked.reminder_arms == null ? null : JSON.stringify(locked.reminder_arms))}::jsonb
           WHERE id = ${id}`);
        const before = { branchId: Number(locked.branch_id), kind: locked.kind, kindNote: locked.kind_note, scheduledAt: new Date(locked.scheduled_at).toISOString(), patientNote: locked.patient_note };
        const after = { branchId: v.branchId, kind: v.kind, kindNote: v.kindNote, scheduledAt: v.scheduledAt.toISOString(), patientNote: v.patientNote };
        await logAudit({ tx, entityType: "appointment", entityId: id, action: "update", branchId: v.branchId, oldValues: before, newValues: after, ...auditBase(req) });
        if (locked.kind === "physio_session" || v.kind === "physio_session") await relabelWithAuditTx(tx as any, req, patient.id, v.branchId);
        const changed = before.branchId !== after.branchId || before.scheduledAt !== after.scheduledAt || before.kind !== after.kind || before.kindNote !== after.kindNote;
        const push: PendingPush | null = changed ? await appointmentNoticeTx(tx as any, id, "rescheduled", now.toISOString()) : null;
        return { push };
      });
      if ("error" in out) return res.status(409).json({ message: out.error });
      firePortalPush(out.push);
      const [r] = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.id = ${id}`);
      return res.json({ appointment: staffAppointmentOf(r) });
    } catch {
      console.error("[portal] appointment update failed");
      return res.status(500).json({ message: "تعذّر تعديل الموعد" });
    }
  });

  app.post("/api/appointments/:id/status", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = idParam(req.params.id);
      if (id == null) return res.status(400).json({ message: "معرّف غير صالح" });
      if (!mayManageAppointments(sessionOf(req))) return res.status(403).json({ message: "تحديد المواعيد للاستقبال ومدير الفرع" });
      const [cur] = await rowsOf(db as any, sql`SELECT * FROM patient_appointments WHERE id = ${id}`);
      if (!cur) return res.status(404).json({ message: "الموعد غير موجود" });
      const patient = await appointmentPatient(req, res, Number(cur.patient_id));
      if (!patient) return;
      const s = sessionOf(req);
      if (!s.isAdmin && !branchesOf(s).includes(Number(cur.branch_id))) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      const status = req.body?.status;
      if (!isAppointmentStatus(status) || status === "scheduled") return res.status(400).json({ message: "الحالة غير صالحة" });
      const reason = textOrNull(req.body?.reason, APPOINTMENT_REASON_MAX);
      if (reason === undefined) return res.status(400).json({ message: `السبب نصٌّ حتى ${APPOINTMENT_REASON_MAX} حرف` });
      if (status === "cancelled" && !reason) return res.status(400).json({ message: "اكتب سبب الإلغاء" });
      const out = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        const [locked] = await rowsOf(tx as any, sql`SELECT * FROM patient_appointments WHERE id = ${id} FOR UPDATE`);
        //  الملغى نهائيّ، والحضورُ وعدمُه يُصحَّح أحدُهما بالآخر.
        if (locked.status === "cancelled") return { error: "الموعد ملغى" };
        if (locked.status !== "scheduled" && status === "cancelled") return { error: "لا يُلغى موعدٌ سُجّل حضوره أو غيابه" };
        if (locked.status === status) return { push: null };
        const now = portalNow();
        await tx.execute(sql`UPDATE patient_appointments SET status = ${status}, status_reason = ${reason}, updated_by = ${s.userId}, updated_at = ${now} WHERE id = ${id}`);
        await logAudit({ tx, entityType: "appointment", entityId: id, action: "status", branchId: Number(locked.branch_id),
          oldValues: { status: locked.status }, newValues: { status, reason }, ...auditBase(req) });
        //  إلغاءُ جلسةٍ أو تسجيلُ حضورها يغيّر الطابور ⟵ يُعاد فرزُ ما بعدها.
        if (locked.kind === "physio_session") await relabelWithAuditTx(tx as any, req, patient.id, Number(locked.branch_id));
        const push = status === "cancelled" ? await appointmentNoticeTx(tx as any, id, "cancelled", now.toISOString()) : null;
        return { push };
      });
      if ("error" in out) return res.status(409).json({ message: out.error });
      firePortalPush(out.push);
      const [r] = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.id = ${id}`);
      return res.json({ appointment: staffAppointmentOf(r) });
    } catch {
      console.error("[portal] appointment status failed");
      return res.status(500).json({ message: "تعذّر حفظ حالة الموعد" });
    }
  });

  // ── تذكيراتُ المواعيد (§4.iu — طلبُ المالك ٢٠٢٦-١٢-٠٥): للمريض كلِّه، ولموعدٍ بعينه يغلبه. بحارس المواعيد نفسِه وسطرِ تدقيق. ──
  app.get("/api/patients/:patientId/reminder-settings", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      return res.json(await reminderSettingsView(patient.id));
    } catch {
      console.error("[portal] reminder settings read failed");
      return res.status(500).json({ message: "تعذّر قراءة إعدادات التذكير" });
    }
  });

  app.put("/api/patients/:patientId/reminder-settings", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const patient = await appointmentPatient(req, res, idParam(req.params.patientId));
      if (!patient) return;
      const body = req.body ?? {};
      const mode = body.mode;
      let next: { enabled: boolean; rules: ReminderRule[] | null };
      if (mode === "default") next = { enabled: true, rules: null };
      else if (mode === "off") next = { enabled: false, rules: null };
      else if (mode === "custom") {
        const p = parseReminderRules(body.rules, { allowAt: false });
        if ("error" in p) return res.status(400).json({ message: p.error });
        if (!p.rules.length) return res.status(400).json({ message: "أضف تذكيراً واحداً على الأقلّ، أو اختر «بلا تذكير»" });
        next = { enabled: true, rules: p.rules };
      } else return res.status(400).json({ message: "اختر: الافتراضيّ أو مخصّص أو بلا تذكير" });
      const s = sessionOf(req);
      const now = portalNow();
      await db.transaction(async (tx) => {
        //  قفلُ المريض (الترتيبُ الواحد مع المشغّل والمواعيد).
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        const [old] = await rowsOf(tx as any, sql`SELECT enabled, rules FROM patient_reminder_settings WHERE patient_id = ${patient.id}`);
        const before = settingMode(old ?? null);
        const after = settingMode(next);
        //  لا تغيير ⟵ لا كتابة (ولا يتقدّم وقتُ التسليح فيُسقط تذكيراً حان للتوّ).
        if (JSON.stringify(before) === JSON.stringify(after)) return;
        //  مواعيدُه القادمة التي ترث الإعداد — تُسلَّح قاعدةً قاعدة بعده (الباقيةُ بتسليحها، فلا يُسقط الحفظُ تذكيراً حان ولم يُرسَل).
        const arming = await armingStatesTx(tx as any, sql`a.patient_id = ${patient.id} AND a.reminder_rules IS NULL`, now);
        await tx.execute(sql`
          INSERT INTO patient_reminder_settings (patient_id, enabled, rules, updated_by, updated_by_name, updated_at)
          VALUES (${patient.id}, ${next.enabled}, ${next.rules == null ? null : JSON.stringify(next.rules)}::jsonb, ${s.userId ?? null}, ${s.displayName ?? null}, ${now})
          ON CONFLICT (patient_id) DO UPDATE SET enabled = EXCLUDED.enabled, rules = EXCLUDED.rules,
            updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name, updated_at = EXCLUDED.updated_at`);
        await rearmAppointmentsTx(tx as any, arming, now);
        await logAudit({ tx, entityType: "patient", entityId: patient.id, action: "reminder_settings", branchId: patient.branchId,
          oldValues: before, newValues: after, notes: "إعدادُ تذكير مواعيد المريض", ...auditBase(req) });
      });
      return res.json(await reminderSettingsView(patient.id));
    } catch {
      console.error("[portal] reminder settings save failed");
      return res.status(500).json({ message: "تعذّر حفظ إعدادات التذكير" });
    }
  });

  app.put("/api/appointments/:id/reminders", isAuthenticated, async (req: Request, res: Response) => {
    try {
      const id = idParam(req.params.id);
      if (id == null) return res.status(400).json({ message: "معرّف غير صالح" });
      if (!mayManageAppointments(sessionOf(req))) return res.status(403).json({ message: "تحديد المواعيد للاستقبال ومدير الفرع" });
      const [cur] = await rowsOf(db as any, sql`SELECT * FROM patient_appointments WHERE id = ${id}`);
      if (!cur) return res.status(404).json({ message: "الموعد غير موجود" });
      const patient = await appointmentPatient(req, res, Number(cur.patient_id));
      if (!patient) return;
      const s = sessionOf(req);
      if (!s.isAdmin && !branchesOf(s).includes(Number(cur.branch_id))) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
      const body = req.body ?? {};
      let rules: ReminderRule[] | null;
      if (body.mode === "inherit") rules = null;
      else if (body.mode === "none") rules = [];
      else if (body.mode === "custom") {
        const p = parseReminderRules(body.rules, { allowAt: true });
        if ("error" in p) return res.status(400).json({ message: p.error });
        if (!p.rules.length) return res.status(400).json({ message: "أضف تذكيراً واحداً على الأقلّ، أو اختر «بلا تذكير»" });
        rules = p.rules;
      } else return res.status(400).json({ message: "اختر: كإعداد المريض أو مخصّص أو بلا تذكير" });
      const now = portalNow();
      const out = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM patients WHERE id = ${patient.id} FOR UPDATE`);
        const [locked] = await rowsOf(tx as any, sql`SELECT * FROM patient_appointments WHERE id = ${id} FOR UPDATE`);
        if (locked.status !== "scheduled") return { status: 409, message: "لا تُعدَّل تذكيراتُ إلّا الموعدِ المحدَّد" };
        const at = new Date(locked.scheduled_at);
        if (at.getTime() <= now.getTime()) return { status: 409, message: "الموعدُ مضى" };
        //  كلُّ تذكيرٍ قبل الموعد — والتاريخُ المحدّد في المستقبل (ما مضى لا يُرسَل فلا يُحفظ وهماً)، **إلّا ما كان محفوظاً**:
        //  تذكيرٌ بتاريخٍ أُرسل يبقى في القائمة وتُعدَّل الأخرى (القاعدةُ نفسُها التي تعطّل بها النافذةُ «حفظ»).
        const kept = reminderOverrideKeys(locked.reminder_rules);
        for (const r of rules ?? []) {
          const issue = appointmentReminderRuleIssue(r, at, now, kept);
          if (issue) return { status: 400, message: issue };
        }
        const before = locked.reminder_rules ?? null;
        //  بالمعنى لا بالنصّ: jsonb يعيد ترتيبَ مفاتيح القاعدة، فحفظُ ما لم يتغيّر لا يُسلّح ولا يكتب تدقيقاً.
        if (sameReminderOverride(before, rules)) return { status: 200 };
        const arming = await armingStatesTx(tx as any, sql`a.id = ${id}`, now);
        await tx.execute(sql`
          UPDATE patient_appointments SET reminder_rules = ${rules == null ? null : JSON.stringify(rules)}::jsonb, reminders_armed_at = ${now}
           WHERE id = ${id}`);
        await rearmAppointmentsTx(tx as any, arming, now);
        const modeOf = (v: unknown) => v == null ? "inherit" : (Array.isArray(v) && v.length === 0 ? "none" : "custom");
        await logAudit({ tx, entityType: "appointment", entityId: id, action: "reminders", branchId: Number(locked.branch_id),
          oldValues: { mode: modeOf(before), rules: before }, newValues: { mode: modeOf(rules), rules }, notes: "تذكيراتُ هذا الموعد", ...auditBase(req) });
        return { status: 200 };
      });
      if (out.status !== 200) return res.status(out.status).json({ message: (out as any).message });
      const [r] = await rowsOf(db as any, sql`${staffAppointmentSelect} WHERE a.id = ${id}`);
      return res.json({ appointment: staffAppointmentOf(r) });
    } catch {
      console.error("[portal] appointment reminders save failed");
      return res.status(500).json({ message: "تعذّر حفظ تذكيرات الموعد" });
    }
  });

  app.get("/api/appointments", isAuthenticated, async (req: Request, res: Response) => {
    const s = sessionOf(req);
    if (!mayManageAppointments(s)) return res.status(403).json({ message: "المواعيد للاستقبال ومدير الفرع" });
    const branchId = req.query.branchId === undefined ? Number(s.branchId) : idParam(String(req.query.branchId));
    if (!branchId) return res.status(400).json({ message: "اختر الفرع" });
    if (!s.isAdmin && !branchesOf(s).includes(branchId)) return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
    const day = req.query.date === undefined ? baghdadTodayYmd(portalNow()) : String(req.query.date);
    const from = baghdadMoment(day, "00:00");
    if (!from) return res.status(400).json({ message: "التاريخ غير صالح" });
    const to = new Date(from.getTime() + 24 * 3600_000);
    const rs = await rowsOf(db as any, sql`${staffAppointmentSelect}
      WHERE a.branch_id = ${branchId} AND a.scheduled_at >= ${from} AND a.scheduled_at < ${to} AND p.deleted_at IS NULL
      ORDER BY a.scheduled_at, a.id`);
    return res.json({ branchId, date: day, appointments: rs.map(staffAppointmentOf) });
  });
}

/** يقرأ حقولَ الموعد — الناقصُ يأخذ قيمتَه الحالية في التعديل. */
async function parseAppointmentBody(body: any, cur: any | null, s: any, rules: AppointmentRules): Promise<{ value: AppointmentInput } | { error: string; status: number }> {
  const branchId = body.branchId !== undefined ? Number(body.branchId) : cur ? Number(cur.branch_id) : Number(rules.branches[0]);
  if (!Number.isInteger(branchId) || branchId <= 0) return { error: "اختر الفرع", status: 400 };
  const bp = await branchProblem(s, branchId);
  if (bp) return { error: bp.message, status: bp.status };
  //  ثمّ الفرعُ من فروع المريض لقسمه — وفي التعديل يبقى فرعُ الموعد القديم إن لم يتغيّر.
  if (!rules.branches.includes(branchId) && !(cur && Number(cur.branch_id) === branchId)) return { error: APPOINTMENT_BRANCH_NOT_PATIENTS, status: 400 };
  const kind = body.kind !== undefined ? body.kind : cur?.kind;
  if (!isAppointmentKind(kind)) return { error: "نوع الموعد غير صالح", status: 400 };
  if (!appointmentKindsFor(rules.department).includes(kind) && !(cur && cur.kind === kind)) return { error: APPOINTMENT_KIND_NOT_FOR_DEPARTMENT, status: 400 };
  const kindNote0 = body.kindNote !== undefined ? textOrNull(body.kindNote, APPOINTMENT_KIND_NOTE_MAX) : (cur?.kind_note ?? null);
  if (kindNote0 === undefined) return { error: `وصف «أخرى» حتى ${APPOINTMENT_KIND_NOTE_MAX} حرف`, status: 400 };
  const kindNote = kind === "other" ? kindNote0 : null;
  if (kind === "other" && !kindNote) return { error: "اكتب نوع الموعد في «أخرى»", status: 400 };
  const patientNote = body.patientNote !== undefined ? textOrNull(body.patientNote, APPOINTMENT_PATIENT_NOTE_MAX) : (cur?.patient_note ?? null);
  if (patientNote === undefined) return { error: `ملاحظة المريض حتى ${APPOINTMENT_PATIENT_NOTE_MAX} حرف`, status: 400 };
  const whenGiven = body.date !== undefined || body.time !== undefined || body.scheduledAt !== undefined;
  const scheduledAt = whenGiven ? parseWhen(body, cur) : cur ? new Date(cur.scheduled_at) : null;
  if (!scheduledAt) return { error: "التاريخ أو الوقت غير صالح", status: 400 };
  if ((whenGiven || !cur) && scheduledAt.getTime() <= portalNow().getTime()) return { error: "الموعد في وقتٍ مضى", status: 400 };
  return { value: { branchId, scheduledAt, kind, kindNote, patientNote } };
}

