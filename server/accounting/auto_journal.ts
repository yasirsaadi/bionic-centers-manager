import { db } from "../db";
import { chartOfAccounts, journalEntries, journalLines, payments } from "@shared/schema";
import type { Payment, Expense, Invoice, InvoiceItem, Purchase } from "@shared/schema";
import { eq, and, sql, asc } from "drizzle-orm";
import { createJournalEntry, logAudit, JOURNAL_NUMBER_LOCK_NAMESPACE, entryNumberMonthKey, formatEntryNumber } from "./ledger";
import type { JournalLineInput } from "./ledger";
import { allocateApprovedCost } from "@shared/pricing";

/**
 * Auto Journal
 *
 * Automatically creates double-entry journal entries when:
 * - A payment is recorded (Debit Cash, Credit Revenue)
 * - An expense is recorded (Debit Expense Account, Credit Cash)
 *
 * These run AFTER the primary record is inserted, and failures here do not
 * roll back the primary record (legacy path must remain intact).
 */

// خريطة فئات المصاريف → رموز حسابات المصروفات.
// المفاتيح مُطبَّعة: حروف صغيرة، بدون تشكيل، همزات موحَّدة.
const EXPENSE_CATEGORY_MAP: Record<string, string> = {
  //  بابا القاصتين (§4.dj) — مطابقةٌ تامّة قبل الجزئية («payroll_rent» فيها «rent» فكانت تذهب إلى الإيجارات).
  "payroll_rent": "5100",
  "رواتب وايجار": "5100",
  "materials_reserve": "5300",
  "اجور مواد": "5300",
  "رواتب": "5100",
  "راتب": "5100",
  "اجور": "5100",
  "اجر": "5100",
  "مرتبات": "5100",
  "مرتب": "5100",
  "salary": "5100",
  "salaries": "5100",
  "wages": "5100",
  "ايجارات": "5200",
  "ايجار": "5200",
  "كراء": "5200",
  "استئجار": "5200",
  "rent": "5200",
  "مستلزمات طبية": "5300",
  "مستلزمات": "5300",
  "ادوات طبية": "5300",
  "مواد طبية": "5300",
  "ادوية": "5300",
  "مستهلكات": "5300",
  "medical supplies": "5300",
  "supplies": "5300",
  "صيانة": "5400",
  "اصلاح": "5400",
  "تصليح": "5400",
  "maintenance": "5400",
  "repair": "5400",
  "كهرباء ومياه": "5500",
  "كهرباء": "5500",
  "ماء": "5500",
  "مياه": "5500",
  "فاتورة كهرباء": "5500",
  "فاتورة ماء": "5500",
  "utilities": "5500",
  "electricity": "5500",
  "water": "5500",
  "اتصالات": "5600",
  "انترنت": "5600",
  "هاتف": "5600",
  "تلفون": "5600",
  "موبايل": "5600",
  "internet": "5600",
  "phone": "5600",
  "تسويق": "5700",
  "اعلان": "5700",
  "اعلانات": "5700",
  "دعاية": "5700",
  "marketing": "5700",
  "advertising": "5700",
  "نقل": "5800",
  "مواصلات": "5800",
  "اجرة": "5800",
  "بنزين": "5800",
  "وقود": "5800",
  "transport": "5800",
  "fuel": "5800",
  "ضيافة": "5810",
  "طعام": "5810",
  "وجبات": "5810",
  "قهوة": "5810",
  "شاي": "5810",
  "meals": "5810",
  "hospitality": "5810",
  "قرطاسية": "5820",
  "ورق": "5820",
  "اقلام": "5820",
  "دفاتر": "5820",
  "stationery": "5820",
  "office supplies": "5820",
  "رسوم بنكية": "5900",
  "عمولة بنك": "5900",
  "bank fees": "5900",
  "اخرى": "5990",
  "متفرقات": "5990",
  "other": "5990",
  "misc": "5990",
};

// خريطة أنواع العلاج → رموز حسابات الإيرادات.
// المفاتيح مُطبَّعة: حروف صغيرة، بدون تشكيل، همزات موحَّدة.
const REVENUE_TYPE_MAP: Record<string, string> = {
  // علاج طبيعي → 4100
  "علاج طبيعي": "4100",
  "علاج فيزيائي": "4100",
  "فيزيائي": "4100",
  "تاهيل": "4100",
  "تاهيلي": "4100",
  "اعادة تاهيل": "4100",
  "علاج": "4100",
  "physiotherapy": "4100",
  "physical therapy": "4100",
  "physio": "4100",
  "pt": "4100",
  "rehab": "4100",
  // أطراف صناعية → 4200
  "طرف صناعي": "4200",
  "طرف اصطناعي": "4200",
  "اطراف صناعية": "4200",
  "اطراف اصطناعية": "4200",
  "طرف": "4200",
  "اطراف": "4200",
  "صناعي": "4200",
  "اصطناعي": "4200",
  "prosthetic": "4200",
  "prosthetics": "4200",
  "prosthesis": "4200",
  "prostheses": "4200",
  // مساند طبية → 4300
  "مسند": "4300",
  "مساند": "4300",
  "مسند طبي": "4300",
  "مساند طبية": "4300",
  "حزام طبي": "4300",
  "دعامة": "4300",
  "support": "4300",
  "supports": "4300",
  "medical support": "4300",
  "brace": "4300",
  // خدمات إضافية → 4400
  "خدمات اضافية": "4400",
  "خدمة اضافية": "4400",
  "اضافية": "4400",
  "اضافي": "4400",
  "additional": "4400",
  "extra": "4400",
};

/**
 * تطبيع النص العربي والإنجليزي لمقارنة مرنة:
 * - حروف صغيرة
 * - إزالة التشكيل
 * - توحيد الهمزات (أ/إ/آ → ا)
 * - توحيد التاء المربوطة (ة → ه) والألف المقصورة (ى → ي)
 * - تنظيف المسافات المتكرّرة
 */
function normalizeText(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .toLowerCase()
    .trim()
    .replace(/[ً-ٰٟ]/g, "") // تشكيل
    .replace(/[آأإ]/g, "ا") // آ/أ/إ → ا
    .replace(/ة/g, "ه") // ة → ه
    .replace(/ى/g, "ي") // ى → ي
    .replace(/\s+/g, " ");
}

function expenseCategoryToAccountCode(category: string): string {
  const key = normalizeText(category);
  if (!key) return "5990";
  if (EXPENSE_CATEGORY_MAP[key]) return EXPENSE_CATEGORY_MAP[key];
  // مطابقة جزئية: أطول المفاتيح أولاً لتجنّب مطابقات خاطئة
  const sorted = Object.entries(EXPENSE_CATEGORY_MAP).sort(
    ([a], [b]) => b.length - a.length
  );
  for (const [k, v] of sorted) {
    if (key.includes(k) || k.includes(key)) return v;
  }
  return "5990";
}

