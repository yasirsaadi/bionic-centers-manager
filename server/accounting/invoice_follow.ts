// **الفاتورةُ تتبع ملفَّ المريض — الكاتبُ الواحد** (§4.ke التكملة). القاعدةُ في `shared/invoice_follow.ts`.
//
// `reconcileInvoicesOfPatient` يقفل فواتيرَ المريض، ويعيد حساب `file_paid` من صفوف `payments`، ويكتب `paid_amount` والحالةَ وسطرَ تدقيقٍ وقيدَ
// الفرق **في معاملةٍ واحدة**. لا صفَّ دفعةٍ جديداً: الدفعةُ قُيّدت يوم قُبضت (مدين الصندوق / دائن الإيراد) والفاتورةُ أصدرت إيرادَها، فالقيدُ مدين
// الإيراد / دائن الذمم بمقدار الفرق — ومعكوسُه حين تُحذف الدفعةُ أو تُسترجَع.
//
// ومتى: بعد كلّ كتابةٍ ناجحة مجمَّعةً، وعند فتح الفاتورة وإنشائها، وعند الإقلاع وكلَّ ليلة — كنسبة المستشفى (§4.fz).
import cron from "node-cron";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { notifyChange, onSuccessfulWrite } from "../live/updates";
import { followTargets, invoiceDepartment, invoiceStatusFor, type FollowInvoice, type FollowPayment } from "@shared/invoice_follow";
import { logAudit } from "./ledger";
import { syncInvoiceFollowJournalTx } from "./auto_journal";

type Row = FollowInvoice & { patientId: number; branchId: number };

async function load(h: any, patientId: number | null, lock: boolean) {
  const inv = await h.execute(sql`
    SELECT i.id, i.patient_id, i.branch_id, i.total, i.paid_amount, i.file_paid, i.status, i.follow_after_payment_id, i.follow_all
      FROM invoices i JOIN patients p ON p.id = i.patient_id
     WHERE p.deleted_at IS NULL ${patientId == null ? sql`` : sql`AND i.patient_id = ${patientId}`}
     ORDER BY i.id ${lock ? sql`FOR UPDATE OF i` : sql``}`);
  const scope = patientId == null
    ? sql`IN (SELECT patient_id FROM invoices)`
    : sql`= ${patientId}`;
  const items = await h.execute(sql`
    SELECT it.invoice_id, it.service_type FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE i.patient_id ${scope}`);
  const pays = await h.execute(sql`
    SELECT y.id, y.patient_id, y.amount, y.invoice_id, y.payment_treatment_type, c.case_type
      FROM payments y LEFT JOIN patient_cases c ON c.id = y.case_id WHERE y.patient_id ${scope} ORDER BY y.id`);
  const types = new Map<number, (string | null)[]>();
  for (const r of items.rows as any[]) types.set(Number(r.invoice_id), [...(types.get(Number(r.invoice_id)) ?? []), r.service_type]);
  const byPatient = new Map<number, { invoices: Row[]; payments: FollowPayment[] }>();
  for (const r of inv.rows as any[]) {
    const pid = Number(r.patient_id);
    if (!byPatient.has(pid)) byPatient.set(pid, { invoices: [], payments: [] });
    byPatient.get(pid)!.invoices.push({
      id: Number(r.id), patientId: pid, branchId: Number(r.branch_id), total: Number(r.total), paidAmount: Number(r.paid_amount ?? 0),
      filePaid: Number(r.file_paid ?? 0), status: r.status ?? null, followAll: r.follow_all === true,
      followAfterPaymentId: r.follow_after_payment_id == null ? null : Number(r.follow_after_payment_id),
      department: invoiceDepartment(types.get(Number(r.id)) ?? []),
    });
  }
  for (const r of pays.rows as any[]) {
    byPatient.get(Number(r.patient_id))?.payments.push({
      id: Number(r.id), amount: Number(r.amount ?? 0), invoiceId: r.invoice_id == null ? null : Number(r.invoice_id),
      caseType: r.case_type ?? null, tag: r.payment_treatment_type ?? null,
    });
  }
  return byPatient;
}

