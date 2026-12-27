// §4.kj — جدولُ «المرضى الجدد»: هل باشر كلٌّ منهم وكم دفع وساعةُ تسجيله (طلبُ المالك ٢٠٢٦-١٢-٢٧). قاعدة محلّية: `npm run test:new-patients-table`.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { executeTool } from "./ai/tools/registry";
import { registerNewPatientsReportRoutes } from "./reports/new_patients";
import {
  departmentStartText, newPatientsSearch, paidOverText, parseNewPatientsQuery, shiftOfTime, timeText, type NewPatientRow, type NewPatientsReport,
} from "@shared/new_patients";

import { patientSourceOf } from "@shared/patient_source";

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
const MARK = "اختبار-جدول-الجدد", USER = 970771;
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
const T = "أجهزة علاج طبيعي", RANGE = "from=2027-06-01&to=2027-06-30";

async function cleanup() {
  const ids = `(SELECT id FROM patients WHERE referral_notes='${MARK}')`;
  for (const t of ["prosthetic_work_orders", "payments", "visits", "patient_device_episodes", "patient_cases"]) await q(`DELETE FROM ${t} WHERE patient_id IN ${ids}`);
  await q(`DELETE FROM patients WHERE referral_notes='${MARK}'`);
  await q(`DELETE FROM system_users WHERE id = ${USER}`);
}

