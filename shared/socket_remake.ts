// **«إعادة قالب»** (§4.jq — طلبُ موظّفي الاستعلامات عبر المالك، ٢٠٢٦-١٢-١٠) — منطقٌ خالص، بلا قاعدةٍ ولا شبكة.
//
// مريضُ أطرافٍ جهازُه عند الخبير ولم يُسلَّم يعود لإعادة القالب. الاستعلاماتُ يختار الطرفَ (الأمر) ويكتب سبباً واحداً إلزامياً
// ويختار الخبيرَ (الحاليَّ أو غيرَه) ⟵ طلبٌ ينتظر **المسؤول** ولا يصل الخبيرَ شيءٌ قبله ⟵ عند الاعتماد يُلغى القالبُ الحاليّ
// داخل الأمر نفسِه ويرجع الأمرُ إلى مرحلة القالب عند الخبير المختار، ويصله «د. … اعتمد إعادة قالب» بالاسم والسبب.
// **والأمرُ لا يُلغى كاملاً ولا يُفتح أمرٌ جديد** — إلغاءُ الأمر يُسقط سعرَ الجهاز من حساب المريض فيبدو مدفوعُه رصيداً له.
import { MOLD_STAGE, stagesForOrder } from "./manufacturing";

export const SOCKET_REMAKE_LABEL = "إعادة قالب";
export const SOCKET_REMAKE_HINT = "جهازه عند الخبير ولم يُسلَّم ويحتاج قالباً جديداً — يحتاج اعتماد المسؤول قبل أن يصل للخبير";
export const SOCKET_REMAKE_ACTION = "socket_remake";
export const SOCKET_REMAKE_REASON_MIN = 3;
export const SOCKET_REMAKE_REASON_MAX = 500;
export const SOCKET_REMAKE_REASON_ERROR = "اكتب سبب إعادة القالب — يصل المسؤولَ ثمّ الخبير";
export const SOCKET_REMAKE_NOT_ELIGIBLE_ERROR =
  "هذا الأمر ليس طرفاً قيد التصنيع — سُلِّم أو أُلغي أو ليس تصنيعَ جهاز. للجهاز المُسلَّم استعمل «صيانة»";
export const SOCKET_REMAKE_STATUS_LABELS: Record<string, string> = {
  pending: "بانتظار اعتماد المسؤول",
  approved: "اعتُمد",
  rejected: "رُفض",
};

export interface SocketRemakeOrderLike {
  serviceType?: string | null;
  purpose: string | null | undefined;
  status: string | null | undefined;
  currentStage?: string | null;
  adminVoidReversalId?: number | null;
}

/** **أيُطلب على هذا الأمر «إعادة قالب»؟** طرفٌ صناعيّ، تصنيعٌ أوّل، لم يُسلَّم ولم يُلغَ ولم يُبطَل. */
export function isSocketRemakeEligible(o: SocketRemakeOrderLike): boolean {
  if (o.serviceType != null && o.serviceType !== "prosthetic") return false;
  if (o.purpose !== "initial_build") return false;
  if (o.status === "completed" || o.status === "cancelled") return false;
  if (o.adminVoidReversalId != null) return false;
  return true;
}

export function socketRemakeOrders<T extends SocketRemakeOrderLike>(orders: readonly T[] | null | undefined): T[] {
  return (orders ?? []).filter((o) => o.serviceType === "prosthetic" && isSocketRemakeEligible(o));
}

/**
 * **المرحلةُ بعد الاعتماد**: مرحلةُ القالب إن كان الأمرُ قد تجاوزها، وإلّا يبقى حيث هو (لم يُصنع قالبٌ بعد).
 */
export function socketRemakeStage(serviceType: string, purpose: string | null | undefined, current: string): string {
  const stages = stagesForOrder(serviceType, purpose);
  const i = stages.indexOf(current);
  const m = stages.indexOf(MOLD_STAGE);
  return i > m && m >= 0 ? MOLD_STAGE : current;
}

/** السببُ منظَّفاً — أو `null` إن قصر عن الحدّ. */
export function cleanSocketRemakeReason(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (s.length < SOCKET_REMAKE_REASON_MIN) return null;
  return s.slice(0, SOCKET_REMAKE_REASON_MAX);
}

/** نصُّ تنبيه الخبير بعد الاعتماد — قولُ المالك: «د. ياسر اعتمد إعادة قالب المريض الفلاني وللسبب الفلاني». */
export function socketRemakeApprovedText(p: { approverName: string | null; orderId: number; patientLine: string; reason: string }): string {
  return [
    `🦿 ${p.approverName ?? "المسؤول"} اعتمد إعادة قالب (أمر رقم ${p.orderId})`,
    p.patientLine,
    `السبب: ${p.reason}`,
    "أُلغي القالب الحالي — والأمرُ عندك في مرحلة القالب",
  ].join("\n");
}
