// **تاريخُ تحويل الطرف عند الخبيرين** (§4.ju، ترحيل 247) — `npm run test:transfer-dates`.
//
// طلبُ المالك ٢٠٢٦-١٢-١٧: «حين يتم تحويل طرف من خبير لخبير آخر … يجب أن يظهر تاريخ التحويل عند القديم والجديد».
// يحرس:
//   ت — الترحيلُ يعبّئ القديم: الاسمُ من نصّ السطر إن طابق حساباً واحداً، ثمّ السلسلة، ورفضُ الإسناد فوق الحدّ بلا مُرسِل، ولا يُكتب فوق قيمة.
//   أ — الخادمُ حيّاً (منفذ ٧٠٢٧): التحويلُ يكتب الخبيرين بالمعرّف، و`transferReceived` (مِمَّن ومتى) في قائمة المسؤول والخبير الجديد،
//       و`/my-transfers-out` للخبير القديم وحده (يومُ التحويل والمستلم و«عاد إليك»)، ولا لغير الخبير، ولا مريضُ السلّة، واعتمادُ المالك يومُ الاستلام.
//   ش — مصدرُ الشاشة: اللوحةُ للخبير وحده، و«استُلم من» على البطاقة.
import express from "express";
import fs from "fs";
import path from "path";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { sql as MIGRATION_247 } from "./migrations/247_work_history_transfer_experts";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) { console.error("Refusing to run: LOCAL TEST database only."); process.exit(1); }

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 7027, BASE = `http://127.0.0.1:${PORT}`, MARK = "اختبار-تاريخ-التحويل";
const B1 = 9871, ADMIN = 9872, EXP_A = 9873, EXP_B = 9874, EXP_C = 9875, TWIN1 = 9876, TWIN2 = 9877, REC = 9878;
const USERS = [ADMIN, EXP_A, EXP_B, EXP_C, TWIN1, TWIN2, REC];
const q = async <T = any>(t: string, p: any[] = []) => (await pool.query(t, p)).rows as T[];
const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;