async function main() {
  console.log("── أ. القواعدُ الخالصة ──");
  const p = (x: Record<string, unknown>) => parseNewPatientsQuery(x, "2026-12-27") as any;
  same("أ١. بلا فترة: من أوّل الشهر إلى اليوم", [p({}).from, p({}).to, p({}).sort, p({}).dir], ["2026-12-01", "2026-12-27", "registered", "asc"]);
  same("أ٢. والمعطوبُ خطأ", [{ from: "2026-02-30" }, { from: "2026-12-20", to: "2026-12-01" }, { from: "2020-01-01" }, { branchId: "x" }, { started: "maybe" }].map((x) => "error" in p(x)), [true, true, true, true, true]);
  same("أ٣. والرابطُ يعود اختياراً بعينه", p(Object.fromEntries(new URLSearchParams(newPatientsSearch(p({ branchId: "3,1", department: "prosthetic", started: "no", shift: "evening" }))))),
    p({ branchId: "1,3", department: "prosthetic", started: "no", shift: "evening" }));
  same("أ٥. **«أكثر من» العددُ نفسُه في الرابط**، والافتراضُ 3 لا يُكتب، والمعطوبُ خطأ", [p({}).paidOver, newPatientsSearch(p({})).includes("paidOver"), p(Object.fromEntries(new URLSearchParams(newPatientsSearch(p({ paidOver: "5" }))))).paidOver, "error" in p({ paidOver: "-1" }), "error" in p({ paidOver: "2.5" }), paidOverText(3), paidOverText(0)],
    [3, false, 5, true, true, "دفعوا لأكثر من 3 جلسات", "دفعوا لجلسة فأكثر"]);
  same("أ٦. **المصدر**: الأطباءُ فئةٌ بتفصيلها، و«من شخص آخر» بكيف عرف، والفارغُ «غير محدد»، وغيرُها كما كُتب",
    [["طبيبنا", null], ["دكتور بيرم", null], ["من شخص آخر", "فيسبوك"], ["  ", null], ["فيسبوك", "x"], ["مستشفى", null]].map(([a, b]) => { const x = patientSourceOf(a, b); return [x.source, x.detail]; }),
    [["الأطباء", "طبيبنا"], ["الأطباء", "دكتور بيرم"], ["من شخص آخر", "فيسبوك"], ["غير محدد", null], ["فيسبوك", null], ["مستشفى", null]]);
  same("أ٤. **الصباحُ قبل الرابعة عصراً**", [shiftOfTime("15:59"), shiftOfTime("16:00"), timeText("00:05"), timeText("12:30"), timeText("16:00")], ["morning", "evening", "12:05 ص", "12:30 م", "4:00 م"]);

  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'كربلاء') ON CONFLICT DO NOTHING`);
  await cleanup();
  await q(`INSERT INTO system_users (id, username, password_hash, display_name, role) VALUES ($1,'t-new-table','x','خبير اختبار','expert')`, [USER]);
  const caseOf = async (id: number, type: string, branch: number, cost = 0) =>
    Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id, cost) VALUES ($1,$2,$3,$4) RETURNING id`, [id, type, branch, cost]))[0].id);
  const mk = async (tag: string, o: { branch?: number; at?: string; types?: string[]; plan?: number; paid?: number[]; src?: string; sub?: string } = {}) => {
    const branch = o.branch ?? 1, types = o.types ?? ["physiotherapy"];
    const id = Number((await q(`INSERT INTO patients (name, phone, referral_notes, age, medical_condition, branch_id, is_physiotherapy, total_cost, patient_classification, created_at, physio_plan, referral_source, referral_sub_source)
      VALUES ($1,'07700000000',$2,'40','x',$3,$4,0,'new',$5::timestamp,$6::jsonb,$7,$8) RETURNING id`,
      [`${MARK} ${tag}`, MARK, branch, types.includes("physiotherapy"), o.at ?? "2027-06-10 08:00", o.plan ? JSON.stringify([{ treatmentType: T, sessionCount: o.plan }]) : null, o.src ?? "", o.sub ?? null]))[0].id);
    const cases: Record<string, number> = {};
    for (const t of types) cases[t] = await caseOf(id, t, branch, o.plan ? o.plan * 35_000 : 0);
    for (const a of o.paid ?? []) await q(`INSERT INTO payments (patient_id, branch_id, case_id, amount, date) VALUES ($1,$2,$3,$4,'2027-06-10 09:00')`, [id, branch, Object.values(cases)[0], a]);
    return { id, cases, branch };
  };
  type P = Awaited<ReturnType<typeof mk>>;
  const visit = (x: P, at: string, o: { details?: string; type?: string; deleted?: boolean } = {}) =>
    q(`INSERT INTO visits (patient_id, branch_id, visit_date, case_id, details, treatment_type, deleted_at) VALUES ($1,$2,$3::timestamp,$4,$5,$6,$7)`,
      [x.id, x.branch, at, x.cases.physiotherapy, o.details ?? null, o.type ?? T, o.deleted ? new Date() : null]);
  const episode = async (x: P, type: string, status: string, soldAt: string | null = null) =>
    Number((await q(`INSERT INTO patient_device_episodes (patient_id, case_id, branch_id, sequence_number, status, sold_ready_at, requested_item, component)
      VALUES ($1,$2,$3,(SELECT count(*)+1 FROM patient_device_episodes WHERE case_id=$2),$4,$5,$6,$7) RETURNING id`, [x.id, x.cases[type], x.branch, status, soldAt, soldAt ? "silicone" : "full_device", soldAt ? "silicone" : null]))[0].id);
  const order = (x: P, type: string, at: string, o: { ep?: number; purpose?: string; status?: string } = {}) =>
    q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, purpose, status, device_episode_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [x.id, x.branch, USER, type, o.purpose ?? "initial_build", o.status ?? "active", o.ep ?? null, at]);

  const app = express();
  let session: any = null;
  registerNewPatientsReportRoutes(app, (req: any, _res: any, next: any) => { req.session = { branchSession: session }; next(); });
  const srv = createServer(app);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const S = {
    admin: { userId: 1, isAdmin: true, branchId: 0, permissions: {} },
    money: { userId: 2, isAdmin: false, role: "branch_manager", branchId: 1, accessibleBranches: [1], permissions: { canViewReports: true, canViewPayments: true } },
    reports: { userId: 3, isAdmin: false, role: "reception", branchId: 1, accessibleBranches: [1], permissions: { canViewReports: true } },
    none: { userId: 4, isAdmin: false, role: "reception", branchId: 1, accessibleBranches: [1], permissions: { canViewPayments: true } },
    lost: { userId: 5, isAdmin: false, role: "reception", branchId: null, accessibleBranches: [], permissions: { canViewReports: true } },
  };
  const get = async (s: any, search = ""): Promise<{ status: number; body: NewPatientsReport & { message?: string } }> => {
    session = s;
    const r = await fetch(`http://127.0.0.1:${(srv.address() as any).port}/api/reports/new-patients?${RANGE}${search}`);
    return { status: r.status, body: await r.json() };
  };
  const tag = (r: NewPatientRow) => r.name.replace(`${MARK} `, "")[0];
  const tags = (r: { rows: NewPatientRow[] }) => r.rows.map(tag).sort().join("");
  const of = (r: { rows: NewPatientRow[] }, t: string) => r.rows.find((x) => tag(x) === t)!;

  try {
    const A = await mk("A-دفع-وحضر", { plan: 10, paid: [350_000], src: "فيسبوك" });
    await visit(A, "2027-06-10 10:00"); await visit(A, "2027-07-02 10:00"); await visit(A, "2027-07-03 10:00", { deleted: true });
    const B = await mk("B-حضر-بلا-دفع", { plan: 10, at: "2027-06-10 13:00", src: "طبيبنا" });
    await visit(B, "2027-06-11 10:00");
    await mk("C-دفع-ولم-يحضر", { plan: 5, paid: [105_000], src: "طبيب خارجي" });
    const D = await mk("D-شراءٌ-واستشارة-لا-جلسة");
    await visit(D, "2027-06-10 10:00", { details: "خدمة جديدة" }); await visit(D, "2027-06-10 10:00", { type: "استشارة طبية" });
    const E = await mk("E-طرفٌ-بلا-دفع", { types: ["prosthetic"], src: "طبيبنا" });
    await order(E, "prosthetic", "2027-06-12 08:00+03", { ep: await episode(E, "prosthetic", "in_manufacturing") });
    const F = await mk("F-معاينةُ-طرفٍ-وحدها", { types: ["prosthetic"], paid: [50_000] });
    await episode(F, "prosthetic", "awaiting_exam");
    const G = await mk("G-أمرٌ-ملغى", { types: ["medical_support"] });
    await order(G, "medical_support", "2027-06-12 08:00+03", { status: "cancelled" });
    const H = await mk("H-صيانةٌ-وحدها", { types: ["medical_support"], paid: [20_000] });
    await order(H, "medical_support", "2027-06-13 01:00+03", { purpose: "maintenance" });
    const I = await mk("I-قسمان-باشر-الطرفَ-وحده", { types: ["physiotherapy", "prosthetic"], paid: [100_000, -30_000] });
    await episode(I, "prosthetic", "delivered", "2027-06-14 23:30+03");
    const J = await mk("J-كربلاء", { branch: 2, src: "من شخص آخر", sub: "فيسبوك" });
    await visit(J, "2027-06-20 10:00");
    await mk("K-منتصفُ-ليل-بغداد", { at: "2027-05-31 21:00", types: [] });
    await mk("L-قبل-الفترة", { at: "2027-05-31 20:59" });
    const M = await mk("M-محذوف");
    await q(`UPDATE patients SET deleted_at = now(), deleted_reason = 'اختبار', restore_until = now() + interval '30 days', deleted_total_cost = 0, deleted_total_paid = 0, deleted_remaining = 0, deleted_needed_admin = false,
             deleted_pending_json = '{"pendingCharges":0,"pendingDiscounts":0,"pendingPriceRequests":0,"openFollowups":0,"openSettlements":0}'::jsonb WHERE id=$1`, [M.id]);

    console.log("\n── ب. مَن في الجدول وهل باشر ──");
    const all = (await get(S.admin)).body;
    const admin = { userId: 1, role: "admin", isAdmin: true, branchId: null, branchName: null, permissions: {}, canUseFinance: true, mode: "general", financeScopeMissing: false, operationalBranches: null } as any;
    const tool: any = await executeTool(admin, "new_patients_report", { from: "2027-06-01", to: "2027-06-30" });
    same("ب١. **المجموعةُ مجموعةُ المساعد**: بيوم بغداد وبلا المحذوف", [tags(all), all.counts.total, tool.data.newPatients], ["ABCDEFGHIJK", 11, 11]);
    same("ب٢. **باشر لا يعتمد على الدفع**: مَن حضر أو اشترى ولو لم يدفع", tags({ rows: all.rows.filter((r) => r.started) }), "ABEHIJ");
    same("ب٣. ومَن دفع ولم يحضر، والمعاينةُ وحدها، والملغى، و«خدمة جديدة» والاستشارة لم يباشروا", tags({ rows: all.rows.filter((r) => !r.started) }), "CDFGK");
    const line = (t: string) => of(all, t).departments.map(departmentStartText);
    same("ب٤. والتفصيلُ لكلّ قسم", ["A", "C", "D", "E", "F", "H", "I", "K"].map(line), [
      ["أوّل جلسة 10/06/2027 · حضر جلستين"], ["سُجّلت له 5 جلسات ولم يحضر"], ["لم يحضر أيّ جلسة"], ["اشترى 12/06/2027"], ["لم يشترِ"], ["صيانة 13/06/2027"],
      ["لم يحضر أيّ جلسة", "اشترى 14/06/2027"], []]);
    same("ب٥. **وساعةُ التسجيل ببغداد** ووقتُها", ["A", "B", "K"].map((t) => { const r = of(all, t); return [r.registeredDay, r.registeredTime, r.shift]; }),
      [["2027-06-10", "11:00", "morning"], ["2027-06-10", "16:00", "evening"], ["2027-06-01", "00:00", "morning"]]);
    same("ب٦. **والمدفوعُ صافٍ في كلّ الأقسام**", ["A", "B", "F", "I"].map((t) => of(all, t).paid), [350_000, 0, 50_000, 70_000]);
    same("ب٧. **والأعدادُ من الصفوف**", all.counts, { total: 11, started: 6, notStarted: 5, boughtNotAttended: 1, startedUnpaid: 3, paidMore: 1,
      byShift: { morning: { total: 10, started: 5 }, evening: { total: 1, started: 1 } },
      byDepartment: [{ department: "physiotherapy", total: 6, started: 3 }, { department: "prosthetic", total: 3, started: 2 }, { department: "medical_support", total: 2, started: 1 }] });

    const src = (r: NewPatientsReport) => r.bySource.map((s) => [s.source, s.total, s.started, s.paidMore]);
    same("ب٨. **الأعدادُ الثلاثة بالمصدر**، و«غير محدد» آخراً", src(all), [["الأطباء", 3, 2, 0], ["فيسبوك", 1, 1, 1], ["من شخص آخر", 1, 1, 0], ["غير محدد", 6, 2, 0]]);
    same("ب٩. وتفصيلُ الأطباء", all.bySource[0].details, [{ source: "طبيبنا", total: 2 }, { source: "طبيب خارجي", total: 1 }]);
    const two = (await get(S.admin, "&paidOver=2")).body;
    same("ب١٠. **أكثرُ من 3 ليست 3 فأكثر**: مَن دفع ثمن ثلاثٍ يدخل في «أكثر من 2» وحدها", [of(all, "C").paidSessions, all.counts.paidMore, two.counts.paidMore, src(two)[0]], [3, 1, 2, ["الأطباء", 3, 2, 1]]);
    same("ب١١. **ومجموعُ كلّ عمودٍ هو العددُ أعلاه**", [1, 2, 3].map((i) => src(two).reduce((n, s) => n + Number(s[i]), 0)), [two.counts.total, two.counts.started, two.counts.paidMore]);

    console.log("\n── ج. الترشيحُ والترتيب ──");
    const yes = (await get(S.admin, "&started=yes")).body, eve = (await get(S.admin, "&shift=evening")).body;
    same("ج١. **الترشيحُ للأسماء، والأعدادُ أعلاه لا تتبدّل**", [tags(yes), yes.counts.total, yes.paidSum, tags(eve), eve.counts.total], ["ABEHIJ", 11, 440_000, "B", 11]);
    const pros = (await get(S.admin, "&department=prosthetic")).body, phys = (await get(S.admin, "&department=physiotherapy")).body;
    same("ج٢. **والقسمُ وحده بمباشرته وحده**: صاحبُ القسمين باشر الطرفَ لا العلاجَ الطبيعي", [tags(pros), of(pros, "I").started, tags(phys), of(phys, "I").started, phys.counts.started], ["EFI", true, "ABCDIJ", false, 3]);
    same("ج٣. والفرعُ", [tags((await get(S.admin, "&branchId=2")).body), tags((await get(S.admin, "&branchId=1")).body)], ["J", "ABCDEFGHIK"]);
    const byPaid = (await get(S.admin, "&sort=paid&dir=desc")).body.rows.map((r) => r.paid!);
    same("ج٤. والترتيب", [byPaid.every((n, i) => !i || byPaid[i - 1] >= n), tag(all.rows[0])], [true, "K"]);

    console.log("\n── د. الصلاحية ──");
    same("د١. **بلا «عرض التقارير» ⟵ ٤٠٣**، وبلا فرعٍ كذلك", [(await get(S.none)).status, (await get(S.lost)).status], [403, 403]);
    const mine = (await get(S.money)).body;
    same("د٢. **وغيرُ المسؤول فرعُه وحده**، وفرعٌ خارجه ٤٠٣", [tags(mine), (await get(S.money, "&branchId=2")).status, (await get(S.money, "&branchId=1,2")).status], ["ABCDEFGHIK", 403, 403]);
    const dry = (await get(S.reports)).body;
    same("د٣. **وبلا «عرض المدفوعات» لا مبلغَ يخرج** والباقي كما هو", [dry.seesMoney, dry.paidSum, dry.counts.startedUnpaid, dry.rows.every((r) => r.paid === null && r.paidSessions === null) && dry.counts.paidMore === null && dry.bySource.every((s) => s.paidMore === null), dry.counts.started, mine.seesMoney],
      [false, null, null, true, mine.counts.started, true]);
    same("د٤. والمعطوبُ ٤٠٠", (await get(S.admin, "&department=x")).status, 400);

    console.log("\n── هـ. بطاقةُ المساعد ──");
    const bq = (await q(`SELECT name FROM branches WHERE id=2`))[0].name;
    const t2: any = await executeTool(admin, "new_patients_report", { from: "2027-06-01", to: "2027-06-30", branchName: bq, department: "physiotherapy", visitsMoreThan: 0 });
    same("هـ١. **تفتح فترةَ السؤال وفرعَه وقسمَه** عرضاً وطباعة", [t2.report.path, t2.report.printPath],
      ["", "/print"].map((x) => `/reports/new-patients${x}?branchId=2&from=2027-06-01&to=2027-06-30&department=physiotherapy`));
    same("هـ٢. وأرقامُها أرقامُ الجدول، و«كم باشر» يصل النموذج", [tool.report.lines.map((l: any) => l.value), tool.data.started.patients, tool.data.started.byRegistrationTime.evening], [["11", "6", "5/10", "1/1"], 6, { total: 1, started: 1 }]);
    same("هـ٥. **والمصدرُ مع كلّ عددٍ في جواب المساعد**", [tool.data.newPatientsBySource, tool.data.started.bySource, tool.data.paidForMoreThan3Sessions], [
      [{ source: "الأطباء", total: 3 }, { source: "فيسبوك", total: 1 }, { source: "من شخص آخر", total: 1 }, { source: "غير محدد", total: 6 }],
      [{ source: "الأطباء", total: 2 }, { source: "فيسبوك", total: 1 }, { source: "من شخص آخر", total: 1 }, { source: "غير محدد", total: 2 }],
      { patients: 1, bySource: [{ source: "فيسبوك", total: 1 }] }]);
    const t3: any = await executeTool(admin, "new_patients_report", { from: "2027-06-01", to: "2027-06-30", paidSessionsMoreThan: 2, visitsMoreThan: 0, paidAmountMoreThan: 300_000 });
    same("هـ٦. ومع كلّ شرط، والبطاقةُ تفتح بعدد السؤال", [t3.data.conditions.paidSessions.bySource, t3.data.conditions.paidAmount.bySource, t3.data.conditions.visits.bySource.reduce((n: number, s: any) => n + s.total, 0) === t3.data.conditions.visits.patients, t3.report.path.includes("paidOver=2")],
      [[{ source: "الأطباء", total: 1 }, { source: "فيسبوك", total: 1 }], [{ source: "فيسبوك", total: 1 }], true, true]);
    const big: any = await executeTool(admin, "new_patients_report", { from: "2027-06-01", to: "2027-06-30", paidSessionsMoreThan: 250 });
    const bigPage = parseNewPatientsQuery(Object.fromEntries(new URLSearchParams(big.report.path.split("?")[1])), "2027-06-30");
    same("هـ٧. **والعددُ الكبير يصل الجدولَ كما سُئل**", [big.data.conditions.paidSessions.moreThan, "error" in bigPage ? bigPage.error : bigPage.paidOver], [250, 250]);
    const lost: any = await executeTool({ ...admin, isAdmin: false, role: "reception", permissions: { canViewReports: true }, operationalBranches: [] }, "new_patients_report", { from: "2027-06-01", to: "2027-06-30" });
    same("هـ٣. **وحسابٌ بلا فرعٍ لا جدولَ له** — لا كلُّ الفروع", [lost.data.newPatients, lost.report ?? null, lost.data.started ?? null], [0, null, null]);
    const noMoney: any = await executeTool({ ...admin, isAdmin: false, role: "reception", permissions: { canViewReports: true }, operationalBranches: [1] }, "new_patients_report", { from: "2027-06-01", to: "2027-06-30" });
    same("هـ٤. ولا مبلغَ في بطاقة مَن لا يراه", [noMoney.report.path.includes("branchId=1"), /350000|440000|paid"/.test(JSON.stringify([noMoney.report, noMoney.data.started])) || "paidForMoreThan3Sessions" in noMoney.data], [true, false]);
  } finally {
    await new Promise((r) => srv.close(() => r(null)));
    await cleanup();
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كل الاختبارات نجحت" : `\n❌ ${failures} فشل`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
