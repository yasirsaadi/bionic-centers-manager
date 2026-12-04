// `npm run test:patient-name-labels` — **اسمُ المريض بجانب رمزه** حيث يُذكر للدلالة عليه (طلبُ المالك ٢٠٢٦-١٢-٠٤):
// الفاتورةُ المتأخّرة في قائمة الشذوذ، وختمُ الدمج في ملاحظات الملفّ. على Postgres محلّي.
const DBURL = process.env.DATABASE_URL || "";
if (!/localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
import { pool } from "./db";
import { storage } from "./storage";
import { detectAnomalies } from "./anomalies/detector";

let failures = 0;
function same(msg: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n     got:  ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
}
const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as Record<string, any>[];
const MARK = "اختبار-اسم-المريض";
const B = 9981;

async function main() {
  await cleanup();
  try {
    await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع اسم المريض')`, [B]);
    const mk = async (name: string, phone: string, notes: string | null = null) => Number((await q(`INSERT INTO patients (name, phone, referral_source, referral_sub_source, age, height, weight,
        medical_condition, branch_id, is_physiotherapy, total_cost, patient_classification, governorate, address, injury_cause, injury_date, presenting_complaint, general_notes)
      VALUES ($1, $2, 'من شخص آخر', $3, '46', '172', '88', 'physiotherapy', $4, true, 0, 'new', 'بغداد', 'الكرادة', 'الجلوس', '2026-05-01', 'ألم الظهر', $5) RETURNING id`,
      [name, phone, MARK, B, notes]))[0].id);
    const p1 = await mk("سعاد كاظم جواد", "07701110001");
    const code1 = (await q(`SELECT patient_code FROM patients WHERE id = $1`, [p1]))[0].patient_code;

    console.log("── أ. الفاتورةُ المتأخّرة ──");
    await q(`INSERT INTO invoices (invoice_number, patient_id, branch_id, invoice_date, subtotal, total, paid_amount, status)
      VALUES ('INV-NAME-1', $1, $2, (now() - interval '45 days')::date, 100000, 100000, 0, 'pending')`, [p1, B]);
    const a = (await detectAnomalies(B)).find((x) => x.type === "invoice_overdue" && (x.source.name ?? "").startsWith("INV-NAME-1"));
    same("أ.١ **اسمُ المريض ورمزُه بجانب رقم الفاتورة** في القائمة — والوصفُ الذي يقرؤه المساعدُ بلا اسم",
      [a?.source.name ?? null, /سعاد/.test(a?.description ?? "")], [`INV-NAME-1 — سعاد كاظم جواد${code1 ? ` (${code1})` : ""}`, false]);

    console.log("\n── ب. ختمُ الدمج في ملاحظات الملفّ ──");
    const src = await mk("سعاد كاظم", "07701110002", "ملاحظةُ المصدر");
    const tgt = await mk("سعاد كاظم جواد علي", "07701110003", "ملاحظةُ الهدف");
    const srcCode = (await q(`SELECT patient_code FROM patients WHERE id = $1`, [src]))[0].patient_code;
    await storage.mergePatients(src, tgt);
    const notes = String((await q(`SELECT general_notes FROM patients WHERE id = $1`, [tgt]))[0].general_notes ?? "");
    same("ب.١ **الملفُّ المدموج باسمه ورمزه** لا برقم صفّه", [notes.includes(`«سعاد كاظم${srcCode ? ` (${srcCode})` : ""}»`), notes.includes(`#${src}`)], [true, false]);
  } finally {
    await cleanup();
    await pool.end();
  }
  console.log(failures ? `\n❌ ${failures} تأكيداً سقط` : "\n✅ كلُّ التأكيدات نجحت");
  process.exit(failures ? 1 : 0);
}
async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_sub_source = $1`, [MARK])).map((r) => Number(r.id));
  await q(`DELETE FROM invoices WHERE invoice_number = 'INV-NAME-1'`);
  for (const id of pts) { try { await storage.deletePatient(id); } catch (e) { console.error("cleanup", id, (e as Error).message); } }
  await q(`DELETE FROM audit_log WHERE branch_id = $1`, [B]);
  await q(`DELETE FROM branches WHERE id = $1`, [B]);
}
main().catch(async (e) => { console.error(e); try { await pool.end(); } catch { /* */ } process.exit(1); });