async function cleanup() {
  await q(`DELETE FROM expert_late_cap_requests WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`).catch(() => {});
  await q(`DELETE FROM prosthetic_order_events WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`).catch(() => {});
  await q(`DELETE FROM prosthetic_work_history WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM prosthetic_work_orders WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

async function main() {
  await cleanup();
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع اختبار التحويل')`, [B1]);
  await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active) VALUES
           ($1,'td_admin','x','مسؤول التحويل','admin',$8,$9::jsonb,true),
           ($2,'td_a','x','خبير التحويل أ','prosthetics_expert',$8,$9::jsonb,true),
           ($3,'td_b','x','خبير التحويل ب','prosthetics_expert',$8,$9::jsonb,true),
           ($4,'td_c','x','خبير التحويل ج','prosthetics_expert',$8,$9::jsonb,true),
           ($5,'td_t1','x','توأم التحويل','prosthetics_expert',$8,$9::jsonb,true),
           ($6,'td_t2','x','توأم التحويل','prosthetics_expert',$8,$9::jsonb,true),
           ($7,'td_rec','x','استقبال التحويل','reception',$8,$9::jsonb,true)`,
    [ADMIN, EXP_A, EXP_B, EXP_C, TWIN1, TWIN2, REC, B1, JSON.stringify([B1])]);
  const pid = async (n: string) => (await q(`INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification)
       VALUES ($1,'0770333${Math.floor(Math.random() * 9000 + 1000)}',$2,'40','170','70','x',$3,0,'new') RETURNING id`, [`${MARK} ${n}`, MARK, B1]))[0].id;
  const wo = async (n: string, expert: number) => (await q(`INSERT INTO prosthetic_work_orders
       (patient_id, branch_id, expert_user_id, service_type, status, current_stage, purpose, created_at)
       VALUES ($1,$2,$3,'prosthetic','active','casting','initial_build', NOW() - interval '30 days') RETURNING id`,
    [await pid(n), B1, expert]))[0].id as number;
  const legacy = (o: number, notes: string, minsAgo: number) => q(`INSERT INTO prosthetic_work_history
       (work_order_id, action_type, from_stage, to_stage, notes, created_at)
       VALUES ($1,'reassigned','casting','casting',$2, NOW() - ($3 || ' minutes')::interval) RETURNING id`, [o, notes, String(minsAgo)]);

  // ══ ت — الترحيلُ يعبّئ القديم ══════════════════════════════════════════════════════════════
  console.log("\n── ت. تعبئةُ السطور القديمة ──");
  //  أمرٌ حُوِّل مرّتين قديماً: أ ⟵ ب ⟵ ج، والخبيرُ اليومَ ج.
  const L1 = await wo("قديم-سلسلة", EXP_C);
  const [h1] = await legacy(L1, "تحويل من الخبير خبير التحويل أ إلى خبير التحويل ب — السبب: قديم", 50);
  const [h2] = await legacy(L1, "تحويل من الخبير خبير التحويل ب إلى خبير التحويل ج — السبب: قديم", 40);
  //  توأمٌ في الاسم ⟵ لا يُخمَّن بالاسم، والسلسلةُ تكمل المستلمَ من الخبير الحاليّ.
  const L2 = await wo("قديم-توأم", TWIN2);
  const [h3] = await legacy(L2, "تحويل من الخبير خبير التحويل أ إلى توأم التحويل — السبب: قديم", 30);
  //  نصٌّ بلا الصيغة: المستلمُ الخبيرُ الحاليّ، والمُرسِلُ لا يُعرف.
  const L3 = await wo("قديم-بلا-نص", EXP_B);
  const [h4] = await legacy(L3, "نقلٌ قديم", 20);
  //  رفضُ الإسناد فوق الحدّ: المحجوزُ لم يستلم ⟵ بلا مُرسِل.
  const L4 = await wo("قديم-رفض", EXP_B);
  const [h5] = await legacy(L4, "تحويل من الخبير خبير التحويل أ إلى خبير التحويل ب — السبب: رفض الإسناد فوق حدّ المتأخرين", 10);
  //  قيمةٌ موجودة لا يُكتب فوقها.
  const L5 = await wo("قديم-مكتوب", EXP_B);
  const [h6] = await legacy(L5, "تحويل من الخبير خبير التحويل أ إلى خبير التحويل ب — السبب: قديم", 5);
  await q(`UPDATE prosthetic_work_history SET from_expert_user_id = $1 WHERE id = $2`, [EXP_C, h6.id]);

  await pool.query(MIGRATION_247);
  await pool.query(MIGRATION_247);   // مرّةً ثانية: idempotent
  const got = async (h: any) => (await q(`SELECT from_expert_user_id AS f, to_expert_user_id AS t FROM prosthetic_work_history WHERE id = $1`, [h.id]))[0];
  same("ت.١ **الاسمان من النصّ** حين يطابق كلٌّ منهما حساباً واحداً", [await got(h1), await got(h2)], [{ f: EXP_A, t: EXP_B }, { f: EXP_B, t: EXP_C }]);
  same("ت.٢ **التوأمُ لا يُخمَّن بالاسم** — والسلسلةُ تكمل المستلمَ من خبير الأمر اليوم", await got(h3), { f: EXP_A, t: TWIN2 });
  same("ت.٣ والنصُّ بلا صيغة: المستلمُ الخبيرُ الحاليّ والمُرسِلُ فارغ", await got(h4), { f: null, t: EXP_B });
  same("ت.٤ **رفضُ الإسناد فوق الحدّ بلا مُرسِل** — المحجوزُ لم يستلم الأمرَ قطّ", await got(h5), { f: null, t: EXP_B });
  same("ت.٥ ولا يُكتب فوق قيمةٍ موجودة", await got(h6), { f: EXP_C, t: EXP_B });

  // ══ أ — الخادمُ حيّاً ════════════════════════════════════════════════════════════════════
  const O1 = await wo("حي-أول", EXP_A);
  const O2 = await wo("حي-ثان", EXP_A);
  const sess = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s), "utf8").toString("base64");
  const ex = (id: number, n: string) => sess({ userId: id, role: "prosthetics_expert", roles: ["prosthetics_expert"], isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: n, permissions: {} });
  const S = {
    admin: sess({ userId: ADMIN, role: "admin", isAdmin: true, branchId: B1, accessibleBranches: [B1], displayName: "مسؤول التحويل", permissions: {} }),
    rec: sess({ userId: REC, role: "reception", isAdmin: false, branchId: B1, accessibleBranches: [B1], displayName: "استقبال التحويل", permissions: { canAddPatients: true } }),
    a: ex(EXP_A, "خبير التحويل أ"), b: ex(EXP_B, "خبير التحويل ب"), c: ex(EXP_C, "خبير التحويل ج"),
  };
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => {
    const raw = req.headers["x-test-session-b64"];
    req.session = raw ? { branchSession: JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")), destroy: (cb: any) => cb() } : { destroy: (cb: any) => cb() };
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") ? app : realUse(...(args as [any]));
  const srv = createServer(app); await registerRoutes(srv, app); srv.listen(PORT);
  await new Promise<void>((r) => srv.once("listening", r));
  const call = async (method: string, p: string, s: string, body?: unknown) => {
    const r = await fetch(`${BASE}${p}`, { method, headers: { "content-type": "application/json", "x-test-session-b64": s },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  const mineOut = (rows: any[]) => (rows ?? []).filter((o) => String(o.patientName).startsWith(MARK));
  const outOf = async (s: string) => mineOut((await call("GET", "/api/manufacturing/my-transfers-out", s)).json);
  const short = (n: string) => String(n).slice(MARK.length + 1);

  try {
    console.log("\n── أ. الخادمُ حيّاً ──");
    same("أ.١ قبل التحويل: لا «استُلم من» ولا «حُوِّل منك»",
      [(await call("GET", `/api/manufacturing/orders?branchId=${B1}`, S.admin)).json.find((o: any) => o.id === O1)?.transferReceived,
        (await outOf(S.a)).filter((r) => r.orderId === O1).length], [null, 0]);
    const r1 = await call("PATCH", `/api/manufacturing/orders/${O1}/reassign`, S.admin, { newExpertUserId: EXP_B, reason: "إجازة" });
    const t1 = Date.now();
    const row = (await q(`SELECT from_expert_user_id AS f, to_expert_user_id AS t, created_at FROM prosthetic_work_history
                           WHERE work_order_id = $1 AND action_type = 'reassigned'`, [O1]));
    same("أ.٢ **التحويلُ يكتب الخبيرين بالمعرّف**", [r1.status, row.map((x) => [x.f, x.t])], [200, [[EXP_A, EXP_B]]]);
    const adminO1 = (await call("GET", `/api/manufacturing/orders?branchId=${B1}`, S.admin)).json.find((o: any) => o.id === O1);
    check(adminO1?.transferReceived?.fromName === "خبير التحويل أ" && Math.abs(Date.parse(adminO1.transferReceived.at) - t1) < 60_000,
      "أ.٣ **قائمةُ المسؤول: «استُلم من خبير أ» بيوم التحويل**", JSON.stringify(adminO1?.transferReceived));
    const bO1 = (await call("GET", "/api/manufacturing/my-orders", S.b)).json.find((o: any) => o.id === O1);
    same("أ.٤ **وعند الخبير الجديد على بطاقة الأمر نفسِه**", bO1?.transferReceived, adminO1?.transferReceived);
    const aOut = (await outOf(S.a)).filter((r) => r.orderId === O1);
    same("أ.٥ **وعند الخبير القديم: «حُوِّل منك إلى ب» بالتاريخ نفسِه**، وليس عنده",
      aOut.map((r) => [short(r.patientName), r.toName, r.currentExpertName, r.backWithMe, r.at]),
      [["حي-أول", "خبير التحويل ب", "خبير التحويل ب", false, new Date(row[0].created_at).toISOString()]]);
    same("أ.٦ **والأمرُ لم يعد في قائمة القديم** (العزلُ كما هو)",
      (await call("GET", "/api/manufacturing/my-orders", S.a)).json.some((o: any) => o.id === O1), false);
    //  ب ⟵ أ: يعود إلى القديم.
    await new Promise((r) => setTimeout(r, 1100));
    await call("PATCH", `/api/manufacturing/orders/${O1}/reassign`, S.admin, { newExpertUserId: EXP_A, reason: "عاد" });
    const aOut2 = (await outOf(S.a)).filter((r) => r.orderId === O1);
    const bOut = (await outOf(S.b)).filter((r) => r.orderId === O1);
    same("أ.٧ **وبعد عودته: سطرُ القديم يقول «عاد إليك»، والثاني «حُوِّل منك إلى أ»**",
      [aOut2.map((r) => r.backWithMe), bOut.map((r) => [r.toName, r.backWithMe])], [[true], [["خبير التحويل أ", false]]]);
    const aO1 = (await call("GET", "/api/manufacturing/my-orders", S.a)).json.find((o: any) => o.id === O1);
    check(aO1?.transferReceived?.fromName === "خبير التحويل ب" && Date.parse(aO1.transferReceived.at) > Date.parse(adminO1.transferReceived.at),
      "أ.٨ **و«استُلم من» آخرُ تحويل**: عاد إلى أ من ب بيومه", JSON.stringify(aO1?.transferReceived));
    same("أ.٩ **كلُّ خبيرٍ يرى ما حُوِّل منه وحده** — ج لم يُحوَّل منه شيء", (await outOf(S.c)).filter((r) => r.orderId === O1).length, 0);
    same("أ.١٠ ولغير الخبير ٤٠٣", (await call("GET", "/api/manufacturing/my-transfers-out", S.rec)).status, 403);
    //  اعتمادُ المالك لإسنادٍ محجوز بعد التحويل = يومُ الاستلام الفعليّ.
    await call("PATCH", `/api/manufacturing/orders/${O2}/reassign`, S.admin, { newExpertUserId: EXP_C, reason: "ضغط" });
    await q(`INSERT INTO prosthetic_work_history (work_order_id, action_type, notes, created_at) VALUES ($1,'late_cap_approved','اعتماد', NOW() + interval '2 hours')`, [O2]);
    const cO2 = (await call("GET", "/api/manufacturing/my-orders", S.c)).json.find((o: any) => o.id === O2);
    check(!!cO2 && Date.parse(cO2.transferReceived.at) > Date.now() + 3_600_000,
      "أ.١١ **التحويلُ إلى خبيرٍ فوق حدّ المتأخرين: الاستلامُ يومَ اعتماد المالك**", JSON.stringify(cO2?.transferReceived));
    //  مريضُ السلّة لا يظهر.
    await q(`UPDATE patients SET deleted_at = NOW(), deleted_reason = 'اختبار', restore_until = NOW() + interval '30 days',
             deleted_total_cost = 0, deleted_total_paid = 0, deleted_remaining = 0, deleted_needed_admin = false,
             deleted_pending_json = '{"pendingCharges":[],"pendingDiscounts":[],"pendingPriceRequests":[],"openFollowups":[],"openSettlements":[]}'::jsonb
           WHERE id = (SELECT patient_id FROM prosthetic_work_orders WHERE id = $1)`, [O2]);
    same("أ.١٢ ومريضُ «المحذوفات» خارج «حُوِّل منك»", (await outOf(S.a)).filter((r) => r.orderId === O2).length, 0);
    //  السطورُ المعبَّأة بالترحيل تصل الخبيرَ القديم كذلك.
    same("أ.١٣ **والتحويلُ القديم المعبَّأ يصل القديمَ أيضاً** (أ ⟵ ب في السلسلة)",
      (await outOf(S.a)).filter((r) => r.orderId === L1).map((r) => [r.toName, r.currentExpertName]), [["خبير التحويل ب", "خبير التحويل ج"]]);
  } finally {
    await cleanup(); srv.close();
  }

  // ══ ش — مصدرُ الشاشة ═════════════════════════════════════════════════════════════════════
  console.log("\n── ش. مصدرُ الشاشة ──");
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
  const page = fs.readFileSync(path.join(root, "client/src/pages/Manufacturing.tsx"), "utf8");
  const panel = fs.readFileSync(path.join(root, "client/src/components/manufacturing/TransfersOutPanel.tsx"), "utf8");
  check(/\{expertOnly && <TransfersOutPanel \/>\}/.test(page), "ش.١ **لوحةُ «حُوِّلت منك» للخبير وحده**");
  check(/o\.transferReceived\s*\n?\s*\?/.test(page) && /استُلم\{o\.transferReceived\.fromName/.test(page), "ش.٢ **و«استُلم من … : التاريخ» على بطاقة الأمر**");
  check(/\/api\/manufacturing\/my-transfers-out/.test(panel) && /حُوِّل منك إلى/.test(panel) && /عاد إليك بعدها/.test(panel),
    "ش.٣ واللوحةُ تقرأ نقطتَها وتقول المستلمَ والتاريخ و«عاد إليك»");

  console.log(failures ? `\n❌ ${failures} فشل` : "\n✅ كلُّها نجحت");
  await pool.end().catch(() => {});
  process.exit(failures ? 1 : 0);
}
main().catch(async (e) => { console.error(e); process.exit(1); });
