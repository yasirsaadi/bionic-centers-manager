// **«طلب تعديل تكلفة القسم»** (قرارُ المالك ٢٠٢٦-١١-٢٩، ترحيل ٢٠٧، §4.hh التكملة ٣) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:case-cost-requests`.
//
//   «طلبُ الاستعلامات واعتمادُ المسؤول يشمل تغييرَ تكلفة القسم (قلم «التكلفة» في بطاقة القسم) كما يغيّرها المسؤول».
//
//   • **أ**: الترحيل ٢٠٧ على قاعدةٍ فيها القيد (يرفض `case_cost` قبله ويقبله بعده، ويُعاد بلا خطأ)، والقاعدةُ المشتركة `caseCostEditMode`.
//   • **ب**: الطلب — بلا سبب ٤٠٠، وبلا تغيير ٤٠٠، و٢٠٢ معلَّق ولا شيءَ يُطبَّق (الكلفةُ والإجماليُّ والدفترُ والتدقيق)، والطلبُ الثاني ٤٠٩ بنصّه، والوسمُ على البطاقة.
//   • **ج**: تلغرام — المسؤولُ بالمريض والقسم وقبل ← بعد والسبب، وردُّ القرار لطالبه.
//   • **د**: الاعتمادُ يطبّق من كاتب القلم الواحد (الكلفةُ والمتبقّي والإجماليُّ والقيدُ وسطرُ التدقيق)، والرفضُ لا يغيّر شيئاً.
//   • **هـ**: التقادم — الاعتمادُ ٤٠٩ ويبقى معلَّقاً، والطلبُ الجديد يُسقطه بسببه وردِّه.
//   • **و**: القسمُ المُباع والجهازُ المنتظِر قرارَ البيع — يُردّ الطلبُ بالرسالة نفسِها التي يراها المسؤول، ولا طلب.
//   • **ز**: المسؤولُ و«تعديل مرضى» كما كانا (مباشرةً ٢٠٠)، والمفتاحُ بلا «عرض المدفوعات» لا يفعل شيئاً، والدمجُ يُبلغ الطالب.
//   • **ح**: القوائم («طلباتي» وصفحةُ المسؤول) وعقدُ الواجهة.
//   • **ط**: تحقّقُ الفرع — مريضُ «المحذوفات» لا يُعتمد طلبُه ولا تتغيّر تكلفتُه (والرفضُ والاستعادةُ مفتوحان)، واعتمادُ المتقادم مع طلبٍ جديد
//     على القسم نفسِه في اللحظة نفسِها بلا جمود (٩١٩ ⟵ المريض ⟵ صفُّ الطلب).

import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import crypto from "node:crypto";
import { pool, db } from "./db";
import { storage } from "./storage";
import { registerRoutes } from "./routes";
import * as migration207 from "./migrations/207_case_cost_correction_requests";
import { caseCostEditMode, caseCostChangeLines } from "@shared/payment_correction_access";
import { requestCaseCostChange, applyCaseCostEditTx, CASE_COST_PATIENT_IN_TRASH_MESSAGE, CASE_COST_STALE_LAPSE_NOTE } from "./payments/case_cost_request";
import { approveCorrection } from "./payments/correction_store";
import { PATIENT_IN_TRASH_APPROVAL_MESSAGE } from "./payments/correction_common";

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");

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
/** مفاتيحُ الكائن مرتّبةً — `jsonb` يعيد ترتيبها، فالمقارنةُ بالمعنى لا بترتيب الكتابة. */
const sortKeys = (v: any): any => Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(sortKeys(got)) === JSON.stringify(sortKeys(expected)), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6917;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-طلب-تعديل-التكلفة";
const B1 = 1, B2 = 2;
const ADMIN = 9881, RECV = 9882, RECV_NO = 9883, EDITOR = 9884, RECV_NV = 9885, DOC = 9886, EXPERT = 9887;
const USERS = [ADMIN, RECV, RECV_NO, EDITOR, RECV_NV, DOC, EXPERT];

