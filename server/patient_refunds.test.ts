// **«طلب استرجاع مبلغ لمريض» و«نسبة مستشفى العين» التلقائية** (طلبُ المالك ٢٠٢٦-١١-٠٥، ترحيلا ١٩١ و١٩٢، §4.fz) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:patient-refunds`.
//
//   • **أ**: القواعدُ الخالصة — سلسلةُ العزل والخصمُ المؤجَّل، واقتراحُ تخفيض الكلفة، ومَن يطلب، وبصمةُ الورقة لا تتغيّر بانتقال الاسترجاع.
//   • **ب**: المفتاح — يشعله المسؤولُ فيطلب حاملُه، ويُفعَّل له تنبيهُ القرار مرّةً.
//   • **ج**: الطلب — بلا مفتاح ٤٠٣، والحدُّ صافي المدفوع بعد المعلَّق، والتفصيلُ إلزاميّ، والمكرّرُ وحده يُردّ، وتنبيهُ المسؤول مقروءاً.
//   • **د**: الاعتماد للمسؤول وحده — يُسأل في ذي قار عن نسبة المستشفى، ويكتب دفعةً سالبةً بيوم الاعتماد، وتنقص كلفةُ الحالة بقراره،
//     والسندُ لطالبه، ولا اعتمادَ مرّتين ولو تزامنت الضغطتان، ولا لملفٍّ في السلّة، ولا فوق ما دُفع الآن.
//   • **هـ**: الرفض بسببٍ والاسترجاعُ المباشر للمسؤول.
//   • **و**: العزلُ التلقائيّ — صفُّ مصروفٍ لكلّ دفترٍ ويوم، والاسترجاعُ المخصوم يُحمل على الغد، وغيرُ المخصوم لا يمسّه، والدفعةُ لماضٍ تُرى،
//     وما قبل يوم البدء لا يُمسّ، ولا زرّ، والاسترجاعُ سطرٌ في الصادر والمجموعُ كما كان، ولا «فرق» في تدقيق المساعد.
//   • **ز**: مربّعُ «نسبة مستشفى العين» وطلبُ التسليم — في دفتر العلاج الطبيعي وحده، ولا يُسلََّم فوق المتبقّي، والاعتمادُ ينقص المربّع لا القاصة.
//   • **ح**: الحذفُ النهائيّ والدمج يحملان طلبَ الاسترجاع.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

function ymdShift(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const TODAY = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const START = ymdShift(TODAY, -3), D1 = ymdShift(TODAY, -2), D2 = ymdShift(TODAY, -1), PRE = ymdShift(TODAY, -4);
//  **يومُ البدء قبل اليوم في الاختبار وحده** — قبل أيّ استيرادٍ يقرأ `@shared/hospital_ratio`.
process.env.HOSPITAL_AUTO_START_TEST = START;
//  قاصةُ ذمّة المستشفى (§4.jd) تُوقف العزلَ التلقائيّ من يوم بدئها — وهذه الحزمةُ تختبر العزلَ نفسَه، فيومُ بدء الذمّة بعيدٌ هنا.
process.env.HOSPITAL_CUSTODY_START_TEST = "2099-01-01";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6886;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-الاسترجاع-والمستشفى";
const DQ = 9616, BG = 9617;
const ADMIN = 9624, RECV = 9625, ACC = 9626, RECV2 = 9627, MGR_BG = 9628;
const USERS = [ADMIN, RECV, ACC, RECV2, MGR_BG];
const BRANCHES = [DQ, BG];

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: DQ, accessibleBranches: BRANCHES, displayName: "المسؤول", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "زينب", permissions: {} },
  acc: { userId: ACC, role: "accountant", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "المحاسب", permissions: {} },
  recv2: { userId: RECV2, role: "reception", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "هند", permissions: {} },
  mgrBg: { userId: MGR_BG, role: "branch_manager", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "مدير بغداد", permissions: {} },
};

