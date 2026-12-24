// **قاصة ذمة المستشفى — ذي قار** (طلبُ المالك ٢٠٢٦-١٢-٠٦، ترحيل ٢٣٩، §4.jd) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:hospital-custody`.
//
//   • **أ**: القواعدُ الخالصة — التنبيهان الأحمران (النسبة، والفرقُ عمّا أُرسل) لا يمنعان، والحدُّ وتداخلُ الأيّام.
//   • **ب**: «نهاية الوارد» — لا يتجاوز واردَ اليوم الذي لم يُرسَل، للمحاسب والمدير والمسؤول لا الاستقبال، والماضي للمسؤول، وما قبل البدء ولا فرعٌ بلا مستشفى.
//   • **ج**: الورقة — الإرسالُ في الصادر والباقي ينقص، ومربّعُ الذمّة بأرقامه، والعزلُ التلقائيّ يقف من يوم البدء وما قبله باقٍ.
//   • **د**: التسوية — سطرُ عودةٍ بالمجموع ومصروفُ نسبةٍ وتسليمٌ معتمَد (مربّعُ «نسبة مستشفى العين» لا يتحرّك)، والتنبيهُ لا يمنع،
//     والتداخلُ والتجاوزُ يمنعان، وما قبل البدء يُردّ، والمطابِقُ لا يمسّ مصروفَ التسوية.
//   • **هـ**: الحذفُ — سطرُ العودة لا يُعدَّل ولا يُحذف، والتسويةُ للمسؤول وحده وتعيد المبلغ، والإرسالُ لا يُحذف إن أنزل الذمّةَ تحت الصفر.
//   • **و**: دفترُ الأطراف بالإجراء نفسِه.
//   • **ز** (ترحيل ٢٤٠): مستحقّ على المستشفى عن الاسترجاع — ١٠٪ من كلّ استرجاعٍ «نعم» بأسماء المرضى، والخانةُ الثالثة تحصّله جزئياً والباقي يبقى.
//   • **ط** (التكملة ٤): طلبُ تغيير رقمٍ في الذمّة — مديرُ الفرع ثمّ المسؤول، وطلبُ المدير يكفيه المسؤول، والانحرافُ ٤٠٩.
//   • **ي** (التكملة ٥): «نهاية الوارد» ليومٍ فات.
//   • **ك** (مراجعةُ Codex): التسويةُ الأقدم لا تأخذ ما استهلكته اللاحقة، والاعتمادُ ذرّةٌ واحدة لا يُنفَّذ مرّتين.
//   • **ح** (التكملة ٢): الواردُ كاملاً إلى الذمّة — الاسترجاعُ لا يُنقص ما يُرسَل، ويُدفع من رصيد قاصة المركز.

export {};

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
const OPEN = ymdShift(TODAY, -8), AUTO = ymdShift(TODAY, -6), PRE = ymdShift(TODAY, -4);
const C1 = ymdShift(TODAY, -3), C2 = ymdShift(TODAY, -2), C3 = ymdShift(TODAY, -1);
//  يوما البدء قبل اليوم في الاختبار وحده — قبل أيّ استيراد.
process.env.HOSPITAL_AUTO_START_TEST = AUTO;
process.env.HOSPITAL_CUSTODY_START_TEST = C1;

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
const MARK = "اختبار-قاصة-الذمة";
const DQ = 9716, BG = 9717;
const ADMIN = 9724, ACC = 9725, MGR = 9726, RECV = 9727;
const USERS = [ADMIN, ACC, MGR, RECV];
const BRANCHES = [DQ, BG];

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: DQ, accessibleBranches: BRANCHES, displayName: "المسؤول", permissions: {} },
  acc: { userId: ACC, role: "accountant", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "منتظر", permissions: {} },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "مدير ذي قار", permissions: {} },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "زينب", permissions: {} },
};

