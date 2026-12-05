// التحكّمُ بتذكيرات المواعيد لكلّ مريضٍ ولكلّ موعد (ترحيل ٢٣٧ — §4.iu). حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية (نسخةٌ من القالب): `npm run test:appointment-reminders`.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { setPushSenderForTest } from "./web_push/push";
import { setPortalClockForTest } from "./patient_portal/store";
import { dueReminders, reminderResetAfterReschedule, runAppointmentRemindersOnce, type ReminderCandidate } from "./patient_portal/notify";
import {
  DEFAULT_REMINDER_RULES, appointmentReminderRuleIssue, carryReminderArms, parseReminderRules, reminderDaysOptionLabel, reminderOverrideKeys, reminderPlan,
  reminderRuleDue, reminderRuleLabel, resolveReminderRules, sameReminderOverride,
} from "@shared/appointment_reminders";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) { console.error("Refusing to run: LOCAL TEST database only."); process.exit(1); }
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6993, BASE = `http://127.0.0.1:${PORT}`;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const ADMIN = 9901, RECV1 = 9902, RECV2 = 9903, MGR1 = 9904, THER = 9905, DOC = 9906, EXP = 9907;
const S = {
  admin: { userId: ADMIN, role: "admin", roles: ["admin"], isAdmin: true, branchId: 1, accessibleBranches: [1, 2, 3], displayName: "المسؤول", permissions: {} },
  recv1: { userId: RECV1, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال بغداد", permissions: { canViewPatients: true, canAddPatients: true } },
  recv2: { userId: RECV2, role: "reception", roles: ["reception"], isAdmin: false, branchId: 3, accessibleBranches: [3], displayName: "استقبال الموصل", permissions: { canViewPatients: true } },
  mgr1: { userId: MGR1, role: "branch_manager", roles: ["branch_manager"], isAdmin: false, branchId: 1, accessibleBranches: [1, 2], displayName: "مدير بغداد", permissions: { canViewPatients: true } },
  ther: { userId: THER, role: "therapist", roles: ["therapist"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "معالج", permissions: { canViewPatients: true } },
  doc: { userId: DOC, role: "doctor", roles: ["doctor"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "طبيب", permissions: { canViewPatients: true } },
  recvNoView: { userId: 9910, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال بلا عرض", permissions: { canViewPatients: false } },
};
async function http(method: string, path: string, session: any, body?: any): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (session) headers["x-test-session-b64"] = Buffer.from(JSON.stringify(session), "utf8").toString("base64");
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await res.text();
  let b: any = null; try { b = JSON.parse(raw); } catch { /* */ }
  return { status: res.status, body: b };
}

let NOW = new Date("2030-03-01T09:00:00Z");
setPortalClockForTest(() => NOW);
const at = (iso: string) => { NOW = new Date(iso); };
setPushSenderForTest(async () => ({ statusCode: 201 }));

async function patient(name: string, phone: string, branch = 1, eligible = true): Promise<number> {
  const { normalizePhone } = await import("@shared/phone");
  const n = normalizePhone(phone);
  const id = (await q(`INSERT INTO patients (name, phone, phone_e164, address, age, height, weight, medical_condition, referral_source, patient_classification, branch_id, total_cost, is_amputee)
    VALUES ($1,$2,$3,'عنوان','30','170','70','x','اختبار-التذكير','new',$4,0,true) RETURNING id`, [name, phone, n.ok ? n.e164 : null, branch]))[0].id;
  //  مؤهَّلٌ للبوابة: أمرُ عملٍ قائم.
  if (eligible) await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, status, current_stage, purpose) VALUES ($1,$2,$3,'prosthetic','active','mold','initial_build')`, [id, branch, EXP]);
  return id;
}
const ruleKeysOf = (r: { sent: { id: number; kind: string }[] }, id: number) => r.sent.filter((x) => x.id === id).map((x) => x.kind);

async function main() {
  console.log("\n── أ. القواعدُ الخالصة ──");
  same("أ١. الافتراضيّ: قبل الموعد بيومٍ 7 مساءً وفي يومه 8 صباحاً", DEFAULT_REMINDER_RULES.map(reminderRuleLabel),
    ["قبل الموعد بيومٍ الساعة 7:00 مساءً", "في يوم الموعد الساعة 8:00 صباحاً"]);
  same("أ٢. الأرقامُ العربية تُقرأ، والساعةُ تُطبَّع", parseReminderRules([{ kind: "offset", daysBefore: "٣", time: "9:05" }], { allowAt: false }),
    { rules: [{ kind: "offset", daysBefore: 3, time: "09:05" }] });
  same("أ٣. ستّةُ تذكيرات ⟵ خطأ، ١٥ يوماً ⟵ خطأ، ساعةٌ ٢٤ ⟵ خطأ، المكرّرُ ⟵ خطأ",
    [parseReminderRules(Array(6).fill(0).map((_, i) => ({ kind: "offset", daysBefore: i, time: "10:00" })), { allowAt: false }),
     parseReminderRules([{ kind: "offset", daysBefore: 15, time: "10:00" }], { allowAt: false }),
     parseReminderRules([{ kind: "offset", daysBefore: 1, time: "24:00" }], { allowAt: false }),
     parseReminderRules([{ kind: "offset", daysBefore: 1, time: "10:00" }, { kind: "offset", daysBefore: 1, time: "10:00" }], { allowAt: false })].map((x) => "error" in x),
    [true, true, true, true]);
  same("أ٤. التاريخُ المطلق لموعدٍ بعينه وحده", ["error" in parseReminderRules([{ kind: "at", at: "2030-03-09T10:00" }], { allowAt: false }),
    parseReminderRules([{ kind: "at", at: "2030-03-09 9:00" }], { allowAt: true })], [true, { rules: [{ kind: "at", at: "2030-03-09T09:00" }] }]);
  const patientSet = { enabled: true, rules: [{ kind: "offset", daysBefore: 2, time: "10:00" }] };
  same("أ٥. الحلّ: الموعدُ يغلب، ثمّ المريض، ثمّ الافتراضيّ؛ والمطفأُ والفارغُ بلا تذكير",
    [resolveReminderRules(patientSet, [{ kind: "at", at: "2030-03-09T10:00" }]).source, resolveReminderRules(patientSet, null).source, resolveReminderRules(null, null).source,
     resolveReminderRules({ enabled: false, rules: null }, null).off, resolveReminderRules(patientSet, []).off, resolveReminderRules({ enabled: true, rules: null }, null).source,
     resolveReminderRules({ enabled: true, rules: [] }, null).off],
    ["appointment", "patient", "default", true, true, "default", true]);
  const appt = new Date("2030-03-10T09:00:00Z"); // الأحد ١٢:٠٠ بغداد
  same("أ٦. لحظةُ «قبل بيوم 19:00» و«قبل 3 أيام 10:00»", [reminderRuleDue({ kind: "offset", daysBefore: 1, time: "19:00" }, appt)?.toISOString(),
    reminderRuleDue({ kind: "offset", daysBefore: 3, time: "10:00" }, appt)?.toISOString()], ["2030-03-09T16:00:00.000Z", "2030-03-07T07:00:00.000Z"]);
  same("أ٧. تذكيرٌ بعد الموعد أو معه لا يُطلَق", reminderPlan([{ kind: "offset", daysBefore: 0, time: "13:00" }, { kind: "offset", daysBefore: 0, time: "12:00" }, { kind: "offset", daysBefore: 0, time: "07:00" }], appt).map((p) => p.key), ["d0@07:00"]);
  same("أ٨. خياراتُ الأيّام بالعربية والأرقام لاتينية", [0, 1, 2, 3, 11].map(reminderDaysOptionLabel), ["في يوم الموعد", "قبل بيوم", "قبل بيومين", "قبل 3 أيام", "قبل 11 يوماً"]);
  same("أ٩. التأجيلُ (القاعدةُ القديمة كما كانت)", reminderResetAfterReschedule(new Date("2030-01-16T07:00:00Z"), new Date("2030-01-15T17:00:00Z")), { dayBeforeServed: true, sameDayServed: false });
  const cand = (over: Partial<ReminderCandidate> = {}): ReminderCandidate => ({
    id: 1, scheduled_at: appt, created_at: new Date("2030-03-01T00:00:00Z"), reminders_armed_at: null, reminder_rules: null,
    reminded_day_before_at: null, reminded_same_day_at: null, s_enabled: null, s_rules: null, s_updated_at: null, has_setting: false, ...over,
  });
  same("أ١٠. يومُ اللحظة وحده: «غداً» لا يصل صباحَ الموعد بعد تعطّل", [dueReminders(cand(), new Set(), new Date("2030-03-09T16:05:00Z")).fire,
    dueReminders(cand(), new Set(), new Date("2030-03-09T21:30:00Z")).fire], ["d1@19:00", null]);
  same("أ١١. لا دفعةَ ماضية: تغييرٌ بعد اللحظة يُسقطها", dueReminders(cand({ reminders_armed_at: new Date("2030-03-09T16:30:00Z") }), new Set(), new Date("2030-03-09T16:35:00Z")).fire, null);
  same("أ١٢. قاعدتان حانتا معاً ⟵ الأحدثُ يُرسَل والأقدمُ يُتخطّى",
    dueReminders(cand({ reminder_rules: [{ kind: "offset", daysBefore: 0, time: "07:00" }, { kind: "offset", daysBefore: 0, time: "08:30" }] }), new Set(), new Date("2030-03-10T05:40:00Z")),
    { fire: "d0@08:30", skip: ["d0@07:00"] });
  same("أ١٣. عمودُ «أُرسل» القديم يكفي (نسخةٌ قديمة أثناء النشر)", dueReminders(cand({ reminded_day_before_at: new Date("2030-03-09T16:01:00Z") }), new Set(), new Date("2030-03-09T16:05:00Z")).fire, null);
  //  مراجعة §4.iu: التسليحُ لكلّ قاعدة — الباقيةُ بعد التغيير لا يُسقطها حفظٌ وقع بعد لحظتها.
  {
    const before = cand();
    const after = cand({ has_setting: true, s_enabled: true, s_updated_at: new Date("2030-03-09T16:00:20Z"),
      s_rules: [{ kind: "offset", daysBefore: 1, time: "19:00" }, { kind: "offset", daysBefore: 0, time: "08:00" }, { kind: "offset", daysBefore: 3, time: "10:00" }] });
    const arms = carryReminderArms(before, after, new Date("2030-03-09T16:00:20Z"));
    same("أ١٤. إضافةُ تذكيرٍ بعد السابعة بثوانٍ: «غداً» الباقي يُرسَل، والجديدُ مُسلَّحٌ «الآن»",
      [dueReminders({ ...after, reminder_arms: arms }, new Set(), new Date("2030-03-09T16:00:40Z")).fire, arms?.["d3@10:00"], arms?.["d1@19:00"]],
      ["d1@19:00", "2030-03-09T16:00:20.000Z", "2030-03-01T00:00:00.000Z"]);
    same("أ١٥. وبلا تسليحٍ لكلّ قاعدة كان يسقط (الحارسُ يحرس شيئاً)", dueReminders(after, new Set(), new Date("2030-03-09T16:00:40Z")).fire, null);
  }
  same("أ١٦. التخصيصُ نفسُه بترتيب مفاتيح jsonb ⟵ «لم يتغيّر»، و`null` غيرُ `[]`",
    [sameReminderOverride([{ kind: "offset", time: "19:00", daysBefore: 1 }, { at: "2030-03-09T10:00", kind: "at" }], [{ kind: "at", at: "2030-03-09T10:00" }, { kind: "offset", daysBefore: 1, time: "19:00" }]),
     sameReminderOverride(null, []), sameReminderOverride([], []), sameReminderOverride([{ kind: "offset", daysBefore: 1, time: "19:00" }], [{ kind: "offset", daysBefore: 1, time: "18:00" }])],
    [true, false, true, false]);
  {
    const past = { kind: "at" as const, at: "2030-03-08T10:00" };
    same("أ١٧. التاريخُ الذي مضى يُمنع جديداً ويبقى محفوظاً، وما بعد الموعد يُمنع دائماً",
      [appointmentReminderRuleIssue(past, appt, new Date("2030-03-09T09:00:00Z")), appointmentReminderRuleIssue(past, appt, new Date("2030-03-09T09:00:00Z"), reminderOverrideKeys([past])),
       appointmentReminderRuleIssue({ kind: "offset", daysBefore: 0, time: "13:00" }, appt, new Date("2030-03-09T09:00:00Z"), reminderOverrideKeys([{ kind: "offset", daysBefore: 0, time: "13:00" }]))],
      ["«يوم الجمعة 08/03/2030 الساعة 10:00 صباحاً» وقتٌ مضى", null, "«في يوم الموعد الساعة 1:00 مساءً» يقع بعد الموعد أو معه"]);
  }

  //  ── الخادم ──
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء'),(3,'الموصل') ON CONFLICT DO NOTHING`);
  for (const [id, role, b, bs] of [[ADMIN, "admin", 1, [1, 2, 3]], [RECV1, "reception", 1, [1]], [RECV2, "reception", 3, [3]], [MGR1, "branch_manager", 1, [1, 2]],
    [THER, "therapist", 1, [1]], [DOC, "doctor", 1, [1]], [EXP, "prosthetics_expert", 1, [1]], [9910, "reception", 1, [1]]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,$7) ON CONFLICT (id) DO NOTHING`, [id, `rem_u${id}`, `مستخدم ${id}`, role, b, JSON.stringify(bs), id !== 9910]);
  }
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => {
    const raw = req.headers["x-test-session-b64"];
    req.session = raw ? { branchSession: JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => {
    if (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") return app;
    return realUse(...(args as [any]));
  };
  const srv = createServer(app); await registerRoutes(srv, app); srv.listen(PORT);
  await new Promise<void>((r) => srv.once("listening", r));
  try {
    const p1 = await patient("كريم جواد عباس", "07701239876", 1);
    const p2 = await patient("هدى سامي ناصر", "07801239876", 1);
    const mk = async (pid: number, date: string, time: string) =>
      (await http("POST", `/api/patients/${pid}/appointments`, S.recv1, { branchId: 1, date, time, kind: "doctor_review", department: "general" })).body?.appointment?.id as number;

    console.log("\n── ب. الصلاحيات والنطاق ──");
    const url1 = `/api/patients/${p1}/reminder-settings`;
    same("ب١. المسؤولُ ومديرُ الفرع والاستقبالُ يقرؤون", [(await http("GET", url1, S.admin)).status, (await http("GET", url1, S.mgr1)).status, (await http("GET", url1, S.recv1)).status], [200, 200, 200]);
    same("ب٢. المعالجُ والطبيبُ والاستقبالُ بلا «عرض المرضى» ⟵ ٤٠٣، واستقبالُ فرعٍ آخر ⟵ ٤٠٣",
      [(await http("GET", url1, S.ther)).status, (await http("GET", url1, S.doc)).status, (await http("GET", url1, S.recvNoView)).status, (await http("GET", url1, S.recv2)).status,
       (await http("PUT", url1, S.ther, { mode: "off" })).status, (await http("PUT", url1, S.recv2, { mode: "off" })).status], [403, 403, 403, 403, 403, 403]);
    const g0 = await http("GET", url1, S.recv1);
    same("ب٣. بلا إعداد ⟵ الافتراضيّ", [g0.body?.mode, g0.body?.defaults?.length], ["default", 2]);
    same("ب٤. المدخلُ الخاطئ ⟵ ٤٠٠ (ستّة · تاريخٌ مطلق للمريض · مخصّصٌ فارغ · وضعٌ مجهول)",
      [(await http("PUT", url1, S.recv1, { mode: "custom", rules: Array(6).fill(0).map((_, i) => ({ kind: "offset", daysBefore: i, time: "10:00" })) })).status,
       (await http("PUT", url1, S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-03-05T10:00" }] })).status,
       (await http("PUT", url1, S.recv1, { mode: "custom", rules: [] })).status, (await http("PUT", url1, S.recv1, { mode: "x" })).status], [400, 400, 400, 400]);

    console.log("\n── ج. إعدادُ المريض: العددُ والأيّامُ والساعة ──");
    const a1 = await mk(p1, "2030-03-10", "12:00");
    const put1 = await http("PUT", url1, S.mgr1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 3, time: "10:00" }, { kind: "offset", daysBefore: 0, time: "07:00" }] });
    same("ج١. مديرُ الفرع يحفظ تذكيرين مخصّصين، والمعاينةُ للموعد القادم", [put1.status, put1.body?.mode, put1.body?.rules?.length, put1.body?.upcoming?.[0]?.reminders?.times?.map((t: any) => t.key)],
      [200, "custom", 2, ["d3@10:00", "d0@07:00"]]);
    const aud = await q(`SELECT user_id, old_values, new_values FROM audit_log WHERE entity_type='patient' AND entity_id=$1 AND action='reminder_settings' ORDER BY id`, [p1]);
    same("ج٢. سطرُ تدقيقٍ بالقديم والجديد ومَن غيّر", [aud.length, aud[0]?.user_id, JSON.parse(aud[0]?.old_values ?? "{}").mode, JSON.parse(aud[0]?.new_values ?? "{}").mode], [1, MGR1, "default", "custom"]);
    await http("PUT", url1, S.mgr1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 3, time: "10:00" }, { kind: "offset", daysBefore: 0, time: "07:00" }] });
    same("ج٣. الحفظُ نفسُه ثانيةً لا يكتب تدقيقاً", (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_id=$1 AND action='reminder_settings'`, [p1]))[0].n, 1);
    const r1 = await runAppointmentRemindersOnce(new Date("2030-03-07T07:05:00Z"));
    same("ج٤. قبل الموعد بثلاثة أيّام الساعة 10 ⟵ يُرسَل، بنصّ «بعد 3 أيام»", [ruleKeysOf(r1, a1),
      (await q(`SELECT text FROM patient_inbox WHERE appointment_id=$1 ORDER BY id DESC LIMIT 1`, [a1]))[0]?.text?.startsWith("تذكير: بعد 3 أيام موعد")], [["d3@10:00"], true]);
    same("ج٥. ومرّةً واحدة", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-07T07:40:00Z")), a1), []);
    same("ج٦. والافتراضيُّ «غداً» لا يصل (ليس في قواعده)", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-09T16:05:00Z")), a1), []);
    const r2 = await runAppointmentRemindersOnce(new Date("2030-03-10T04:05:00Z"));
    same("ج٧. وفي يومه الساعة 7 ⟵ «اليوم»", [ruleKeysOf(r2, a1), (await q(`SELECT text FROM patient_inbox WHERE appointment_id=$1 ORDER BY id DESC LIMIT 1`, [a1]))[0]?.text?.startsWith("تذكير: اليوم")], [["d0@07:00"], true]);
    const a1b = await mk(p1, "2030-03-20", "12:00");
    same("ج٨. فات يومُ اللحظة (تعطّل) ⟵ لا يصل في الغد", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-18T05:00:00Z")), a1b), []);

    console.log("\n── د. بلا تذكير، والعودةُ للافتراضيّ بلا دفعةٍ ماضية ──");
    const url2 = `/api/patients/${p2}/reminder-settings`;
    at("2030-03-02T09:00:00Z");
    const z1 = await mk(p2, "2030-03-06", "12:00");
    same("د١. «بلا تذكير» يحفظه الاستقبال", (await http("PUT", url2, S.recv1, { mode: "off" })).body?.mode, "off");
    same("د٢. لا «غداً» ولا «اليوم»", [ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-05T16:05:00Z")), z1)], [[]]);
    at("2030-03-05T17:00:00Z");
    same("د٣. «الافتراضيّ» بعد لحظة «غداً»", (await http("PUT", url2, S.recv1, { mode: "default" })).body?.mode, "default");
    same("د٤. ⟵ لا يُطلَق «غداً» الفائت (لا دفعةَ ماضية)", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-05T17:05:00Z")), z1), []);
    same("د٥. و«اليوم» يصل في موعده", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-06T05:05:00Z")), z1), ["same_day"]);
    same("د٦. والصفُّ باقٍ بالافتراضيّ (وقتُ التسليح محفوظ)", (await q(`SELECT enabled, rules FROM patient_reminder_settings WHERE patient_id=$1`, [p2]))[0], { enabled: true, rules: null });

    console.log("\n── هـ. تذكيراتُ موعدٍ بعينه ──");
    at("2030-03-08T09:00:00Z");
    const w1 = await mk(p2, "2030-03-12", "12:00");
    const w2 = await mk(p2, "2030-03-13", "12:00");
    const aurl = (id: number) => `/api/appointments/${id}/reminders`;
    same("هـ١. التاريخُ المحدّد: ما مضى ⟵ ٤٠٠، وبعد الموعد ⟵ ٤٠٠، وفي اليوم بعد ساعته ⟵ ٤٠٠",
      [(await http("PUT", aurl(w1), S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-03-07T10:00" }] })).status,
       (await http("PUT", aurl(w1), S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-03-12T13:00" }] })).status,
       (await http("PUT", aurl(w1), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 0, time: "13:00" }] })).status], [400, 400, 400]);
    same("هـ٢. المعالجُ واستقبالُ فرعٍ آخر ⟵ ٤٠٣", [(await http("PUT", aurl(w1), S.ther, { mode: "none" })).status, (await http("PUT", aurl(w1), S.recv2, { mode: "none" })).status], [403, 403]);
    const pw = await http("PUT", aurl(w1), S.admin, { mode: "custom", rules: [{ kind: "at", at: "2030-03-10T15:30" }] });
    same("هـ٣. المسؤولُ يحدّد «يوم 10 الساعة 3:30» ⟵ شارةٌ مخصّصة", [pw.status, pw.body?.appointment?.reminders?.mode, pw.body?.appointment?.reminders?.times?.map((t: any) => t.key)],
      [200, "custom", ["at@2030-03-10T15:30"]]);
    same("هـ٤. وتدقيقُ الموعد", (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND entity_id=$1 AND action='reminders'`, [w1]))[0].n, 1);
    const pn = await http("PUT", aurl(w2), S.recv1, { mode: "none" });
    same("هـ٥. «بلا تذكير لهذا الموعد»", [pn.body?.appointment?.reminders?.mode, pn.body?.appointment?.reminders?.off], ["none", true]);
    const rw = await runAppointmentRemindersOnce(new Date("2030-03-10T12:35:00Z"));
    same("هـ٦. يصل في ساعته المحدّدة بنصّ «بعد يومين»", [ruleKeysOf(rw, w1), (await q(`SELECT text FROM patient_inbox WHERE appointment_id=$1 ORDER BY id DESC LIMIT 1`, [w1]))[0]?.text?.startsWith("تذكير: بعد يومين")],
      [["at@2030-03-10T15:30"], true]);
    same("هـ٧. والافتراضيّ لا يصل الموعدين (التخصيصُ يغلب، والمطفأُ صامت)",
      [ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-11T16:05:00Z")), w1), ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-12T16:05:00Z")), w2),
       ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-13T05:05:00Z")), w2)], [[], [], []]);
    //  قاعدتان حانتا معاً بعد تعطّل ⟵ الأحدثُ وحده.
    at("2030-03-13T09:00:00Z");
    const v1 = await mk(p2, "2030-03-15", "12:00");
    await http("PUT", aurl(v1), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 0, time: "07:00" }, { kind: "offset", daysBefore: 0, time: "09:00" }] });
    same("هـ٨. حانا معاً ⟵ الأحدثُ يُرسَل والأقدمُ «تُخطّي»", [ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-15T06:30:00Z")), v1),
      (await q(`SELECT rule_key, skipped FROM patient_appointment_reminder_sends WHERE appointment_id=$1 ORDER BY rule_key`, [v1]))], [["d0@09:00"], [{ rule_key: "d0@07:00", skipped: true }, { rule_key: "d0@09:00", skipped: false }]]);
    same("هـ٩. «كإعداد المريض» يعيده يرث", (await http("PUT", aurl(v1), S.recv1, { mode: "inherit" })).body?.appointment?.reminders?.mode, "inherit");
    //  الموعدُ الملغى لا تُعدَّل تذكيراتُه.
    await http("POST", `/api/appointments/${w2}/status`, S.recv1, { status: "cancelled", reason: "x" });
    same("هـ١٠. الموعدُ الملغى ⟵ ٤٠٩", (await http("PUT", aurl(w2), S.recv1, { mode: "inherit" })).status, 409);
    //  تخصيصٌ بعد لحظة القاعدة ⟵ لا دفعةَ ماضية.
    at("2030-03-14T09:00:00Z");
    const v2 = await mk(p2, "2030-03-16", "12:00");
    at("2030-03-15T07:00:00Z");
    await http("PUT", aurl(v2), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 1, time: "09:00" }, { kind: "offset", daysBefore: 1, time: "19:00" }] });
    same("هـ١١. «قبل بيوم 9 صباحاً» فاتت قبل التخصيص ⟵ لا تُرسَل، و«7 مساءً» تصل", [ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-15T07:05:00Z")), v2),
      ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-15T16:05:00Z")), v2)], [[], ["day_before"]]);

    console.log("\n── و. التأجيلُ يعيد التسليح، والعمودُ القديم ──");
    at("2030-03-14T09:00:00Z");
    const u1 = await mk(p2, "2030-03-17", "12:00");
    same("و١. «غداً» للموعد", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-16T16:05:00Z")), u1), ["day_before"]);
    at("2030-03-16T17:00:00Z");
    await http("PATCH", `/api/appointments/${u1}`, S.recv1, { date: "2030-03-19" });
    same("و٢. أُجّل ⟵ «غداً» يصل ثانيةً للوقت الجديد", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-18T16:05:00Z")), u1), ["day_before"]);
    at("2030-03-18T17:00:00Z");
    await http("PATCH", `/api/appointments/${u1}`, S.recv1, { date: "2030-03-19", time: "13:00" });
    same("و٣. غُيّرت ساعتُه بعد السابعة ⟵ لا «غداً» بعد إشعار التغيير", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-18T17:05:00Z")), u1), []);
    at("2030-03-20T09:00:00Z");
    const t1 = await mk(p2, "2030-03-25", "12:00");
    await q(`UPDATE patient_appointments SET reminded_day_before_at=$2 WHERE id=$1`, [t1, new Date("2030-03-24T16:01:00Z")]);
    same("و٤. ذكّره خادمٌ قديم (العمودُ وحده) ⟵ لا يُعاد", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-24T16:05:00Z")), t1), []);

    //  التأجيلُ يحرس القواعدَ المخصّصة أيضاً (لا العمودَين القديمين وحدهما): «قبل بيوم 6:30 مساءً» فاتت للوقت الجديد ⟵ لا تُرسَل بعد التغيير.
    at("2030-03-20T09:00:00Z");
    const t2 = await mk(p2, "2030-03-28", "12:00");
    await http("PUT", aurl(t2), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 1, time: "18:30" }] });
    at("2030-03-24T17:00:00Z");
    await http("PATCH", `/api/appointments/${t2}`, S.recv1, { date: "2030-03-25" });
    same("و٥. أُجّل بعد لحظة تذكيره المخصّص ⟵ لا يُرسَل بعد التغيير", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-03-24T17:05:00Z")), t2), []);

    console.log("\n── ز. الحذفُ النهائيّ والدمج ──");
    const p3 = await patient("سامر علي جاسم", "07711239876", 1);
    at("2030-03-20T09:00:00Z");
    const x1 = await mk(p3, "2030-03-22", "12:00");
    await http("PUT", `/api/patients/${p3}/reminder-settings`, S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 2, time: "08:00" }] });
    await runAppointmentRemindersOnce(new Date("2030-03-20T05:05:00Z"));
    await q(`INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at) SELECT id, 'd9@09:00', scheduled_at FROM patient_appointments WHERE id=$1`, [x1]);
    const cnt = async (pid: number) => (await q(`SELECT (SELECT count(*) FROM patient_reminder_settings WHERE patient_id=$1)::int s,
      (SELECT count(*) FROM patient_appointment_reminder_sends r JOIN patient_appointments a ON a.id=r.appointment_id WHERE a.patient_id=$1)::int r`, [pid]))[0];
    same("ز١. للمريض إعدادٌ وسجلُّ إرسال", await cnt(p3), { s: 1, r: 1 });
    await storage.deletePatient(p3);
    same("ز٢. الحذفُ النهائيّ ينجح ولا يبقى شيء", [await cnt(p3), (await q(`SELECT count(*)::int n FROM patient_appointment_reminder_sends WHERE appointment_id=$1`, [x1]))[0].n], [{ s: 0, r: 0 }, 0]);
    const src = await patient("ليلى حسين", "07721239876", 1, false);
    const tgt = await patient("ليلى حسين علي", "07731239876", 1);
    await http("PUT", `/api/patients/${src}/reminder-settings`, S.recv1, { mode: "off" });
    await storage.mergePatients(src, tgt);
    same("ز٣. الدمج: إعدادُ المصدر ينتقل إلى هدفٍ بلا إعداد", [(await q(`SELECT enabled FROM patient_reminder_settings WHERE patient_id=$1`, [tgt]))[0]?.enabled,
      (await q(`SELECT count(*)::int n FROM patient_reminder_settings WHERE patient_id=$1`, [src]))[0].n], [false, 0]);
    const src2 = await patient("مها كاظم", "07741239876", 1, false);
    await http("PUT", `/api/patients/${src2}/reminder-settings`, S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 5, time: "10:00" }] });
    await storage.mergePatients(src2, tgt);
    same("ز٤. وللهدف إعدادُه ⟵ يبقى كما هو", [(await q(`SELECT enabled, rules FROM patient_reminder_settings WHERE patient_id=$1`, [tgt]))[0], (await q(`SELECT count(*)::int n FROM patient_reminder_settings WHERE patient_id=$1`, [src2]))[0].n],
      [{ enabled: false, rules: null }, 0]);

    console.log("\n── ط. مراجعة: الحفظُ لا يُسقط تذكيراً حان، والدمجُ لا يُطلق تذكيراً فات ──");
    const p4 = await patient("نور حيدر كريم", "07751239876", 1);
    const url4 = `/api/patients/${p4}/reminder-settings`;
    at("2030-04-01T09:00:00Z");
    const k1 = await mk(p4, "2030-04-05", "12:00");
    at("2030-04-04T16:00:20Z");
    await http("PUT", url4, S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 1, time: "19:00" }, { kind: "offset", daysBefore: 0, time: "08:00" }, { kind: "offset", daysBefore: 3, time: "10:00" }] });
    same("ط١. أُضيف تذكيرٌ بعد السابعة بعشرين ثانية ⟵ «غداً» الباقي يُرسَل في الدورة التالية", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-04T16:00:40Z")), k1), ["day_before"]);
    at("2030-04-01T09:00:00Z");
    const k2 = await mk(p4, "2030-04-07", "12:00");
    await http("PUT", aurl(k2), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 1, time: "19:00" }] });
    at("2030-04-06T16:00:20Z");
    const same2 = await http("PUT", aurl(k2), S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 1, time: "19:00" }] });
    same("ط٢. حفظُ التخصيص نفسِه ثانيةً: لا تدقيقَ ثانٍ ولا تسليح، و«غداً» يُرسَل", [same2.status,
      (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND entity_id=$1 AND action='reminders'`, [k2]))[0].n,
      (await q(`SELECT reminders_armed_at FROM patient_appointments WHERE id=$1`, [k2]))[0].reminders_armed_at?.toISOString(),
      ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-06T16:00:40Z")), k2)], [200, 1, "2030-04-01T09:00:00.000Z", ["day_before"]]);
    at("2030-04-01T09:00:00Z");
    const k3 = await mk(p4, "2030-04-10", "12:00");
    await http("PUT", aurl(k3), S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-04-08T10:00" }, { kind: "offset", daysBefore: 0, time: "08:00" }] });
    same("ط٣أ. التاريخُ المحدّد يصل", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-08T07:05:00Z")), k3), ["at@2030-04-08T10:00"]);
    at("2030-04-09T09:00:00Z");
    same("ط٣. بعده يُعدَّل الآخرُ والمُرسَلُ باقٍ ⟵ ٢٠٠، وتاريخٌ جديدٌ مضى ⟵ ٤٠٠", [
      (await http("PUT", aurl(k3), S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-04-08T10:00" }, { kind: "offset", daysBefore: 0, time: "09:00" }] })).status,
      (await http("PUT", aurl(k3), S.recv1, { mode: "custom", rules: [{ kind: "at", at: "2030-04-08T10:00" }, { kind: "at", at: "2030-04-09T10:00" }] })).status], [200, 400]);
    const k3row = (await http("GET", `/api/patients/${p4}/appointments`, S.recv1)).body?.appointments?.find((x: any) => x.id === k3);
    same("ط٤. الموعدُ يقول ما أُرسل لوقته، وما يرثه «كإعداد المريض» ولو كان مخصّصاً", [k3row?.reminders?.sentKeys, k3row?.reminders?.patientEffective?.length, k3row?.reminders?.mode],
      [["at@2030-04-08T10:00"], 3, "custom"]);
    //  الدمج: المصدرُ على الافتراضيّ وموعدُه اليوم 12:00 وصله «اليوم» 8:00؛ وللهدف «في يوم الموعد 9:00» من أسبوع ⟵ لا «اليوم» ثانٍ بعد الدمج في 10:00.
    const mT = await patient("سلام عادل فهد", "07761239876", 1);
    at("2030-04-08T09:00:00Z");
    await http("PUT", `/api/patients/${mT}/reminder-settings`, S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 0, time: "09:00" }] });
    const mS = await patient("سلام عادل", "07771239876", 1, false);
    const ins = async (pid: number, when: string, created: string) => (await q(`INSERT INTO patient_appointments (patient_id, branch_id, department, kind, scheduled_at, status, created_by, created_at)
      VALUES ($1, 1, 'general', 'doctor_review', $2, 'scheduled', $3, $4) RETURNING id`, [pid, when, RECV1, created]))[0].id as number;
    const m1 = await ins(mS, "2030-04-15T09:00:00Z", "2030-04-14T09:00:00Z");
    //  المصدرُ بلا تطبيق (لا يُدمج ملفّان لكلٍّ منهما أمرُ عملٍ مفتوح) — «اليوم» 8:00 كما يكتبه المشغّل.
    await q(`INSERT INTO patient_appointment_reminder_sends (appointment_id, rule_key, scheduled_at, sent_at) VALUES ($1, 'd0@08:00', '2030-04-15T09:00:00Z', '2030-04-15T05:00:30Z')`, [m1]);
    await q(`UPDATE patient_appointments SET reminded_same_day_at = '2030-04-15T05:00:30Z' WHERE id = $1`, [m1]);
    at("2030-04-15T07:00:00Z");
    await storage.mergePatients(mS, mT);
    same("ط٥. دُمج في 10:00 ⟵ «في يوم الموعد 9:00» الموروثة لا تُرسَل بعده", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-15T07:01:00Z")), m1), []);
    //  والعكس: إعدادُ المصدر القديم ينتقل إلى هدفٍ بلا إعداد، وموعدُ الهدف اليوم 10:00 وصله «اليوم» 8:00.
    const nT = await patient("رنا فاضل", "07781239876", 1);
    const nS = await patient("رنا فاضل عبد", "07791239876", 1, false);
    at("2030-04-01T09:00:00Z");
    await http("PUT", `/api/patients/${nS}/reminder-settings`, S.recv1, { mode: "custom", rules: [{ kind: "offset", daysBefore: 0, time: "07:00" }] });
    const n1 = await ins(nT, "2030-04-20T07:00:00Z", "2030-04-18T09:00:00Z");
    same("ط٦أ. «اليوم» 8:00 للهدف", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-20T05:01:00Z")), n1), ["same_day"]);
    at("2030-04-20T06:00:00Z");
    await storage.mergePatients(nS, nT);
    same("ط٦. دُمج في 9:00 ⟵ «في يوم الموعد 7:00» من المصدر لا تُرسَل لموعد الهدف", ruleKeysOf(await runAppointmentRemindersOnce(new Date("2030-04-20T06:01:00Z")), n1), []);

    console.log("\n── ح. ما تعرضه القائمة ──");
    const list = await http("GET", `/api/patients/${p2}/appointments`, S.recv1);
    const w1row = list.body?.appointments?.find((x: any) => x.id === w1);
    same("ح١. الموعدُ المخصّص بقواعده ولحظاتِه المقروءة", [w1row?.reminders?.mode, w1row?.reminders?.times?.[0]?.label], ["custom", "الأحد 10/03 الساعة 3:30 مساءً"]);
    same("ح٢. ووصفُ التاريخ المطلق", reminderRuleLabel({ kind: "at", at: "2030-03-10T15:30" }), "يوم الأحد 10/03/2030 الساعة 3:30 مساءً");
  } finally {
    srv.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص تذكيرات المواعيد نجحت" : `❌ ${failures} فشل`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
