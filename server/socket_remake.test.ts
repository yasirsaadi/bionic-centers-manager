// **«إعادة قالب»** (قرارُ المالك ٢٠٢٦-١٢-١٠، ترحيل ٢٤٤، §4.jq) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:socket-remake`.
//
//   • **أ**: الحرّاس — الخبيرُ لا يطلب، والسببُ إلزاميّ، والمسلَّمُ والصيانةُ والمسندُ خارجها، وطلبٌ معلَّقٌ واحد للأمر.
//   • **ب**: الطلب — صفٌّ معلَّق وزيارةُ حضور وسطرٌ في الخطّ الزمني، وتنبيهُ المسؤول وحده — **لا شيءَ يصل الخبير قبل الاعتماد**.
//   • **ج**: الاعتمادُ للمسؤول وحده — الأمرُ نفسُه يرجع إلى القالب نشطاً عند الخبير المختار، وصفُّ إعادة عمل، وتنبيهُ الخبير بنصّ المالك،
//     والسابقُ يُبلَّغ، والطالبُ يُبلَّغ — **ولا دينارَ يتحرّك**.
//   • **د**: الرفض — الأمرُ كما هو والطالبُ يُبلَّغ · **هـ**: الشارةُ والقائمة · **و**: الحذفُ النهائيّ للمريض · **ز**: المنطقُ الخالص.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { isSocketRemakeEligible, socketRemakeStage, cleanSocketRemakeReason } from "@shared/socket_remake";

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

const PORT = 6893;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-إعادة-القالب";
const ADMIN = 9971, RECV = 9972, EXPERT = 9973, EXPERT2 = 9974, MGR = 9975;
const USERS = [ADMIN, RECV, EXPERT, EXPERT2, MGR];

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: 1, accessibleBranches: [1, 2], displayName: "د. ياسر", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "ريام", permissions: { canAddPatients: true, canViewPatients: true } },
  expert: { userId: EXPERT, role: "prosthetics_expert", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "عناد", permissions: {} },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "المدير", permissions: { canViewPatients: true } },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return (await pool.query(text, params)).rows as T[];
}
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64"),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

