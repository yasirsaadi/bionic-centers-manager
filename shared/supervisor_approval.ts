// **أوامرُ المشرف العام للعلاج الطبيعي باعتماد المسؤول** (§4.kk — قرارُ المالك ٢٠٢٦-١٢-٢٨) — القاعدةُ الواحدة للخادم والواجهة.
//
// مديرُ فرعٍ يحمل «المشرف العام للعلاج الطبيعي» يطلب في فروع العلاج الطبيعي كلَّ أمرٍ كان للمسؤول وحده، وما كان يحذفه أو يلغيه أو يخصمه
// مباشرةً صار طلباً أيضاً. **ولا يُنفَّذ شيءٌ قبل اعتماد المسؤول**، ولا يتحوّل طلبُه إلى مديرٍ آخر بعد المهلة (§4.jy).
import { hasRole } from "./user_roles";

/** هل هذا الحسابُ مديرُ فرعٍ يحمل «المشرف العام للعلاج الطبيعي»؟ — من جلسةٍ (`permissions`) أو من صفّ الحساب. والمسؤولُ ليس منه. */
export function isSupervisorManager(s: any): boolean {
  if (!s || s.isAdmin === true || s.role === "admin") return false;
  const flag = s.permissions ? s.permissions.canSupervisePhysio : (s.canSupervisePhysio ?? s.can_supervise_physio);
  return flag === true && hasRole({ role: s.role, roles: s.roles, extraRoles: s.extraRoles ?? s.extra_roles } as any, "branch_manager");
}

export type SupervisorRequestStatus = "pending" | "executing" | "approved" | "rejected";

/** ردُّ الخادم حين سُجّل الطلب — **ليس نجاحاً** (٤٠٩) فلا تقول شاشةٌ «تمّ الحذف» ولم يُحذف شيء. */
export const SENT_FOR_APPROVAL_CODE = "sent_for_approval";
/** أمرٌ يحتاج سبباً مكتوباً ولم يصل — تسأل عنه نافذةٌ واحدة ثمّ يُعاد الطلبُ نفسُه بترويسة السبب. */
export const APPROVAL_REASON_REQUIRED_CODE = "supervisor_reason_required";
export const APPROVAL_REASON_HEADER = "x-approval-reason";
export const APPROVAL_REASON_MIN = 3;

export const APPROVAL_REASON_MESSAGE = "اكتب سبب الطلب ليراه المسؤول — لم يُرسَل شيء بعد.";
export const SENT_FOR_APPROVAL_MESSAGE = "أُرسل الطلب إلى المسؤول — لم يُنفَّذ شيء بعد، ويصلك قراره في جرس التطبيق.";
export const ALREADY_PENDING_MESSAGE = "هذا الطلب مُرسَل من قبل وينتظر اعتماد المسؤول — لم يُنفَّذ شيء بعد.";
export const SUPERVISOR_DRIFT_MESSAGE = "تغيّرت البيانات بعد تقديم الطلب، فلم يُنفَّذ شيء. ارفض الطلب ليُقدَّم من جديد على الوضع الحالي.";

/** صفُّ الطلب كما تقرؤه الشاشتان (المسؤولُ والطالب). */
export interface SupervisorRequestRow {
  id: number; action: string; title: string; lines: string[]; reason: string | null;
  patientId: number | null; patientName: string | null; patientCode: string | null;
  branchId: number; branchName: string | null;
  status: SupervisorRequestStatus;
  requestedByName: string | null; requestedAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; lastError: string | null;
}
