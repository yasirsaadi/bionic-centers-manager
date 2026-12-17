// **سقفُ المتأخّرين لخبراء الأطراف والمساند** (قراراتُ المالك ٢٠٢٦-١٢-١٦/١٧، ترحيل ٢٤٦، §4.jt) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:late-cap`.
//
//   • **أ**: العدّاد — ما فات موعدُه بعذرٍ أو بدونه في كلّ الفروع، لا المسلَّمُ ولا الملغى ولا ما لم يحن ولا بلا موعد ولا مريضُ السلّة.
//   • **ب**: الإسنادُ فوق الحدّ — محفوظٌ ومحجوز: لا يراه الخبير ولا يصله تنبيه، والمسؤولُ يُنبَّه، والمسؤولُ نفسُه لا يُحجَز، و٥ حرّة.
//   • **ج**: الاعتماد — يصل الأمرُ خبيرَه وتنبيهُه، والطالبُ يُبلَّغ.
//   • **د**: الرفض — بديلٌ يختاره المالك إلزاميّاً، والأمرُ ينتقل إليه.
//   • **هـ**: الإخراجُ من العدّاد — طلبُ الخبير بسببٍ تفصيليّ، والاعتمادُ ينقص العدّاد، والحالةُ باقيةٌ بموعدها.
//   • **و**: نافذةُ مدير الفرع الأسبوعية — بعد أسبوع، وكلُّ الحالات، وتعود كلَّ أسبوعٍ حتى التسليم.
//   • **ز**: الشارة · **ح**: الحذفُ النهائيّ للمريض · **ط**: المنطقُ الخالص.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { softDeletePatient } from "./patients/trash_store";
import { buildExpertDueDigests } from "./staff_telegram/digests";
import { stagesForOrder } from "@shared/manufacturing";
import {
  overLateCap, cleanExclusionReason, exclusionAckDue, expertCapLabel, decodeLateCapHeld, encodeLateCapHeld, LATE_CAP_HELD_HEADER,
} from "@shared/late_cap";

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

const PORT = 6894;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-سقف-المتأخرين";
const ADMIN = 9981, RECV = 9982, EXPERT = 9983, EXPERT2 = 9984, MGR = 9985, MGR2 = 9986, MGREXP = 9987;
const FIRST = stagesForOrder("prosthetic", "initial_build")[0];

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: 1, accessibleBranches: [1, 2], displayName: "د. ياسر", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "ريام", permissions: { canAddPatients: true, canViewPatients: true } },
  expert: { userId: EXPERT, role: "prosthetics_expert", isAdmin: false, branchId: 1, accessibleBranches: [1, 2], displayName: "عناد", permissions: {} },
  expert2: { userId: EXPERT2, role: "prosthetics_expert", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "زياد", permissions: {} },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: 1, accessibleBranches: [1], displayName: "مدير بغداد", permissions: { canViewPatients: true } },
  mgr2: { userId: MGR2, role: "branch_manager", isAdmin: false, branchId: 2, accessibleBranches: [2], displayName: "مدير كربلاء", permissions: { canViewPatients: true } },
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
  return { status: res.status, body: json, held: res.headers.get(LATE_CAP_HELD_HEADER) };
}

//  أيّامُ بغداد — العدّادُ يقارن بيوم بغداد، وبعد منتصف ليلها يسبق تاريخُ UTC بيوم.
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });

async function mkOrder(label: string, o: {
  expert?: number; branch?: number; due?: string | null; status?: string; excuse?: string | null; stage?: string;
} = {}) {
  const br = o.branch ?? 1;
  const [p] = await q(`INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id,
       is_amputee, is_medical_support, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','172','78','بتر',$3,true,false,1500000,'new') RETURNING id`, [`${MARK} ${label}`, MARK, br]);
  const [c] = await q(`INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
     VALUES ($1,$2,'prosthetic',1500000,'manual','active') RETURNING id`, [p.id, br]);
  const [e] = await q(`INSERT INTO patient_device_episodes (patient_id, case_id, branch_id, sequence_number, status, agreed_cost, created_by)
     VALUES ($1,$2,$3,1,'in_manufacturing',1500000,$4) RETURNING id`, [p.id, c.id, br, ADMIN]);
  const done = o.status === "completed";
  const [w] = await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, purpose, status,
       current_stage, device_episode_id, assigned_by, completed_at, expected_delivery_date, hold_reason_code)
     VALUES ($1,$2,$3,'prosthetic','initial_build',$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [p.id, br, o.expert ?? EXPERT, o.status ?? "active", o.stage ?? (o.due ? "manufacturing" : FIRST), e.id, ADMIN,
     done ? new Date() : null, o.due ?? null, o.excuse ?? null]);
  return { patientId: Number(p.id), orderId: Number(w.id) };
}
const expertOf = async (id: number) => Number((await q(`SELECT expert_user_id FROM prosthetic_work_orders WHERE id=$1`, [id]))[0].expert_user_id);
const historyOf = async (oid: number) =>
  (await q(`SELECT action_type FROM prosthetic_work_history WHERE work_order_id=$1 ORDER BY id`, [oid])).map((h) => h.action_type);
