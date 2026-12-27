// §4.ki — «كم مريض جديد؟ وكم واحد منهم دفع لأكثر من 3 جلسات / أكثر من 100 ألف / قُدّم له أكثر من 3 زيارات؟» (سؤالُ سليم ٢٠٢٦-١٢-٢٧).
// قاعدة محلّية: `npm run test:new-patients-report`.
import { pool } from "./db";
import type * as provider from "./ai/provider";
import { aiChat } from "./ai/chat";
import { safeAiComplete } from "./ai/provider";
import { executeTool, toolsFor } from "./ai/tools/registry";
import { sessionsCoveredByMoney } from "./reports/paid_sessions";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const MARK = "اختبار-الجدد";
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
//  شهرٌ لا بياناتَ فيه غيرُ بيانات الاختبار، بعد تبدّل الأسعار.
const FROM = "2027-03-01", TO = "2027-03-31", T = "أجهزة علاج طبيعي", PRICE = 35_000;
const access = (o: { admin?: boolean; reports?: boolean; money?: boolean; branches?: number[] }) => ({
  userId: 1, role: o.admin ? "admin" : "reception", isAdmin: !!o.admin, branchId: o.branches?.[0] ?? null, branchName: null,
  permissions: { canViewReports: !!o.reports, canViewPayments: !!o.money }, canUseFinance: false, mode: "general", financeScopeMissing: false,
  operationalBranches: o.admin ? null : o.branches ?? [],
}) as any;

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  for (const t of ["payments", "visits", "patient_cases"]) await q(`DELETE FROM ${t} WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source='${MARK}'`);
}