async function main() {
  const express = (await import("express")).default;
  const { createServer } = await import("http");
  const { pool } = await import("./db");
  const { registerRoutes } = await import("./routes");
  const { storage } = await import("./storage");
  const hospital = await import("./hospital_ratio/store");
  const { HOSPITAL_CUSTODY_START, HOSPITAL_CUSTODY_START_DEFAULT, settlementWarnings, rangesOverlap, custodySendable, refundDayWarning, baghdadToday } = await import("@shared/hospital_custody");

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
  async function mkPatient(label: string, type: string, cost: number) {
    const [p] = await q<{ id: number }>(
      `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id, total_cost, patient_classification)
       VALUES ($1,'07709998866',$2,'40','172','78','حالة',$3,$4,'new') RETURNING id`, [`${MARK} ${label}`, MARK, DQ, cost]);
    const [c] = await q<{ id: number }>(`INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
       VALUES ($1,$2,$3,$4,'manual','active') RETURNING id`, [p.id, DQ, type, cost]);
    return { id: Number(p.id), caseId: Number(c.id) };
  }
  const payOn = (patientId: number, caseId: number, amount: number, day: string, tag: string) =>
    q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, notes, date)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamp)`, [patientId, DQ, amount, caseId, tag, MARK, `${day} 09:00:00`]);
  const hospitalRows = (section: string) => q<{ day: string; amount: number; sub: string | null }>(
    `SELECT expense_date::text AS day, amount, subcategory AS sub FROM expenses
      WHERE branch_id=$1 AND category='hospital_percentage' AND section=$2 ORDER BY expense_date, id`, [DQ, section]);
  const sheet = async (book: string, day: string, s = S.admin) =>
    (await http("GET", `/api/cash-book?branchId=${DQ}&book=${book}&date=${day}`, s)).body;
  const send = (s: any, book: string, date: string, amount: number) =>
    http("POST", "/api/cash-book/custody/send", s, { branchId: DQ, book, date, amount });
  const settle = (s: any, book: string, date: string, from: string, to: string, received: number, share: number) =>
    http("POST", "/api/cash-book/custody/settlements", s, { branchId: DQ, book, date, from, to, received, share });

  async function cleanup() {
    await q(`DELETE FROM custody_change_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]).catch(() => undefined);
    await q(`DELETE FROM hospital_custody_settlements WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM hospital_ratio_deliveries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    for (const id of (await q<{ id: number }>(`SELECT id FROM patients WHERE referral_source = $1`, [MARK])).map((r) => Number(r.id))) {
      await storage.deletePatient(id).catch((e: any) => console.error("cleanup", id, e?.message));
    }
    await q(`DELETE FROM expenses WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM cash_book_prints WHERE branch_id = ANY($1::int[])`, [BRANCHES]).catch(() => undefined);
    await q(`DELETE FROM cash_book_entries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM cash_book_openings WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
    await q(`DELETE FROM audit_log WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  }

  await q(`INSERT INTO branches (id, name) VALUES ($1,$2),($3,$4) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
    [DQ, `${MARK} ذي قار`, BG, `${MARK} بغداد`]);
  for (const [id, role, name] of [[ADMIN, "admin", "المسؤول"], [ACC, "accountant", "منتظر"], [MGR, "branch_manager", "مدير ذي قار"], [RECV, "reception", "زينب"]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_payments)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, display_name=EXCLUDED.display_name`,
      [id, `hc_u${id}`, name, role, DQ, JSON.stringify(role === "admin" ? BRANCHES : [DQ])]);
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
    same("أ١. يومُ البدء الحقيقيّ السبت ٢٠٢٦-١٢-٠٥، والاختبارُ وحده يقدّمه", [HOSPITAL_CUSTODY_START_DEFAULT, HOSPITAL_CUSTODY_START], ["2026-12-05", C1]);
    same("أ٢. نسبةٌ ١٠٪ تماماً وما أُرسل يساوي المجموع ⟵ لا تنبيه",
      settlementWarnings({ received: 630_000, share: 70_000, pct: 10, sentInRange: 700_000 }), []);
    same("أ٣. فرقٌ حتى ألف دينار في النسبة مقبول",
      settlementWarnings({ received: 630_500, share: 69_500, pct: 10, sentInRange: 700_000 }).map((w) => w.code), []);
    same("أ٤. نسبةٌ تخالف ١٠٪ ومجموعٌ يخالف ما أُرسل ⟵ تنبيهان بسببهما",
      settlementWarnings({ received: 600_000, share: 50_000, pct: 10, sentInRange: 700_000 }).map((w) => w.code), ["pct", "sent"]);
    const w = settlementWarnings({ received: 600_000, share: 50_000, pct: 10, sentInRange: 700_000 });
    check(w.every((x) => x.text.length > 10), "أ٥. كلُّ تنبيهٍ يذكر سببه نصّاً", JSON.stringify(w));
    same("أ٦. تداخلُ الأيّام والحدّ", [rangesOverlap({ from: "a1", to: "a3" }, { from: "a3", to: "a4" }), rangesOverlap({ from: "a1", to: "a2" }, { from: "a3", to: "a4" }),
      custodySendable(500, 200), custodySendable(100, 300)], [true, false, 300, 0]);

    // ══ تمهيد ═════════════════════════════════════════════════════════════════════════════════
    for (const book of ["devices", "physio"]) {
      const r = await http("POST", "/api/cash-book/opening", S.admin, { branchId: DQ, book, openingDate: OPEN, cash: 1_000_000 });
      if (r.status !== 200) console.log("opening", r.status, r.body);
    }
    const A = await mkPatient("أحمد", "physiotherapy", 3_000_000);
    const B = await mkPatient("باقر", "prosthetic", 5_000_000);
    await payOn(A.id, A.caseId, 500_000, PRE, "علاج طبيعي");
    await payOn(A.id, A.caseId, 400_000, C1, "علاج طبيعي");
    await payOn(A.id, A.caseId, 300_000, C2, "علاج طبيعي");
    await payOn(A.id, A.caseId, 200_000, TODAY, "علاج طبيعي");
    await payOn(B.id, B.caseId, 1_000_000, C1, "أطراف صناعية");
    await hospital.reconcileBranch(DQ);

    // ══ ب. نهاية الوارد ═══════════════════════════════════════════════════════════════════════
    console.log("\n── ب. نهاية الوارد ──");
    same("ب١. الاستقبالُ لا يرسل ⟵ ٤٠٣", (await send(S.recv, "physio", TODAY, 1000)).status, 403);
    same("ب٢. المحاسبُ في يومٍ ماضٍ ⟵ ٤٠٣ (الماضي للمسؤول)", (await send(S.acc, "physio", C1, 1000)).status, 403);
    const over = await send(S.acc, "physio", TODAY, 250_000);
    same("ب٣. **فوق وارد اليوم ⟵ ٤٠٩** بالحدّ مكتوباً", [over.status, /200,000|200000/.test(String(over.body?.error))], [409, true]);
    same("ب٤. المحاسبُ يرسل وارد اليوم كلَّه ⟵ ٢٠٠", (await send(S.acc, "physio", TODAY, 200_000)).status, 200);
    same("ب٥. ثمّ ديناراً واحداً ⟵ ٤٠٩ (أُرسل كلُّه)", (await send(S.mgr, "physio", TODAY, 1)).status, 409);
    same("ب٦. المسؤولُ يرسل أيّاماً ماضية", [(await send(S.admin, "physio", C1, 400_000)).status, (await send(S.admin, "physio", C2, 150_000)).status,
      (await send(S.admin, "physio", C2, 150_000)).status], [200, 200, 200]);
    same("ب٧. ما قبل يوم البدء ⟵ ٤٠٠", (await send(S.admin, "physio", PRE, 1000)).status, 400);
    same("ب٨. فرعٌ بلا نسبة مستشفى ⟵ ٤٠٠", (await http("POST", "/api/cash-book/custody/send", S.admin, { branchId: BG, book: "devices", date: TODAY, amount: 1 })).status, 400);
    same("ب٩. مديرُ الفرع يرسل (من مدخولٍ آخر في يومه)", await (async () => {
      await http("POST", "/api/cash-book/rows", S.admin, { branchId: DQ, book: "physio", date: TODAY, kind: "income_other", amount: 10_000, note: "وارد آخر" });
      return (await send(S.mgr, "physio", TODAY, 10_000)).status;
    })(), 200);

    // ══ ج. الورقة ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── ج. الورقة ──");
    same("ج١. **العزلُ التلقائيّ يقف من يوم البدء**: صفُّ ما قبله وحده (٥٠ ألفاً)، وأيّامُ الذمّة بلا صفّ — والأطرافُ كذلك",
      [(await hospitalRows("physio")).map((r) => [r.day, r.amount]), (await hospitalRows("prosthetic")).length], [[[PRE, 50_000]], 0]);
    const sC2 = await sheet("physio", C2);
    //  ١٬٠٠٠٬٠٠٠ + ٥٠٠ − ٥٠ (عزل PRE) + ٤٠٠ − ٤٠٠ + ٣٠٠ − ٣٠٠ = ١٬٤٥٠٬٠٠٠
    same("ج٢. الإرسالُ في الصادر والباقي ينقص به: نهايةُ C2 = ١٬٤٥٠٬٠٠٠", sC2?.totals?.remaining, 1_450_000);
    check((sC2?.rows ?? []).some((r: any) => r.kind === "custody_out" && r.column === "expense" && r.amount === 150_000),
      "ج٣. سطرُ «نهاية الوارد» في عمود الصادر", JSON.stringify(sC2?.rows));
    const sT = await sheet("physio", TODAY, S.acc);
    same("ج٤. مربّعُ الذمّة اليوم: من أمس ٧٠٠ + اليوم ٢١٠ = ٩١٠، ولا يُرسَل شيءٌ بعد",
      [sT?.custodyBox?.prev, sT?.custodyBox?.sent, sT?.custodyBox?.remaining, sT?.custodyBox?.dayIncome, sT?.custodyBox?.sendable], [700_000, 210_000, 910_000, 210_000, 0]);
    same("ج٥. الأيّامُ التي لم يُتحاسب عليها", (sT?.custodyBox?.unsettled ?? []).map((d: any) => [d.day, d.sent]), [[C1, 400_000], [C2, 300_000], [TODAY, 210_000]]);
    same("ج٦. نهايةُ اليوم: ١٬٤٥٠٬٠٠٠ + ٢١٠ − ٢١٠", sT?.totals?.remaining, 1_450_000);
    same("ج٧. ما قبل يوم البدء بلا مربّع", (await sheet("physio", PRE))?.custodyBox, null);
    const hospBefore = sT?.hospitalBox?.remaining;

    // ══ د. التسوية ════════════════════════════════════════════════════════════════════════════
    console.log("\n── د. التسوية ──");
    same("د١. الاستقبالُ لا يسوّي ⟵ ٤٠٣", (await settle(S.recv, "physio", TODAY, C1, C2, 630_000, 70_000)).status, 403);
    same("د٢. أيّامٌ قبل البدء ⟵ ٤٠٠", (await settle(S.admin, "physio", TODAY, PRE, C1, 1000, 0)).status, 400);
    const prev = await http("GET", `/api/cash-book/custody/preview?branchId=${DQ}&book=physio&date=${TODAY}&from=${C1}&to=${C2}`, S.acc);
    same("د٣. المعاينةُ: ما أُرسل في C1–C2 = ٧٠٠ ألف", [prev.status, prev.body?.sentInRange ?? prev.body?.sent], [200, 700_000]);
    const s1 = await settle(S.acc, "physio", TODAY, C1, C2, 630_000, 70_000);
    same("د٤. **منتظر يسوّي C1–C2 بالرقمين** ⟵ ٢٠٠ بلا تنبيه", [s1.status, s1.body?.warnings?.length], [200, 0]);
    const ret = await q(`SELECT amount, entry_date::text AS day, deleted_at FROM cash_book_entries WHERE id=$1`, [s1.body?.returnEntryId]);
    same("د٥. سطرُ عودةٍ إلى قاصة المركز بالمجموع (٧٠٠ ألف) في يوم التسوية", ret.map((r) => [r.amount, r.day, r.deleted_at]), [[700_000, TODAY, null]]);
    same("د٦. مصروفُ نسبة المستشفى بالرقم الثاني موسوماً", (await hospitalRows("physio")).filter((r) => r.day === TODAY).map((r) => [r.amount, r.sub]), [[70_000, "custody_settlement"]]);
    const del = await q(`SELECT amount, status, delivered_on::text AS day FROM hospital_ratio_deliveries WHERE id=$1`, [s1.body?.deliveryId]);
    same("د٧. وتسليمٌ معتمَد بالمبلغ نفسِه", del.map((r) => [r.amount, r.status, r.day]), [[70_000, "approved", TODAY]]);
    const sT2 = await sheet("physio", TODAY, S.acc);
    same("د٨. الذمّةُ ٩١٠ − ٧٠٠ = ٢١٠، والقاصةُ + ٧٠٠ − ٧٠ = ٢٬٠٨٠٬٠٠٠", [sT2?.custodyBox?.remaining, sT2?.totals?.remaining], [210_000, 2_080_000]);
    same("د٩. **مربّعُ «نسبة مستشفى العين» لا يتحرّك** بالتسوية", sT2?.hospitalBox?.remaining, hospBefore);
    same("د١٠. أيّامُ C1–C2 خرجت من «لم يُتحاسب عليها»", (sT2?.custodyBox?.unsettled ?? []).map((d: any) => d.day), [TODAY]);
    const ov = await settle(S.acc, "physio", TODAY, C2, TODAY, 100_000, 0);
    same("د١١. **أيّامٌ سُوّيت ⟵ ٤٠٩**", [ov.status, /لا تُسوّى مرّتين/.test(String(ov.body?.error))], [409, true]);
    same("د١٢. **فوق رصيد الذمّة ⟵ ٤٠٩**", (await settle(S.acc, "physio", TODAY, TODAY, TODAY, 300_000, 0)).status, 409);
    const s2 = await settle(S.mgr, "physio", TODAY, TODAY, TODAY, 190_000, 5_000);
    same("د١٣. **التنبيهُ الأحمر لا يمنع**: نسبةٌ ومجموعٌ يخالفان ⟵ ٢٠٠ بتنبيهين", [s2.status, (s2.body?.warnings ?? []).map((x: any) => x.code)], [200, ["pct", "sent"]]);
    const aud = await q(`SELECT notes FROM audit_log WHERE entity_type='hospital_custody_settlement' AND entity_id=$1`, [s2.body?.id]);
    check(aud.length === 1 && /تنبيه/.test(String(aud[0].notes)), "د١٤. التنبيهُ في سطر التدقيق", JSON.stringify(aud));
    await hospital.reconcileBranch(DQ);
    same("د١٥. **المطابِقُ لا يمسّ مصروفَ التسوية**", (await hospitalRows("physio")).filter((r) => r.day === TODAY).map((r) => r.amount), [70_000, 5_000]);
    same("د١٦. القائمة", (await http("GET", `/api/cash-book/custody/settlements?branchId=${DQ}&book=physio`, S.acc)).body?.length, 2);

    // ══ هـ. الحذف ═════════════════════════════════════════════════════════════════════════════
    console.log("\n── هـ. الحذف ──");
    same("هـ١. سطرُ العودة لا يُعدَّل ولا يُحذف من الدفتر",
      [(await http("PATCH", `/api/cash-book/rows/entry/${s1.body.returnEntryId}`, S.admin, { amount: 1 })).status,
       (await http("DELETE", `/api/cash-book/rows/entry/${s1.body.returnEntryId}`, S.admin)).status], [400, 400]);
    same("هـ٢. حذفُ التسوية لغير المسؤول ⟵ ٤٠٣", (await http("DELETE", `/api/cash-book/custody/settlements/${s1.body.id}`, S.acc)).status, 403);
    const outC1 = (await q(`SELECT id FROM cash_book_entries WHERE branch_id=$1 AND book='physio' AND kind='custody_out' AND entry_date=$2`, [DQ, C1]))[0];
    //  الذمّةُ الآن ٩١٠ − ٧٠٠ − ١٩٥ = ١٥ ألفاً: حذفُ إرسال C1 (٤٠٠) ينزلها تحت الصفر.
    same("هـ٣. **حذفُ إرسالٍ يُنزل الذمّةَ تحت الصفر ⟵ ٤٠٩**", (await http("DELETE", `/api/cash-book/rows/entry/${outC1.id}`, S.admin)).status, 409);
    same("هـ٤. المسؤولُ يحذف التسوية", (await http("DELETE", `/api/cash-book/custody/settlements/${s1.body.id}`, S.admin)).status, 200);
    same("هـ٥. سطرُ العودة محذوفٌ ناعماً، والمصروفُ والتسليمُ زالا",
      [(await q(`SELECT deleted_at IS NOT NULL AS d FROM cash_book_entries WHERE id=$1`, [s1.body.returnEntryId]))[0]?.d,
       (await q(`SELECT 1 FROM expenses WHERE id=$1`, [s1.body.shareExpenseId])).length,
       (await q(`SELECT 1 FROM hospital_ratio_deliveries WHERE id=$1`, [s1.body.deliveryId])).length], [true, 0, 0]);
    const sT3 = await sheet("physio", TODAY, S.acc);
    same("هـ٦. عاد المبلغُ إلى الذمّة (٩١٠ − ١٩٥ = ٧١٥)", sT3?.custodyBox?.remaining, 715_000);
    same("هـ٧. وحذفُ إرسال C1 يمرّ الآن", (await http("DELETE", `/api/cash-book/rows/entry/${outC1.id}`, S.admin)).status, 200);
    same("هـ٨. مبلغُ الإرسال لا يُعدَّل (يُحذف ويُكتب)",
      (await http("PATCH", `/api/cash-book/rows/entry/${(await q(`SELECT id FROM cash_book_entries WHERE branch_id=$1 AND book='physio' AND kind='custody_out' AND entry_date=$2 AND deleted_at IS NULL LIMIT 1`, [DQ, C2]))[0].id}`, S.admin, { amount: 1 })).status, 400);

    // ══ و. دفتر الأطراف ═══════════════════════════════════════════════════════════════════════
    console.log("\n── و. دفتر الأطراف ──");
    same("و١. نهايةُ الوارد في دفتر الأطراف", [(await send(S.admin, "devices", C1, 1_000_001)).status, (await send(S.admin, "devices", C1, 1_000_000)).status], [409, 200]);
    const sd = await settle(S.acc, "devices", TODAY, C1, C3, 900_000, 100_000);
    same("و٢. التسويةُ في دفتر الأطراف بلا تنبيه", [sd.status, sd.body?.warnings?.length], [200, 0]);
    same("و٣. مصروفُها في قسم الأطراف", (await hospitalRows("prosthetic")).map((r) => [r.day, r.amount, r.sub]), [[TODAY, 100_000, "custody_settlement"]]);
    const sdv = await sheet("devices", TODAY, S.acc);
    same("و٤. ذمّةُ الأطراف صفر، وقاصتُها ١٬٠٠٠٬٠٠٠ + ١٬٠٠٠ − ١٬٠٠٠ + ١٬٠٠٠ − ١٠٠ = ١٬٩٠٠٬٠٠٠",
      [sdv?.custodyBox?.remaining, sdv?.totals?.remaining], [0, 1_900_000]);
    same("و٥. ودفترُ العلاج الطبيعي لم يتأثّر بها", (await sheet("physio", TODAY, S.acc))?.custodyBox?.remaining, 715_000 - 400_000);

    // ══ ز. مستحقّ على المستشفى عن الاسترجاع (ترحيل ٢٤٠) ═══════════════════════════════════════════
    console.log("\n── ز. مستحقّ الاسترجاع ──");
    const refund = (patientId: number, caseId: number, amount: number, deductHospital: boolean) =>
      http("POST", "/api/patient-refunds", S.admin, { patientId, caseId, amount, reason: "overpaid", detail: "زيادة في الدفع",
        sessionsReturned: [], deductHospital, reduceCost: false });
    const opts = await http("GET", `/api/patients/${B.id}/refund-options`, S.admin);
    //  مريضٌ دفع قبل بدء العزل وحده — كان الاقتراحُ له «لا» (§4.fz)، ومن يوم الذمّة «نعم».
    const Dd = await mkPatient("داود", "prosthetic", 1_000_000);
    await payOn(Dd.id, Dd.caseId, 500_000, OPEN, "أطراف صناعية");
    const optsD = await http("GET", `/api/patients/${Dd.id}/refund-options`, S.admin);
    same("ز١. **في أيّام الذمّة سؤالُ المستشفى قائمٌ واقتراحُه «نعم»** — ولو لم يدفع بعد بدء العزل",
      [opts.status, opts.body?.askHospital, opts.body?.hospitalCustody, opts.body?.cases?.[0]?.suggestDeductHospital,
       optsD.body?.cases?.[0]?.suggestDeductHospital], [200, true, true, true, true]);
    const Cc = await mkPatient("جعفر", "prosthetic", 4_000_000);
    await payOn(Cc.id, Cc.caseId, 2_000_000, TODAY, "أطراف صناعية");
    const devBefore = (await sheet("devices", TODAY, S.acc))?.totals?.remaining;
    const r1 = await refund(B.id, B.caseId, 200_000, true);
    const r2 = await refund(Cc.id, Cc.caseId, 300_000, true);
    const r3 = await refund(B.id, B.caseId, 100_000, false);
    same("ز٢. ثلاثةُ استرجاعاتٍ في يومٍ واحد (اثنان «نعم» وواحدٌ «لا»)", [r1.status, r2.status, r3.status], [201, 201, 201]);
    const sz = await sheet("devices", TODAY, S.acc);
    same("ز٣. **الاسترجاعُ يخرج من قاصة المركز كاملاً** (٦٠٠ ألف)", sz?.totals?.remaining, devBefore - 600_000);
    same("ز٤. **مستحقّ الاسترجاع ١٠٪ من كلّ استرجاعٍ «نعم»**: ٢٠ + ٣٠ = ٥٠ ألفاً، و«لا» خارجَه",
      [sz?.custodyBox?.refundOwed?.owedTotal, sz?.custodyBox?.refundOwed?.outstanding], [50_000, 50_000]);
    same("ز٥. **اسمُ كلّ مريضٍ ومبلغُ استرجاعه ونسبتُه**",
      (sz?.custodyBox?.refundOwed?.open ?? []).map((i: any) => [i.patientName, i.amount, i.share, i.remaining, i.day]),
      [[`${MARK} باقر`, 200_000, 20_000, 20_000, TODAY], [`${MARK} جعفر`, 300_000, 30_000, 30_000, TODAY]]);
    same("ز٦. ورصيدُ الذمّة لا يتغيّر بالاسترجاع", sz?.custodyBox?.remaining, 0);
    same("ز٧. ودفترُ العلاج الطبيعي بلا مستحقّ", (await sheet("physio", TODAY, S.acc))?.custodyBox?.refundOwed?.owedTotal, 0);
    const pz = await http("GET", `/api/cash-book/custody/preview?branchId=${DQ}&book=devices&date=${TODAY}&from=${TODAY}&to=${TODAY}`, S.acc);
    same("ز٨. المعاينةُ تحمل ما بقي (لتُملأ الخانةُ الثالثة)", pz.body?.refundOutstanding, 50_000);
    const settle3 = (s: any, received: number, share: number, refundShare: number) =>
      http("POST", "/api/cash-book/custody/settlements", s, { branchId: DQ, book: "devices", date: TODAY, from: TODAY, to: TODAY, received, share, refundShare });
    const tooMuch = await settle3(S.acc, 0, 0, 50_001);
    same("ز٩. **أكثرُ ممّا بقي على المستشفى ⟵ ٤٠٩**", [tooMuch.status, /50,000/.test(String(tooMuch.body?.error))], [409, true]);
    //  أيّامُها أيّامُ تسويةٍ قائمة (و٢) أُرسل فيها مليون — والاسترجاعُ وحده لا يتعارض معها ولا ينبّه بفرقٍ عمّا أُرسل.
    const part = await http("POST", "/api/cash-book/custody/settlements", S.acc,
      { branchId: DQ, book: "devices", date: TODAY, from: C1, to: C3, received: 0, share: 0, refundShare: 20_000 });
    same("ز١٠. **منتظر يحصّل جزءاً (٢٠ ألفاً) وحده** — في أيّامٍ سُوّيت — ⟵ ٢٠٠ بلا تنبيه", [part.status, part.body?.refundShareReceived, part.body?.warnings], [200, 20_000, []]);
    //  ثمّ خمسةُ آلافٍ أخرى في يوم اليوم — ولا تحجزه عن تسوية الذمّة بعدها (ز١٤ب).
    same("ز١٠ب. وخمسةُ آلافٍ أخرى في يومها", (await settle3(S.acc, 0, 0, 5_000)).status, 200);
    same("ز١١. سطرُ العودة بالمحصَّل يدخل قاصة المركز",
      (await q(`SELECT amount FROM cash_book_entries WHERE id=$1`, [part.body?.returnEntryId])).map((r) => r.amount), [20_000]);
    const sz2 = await sheet("devices", TODAY, S.acc);
    same("ز١٢. **الباقي يبقى للتسوية التالية**: ٢٥ ألفاً، والأقدمُ يُطفأ أوّلاً (باقر حُصّل كلُّه وجعفر بقي منه ٢٥)",
      [sz2?.custodyBox?.refundOwed?.outstanding, sz2?.custodyBox?.refundOwed?.collected,
       (sz2?.custodyBox?.refundOwed?.open ?? []).map((i: any) => [i.patientName, i.remaining])],
      [25_000, 25_000, [[`${MARK} جعفر`, 25_000]]]);
    same("ز١٣. القاصةُ +٢٥ ألفاً والذمّةُ صفرٌ كما كانت", [sz2?.totals?.remaining, sz2?.custodyBox?.remaining], [devBefore - 600_000 + 25_000, 0]);
    //  تسويةُ الاسترجاع وحده لا تحجز يومها — فتسويةُ الذمّة في اليوم نفسِه تمرّ.
    same("ز١٤. إرسالٌ اليوم فيبقى اليومُ «لم يُتحاسب عليه» (تسويةُ الاسترجاع لا تحجزه)",
      [(await send(S.acc, "devices", TODAY, 100_000)).status, ((await sheet("devices", TODAY, S.acc))?.custodyBox?.unsettled ?? []).map((d: any) => d.day)],
      [200, [TODAY]]);
    same("ز١٤ب. ثمّ **تسويةٌ في اليوم نفسِه بالخانات الثلاث** ⟵ ٢٠٠", (await settle3(S.acc, 90_000, 10_000, 25_000)).status, 200);
    const sz3 = await sheet("devices", TODAY, S.acc);
    same("ز١٥. لا مستحقّ ولا ذمّة، والقاصةُ: −١٠٠ + ٩٠ + ٢٥",
      [sz3?.custodyBox?.refundOwed?.outstanding, sz3?.custodyBox?.refundOwed?.open?.length, sz3?.custodyBox?.remaining, sz3?.totals?.remaining],
      [0, 0, 0, devBefore - 600_000 + 25_000 - 100_000 + 90_000 + 25_000]);
    const last = (await http("GET", `/api/cash-book/custody/settlements?branchId=${DQ}&book=devices`, S.acc)).body?.[0];
    same("ز١٦. حذفُ التسوية يعيد المستحقّ (٢٥ ألفاً)",
      [(await http("DELETE", `/api/cash-book/custody/settlements/${last?.id}`, S.admin)).status,
       (await sheet("devices", TODAY, S.acc))?.custodyBox?.refundOwed?.outstanding], [200, 25_000]);

    // ══ ح. الاسترجاعُ لا يُنقص ما يُرسَل إلى الذمّة (قرارُ المالك ٢٠٢٦-١٢-٢٤، التكملة ٢) ═══════════════════
    console.log("\n── ح. الواردُ كاملاً إلى الذمّة ──");
    const hBox0 = (await sheet("devices", TODAY, S.acc))?.custodyBox;
    const hRem0 = (await sheet("devices", TODAY, S.acc))?.totals?.remaining;
    const Hd = await mkPatient("هادي", "prosthetic", 2_000_000);
    await payOn(Hd.id, Hd.caseId, 500_000, TODAY, "أطراف صناعية");
    same("ح١. دخل ٥٠٠ ألف واعتُمد استرجاعُ ١٠٠ ألف", (await refund(Hd.id, Hd.caseId, 100_000, true)).status, 201);
    const hBox1 = (await sheet("devices", TODAY, S.acc))?.custodyBox;
    same("ح٢. **يمكن إرسالُ الوارد كاملاً** (+٥٠٠ ألف لا +٤٠٠) والاسترجاعُ معروضٌ منفصلاً",
      [hBox1?.dayIncome - hBox0?.dayIncome, hBox1?.sendable - hBox0?.sendable, hBox1?.dayRefunds - (hBox0?.dayRefunds ?? 0)],
      [500_000, 500_000, 100_000]);
    same("ح٣. **إرسالُ الوارد الجديد كاملاً (٥٠٠ ألف) فوق ما كان يُرسَل** ⟵ ٢٠٠، ودينارٌ فوقه ⟵ ٤٠٩",
      [(await send(S.acc, "devices", TODAY, hBox0?.sendable + 500_000)).status, (await send(S.acc, "devices", TODAY, 1)).status], [200, 409]);
    const hS2 = await sheet("devices", TODAY, S.acc);
    same("ح٤. **المسترجعُ من رصيد قاصة المركز**: الباقي = قبلُ + ٥٠٠ − ١٠٠ − ما أُرسل، والذمّةُ زادت بما أُرسل",
      [hS2?.totals?.remaining, hS2?.custodyBox?.remaining - hBox0?.remaining],
      [hRem0 + 500_000 - 100_000 - hBox1?.sendable, hBox1?.sendable]);
    same("ح٥. ومستحقُّ الاسترجاع على المستشفى +١٠ آلاف كما كان",
      hS2?.custodyBox?.refundOwed?.outstanding - hBox0?.refundOwed?.outstanding, 10_000);
    same("ح٦. **يومُ الاسترجاع**: الاثنين بلا تنبيه، والخميس والأحد بتنبيهٍ أصفر لا يمنع",
      [refundDayWarning("2026-12-28"), /الاثنين/.test(String(refundDayWarning("2026-12-24"))), /الاثنين/.test(String(refundDayWarning("2026-12-27")))], [null, true, true]);
    same("ح٧. يومُ بغداد: ٢٢:٠٠ بتوقيت غرينتش يومُ الغد", baghdadToday(new Date("2026-12-27T22:00:00Z")), "2026-12-28");

    // ══ ط. طلبُ تغيير رقمٍ في الذمّة — مديرُ الفرع ثمّ المسؤول (التكملة ٤، ترحيل 251) ══════════════════════════
    console.log("\n── ط. طلبُ تغيير رقمٍ في الذمّة ──");
    const CR = "/api/cash-book/custody/change-requests";
    const sendsT = (await http("GET", `/api/cash-book/custody/sends?branchId=${DQ}&book=devices`, S.acc)).body ?? [];
    const sendRow = sendsT.find((x: any) => x.day === TODAY && x.amount >= 100_000);
    const amt = async (id: number) => Number((await q(`SELECT amount FROM cash_book_entries WHERE id=$1`, [id]))[0]?.amount);
    const stageOf = async (id: number) => (await q(`SELECT stage FROM custody_change_requests WHERE id=$1`, [id]))[0]?.stage;
    const before = sendRow?.amount;
    const tS0 = await sheet("devices", TODAY, S.acc);
    const c1 = await http("POST", CR, S.acc, { targetType: "send", targetId: sendRow?.id, after: { amount: before - 50_000 }, reason: "أُرسل بالخطأ أكثر" });
    same("ط١. **المحاسبُ يطلب ⟵ بانتظار مدير الفرع، ولا يتغيّر المبلغ**", [c1.status, c1.body?.stage, c1.body?.executed, await amt(sendRow?.id)],
      [200, "manager", false, before]);
    same("ط٢. طلبٌ ثانٍ على الرقم نفسِه ⟵ ٤٠٩، وبلا سبب ⟵ ٤٠٠",
      [(await http("POST", CR, S.acc, { targetType: "send", targetId: sendRow?.id, after: { amount: 1 }, reason: "سببٌ آخر" })).status,
       (await http("POST", CR, S.mgr, { targetType: "send", targetId: sendRow?.id, after: { amount: 1 }, reason: "" })).status], [409, 400]);
    const lst = (await http("GET", `${CR}?branchId=${DQ}&book=devices`, S.mgr)).body ?? [];
    same("ط٣. القائمةُ للمدير: يعتمد ويرفض، والأثرُ مكتوب", [lst.length, lst[0]?.rights, /قاصة المركز \+50,000/.test(String(lst[0]?.impact?.[0]))],
      [1, { approve: true, reject: true }, true]);
    same("ط٤. **المسؤولُ لا يعتمد قبل المدير**، والمحاسبُ لا يعتمد",
      [(await http("POST", `${CR}/${c1.body?.id}/approve`, S.admin, {})).status, (await http("POST", `${CR}/${c1.body?.id}/approve`, S.acc, {})).status], [403, 403]);
    //  الجلسةُ تُقرأ أدوارُها من الحساب — فيُرقّى المحاسبُ مديراً في القاعدة لحظةً ثمّ يُعاد.
    const accRole = (await q(`SELECT role FROM system_users WHERE id=$1`, [ACC]))[0]?.role;
    await q(`UPDATE system_users SET role='branch_manager' WHERE id=$1`, [ACC]);
    const selfAppr = await http("POST", `${CR}/${c1.body?.id}/approve`, { ...S.acc, role: "branch_manager" }, {});
    await q(`UPDATE system_users SET role=$2 WHERE id=$1`, [ACC, accRole]);
    same("ط٤ب. **الطالبُ لا يعتمد طلبَه ولو صار مديراً**", [selfAppr.status, await stageOf(c1.body?.id)], [403, "manager"]);
    const m1 = await http("POST", `${CR}/${c1.body?.id}/approve`, S.mgr, { note: "صحيح" });
    same("ط٥. اعتمادُ المدير ⟵ بانتظار المسؤول، والمبلغُ لم يتغيّر بعد، والمديرُ لا يعتمد ثانيةً",
      [m1.status, m1.body?.stage, await amt(sendRow?.id), (await http("POST", `${CR}/${c1.body?.id}/approve`, S.mgr, {})).status], [200, "admin", before, 403]);
    const a1 = await http("POST", `${CR}/${c1.body?.id}/approve`, S.admin, {});
    const tS1 = await sheet("devices", TODAY, S.acc);
    same("ط٦. **اعتمادُ المسؤول ينفّذ**: المبلغ −٥٠ ألفاً، وقاصة المركز +٥٠ والذمّة −٥٠",
      [a1.status, a1.body?.stage, await amt(sendRow?.id), tS1?.totals?.remaining - tS0?.totals?.remaining, tS1?.custodyBox?.remaining - tS0?.custodyBox?.remaining],
      [200, "approved", before - 50_000, 50_000, -50_000]);
    //  طلبُ المدير يكفيه المسؤول — تغييرُ مستحقّ الاسترجاع في تسوية ز١٠ (٢٠ ألفاً ⟵ ١٥).
    const st0 = (await http("GET", `/api/cash-book/custody/settlements?branchId=${DQ}&book=devices`, S.acc)).body ?? [];
    const sPart = st0.find((x: any) => x.receivedAmount === 0 && x.hospitalShare === 0 && x.refundShareReceived === 20_000);
    const owed0 = (await sheet("devices", TODAY, S.acc))?.custodyBox?.refundOwed?.outstanding;
    const c2 = await http("POST", CR, S.mgr, { targetType: "settlement", targetId: sPart?.id, after: { received: 0, share: 0, refundShare: 15_000 }, reason: "استلمنا ١٥ لا ٢٠" });
    same("ط٧. **طلبُ مدير الفرع يبدأ عند المسؤول**", [c2.status, c2.body?.stage], [200, "admin"]);
    const a2 = await http("POST", `${CR}/${c2.body?.id}/approve`, S.admin, {});
    const st1 = (await http("GET", `/api/cash-book/custody/settlements?branchId=${DQ}&book=devices`, S.acc)).body ?? [];
    same("ط٨. التسوية تُكتب من جديد بالرقم الجديد والقديمةُ تزول، والمستحقُّ +٥ آلاف",
      [a2.status, a2.body?.resultId !== sPart?.id, st1.some((x: any) => x.id === sPart?.id),
       st1.find((x: any) => x.id === a2.body?.resultId)?.refundShareReceived,
       (await sheet("devices", TODAY, S.acc))?.custodyBox?.refundOwed?.outstanding - owed0],
      [200, true, false, 15_000, 5_000]);
    //  الرفض: بلا سبب ⟵ ٤٠٠، وبسببٍ ⟵ يُغلق ولا يتغيّر شيء.
    const c3 = await http("POST", CR, S.acc, { targetType: "send", targetId: sendRow?.id, after: { amount: 10_000 }, reason: "تجربة رفض" });
    same("ط٩. **الرفضُ بسببٍ إلزاميّ**، ولا يتغيّر المبلغ",
      [(await http("POST", `${CR}/${c3.body?.id}/reject`, S.mgr, {})).status, (await http("POST", `${CR}/${c3.body?.id}/reject`, S.mgr, { note: "غير صحيح" })).status,
       await stageOf(c3.body?.id), await amt(sendRow?.id)], [400, 200, "rejected", before - 50_000]);
    //  الانحراف: تغيّر المبلغُ بعد الطلب ⟵ ٤٠٩ والطلبُ باقٍ عند المسؤول.
    const c4 = await http("POST", CR, S.acc, { targetType: "send", targetId: sendRow?.id, after: { amount: before - 60_000 }, reason: "تصحيح ثانٍ" });
    await http("POST", `${CR}/${c4.body?.id}/approve`, S.mgr, {});
    const direct = await http("POST", CR, S.admin, { targetType: "send", targetId: sendRow?.id, after: { amount: before - 70_000 }, reason: "تغيير مباشر" });
    same("ط١٠. **المسؤولُ يغيّر مباشرةً** بسببه (صفٌّ معتمَد)", [direct.status, direct.body?.executed, direct.body?.stage, await amt(sendRow?.id)],
      [200, true, "approved", before - 70_000]);
    same("ط١١. **الطلبُ الذي تغيّر رقمُه بعده ⟵ ٤٠٩ والطلبُ باقٍ**",
      [(await http("POST", `${CR}/${c4.body?.id}/approve`, S.admin, {})).status, await stageOf(c4.body?.id), await amt(sendRow?.id)], [409, "admin", before - 70_000]);
    await http("POST", `${CR}/${c4.body?.id}/reject`, S.admin, { note: "قديم" });
    //  فوق وارد اليوم ⟵ ٤٠٩ عند التنفيذ.
    const big = (await sheet("devices", TODAY, S.acc))?.custodyBox;
    const c5 = await http("POST", CR, S.mgr, { targetType: "send", targetId: sendRow?.id, after: { amount: before - 70_000 + big?.sendable + 1 }, reason: "أكثر من الوارد" });
    same("ط١٢. **فوق وارد اليوم الذي لم يُرسَل ⟵ ٤٠٩** ولا يتغيّر", [(await http("POST", `${CR}/${c5.body?.id}/approve`, S.admin, {})).status, await amt(sendRow?.id)],
      [409, before - 70_000]);
    await http("POST", `${CR}/${c5.body?.id}/reject`, S.admin, { note: "تجاوز" });
    same("ط١٣. الاستقبالُ لا يطلب", (await http("POST", CR, S.recv, { targetType: "send", targetId: sendRow?.id, after: { amount: 5 }, reason: "لا يحقّ" })).status, 403);

    console.log("\n── ي. «نهاية الوارد» ليومٍ فات بتنبيهٍ ثمّ اعتماد (§4.jd التكملة ٥) ──");
    await payOn(A.id, A.caseId, 300_000, C3, "علاج طبيعي");
    const late = (s: any, day: string, amount: number, reason = "نسينا الإرسال في يومه") =>
      http("POST", CR, s, { targetType: "late_send", branchId: DQ, book: "physio", day, after: { amount }, reason });
    const sentC3 = async () => Number((await q(`SELECT COALESCE(SUM(amount),0) AS s FROM cash_book_entries WHERE branch_id=$1 AND book='physio'
      AND kind='custody_out' AND deleted_at IS NULL AND entry_date=$2`, [DQ, C3]))[0].s);
    same("ي١. الإرسالُ العاديّ ليومٍ فات للمحاسب ⟵ ٤٠٣ كما كان", (await send(S.acc, "physio", C3, 1000)).status, 403);
    const l1 = await late(S.acc, C3, 200_000);
    same("ي٢. **المحاسبُ يطلب ⟵ بانتظار مدير الفرع، ولا يُرسَل شيء**", [l1.status, l1.body?.stage, l1.body?.executed, await sentC3()], [200, "manager", false, 0]);
    same("ي٣. طلبٌ ثانٍ لليوم نفسِه ⟵ ٤٠٩، وبلا سبب ⟵ ٤٠٠، واليومُ نفسُه ⟵ ٤٠٠، وقبل البدء ⟵ ٤٠٠، وفوق الوارد ⟵ ٤٠٩، والاستقبالُ ⟵ ٤٠٣",
      [(await late(S.acc, C3, 1000)).status, (await late(S.acc, C3, 1000, "")).status, (await late(S.acc, TODAY, 1000)).status,
       (await late(S.acc, PRE, 1000)).status, (await http("POST", CR, S.acc, { targetType: "late_send", branchId: DQ, book: "devices", day: C3, after: { amount: 999_999_999 }, reason: "تجاوز" })).status,
       (await late(S.recv, C3, 1000)).status],
      [409, 400, 400, 400, 409, 403]);
    const lst2 = ((await http("GET", `${CR}?branchId=${DQ}&book=physio`, S.mgr)).body ?? []).find((x: any) => x.id === l1.body?.id);
    same("ي٤. في القائمة للمدير بأثره", [lst2?.targetType, lst2?.rights, /قاصة المركز −200,000/.test(String(lst2?.impact?.[0]))], ["late_send", { approve: true, reject: true }, true]);
    same("ي٥. **المسؤولُ لا يعتمد قبل المدير**", (await http("POST", `${CR}/${l1.body?.id}/approve`, S.admin, {})).status, 403);
    const lm = await http("POST", `${CR}/${l1.body?.id}/approve`, S.mgr, {});
    same("ي٦. اعتمادُ المدير ⟵ بانتظار المسؤول، ولم يُرسَل بعد", [lm.body?.stage, await sentC3()], ["admin", 0]);
    const sh0 = await sheet("physio", TODAY, S.acc);
    const la = await http("POST", `${CR}/${l1.body?.id}/approve`, S.admin, {});
    const sh1 = await sheet("physio", TODAY, S.acc);
    same("ي٧. **اعتمادُ المسؤول يرسل في يومه**: سطرٌ ٢٠٠ ألف في C3، وقاصة المركز اليوم −٢٠٠ والذمّة +٢٠٠",
      [la.status, la.body?.stage, await sentC3(), sh1?.totals?.remaining - sh0?.totals?.remaining, sh1?.custodyBox?.remaining - sh0?.custodyBox?.remaining],
      [200, "approved", 200_000, -200_000, 200_000]);
    const lmDirect = await late({ ...S.mgr }, C3, 100_000, "المدير يرسل الباقي");
    same("ي٨. **مديرُ الفرع يرسل مباشرةً** (طلبُ المالك «افتحه لمدير الفرع»)", [lmDirect.status, lmDirect.body?.executed, lmDirect.body?.stage, await sentC3()],
      [200, true, "approved", 300_000]);
    same("ي٩. لا باقٍ من وارد اليوم ⟵ ٤٠٩ للمدير", (await late(S.mgr, C3, 1)).status, 409);

    // ══ ك. مراجعةُ Codex على #977 و#978 ═════════════════════════════════════════════════════════════
    console.log("\n── ك. التسويةُ الأقدم لا تأخذ ما استهلكته اللاحقة، والاعتمادُ ذرّةٌ واحدة ──");
    await payOn(A.id, A.caseId, 1_000_000, C2, "علاج طبيعي");
    const sentOn = async (book: string, day: string) => Number((await q(`SELECT COALESCE(SUM(amount),0) AS s FROM cash_book_entries WHERE branch_id=$1 AND book=$2
      AND kind='custody_out' AND deleted_at IS NULL AND entry_date=$3`, [DQ, book, day]))[0].s);
    const lateOn = (s: any, day: string, amount: number, reason: string) =>
      http("POST", CR, s, { targetType: "late_send", branchId: DQ, book: "physio", day, after: { amount }, reason });
    const k1 = await lateOn(S.acc, C2, 100_000, "تجربة اعتمادين معاً");
    await http("POST", `${CR}/${k1.body?.id}/approve`, S.mgr, {});
    const k0 = await sentOn("physio", C2);
    const [x1, x2] = await Promise.all([http("POST", `${CR}/${k1.body?.id}/approve`, S.admin, {}), http("POST", `${CR}/${k1.body?.id}/approve`, S.admin, {})]);
    same("ك١. **اعتمادان متزامنان للطلب نفسِه ⟵ يُرسَل مرّةً واحدة** والثاني ٤٠٩",
      [[x1.status, x2.status].sort(), (await sentOn("physio", C2)) - k0, await stageOf(k1.body?.id)], [[200, 409], 100_000, "approved"]);
    const k2 = await lateOn(S.acc, C2, 100_000, "تجربة اعتمادٍ ورفضٍ معاً");
    await http("POST", `${CR}/${k2.body?.id}/approve`, S.mgr, {});
    const k1s = await sentOn("physio", C2);
    const [ap, rj] = await Promise.all([http("POST", `${CR}/${k2.body?.id}/approve`, S.admin, {}), http("POST", `${CR}/${k2.body?.id}/reject`, S.admin, { note: "رفضٌ متزامن" })]);
    const st2 = await stageOf(k2.body?.id), moved2 = (await sentOn("physio", C2)) - k1s;
    check((st2 === "approved" && moved2 === 100_000 && ap.status === 200 && rj.status === 409)
      || (st2 === "rejected" && moved2 === 0 && rj.status === 200 && ap.status === 409),
      "ك٢. **اعتمادٌ ورفضٌ معاً ⟵ واحدٌ منهما وحده**: لا طلبَ مرفوضٌ نُفّذ", JSON.stringify({ st2, moved2, ap: ap.status, rj: rj.status }));

    //  الرصيدُ في الأيّام اللاحقة: دفترُ العلاج الطبيعي بلا تسويات، ثمّ تسويتان تستنفدان الذمّة.
    const balP = async (day: string) => Number((await q(`SELECT
      (SELECT COALESCE(SUM(amount),0) FROM cash_book_entries WHERE branch_id=$1 AND book='physio' AND kind='custody_out' AND deleted_at IS NULL AND entry_date<=$2)
    - (SELECT COALESCE(SUM(received_amount+hospital_share),0) FROM hospital_custody_settlements WHERE branch_id=$1 AND book='physio' AND deleted_at IS NULL AND settled_on<=$2) AS b`,
      [DQ, day]))[0].b);
    for (const x of (await http("GET", `/api/cash-book/custody/settlements?branchId=${DQ}&book=physio`, S.admin)).body ?? []) {
      await http("DELETE", `/api/cash-book/custody/settlements/${x.id}`, S.admin);
    }
    const settleP = (date: string, from: string, to: string, received: number) =>
      http("POST", "/api/cash-book/custody/settlements", S.admin, { branchId: DQ, book: "physio", date, from, to, received, share: 0, refundShare: 0 });
    const b2 = await balP(C2);
    const P1 = await settleP(C2, C1, C1, b2 - 10_000);
    const P2 = await settleP(TODAY, C2, TODAY, await balP(TODAY));
    same("ك٣أ. تمهيد: تسويتان تستنفدان الذمّة", [b2 > 10_000, P1.status, P2.status, await balP(TODAY)], [true, 200, 200, 0]);
    const k3 = await http("POST", CR, S.admin, { targetType: "settlement", targetId: P1.body?.id, after: { received: b2 - 5_000, share: 0, refundShare: 0 }, reason: "تجربة الرصيد اللاحق" });
    same("ك٣. **رفعُ تسويةٍ أقدم يأخذ ما استهلكته التسويةُ اللاحقة ⟵ ٤٠٩** ولا يتحرّك شيء",
      [k3.status, await balP(TODAY), (await q(`SELECT deleted_at FROM hospital_custody_settlements WHERE id=$1`, [P1.body?.id]))[0]?.deleted_at === null],
      [409, 0, true]);
    const k3b = await http("POST", CR, S.admin, { targetType: "settlement", targetId: P1.body?.id, after: { received: b2 - 20_000, share: 0, refundShare: 0 }, reason: "إنقاصٌ مسموح" });
    same("ك٣ب. وإنقاصُها يمرّ", [k3b.status, await balP(TODAY)], [200, 10_000]);

    //  مستحقّ الاسترجاع: استرجاعٌ يومَ C2 يُحصَّل نصفُه يومَها، ثمّ يُحصَّل كلُّ الباقي اليوم — فرفعُ الأولى يحصّل مرّتين.
    const r4 = await refund(B.id, B.caseId, 100_000, true);
    await q(`UPDATE payments SET date = $1::timestamp WHERE id = (SELECT payment_id FROM patient_refund_requests WHERE id = $2)`, [`${C2} 09:00:00`, r4.body?.id]);
    const settleR = (date: string, refundShare: number) =>
      http("POST", "/api/cash-book/custody/settlements", S.admin, { branchId: DQ, book: "devices", date, from: date, to: date, received: 0, share: 0, refundShare });
    const R1 = await settleR(C2, 5_000);
    const outT = (await sheet("devices", TODAY, S.admin))?.custodyBox?.refundOwed?.outstanding;
    const R2 = await settleR(TODAY, outT);
    const k4 = await http("POST", CR, S.admin, { targetType: "settlement", targetId: R1.body?.id, after: { received: 0, share: 0, refundShare: 10_000 }, reason: "تجربة التحصيل مرّتين" });
    same("ك٤. **رفعُ مستحقّ الاسترجاع في تسويةٍ أقدم يحصّل ما حُصّل بعدها ⟵ ٤٠٩**",
      [r4.status, R1.status, R2.status, outT > 0, k4.status, (await sheet("devices", TODAY, S.admin))?.custodyBox?.refundOwed?.collected
        - (await sheet("devices", TODAY, S.admin))?.custodyBox?.refundOwed?.owedTotal],
      [201, 200, 200, true, 409, 0]);
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]).catch(() => undefined);
    await q(`DELETE FROM branches WHERE id = ANY($1::int[])`, [BRANCHES]).catch(() => undefined);
    httpServer.close();
  }
  console.log(failures ? `\n❌ ${failures} failure(s)` : "\n✅ all passed");
  await pool.end().catch(() => undefined);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