const S: Record<string, any> = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: B1, accessibleBranches: [B1, B2], displayName: "المسؤول", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "منتظر", permissions: {} },
  recvNo: { userId: RECV_NO, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبالٌ بلا مفتاح", permissions: {} },
  editor: { userId: EDITOR, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبالٌ بتعديل المرضى", permissions: {} },
  recvNv: { userId: RECV_NV, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبالٌ بلا عرض المدفوعات", permissions: {} },
  doc: { userId: DOC, role: "doctor", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "د. المعاين", permissions: {} },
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

async function mkPatient(label: string, total: number, flags: { physio?: boolean; amputee?: boolean } = { physio: true }): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, amputation_site, branch_id, total_cost,
       patient_classification, is_physiotherapy, is_amputee, is_medical_support)
     VALUES ($1,'07701234567',$2,'40','172','78','ألم','احادي - طرف سفلي - يمين - فوق الركبة',$3,$4,'new',$5,$6,false) RETURNING id`,
    [`${MARK} ${label}`, MARK, B1, total, Boolean(flags.physio), Boolean(flags.amputee)]);
  return r[0].id;
}
const mkCase = async (pid: number, cost: number, type = "physiotherapy") => (await q<{ id: number }>(
  `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status) VALUES ($1,$2,$3,$4,'manual','active') RETURNING id`,
  [pid, B1, type, cost]))[0].id;
const caseCost = async (id: number) => Number((await q<any>(`SELECT cost FROM patient_cases WHERE id=$1`, [id]))[0]?.cost);
const totalOf = async (pid: number) => Number((await q<any>(`SELECT total_cost FROM patients WHERE id=$1`, [pid]))[0]?.total_cost);
const ledger = async (pid: number) => (await q<any>(`SELECT amount, source, case_id FROM cost_entries WHERE patient_id=$1 ORDER BY id`, [pid]))
  .map((r) => [Number(r.amount), r.source, Number(r.case_id)]);
const caseAudits = async (caseId: number) => (await q<any>(
  `SELECT user_id, notes, old_values, new_values FROM audit_log WHERE entity_type='patient_case' AND entity_id=$1 ORDER BY id`, [caseId]));
const pendingReq = async (caseId: number) => (await q<any>(
  `SELECT * FROM financial_correction_requests WHERE target_type='case_cost' AND target_id=$1 AND status='pending'`, [caseId]))[0] ?? null;
const reqCount = async (caseId: number) => (await q<{ n: number }>(
  `SELECT count(*)::int n FROM financial_correction_requests WHERE target_type='case_cost' AND target_id=$1`, [caseId]))[0].n;
const card = async (pid: number, caseId: number, s = S.admin) =>
  ((await http("GET", `/api/patients/${pid}/cases`, s)).body as any[]).find((c: any) => c.id === caseId);
const outbox = (ev: string) => q<any>(`SELECT text, link_path, exclude_user_id, target_user_ids FROM staff_notification_outbox
    WHERE event_type = $1 AND (text LIKE $2 OR target_user_ids && $3::int[]) ORDER BY id`, [ev, `%${MARK}%`, USERS]);
const patchCost = (pid: number, caseId: number, s: any, body: any) => http("PATCH", `/api/patients/${pid}/cases/${caseId}`, s, body);
const approve = (reqId: number, note?: string) => http("POST", `/api/admin/payment-corrections/${reqId}/approve`, S.admin, { decisionNote: note ?? null });
const reject = (reqId: number, note?: string) => http("POST", `/api/admin/payment-corrections/${reqId}/reject`, S.admin, { decisionNote: note ?? null });

/** جهازٌ على مسار المعاينة: حلقةٌ ⟵ معاينةٌ موقّعة ⟵ متابعة؛ ويُباع إن طُلب (§4.ge — مسارُ `sale_price_correction.test.ts` نفسُه). */
async function deviceOperation(label: string, sell: boolean) {
  const pid = await mkPatient(label, 0, { amputee: true });
  const caseId = await mkCase(pid, 0, "prosthetic");
  const ep = await http("POST", `/api/patients/${pid}/device-episodes`, S.admin, { serviceType: "prosthetic", servicePath: "exam" });
  if (ep.status >= 300) throw new Error(`فتحُ الحلقة ${ep.status} ${JSON.stringify(ep.body)}`);
  const ex = await http("POST", `/api/medical/patients/${pid}/exams`, S.doc, {
    idempotencyKey: crypto.randomUUID(), caseType: "prosthetic",
    diagnosis: "طرف مقفول مع قدم متحركة", prescription: {}, deviceEpisodeId: Number(ep.body.id),
  });
  if (ex.status >= 300) throw new Error(`التوقيع ${ex.status} ${JSON.stringify(ex.body)}`);
  const [fu] = await q<{ id: number }>(`SELECT id FROM post_exam_followups WHERE medical_exam_id=$1`, [Number(ex.body.id)]);
  if (sell) {
    const r = await http("POST", `/api/followups/${fu.id}/complete-sale`, S.admin, {
      deviceSpecs: { prostheticType: "طرف تحت الركبة", socketType: "كاربون درجة أولى", kneeJointType: "لا ينطبق",
        footType: "أحادية المحور", siliconType: "لا ينطبق", supportType: "مسند اختبار" },
      originalPrice: 2_000_000, discountAmount: 0, expertUserId: EXPERT,
    });
    if (r.status >= 300) throw new Error(`البيع ${r.status} ${JSON.stringify(r.body)}`);
  }
  return { pid, caseId, followupId: Number(fu.id) };
}

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  for (const stmt of [
    `DELETE FROM staff_notification_outbox WHERE (text LIKE '%${MARK}%' OR target_user_ids && ARRAY[${USERS.join(",")}]::int[])`,
    `DELETE FROM staff_notification_prefs WHERE user_id = ANY(ARRAY[${USERS.join(",")}])`,
    `DELETE FROM audit_log WHERE user_id = ANY(ARRAY[${USERS.join(",")}]) OR (entity_type = 'patient_case' AND entity_id IN (SELECT id FROM patient_cases WHERE patient_id IN (${ids})))`,
    `DELETE FROM financial_correction_requests WHERE patient_id IN (${ids})`,
    `UPDATE patient_device_episodes SET admin_void_reversal_id = NULL WHERE patient_id IN (${ids})`,
    `DELETE FROM administrative_operation_reversals WHERE patient_id IN (${ids})`,
    `DELETE FROM medical_review_requests WHERE patient_id IN (${ids})`,
    `DELETE FROM post_exam_followup_events WHERE patient_id IN (${ids})`,
    `DELETE FROM price_change_requests WHERE patient_id IN (${ids})`,
    `DELETE FROM post_exam_followups WHERE patient_id IN (${ids})`,
    `DELETE FROM service_discount_requests WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_notification_deliveries WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_contacts WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_events WHERE patient_id IN (${ids})`,
    `DELETE FROM prosthetic_work_history WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`,
    `DELETE FROM prosthetic_rework_events WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`,
    `DELETE FROM prosthetic_work_orders WHERE patient_id IN (${ids})`,
    `DELETE FROM medical_exam_cancellations WHERE exam_id IN (SELECT id FROM medical_exams WHERE patient_id IN (${ids}))`,
    `DELETE FROM medical_exam_addenda WHERE exam_id IN (SELECT id FROM medical_exams WHERE patient_id IN (${ids}))`,
    `DELETE FROM medical_exam_revisions WHERE exam_id IN (SELECT id FROM medical_exams WHERE patient_id IN (${ids}))`,
    `DELETE FROM medical_exams WHERE patient_id IN (${ids})`,
    `DELETE FROM journal_entries WHERE id IN (SELECT entry_id FROM journal_lines WHERE patient_id IN (${ids}))`,
    `DELETE FROM journal_lines WHERE patient_id IN (${ids})`,
    `DELETE FROM installment_plans WHERE patient_id IN (${ids})`,
    `DELETE FROM payments WHERE patient_id IN (${ids})`,
    `DELETE FROM cost_entries WHERE patient_id IN (${ids})`,
    `DELETE FROM visits WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_device_episodes WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_cases WHERE patient_id IN (${ids})`,
    `DELETE FROM patient_code_aliases WHERE patient_id IN (${ids})`,
    `DELETE FROM patients WHERE referral_source = '${MARK}'`,
  ]) { try { await q(stmt); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) console.error("[cleanup]", e?.message); } }
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO branches (id,name) VALUES (2,'فرعٌ آخر') ON CONFLICT DO NOTHING`);

  // ══ أ. الترحيل ٢٠٧ على قاعدةٍ فيها القيد — قبل أيّ شيء (درسُ §4.fl) ══════════════════════════════════════════════
  console.log("\n── أ. الترحيل ٢٠٧ والقاعدةُ المشتركة ──");
  const defOf = async () => (await q<any>(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint
    WHERE conname='financial_correction_requests_target_type_check' AND conrelid='financial_correction_requests'::regclass`))[0]?.d ?? null;
  const tryInsertCaseCost = async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const [p] = (await c.query(`SELECT id FROM patients LIMIT 1`)).rows;
      const pidAny = p?.id ?? (await c.query(`INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification)
        VALUES ($1,'07700000000',$2,'40','172','78','ألم',1,0,'new') RETURNING id`, [`${MARK} قيد`, MARK])).rows[0].id;
      await c.query(`INSERT INTO financial_correction_requests (target_type, target_id, patient_id, branch_id, action, before_snapshot, reason)
        VALUES ('case_cost', 1, $1, 1, 'update', '{}'::jsonb, 'فحص القيد')`, [pidAny]);
      return "ok";
    } catch (e: any) {
      return String(e?.code ?? e?.message);
    } finally {
      await c.query("ROLLBACK").catch(() => { /* */ });
      c.release();
    }
  };
  const defBefore = await defOf();
  const insertBefore = await tryInsertCaseCost();
  let rerun = "ok";
  try { await pool.query(migration207.sql); await pool.query(migration207.sql); } catch (e: any) { rerun = String(e?.message ?? e); }
  const defAfter = await defOf();
  const insertAfter = await tryInsertCaseCost();
  same("أ١. **على قاعدةٍ فيها قيدُ ٠٧١**: القيدُ قائمٌ بلا `case_cost` ويرفضه (23514) — ثمّ الترحيلُ يُعاد مرّتين بلا خطأ، والقيدُ يعرف النوعين ويقبله",
    [Boolean(defBefore), /case_cost/.test(String(defBefore)) ? "ALREADY" : insertBefore, rerun,
     /'payment'/.test(String(defAfter)) && /'case_cost'/.test(String(defAfter)), insertAfter],
    [true, "23514", "ok", true, "ok"]);
  const runner = src("server/migrations/runner.ts");
  check(/import \* as migration207 from "\.\/207_case_cost_correction_requests"/.test(runner) && /migration206, migration207[,\]]/.test(runner),
    "أ٢. **والترحيلُ مسجَّلٌ في المشغّل** — استيراداً وفي المصفوفة معاً");
  check(/IN \('payment', 'case_cost'[,)]/.test(src("shared/schema.ts")),
    "أ٣. **وقيدُ المخطّط يعرف النوعين** — فقالبُ `db:push` لا يرفض ما يقبله الإنتاج");
  same("أ٤. **`caseCostEditMode`**: المسؤولُ مباشرةً (ولو حمل المفتاح) · «تعديل مرضى» ⟵ طلب (§4.jh — مديرُ الفرع يحمله) · المفتاحُ ومعه «عرض المدفوعات» ⟵ طلب · المفتاحُ بلا العرض ⟵ لا شيء · بلا شيءٍ لا شيء",
    [caseCostEditMode({ isAdmin: true, permissions: { canRequestPaymentCorrection: true, canViewPayments: true } }),
     caseCostEditMode({ permissions: { canEditPatients: true, canRequestPaymentCorrection: true, canViewPayments: true } }),
     caseCostEditMode({ permissions: { canRequestPaymentCorrection: true, canViewPayments: true } }),
     caseCostEditMode({ permissions: { canRequestPaymentCorrection: true, canViewPayments: false } }),
     caseCostEditMode({ permissions: {} })],
    ["direct", "request", "request", null, null]);

  //  الصلاحياتُ تُقرأ حيّاً من صفّ الحساب في كلّ طلب.
  for (const [id, role, edit, viewPay, sw] of [
    [ADMIN, "admin", true, true, false], [RECV, "reception", false, true, true], [RECV_NO, "reception", false, true, false],
    [EDITOR, "reception", true, true, true], [RECV_NV, "reception", false, false, true],
    [DOC, "doctor", false, false, false], [EXPERT, "prosthetics_expert", false, false, false],
  ] as const) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,medical_specialties,
               can_view_patients,can_add_patients,can_edit_patients,can_view_payments,can_add_payments,can_request_payment_correction)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,$7::jsonb,true,true,$8,$9,true,$10)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, is_active=true,
               display_name=EXCLUDED.display_name, medical_specialties=EXCLUDED.medical_specialties, can_view_patients=true, can_add_patients=true,
               can_edit_patients=EXCLUDED.can_edit_patients, can_view_payments=EXCLUDED.can_view_payments, can_add_payments=true,
               can_request_payment_correction=EXCLUDED.can_request_payment_correction`,
      [id, `ccr_u${id}`, (Object.values(S).find((x: any) => x.userId === id) as any)?.displayName ?? "خبير الاختبار", role, B1,
        JSON.stringify(role === "admin" ? [B1, B2] : [B1]), role === "doctor" ? '["prosthetic","medical_support"]' : "[]", edit, viewPay, sw]);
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
    // ══ ب. الطلب — ولا شيءَ يُطبَّق قبل الاعتماد ═════════════════════════════════════════════════════════════
    console.log("\n── ب. الطلب ──");
    const pid = await mkPatient("ب منتظر", 500000);
    const cid = await mkCase(pid, 300000);
    const cid2 = await mkCase(pid, 200000, "medical_support");
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, notes) VALUES ($1,1,100000,$2,'روبوت','دفعة الاختبار')`, [pid, cid]);
    const before = [await caseCost(cid), await totalOf(pid), await ledger(pid), (await caseAudits(cid)).length];
    const noReason = await patchCost(pid, cid, S.recv, { cost: 250000 });
    const same0 = await patchCost(pid, cid, S.recv, { cost: 300000, reason: "لا شيء" });
    same("ب١. **بلا سبب ⟵ ٤٠٠** بنصّه، **وبلا تغيير ⟵ ٤٠٠** — ولا طلبَ يُكتب",
      [noReason.status, noReason.body?.message, same0.status, same0.body?.message, await reqCount(cid)],
      [400, "سبب التعديل مطلوب — تعديلُك يُرسَل طلباً يعتمده المسؤول", 400, "لم تتغيّر تكلفةُ القسم — لم يُرسَل طلب", 0]);
    const r1 = await patchCost(pid, cid, S.recv, { cost: "٢٥٠٠٠٠", reason: `اتّفق المريض على ٢٥٠ ألفاً ${MARK}` });
    same("ب٢. **الطلبُ ٢٠٢ معلَّق** (والرقمُ بأرقامٍ عربية يُقرأ بمعناه) — بلقطة القسم (التكلفة ومصدرُها والإجماليّ ونوعُه) والمطلوب",
      [r1.status, r1.body?.status, r1.body?.request?.target_type ?? r1.body?.request?.targetType, r1.body?.request?.requestedPatch,
       r1.body?.request?.beforeSnapshot],
      [202, "pending", "case_cost", { cost: 250000 },
       { caseId: cid, caseType: "physiotherapy", cost: 300000, costSource: "manual", totalCost: 500000 }]);
    same("ب٣. **ولا شيءَ يُطبَّق قبل الاعتماد** — كلفةُ القسم والإجماليُّ والدفترُ وسطورُ التدقيق كما كانت حرفاً",
      [await caseCost(cid), await totalOf(pid), await ledger(pid), (await caseAudits(cid)).length], before);
    const reqB = await pendingReq(cid);
    const r2 = await patchCost(pid, cid, S.recv, { cost: 240000, reason: "طلبٌ ثانٍ" });
    same("ب٤. **طلبٌ معلَّقٌ واحد للقسم** — الثاني ٤٠٩ بنصٍّ يسمّي المعلَّقَ وصاحبَه، ولا صفّ",
      [r2.status, r2.body?.message, await reqCount(cid)],
      [409, `على تكلفة هذا القسم طلبُ تعديلٍ ينتظر اعتمادَ المسؤول (#${reqB.id} من منتظر) — لا يُقدَّم طلبٌ ثانٍ عليها حتى يُعتمد أو يُرفض.`, 1]);
    const r3 = await patchCost(pid, cid2, S.recv, { cost: 180000, reason: "قسمٌ آخر مستقلّ" });
    same("ب٥. **وقسمٌ آخر للمريض نفسِه طلبُه مستقلّ** (الفهرسُ على القسم لا المريض)", [r3.status, await reqCount(cid2)], [202, 1]);
    const cRecv = await card(pid, cid, S.recv);
    const cAdmin = await card(pid, cid, S.admin);
    same("ب٦. **«بانتظار اعتماد المسؤول» على البطاقة** (`pendingCostRequest`) للطالب وللمسؤول — والتكلفةُ والمتبقّي كما هما",
      [cRecv?.pendingCostRequest?.requestId, cRecv?.pendingCostRequest?.requestedCost, cRecv?.pendingCostRequest?.requestedByName,
       cAdmin?.pendingCostRequest?.requestId, cRecv?.cost, cRecv?.remaining],
      [reqB.id, 250000, "منتظر", reqB.id, 300000, 200000]);
    same("ب٧. وبلا المفتاح ⟵ ٤٠٣ كما كان (لا «تعديل مرضى» ولا مفتاح) — ولا طلب",
      [(await patchCost(pid, cid2, S.recvNo, { cost: 1, reason: "x" })).status, await reqCount(cid2)], [403, 1]);

    // ══ ج. تلغرام ══════════════════════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. تلغرام ──");
    const pend = (await outbox("payment_correction_pending")).find((r: any) => String(r.text).includes(`(#${reqB.id})`));
    same("ج١. **تنبيهُ المسؤول** (`payment_correction_pending`): نوعُ الطلب ورقمُه، والمريض، والطالب، والقسمُ قبل ← بعد، والإجماليُّ بعده، والسبب — والطالبُ مستثنى",
      [String(pend?.text).split("\n")[0], String(pend?.text).includes(`المريض: ${MARK} ب منتظر`), String(pend?.text).includes("الطالب: منتظر"),
       String(pend?.text).includes("تكلفة قسم علاج طبيعي: 300,000 د.ع ← 250,000 د.ع"),
       String(pend?.text).includes("إجمالي حساب المريض: 500,000 د.ع ← 450,000 د.ع"),
       String(pend?.text).includes(`السبب: اتّفق المريض على ٢٥٠ ألفاً ${MARK}`), pend?.exclude_user_id, pend?.link_path],
      [`🧾 طلب تعديل تكلفة قسم ينتظر قرارك (#${reqB.id})`, true, true, true, true, true, RECV, "/payment-corrections"]);
    same("ج٢. **وسطورُ قبل ← بعد من مصدرٍ واحد** (`caseCostChangeLines`)",
      caseCostChangeLines({ caseType: "prosthetic", cost: 1000000, totalCost: 1500000 }, { cost: 900000 }),
      ["تكلفة قسم أطراف صناعية: 1,000,000 د.ع ← 900,000 د.ع", "إجمالي حساب المريض: 1,500,000 د.ع ← 1,400,000 د.ع"]);

    // ══ د. الاعتمادُ يطبّق من كاتب القلم الواحد، والرفضُ لا ═══════════════════════════════════════════════════
    console.log("\n── د. الاعتماد والرفض ──");
    const ap = await approve(reqB.id, "موافق");
    const audB = await caseAudits(cid);
    const lastAud = audB[audB.length - 1];
    same("د١. **الاعتمادُ ٢٠٠ يطبّق**: كلفةُ القسم ٢٥٠ ألفاً والإجماليُّ بالفرق (٥٠٠ ⟵ ٤٥٠) وقيدُ `case_cost_edit` −٥٠ ألفاً على القسم",
      [ap.status, ap.body?.request?.status, await caseCost(cid), await totalOf(pid), (await ledger(pid)).slice(-1)[0]],
      [200, "approved", 250000, 450000, [-50000, "case_cost_edit", cid]]);
    const cAfter = await card(pid, cid, S.recv);
    same("د٢. **والبطاقةُ تقول الجديد**: التكلفةُ والمتبقّي، ولا وسمَ معلَّق", [cAfter?.cost, cAfter?.remaining, cAfter?.pendingCostRequest ?? null], [250000, 150000, null]);
    same("د٣. **وسطرُ تدقيقٍ واحد بالكاتب الواحد** — باسم المعتمِد، ورقمِ الطلب وطالبه وسببه، ثمّ نصُّ القلم نفسُه، والقديمُ والجديد",
      [audB.length - (before[3] as number), lastAud?.user_id,
       String(lastAud?.notes).startsWith(`اعتمادُ طلب تعديل التكلفة #${reqB.id} (من منتظر) — اتّفق المريض`),
       String(lastAud?.notes).endsWith(`تعديل كلفة الحالة #${cid} إلى 250,000 د.ع — والإجماليّ إلى 450,000 د.ع`),
       lastAud?.old_values?.cost ?? JSON.parse(lastAud?.old_values ?? "{}").cost, lastAud?.new_values?.totalCost ?? JSON.parse(lastAud?.new_values ?? "{}").totalCost],
      [1, ADMIN, true, true, 300000, 450000]);
    const dec = (await outbox("payment_correction_decided")).find((r: any) => String(r.text).includes(`(#${reqB.id})`));
    same("د٤. **وردُّ القرار لطالبه وحده** (`payment_correction_decided`) بنوع الطلب وقبل ← بعد وملاحظة المسؤول",
      [dec?.target_user_ids, String(dec?.text).split("\n")[0], String(dec?.text).includes("تكلفة قسم علاج طبيعي: 300,000 د.ع ← 250,000 د.ع"),
       String(dec?.text).includes("ملاحظة المسؤول: موافق"), dec?.link_path],
      [[RECV], `✅ اعتُمد طلبُك لتعديل تكلفة قسم (#${reqB.id}) — وطُبّق على القسم`, true, true, `/patients/${pid}`]);
    same("د٥. **والضغطةُ الثانية ٤٠٩** — ولا يُطبَّق مرّتين", [(await approve(reqB.id)).status, await caseCost(cid), await totalOf(pid)], [409, 250000, 450000]);

    const reqC2 = await pendingReq(cid2);
    const bR = [await caseCost(cid2), await totalOf(pid), (await ledger(pid)).length];
    const rj = await reject(reqC2.id, "التكلفة صحيحة");
    const decR = (await outbox("payment_correction_decided")).find((r: any) => String(r.text).includes(`(#${reqC2.id})`));
    same("د٦. **الرفضُ لا يغيّر شيئاً** — الكلفةُ والإجماليُّ والدفترُ كما هي، والطالبُ يُبلَّغ بسببه",
      [rj.status, rj.body?.request?.status, [await caseCost(cid2), await totalOf(pid), (await ledger(pid)).length],
       String(decR?.text).split("\n")[0], String(decR?.text).includes("السبب: التكلفة صحيحة")],
      [200, "rejected", bR, `❌ رُفض طلبُك لتعديل تكلفة قسم (#${reqC2.id}) — لم تتغيّر التكلفة`, true]);

    // ══ هـ. التقادم — قاعدةُ الدفعات (§4.hh التكملة ٢) ══════════════════════════════════════════════════════════
    console.log("\n── هـ. التقادم ──");
    const pidS = await mkPatient("هـ متقادم", 400000);
    const cS = await mkCase(pidS, 300000);
    const cS2 = await mkCase(pidS, 100000, "medical_support");
    same("هـ١. تمهيد: طلبُ منتظر على القسم (٢٠٢) ثمّ المسؤولُ يعدّل **قسماً آخر** مباشرةً فيتحرّك الإجماليّ (٢٠٠)",
      [(await patchCost(pidS, cS, S.recv, { cost: 280000, reason: "أوّل" })).status,
       (await patchCost(pidS, cS2, S.admin, { cost: 150000 })).status, await totalOf(pidS)], [202, 200, 450000]);
    const reqS1 = await pendingReq(cS);
    const apS = await approve(reqS1.id);
    same("هـ٢. **الإجماليُّ تغيّر ⟵ الاعتمادُ ٤٠٩** والطلبُ باقٍ معلَّقاً ولا شيءَ يُطبَّق",
      [apS.status, String(apS.body?.message).startsWith("تغيّرت تكلفة القسم أو إجمالي حساب المريض"), (await pendingReq(cS))?.id, await caseCost(cS)],
      [409, true, reqS1.id, 300000]);
    const listPend = (await http("GET", "/api/admin/payment-corrections?status=pending", S.admin)).body as any[];
    const rowS = listPend.find((r) => r.id === reqS1.id);
    same("هـ٣. **وصفحةُ المسؤول ترى القسمَ كما هو الآن** — فتقول إنه تغيّر منذ الطلب",
      [rowS?.targetType, rowS?.currentCaseExists, rowS?.currentCaseCost, rowS?.currentPatientTotalCost, rowS?.currentCaseType],
      ["case_cost", true, 300000, 450000, "physiotherapy"]);
    const rS2 = await patchCost(pidS, cS, S.recv, { cost: 270000, reason: "على حاله الآن" });
    const s1 = (await q<any>(`SELECT status, decision_note, decided_by FROM financial_correction_requests WHERE id=$1`, [reqS1.id]))[0];
    const reqS2 = await pendingReq(cS);
    same("هـ٤. **طلبٌ جديد يُقبل (٢٠٢) ويُسقط المتقادمَ تلقائياً** — «مرفوض» بلا معتمِدٍ بشريّ وبسببه، والجديدُ بلقطة الحاضر",
      [rS2.status, s1?.status, String(s1?.decision_note).startsWith("سقط الطلب تلقائياً"), s1?.decided_by, reqS2?.before_snapshot?.totalCost, reqS2?.requested_patch?.cost],
      [202, "rejected", true, null, 450000, 270000]);
    const dS1 = (await outbox("payment_correction_decided")).find((r: any) => String(r.text).includes(`(#${reqS1.id})`));
    const auS = (await caseAudits(cS)).map((r: any) => String(r.notes ?? ""));
    same("هـ٥. **وطالبُه يُبلَّغ بسببه، وسطرُ تدقيقٍ على القسم**",
      [dS1?.target_user_ids, String(dS1?.text).startsWith("❌ رُفض طلبُك لتعديل تكلفة قسم"), String(dS1?.text).includes("سقط الطلب تلقائياً"),
       auS.some((n) => n.includes(`سقط طلبُ تعديل التكلفة #${reqS1.id}`))],
      [[RECV], true, true, true]);
    await q(`UPDATE patient_cases SET cost = cost + 1 WHERE id = $1`, [cS]);
    same("هـ٦. **وتكلفةُ القسم نفسِه تغيّرت ⟵ ٤٠٩** أيضاً", [(await approve(reqS2.id)).status, (await pendingReq(cS))?.id], [409, reqS2?.id]);
    await reject(reqS2.id, "تنظيف");

    // ══ و. القسمُ المُباع والجهازُ المنتظِر — لا التفاف ═════════════════════════════════════════════════════════
    console.log("\n── و. القسمُ المُباع ──");
    const sold = await deviceOperation("و مُباع", true);
    const soldAdmin = await patchCost(sold.pid, sold.caseId, S.admin, { cost: 1500000 });
    const soldRecv = await patchCost(sold.pid, sold.caseId, S.recv, { cost: 1500000, reason: "خصم" });
    same("و١. **قسمٌ فيه جهازٌ مُباع**: الطلبُ يُردّ ٤٠٩ برمز «تصحيح سعر البيع» ونصِّه — **الردُّ نفسُه الذي يراه المسؤولُ على قلمه** — ولا طلب",
      [soldRecv.status, soldRecv.body?.code, soldRecv.body?.message === soldAdmin.body?.message, soldAdmin.status, soldAdmin.body?.code, await reqCount(sold.caseId)],
      [409, "case_has_sale_price_correction", true, 409, "case_has_sale_price_correction", 0]);
    const waiting = await deviceOperation("و ينتظر", false);
    const wAdmin = await patchCost(waiting.pid, waiting.caseId, S.admin, { cost: 900000 });
    const wRecv = await patchCost(waiting.pid, waiting.caseId, S.recv, { cost: 900000, reason: "سعر" });
    same("و٢. **وجهازٌ ينتظر قرار البيع**: ٤٠٩ بنصّ المسؤول نفسِه («احسمه أوّلاً») — ولا طلب",
      [wRecv.status, wRecv.body?.message === wAdmin.body?.message, wAdmin.status, String(wRecv.body?.message).startsWith("لهذا القسم جهازٌ ينتظر قرار البيع"),
       await reqCount(waiting.caseId)],
      [409, true, 409, true, 0]);
    //  طلبٌ قُدّم والقسمُ بلا بيع، ثمّ بيع — الاعتمادُ يُردّ ولا يلتفّ (التقادمُ أو حارسُ البيع — كلاهما ٤٠٩ بلا كتابة).
    const late = await deviceOperation("و بيع لاحق", false);
    await q(`UPDATE post_exam_followups SET status='closed_without_purchase' WHERE id=$1`, [late.followupId]);
    const lateReq = await patchCost(late.pid, late.caseId, S.recv, { cost: 50000, reason: "قبل البيع" });
    const reqLate = await pendingReq(late.caseId);
    await q(`UPDATE post_exam_followups SET status='converted' WHERE id=$1`, [late.followupId]);
    await q(`UPDATE patient_device_episodes SET status='in_manufacturing' WHERE patient_id=$1`, [late.pid]);
    const apLate = await approve(reqLate.id);
    same("و٣. **وطلبٌ قُدّم قبل البيع لا يُعتمد بعده** — ٤٠٩ برسالة «تصحيح سعر البيع» والقسمُ كما هو والطلبُ معلَّق",
      [lateReq.status, apLate.status, apLate.body?.message, await caseCost(late.caseId), (await pendingReq(late.caseId))?.id],
      [202, 409, soldAdmin.body?.message, 0, reqLate.id]);
    await reject(reqLate.id, "تنظيف");

    // ══ ز. المسؤولُ و«تعديل مرضى» كما كانا، والمفتاحُ بلا العرض لا يفعل شيئاً، والدمج ═══════════════════════
    console.log("\n── ز. ما لم يتغيّر ──");
    const pidD = await mkPatient("ز مباشر", 300000);
    const cD = await mkCase(pidD, 300000);
    const dA = await patchCost(pidD, cD, S.admin, { cost: 320000 });
    const audD = await caseAudits(cD);
    same("ز١. **المسؤولُ مباشرةً كما كان**: ٢٠٠ بشكل الحالة والإجماليّ، والقيدُ +٢٠ ألفاً، وسطرُ التدقيق بنصّه القديم — ولا طلب",
      [dA.status, dA.body?.cost, dA.body?.totalCost, (await ledger(pidD)).slice(-1)[0], audD.length,
       audD[0]?.notes, audD[0]?.user_id, await reqCount(cD)],
      [200, 320000, 320000, [20000, "case_cost_edit", cD], 1,
       `تعديل كلفة الحالة #${cD} إلى 320,000 د.ع — والإجماليّ إلى 320,000 د.ع`, ADMIN, 0]);
    //  §4.jh (طلبُ المالك ٢٠٢٦-١٢-٠٧): «تعديل مرضى» لم يعد مباشراً — مديرُ الفرع يحمله فكان يغيّر التكلفةَ بلا اعتماد.
    const dE0 = await patchCost(pidD, cD, S.editor, { cost: 310000 });
    const dE = await patchCost(pidD, cD, S.editor, { cost: 310000, reason: "تصحيح" });
    const reqE = await pendingReq(cD);
    same("ز٢. **و«تعديل مرضى» طلبٌ للمسؤول** (§4.jh): بلا سببٍ ٤٠٠، وبسببٍ ٢٠٢ — والتكلفةُ والإجماليُّ كما هما حتى الاعتماد",
      [dE0.status, dE.status, await caseCost(cD), await totalOf(pidD), await reqCount(cD), Number(reqE?.requested_patch?.cost ?? NaN)],
      [400, 202, 320000, 320000, 1, 310000]);
    if (reqE?.id) await reject(reqE.id, "تنظيف");
    const nv = await patchCost(pidD, cD, S.recvNv, { cost: 1, reason: "x" });
    same("ز٣. **المفتاحُ بلا «عرض المدفوعات» لا يفعل شيئاً** (٤٠٣ كما كان) — ولا طلب ولا لقطة",
      [nv.status, nv.body?.request ?? null, await reqCount(cD), await caseCost(cD)], [403, null, 1, 320000]);
    const cardNv = await card(pidD, cD, S.recvNv);
    same("ز٣ب. وبطاقتُه بلا مدفوعٍ ولا متبقٍّ كما كانت", [cardNv?.cost, "paid" in (cardNv ?? {}), "remaining" in (cardNv ?? {})], [320000, false, false]);
    //  مراجعةُ Codex على #816 — علامةُ الدين بلا مبلغ لمن لا يرى المدفوعات (نافذةُ الدفعة تسأل بها عن قسم الجهاز).
    const paidD = Number((await q(`SELECT COALESCE(sum(amount), 0) AS s FROM payments WHERE case_id = $1`, [cD]))[0].s);
    same("ز٣ج. **وعليها `hasBalance` وحدها** (دينٌ أم لا) — بقاعدة البطاقة", [cardNv?.hasBalance, typeof cardNv?.hasBalance], [310000 - paidD > 0, "boolean"]);

    const pidSrc = await mkPatient("ز دمج مصدر", 100000);
    const cSrc = await mkCase(pidSrc, 100000);
    await patchCost(pidSrc, cSrc, S.recv, { cost: 90000, reason: "قبل الدمج" });
    const reqM = await pendingReq(cSrc);
    const pidDst = await mkPatient("ز دمج هدف", 100000);
    await mkCase(pidDst, 100000, "medical_support");
    await storage.mergePatients(pidSrc, pidDst);
    const mRow = (await q<any>(`SELECT status FROM financial_correction_requests WHERE id=$1`, [reqM.id]))[0];
    const dM = (await outbox("payment_correction_decided")).find((r: any) => String(r.text).includes(`(#${reqM.id})`));
    same("ز٤. **الدمجُ يُغلق طلبَ التكلفة المعلَّق ويُبلغ طالبَه** بنوعه وسببه وقبل ← بعد",
      [mRow?.status, dM?.target_user_ids, String(dM?.text).startsWith(`❌ رُفض طلبُك لتعديل تكلفة قسم (#${reqM.id})`),
       String(dM?.text).includes("أُغلق طلب التصحيح تلقائياً بسبب دمج ملف المريض"), String(dM?.text).includes("100,000 د.ع ← 90,000 د.ع")],
      ["rejected", [RECV], true, true, true]);

    // ══ ط. تحقّقُ الفرع: «المحذوفات» وترتيبُ الأقفال ════════════════════════════════════════════════════════════
    console.log("\n── ط. المحذوفات وترتيبُ الأقفال ──");
    const deletedTotal = async (pid: number) => Number((await q<any>(`SELECT deleted_total_cost FROM patients WHERE id=$1`, [pid]))[0]?.deleted_total_cost);
    const pidT = await mkPatient("ط محذوف", 500000);
    const cT = await mkCase(pidT, 300000);
    const cT2 = await mkCase(pidT, 200000, "medical_support");
    const rT = await patchCost(pidT, cT, S.recv, { cost: 100000, reason: "قبل الحذف" });
    const rT2 = await patchCost(pidT, cT2, S.recv, { cost: 150000, reason: "قبل الحذف أيضاً" });
    const reqT = await pendingReq(cT);
    const reqT2 = await pendingReq(cT2);
    const delT = await http("DELETE", `/api/patients/${pidT}`, S.admin, { reason: "ملفٌّ للاختبار يُحذف" });
    const ledT = await ledger(pidT);
    const apT = await approve(reqT.id);
    same("ط١. **طلبٌ قُدّم ثمّ حُذف صاحبُه ⟵ الاعتمادُ ٤٠٩ برسالة «المحذوفات»** — التكلفةُ والإجماليُّ ولقطةُ السلّة والدفترُ كما هي، والطلبُ معلَّق",
      [rT.status, rT2.status, delT.status, apT.status, apT.body?.message,
       await caseCost(cT), await totalOf(pidT), await deletedTotal(pidT), await ledger(pidT), (await pendingReq(cT))?.id],
      [202, 202, 200, 409, PATIENT_IN_TRASH_APPROVAL_MESSAGE, 300000, 500000, 500000, ledT, reqT.id]);
    const rjT2 = await reject(reqT2.id, "حُذف الملفّ");
    same("ط٢. **والرفضُ مفتوحٌ على مريض «المحذوفات»** — ولا تتغيّر التكلفة",
      [rjT2.status, rjT2.body?.request?.status, await caseCost(cT2)], [200, "rejected", 200000]);
    const rsT = await http("POST", `/api/patient-trash/${pidT}/restore`, S.admin, {});
    const apT3 = await approve(reqT.id);
    same("ط٣. **والاستعادةُ تفتح الاعتماد** — يطبّق كما يطبّق القلم (١٠٠ ألف، والإجماليُّ بالفرق)",
      [rsT.status, apT3.status, apT3.body?.request?.status, await caseCost(cT), await totalOf(pidT)], [200, 200, "approved", 100000, 300000]);

    //  الكاتبُ الواحد والطلبُ تحت القفل — حذفٌ يقع بين قراءة النقطة والمعاملة لا يكتب تحت لقطة السلّة.
    const pidW = await mkPatient("ط الكاتب", 200000);
    const cW = await mkCase(pidW, 200000);
    const delW = await http("DELETE", `/api/patients/${pidW}`, S.admin, { reason: "ملفٌّ للاختبار يُحذف" });
    const ledW = await ledger(pidW);
    const errOf = async (fn: () => Promise<unknown>) => { try { await fn(); return "ok"; } catch (e: any) { return `${e?.status} ${e?.message}`; } };
    const w1 = await errOf(() => db.transaction((tx) => applyCaseCostEditTx(tx as any, {
      patientId: pidW, caseId: cW, cost: 150000, actor: { userId: ADMIN, userName: "المسؤول" } })));
    const w2 = await errOf(() => requestCaseCostChange({
      patientId: pidW, caseId: cW, cost: 150000, reason: "سبب", actor: { userId: RECV, userName: "منتظر", role: "reception" } }));
    same("ط٤. **الكاتبُ الواحد والطلبُ يردّان مريضَ «المحذوفات» تحت القفل** (٤٠٩ برسالتهما) — والقلمُ ٤٠٤ كما كان، ولا شيءَ يتغيّر",
      [delW.status, w1, w2, (await patchCost(pidW, cW, S.admin, { cost: 150000 })).status, (await patchCost(pidW, cW, S.recv, { cost: 150000, reason: "سبب" })).status,
       await caseCost(cW), await totalOf(pidW), await reqCount(cW), await ledger(pidW)],
      [200, `409 ${CASE_COST_PATIENT_IN_TRASH_MESSAGE}`, `409 ${CASE_COST_PATIENT_IN_TRASH_MESSAGE}`, 404, 404, 200000, 200000, 0, ledW]);

    //  الجمود: R1 تقادم (المسؤولُ عدّل القسم)، ثمّ طلبٌ جديد على القسم واعتمادُ R1 في اللحظة نفسِها. صفُّ المريض محجوزٌ من اتّصالٍ ثالث
    //  فيقف الطلبُ الجديد وفي يده ٩١٩، ثمّ يبدأ الاعتماد، ثمّ يُفرَج. قبل الإصلاح: الاعتمادُ يقفل صفَّ R1 ثمّ ينتظر ٩١٩، والطلبُ يُسقط R1 فينتظر صفَّه ⟵ 40P01.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const pidL = await mkPatient("ط الأقفال", 300000);
    const cL = await mkCase(pidL, 300000);
    await patchCost(pidL, cL, S.recv, { cost: 400000, reason: "الأوّل" });
    const reqL1 = await pendingReq(cL);
    await patchCost(pidL, cL, S.admin, { cost: 350000 });
    const holder = await pool.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM patients WHERE id = $1 FOR UPDATE", [pidL]);
    const newReq = requestCaseCostChange({ patientId: pidL, caseId: cL, cost: 500000, reason: "الثاني", actor: { userId: RECV, userName: "منتظر", role: "reception" } });
    await sleep(400);
    const appr = approveCorrection({ requestId: reqL1.id, actor: { userId: ADMIN, userName: "المسؤول", role: "admin" } });
    await sleep(400);
    await holder.query("COMMIT");
    holder.release();
    const [ra, rb] = await Promise.allSettled([appr, newReq]);
    const l1 = (await q<any>(`SELECT status, decision_note FROM financial_correction_requests WHERE id=$1`, [reqL1.id]))[0];
    const pendL = await pendingReq(cL);
    same("ط٥. **اعتمادُ المتقادم وطلبٌ جديد في اللحظة نفسِها بلا جمود**: الطلبُ يُقبل ويُسقط المتقادمَ بسببه، والاعتمادُ ٤٠٩ «لم يعد معلَّقاً» لا 40P01 — والقسمُ كما عدّله المسؤول",
      [rb.status, rb.status === "fulfilled" ? (rb.value as any).request?.id === pendL?.id : `${(rb as any).reason?.code} ${(rb as any).reason?.message}`,
       ra.status, ra.status === "rejected" ? `${(ra as any).reason?.status ?? (ra as any).reason?.code} ${(ra as any).reason?.message}` : "اعتُمد",
       l1?.status, l1?.decision_note, pendL?.requested_patch?.cost, await caseCost(cL)],
      ["fulfilled", true, "rejected", "409 طلبُ التصحيح لم يعد معلَّقاً", "rejected", CASE_COST_STALE_LAPSE_NOTE, 500000, 350000]);
    if (pendL) await reject(pendL.id, "تنظيف");

    // ══ ح. القوائم وعقدُ الواجهة ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── ح. القوائم والواجهة ──");
    const mine = (await http("GET", "/api/payment-corrections/mine", S.recv)).body as any[];
    const mineB = mine.find((r) => r.id === reqB.id);
    same("ح١. **«طلباتي» تحمل طلبَ التكلفة** بنوعه وقبل ← بعد وقراره",
      [mineB?.targetType, mineB?.status, mineB?.beforeSnapshot?.cost, mineB?.requestedPatch?.cost, mineB?.decidedByName, mineB?.decisionNote],
      ["case_cost", "approved", 300000, 250000, "المسؤول", "موافق"]);
    const pct = src("client/src/components/patient/PatientCasesTabs.tsx");
    check(/caseCostEditMode\(/.test(pct) && /costMode === "request"/.test(pct) && /canEditCost = costMode !== null && !\(costRequestsOnly && pendingCost\)/.test(pct),
      "ح٢. **البطاقةُ بقاعدة الخادم** (`caseCostEditMode`) — والطالبُ بلا قلمٍ على قسمٍ معلَّق");
    check(/badge-pending-cost-\$\{caseRow\.id\}/.test(pct) && /بانتظار اعتماد المسؤول/.test(pct) && /pendingCost\.requestedCost/.test(pct),
      "ح٣. **و«بانتظار اعتماد المسؤول» على التكلفة** بالمطلوب");
    check(/dialog-cost-request-\$\{caseRow\.id\}/.test(pct) && /disabled=\{!requestReason\.trim\(\) \|\| requestCost\.isPending\}/.test(pct)
      && /body: JSON\.stringify\(\{ cost: draft, reason: requestReason\.trim\(\) \}\)/.test(pct) && /if \(costRequestsOnly\) \{/.test(pct),
      "ح٤. **وحفظُ الطالب نافذةُ «طلب تعديل التكلفة» بسببٍ إلزاميّ** — لا حفظَ مباشراً");
    const pc = src("client/src/pages/PaymentCorrections.tsx");
    check(/function CaseCostPatch/.test(pc) && /correction-\$\{r\.id\}-field-cost/.test(pc) && /correction-\$\{r\.id\}-field-total/.test(pc)
      && /approveDisabled=\{!\(isManagerRequest\(r\) \|\| \(isCaseCostRequest\(r\) \? r\.currentCaseExists : r\.currentPaymentExists\)\)/.test(pc) && /طلبُ تعديل تكلفة قسم/.test(pc),
      "ح٥. **وصفحةُ المسؤول تعرض التكلفةَ والإجماليَّ قبل → بعد** والقسمَ الآن، والاعتمادُ بوجود القسم");
    check(/طلب تصحيح المدفوعات وتكلفة الأقسام \(بموافقة المسؤول\)/.test(src("client/src/pages/AdminSettings.tsx"))
      && /switch-canRequestPaymentCorrection/.test(src("client/src/pages/AdminSettings.tsx")),
      "ح٦. **والمفتاحُ نفسُه باسمه الجديد** في نافذة المستخدم");
    check(/label: "طلباتي لتصحيح الدفعات والتكلفة"/.test(src("client/src/components/Sidebar.tsx")),
      "ح٧. **و«طلباتي» في الشريط باسمها الجديد**");
    check(/case_cost/.test(src("server/ai/capabilities/catalog.ts")) && /pendingCostRequest/.test(src("server/ai/capabilities/catalog.ts"))
      && /وطلب تعديل تكلفة القسم/.test(src("server/ai/page_guides.ts")),
      "ح٨. **والمساعدُ يعرف النوعَ الجديد** — وصفُ «طلباتي» والبطاقة ودليلُ الصفحة");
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
