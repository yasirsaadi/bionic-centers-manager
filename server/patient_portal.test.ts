// بوابةُ المريض (ترحيل ٢٢٤ — قراراتُ المالك ٢٠٢٦-١٢-٠٣). حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية (نسخةٌ من القالب): `npm run test:patient-portal`.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { setPushSenderForTest } from "./web_push/push";
import { setPortalClockForTest, hashToken } from "./patient_portal/store";
import { runAppointmentRemindersOnce } from "./patient_portal/notify";
import { notePortalInvite, portalInviteFor, portalInviteMiddleware } from "./patient_portal/invite_notice";
import { sessionSeriesMiddleware } from "./patient_portal/series_notice";
import { revokeIfStillIneligible } from "./patient_portal/auth";
import { invalidateClosedBranches } from "./branches/closure";
import { softDeletePatient } from "./patients/trash_store";
import { physioPaidGiftSplit, physioPaidGiftTotals, physioPaidGiftLines, giftPhrase } from "@shared/physio_paid_gift";
import { redactForLog } from "./log_redaction";
import { reminderResetAfterReschedule } from "./patient_portal/notify";
import {
  appointmentNoticeText, baghdadMoment, branchPhrase, normalizePortalCode, portalNameKey, PORTAL_LOGIN_FAILED_MESSAGE,
  APPOINTMENT_BRANCH_NOT_PATIENTS, APPOINTMENT_KIND_NOT_FOR_DEPARTMENT, portalLoginDetailsText,
} from "@shared/patient_portal";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) { console.error("Refusing to run: LOCAL TEST database only."); process.exit(1); }
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6971, BASE = `http://127.0.0.1:${PORT}`;
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const ADMIN = 9801, RECV1 = 9802, RECV2 = 9803, MGR1 = 9804, THER = 9805, DOC = 9806, EXP = 9807;
const S = {
  admin: { userId: ADMIN, role: "admin", roles: ["admin"], isAdmin: true, branchId: 1, accessibleBranches: [1, 2, 3], displayName: "المسؤول", permissions: {} },
  recv1: { userId: RECV1, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال بغداد", permissions: { canViewPatients: true, canAddPatients: true, canAddPayments: true } },
  recv2: { userId: RECV2, role: "reception", roles: ["reception"], isAdmin: false, branchId: 3, accessibleBranches: [3], displayName: "استقبال الموصل", permissions: { canViewPatients: true } },
  mgr1: { userId: MGR1, role: "branch_manager", roles: ["branch_manager"], isAdmin: false, branchId: 1, accessibleBranches: [1, 2], displayName: "مدير بغداد", permissions: { canViewPatients: true } },
  ther: { userId: THER, role: "therapist", roles: ["therapist"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "معالج", permissions: { canViewPatients: true } },
  doc: { userId: DOC, role: "doctor", roles: ["doctor"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "طبيب", permissions: { canViewPatients: true } },
  //  استقبالٌ بلا «عرض المرضى» — وحسابٌ يبيع بلا حراسة الملفّ (المحاسب، §4.go).
  recvNoView: { userId: 9810, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "استقبال بلا عرض", permissions: { canViewPatients: false, canAddPatients: true } },
  acct: { userId: 9808, role: "accountant", roles: ["accountant"], isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "محاسب", permissions: { canAddPayments: true } },
};
interface Res { status: number; body: any; headers: Headers; raw: string }
async function http(method: string, path: string, opts: { session?: any; cookie?: string | null; body?: any } = {}): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.session) headers["x-test-session-b64"] = Buffer.from(JSON.stringify(opts.session), "utf8").toString("base64");
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await fetch(BASE + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const raw = await res.text();
  let body: any = null; try { body = JSON.parse(raw); } catch { /* empty */ }
  return { status: res.status, body, headers: res.headers, raw };
}
const staff = (method: string, path: string, session: any, body?: any) => http(method, path, { session, body });
const cookieOf = (r: Res): string | null => {
  const sc = r.headers.get("set-cookie");
  const m = sc && /bc_portal=([^;]*)/.exec(sc);
  return m && m[1] ? `bc_portal=${m[1]}` : null;
};
const login = (name: string, phone: string, code: string | null, cookie?: string) => http("POST", "/api/portal/login", { body: { name, phone, code }, cookie });
/** اتصالُ الإشارة الحيّة كما تفتحه شاشةُ موظّف — أسماءُ الأحداث وحدها. */
async function openLive(session: any): Promise<{ events: string[]; close: () => void }> {
  const ac = new AbortController();
  const events: string[] = [];
  const r = await fetch(`${BASE}/api/live/stream?origin=test-portal`, {
    headers: { accept: "text/event-stream", "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") }, signal: ac.signal,
  });
  if (r.ok && r.body) {
    void (async () => {
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const m of dec.decode(value, { stream: true }).matchAll(/^event: (\S+)/gm)) events.push(m[1]);
        }
      } catch { /* أُغلق */ }
    })();
  }
  return { events, close: () => ac.abort() };
}
const codeOf = async (pid: number) => (await staff("GET", `/api/patients/${pid}/portal`, S.admin)).body?.portalCode as string;

//  الساعةُ محقونة: الخميس ٢٠٣٠-٠١-١٠ ١٢:٠٠ بتوقيت بغداد.
let NOW = new Date("2030-01-10T09:00:00Z");
setPortalClockForTest(() => NOW);
const at = (iso: string) => { NOW = new Date(iso); };