function revenueTypeToAccountCode(treatmentType: string | null | undefined): string {
  const key = normalizeText(treatmentType);
  if (!key) return "4900";
  if (REVENUE_TYPE_MAP[key]) return REVENUE_TYPE_MAP[key];
  // مطابقة جزئية: أطول المفاتيح أولاً لتجنّب مطابقات خاطئة
  const sorted = Object.entries(REVENUE_TYPE_MAP).sort(
    ([a], [b]) => b.length - a.length
  );
  for (const [k, v] of sorted) {
    if (key.includes(k) || k.includes(key)) return v;
  }
  return "4900";
}

async function getCashAccountForBranch(branchId: number): Promise<number | null> {
  const result = await db
    .select({ id: chartOfAccounts.id })
    .from(chartOfAccounts)
    .where(
      and(
        eq(chartOfAccounts.branchId, branchId),
        eq(chartOfAccounts.accountType, "asset"),
        sql`${chartOfAccounts.accountCode} LIKE '1111%'`
      )
    )
    .limit(1);
  return result.length > 0 ? result[0].id : null;
}

async function getAccountIdByCode(code: string): Promise<number | null> {
  const [acc] = await db.select({ id: chartOfAccounts.id }).from(chartOfAccounts).where(eq(chartOfAccounts.accountCode, code)).limit(1);
  return acc?.id ?? null;
}

//  **حسابُ إيراد الدفعة** — النصُّ المعروف أوّلاً كما كان، ثمّ **قسمُ الدفعة نفسِها**
//  (`case_id` ⟵ `patient_cases.case_type`)، ثمّ أعلامُ المريض لدفعةٍ بلا نصّ، ثمّ 4900.
//  والقسمُ قبل الأعلام لأن الدفعةَ مربوطةٌ به صراحةً: نوعٌ فرعيّ لا تعرفه الخريطة
//  («روبوت» في «خدمة جديدة») كان يسقط في 4900، ومريضٌ بقسمين كان يُحسم بأولوية الأعلام
//  لا بقسم دفعته (مراجعة Codex على #424).
const CASE_TYPE_REVENUE_CODE: Record<string, string> = {
  physiotherapy: "4100",
  prosthetic: "4200",
  medical_support: "4300",
};

async function resolvePaymentRevenueCode(
  exec: { execute: (q: any) => Promise<any> },
  payment: { id?: number | null; paymentTreatmentType?: string | null; patientId?: number | null; caseId?: number | null },
  includeTrashedPatient: boolean,
): Promise<string> {
  const text = payment.paymentTreatmentType ?? null;
  const fromText = revenueTypeToAccountCode(text);
  if (fromText !== "4900") return fromText;
  //  القسمُ من **صفّ الدفعة الآن** لا من الكائن الممرَّر: التصحيحُ يعيد إسنادَ القسم
  //  (`reattachPaymentCase`) بعد أن التقط نسختَه، فالكائنُ يحمل القسمَ القديم (مراجعة Codex الثانية).
  const r = payment.id
    ? await exec.execute(sql`
        SELECT pc.case_type FROM payments p JOIN patient_cases pc ON pc.id = p.case_id
         WHERE p.id = ${payment.id}`)
    : payment.caseId
      ? await exec.execute(sql`SELECT case_type FROM patient_cases WHERE id = ${payment.caseId}`)
      : null;
  const caseCode = CASE_TYPE_REVENUE_CODE[(r?.rows?.[0] as any)?.case_type];
  if (caseCode) return caseCode;
  if (!text && payment.patientId) {
    const r = await exec.execute(sql`
      SELECT is_amputee, is_physiotherapy, is_medical_support
      FROM patients WHERE id = ${payment.patientId}
        AND (${includeTrashedPatient} OR deleted_at IS NULL)
    `);
    const row = r.rows?.[0] as any;
    if (row?.is_amputee) return "4200";
    if (row?.is_physiotherapy) return "4100";
    if (row?.is_medical_support) return "4300";
  }
  return "4900";
}

function dateToISO(d: Date | string | null | undefined): string {
  if (!d) return new Date().toISOString().split("T")[0];
  if (typeof d === "string") return d.split("T")[0];
  return d.toISOString().split("T")[0];
}

/**
 * يُنشئ قيداً محاسبياً مقابل الدفعة.
 * Safe to fail — لن يؤثر على الدفعة الأصلية.
 */
