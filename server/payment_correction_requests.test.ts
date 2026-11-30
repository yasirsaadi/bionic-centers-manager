// **«طلب تصحيح المدفوعات (بموافقة المسؤول)»** (طلبُ المالك ٢٠٢٦-١١-٢٩، ترحيل ٢٠٦، §4.hh التكملة) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:payment-correction-requests`.
//
//   «اجعل منتظر وغيره من موظّفي الاستعلامات يتمكّنون من التغيير مثل صلاحياتي كمسؤول بشرط أن يأتي اعتمادٌ لي أعتمده ليتم تنفيذ الأمر».
//
//   • **أ**: المفتاح والترحيل — العمودُ مطفأٌ لكلّ حساب، والترحيلُ يُعاد بلا خطأ، والمسؤولُ يشعله بسطر تدقيق، والجلسةُ تحمله، والقاعدةُ المشتركة.
//   • **ب**: كلُّ حقلٍ طلب — المبلغُ والتاريخُ والوسمُ والمجّانيُّ والملاحظةُ وعددُ الجلسات والحذف، ولا شيءَ يُطبَّق قبل الاعتماد، وطلبٌ ثانٍ يُردّ بنصّه.
//   • **ج**: تلغرام — تنبيهُ المسؤول بما تغيّر قبل ← بعد والسبب، وردُّ القرار لطالبه وحده.
//   • **د**: الاعتمادُ يطبّق من الكاتب الواحد (والبطاقةُ والقيدُ يتحرّكان)، والرفضُ لا يغيّر شيئاً.
//   • **هـ**: الرؤية — «بانتظار اعتماد المسؤول» على صفّ الدفعة، و«طلباتي» لصاحبها وحده.
//   • **و**: عقدُ الواجهة — الأزرارُ بقاعدة الخادم، والوسمُ، والشريطُ، ونافذةُ المستخدم.
//   • **ح**: تحقّقُ فرع تكلفة القسم (§4.hh التكملة ٣) — مريضُ «المحذوفات» لا يُعتمد طلبُ دفعته (والرفضُ والاستعادةُ مفتوحان)، واعتمادُ المتقادم مع
//     طلبٍ جديد على الدفعة نفسِها في اللحظة نفسِها بلا جمود (٩١٩ ⟵ المريض ⟵ صفُّ الطلب).

import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import { pool } from "./db";
import { approveCorrection, requestPaymentCorrection, STALE_REQUEST_LAPSE_NOTE } from "./payments/correction_store";
import { PATIENT_IN_TRASH_APPROVAL_MESSAGE } from "./payments/correction_common";
import { storage } from "./storage";
import { registerRoutes } from "./routes";
import { seedChartOfAccounts } from "./migrations/seed_chart_of_accounts";
import { resolveStaffRecipients } from "./staff_telegram/dispatcher";
import * as migration206 from "./migrations/206_payment_correction_requester";
import * as migration208 from "./migrations/208_payment_switch_unified";
import { eligibleStaffEvents, REQUESTER_REPLY_EVENTS, staffEventDeliverable } from "@shared/staff_notifications";
import { paymentEditMode, paymentDeleteMode, canRequestPaymentCorrection, paymentCorrectionChangeLines, paymentCorrectionSwitchAfterRoleToggle } from "@shared/payment_correction_access";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6911;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-طلب-تصحيح-الدفعات";
const B1 = 1, B2 = 2;
const ADMIN = 9871, RECV = 9872, RECV_NO = 9873, MGR = 9874, RECV_B2 = 9875, RECV_NV = 9876, LEGACY = 9877;
//  حساباتُ قسم «ط» (ترحيل ٢٠٨) — تُزرع هناك وحدها.
const M_EDIT = 9880, M_DEL = 9881, M_NOVIEW = 9882, M_ADMIN = 9883, M_NONE = 9884, M_HAS = 9885;
const USERS = [ADMIN, RECV, RECV_NO, MGR, RECV_B2, RECV_NV, LEGACY, M_EDIT, M_DEL, M_NOVIEW, M_ADMIN, M_NONE, M_HAS];

const S: Record<string, any> = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: B1, accessibleBranches: [B1, B2], displayName: "المسؤول", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "منتظر", permissions: {} },
  recvNo: { userId: RECV_NO, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبالٌ بلا مفتاح", permissions: {} },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "مدير بغداد", permissions: {} },
  recvB2: { userId: RECV_B2, role: "reception", isAdmin: false, branchId: B2, accessibleBranches: [B2], displayName: "استقبالُ الفرع الثاني", permissions: {} },
  recvNv: { userId: RECV_NV, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبالٌ بلا عرض المدفوعات", permissions: {} },
  //  «تعديل المدفوعات» و«حذف المدفوعات» وحدهما — تقاعدا (§4.hh التكملة ٤، ترحيل ٢٠٨) فلا يمنحان شيئاً.
  legacy: { userId: LEGACY, role: "branch_manager", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "مديرٌ بالمفتاحين القديمين", permissions: {} },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return (await pool.query(text, params)).rows as T[];
}
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

async function mkPatient(label: string, cost: number): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification, is_physiotherapy)
     VALUES ($1,'07701234567',$2,'40','172','78','ألم',$3,$4,'new',true) RETURNING id`, [`${MARK} ${label}`, MARK, B1, cost]);
  return r[0].id;
}
const mkCase = async (pid: number, cost: number) => (await q<{ id: number }>(
  `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source) VALUES ($1,$2,'physiotherapy',$3,'manual') RETURNING id`,
  [pid, B1, cost]))[0].id;

/** دفعةٌ عبر النقطة الحقيقية (المسؤول) — بقيدها المحاسبيّ وقسمها كما يكتبها الإنشاء. */
async function mkPayment(pid: number, amount: number, extra: Record<string, unknown> = {}): Promise<number> {
  const r = await http("POST", "/api/payments", S.admin, {
    patientId: pid, branchId: B1, amount, paymentTreatmentType: "روبوت", sessionCount: 4, notes: "دفعة الاختبار", ...extra,
  });
  if (r.status !== 201) throw new Error(`mkPayment ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id;
}
const payment = async (id: number) => (await q<any>(`SELECT * FROM payments WHERE id=$1`, [id]))[0] ?? null;
const pendingReq = async (id: number) => (await q<any>(
  `SELECT * FROM financial_correction_requests WHERE target_type='payment' AND target_id=$1 AND status='pending'`, [id]))[0] ?? null;
const reqCount = async (id: number) => (await q<{ n: number }>(
  `SELECT count(*)::int n FROM financial_correction_requests WHERE target_type='payment' AND target_id=$1`, [id]))[0].n;
const journalCount = async (id: number) => (await q<{ n: number }>(
  `SELECT count(*)::int n FROM journal_entries WHERE source_type='payment' AND source_id=$1`, [id]))[0].n;
const card = async (pid: number, caseId: number) =>
  ((await http("GET", `/api/patients/${pid}/cases`, S.admin)).body as any[]).find((c: any) => c.id === caseId);
const outbox = (ev: string) => q<any>(`SELECT text, link_path, exclude_user_id, target_user_ids FROM staff_notification_outbox
    WHERE event_type = $1 AND (text LIKE $2 OR target_user_ids && $3::int[]) ORDER BY id`, [ev, `%${MARK}%`, USERS]);
