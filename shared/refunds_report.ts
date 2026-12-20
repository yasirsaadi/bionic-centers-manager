// «المسترجع للمرضى» (§4.kd — طلبُ المالك ٢٠٢٦-١٢-٢٠): كلُّ مبلغٍ رُدّ لمريضٍ فعلاً بالفترة والفرع ومجموعه.
//
// المصدرُ هو مصدرُ دفتر القاصة نفسُه: كلُّ صفٍّ سالب في `payments` لمريضٍ غير محذوف، بيوم بغداد، في فرع الحركة —
// فما تراه هنا هو ما خرج من القاصة سطراً أحمر «استرجاع»، لا رقمٌ ثانٍ.
import { hasRole, type RoleHolder } from "./user_roles";

export const REFUNDS_REPORT_PATH = "/reports/refunds";
export const REFUNDS_REPORT_API = "/api/reports/patient-refunds";
export const REFUNDS_REPORT_TITLE = "المسترجع للمرضى";

type Viewer = (RoleHolder & { isAdmin?: boolean | null; permissions?: { canViewPayments?: unknown } | null }) | null | undefined;

/** المسؤولُ كلُّ الفروع، ومديرُ الفرع فروعُه بشرط «عرض المدفوعات» — عرضٌ لا يغيّر شيئاً. */
export function canViewRefundsReport(s: Viewer): boolean {
  if (!s) return false;
  if (s.isAdmin) return true;
  return hasRole(s, "branch_manager") && s.permissions?.canViewPayments === true;
}

/** مصدرُ الاسترجاع: طلبُ استرجاعٍ معتمَد · إلغاءُ عمليةٍ بردّ المبلغ · غيرُ ذلك (إغلاقُ قسمٍ بردّ ما دُفع). */
export type RefundSource = "request" | "reversal" | "other";

export const REFUND_SOURCE_LABELS: Record<RefundSource, string> = {
  request: "طلب استرجاع",
  reversal: "إلغاء عملية",
  other: "إغلاق قسم",
};

/** يُقرأ المصدرُ من الصفّ: طلبٌ يحمل رقمَ الدفعة، أو نصُّ `reversalRefundPaymentNote`. */
export function refundSourceOf(p: { requestId: number | null; notes: string | null }): RefundSource {
  if (p.requestId) return "request";
  if ((p.notes ?? "").startsWith("استرجاع كامل المبلغ عند إلغاء العملية")) return "reversal";
  return "other";
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** الفترةُ: يومان صالحان، والبدايةُ لا تتجاوز النهاية، وسنةٌ على الأكثر. */
export function refundsRangeError(from: unknown, to: unknown): string | null {
  if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to)) return "اختر تاريخَي البداية والنهاية";
  if (from > to) return "تاريخُ البداية بعد تاريخ النهاية";
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 366) return "الفترةُ أطولُ من سنة — اختر فترةً أقصر";
  return null;
}

export interface RefundReportRow {
  paymentId: number;
  at: string | null;
  day: string;
  branchId: number;
  branchName: string | null;
  patientId: number;
  patientName: string | null;
  patientCode: string | null;
  caseType: string | null;
  amount: number;
  source: RefundSource;
  requestId: number | null;
  reason: string | null;
  detail: string;
  requestedBy: string | null;
  decidedBy: string | null;
}

export interface RefundReport {
  from: string;
  to: string;
  branchId: number | null;
  rows: RefundReportRow[];
  total: number;
  count: number;
  byBranch: { branchId: number; branchName: string | null; total: number; count: number }[];
  byDay: { day: string; total: number; count: number }[];
}

/** المجاميعُ من الأسطر نفسِها — فلا يختلف المجموعُ عمّا يُعرض. */
export function summarizeRefunds(rows: RefundReportRow[]): Pick<RefundReport, "total" | "count" | "byBranch" | "byDay"> {
  const byBranch = new Map<number, { branchId: number; branchName: string | null; total: number; count: number }>();
  const byDay = new Map<string, { day: string; total: number; count: number }>();
  let total = 0;
  for (const r of rows) {
    total += r.amount;
    const b = byBranch.get(r.branchId) ?? { branchId: r.branchId, branchName: r.branchName, total: 0, count: 0 };
    b.total += r.amount; b.count += 1; byBranch.set(r.branchId, b);
    const d = byDay.get(r.day) ?? { day: r.day, total: 0, count: 0 };
    d.total += r.amount; d.count += 1; byDay.set(r.day, d);
  }
  return {
    total, count: rows.length,
    byBranch: Array.from(byBranch.values()),
    byDay: Array.from(byDay.values()).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0)),
  };
}
