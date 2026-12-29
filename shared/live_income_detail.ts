// **تفصيلُ «الوارد المباشر» لفرعٍ واحد** (§4.ic — طلبُ المالك ٢٠٢٦-١٢-٠٣): «إذا ضغطتُ على الفرع يظهر تفصيلُ كلّ مبلغ — بأيّ ساعةٍ دخل، ومن أيّ خدمة،
// ومن أيّ مريض، ومن أيّ موظّف». السطورُ من شرط الاستعلام نفسِه الذي يحسب رقمَ الفرع (`server/live_income/snapshot.ts`) فمجموعُ الداخل منها رقمُه بالدينار، والاسترجاعُ معزولٌ بمجموعه.
import { SPECIALTY_LABELS } from "./medical";
import { UNATTRIBUTED_CASE_LABEL } from "./payment_case";
import { caseRemaining } from "./payment_settle";
import { PHYSIO_KNOWN_TREATMENT_PRICES } from "./pricing";
import { formatNumber } from "./digits";

/** الموظّفُ الذي لا يُعرف كاتبُ صفّه (صفٌّ قديم بلا سطر تدقيق ولا زيارة). */
export const UNKNOWN_STAFF = "غير معروف";

export interface LiveIncomeDetailRow {
  id: number;
  /** لحظةُ الصفّ (ISO) — والساعةُ بتوقيت بغداد في `time`. */
  at: string;
  time: string;
  amount: number;
  patientId: number;
  patientName: string;
  patientCode: string | null;
  caseType: string | null;
  treatmentType: string | null;
  sessionCount: number | null;
  isFree: boolean;
  /** مَن سجّل الصفّ — `null` ⟵ «غير معروف». */
  staff: string | null;
  /** دفعةٌ جزئية (`partialPayment`) — `null` ⟵ مدفوعٌ كاملاً، أو باقٍ غيرُ مؤكَّد. */
  partial: PartialPayment | null;
}

/** ما بقي الآن، ومن كم. */
export interface PartialPayment { remaining: number; of: number }

/** حالُ قسم الدفعة الآن — من كلّ دفعاته في كلّ الفروع والأيّام. */
export interface PartialCaseFacts {
  cost: number;
  /** صافي ما دُفع على القسم. */
  paid: number;
  /** أفي القسم استرجاع (صفٌّ سالب)؟ */
  hasRefund: boolean;
  /** ما دفعه المريضُ بلا قسم — لا تعدّه بطاقةُ القسم. */
  unattributedPaid: number;
  closed: boolean;
}

/**
 * **أهذه دفعةٌ جزئية؟** (طلبُ المالك ٢٠٢٦-١٢-٢٩ — واقعةُ «10 جلسات» بـ175,000): الباقي هو **المتبقي الفعليّ الآن** على القسم (كلفتُه ناقصاً ما دُفع
 * عليه حتى اللحظة — كبطاقته) لا فرقُ السطر، فالخصمُ والهديةُ والأقساطُ اللاحقة محسوبةٌ فيه. **وعند الشكّ لا يُكتب شيء كي لا يظهر باقٍ غيرُ حقيقيّ**:
 * القسمُ المغلق، وما فيه استرجاع (قد لا تكون الكلفةُ خُفّضت معه)، ودفعةٌ بلا قسم، وما دُفع بلا قسمٍ يُطرح من الباقي.
 * وسطرُ جلساتٍ دُفع بسعره كاملاً يبقى كما هو ولو كان على المريض باقٍ من شراءٍ سابق.
 * و«من كم»: ثمنُ هذا الشراء حين يكون الباقي باقيه بالضبط، وإلّا كلفةُ القسم كلُّها.
 */
export function partialPayment(r: Pick<LiveIncomeDetailRow, "caseType" | "treatmentType" | "sessionCount" | "amount">, c: PartialCaseFacts | null | undefined): PartialPayment | null {
  if (!c || !(r.amount > 0) || c.closed || c.hasRefund) return null;
  const remaining = caseRemaining(c.cost, c.paid + Math.max(0, c.unattributedPaid));
  if (remaining <= 0) return null;
  const price = r.caseType === "physiotherapy" ? PHYSIO_KNOWN_TREATMENT_PRICES[(r.treatmentType ?? "").trim()] ?? 0 : 0;
  const full = price * Math.max(0, r.sessionCount ?? 0);
  if (full > 0 && r.amount >= full) return null;
  return { remaining, of: full > 0 && full - r.amount === remaining ? full : c.cost };
}

/** سطرُ «دفعة جزئية» — والعينُ تمرّر `mask` بدل الأرقام. */
export const partialPaymentText = (p: PartialPayment, mask?: string): string =>
  `دفعة جزئية: الباقي ${mask ?? formatNumber(p.remaining)} من ${mask ?? formatNumber(p.of)}`;

export interface LiveIncomeDetail {
  date: string;
  branch: { id: number; name: string };
  /** الأحدثُ أوّلاً. */
  rows: LiveIncomeDetailRow[];
  /** جمعُ ما دخل وحده — وهو رقمُ الفرع في اللوحة نفسِه. */
  total: number;
  /** جمعُ الاسترجاع موجباً — لا يُخصم من `total`. */
  refunded: number;
}

/** **الخدمة** بتسميات الأقسام القائمة (`SPECIALTY_LABELS` · «بلا قسم») ثمّ نوعُ العلاج وعددُ الجلسات كما في «ملخص مرضى اليوم». */
export function liveIncomeServiceText(r: Pick<LiveIncomeDetailRow, "caseType" | "treatmentType" | "sessionCount" | "isFree" | "amount">): string {
  const dept = r.caseType ? (SPECIALTY_LABELS as Record<string, string>)[r.caseType] ?? r.caseType : UNATTRIBUTED_CASE_LABEL;
  const t = (r.treatmentType ?? "").replace(/\s+/g, " ").trim();
  const n = r.sessionCount && r.sessionCount > 0 ? `${String(r.sessionCount)} جلسة` : "";
  const kind = r.amount < 0 ? "استرجاع" : r.isFree ? "جلسات مهداة" : "";
  return [dept, t, n, kind].filter(Boolean).join(" · ");
}

/** اسمُ الموظّف كما يُعرض — وبلا كاتبٍ معروف «غير معروف». */
export const staffText = (s: string | null | undefined): string => (s ?? "").trim() || UNKNOWN_STAFF;