export async function createJournalForPayment(
  payment: Payment,
  createdBy?: number | null
): Promise<void> {
  try {
    const amount = payment.amount ?? 0;
    if (amount <= 0) return;

    const cashAccountId = await getCashAccountForBranch(payment.branchId);
    if (!cashAccountId) {
      console.warn(`[auto-journal] no cash account for branch ${payment.branchId}, payment ${payment.id}`);
      return;
    }

    let revenueCode: string;
    try {
      revenueCode = await resolvePaymentRevenueCode(db, payment, false);
    } catch (err) {
      // non-fatal: fall back to the text alone, as before
      revenueCode = revenueTypeToAccountCode(payment.paymentTreatmentType ?? null);
    }
    const revenueAccountId = await getAccountIdByCode(revenueCode);
    if (!revenueAccountId) {
      console.warn(`[auto-journal] revenue account ${revenueCode} not found for payment ${payment.id}`);
      return;
    }

    await createJournalEntry({
      entryDate: dateToISO(payment.date),
      branchId: payment.branchId,
      description: `دفعة مريض - ${payment.paymentTreatmentType || "غير محدد"}`,
      reference: payment.notes || `payment#${payment.id}`,
      sourceType: "payment",
      sourceId: payment.id,
      createdBy: createdBy ?? null,
      lines: [
        {
          accountId: cashAccountId,
          debit: amount,
          description: "استلام دفعة نقدية من مريض",
          branchId: payment.branchId,
          patientId: payment.patientId,
        },
        {
          accountId: revenueAccountId,
          credit: amount,
          description: `إيراد ${payment.paymentTreatmentType || ""}`,
          branchId: payment.branchId,
          patientId: payment.patientId,
        },
      ],
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for payment ${payment.id}:`, err);
  }
}

export async function createJournalForExpense(expense: Expense, createdBy?: number | null): Promise<void> {
  try {
    const amount = expense.amount ?? 0;
    if (amount <= 0) return;

    const cashAccountId = await getCashAccountForBranch(expense.branchId);
    if (!cashAccountId) {
      console.warn(`[auto-journal] no cash account for branch ${expense.branchId}, expense ${expense.id}`);
      return;
    }

    const expenseCode = expenseCategoryToAccountCode(expense.category);
    const expenseAccountId = await getAccountIdByCode(expenseCode);
    if (!expenseAccountId) {
      console.warn(`[auto-journal] expense account ${expenseCode} not found for expense ${expense.id}`);
      return;
    }

    const dateStr = typeof expense.expenseDate === "string" ? expense.expenseDate : new Date().toISOString().split("T")[0];

    await createJournalEntry({
      entryDate: dateStr,
      branchId: expense.branchId,
      description: `مصروف - ${expense.category}${expense.description ? ` (${expense.description.slice(0, 100)})` : ""}`,
      reference: expense.invoiceNumber || `expense#${expense.id}`,
      sourceType: "expense",
      sourceId: expense.id,
      createdBy: createdBy ?? null,
      lines: [
        {
          accountId: expenseAccountId,
          debit: amount,
          description: expense.description || expense.category,
          branchId: expense.branchId,
        },
        {
          accountId: cashAccountId,
          credit: amount,
          description: `دفع مصروف ${expense.category}`,
          branchId: expense.branchId,
        },
      ],
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for expense ${expense.id}:`, err);
  }
}

/**
 * يُنشئ قيداً محاسبياً عند إصدار فاتورة مريض (بيع آجل).
 * مدين: الذمم المدينة (1130) — إجمالي الفاتورة (المبلغ المستحق).
 * مدين: الخصومات الممنوحة (4990) — إن وُجد خصم (contra-revenue).
 * دائن: الإيرادات (4100/4200/4300/4400/4900) — موزّعة حسب نوع الخدمة.
 */
export async function createJournalForInvoice(
  invoice: Invoice,
  items: InvoiceItem[] | undefined,
  createdBy?: number | null
): Promise<void> {
  try {
    const total = invoice.total ?? 0;
    if (total <= 0) return;

    const arAccountId = await getAccountIdByCode("1130");
    if (!arAccountId) {
      console.warn(`[auto-journal] AR account 1130 not found for invoice ${invoice.id}`);
      return;
    }

    const discount = invoice.discount ?? 0;
    const subtotal = invoice.subtotal ?? total + discount;
    const lines: JournalLineInput[] = [];

    lines.push({
      accountId: arAccountId,
      debit: total,
      description: `ذمم مدينة - فاتورة ${invoice.invoiceNumber}`,
      branchId: invoice.branchId,
      patientId: invoice.patientId,
    });

    if (discount > 0) {
      const discountAccountId = await getAccountIdByCode("4990");
      if (discountAccountId) {
        lines.push({
          accountId: discountAccountId,
          debit: discount,
          description: `خصم ممنوح - فاتورة ${invoice.invoiceNumber}`,
          branchId: invoice.branchId,
          patientId: invoice.patientId,
        });
      }
    }

    // Group line items by service type → revenue account code
    let itemsSum = 0;
    if (items && items.length > 0) {
      const byCode = new Map<string, number>();
      for (const it of items) {
        const code = revenueTypeToAccountCode(it.serviceType ?? null);
        const amount = it.total ?? 0;
        if (amount <= 0) continue;
        byCode.set(code, (byCode.get(code) ?? 0) + amount);
        itemsSum += amount;
      }

      for (const [code, amount] of byCode) {
        const revenueAccountId = await getAccountIdByCode(code);
        if (!revenueAccountId) {
          console.warn(`[auto-journal] revenue account ${code} not found (invoice ${invoice.id})`);
          return;
        }
        lines.push({
          accountId: revenueAccountId,
          credit: amount,
          description: `إيراد - فاتورة ${invoice.invoiceNumber}`,
          branchId: invoice.branchId,
          patientId: invoice.patientId,
        });
      }
    }

    // If no items or items don't sum to subtotal, put remainder in default revenue (4900)
    const remainder = subtotal - itemsSum;
    if (remainder > 0) {
      const defaultRevenueId = await getAccountIdByCode("4900");
      if (!defaultRevenueId) {
        console.warn(`[auto-journal] default revenue 4900 not found (invoice ${invoice.id})`);
        return;
      }
      lines.push({
        accountId: defaultRevenueId,
        credit: remainder,
        description: `إيراد غير محدد - فاتورة ${invoice.invoiceNumber}`,
        branchId: invoice.branchId,
        patientId: invoice.patientId,
      });
    }

    // Sanity: entry must balance. Expected: Dr total + Dr discount == Cr subtotal.
    const totalDebit = lines.reduce((s, l) => s + (l.debit ?? 0), 0);
    const totalCredit = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
    if (totalDebit !== totalCredit) {
      console.error(
        `[auto-journal] invoice ${invoice.id} unbalanced: Dr ${totalDebit} vs Cr ${totalCredit}. Skipping to prevent broken books.`
      );
      return;
    }

    await createJournalEntry({
      entryDate: dateToISO(invoice.invoiceDate),
      branchId: invoice.branchId,
      description: `فاتورة مريض ${invoice.invoiceNumber}`,
      reference: invoice.invoiceNumber,
      sourceType: "invoice",
      sourceId: invoice.id,
      createdBy: createdBy ?? null,
      lines,
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for invoice ${invoice.id}:`, err);
  }
}

/** حصصُ `amount` على حسابات إيراد الفاتورة كما قيّدتها `createJournalForInvoice` بالضبط: البنودُ بحساباتها، والباقي إلى 4900. */
function invoiceRevenueShares(
  items: readonly { serviceType?: string | null; total?: number | null }[], subtotal: number, amount: number,
): { code: string; amount: number }[] {
  const byCode = new Map<string, number>();
  let itemsSum = 0;
  for (const it of items) {
    const n = it.total ?? 0;
    if (n <= 0) continue;
    const code = revenueTypeToAccountCode(it.serviceType ?? null);
    byCode.set(code, (byCode.get(code) ?? 0) + n);
    itemsSum += n;
  }
  if (subtotal - itemsSum > 0) byCode.set("4900", (byCode.get("4900") ?? 0) + (subtotal - itemsSum));
  const codes = Array.from(byCode.keys());
  if (codes.length === 0) return [];
  const parts = allocateApprovedCost(codes.map((c) => byCode.get(c)!), amount);
  return codes.map((code, i) => ({ code, amount: parts[i] })).filter((x) => x.amount > 0);
}

/**
 * **الرصيدُ السابق المطبَّق على فاتورة ليس إيراداً جديداً** (§4.ar البند ٦).
 *
 * دفعاتُ الجلسات التي يتكوّن منها الرصيدُ قُيِّدت يومَ قُبضت: مدين صندوق / دائن إيراد. ثمّ تُصدر الفاتورةُ قيدَها للكامل:
 * مدين ذمم / دائن إيراد. فالجزءُ المغطّى بالرصيد صار إيراداً **مرّتين**، وبقي في الذمم دَيناً لا يسدّده شيء.
 * فيُكتب عند التطبيق قيدُ تسويةٍ واحد: **مدين الإيراد** (بحسابات الفاتورة نفسِها، موزَّعاً على حصصها) / **دائن الذمم**
 * بمبلغ الرصيد — فيبقى من الفاتورة إيراداً ما لم يُقيَّد قبلها وحده، وتنزل الذممُ إلى ما بقي فعلاً.
 */
export async function createJournalForInvoicePriorCredit(
  invoice: Invoice,
  items: InvoiceItem[] | undefined,
  creditApplied: number,
  createdBy?: number | null
): Promise<void> {
  try {
    const credit = Math.round(Number(creditApplied) || 0);
    if (credit <= 0) return;
    const arAccountId = await getAccountIdByCode("1130");
    if (!arAccountId) {
      console.warn(`[auto-journal] AR account 1130 not found (invoice credit ${invoice.id})`);
      return;
    }
    const shares = invoiceRevenueShares(items ?? [], invoice.subtotal ?? (invoice.total ?? 0) + (invoice.discount ?? 0), credit);
    if (shares.length === 0) return;

    const lines: JournalLineInput[] = [];
    for (const { code, amount } of shares) {
      const accountId = await getAccountIdByCode(code);
      if (!accountId) {
        console.warn(`[auto-journal] revenue account ${code} not found (invoice credit ${invoice.id})`);
        return;
      }
      lines.push({
        accountId, debit: amount,
        description: `رصيد سابق مقيَّد إيراداً قبل الفاتورة ${invoice.invoiceNumber}`,
        branchId: invoice.branchId, patientId: invoice.patientId,
      });
    }
    lines.push({
      accountId: arAccountId, credit,
      description: `تسديد من رصيد سابق - فاتورة ${invoice.invoiceNumber}`,
      branchId: invoice.branchId, patientId: invoice.patientId,
    });
    const dr = lines.reduce((t, l) => t + (l.debit ?? 0), 0);
    if (dr !== credit) {
      console.error(`[auto-journal] invoice credit ${invoice.id} unbalanced: Dr ${dr} vs Cr ${credit}. Skipping.`);
      return;
    }
    await createJournalEntry({
      entryDate: dateToISO(invoice.invoiceDate),
      branchId: invoice.branchId,
      description: `تطبيق رصيد سابق على فاتورة ${invoice.invoiceNumber}`,
      reference: invoice.invoiceNumber,
      sourceType: "invoice_credit",
      sourceId: invoice.id,
      createdBy: createdBy ?? null,
      lines,
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create prior-credit journal for invoice ${invoice.id}:`, err);
  }
}

/**
 * يُنشئ قيداً عند استلام دفعة على فاتورة سابقة.
 * مدين: الصندوق النقدي للفرع.
 * دائن: الذمم المدينة (1130).
 */
export async function createJournalForInvoicePayment(
  invoice: Invoice,
  paymentAmount: number,
  createdBy?: number | null
): Promise<void> {
  try {
    if (!paymentAmount || paymentAmount <= 0) return;

    const cashAccountId = await getCashAccountForBranch(invoice.branchId);
    if (!cashAccountId) {
      console.warn(`[auto-journal] no cash account for branch ${invoice.branchId} (invoice payment ${invoice.id})`);
      return;
    }

    const arAccountId = await getAccountIdByCode("1130");
    if (!arAccountId) {
      console.warn(`[auto-journal] AR account 1130 not found (invoice payment ${invoice.id})`);
      return;
    }

    await createJournalEntry({
      entryDate: new Date().toISOString().split("T")[0],
      branchId: invoice.branchId,
      description: `استلام دفعة على فاتورة ${invoice.invoiceNumber}`,
      reference: invoice.invoiceNumber,
      sourceType: "invoice_payment",
      sourceId: invoice.id,
      createdBy: createdBy ?? null,
      lines: [
        {
          accountId: cashAccountId,
          debit: paymentAmount,
          description: `دفعة نقدية على فاتورة ${invoice.invoiceNumber}`,
          branchId: invoice.branchId,
          patientId: invoice.patientId,
        },
        {
          accountId: arAccountId,
          credit: paymentAmount,
          description: `تسوية ذمم - فاتورة ${invoice.invoiceNumber}`,
          branchId: invoice.branchId,
          patientId: invoice.patientId,
        },
      ],
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for invoice payment ${invoice.id}:`, err);
  }
}

/**
 * يُنشئ قيداً عند تسجيل شراء من مورد.
 * - شراء آجل: مدين المصروف، دائن الذمم الدائنة (2110)
 * - شراء نقدي فوري: مدين المصروف، دائن الصندوق
 */
export async function createJournalForPurchase(
  purchase: Purchase,
  createdBy?: number | null
): Promise<void> {
  try {
    const amount = purchase.totalAmount ?? 0;
    if (amount <= 0) return;

    const expenseCode = expenseCategoryToAccountCode(purchase.category);
    const expenseAccountId = await getAccountIdByCode(expenseCode);
    if (!expenseAccountId) {
      console.warn(`[auto-journal] expense account ${expenseCode} not found (purchase ${purchase.id})`);
      return;
    }

    const isCredit = (purchase.paymentMethod ?? "credit") === "credit";

    let creditAccountId: number | null;
    let creditDescription: string;
    if (isCredit) {
      creditAccountId = await getAccountIdByCode("2110");
      creditDescription = `ذمم دائنة - مورد (شراء ${purchase.purchaseNumber})`;
      if (!creditAccountId) {
        console.warn(`[auto-journal] AP account 2110 not found (purchase ${purchase.id})`);
        return;
      }
    } else {
      creditAccountId = await getCashAccountForBranch(purchase.branchId);
      creditDescription = `دفع شراء نقدي ${purchase.purchaseNumber}`;
      if (!creditAccountId) {
        console.warn(`[auto-journal] no cash account for branch ${purchase.branchId} (purchase ${purchase.id})`);
        return;
      }
    }

    await createJournalEntry({
      entryDate: dateToISO(purchase.purchaseDate),
      branchId: purchase.branchId,
      description: `شراء من مورد - ${purchase.purchaseNumber}${purchase.description ? ` (${purchase.description.slice(0, 80)})` : ""}`,
      reference: purchase.vendorInvoiceNumber || purchase.purchaseNumber,
      sourceType: "purchase",
      sourceId: purchase.id,
      createdBy: createdBy ?? null,
      lines: [
        {
          accountId: expenseAccountId,
          debit: amount,
          description: purchase.description || purchase.category,
          branchId: purchase.branchId,
          vendorId: purchase.vendorId,
        },
        {
          accountId: creditAccountId,
          credit: amount,
          description: creditDescription,
          branchId: purchase.branchId,
          vendorId: purchase.vendorId,
        },
      ],
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for purchase ${purchase.id}:`, err);
  }
}

/**
 * يُنشئ قيداً عند دفع مبلغ لمورد على حساب شراء آجل سابق.
 * مدين: ذمم دائنة (2110) - تخفيض الدين
 * دائن: الصندوق - خروج نقدية
 */
export async function createJournalForVendorPayment(
  purchase: Purchase,
  paymentAmount: number,
  createdBy?: number | null
): Promise<void> {
  try {
    if (!paymentAmount || paymentAmount <= 0) return;

    const cashAccountId = await getCashAccountForBranch(purchase.branchId);
    if (!cashAccountId) {
      console.warn(`[auto-journal] no cash account for branch ${purchase.branchId} (vendor payment ${purchase.id})`);
      return;
    }

    const apAccountId = await getAccountIdByCode("2110");
    if (!apAccountId) {
      console.warn(`[auto-journal] AP account 2110 not found (vendor payment ${purchase.id})`);
      return;
    }

    await createJournalEntry({
      entryDate: new Date().toISOString().split("T")[0],
      branchId: purchase.branchId,
      description: `دفعة لمورد على شراء ${purchase.purchaseNumber}`,
      reference: purchase.vendorInvoiceNumber || purchase.purchaseNumber,
      sourceType: "vendor_payment",
      sourceId: purchase.id,
      createdBy: createdBy ?? null,
      lines: [
        {
          accountId: apAccountId,
          debit: paymentAmount,
          description: `تسوية ذمم مورد - ${purchase.purchaseNumber}`,
          branchId: purchase.branchId,
          vendorId: purchase.vendorId,
        },
        {
          accountId: cashAccountId,
          credit: paymentAmount,
          description: `دفعة نقدية لمورد - ${purchase.purchaseNumber}`,
          branchId: purchase.branchId,
          vendorId: purchase.vendorId,
        },
      ],
    });
  } catch (err) {
    console.error(`[auto-journal] failed to create journal for vendor payment ${purchase.id}:`, err);
  }
}

/**
 * يعكس القيد المرتبط بالدفعة/المصروف عند حذفها.
 */
export async function reverseJournalForSource(
  sourceType: "payment" | "expense" | "invoice" | "invoice_payment" | "invoice_credit" | "purchase" | "vendor_payment",
  sourceId: number,
  reversedBy: number | null,
  reason: string
): Promise<void> {
  try {
    const result = await db.execute(sql`
      SELECT id FROM journal_entries
      WHERE source_type = ${sourceType} AND source_id = ${sourceId} AND status = 'posted'
      LIMIT 1
    `);
    const row = result.rows?.[0] as any;
    if (!row) return;

    const { reverseJournalEntry } = await import("./ledger");
    await reverseJournalEntry(row.id, new Date().toISOString().split("T")[0], reversedBy, reason);
  } catch (err) {
    console.error(`[auto-journal] failed to reverse journal for ${sourceType} ${sourceId}:`, err);
  }
}

// ══ صارمةٌ تحت معاملة المستدعي — لتصحيح الدفعات المحمية وحده ═══════════
//
// كلُّ ما فوق هذا الخطّ «أطلقٌ وانسَ»: يبتلع خطأه ويفتح معاملتَه الخاصّة —
// وهذا هو المقصود لكل مسارٍ تاريخي (الدفعُ العاديّ، الفواتير، المصاريف).
//
// لكنّ تصحيح دفعةٍ محمية (server/payments/correction_store.ts) عقدُه
// مختلف: «فشلُ قيدٍ حقيقيّ يجب أن يُسقط تغييرَ الدفعة ويُبقي الطلبَ
// معلَّقاً» — وهذا مستحيلٌ إن فتح القيدُ معاملتَه المستقلّة. فهذه نسخةٌ
// ضيّقة، صارمة (لا try/catch يبتلع)، تكتب عبر `tx` القادمة من المستدعي —
// لا عميل pool مستقلّ — فتصير كتابةُ القيد جزءاً من نفس معاملة الدفعة.
// ولا تُستعمَل من أيّ مسارٍ آخر، ولا تمسّ الدوالَّ التاريخية أعلاه بحرف.

/**
 * **فترةٌ محاسبيةٌ مغلقة** — خطأٌ مسمّى (بالرسالة نفسِها التي كان يرميها `Error` عارٍ، فمَن يقرأ الرسالةَ لا ينكسر) كي يُرَدّ
 * تصحيحُ الدفعة ٤٠٩ بنصٍّ عربيّ يقول السبب بدل ٥٠٠ (§4.hh).
 */
export class ClosedPeriodError extends Error {
  constructor(public entryDate: string) {
    super("لا يمكن إضافة قيود في فترة محاسبية مغلقة");
    this.name = "ClosedPeriodError";
  }
}

async function generateEntryNumberTx(tx: any, entryDate: string): Promise<string> {
  //  نفسُ قاعدة `createJournalEntry` (§4.bo): قفلُ الشهر داخل معاملة المستدعي، ثمّ أكبرُ لاحقةٍ + ١.
  const { prefix, lockKey } = entryNumberMonthKey(entryDate);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${JOURNAL_NUMBER_LOCK_NAMESPACE}, ${lockKey})`);
  const result = await tx.execute(sql`
    SELECT COALESCE(MAX(substring(entry_number from '[0-9]+$')::int), 0) AS mx
      FROM journal_entries WHERE entry_number ~ ('^' || ${prefix} || '[0-9]+$')
  `);
  return formatEntryNumber(prefix, Number((result.rows?.[0] as any)?.mx ?? 0));
}

type TxJournalLineInput = {
  accountId: number;
  debit?: number;
  credit?: number;
  description?: string | null;
  branchId?: number | null;
  patientId?: number | null;
};

async function createJournalEntryTx(tx: any, input: {
  entryDate: string;
  branchId: number | null;
  description: string;
  reference?: string | null;
  sourceType: string;
  sourceId: number;
  createdBy?: number | null;
  lines: TxJournalLineInput[];
  /** رقمٌ صريح بدل المولَّد — للاستدراك وحدَه (`JB-…`)، كي لا يزاحم ترقيمَ `JE-…` الحيّ. */
  entryNumber?: string;
}): Promise<{ id: number }> {
  if (input.lines.length < 2) {
    throw new Error("القيد يجب أن يحتوي على سطرين على الأقل");
  }
  const totalDebit = input.lines.reduce((s, l) => s + (l.debit || 0), 0);
  const totalCredit = input.lines.reduce((s, l) => s + (l.credit || 0), 0);
  if (totalDebit !== totalCredit) {
    throw new Error(`القيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`);
  }
  if (totalDebit <= 0) {
    throw new Error("القيد يجب أن يحتوي على مبالغ موجبة");
  }

  const periodRows = await tx.execute(sql`
    SELECT id, status FROM accounting_periods
    WHERE start_date <= ${input.entryDate}::date AND end_date >= ${input.entryDate}::date
    LIMIT 1
  `);
  const period = periodRows.rows?.[0] as any;
  if (period && period.status === "closed") {
    throw new ClosedPeriodError(input.entryDate);
  }

  const entryNumber = input.entryNumber ?? await generateEntryNumberTx(tx, input.entryDate);
  const [entry] = await tx.insert(journalEntries).values({
    entryNumber,
    entryDate: input.entryDate,
    branchId: input.branchId ?? null,
    periodId: period?.id ?? null,
    description: input.description,
    reference: input.reference ?? null,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    totalAmount: totalDebit,
    status: "posted",
    createdBy: input.createdBy ?? null,
    postedAt: new Date(),
  }).returning();
  if (!entry) throw new Error("[auto-journal-tx] فشل إنشاء رأس القيد");

  for (let i = 0; i < input.lines.length; i++) {
    const line = input.lines[i];
    await tx.insert(journalLines).values({
      entryId: entry.id,
      accountId: line.accountId,
      branchId: line.branchId ?? input.branchId ?? null,
      debit: line.debit || 0,
      credit: line.credit || 0,
      description: line.description || null,
      lineOrder: i + 1,
      patientId: line.patientId ?? null,
    });
  }
  return entry;
}

async function reverseJournalEntryTx(
  tx: any, originalId: number, reversalDate: string, reversedBy: number | null, reason: string,
): Promise<{ id: number }> {
  const [entry] = await tx.select().from(journalEntries).where(eq(journalEntries.id, originalId));
  if (!entry) throw new Error("القيد غير موجود");
  if (entry.status === "reversed") throw new Error("القيد معكوس مسبقاً");
  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, originalId))
    .orderBy(asc(journalLines.lineOrder));

  const reversal = await createJournalEntryTx(tx, {
    entryDate: reversalDate,
    branchId: entry.branchId,
    description: `عكس قيد ${entry.entryNumber}: ${reason}`,
    reference: entry.entryNumber,
    sourceType: "reversal",
    sourceId: originalId,
    createdBy: reversedBy,
    lines: lines.map((l: any) => ({
      accountId: l.accountId,
      debit: l.credit || 0,
      credit: l.debit || 0,
      description: `عكس: ${l.description || ""}`,
      branchId: l.branchId,
      patientId: l.patientId,
    })),
  });

  await tx.update(journalEntries).set({ status: "reversed", reversedBy: reversal.id })
    .where(eq(journalEntries.id, originalId));
  await tx.update(journalEntries).set({ reversalOf: originalId })
    .where(eq(journalEntries.id, reversal.id));
  return reversal;
}

/**
 * يعكس قيدَ دفعةٍ **تحت معاملة المستدعي** إن وُجد قيدٌ قائم — صارمة.
 * غيابُ قيدٍ أصلاً **لا-عمليةٌ مسموحة** (لا شيء لعكسه)، لا فشلاً.
 */
export async function reverseJournalForPaymentTx(
  tx: any, paymentId: number, reversedBy: number | null, reason: string,
): Promise<void> {
  const [row] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(
    eq(journalEntries.sourceType, "payment"),
    eq(journalEntries.sourceId, paymentId),
    eq(journalEntries.status, "posted"),
  )).limit(1);
  if (!row) return;
  await reverseJournalEntryTx(tx, row.id, new Date().toISOString().split("T")[0], reversedBy, reason);
}

/**
 * ينشئ قيدَ دفعةٍ **تحت معاملة المستدعي** — نظيرُ `createJournalForPayment`
 * أعلاه الصارم. تشترط `amount > 0` كالأصل، وتُلقي بدل أن تبتلع.
 */
export type PaymentJournalTxResult =
  | { posted: true }
  | { posted: false; reason: "no_amount" | "no_cash_account" | "no_revenue_account" };

export async function createJournalForPaymentTx(
  tx: any, payment: Payment, createdBy?: number | null,
  opts: {
    entryNumber?: string; includeTrashedPatient?: boolean;
    /**
     *  **كالإنشاء** (§4.hh): `createJournalForPayment` — البابُ الذي تدخل منه كلُّ دفعة — يتخطّى القيدَ بتحذيرٍ حين لا صندوقَ للفرع ولا
     *  حسابَ إيراد، والدفعةُ تُحفَظ. فالتصحيحُ بـ`lenient` يفعل مثله ويُرجع السبب، كي لا يصير مستحيلاً ما كان الإنشاءُ ممكناً.
     *  وأيُّ فشلٍ آخر (والفترةُ المغلقة `ClosedPeriodError`) يصعد كما كان. والاستدراكُ بلاه صارمٌ كما كان.
     */
    lenient?: boolean;
  } = {},
): Promise<PaymentJournalTxResult> {
  const amount = payment.amount ?? 0;
  if (amount <= 0) return { posted: false, reason: "no_amount" };

  const cashAccountId = await getCashAccountForBranch(payment.branchId);
  if (!cashAccountId) {
    if (opts.lenient) {
      console.warn(`[auto-journal-tx] no cash account for branch ${payment.branchId}, payment ${payment.id} — corrected without a journal entry`);
      return { posted: false, reason: "no_cash_account" };
    }
    throw new Error(`[auto-journal-tx] no cash account for branch ${payment.branchId}`);
  }

  //  مريضُ السلّة يُستدرَك قيدُه بأقسامه — فإن استُعيد ظهر مالُه في حسابه الصحيح.
  const revenueCode = await resolvePaymentRevenueCode(tx, payment, opts.includeTrashedPatient === true);
  const revenueAccountId = await getAccountIdByCode(revenueCode);
  if (!revenueAccountId) {
    if (opts.lenient) {
      console.warn(`[auto-journal-tx] revenue account ${revenueCode} not found, payment ${payment.id} — corrected without a journal entry`);
      return { posted: false, reason: "no_revenue_account" };
    }
    throw new Error(`[auto-journal-tx] revenue account ${revenueCode} not found`);
  }

  await createJournalEntryTx(tx, {
    entryNumber: opts.entryNumber,
    entryDate: dateToISO(payment.date),
    branchId: payment.branchId,
    description: `دفعة مريض - ${payment.paymentTreatmentType || "غير محدد"}`,
    reference: payment.notes || `payment#${payment.id}`,
    sourceType: "payment",
    sourceId: payment.id,
    createdBy: createdBy ?? null,
    lines: [
      {
        accountId: cashAccountId,
        debit: amount,
        description: "استلام دفعة نقدية من مريض",
        branchId: payment.branchId,
        patientId: payment.patientId,
      },
      {
        accountId: revenueAccountId,
        credit: amount,
        description: `إيراد ${payment.paymentTreatmentType || ""}`,
        branchId: payment.branchId,
        patientId: payment.patientId,
      },
    ],
  });
  return { posted: true };
}

export type PaymentJournalFollowResult =
  | { status: "no_entry" | "unchanged" | "skipped" }
  | { status: "rebuilt"; from: string; to: string }
  | { status: "closed_period"; from: string; to: string; entryDate: string };

/**
 * **قيدُ الدفعة يتبع قسمَها حين يتبنّاها قسمٌ** (§4.hh — تحقّقُ الفرع ٢٠٢٦-١١-٢٩): حسابُ الإيراد يُقرأ من القسم حين لا يقول الوسمُ حساباً
 * (`resolvePaymentRevenueCode` — بلا وسم، «روبوت»، …)، فدفعةٌ «بلا قسم» قُيّدت على 4900 ثمّ تبنّاها قسمُها يبقى قيدُها على 4900 حتى يمسّها
 * تصحيحٌ — إيرادٌ في «إيرادات أخرى» لا في قسمه. فإن كان حسابُ إيراد قيدها القائم غيرَ ما يقوله قسمُها الآن ⟵ عكسٌ وقيدٌ جديد بحسابه.
 *
 * **ولا يُسقط المُنادي** (فتحُ القسم بابٌ واحد لكلّ قسمٍ جديد — `ensureCaseTx`): كلُّه تحت نقطة حفظ، فالفترةُ المغلقة لتاريخ الدفعة (أو حسابٌ
 * غائب، أو أيُّ فشلٍ في القيد) تُبقي القيدَ القديم كما هو ويُقال السببُ للمُنادي — لا نصفَ عكس. وبلا قيدٍ قائم (لم يُكتب أصلاً) لا شيء.
 */
export async function followPaymentJournalToCaseTx(
  tx: any, paymentId: number, createdBy: number | null, reason: string,
): Promise<PaymentJournalFollowResult> {
  const [payment] = await tx.select().from(payments).where(eq(payments.id, paymentId));
  if (!payment || (payment.amount ?? 0) <= 0 || payment.isFreeSessions) return { status: "skipped" };
  const posted = await tx.execute(sql`
    SELECT a.account_code AS code
      FROM journal_entries e
      JOIN journal_lines l ON l.entry_id = e.id
      JOIN chart_of_accounts a ON a.id = l.account_id
     WHERE e.source_type = 'payment' AND e.source_id = ${paymentId} AND e.status = 'posted' AND COALESCE(l.credit, 0) > 0
     ORDER BY e.id DESC, l.id LIMIT 1`);
  const from = (posted.rows?.[0] as any)?.code as string | undefined;
  if (!from) return { status: "no_entry" };
  const to = await resolvePaymentRevenueCode(tx, payment, false);
  if (to === from) return { status: "unchanged" };

  try {
    await tx.execute(sql`SAVEPOINT payment_journal_follow`);
  } catch (err) {
    console.warn(`[auto-journal-tx] payment ${paymentId}: لا معاملةَ تحمل نقطة الحفظ — القيدُ لم يُنقل إلى حساب قسمه`, err);
    return { status: "skipped" };
  }
  try {
    await reverseJournalForPaymentTx(tx, paymentId, createdBy, reason);
    const j = await createJournalForPaymentTx(tx, payment, createdBy, { lenient: true });
    if (!j.posted) throw new Error(`no new entry: ${j.reason}`);
    await tx.execute(sql`RELEASE SAVEPOINT payment_journal_follow`);
    return { status: "rebuilt", from, to };
  } catch (err) {
    await tx.execute(sql`ROLLBACK TO SAVEPOINT payment_journal_follow`);
    await tx.execute(sql`RELEASE SAVEPOINT payment_journal_follow`);
    if (err instanceof ClosedPeriodError) return { status: "closed_period", from, to, entryDate: err.entryDate };
    console.warn(`[auto-journal-tx] payment ${paymentId}: تعذّر نقلُ القيد إلى حساب قسمه — بقي كما هو`, err);
    return { status: "skipped" };
  }
}

/**
 * **قيدُ استردادٍ — مرآةُ قيد الدفعة بالضبط، لا عكسُ قيدٍ بعينه.**
 *
 * ══ ولماذا لا `reverseJournalEntryTx` ════════════════════════════════════
 * تلك تعكس **قيداً واحداً بكامله** وتَسِمه `reversed` — فتصلح لتصحيح دفعةٍ
 * أُدخلت خطأً، ولا تصلح هنا: المستردُّ قد يكون **جزءاً** من مجموع دفعاتٍ
 * كثيرة، ووسمُ دفعةٍ صحيحةٍ وقعت فعلاً «معكوسة» يكتب ماضياً لم يقع. فالرد
 * **حركةٌ ماليةٌ جديدة** لها قيدُها: دائنٌ للصندوق (خرج نقد) ومدينٌ للإيراد
 * (نقص الإيراد) — بنفس حسابَي الدفعة الأصلية، فيُخصَم من قسمه هو.
 *
 * والمبلغُ يصل **موجباً** (مقدارَ الردّ) وإن كان صفُّ الدفعة سالباً.
 *
 * ══ وحسابٌ غيرُ مُعَدٍّ لا يحبس مالَ المريض ════════════════════════════════
 * `createJournalForPayment` — البابُ الذي تدخل منه **كلُّ** دفعةِ مريض —
 * يتخطّى القيدَ بتحذيرٍ حين لا يكون لفرعٍ صندوقٌ مُعَدّ في دليل الحسابات،
 * والدفعةُ تُحفَظ. فلو رفض الردُّ لنفس السبب لصار المالُ **يدخل ولا يخرج**
 * في ذلك الفرع بعينه: ثغرةُ إعدادٍ تحبس مالَ مريض. والأرقامُ التي يراها
 * المستخدم (الوارد · صافي المقبوض · التحصيل) تُحسب من `payments` لا من
 * اليومية، فصفُّ الردّ وحدَه يصحّحها كاملةً.
 *
 * فالنقصُ المُعرَّف — صندوقٌ أو حسابُ إيرادٍ غيرُ موجود — **يُتخطّى ويُقال**:
 * تُرجَع `{ posted: false, reason }` فيحملها الردُّ والتدقيقُ ولا تختفي.
 * **وأيُّ فشلٍ آخر يصعد** فيُسقط المعاملةَ كلَّها — لا `try` حول الكتابة.
 */
export type RefundJournalResult =
  | { posted: true }
  | { posted: false; reason: "no_cash_account" | "no_revenue_account" };

export async function createJournalForRefundTx(
  tx: any,
  refund: { id: number; patientId: number; branchId: number; date: Date | string | null; paymentTreatmentType: string | null; notes: string | null },
  amount: number,
  createdBy?: number | null,
): Promise<RefundJournalResult> {
  if (amount <= 0) return { posted: true };

  const cashAccountId = await getCashAccountForBranch(refund.branchId);
  if (!cashAccountId) {
    console.warn(`[auto-journal-tx] no cash account for branch ${refund.branchId}, refund ${refund.id}`);
    return { posted: false, reason: "no_cash_account" };
  }
  const revenueCode = revenueTypeToAccountCode(refund.paymentTreatmentType ?? null);
  const revenueAccountId = await getAccountIdByCode(revenueCode);
  if (!revenueAccountId) {
    console.warn(`[auto-journal-tx] revenue account ${revenueCode} not found, refund ${refund.id}`);
    return { posted: false, reason: "no_revenue_account" };
  }

  await createJournalEntryTx(tx, {
    entryDate: dateToISO(refund.date),
    branchId: refund.branchId,
    description: `استرجاع مبلغ لمريض - ${refund.paymentTreatmentType || "غير محدد"}`,
    reference: refund.notes || `refund#${refund.id}`,
    sourceType: "payment",
    sourceId: refund.id,
    createdBy: createdBy ?? null,
    lines: [
      {
        accountId: revenueAccountId,
        debit: amount,
        description: `نقص إيراد باسترجاع ${refund.paymentTreatmentType || ""}`,
        branchId: refund.branchId,
        patientId: refund.patientId,
      },
      {
        accountId: cashAccountId,
        credit: amount,
        description: "صرف مبلغ مسترجَع للمريض",
        branchId: refund.branchId,
        patientId: refund.patientId,
      },
    ],
  });
  return { posted: true };
}

export { logAudit };

/**
 * **قيدُ ما تتبعه الفاتورةُ من ملفّ المريض** (§4.ke التكملة) — تحت معاملة المستدعي وقفلِ الفاتورة، فلا يُكتب الفرقُ مرّتين.
 *
 * دفعةُ الملفّ قُيّدت مدين صندوق / دائن إيراد، والفاتورةُ مدين ذمم / دائن إيراد: فالجزءُ المشترك إيرادٌ مرّتين ودَينٌ لا يسدّده شيء. فيُكتب **الفرقُ
 * وحدَه** بين `file_paid` وما سبق قيدُه: مدين الإيراد (بحصص بنود الفاتورة) / دائن الذمم، ومعكوسُه حين ينقص. وبحذف الفاتورة `deleted` ⟵ الهدفُ صفر.
 */
export async function syncInvoiceFollowJournalTx(tx: any, invoiceId: number, opts: { deleted?: boolean } = {}): Promise<void> {
  const inv = (await tx.execute(sql`SELECT * FROM invoices WHERE id = ${invoiceId}`)).rows?.[0] as any;
  if (!inv) return;
  const account = async (code: string): Promise<number | null> => {
    const r = (await tx.execute(sql`SELECT id FROM chart_of_accounts WHERE account_code = ${code} LIMIT 1`)).rows?.[0] as any;
    return r ? Number(r.id) : null;
  };
  const ar = await account("1130");
  if (!ar) return;
  //  المطلوبُ والمكتوبُ **حساباً حساباً** (دائن − مدين): تبدّلُ بنود الفاتورة ينقل حصصَ الإيراد ولو بقي المبلغ، والحذفُ يعكس ما كُتب بعينه.
  const want = new Map<number, number>();
  const filePaid = opts.deleted ? 0 : Number(inv.file_paid ?? 0);
  if (filePaid > 0) {
    const items = (await tx.execute(sql`SELECT service_type, total FROM invoice_items WHERE invoice_id = ${invoiceId} ORDER BY id`)).rows as any[];
    const shares = invoiceRevenueShares(
      items.map((i) => ({ serviceType: i.service_type, total: Number(i.total ?? 0) })),
      Number(inv.subtotal ?? Number(inv.total ?? 0) + Number(inv.discount ?? 0)), filePaid);
    if (shares.length === 0) return;
    for (const { code, amount } of shares) {
      const accountId = await account(code);
      if (!accountId) throw new Error(`revenue account ${code} not found`);
      want.set(accountId, (want.get(accountId) ?? 0) - amount);
    }
    want.set(ar, (want.get(ar) ?? 0) + filePaid);
  }
  const posted = (await tx.execute(sql`
    SELECT jl.account_id, SUM(jl.credit) - SUM(jl.debit) AS n
      FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
     WHERE je.source_type = 'invoice_follow' AND je.source_id = ${invoiceId} AND je.status = 'posted' GROUP BY jl.account_id`)).rows as any[];
  for (const r of posted) want.set(Number(r.account_id), (want.get(Number(r.account_id)) ?? 0) - Number(r.n ?? 0));

  const patientId = Number(inv.patient_id), branchId = Number(inv.branch_id), delta = want.get(ar) ?? 0;
  const text = delta > 0 ? "دفعة من ملفّ المريض على فاتورة" : delta < 0 ? "نقصان ما دُفع من ملفّ المريض على فاتورة" : "توزيع ما دُفع من الملفّ على بنود فاتورة";
  const lines: TxJournalLineInput[] = Array.from(want).filter(([, n]) => n !== 0).map(([accountId, n]) => ({
    accountId, ...(n > 0 ? { credit: n } : { debit: -n }), description: `${text} ${inv.invoice_number}`, branchId, patientId,
  }));
  if (lines.length === 0) return;
  await createJournalEntryTx(tx, {
    entryDate: new Date().toISOString().split("T")[0], branchId, description: `${text} ${inv.invoice_number}`,
    reference: inv.invoice_number, sourceType: "invoice_follow", sourceId: invoiceId, createdBy: null, lines,
  });
}
