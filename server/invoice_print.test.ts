// §4.ke — ورقةُ فاتورة المريض المطبوعة (طلبُ المالك ٢٠٢٦-١٢-٢٢). قاعدة محلّية: `npm run test:invoice-print`.
//
// (أ) الخالص: ما يُكتب من الجهاز (المسجَّلُ وحده)، وأيُّ جهازٍ يُقترح — ولا تخمينَ حين يتعدّد.
// (ب) `GET /api/invoices/:id` الحقيقية: الفرعُ والرمزُ والجهازُ بلا سعره، ومَن لا يرى المرضى لا يراه، والمبالغُ لا تتغيّر.
// (ج) الواجهة: الزرُّ يفتح الصفحة، والترويسةُ والمجاميع، ونصُّ «دفعة جديدة» في إنشاء الفاتورة.
import express from "express";
import { readFileSync } from "fs";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { INVOICE_PAGE_HEIGHT_MM, invoicePrintFit, invoiceDeviceOf, invoiceDevicesFor } from "@shared/invoice_print";

const DBURL = process.env.DATABASE_URL || "";
if (!/localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6927;
const MARK = "اختبار-ورقة-الفاتورة";
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
//  الصلاحياتُ تُقرأ حيّاً من صفّ الحساب — فلكلّ حالةٍ حسابُها.
const USERS = { full: [9971, 1, true, true], noPatients: [9972, 1, true, false], otherBranch: [9973, 2, true, true], noAccounting: [9974, 1, false, true] } as const;
const sess = (k: keyof typeof USERS) => ({ userId: USERS[k][0], role: "reception", isAdmin: false, branchId: USERS[k][1], accessibleBranches: [USERS[k][1]], displayName: "موظف", permissions: {} });
async function http(path: string, s: any) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: { "x-test-session": Buffer.from(JSON.stringify(s), "utf8").toString("base64") } });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  const entries = (await q(`SELECT DISTINCT entry_id FROM journal_lines WHERE patient_id IN (${ids})`)).map((r) => r.entry_id);
  await q(`DELETE FROM journal_lines WHERE entry_id = ANY($1::int[])`, [entries]);
  await q(`DELETE FROM journal_entries WHERE id = ANY($1::int[])`, [entries]);
  await q(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM invoices WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_device_episodes WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source='${MARK}'`);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [Object.values(USERS).map((u) => u[0])]);
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [Object.values(USERS).map((u) => u[0])]);
}
const SPECS = { kneeJointType: "هيدروليك", kneeModel: "3R80", footType: "كاربون رباعية المحاور", socketType: "كاربون درجة أولى", siliconType: "لا ينطبق" };
const sheet = (o: any): any => ({
  episodeId: 1, serviceType: "prosthetic", requestedItem: "full_device", extraComponents: [], amputationSite: null, supportType: null, injurySide: null,
  specs: {}, decision: { kind: "bought", at: null, reason: null }, adminVoided: false, money: { total: 100, originalPrice: null }, ...o,
});

async function main() {
  console.log("── أ. الخالص ──");
  const d = invoiceDeviceOf(sheet({ specs: { ...SPECS, amputationSite: "طرف سفلي - يمين - فوق الركبة" }, amputationSite: "طرف سفلي - يمين - فوق الركبة" }));
  same("أ١. **المسجَّلُ وحده**: الركبةُ بموديلها والقدمُ والسوكيت، و«لا ينطبق» والفارغُ لا يُكتبان",
    [d.rows.some((r) => r.value.includes("هيدروليك") && r.value.includes("3R80")), d.rows.some((r) => r.value === "كاربون درجة أولى"),
      d.rows.some((r) => /لا ينطبق|—$/.test(r.value) || !r.value)], [true, true, false]);
  same("أ٢. جهازٌ بلا مواصفات ⟵ عنوانُه بلا أسطرٍ مخترَعة", invoiceDeviceOf(sheet({})).rows, []);
  same("أ٣. والمسندُ بنوعه وجهته مرّةً واحدة", invoiceDeviceOf(sheet({ serviceType: "medical_support", supportType: "مسند ركبة", injurySide: "يسار", specs: { supportType: "مسند ركبة" } })).rows,
    [{ label: "نوع المسند", value: "مسند ركبة" }, { label: "الجهة", value: "يسار" }]);
  const pros = [{ serviceType: "prosthetic", unitPrice: 200, total: 200 }];
  const pick = (items: any[], sheets: any[]) => { const r = invoiceDevicesFor(items, sheets); return [r.devices.map((x) => x.episodeId), r.suggested]; };
  same("أ٤. جهازٌ وحيد من النوع ⟵ مقترح ولو اختلف السعر", pick(pros, [sheet({})]), [[1], [1]]);
  same("أ٥. جهازان ⟵ الذي سعرُه سعرُ البند وحده", pick(pros, [sheet({}), sheet({ episodeId: 2, money: { total: 200, originalPrice: null } })]), [[1, 2], [2]]);
  same("أ٦. **جهازان ولا سعرَ يميّزهما ⟵ لا تخمين**، والموظّفُ يختار", [pick(pros, [sheet({}), sheet({ episodeId: 2 })]),
    pick(pros, [1, 2].map((episodeId) => sheet({ episodeId, money: { total: 200 } })))], [[[1, 2], []], [[1, 2], []]]);
  same("أ٧. فاتورةُ علاجٍ طبيعيّ أو استشارة ⟵ لا جهاز", pick([{ serviceType: "physiotherapy" }], [sheet({})]), [[], []]);
  same("أ٨. غيرُ المشترى والمُبطَلُ لا يُعرضان", pick(pros, [sheet({ decision: { kind: "pending" } }), sheet({ episodeId: 2, adminVoided: true })]), [[], []]);
  same("أ٩. بندٌ بلا نوع ⟵ الأجهزةُ للاختيار بلا اقتراح", pick([{ serviceType: null }], [sheet({})]), [[1], []]);

  await cleanup();
  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...a: any[]) =>
    (a.length === 1 && typeof a[0] === "function" && a[0].name === "session") ? app : realUse(...(a as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));
  try {
    console.log("\n── ب. النقطةُ الحقيقية ──");
    for (const [id, branch, acc, pat] of Object.values(USERS))
      await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_manage_accounting, can_view_patients)
        VALUES ($1,$2,'x','موظف','reception',$3,$4::jsonb,true,$5,$6)`, [id, `inv-print-${id}`, branch, JSON.stringify([branch]), acc, pat]);
    const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, branch_id, total_cost, age, medical_condition, amputation_site)
      VALUES ($1,'07700000000',$1,1,9500000,'30','amputee','طرف سفلي - يمين - فوق الركبة') RETURNING id`, [MARK]))[0].id);
    const code = (await q(`SELECT patient_code FROM patients WHERE id=$1`, [pid]))[0].patient_code;
    const cid = Number((await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id) VALUES ($1,'prosthetic',1) RETURNING id`, [pid]))[0].id);
    const ep = Number((await q(`INSERT INTO patient_device_episodes (patient_id, case_id, branch_id, sequence_number, status, agreed_cost, device_specs)
      VALUES ($1,$2,1,1,'in_manufacturing',9500000,$3) RETURNING id`, [pid, cid, JSON.stringify(SPECS)]))[0].id);
    const inv = Number((await q(`INSERT INTO invoices (invoice_number, patient_id, branch_id, invoice_date, subtotal, total, paid_amount, status)
      VALUES ('INV-PRINT-1',$1,1,'2026-12-22',9500000,9500000,2000000,'partial') RETURNING id`, [pid]))[0].id);
    await q(`INSERT INTO invoice_items (invoice_id, description, service_type, quantity, unit_price, total) VALUES ($1,'أطراف صناعية','prosthetic',1,9500000,9500000)`, [inv]);
    const before = JSON.stringify(await q(`SELECT * FROM invoices WHERE id=$1`, [inv]));
    const bname = (await q(`SELECT name FROM branches WHERE id=1`))[0].name;

    const r = await http(`/api/invoices/${inv}`, sess("full"));
    same("ب١. الفرعُ ورمزُ الملفّ والجهازُ المقترح", [r.status, r.body.branchName, r.body.patient.patientCode, r.body.devices.map((x: any) => x.episodeId), r.body.suggestedDeviceIds],
      [200, bname, code, [ep], [ep]]);
    same("ب٢. والجهازُ بمواصفاته، بلا سعرٍ ولا تشخيصٍ في الجواب", [Object.keys(r.body.devices[0]).sort(), JSON.stringify(r.body.devices).includes("3R80"), JSON.stringify(r.body.devices).includes("9500000")],
      [["boughtAt", "episodeId", "rows", "serviceType", "title"], true, false]);
    const blind = await http(`/api/invoices/${inv}`, sess("noPatients"));
    same("ب٣. **بلا «عرض المرضى» ⟵ لا مريضَ ولا جهاز**، والفاتورةُ والفرعُ كما هما", [blind.status, blind.body.patient, blind.body.devices, blind.body.suggestedDeviceIds, blind.body.branchName], [200, null, [], [], bname]);
    same("ب٤. فرعٌ آخر ٤٠٣، وبلا محاسبة ٤٠٣", [(await http(`/api/invoices/${inv}`, sess("otherBranch"))).status,
      (await http(`/api/invoices/${inv}`, sess("noAccounting"))).status], [403, 403]);
    //  إنشاءٌ بلا دفعة، ثمّ دفعةٌ من ملفّ المريض: عددُ الدفعات لا يزيد بالإنشاء.
    const made = await fetch(`http://127.0.0.1:${PORT}/api/invoices`, { method: "POST",
      headers: { "content-type": "application/json", "x-test-session": Buffer.from(JSON.stringify(sess("full")), "utf8").toString("base64") },
      body: JSON.stringify({ patientId: pid, branchId: 1, invoiceDate: "2026-12-22", subtotal: 1000, discount: 0, total: 1000, applyPriorCredit: false,
        items: [{ description: "خدمة", serviceType: "prosthetic", quantity: 1, unitPrice: 1000, total: 1000 }] }) });
    const mk = await made.json() as any;
    same("ب٥. **إنشاءُ الفاتورة كما ترسله النافذة لا يكتب دفعةً**", [made.status, mk.paidAmount, Number((await q(`SELECT COUNT(*) n FROM payments WHERE patient_id=$1`, [pid]))[0].n)], [200, 0, 0]);
    same("ب٦. **القراءةُ لا تغيّر الفاتورة**", JSON.stringify(await q(`SELECT * FROM invoices WHERE id=$1`, [inv])) === before, true);
  } finally {
    await cleanup();
    srv.close();
    await pool.end();
  }

  console.log("\n── ج. الواجهة ──");
  const acc = readFileSync("client/src/pages/Accounting.tsx", "utf8");
  const page = readFileSync("client/src/pages/InvoicePrint.tsx", "utf8");
  same("ج١. زرُّ الطباعة يفتح الصفحة، والرسمُ القديم أُزيل", [acc.includes("openPrintPage(`/invoice/print?id=${invoice.id}`)"), acc.includes("printInvoicePdf")], [true, false]);
  same("ج٢. الترويسةُ بقاعدة أوراق المركز، والطباعةُ بالزرّ الواحد", [/intakeHeader\(/.test(page), /branchContactFor\(/.test(page), /usePrintAction\(\{/.test(page)], [true, true, true]);
  same("ج٣. «الإجمالي» و«المدفوع» و«المتبقي» من الفاتورة نفسِها", [/<Money n=\{inv\.total\}/.test(page), /<Money n=\{inv\.paidAmount \?\? 0\}/.test(page), /<Money n=\{inv\.total - \(inv\.paidAmount \?\? 0\)\}/.test(page)], [true, true, true]);
same("ج٤. **إنشاءُ الفاتورة لا يقبض مالاً**: لا خانةَ دفعٍ ولا `paidNow`، و«ما دفعه المريض» للقراءة", [/invoice-paid-now|paidNow/.test(acc), acc.includes("<InvoicePatientPaidLine patientId={invoicePatientId}")], [false, true]);
  same("ج٥. ومالٌ في الملفّ لم يُحسب على فاتورة ⟵ تنبيهٌ للموظّف لا يُطبع", page.indexOf('data-testid="invoice-uncounted-paid"') > page.indexOf('className="no-print') && page.indexOf('data-testid="invoice-uncounted-paid"') < page.indexOf('className="iv-pages"'), true);

  same("ج٦. وملفُّ الآيفون يُصنع من جديد حين تتغيّر الفاتورة، لا حين يتغيّر الجهازُ وحده", /const shownKey = JSON\.stringify\(\[shownIds, inv\]\)/.test(page), true);
  same("ج٧. الهاتفان أسفلَ الورقة لا في ترويستها، ولا خانةَ توقيع", [page.indexOf('data-testid="iv-phones"') > page.indexOf('className="iv-notes"'), page.includes("توقيع")], [true, false]);
  same("ج٨. **الورقةُ كاملةً على A4 وLetter** (279.4 مم): القصيرةُ كما هي، والطويلةُ تُصغَّر حتى تدخل، والصفحةُ بالارتفاع نفسِه",
    [INVOICE_PAGE_HEIGHT_MM < 279.4, invoicePrintFit(276, 210), Math.round(invoicePrintFit(317, 210) * 317) <= INVOICE_PAGE_HEIGHT_MM, invoicePrintFit(0, 210),
      page.includes("min-height:${INVOICE_PAGE_HEIGHT_MM}mm"), page.includes("String(invoicePrintFit(")], [true, 1, true, 1, true, true]);

  if (failures) { console.log(`\n❌ ${failures} فشل`); process.exit(1); }
  console.log("\n✅ كل فحوص ورقة الفاتورة نجحت");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
