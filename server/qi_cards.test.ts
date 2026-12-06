// **الدفعُ بالكي كارت** (طلبُ المالك ٢٠٢٦-١٢-٠٦، ترحيل ٢٤٠، §4.je) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:qi-cards`.
//
//   • **أ**: البطاقات — القراءةُ للموظّف (النشطةُ وحدها)، والكتابةُ للمسؤول وحده بسطر تدقيق، والإيقافُ لا الحذف.
//   • **ب**: ختمُ الدفعة — «إضافة دفعة» و«خدمة جديدة» تختم كلَّ صفٍّ بمالٍ موجب بالبطاقة المختارة، والنقدُ بلا بطاقة،
//            والبطاقةُ الموقوفة أو المجهولة ٤٠٠ بلا صفّ، وصفُّ الهدية بلا مبلغ بلا بطاقة.
//   • **ج**: الدفتر — اسمُ البطاقة على سطرها، والوارد نقداً وبالكي كارت ولكلّ بطاقة، والمجموعُ والمتبقّي كما كانا،
//            وبصمةُ ورقةٍ بلا كي كارت كما كانت.
//   • **د**: المنطقُ الخالص.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { seedChartOfAccounts } from "./migrations/seed_chart_of_accounts";
import { baghdadTodayYmd } from "@shared/visit_date";
import { parseQiCardId, cleanQiCardLabel, qiCardsForBranch, splitIncomeByMethod } from "@shared/qi_card";
import { sheetFingerprint } from "./cash_book/prints";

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