const outbox = async () => (await q(`SELECT event_type, target_user_ids FROM staff_notification_outbox WHERE text LIKE $1 ORDER BY id`, [`%${MARK}%`]));
const clearOutbox = () => q(`DELETE FROM staff_notification_outbox WHERE text LIKE $1`, [`%${MARK}%`]);

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  const wo = `SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids})`;
  await q(`DELETE FROM staff_notification_outbox WHERE text LIKE $1`, [`%${MARK}%`]).catch(() => undefined);
  await q(`DELETE FROM staff_inbox WHERE text LIKE $1`, [`%${MARK}%`]).catch(() => undefined);
  await q(`DELETE FROM expert_late_exclusion_acks WHERE request_id IN (SELECT id FROM expert_late_cap_requests WHERE work_order_id IN (${wo}))`);
  await q(`DELETE FROM expert_late_cap_requests WHERE work_order_id IN (${wo})`);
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
  for (const [id, role, name, own, asExpert] of [
    [ADMIN, "admin", "د. ياسر", [1, 2], false], [RECV, "reception", "ريام", [1], false],
    [EXPERT, "prosthetics_expert", "عناد", [1, 2], false], [EXPERT2, "prosthetics_expert", "زياد", [1], false],
    [MGR, "branch_manager", "مدير بغداد", [1], false], [MGR2, "branch_manager", "مدير كربلاء", [2], false],
    [MGREXP, "branch_manager", "مدير خبير", [1], true],
  ] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_work_as_expert)
             VALUES ($1,$2,'x',$4,$3,$5,$6::jsonb,true,$7)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, display_name=EXCLUDED.display_name, is_active=true,
               branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, can_work_as_expert=EXCLUDED.can_work_as_expert`,
      [id, `lc_u${id}`, role, name, own[0], JSON.stringify(own), asExpert]);
  }
  //  التنبيهاتُ تُكتب لمن أشعلها — أشعلها لكلّ حسابات الاختبار.
  for (const [u, evs] of [[ADMIN, ["late_cap_pending"]], [RECV, ["late_cap_decided"]], [EXPERT, ["order_assigned", "order_reassigned", "late_cap_decided"]],
    [EXPERT2, ["order_assigned", "order_reassigned"]], [MGREXP, ["order_assigned", "order_reassigned"]]] as [number, string[]][]) {
    for (const ev of evs) {
      await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [u, ev]);
    }
  }
  await cleanup();
  await q(`DELETE FROM prosthetic_work_orders WHERE expert_user_id IN ($1,$2,$3) AND patient_id NOT IN (SELECT id FROM patients WHERE referral_source=$4)`,
    [EXPERT, EXPERT2, MGREXP, MARK]).catch(() => undefined);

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

  const experts = async () => ((await http("GET", "/api/manufacturing/experts?branchId=1", S.recv)).body as any[])
    .filter((e) => [EXPERT, EXPERT2, MGREXP].includes(Number(e.id)))
    .map((e) => [Number(e.id), e.lateCount, e.overCap]).sort((a, b) => a[0] - b[0]);
  const reassign = (id: number, to: number, s: any = S.recv) =>
    http("PATCH", `/api/manufacturing/orders/${id}/reassign`, s, { newExpertUserId: to, reason: "تحويل للاختبار" });
  const myOrders = async (s: any = S.expert) => ((await http("GET", "/api/manufacturing/my-orders", s)).body as any[]).map((o) => Number(o.id));
  const pendingOf = async (oid: number, kind = "assign") =>
    (await q(`SELECT id, status, late_count FROM expert_late_cap_requests WHERE work_order_id=$1 AND kind=$2 ORDER BY id DESC`, [oid, kind]));

  try {
    // ══ أ. العدّاد ══════════════════════════════════════════════════════════════════
    console.log("\n── أ. العدّاد ──");
    const late: number[] = [];
    for (let i = 0; i < 4; i++) late.push((await mkOrder(`متأخر ${i}`, { due: daysAgo(3 + i) })).orderId);
    late.push((await mkOrder("متأخر بعذر", { due: daysAgo(10), excuse: "waiting_patient" })).orderId);
    late.push((await mkOrder("متأخر كربلاء", { due: daysAgo(2), branch: 2 })).orderId);
    await mkOrder("مسلَّم فات", { due: daysAgo(20), status: "completed", stage: "delivered" });
    await mkOrder("ملغى فات", { due: daysAgo(20), status: "cancelled" });
    await mkOrder("لم يحن", { due: daysAgo(-5) });
    await mkOrder("موعده اليوم", { due: daysAgo(0) });
    await mkOrder("بلا موعد (قبل القالب)", { due: null });
    const trash = await mkOrder("في السلّة", { due: daysAgo(4) });
    await softDeletePatient({ patientId: trash.patientId, reason: "ملفٌّ للاختبار", actor: { userId: ADMIN, role: "admin", isAdmin: true, permissions: {}, scope: null } as any });
    same("أ١. **ستّةٌ في الفرعين بعذرٍ وبدونه** — لا المسلَّم ولا الملغى ولا ما لم يحن ولا موعدُ اليوم ولا بلا موعد ولا مريضُ السلّة",
      await experts(), [[EXPERT, 6, true], [EXPERT2, 0, false], [MGREXP, 0, false]]);
    same("أ٢. **عدّادُ الخبير نفسِه** — ستّة، منها بعذرٍ واحد، والحدُّ ٥",
      (await http("GET", "/api/late-cap/me", S.expert)).body, { lateCount: 6, excused: 1, limit: 5, overCap: true });
    same("أ٣. عدّادُ «/me» للخبير وحده", (await http("GET", "/api/late-cap/me", S.recv)).status, 403);

    // ══ ب. الإسنادُ فوق الحدّ ═════════════════════════════════════════════════════════
    console.log("\n── ب. الإسنادُ فوق الحدّ ──");
    const A = await mkOrder("جديد يُحوَّل", { expert: EXPERT2 });
    await clearOutbox();
    const r1 = await reassign(A.orderId, EXPERT);
    same("ب١. **الاستقبالُ يحوّل إلى خبيرٍ فوق الحدّ ⟵ ٢٠٠ والأمرُ محفوظٌ عنده**", [r1.status, await expertOf(A.orderId)], [200, EXPERT]);
    same("ب٢. **ورأسُ الردّ يقول «بانتظار اعتماد د. ياسر»** باسم الخبير وعدّاده", decodeLateCapHeld(r1.held), [{ orderId: A.orderId, expertName: "عناد", lateCount: 6 }]);
    same("ب٣. طلبُ `assign` معلَّق بعدّاده", (await pendingOf(A.orderId)).map((r) => [r.status, r.late_count]), [["pending", 6]]);
    const ob = await outbox();
    check(!ob.some((r) => (r.target_user_ids ?? []).map(Number).includes(EXPERT)), "ب٤ب. **لا تنبيهَ واحداً يستهدف الخبيرَ المحجوز**", JSON.stringify(ob));
    check(ob.some((r) => r.event_type === "late_cap_pending"), "ب٤ج. وتنبيهُ «طلب اعتماد» للمسؤول موجود", JSON.stringify(ob));
    check(!(await myOrders()).includes(A.orderId), "ب٥. **الأمرُ لا يظهر في «طلباتي» للخبير**");
    same("ب٦. **ولا يفتحه الخبير ولا يكتب عليه** — ٤٠٣",
      [(await http("GET", `/api/manufacturing/orders/${A.orderId}`, S.expert)).status,
       (await http("PATCH", `/api/manufacturing/orders/${A.orderId}/advance`, S.expert, {})).status], [403, 403]);
    const alerts = (await http("GET", "/api/manufacturing/notifications", S.expert)).body;
    check(!JSON.stringify(alerts ?? []).includes(`"orderId":${A.orderId},`) && !JSON.stringify(alerts ?? []).includes(`"id":${A.orderId},`),
      "ب٧. ولا يدخل تنبيهاتِ الخبير", JSON.stringify(alerts).slice(0, 300));
    same("ب٨. **المديرُ والمسؤولُ يرونه** بعلامة «بانتظار اعتماد الإسناد»",
      ((await http("GET", "/api/manufacturing/orders?branchId=1", S.admin)).body as any[]).filter((o) => o.id === A.orderId).map((o) => o.lateCapHeld), [true]);
    same("ب٩. الخطّ الزمني: التحويلُ ثمّ الحجز", (await historyOf(A.orderId)).slice(-2), ["reassigned", "late_cap_hold"]);

    const B = await mkOrder("المسؤول يحوّل", { expert: EXPERT2 });
    const rAdm = await reassign(B.orderId, EXPERT, S.admin);
    same("ب١٠. **المسؤولُ نفسُه لا يُحجَز** — بلا رأس وبلا طلب، والخبيرُ يراه",
      [rAdm.status, rAdm.held, (await pendingOf(B.orderId)).length, (await myOrders()).includes(B.orderId)], [200, null, 0, true]);
    const C = await mkOrder("إلى خبيرٍ تحت الحدّ", { expert: EXPERT });
    const rFree = await reassign(C.orderId, EXPERT2);
    same("ب١١. **خبيرٌ تحت الحدّ حرّ** — بلا طلب", [rFree.status, rFree.held, (await pendingOf(C.orderId)).length], [200, null, 0]);

    //  الأمرُ الجديد (لا التحويل): «تخصيص وإسناد خبير» لمريضٍ قديمٍ بلا جهاز.
    const [np] = await q(`INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id,
         is_amputee, is_medical_support, total_cost, patient_classification)
       VALUES ($1,'07701234567',$2,'40','172','78','بتر',1,true,false,0,'past') RETURNING id`, [`${MARK} أمر جديد`, MARK]);
    await clearOutbox();
    const cr = await http("POST", "/api/manufacturing/orders", S.recv, { patientId: np.id, expertUserId: EXPERT });
    const newId = Number(cr.body?.id ?? cr.body?.order?.id);
    same("ب١٢. **أمرٌ جديد لخبيرٍ فوق الحدّ** ⟵ محفوظٌ ومحجوز برأس الردّ", [cr.status, decodeLateCapHeld(cr.held).map((h) => h.lateCount),
      (await pendingOf(newId)).map((r) => r.status)], [201, [6], ["pending"]]);
    const ob0 = await outbox();
    check(!ob0.some((r) => (r.target_user_ids ?? []).map(Number).includes(EXPERT)) && ob0.some((r) => r.event_type === "late_cap_pending"),
      "ب١٣. **ولا «أمرٌ جديد لك» للخبير** — للمسؤول طلبُ الاعتماد وحده", JSON.stringify(ob0));
    same("ب١٤. الخطّ الزمني: الإنشاءُ ثمّ الحجز", (await historyOf(newId)).slice(-2), ["created", "late_cap_hold"]);

    // ══ ج. الاعتماد ═══════════════════════════════════════════════════════════════════
    console.log("\n── ج. الاعتماد ──");
    const reqA = Number((await pendingOf(A.orderId))[0].id);
    same("ج١. **الاعتمادُ للمسؤول وحده** — المديرُ والاستقبالُ والخبيرُ ٤٠٣",
      [(await http("POST", `/api/late-cap/${reqA}/approve`, S.mgr)).status, (await http("POST", `/api/late-cap/${reqA}/approve`, S.recv)).status,
       (await http("POST", `/api/late-cap/${reqA}/approve`, S.expert)).status], [403, 403, 403]);
    await clearOutbox();
    const ap = await http("POST", `/api/late-cap/${reqA}/approve`, S.admin, { note: "موافق" });
    same("ج٢. اعتماد ⟵ ٢٠٠ approved", [ap.status, ap.body?.status, ap.body?.kind], [200, "approved", "assign"]);
    check((await myOrders()).includes(A.orderId), "ج٣. **الأمرُ يظهر الآن في «طلباتي»**");
    same("ج٤. ويفتحه الخبير", (await http("GET", `/api/manufacturing/orders/${A.orderId}`, S.expert)).status, 200);
    const ob2 = await outbox();
    check(ob2.some((r) => r.event_type === "order_assigned" && (r.target_user_ids ?? []).map(Number).includes(EXPERT)),
      "ج٥. **ويصل الخبيرَ تنبيهُ الإسناد بعد الاعتماد**", JSON.stringify(ob2));
    check(ob2.some((r) => r.event_type === "late_cap_decided" && (r.target_user_ids ?? []).map(Number).includes(RECV)),
      "ج٦. والطالبُ (الاستعلامات) يُبلَّغ بالقرار", JSON.stringify(ob2));
    same("ج٧. اعتمادٌ ثانٍ ⟵ ٤٠٩", (await http("POST", `/api/late-cap/${reqA}/approve`, S.admin)).status, 409);

    // ══ د. الرفض ══════════════════════════════════════════════════════════════════════
    console.log("\n── د. الرفض ──");
    const D = await mkOrder("يُرفض", { expert: EXPERT2 });
    await reassign(D.orderId, EXPERT);
    const reqD = Number((await pendingOf(D.orderId))[0].id);
    same("د١. **الرفضُ بلا بديل ⟵ ٤٠٠** والطلبُ معلَّق", [(await http("POST", `/api/late-cap/${reqD}/reject`, S.admin, {})).status,
      (await pendingOf(D.orderId))[0].status], [400, "pending"]);
    same("د٢. **البديلُ هو الخبيرُ نفسُه ⟵ ٤٠٠**", (await http("POST", `/api/late-cap/${reqD}/reject`, S.admin, { replacementExpertUserId: EXPERT })).status, 400);
    same("د٣. **البديلُ ليس خبيراً ⟵ ٤٠٠**", (await http("POST", `/api/late-cap/${reqD}/reject`, S.admin, { replacementExpertUserId: RECV })).status, 400);
    await clearOutbox();
    const rj = await http("POST", `/api/late-cap/${reqD}/reject`, S.admin, { replacementExpertUserId: MGREXP, note: "عنده الكثير" });
    same("د٤. **رفضٌ ببديلٍ يختاره المالك** (مديرٌ يعمل خبيراً) ⟵ الأمرُ ينتقل إليه",
      [rj.status, rj.body?.status, rj.body?.replacementExpertName, await expertOf(D.orderId)], [200, "rejected", "مدير خبير", MGREXP]);
    check(!(await myOrders()).includes(D.orderId), "د٥. والخبيرُ المرفوض لا يراه");
    check((await myOrders({ ...S.mgr, userId: MGREXP, permissions: { canViewPatients: true, canWorkAsExpert: true } })).includes(D.orderId),
      "د٦. **والبديلُ يراه**");
    const ob3 = await outbox();
    check(ob3.some((r) => r.event_type === "order_assigned" && (r.target_user_ids ?? []).map(Number).includes(MGREXP)), "د٧. وتنبيهُ الإسناد للبديل", JSON.stringify(ob3));
    same("د٨. الخطّ الزمني: الرفضُ ثمّ التحويل", (await historyOf(D.orderId)).slice(-2), ["late_cap_rejected", "reassigned"]);

    // تحويلٌ ثانٍ يُسقط المعلَّق قبله
    const E = await mkOrder("تحويلان", { expert: EXPERT2 });
    await reassign(E.orderId, EXPERT);
    await clearOutbox();
    await reassign(E.orderId, MGREXP, S.mgr);
    same("د٩. **تحويلٌ جديد يُسقط الطلبَ المعلَّق** — lapsed ولا معلَّقَ باقٍ", (await pendingOf(E.orderId)).map((r) => r.status), ["lapsed"]);
    //  مراجعةُ Codex على #947 — المحجوزُ لم يستلم الأمرَ قطّ: لا «حُوِّل منك» عنده ولا «استلمه منه» عند الجديد ولا «سُحب منك».
    const lastRe = (await q(`SELECT from_expert_user_id f, to_expert_user_id t FROM prosthetic_work_history
       WHERE work_order_id=$1 AND action_type='reassigned' ORDER BY id DESC LIMIT 1`, [E.orderId]))[0];
    same("د١٠. **التحويلُ من خبيرٍ محجوز بلا مُرسِل** — المستلمُ بالمعرّف والمُرسِلُ فارغ", [lastRe?.f ?? null, Number(lastRe?.t)], [null, MGREXP]);
    const ob4 = await outbox();
    check(!ob4.some((r) => (r.target_user_ids ?? []).map(Number).includes(EXPERT)), "د١١. **ولا تنبيهَ «سُحب منك» للخبير المحجوز**", JSON.stringify(ob4));
    //  والتحويلُ من خبيرٍ مستلمٍ فعلاً يبقى بمُرسِله.
    const E2 = await mkOrder("تحويلٌ عاديّ", { expert: EXPERT2 });
    await reassign(E2.orderId, MGREXP, S.mgr);
    const re2 = (await q(`SELECT from_expert_user_id f FROM prosthetic_work_history WHERE work_order_id=$1 AND action_type='reassigned' ORDER BY id DESC LIMIT 1`, [E2.orderId]))[0];
    same("د١٢. والتحويلُ من خبيرٍ غير محجوز بمُرسِله كما كان", Number(re2?.f), EXPERT2);

    // مراجعةُ Codex على #946 — الملخّصُ الصباحيّ لا يذكر الأمرَ المحجوز
    const Dg = await mkOrder("ملخّص محجوز", { expert: EXPERT2 });
    await reassign(Dg.orderId, EXPERT);
    await q(`UPDATE prosthetic_work_orders SET expected_delivery_date=$2 WHERE id=$1`, [Dg.orderId, daysAgo(-1)]);
    check((await pendingOf(Dg.orderId)).some((r) => r.status === "pending"), "د١٣. أمرُ الملخّص محجوز", "");
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,'expert_due_digest') ON CONFLICT DO NOTHING`, [EXPERT]);
    await clearOutbox();
    await buildExpertDueDigests();
    const dg = await q(`SELECT text FROM staff_notification_outbox WHERE event_type='expert_due_digest' AND $1 = ANY(target_user_ids) ORDER BY id DESC LIMIT 1`, [EXPERT]);
    check(dg.length === 1 && dg[0].text.includes(`أمر ${late[1]}`), "د١٤. الملخّصُ وصل الخبيرَ بأوامره", JSON.stringify(dg));
    check(dg.length === 1 && !dg[0].text.includes(`أمر ${Dg.orderId}`), "د١٥. **والأمرُ المحجوز ليس فيه**", JSON.stringify(dg));
    await q(`DELETE FROM staff_notification_prefs WHERE user_id=$1 AND event_type='expert_due_digest'`, [EXPERT]);
    await q(`DELETE FROM staff_notification_outbox WHERE event_type='expert_due_digest' AND $1 = ANY(target_user_ids)`, [EXPERT]);

    // ══ هـ. الإخراجُ من العدّاد ══════════════════════════════════════════════════════════
    console.log("\n── هـ. الإخراج من العدّاد ──");
    const ex = (oid: number, reason: string, s: any = S.expert) => http("POST", `/api/manufacturing/orders/${oid}/late-exclusion`, s, { reason });
    const WHY = "المريض مسافر خارج العراق حتى نهاية الشهر ولا يمكن القياس";
    same("هـ١. **السببُ تفصيليٌّ إلزاميّ** — قصيرٌ ⟵ ٤٠٠", (await ex(late[0], "مسافر")).status, 400);
    same("هـ٢. **أمرٌ لم يتأخّر ⟵ ٤٠٩** · وأمرُ غيره ⟵ ٤٠٣ · والاستقبالُ ⟵ ٤٠٣",
      [(await ex(C.orderId, WHY, S.expert2)).status, (await ex(late[0], WHY, S.expert2)).status, (await ex(late[0], WHY, S.recv)).status], [409, 403, 403]);
    await clearOutbox();
    const e1 = await ex(late[0], WHY);
    same("هـ٣. الخبيرُ يطلب ⟵ pending", [e1.status, e1.body?.status, e1.body?.kind, e1.body?.reason], [200, "pending", "exclude", WHY]);
    same("هـ٤. **العدّادُ لم ينقص قبل الاعتماد**", (await http("GET", "/api/late-cap/me", S.expert)).body?.lateCount, 6);
    same("هـ٥. طلبٌ ثانٍ ⟵ ٤٠٩", (await ex(late[0], WHY)).status, 409);
    same("هـ٦. التنبيهُ للمسؤول", (await outbox()).map((r) => r.event_type), ["late_cap_pending"]);
    same("هـ٧. **و«طلباتُه» يراها الخبير** · والمسؤولُ يرى الكلّ",
      [((await http("GET", "/api/late-cap/requests", S.expert)).body as any[]).map((r) => r.workOrderId),
       ((await http("GET", "/api/late-cap/requests?status=pending&kind=exclude", S.admin)).body as any[]).map((r) => r.workOrderId)], [[late[0]], [late[0]]]);
    // الإخراجُ بعذر يعمل أيضاً (قائمةُ «بعذر»)
    const e2 = await ex(late[4], "ينتظر قطعة مستوردة من الخارج ولم تصل بعد رغم الطلب");
    same("هـ٨. **وبعذرٍ أيضاً** — الحالةُ بعذرٍ تُطلب", e2.status, 200);
    await http("POST", `/api/late-cap/${e2.body.id}/reject`, S.admin, { note: "لا" });
    same("هـ٩. **رفضُ الإخراج لا يحتاج بديلاً** — rejected", (await pendingOf(late[4], "exclude"))[0].status, "rejected");
    const ap1 = await http("POST", `/api/late-cap/${e1.body.id}/approve`, S.admin);
    same("هـ١٠. **الاعتماد ⟵ العدّادُ خمسة فلا تجاوز**", [ap1.status, (await http("GET", "/api/late-cap/me", S.expert)).body],
      [200, { lateCount: 5, excused: 1, limit: 5, overCap: false }]);
    const kept = (await q(`SELECT status, expected_delivery_date::text d FROM prosthetic_work_orders WHERE id=$1`, [late[0]]))[0];
    same("هـ١١. **والحالةُ باقيةٌ بحالها وموعدها**", kept, { status: "active", d: daysAgo(3) });
    same("هـ١٢. والمستثناةُ ٤٠٩ إن طُلبت ثانيةً", (await ex(late[0], WHY)).status, 409);
    const F = await mkOrder("بعد الإخراج حرّ", { expert: EXPERT2 });
    same("هـ١٣. **وبخمسةٍ يُحوَّل إليه بلا اعتماد**", [(await reassign(F.orderId, EXPERT)).held, (await pendingOf(F.orderId)).length], [null, 0]);

    // ══ و. نافذةُ مدير الفرع الأسبوعية ═══════════════════════════════════════════════════
    console.log("\n── و. نافذةُ مدير الفرع الأسبوعية ──");
    const weekly = async (s: any = S.mgr) => ((await http("GET", "/api/late-cap/weekly-acks", s)).body?.items as any[] ?? []).map((i) => i.workOrderId);
    same("و١. **لا شيء في الأسبوع الأوّل بعد الاعتماد**", await weekly(), []);
    await q(`UPDATE expert_late_cap_requests SET decided_at = now() - interval '8 days' WHERE id=$1`, [e1.body.id]);
    same("و٢. **بعد أسبوع تظهر لمدير فرع الأمر**", await weekly(), [late[0]]);
    same("و٣. **لا لمدير فرعٍ آخر ولا للمسؤول ولا للاستقبال**", [await weekly(S.mgr2), await weekly(S.admin), await weekly(S.recv)], [[], [], []]);
    same("و٤. **«استمرار» بلا تأشيرٍ على كلّ الحالات ⟵ ٤٠٠**", (await http("POST", "/api/late-cap/weekly-acks", S.mgr, { requestIds: [] })).status, 400);
    same("و٥. وحالةٌ ليست من نافذته ⟵ ٤٠٠", (await http("POST", "/api/late-cap/weekly-acks", S.mgr, { requestIds: [e1.body.id, e2.body.id] })).status, 400);
    same("و٦. **الإشارةُ على كلّها ⟵ ٢٠٠ وتختفي**", [(await http("POST", "/api/late-cap/weekly-acks", S.mgr, { requestIds: [e1.body.id] })).status, await weekly()], [200, []]);
    same("و٧. والمسؤولُ لا يؤشّر — ٤٠٣", (await http("POST", "/api/late-cap/weekly-acks", S.admin, { requestIds: [e1.body.id] })).status, 403);
    await q(`UPDATE expert_late_exclusion_acks SET acked_at = now() - interval '8 days' WHERE request_id=$1`, [e1.body.id]);
    same("و٨. **وتعود الأسبوعَ القادم**", await weekly(), [late[0]]);
    await q(`UPDATE prosthetic_work_orders SET status='completed', completed_at=now(), current_stage='delivered' WHERE id=$1`, [late[0]]);
    same("و٩. **وتختفي بالتسليم**", await weekly(), []);

    // ══ ز. الشارة ═════════════════════════════════════════════════════════════════════
    console.log("\n── ز. الشارة ──");
    const G = await mkOrder("للشارة", { expert: EXPERT2 });
    for (let i = 0; i < 2; i++) await mkOrder(`متأخر إضافيّ ${i}`, { due: daysAgo(5) });
    await reassign(G.orderId, EXPERT);
    const pc = (await q(`SELECT COUNT(*)::int n FROM expert_late_cap_requests WHERE status='pending'`))[0].n;
    same("ز١. **الشارةُ للمسؤول** = المعلَّقة — ولغيره ٤٠٣",
      [(await http("GET", "/api/late-cap/pending-count", S.admin)).body?.count, (await http("GET", "/api/late-cap/pending-count", S.recv)).status], [pc, 403]);
    const sb = (await http("GET", "/api/sidebar/badges", S.admin)).body;
    same("ز٢. ورقمُ الشريط الجامع يحمله", sb?.lateCap ?? sb?.badges?.lateCap, pc);

    // ══ ح. الحذفُ النهائيّ ════════════════════════════════════════════════════════════
    console.log("\n── ح. الحذف النهائيّ ──");
    const H = await mkOrder("حذف", { due: daysAgo(4) });
    const eh = await ex(H.orderId, WHY);
    await http("POST", `/api/late-cap/${eh.body.id}/approve`, S.admin);
    await q(`INSERT INTO expert_late_exclusion_acks (request_id, user_id, user_name) VALUES ($1,$2,'م')`, [eh.body.id, MGR]);
    let delErr = "";
    try { await storage.deletePatient(H.patientId); } catch (err: any) { delErr = String(err?.message ?? err); }
    same("ح١. **حذفُ مريضٍ بطلبٍ وإشارةٍ ينجح** ولا يبقى منها شيء",
      [delErr, (await q(`SELECT COUNT(*)::int n FROM expert_late_cap_requests WHERE id=$1`, [eh.body.id]))[0].n,
       (await q(`SELECT COUNT(*)::int n FROM patients WHERE id=$1`, [H.patientId]))[0].n], ["", 0, 0]);

    // ══ ط. المنطقُ الخالص ═════════════════════════════════════════════════════════════
    console.log("\n── ط. المنطق الخالص ──");
    same("ط١. **الحدّ**: ٥ حرّة و٦ تحتاج اعتماداً", [overLateCap(5), overLateCap(6)], [false, true]);
    same("ط٢. السبب: أقلُّ من ١٥ حرفاً مرفوض", [cleanExclusionReason("قصير"), cleanExclusionReason("  " + WHY + "  ")], [null, WHY]);
    const now = new Date("2026-12-20T10:00:00Z");
    same("ط٣. **الأسبوع**: ٦ أيام لا · ٧ نعم · ومن آخر إشارة",
      [exclusionAckDue({ approvedAt: "2026-12-14T10:00:00Z", lastAckAt: null }, now), exclusionAckDue({ approvedAt: "2026-12-13T10:00:00Z", lastAckAt: null }, now),
       exclusionAckDue({ approvedAt: "2026-12-01T10:00:00Z", lastAckAt: "2026-12-15T10:00:00Z" }, now)], [false, true, false]);
    same("ط٤. اسمُ القائمة", [expertCapLabel({ displayName: "عناد", lateCount: 7 }), expertCapLabel({ displayName: "زياد", lateCount: 0 })],
      ["عناد — متأخرون: 7 (يحتاج اعتماد د. ياسر)", "زياد"]);
    same("ط٥. الرأسُ يُفكّ كما رُمّز", decodeLateCapHeld(encodeLateCapHeld([{ orderId: 3, expertName: "عناد", lateCount: 7 }])), [{ orderId: 3, expertName: "عناد", lateCount: 7 }]);
  } finally {
    await cleanup().catch((e) => console.error("cleanup failed", e));
    httpServer.close();
  }
  console.log(failures === 0 ? "\n✅ كلُّ فحوص سقف المتأخرين نجحت" : `\n❌ ${failures} فشل`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => { console.error(e); try { await pool.end(); } catch { /* */ } process.exit(1); });
