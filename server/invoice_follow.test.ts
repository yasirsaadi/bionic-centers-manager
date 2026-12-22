// اختبار «الفاتورةُ تتبع ملفَّ المريض» (§4.ke التكملة — قرارُ المالك ٢٠٢٦-١٢-٢٢):  npm run test:invoice-follow
//  أ. القاعدةُ الخالصة. ب. النقاطُ الحقيقية: دفعةٌ من الملفّ ⟵ «المدفوع» والحالةُ والقيد، والحذفُ والاسترجاعُ يُنقصان، ولا مالَ يُعدّ مرّتين.
import express from "express";
import { createServer } from "http";
import { followTargets, invoiceDepartment, invoiceStatusFor } from "../shared/invoice_follow";
import { pool, db } from "./db";
import { registerRoutes } from "./routes";
import { storage } from "./storage";
import { seedChartOfAccounts } from "./migrations/seed_chart_of_accounts";
import { reconcileAllInvoices, reconcileInvoicesOfPatient } from "./accounting/invoice_follow";
import { recordRefundPaymentTx } from "./accounting/refund_payment";

if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || "")) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6928;
const MARK = "اختبار-تتبع-الفاتورة";
const UID = 9981;
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
const SESSION = Buffer.from(JSON.stringify({ userId: UID, role: "admin", isAdmin: true, branchId: null, displayName: "المسؤول", permissions: {} }), "utf8").toString("base64");
async function http(method: string, path: string, body?: any) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { "content-type": "application/json", "x-test-session": SESSION }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  const entries = (await q(`SELECT DISTINCT entry_id FROM journal_lines WHERE patient_id IN (${ids})`)).map((r) => r.entry_id);
  await q(`DELETE FROM journal_lines WHERE entry_id = ANY($1::int[])`, [entries]);
  await q(`DELETE FROM journal_entries WHERE id = ANY($1::int[])`, [entries]);
  for (const r of await q(ids)) await storage.deletePatient(Number(r.id));
  await q(`DELETE FROM audit_log WHERE user_id = $1`, [UID]);
  await q(`DELETE FROM system_users WHERE id = $1`, [UID]);
}

const I = (o: any = {}) => ({ id: 1, total: 1000, paidAmount: 0, filePaid: 0, status: "pending", followAfterPaymentId: 10, followAll: false, department: "prosthetic" as const, ...o });
const P = (id: number, amount: number, o: any = {}) => ({ id, amount, invoiceId: null, caseType: "prosthetic", tag: null, ...o });
const T = (inv: any[], pay: any[]) => Object.fromEntries(followTargets(inv, pay));

