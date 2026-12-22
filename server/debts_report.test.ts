// «المديونيات» بالفرع والفترة (§4.kf). قاعدة محلّية: `npm run test:debts-report`.
// (١) كلُّ فرعٍ بمدينيه ومجموعُه = «الديون» في لوحة المحاسبة، (٢) والمتبقي في الملفّ = ما تعرضه صفحةُ المريض من نقطتها،
// (٣) والفترةُ على يوم بداية الدين الباقي، (٤) وغيرُ المسؤول على فرعه وحده.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { physioUnattended } from "@shared/physio_unattended";
import { branchMoves, debtFileNote, debtSince, type CostMove } from "@shared/debts_report";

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

const PORT = 6781;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-كشف-الديون";
const A = 9010, B = 9011;            // A مثلُ كربلاء (فرعُ التسجيل) · B مثلُ ذي قار (فرعُ الخدمة والدفع)
const ADMIN = 9896, ACC_A = 9897, ACC_B = 9898;
const perms = { canViewPatients: true, canManageAccounting: true };
const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: 0, accessibleBranches: [A, B], displayName: "adm", permissions: perms },
  accA: { userId: ACC_A, role: "branch_manager", isAdmin: false, branchId: A, accessibleBranches: [A], displayName: "محاسب أ", permissions: perms },
  accB: { userId: ACC_B, role: "branch_manager", isAdmin: false, branchId: B, accessibleBranches: [B], displayName: "محاسب ب", permissions: perms },
};