const patchPay = (id: number, s: any, body: any) => http("PATCH", `/api/payments/${id}`, s, body);
const approve = (reqId: number, note?: string) => http("POST", `/api/admin/payment-corrections/${reqId}/approve`, S.admin, { decisionNote: note ?? null });
const reject = (reqId: number, note?: string) => http("POST", `/api/admin/payment-corrections/${reqId}/reject`, S.admin, { decisionNote: note ?? null });

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  await q(`DELETE FROM staff_notification_outbox WHERE event_type IN ('payment_correction_pending','payment_correction_decided','payment_received')
             AND (text LIKE $1 OR target_user_ids && $2::int[])`, [`%${MARK}%`, USERS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM staff_telegram_links WHERE user_id = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_type='payment' AND source_id IN (SELECT id FROM payments WHERE patient_id IN (${ids})))`);
  await q(`DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE created_by = ANY($1::int[]))`, [USERS]);
  await q(`DELETE FROM journal_entries WHERE created_by = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM journal_entries WHERE source_type='payment' AND source_id IN (SELECT id FROM payments WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[]) OR (entity_type = 'system_user' AND entity_id = ANY($1::int[]))`, [USERS]);
  await q(`DELETE FROM financial_correction_requests WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM installment_plans WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM visits WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM cost_entries WHERE patient_id IN (${ids})`);
  //  **قسم ز (الدمج)** يترك رمزَ المصدر اسماً بديلاً على الهدف — يُفرَّغ قبل صفوف المرضى.
  await q(`DELETE FROM patient_code_aliases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO branches (id,name) VALUES (2,'فرعٌ آخر') ON CONFLICT DO NOTHING`);
  await seedChartOfAccounts();
  //  الصلاحياتُ تُقرأ حيّاً من صفّ الحساب في كلّ طلب — فالصفُّ هو الحقيقة لا رأسُ الجلسة.
  //  **مديرُ الفرع بعد ترحيل ٢٠٨** (§4.hh التكملة ٤): كان يحمل «تعديل المدفوعات» و«حذف المدفوعات»، فأُشعل له المفتاحُ الواحد — والقديمان
  //  مكتوبان في صفّه ليُثبت أنّهما لا يغيّران شيئاً. و`LEGACY` يحمل القديمين وحدهما.
  for (const [id, role, br, edit, req] of [[ADMIN, "admin", B1, true, false], [RECV, "reception", B1, false, false], [RECV_NO, "reception", B1, false, false],
    [MGR, "branch_manager", B1, true, true], [RECV_B2, "reception", B2, false, false], [RECV_NV, "reception", B1, false, false],
    [LEGACY, "branch_manager", B1, true, false]] as const) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
               can_view_patients,can_view_payments,can_add_payments,can_edit_payments,can_delete_payments,can_request_payment_correction)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true,true,true,$7,$7,$8)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, is_active=true,
               display_name=EXCLUDED.display_name, can_view_patients=true, can_view_payments=true, can_add_payments=true,
               can_edit_payments=EXCLUDED.can_edit_payments, can_delete_payments=EXCLUDED.can_delete_payments,
               can_request_payment_correction=EXCLUDED.can_request_payment_correction`,
      [id, `pcr_u${id}`, (Object.values(S).find((x: any) => x.userId === id) as any).displayName, role, br,
        JSON.stringify(role === "admin" ? [B1, B2] : [br]), edit, req]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => {
    if (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") return app;
    return realUse(...(args as [any]));
  };
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    // ══ أ. المفتاح والترحيل ═════════════════════════════════════════════════════════════════
    console.log("\n── أ. المفتاح والترحيل ──");
    const col = (await q<any>(`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_name='system_users' AND column_name='can_request_payment_correction'`))[0];
    let rerun = "ok";
    try { await pool.query(migration206.sql); await pool.query(migration206.sql); } catch (e: any) { rerun = String(e?.message ?? e); }
    same("أ١. **الترحيل ٢٠٦**: العمودُ مطفأٌ لكلّ حساب ولا يقبل الفراغ، ويُعاد بلا خطأ (idempotent)",
      [col?.column_default, col?.is_nullable, rerun], ["false", "NO", "ok"]);

    const pid0 = await mkPatient("أ بلا مفتاح", 200000);
    await mkCase(pid0, 200000);
    const pay0 = await mkPayment(pid0, 50000);
    same("أ٢. **بلا المفتاح ⟵ ٤٠٣** على التعديل والحذف وعدد الجلسات — ولا طلبَ يُكتب",
      [(await patchPay(pay0, S.recvNo, { amount: 60000, reason: "x" })).status,
       (await http("DELETE", `/api/payments/${pay0}`, S.recvNo, { reason: "x" })).status,
       (await http("PATCH", `/api/payments/${pay0}/session-info`, S.recvNo, { sessionCount: 9, reason: "x" })).status,
       await reqCount(pay0)], [403, 403, 403, 0]);

    const byMgr = await http("PATCH", `/api/admin/users/${RECV}`, S.mgr, { canRequestPaymentCorrection: true });
    const on = await http("PATCH", `/api/admin/users/${RECV}`, S.admin, { canRequestPaymentCorrection: true });
    const aud = (await q<any>(`SELECT old_values, new_values FROM audit_log WHERE entity_type='system_user' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [RECV]))[0];
    const ov = typeof aud?.old_values === "string" ? JSON.parse(aud.old_values) : aud?.old_values;
    const nv = typeof aud?.new_values === "string" ? JSON.parse(aud.new_values) : aud?.new_values;
    const pref = async (u: number) => (await q(`SELECT 1 FROM staff_notification_prefs WHERE user_id=$1 AND event_type='payment_correction_decided'`, [u])).length;
    same("أ٣. **المسؤولُ يشعله من نافذة المستخدم** (والمديرُ ⟵ ٤٠٣) — يُحفظ، وسطرُ تدقيقٍ بالقديم والجديد، وتنبيهُ «قرار طلبه» يُفعَّل",
      [byMgr.status, on.status, on.body?.canRequestPaymentCorrection, ov?.canRequestPaymentCorrection, nv?.canRequestPaymentCorrection, await pref(RECV)],
      [403, 200, true, false, true, 1]);
    await q(`DELETE FROM staff_notification_prefs WHERE user_id=$1 AND event_type='payment_correction_decided'`, [RECV]);
    await http("PATCH", `/api/admin/users/${RECV}`, S.admin, { displayName: "منتظر" });
    same("أ٣ب. ويُفعَّل مرّةً حين يُشعَل — حفظٌ آخر لا يعيد ما أطفأه المسؤول", await pref(RECV), 0);
    await http("PATCH", `/api/admin/users/${RECV}`, S.admin, { canRequestPaymentCorrection: false });
    await http("PATCH", `/api/admin/users/${RECV}`, S.admin, { canRequestPaymentCorrection: true });
    same("أ٣ج. وإعادةُ إشعاله تفعّله", await pref(RECV), 1);
    await q(`UPDATE system_users SET can_request_payment_correction = true WHERE id = ANY($1::int[])`, [[RECV_B2, ADMIN]]);
    const me = await http("GET", "/api/auth/user", S.recv);
    const meAdmin = await http("GET", "/api/auth/user", S.admin);
    same("أ٤. **الجلسةُ تحمله من الصفّ** (لا من الرأس) — والمسؤولُ لا يحمله ولو أُشعل في صفّه (يصحّح مباشرةً)",
      [me.body?.permissions?.canRequestPaymentCorrection, Boolean(meAdmin.body?.permissions?.canRequestPaymentCorrection)], [true, false]);
    //  ومن بابِ الدخول نفسِه (`buildStoredPermissions`): المسؤولُ لا يحمله ولو أُشعل في صفّه — فلا تظهر له «طلباتي» ولا يصير طالباً.
    await q(`UPDATE system_users SET password_hash = $2 WHERE id = ANY($1::int[])`, [[ADMIN, RECV], await bcrypt.hash("pw-test", 4)]);
    const loginAs = async (u: number) => (await http("POST", "/api/verify-branch", null, { branchKey: "baghdad", username: `pcr_u${u}`, password: "pw-test" })).body;
    same("أ٤ب. **والدخولُ يبنيه من الصفّ**: منتظر يحمله، والمسؤولُ لا (ولو كان مُشعَلاً في صفّه)",
      [(await loginAs(RECV))?.permissions?.canRequestPaymentCorrection, (await loginAs(ADMIN))?.permissions?.canRequestPaymentCorrection], [true, false]);
    same("أ٥. **القاعدةُ المشتركة** (`shared/payment_correction_access.ts`، §4.hh التكملة ٤): المسؤولُ مباشرةً · المفتاحُ ⟵ كلُّ الحقول طلب ولو حمل «تعديل المدفوعات» · بلا شيءٍ لا شيء",
      [paymentEditMode({ isAdmin: true }), paymentEditMode({ permissions: { canEditPayments: true, canRequestPaymentCorrection: true, canViewPayments: true } } as any),
       paymentEditMode({ permissions: { canRequestPaymentCorrection: true, canViewPayments: true } }), paymentEditMode({ permissions: {} }),
       paymentDeleteMode({ isAdmin: true }), paymentDeleteMode({ permissions: { canRequestPaymentCorrection: true, canViewPayments: true } }), paymentDeleteMode({ permissions: {} }),
       canRequestPaymentCorrection({ isAdmin: true, permissions: { canRequestPaymentCorrection: true, canViewPayments: true } })],
      ["direct", "request_all", "request_all", null, "direct", "request", null, false]);
    same("أ٥أ. **«تعديل المدفوعات» و«حذف المدفوعات» وحدهما لا يمنحان شيئاً** — لا تعديلاً ولا حذفاً، ولو مع «عرض المدفوعات» (ترحيل ٢٠٨)",
      [paymentEditMode({ permissions: { canEditPayments: true, canDeletePayments: true, canViewPayments: true } } as any),
       paymentDeleteMode({ permissions: { canEditPayments: true, canDeletePayments: true, canViewPayments: true } } as any)],
      [null, null]);
    same("أ٥ب. **والمفتاحُ بلا «عرض المدفوعات» لا يعمل** — لا تعديلَ ولا حذفَ ولا «طلباتي» (تحقّقُ الفرع ٢٠٢٦-١١-٢٩)",
      [paymentEditMode({ permissions: { canRequestPaymentCorrection: true } }), paymentDeleteMode({ permissions: { canRequestPaymentCorrection: true } }),
       canRequestPaymentCorrection({ permissions: { canRequestPaymentCorrection: true, canViewPayments: false } })],
      [null, null, false]);

    // ══ ب. كلُّ حقلٍ طلب — لا شيءَ يُطبَّق قبل الاعتماد ═════════════════════════════════════
    console.log("\n── ب. كلُّ حقلٍ طلب ──");
    const pid = await mkPatient("ب منتظر", 300000);
    const cid = await mkCase(pid, 300000);
    const pAmount = await mkPayment(pid, 100000);
    const pNotes = await mkPayment(pid, 20000);
    const pSess = await mkPayment(pid, 10000);
    const pDate = await mkPayment(pid, 10000);
    const pTag = await mkPayment(pid, 10000);
    const pFree = await mkPayment(pid, 10000);
    const pInfo = await mkPayment(pid, 10000);
    const pDel = await mkPayment(pid, 30000);
    const snap = async () => Promise.all([pAmount, pNotes, pSess, pDate, pTag, pFree, pInfo, pDel].map(async (id) => {
      const p = await payment(id);
      return p ? [p.amount, p.notes, p.session_count, new Date(p.date).toISOString(), p.payment_treatment_type, p.is_free_sessions] : null;
    }));
    const before = await snap();
    const cardBefore = await card(pid, cid);
    const jBefore = await Promise.all([pAmount, pNotes, pDel].map(journalCount));

    same("ب٠. **بلا سبب ⟵ ٤٠٠** — حتى للملاحظة وحدها (كلُّ تغييرٍ طلبٌ يقرؤه المسؤول) — **وبلا تغيير ⟵ ٤٠٠** ولا طلب",
      [(await patchPay(pNotes, S.recv, { notes: "ملاحظة جديدة" })).status,
       (await patchPay(pNotes, S.recv, { notes: "دفعة الاختبار", reason: "لا شيء" })).status,
       (await patchPay(pNotes, S.recv, { notes: "دفعة الاختبار", reason: "لا شيء" })).body?.message, await reqCount(pNotes)],
      [400, 400, "لم يتغيّر شيءٌ في الدفعة — لم يُرسَل طلب", 0]);
    const yday = new Date(Date.now() + 3 * 3600e3 - 86400e3).toISOString().slice(0, 10);
    const rA = await patchPay(pAmount, S.recv, { amount: 150000, reason: `المبلغ الصحيح ١٥٠ ألفاً ${MARK}` });
    const rN = await patchPay(pNotes, S.recv, { notes: "دفعة الجلسات العشر", reason: "تصحيح الملاحظة" });
    const rS = await patchPay(pSess, S.recv, { sessionCount: "٦", reason: "اشترى ست جلسات" });
    const rD = await patchPay(pDate, S.recv, { customDate: yday, reason: "دُفعت أمس" });
    const rT = await patchPay(pTag, S.recv, { paymentTreatmentType: "تمارين", reason: "النوع الصحيح" });
    const rF = await patchPay(pFree, S.recv, { isFreeSessions: true, amount: 0, reason: "جلسات مجانية بقرار المدير" });
    const rI0 = await http("PATCH", `/api/payments/${pInfo}/session-info`, S.recv, { sessionCount: 8 });
    const rI = await http("PATCH", `/api/payments/${pInfo}/session-info`, S.recv, { sessionCount: 8, reason: "عدد الجلسات" });
    const rX = await http("DELETE", `/api/payments/${pDel}`, S.recv, { reason: "دفعة مكرّرة" });
    same("ب١. **كلُّ حقلٍ يصير طلباً معلَّقاً (٢٠٢)**: المبلغ · الملاحظة · عددُ الجلسات (بأرقامٍ عربية) · التاريخ · الوسم · المجّانيّ · «عدد الجلسات» من بابه (بلا سبب ٤٠٠) · الحذف",
      [rA.status, rN.status, rS.status, rD.status, rT.status, rF.status, rI0.status, rI.status, rX.status, rA.body?.status],
      [202, 202, 202, 202, 202, 202, 400, 202, 202, "pending"]);
    same("ب٢. **ولا شيءَ يُطبَّق قبل الاعتماد** — الدفعاتُ كما كانت حرفاً، والمحذوفةُ قائمة", await snap(), before);
    const cardMid = await card(pid, cid);
    same("ب٣. **وبطاقةُ القسم لم تتحرّك ولا القيود**", [cardMid?.paid, cardMid?.remaining, ...(await Promise.all([pAmount, pNotes, pDel].map(journalCount)))],
      [cardBefore?.paid, cardBefore?.remaining, ...jBefore]);
    const reqN = await pendingReq(pNotes), reqS = await pendingReq(pSess), reqI = await pendingReq(pInfo), reqX = await pendingReq(pDel);
    same("ب٤. **الطلبُ يحمل ما تغيّر وحده** — الملاحظةُ وحدها، وعددُ الجلسات (٦ بأرقامٍ إنكليزية)، والحذفُ بلا رقعة، والطالبُ ودورُه",
      [reqN?.requested_patch, reqS?.requested_patch, reqI?.requested_patch, reqX?.action, reqX?.requested_patch, reqN?.requested_by, reqN?.requested_role],
      [{ notes: "دفعة الجلسات العشر" }, { sessionCount: 6 }, { sessionCount: 8 }, "delete", null, RECV, "reception"]);
    const dup = await patchPay(pAmount, S.recv, { notes: "طلب ثانٍ", reason: "ثانٍ" });
    const dupDel = await http("DELETE", `/api/payments/${pAmount}`, S.recv, { reason: "ثانٍ" });
    const reqA = await pendingReq(pAmount);
    same("ب٥. **طلبٌ ثانٍ على الدفعة نفسِها ⟵ ٤٠٩ بنصٍّ عربيّ يقول رقمَ المعلَّق وصاحبَه** — تعديلاً كان أو حذفاً، ولا صفَّ ثانٍ",
      [dup.status, dupDel.status, String(dup.body?.message).includes(`#${reqA?.id} من منتظر`), String(dup.body?.message).includes("حتى يُعتمد أو يُرفض"), await reqCount(pAmount)],
      [409, 409, true, true, 1]);
    same("ب٦. **فرعٌ آخر ⟵ ٤٠٣** ولو حمل المفتاح", (await patchPay(pNotes, S.recvB2, { notes: "z", reason: "z" })).status, 403);
    const pMgr = await mkPayment(pid, 10000);
    //  **والمديرُ كمنتظر** (§4.hh التكملة ٤ — «باعتمادي حصرا»): الملاحظةُ طلبٌ بسببٍ لا تعديلٌ مباشر، والمبلغُ بعدها ٤٠٩ (معلَّقٌ واحد).
    const mgrNotesNoReason = await patchPay(pMgr, S.mgr, { notes: "ملاحظة المدير", reason: undefined });
    const mgrNotes = await patchPay(pMgr, S.mgr, { notes: "ملاحظة المدير", reason: "ملاحظة المدير" });
    const mgrAmount = await patchPay(pMgr, S.mgr, { amount: 12000, reason: "مبلغ المدير" });
    same("ب٧. **ومديرُ الفرع (المفتاحُ بعد ترحيل ٢٠٨) كلُّ تعديله طلب**: الملاحظةُ بلا سبب ٤٠٠ وبسببٍ ٢٠٢ ولا تتغيّر، والمبلغُ بعدها ٤٠٩",
      [mgrNotesNoReason.status, mgrNotes.status, (await payment(pMgr))?.notes === "ملاحظة المدير", mgrAmount.status], [400, 202, false, 409]);
    const pLegacy = await mkPayment(pid, 11000);
    const legacyRes = [
      (await patchPay(pLegacy, S.legacy, { notes: "قديم", reason: "قديم" })).status,
      (await patchPay(pLegacy, S.legacy, { amount: 11500, reason: "قديم" })).status,
      (await http("PATCH", `/api/payments/${pLegacy}/session-info`, S.legacy, { sessionCount: 3, reason: "قديم" })).status,
      (await http("DELETE", `/api/payments/${pLegacy}`, S.legacy, { reason: "قديم" })).status,
    ];
    same("ب٨. **«تعديل المدفوعات» و«حذف المدفوعات» وحدهما ⟵ ٤٠٣ في الأبواب الأربعة، ولا صفَّ طلب** (ترحيل ٢٠٨)",
      [...legacyRes, await reqCount(pLegacy), Number((await payment(pLegacy))?.amount)], [403, 403, 403, 403, 0, 11000]);

    // ══ ج. تلغرام ═════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. تلغرام ──");
    const pend = await outbox("payment_correction_pending");
    const tA = String(pend.find((r: any) => r.text.includes(`#${reqA?.id})`))?.text ?? "");
    const tX = String(pend.find((r: any) => r.text.includes(`#${reqX?.id})`))?.text ?? "");
    same("ج١. **تنبيهُ المسؤول يقول ما يحتاجه القرار**: المريض · الطالب · المبلغ قبل ← بعد بأرقامٍ إنكليزية · السبب — بلا الطالب نفسِه وبرابط الصفحة",
      [tA.includes(`${MARK} ب منتظر`), tA.includes("الطالب: منتظر"), tA.includes("المبلغ: 100,000 د.ع ← 150,000 د.ع"),
       tA.includes(`السبب: المبلغ الصحيح ١٥٠ ألفاً ${MARK}`), Number(pend[0]?.exclude_user_id), pend[0]?.link_path],
      [true, true, true, true, RECV, "/payment-corrections"]);
    same("ج٢. **وطلبُ الحذف يقول ما يُحذف**، والملاحظةُ قبل ← بعد",
      [tX.includes("حذفُ الدفعة: المبلغ 30,000 د.ع"), pend.some((r: any) => r.text.includes("الملاحظات: دفعة الاختبار ← دفعة الجلسات العشر"))], [true, true]);
    same("ج٣. **ردُّ القرار لطالبه**: نوعٌ موجَّه، يُعرض للاستقبال والمحاسب والمدير، ويصله ولو تغيّر دورُه (`REQUESTER_REPLY_EVENTS`)",
      [eligibleStaffEvents({ role: "reception" }).includes("payment_correction_decided"), eligibleStaffEvents({ role: "accountant" }).includes("payment_correction_decided"),
       eligibleStaffEvents({ role: "branch_manager" }).includes("payment_correction_decided"), eligibleStaffEvents({ role: "physio_specialist" }).includes("payment_correction_decided"),
       REQUESTER_REPLY_EVENTS.includes("payment_correction_decided"), staffEventDeliverable({ role: "physio_specialist" }, "payment_correction_decided", true)],
      [true, true, true, false, true, true]);
    same("ج٤. ونصُّ «قبل ← بعد» من مصدرٍ واحد (`paymentCorrectionChangeLines`) — والتاريخُ يومُ بغداد",
      paymentCorrectionChangeLines("update", { amount: 5000, date: "2026-11-01T21:30:00.000Z", isFreeSessions: false }, { amount: 7000, date: "2026-11-03T09:00:00.000Z", isFreeSessions: true }),
      ["المبلغ: 5,000 د.ع ← 7,000 د.ع", "التاريخ المالي: 2026-11-02 ← 2026-11-03", "جلسات مجانية: لا ← نعم"]);

    // ══ د. الاعتمادُ يطبّق والرفضُ لا ═══════════════════════════════════════════════════════
    console.log("\n── د. الاعتماد والرفض ──");
    await q(`INSERT INTO staff_telegram_links (user_id, chat_id) VALUES ($1,'5599') ON CONFLICT DO NOTHING`, [RECV]);
    const cardPre = await card(pid, cid);
    const okA = await approve(reqA.id, "تمّ التحقّق من الإيصال");
    const cardA = await card(pid, cid);
    same("د١. **اعتمادُ المبلغ يطبّقه من الكاتب الواحد**: المبلغُ ١٥٠ ألفاً، والبطاقةُ المدفوع +٥٠ ألفاً، والقيدُ أُعيد بمبلغه",
      [okA.status, (await payment(pAmount))?.amount, cardA?.paid - cardPre?.paid,
       Number((await q<any>(`SELECT total_amount FROM journal_entries WHERE source_type='payment' AND source_id=$1 AND status='posted' ORDER BY id DESC LIMIT 1`, [pAmount]))[0]?.total_amount)],
      [200, 150000, 50000, 150000]);
    const dec = await outbox("payment_correction_decided");
    const dA = dec.find((r: any) => r.text.includes(`#${reqA.id})`));
    const recips = await resolveStaffRecipients({ event_type: "payment_correction_decided", branch_id: null, target_user_ids: dA?.target_user_ids ?? null, exclude_user_id: null, specialty: null });
    same("د٢. **وردُّ القرار لطالبه وحده** — «اعتُمد» وما تغيّر وملاحظةُ المسؤول ورابطُ ملفّ المريض، ويُسلَّم لحسابه المربوط",
      [dA?.target_user_ids, String(dA?.text).startsWith("✅ اعتُمد طلبُك لتعديل دفعة"), String(dA?.text).includes("المبلغ: 100,000 د.ع ← 150,000 د.ع"),
       String(dA?.text).includes("ملاحظة المسؤول: تمّ التحقّق من الإيصال"), dA?.link_path, recips.map((r) => r.userId)],
      [[RECV], true, true, true, `/patients/${pid}`, [RECV]]);
    const jN0 = await journalCount(pNotes);
    const caseN0 = (await payment(pNotes))?.case_id;
    const okN = await approve(reqN.id);
    const okS = await approve(reqS.id);
    const okI = await approve(reqI.id);
    same("د٣. **والملاحظةُ وعددُ الجلسات تُطبَّق بالاعتماد وحده** — بلا قيدٍ جديد ولا تغيّرِ قسم (لا مالَ تغيّر)",
      [okN.status, okS.status, okI.status, (await payment(pNotes))?.notes, (await payment(pSess))?.session_count, (await payment(pInfo))?.session_count,
       (await journalCount(pNotes)) - jN0, (await payment(pNotes))?.case_id === caseN0],
      [200, 200, 200, "دفعة الجلسات العشر", 6, 8, 0, true]);
    //  **ولا نسبةَ بلا قيد**: دفعةٌ «بلا قسم» تُعتمد ملاحظتُها وحدها تبقى كما هي — لا مالَ تغيّر ولا قيدَ يُعاد على قسمٍ جديد.
    const pid3 = await mkPatient("د ملاحظة بلا قسم", 100000);
    await mkCase(pid3, 100000);
    const pLooseNote = (await q<{ id: number }>(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, notes)
      VALUES ($1,$2,30000,'روبوت','قديمة') RETURNING id`, [pid3, B1]))[0].id;
    await patchPay(pLooseNote, S.recv, { notes: "ملاحظة مصحّحة", reason: "تصحيح الملاحظة" });
    const okLN = await approve((await pendingReq(pLooseNote)).id);
    same("د٣ب. **وملاحظةُ دفعةٍ «بلا قسم» تُعتمد وحدها فلا تُنسب ولا قيد** — النسبةُ مع تصحيح المال أو «انسبها إلى قسمها»",
      [okLN.status, (await payment(pLooseNote))?.notes, (await payment(pLooseNote))?.case_id, await journalCount(pLooseNote)], [200, "ملاحظة مصحّحة", null, 0]);
    const okX = await approve(reqX.id);
    const cardX = await card(pid, cid);
    same("د٤. **وحذفٌ معتمَد يحذف الدفعة** وتنقص البطاقة بمبلغها", [okX.status, await payment(pDel), cardX?.paid - cardA?.paid], [200, null, -30000]);
    const reqD = await pendingReq(pDate);
    const noD = await reject(reqD.id, "التاريخ صحيح كما هو");
    const dD = (await outbox("payment_correction_decided")).find((r: any) => r.text.includes(`#${reqD.id})`));
    same("د٥. **والرفضُ لا يغيّر شيئاً** — التاريخُ كما كان، والطلبُ «مرفوض»، والردُّ لطالبه بسببه",
      [noD.status, new Date((await payment(pDate))?.date).toISOString(), (await q<any>(`SELECT status FROM financial_correction_requests WHERE id=$1`, [reqD.id]))[0]?.status,
       String(dD?.text).startsWith("❌ رُفض طلبُك لتعديل دفعة"), String(dD?.text).includes("السبب: التاريخ صحيح كما هو"), dD?.target_user_ids],
      [200, before[3]?.[3], "rejected", true, true, [RECV]]);
    same("د٦. **وبعد القرار يُفتح البابُ ثانية** — طلبٌ جديد على الدفعة نفسِها يُقبل",
      (await patchPay(pDate, S.recv, { customDate: yday, reason: "أعيد الطلب بالإيصال" })).status, 202);
    const okT = await approve((await pendingReq(pTag)).id);
    const okF = await approve((await pendingReq(pFree)).id);
    same("د٧. **والوسمُ والمجّانيُّ كذلك**", [okT.status, (await payment(pTag))?.payment_treatment_type, okF.status, (await payment(pFree))?.is_free_sessions, (await payment(pFree))?.amount],
      [200, "تمارين", 200, true, 0]);
    //  دفعةٌ «بلا قسم» (§4.hh) — طلبُ مبلغها يُعتمد فتعود إلى قسمها ويحسبها.
    const pid2 = await mkPatient("د بلا قسم", 200000);
    const cid2 = await mkCase(pid2, 200000);
    const pLoose = (await q<{ id: number }>(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, notes)
      VALUES ($1,$2,40000,'روبوت','بلا قسم') RETURNING id`, [pid2, B1]))[0].id;
    await patchPay(pLoose, S.recv, { amount: 45000, reason: "تصحيح المبلغ" });
    const okL = await approve((await pendingReq(pLoose)).id);
    same("د٨. **والاعتمادُ يمرّ من الكاتب الواحد** (§4.hh): دفعةٌ بلا قسم يُعتمد طلبُها فتعود إلى قسمها وتعدّها بطاقتُه",
      [okL.status, (await payment(pLoose))?.case_id, (await card(pid2, cid2))?.paid], [200, cid2, 45000]);

    // ══ هـ. الرؤية ═══════════════════════════════════════════════════════════════════════
    console.log("\n── هـ. الرؤية ──");
    const file = (await http("GET", `/api/patients/${pid}`, S.recv)).body;
    const rowDate = file?.payments?.find((p: any) => p.id === pDate);
    const rowAmount = file?.payments?.find((p: any) => p.id === pAmount);
    const reqD2 = await pendingReq(pDate);
    same("هـ١. **«بانتظار اعتماد المسؤول» على صفّ الدفعة** — الطلبُ المعلَّق برقمه ونوعه وصاحبه، والمحسومُ بلا وسم",
      [rowDate?.pendingCorrection?.requestId, rowDate?.pendingCorrection?.action, rowDate?.pendingCorrection?.requestedByName, rowAmount?.pendingCorrection],
      [reqD2?.id, "update", "منتظر", null]);
    const mine = await http("GET", "/api/payment-corrections/mine", S.recv);
    const minePending = await http("GET", "/api/payment-corrections/mine?status=pending", S.recv);
    const mineRejected = await http("GET", "/api/payment-corrections/mine?status=rejected", S.recv);
    const mgrMine = await http("GET", "/api/payment-corrections/mine", S.mgr);
    const noMine = await http("GET", "/api/payment-corrections/mine", S.recvNo);
    same("هـ٢. **«طلباتي» لصاحبها وحده** بحالاتها، والمديرُ طلبَه وحده، ومَن لم يطلب لا شيء",
      [mine.status, mine.body?.every((r: any) => r.requestedBy === RECV), mine.body?.length,
       minePending.body?.map((r: any) => r.targetId), mineRejected.body?.map((r: any) => r.id), mgrMine.body?.map((r: any) => r.targetId), noMine.body?.length],
      [200, true, 11, [pDate], [reqD.id], [pMgr], 0]);
    const mineA = mine.body?.find((r: any) => r.id === reqA.id);
    same("هـ٣. **وبطاقةُ «طلباتي» تقول القرارَ وملاحظتَه وما كان قبل وما طُلب**",
      [mineA?.status, mineA?.decidedByName, mineA?.decisionNote, mineA?.beforeSnapshot?.amount, mineA?.requestedPatch?.amount, mineA?.patientName],
      ["approved", "المسؤول", "تمّ التحقّق من الإيصال", 100000, 150000, `${MARK} ب منتظر`]);
    const adminList = await http("GET", "/api/admin/payment-corrections?status=approved", S.admin);
    const aN = adminList.body?.find((r: any) => r.id === reqN.id);
    same("هـ٤. **وصفحةُ المسؤول ترى الملاحظةَ قبل وبعد وصاحبَها** (`beforeSnapshot` · `requestedPatch`)",
      [aN?.beforeSnapshot?.notes, aN?.requestedPatch?.notes, aN?.requestedByName, aN?.requestedRole], ["دفعة الاختبار", "دفعة الجلسات العشر", "منتظر", "reception"]);

    // ══ و. عقدُ الواجهة ═══════════════════════════════════════════════════════════════════
    console.log("\n── و. عقدُ الواجهة ──");
    const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
    const pd = src("client/src/pages/PatientDetails.tsx");
    check(/paymentEditMode\(\{ isAdmin, permissions \}\)/.test(pd) && /paymentDeleteMode\(\{ isAdmin, permissions \}\)/.test(pd)
      && /\{paymentEdit && \(\s*<Button[\s\S]{0,900}?button-edit-payment-/.test(pd) && /\{paymentDelete && \(\s*<Button[\s\S]{0,900}?button-delete-payment-/.test(pd),
      "و١. **أزرارُ سجلّ المدفوعات بقاعدة الخادم نفسِها** (`paymentEditMode` · `paymentDeleteMode`) — لا `canEditPayments` وحده");
    check(/badge-pending-correction-/.test(pd) && /payment\.pendingCorrection/.test(pd) && /بانتظار اعتماد المسؤول/.test(pd),
      "و٢. **ووسمُ «بانتظار اعتماد المسؤول» على الصفّ** من `pendingCorrection`");
    check(/paymentRequestsAll \? paymentEditChangesAnything : paymentEditTouchesProtected/.test(pd) && /text-payment-request-only/.test(pd)
      && /disabled=\{paymentRequestsAll && Boolean\(payment\.pendingCorrection\)\}/.test(pd),
      "و٣. **ونافذةُ التعديل تطلب السببَ لكلّ تغييرٍ في «كلُّ الحقول طلب»** وتقول ذلك، والزرُّ معطَّلٌ على دفعةٍ معلَّقة");
    const sb = src("client/src/components/Sidebar.tsx");
    check(/href: "\/payment-corrections\/mine"[^\n]*eligible: canRequestPaymentCorrection\(\{ isAdmin: Boolean\(branchSession\?\.isAdmin\), permissions \}\)/.test(sb)
      && /import \{ canRequestPaymentCorrection \} from "@shared\/payment_correction_access"/.test(sb),
      "و٤. **«طلباتي لتصحيح الدفعات» في الشريط لحامل المفتاح ومعه «عرض المدفوعات»** — بالقاعدة المشتركة نفسِها");
    check(/path="\/payment-corrections\/mine"/.test(src("client/src/App.tsx")) && /\/api\/payment-corrections\/mine/.test(src("client/src/pages/MyPaymentCorrections.tsx")),
      "و٥. والمسارُ مسجَّلٌ وصفحتُه تقرأ «طلباتي»");
    check(/switch-canRequestPaymentCorrection/.test(src("client/src/pages/AdminSettings.tsx"))
      && /طلب تصحيح المدفوعات وتكلفة الأقسام \(بموافقة المسؤول\)/.test(src("client/src/pages/AdminSettings.tsx")),
      "و٦. **ومفتاحُه في نافذة المستخدم باسمه** — «…وتكلفة الأقسام» منذ §4.hh التكملة ٣");
    check(/correction-\$\{r\.id\}-delete/.test(src("client/src/pages/PaymentCorrections.tsx")),
      "و٧. **وصفحةُ المسؤول تعرض الدفعةَ التي تُحذف حقلاً حقلاً**");
    const vt = src("client/src/pages/PaymentCorrections.tsx").split("export function ValueTransition")[1]?.split("\n}\n")[0] ?? "";
    check((vt.match(/dir="auto" style=\{\{ unicodeBidi: "isolate" \}\}/g) ?? []).length === 2,
      "و٨. **و«قبل ← بعد» كلُّ قيمةٍ معزولةٌ وحدها** — «100,000 د.ع» والملاحظةُ العربية لا تنقلبان حول السهم");

    // ══ ز. تحقّقُ الفرع (٢٠٢٦-١١-٢٩): «عرض المدفوعات» شرطٌ، والمتقادمُ لا يحبس الدفعة، والدمجُ يُبلغ الطالب ══════════
    console.log("\n── ز. «عرض المدفوعات» والمتقادم والدمج ──");
    await q(`UPDATE system_users SET can_view_payments = false, can_request_payment_correction = true WHERE id = $1`, [RECV_NV]);
    const pidZ = await mkPatient("ز بلا عرض", 200000);
    await mkCase(pidZ, 200000);
    const payZ = await mkPayment(pidZ, 123456);
    const zPatch = await patchPay(payZ, S.recvNv, { notes: "x", reason: "r" });
    const zMine = await http("GET", "/api/payment-corrections/mine", S.recvNv);
    same("ز١. **المفتاحُ بلا «عرض المدفوعات» ⟵ ٤٠٣** على التعديل والحذف وعدد الجلسات و«طلباتي» — ولا طلبَ يُكتب ولا مبلغَ يُقرأ",
      [zPatch.status, zPatch.body?.request?.beforeSnapshot?.amount ?? null,
       (await http("DELETE", `/api/payments/${payZ}`, S.recvNv, { reason: "r" })).status,
       (await http("PATCH", `/api/payments/${payZ}/session-info`, S.recvNv, { sessionCount: 9, reason: "r" })).status,
       zMine.status, Array.isArray(zMine.body) ? zMine.body.length : null, await reqCount(payZ)],
      [403, null, 403, 403, 403, null, 0]);

    //  «طلباتي» بفروع السائل الآن: منتظر يُنقل إلى الفرع الثاني فلا يقرأ طلباتِه في الأوّل.
    await q(`UPDATE system_users SET branch_id = $2, branch_ids = $3::jsonb WHERE id = $1`, [RECV, B2, JSON.stringify([B2])]);
    const movedMine = await http("GET", "/api/payment-corrections/mine", { ...S.recv, branchId: B2, accessibleBranches: [B2] });
    await q(`UPDATE system_users SET branch_id = $2, branch_ids = $3::jsonb WHERE id = $1`, [RECV, B1, JSON.stringify([B1])]);
    const backMine = await http("GET", "/api/payment-corrections/mine", S.recv);
    same("ز٢. **و«طلباتي» في فروع السائل وحدها** — نُقل إلى فرعٍ آخر فلا يقرأ طلباتِه القديمة، وعاد فعادت",
      [movedMine.status, movedMine.body?.length, backMine.status, (backMine.body?.length ?? 0) > 0], [200, 0, 200, true]);

    //  المتقادم: طلبُ ملاحظةٍ من منتظر، ثمّ المسؤولُ يعدّل الملاحظةَ مباشرةً (المديرُ لم يعد يعدّل مباشرةً — §4.hh التكملة ٤)، فالطلبُ لا يُعتمد — ولا يحبس الدفعة.
    const pidL = await mkPatient("ز متقادم", 200000);
    await mkCase(pidL, 200000);
    const payL = await mkPayment(pidL, 70000);
    same("ز٣. تمهيد: طلبُ منتظر (٢٠٢) ثمّ تعديلُ المسؤول المباشر للملاحظة (٢٠٠)",
      [(await patchPay(payL, S.recv, { notes: "ملاحظة الاستقبال", reason: "تصحيح الملاحظة" })).status,
       (await patchPay(payL, S.admin, { notes: "ملاحظة المدير" })).status], [202, 200]);
    const reqL1 = await pendingReq(payL);
    const apL1 = await approve(reqL1.id);
    same("ز٤. الاعتمادُ ⟵ ٤٠٩ والطلبُ باقٍ معلَّقاً للمسؤول (العقدُ القائم)", [apL1.status, (await pendingReq(payL))?.id], [409, reqL1.id]);
    const rL2 = await patchPay(payL, S.recv, { amount: 75000, reason: "طلبٌ على حالها الآن" });
    const l1 = (await q<any>(`SELECT status, decision_note, decided_by FROM financial_correction_requests WHERE id=$1`, [reqL1.id]))[0];
    const reqL2 = await pendingReq(payL);
    same("ز٥. **طلبٌ جديد يُقبل (٢٠٢) ويُسقط المتقادمَ تلقائياً** — «مرفوض» بلا معتمِدٍ بشريّ وبسببه، والجديدُ معلَّقٌ بمبلغه",
      [rL2.status, l1?.status, String(l1?.decision_note).startsWith("سقط الطلب تلقائياً"), l1?.decided_by, reqL2?.id !== reqL1.id, reqL2?.requested_patch?.amount],
      [202, "rejected", true, null, true, 75000]);
    const dL1 = (await outbox("payment_correction_decided")).find((r: any) => r.text.includes(`#${reqL1.id})`));
    const auL = (await q<{ notes: string | null }>(`SELECT notes FROM audit_log WHERE entity_type='payment' AND entity_id=$1 ORDER BY id`, [payL])).map((r) => r.notes ?? "");
    same("ز٦. **وطالبُه يُبلَّغ بسببه، وسطرُ تدقيقٍ على الدفعة**",
      [dL1?.target_user_ids, String(dL1?.text).startsWith("❌ رُفض طلبُك لتعديل دفعة"), String(dL1?.text).includes("سقط الطلب تلقائياً"),
       auL.some((n) => n.includes(`سقط طلبُ التصحيح #${reqL1.id}`))],
      [[RECV], true, true, true]);
    const rL3 = await patchPay(payL, S.recv, { amount: 76000, reason: "طلبٌ ثالث" });
    same("ز٧. **والمعلَّقُ غيرُ المتقادم يردّ الطلبَ الثاني كما كان (٤٠٩)**", [rL3.status, (await pendingReq(payL))?.id], [409, reqL2?.id]);
    await reject(reqL2.id, "تنظيف");

    //  الدمج: طلبٌ معلَّق على ملفٍّ يُدمج في غيره يُغلق تلقائياً — وطالبُه يُبلَّغ.
    const pidSrc = await mkPatient("ز دمج مصدر", 100000);
    await mkCase(pidSrc, 100000);
    const payM = await mkPayment(pidSrc, 30000);
    await patchPay(payM, S.recv, { amount: 35000, reason: "قبل الدمج" });
    const reqM = await pendingReq(payM);
    const pidDst = await mkPatient("ز دمج هدف", 100000);
    await mkCase(pidDst, 100000);
    await storage.mergePatients(pidSrc, pidDst);
    const mRow = (await q<any>(`SELECT status, patient_id FROM financial_correction_requests WHERE id=$1`, [reqM.id]))[0];
    const dM = (await outbox("payment_correction_decided")).find((r: any) => r.text.includes(`#${reqM.id})`));
    same("ز٨. **الدمجُ يُغلق المعلَّقَ ويُبلغ طالبَه** — بسببه، والرابطُ إلى الملفّ الباقي",
      [mRow?.status, mRow?.patient_id, dM?.target_user_ids, String(dM?.text).includes("أُغلق طلب التصحيح تلقائياً بسبب دمج ملف المريض"),
       String(dM?.text).includes("المبلغ: 30,000 د.ع ← 35,000 د.ع"), dM?.link_path],
      ["rejected", pidDst, [RECV], true, true, `/patients/${pidDst}`]);

    // ══ ح. «المحذوفات» وترتيبُ الأقفال (تحقّقُ فرع تكلفة القسم ٢٠٢٦-١١-٢٩) ══════════════════════════════════════════
    console.log("\n── ح. المحذوفات وترتيبُ الأقفال ──");
    {
    const pidT = await mkPatient("ح محذوف", 300000);
    await mkCase(pidT, 300000);
    const payT = await mkPayment(pidT, 100000);
    const rT = await patchPay(payT, S.recv, { amount: 80000, reason: "قبل الحذف" });
    const reqT = await pendingReq(payT);
    const delT = await http("DELETE", `/api/patients/${pidT}`, S.admin, { reason: "ملفٌّ للاختبار يُحذف" });
    const jT = await journalCount(payT);
    const apT = await approve(reqT.id);
    const paidSnap = Number((await q<any>(`SELECT deleted_total_paid FROM patients WHERE id=$1`, [pidT]))[0]?.deleted_total_paid);
    same("ح١. **طلبٌ قُدّم ثمّ حُذف صاحبُه ⟵ الاعتمادُ ٤٠٩ برسالة «المحذوفات»** — المبلغُ والقيدُ ولقطةُ السلّة كما هي، والطلبُ معلَّق",
      [rT.status, delT.status, apT.status, apT.body?.message, (await payment(payT))?.amount, await journalCount(payT), paidSnap, (await pendingReq(payT))?.id],
      [202, 200, 409, PATIENT_IN_TRASH_APPROVAL_MESSAGE, 100000, jT, 100000, reqT.id]);
    const rsT = await http("POST", `/api/patient-trash/${pidT}/restore`, S.admin, {});
    const apT2 = await approve(reqT.id);
    same("ح٢. **والاستعادةُ تفتح الاعتماد** — يطبّق من الكاتب الواحد كما كان", [rsT.status, apT2.status, (await payment(payT))?.amount], [200, 200, 80000]);

    //  الجمود: R1 تقادم (المديرُ عدّل الملاحظةَ مباشرةً)، ثمّ طلبٌ جديد على الدفعة واعتمادُ R1 في اللحظة نفسِها. صفُّ المريض محجوزٌ من اتّصالٍ ثالث
    //  فيقف الطلبُ الجديد وفي يده ٩١٩، ثمّ يبدأ الاعتماد، ثمّ يُفرَج. قبل الإصلاح: الاعتمادُ يقفل صفَّ R1 ثمّ ينتظر ٩١٩، والطلبُ يُسقط R1 فينتظر صفَّه ⟵ 40P01.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const pidK = await mkPatient("ح الأقفال", 200000);
    await mkCase(pidK, 200000);
    const payK = await mkPayment(pidK, 60000);
    await patchPay(payK, S.recv, { notes: "ملاحظة الاستقبال", reason: "الأوّل" });
    const reqK1 = await pendingReq(payK);
    await patchPay(payK, S.admin, { notes: "ملاحظة المدير" });
    const holder = await pool.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM patients WHERE id = $1 FOR UPDATE", [pidK]);
    const newReq = requestPaymentCorrection({
      paymentId: payK, action: "update", rawPatch: { amount: 65000 }, reason: "الثاني",
      actor: { userId: RECV, userName: "منتظر", role: "reception" }, accessibleBranches: [B1], allFields: true,
    });
    await sleep(400);
    const appr = approveCorrection({ requestId: reqK1.id, actor: { userId: ADMIN, userName: "المسؤول", role: "admin" } });
    await sleep(400);
    await holder.query("COMMIT");
    holder.release();
    const [ra, rb] = await Promise.allSettled([appr, newReq]);
    const k1 = (await q<any>(`SELECT status, decision_note FROM financial_correction_requests WHERE id=$1`, [reqK1.id]))[0];
    const pendK = await pendingReq(payK);
    same("ح٣. **اعتمادُ المتقادم وطلبٌ جديد في اللحظة نفسِها بلا جمود**: الطلبُ يُقبل ويُسقط المتقادمَ بسببه، والاعتمادُ ٤٠٩ «لم يعد معلَّقاً» لا 40P01 — والدفعةُ كما هي",
      [rb.status, rb.status === "fulfilled" ? (rb.value as any).request?.id === pendK?.id : `${(rb as any).reason?.code} ${(rb as any).reason?.message}`,
       ra.status, ra.status === "rejected" ? `${(ra as any).reason?.status ?? (ra as any).reason?.code} ${(ra as any).reason?.message}` : "اعتُمد",
       k1?.status, k1?.decision_note, pendK?.requested_patch?.amount, (await payment(payK))?.amount, (await payment(payK))?.notes],
      ["fulfilled", true, "rejected", "409 طلبُ التصحيح لم يعد معلَّقاً", "rejected", STALE_REQUEST_LAPSE_NOTE, 65000, 60000, "ملاحظة المدير"]);
    if (pendK) await reject(pendK.id, "تنظيف");
    }

    // ══ ط. مفتاحٌ واحد (§4.hh التكملة ٤ — ترحيل ٢٠٨): المفتاحان القديمان خرجا، ومَن حملهما يُشعَل له المفتاحُ الواحد ══════════
    console.log("\n── ط. ترحيل ٢٠٨ والمفتاحُ الواحد ──");
    {
      //  على نسخةٍ من القاعدة: حساباتٌ بحالات ما قبل الترحيل — يُعاد الترحيلُ عليها مرّتين.
      for (const [id, role, edit, del, view, req] of [
        [M_EDIT, "branch_manager", true, false, true, false], [M_DEL, "accountant", false, true, true, false],
        [M_NOVIEW, "reception", true, true, false, false], [M_ADMIN, "admin", true, true, true, false],
        [M_NONE, "reception", false, false, true, false], [M_HAS, "reception", true, false, true, true],
      ] as const) {
        await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
                   can_view_payments,can_edit_payments,can_delete_payments,can_request_payment_correction)
                 VALUES ($1,$2,'x',$2,$3,$4,$5::jsonb,true,$8,$6,$7,$9)
                 ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, can_view_payments=EXCLUDED.can_view_payments,
                   can_edit_payments=EXCLUDED.can_edit_payments, can_delete_payments=EXCLUDED.can_delete_payments,
                   can_request_payment_correction=EXCLUDED.can_request_payment_correction`,
          [id, `pcr_m${id}`, role, B1, JSON.stringify([B1]), edit, del, view, req]);
      }
      await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [[M_EDIT, M_DEL, M_NOVIEW, M_ADMIN, M_NONE, M_HAS]]);
      let rerun = "ok";
      try { await pool.query(migration208.sql); await pool.query(migration208.sql); } catch (e: any) { rerun = String(e?.message ?? e); }
      const flags = await q<{ id: number; r: boolean; v: boolean; e: boolean; d: boolean }>(
        `SELECT id, can_request_payment_correction r, can_view_payments v, can_edit_payments e, can_delete_payments d
           FROM system_users WHERE id = ANY($1::int[]) ORDER BY id`, [[M_EDIT, M_DEL, M_NOVIEW, M_ADMIN, M_NONE, M_HAS]]);
      same("ط١. **الترحيلُ يُعاد مرّتين بلا خطأ**، ومَن حمل «تعديل المدفوعات» أو «حذف المدفوعات» يُشعَل له المفتاحُ الواحد — لا المسؤولُ ولا مَن لم يحملهما، والقديمان باقيان في الصفّ (لا حذف)",
        [rerun, flags.map((f) => [f.id, f.r, f.e, f.d])],
        ["ok", [[M_EDIT, true, true, false], [M_DEL, true, false, true], [M_NOVIEW, true, true, true], [M_ADMIN, false, true, true], [M_NONE, false, false, false], [M_HAS, true, true, false]]]);
      same("ط٢. **ولا يُشعَل «عرض المدفوعات» لمن لا يحمله** (المفتاحُ لا يعمل بلاه كما كان القديمان في الواقع — الدفعاتُ محجوبةٌ عنه)",
        flags.find((f) => f.id === M_NOVIEW)?.v, false);
      const au = await q<{ entity_id: number; old_values: string; new_values: string; notes: string; user_name: string }>(
        `SELECT entity_id, old_values, new_values, notes, user_name FROM audit_log WHERE entity_type='system_user' AND entity_id = ANY($1::int[]) ORDER BY entity_id, id`,
        [[M_EDIT, M_DEL, M_NOVIEW, M_ADMIN, M_NONE, M_HAS]]);
      same("ط٣. **سطرُ تدقيقٍ واحد لكلّ حسابٍ تغيّر** (ولو أُعيد الترحيل) بالقديم والجديد وما كان يحمله — ومَن لا عرضَ له يُقال ذلك فيه",
        [au.map((a) => a.entity_id), au.every((a) => JSON.parse(a.old_values).canRequestPaymentCorrection === false && JSON.parse(a.new_values).canRequestPaymentCorrection === true),
         au.every((a) => a.user_name === "ترحيل 208"), au.find((a) => a.entity_id === M_DEL)?.notes.includes("«حذف المدفوعات»"),
         au.find((a) => a.entity_id === M_NOVIEW)?.notes.includes("«تعديل المدفوعات» و«حذف المدفوعات»"), au.find((a) => a.entity_id === M_NOVIEW)?.notes.includes("حتى يُشعَل له «عرض المدفوعات»"),
         au.find((a) => a.entity_id === M_EDIT)?.notes.includes("عرض المدفوعات")],
        [[M_EDIT, M_DEL, M_NOVIEW], true, true, true, true, true, false]);
      const prefs = (await q<{ user_id: number }>(`SELECT user_id FROM staff_notification_prefs WHERE event_type='payment_correction_decided' AND user_id = ANY($1::int[]) ORDER BY user_id`,
        [[M_EDIT, M_DEL, M_NOVIEW, M_ADMIN, M_NONE, M_HAS]])).map((r) => r.user_id);
      same("ط٤. **وتنبيهُ «قرارُ طلبه» يُفعَّل لمن أُشعل له** — كإشعاله من النافذة", prefs, [M_EDIT, M_DEL, M_NOVIEW]);
      const runner = src("server/migrations/runner.ts");
      check(/import \* as migration208 from "\.\/208_payment_switch_unified"/.test(runner) && /migration207, migration208[,\]]/.test(runner),
        "ط٥. **والترحيلُ مسجَّلٌ في المشغّل** — استيراداً وفي المصفوفة معاً");
      //  الجلسةُ تتبع من الطلب التالي: مديرٌ بالقديم وحده قبل الترحيل يطلب الآن (الصفُّ يُقرأ في كلّ طلب).
      const mE = { userId: M_EDIT, role: "branch_manager", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: `pcr_m${M_EDIT}`, permissions: {} };
      const meE = (await http("GET", "/api/auth/user", mE)).body;
      same("ط٦. **والجلسةُ القائمة تتبع من الطلب التالي** — المفتاحُ فيها، والقديمان ليسا فيها أصلاً",
        [meE?.permissions?.canRequestPaymentCorrection, "canEditPayments" in (meE?.permissions ?? {}), "canDeletePayments" in (meE?.permissions ?? {})], [true, false, false]);
      const pidM = await mkPatient("ط ترحيل", 100000);
      await mkCase(pidM, 100000);
      const payM = await mkPayment(pidM, 30000);
      const rMn = await patchPay(payM, mE, { notes: "ملاحظةُ مديرٍ مرحَّل", reason: "تصحيح" });
      same("ط٧. **ومديرٌ مرحَّل يطلب ولا يطبّق** — الملاحظةُ ٢٠٢ ولا تتغيّر", [rMn.status, (await payment(payM))?.notes === "ملاحظةُ مديرٍ مرحَّل"], [202, false]);
      const pendM = await pendingReq(payM);
      if (pendM) await reject(pendM.id, "تنظيف");
      const rMd = await http("DELETE", `/api/payments/${payM}`, mE, { reason: "حذف" });
      same("ط٨. **والحذفُ كذلك طلب** — ٢٠٢ والدفعةُ باقية حتى يعتمده المسؤول", [rMd.status, Boolean(await payment(payM))], [202, true]);
      const pendD = await pendingReq(payM);
      const apD = pendD ? await approve(pendD.id) : null;
      same("ط٩. **وباعتماد المسؤول وحده يُحذف**", [apD?.status, await payment(payM) ?? null], [200, null]);

      //  عقدُ الواجهة والخادم: لا أثرَ للمفتاحين القديمين منحاً.
      const as = src("client/src/pages/AdminSettings.tsx");
      const up = src("client/src/hooks/usePermissions.ts");
      const rt = src("server/routes.ts");
      const acc = src("shared/payment_correction_access.ts");
      check(!/id="canEditPayments"|id="canDeletePayments"|canEditPayments|canDeletePayments/.test(as),
        "ط١٠. **نافذةُ المستخدم بلا «تعديل المدفوعات» و«حذف المدفوعات»** — لا مفتاحَ ولا حقلَ نموذج ولا قالبَ دور");
      check(/branch_manager: \{[\s\S]{0,1200}?canRequestPaymentCorrection: true,/.test(as),
        "ط١١. **وقالبُ «مدير فرع» يشعل المفتاحَ الواحد** بدل القديمين");
      check(!/canEditPayments|canDeletePayments|useCanEditPayments|useCanDeletePayments/.test(up) && !/canEditPayments|canDeletePayments/.test(acc)
        && !/canEditPayments: |canDeletePayments: /.test(rt),
        "ط١٢. **ولا يقرؤهما خادمٌ ولا واجهةٌ منحاً** — لا في الجلسة ولا في القاعدة المشتركة ولا في الخطّافات");
      //  ط١٣–ط١٤ (التكملة ٥): المفتاحُ لكلّ شخص — تبديلُ الدور لا يُطفئه، وإضافةُ «مدير فرع» تُشعله.
      same("ط١٣. **تبديلُ الدور لا يُطفئ المفتاحَ الذي أعطاه المسؤول** — إضافةُ «محاسب» أو إزالةُ دورٍ تُبقيه، وإضافةُ «مدير فرع» تُشعله، وغيرُها لا",
        [paymentCorrectionSwitchAfterRoleToggle(true, "accountant", true), paymentCorrectionSwitchAfterRoleToggle(true, "reception", false),
         paymentCorrectionSwitchAfterRoleToggle(false, "branch_manager", true), paymentCorrectionSwitchAfterRoleToggle(false, "accountant", true),
         paymentCorrectionSwitchAfterRoleToggle(false, "branch_manager", false)],
        [true, true, true, false, false]);
      check(/const canRequestPaymentCorrection = paymentCorrectionSwitchAfterRoleToggle\(prev\.canRequestPaymentCorrection, role, checked\);\s*return \{ \.\.\.prev, role: picked\.role as UserRole, roles, \.\.\.\(perms as PermissionSet\), canRequestPaymentCorrection \};/.test(as),
        "ط١٤. **ونافذةُ المستخدم تطبّق القاعدةَ بعد قالب الأدوار** — فلا يكتب القالبُ فوقها");
    }
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]).catch(() => { /* حساباتٌ لها أثر */ });
    httpServer.close();
    await pool.end();
  }
  console.log(`\n${failures === 0 ? "✅ كل الحالات نجحت" : `❌ ${failures} حالة فاشلة`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