const pushes: { endpoint: string; payload: any }[] = [];
setPushSenderForTest(async (t, payload) => { pushes.push({ endpoint: t.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; });

async function patient(name: string, phone: string | null, branch = 1, extra: Record<string, any> = {}): Promise<number> {
  const { normalizePhone } = await import("@shared/phone");
  const n = phone ? normalizePhone(phone) : null;
  const cols = ["name", "phone", "phone_e164", "address", "age", "height", "weight", "medical_condition", "referral_source", "patient_classification", "branch_id", "total_cost", ...Object.keys(extra)];
  const vals = [name, phone, n && n.ok ? n.e164 : null, "عنوان", "30", "170", "70", "x", "اختبار-البوابة", "new", branch, 0, ...Object.values(extra)];
  return (await q(`INSERT INTO patients (${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, vals))[0].id;
}

async function main() {
  console.log("\n── أ. القواعدُ الخالصة ──");
  const split = physioPaidGiftSplit([{ treatmentType: "روبوت", bought: 30, done: 23, freeKnown: 10 }]);
  same("أ١. مثالُ المالك: ٢٠ مدفوعة + ١٠ مهداة، حضر ٢٣ ⟵ باقي المدفوع ٠ والمهدى ٧", [split[0].paid, split[0].gifted, split[0].paidRemaining, split[0].giftRemaining, split[0].giftDone], [20, 10, 0, 7, 3]);
  same("أ٢. بلا سطور «مجاني» ⟵ الكلُّ مدفوع ولا هديةَ تُقال", (() => { const t = physioPaidGiftTotals(physioPaidGiftSplit([{ treatmentType: "x", bought: 12, done: 2 }])); return [t.paid, t.gifted, physioPaidGiftLines(t).gift]; })(), [12, 0, null]);
  same("أ٣. الهديةُ لا تتجاوز المشترى، والحضورُ فوقه «زائد»", (() => { const r = physioPaidGiftSplit([{ treatmentType: "x", bought: 5, done: 7, freeKnown: 9 }])[0]; return [r.gifted, r.paid, r.giftDone, r.over, r.giftRemaining]; })(), [5, 0, 5, 2, 0]);
  same("أ٤. لكلّ نوعٍ وحده — هديةُ الروبوت لا يغطّيها مدفوعُ الأجهزة",
    physioPaidGiftSplit([{ treatmentType: "روبوت", bought: 5, done: 0, freeKnown: 5 }, { treatmentType: "أجهزة", bought: 10, done: 10 }]).map((r) => [r.paidRemaining, r.giftRemaining]), [[0, 5], [0, 0]]);
  same("أ٥. سطرا المالك", physioPaidGiftLines(physioPaidGiftTotals(split)), { paid: "دفعتَ ثمن 20 جلسة", gift: "لديك 10 جلسات مجانية مهداة من الدكتور ياسر الساعدي" });
  same("أ٦. الاسمُ للمطابقة: الهمزات والتاء المربوطة والفراغات", [portalNameKey(" أحمد  علي   حسن "), portalNameKey("احمد علي حسن")], ["احمدعليحسن", "احمدعليحسن"]);
  same("أ٧. الكودُ بأرقامه العربية يُقبل، وأربعةُ أرقام لا", [normalizePortalCode("١٢٣٤٥"), normalizePortalCode("1234"), normalizePortalCode("12 345")], ["12345", null, "12345"]);
  same("أ٨. يومٌ لا وجودَ له يُردّ", [baghdadMoment("2030-02-31", "10:00"), baghdadMoment("2030-01-11", "10:30")?.toISOString()], [null, "2030-01-11T07:30:00.000Z"]);
  same("أ٩. الهديةُ بعد «لديك» — المثنّى مرفوعٌ وصفتاه تتبعانه (مراجعةُ البوابة)",
    [physioPaidGiftLines(physioPaidGiftTotals(physioPaidGiftSplit([{ treatmentType: "x", bought: 5, done: 0, freeKnown: 2 }]))).gift, giftPhrase(1), giftPhrase(3), giftPhrase(11)],
    ["لديك جلستان مجانيتان مهداتان من الدكتور ياسر الساعدي", "جلسة واحدة مجانية مهداة", "3 جلسات مجانية مهداة", "11 جلسة مجانية مهداة"]);
  //  الأربعاء ١٥ ٢٠:٠٠ بغداد: موعدُ الخميس ١٦ — فات «غداً» ولم يفُت «اليوم»؛ وموعدُ السبت ١٨ — لم يفُت شيء؛ وموعدُ اليوم ١٥ بعد الثامنة — فات الاثنان.
  same("أ١٠. ما فات تذكيرُه بعد تغيير الوقت", [reminderResetAfterReschedule(new Date("2030-01-16T07:00:00Z"), new Date("2030-01-15T17:00:00Z")),
    reminderResetAfterReschedule(new Date("2030-01-18T07:00:00Z"), new Date("2030-01-15T17:00:00Z")), reminderResetAfterReschedule(new Date("2030-01-15T18:00:00Z"), new Date("2030-01-15T17:00:00Z"))],
    [{ dayBeforeServed: true, sameDayServed: false }, { dayBeforeServed: false, sameDayServed: false }, { dayBeforeServed: true, sameDayServed: true }]);

  //  ── الخادم ──
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء'),(3,'الموصل') ON CONFLICT DO NOTHING`);
  for (const [id, role, b, bs] of [[ADMIN, "admin", 1, [1, 2, 3]], [RECV1, "reception", 1, [1]], [RECV2, "reception", 3, [3]], [MGR1, "branch_manager", 1, [1, 2]],
    [THER, "therapist", 1, [1]], [DOC, "doctor", 1, [1]], [EXP, "prosthetics_expert", 1, [1]]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_add_patients, can_add_payments)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true,true,true) ON CONFLICT (id) DO NOTHING`, [id, `portal_u${id}`, `مستخدم ${id}`, role, b, JSON.stringify(bs)]);
  }
  for (const [id, role] of [[9808, "accountant"], [9809, "accountant"], [9810, "reception"]] as any[]) {
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_view_patients, can_add_patients, can_add_payments)
             VALUES ($1,$2,'x',$3,$4,1,'[1]'::jsonb,true,false,$5,true) ON CONFLICT (id) DO NOTHING`, [id, `portal_u${id}`, `مستخدم ${id}`, role, role === "reception"]);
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
  //  ترويسةُ الدعوة على مسارٍ صغير — قبل `registerRoutes` فلا يحجبه شيء.
  const inviteApp = express();
  inviteApp.use(express.json());
  inviteApp.use((req: any, _res, next) => {
    const raw = req.headers["x-test-session-b64"];
    req.session = raw ? { branchSession: JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")) } : {};
    next();
  });
  inviteApp.use(portalInviteMiddleware);
  inviteApp.post("/t/:id/:status", (req, res) => { notePortalInvite(Number(req.params.id)); res.status(Number(req.params.status)).json(req.body ?? {}); });
  inviteApp.post("/pay/:pid/:tag/:free/:status", sessionSeriesMiddleware, async (req, res) => {
    const free = req.params.free === "1";
    await storage.createPayment({ patientId: Number(req.params.pid), branchId: 1, amount: free ? 0 : 35000, isFreeSessions: free, sessionCount: 1, paymentTreatmentType: req.params.tag } as any);
    res.status(Number(req.params.status)).json({});
  });
  const inviteSrv = createServer(inviteApp); inviteSrv.listen(PORT + 1);

  const srv = createServer(app); await registerRoutes(srv, app); srv.listen(PORT);
  await new Promise<void>((r) => srv.once("listening", r));
  try {
    const PHONE = "07701112233";
    //  أ: أحمد — علاجٌ طبيعيّ: ٢٠ مدفوعة + ١٠ مهداة، حضر ٢٣.
    const p1 = await patient("أحمد علي حسن", PHONE, 1, { is_physiotherapy: true, disease_type: "خشونة الركبة" });
    const c1 = (await q(`INSERT INTO patient_cases (patient_id, case_type, status, cost) VALUES ($1,'physiotherapy','active',1500000) RETURNING id`, [p1]))[0].id;
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,$2,1500000,'روبوت',20,'2029-12-01 10:00')`, [p1, c1]);
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, payment_treatment_type, session_count, is_free_sessions, date) VALUES ($1,1,$2,0,'روبوت',10,true,'2029-12-01 10:01')`, [p1, c1]);
    await q(`INSERT INTO visits (patient_id, branch_id, case_id, visit_date, treatment_type) SELECT $1,1,$2,'2029-12-02'::timestamp + (g || ' days')::interval,'روبوت' FROM generate_series(1,23) g`, [p1, c1]);
    //  ب: زينب — على الرقم نفسِه، أمرُ عملٍ قائم.
    const p2 = await patient("زينب أحمد علي", PHONE, 1, { is_amputee: true });
    const wo2 = (await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, status, current_stage, purpose) VALUES ($1,1,$2,'prosthetic','active','mold','initial_build') RETURNING id`, [p2, EXP]))[0].id;
    //  ج: سارة — على الرقم نفسِه، لم تشترِ.
    const p3 = await patient("سارة محمد", PHONE, 1);
    //  د: رقمٌ آخر، فرعُ الموصل، جهازٌ قيد التصنيع.
    const p4 = await patient("علي حسين", "07809998877", 3, { is_amputee: true });
    const c4 = (await q(`INSERT INTO patient_cases (patient_id, case_type, status, cost) VALUES ($1,'prosthetic','active',0) RETURNING id`, [p4]))[0].id;
    await q(`INSERT INTO patient_device_episodes (patient_id, case_id, branch_id, sequence_number, status, agreed_cost, requested_item) VALUES ($1,$2,3,1,'in_manufacturing',0,'full_device')`, [p4, c4]);

    console.log("\n── ب. الموظّف: الأهليةُ والكود ──");
    const s1 = await staff("GET", `/api/patients/${p1}/portal`, S.recv1);
    same("ب١. استقبالُ الفرع يرى: مؤهَّل، وكودٌ بخمسة أرقام، ولا جهاز", [s1.status, s1.body?.eligible, /^\d{5}$/.test(s1.body?.portalCode ?? ""), s1.body?.activeDevices, s1.body?.phone], [200, true, true, 0, PHONE]);
    same("ب٢. استقبالُ فرعٍ آخر ⟵ ٤٠٣، والطبيبُ ⟵ ٤٠٣، والمعالجُ ⟵ ٤٠٣",
      [(await staff("GET", `/api/patients/${p1}/portal`, S.recv2)).status, (await staff("GET", `/api/patients/${p1}/portal`, S.doc)).status, (await staff("GET", `/api/patients/${p1}/portal`, S.ther)).status], [403, 403, 403]);
    const s3 = await staff("GET", `/api/patients/${p3}/portal`, S.recv1);
    same("ب٣. مَن لم يشترِ: غيرُ مؤهَّل ولا كود", [s3.body?.eligible, s3.body?.portalCode], [false, null]);
    same("ب٤. ولا «كود جديد» لغير المؤهَّل", (await staff("POST", `/api/patients/${p3}/portal/code`, S.recv1)).status, 409);
    const rot = await staff("POST", `/api/patients/${p1}/portal/code`, S.recv1);
    same("ب٥. «كود جديد» يتبدّل ويُدقَّق بلا الكود", [rot.status, rot.body?.portalCode !== s1.body?.portalCode,
      (await q(`SELECT count(*)::int n, bool_and(coalesce(new_values,'') NOT LIKE '%'||$2||'%') clean FROM audit_log WHERE entity_type='patient' AND entity_id=$1 AND action='portal_code_rotated'`, [p1, rot.body?.portalCode]))[0]], [200, true, { n: 1, clean: true }]);
    same("ب٦. الكودُ لا يُكتب في سجلّ الطلبات (`portalCode` محجوب) — والاسمُ والهاتفُ يبقيان",
      [JSON.stringify(redactForLog(s1.body)).includes(s1.body.portalCode), JSON.stringify(redactForLog(rot.body)).includes(rot.body.portalCode),
       JSON.stringify(redactForLog(s1.body)).includes(PHONE), "code" in (s1.body ?? {})], [false, false, true, false]);

    console.log("\n── ج. الدخول ──");
    const code1 = await codeOf(p1);
    const live = await openLive(S.recv1);
    await new Promise((r) => setTimeout(r, 1400)); //  إشاراتُ ما سبق (كود جديد) تُفرَّغ أوّلاً.
    live.events.length = 0;
    const ok1 = await login("  احمد  علي حسن ", "+964 770 111 2233", code1.split("").map((d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]).join(""));
    const ck1 = cookieOf(ok1);
    const sc = ok1.headers.get("set-cookie") ?? "";
    same("ج١. الاسمُ بلا همزةٍ وبفراغات، والرقمُ دولياً، والكودُ بأرقامٍ عربية ⟵ يدخل", [ok1.status, ok1.body?.patientId], [200, p1]);
    await new Promise((r) => setTimeout(r, 1400));
    same("ج١ب. والدخولُ يُشير لشاشات الموظّفين (الكودُ في الملفّ المفتوح يتحدّث)", live.events.includes("changed"), true);
    live.close();
    same("ج٢. الملفّ: HttpOnly وSameSite=Lax وسنةٌ كاملة", [/HttpOnly/i.test(sc), /SameSite=Lax/i.test(sc), /Max-Age=31536000/.test(sc), /Path=\//.test(sc)], [true, true, true, true]);
    const token1 = ck1!.split("=")[1];
    const dev1 = (await q(`SELECT id, token_hash FROM patient_portal_devices WHERE patient_id=$1`, [p1]))[0];
    same("ج٣. القاعدةُ تحفظ البصمةَ لا الرمز", [dev1.token_hash === hashToken(token1), dev1.token_hash === token1], [true, false]);
    const code1b = await codeOf(p1);
    same("ج٤. الكودُ لمرّةٍ واحدة: تبدّل بعد الدخول", code1b !== code1, true);
    same("ج٥. وسطرُ تدقيق portal_login بلا الكود", (await q(`SELECT count(*)::int n, bool_and(coalesce(new_values,'') NOT LIKE '%'||$2||'%') clean FROM audit_log WHERE entity_type='patient' AND entity_id=$1 AND action='portal_login'`, [p1, code1]))[0], { n: 1, clean: true });
    const reuse = await login("أحمد علي حسن", PHONE, code1);
    same("ج٦. الكودُ القديم مرّةً ثانية ⟵ ٤٠١", reuse.status, 401);

    console.log("\n── د. فشلٌ واحدُ الشكل ──");
    await q(`DELETE FROM patient_portal_attempts`);
    await q(`INSERT INTO patient_portal_access (patient_id, code) VALUES ($1,'55555') ON CONFLICT (patient_id) DO UPDATE SET code='55555'`, [p3]);
    const fails = [
      await login("أحمد علي", PHONE, code1b),                 // اسمٌ ناقص
      await login("أحمد علي حسن", "07701112234", code1b),       // رقمٌ آخر
      await login("أحمد علي حسن", PHONE, "00000"),              // كودٌ خاطئ
      await login("سارة محمد", PHONE, "55555"),                 // غيرُ مؤهَّلة بكودٍ صحيح
      await login("", "", ""),                                 // فارغ
    ];
    same("د١. كلُّها ٤٠١ بالخطأ نفسِه والرسالة نفسِها والمفاتيح نفسِها",
      fails.map((f) => [f.status, f.body?.error, f.body?.message, Object.keys(f.body ?? {}).sort().join(",")]),
      fails.map(() => [401, "portal_login_failed", PORTAL_LOGIN_FAILED_MESSAGE, "attemptsLeft,error,message"]));
    same("د٢. ولا ملفَّ تعريف مع الفشل", fails.map((f) => cookieOf(f)), fails.map(() => null));

    console.log("\n── هـ. الإيقافُ بعد عشر ──");
    await q(`DELETE FROM patient_portal_attempts`);
    const lefts: number[] = [];
    for (let i = 0; i < 9; i++) lefts.push((await login("أحمد علي حسن", PHONE, "00000")).body?.attemptsLeft);
    same("هـ١. المحاولاتُ الباقية تنقص", lefts, [9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const tenth = await login("أحمد علي حسن", PHONE, "00000");
    same("هـ٢. العاشرة ⟵ ٤٢٩ وربعُ ساعة", [tenth.status, tenth.body?.error, tenth.body?.retryAfterSec], [429, "portal_login_locked", 900]);
    const lockedGood = await login("أحمد علي حسن", PHONE, code1b);
    same("هـ٣. والصحيحُ أثناء الإيقاف ⟵ ٤٢٩ والكودُ باقٍ", [lockedGood.status, await codeOf(p1)], [429, code1b]);
    same("هـ٤. والإيقافُ للرقم لا لغيره: زينب برقمٍ آخر؟ لا — رقمٌ آخر يُقبل فحصُه", (await login("علي حسين", "07809998877", "00000")).status, 401);
    at("2030-01-10T09:16:00Z");
    const after = await login("أحمد علي حسن", PHONE, code1b);
    same("هـ٥. بعد ربع ساعة ⟵ يدخل", after.status, 200);
    const ck1b = cookieOf(after);

    console.log("\n── و. حدُّ العنوان ──");
    await q(`DELETE FROM patient_portal_attempts`);
    let last: Res | null = null;
    for (let i = 0; i < 50; i++) last = await login("لا أحد", `0770${String(3000000 + i)}`, "00000");
    same("و١. خمسون محاولةً من عنوانٍ واحد بأرقامٍ مختلفة ⟵ ٤٢٩", [last?.status, last?.body?.error], [429, "portal_login_locked"]);
    same("و٢. وبعدها رقمٌ لم يُجرَّب ⟵ ٤٢٩", (await login("أحمد علي حسن", PHONE, await codeOf(p1))).status, 429);
    await q(`DELETE FROM patient_portal_attempts`);

    console.log("\n── وب. الحجزُ قبل الفحص — دفعةٌ متزامنة لا تتجاوز العشر ──");
    const codeNow = await codeOf(p1);
    const guesses = Array.from({ length: 40 }, (_, i) => String(20000 + i)).filter((c) => c !== codeNow).slice(0, 25);
    const burst = await Promise.all(guesses.map((c) => login("أحمد علي حسن", PHONE, c)));
    const st = burst.map((b) => b.status);
    same("وب١. خمسٌ وعشرون محاولةً في اللحظة نفسِها ⟵ عشرٌ تُفحص وحدها (٩ × ٤٠١ ثمّ ٤٢٩)، والعدّادُ عشر",
      [st.filter((x) => x === 401).length, st.filter((x) => x === 429).length,
       (await q(`SELECT failures FROM patient_portal_attempts WHERE key=$1`, ["phone:+9647701112233"]))[0]?.failures], [9, 16, 10]);
    same("وب٢. والكودُ الصحيحُ بعدها ⟵ ٤٢٩", (await login("أحمد علي حسن", PHONE, codeNow)).status, 429);
    await q(`DELETE FROM patient_portal_attempts`);
    for (const c of guesses.slice(0, 3)) await login("أحمد علي حسن", PHONE, c);
    const okAfter = await login("أحمد علي حسن", PHONE, codeNow);
    same("وب٣. النجاحُ يردّ حجزَه: الرقمُ من جديد، والعنوانُ ثلاثُ محاولاتٍ خاطئة لا أربع",
      [okAfter.status, (await q(`SELECT count(*)::int n FROM patient_portal_attempts WHERE key LIKE 'phone:%'`))[0].n,
       (await q(`SELECT failures FROM patient_portal_attempts WHERE key LIKE 'ip:%'`))[0]?.failures], [200, 0, 3]);
    await q(`UPDATE patient_portal_devices SET revoked_at = now(), revoke_reason = 'test' WHERE id = (SELECT max(id) FROM patient_portal_devices WHERE patient_id = $1)`, [p1]);
    await q(`DELETE FROM patient_portal_attempts`);

    console.log("\n── وج. لا دخولَ من موقعٍ آخر ──");
    const raw = async (headers: Record<string, string>, body: string) => (await fetch(BASE + "/api/portal/login", { method: "POST", headers, body })).status;
    const jbody = JSON.stringify({ name: "لا أحد", phone: "07705550000", code: "12345" });
    same("وج١. نموذجٌ عاديّ ⟵ ٤١٥، وأصلٌ آخر ⟵ ٤٠٣، و«cross-site» ⟵ ٤٠٣، والأصلُ نفسُه ⟵ يُفحص (٤٠١)",
      [await raw({ "content-type": "application/x-www-form-urlencoded" }, "name=x&phone=07705550000&code=12345"),
       await raw({ "content-type": "application/json", origin: "https://evil.example" }, jbody),
       await raw({ "content-type": "application/json", "sec-fetch-site": "cross-site" }, jbody),
       await raw({ "content-type": "application/json", origin: BASE, "sec-fetch-site": "same-origin" }, jbody)], [415, 403, 403, 401]);
    same("وج٢. وكتابةُ البوابة الأخرى من موقعٍ آخر ⟵ ٤٠٣", (await fetch(BASE + "/api/portal/logout", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example", cookie: ck1 ?? "" }, body: "{}" })).status, 403);
    await q(`DELETE FROM patient_portal_attempts`);

    console.log("\n── ز. العائلة ──");
    const me = await http("GET", "/api/portal/me", { cookie: ck1 });
    same("ز١. صاحبُ الملفّ وعائلتُه المؤهَّلة على الرقم — وسارة (لم تشترِ) وعليّ (رقمٌ آخر) خارجها",
      [me.status, me.body?.self?.id, me.body?.family?.map((f: any) => f.id)], [200, p1, [p1, p2]]);
    same("ز٢. الملفُّ المختار افتراضاً صاحبُه، والجلساتُ مدفوعةٌ ومهداة", [me.body?.selectedId, me.body?.selected?.physio?.totals?.paidRemaining, me.body?.selected?.physio?.totals?.giftRemaining, me.body?.selected?.physio?.lines],
      [p1, 0, 7, { paid: "دفعتَ ثمن 20 جلسة", gift: "لديك 10 جلسات مجانية مهداة من الدكتور ياسر الساعدي" }]);
    same("ز٣. ملفُّ زينب من العائلة ⟵ ٢٠٠", [(await http("GET", `/api/portal/me?patientId=${p2}`, { cookie: ck1 })).body?.selected?.card?.name], ["زينب أحمد علي"]);
    same("ز٤. ملفُّ غيرِ العائلة ⟵ ٤٠٣، وغيرُ المؤهَّل من العائلة ⟵ ٤٠٣",
      [(await http("GET", `/api/portal/me?patientId=${p4}`, { cookie: ck1 })).status, (await http("GET", `/api/portal/me?patientId=${p3}`, { cookie: ck1 })).status], [403, 403]);
    same("ز٥. لا ملفّ ⟵ ٤٠١، وملفٌّ مزوَّر ⟵ ٤٠١، وجلسةُ موظّفٍ وحدها ⟵ ٤٠١",
      [(await http("GET", "/api/portal/me")).status, (await http("GET", "/api/portal/me", { cookie: "bc_portal=" + "A".repeat(43) })).status,
       (await http("GET", "/api/portal/me", { session: S.admin })).status], [401, 401, 401]);
    same("ز٦. ولا شيءَ ممنوع في الردّ (المعاينة · الموظّفون · الكلفة · الكفيل)", ["doctor", "created_by", "display_name", "guarantor", "cost", "مستخدم"].filter((k) => me.raw.includes(k)), []);
    same("ز٧. والملفُّ مع جلسة موظّفٍ على المتصفّح نفسِه يعمل", (await http("GET", "/api/portal/me", { cookie: ck1, session: S.recv1 })).status, 200);

    console.log("\n── ح. التجديدُ المتدحرج والانتهاء ──");
    const exp0 = new Date((await q(`SELECT expires_at FROM patient_portal_devices WHERE id=$1`, [dev1.id]))[0].expires_at).getTime();
    at("2030-01-10T12:00:00Z");
    const r1 = await http("GET", "/api/portal/me", { cookie: ck1 });
    same("ح١. قبل يومٍ لا تجديد", [r1.status, r1.headers.get("set-cookie"), new Date((await q(`SELECT expires_at FROM patient_portal_devices WHERE id=$1`, [dev1.id]))[0].expires_at).getTime()], [200, null, exp0]);
    at("2030-01-12T09:00:00Z");
    const r2 = await http("GET", "/api/portal/me", { cookie: ck1 });
    const exp1 = new Date((await q(`SELECT expires_at FROM patient_portal_devices WHERE id=$1`, [dev1.id]))[0].expires_at).getTime();
    same("ح٢. بعد يومين ⟵ سنةٌ من الآن ويُعاد الملفّ", [r2.status, exp1 === NOW.getTime() + 365 * 86400_000, /bc_portal=/.test(r2.headers.get("set-cookie") ?? "")], [200, true, true]);
    at("2031-01-13T09:00:00Z");
    const r3 = await http("GET", "/api/portal/me", { cookie: ck1 });
    same("ح٣. بعد سنةٍ بلا فتح ⟵ ٤٠١ ويُمحى الملفّ", [r3.status, /bc_portal=;/.test(r3.headers.get("set-cookie") ?? "")], [401, true]);
    at("2030-01-12T09:00:00Z");

    console.log("\n── ط. الإخراجُ والأهلية ──");
    const devs = await staff("GET", `/api/patients/${p1}/portal`, S.recv1);
    same("ط١. الموظّفُ يرى جهازين بلا رمز", [devs.body?.activeDevices, devs.raw.includes(token1), devs.raw.includes("token")], [2, false, false]);
    same("ط٢. استقبالُ فرعٍ آخر لا يُخرج ⟵ ٤٠٣", (await staff("POST", `/api/patients/${p1}/portal/devices/${dev1.id}/revoke`, S.recv2)).status, 403);
    const rv = await staff("POST", `/api/patients/${p1}/portal/devices/${dev1.id}/revoke`, S.recv1);
    same("ط٣. «إخراج» ⟵ الجهازُ ٤٠١ والآخرُ يعمل، وسطرُ تدقيق",
      [rv.status, (await http("GET", "/api/portal/me", { cookie: ck1 })).status, (await http("GET", "/api/portal/me", { cookie: ck1b })).status,
       (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='patient' AND entity_id=$1 AND action='portal_device_revoked'`, [p1]))[0].n], [200, 401, 200, 1]);
    same("ط٤. جهازُ مريضٍ آخر بمسار هذا المريض ⟵ ٤٠٤", (await staff("POST", `/api/patients/${p4}/portal/devices/${dev1.id}/revoke`, S.admin)).status, 404);
    //  زينب تدخل، ثمّ يُلغى أمرُها فتخرج من الأهلية.
    const ckZ = cookieOf(await login("زينب أحمد علي", PHONE, await codeOf(p2)));
    same("ط٥. زينب تدخل وترى أحمد", (await http("GET", "/api/portal/me", { cookie: ckZ })).body?.family?.map((f: any) => f.id), [p2, p1]);
    await q(`UPDATE prosthetic_work_orders SET status='cancelled' WHERE id=$1`, [wo2]);
    same("ط٦. أُلغي أمرُها ⟵ جهازُها ٤٠١، وتخرج من عائلة أحمد", [(await http("GET", "/api/portal/me", { cookie: ckZ })).status,
      (await http("GET", "/api/portal/me", { cookie: ck1b })).body?.family?.map((f: any) => f.id)], [401, [p1]]);
    same("ط٦ب. وجهازُها خرج فعلاً (لا «نشطاً» لا يُستعمل) واشتراكُ إشعاراته معه", 
      (await q(`SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int active, count(*) FILTER (WHERE revoke_reason='ineligible')::int gone FROM patient_portal_devices WHERE patient_id=$1`, [p2]))[0],
      { active: 0, gone: 1 });
    await q(`UPDATE prosthetic_work_orders SET status='active' WHERE id=$1`, [wo2]);
    same("ط٦ج. فإن عادت مؤهَّلةً فلا جهازَ نشطاً يحجب تنبيهَ «نزّل التطبيق»",
      (await q(`SELECT count(*)::int n FROM patient_portal_devices WHERE patient_id=$1 AND revoked_at IS NULL AND expires_at > now()`, [p2]))[0].n, 0);
    //  ط٦د–ط٦و: الإخراجُ بفقد الأهليّة و«نزّل التطبيق» بعد الشراء متسلسلان بقفل الأهليّة (مراجعةُ Codex على #875).
    {
      const ckZ2 = cookieOf(await login("زينب أحمد علي", PHONE, await codeOf(p2)));
      const devZ2 = Number((await q(`SELECT id FROM patient_portal_devices WHERE patient_id=$1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1`, [p2]))[0]?.id);
      same("ط٦د. مؤهَّلةٌ ⟵ «أخرِج إن لم تكن مؤهَّلة» لا يُخرج", [!!ckZ2, await revokeIfStillIneligible(devZ2, p2),
        (await q(`SELECT revoked_at IS NULL AS a FROM patient_portal_devices WHERE id=$1`, [devZ2]))[0].a], [true, false, true]);
      const settle = async <T,>(pr: Promise<T>, ms: number) => Promise.race([pr.then(() => "done"), new Promise((r) => setTimeout(() => r("waiting"), ms))]);
      //  (١) الإخراجُ يجري (القفلُ ممسوك والجهازُ مُخرَجٌ غيرَ ملتزَم) ⟵ فحصُ الشراء ينتظر ثمّ يرى الجهازَ مُخرَجاً فيُعلن.
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT pg_advisory_xact_lock(hashtext('portal_eligibility'), $1)", [p2]);
        await c.query("UPDATE patient_portal_devices SET revoked_at=now(), revoke_reason='ineligible' WHERE id=$1", [devZ2]);
        const inv = portalInviteFor([p2]);
        const mid = await settle(inv, 400);
        await c.query("COMMIT");
        same("ط٦ه. فحصُ «نزّل التطبيق» ينتظر إخراجاً جارياً ثمّ يُعلن لها", [mid, await inv], ["waiting", p2]);
      } finally { c.release(); }
      //  (٢) فقدت الأهليّةَ، وفحصُ الشراء يمسك القفل، والشراءُ يلتزم قبل أن يُفلت ⟵ الإخراجُ ينتظر ثمّ يعيد الفحص فلا يُخرج.
      const ckZ3 = cookieOf(await login("زينب أحمد علي", PHONE, await codeOf(p2)));
      const devZ3 = Number((await q(`SELECT id FROM patient_portal_devices WHERE patient_id=$1 AND revoked_at IS NULL ORDER BY id DESC LIMIT 1`, [p2]))[0]?.id);
      await q(`UPDATE prosthetic_work_orders SET status='cancelled' WHERE id=$1`, [wo2]);
      const c2 = await pool.connect();
      try {
        await c2.query("BEGIN");
        await c2.query("SELECT pg_advisory_xact_lock(hashtext('portal_eligibility'), $1)", [p2]);
        const rv2 = revokeIfStillIneligible(devZ3, p2);
        const mid2 = await settle(rv2, 400);
        await q(`UPDATE prosthetic_work_orders SET status='active' WHERE id=$1`, [wo2]);
        await c2.query("COMMIT");
        same("ط٦و. شراءٌ التُزم قبل الإخراج ⟵ الجهازُ يبقى، والطلبُ التالي ٢٠٠", [!!ckZ3, mid2, await rv2,
          (await q(`SELECT revoked_at IS NULL AS a FROM patient_portal_devices WHERE id=$1`, [devZ3]))[0].a,
          (await http("GET", "/api/portal/me", { cookie: ckZ3 })).status], [true, "waiting", false, true, 200]);
      } finally { c2.release(); }
      await q(`UPDATE patient_portal_devices SET revoked_at=now(), revoke_reason='test' WHERE patient_id=$1 AND revoked_at IS NULL`, [p2]);
    }
    //  مريضٌ في السلّة.
    const p5 = await patient("حسن كريم", "07711112222", 1);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,100000,'تمارين',4,'2029-12-01 10:00')`, [p5]);
    const code5 = await codeOf(p5);
    const ck5 = cookieOf(await login("حسن كريم", "07711112222", code5));
    await softDeletePatient({ patientId: p5, reason: "اختبار", actor: { userId: ADMIN, role: "admin", isAdmin: true, permissions: {}, scope: null } as any });
    same("ط٧. مريضٌ في السلّة ⟵ جهازُه ٤٠١ ولا يدخل بكوده", [(await http("GET", "/api/portal/me", { cookie: ck5 })).status,
      (await login("حسن كريم", "07711112222", await q(`SELECT code FROM patient_portal_access WHERE patient_id=$1`, [p5]).then((r) => r[0].code))).status], [401, 401]);

    console.log("\n── ي. المواعيد ──");
    const endpoint = "https://fcm.googleapis.com/fcm/send/portal-test-1";
    const sub = await http("POST", "/api/portal/push/subscribe", { cookie: ck1b, body: { endpoint, keys: { p256dh: "B".repeat(87), auth: "C".repeat(22) } } });
    same("ي٠. المريضُ يفعّل إشعارات هاتفه", [sub.status, (await http("GET", "/api/portal/me", { cookie: ck1b })).body?.push?.subscribed], [200, true]);
    const subBody = { endpoint, keys: { p256dh: "B".repeat(87), auth: "C".repeat(22) } };
    const where = async () => [(await q(`SELECT count(*)::int n FROM staff_push_subscriptions WHERE endpoint=$1`, [endpoint]))[0].n,
      (await q(`SELECT count(*)::int n FROM patient_push_subscriptions WHERE endpoint=$1`, [endpoint]))[0].n];
    await staff("POST", "/api/push/subscribe", S.recv1, subBody);
    const afterStaff = await where();
    await http("POST", "/api/portal/push/subscribe", { cookie: ck1b, body: subBody });
    same("ي٠ب. العنوانُ الواحد لهويّةٍ واحدة: الموظّفُ يأخذه من المريض، والمريضُ يأخذه من الموظّف", [afterStaff, await where()], [[1, 0], [0, 1]]);
    const bName = (await q(`SELECT name FROM branches WHERE id=1`))[0].name;
    pushes.length = 0;
    const body = { caseId: c1, branchId: 1, date: "2030-01-13", time: "10:30", kind: "physio_session", patientNote: "أحضر الحذاء الرياضي" };
    //  **المواعيدُ لمن اشترى** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣): مريضٌ عاين ولم يشترِ ⟵ ٤٠٩ «appointment_not_eligible» ولا صفَّ يُكتب، والمؤهَّلُ كما كان.
    const neBefore = (await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1`, [p3]))[0].n;
    const ne = await staff("POST", `/api/patients/${p3}/appointments`, S.recv1, { branchId: 1, date: "2030-01-13", time: "10:30", kind: "doctor_review", department: "general" });
    same("ي٠ج. **مَن لم يشترِ لا يُحدَّد له موعد** ⟵ ٤٠٩ بسببه ولا صفّ",
      [ne.status, ne.body?.code, (await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1`, [p3]))[0].n - neBefore], [409, "appointment_not_eligible", 0]);
    same("ي١. المعالجُ والطبيبُ لا يحدّدان ⟵ ٤٠٣", [(await staff("POST", `/api/patients/${p1}/appointments`, S.ther, body)).status, (await staff("POST", `/api/patients/${p1}/appointments`, S.doc, body)).status], [403, 403]);
    same("ي١ب. والاستقبالُ بلا «عرض المرضى» ⟵ ٤٠٣ (لا تحديدَ ولا قائمةَ يومٍ بأسماء المرضى وهواتفهم)",
      [(await staff("POST", `/api/patients/${p1}/appointments`, S.recvNoView, body)).status, (await staff("GET", `/api/appointments?branchId=1&date=2030-01-13`, S.recvNoView)).status,
       (await staff("GET", `/api/patients/${p1}/appointments`, S.recvNoView)).status], [403, 403, 403]);
    same("ي٢. استقبالُ فرعٍ لا يرى المريض ⟵ ٤٠٣، وفرعٌ ليس من فروعه ⟵ ٤٠٣",
      [(await staff("POST", `/api/patients/${p1}/appointments`, S.recv2, { ...body, branchId: 3 })).status, (await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, { ...body, branchId: 3 })).status], [403, 403]);
    await q(`UPDATE branches SET temporarily_closed = true WHERE id = 2`); invalidateClosedBranches();
    same("ي٣. فرعٌ مغلق ⟵ ٤٠٩ (والمسؤولُ نفسُه)، ولغير المسؤول كأنه ليس من فروعه ⟵ ٤٠٣",
      [(await staff("POST", `/api/patients/${p1}/appointments`, S.admin, { ...body, branchId: 2 })).status, (await staff("POST", `/api/patients/${p1}/appointments`, S.mgr1, { ...body, branchId: 2 })).status], [409, 403]);
    await q(`UPDATE branches SET temporarily_closed = false WHERE id = 2`); invalidateClosedBranches();
    same("ي٤. «أخرى» بلا وصف ⟵ ٤٠٠، ووقتٌ مضى ⟵ ٤٠٠",
      [(await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, { ...body, kind: "other" })).status, (await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, { ...body, date: "2030-01-01" })).status], [400, 400]);
    same("ي٤ب. ولا كتابةَ ولا صندوق من المرفوض", [(await q(`SELECT count(*)::int n FROM patient_appointments`))[0].n, (await q(`SELECT count(*)::int n FROM patient_inbox`))[0].n, pushes.length], [0, 0, 0]);
    //  ي٤ج–ي٤ز: النوعُ بقسمه والفرعُ فرعُ المريض لقسمه (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣).
    const optsRes = await staff("GET", `/api/patients/${p1}/appointment-options`, S.recv1);
    const physioOpt = optsRes.body?.options?.find((o: any) => o.caseId === c1);
    const genOpt = optsRes.body?.options?.find((o: any) => o.value === "general");
    same("ي٤ج. خياراتُ النافذة: قسمُ العلاج الطبيعيّ بأنواعه وحدها وفرعِ المريض، و«عام» مراجعةٌ و«أخرى»",
      [optsRes.status, physioOpt?.kinds, physioOpt?.branchIds, genOpt?.kinds],
      [200, ["doctor_review", "physio_session", "reassessment", "other"], [1], ["doctor_review", "other"]]);
    const castRes = await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, { ...body, kind: "cast" });
    same("ي٤د. «أخذ القياس والقالب» لقسم العلاج الطبيعيّ ⟵ ٤٠٠ بنصّه", [castRes.status, castRes.body?.message], [400, APPOINTMENT_KIND_NOT_FOR_DEPARTMENT]);
    const otherBranch = await staff("POST", `/api/patients/${p1}/appointments`, S.admin, { ...body, branchId: 3 });
    same("ي٤هـ. فرعٌ ليس فرعَ المريض ⟵ ٤٠٠ ولو للمسؤول", [otherBranch.status, otherBranch.body?.message], [400, APPOINTMENT_BRANCH_NOT_PATIENTS]);
    await q(`UPDATE patient_cases SET branch_id = 3 WHERE id = $1`, [c1]);
    const opts3 = await staff("GET", `/api/patients/${p1}/appointment-options`, S.admin);
    same("ي٤و. القسمُ في فرعٍ مكتوب ⟵ موعدُه هناك وحده، وفرعُ التسجيل يُردّ",
      [opts3.body?.options?.find((o: any) => o.caseId === c1)?.branchIds, (await staff("POST", `/api/patients/${p1}/appointments`, S.admin, { ...body, branchId: 1 })).status],
      [[3], 400]);
    await q(`UPDATE patient_cases SET branch_id = NULL WHERE id = $1`, [c1]);
    same("ي٤ز. ولا كتابةَ من المرفوض", (await q(`SELECT count(*)::int n FROM patient_appointments`))[0].n, 0);
    const cr = await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, body);
    const apptId = cr.body?.appointment?.id;
    const badEdit = await staff("PATCH", `/api/appointments/${apptId}`, S.recv1, { kind: "delivery" });
    same("ي٤ح. تعديلُ موعد العلاج الطبيعيّ إلى «تسليم الجهاز» ⟵ ٤٠٠", [badEdit.status, badEdit.body?.message], [400, APPOINTMENT_KIND_NOT_FOR_DEPARTMENT]);
    await new Promise((r) => setTimeout(r, 300));
    const expected = `تمّ تحديد موعد جلسة علاج طبيعي مهداة من الدكتور ياسر لـأحمد يوم الأحد 13/01 الساعة 10:30 ص في ${branchPhrase(bName)} — قسم العلاج الطبيعي`;
    same("ي٥. الاستقبالُ يحدّد ⟵ ٢٠١ بقسم الحالة", [cr.status, cr.body?.appointment?.department, cr.body?.appointment?.createdByName], [201, "physiotherapy", "مستخدم 9802"]);
    same("ي٦. سطرُ تدقيق appointment/create", (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND entity_id=$1 AND action='create' AND user_id=$2`, [apptId, RECV1]))[0].n, 1);
    same("ي٧. صفٌّ في صندوق المريض بنصّ المالك (يذكر القسم)", (await q(`SELECT text FROM patient_inbox WHERE appointment_id=$1`, [apptId])).map((r) => r.text), [expected]);
    same("ي٨. وإشعارُ هاتفٍ بالنصّ نفسِه إلى /p", pushes.map((p) => [p.endpoint, p.payload.body, p.payload.url]), [[endpoint, expected, "/p"]]);
    const mine = await http("GET", "/api/portal/me", { cookie: ck1b });
    same("ي٩. المريضُ يراه قادماً بلا مَن حدّده", [mine.body?.selected?.appointments?.upcoming?.map((a: any) => [a.id, a.title, a.departmentLabel, a.time, a.patientNote]), mine.raw.includes("مستخدم 9802"), mine.body?.unread],
      [[[apptId, "جلسة علاج طبيعي مهداة من الدكتور ياسر", "العلاج الطبيعي", "10:30 ص", "أحضر الحذاء الرياضي"]], false, 1]);
    const ckZ2 = cookieOf(await login("زينب أحمد علي", PHONE, await codeOf(p2)));
    same("ي١٠. وزينب (العائلة) ترى الصندوقَ نفسَه", (await http("GET", "/api/portal/inbox", { cookie: ckZ2 })).body?.items?.map((i: any) => [i.patientId, i.text]), [[p1, expected]]);
    //  زينب تفعّل إشعاراتها، ثمّ يُلغى أمرُها (تخرج من الأهلية) ويُحدَّد لها موعد ⟵ لا إشعارَ لهاتفها ولا لعائلتها.
    await http("POST", "/api/portal/push/subscribe", { cookie: ckZ2, body: { endpoint: "https://fcm.googleapis.com/fcm/send/portal-test-z", keys: { p256dh: "F".repeat(87), auth: "G".repeat(22) } } });
    await q(`UPDATE prosthetic_work_orders SET status='cancelled' WHERE id=$1`, [wo2]);
    pushes.length = 0;
    const zAppt = await staff("POST", `/api/patients/${p2}/appointments`, S.admin, { branchId: 1, date: "2030-01-14", time: "10:00", kind: "fitting", department: "prosthetic" });
    await new Promise((r) => setTimeout(r, 300));
    //  ومنذ ملاحظة المالك ٢٠٢٦-١٢-٠٣ لا يُحدَّد موعدٌ لمن خرج من الأهلية أصلاً (٤٠٩) — فلا صفَّ ولا إشعار.
    same("ي١٠ب. موعدٌ لمن خرج من الأهلية ⟵ يُردّ ٤٠٩ فلا إشعارَ هاتفٍ له ولا لعائلته (والجهازُ القديم غيرُ مُخرَج)",
      [zAppt.status, zAppt.body?.code, pushes.length, (await q(`SELECT count(*)::int n FROM patient_portal_devices WHERE patient_id=$1 AND revoked_at IS NULL`, [p2]))[0].n > 0], [409, "appointment_not_eligible", 0, true]);
    await q(`UPDATE prosthetic_work_orders SET status='active' WHERE id=$1`, [wo2]);
    pushes.length = 0;
    const zAppt2 = await staff("POST", `/api/patients/${p2}/appointments`, S.admin, { branchId: 1, date: "2030-01-14", time: "11:00", kind: "fitting", department: "prosthetic" });
    await new Promise((r) => setTimeout(r, 300));
    same("ي١٠ج. وعادت مؤهَّلة ⟵ يصل هاتفَها وهاتفَ أحمد", pushes.map((p) => p.endpoint).sort(), [endpoint, "https://fcm.googleapis.com/fcm/send/portal-test-z"].sort());
    await staff("POST", `/api/appointments/${zAppt2.body?.appointment?.id}/status`, S.admin, { status: "cancelled", reason: "اختبار" });
    //  إشعارُ الإلغاء يُرسل بلا انتظار — يُنتظر وصولُه قبل التصفير فلا يُحسب على التغيير التالي.
    await new Promise((r) => setTimeout(r, 300));
    pushes.length = 0;
    const pt = await staff("PATCH", `/api/appointments/${apptId}`, S.recv1, { time: "12:00" });
    await new Promise((r) => setTimeout(r, 300));
    same("ي١١. تغييرُ الوقت ⟵ إشعارُ «تغيير» وسطرُ تدقيقٍ بالقديم والجديد", [pt.status, pushes.length, String(pushes[0]?.payload?.body ?? "").startsWith("تمّ تغيير موعد جلسة علاج طبيعي مهداة من الدكتور ياسر لـأحمد إلى يوم الأحد 13/01 الساعة 12:00 م"),
      (await q(`SELECT old_values::jsonb->>'scheduledAt' o, new_values::jsonb->>'scheduledAt' n FROM audit_log WHERE entity_type='appointment' AND entity_id=$1 AND action='update'`, [apptId]))[0]],
      [200, 2, true, { o: "2030-01-13T07:30:00.000Z", n: "2030-01-13T09:00:00.000Z" }]); // هاتفُه وهاتفُ زينب (العائلة)
    same("ي١٢. المعالجُ لا يعدّل ولا يغيّر الحالة ⟵ ٤٠٣", [(await staff("PATCH", `/api/appointments/${apptId}`, S.ther, { time: "13:00" })).status,
      (await staff("POST", `/api/appointments/${apptId}/status`, S.ther, { status: "attended" })).status], [403, 403]);
    same("ي١٣. القائمةُ اليومية للفرع", [(await staff("GET", `/api/appointments?branchId=1&date=2030-01-13`, S.recv1)).body?.appointments?.map((a: any) => [a.id, a.time]),
      (await staff("GET", `/api/appointments?branchId=1&date=2030-01-13`, S.ther)).status, (await staff("GET", `/api/appointments?branchId=1&date=2030-01-13`, S.recv2)).status],
      [[[apptId, "12:00"]], 403, 403]);
    same("ي١٤. الإلغاءُ بلا سبب ⟵ ٤٠٠", (await staff("POST", `/api/appointments/${apptId}/status`, S.recv1, { status: "cancelled" })).status, 400);
    pushes.length = 0;
    const cn = await staff("POST", `/api/appointments/${apptId}/status`, S.recv1, { status: "cancelled", reason: "طلب المريض" });
    await new Promise((r) => setTimeout(r, 300));
    same("ي١٥. الإلغاءُ بسبب ⟵ إشعارُ «إلغاء» وتدقيق، والسببُ لا يصل المريض", [cn.status, String(pushes[0]?.payload?.body ?? "").startsWith("تمّ إلغاء موعد"),
      (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND entity_id=$1 AND action='status'`, [apptId]))[0].n,
      (await http("GET", "/api/portal/me", { cookie: ck1b })).raw.includes("طلب المريض")], [200, true, 1, false]);
    same("ي١٦. والملغى لا يُعدَّل ولا تتغيّر حالتُه ⟵ ٤٠٩", [(await staff("PATCH", `/api/appointments/${apptId}`, S.recv1, { time: "13:00" })).status,
      (await staff("POST", `/api/appointments/${apptId}/status`, S.recv1, { status: "attended" })).status], [409, 409]);

    console.log("\n── ك. التذكير ──");
    //  الآن الأحد ١٢:٠٠ بغداد (١٢ كانون الثاني) — موعدٌ للغد (الاثنين) وآخرُ ملغى وآخرُ للاثنين حُدّد بعد السابعة.
    at("2030-01-12T09:00:00Z");
    const mk = async (date: string, time: string) => (await staff("POST", `/api/patients/${p1}/appointments`, S.recv1, { caseId: c1, branchId: 1, date, time, kind: "reassessment" })).body?.appointment?.id;
    const a1 = await mk("2030-01-13", "10:00");
    const a2 = await mk("2030-01-13", "11:00");
    await staff("POST", `/api/appointments/${a2}/status`, S.recv1, { status: "cancelled", reason: "x" });
    same("ك١. قبل السابعة مساءً لا تذكير", (await runAppointmentRemindersOnce(new Date("2030-01-12T15:00:00Z"))).sent, []);
    at("2030-01-12T16:30:00Z");
    const a3 = await mk("2030-01-13", "09:00");
    pushes.length = 0;
    const d1 = await runAppointmentRemindersOnce(new Date("2030-01-12T16:05:00Z"));
    await new Promise((r) => setTimeout(r, 300));
    same("ك٢. السابعةُ وخمسُ دقائق ⟵ «غداً» للمحدَّد وحده (لا الملغى، ولا ما حُدّد بعد السابعة)", d1.sent, [{ id: a1, kind: "day_before" }]);
    same("ك٣. بنصّ «تذكير: غداً» وإشعار", [(await q(`SELECT text FROM patient_inbox WHERE appointment_id=$1 AND kind='appointment_day_before'`, [a1]))[0]?.text?.startsWith("تذكير: غداً موعد إعادة تقييم لـأحمد"), pushes.length], [true, 2]); // هاتفُه وهاتفُ زينب
    same("ك٤. ومرّةً واحدة", (await runAppointmentRemindersOnce(new Date("2030-01-12T17:00:00Z"))).sent, []);
    const d2 = await runAppointmentRemindersOnce(new Date("2030-01-13T05:05:00Z"));
    same("ك٥. الثامنةُ صباحاً ⟵ «اليوم» للموعدين المحدَّدين", d2.sent.map((s) => s.id).sort(), [a1, a3].sort());
    same("ك٦. ومرّةً واحدة", (await runAppointmentRemindersOnce(new Date("2030-01-13T05:30:00Z"))).sent, []);
    at("2030-01-13T05:30:00Z");
    const a4 = await mk("2030-01-13", "15:00");
    same("ك٧. موعدُ اليوم حُدّد بعد الثامنة ⟵ لا تذكيرَ «اليوم»", (await runAppointmentRemindersOnce(new Date("2030-01-13T06:00:00Z"))).sent.filter((s) => s.id === a4), []);
    same("ك٨. ولا تذكيرَ لموعدٍ مضى", (await runAppointmentRemindersOnce(new Date("2030-01-14T16:05:00Z"))).sent.filter((s) => s.id === a1 || s.id === a3), []);
    //  تغييرُ الوقت بعد تذكيرٍ سبق ⟵ يُعاد التذكيرُ للوقت الجديد (ببصمةٍ جديدة لا تصطدم بالقديمة).
    at("2030-01-14T06:00:00Z");
    const b1 = await mk("2030-01-16", "10:00");
    const b2 = await mk("2030-01-20", "11:00");
    same("ك٩. «غداً» للموعد الأوّل", (await runAppointmentRemindersOnce(new Date("2030-01-15T16:05:00Z"))).sent.filter((x) => x.id === b1), [{ id: b1, kind: "day_before" }]);
    at("2030-01-15T17:00:00Z");
    await staff("PATCH", `/api/appointments/${b1}`, S.recv1, { date: "2030-01-18" });
    pushes.length = 0;
    const rb = await runAppointmentRemindersOnce(new Date("2030-01-17T16:05:00Z"));
    await new Promise((r) => setTimeout(r, 300));
    same("ك١٠. غُيّر إلى السبت ⟵ «غداً» يصل ثانيةً للوقت الجديد: صفٌّ جديد وإشعار",
      [rb.sent.filter((x) => x.id === b1), (await q(`SELECT count(*)::int n FROM patient_inbox WHERE appointment_id=$1 AND kind='appointment_day_before'`, [b1]))[0].n, pushes.length > 0],
      [[{ id: b1, kind: "day_before" }], 2, true]);
    //  تغييرُ الوقت بعد ساعة تذكير الوقت الجديد ⟵ إشعارُ «التغيير» يكفي، ولا تذكيرَ «غداً» بعده بدقيقة؛ و«اليوم» يصل في موعده.
    at("2030-01-17T17:00:00Z");
    await staff("PATCH", `/api/appointments/${b2}`, S.recv1, { date: "2030-01-18" });
    same("ك١١. غُيّر بعد السابعة إلى الغد ⟵ لا «غداً» بعد إشعار التغيير", (await runAppointmentRemindersOnce(new Date("2030-01-17T17:01:00Z"))).sent.filter((x) => x.id === b2), []);
    same("ك١٢. و«اليوم» يصلهما صباحَ السبت", (await runAppointmentRemindersOnce(new Date("2030-01-18T05:05:00Z"))).sent.filter((x) => x.id === b1 || x.id === b2).map((x) => [x.id, x.kind]).sort(),
      [[b1, "same_day"], [b2, "same_day"]].sort());

    console.log("\n── ل. الصندوق ──");
    const inb = await http("GET", "/api/portal/inbox", { cookie: ck1b });
    same("ل١. الأحدثُ أوّلاً وغيرُ المقروء", [inb.body?.items?.length > 3, inb.body?.unread === inb.body?.items?.filter((i: any) => !i.read).length], [true, true]);
    const foreign = (await q(`INSERT INTO patient_inbox (patient_id, kind, text) VALUES ($1,'x','لعليّ') RETURNING id`, [p4]))[0].id;
    same("ل٢. صفُّ غيرِ العائلة ⟵ ٤٠٤ ولا يُقرأ", [(await http("POST", `/api/portal/inbox/${foreign}/read`, { cookie: ck1b })).status,
      (await q(`SELECT read_at FROM patient_inbox WHERE id=$1`, [foreign]))[0].read_at], [404, null]);
    same("ل٣. «قراءة الكلّ» للعائلة", [(await http("POST", "/api/portal/inbox/read-all", { cookie: ck1b })).status, (await http("GET", "/api/portal/me", { cookie: ck1b })).body?.unread], [200, 0]);

    console.log("\n── م. «نزّل التطبيق للمريض» ──");
    const p6 = await patient("مريم جاسم", "07722223333", 1);
    const ih = async (id: number, status: number, body: any = {}) => {
      const r = await fetch(`http://127.0.0.1:${PORT + 1}/t/${id}/${status}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return r.headers.get("x-portal-invite");
    };
    same("م١. غيرُ المؤهَّل ⟵ لا ترويسة", await ih(p6, 200), null);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,100000,'تمارين',4,'2029-12-01 10:00')`, [p6]);
    same("م٢. مؤهَّلٌ بلا جهاز ⟵ ٢xx وحده، و«مكرَّر» لا", [await ih(p6, 200), await ih(p6, 201), await ih(p6, 400), await ih(p6, 500), await ih(p6, 200, { duplicate: true })], [String(p6), String(p6), null, null, null]);
    same("م٣. وله جهازٌ نشِط ⟵ لا ترويسة", await ih(p1, 200), null);
    //  الكاتبُ الحقيقيّ: دفعةٌ بجلساتٍ مدفوعة لمريضٍ لم يشترِ قبلها.
    const p7 = await patient("نور هادي", "07733334444", 1, { is_physiotherapy: true });
    await q(`UPDATE patients SET total_cost = 100000 WHERE id = $1`, [p7]);
    await q(`INSERT INTO patient_cases (patient_id, case_type, status, cost) VALUES ($1,'physiotherapy','active',100000)`, [p7]);
    const pay = await staff("POST", "/api/payments", S.recv1, { patientId: p7, branchId: 1, amount: 100000, paymentTreatmentType: "تمارين", sessionCount: 4 });
    if (pay.status !== 201) console.log(pay.raw);
    same("م٤. «إضافة دفعة» بجلساتٍ مدفوعة ⟵ ٢٠١ وترويسةُ رقم المريض", [pay.status, pay.headers.get("x-portal-invite")], [201, String(p7)]);
    const gift = await staff("POST", "/api/payments", S.admin, { patientId: p3, branchId: 1, amount: 0, paymentTreatmentType: "تمارين", sessionCount: 2, isFreeSessions: true });
    same("م٥. وهديةٌ وحدها ⟵ لا ترويسة", gift.headers.get("x-portal-invite"), null);
    //  مَن حفظ الشراءَ ولا يحرس الملفّ (المحاسب) يرى النافذةَ — لهذا المريض وحده.
    const p10 = await patient("كرار ماجد", "07744445555", 1);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,100000,'تمارين',4,'2029-12-01 10:00')`, [p10]);
    const acctBefore = (await staff("GET", `/api/patients/${p10}/portal`, S.acct)).status;
    const ihAs = async (id: number, session: any) => (await fetch(`http://127.0.0.1:${PORT + 1}/t/${id}/200`, { method: "POST",
      headers: { "content-type": "application/json", "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64") }, body: "{}" })).headers.get("x-portal-invite");
    const hdr = await ihAs(p10, S.acct);
    const acctAfter = await staff("GET", `/api/patients/${p10}/portal`, S.acct);
    same("م٦. المحاسبُ بعد شرائه ⟵ يقرأ كودَ المريض للنافذة (وقبله ٤٠٣)، ومريضٌ آخر ⟵ ٤٠٣، وموظّفٌ آخر بلا إذن ⟵ ٤٠٣",
      [acctBefore, hdr, acctAfter.status, /^\d{5}$/.test(acctAfter.body?.portalCode ?? ""), (await staff("GET", `/api/patients/${p6}/portal`, S.acct)).status,
       (await staff("GET", `/api/patients/${p10}/portal`, { ...S.acct, userId: 9809 })).status], [403, String(p10), 200, true, 403, 403]);
    //  تسعيرُ جلساتٍ كلُّها هدية ⟵ لا دعوةَ ولا أهلية؛ والخصمُ الجزئيّ شراءٌ ⟵ دعوة.
    const p11 = await patient("هدى سالم", "07755556666", 1, { is_physiotherapy: true });
    const giftOnly = await staff("POST", `/api/patients/${p11}/price-physio`, S.recv1, { entries: [{ treatmentType: "روبوت", sessionCount: 4, isFree: true }] });
    if (giftOnly.status !== 200) console.log(giftOnly.raw);
    same("م٧. تسعيرٌ كلُّه «منها مهداة» ⟵ لا ترويسة، والمريضُ غيرُ مؤهَّل (الخطّةُ بلا كلفة)",
      [giftOnly.status, giftOnly.headers.get("x-portal-invite"), (await staff("GET", `/api/patients/${p11}/portal`, S.recv1)).body?.eligible], [200, null, false]);
    const p12 = await patient("سلمى فاضل", "07766667777", 1, { is_physiotherapy: true });
    const freeAll = await staff("POST", `/api/patients/${p12}/price-physio`, S.recv1, { entries: [{ treatmentType: "روبوت", sessionCount: 4 }], discount: { isFree: true } });
    if (freeAll.status !== 200) console.log(freeAll.raw);
    same("م٨. التبرّعُ بالجلسات كلِّها ⟵ لا ترويسة ولا أهلية", [freeAll.status, freeAll.headers.get("x-portal-invite"), (await staff("GET", `/api/patients/${p12}/portal`, S.recv1)).body?.eligible], [200, null, false]);
    const p13 = await patient("مها عادل", "07777778888", 1, { is_physiotherapy: true });
    const cut = await staff("POST", `/api/patients/${p13}/price-physio`, S.recv1, { entries: [{ treatmentType: "روبوت", sessionCount: 4 }], discount: { finalPrice: 200000, reason: "humanitarian" } });
    if (cut.status !== 200) console.log(cut.raw);
    same("م٩. خصمٌ جزئيّ بلا دفع الآن ⟵ ترويسةُ الدعوة، والمريضُ مؤهَّل", [cut.status, cut.headers.get("x-portal-invite"), (await staff("GET", `/api/patients/${p13}/portal`, S.recv1)).body?.eligible], [200, String(p13), true]);
    const giftMore = await staff("POST", `/api/patients/${p13}/price-physio`, S.recv1, { entries: [{ treatmentType: "روبوت", sessionCount: 2, isFree: true }] });
    same("م١٠. ثمّ هديةٌ وحدها لمؤهَّلٍ بلا جهاز ⟵ ليست شراءً فلا ترويسة", [giftMore.status, giftMore.headers.get("x-portal-invite")], [200, null]);

    console.log("\n── ن. الحذفُ والدمج ──");
    //  عليّ: كودٌ وجهازٌ واشتراكٌ وصندوقٌ وموعد ثمّ حذفٌ نهائيّ.
    const ck4 = cookieOf(await login("علي حسين", "07809998877", await codeOf(p4)));
    await http("POST", "/api/portal/push/subscribe", { cookie: ck4, body: { endpoint: "https://fcm.googleapis.com/fcm/send/portal-test-4", keys: { p256dh: "D".repeat(87), auth: "E".repeat(22) } } });
    await staff("POST", `/api/patients/${p4}/appointments`, S.admin, { caseId: c4, branchId: 3, date: "2030-02-01", time: "09:00", kind: "fitting" });
    const counts = async (pid: number) => (await q(`SELECT
      (SELECT count(*) FROM patient_portal_access WHERE patient_id=$1)::int a, (SELECT count(*) FROM patient_portal_devices WHERE patient_id=$1)::int d,
      (SELECT count(*) FROM patient_push_subscriptions s JOIN patient_portal_devices d ON d.id=s.device_id WHERE d.patient_id=$1)::int s,
      (SELECT count(*) FROM patient_inbox WHERE patient_id=$1)::int i, (SELECT count(*) FROM patient_appointments WHERE patient_id=$1)::int ap`, [pid]))[0];
    same("ن١. لعليّ صفٌّ في كلّ جدول", Object.values(await counts(p4)).every((n) => Number(n) > 0), true);
    await storage.deletePatient(p4);
    same("ن٢. الحذفُ النهائيّ ينجح ولا يبقى شيء", [await counts(p4), (await q(`SELECT count(*)::int n FROM patient_push_subscriptions WHERE endpoint LIKE '%portal-test-4'`))[0].n], [{ a: 0, d: 0, s: 0, i: 0, ap: 0 }, 0]);
    //  الدمج: نور (المصدر) في مريم (الهدف).
    const ck7 = cookieOf(await login("نور هادي", "07733334444", await codeOf(p7)));
    await staff("POST", `/api/patients/${p7}/appointments`, S.admin, { branchId: 1, date: "2030-02-02", time: "09:00", kind: "doctor_review", department: "physiotherapy" });
    const src = await counts(p7);
    await storage.mergePatients(p7, p6);
    const tgt = await counts(p6);
    same("ن٣. الدمج: المواعيدُ والصندوقُ تنتقل، وأجهزةُ المصدر وكودُه تُحذف",
      [src.ap, src.i, tgt.ap, tgt.i, (await q(`SELECT count(*)::int n FROM patient_portal_devices WHERE patient_id=$1`, [p7]))[0].n,
       (await http("GET", "/api/portal/me", { cookie: ck7 })).status], [1, 1, 1, 1, 0, 401]);

    console.log("\n── ص. مواعيدُ البكج تلقائياً ──");
    const pS = await patient("حسن شقي صخي", "07722223333", 1, { is_physiotherapy: true });
    const cS = (await q(`INSERT INTO patient_cases (patient_id, branch_id, case_type, status, cost) VALUES ($1,1,'physiotherapy','active',245000) RETURNING id`, [pS]))[0].id;
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,$2,245000,'تمارين',7,'2029-12-01 10:00')`, [pS, cS]);
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, payment_treatment_type, session_count, is_free_sessions, date) VALUES ($1,1,$2,0,'تمارين',3,true,'2029-12-01 10:01')`, [pS, cS]);
    const so = await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1);
    same("ص١. المقترحُ: ٧ مدفوعة و٣ مهداة بلا موعد، وفرعُ قسمه", [so.status, so.body?.toSchedule, so.body?.branchIds, so.body?.caseId], [200, { paid: 7, gift: 3 }, [1], cS]);
    same("ص١ب. المعالجُ لا يرتّب ⟵ ٤٠٣", (await staff("GET", `/api/patients/${pS}/session-series-options`, S.ther)).status, 403);
    const days = ["2030-02-02", "2030-02-03", "2030-02-04", "2030-02-05", "2030-02-06", "2030-02-07", "2030-02-09", "2030-02-11", "2030-02-13", "2030-02-16"];
    //  النافذةُ ترسل الفرزَ مقلوباً (المهدى أوّلاً) — والخادمُ يفرز بترتيب الزمن: أوّلُ سبعة مدفوعة.
    const items = days.map((d, i) => ({ date: d, time: "10:00", sessionPay: i < 3 ? "gift" : "paid" }));
    const inboxBefore = (await q(`SELECT count(*)::int n FROM patient_inbox WHERE patient_id=$1`, [pS]))[0].n;
    const pushBefore = pushes.length;
    same("ص٢. فرعٌ ليس فرعَ المريض ⟵ ٤٠٠", (await staff("POST", `/api/patients/${pS}/appointments/series`, S.admin, { branchId: 3, items })).status, 400);
    same("ص٢ب. موعدان في الوقت نفسِه ⟵ ٤٠٠", (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: [items[0], items[0]] })).status, 400);
    same("ص٢ج. أكثرُ من الباقي (١١ لعشرٍ) ⟵ ٤٠٩", (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: [...items, { date: "2030-02-18", time: "10:00", sessionPay: "gift" }] })).status, 409);
    const sr = await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items, patientNote: "احضر بملابس رياضية" });
    const saved = await q(`SELECT session_pay, kind, department, case_id, series_key FROM patient_appointments WHERE patient_id=$1 ORDER BY scheduled_at`, [pS]);
    same("ص٣. صادق ⟵ ٢٠١ وعشرةُ مواعيد جلسات بقسمها، المدفوعُ أوّلاً بالزمن ثمّ المهدى، ومفتاحُ جدولٍ واحد",
      [sr.status, sr.body?.count, saved.map((r) => r.session_pay).join(","), new Set(saved.map((r) => r.series_key)).size, saved.every((r) => r.kind === "physio_session" && r.department === "physiotherapy" && Number(r.case_id) === Number(cS))],
      [201, 10, "paid,paid,paid,paid,paid,paid,paid,gift,gift,gift", 1, true]);
    same("ص٤. العنوانُ مفروز في قائمة الموظّف", [sr.body?.appointments?.[0]?.title, sr.body?.appointments?.[9]?.title], ["جلسة علاج طبيعي مدفوعة", "جلسة علاج طبيعي مهداة من الدكتور ياسر"]);
    await new Promise((r) => setTimeout(r, 300));
    const inbS = await q(`SELECT kind, text FROM patient_inbox WHERE patient_id=$1 ORDER BY id DESC`, [pS]);
    same("ص٥. **إشعارٌ واحد** للجدول كلِّه بعدده وفرزه", [(inbS.length - inboxBefore), inbS[0]?.kind, /10 جلسات/.test(inbS[0]?.text ?? ""), /7 مدفوعة و3 مهداة/.test(inbS[0]?.text ?? "")], [1, "appointment_series", true, true]);
    same("ص٥ب. ولا إشعارَ هاتفٍ لمريضٍ بلا جهاز (والصندوقُ وحده)", pushes.length - pushBefore, 0);
    same("ص٦. بعد المصادقة لا باقٍ بلا موعد، ومصادقةٌ ثانية ⟵ ٤٠٩",
      [(await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1)).body?.toSchedule,
       (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: [{ date: "2030-02-20", time: "10:00", sessionPay: "paid" }] })).status],
      [{ paid: 0, gift: 0 }, 409]);
    const rem = await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1 AND scheduled_at::date = '2030-02-02'::date`, [pS]);
    same("ص٧. وتذكيرُ «غداً» لكلّ موعدٍ منها كما هو", [rem[0].n, (await runAppointmentRemindersOnce(new Date("2030-02-01T16:05:00Z"))).sent.length >= 1], [1, true]);
    //  ص٩: تجديدُ البكج — جلستان مدفوعتان أُضيفتا والمواعيدُ القائمة فيها ثلاثٌ «مهداة» ⟵ الباقي بلا موعد مهداتان، والجدولُ الجديد يُعيد فرزَ القائم.
    await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, payment_treatment_type, session_count, date) VALUES ($1,1,$2,70000,'تمارين',2,'2029-12-02 10:00')`, [pS, cS]);
    const so2 = await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1);
    same("ص٩. بعد التجديد: الطابورُ عشرة والمدفوعُ تسع ⟵ الباقي بلا موعد ٠ مدفوعة و٢ مهداة", [so2.body?.queued, so2.body?.toSchedule], [10, { paid: 0, gift: 2 }]);
    const sr2 = await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: [{ date: "2030-02-01", time: "09:00", sessionPay: "gift" }, { date: "2030-02-18", time: "10:00", sessionPay: "gift" }] });
    const all2 = await q(`SELECT session_pay FROM patient_appointments WHERE patient_id=$1 AND status='scheduled' ORDER BY scheduled_at`, [pS]);
    same("ص٩ب. موعدٌ جديد قبل القائم: **الطابورُ كلُّه بالزمن** — أوّلُ تسعٍ مدفوعة ثمّ ثلاثٌ مهداة، ومواعيدُ قائمة تغيّر فرزُها بسطر تدقيق",
      [sr2.status, all2.map((r) => r.session_pay).join(","),
       (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND action='session_pay' AND new_values::jsonb->>'sessionPay' IS NOT NULL AND entity_id IN (SELECT id FROM patient_appointments WHERE patient_id=$1)`, [pS]))[0].n > 0],
      [201, "paid,paid,paid,paid,paid,paid,paid,paid,paid,gift,gift,gift", true]);
    const firstAppt = (await q(`SELECT id FROM patient_appointments WHERE patient_id=$1 ORDER BY scheduled_at LIMIT 1`, [pS]))[0].id;
    await staff("POST", `/api/appointments/${firstAppt}/status`, S.recv1, { status: "cancelled", reason: "اختبار" });
    same("ص٩ج. إلغاءُ أوّل موعد يزحزح الفرز: الطابورُ أحدَ عشرَ ⟵ تسعٌ مدفوعة ثمّ مهداتان",
      (await q(`SELECT session_pay FROM patient_appointments WHERE patient_id=$1 AND status='scheduled' ORDER BY scheduled_at`, [pS])).map((r) => r.session_pay).join(","),
      "paid,paid,paid,paid,paid,paid,paid,paid,paid,gift,gift");
    console.log("\n── ر. تعديلُ ترتيب المواعيد (للاستقبال ومدير الفرع والمسؤول — لا المريض) ──");
    //  الحالُ الآن: أحدَ عشرَ موعداً قائماً (تسعٌ مدفوعة ومهداتان)، والباقي ٩ مدفوعة و٣ مهداة ⟵ واحدةٌ مهداة بلا موعد.
    const ro = await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1);
    const qIds: number[] = (ro.body?.queuedItems ?? []).map((r: any) => r.id);
    const seen = (b: any) => (b?.queuedItems ?? []).map((r: any) => ({ id: r.id, stamp: r.stamp }));
    const qSeen = seen(ro.body);
    same("ر١. الطابورُ القائم بأوقاته وما يتّسع له التعديل (الباقي كلُّه)",
      [qIds.length, ro.body?.rescheduleCapacity, ro.body?.queuedItems?.[0]?.date, ro.body?.queuedItems?.[0]?.time, ro.body?.queuedItems?.[0]?.patientNote],
      [11, { paid: 9, gift: 3 }, "2030-02-02", "10:00", "احضر بملابس رياضية"]);
    const newDays = ["2030-03-02", "2030-03-04", "2030-03-06", "2030-03-09", "2030-03-11", "2030-03-13", "2030-03-16", "2030-03-18", "2030-03-20", "2030-03-23", "2030-03-25", "2030-03-27"];
    const rItems = newDays.map((d) => ({ date: d, time: "14:00", sessionPay: "paid" }));
    same("ر٢. المريضُ لا يعدّل موعداً: كوكي تطبيقه على باب الموظّف ⟵ ٤٠١، ولا بابَ كتابةٍ للمواعيد في تطبيقه",
      [(await http("POST", `/api/patients/${pS}/appointments/series`, { cookie: ck1b, body: { branchId: 1, items: rItems, replace: qSeen } })).status,
       (await http("PATCH", `/api/portal/appointments/${qIds[0]}`, { cookie: ck1b, body: { date: "2030-03-02" } })).status >= 400,
       (await http("POST", `/api/portal/appointments/${qIds[0]}/status`, { cookie: ck1b, body: { status: "cancelled", reason: "x" } })).status >= 400],
      [401, true, true]);
    same("ر٢ب. والمعالجُ لا يعدّل ⟵ ٤٠٣", (await staff("POST", `/api/patients/${pS}/appointments/series`, S.ther, { branchId: 1, items: rItems, replace: qSeen })).status, 403);
    same("ر٣. طابورٌ تغيّر بعد فتح النافذة ⟵ ٤٠٩، ومعرّفاتٌ غير صالحة ⟵ ٤٠٠، وأكثرُ من الباقي كلِّه (١٣ لاثنتي عشرة) ⟵ ٤٠٩",
      [(await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: rItems, replace: qSeen.slice(1) })).status,
       (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: rItems, replace: [] })).status,
       (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: [...rItems, { date: "2030-03-30", time: "14:00" }], replace: qSeen })).status],
      [409, 400, 409]);
    //  زميلٌ غيّر وقتَ موعدٍ بعد فتح النافذة (المعرّفاتُ نفسُها) ⟵ ٤٠٩ لا كتابةٌ فوقه؛ ثمّ تُفتح النافذةُ من جديد.
    await staff("PATCH", `/api/appointments/${qIds[3]}`, S.recv1, { time: "11:30" });
    same("ر٣ب. وقتٌ غيّره زميلٌ بعد فتح النافذة ⟵ ٤٠٩ (البصمةُ لا المعرّفُ وحده)",
      (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: rItems, replace: qSeen })).status, 409);
    const ro2 = await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1);
    qSeen.splice(0, qSeen.length, ...seen(ro2.body));
    //  موعدٌ في فرعٍ خارج فروع الموظّف ⟵ ٤٠٣ (كتعديل الموعد الواحد)، والمسؤولُ يمرّ.
    await q(`UPDATE patient_appointments SET branch_id = 2 WHERE id = $1`, [qIds[5]]);
    const qSeenB = seen((await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1)).body);
    same("ر٣ج. بين مواعيده موعدٌ في فرعٍ ليس من فروع الاستقبال ⟵ ٤٠٣",
      (await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: rItems, replace: qSeenB })).status, 403);
    await q(`UPDATE patient_appointments SET branch_id = 1 WHERE id = $1`, [qIds[5]]);
    //  ملاحظةُ موعدٍ بعينه وفرزٌ مخزَّن قديم: بلا ملاحظةٍ جديدة تبقى لموعدها، والتدقيقُ يكتب المخزَّن.
    await q(`UPDATE patient_appointments SET patient_note = 'أحضر صورة الأشعة', session_pay = 'gift' WHERE id = $1`, [qIds[2]]);
    qSeen.splice(0, qSeen.length, ...seen((await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1)).body));
    const keepR = await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: newDays.slice(0, 11).map((d) => ({ date: d, time: "12:00" })), replace: qSeen });
    const notes = await q(`SELECT id, patient_note FROM patient_appointments WHERE id = ANY($1::int[]) ORDER BY scheduled_at`, [qIds]);
    const aud = (await q(`SELECT old_values FROM audit_log WHERE entity_type='appointment' AND action='update' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [qIds[2]]))[0];
    same("ر٣د. بلا ملاحظةٍ جديدة تبقى ملاحظةُ كلّ موعدٍ له، والتدقيقُ يكتب الفرزَ المخزَّن قبل التعديل",
      [keepR.status, notes.find((r) => Number(r.id) === qIds[2])?.patient_note, notes.find((r) => Number(r.id) === qIds[0])?.patient_note,
       JSON.parse(aud.old_values).sessionPay],
      [200, "أحضر صورة الأشعة", "احضر بملابس رياضية", "gift"]);
    qSeen.splice(0, qSeen.length, ...seen((await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1)).body));
    await q(`UPDATE patient_appointments SET reminded_day_before_at = now() WHERE id = $1`, [qIds[0]]);
    const cancelledBefore = (await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1 AND status='cancelled'`, [pS]))[0].n;
    const inbR0 = (await q(`SELECT count(*)::int n FROM patient_inbox WHERE patient_id=$1`, [pS]))[0].n;
    const rr = await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: rItems, replace: qSeen, patientNote: "الترتيب الجديد" });
    const afterR = await q(`SELECT id, session_pay, series_key, patient_note, reminded_day_before_at, to_char(scheduled_at AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI') AS at FROM patient_appointments WHERE patient_id=$1 AND status='scheduled' ORDER BY scheduled_at`, [pS]);
    same("ر٤. التعديلُ ⟵ ٢٠٠: المواعيدُ القائمة نُقلت في مكانها (المعرّفاتُ نفسُها) وواحدٌ أُضيف للمهداة الباقية، بالأيّام الجديدة والساعة، والفرزُ تسعٌ ثمّ ثلاث، ومفتاحٌ واحد، والملاحظةُ الجديدة، ولا إلغاء",
      [rr.status, rr.body?.rescheduled, afterR.length, qIds.every((id) => afterR.some((r) => Number(r.id) === id)), afterR.map((r) => r.at.slice(0, 10)).join(","), afterR.every((r) => r.at.endsWith("14:00")),
       afterR.map((r) => r.session_pay).join(","), new Set(afterR.map((r) => r.series_key)).size, afterR.every((r) => r.patient_note === "الترتيب الجديد"),
       (await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1 AND status='cancelled'`, [pS]))[0].n - cancelledBefore],
      [200, true, 12, true, newDays.join(","), true, "paid,paid,paid,paid,paid,paid,paid,paid,paid,gift,gift,gift", 1, true, 0]);
    same("ر٤ب. التذكيرُ يُعاد تسليحُه لما تغيّر وقتُه، وكلُّ موعدٍ نُقل بسطر تدقيق «update» بالقديم والجديد",
      [afterR.every((r) => r.reminded_day_before_at == null),
       (await q(`SELECT count(*)::int n FROM audit_log WHERE entity_type='appointment' AND action='update' AND notes = 'أُعيد ترتيب مواعيد البكج' AND entity_id IN (SELECT id FROM patient_appointments WHERE patient_id=$1)`, [pS]))[0].n],
      [true, 22]);
    await new Promise((r) => setTimeout(r, 300));
    const inbR = await q(`SELECT kind, text FROM patient_inbox WHERE patient_id=$1 ORDER BY id DESC`, [pS]);
    same("ر٥. **إشعارٌ واحد** يقول «أُعيد ترتيب» بالعدد والفرز", [inbR.length - inbR0, inbR[0]?.kind, /^أُعيد ترتيب مواعيد 12 جلسة/.test(inbR[0]?.text ?? ""), /9 مدفوعة و3 مهداة/.test(inbR[0]?.text ?? "")], [1, "appointment_series", true, true]);
    //  تقصيرٌ: خمسةُ مواعيد يوماً بعد يوم ⟵ الخمسةُ الأولى تُنقل والسبعةُ الباقية تُلغى بسببٍ مكتوب، فتعود جلساتُها «بلا موعد».
    const ids2 = seen((await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1)).body);
    const shortDays = ["2030-04-05", "2030-04-07", "2030-04-09", "2030-04-11", "2030-04-13"];
    const rs2 = await staff("POST", `/api/patients/${pS}/appointments/series`, S.recv1, { branchId: 1, items: shortDays.map((d) => ({ date: d, time: "09:30" })), replace: ids2 });
    const so3 = await staff("GET", `/api/patients/${pS}/session-series-options`, S.recv1);
    same("ر٦. تقصيرُ الجدول: ٢٠٠ وخمسةٌ قائمة والسبعةُ الزائدة ملغاة بسببها، والباقي بلا موعد يعود (٤ مدفوعة و٣ مهداة)",
      [rs2.status, so3.body?.queued, (await q(`SELECT count(*)::int n FROM patient_appointments WHERE patient_id=$1 AND status='cancelled' AND status_reason='أُعيد ترتيب مواعيد البكج'`, [pS]))[0].n, so3.body?.toSchedule],
      [200, 5, 7, { paid: 4, gift: 3 }]);

    //  الترويسة: دفعةٌ بجلسات علاجٍ طبيعيّ داخل طلبٍ ناجح ⟵ «رتّب مواعيد هذه الجلسات»؛ والأطرافُ والخطأ لا.
    const hdrS = async (path: string) => (await fetch(`http://127.0.0.1:${PORT + 1}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).headers.get("x-session-series");
    same("ص٨. جلساتُ علاجٍ طبيعيّ ⟵ الترويسةُ برقم المريض، والمهداةُ كذلك، والأطرافُ لا، وردٌّ فاشلٌ لا",
      [await hdrS(`/pay/${pS}/${encodeURIComponent("تمارين")}/0/201`), await hdrS(`/pay/${pS}/${encodeURIComponent("تمارين")}/1/201`),
       await hdrS(`/pay/${pS}/${encodeURIComponent("أطراف صناعية")}/0/201`), await hdrS(`/pay/${pS}/${encodeURIComponent("تمارين")}/0/409`)],
      [String(pS), String(pS), null, null]);

    console.log("\n── س. الخروج ──");
    const lo = await http("POST", "/api/portal/logout", { cookie: ck1b });
    same("س١. «خروج» ⟵ الجهازُ مُخرَج واشتراكُه محذوف والملفُّ يُمحى", [lo.status, (await http("GET", "/api/portal/me", { cookie: ck1b })).status,
      (await q(`SELECT count(*)::int n FROM patient_push_subscriptions WHERE endpoint=$1`, [endpoint]))[0].n, /bc_portal=;/.test(lo.headers.get("set-cookie") ?? "")], [200, 401, 0, true]);
    //  بياناتُ الدخول نصّاً واحداً للنسخ وواتساب (طلبُ المالك ٢٠٢٦-١٢-٠٣): الرابطُ ثمّ الاسمُ ثمّ الرقمُ تحته ثمّ الكود.
    same("س٣. بياناتُ الدخول بترتيب صفحة الدخول: الاسمُ ثمّ الرقمُ تحته ثمّ الكود",
      portalLoginDetailsText({ url: "https://x.example/p", name: " حسن شقي صخي ", phone: "07722223333", code: "04217" }).split("\n").slice(1, 5),
      ["الرابط: https://x.example/p", "الاسم: حسن شقي صخي", "رقم الهاتف: 07722223333", "الكود: 04217"]);
    same("س٢. ونصُّ الإشعار العامّ بلا قسمٍ لـ«عام»", appointmentNoticeText("created", { patientName: "أحمد علي", kind: "other", kindNote: "استلام تقرير", scheduledAt: new Date("2030-01-13T07:30:00Z"), branchName: "مركز بغداد للعلاج الطبيعي", department: "general" }),
      "تمّ تحديد موعد استلام تقرير لـأحمد يوم الأحد 13/01 الساعة 10:30 ص في مركز بغداد للعلاج الطبيعي");
  } finally {
    srv.close(); inviteSrv.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص بوابة المريض نجحت" : `❌ ${failures} فشل`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