/** المطابقةُ وإنشاءُ الفاتورة برصيدٍ سابق لا يتزاحمان على مال المريض نفسِه — يُؤخذ أوّلَ المعاملة، قبل قفل الفواتير. */
export async function lockInvoiceFollowTx(tx: any, patientId: number): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('invoice_follow'), ${patientId}::int)`);
}

/** يطابق فواتيرَ مريضٍ واحد، ويعيد عددَ ما تغيّر. */
export async function reconcileInvoicesOfPatient(patientId: number): Promise<number> {
  return await db.transaction(async (tx) => {
    await lockInvoiceFollowTx(tx, patientId);
    return await reconcileInvoicesTx(tx, patientId);
  });
}

/** داخل معاملةٍ تحمل قفلَ المريض. `upTo`: آخرُ دفعةٍ تُحسب (لإنشاء فاتورةٍ بعدها). */
export async function reconcileInvoicesTx(tx: any, patientId: number, upTo = Infinity): Promise<number> {
  const one = (await load(tx, patientId, true)).get(patientId);
  if (!one) return 0;
  const targets = followTargets(one.invoices, one.payments.filter((p) => p.id <= upTo));
  let changed = 0;
  for (const i of one.invoices) {
    const next = targets.get(i.id);
    if (next == null) continue;
    if (next !== i.filePaid) {
      const paid = i.paidAmount - i.filePaid + next;
      const status = i.status === "cancelled" ? i.status : invoiceStatusFor(paid, i.total);
      await tx.execute(sql`UPDATE invoices SET paid_amount = ${paid}, file_paid = ${next}, status = ${status} WHERE id = ${i.id}`);
      await logAudit({
        entityType: "invoice", entityId: i.id, action: "update", userId: null, userName: "النظام", branchId: i.branchId,
        oldValues: { paidAmount: i.paidAmount, status: i.status }, newValues: { paidAmount: paid, status },
        notes: "المدفوع يتبع دفعات ملفّ المريض", tx,
      });
      changed++;
    }
    //  القيدُ وحدَه تحت نقطة حفظ: حسابٌ ناقص أو فترةٌ مغلقة لا يُسقط ما على الفاتورة، والمطابقةُ التالية تعيد المحاولة.
    try {
      await tx.transaction((sp: any) => syncInvoiceFollowJournalTx(sp, i.id));
    } catch (e) {
      console.error(`[invoice-follow] journal for invoice ${i.id} skipped:`, e);
    }
  }
  return changed;
}

/** مرضى لفواتيرهم أثرُ تتبّع — مبلغٌ أو قيد: تُفحص قيودُهم حساباً حساباً، والمطابقُ لا يُكتب له شيء. */
async function patientsWithFollow(): Promise<Set<number>> {
  const r = await db.execute(sql`
    SELECT DISTINCT i.patient_id FROM invoices i
     WHERE i.patient_id IS NOT NULL AND (COALESCE(i.file_paid, 0) <> 0
       OR EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'invoice_follow' AND je.source_id = i.id))`);
  return new Set((r.rows as any[]).map((x) => Number(x.patient_id)));
}

/** المرضى الذين تخالف فواتيرُهم ملفّاتِهم — قراءةٌ بلا قفل، ثمّ يُطابَق كلٌّ منهم وحده. */
export async function reconcileAllInvoices(opts: { journals?: boolean } = {}): Promise<number> {
  let changed = 0;
  //  عند الإقلاع وكلَّ ليلة: وما سقط قيدُه (حسابٌ ناقص أو فترةٌ مغلقة) يُعاد ولو طابق المبلغ. ولا بعد كلّ كتابة — فسببٌ باقٍ يُعاد معها بلا فائدة.
  const recheck = opts.journals ? await patientsWithFollow() : new Set<number>();
  for (const [pid, one] of Array.from(await load(db, null, false))) {
    const targets = followTargets(one.invoices, one.payments);
    if (!recheck.has(pid) && !one.invoices.some((i) => targets.has(i.id) && targets.get(i.id) !== i.filePaid)) continue;
    changed += await reconcileInvoicesOfPatient(pid);
  }
  return changed;
}

/** لفتح الفاتورة: خطأٌ هنا لا يمنع عرضَها. */
export async function followPatientFileSafely(patientId: number | null | undefined): Promise<void> {
  if (!patientId) return;
  try { await reconcileInvoicesOfPatient(patientId); } catch (e) { console.error("[invoice-follow] patient", patientId, e); }
}

const DEBOUNCE_MS = 2_000;
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;

async function run(why: string, journals = false) {
  try {
    const n = await reconcileAllInvoices({ journals });
    if (n > 0) {
      console.log(`[invoice-follow] ${why}: ${n} invoice(s) updated`);
      notifyChange(null, { topics: ["money", "reports"] });
    }
  } catch (e) {
    console.error("[invoice-follow] run failed:", e);
  }
}

export function startInvoiceFollow() {
  if (started) return;
  started = true;
  onSuccessfulWrite(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void run("after write"); }, DEBOUNCE_MS);
  });
  //  00:10 بغداد = 21:10 UTC.
  cron.schedule("10 21 * * *", () => { void run("nightly", true); }, { timezone: "UTC" });
  setTimeout(() => { void run("startup", true); }, 25_000);
}