async function main() {
  console.log("── أ. القاعدة ──");
  same("أ١. ما بعد الفاتورة يُحسب، وما قبلها لا", T([I()], [P(9, 300), P(11, 400)]), { 1: 400 });
  same("أ٢. ولا يتجاوز إجماليَّها، والزائدُ إلى التي بعدها", T([I(), I({ id: 2 })], [P(11, 1500)]), { 1: 1000, 2: 500 });
  same("أ٣. **الدفعةُ لا تُعدّ على فاتورتين**", T([I(), I({ id: 2 })], [P(11, 600)]), { 1: 600, 2: 0 });
  same("أ٤. شراءُ جلساتٍ لا يسدّد فاتورةَ طرف، ويسدّد فاتورةَ إجمالي الكلفة", [T([I()], [P(11, 400, { caseType: "physiotherapy" })]), T([I({ followAll: true })], [P(11, 400, { caseType: "physiotherapy" })])], [{ 1: 0 }, { 1: 400 }]);
  same("أ٥. بلا قسمٍ على الدفعة ⟵ وسمُها يقول", [T([I()], [P(11, 400, { caseType: null, tag: "روبوت" })]), T([I()], [P(11, 400, { caseType: null, tag: "أطراف صناعية" })])], [{ 1: 0 }, { 1: 400 }]);
  same("أ٦. القبضُ المربوط بفاتورة في أساسها لا في التتبّع", T([I({ paidAmount: 300 })], [P(11, 300, { invoiceId: 1 })]), { 1: 0 });
  same("أ٧. الاسترجاعُ يُنقص أحدثَ دفعة", T([I()], [P(11, 400), P(12, 300), P(13, -500)]), { 1: 200 });
  same("أ٨. **السقف**: رصيدٌ طُبّق على فاتورةٍ لاحقة لا يعود إلى الأولى", T([I({ total: 2000, paidAmount: 600, filePaid: 600 }), I({ id: 2, paidAmount: 400, followAfterPaymentId: 12 })], [P(11, 600), P(12, 400)]), { 1: 600, 2: 0 });
  same("أ٩. فاتورةٌ بلا نقطة بداية لا تُمسّ، والملغاةُ ⟵ صفر", [T([I({ followAfterPaymentId: null })], [P(11, 400)]), T([I({ status: "cancelled", paidAmount: 400, filePaid: 400 })], [P(11, 400)])], [{}, { 1: 0 }]);
  same("أ١٠. قسمُ الفاتورة من بنودها", [invoiceDepartment(["prosthetic", "طرف صناعي"]), invoiceDepartment(["prosthetic", "physiotherapy"]), invoiceDepartment(["other"]), invoiceDepartment([])], ["prosthetic", null, null, null]);
  same("أ١١. الحالة", [invoiceStatusFor(0, 5), invoiceStatusFor(2, 5), invoiceStatusFor(5, 5)], ["pending", "partial", "paid"]);
  const tagged = (id: number, amount: number, tag: string) => P(id, amount, { caseType: null, tag });
  same("أ١٢. **استرجاعُ قسمٍ بلا حالةٍ على الدفعة لا يأكل دفعةَ قسمٍ آخر — الوسمُ يقول**", T([I(), I({ id: 2, department: "physiotherapy" })], [tagged(11, 100, "أطراف صناعية"), tagged(12, 100, "روبوت"), tagged(13, -100, "أطراف صناعية")]), { 1: 0, 2: 100 });

  await cleanup();
  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...a: any[]) => (a.length === 1 && typeof a[0] === "function" && a[0].name === "session") ? app : realUse(...(a as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  //  الفروعُ تُزرع مع النقاط — وصندوقُ كلٍّ منها بعدها.
  await seedChartOfAccounts();
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));
  try {
    console.log("\n── ب. النقاطُ الحقيقية ──");
    await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active) VALUES ($1,'inv-follow','x','المسؤول','admin',NULL,'[]'::jsonb,true)`, [UID]);
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, branch_id, total_cost, age, medical_condition) VALUES ($1,'07700000001',$1,1,9500000,'30','amputee') RETURNING id`, [MARK]))[0].id);
    const cid = Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id, cost) VALUES ($1,'prosthetic',1,9500000) RETURNING id`, [pid]))[0].id);
    const pay = async (amount: number) => {
      const r = await http("POST", "/api/payments", { patientId: pid, branchId: 1, amount, caseId: cid, paymentTreatmentType: "أطراف صناعية" });
      if (r.status >= 300) throw new Error(JSON.stringify(r));
      return Number(r.body.id ?? r.body.payment?.id);
    };
    const mk = async (total: number, applyPriorCredit: boolean) => (await http("POST", "/api/invoices", {
      patientId: pid, branchId: 1, invoiceDate: "2026-12-22", subtotal: total, discount: 0, total, applyPriorCredit,
      items: [{ description: "طرف", serviceType: "prosthetic", quantity: 1, unitPrice: total, total }],
    })).body;
    const see = async (id: number) => { const b = (await http("GET", `/api/invoices/${id}`)).body; return [b.paidAmount, b.status]; };
    const count = async () => Number((await q(`SELECT COUNT(*) n FROM payments WHERE patient_id=$1`, [pid]))[0].n);
    //  رصيدُ الذمم لهذا المريض، وإيرادُه — من القيود القائمة كلِّها.
    const books = async () => {
      const r = (await q(`SELECT COALESCE(SUM(l.debit-l.credit) FILTER (WHERE a.account_code='1130'),0)::int ar, COALESCE(SUM(l.credit-l.debit) FILTER (WHERE a.account_code LIKE '4%'),0)::int rev
        FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN chart_of_accounts a ON a.id=l.account_id WHERE l.patient_id=$1`, [pid]))[0];
      return [r.ar, r.rev];
    };

    await pay(5_000_000);
    const inv = await mk(9_500_000, true);
    same("ب١. فاتورةٌ بإجمالي الكلفة تأخذ ما دُفع قبلها", [await see(inv.id), await books()], [[5_000_000, "partial"], [4_500_000, 9_500_000]]);
    const p2 = await pay(1_500_000);
    same("ب٢. **دفعةٌ من الملفّ ⟵ المدفوعُ يزيد والذممُ تنزل، والإيرادُ مرّةً واحدة، ولا صفَّ دفعةٍ ثانٍ**", [await see(inv.id), await books(), await count()], [[6_500_000, "partial"], [3_000_000, 9_500_000], 2]);
    await reconcileInvoicesOfPatient(pid); await reconcileAllInvoices();
    same("ب٣. والتكرارُ لا يغيّر شيئاً", [await see(inv.id), await books()], [[6_500_000, "partial"], [3_000_000, 9_500_000]]);
    await Promise.all([1, 2, 3, 4].map(() => reconcileInvoicesOfPatient(pid)));
    const p3 = await pay(3_000_000);
    await Promise.all([1, 2, 3, 4].map(() => reconcileInvoicesOfPatient(pid)));
    same("ب٤. والمتزامنُ يكتب مرّةً واحدة، واكتملت", [await see(inv.id), await books()], [[9_500_000, "paid"], [0, 9_500_000]]);
    same("ب٥. و`financial-summary` بلا رصيدٍ خارج الفواتير", (await http("GET", `/api/patients/${pid}/financial-summary`)).body.availableCredit, 0);
    await db.transaction((tx) => recordRefundPaymentTx(tx as any, { patientId: pid, branchId: 1, amount: 500_000, caseId: cid, paymentTreatmentType: "أطراف صناعية", notes: "استرجاع", actorUserId: UID }));
    same("ب٦. الاسترجاعُ يُنقص المدفوع", (await see(inv.id)), [9_000_000, "partial"]);
    const del = await http("DELETE", `/api/payments/${p3}`, { reason: "خطأ" });
    same("ب٧. **وحذفُ الدفعة من الملفّ يُنقصه**", [del.status < 300, await see(inv.id)], [true, [6_000_000, "partial"]]);
    same("ب٨. والذممُ = المتبقّي على الفاتورة", (await books())[0], 3_500_000);
    same("ب٩. وسطرُ تدقيقٍ باسم «النظام»", Number((await q(`SELECT COUNT(*) n FROM audit_log WHERE entity_type='invoice' AND entity_id=$1 AND user_name='النظام'`, [inv.id]))[0].n) >= 3, true);

    const dropped = await q(`SELECT id FROM journal_entries WHERE source_type='invoice_follow' AND source_id=$1`, [inv.id]);
    await q(`DELETE FROM journal_lines WHERE entry_id = ANY($1)`, [dropped.map((r: any) => r.id)]);
    await q(`DELETE FROM journal_entries WHERE id = ANY($1)`, [dropped.map((r: any) => r.id)]);
    const lost = (await books())[0];
    await reconcileAllInvoices({ journals: true });
    same("ب٩ب. **وقيدٌ سقط والمبلغُ مطابق ⟵ يُعاد في مطابقة الإقلاع والليل**", [lost, (await books())[0], await see(inv.id)], [4_500_000, 3_500_000, [6_000_000, "partial"]]);

    const svc = await mk(200_000, false);
    same("ب١٠. فاتورةُ خدمةٍ محدّدة لا تأخذ ما سبقها", await see(svc.id), [0, "pending"]);
    await pay(3_600_000);
    same("ب١١. والدفعةُ على الأقدم أوّلاً، وما زاد على التالية", [await see(inv.id), await see(svc.id)], [[9_500_000, "paid"], [100_000, "partial"]]);
    await http("PATCH", `/api/invoices/${svc.id}`, { notes: "ملاحظة", filePaid: 999, followAfterPaymentId: 0, paidAmount: 7 });
    same("ب١٢. وتعديلُ الفاتورة لا يكتب المدفوع", await see(svc.id), [100_000, "partial"]);
    const gone = await http("DELETE", `/api/invoices/${svc.id}`);
    same("ب١٣. **وفاتورةٌ لا مالَ عليها إلا من الملفّ تُحذف، وقيدُها يُعكس، والدفعةُ باقية**", [gone.status, (await books())[0], await count()], [200, 0, 4]);
    //  واقعةُ ٢٠٢٦-١٢-٢٢: فاتورةٌ سدّدها رصيدُ الملفّ كلُّه، والمتبقّي صفر، رُدّ حذفُها.
    const full = await mk(100_000, true);
    const withFull = await books();
    const wipedFull = await http("DELETE", `/api/invoices/${full.id}`);
    same("ب١٤. **وفاتورةٌ سدّدها رصيدُ الملفّ تُحذف، وقيودُها كلُّها تُعكس، والدفعاتُ باقية**",
      [full.paidAmount, full.status, wipedFull.status, await books(), await count()], [100_000, "paid", 200, withFull, 4]);
    const own = await mk(100_000, true);
    same("ب١٤ب. والرصيدُ عاد متاحاً فأخذته فاتورةٌ بعدها", await see(own.id), [100_000, "paid"]);
    await q(`UPDATE invoices SET total=150000, paid_amount=130000 WHERE id=$1`, [own.id]);
    same("ب١٤ج. **ومبلغٌ فوق رصيد الملفّ يمنع كما كان**", (await http("DELETE", `/api/invoices/${own.id}`)).status, 409);
    await q(`UPDATE invoices SET total=100000, paid_amount=100000 WHERE id=$1`, [own.id]);
    await http("PATCH", `/api/invoices/${own.id}`, { status: "cancelled" });
    //  دفعةٌ ثمّ فاتورةٌ ثانية في الحال، قبل المطابقة الخلفية.
    const [older, before] = [await mk(1_000_000, false), await q(`SELECT paid_amount n FROM invoices WHERE patient_id=$1`, [pid])];
    await q(`UPDATE patients SET total_cost=total_cost+9000000 WHERE id=$1`, [pid]);
    await q(`UPDATE patient_cases SET cost=cost+9000000 WHERE id=$1`, [cid]);
    const hurried = await pay(1_000_000);
    const newer = await mk(1_000_000, true);
    same("ب١٦. **دفعةٌ ثمّ فاتورةٌ برصيدٍ سابق في الحال ⟵ المالُ للأقدم**", [before.length > 0, await see(older.id), await see(newer.id)], [true, [1_000_000, "paid"], [0, "pending"]]);
    const byAccount = async (id: number) => (await q(`SELECT a.account_code c, SUM(l.debit-l.credit)::int n FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
      JOIN chart_of_accounts a ON a.id=l.account_id WHERE e.source_type='invoice_follow' AND e.source_id=$1 AND e.status='posted' GROUP BY 1 HAVING SUM(l.debit-l.credit)<>0 ORDER BY 1`, [id])).map((r: any) => r.n);
    const mix = (a: number, b: number) => ({ notes: "بنود", items: [["prosthetic", a], ["physiotherapy", b]].map(([serviceType, t]) => ({ description: "بند", serviceType, quantity: 1, unitPrice: t, total: t })) });
    await http("PATCH", `/api/invoices/${older.id}`, mix(500_000, 500_000));
    const half = await byAccount(older.id);
    await http("PATCH", `/api/invoices/${older.id}`, mix(100_000, 900_000));
    same("ب١٧. **وتبدّلُ البنود والمبلغُ كما هو ⟵ حصصُ الإيراد تتبعها**", [half, (await byAccount(older.id)).sort((a: number, b: number) => a - b)], [[-1_000_000, 500_000, 500_000], [-1_000_000, 100_000, 900_000]]);
    const wiped = await http("DELETE", `/api/invoices/${older.id}`);
    same("ب١٨. وحذفُها يصفّر كلَّ حساب", [wiped.status, await byAccount(older.id), hurried > 0], [200, [], true]);
    const trash = await http("DELETE", `/api/patients/${pid}`, { reason: "اختبار" });
    await q(`UPDATE payments SET amount=amount-1000000 WHERE id=$1`, [p2]);
    await reconcileAllInvoices();
    same("ب١٥. ومريضُ السلّة لا يُمسّ", [trash.status, Number((await q(`SELECT paid_amount n FROM invoices WHERE id=$1`, [inv.id]))[0].n)], [200, 9_500_000]);
  } finally {
    await cleanup();
    same("ج١. والحذفُ النهائيّ للمريض يمرّ بفواتيره", (await q(`SELECT id FROM patients WHERE referral_source=$1`, [MARK])).length, 0);
    srv.close();
    await pool.end();
  }
  if (failures) { console.log(`\n❌ ${failures} فشل`); process.exit(1); }
  console.log("\n✅ كل فحوص تتبّع الفاتورة نجحت");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