async function main() {
  console.log("── أ. كم جلسةً غطّاها المال ──");
  const c = (cost: number, paid: number, n: number, price: number | null = PRICE) => sessionsCoveredByMoney({ cost, paid, sessions: [{ n, price }] });
  same("أ١. دفع الكلَّ · **دفع ثمن اثنتين من عشر** · لم يدفع · أُرجع له الكلّ", [c(350_000, 350_000, 10), c(350_000, 70_000, 10), c(350_000, 0, 10), c(350_000, -5, 10)], [10, 2, 0, 0]);
  same("أ٢. والخصمُ لصاحبه: عشرٌ بـ300 ألف دفعها كلَّها", c(300_000, 300_000, 10), 10);
  same("أ٣. وكلفةُ خدمةٍ أخرى لا تُنقص جلساته، ولا يُعدّ أكثرُ ممّا سُجّل", [c(500_000, 140_000, 4), c(500_000, 500_000, 4)], [4, 4]);
  same("أ٤. وثمنُ جلسةٍ ناقصٌ ليس جلسة", c(350_000, 139_999, 10), 3);
  const two = (cost: number, paid: number) => sessionsCoveredByMoney({ cost, paid, sessions: [{ n: 10, price: 25_000 }, { n: 10, price: PRICE }] });
  same("أ٥. **ودفعتان بسعرين**: كلٌّ بسعرها وبترتيب الشراء، والخصمُ لصاحبه", [two(600_000, 600_000), two(600_000, 500_000), two(600_000, 250_000), two(300_000, 300_000)], [20, 17, 10, 20]);

  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء') ON CONFLICT DO NOTHING`);
  const B1 = (await q(`SELECT name FROM branches WHERE id=1`))[0].name, B2 = (await q(`SELECT name FROM branches WHERE id=2`))[0].name;
  await cleanup();
  const mk = async (tag: string, o: { branch?: number; at?: string; type?: string; cost?: number; plan?: number; pays?: [number, number, boolean?, string?][]; visits?: number; admin?: number; removed?: number }) => {
    const type = o.type ?? "physiotherapy", branch = o.branch ?? 1, at = o.at ?? "2027-03-10 08:00";
    const id = Number((await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy, is_amputee, total_cost, patient_classification, created_at, physio_plan)
      VALUES ($1,'07700000000',$2,'40',$3,$4,$5,$6,$7,'new',$8::timestamp,$9::jsonb) RETURNING id`,
      [`${MARK} ${tag}`, MARK, type, branch, type === "physiotherapy", type === "prosthetic", o.cost ?? 0, at, o.plan ? JSON.stringify([{ treatmentType: T, sessionCount: o.plan }]) : null]))[0].id);
    const caseId = Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id, cost) VALUES ($1,$2,$3,$4) RETURNING id`, [id, type, branch, o.cost ?? 0]))[0].id);
    for (const [amount, n, free, day] of o.pays ?? []) {
      await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, date, payment_treatment_type, session_count, is_free_sessions) VALUES ($1,$2,$3,$4,$8::timestamp,$5,$6,$7)`,
        [id, branch, caseId, amount, n ? T : null, n || null, !!free, day ?? "2027-03-10 09:00"]);
    }
    const visit = (details: string | null, del = false) => q(`INSERT INTO visits (patient_id, branch_id, visit_date, case_id, details, treatment_type, deleted_at) VALUES ($1,$2,'2027-04-02 07:00',$3,$4,$5,$6)`,
      [id, branch, caseId, details, T, del ? new Date() : null]);
    for (let i = 0; i < (o.visits ?? 0); i++) await visit(null);
    for (let i = 0; i < (o.admin ?? 0); i++) await visit("خدمة جديدة");
    for (let i = 0; i < (o.removed ?? 0); i++) await visit(null, true);
    return id;
  };
  try {
    await mk("أ-دفع-عشراً", { cost: 350_000, pays: [[350_000, 10]], visits: 5 });
    await mk("ب-عشرٌ-ودفع-اثنتين", { cost: 350_000, pays: [[70_000, 10]], visits: 2 });
    await mk("ج-ثلاثٌ-مدفوعة-وهدية", { cost: 105_000, pays: [[105_000, 3], [0, 4, true]], visits: 4 });
    await mk("د-أربعٌ-بالضبط", { cost: 140_000, pays: [[140_000, 4]], visits: 3, admin: 2, removed: 2 });
    await mk("هـ-طرفٌ-صناعي", { type: "prosthetic", cost: 2_000_000, pays: [[1_000_000, 0]], visits: 1 });
    await mk("و-مئةُ-ألفٍ-واسترجاع", { cost: 100_000, pays: [[150_000, 0], [-50_000, 0]] });
    await mk("ز-كربلاء", { branch: 2, cost: 350_000, pays: [[350_000, 10]], visits: 9 });
    await mk("ح-منتصفُ-ليل-بغداد", { at: "2027-02-28 21:30" });
    await mk("ط-قبل-الفترة", { at: "2027-02-28 20:30", cost: 350_000, pays: [[350_000, 10]], visits: 9 });
    const gone = await mk("ي-محذوف", { cost: 350_000, pays: [[350_000, 10]], visits: 9 });
    await q(`UPDATE patients SET deleted_at = now(), deleted_reason = 'اختبار', restore_until = now() + interval '30 days', deleted_total_cost = 0, deleted_total_paid = 0, deleted_remaining = 0, deleted_needed_admin = false,
             deleted_pending_json = '{"pendingCharges":0,"pendingDiscounts":0,"pendingPriceRequests":0,"openFollowups":0,"openSettlements":0}'::jsonb WHERE id=$1`, [gone]);

    const admin = access({ admin: true });
    const run = async (a: any, input: any) => executeTool(a, "new_patients_report", { from: FROM, to: TO, ...input });
    const names = (r: any) => (r.data.patients as any[]).map((p) => p.name.replace(`${MARK} `, "")[0]).sort().join("");

    console.log("\n── ب. الأسئلةُ الأربعة ──");
    const base = await run(admin, {});
    const ops: any = await executeTool(admin, "operational_summary", { startDate: FROM, endDate: TO });
    same("ب١. **«كم مريض جديد»** يطابق الملخّصَ التشغيليّ — بيوم بغداد، بلا المحذوف", [base.data.newPatients, ops.data.newPatients, names(base)], [8, 8, "أبجحدزهو"]);
    same("ب٢. وبالأقسام", base.data.newPatientsByDepartment, { "علاج طبيعي": 7, "أطراف صناعية": 1, "مساند طبية": 0 });
    const s3 = await run(admin, { paidSessionsMoreThan: 3 });
    same("ب٣. **دفعوا لأكثر من 3 جلسات**: بما غطّاه المالُ لا بما سُجّل، وبلا الهدية", [names(s3), (s3.data.conditions as any).paidSessions], ["أدز", { moreThan: 3, patients: 3, bySource: [{ source: MARK, total: 3 }], recordedMoreButPaidLess: 1 }]);
    const a100 = await run(admin, { paidAmountMoreThan: 100_000 });
    same("ب٤. **دفعوا أكثر من 100 ألف**: صافياً، والمئةُ بالضبط ليست أكثر", [names(a100), (a100.data.conditions as any).paidAmount], ["أجدزه", { moreThan: 100_000, patients: 5, bySource: [{ source: MARK, total: 5 }] }]);
    const v3 = await run(admin, { visitsMoreThan: 3 });
    same("ب٥. **قُدّم لهم أكثر من 3 زيارات**: حضورٌ لا شراءٌ ولا محذوف", [names(v3), (v3.data.conditions as any).visits], ["أجز", { moreThan: 3, patients: 3, bySource: [{ source: MARK, total: 3 }] }]);
    const both = await run(admin, { paidSessionsMoreThan: 3, paidAmountMoreThan: 100_000, visitsMoreThan: 3 });
    same("ب٦. **والثلاثةُ معاً**: لكلٍّ عددُه ومَن جمعها", [Object.values(both.data.conditions as any).map((x: any) => x.patients), both.data.patientsMeetingAllConditions, names(both)], [[3, 3, 5], 2, "أز"]);
    same("ب٧. والتعريفُ في الجواب", Object.keys(both.data.definitions as any), ["newPatient", "paidSessions", "paidAmount", "source", "visits"]);
    same("ب٨. والقسمُ وحده", (await run(admin, { department: "prosthetic" })).data.newPatients, 1);
    //  شهرٌ آخر: عشرٌ بـ25 ألفاً قبل تبدّل الأسعار وعشرٌ بـ35 بعده، والمدفوعُ 500 من 600 ألف.
    await mk("ك-سعران", { at: "2027-05-10 08:00", cost: 600_000, pays: [[250_000, 10, false, "2026-10-05 09:00"], [250_000, 10, false, "2026-12-05 09:00"]] });
    const lots: any = await run(admin, { from: "2027-05-01", to: "2027-05-31", paidSessionsMoreThan: 17 });
    const lots16: any = await run(admin, { from: "2027-05-01", to: "2027-05-31", paidSessionsMoreThan: 16 });
    same("ب٩. **ودفعتان بسعرين من القاعدة**: 17 من 20 لا العشرون", [lots.data.conditions.paidSessions, lots16.data.patients[0]?.paidSessions], [{ moreThan: 17, patients: 0, bySource: [], recordedMoreButPaidLess: 1 }, 17]);

    console.log("\n── ج. الفرعُ والصلاحية ──");
    same("ج١. الفرعُ بالاسم", [names(await run(admin, { branchName: B2 })), (await run(admin, { branchName: "أربيل" })).ok], ["ز", false]);
    const rec = access({ reports: true, money: true, branches: [1] });
    same("ج٢. **وغيرُ المسؤول نطاقُه وحده**، وفرعٌ خارجه يُردّ", [(await run(rec, {})).data.newPatients, (await run(rec, { branchName: B2 })).data.error], [7, "هذا الفرع خارج نطاقك."]);
    same("ج٣. وبلا فروعٍ لا شيء", (await run(access({ reports: true, money: true, branches: [] }), {})).data.newPatients, 0);
    const noMoney = access({ reports: true, branches: [1] });
    const nm = await run(noMoney, { paidSessionsMoreThan: 3, visitsMoreThan: 3 });
    same("ج٤. **بلا «عرض المدفوعات»**: الزياراتُ تُجاب والمالُ يُسمّى سببُه", [nm.ok, Object.keys(nm.data.conditions as any), /عرض المدفوعات/.test(String(nm.data.notCalculated))], [true, ["visits"], true]);
    const only = await run(noMoney, { paidAmountMoreThan: 100_000 });
    same("ج٥. **ولا مبلغَ يخرج**", [only.ok, /عرض المدفوعات/.test(String(only.data.error)), /paidAmount|paidSessions|recorded/.test(JSON.stringify([nm.data.patients, nm.data.conditions, only.data.patients ?? null]))], [false, true, false]);
    const none = access({ money: true, branches: [1] });
    same("ج٦. **وبلا «عرض التقارير» لا تُعرض ونداؤها يُردّ**", [toolsFor(none).some((t) => t.name === "new_patients_report"), (await run(none, {})).ok, toolsFor(rec).some((t) => t.name === "new_patients_report")], [false, false, true]);
    same("ج٧. والمعطوبُ يُردّ", [(await run(admin, { visitsMoreThan: 2.5 })).ok, (await run(admin, { paidAmountMoreThan: "x" })).ok, (await run(admin, { department: "x" })).ok, (await run(admin, { from: "2027-02-30" })).ok], [false, false, false, false]);

    console.log("\n── د. المحادثة ──");
    let round = 0, first = "", second = "";
    const step = (async (p: any) => {
      round += 1; if (round === 1) first = JSON.stringify(p); else second = JSON.stringify(p);
      const calls = round === 1 ? [{ id: "c1", name: "new_patients_report", input: { from: FROM, to: TO, branchName: B1, paidSessionsMoreThan: 3 } }] : [];
      return { ok: true, text: calls.length ? "" : "تمّ", toolCalls: calls, blocks: calls.map((x) => ({ type: "tool_use", ...x })) };
    }) as unknown as typeof provider.aiToolStep;
    await aiChat(rec, [{ role: "user", content: "كم مريض جديد في آذار؟" }, { role: "assistant", content: "7 مرضى." }, { role: "user", content: "كم واحد منهم دفع لأكثر من 3 جلسات؟" }] as any, safeAiComplete, step);
    same("د١. **السؤالُ السابق يصل مع «منهم»**، والقاعدةُ والأداةُ معه، والعددُ يعود جاهزاً", [first.includes("كم مريض جديد في آذار؟"), first.includes("شروطُ المرضى الجدد"), first.includes("paidSessionsMoreThan"), second.includes("recordedMoreButPaidLess")], [true, true, true, true]);
  } finally {
    await cleanup();
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كل الاختبارات نجحت" : `\n❌ ${failures} فشل`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