async function main() {
  const express = (await import("express")).default;
  const { createServer } = await import("http");
  const { pool, db } = await import("./db");
  const { registerRoutes } = await import("./routes");
  const { storage } = await import("./storage");
  const hospital = await import("./hospital_ratio/store");
  const { cashBookPeriod } = await import("./cash_book/store");
  const { sheetFingerprint } = await import("./cash_book/prints");
  const { hospitalSeries, HOSPITAL_AUTO_START, HOSPITAL_AUTO_START_DEFAULT, hospitalAutoApplies } = await import("@shared/hospital_ratio");
  const { canRequestRefund, defaultReduceCost, parseReturnedSessions, suggestReturnedSessions, returnedSessionsLine } = await import("@shared/patient_refunds");
  const { resolvePurchasedSessions } = await import("@shared/pricing");
  const refundStore = await import("./patient_refunds/store");
  const { eligibleStaffEvents, staffEventDeliverable } = await import("@shared/staff_notifications");

  const q = async <T = any>(text: string, params: any[] = []): Promise<T[]> => (await pool.query(text, params)).rows as T[];
  const http = async (method: string, path: string, session: any, body?: any) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { "content-type": "application/json", "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, body: json };
  };
  const pids: number[] = [];
  async function mkPatient(label: string, cases: { type: string; cost: number }[], branch = DQ) {
    const total = cases.reduce((s, c) => s + c.cost, 0);
    const [p] = await q<{ id: number }>(
      `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification)
       VALUES ($1,'07709998877',$2,'40','172','78','حالة',$3,$4,'new') RETURNING id`, [`${MARK} ${label}`, MARK, branch, total]);
    pids.push(Number(p.id));
    const caseIds: Record<string, number> = {};
    for (const c of cases) {
      const [r] = await q<{ id: number }>(`INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
         VALUES ($1,$2,$3,$4,'manual','active') RETURNING id`, [p.id, branch, c.type, c.cost]);
      caseIds[c.type] = Number(r.id);
    }
    return { id: Number(p.id), cases: caseIds };
  }
  /** دفعةٌ بيوم بغداد (الظهر) — لأيّامٍ ماضية يُختبر عليها العزل. */
  const payOn = (patientId: number, caseId: number, amount: number, day: string, tag = "علاج طبيعي", branch = DQ) =>
    q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, notes, date)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamp) RETURNING id`, [patientId, branch, amount, caseId, tag, MARK, `${day} 09:00:00`]);
  const hospitalRows = (book: "physio" | "prosthetic") => q<{ day: string; amount: number; created_by: string }>(
    `SELECT expense_date::text AS day, amount, created_by FROM expenses WHERE branch_id=$1 AND category='hospital_percentage' AND section=$2 ORDER BY expense_date, id`, [DQ, book]);
  const outbox = (ev: string) => q(`SELECT text, link_path, exclude_user_id, target_user_ids FROM staff_notification_outbox
      WHERE event_type = $1 AND (text LIKE $2 OR target_user_ids && $3::int[]) ORDER BY id`, [ev, `%${MARK}%`, USERS]);

  async function cleanup() {
    await q(`DELETE FROM staff_notification_outbox WHERE event_type IN ('refund_request_pending','refund_request_decided','hospital_delivery_pending','hospital_delivery_decided') AND (text LIKE $1 OR target_user_ids && $2::int[] OR text LIKE '%مستشفى العين%')`, [`%${MARK}%`, USERS]);
    await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [USERS]);
    await q(`DELETE FROM hospital_ratio_deliveries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM patient_refund_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    for (const id of (await q<{ id: number }>(`SELECT id FROM patients WHERE referral_source = $1`, [MARK])).map((r) => Number(r.id))) {
      await storage.deletePatient(id).catch((e: any) => console.error("cleanup", id, e?.message));
    }
    await q(`DELETE FROM expenses WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM cash_book_entries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM cash_book_openings WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM audit_log WHERE branch_id = ANY($1::int[]) OR (entity_type = 'system_user' AND entity_id = ANY($2::int[]))`, [BRANCHES, USERS]);
  }

  await q(`INSERT INTO branches (id, name) VALUES ($1,$2),($3,$4) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
    [DQ, `${MARK} ذي قار`, BG, `${MARK} بغداد`]);
  for (const [id, role, br, viewPay] of [[ADMIN, "admin", DQ, true], [RECV, "reception", DQ, true], [ACC, "accountant", DQ, true],
    [RECV2, "reception", DQ, false], [MGR_BG, "branch_manager", BG, true]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_request_refund,can_view_payments)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,false,$7)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, can_request_refund=false, can_view_payments=EXCLUDED.can_view_payments, display_name=EXCLUDED.display_name`,
      [id, `pr_u${id}`, (S as any)[Object.keys(S).find((k) => (S as any)[k].userId === id)!].displayName, role, br,
       JSON.stringify(role === "admin" ? BRANCHES : [br]), viewPay]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => {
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
    // ══ أ. القواعد ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── أ. القواعد ──");
    same("أ١. يومُ البدء الحقيقيّ غداً (٢٠٢٦-١١-٠٦)، والاختبارُ وحده يقدّمه", [HOSPITAL_AUTO_START_DEFAULT, HOSPITAL_AUTO_START, hospitalAutoApplies(PRE)], ["2026-11-06", START, false]);
    const ser = hospitalSeries([
      { day: "a", positive: 700_000, deducted: 0 }, { day: "b", positive: 100_000, deducted: 300_000 },
      { day: "c", positive: 150_000, deducted: 0 }, { day: "d", positive: 300_000, deducted: 0 },
    ], 10);
    same("أ٢. **الخصمُ يُحمل على الغد** ولا مصروفَ سالب: ٧٠ ⟵ (١٠−٣٠) صفرٌ ويُحمل ٢٠ ⟵ (١٥−٢٠) صفرٌ ويُحمل ٥ ⟵ ٣٠−٥ = ٢٥",
      ser.map((r) => [r.amount, r.carriedIn, r.carriedOut]), [[70_000, 0, 0], [0, 0, 20_000], [0, 20_000, 5_000], [25_000, 5_000, 0]]);
    same("أ٣. **مجموعُ العزل عُشرُ الصافي** متى استُوفي المؤجَّل (٧٠٠+١٠٠−٣٠٠+١٥٠+٣٠٠ = ٩٥٠ ⟵ ٩٥)", ser.reduce((t, r) => t + r.amount, 0), 95_000);
    same("أ٤. اقتراحُ تخفيض الكلفة: أوقف العلاج/جهازٌ لم يُصنع نعم، ودفعٌ زائد وغيرُه لا",
      ["stopped_treatment", "device_not_made", "overpaid", "other"].map(defaultReduceCost), [true, true, false, false]);
    same("أ٥. مَن يطلب: المسؤولُ وحاملُ المفتاح وحدهما",
      [canRequestRefund({ isAdmin: true }), canRequestRefund({ permissions: { canRequestRefund: true } }), canRequestRefund({ permissions: {} })], [true, true, false]);
    //  بصمةُ الورقة: الاسترجاعُ في الصادر لا يغيّرها عن ورقةٍ طُبعت والاسترجاعُ سالبٌ في الوارد.
    const legacy = { branch: { id: 1 }, book: "physio", day: "x", opening: null, ratio: null, reserves: null,
      rows: [{ source: "payment", id: 5, column: "income", amount: 100, note: "دفعة: أ", category: null, at: "2026-01-01T08:00:00Z" },
        { source: "payment", id: 6, column: "income", amount: -30, note: "دفعة: ب", category: null, at: "2026-01-01T09:00:00Z" },
        { source: "expense", id: 9, column: "expense", amount: 10, note: "كهرباء", category: "utilities", at: "2026-01-01T07:00:00Z" }],
      totals: { income: 70, outflow: 10, dayNet: 60, prevRemaining: 0, remaining: 60 } };
    const moved = { ...legacy, refundTotal: 30,
      rows: [legacy.rows[0], { source: "expense", id: 9, column: "expense", amount: 10, note: "كهرباء", category: "utilities", at: "2026-01-01T07:00:00Z" },
        { source: "payment", id: 6, column: "expense", kind: "refund", amount: 30, note: "استرجاع: ب", legacyNote: "دفعة: ب", category: null, at: "2026-01-01T09:00:00Z" }],
      totals: { income: 100, outflow: 40, dayNet: 60, prevRemaining: 0, remaining: 60 } };
    same("أ٦. **بصمةُ ما طُبع لا تتغيّر** بانتقال الاسترجاع إلى الصادر — فلا «عُدّلت بعد الطباعة» بلا تغيير",
      sheetFingerprint(moved, []) === sheetFingerprint(legacy, []), true);

    // ══ تمهيد: بدايةُ الدفترين قبل يوم البدء، وسطرُ نسبةٍ قديمٌ بالزرّ قبله ═══════════════════════════
    for (const book of ["devices", "physio"]) {
      await http("POST", "/api/cash-book/opening", S.admin, { branchId: DQ, book, openingDate: PRE, cash: 1_000_000 });
    }
    await q(`INSERT INTO expenses (branch_id, category, section, description, amount, expense_date, payment_method, created_by)
             VALUES ($1,'hospital_percentage','physio','نسبة المستشفى 10٪ من وارد اليوم',12345,$2,'نقدي',$3)`, [DQ, PRE, String(ADMIN)]);

    const A = await mkPatient("أحمد", [{ type: "physiotherapy", cost: 700_000 }]);
    const B = await mkPatient("باقر", [{ type: "prosthetic", cost: 2_000_000 }]);
    const C = await mkPatient("كرار", [{ type: "physiotherapy", cost: 100_000 }]);
    await payOn(A.id, A.cases.physiotherapy, 700_000, D1);
    await payOn(B.id, B.cases.prosthetic, 200_000, D2, "أطراف صناعية");
    await payOn(C.id, C.cases.physiotherapy, 100_000, TODAY);

    // ══ ب. المفتاح ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── ب. المفتاح ──");
    same("ب١. **بلا مفتاح ⟵ ٤٠٣** للنافذة والطلب",
      [(await http("GET", `/api/patients/${A.id}/refund-options`, S.recv)).status,
       (await http("POST", "/api/patient-refunds", S.recv, { patientId: A.id, caseId: A.cases.physiotherapy, amount: 1000, reason: "overpaid", detail: "تجربة" })).status],
      [403, 403]);
    const p1 = await http("PATCH", `/api/admin/users/${RECV}`, S.admin, { canRequestRefund: true });
    same("ب٢. المسؤولُ يشعله ⟵ ٢٠٠، ويُفعَّل له تنبيهُ القرار، وسطرُ تدقيقٍ على الحساب",
      [p1.status, (await q(`SELECT 1 FROM staff_notification_prefs WHERE user_id=$1 AND event_type='refund_request_decided'`, [RECV])).length,
       (await q(`SELECT 1 FROM audit_log WHERE entity_type='system_user' AND entity_id=$1 AND new_values::text LIKE '%canRequestRefund%'`, [RECV])).length > 0],
      [200, 1, true]);

    // ══ ج. الطلب ═══════════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. الطلب ──");
    const opts = await http("GET", `/api/patients/${A.id}/refund-options`, S.recv);
    same("ج١. النافذة: القسمُ بصافي ما دُفع والمتاح، وفي ذي قار سؤالُ النسبة",
      [opts.status, opts.body?.cases?.[0]?.netPaid, opts.body?.cases?.[0]?.available, opts.body?.askHospital, opts.body?.cases?.[0]?.suggestDeductHospital],
      [200, 700_000, 700_000, true, true]);
    //  «كم جلسةً تُرجَع» إلزاميّةٌ للعلاج الطبيعي منذ ترحيل ١٩٣ — والأقسامُ أعلاه بلا جلساتٍ مسجَّلة، فصفرٌ صادق.
    const ask = (s: any, body: any) => http("POST", "/api/patient-refunds", s, { sessionsReturned: [], ...body });
    const base = { patientId: A.id, caseId: A.cases.physiotherapy, reason: "stopped_treatment", detail: "حضر ٤ جلسات من ١٠ وسافر" };
    same("ج٢. فوق المدفوع ⟵ ٤٠٩ · بلا تفصيل ⟵ ٤٠٠ · بلا سبب ⟵ ٤٠٠ · قسمٌ ليس للمريض ⟵ ٤٠٩",
      [(await ask(S.recv, { ...base, amount: 800_000 })).status, (await ask(S.recv, { ...base, amount: 1000, detail: "x" })).status,
       (await ask(S.recv, { ...base, amount: 1000, reason: "nope" })).status, (await ask(S.recv, { ...base, caseId: B.cases.prosthetic, amount: 1000 })).status],
      [409, 400, 400, 409]);
    const r1 = await ask(S.recv, { ...base, amount: 300_000 });
    same("ج٣. **الطلب ⟵ ٢٠١ معلَّقاً** ولا دفعةَ تُكتب، والبطاقةُ بالكلمات وما يبقى",
      [r1.status, r1.body?.status, r1.body?.amountWords, r1.body?.netAfter, (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1 AND amount<0`, [A.id]))[0].n],
      [201, "pending", "ثلاثمئة ألف دينار", 400_000, 0]);
    same("ج٤. **المكرّرُ وحده يُردّ** — والطلبُ الثاني بتفصيلٍ آخر يُقبل، والثالثُ فوق المتاح بعد المعلَّق ⟵ ٤٠٩",
      [(await ask(S.recv, { ...base, amount: 300_000 })).status, (await ask(S.recv, { ...base, amount: 350_000, detail: "تجربةٌ ثانية للرفض" })).status,
       (await ask(S.recv, { ...base, amount: 60_000, detail: "ثالثٌ فوق المتاح" })).status],
      [409, 201, 409]);
    const pend = await outbox("refund_request_pending");
    check(pend.length === 2 && pend[0].text.includes("أحمد") && pend[0].text.includes("300,000") && pend[0].text.includes("ثلاثمئة ألف دينار")
      && pend[0].text.includes("أوقف العلاج") && pend[0].link_path === "/payment-corrections#refunds" && pend[0].exclude_user_id === RECV,
      "ج٥. **تنبيهُ المسؤول مقروءاً**: المريضُ والمبلغُ رقماً وكلمات والسبب، ورابطُه إلى قسم الاسترجاع", JSON.stringify(pend[0]));

    // ══ د. الاعتماد ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── د. الاعتماد ──");
    const id1 = r1.body.id;
    same("د١. **لغير المسؤول ⟵ ٤٠٣**، والعدّادُ للمسؤول وحده",
      [(await http("POST", `/api/patient-refunds/${id1}/approve`, S.recv, { deductHospital: true })).status,
       (await http("GET", "/api/patient-refunds/pending-count", S.recv)).status, (await http("GET", "/api/patient-refunds/pending-count", S.admin)).body?.count],
      [403, 403, 2]);
    same("د٢. **في ذي قار يُسأل المسؤول**: بلا جواب نسبة المستشفى ⟵ ٤٠٠ ولا يتغيّر شيء",
      [(await http("POST", `/api/patient-refunds/${id1}/approve`, S.admin, {})).status, (await q(`SELECT status FROM patient_refund_requests WHERE id=$1`, [id1]))[0].status],
      [400, "pending"]);
    const [ap1, ap2] = await Promise.all([
      http("POST", `/api/patient-refunds/${id1}/approve`, S.admin, { deductHospital: true, reduceCost: true }),
      http("POST", `/api/patient-refunds/${id1}/approve`, S.admin, { deductHospital: true, reduceCost: true }),
    ]);
    same("د٣. **ضغطتان معاً ⟵ واحدةٌ تنجح** والأخرى ٤٠٩", [ap1.status, ap2.status].sort(), [200, 409]);
    const refundPays = await q(`SELECT id, amount, branch_id, case_id, payment_treatment_type, (date + interval '3 hours')::date::text AS day FROM payments WHERE patient_id=$1 AND amount<0`, [A.id]);
    const reqRow = (await q(`SELECT * FROM patient_refund_requests WHERE id=$1`, [id1]))[0];
    same("د٤. **دفعةٌ سالبةٌ واحدة بيوم الاعتماد** في فرع الطلب وقسمه، ومربوطةٌ بالطلب، وقرارا المسؤول محفوظان",
      [refundPays.length, refundPays[0]?.amount, refundPays[0]?.branch_id, refundPays[0]?.case_id, refundPays[0]?.payment_treatment_type, refundPays[0]?.day,
       reqRow.payment_id === refundPays[0]?.id, reqRow.deduct_hospital, reqRow.reduce_cost, reqRow.cost_before, reqRow.cost_after],
      [1, -300_000, DQ, A.cases.physiotherapy, "علاج طبيعي", TODAY, true, true, true, 700_000, 400_000]);
    same("د٥. **كلفةُ الحالة نقصت بقراره** (٧٠٠ ⟵ ٤٠٠) والكلّيةُ معها، وقيدٌ في دفتر الكلف",
      [(await q(`SELECT cost FROM patient_cases WHERE id=$1`, [A.cases.physiotherapy]))[0].cost, (await q(`SELECT total_cost FROM patients WHERE id=$1`, [A.id]))[0].total_cost,
       (await q(`SELECT amount FROM cost_entries WHERE patient_id=$1 AND source='refund_cost_reduction'`, [A.id])).map((r: any) => r.amount)],
      [400_000, 400_000, [-300_000]]);
    const dec = await outbox("refund_request_decided");
    check(dec.length === 1 && dec[0].target_user_ids?.[0] === RECV && dec[0].text.includes(`«استمارة استرداد مبلغ» رقم ${id1}`) && dec[0].text.includes("300,000"),
      "د٦. **تنبيهُ الطالب** برقم الاستمارة ليطبعها (§4.gi)، وموجَّهٌ إليه وحده", JSON.stringify(dec));
    same("د٧. سطرا تدقيق: دفعةُ الاسترجاع والاعتماد",
      (await q(`SELECT entity_type, action FROM audit_log WHERE branch_id=$1 AND (entity_type='payment' OR (entity_type='patient_refund_request' AND entity_id=$2)) ORDER BY id`, [DQ, id1]))
        .map((r: any) => `${r.entity_type}:${r.action}`), ["patient_refund_request:create", "payment:create", "patient_refund_request:approve"]);
    same("د٨. **السند**: لطالبه ٢٠٠، ولمن لا يرى الدفعات ٤٠٣، وللمسؤول ٢٠٠ بالكلمات",
      [(await http("GET", `/api/patient-refunds/${id1}`, S.recv)).status, (await http("GET", `/api/patient-refunds/${id1}`, S.recv2)).status,
       (await http("GET", `/api/patient-refunds/${id1}`, S.admin)).body?.amountWords], [200, 403, "ثلاثمئة ألف دينار"]);
    //  فوق ما دُفع الآن: الطلبُ الثاني (٣٥٠ ألف) والصافي صار ٤٠٠ ألف — فيُقبل؛ ونُنقص الصافي أوّلاً بدفعةٍ سالبةٍ أخرى ليصير ٣٠٠ ألف.
    const id2 = (await q(`SELECT id FROM patient_refund_requests WHERE patient_id=$1 AND status='pending'`, [A.id]))[0].id;
    await payOn(A.id, A.cases.physiotherapy, -100_000, TODAY);
    same("د٩. **لا اعتمادَ فوق صافي ما دُفع الآن** (٣٥٠ ألف وصافيه ٣٠٠ ألف) ⟵ ٤٠٩ ويبقى معلَّقاً",
      [(await http("POST", `/api/patient-refunds/${id2}/approve`, S.admin, { deductHospital: true })).status, (await q(`SELECT status FROM patient_refund_requests WHERE id=$1`, [id2]))[0].status],
      [409, "pending"]);
    await q(`DELETE FROM payments WHERE patient_id=$1 AND amount=-100000`, [A.id]);
    //  ملفٌّ في السلّة.
    const T = await mkPatient("تحسين", [{ type: "physiotherapy", cost: 200_000 }]);
    await payOn(T.id, T.cases.physiotherapy, 200_000, PRE);  //  قبل يوم البدء — فلا يدخل عزلَ المربّع.
    const rt = await ask(S.recv, { patientId: T.id, caseId: T.cases.physiotherapy, amount: 50_000, reason: "overpaid", detail: "دفع مرّتين" });
    const trash = await import("./patients/trash_store");
    const actor: any = { userId: ADMIN, isAdmin: true, role: "admin", displayName: "المسؤول", scope: null, permissions: {} };
    await trash.softDeletePatient({ patientId: T.id, reason: MARK, actor });
    same("د١٠. **ملفٌّ في السلّة لا يُسترجع له** ⟵ ٤٠٩ ويبقى معلَّقاً",
      [rt.status, (await http("POST", `/api/patient-refunds/${rt.body.id}/approve`, S.admin, { deductHospital: false })).status,
       (await q(`SELECT status FROM patient_refund_requests WHERE id=$1`, [rt.body.id]))[0].status], [201, 409, "pending"]);
    await trash.restorePatient({ patientId: T.id, actor });
    await q(`UPDATE patient_refund_requests SET status='rejected' WHERE id=$1`, [rt.body.id]);

    // ══ هـ. الرفض والاسترجاعُ المباشر ═══════════════════════════════════════════════════════════
    console.log("\n── هـ. الرفض والمباشر ──");
    same("هـ١. الرفضُ بلا سبب ⟵ ٤٠٠، وبسببٍ ⟵ ٢٠٠ ولا دفعة، والسببُ يصل الطالب",
      [(await http("POST", `/api/patient-refunds/${id2}/reject`, S.admin, { note: "" })).status,
       (await http("POST", `/api/patient-refunds/${id2}/reject`, S.admin, { note: "المبلغ غير صحيح" })).status,
       (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1 AND amount<0`, [A.id]))[0].n,
       (await outbox("refund_request_decided")).some((r: any) => r.text.includes("رُفض") && r.text.includes("المبلغ غير صحيح"))],
      [400, 200, 1, true]);
    const direct = await ask(S.admin, { patientId: B.id, caseId: B.cases.prosthetic, amount: 100_000, reason: "overpaid", detail: "زيادة في الدفع",
      deductHospital: false, reduceCost: false });
    same("هـ٢. **المسؤولُ يسترجع مباشرةً** ⟵ ٢٠١ معتمداً بقراريه، والكلفةُ كما هي، ولا تنبيهَ له",
      [direct.status, direct.body?.status, direct.body?.deductHospital, (await q(`SELECT cost FROM patient_cases WHERE id=$1`, [B.cases.prosthetic]))[0].cost,
       (await outbox("refund_request_pending")).length], [201, "approved", false, 2_000_000, 3]);
    same("هـ٣. ملفُّ المريض يعرض طلباتِه بحالها", (await http("GET", `/api/patients/${A.id}/refunds`, S.recv)).body?.map((r: any) => r.status), ["rejected", "approved"]);

    // ══ و. العزلُ التلقائيّ ═════════════════════════════════════════════════════════════════════
    console.log("\n── و. العزل التلقائيّ ──");
    const sheetOf = async (book: string, day = TODAY, s: any = S.acc) => (await http("GET", `/api/cash-book?branchId=${DQ}&book=${book}&date=${day}`, s)).body;
    const phys = await sheetOf("physio");
    same("و١. **صفُّ مصروفٍ لكلّ دفترٍ ويوم** يكتبه الخادم: العلاج ٧٠ ألفاً يومَ دفع أحمد، واليومَ (١٠ − ٣٠ خصم) لا شيء، والأطراف ٢٠ ألفاً",
      [(await hospitalRows("physio")).map((r) => [r.day, r.amount]), (await hospitalRows("prosthetic")).map((r) => [r.day, r.amount])],
      [[[PRE, 12345], [D1, 70_000]], [[D2, 20_000]]]);
    same("و٢. **وما قبل يوم البدء لا يُمسّ** — سطرُ الزرّ القديم بمبلغه وكاتبه", (await hospitalRows("physio"))[0].created_by, String(ADMIN));
    const box = phys?.hospitalBox;
    same("و٣. **المربّع**: عزلُ العلاج والأطراف اليوم صفر، وخصمُ الاسترجاع ٣٠ ألفاً، والمتبقّي من أمس ٩٠ ألفاً، والمؤجَّلُ ٢٠ ألفاً",
      [box?.books?.map((b: any) => [b.book, b.amount]), box?.deductionToday, box?.prev, box?.today, box?.remaining, box?.deferred],
      [[["devices", 0], ["physio", 0]], 30_000, 90_000, 0, 90_000, 20_000]);
    check(!(await sheetOf("devices"))?.hospitalBox, "و٤. والمربّعُ في دفتر «علاج طبيعي» وحده");
    same("و٥. **الاسترجاعُ سطرٌ أحمر في الصادر** بمبلغه موجباً، والوارد ١٠٠ ألف، ومجموعُ اليوم كما كان (١٠٠ − ٣٠٠)",
      [phys.rows.filter((r: any) => r.kind === "refund").map((r: any) => [r.column, r.amount, r.note.startsWith("استرجاع: ")]), phys.totals.income, phys.totals.dayNet, phys.refundTotal],
      [[["expense", 300_000, true]], 100_000, -200_000, 300_000]);
    //  يومٌ فيه وارد (D1) — فبلا هذا الحارس كان الزرُّ القديم يكتب نسبتَه.
    const btn = await http("POST", "/api/cash-book/ratio", S.admin, { branchId: DQ, book: "physio", date: D1, kind: "hospital_ratio" });
    same("و٦. **لا زرَّ للنسبة** من يوم البدء ⟵ ٤٠٠ برسالة «تُعزل تلقائياً»، ولو كان في اليوم وارد",
      [btn.status, String(btn.body?.error ?? "").includes("تُعزل تلقائياً")], [400, true]);
    //  الاسترجاعُ الذي قال فيه المسؤولُ «لا»: لا يمسّ عزلَ الأطراف (لا وارد اليوم فيها فلا شيء يُخصم ولا يُحمل).
    same("و٧. **الاسترجاعُ غيرُ المخصوم لا يمسّ العزل** — الأطرافُ اليوم بلا خصمٍ ولا مؤجَّل",
      [box?.books?.find((b: any) => b.book === "devices")?.deduction, box?.books?.find((b: any) => b.book === "devices")?.carriedOut], [0, 0]);
    await payOn(A.id, A.cases.physiotherapy, 50_000, D1);
    same("و٨. **دفعةٌ لماضٍ تُرى بلا زرّ** — عزلُ يومها صار ٧٥ ألفاً بعد المطابقة", [await hospital.reconcileBranch(DQ), (await hospitalRows("physio")).map((r) => r.amount)], [1, [12345, 75_000]]);
    same("و٩. والمطابقةُ ثانيةً لا تغيّر شيئاً", await hospital.reconcileBranch(DQ), 0);
    const per = await cashBookPeriod(DQ, "physio", PRE, TODAY);
    same("و١٠. **تدقيقُ المساعد لا يرى «فرقاً» في أيّام العزل** — الفرقُ الوحيد سطرُ الزرّ القديم قبل البدء",
      (per as any)?.hospitalMismatches?.map((m: any) => m.date), [PRE]);
    //  صفٌّ زائدٌ يُكتب بيدٍ في يوم عزلٍ يُحذف بالمطابقة (صفٌّ واحدٌ لليوم).
    await q(`INSERT INTO expenses (branch_id, category, section, description, amount, expense_date, payment_method, created_by)
             VALUES ($1,'hospital_percentage','physio','يدوي',999,$2,'نقدي','x')`, [DQ, D1]);
    same("و١١. **صفٌّ واحدٌ لليوم** — الزائدُ يُحذف بالمطابقة", [await hospital.reconcileBranch(DQ), (await hospitalRows("physio")).map((r) => r.amount)], [1, [12345, 75_000]]);

    // ══ ز. التسليم للمستشفى ════════════════════════════════════════════════════════════════════
    console.log("\n── ز. التسليم ──");
    const deliver = (s: any, body: any) => http("POST", "/api/hospital-ratio/deliveries", s, body);
    same("ز١. الاستقبالُ لا يطلب ⟵ ٤٠٣ · فرعٌ بلا نسبة ⟵ ٤٠٠",
      [(await deliver(S.recv, { amount: 1000 })).status, (await deliver(S.mgrBg, { amount: 1000 })).status], [403, 400]);
    const dv1 = await deliver(S.acc, { amount: 50_000, note: "تسليم الأسبوع" });
    same("ز٢. **المحاسبُ يطلب** ⟵ ٢٠١ معلَّقاً، والمربّعُ لا ينقص، والطلبُ تحت المربّع",
      [dv1.status, dv1.body?.status, (await sheetOf("physio"))?.hospitalBox?.remaining, (await sheetOf("physio"))?.pendingHospitalDeliveries?.map((p: any) => p.amount)],
      [201, "pending", 95_000, [50_000]]);
    same("ز٣. **لا يُطلب فوق المتاح بعد المعلَّق** (٩٥ − ٥٠ = ٤٥) ⟵ ٤٠٩", (await deliver(S.acc, { amount: 46_000 })).status, 409);
    const hp = await outbox("hospital_delivery_pending");
    check(hp.length === 1 && hp[0].text.includes("50,000") && hp[0].text.includes("خمسون ألف دينار") && hp[0].text.includes("95,000") && hp[0].link_path === "/payment-corrections#hospital",
      "ز٤. **تنبيهُ المسؤول**: المبلغُ رقماً وكلمات والمتبقّي الآن وبعده", JSON.stringify(hp));
    same("ز٥. الاعتمادُ للمسؤول وحده ⟵ ٤٠٣", (await http("POST", `/api/hospital-ratio/deliveries/${dv1.body.id}/approve`, S.acc, {})).status, 403);
    const cashBefore = (await sheetOf("physio")).totals.remaining;
    const apv = await http("POST", `/api/hospital-ratio/deliveries/${dv1.body.id}/approve`, S.admin, {});
    const after = await sheetOf("physio");
    same("ز٦. **الاعتمادُ ينقص المربّعَ اليوم لا القاصة**، ويصل الطالب",
      [apv.status, apv.body?.deliveredOn, after.hospitalBox?.delivered, after.hospitalBox?.remaining, after.totals.remaining === cashBefore,
       (await outbox("hospital_delivery_decided")).some((r: any) => r.target_user_ids?.[0] === ACC && r.text.includes("اعتُمد"))],
      [200, TODAY, 50_000, 45_000, true, true]);
    const dv2 = await deliver(S.acc, { amount: 10_000 });
    same("ز٧. الرفضُ بسبب ⟵ لا يتغيّر شيء، وسجلُّ التسليم للمحاسب بالحالين",
      [(await http("POST", `/api/hospital-ratio/deliveries/${dv2.body.id}/reject`, S.admin, { note: "لم يُسلَّم بعد" })).status,
       (await sheetOf("physio")).hospitalBox?.remaining,
       (await http("GET", "/api/hospital-ratio/deliveries", S.acc)).body?.map((r: any) => [r.amount, r.status])],
      [200, 45_000, [[10_000, "rejected"], [50_000, "approved"]]]);
    same("ز٨. **المسؤولُ يسلّم مباشرةً** ⟵ ٢٠١ معتمداً، ولا فوق المتبقّي ⟵ ٤٠٩",
      [(await deliver(S.admin, { branchId: DQ, amount: 5_000 })).body?.status, (await deliver(S.admin, { branchId: DQ, amount: 41_000 })).status,
       (await sheetOf("physio")).hospitalBox?.remaining], ["approved", 409, 40_000]);

    // ══ ط. حرّاسُ المراجعة ═════════════════════════════════════════════════════════════════════
    console.log("\n── ط. الحرّاس ──");
    //  خطّةُ أقساطٍ نشطة على الحالة: الاسترجاعُ يُردّ — والمسؤولُ المباشرُ لا يترك طلباً يتيماً.
    const I = await mkPatient("إيناس", [{ type: "physiotherapy", cost: 600_000 }]);
    await payOn(I.id, I.cases.physiotherapy, 200_000, D2);
    await q(`INSERT INTO installment_plans (patient_id, branch_id, total_amount, installment_amount, number_of_installments, start_date, status, case_id)
             VALUES ($1,$2,400000,100000,4,$3,'active',$4)`, [I.id, DQ, TODAY, I.cases.physiotherapy]);
    const di = await ask(S.admin, { patientId: I.id, caseId: I.cases.physiotherapy, amount: 50_000, reason: "overpaid", detail: "زيادة",
      deductHospital: false, reduceCost: false });
    same("ط١. **المسؤولُ المباشر يفشل بلا طلبٍ يتيم** — خطّةُ أقساطٍ نشطة ⟵ ٤٠٩، ولا طلبَ ولا دفعةٌ سالبة",
      [di.status, String(di.body?.error ?? di.body?.message ?? "").includes("أقساط"),
       (await q(`SELECT count(*)::int n FROM patient_refund_requests WHERE patient_id=$1`, [I.id]))[0].n,
       (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1 AND amount<0`, [I.id]))[0].n], [409, true, 0, 0]);
    const ri = await ask(S.recv, { patientId: I.id, caseId: I.cases.physiotherapy, amount: 50_000, reason: "overpaid", detail: "زيادة" });
    same("ط٢. **وطلبُ الموظّف يبقى معلَّقاً** حين يُعتمد على خطّةٍ نشطة ⟵ ٤٠٩",
      [ri.status, (await http("POST", `/api/patient-refunds/${ri.body.id}/approve`, S.admin, { deductHospital: false, reduceCost: false })).status,
       (await q(`SELECT status FROM patient_refund_requests WHERE id=$1`, [ri.body.id]))[0].status], [201, 409, "pending"]);
    await q(`UPDATE patient_refund_requests SET status='rejected' WHERE id=$1`, [ri.body.id]);
    await q(`DELETE FROM installment_plans WHERE patient_id=$1`, [I.id]);
    //  دفعةُ الاسترجاع لا تُعدَّل ولا تُحذف — ولا لمسؤول.
    const refundPayId = refundPays[0].id;
    const adminPay = { ...S.admin, permissions: { canEditPayments: true, canDeletePayments: true } };
    same("ط٣. **دفعةُ الاسترجاع لا تُعدَّل ولا تُحذف** (تعديل · معلومات الجلسات · حذف) ⟵ ٤٠٠ والمبلغُ كما هو",
      [(await http("PATCH", `/api/payments/${refundPayId}`, adminPay, { amount: -1000, reason: "تجربة" })).status,
       (await http("PATCH", `/api/payments/${refundPayId}/session-info`, adminPay, { sessionCount: 2 })).status,
       (await http("DELETE", `/api/payments/${refundPayId}`, adminPay, { reason: "تجربة" })).status,
       (await q(`SELECT amount FROM payments WHERE id=$1`, [refundPayId]))[0]?.amount], [400, 400, 400, -300_000]);
    //  صفُّ العزل التلقائيّ لا يُمسّ باليد.
    const autoRow = (await q<{ id: number }>(`SELECT id FROM expenses WHERE branch_id=$1 AND category='hospital_percentage' AND expense_date=$2`, [DQ, D1]))[0];
    same("ط٤. **صفُّ العزل التلقائيّ لا يُعدَّل ولا يُحذف** (الدفترُ وباب المصروفات) ⟵ ٤٠٠ والصفُّ باقٍ",
      [(await http("PATCH", `/api/cash-book/rows/expense/${autoRow.id}`, S.admin, { note: "يدوي" })).status,
       (await http("DELETE", `/api/cash-book/rows/expense/${autoRow.id}`, S.admin)).status,
       (await http("PUT", `/api/expenses/${autoRow.id}`, S.admin, { amount: 1 })).status,
       (await http("DELETE", `/api/expenses/${autoRow.id}`, S.admin)).status,
       (await q(`SELECT amount FROM expenses WHERE id=$1`, [autoRow.id]))[0]?.amount], [400, 400, 400, 400, 75_000]);
    //  مطابقاتٌ متزامنة لفرعٍ واحد: تتسلسل، فتُحسب الكتابةُ مرّةً واحدة ولا يبقى قيدان قائمان لصفٍّ واحد.
    await hospital.reconcileBranch(DQ);  //  ما تركه ط١ (دفعةُ إيناس) يُطابَق أوّلاً.
    await payOn(A.id, A.cases.physiotherapy, 10_000, D1);
    const runs = await Promise.all([hospital.reconcileBranch(DQ), hospital.reconcileBranch(DQ), hospital.reconcileBranch(DQ)]);
    same("ط٥. **ثلاثُ مطابقاتٍ معاً ⟵ تغييرٌ واحد**، وعزلُ اليوم ٧٦ ألفاً، ولا قيدان قائمان لصفّ",
      [runs.reduce((t, n) => t + n, 0), (await hospitalRows("physio")).map((r) => r.amount),
       (await q(`SELECT COALESCE(MAX(n),0)::int m FROM (SELECT count(*) n FROM journal_entries WHERE source_type='expense' AND status='posted'
                  AND source_id IN (SELECT id FROM expenses WHERE branch_id=$1) GROUP BY source_id) x`, [DQ]))[0].m <= 1],
      [1, [12345, 76_000, 20_000], true]);

    // ══ ح. الحذف والدمج والتنبيهات ════════════════════════════════════════════════════════════
    console.log("\n── ح. الحذف والدمج ──");
    const M1 = await mkPatient("مرتضى", [{ type: "physiotherapy", cost: 100_000 }]);
    const M2 = await mkPatient("مرتضى ثانٍ", [{ type: "physiotherapy", cost: 100_000 }]);
    await payOn(M1.id, M1.cases.physiotherapy, 100_000, D2);
    const rm = await ask(S.recv, { patientId: M1.id, caseId: M1.cases.physiotherapy, amount: 20_000, reason: "overpaid", detail: "قبل الدمج" });
    let mergeErr = "";
    try { await storage.mergePatients(M1.id, M2.id); } catch (e: any) { mergeErr = e?.message ?? String(e); }
    same("ح٠. الدمجُ يمرّ", mergeErr, "");
    const merged = (await q(`SELECT patient_id, case_id, status FROM patient_refund_requests WHERE id=$1`, [rm.body.id]))[0];
    same("ح١. **الدمجُ يحمل الطلب**: المعلَّقُ يُرفض والطلبُ يتبع الملفَّ المدموج وحالتَه",
      [merged.patient_id, merged.case_id === M2.cases.physiotherapy, merged.status], [M2.id, true, "rejected"]);
    let delErr = "";
    try { await storage.deletePatient(M2.id); } catch (e: any) { delErr = e?.message ?? String(e); }
    same("ح٢. **الحذفُ النهائيّ يمرّ** وطلبُه يُحذف معه", [delErr, (await q(`SELECT count(*)::int n FROM patient_refund_requests WHERE id=$1`, [rm.body.id]))[0].n], ["", 0]);
    same("ح٣. التنبيهات: الطلبُ للمسؤول وحده، والقرارُ للاستقبال والمدير والمحاسب، ويصل الطالبَ ولو تغيّر دورُه",
      [["admin", "reception", "branch_manager", "accountant"].map((role) => eligibleStaffEvents({ role }).includes("refund_request_pending")),
       ["reception", "branch_manager", "accountant", "doctor"].map((role) => eligibleStaffEvents({ role }).includes("refund_request_decided")),
       ["accountant", "branch_manager", "reception"].map((role) => eligibleStaffEvents({ role }).includes("hospital_delivery_decided")),
       staffEventDeliverable({ role: "doctor" }, "refund_request_decided", true), staffEventDeliverable({ role: "doctor" }, "refund_request_decided", false)],
      [[true, false, false, false], [true, true, true, false], [true, true, false], true, false]);

    // ══ ي. الجلساتُ المُرجَعة (ترحيل ١٩٣ — واقعةُ كرار ناصر) ════════════════════════════════════
    console.log("\n── ي. الجلساتُ المُرجَعة ──");
    const DEV = "أجهزة علاج طبيعي";
    const pay = (type: string, n: number | null, extra: any = {}) => ({ treatmentType: type, sessionCount: n, ...extra });
    same("ي١. **العدّادُ يطرح المُرجَع** من الدفعات (كرار: ٥ + ١ + ١٠ − ٩ = ٧)، ومن الكلفة، **ولا يطرح من الخطّة**",
      [resolvePurchasedSessions({ treatmentTypeText: `${DEV} (20 جلسات)، أبر صينية (6 جلسات)`, caseCost: 195_000,
         paymentSessions: [pay(DEV, 5), pay(DEV, 1), pay(DEV, 10), pay("علاج طبيعي", null, { returned: [{ treatmentType: DEV, sessionCount: 9 }] })] }).byType,
       resolvePurchasedSessions({ treatmentTypeText: DEV, caseCost: 350_000,
         paymentSessions: [pay(DEV, 2), pay("علاج طبيعي", null, { returned: [{ treatmentType: DEV, sessionCount: 4 }] })] }),
       resolvePurchasedSessions({ plan: [{ treatmentType: DEV, sessionCount: 6 }],
         paymentSessions: [pay(DEV, 10), pay("علاج طبيعي", null, { returned: [{ treatmentType: DEV, sessionCount: 4 }] })] }).byType,
       resolvePurchasedSessions({ paymentSessions: [pay(DEV, 2), pay("x", null, { returned: [{ treatmentType: DEV, sessionCount: 9 }] })] }).byType],
      [{ [DEV]: 7 }, { byType: { [DEV]: 6 }, total: 6, source: "cost" }, { [DEV]: 6 }, { [DEV]: 0 }]);
    same("ي٢. القراءةُ والاقتراح: الصفرُ يُحذف والمكرّرُ يُجمع والسالبُ يُردّ، و٣١٥ ألفاً ÷ ٣٥ ألفاً = ٩ لا تتجاوز الباقي",
      [parseReturnedSessions([{ treatmentType: DEV, sessionCount: 2 }, { treatmentType: DEV, sessionCount: 1 }, { treatmentType: "إبر", sessionCount: 0 }]),
       parseReturnedSessions([{ treatmentType: DEV, sessionCount: -1 }]), parseReturnedSessions("x"),
       suggestReturnedSessions(315_000, 35_000, 9), suggestReturnedSessions(315_000, 35_000, 5), returnedSessionsLine([{ treatmentType: DEV, sessionCount: 9 }])],
      [[{ treatmentType: DEV, sessionCount: 3 }], null, null, 9, 5, `9 جلسات ${DEV}`]);

    await q(`UPDATE system_users SET can_request_refund = true WHERE id = $1`, [MGR_BG]);
    const mgr = { ...S.mgrBg, permissions: { canRequestRefund: true, canViewPayments: true } };
    const K = await mkPatient("كرار", [{ type: "physiotherapy", cost: 350_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true, treatment_type = $2 WHERE id = $1`, [K.id, `${DEV} (10 جلسات)`]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,350000,$3,$4,10,$5, now() - interval '3 day')`, [K.id, BG, K.cases.physiotherapy, DEV, MARK]);
    await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date) VALUES ($1,$2,$3,$4, now() - interval '2 day')`,
      [K.id, BG, K.cases.physiotherapy, DEV]);
    const ko = await http("GET", `/api/patients/${K.id}/refund-options`, mgr);
    const ks = ko.body?.cases?.[0]?.sessions?.[0];
    same("ي٣. **النافذةُ تعرض جلسات القسم**: اشترى ١٠ · حضر ١ · الباقي ٩ · بسعره",
      [ko.status, ks?.treatmentType, ks?.bought, ks?.done, ks?.remaining, ks?.available, ks?.price], [200, DEV, 10, 1, 9, 9, 35_000]);
    const kb = { patientId: K.id, caseId: K.cases.physiotherapy, amount: 315_000, reason: "stopped_treatment", detail: "حضر جلسة من عشر" };
    //  **فوق الباقي لم يعد يُمنع** (قرارُ المالك ٢٠٢٦-١١-١١، §4.gj) — تنبيهٌ أحمر، ويُفحص في ي١٤–ي١٨.
    same("ي٤. **بلا عدد الجلسات ⟵ ٤٠٠** · نوعٌ ليس في القسم ⟵ ٤٠٩ · مصفوفةٌ فاسدة ⟵ ٤٠٠ · جلساتٌ لقسم جهاز ⟵ ٤٠٠",
      [(await http("POST", "/api/patient-refunds", mgr, kb)).status,
       (await ask(mgr, { ...kb, sessionsReturned: [{ treatmentType: "روبوت", sessionCount: 1 }] })).status,
       (await ask(mgr, { ...kb, sessionsReturned: [{ treatmentType: DEV, sessionCount: 1.5 }] })).status,
       (await ask(S.recv, { patientId: B.id, caseId: B.cases.prosthetic, amount: 1000, reason: "overpaid", detail: "جهاز",
         sessionsReturned: [{ treatmentType: DEV, sessionCount: 1 }] })).status,
       (await q(`SELECT count(*)::int n FROM patient_refund_requests WHERE patient_id = $1`, [K.id]))[0].n],
      [400, 409, 400, 400, 0]);
    const kr = await ask(mgr, { ...kb, sessionsReturned: [{ treatmentType: DEV, sessionCount: 9 }] });
    //  طلبٌ ثانٍ بجلسةٍ والتسعُ معلَّقة: **يُردّ ٤٠٩** (قرارُ المالك ٢٠٢٦-١٢-٠٢، §4.hs — كان تنبيهاً في §4.gj)، ولا يصل المسؤولَ شيء.
    const outBefore = (await outbox("refund_request_pending")).length;
    const k2 = await ask(mgr, { ...kb, amount: 1000, detail: "طلبٌ ثانٍ", sessionsReturned: [{ treatmentType: DEV, sessionCount: 1 }] });
    same("ي٥. **الطلبُ بتسع جلسات ⟵ ٢٠١** بلا مانع، وطلبٌ آخر بجلسةٍ والتسعُ معلَّقة ⟵ **٤٠٩** بالسببين ولا تنبيهَ للمسؤول",
      [kr.status, kr.body?.sessionsLine, (kr.body?.sessionsReturned ?? []).map((x: any) => [x.treatmentType, x.sessionCount]), kr.body?.physioWarnings,
       k2.status, String(k2.body?.error ?? "").includes(`طُلب إرجاع 1 ${DEV} والباقي 0 (بعد 9 معلَّقة في طلبٍ آخر)`),
       String(k2.body?.error ?? "").includes("315,000 معلَّقة في طلبٍ آخر"), (await outbox("refund_request_pending")).length === outBefore],
      [201, `9 جلسات ${DEV}`, [[DEV, 9]], [], 409, true, true, true]);
    //  زيارةٌ بعد الطلب: ما يجوز ٢٨٠ ألفاً — **والاعتمادُ يُردّ**، والبطاقةُ تقول السببَ وتعطّل «اعتماد».
    const [lateVisit] = await q<{ id: number }>(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
      VALUES ($1,$2,$3,$4, now()) RETURNING id`, [K.id, BG, K.cases.physiotherapy, DEV]);
    const card = await http("GET", `/api/patient-refunds/${kr.body.id}`, S.admin);
    const lateApprove = await http("POST", `/api/patient-refunds/${kr.body.id}/approve`, S.admin, { reduceCost: true });
    same("ي٦. **حضر بعد الطلب ⟵ الاعتمادُ يُردّ ٤٠٩**: البطاقةُ معطَّلة وتقول «أكثر ما يجوز ٢٨٠ ألفاً» و«طُلب ٩ والباقي ٨»، والطلبُ معلَّقٌ ولا دفعة",
      [card.body?.sessionsNow?.[0]?.available, card.body?.sessionsOverRemaining, card.body?.physioBlocked,
       (card.body?.physioWarnings ?? []).some((w: string) => w.includes("أكثر ما يجوز استرجاعه 280,000")), card.body?.overSessionsValue,
       lateApprove.status, (await q(`SELECT status FROM patient_refund_requests WHERE id=$1`, [kr.body.id]))[0].status,
       (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1 AND amount<0`, [K.id]))[0].n],
      [8, [{ treatmentType: DEV, asked: 9, available: 8, pending: 0 }], true, true, 35_000, 409, "pending", 0]);
    await q(`DELETE FROM visits WHERE id=$1`, [lateVisit.id]);
    const kap = await http("POST", `/api/patient-refunds/${kr.body.id}/approve`, S.admin, { reduceCost: true });
    const kpay = (await q(`SELECT returned_sessions, notes FROM payments WHERE patient_id=$1 AND amount<0`, [K.id]))[0];
    const kstate = await refundStore.physioSessionStateTx(db as any, K.id, K.cases.physiotherapy);
    same("ي٧. **الاعتمادُ يطرح التسع**: على صفّ الاسترجاع، والعدّادُ ١ · حضر ١ · باقي ٠، والملاحظةُ تقولها، ودفعتُه الأصلية كما هي",
      [kap.status, (kpay?.returned_sessions ?? []).map((x: any) => [x.treatmentType, x.sessionCount]), kpay?.notes?.includes(`أُرجع 9 جلسات ${DEV}`), kstate.state[0]?.bought, kstate.state[0]?.remaining,
       (await q(`SELECT session_count FROM payments WHERE patient_id=$1 AND amount>0`, [K.id]))[0].session_count],
      [200, [[DEV, 9]], true, 1, 0, 10]);
    //  مَن لا يرى المال يرى العدّادَ محسوباً في الخادم — وبالطرح نفسِه.
    await q(`UPDATE system_users SET can_view_payments = false WHERE id = $1`, [MGR_BG]);
    const noMoney = { ...S.mgrBg, permissions: {} };
    const kview = await http("GET", `/api/patients/${K.id}`, noMoney);
    await q(`UPDATE system_users SET can_view_payments = true WHERE id = $1`, [MGR_BG]);
    same("ي٨. **ملفُّ المريض لمن حُجب عنه المال**: العدّادُ ١ والملخّصُ ١ — لا ١٠",
      [kview.status, kview.body?.physioSessionsResolved?.byType, kview.body?.paymentSessionsSummary], [200, { [DEV]: 1 }, [{ treatmentType: DEV, sessionCount: 1 }]]);

    //  صاحبُ الخطّة: الخطّةُ نفسُها تنقص، والعدّادُ لا يطرح مرّتين.
    const P = await mkPatient("صاحب خطّة", [{ type: "physiotherapy", cost: 350_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true, physio_plan = $2::jsonb WHERE id = $1`, [P.id, JSON.stringify([{ treatmentType: DEV, sessionCount: 10 }])]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,350000,$3,$4,10,$5, now() - interval '3 day')`, [P.id, BG, P.cases.physiotherapy, DEV, MARK]);
    const pr = await ask(S.admin, { patientId: P.id, caseId: P.cases.physiotherapy, amount: 140_000, reason: "stopped_treatment",
      detail: "أربعٌ تُرجَع", sessionsReturned: [{ treatmentType: DEV, sessionCount: 4 }], reduceCost: true });
    const pstate = await refundStore.physioSessionStateTx(db as any, P.id, P.cases.physiotherapy);
    same("ي٩. **صاحبُ الخطّة** (المسؤولُ مباشرةً): الخطّةُ ١٠ ⟵ ٦ والعدّادُ ٦ لا ٢",
      [pr.status, pr.body?.status, ((await q(`SELECT physio_plan FROM patients WHERE id=$1`, [P.id]))[0].physio_plan ?? []).map((x: any) => [x.treatmentType, x.sessionCount]), pstate.state[0]?.bought],
      [201, "approved", [[DEV, 6]], 6]);

    // ══ ي١٠–ي١٣. مراجعةُ Codex: لا طرحَ مرّتين، والخطّةُ المستنفَدة حاكمة، والتسعيرُ لا يُحيي المُرجَع ══
    //  مثالُ المراجعة نفسُه: ١٠ جلساتٍ بـ٣٥٠ ألفاً، وعلى الأقساط جلستان، ويُرجع أربعاً بـ١٤٠ ألفاً مع تخفيض الكلفة.
    const CD = await mkPatient("مشتقٌّ من الكلفة", [{ type: "physiotherapy", cost: 350_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true, treatment_type = $2 WHERE id = $1`, [CD.id, DEV]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,200000,$3,$4,2,$5, now() - interval '3 day')`, [CD.id, BG, CD.cases.physiotherapy, DEV, MARK]);
    const cBefore = (await refundStore.physioSessionStateTx(db as any, CD.id, CD.cases.physiotherapy)).state[0]?.bought;
    const cr = await ask(S.admin, { patientId: CD.id, caseId: CD.cases.physiotherapy, amount: 140_000, reason: "stopped_treatment",
      detail: "أربعٌ من المشتقّ", sessionsReturned: [{ treatmentType: DEV, sessionCount: 4 }], reduceCost: true });
    same("ي١١. **المشتقُّ من الكلفة لا يُطرح مرّتين**: ١٠ ⟵ ٦ لا ٢، ولا يُكتب على صفّ الاسترجاع ما أنقصه التخفيضُ أصلاً",
      [cBefore, cr.status, (await refundStore.physioSessionStateTx(db as any, CD.id, CD.cases.physiotherapy)).state[0]?.bought,
       (await q(`SELECT returned_sessions FROM payments WHERE patient_id=$1 AND amount<0`, [CD.id]))[0]?.returned_sessions ?? null],
      [10, 201, 6, null]);
    same("ي١١ب. **وتجمّد خطّةً بـ«قبل − المُرجَع»** فلا تتبع الكلفةَ بعدها",
      ((await q(`SELECT physio_plan FROM patients WHERE id=$1`, [CD.id]))[0].physio_plan ?? []).map((x: any) => [x.treatmentType, x.sessionCount]),
      [[DEV, 6]]);
    //  مراجعةُ Codex الثانية: مبلغٌ لا يساوي ثمنَ الجلسات (١٠ آلاف عن أربع) مع تخفيض الكلفة ⟵ ٣٤٠ ألفاً لا تُقسم على ٣٥ ألفاً.
    const CE = await mkPatient("اشتقاقٌ يسقط", [{ type: "physiotherapy", cost: 350_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true, treatment_type = $2 WHERE id = $1`, [CE.id, DEV]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,200000,$3,$4,2,$5, now() - interval '3 day')`, [CE.id, BG, CE.cases.physiotherapy, DEV, MARK]);
    const ce = await ask(S.admin, { patientId: CE.id, caseId: CE.cases.physiotherapy, amount: 10_000, reason: "stopped_treatment",
      detail: "أربعٌ بمبلغٍ قليل", sessionsReturned: [{ treatmentType: DEV, sessionCount: 4 }], reduceCost: true });
    same("ي١٠. **سقوطُ الاشتقاق بعد التخفيض لا يُسقط العدد**: ١٠ − ٤ = ٦ لا جلستا الأقساط",
      [ce.status, (await q(`SELECT cost FROM patient_cases WHERE id=$1`, [CE.cases.physiotherapy]))[0].cost,
       (await refundStore.physioSessionStateTx(db as any, CE.id, CE.cases.physiotherapy)).state[0]?.bought], [201, 340_000, 6]);
    //  خطّةٌ صُحّحت إلى أربعٍ تحت دفعةٍ قديمة بعشر — يُرجع الأربعَ كلَّها.
    const Z = await mkPatient("خطّةٌ تُستنفَد", [{ type: "physiotherapy", cost: 140_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true, physio_plan = $2::jsonb WHERE id = $1`, [Z.id, JSON.stringify([{ treatmentType: DEV, sessionCount: 4 }])]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,350000,$3,$4,10,$5, now() - interval '3 day')`, [Z.id, BG, Z.cases.physiotherapy, DEV, MARK]);
    const zr = await ask(S.admin, { patientId: Z.id, caseId: Z.cases.physiotherapy, amount: 140_000, reason: "stopped_treatment",
      detail: "الأربعُ كلُّها", sessionsReturned: [{ treatmentType: DEV, sessionCount: 4 }], reduceCost: true });
    const zPlan = (await q(`SELECT physio_plan FROM patients WHERE id=$1`, [Z.id]))[0].physio_plan;
    const zPays = (await q(`SELECT payment_treatment_type, session_count, returned_sessions FROM payments WHERE patient_id=$1`, [Z.id]))
      .map((x: any) => ({ treatmentType: x.payment_treatment_type, sessionCount: x.session_count, returned: x.returned_sessions }));
    const zRes = resolvePurchasedSessions({ plan: zPlan, paymentSessions: zPays });
    same("ي١٢. **الخطّةُ المستنفَدة تبقى حاكمة**: صفرٌ من الخطّة لا ستٌّ من الدفعة القديمة",
      [zr.status, (zPlan ?? []).map((x: any) => [x.treatmentType, x.sessionCount, x.depleted === true]), zRes.total, zRes.source],
      [201, [[DEV, 0, true]], 0, "plan"]);
    //  كرار بلا خطّة: «الكلفة والجلسات» تبني خطّتَه من دفعاته — والمُرجَعُ مطروح.
    await storage.pricePhysiotherapy(K.id, { entries: [{ treatmentType: DEV, sessionCount: 2 }], totalCost: 70_000, totalSessions: 2, treatmentType: DEV } as any);
    same("ي١٣. **التسعيرُ لا يُحيي المُرجَع**: بذرةُ كرار من دفعاته ١٠ − ٩ = ١ ثمّ +٢ = ٣ لا ١٢",
      ((await q(`SELECT physio_plan FROM patients WHERE id=$1`, [K.id]))[0].physio_plan ?? []).map((x: any) => [x.treatmentType, x.sessionCount]),
      [[DEV, 3]]);
    same("ي١٤. **وما أكل منه استرجاعٌ لا يُوسَم في البذرة** — فتصحيحُ دفعة كرار القديمة لاحقاً لا يأكل الجلستين الجديدتين",
      (await q(`SELECT plan_credited FROM payments WHERE patient_id=$1 AND amount > 0`, [K.id])).map((x: any) => x.plan_credited === true), [false]);
    //  مراجعةُ Codex الثالثة: صفوفُ النوع التي لم يأكلها الاسترجاعُ تبقى موسومة.
    const T2 = await mkPatient("دفعتان", [{ type: "physiotherapy", cost: 525_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [T2.id]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,175000,$3,$4,5,$5, now() - interval '9 day'), ($1,$2,350000,$3,$4,10,$5, now() - interval '3 day')`,
      [T2.id, BG, T2.cases.physiotherapy, DEV, MARK]);
    const t2r = await ask(S.admin, { patientId: T2.id, caseId: T2.cases.physiotherapy, amount: 315_000, reason: "stopped_treatment",
      detail: "تسعٌ من الأحدث", sessionsReturned: [{ treatmentType: DEV, sessionCount: 9 }], reduceCost: false });
    await storage.pricePhysiotherapy(T2.id, { entries: [{ treatmentType: DEV, sessionCount: 2 }], totalCost: 70_000, totalSessions: 2, treatmentType: DEV } as any);
    same("ي١٥. **الاسترجاعُ يأكل الأحدثَ وحده**: دفعةُ الخمس القديمة موسومةٌ ودفعةُ العشر التي أُرجع منها تسعٌ بلا وسم، والخطّةُ ٥ + ١٠ − ٩ + ٢ = ٨",
      [t2r.status, (await q(`SELECT session_count, plan_credited FROM payments WHERE patient_id=$1 AND amount > 0 ORDER BY date`, [T2.id]))
        .map((x: any) => [x.session_count, x.plan_credited === true]),
       ((await q(`SELECT physio_plan FROM patients WHERE id=$1`, [T2.id]))[0].physio_plan ?? []).map((x: any) => [x.treatmentType, x.sessionCount])],
      [201, [[5, true], [10, false]], [[DEV, 8]]]);
    //  مراجعةُ Codex الرابعة: شراءٌ بعد الاسترجاع لا يُحمَّل استرجاعاً سبقه.
    const T3 = await mkPatient("شراءٌ بعد الاسترجاع", [{ type: "physiotherapy", cost: 525_000 }], BG);
    await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [T3.id]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,350000,$3,$4,10,$5, now() - interval '9 day')`, [T3.id, BG, T3.cases.physiotherapy, DEV, MARK]);
    const t3r = await ask(S.admin, { patientId: T3.id, caseId: T3.cases.physiotherapy, amount: 315_000, reason: "stopped_treatment",
      detail: "تسعٌ قبل الشراء الجديد", sessionsReturned: [{ treatmentType: DEV, sessionCount: 9 }], reduceCost: false });
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
             VALUES ($1,$2,175000,$3,$4,5,$5, now() + interval '1 day')`, [T3.id, BG, T3.cases.physiotherapy, DEV, MARK]);
    await storage.pricePhysiotherapy(T3.id, { entries: [{ treatmentType: DEV, sessionCount: 2 }], totalCost: 70_000, totalSessions: 2, treatmentType: DEV } as any);
    same("ي١٦. **الشراءُ بعد الاسترجاع موسوم**: العشرُ التي أُرجع منها تسعٌ بلا وسم، والخمسُ اللاحقة موسومة، والخطّةُ ١٠ − ٩ + ٥ + ٢ = ٨",
      [t3r.status, (await q(`SELECT session_count, plan_credited FROM payments WHERE patient_id=$1 AND amount > 0 ORDER BY id`, [T3.id]))
        .map((x: any) => [x.session_count, x.plan_credited === true]),
       ((await q(`SELECT physio_plan FROM patients WHERE id=$1`, [T3.id]))[0].physio_plan ?? []).map((x: any) => [x.treatmentType, x.sessionCount])],
      [201, [[10, false], [5, true]], [[DEV, 8]]]);

    // ══ ك. «استمارة استرداد مبلغ» (ترحيل ١٩٥، §4.gi) ══════════════════════════════════════════════════════════════════════════
    console.log("\n── ك. الاستمارة ──");
    const F = await mkPatient("استمارة", [{ type: "prosthetic", cost: 1_000_000 }]);
    const [fcode] = await q(`SELECT patient_code FROM patients WHERE id = $1`, [F.id]);
    await payOn(F.id, F.cases.prosthetic, 600_000, TODAY, "أطراف صناعية");
    const fo = await http("GET", `/api/patients/${F.id}/refund-options`, S.recv);
    same("ك١. **رأسُ الاستمارة من الملفّ**: اسمُ المريض ورقمُ ملفّه في نافذة الطلب",
      [fo.status, fo.body?.patientName, fo.body?.patientCode, Boolean(fcode?.patient_code)], [200, `${MARK} استمارة`, fcode?.patient_code, true]);
    const fb = { patientId: F.id, caseId: F.cases.prosthetic, reason: "device_not_made", detail: "لم يُصنع الطرف" };
    const f1 = await ask(S.recv, { ...fb, amount: 100_000, companionName: "  علي   حسين ", nationalId: " 199012345678 " });
    const [fr] = await q(`SELECT companion_name, national_id FROM patient_refund_requests WHERE id=$1`, [f1.body?.id]);
    same("ك٢. **اسمُ المرافق ورقمُ الجنسية يُحفظان** (بلا مسافاتٍ زائدة) ويعودان في البطاقة",
      [f1.status, fr?.companion_name, fr?.national_id, f1.body?.companionName, f1.body?.nationalId],
      [201, "علي حسين", "199012345678", "علي حسين", "199012345678"]);
    const f2 = await ask(S.recv, { ...fb, amount: 50_000, detail: "بلا مرافق", companionName: "   ", nationalId: "" });
    const [fr2] = await q(`SELECT companion_name, national_id FROM patient_refund_requests WHERE id=$1`, [f2.body?.id]);
    same("ك٣. **وغيرُ إلزاميَّين**: الفارغُ يُحفظ فراغاً لا نصّاً", [f2.status, fr2?.companion_name, fr2?.national_id], [201, null, null]);
    same("ك٤. **والأطولُ من الحدّ يُردّ لا يُقصّ** (٤٠٠) — المرافقُ ورقمُ الجنسية — ونوعٌ غيرُ نصّيّ ٤٠٠",
      [(await ask(S.recv, { ...fb, amount: 10_000, detail: "طويل", companionName: "س".repeat(121) })).status,
       (await ask(S.recv, { ...fb, amount: 10_000, detail: "طويل", nationalId: "1".repeat(41) })).status,
       (await ask(S.recv, { ...fb, amount: 10_000, detail: "رقم", nationalId: 12345 })).status],
      [400, 400, 400]);
    same("ك٥. **والبطاقةُ للطباعة بالحقلين وهي معلَّقة** — والصفحةُ تمنع الطباعةَ قبل الاعتماد",
      [(await http("GET", `/api/patient-refunds/${f1.body?.id}`, S.recv)).body?.companionName, (await http("GET", `/api/patient-refunds/${f1.body?.id}`, S.recv)).body?.status],
      ["علي حسين", "pending"]);
    const [aud] = await q(`SELECT new_values FROM audit_log WHERE entity_type='patient_refund_request' AND entity_id=$1 AND action='create'`, [f1.body?.id]);
    const nv = typeof aud?.new_values === "string" ? JSON.parse(aud.new_values) : aud?.new_values;
    same("ك٦. وسطرُ التدقيق يحملهما", [nv?.companionName, nv?.nationalId], ["علي حسين", "199012345678"]);
    //  **ورقةٌ واحدة في طباعة المتصفّح** (ملاحظة Codex على #732): ما لا يزيد على صفحة ٢٩٤ × ٢١٠ لا يُصغَّر، وما زاد يُصغَّر حتى يدخلها
    //  — والنسبةُ وحدها تحكم فتكبيرُ الهاتف لا يغيّرها، وقياسٌ فارغ لا يُصغّر.
    {
      const { refundPrintFit, REFUND_PRINT_PAGE_RATIO } = await import("@shared/patient_refunds");
      const big = refundPrintFit(1500, 794);
      same("ك٧. **التصغيرُ للطباعة**: صفحةٌ بقدرها ١، وأطولُ تُصغَّر فتدخل الورقة، وبتكبير الهاتف العاملُ نفسُه، والقياسُ الفارغ ١",
        [refundPrintFit(Math.floor(794 * REFUND_PRINT_PAGE_RATIO), 794), big < 1 && Math.abs(1500 * big / 794 - REFUND_PRINT_PAGE_RATIO) < 1e-9,
         Math.abs(refundPrintFit(750, 397) - big) < 1e-9, refundPrintFit(0, 0), refundPrintFit(900, 0)],
        [1, true, true, 1, 1]);
    }

    // ══ م. تنبيهاتُ العلاج الطبيعي — لا منع (قرارُ المالك ٢٠٢٦-١١-١١، §4.gj) ══════════════════════════════════════════════════════
    //  المنعُ الوحيد: فوق ما دفعه. والمبلغُ فوق قيمة الجلسات الباقية **بسعر ما دفعه** والجلساتُ فوق الباقي تنبيهٌ أحمر، والعدّادُ لا ينزل تحت الصفر.
    console.log("\n── م. ما حضره يُخصم بالسعر الثابت، والهديةُ لا تُسترجع (§4.hs) ──");
    {
      const sr = await import("@shared/patient_refunds");
      const P35 = 35_000;
      const row = (done: number, remaining: number, extra: any = {}) => ({ treatmentType: DEV, bought: done + remaining, done, remaining, pending: 0, available: remaining, price: P35, ...extra });
      const g23 = sr.physioRefundGuide(700_000, [row(23, 7)]);
      const g12 = sr.physioRefundGuide(700_000, [row(12, 18)]);
      const g12p = sr.physioRefundGuide(700_000, [row(12, 18)], 100_000);
      same("م١. **مثالُ المالك**: دفع ٧٠٠ ألف وحضر ٢٣ ⟵ ٨٠٥ ألفاً بالسعر الثابت فلا شيء؛ وحضر ١٢ ⟵ ٢٨٠ ألفاً؛ والمعلَّقُ يُطرح",
        [g23.consumedValue, g23.refundable, g23.available, g12.consumedValue, g12.refundable, g12p.available],
        [805_000, 0, 0, 420_000, 280_000, 180_000]);
      same("م١ب. **أسبابُ المنع**: فوق ما يجوز ⟵ «استهلك ما دفعه» أو «أكثر ما يجوز»، والجلساتُ فوق قيمتها ⟵ «مُهداة لا تُرجَع»، وعلى الحدّ لا شيء",
        [sr.physioRefundErrors(1_000, [], [row(23, 7)], g23).some((e) => e === "استهلك المريض ما دفعه 700,000 لـ 20 جلسة، والبقية (10 جلسات) مهداة من قبل الدكتور ياسر لا تُسترجع، علماً أنه استهلك منها 3 جلسات"),
         sr.physioRefundErrors(300_000, [{ treatmentType: DEV, sessionCount: 8 }], [row(12, 18)], g12).some((e) => e.includes("أكثر ما يجوز استرجاعه 280,000")),
         sr.physioRefundErrors(280_000, [{ treatmentType: DEV, sessionCount: 10 }], [row(12, 18)], g12).some((e) => e.includes("قيمتها 350,000") && e.includes("مُهداة")),
         sr.physioRefundErrors(280_000, [{ treatmentType: DEV, sessionCount: 8 }], [row(12, 18)], g12)],
        [true, true, true, []]);
      const ROB = "روبوت";
      const mt = [{ treatmentType: DEV, bought: 10, done: 0, remaining: 10, pending: 0, available: 10, price: P35 },
        { treatmentType: ROB, bought: 5, done: 5, remaining: 0, pending: 0, available: 0, price: 75_000, freeKnown: 5 }];
      const gmt = sr.physioRefundGuide(350_000, mt);
      const mtNoFree = mt.map((r) => ({ ...r, freeKnown: 0 }));
      same("م١ب٢. **المُهدى لكلّ نوعٍ وحده** (مراجعةُ Codex على #838): عشرُ أجهزةٍ مدفوعة وخمسُ روبوتٍ مُهداة حضرها ⟵ «استهلك منها 5»؛ وبلا سطور «مجاني» لنوعين لا يُقال كم استُهلك من الهدية",
        [sr.physioRefundErrors(400_000, [], mt, gmt).find((e) => e.startsWith("استهلك المريض")),
         sr.physioRefundErrors(400_000, [], mtNoFree, sr.physioRefundGuide(350_000, mtNoFree)).find((e) => e.startsWith("استهلك المريض"))?.includes("علماً")],
        ["استهلك المريض ما دفعه 350,000 لـ 10 جلسات، والبقية (5 جلسات) مهداة من قبل الدكتور ياسر لا تُسترجع، علماً أنه استهلك منها 5 جلسات", false]);
      same("م١ج. **الهديةُ تُلغى**: كلُّ ما بقي ⟵ ٨ + ١٠ مُهداة، وأربعٌ من ثمانٍ ⟵ يبقى أربعٌ مدفوعة وتُلغى العشر، والسطرُ يقولها",
        [sr.physioGiftCut([row(12, 18)], [{ treatmentType: DEV, sessionCount: 8 }], 0, g12),
         sr.physioGiftCut([row(12, 18)], [{ treatmentType: DEV, sessionCount: 4 }], 140_000, g12),
         sr.physioGiftCut([row(12, 18)], [], 0, g12),
         sr.returnedSessionsLine([{ treatmentType: DEV, sessionCount: 18, giftCut: 10 }]),
         sr.returnedSessionsLine([{ treatmentType: DEV, sessionCount: 10, giftCut: 10 }])],
        [[{ treatmentType: DEV, sessionCount: 18, giftCut: 10 }], [{ treatmentType: DEV, sessionCount: 14, giftCut: 10 }], [],
         `8 جلسات ${DEV} (وأُلغيت 10 مُهداة)`, `أُلغيت 10 جلسات ${DEV} مُهداة`]);
      const gUnknown = sr.physioRefundGuide(300_000, [{ treatmentType: "غير محدد", bought: 10, done: 2, remaining: 8, pending: 0, available: 8, price: null }]);
      same("م١د. **السعرُ بفترة الشراء** (قبل ٢٠٢٦-١١-٠١ بأسعاره) والنوعُ بلا سعر ⟵ ما دفعه ÷ ما اشتراه، وتنبيهُ البكج حين ينزل السعر",
        [sr.physioRefundPrices("2026-10-15", { [DEV]: 35_000, x: 1 }, { [DEV]: 25_000 })[DEV], sr.physioRefundPrices("2026-11-01", { [DEV]: 35_000 }, { [DEV]: 25_000 })[DEV],
         sr.physioRefundPrices(null, { [DEV]: 35_000 }, { [DEV]: 25_000 })[DEV], gUnknown.fallbackPrice, gUnknown.refundable,
         sr.physioPackageHintApplies(700_000, 1_050_000), sr.physioPackageHintApplies(1_050_000, 1_050_000), sr.physioPackageHintApplies(0, 0)],
        [25_000, 35_000, 35_000, 30_000, 240_000, true, false, false]);

      //  **مثالُ المالك حيّاً**: ٢٠ جلسة بـ٧٠٠ ألف وعشرٌ هدية (سطرٌ «مجاني»)، ثمّ ٢٣ زيارة.
      async function pkg(label: string, visits: number, day = "now() - interval '20 day'") {
        const X = await mkPatient(label, [{ type: "physiotherapy", cost: 700_000 }], BG);
        await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [X.id]);
        await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
                 VALUES ($1,$2,700000,$3,$4,20,$5, ${day})`, [X.id, BG, X.cases.physiotherapy, DEV, MARK]);
        await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, is_free_sessions, notes, date)
                 VALUES ($1,$2,0,$3,$4,10,true,$5, ${day})`, [X.id, BG, X.cases.physiotherapy, DEV, MARK]);
        await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
                 SELECT $1,$2,$3,$4, now() - (g || ' hour')::interval FROM generate_series(1, $5::int) g`, [X.id, BG, X.cases.physiotherapy, DEV, visits]);
        return X;
      }
      const G = await pkg("بكج ٢٣", 23);
      const go = await http("GET", `/api/patients/${G.id}/refund-options`, mgr);
      const gs = go.body?.cases?.[0];
      const gReq = await ask(mgr, { patientId: G.id, caseId: G.cases.physiotherapy, amount: 35_000, reason: "stopped_treatment", detail: "توقّف بعد ٢٣", sessionsReturned: [] });
      const gAdmin = await ask(S.admin, { patientId: G.id, caseId: G.cases.physiotherapy, amount: 35_000, reason: "stopped_treatment", detail: "المسؤول", sessionsReturned: [], reduceCost: true });
      same("م٢. **حضر ٢٣ من ٢٠ مدفوعة و١٠ هدية ⟵ لا استرجاع**: النافذةُ تقول ٠، والطلبُ ٤٠٩ «استهلك ما دفعه»، **والمسؤولُ أيضاً** ٤٠٩، ولا دفعةَ سالبة",
        [gs?.sessions?.[0]?.bought, gs?.sessions?.[0]?.done, gs?.physioGuide?.consumedValue, gs?.physioGuide?.available,
         gReq.status, String(gReq.body?.error ?? "").includes("استهلك المريض ما دفعه"), gAdmin.status,
         (await q(`SELECT count(*)::int n FROM payments WHERE patient_id=$1 AND amount<0`, [G.id]))[0].n],
        [30, 23, 805_000, 0, 409, true, 409, 0]);

      const H = await pkg("بكج ١٢", 12);
      const hOver = await ask(mgr, { patientId: H.id, caseId: H.cases.physiotherapy, amount: 280_000, reason: "stopped_treatment", detail: "عشرٌ تُرجَع", sessionsReturned: [{ treatmentType: DEV, sessionCount: 10 }] });
      const hr = await ask(mgr, { patientId: H.id, caseId: H.cases.physiotherapy, amount: 280_000, reason: "stopped_treatment", detail: "ثمانٍ تُرجَع", sessionsReturned: [{ treatmentType: DEV, sessionCount: 8 }] });
      const hap = await http("POST", `/api/patient-refunds/${hr.body?.id}/approve`, S.admin, { reduceCost: true });
      const hst = await refundStore.physioSessionStateTx(db as any, H.id, H.cases.physiotherapy);
      const hpay = (await q(`SELECT returned_sessions, notes FROM payments WHERE patient_id=$1 AND amount<0`, [H.id]))[0];
      same("م٣. **حضر ١٢ ⟵ يُرجع ٢٨٠ ألفاً وثماني جلسات**، وعشرٌ ⟵ ٤٠٩، والاعتمادُ **يُلغي العشر المُهداة**: الباقي ٠، والاستمارةُ والدفعةُ تقولانها",
        [hOver.status, hr.status, hap.status, hap.body?.sessionsLine, (hpay?.returned_sessions ?? []).map((x: any) => [x.sessionCount, x.giftCut ?? 0]),
         hpay?.notes?.includes(`أُرجع 8 جلسات ${DEV} (وأُلغيت 10 مُهداة)`), hst.state[0]?.remaining],
        [409, 201, 200, `8 جلسات ${DEV} (وأُلغيت 10 مُهداة)`, [[18, 10]], true, 0]);

      const J = await pkg("بكج جزئي", 12);
      const jr = await ask(S.admin, { patientId: J.id, caseId: J.cases.physiotherapy, amount: 140_000, reason: "stopped_treatment", detail: "أربعٌ ويكمل أربعاً", sessionsReturned: [{ treatmentType: DEV, sessionCount: 4 }], reduceCost: true });
      same("م٤. **أربعٌ من ثمانٍ مدفوعة**: تبقى له الأربعُ المدفوعة وتُلغى العشرُ المُهداة",
        [jr.status, (await refundStore.physioSessionStateTx(db as any, J.id, J.cases.physiotherapy)).state[0]?.remaining, jr.body?.sessionsLine],
        [201, 4, `4 جلسات ${DEV} (وأُلغيت 10 مُهداة)`]);
      await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
               SELECT $1,$2,$3,$4, now() - (g || ' minute')::interval FROM generate_series(1, 4) g`, [J.id, BG, J.cases.physiotherapy, DEV]);
      const jSt = (await refundStore.physioSessionStateTx(db as any, J.id, J.cases.physiotherapy)).state[0];
      const jAsk = await ask(mgr, { patientId: J.id, caseId: J.cases.physiotherapy, amount: 35_000, reason: "stopped_treatment", detail: "بعد الإلغاء", sessionsReturned: [] });
      same("م٤ب. **الهديةُ الملغاة لا تبقى هدية** (مراجعةُ Codex على #838): بعد إلغاء العشر وحضور الست عشرة لا يقال «560,000 لـ 6 جلسات والبقية 10 مهداة»",
        [jSt?.bought, jSt?.done, jSt?.freeKnown, jAsk.status, String(jAsk.body?.error ?? "").includes("مهداة من قبل الدكتور ياسر")],
        [16, 16, 0, 409, false]);

      const O = await pkg("قبل الأسعار", 12, "'2026-10-15 09:00:00'::timestamp");
      await q(`UPDATE payments SET amount = 500000 WHERE patient_id = $1 AND amount = 700000`, [O.id]);
      const oo = await http("GET", `/api/patients/${O.id}/refund-options`, mgr);
      same("م٥. **اشترى قبل ٢٠٢٦-١١-٠١** (٢٥ ألفاً للجلسة): حضر ١٢ ⟵ ٥٠٠ − ٣٠٠ = ٢٠٠ ألف، لا ٥٠٠ − ٤٢٠",
        [oo.body?.cases?.[0]?.sessions?.[0]?.price, oo.body?.cases?.[0]?.physioGuide?.available], [25_000, 200_000]);
      // ══ مراجعةُ §4.hs المستقلّة ══
      same("م٧. **المالُ يقابله جلسات**: ٢٨٠ ألفاً بلا جلسات ⟵ ٤٠٩ «اكتب كم جلسةً تُرجَع» (كان يُسترجع المالُ وتبقى الجلساتُ كلُّها)",
        await (async () => { const X = await pkg("بلا جلسات", 12);
          const r = await ask(mgr, { patientId: X.id, caseId: X.cases.physiotherapy, amount: 280_000, reason: "stopped_treatment", detail: "بلا جلسات", sessionsReturned: [] });
          return [r.status, String(r.body?.error ?? "").includes("اكتب كم جلسةً تُرجَع")]; })(), [409, true]);
      const OV = await pkg("دفعٌ زائد", 5);
      await q(`UPDATE payments SET amount = 750000 WHERE patient_id = $1 AND amount = 700000`, [OV.id]);
      const ovr = await ask(S.admin, { patientId: OV.id, caseId: OV.cases.physiotherapy, amount: 50_000, reason: "overpaid", detail: "زائد", sessionsReturned: [], reduceCost: false });
      same("م٨. **الدفعُ الزائد الحقيقيّ** (٧٥٠ والكلفة ٧٠٠) يُسترجع بلا جلسات، **ولا يمسّ العدّاد** — المريضُ يكمل وهديتُه باقية",
        [ovr.status, (await refundStore.physioSessionStateTx(db as any, OV.id, OV.cases.physiotherapy)).state[0]?.remaining], [201, 25]);
      const NE = "أبر صينية";
      const MX = await mkPatient("نوعان", [{ type: "physiotherapy", cost: 700_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [MX.id]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, is_free_sessions, notes, date)
               VALUES ($1,$2,700000,$3,$4,20,false,$6, now() - interval '20 day'), ($1,$2,0,$3,$5,5,true,$6, now() - interval '20 day')`,
        [MX.id, BG, MX.cases.physiotherapy, DEV, NE, MARK]);
      await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
               SELECT $1,$2,$3,$4, now() - (g || ' hour')::interval FROM generate_series(1, 10) g`, [MX.id, BG, MX.cases.physiotherapy, DEV]);
      const mxr = await ask(S.admin, { patientId: MX.id, caseId: MX.cases.physiotherapy, amount: 35_000, reason: "stopped_treatment", detail: "جلسةُ أجهزة", sessionsReturned: [{ treatmentType: DEV, sessionCount: 1 }], reduceCost: true });
      const mxs = (await refundStore.physioSessionStateTx(db as any, MX.id, MX.cases.physiotherapy)).state;
      same("م٩. **الهديةُ في نوعٍ آخر تُلغى أيضاً**: أُرجعت جلسةُ أجهزة فبقيت تسعٌ مدفوعة، وأُلغيت الإبرُ الخمس المُهداة",
        [mxr.status, mxs.find((r) => r.treatmentType === DEV)?.remaining, mxs.find((r) => r.treatmentType === NE)?.remaining ?? 0, mxr.body?.sessionsLine],
        [201, 9, 0, `1 جلسة ${DEV} · أُلغيت 5 جلسات ${NE} مُهداة`]);
      const LT = await mkPatient("دفعتان بسعرين", [{ type: "physiotherapy", cost: 600_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [LT.id]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,250000,$3,$4,10,$5,'2026-10-10 09:00'::timestamp), ($1,$2,350000,$3,$4,10,$5, now() - interval '5 day')`, [LT.id, BG, LT.cases.physiotherapy, DEV, MARK]);
      await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
               SELECT $1,$2,$3,$4, now() - (g || ' hour')::interval FROM generate_series(1, 18) g`, [LT.id, BG, LT.cases.physiotherapy, DEV]);
      const lto = await http("GET", `/api/patients/${LT.id}/refund-options`, mgr);
      same("م١٠. **كلُّ دفعةٍ بسعر يومها**: عشرٌ بـ٢٥ ألفاً ثمّ عشرٌ بـ٣٥، حضر ١٨ ⟵ ٢٥٠ + ٢٨٠ = ٥٣٠ فيجوز ٧٠ ألفاً لا ١٥٠",
        [lto.body?.cases?.[0]?.physioGuide?.consumedValue, lto.body?.cases?.[0]?.physioGuide?.available], [530_000, 70_000]);
      const lt1 = await ask(mgr, { patientId: LT.id, caseId: LT.cases.physiotherapy, amount: 70_000, reason: "stopped_treatment", detail: "جلسة", sessionsReturned: [{ treatmentType: DEV, sessionCount: 1 }] });
      const lt2 = await ask(mgr, { patientId: LT.id, caseId: LT.cases.physiotherapy, amount: 70_000, reason: "stopped_treatment", detail: "الجلستان", sessionsReturned: [{ treatmentType: DEV, sessionCount: 2 }] });
      same("م١٠ب. **الباقي بسعر دفعته** (مراجعةُ Codex على #834): الجلستان الباقيتان من دفعة ٣٥ ألفاً ⟵ ٧٠ ألفاً بجلستين تُقبل وبجلسةٍ تُردّ",
        [lto.body?.cases?.[0]?.sessions?.[0]?.lots, lt1.status, lt2.status], [[{ n: 2, price: 35_000 }], 409, 201]);
      const LX = await mkPatient("دفعتان بسعرين وحضر سبعاً", [{ type: "physiotherapy", cost: 600_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [LX.id]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,250000,$3,$4,10,$5,'2026-10-10 09:00'::timestamp), ($1,$2,350000,$3,$4,10,$5, now() - interval '5 day')`, [LX.id, BG, LX.cases.physiotherapy, DEV, MARK]);
      await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
               SELECT $1,$2,$3,$4, now() - (g || ' hour')::interval FROM generate_series(1, 7) g`, [LX.id, BG, LX.cases.physiotherapy, DEV]);
      same("م١٠ج. **القيمةُ جلسةً جلسة بلا تقريب** (مراجعةُ Codex على #835): حضر سبعاً من دفعة ٢٥ ⟵ الباقي ٣ × ٢٥ + ١٠ × ٣٥ = ٤٢٥ ألفاً، فإرجاعُ الثلاث عشرة بـ٤٢٥ ألفاً يُقبل",
        (await ask(mgr, { patientId: LX.id, caseId: LX.cases.physiotherapy, amount: 425_000, reason: "stopped_treatment", detail: "كلُّها", sessionsReturned: [{ treatmentType: DEV, sessionCount: 13 }] })).status, 201);
      const LR = await mkPatient("أرجع ثمّ اشترى", [{ type: "physiotherapy", cost: 950_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [LR.id]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,250000,$3,$4,10,$5,'2026-10-10 09:00'::timestamp), ($1,$2,350000,$3,$4,10,$5, now() - interval '6 day')`, [LR.id, BG, LR.cases.physiotherapy, DEV, MARK]);
      const lr1 = await ask(mgr, { patientId: LR.id, caseId: LR.cases.physiotherapy, amount: 175_000, reason: "stopped_treatment", detail: "خمس", sessionsReturned: [{ treatmentType: DEV, sessionCount: 5 }] });
      const lr1a = await http("POST", `/api/patient-refunds/${lr1.body?.id}/approve`, S.admin, { deductHospital: false });
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,350000,$3,$4,10,$5, now() + interval '1 minute')`, [LR.id, BG, LR.cases.physiotherapy, DEV, MARK]);
      const lrs = (await refundStore.physioSessionStateTx(db as any, LR.id, LR.cases.physiotherapy)).state.find((r) => r.treatmentType === DEV);
      const lr2 = await ask(mgr, { patientId: LR.id, caseId: LR.cases.physiotherapy, amount: 525_000, reason: "stopped_treatment", detail: "خمس عشرة", sessionsReturned: [{ treatmentType: DEV, sessionCount: 15 }] });
      same("م١٠د. **المُرجَعُ سابقاً يخرج من أحدث الدفعات** (مراجعةُ Codex على #835): أرجع خمساً من دفعة ٣٥ ثمّ اشترى عشراً بـ٣٥ ⟵ الباقي ١٠ و٥ بـ٣٥ و١٠ بـ٢٥، وخمسَ عشرةَ بـ٥٢٥ ألفاً تُقبل",
        [lr1.status, lr1a.status, lrs?.lots, lr2.status], [201, 200, [{ n: 10, price: 35_000 }, { n: 5, price: 35_000 }, { n: 10, price: 25_000 }], 201]);
      const LP = await mkPatient("خطّةٌ بدفعتين ثمّ استرجاع", [{ type: "physiotherapy", cost: 600_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true, physio_plan = $2::jsonb WHERE id = $1`, [LP.id, JSON.stringify([{ treatmentType: DEV, sessionCount: 20 }])]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,250000,$3,$4,10,$5,'2026-10-10 09:00'::timestamp), ($1,$2,350000,$3,$4,10,$5, now() - interval '6 day')`, [LP.id, BG, LP.cases.physiotherapy, DEV, MARK]);
      const lp1 = await ask(mgr, { patientId: LP.id, caseId: LP.cases.physiotherapy, amount: 280_000, reason: "stopped_treatment", detail: "ثمان", sessionsReturned: [{ treatmentType: DEV, sessionCount: 8 }] });
      const lp1a = await http("POST", `/api/patient-refunds/${lp1.body?.id}/approve`, S.admin, { deductHospital: false });
      const lps = (await refundStore.physioSessionStateTx(db as any, LP.id, LP.cases.physiotherapy)).state.find((r) => r.treatmentType === DEV);
      const lp2 = await ask(mgr, { patientId: LP.id, caseId: LP.cases.physiotherapy, amount: 175_000, reason: "stopped_treatment", detail: "خمس", sessionsReturned: [{ treatmentType: DEV, sessionCount: 5 }] });
      const lp3 = await ask(mgr, { patientId: LP.id, caseId: LP.cases.physiotherapy, amount: 145_000, reason: "stopped_treatment", detail: "خمس", sessionsReturned: [{ treatmentType: DEV, sessionCount: 5 }] });
      same("م١٠هـ. **المُرجَعُ بالخطّة يخرج من الدفعات أيضاً** (مراجعةُ Codex على #836): خطّةٌ بعشرٍ بـ٢٥ وعشرٍ بـ٣٥ أُرجع منها ثمانٍ ⟵ الباقي ٢ بـ٣٥ و١٠ بـ٢٥، فخمسٌ قيمتُها ١٤٥ ألفاً لا ١٧٥",
        [lp1.status, lp1a.status, lps?.remaining, lps?.lots, lp2.status, lp3.status], [201, 200, 12, [{ n: 2, price: 35_000 }, { n: 10, price: 25_000 }], 409, 201]);
      const UN = await pkg("زياراتٌ بلا نوع", 0);
      await q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
               SELECT $1,$2,$3,NULL, now() - (g || ' hour')::interval FROM generate_series(1, 23) g`, [UN.id, BG, UN.cases.physiotherapy]);
      const uno = await http("GET", `/api/patients/${UN.id}/refund-options`, mgr);
      same("م١١. **زياراتٌ بلا نوع** تُقيَّم بالسعر الثابت (٣٥ ألفاً) لا بما دفعه ÷ ما اشتراه مع الهدية ⟵ ٢٣ × ٣٥ فلا شيء",
        [uno.body?.cases?.[0]?.physioGuide?.consumedValue, uno.body?.cases?.[0]?.physioGuide?.available], [805_000, 0]);
      const DS = await mkPatient("خصمٌ حقيقيّ", [{ type: "physiotherapy", cost: 300_000 }], BG);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [DS.id]);
      await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, session_count, notes, date)
               VALUES ($1,$2,300000,$3,$4,10,$5, now() - interval '3 day')`, [DS.id, BG, DS.cases.physiotherapy, DEV, MARK]);
      same("م١٢. **خصمٌ حقيقيّ ولم يحضر**: يُرجع ٣٠٠ ألف وعشرَ جلساته كلَّها (قيمتُها بالسعر الثابت ٣٥٠ لا تمنع من يُرجع كلَّ ما بقي)",
        (await ask(mgr, { patientId: DS.id, caseId: DS.cases.physiotherapy, amount: 300_000, reason: "stopped_treatment", detail: "كلُّها", sessionsReturned: [{ treatmentType: DEV, sessionCount: 10 }] })).status, 201);
      same("م٦. **والمنعُ فوق صافي ما دفعه باقٍ**",
        (await ask(mgr, { patientId: O.id, caseId: O.cases.physiotherapy, amount: 600_000, reason: "overpaid", detail: "فوق المدفوع", sessionsReturned: [] })).status, 409);
    }

    // ══ ن. الحدُّ على آخر تجديدٍ وحده (قرارُ المالك ٢٠٢٦-١٢-٢٣، §4.hs التكملة ٦) ══════════════════════════════════════════════
    //  الشراءُ من بابَيه الحقيقيَّين («إضافة خدمة جديدة» و«الكلفة والجلسات») والقسطُ من «سداد من المتبقي»، ثمّ يُعتَّق السجلُّ أيّاماً.
    console.log("\n── ن. الحدُّ على آخر تجديدٍ وحده (§4.hs التكملة ٦) ──");
    {
      const ROB = "روبوت";
      const adm = { ...S.admin, branchId: BG };
      const fresh = async (label: string) => {
        const X = await mkPatient(label, [{ type: "physiotherapy", cost: 0 }], BG);
        await q(`UPDATE patients SET is_physiotherapy = true WHERE id = $1`, [X.id]);
        return { id: X.id, caseId: X.cases.physiotherapy };
      };
      type X = { id: number; caseId: number };
      const age = async (x: X, days: number) => {
        await q(`UPDATE payments SET date = date - make_interval(days => $2) WHERE patient_id = $1`, [x.id, days]);
        await q(`UPDATE visits SET visit_date = visit_date - make_interval(days => $2) WHERE patient_id = $1`, [x.id, days]);
        await q(`UPDATE cost_entries SET created_at = created_at - make_interval(days => $2) WHERE patient_id = $1`, [x.id, days]);
      };
      const buy = async (x: X, entries: { treatmentType: string; sessionCount: number; isFree?: boolean }[], paid?: number) => {
        const cost = entries.reduce((s, e) => s + (e.isFree ? 0 : e.sessionCount * (e.treatmentType === ROB ? 75_000 : 35_000)), 0);
        const r = await http("POST", `/api/patients/${x.id}/new-service`, adm, { serviceType: "additional_therapy", serviceCost: cost, initialPayment: paid ?? cost,
          treatmentEntries: entries.map((e) => ({ ...e, cost: e.isFree ? 0 : e.sessionCount * (e.treatmentType === ROB ? 75_000 : 35_000) })) });
        if (r.status >= 300) throw new Error(`new-service ${r.status} ${JSON.stringify(r.body)}`);
      };
      const pay = async (x: X, amount: number) => {
        const r = await http("POST", "/api/payments", adm, { patientId: x.id, branchId: BG, amount, settleCaseId: x.caseId });
        if (r.status >= 300) throw new Error(`settle ${r.status} ${JSON.stringify(r.body)}`);
      };
      const attend = (x: X, n: number, type = DEV) => q(`INSERT INTO visits (patient_id, branch_id, case_id, treatment_type, visit_date)
        SELECT $1,$2,$3,$4, now() FROM generate_series(1, $5::int)`, [x.id, BG, x.caseId, type, n]);
      const opt = async (x: X) => (await http("GET", `/api/patients/${x.id}/refund-options`, mgr)).body?.cases?.[0];
      const today = (await q(`SELECT ((now() + interval '3 hours')::date)::text AS d`))[0].d;
      const full = async (x: X) => (await (await import("./patient_refunds/store")).physioSessionStateTx(db as any, x.id, x.caseId)).state;

      //  **مثالُ المالك**: عشرون بـ٧٠٠ ألف وأربعٌ هدية حضر منها ٢١، ثمّ جدّد عشراً بـ٣٥٠ ألفاً وحضر أربعاً ⟵ ٢١٠ آلاف.
      const E = await fresh("تجديد");
      await buy(E, [{ treatmentType: DEV, sessionCount: 20 }, { treatmentType: DEV, sessionCount: 4, isFree: true }]);
      await age(E, 5); await attend(E, 21); await age(E, 5);
      const before = await opt(E);
      await buy(E, [{ treatmentType: DEV, sessionCount: 10 }]);
      await attend(E, 4);
      const eo = await opt(E);
      same("ن١. **مثالُ المالك**: قبل التجديد الحسابُ كما كان، وبعده ٣٥٠ − ٤ × ٣٥ = ٢١٠ آلاف مهما دُفع قبله",
        [before?.physioGuide?.renewals ?? null, before?.physioGuide?.available, eo?.physioGuide?.netPaid, eo?.physioGuide?.consumedValue, eo?.physioGuide?.available],
        [null, 0, 350_000, 140_000, 210_000]);
      same("ن٢. **النافذةُ تعرض التجديد**: يومُه وعشرُ جلسات و٣٥٠ ألفاً، والباقي ستٌّ منه وثلاثٌ من قبله لا تُسترجع",
        [eo?.physioGuide?.renewals, eo?.sessions?.map((r: any) => [r.bought, r.done, r.remaining, r.olderRemaining])],
        [[{ treatmentType: DEV, day: today, sessions: 10, gifts: 0, paid: 350_000, cost: 350_000 }], [[10, 4, 6, 3]]]);
      const eb = { patientId: E.id, caseId: E.caseId, reason: "stopped_treatment", detail: "توقّف بعد التجديد" };
      const over = await ask(mgr, { ...eb, amount: 211_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 6 }] });
      const seven = await ask(mgr, { ...eb, amount: 210_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 7 }] });
      same("ن٣. فوق الحدّ ⟵ ٤٠٩ يقول «لآخر تجديد»، والجلسةُ الباقية من قبله لا تُرجَع ⟵ ٤٠٩",
        [over.status, String(over.body?.error).includes("210,000") && String(over.body?.error).includes("لآخر تجديد"), seven.status], [409, true, 409]);
      const er = await ask(mgr, { ...eb, amount: 210_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 6 }] });
      const ecard = (await http("GET", `/api/patient-refunds/${er.body?.id}`, S.admin)).body;
      const ea = await http("POST", `/api/patient-refunds/${er.body?.id}/approve`, S.admin, { reduceCost: true });
      const after = await opt(E);
      same("ن٤. **الطلبُ والبطاقةُ والاعتماد**: ٢٠١ ثمّ ٢٠٠، والبطاقةُ بالتجديد؛ والعدّادُ ينقص الستَّ وهدايا ما قبله الثلاث، ولا يبقى ما يُسترجع",
        [er.status, ecard?.physioGuide?.renewals?.length, ecard?.physioBlocked, ea.status, ea.body?.sessionsReturned, (await full(E)).map((r) => r.remaining), after?.physioGuide?.available],
        [201, 1, false, 200, [{ giftCut: 3, olderGifts: 3, sessionCount: 9, treatmentType: DEV }], [0], 0]);

      //  التجديدُ بالتقسيط، والباقي المدفوعُ من قبله يبقى للمريض.
      const I = await fresh("تقسيط التجديد");
      await buy(I, [{ treatmentType: DEV, sessionCount: 10 }]);
      await age(I, 5); await attend(I, 7); await age(I, 5);
      await buy(I, [{ treatmentType: DEV, sessionCount: 10 }], 100_000);
      await age(I, 3); await pay(I, 80_000); await age(I, 2); await pay(I, 70_000); await attend(I, 2);
      const io = await opt(I);
      same("ن٥. **أقساطُ التجديد تُجمع** (١٠٠ + ٨٠ + ٧٠ = ٢٥٠) ناقصاً جلستين ⟵ ١٨٠، وثلاثٌ دفعها قبله ١٠٥ ⟵ ٢٨٥، والقسطُ ليس تجديداً",
        [io?.physioGuide?.netPaid, io?.physioGuide?.available, io?.physioGuide?.renewals?.length, io?.physioGuide?.renewals?.[0]?.cost, io?.sessions?.[0]?.olderRemaining],
        [250_000, 285_000, 1, 350_000, 3]);
      const ir = await ask(mgr, { patientId: I.id, caseId: I.caseId, amount: 175_000, reason: "stopped_treatment", detail: "خمسٌ من تجديده", sessionsReturned: [{ treatmentType: DEV, sessionCount: 5 }] });
      const ia = await http("POST", `/api/patient-refunds/${ir.body?.id}/approve`, S.admin, { reduceCost: true });
      same("ن٦. **الباقي المدفوعُ من قبل التجديد لا يُلغى**: أُرجعت خمسٌ ⟵ يبقى في العدّاد ثلاثٌ قبله وما اشتراه من التجديد بالدَّين",
        [ia.status, ia.body?.sessionsReturned, (await full(I))[0]?.remaining], [200, [{ sessionCount: 5, treatmentType: DEV }], 6]);

      //  دينٌ قديم: القسطُ يسدّده أوّلاً.
      const D = await fresh("دين قديم");
      await buy(D, [{ treatmentType: DEV, sessionCount: 10 }], 200_000);
      await age(D, 5); await attend(D, 10); await age(D, 5);
      await buy(D, [{ treatmentType: DEV, sessionCount: 10 }], 100_000);
      await age(D, 2); await pay(D, 200_000);
      const dopt = await opt(D);
      same("ن٧. **القسطُ يسدّد الدَّينَ الأقدم أوّلاً**: ١٥٠ من المئتين للشراء الأوّل والخمسون للتجديد ⟵ ١٥٠ ألفاً",
        [dopt?.physioGuide?.netPaid, dopt?.physioGuide?.available], [150_000, 150_000]);

      //  نوعان جُدّدا في يومين: آخرُ شراءٍ لكلّ نوع.
      const T = await fresh("نوعان");
      await buy(T, [{ treatmentType: DEV, sessionCount: 10 }, { treatmentType: ROB, sessionCount: 5 }]);
      await age(T, 5); await attend(T, 10); await attend(T, 5, ROB); await age(T, 5);
      await buy(T, [{ treatmentType: DEV, sessionCount: 10 }]);
      await age(T, 3);
      await buy(T, [{ treatmentType: ROB, sessionCount: 5 }]);
      const topt = await opt(T);
      same("ن٨. **آخرُ تجديدٍ لكلّ نوع**: أجهزةٌ ٣٥٠ ثمّ روبوت ٣٧٥ ⟵ ٧٢٥ ألفاً بتجديدين",
        [topt?.physioGuide?.available, topt?.physioGuide?.renewals?.map((r: any) => [r.treatmentType, r.paid]).sort()], [725_000, [[DEV, 350_000], [ROB, 375_000]].sort()]);

      //  ونوعٌ واحدٌ لم يُجدَّد يبقى بحسابه بجانب المجدَّد.
      const M = await fresh("نوعٌ لم يُجدَّد");
      await buy(M, [{ treatmentType: DEV, sessionCount: 10 }, { treatmentType: ROB, sessionCount: 4 }]);
      await age(M, 5); await attend(M, 10); await attend(M, 1, ROB); await age(M, 5);
      await buy(M, [{ treatmentType: DEV, sessionCount: 10 }]);
      const mopt = await opt(M);
      same("ن٩. من جدّد الأجهزةَ وحدها: ٣٥٠ للتجديد وروبوتُه بحسابه (٣٠٠ − ٧٥) ⟵ ٥٧٥ ألفاً، والتجديدُ المعروض واحد",
        [mopt?.physioGuide?.available, mopt?.physioGuide?.renewals?.length], [575_000, 1]);

      //  **خدمةٌ أُهديت كلُّها ليست تجديداً**، وهديةٌ سُجّلت خصماً تُلغى مع استرجاع ما بعدها (مراجعةُ Codex على #973).
      const discounted = async (x: X, n: number, price: number, finalPrice: number, type = DEV) => {
        const r = await http("POST", `/api/patients/${x.id}/new-service`, adm, { serviceType: "additional_therapy", serviceCost: price, initialPayment: finalPrice,
          treatmentEntries: [{ treatmentType: type, sessionCount: n, cost: price }],
          discount: finalPrice === 0 ? { isFree: true, reason: "humanitarian", note: "هدية" } : { finalPrice, reason: "humanitarian", note: "بكج" } });
        if (r.status >= 300) throw new Error(`discount ${r.status} ${JSON.stringify(r.body)}`);
      };
      const F = await fresh("خدمة مهداة");
      await buy(F, [{ treatmentType: DEV, sessionCount: 10 }]);
      await age(F, 5);
      await discounted(F, 4, 140_000, 0);
      const fopt = await opt(F);
      same("ن١٤. **أربعُ جلساتٍ مهداة كلُّها بعد الشراء ليست تجديداً** ⟵ يبقى له ٣٥٠ ألفاً",
        [fopt?.physioGuide?.renewals ?? null, fopt?.physioGuide?.available, fopt?.sessions?.[0]?.remaining], [null, 350_000, 14]);
      const G = await fresh("هدية بخصم");
      await discounted(G, 14, 490_000, 350_000);
      await age(G, 5); await attend(G, 10); await age(G, 5);
      await buy(G, [{ treatmentType: DEV, sessionCount: 10 }]);
      const gr = await ask(mgr, { patientId: G.id, caseId: G.caseId, amount: 350_000, reason: "stopped_treatment", detail: "أرجع التجديد كلَّه", sessionsReturned: [{ treatmentType: DEV, sessionCount: 10 }] });
      const ga = await http("POST", `/api/patient-refunds/${gr.body?.id}/approve`, S.admin, { reduceCost: true });
      same("ن١٥. **«١٤ بـ٣٥٠ ألفاً» هديتُها الأربع تُلغى** مع إرجاع التجديد ⟵ لا جلسةَ تبقى",
        [gr.status, ga.status, ga.body?.sessionsReturned, (await full(G)).map((r) => r.remaining)],
        [201, 200, [{ giftCut: 4, olderGifts: 4, sessionCount: 14, treatmentType: DEV }], [0]]);

      //  «الكلفة والجلسات» ثمّ قسطٌ: القيدُ يحمل العدد، ولا صفَّ دفعةٍ للشراء.
      const C = await fresh("تسعير");
      const price = async (n: number, gift = 0) => http("POST", `/api/patients/${C.id}/price-physio`, adm,
        { entries: [{ treatmentType: DEV, sessionCount: n }, ...(gift ? [{ treatmentType: DEV, sessionCount: gift, isFree: true }] : [])] });
      const c1 = await price(10); await pay(C, 350_000);
      await age(C, 5); await attend(C, 9); await age(C, 5);
      const c2 = await price(20, 4); await age(C, 1); await pay(C, 700_000); await attend(C, 5);
      const copt = await opt(C);
      same("ن١٠. **«الكلفة والجلسات» تجديدٌ أيضاً**: عشرون وأربعٌ هدية بـ٧٠٠ ألف حضر خمساً ⟵ ٥٢٥ ألفاً، وواحدةٌ دفعها قبله ⟵ ٥٦٠",
        [c1.status, c2.status, copt?.physioGuide?.available, copt?.physioGuide?.renewals?.[0]?.sessions, copt?.physioGuide?.renewals?.[0]?.gifts, copt?.sessions?.[0]?.olderRemaining],
        [200, 200, 560_000, 20, 4, 1]);
      await q(`UPDATE cost_entries SET notes = $2 WHERE patient_id = $1 AND source = 'physio_pricing'`, [C.id, `الكلفة والجلسات: ${DEV}`]);
      same("ن١١. والقيدُ القديم بلا عدد يُقرأ من كلفته", [(await opt(C))?.physioGuide?.available, (await opt(C))?.physioGuide?.renewals?.[0]?.sessions], [560_000, 20]);

      //  **قسطٌ قديمٌ يحمل نوعاً وعدداً** (قبل ٢٠٢٦-١١-٣٠) لا يرفع الكلفة ⟵ ليس تجديداً.
      const { physioRenewalFrom } = await import("./patient_refunds/renewal");
      const st = (bought: number, done: number) => [{ treatmentType: DEV, bought, done, remaining: bought - done, pending: 0, available: bought - done, price: 35_000 }] as any;
      const pr = (day: string, amount: number, sessions: number | null) => ({ type: DEV, sessions, free: false, returned: [], amount, day });
      const vs = (day: string, n: number) => Array.from({ length: n }, () => ({ treatmentType: DEV, details: null, notes: null, day }));
      same("ن١٢. **القسطُ القديم بعددِ جلساتٍ ليس تجديداً** ما دام على القسم دينٌ يغطّيه، ودفعتان بلا دينٍ بينهما شراءان",
        [physioRenewalFrom({ caseCost: 700_000, payments: [pr("2026-11-05", 350_000, 10), pr("2026-11-15", 350_000, 10)], visits: [], costs: [{ amount: 700_000, source: "new_service", notes: null, day: "2026-11-05" }] }, st(20, 0)),
         physioRenewalFrom({ caseCost: 700_000, payments: [pr("2026-11-05", 350_000, 10), pr("2026-11-15", 350_000, 10)], visits: vs("2026-11-16", 3),
           costs: [{ amount: 350_000, source: "session_backfill", notes: DEV, day: "2026-11-05" }, { amount: 350_000, source: "session_backfill", notes: DEV, day: "2026-11-15" }] }, st(20, 3))?.items.map((i) => [i.day, i.sessions, i.paid])],
        [null, [["2026-11-15", 10, 350_000]]]);
      //  بيعٌ أُلغي: خُفّضت الكلفةُ بثمنه ولا دفعةَ له.
      const sale = (day: string) => ({ treatmentType: DEV, details: "خدمة جديدة", notes: `جلسات علاج إضافية - ${DEV} (10 جلسة) (تكلفة: 350,000 د.ع)`, day });
      const two = [{ amount: 350_000, source: "new_service", notes: null, day: "2026-11-05" }, { amount: 350_000, source: "new_service", notes: null, day: "2026-11-15" }];
      same("ن١٣. **بيعٌ أُلغي وخُفّضت كلفتُه ليس تجديداً**؛ وتجديدٌ لم يُدفع له شيء ⟵ المدفوعُ له صفر",
        [physioRenewalFrom({ caseCost: 350_000, payments: [pr("2026-11-05", 350_000, 10)], visits: [sale("2026-11-05"), sale("2026-11-15")], costs: [...two, { amount: -350_000, source: "case_cost_edit", notes: null, day: "2026-11-16" }] }, st(10, 0)),
         physioRenewalFrom({ caseCost: 700_000, payments: [pr("2026-11-05", 350_000, 10)], visits: [sale("2026-11-05"), sale("2026-11-15")], costs: two }, st(20, 0))?.paid], [null, 0]);
      const third = physioRenewalFrom({ caseCost: 700_000, payments: [pr("2026-11-05", 350_000, 10), pr("2026-11-15", 350_000, 10)], visits: [sale("2026-11-05"), sale("2026-11-15"), sale("2026-11-20")],
        costs: [...two, { amount: 350_000, source: "new_service", notes: null, day: "2026-11-20" }, { amount: -350_000, source: "case_cost_edit", notes: null, day: "2026-11-21" }] }, st(20, 0));
      same("ن١٦. **وتخفيضُ البيع الملغى لا يُطرح من التجديد الذي قبله** ⟵ ثمنُه ٣٥٠ ولا دفعَ زائداً", [third?.items.map((i) => [i.day, i.paid, i.cost]), third?.paid, third?.cost],
        [[["2026-11-15", 350_000, 350_000]], 350_000, 350_000]);

      //  **استرجاعُ القديم ثمّ شراءُ جديدٍ في اليوم نفسِه** (مراجعةُ Codex على #973): لا يأكل الاسترجاعُ جلساتِ الجديد ولا ثمنَه.
      const N = await fresh("استرجاع ثم شراء");
      await buy(N, [{ treatmentType: DEV, sessionCount: 10 }]);
      await age(N, 5);
      const nBody = { patientId: N.id, caseId: N.caseId, amount: 350_000, reason: "stopped_treatment" };
      const back10 = [{ treatmentType: DEV, sessionCount: 10 }];
      const n1 = await ask(mgr, { ...nBody, detail: "أرجع القديم", sessionsReturned: back10 });
      const n1a = await http("POST", `/api/patient-refunds/${n1.body?.id}/approve`, S.admin, { reduceCost: true });
      await buy(N, [{ treatmentType: DEV, sessionCount: 10 }]);
      const nopt = await opt(N);
      const n0 = await ask(mgr, { ...nBody, detail: "بلا جلسات", sessionsReturned: [] });
      const n2 = await ask(mgr, { ...nBody, detail: "أرجع الجديد", sessionsReturned: back10 });
      const n2a = await http("POST", `/api/patient-refunds/${n2.body?.id}/approve`, S.admin, { reduceCost: true });
      const nend = await opt(N);
      same("ن١٧. **استرجاعٌ ثمّ شراءٌ في اليوم نفسِه** ⟵ ٣٥٠ بعشرٍ باقية، وبلا جلساتٍ ٤٠٩، وبعد إرجاعها لا شيء",
        [n1a.status, nopt?.physioGuide?.available, nopt?.physioGuide?.overpay, nopt?.sessions?.[0]?.remaining, n0.status, n2a.status, (await full(N))[0]?.remaining ?? 0, nend?.physioGuide?.available],
        [200, 350_000, 0, 10, 409, 200, 0, 0]);

      //  **استرجاعُ نوعٍ مع تخفيض كلفته لا ينقص كلفةَ نوعٍ أحدث** (مراجعةُ Codex على #973).
      const V = await fresh("نوعان واسترجاع");
      await buy(V, [{ treatmentType: DEV, sessionCount: 10 }, { treatmentType: ROB, sessionCount: 10 }]);
      await age(V, 5); await attend(V, 10); await attend(V, 10, ROB); await age(V, 5);
      await buy(V, [{ treatmentType: DEV, sessionCount: 10 }]); await age(V, 2);
      await buy(V, [{ treatmentType: ROB, sessionCount: 10 }]); await age(V, 2);
      const v1 = await ask(mgr, { patientId: V.id, caseId: V.caseId, amount: 350_000, reason: "stopped_treatment", detail: "أجهزته وحدها", sessionsReturned: back10 });
      const v1a = await http("POST", `/api/patient-refunds/${v1.body?.id}/approve`, S.admin, { reduceCost: true });
      await age(V, 2); await buy(V, [{ treatmentType: DEV, sessionCount: 10 }]);
      const vopt = await opt(V);
      same("ن١٨. **استرجاعُ الأجهزة لا ينقص كلفةَ الروبوت** ⟵ ٣٥٠ و٧٥٠ بثمنيهما ولا دفعَ زائداً",
        [v1a.status, vopt?.physioGuide?.available, vopt?.physioGuide?.overpay, vopt?.physioGuide?.renewals?.map((r: any) => [r.treatmentType, r.paid, r.cost]).sort()],
        [200, 1_100_000, 0, [[DEV, 350_000, 350_000], [ROB, 750_000, 750_000]].sort()]);
      //  **جلسةُ الصباح قبل تجديد الظهر من البكج القديم**، ولكلّ نوعٍ خصمُه في يومه (مراجعةُ Codex على #973).
      const W = await fresh("جلسة ثم تجديد");
      await buy(W, [{ treatmentType: DEV, sessionCount: 10 }]); await age(W, 5);
      await attend(W, 5); await buy(W, [{ treatmentType: DEV, sessionCount: 10 }]); await attend(W, 1);
      const wopt = await opt(W);
      same("ن٢٠. **خمسُ جلساتٍ سبقت التجديدَ في يومه لا تُخصم منه**، وما بعده يُخصم، والخمسُ الباقية من القديم تُسترجع (٣١٥ + ١٧٥)",
        [wopt?.physioGuide?.available, wopt?.sessions?.map((r: any) => [r.done, r.remaining, r.olderRemaining])], [490_000, [[1, 14, 5]]]);
      const K = await fresh("خصم لكل نوع");
      await buy(K, [{ treatmentType: DEV, sessionCount: 10 }]);
      await discounted(K, 10, 750_000, 375_000, ROB); await age(K, 5);
      await buy(K, [{ treatmentType: ROB, sessionCount: 10 }]);
      same("ن٢١. **خصمُ الروبوت لا يُنقص ثمنَ الأجهزة المشتراة في يومه** ⟵ ٣٥٠ + ٧٥٠، وروبوتُه القديم بما دفعه له ٣٧٥", [(await opt(K))?.physioGuide?.available], [1_475_000]);
      //  **هديةُ الصباح قبل تجديد الظهر من القديم، وهديةُ الحفظ نفسِه من التجديد** (مراجعةُ Codex على #973).
      const free = (at: string) => ({ type: DEV, sessions: 4, free: true, returned: [], amount: 0, day: "2026-11-15", at });
      const gift = (at: string, state: any) => physioRenewalFrom({ caseCost: 700_000, payments: [pr("2026-11-05", 350_000, 10), free(at), { ...pr("2026-11-15", 350_000, 10), at: "2026-11-15 12:00:01" }],
        visits: [sale("2026-11-05"), { ...sale("2026-11-15"), at: "2026-11-15 12:00:00" }, ...vs("2026-11-10", 10), ...vs("2026-11-15", 1).map((v) => ({ ...v, at: "2026-11-15 09:30:00" }))], costs: two }, state)?.rows[0];
      const g1 = gift("2026-11-15 09:00:00", st(24, 11)); const g2 = gift("2026-11-15 11:59:58", st(24, 11));
      same("ن٢٢. **هديةٌ سبقت التجديدَ في يومه وما حُضر منها لا تُخصم منه**، وما كُتب معه منه",
        [[g1?.bought, g1?.done, g1?.remaining, g1?.olderGifts], [g2?.bought, g2?.freeKnown]], [[10, 0, 10, 3], [14, 4]]);
      //  ══ التكملة ٧: ما دُفع قبل التجديد ولم يُحضر يُسترجع (قرارُ المالك ٢٠٢٦-١٢-٢٣) ══
      const O = await fresh("قديمٌ لم يُحضر");
      await buy(O, [{ treatmentType: DEV, sessionCount: 10 }]);
      await age(O, 5); await attend(O, 8); await age(O, 5);
      await buy(O, [{ treatmentType: DEV, sessionCount: 10 }]); await attend(O, 4);
      const oo = await opt(O);
      same("ن٢٣. **مثالُ المالك**: جلستان بـ٧٠ ألفاً من قبل، ثمّ عشرٌ بـ٣٥٠ حضر منها ٤ ⟵ ٢٨٠ ألفاً",
        [oo?.physioGuide?.available, oo?.physioGuide?.olderValue, oo?.sessions?.map((r: any) => [r.bought, r.done, r.remaining, r.olderPaid, r.olderGifts])], [280_000, 70_000, [[10, 4, 8, 2, 0]]]);
      const oBody = { patientId: O.id, caseId: O.caseId, reason: "stopped_treatment" };
      const oOver = await ask(mgr, { ...oBody, detail: "فوق الحدّ", amount: 281_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 8 }] });
      const o7 = await ask(mgr, { ...oBody, detail: "سبعٌ منها", amount: 245_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 7 }] });
      //  بلا تخفيض الكلفة — فلا يُقرأ ما استُرجع دَيناً يأكل الجلسةَ الباقية.
      const o7a = await http("POST", `/api/patient-refunds/${o7.body?.id}/approve`, S.admin, { reduceCost: false });
      const o7o = await opt(O);
      const o1 = await ask(mgr, { ...oBody, detail: "الأخيرة", amount: 35_000, sessionsReturned: [{ treatmentType: DEV, sessionCount: 1 }] });
      const o1a = await http("POST", `/api/patient-refunds/${o1.body?.id}/approve`, S.admin, { reduceCost: true });
      const oend = await opt(O);
      same("ن٢٤. **وتُطلب وتُعتمد على دفعتين**: سبعٌ ثمّ واحدة، ثمّ لا شيء — وفوق الحدّ ٤٠٩ يذكر القديمة",
        [oOver.status, String(oOver.body?.error).includes("70,000 جلساتٌ دُفعت قبله"), o7.status, o7a.status, o7a.body?.sessionsReturned, o7o?.physioGuide?.available, o7o?.sessions?.[0]?.olderPaid, o1a.status, (await full(O))[0]?.remaining, oend?.physioGuide?.available],
        [409, true, 201, 200, [{ olderPaid: 1, sessionCount: 7, treatmentType: DEV, olderPaidValue: 35_000 }], 35_000, 1, 200, 0, 0]);
      //  هديةُ البكج القديم حُضرت: لا تأكل ثمنَ ما بعدها؛ والقديمُ بالدَّين لا يُسترجع.
      const y = (o: { pays: any[]; att: [string, number][]; cost: number; days: string[]; state: any }) => {
        const ren = physioRenewalFrom({ caseCost: o.cost, payments: o.pays, visits: [...o.days.map(sale), ...o.att.flatMap(([d, n]) => vs(d, n))], costs: o.days.map((day) => ({ amount: 350_000, source: "new_service", notes: null, day })) }, o.state);
        const net = o.pays.reduce((s, x) => s + x.amount, 0);
        const g = guideOf(ren, net, ren?.rows, 0, o.cost); return [g.available, ren?.rows[0]?.olderPaid, ren?.rows[0]?.olderGifts, ren?.rows[0]?.olderRemaining, g.consumedValue];
      };
      const { physioRenewalGuide: guideOf } = await import("@shared/patient_refunds");
      const gift4 = { type: DEV, sessions: 4, free: true, returned: [], amount: 0, day: "2026-11-05" };
      same("ن٢٥. **الهديةُ المحضورة من بكجٍ قديم لا تأكل ثمنَ الذي بعده**: ١٤ حُضرت كلُّها، ثمّ عشرٌ لم تُحضر، ثمّ تجديد ⟵ ٧٠٠",
        y({ pays: [pr("2026-11-05", 350_000, 10), gift4, pr("2026-11-10", 350_000, 10), pr("2026-11-20", 350_000, 10)], att: [["2026-11-06", 10], ["2026-11-07", 4]], cost: 1_050_000,
          days: ["2026-11-05", "2026-11-10", "2026-11-20"], state: st(34, 14) }), [700_000, 10, 0, 10, 0]);
      same("ن٢٦. **والهديةُ الباقية لا تُسترجع، والمشترى بالدَّين لا يُسترجع ولا يُلغى**",
        [y({ pays: [pr("2026-11-05", 350_000, 10), gift4, pr("2026-11-20", 350_000, 10)], att: [["2026-11-06", 8]], cost: 700_000, days: ["2026-11-05", "2026-11-20"], state: st(24, 8) }),
         y({ pays: [pr("2026-11-05", 175_000, 10), pr("2026-11-20", 350_000, 10)], att: [["2026-11-06", 3]], cost: 700_000, days: ["2026-11-05", "2026-11-20"], state: st(20, 3) })],
        [[420_000, 2, 4, 6, 0], [420_000, 2, 0, 7, 0]]);
      same("ن٢٧. **وما حضره بعد التجديد فوق جلساته أُخذ من القديم المدفوع** فلا يُخصم من مال التجديد: ١٢ حضرها بعد عشر التجديد وله خمسٌ قبله ⟵ ١٠٥",
        y({ pays: [pr("2026-11-05", 350_000, 10), pr("2026-11-20", 350_000, 10)], att: [["2026-11-06", 5], ["2026-11-21", 12]], cost: 700_000, days: ["2026-11-05", "2026-11-20"], state: st(20, 17) }), [105_000, 3, 0, 3, 350_000]);
      //  **سعران وهديةُ تجديد** (مراجعةُ Codex على #974).
      const { physioGiftCut, physioRefundErrors } = await import("@shared/patient_refunds");
      const twoPrices = (refund: any[], state: any) => {
        const ren = physioRenewalFrom({ caseCost: 600_000, payments: [pr("2026-10-05", 250_000, 10), pr("2026-11-15", 350_000, 10), ...refund], visits: [sale("2026-10-05"), sale("2026-11-15"), ...vs("2026-10-10", 8), ...vs("2026-11-16", 4)],
          costs: [{ amount: 250_000, source: "new_service", notes: null, day: "2026-10-05" }, { amount: 350_000, source: "new_service", notes: null, day: "2026-11-15" }] }, state);
        return { ren, g: guideOf(ren, 600_000 + refund.reduce((s, x) => s + x.amount, 0), ren?.rows, 0, 600_000) };
      };
      const t0 = twoPrices([], st(20, 12)); const sevenBack = [{ treatmentType: DEV, sessionCount: 7 }];
      const cut7 = physioGiftCut(t0.ren?.rows, sevenBack, t0.g.refundable - t0.g.olderValue! - 235_000, t0.g);
      const t1 = twoPrices([{ ...pr("2026-11-20", -235_000, 0), sessions: null, returned: cut7 }], st(13, 12));
      same("ن٢٨. **كلُّ جزءٍ بسعر شرائه**: سبعٌ بـ٢٣٥ (ستٌّ بـ٣٥ وقديمةٌ بـ٢٥) ثمّ القديمةُ الأخيرة بـ٢٥ كاملةً",
        [t0.g.available, physioRefundErrors(235_000, sevenBack, t0.ren?.rows, t0.g), cut7, t1.g.available, physioRefundErrors(25_000, [{ treatmentType: DEV, sessionCount: 1 }], t1.ren?.rows, t1.g)],
        [260_000, [], [{ treatmentType: DEV, sessionCount: 7, olderPaid: 1, olderPaidValue: 25_000 }], 25_000, []]);
      const gifted = physioRenewalFrom({ caseCost: 600_000, payments: [pr("2026-10-05", 250_000, 10), pr("2026-11-15", 350_000, 10), { ...gift4, day: "2026-11-15" }], visits: [sale("2026-10-05"), sale("2026-11-15"), ...vs("2026-10-10", 8), ...vs("2026-11-16", 4)],
        costs: [{ amount: 250_000, source: "new_service", notes: null, day: "2026-10-05" }, { amount: 350_000, source: "new_service", notes: null, day: "2026-11-15" }] }, st(24, 12));
      const gg = guideOf(gifted, 600_000, gifted?.rows, 0, 600_000); const eightBack = [{ treatmentType: DEV, sessionCount: 8 }];
      same("ن٢٩. **القديمُ المدفوع قبل هدية التجديد**: ثمانٍ بـ٢٦٠ ⟵ ستٌّ من التجديد واثنتان قديمتان، وتُلغى الهديةُ الأربع فلا يبقى شيء",
        [gg.available, gifted?.rows[0]?.remaining, physioRefundErrors(260_000, eightBack, gifted?.rows, gg), physioGiftCut(gifted?.rows, eightBack, gg.refundable - gg.olderValue! - 260_000, gg)],
        [260_000, 12, [], [{ treatmentType: DEV, sessionCount: 12, giftCut: 4, olderPaid: 2, olderPaidValue: 50_000 }]]);
      //  استرجاعٌ جزئيّ ألغى هديةَ بكجٍ أقدم: تُطرح من بكجها، فالباقي = الحدُّ − ما استُرجع.
      const three = (extra: any[], cost: number, state: any) => { const pays = [pr("2026-10-05", 275_000, 11), { ...gift4, sessions: 1, day: "2026-10-05" }, pr("2026-11-05", 315_000, 9), pr("2026-12-05", 35_000, 1), ...extra];
        const ren = physioRenewalFrom({ caseCost: cost, payments: pays, visits: [sale("2026-10-05"), sale("2026-11-05"), sale("2026-12-05"), ...vs("2026-11-09", 1), ...vs("2026-12-09", 9)],
          costs: [[275_000, "2026-10-05"], [315_000, "2026-11-05"], [35_000, "2026-12-05"]].map(([amount, day]: any) => ({ amount, source: "new_service", notes: null, day })) }, state);
        return { ren, g: guideOf(ren, pays.reduce((s, x) => s + x.amount, 0), ren?.rows, 0, cost) }; };
      const h0 = three([], 625_000, st(22, 10)); const hCut = physioGiftCut(h0.ren?.rows, [{ treatmentType: DEV, sessionCount: 5 }], h0.g.netPaid - 175_000 - h0.g.consumedValue, h0.g);
      const h1 = three([{ ...pr("2026-12-20", -175_000, 0), sessions: null, returned: hCut }], 625_000, st(16, 10));
      same("ن٣٠. **هديةٌ ملغاة من بكجٍ أقدم لا تُنقص مدفوعَ الذي بعده**: ٣٦٥ ثمّ استُرجع ١٧٥ ⟵ ١٩٠", [h0.g.available, hCut, h1.g.available],
        [365_000, [{ treatmentType: DEV, sessionCount: 6, olderPaid: 5, olderPaidValue: 175_000, giftCut: 1, olderGifts: 1 }], 190_000]);
      const { physioRenewalGuide } = await import("@shared/patient_refunds");
      const fake = { items: [], rows: [], paid: 350_000, cost: 0 };
      same("ن١٩. **لا دفعَ زائداً للتجديد فوق زيادة القسم الحقيقية**", [physioRenewalGuide(fake, 700_000, [], 0, 700_000).overpay, physioRenewalGuide(fake, 750_000, [], 0, 700_000).overpay], [0, 50_000]);
    }

  } finally {
    await cleanup().catch((e) => console.error("cleanup failed", e));
    httpServer.close();
    await pool.end();
  }
  console.log(failures ? `\n❌ ${failures} failed` : "\n✅ all passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
