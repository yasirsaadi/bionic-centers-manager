// **تفصيلُ «الوارد المباشر» لفرعٍ واحد** (§4.ic — طلبُ المالك ٢٠٢٦-١٢-٠٣): «إذا ضغطتُ على الفرع يظهر تفصيلُ كلّ مبلغ — بأيّ ساعةٍ دخل، ومن أيّ خدمة،
// ومن أيّ مريض، ومن أيّ موظّف». السطورُ من شرط الاستعلام نفسِه الذي يحسب رقمَ الفرع (`server/live_income/snapshot.ts`) فمجموعُ الداخل منها رقمُه بالدينار، والاسترجاعُ معزولٌ بمجموعه.
import { SPECIALTY_LABELS } from "./medical";
import { UNATTRIBUTED_CASE_LABEL } from "./payment_case";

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
}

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