const PORT = 7241;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-كي-كارت";
const BG = 9741, DQ = 9742;
const ADMIN = 9751, RECV = 9752, ACC = 9753;
const LIMB = "أطراف صناعية";
const PERMS = { canViewPatients: true, canViewPayments: true, canAddPayments: true, canAddPatients: true };
const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: BG, accessibleBranches: [BG, DQ], displayName: "المسؤول", permissions: PERMS },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "زينب", permissions: PERMS },
  acc: { userId: ACC, role: "accountant", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "محاسب", permissions: {} },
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
async function mkPatient(label: string, type: string) {
  const [p] = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification, is_physiotherapy)
     VALUES ($1,'07701234511',$2,'40','172','78','بتر',$3,3000000,'new',$4) RETURNING id`, [`${MARK} ${label}`, MARK, BG, type === "physiotherapy"]);
  await q(`INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status) VALUES ($1,$2,$3,3000000,'manual','active')`,
    [p.id, BG, type]);
  return Number(p.id);
}
async function cleanup() {
  for (const r of await q<{ id: number }>(`SELECT id FROM patients WHERE referral_source = $1`, [MARK])) {
    await storage.deletePatient(Number(r.id)).catch((e) => console.error("cleanup", r.id, e?.message));
  }
  await q(`DELETE FROM cash_book_openings WHERE branch_id = ANY($1::int[])`, [[BG, DQ]]);
  await q(`DELETE FROM qi_cards WHERE label LIKE $1`, [`${MARK}%`]);
  await q(`DELETE FROM audit_log WHERE entity_type = 'qi_card' AND user_id = $1`, [ADMIN]);
}

async function main() {
  // ══ د. المنطقُ الخالص ══
  console.log("\n── د. المنطق ──");
  same("د١. `qiCardId`: الغائبُ والفارغُ نقد، والرقمُ هو، وغيرُه NaN",
    [parseQiCardId(undefined), parseQiCardId(""), parseQiCardId(null), parseQiCardId("7"), parseQiCardId(3), Number.isNaN(parseQiCardId("x")), Number.isNaN(parseQiCardId(-1))],
    [null, null, null, 7, 3, true, true]);
  same("د٢. الاسمُ يُهذَّب ولا يتجاوز ٦٠ حرفاً", [cleanQiCardLabel("  كي   كارت 2009 "), cleanQiCardLabel(""), cleanQiCardLabel("x".repeat(61))],
    ["كي كارت 2009", null, null]);
  const cards = [{ id: 1, label: "أ", branchIds: [1], active: true }, { id: 2, label: "ب", branchIds: [2], active: true }, { id: 3, label: "ج", branchIds: [1], active: false }];
  same("د٣. بطاقاتُ الفرع النشطة، وفرعٌ بلا بطاقة يرى كلَّ النشطة", [qiCardsForBranch(cards, 1).map((c) => c.id), qiCardsForBranch(cards, 9).map((c) => c.id)], [[1], [1, 2]]);
  same("د٤. الوارد مفصَّلاً", splitIncomeByMethod([{ amount: 100 }, { amount: 50, qiCard: "أ" }, { amount: 25, qiCard: "أ" }, { amount: 10, qiCard: "ب" }]),
    { cash: 100, qi: 85, byCard: [{ label: "أ", amount: 75 }, { label: "ب", amount: 10 }] });
  {
    const base = { branch: { id: 1 }, book: "devices", day: "2026-12-06", opening: null, totals: { income: 100, outflow: 0 }, ratio: null };
    const rowCash = { source: "payment", id: 5, column: "income", kind: "payment", amount: 100, note: "دفعة", category: null, at: "x" };
    same("د٥. **بصمةُ الورقة بلا كي كارت كما كانت** — والدفعةُ ببطاقةٍ تغيّرها",
      [sheetFingerprint({ ...base, rows: [rowCash] }, []) === sheetFingerprint({ ...base, rows: [{ ...rowCash }], incomeByMethod: { cash: 100, qi: 0, byCard: [] } }, []),
       sheetFingerprint({ ...base, rows: [rowCash] }, []) === sheetFingerprint({ ...base, rows: [{ ...rowCash, qiCard: "أ" }] }, [])],
      [true, false]);
  }

  await q(`INSERT INTO branches (id,name) VALUES ($1,$2),($3,$4) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`, [BG, `${MARK} بغداد`, DQ, `${MARK} ذي قار`]);
  await seedChartOfAccounts();
  for (const [id, role] of [[ADMIN, "admin"], [RECV, "reception"], [ACC, "accountant"]] as const) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_patients,can_view_payments,can_add_payments,can_add_patients)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true,true,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids, is_active=true,
               can_view_patients=true, can_view_payments=true, can_add_payments=true, can_add_patients=true`,
      [id, `qi_u${id}`, `u${id}`, role, BG, JSON.stringify(role === "admin" ? [BG, DQ] : [BG])]);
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
    // ══ أ. البطاقات ══
    console.log("\n── أ. البطاقات ──");
    same("أ١. **الموظّفُ لا يضيف بطاقة** — ٤٠٣ ولا صفّ",
      [(await http("POST", "/api/qi-cards", S.recv, { label: `${MARK} 1`, branchIds: [BG] })).status,
       (await q(`SELECT count(*)::int n FROM qi_cards WHERE label LIKE $1`, [`${MARK}%`]))[0].n], [403, 0]);
    same("أ٢. واسمٌ فارغ أو فروعٌ تالفة ٤٠٠",
      [(await http("POST", "/api/qi-cards", S.admin, { label: "  ", branchIds: [BG] })).status,
       (await http("POST", "/api/qi-cards", S.admin, { label: `${MARK} x`, branchIds: ["a"] })).status], [400, 400]);
    const c1 = await http("POST", "/api/qi-cards", S.admin, { label: `${MARK} 2009`, branchIds: [BG, BG] });
    const c2 = await http("POST", "/api/qi-cards", S.admin, { label: `${MARK} 4325`, branchIds: [DQ] });
    const c3 = await http("POST", "/api/qi-cards", S.admin, { label: `${MARK} قديمة`, branchIds: [BG] });
    same("أ٣. **المسؤولُ يضيف** — والفروعُ بلا تكرار", [c1.status, c1.body?.branchIds, c1.body?.active], [200, [BG], true]);
    const K1 = Number(c1.body.id), K2 = Number(c2.body.id), K3 = Number(c3.body.id);
    const ren = await http("PATCH", `/api/qi-cards/${K1}`, S.admin, { label: `${MARK} 2009 بغداد` });
    same("أ٤. **ويعدّل الاسمَ** بسطر تدقيقٍ بالقديم والجديد",
      [ren.status, ren.body?.label,
       (await q(`SELECT old_values::jsonb->>'label' o, new_values::jsonb->>'label' n FROM audit_log WHERE entity_type='qi_card' AND entity_id=$1 AND action='update'`, [K1]))[0]],
      [200, `${MARK} 2009 بغداد`, { o: `${MARK} 2009`, n: `${MARK} 2009 بغداد` }]);
    same("أ٥. والموظّفُ لا يعدّل — ٤٠٣", (await http("PATCH", `/api/qi-cards/${K1}`, S.recv, { label: "x" })).status, 403);
    same("أ٦. **الإيقاف**: الموظّفُ لا يرى الموقوفة، والمسؤولُ يراها بـ«all»",
      [(await http("PATCH", `/api/qi-cards/${K3}`, S.admin, { active: false })).status,
       ((await http("GET", "/api/qi-cards", S.recv)).body as any[]).some((c) => c.id === K3),
       ((await http("GET", "/api/qi-cards?all=1", S.recv)).body as any[]).some((c) => c.id === K3),
       ((await http("GET", "/api/qi-cards?all=1", S.admin)).body as any[]).some((c) => c.id === K3)],
      [200, false, false, true]);

    // ══ ب. ختمُ الدفعة ══
    console.log("\n── ب. ختمُ الدفعة ──");
    const pay = (s: any, patientId: number, amount: number, extra: any = {}) =>
      http("POST", "/api/payments", s, { patientId, branchId: BG, amount, paymentTreatmentType: LIMB, ...extra });
    const p1 = await mkPatient("علي", "prosthetic");
    const cash = await pay(S.recv, p1, 100_000);
    const qi = await pay(S.recv, p1, 250_000, { qiCardId: K1 });
    const qiStr = await pay(S.recv, p1, 50_000, { qiCardId: String(K2) });
    const rows = await q(`SELECT amount, qi_card_id FROM payments WHERE patient_id=$1 ORDER BY id`, [p1]);
    same("ب١. **«إضافة دفعة»: النقدُ بلا بطاقة، والمعلَّمةُ ببطاقتها** (رقماً أو نصّاً)",
      [cash.status, qi.status, qiStr.status, rows.map((r: any) => [Number(r.amount), r.qi_card_id])],
      [201, 201, 201, [[100_000, null], [250_000, K1], [50_000, K2]]]);
    const before = (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1`, [p1]))[0].n;
    const off = await pay(S.recv, p1, 70_000, { qiCardId: K3 });
    const bad = await pay(S.recv, p1, 70_000, { qiCardId: "abc" });
    const none = await pay(S.recv, p1, 70_000, { qiCardId: 999999 });
    const after = (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1`, [p1]))[0].n;
    same("ب٢. **البطاقةُ الموقوفة أو التالفة أو المجهولة ⟵ ٤٠٠ بنصّها ولا صفّ**",
      [off.status, bad.status, none.status, typeof off.body?.message === "string" && off.body.message.includes("الكي كارت"), after === before],
      [400, 400, 400, true, true]);
    const p2 = await mkPatient("علاج", "physiotherapy");
    const ns = await http("POST", `/api/patients/${p2}/new-service`, S.recv, {
      serviceType: "additional_therapy", serviceCost: 440_000, initialPayment: 440_000, qiCardId: K1,
      treatmentEntries: [{ treatmentType: "روبوت", sessionCount: 4 }, { treatmentType: "أجهزة علاج طبيعي", sessionCount: 4 }] });
    const nsRows = await q(`SELECT amount, qi_card_id FROM payments WHERE patient_id=$1 AND amount > 0 ORDER BY id`, [p2]);
    same("ب٣. **«خدمة جديدة» يقسمها الخادمُ صفّين — وكلاهما بالبطاقة**",
      [ns.status < 300, nsRows.length, nsRows.every((r: any) => r.qi_card_id === K1)], [true, 2, true]);
    const gift = await http("POST", "/api/payments", S.admin, {
      patientId: p2, branchId: BG, amount: 0, isFreeSessions: true, qiCardId: K1, paymentTreatmentType: "روبوت", sessionCount: 2 });
    const giftRow = (await q(`SELECT qi_card_id FROM payments WHERE patient_id=$1 AND amount = 0 ORDER BY id DESC LIMIT 1`, [p2]))[0];
    same("ب٤. **صفُّ الهدية بلا مبلغ لا بطاقةَ له** ولو أُرسلت", [gift.status, giftRow ? giftRow.qi_card_id : "no-row"], [201, null]);

    // ══ ج. الدفتر ══
    console.log("\n── ج. الدفتر ──");
    const TODAY = baghdadTodayYmd();
    await http("POST", "/api/cash-book/opening", S.admin, { branchId: BG, book: "devices", openingDate: TODAY, cash: 0, ratio: 0 });
    await q(`UPDATE system_users SET can_add_expenses=true WHERE id=$1`, [ACC]);
    const sh = await http("GET", `/api/cash-book?book=devices&date=${TODAY}`, S.acc);
    const pr = (sh.body?.rows ?? []).filter((r: any) => r.source === "payment" && [100_000, 250_000, 50_000].includes(r.amount));
    same("ج١. **اسمُ البطاقة على سطرها، والنقدُ بلا اسم**",
      [sh.status, pr.map((r: any) => [r.amount, r.qiCard ?? null])],
      [200, [[100_000, null], [250_000, `${MARK} 2009 بغداد`], [50_000, `${MARK} 4325`]]]);
    const m = sh.body?.incomeByMethod;
    same("ج٢. **الوارد مفصَّلاً**: النقدُ = الوارد − الكي كارت، ولكلّ بطاقة مجموعُها",
      [m?.cash + m?.qi === sh.body?.totals.income, m?.qi, m?.byCard?.find((c: any) => c.label === `${MARK} 2009 بغداد`)?.amount],
      [true, 300_000, 250_000]);
    same("ج٣. **والمجموعُ والمتبقّي كما كانا** — الكي كارت واردٌ (قرارُ المالك)",
      sh.body?.totals.income >= 400_000, true);
  } finally {
    await cleanup().catch((e) => console.error("cleanup failed", e));
    httpServer.close();
    await pool.end();
  }
  if (failures) { console.log(`\n❌ ${failures} فحص فشل`); process.exit(1); }
  console.log("\n✅ كل فحوص الكي كارت نجحت");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