async function mkOrder(label: string, o: { serviceType?: string; purpose?: string; stage?: string; status?: string } = {}) {
  const st = o.serviceType ?? "prosthetic";
  const [p] = await q(`INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id,
       is_amputee, is_medical_support, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','172','78','بتر',1,$3,$4,1500000,'new') RETURNING id`,
    [`${MARK} ${label}`, MARK, st === "prosthetic", st !== "prosthetic"]);
  const [c] = await q(`INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
     VALUES ($1,1,$2,1500000,'manual','active') RETURNING id`, [p.id, st]);
  const [e] = await q(`INSERT INTO patient_device_episodes (patient_id, case_id, branch_id, sequence_number, status, agreed_cost, created_by)
     VALUES ($1,$2,1,1,'in_manufacturing',1500000,$3) RETURNING id`, [p.id, c.id, ADMIN]);
  await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id) VALUES ($1,1,500000,$2)`, [p.id, c.id]);
  const done = o.status === "completed";
  const [w] = await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, purpose, status,
       current_stage, device_episode_id, assigned_by, completed_at)
     VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.id, EXPERT, st, o.purpose ?? "initial_build", o.status ?? "active", o.stage ?? "manufacturing", e.id, ADMIN, done ? new Date() : null]);
  return { patientId: Number(p.id), caseId: Number(c.id), episodeId: Number(e.id), orderId: Number(w.id) };
}
const orderRow = async (id: number) => (await q(`SELECT status, current_stage, expert_user_id, completed_at IS NOT NULL AS done
    FROM prosthetic_work_orders WHERE id=$1`, [id]))[0];
const historyOf = async (oid: number) =>
  (await q(`SELECT action_type FROM prosthetic_work_history WHERE work_order_id=$1 ORDER BY id`, [oid])).map((h) => h.action_type);
const visitsOf = async (pid: number) =>
  (await q(`SELECT details, notes FROM visits WHERE patient_id=$1 AND deleted_at IS NULL ORDER BY id`, [pid]));
async function money(x: { patientId: number; caseId: number; episodeId: number }) {
  return {
    total: (await q(`SELECT total_cost FROM patients WHERE id=$1`, [x.patientId]))[0].total_cost,
    caseCost: (await q(`SELECT cost FROM patient_cases WHERE id=$1`, [x.caseId]))[0].cost,
    ep: (await q(`SELECT status, agreed_cost FROM patient_device_episodes WHERE id=$1`, [x.episodeId]))[0],
    pays: (await q(`SELECT COALESCE(SUM(amount),0)::text AS s, COUNT(*)::int AS n FROM payments WHERE patient_id=$1`, [x.patientId]))[0],
    journal: (await q(`SELECT COUNT(*)::int AS n FROM journal_entries`))[0].n,
  };
}
/** تنبيهاتُ الصندوق الصادر لهذا الاختبار: [النوع، المستهدَفون]. */
const outbox = async () => (await q(`SELECT event_type, target_user_ids, text FROM staff_notification_outbox WHERE text LIKE $1 ORDER BY id`, [`%${MARK}%`]));

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  const wo = `SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids})`;
  await q(`DELETE FROM staff_notification_outbox WHERE text LIKE $1`, [`%${MARK}%`]).catch(() => undefined);
  await q(`DELETE FROM staff_inbox WHERE text LIKE $1`, [`%${MARK}%`]).catch(() => undefined);
  await q(`DELETE FROM socket_remake_requests WHERE work_order_id IN (${wo})`);
  await q(`DELETE FROM patient_events WHERE patient_id IN (${ids})`).catch(() => undefined);
  await q(`DELETE FROM prosthetic_stage_events WHERE work_order_id IN (${wo})`).catch(() => undefined);
  await q(`DELETE FROM prosthetic_work_history WHERE work_order_id IN (${wo})`);
  await q(`DELETE FROM prosthetic_rework_events WHERE work_order_id IN (${wo})`);
  await q(`DELETE FROM prosthetic_work_orders WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM visits WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_device_episodes WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء') ON CONFLICT DO NOTHING`);
  for (const [id, role, name, own] of [
    [ADMIN, "admin", "د. ياسر", [1, 2]], [RECV, "reception", "ريام", [1]], [EXPERT, "prosthetics_expert", "عناد", [1]],
    [EXPERT2, "prosthetics_expert", "زياد", [1]], [MGR, "branch_manager", "المدير", [1]],
  ] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active)
             VALUES ($1,$2,'x',$4,$3,$5,$6::jsonb,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, display_name=EXCLUDED.display_name, is_active=true,
               branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids`,
      [id, `sr_u${id}`, role, name, own[0], JSON.stringify(own)]);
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

  const ask = (id: number, body: any, s: any = S.recv) => http("POST", `/api/manufacturing/orders/${id}/socket-remake`, s, body);
  const approve = (id: number, s: any = S.admin, note?: string) => http("POST", `/api/socket-remakes/${id}/approve`, s, { note });
  const reject = (id: number, s: any = S.admin, note?: string) => http("POST", `/api/socket-remakes/${id}/reject`, s, { note });
  const REASON = "القالب ضيّق ويؤلم المريض";

  try {
    const A = await mkOrder("أ");
    console.log("\n── أ. الحرّاس ──");
    const before = [await orderRow(A.orderId), await historyOf(A.orderId), await visitsOf(A.patientId)];
    same("أ١. **الخبيرُ لا يطلب** — ٤٠٣", (await ask(A.orderId, { reason: REASON }, S.expert)).status, 403);
    same("أ٢. **السببُ إلزاميّ** — بلا سبب / فراغ / حرفان ⟵ ٤٠٠",
      [(await ask(A.orderId, {})).status, (await ask(A.orderId, { reason: "   " })).status, (await ask(A.orderId, { reason: "اب" })).status], [400, 400, 400]);
    same("أ٣. **خبيرٌ ليس خبيراً** ⟵ ٤٠٠", (await ask(A.orderId, { reason: REASON, expertUserId: RECV })).status, 400);
    same("أ٤. **وصفرُ كتابة** من كلّ ما رُدّ", [await orderRow(A.orderId), await historyOf(A.orderId), await visitsOf(A.patientId)], before);
    same("أ٤ب. ولا صفَّ طلب", (await q(`SELECT COUNT(*)::int n FROM socket_remake_requests WHERE work_order_id=$1`, [A.orderId]))[0].n, 0);
    const DONE = await mkOrder("مسلَّم", { status: "completed", stage: "delivered" });
    const M = await mkOrder("صيانة", { purpose: "maintenance", stage: "new_assignment" });
    const SUP = await mkOrder("مسند", { serviceType: "medical_support" });
    same("أ٥. **المسلَّمُ والصيانةُ والمسندُ خارجها** — ٤٠٩ (المسلَّمُ طريقه «صيانة»)",
      [(await ask(DONE.orderId, { reason: REASON })).status, (await ask(M.orderId, { reason: REASON })).status,
       (await ask(SUP.orderId, { reason: REASON })).status], [409, 409, 409]);

    console.log("\n── ب. الطلب ──");
    const m0 = await money(A);
    const r1 = await ask(A.orderId, { reason: REASON, expertUserId: EXPERT2 });
    same("ب١. الاستعلاماتُ يطلب بخبيرٍ آخر ⟵ ٢٠٠ ومعلَّق", [r1.status, r1.body?.status, r1.body?.expertUserId, r1.body?.changedExpert, r1.body?.reason],
      [200, "pending", EXPERT2, true, REASON]);
    same("ب٢. **الأمرُ لم يتغيّر قبل الاعتماد** — المرحلةُ والخبيرُ والحالة", await orderRow(A.orderId),
      { status: "active", current_stage: "manufacturing", expert_user_id: EXPERT, done: false });
    same("ب٣. **طلبٌ معلَّقٌ واحد للأمر** — الثاني ٤٠٩", (await ask(A.orderId, { reason: "سبب آخر" })).status, 409);
    const v = await visitsOf(A.patientId);
    check(v.length === 1 && String(v[0].details).includes("إعادة قالب") && v[0].notes === REASON,
      "ب٤. **زيارةُ حضور** «طلب إعادة قالب» بسببها", JSON.stringify(v));
    same("ب٥. سطرٌ في الخطّ الزمني", await historyOf(A.orderId), ["socket_remake_request"]);
    const ob1 = await outbox();
    same("ب٦. **التنبيهُ للمسؤول وحده — لا شيءَ يصل الخبير قبل الاعتماد**", ob1.map((r) => r.event_type), ["socket_remake_pending"]);
    same("ب٧. ولا دينارَ يتحرّك بالطلب", await money(A), m0);
    same("ب٨. المديرُ يطلب أيضاً، ولغيره «طلبات إعادة القالب» طلباتُه هو",
      (await http("GET", "/api/socket-remakes", S.recv)).body?.map((r: any) => r.workOrderId), [A.orderId]);

    console.log("\n── هـ. الشارة ──");
    same("هـ١. **الشارةُ للمسؤول** = ١ — ولغيره ٤٠٣", [(await http("GET", "/api/socket-remakes/pending-count", S.admin)).body?.count,
      (await http("GET", "/api/socket-remakes/pending-count", S.recv)).status], [1, 403]);
    const badges = (await http("GET", "/api/sidebar/badges", S.admin)).body;
    same("هـ٢. ورقمُ الشريط الجامع يحمله", badges?.socketRemakes, 1);
    same("هـ٣. ونافذةُ المريض تراه معلَّقاً", (await http("GET", `/api/socket-remakes/patient/${A.patientId}/pending`, S.recv)).body?.map((r: any) => r.workOrderId), [A.orderId]);

    console.log("\n── ج. الاعتماد ──");
    const reqId = r1.body.id;
    same("ج١. **الاعتمادُ للمسؤول وحده** — الاستعلاماتُ والمديرُ والخبيرُ ٤٠٣",
      [(await approve(reqId, S.recv)).status, (await approve(reqId, S.mgr)).status, (await approve(reqId, S.expert)).status], [403, 403, 403]);
    const ap = await approve(reqId);
    same("ج٢. المسؤولُ يعتمد ⟵ ٢٠٠ «approved»", [ap.status, ap.body?.status, ap.body?.decidedByName], [200, "approved", "د. ياسر"]);
    same("ج٣. **الأمرُ نفسُه يرجع إلى القالب نشطاً عند الخبير المختار**", await orderRow(A.orderId),
      { status: "active", current_stage: "mold", expert_user_id: EXPERT2, done: false });
    same("ج٤. **صفُّ إعادة عمل** بسبب «remake»",
      (await q(`SELECT reason_code FROM prosthetic_rework_events WHERE work_order_id=$1`, [A.orderId])).map((r) => r.reason_code), ["remake"]);
    const h = await historyOf(A.orderId);
    check(h.includes("socket_remake") && h.includes("reassigned"), "ج٥. الخطُّ الزمني: «إعادة قالب» و«إعادة إسناد»", JSON.stringify(h));
    const ob2 = (await outbox()).slice(ob1.length);
    same("ج٦. **التنبيهات بعد الاعتماد**: الخبيرُ المختار، والسابقُ «سُحب منك»، والطالب",
      ob2.map((r) => [r.event_type, r.target_user_ids]),
      [["order_assigned", [EXPERT2]], ["order_reassigned", [EXPERT]], ["socket_remake_decided", [RECV]]]);
    const t = ob2[0]?.text ?? "";
    check(t.includes("د. ياسر اعتمد إعادة قالب") && t.includes(REASON) && t.includes(`${MARK} أ`),
      "ج٧. **نصُّ المالك**: «د. ياسر اعتمد إعادة قالب» واسمُ المريض والسبب", t);
    same("ج٨. **ولا دينارَ يتحرّك** — الإجماليُّ وكلفةُ القسم والجهازُ والدفعاتُ والقيود", await money(A), m0);
    same("ج٩. لا اعتمادَ ثانٍ — ٤٠٩", (await approve(reqId)).status, 409);
    same("ج١٠. والشارةُ صفر", (await http("GET", "/api/socket-remakes/pending-count", S.admin)).body?.count, 0);

    console.log("\n── ج+. نفسُ الخبير، ومرحلةٌ قبل القالب ──");
    const B = await mkOrder("ب", { stage: "measurements" });
    const rb = await ask(B.orderId, { reason: REASON }, S.mgr);
    same("ج١١. المديرُ يطلب بلا اختيار خبير ⟵ الخبيرُ الحاليّ", [rb.status, rb.body?.expertUserId, rb.body?.changedExpert], [200, EXPERT, false]);
    const obB0 = (await outbox()).length;
    await approve(rb.body.id);
    same("ج١٢. **مرحلةٌ قبل القالب تبقى كما هي**، والخبيرُ نفسُه", await orderRow(B.orderId),
      { status: "active", current_stage: "measurements", expert_user_id: EXPERT, done: false });
    same("ج١٣. ولا «سُحب منك» حين لم يتبدّل الخبير", (await outbox()).slice(obB0).map((r) => r.event_type), ["order_assigned", "socket_remake_decided"]);

    console.log("\n── د. الرفض ──");
    const C = await mkOrder("ج", { stage: "ready_for_fitting" });
    const rc = await ask(C.orderId, { reason: REASON, expertUserId: EXPERT2 });
    const obC0 = (await outbox()).length;
    same("د١. **الرفضُ للمسؤول وحده**", (await reject(rc.body.id, S.recv)).status, 403);
    const rj = await reject(rc.body.id, S.admin, "القالب صالح");
    same("د٢. يرفض ⟵ «rejected» بملاحظته", [rj.status, rj.body?.status, rj.body?.decisionNote], [200, "rejected", "القالب صالح"]);
    same("د٣. **الأمرُ كما هو**", await orderRow(C.orderId), { status: "active", current_stage: "ready_for_fitting", expert_user_id: EXPERT, done: false });
    same("د٤. **والخبيرُ لا يعلم شيئاً** — الطالبُ وحده", (await outbox()).slice(obC0).map((r) => [r.event_type, r.target_user_ids]), [["socket_remake_decided", [RECV]]]);
    same("د٥. والمرفوضُ لا يُعتمد بعده — ٤٠٩", (await approve(rc.body.id)).status, 409);
    same("د٦. ويُطلب ثانيةً بعد الرفض", (await ask(C.orderId, { reason: REASON })).status, 200);

    console.log("\n── د+. تسليمٌ بين الطلب والاعتماد ──");
    const D = await mkOrder("د");
    const rd = await ask(D.orderId, { reason: REASON });
    await q(`UPDATE prosthetic_work_orders SET status='completed', current_stage='delivered', completed_at=NOW() WHERE id=$1`, [D.orderId]);
    same("د٧. **سُلِّم قبل الاعتماد** ⟵ ٤٠٩ والطلبُ يبقى معلَّقاً", [(await approve(rd.body.id)).status,
      (await q(`SELECT status FROM socket_remake_requests WHERE id=$1`, [rd.body.id]))[0].status], [409, "pending"]);

    console.log("\n── د++. طلبٌ قديم خلف أكثر من ألف أحدث منه (مراجعةُ Codex على #936) ──");
    const E = await mkOrder("هـ");
    const re = await ask(E.orderId, { reason: REASON });
    await q(`UPDATE socket_remake_requests SET requested_at = NOW() - INTERVAL '30 days' WHERE id=$1`, [re.body.id]);
    await q(`INSERT INTO socket_remake_requests (work_order_id, reason, expert_user_id, status, requested_at)
             SELECT $1, 'ملء', $2, 'rejected', NOW() FROM generate_series(1, 1005)`, [C.orderId, EXPERT]);
    const rjOld = await reject(re.body.id, S.admin, "قديم");
    same("د٨. **رفضُ الطلب القديم يعيده بجسمه** لا ٥٠٠", [rjOld.status, rjOld.body?.id, rjOld.body?.status], [200, re.body.id, "rejected"]);
    const re2 = await ask(E.orderId, { reason: REASON });
    await q(`UPDATE socket_remake_requests SET requested_at = NOW() - INTERVAL '30 days' WHERE id=$1`, [re2.body.id]);
    const apOld = await approve(re2.body.id);
    same("د٩. **واعتمادُه كذلك**", [apOld.status, apOld.body?.id, apOld.body?.status], [200, re2.body.id, "approved"]);

    console.log("\n── و. الحذفُ النهائيّ ──");
    await storage.deletePatient(D.patientId);
    same("و١. **حذفُ مريضٍ عليه طلبٌ** يمرّ ويمحو الطلب", [
      (await q(`SELECT COUNT(*)::int n FROM patients WHERE id=$1`, [D.patientId]))[0].n,
      (await q(`SELECT COUNT(*)::int n FROM socket_remake_requests WHERE id=$1`, [rd.body.id]))[0].n], [0, 0]);

    console.log("\n── ز. المنطقُ الخالص ──");
    const base = { serviceType: "prosthetic", purpose: "initial_build", status: "active", adminVoidReversalId: null };
    same("ز١. الأهليّة", [isSocketRemakeEligible(base as any), isSocketRemakeEligible({ ...base, status: "completed" } as any),
      isSocketRemakeEligible({ ...base, status: "cancelled" } as any), isSocketRemakeEligible({ ...base, purpose: "maintenance" } as any),
      isSocketRemakeEligible({ ...base, serviceType: "medical_support" } as any), isSocketRemakeEligible({ ...base, adminVoidReversalId: 5 } as any)],
      [true, false, false, false, false, false]);
    same("ز٢. المرحلة", ["order_received", "measurements", "mold", "manufacturing", "ready_for_fitting"].map((s) => socketRemakeStage("prosthetic", "initial_build", s)),
      ["order_received", "measurements", "mold", "mold", "mold"]);
    same("ز٣. السبب", [cleanSocketRemakeReason("  ضيّق   جداً "), cleanSocketRemakeReason("اب"), cleanSocketRemakeReason(5)], ["ضيّق جداً", null, null]);
  } finally {
    await cleanup();
    await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [USERS]);
    await q(`DELETE FROM staff_notification_outbox WHERE target_user_ids && $1::int[]`, [USERS]).catch(() => undefined);
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل فحوص إعادة القالب نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