async function q<T = any>(t: string, p: any[] = []): Promise<T[]> {
  return (await pool.query(t, p)).rows as T[];
}
async function http(path: string, session: any) {
  const res = await fetch(BASE + path, {
    headers: { "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") },
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM cost_entries WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM visits WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_contacts WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
}
async function mk(label: string, branchId: number, totalCost: number) {
  const [r] = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight, medical_condition, branch_id,
       is_amputee, is_medical_support, is_physiotherapy, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','170','70','x',$3,true,false,false,$4,'new') RETURNING id`,
    [`${MARK} ${label}`, MARK, branchId, totalCost]);
  return r.id;
}
const cost = (pid: number, br: number | null, amt: number, day: string, source = "assign_manufacturing") =>
  q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, created_at) VALUES ($1,$2,$3,$4,$5)`, [pid, br, amt, source, day]);
const pay = (pid: number, br: number, amt: number) =>
  q(`INSERT INTO payments (patient_id, branch_id, amount, date) VALUES ($1,$2,$3, now())`, [pid, br, amt]);

const T = "أجهزة علاج طبيعي"; // ٣٥,٠٠٠ للجلسة
/** قسمُ علاجٍ طبيعي: خطّةٌ محفوظة (أو `null`)، وما حضره، وما دفعه — والكلفةُ مقيَّدةٌ على القسم في فرعه. */
async function physio(label: string, br: number, o: { cost: number; plan: number | null; attended: number; paid: number; payBranch?: number; device?: number; other?: number }) {
  const pid = await mk(label, br, o.cost + (o.device ?? 0));
  await q(`UPDATE patients SET is_physiotherapy = true, physio_plan = $2::jsonb WHERE id = $1`, [pid, o.plan ? JSON.stringify([{ treatmentType: T, sessionCount: o.plan }]) : null]);
  const [c] = await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id, cost) VALUES ($1,'physiotherapy',$2,$3)
    ON CONFLICT (patient_id, case_type) DO UPDATE SET cost = EXCLUDED.cost, branch_id = EXCLUDED.branch_id RETURNING id`, [pid, br, o.cost]);
  await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) VALUES ($1,$2,$3,'new_service',$4,'2026-11-10 09:00')`, [pid, br, o.cost, c.id]);
  if (o.device) await cost(pid, br, o.device, "2026-11-05 09:00");
  if (o.paid) await q(`INSERT INTO payments (patient_id, branch_id, amount, date, case_id, payment_treatment_type, session_count) VALUES ($1,$2,$3,'2026-11-11 09:00',$4,$5,1)`, [pid, o.payBranch ?? br, o.paid, c.id, T]);
  for (let i = 0; i < o.attended; i++) await q(`INSERT INTO visits (patient_id, branch_id, visit_date, treatment_type, case_id) VALUES ($1,$2,'2026-11-12 09:00',$3,$4)`, [pid, br, T, c.id]);
  return pid;
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (${A},'كشف-أ'),(${B},'كشف-ب') ON CONFLICT DO NOTHING`);
  for (const [id, role, br] of [[ADMIN, "admin", A], [ACC_A, "branch_manager", A], [ACC_B, "branch_manager", B]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_view_patients,can_manage_accounting)
             VALUES ($1,$2,'x','مستخدم',$3,$4,$5::jsonb,true,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               is_active=true, can_view_patients=true, can_manage_accounting=true`, [id, `dr_u${id}`, role, br, JSON.stringify([br])]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) =>
    (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") ? app : realUse(...(args as [any]));
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    //  زين: مسجَّلٌ في أ، دَينُه في ب من يناير، ثمّ كلفةٌ ثانية في مايو؛ دفع الأولى وبعضَ الثانية ⟵ الدينُ من مايو.
    const Z = await mk("زين", A, 1_500_000);
    await cost(Z, B, 1_000_000, "2026-01-10 09:00"); await cost(Z, B, 500_000, "2026-05-31 22:30"); await pay(Z, B, 1_200_000);
    //  هدى: في أ من مارس، ولم تدفع.
    const H = await mk("هدى", A, 400_000); await cost(H, A, 400_000, "2026-03-05 09:00");
    //  رنا: عليها ٦٠٠ في أ، ودفعت ٦٠٠ في ب — ملفُّها مسدَّد.
    const R = await mk("رنا", A, 600_000); await cost(R, A, 600_000, "2026-04-01 09:00"); await pay(R, B, 600_000);
    //  سعاد: عليها في الفرعين.
    const S2 = await mk("سعاد", A, 300_000); await cost(S2, A, 200_000, "2026-02-01 09:00"); await cost(S2, B, 100_000, "2026-02-02 09:00");
    //  نور: قيدٌ بلا فرع — على فرع التسجيل، ولا يضيع.
    const N = await mk("نور", A, 50_000); await cost(N, null, 50_000, "2026-02-01 09:00");
    //  محذوف: لا يظهر.
    const X = await mk("محذوف", A, 70_000); await cost(X, A, 70_000, "2026-02-01 09:00"); await q(`UPDATE patients SET deleted_at = now(), deleted_total_cost = 70000, deleted_total_paid = 0, deleted_remaining = 70000, deleted_needed_admin = false, deleted_reason = 'x', restore_until = now() + interval '30 days',
      deleted_pending_json = '{"pendingCharges":0,"pendingDiscounts":0,"pendingPriceRequests":0,"openFollowups":0,"openSettlements":0}'::jsonb WHERE id = $1`, [X]);

    const API = "/api/accounting/debts-report";
    const view = (rep: any, br: number) => (rep.groups.find((g: any) => g.branchId === br)?.rows ?? [])
      .map((r: any) => [r.patientName.replace(`${MARK} `, ""), r.remaining, r.fileRemaining]);

    console.log("── أ. بالفرع ──");
    const all = (await http(API, S.admin)).body;
    same("أ١. فرعُ التسجيل", view(all, A), [["رنا", 600000, 0], ["هدى", 400000, 400000], ["سعاد", 200000, 300000], ["نور", 50000, 50000]]);
    same("أ٢. فرعُ الخدمة", view(all, B), [["زين", 300000, 300000], ["سعاد", 100000, 300000]]);
    const g = (br: number) => all.groups.find((x: any) => x.branchId === br);
    same("أ٣. **مجموعُ كلّ فرع = «الديون» في لوحة المحاسبة**", [g(A).total, g(B).total],
      [(await storage.getAccountingSummary(A)).totalRemaining, (await storage.getAccountingSummary(B)).totalRemaining]);
    same("أ٤. ومجموعُ الملفّات = «الديون» لكلّ الفروع", all.filesTotal, (await storage.getAccountingSummary()).totalRemaining);
    same("أ٥. والفرقُ رنا وحدها (دفعت في فرعٍ آخر)", all.total - all.filesTotal, 600000);
    same("أ٦. والمريضُ في فرعين يُعدّ مرّة", [all.patients, g(A).count + g(B).count], [5, 6]);

    console.log("\n── ب. مطابقةُ ملفّ المريض ──");
    for (const [name, id] of [["زين", Z], ["هدى", H], ["رنا", R], ["سعاد", S2], ["نور", N]] as [string, number][]) {
      const p = (await http(`/api/patients/${id}`, S.admin)).body;
      const page = p.totalCost - (p.payments ?? []).reduce((s: number, x: any) => s + x.amount, 0);
      const row = all.groups.flatMap((x: any) => x.rows).find((r: any) => r.patientId === id);
      same(`ب. ${name}: المتبقي في الملفّ كصفحته`, row.fileRemaining, page);
    }
    same("ب٦. الملاحظة", [debtFileNote({ remaining: 600000, fileDebt: 0 }), debtFileNote({ remaining: 200000, fileDebt: 300000 }), debtFileNote({ remaining: 5, fileDebt: 5 })],
      ["ملفُّه الكامل بلا دين — له رصيدٌ في فرعٍ آخر", "وعليه في فرعٍ آخر 100,000", null]);

    console.log("\n── ج. الفترة ──");
    const names = async (qs: string) => (await http(`${API}?${qs}`, S.admin)).body.groups.flatMap((x: any) => x.rows.map((r: any) => r.patientName.replace(`${MARK} `, ""))).sort();
    same("ج١. **يومُ بغداد**: ٢٢:٣٠ بتوقيت UTC في ٣١ مايو هو ١ حزيران، والمبلغُ الباقي كلُّه", [await names("from=2026-06-01&to=2026-06-30"), await names("from=2026-05-01&to=2026-05-31")], [["زين"], []]);
    same("ج٢. وآذار: هدى وحدها", await names("from=2026-03-01&to=2026-03-31"), ["هدى"]);
    same("ج٣. وطرفٌ واحد", await names("to=2026-03-04"), ["سعاد", "سعاد"]);
    same("ج٤. والفرعُ مع الفترة", await names(`branchId=${B}&to=2026-03-04`), ["سعاد"]);
    same("ج٥. والمقلوبةُ والتالفة ٤٠٠", [(await http(`${API}?from=2026-03-02&to=2026-03-01`, S.admin)).status, (await http(`${API}?from=x`, S.admin)).status], [400, 400]);

    const mv = (day: string, amount: number, o: Partial<CostMove> = {}): CostMove => ({ id: 0, branchId: 1, amount, source: "s", episodeId: null, caseId: null, day, ...o });
    same("ج٦. بيعٌ أُلغي لا يصير تاريخَ دَين", debtSince([mv("2026-01-01", 100), mv("2026-02-01", 200, { episodeId: 7 }), mv("2026-03-01", 50), mv("2026-04-01", -200, { episodeId: 7 })], 120), "2026-01-01");
    const split = [mv("2026-01-01", 100, { caseId: 3 }), mv("2026-02-01", 100, { caseId: 4 }), mv("2026-11-21", -100, { caseId: 3, source: "branch_split" }), mv("2026-11-21", 100, { caseId: 3, source: "branch_split", branchId: 6 })];
    same("ج٧. ودَينٌ انتقل يومَ فصل المركز يحمل تاريخَه الأصليّ", debtSince(branchMoves(split, 6), 100), "2026-01-01");
    const pack = (paidOff: number) => [mv("2026-01-01", 100, { caseId: 3 }), mv("2026-02-01", 100, { caseId: 3 }), mv("2026-11-21", 200 - paidOff, { caseId: 3, source: "branch_split", branchId: 6 })];
    same("ج٨. **ورصيدٌ منقولٌ من كلفتين يبدأ من أقدم ما لم يُسدَّد**، وبعد دفعاتٍ في المركز يتقدّم", [
      debtSince(branchMoves(pack(0), 6), 200), debtSince(branchMoves(pack(0), 6), 80), debtSince(branchMoves(pack(100), 6), 100), debtSince(branchMoves(pack(50), 6), 150),
    ], ["2026-01-01", "2026-02-01", "2026-02-01", "2026-01-01"]);

    console.log("\n── هـ. العلاجُ الطبيعي: الدينُ ما حُضر ولم يُدفع (§4.kg) ──");
    const before = { b: await storage.getDebtsTotal(B), a: await storage.getDebtsTotal(A) };
    await physio("منقطع", B, { cost: 350_000, plan: 10, attended: 1, paid: 35_000 });
    await physio("ثلاث", B, { cost: 350_000, plan: 10, attended: 3, paid: 35_000 });
    const gift = await physio("هدايا", B, { cost: 350_000, plan: 14, attended: 5, paid: 35_000 });
    await physio("استشارة", B, { cost: 375_000, plan: 10, attended: 1, paid: 35_000 });
    await physio("جهاز", B, { cost: 350_000, plan: 10, attended: 1, paid: 35_000, device: 1_000_000 });
    await physio("مجهول", B, { cost: 340_000, plan: null, attended: 1, paid: 35_000 });
    await physio("بفرعين", A, { cost: 350_000, plan: 10, attended: 1, paid: 35_000, payBranch: B });
    const ph = (await http(API, S.admin)).body;
    const row = (br: number, n: string, k = "rows") => ph.groups.find((x: any) => x.branchId === br)[k].find((r: any) => r.patientName === `${MARK} ${n}`);
    const three = (n: string, k = "rows", br = B) => { const r = row(br, n, k); return r && [r.remaining, r.unattended, r.unattendedSessions]; };
    same("هـ١. **حضر واحدةً ودفعها وانقطع: لا دين**، وتسعٌ لم تُحضر بقيمتها", [three("منقطع"), three("منقطع", "idle")], [undefined, [0, 315000, 9]]);
    same("هـ٢. حضر ثلاثاً ودفع واحدة: دينُه اثنتان", three("ثلاث"), [70000, 245000, 7]);
    same("هـ٣. والهديةُ لا تُخفي ما حضره: خمسٌ من بكج ١٠+٤ ودفع واحدة", three("هدايا"), [140000, 175000, 5]);
    same("هـ٤. وكلفةٌ ليست جلساتٍ تبقى ديناً", three("استشارة"), [25000, 315000, 9]);
    same("هـ٥. **والأطرافُ كما هي**: دينُ الجهاز كلُّه لمن له القسمان", [three("جهاز"), row(B, "جهاز").since], [[1000000, 315000, 9], "2026-11-05"]);
    same("هـ٦. ومجهولُ العدد على كلفته كلِّها بملاحظة", [three("مجهول"), row(B, "مجهول").sessionsUnknown, row(B, "ثلاث").sessionsUnknown], [[305000, 0, 0], true, false]);
    same("هـ٧. ودفعُه في فرعٍ آخر: ما حضره دينٌ على فرعه، وملفُّه بلا دين", [three("بفرعين", "rows", A), row(A, "بفرعين").fileDebt], [[35000, 315000, 9], 0]);
    const sumB = await storage.getAccountingSummary(B);
    same("هـ٨. **ومجموعُ الفرع = «الديون» في لوحة المحاسبة والرئيسية**", [ph.groups.find((x: any) => x.branchId === B).total, await storage.getDebtsTotal(B), sumB.totalUnattended],
      [sumB.totalRemaining, before.b + 1_540_000, 315000 + 245000 + 175000 + 315000 + 315000]);
    const debtors = (await http(`/api/accounting/debtors?branchId=${B}`, S.admin)).body;
    same("هـ٩. وقائمةُ التصدير بالرقم نفسِه", debtors.reduce((s: number, d: any) => s + d.remaining, 0), sumB.totalRemaining);
    same("هـ١٠. ومع الفترة: من عليه دينٌ وحده", [(await names("from=2026-11-01&to=2026-11-30")).includes("منقطع"), (await http(`${API}?from=2026-11-01`, S.admin)).body.groups.every((x: any) => x.idle.length === 0)], [false, true]);
    same("هـ١١. والمتبقي في الملفّ لا يتغيّر", row(B, "منقطع", "idle").fileRemaining, 315000);
    await q(`INSERT INTO visits (patient_id, branch_id, visit_date, treatment_type) VALUES ($1,$2,'2026-11-13 09:00',$3)`, [gift, B, T]);
    same("هـ١٢. **وإن عاد وحضر زاد دينُه بجلسته**", (await storage.getDebtsTotal(B)) - sumB.totalRemaining, 35000);
    const twice = await physio("بكجان", B, { cost: 350_000, plan: 10, attended: 2, paid: 0 });
    await q(`UPDATE cost_entries SET amount = 70000 WHERE patient_id = $1`, [twice]);
    await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT patient_id, branch_id, 280000, source, case_id, '2026-11-20 09:00' FROM cost_entries WHERE patient_id = $1`, [twice]);
    const dual = await physio("كلفتان", B, { cost: 350_000, plan: 10, attended: 1, paid: 0 });
    await q(`UPDATE cost_entries SET amount = 175000 WHERE patient_id = $1`, [dual]);
    await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT patient_id, $2, 175000, source, case_id, created_at FROM cost_entries WHERE patient_id = $1`, [dual, A]);
    const ph2 = (await http(API, S.admin)).body, row2 = (br: number, n: string, k = "rows") => ph2.groups.find((x: any) => x.branchId === br)[k].find((r: any) => r.patientName === `${MARK} ${n}`);
    same("هـ١٤. ويومُ الدين يومُ ما حضره لا يومُ جلساتٍ لم يحضرها", [row2(B, "بكجان").remaining, row2(B, "بكجان").since], [70000, "2026-11-10"]);
    same("هـ١٥. وكلفةُ القسم في فرعين: ما لم يُحضر يُوزَّع عليهما، ومجموعُ دينهما ما حضره", [row2(B, "كلفتان", "idle").unattended, row2(A, "كلفتان").unattended, row2(A, "كلفتان").remaining], [175000, 140000, 35000]);
    const st = (o: any) => [{ treatmentType: T, bought: 10, done: 0, price: 35000, ...o }];
    same("هـ١٣. ومن دفع مقدَّماً أو سدّد لا يخرج له إلّا غيرُ المدفوع، والهديةُ الباقية بلا قيمة", [physioUnattended({ cost: 350000, paid: 175000, state: st({ done: 3 }), source: "plan" }).amount, physioUnattended({ cost: 350000, paid: 350000, state: st({ done: 1 }), source: "plan" }).amount,
      physioUnattended({ cost: 350000, paid: 0, state: st({ bought: 14, freeKnown: 4, done: 10 }), source: "plan" }).amount,
      physioUnattended({ cost: 375000, paid: 35000, state: st({ bought: 14, freeKnown: 4, done: 1 }), source: "plan" }).amount], [175000, 0, 0, 315000]);

    const oldBuy = await physio("تشرين", B, { cost: 275_000, plan: 10, attended: 1, paid: 25_000 });
    await q(`UPDATE cost_entries SET created_at = '2026-10-10 09:00' WHERE patient_id = $1`, [oldBuy]);
    await q(`UPDATE payments SET date = '2026-10-11 09:00' WHERE patient_id = $1`, [oldBuy]);
    const mixed = await physio("السعران", B, { cost: 600_000, plan: 20, attended: 10, paid: 250_000 });
    await q(`UPDATE cost_entries SET amount = 250000, created_at = '2026-10-10 09:00' WHERE patient_id = $1`, [mixed]);
    await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT patient_id, branch_id, 350000, source, case_id, '2026-11-20 09:00' FROM cost_entries WHERE patient_id = $1`, [mixed]);
    await q(`UPDATE payments SET date = '2026-10-11 09:00', session_count = 10 WHERE patient_id = $1`, [mixed]);
    const moved = await physio("منقول", B, { cost: 275_000, plan: 10, attended: 1, paid: 25_000 });
    await q(`UPDATE cost_entries SET source = 'branch_split', created_at = '2026-11-21 09:00' WHERE patient_id = $1`, [moved]);
    await q(`UPDATE payments SET date = '2026-10-11 09:00' WHERE patient_id = $1`, [moved]);
    const bare = await physio("بلاقيد", B, { cost: 350_000, plan: 10, attended: 1, paid: 35_000 });
    await q(`UPDATE cost_entries SET case_id = NULL WHERE patient_id = $1`, [bare]);
    const twoKinds = async (label: string, unpaidExercises: boolean) => {
      const pid = await physio(label, B, { cost: 600_000, plan: 10, attended: 0, paid: unpaidExercises ? 0 : 250_000 });
      await q(`UPDATE patients SET physio_plan = $2::jsonb WHERE id = $1`, [pid, JSON.stringify([{ treatmentType: "تمارين تأهيلية", sessionCount: 10 }, { treatmentType: T, sessionCount: 10 }])]);
      await q(`UPDATE cost_entries SET amount = 250000, created_at = '2026-10-10 09:00' WHERE patient_id = $1`, [pid]);
      await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT patient_id, branch_id, 350000, source, case_id, '2026-11-20 09:00' FROM cost_entries WHERE patient_id = $1`, [pid]);
      await q(`UPDATE payments SET date = '2026-10-11 09:00', session_count = 10, payment_treatment_type = 'تمارين تأهيلية' WHERE patient_id = $1`, [pid]);
      //  المدفوعةُ تُحضر بعد التبدّل (فالدفعةُ وحدها تُثبت فترتَها)، وغيرُ المدفوعة قبله (فالحضورُ وحده).
      for (let i = 0; i < 10; i++) await q(`INSERT INTO visits (patient_id, branch_id, visit_date, treatment_type, case_id) SELECT $1, $2, $3::timestamp, 'تمارين تأهيلية', id FROM patient_cases WHERE patient_id = $1 AND case_type = 'physiotherapy'`, [pid, B, unpaidExercises ? "2026-10-15 09:00" : "2026-11-05 09:00"]);
    };
    await twoKinds("نوعان", false); await twoKinds("نوعانبلادفع", true);
    const back = await physio("مرجع", B, { cost: 475_000, plan: 15, attended: 6, paid: 250_000 });
    await q(`UPDATE cost_entries SET amount = 125000, created_at = '2026-10-10 09:00' WHERE patient_id = $1`, [back]);
    await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT patient_id, branch_id, 350000, source, case_id, '2026-11-20 09:00' FROM cost_entries WHERE patient_id = $1`, [back]);
    await q(`UPDATE payments SET date = '2026-10-11 09:00', session_count = 10 WHERE patient_id = $1`, [back]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, date, case_id, returned_sessions) SELECT patient_id, branch_id, -125000, '2026-10-20 09:00', case_id, $2::jsonb FROM payments WHERE patient_id = $1`, [back, JSON.stringify([{ treatmentType: T, sessionCount: 5 }])]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, date, case_id, payment_treatment_type, session_count) SELECT patient_id, branch_id, 35000, '2026-11-21 09:00', case_id, $2, 1 FROM payments WHERE patient_id = $1 AND amount > 0`, [back, T]);
    //  مسجَّلان في أ وقسمُهما في ب: كلفةٌ بلا فرع (على فرع التسجيل)، وكلفةٌ في أ بلا قسم.
    for (const [n, set] of [["بلافرع", "branch_id = NULL"], ["قديمة", `case_id = NULL, branch_id = ${A}`]]) {
      const pid = await physio(n, B, { cost: 350_000, plan: 10, attended: 1, paid: 35_000 });
      await q(`UPDATE patients SET branch_id = ${A} WHERE id = $1`, [pid]); await q(`UPDATE cost_entries SET ${set} WHERE patient_id = $1`, [pid]);
    }
    const late = await physio("مرجعمتأخر", B, { cost: 875_000, plan: 5, attended: 5, paid: 250_000 });
    await q(`UPDATE patients SET physio_plan = $2::jsonb WHERE id = $1`, [late, JSON.stringify([{ treatmentType: T, sessionCount: 5 }, { treatmentType: "روبوت", sessionCount: 10 }])]);
    await q(`UPDATE cost_entries SET amount = 250000, created_at = '2026-10-10 09:00' WHERE patient_id = $1`, [late]);
    await q(`INSERT INTO cost_entries (patient_id, branch_id, amount, source, case_id, created_at) SELECT c.patient_id, c.branch_id, v.a, v.s, c.case_id, '2026-11-20 09:00' FROM cost_entries c, (VALUES (750000,'new_service'),(-125000,'refund_cost_reduction')) v(a,s) WHERE c.patient_id = $1`, [late]);
    await q(`UPDATE payments SET date = '2026-10-11 09:00', session_count = 10 WHERE patient_id = $1`, [late]);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, date, case_id, returned_sessions) SELECT patient_id, branch_id, -125000, '2026-11-25 09:00', case_id, $2::jsonb FROM payments WHERE patient_id = $1`, [late, JSON.stringify([{ treatmentType: T, sessionCount: 5 }])]);
    const ph3 = (await http(API, S.admin)).body, row3 = (n: string, k = "rows") => { const r = ph3.groups.find((x: any) => x.branchId === B)[k].find((x: any) => x.patientName === `${MARK} ${n}`); return r && [r.remaining, r.unattended, r.unattendedSessions]; };
    same("هـ١٦. **والباقيةُ بسعر يوم شرائها**: خدمةُ ٢٥ ألفاً مع عشرٍ بالسعر القديم تبقى ديناً", row3("تشرين"), [25000, 225000, 9]);
    same("هـ١٧. وعشرٌ قديمةٌ حضرها ودفعها ثمّ عشرٌ بالسعر الجديد لم يحضرها: لا دين", [row3("السعران"), row3("السعران", "idle")], [undefined, [0, 350000, 10]]);

    same("هـ١٨. وقيدُ نقل الفرع ليس شراءً جديداً، وكلفةٌ بلا قيدٍ على القسم بتاريخ فتحه", [row3("منقول"), row3("بلاقيد"), row3("بلاقيد", "idle")], [[25000, 225000, 9], undefined, [0, 315000, 9]]);
    const two = (devDone: number, extra = 0) => physioUnattended({ cost: 1_000_000 + extra, paid: 250_000, source: "plan", costSinceSwitch: 750_000 + extra, state: [
      { treatmentType: T, bought: 10, done: devDone, price: 25000 }, { treatmentType: "روبوت", bought: 10, done: 0, price: 50000 }] }).amount;
    same("هـ١٩. **ونوعٌ قديمٌ اكتمل لا يأخذ كلفةَ نوعٍ جديد**، وخدمةٌ فوقهما تبقى ديناً", [two(10), two(10, 25_000), two(8)], [750000, 750000, 750000]);
    const one = (cost: number, since: number, bought = 10) => physioUnattended({ cost, paid: 0, source: "plan", costSinceSwitch: since, state: [{ treatmentType: T, bought, done: 0, price: 25000 }] }).amount;
    same("هـ٢٠. وخدمةٌ في إحدى الفترتين لا تُحسب جلسات، والشراءُ في الفترتين كلٌّ بسعره", [one(350_000, 100_000), one(450_000, 350_000), one(300_000, 175_000)], [250000, 350000, 300000]);
    same("هـ٢١. وثلاثةُ أنواعٍ بأعدادٍ كبيرة نصفُها في كلّ فترة: كلٌّ بسعره", physioUnattended({ cost: 3_675_000, paid: 0, source: "plan", costSinceSwitch: 2_175_000,
      state: [T, "روبوت", "تمارين تأهيلية"].map((treatmentType) => ({ treatmentType, bought: 30, done: 0, price: 25000 })) }).amount, 3_675_000);
    same("هـ٢٢. **ونوعان بالسعر نفسِه لا تتبادل فترتاهما**: ما دُفع أو حُضر قبل التبدّل قديم", [row3("نوعان"), row3("نوعان", "idle"), row3("نوعانبلادفع")?.[1]], [undefined, [0, 350000, 10], 350000]);
    same("هـ٢٣. وهديةٌ معروفةٌ حضرها من نوعٍ لا تصير ديناً على نوعٍ آخر", physioUnattended({ cost: 1_100_000, paid: 350_000, source: "plan", state: [
      { treatmentType: T, bought: 14, freeKnown: 4, done: 14, price: 35000 }, { treatmentType: "روبوت", bought: 10, done: 0, price: 75000 }] }).amount, 750_000);
    same("هـ٢٤. وما أُرجع قبل التبدّل لا يُحسب شراءً قديماً", [row3("مرجع"), row3("مرجع", "idle")], [undefined, [0, 315000, 9]]);
    const legacy = (source: string) => debtSince([mv("2026-01-01", 250), mv("2026-11-05", 1000, { caseId: 9, source }), mv("", -225, { caseId: 3 })], 1000);
    const legacyDevice = debtSince([mv("2026-01-01", 250), mv("2026-11-05", 1000, { source: "assign_manufacturing" }), mv("", -225, { caseId: 3 })], 1000);
    same("هـ٢٥. **وكلفةُ جلساتٍ بلا قسم لا تُنقص كلفةَ الجهاز**: يومُ الدين يومُ الجهاز", [legacy("new_service"), legacyDevice], ["2026-11-05", "2026-11-05"]);
    const atA = (n: string) => { const r = ph3.groups.find((x: any) => x.branchId === A).rows.find((x: any) => x.patientName === `${MARK} ${n}`); return r && [r.remaining, r.unattended]; };
    same("هـ٢٦. **وما لم يُحضر على الفرع الذي يحمل كلفتَه**: قيدٌ بلا فرع أو بلا قسم", [atA("بلافرع"), atA("قديمة")], [[35000, 315000], [35000, 315000]]);
    same("هـ٢٧. وتخفيضُ استرجاعٍ بعد التبدّل لجلساتٍ قديمة من كلفة فترتها", [row3("مرجعمتأخر"), row3("مرجعمتأخر", "idle")], [undefined, [0, 750000, 10]]);
    same("هـ٢٨. **وخدمةٌ في كلّ فترة لا تخترع جلساتٍ قديمة**", physioUnattended({ cost: 1_075_000, paid: 250_000, source: "plan", costSinceSwitch: 775_000, state: [
      { treatmentType: T, bought: 10, done: 10, price: null, boughtBefore: 10 }, { treatmentType: "روبوت", bought: 10, done: 0, price: null }] }).amount, 750000);

    console.log("\n── د. الصلاحية ──");
    const mineB = (await http(`${API}?branchId=${A}`, S.accB)).body;
    same("د١. محاسبُ ب يطلب أ فيرى ب", [mineB.groups.map((x: any) => x.branchId), mineB.filesTotal], [[B], null]);
    //  الجلسةُ تُقرأ من صفّ المستخدم مع كلّ طلب — فالتغييرُ عليه.
    await q(`UPDATE system_users SET can_manage_accounting = false WHERE id = $1`, [ACC_B]);
    same("د٢. وبلا «إدارة المحاسبة» ٤٠٣", (await http(API, { ...S.accB, permissions: { canViewPatients: true } })).status, 403);
  } finally {
    await cleanup();
    await q(`UPDATE audit_log SET user_id = NULL WHERE user_id = ANY($1::int[])`, [[ADMIN, ACC_A, ACC_B]]);
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [[ADMIN, ACC_A, ACC_B]]);
    httpServer.close();
  }
  console.log(`\n${failures === 0 ? "✅ كل الاختبارات نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
