// **كلفةُ القسم القديم بعد نقل دفعةٍ منه** (§4.kl — طلبُ المالك ٢٠٢٦-١٢-٣٠) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:old-case-cost`.
//
//   «حين انقل مبلغ من مكان لمكان يجب ان يتم تصفير القديم او سؤالي».

import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import crypto from "node:crypto";
import { pool, db } from "./db";
import { storage } from "./storage";
import { registerRoutes } from "./routes";

import { oldCaseCostOptions, oldCaseCostStamp, parseOldCaseCostInput } from "@shared/old_case_cost";
import { OLD_CASE_COST_DELEGATED_MESSAGE } from "./payments/old_case_cost";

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

const PORT = 6843;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-كلفة-القسم-القديم";
const B1 = 1, B2 = 2;
const ADMIN = 9931, RECV = 9932, RECV_NO = 9933, EDITOR = 9934, RECV_NV = 9935, DOC = 9936, EXPERT = 9937;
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
  const pay = async (pid: number, caseId: number, amount: number, tag: string) => (await q<{ id: number }>(
    `INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, notes) VALUES ($1,1,$2,$3,$4,'دفعة') RETURNING id`,
    [pid, amount, caseId, tag]))[0].id;
  /** كالشاشة: الجوابُ يُرسَل ببصمة السؤال الذي عُرض الآن — إلّا إن أُعطيت بصمةٌ بعينها. */
  const answering = async (send: (c: any) => Promise<any>, c: any) =>
    send(c?.action && c.seen === undefined ? { ...c, seen: oldCaseCostStamp((await send("ask")).body.question) } : c);
  const move = (id: number, oldCaseCost?: any, tag = "مساند طبية", s = S.admin) => answering((c) =>
    http("PATCH", `/api/payments/${id}`, s, { paymentTreatmentType: tag, reason: `نُقلت ${MARK}`, ...(c === undefined ? {} : { oldCaseCost: c }) }), oldCaseCost);
  const tagOf = async (id: number) => (await q<any>(`SELECT payment_treatment_type t FROM payments WHERE id=$1`, [id]))[0].t;
  const caseOf = async (pid: number, t: string) => (await q<any>(`SELECT id, cost FROM patient_cases WHERE patient_id=$1 AND case_type=$2`, [pid, t]))[0] ?? null;
  const ledgerSum = async (pid: number) => Number((await q<any>(`SELECT COALESCE(SUM(amount),0) s FROM cost_entries WHERE patient_id=$1`, [pid]))[0].s);
  const opts = (r: any) => (r.body?.question?.options ?? []).map((o: any) => [o.action, o.cost, o.remaining]);

  try {
    console.log("\n── أ. القاعدة ──");
    same("أ١. لا سؤالَ حين لم يزد المتبقّي (القسمُ مدفوعٌ فوق كلفته · أو كلفتُه نقصت مع النقل)",
      [oldCaseCostOptions({ costBefore: 0, paidBefore: 300, costNow: 0, paidNow: 0, blocked: false }),
       oldCaseCostOptions({ costBefore: 300, paidBefore: 300, costNow: 0, paidNow: 0, blocked: false })], [null, null]);
    same("أ٢. قراءةُ الجواب: غائبٌ ⟵ السلوكُ القديم، والمشوَّه ⟵ يُسأل",
      [parseOldCaseCostInput(undefined), parseOldCaseCostInput({ action: "clear" }), parseOldCaseCostInput({ action: "keep", cost: 5 }), parseOldCaseCostInput({ action: "keep", cost: 5, seen: "1:2:3:4" })],
      [undefined, "ask", "ask", { action: "keep", cost: 5, seen: "1:2:3:4" }]);

    console.log("\n── ب. واقعةُ المالك: ٣٠٠ ألف على العلاج الطبيعي وهي للمساند ──");
    const mk = async (label: string, cost: number, paid: number[], opt: { support?: number } = {}) => {
      const pid = await mkPatient(label, cost + (opt.support ?? 0));
      const physio = await mkCase(pid, cost);
      const sup = opt.support === undefined ? null : await mkCase(pid, opt.support, "medical_support");
      const ids: number[] = []; for (const a of paid) ids.push(await pay(pid, physio, a, "روبوت"));
      return { pid, physio, sup, ids };
    };
    const b = await mk("ب", 300000, [300000]);
    const ask = await move(b.ids[0], "ask");
    same("ب١. **يُسأل** — ٤٠٩ برمزه وأرقامِه وخيارَين (صفّر · اترك)",
      [ask.status, ask.body?.code, ask.body?.question?.moved, ask.body?.question?.remaining, opts(ask)],
      [409, "old_case_cost_question", 300000, 300000, [["clear", 0, 0], ["keep", 300000, 300000]]]);
    same("ب٢. **ولم يُحفظ شيء** — الوسمُ والكلفةُ والإجماليُّ والدفترُ، ولا قسمَ فُتح",
      [await tagOf(b.ids[0]), await caseCost(b.physio), await totalOf(b.pid), await ledger(b.pid), await caseOf(b.pid, "medical_support")],
      ["روبوت", 300000, 300000, [], null]);
    const stale = await move(b.ids[0], { action: "clear", cost: 5000 });
    same("ب٣. جوابٌ على رقمٍ تغيّر ⟵ يُسأل من جديد ولا يُطبَّق", [stale.status, stale.body?.code, await caseCost(b.physio)], [409, "old_case_cost_question", 300000]);
    const bx = await mk("ب كلفةٌ زادت", 300000, [300000]);
    const seen = oldCaseCostStamp((await move(bx.ids[0], "ask")).body.question);
    await q(`UPDATE patient_cases SET cost=500000 WHERE id=$1`, [bx.physio]);
    const grown = await move(bx.ids[0], { action: "clear", cost: 0, seen });
    same("ب٣ب. **وزادت كلفةُ القديم والنافذةُ مفتوحة** ⟵ «صفّر» لا تمحو ما لم يُرَ، ويُسأل بالرقم الجديد",
      [grown.status, grown.body?.question?.cost, await caseCost(bx.physio), await tagOf(bx.ids[0])], [409, 500000, 500000, "روبوت"]);
    const ok = await move(b.ids[0], { action: "clear", cost: 0 });
    const supB = await caseOf(b.pid, "medical_support");
    same("ب٤. **«صفّر»** — كلفةُ القديم صفر، والمساندُ بكلفتها ومدفوعِها، **والإجماليُّ باقٍ ٣٠٠ ألف** ومجموعُ حركة الدفتر صفر",
      [ok.status, await tagOf(b.ids[0]), await caseCost(b.physio), Number(supB?.cost), await totalOf(b.pid), await ledgerSum(b.pid)],
      [200, "مساند طبية", 0, 300000, 300000, 0]);
    const note = (await q<any>(`SELECT notes FROM audit_log WHERE entity_type='payment' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [b.ids[0]]))[0]?.notes ?? "";
    check(/كلفةُ قسم علاج طبيعي: 300,000 د\.ع ⟵ 0/.test(note) && (await caseAudits(b.physio)).length === 1, "ب٥. **والأثرُ مكتوب** على الدفعة وعلى القسم", note);

    console.log("\n── ج. بقيّة الأحوال ──");
    const c1 = await mk("ج مساند بكلفتها", 300000, [300000], { support: 300000 });
    const c1r = await move(c1.ids[0], { action: "clear", cost: 0 });
    same("ج١. **المساندُ لها كلفتُها أصلاً** (كلفةٌ مسجّلة مرّتين) ⟵ الإجماليُّ ينقص بالقديم", [c1r.status, await caseCost(c1.physio), await caseCost(c1.sup!), await totalOf(c1.pid)], [200, 0, 300000, 300000]);
    const c2 = await mk("ج دين سابق", 500000, [300000, 100000]);
    const c2q = await move(c2.ids[0], "ask");
    same("ج٢. **دينٌ سابق ودفعةٌ باقية** ⟵ ثلاثةُ خيارات: المتبقّي كما كان (أوّلاً) · بقدر الباقي مدفوعاً · اترك",
      opts(c2q), [["lower", 200000, 100000], ["clear", 100000, 0], ["keep", 500000, 400000]]);
    const c2r = await move(c2.ids[0], { action: "lower", cost: 200000 });
    same("ج٣. «أنقصها» تُبقي الدينَ السابق وحده", [c2r.status, await caseCost(c2.physio), await totalOf(c2.pid)], [200, 200000, 500000]);
    const c4 = await mk("ج اترك", 300000, [300000]);
    const c4r = await move(c4.ids[0], { action: "keep", cost: 300000 });
    const c4n = (await q<any>(`SELECT notes FROM audit_log WHERE entity_type='payment' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [c4.ids[0]]))[0]?.notes ?? "";
    same("ج٤. **«اتركها»** لا تمسّ الكلفة، والاختيارُ مكتوب", [c4r.status, await caseCost(c4.physio), await totalOf(c4.pid), /أُبقيت كلفةُ قسم/.test(c4n)], [200, 300000, 300000, true]);
    const c5 = await mk("ج بلا الحقل", 300000, [300000]);
    const c5r = await move(c5.ids[0]);
    same("ج٥. بلا الحقل (صفحةٌ قديمة مفتوحة) ⟵ كما كان", [c5r.status, await caseCost(c5.physio)], [200, 300000]);
    const c6 = await mk("ج داخل القسم", 300000, [300000]);
    const c6r = await move(c6.ids[0], "ask", "تمارين تأهيلية");
    const c6n = await http("PATCH", `/api/payments/${c6.ids[0]}`, S.admin, { amount: 100000, reason: MARK, oldCaseCost: "ask" });
    same("ج٦. **لا سؤالَ بلا نقل**: نوعٌ آخر داخل القسم نفسِه · تصحيحُ المبلغ وحده", [c6r.status, c6n.status, await caseCost(c6.physio)], [200, 200, 300000]);

    console.log("\n── د. القسمُ المُباع ──");
    const d = await deviceOperation("د مباع", true);
    const dp = await pay(d.pid, d.caseId, 500000, "أطراف صناعية");
    const dq = await move(dp, "ask", "روبوت");
    same("د١. **القسمُ المُباع** ⟵ «اترك» وحدها بسببها («تصحيح سعر البيع»)",
      [dq.status, opts(dq).map((o: any) => o[0]), /تصحيح سعر البيع/.test(dq.body?.question?.blocked ?? "")], [409, ["keep"], true]);
    const dforce = await move(dp, { action: "clear", cost: 0 }, "روبوت");
    const dk = await move(dp, { action: "keep", cost: 2000000 }, "روبوت");
    same("د٢. ولا يُصفَّر ولو أُرسل، والنقلُ يمضي بـ«اترك»", [dforce.status, dk.status, await caseCost(d.caseId)], [409, 200, 2000000]);

    console.log("\n── هـ. الطلبُ واعتمادُه ──");
    const e = await mk("هـ", 300000, [300000]);
    const er = await move(e.ids[0], "ask", "مساند طبية", S.recv);
    same("هـ١. **الطالبُ لا يُسأل** — طلبُه معلَّق", [er.status, er.body?.status], [202, "pending"]);
    const rid = (await q<any>(`SELECT id FROM financial_correction_requests WHERE target_id=$1 AND status='pending'`, [e.ids[0]]))[0].id;
    const decide = (id: number, s: any, oldCaseCost?: any) => answering((c) =>
      http("POST", `/api/admin/payment-corrections/${id}/approve`, s, { decisionNote: null, oldCaseCost: c }), oldCaseCost);
    const ea = await decide(rid, S.admin, "ask");
    const still = (await q<any>(`SELECT status FROM financial_correction_requests WHERE id=$1`, [rid]))[0].status;
    same("هـ٢. **المعتمِدُ يُسأل** والطلبُ باقٍ معلَّقاً", [ea.status, ea.body?.code, still, await tagOf(e.ids[0])], [409, "old_case_cost_question", "pending", "روبوت"]);
    const eb = await decide(rid, S.admin, { action: "clear", cost: 0 });
    same("هـ٣. والجوابُ يعتمد ويصفّر", [eb.status, await caseCost(e.physio), await totalOf(e.pid)], [200, 0, 300000]);

    const f = await mk("و تفويض", 300000, [300000]);
    await move(f.ids[0], "ask", "مساند طبية", S.recv);
    const fid = (await q<any>(`SELECT id FROM financial_correction_requests WHERE target_id=$1 AND status='pending'`, [f.ids[0]]))[0].id;
    await q(`INSERT INTO approval_escalations (kind, request_id, branch_id, requested_at) VALUES ('fcr',$1,1,now())`, [fid]);
    await q(`UPDATE system_users SET role='branch_manager' WHERE id=$1`, [RECV_NO]);
    const mgr = { ...S.recvNo, role: "branch_manager", displayName: "مديرُ الفرع" };
    const fa = await decide(fid, mgr, "ask");
    same("و١. **مديرُ الفرع بالتفويض** ⟵ «اترك» وحدها، وكلفةُ القسم تبقى للمسؤول",
      [fa.status, opts(fa).map((o: any) => o[0]), fa.body?.question?.blocked === OLD_CASE_COST_DELEGATED_MESSAGE], [409, ["keep"], true]);
    const fb = await decide(fid, mgr, { action: "keep", cost: 300000 });
    same("و٢. ويمضي بها", [fb.status, await tagOf(f.ids[0]), await caseCost(f.physio)], [200, "مساند طبية", 300000]);
    await q(`DELETE FROM approval_escalations WHERE request_id=$1 AND kind='fcr'`, [fid]);

    console.log("\n── ز. عقدُ الواجهة ──");
    for (const p of ["PatientDetails", "PaymentCorrections", "ApprovalEscalations"]) {
      const t = src(`client/src/pages/${p}.tsx`);
      check(/oldCaseCost \?\? "ask"/.test(t) && /oldCost\.caught\(/.test(t) && /\{oldCost\.dialog\}/.test(t) && /errorFromBody\(/.test(t), `ز. ${p}: يسأل ويعرض النافذةَ ويعيد الإرسال بالجواب`);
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
