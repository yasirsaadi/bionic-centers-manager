// **مَن يستعمل Bionic AI ومتى** (§4.hf — طلبُ المالك ٢٠٢٦-١١-٢٩): المسؤولُ العام وحاملُ «استخدام Bionic AI بلا اعتماد» مباشرةً، وغيرُهما يطلب
// اعتمادَ المسؤول لهذه المسوّدة أو المعاينة بعينها. **والخادمُ يحكم كلَّ باب** (٤٠٣ `ai_approval_required`) — هنا أشكالُ ردّه ونصوصُ الزرّ ونداءاتُه.
import { draftFetch } from "@/lib/exam_draft";

export type AiUseVerdict = "direct" | "approved" | "needs_approval" | "pending" | "rejected";
export interface AiAccessRequestView {
  id: number; status: "pending" | "approved" | "rejected" | "withdrawn" | "lapsed"; draftId: number | null; examId: number | null;
  requestedAt: string; requestedByName: string; note: string | null; decidedByName: string | null; decidedAt: string | null;
  decisionNote: string | null; lapseReason: string | null;
}
export interface AiAccess { verdict: AiUseVerdict; request: AiAccessRequestView | null;
  /** وظيفتُه النشطة باعتماده تكمل بأجوبته بلا طلبٍ جديد (الاعتمادُ لاستعمالٍ واحد: بدءُ وظيفةٍ أخرى يحتاج طلباً). */
  continues?: boolean }

/** نصُّ الزرّ في آخر الاستمارة — بحرف المالك. */
export const AI_GATE_BUTTON_LABEL = "استعن بـ Bionic AI لكتابة الخطة العلاجية";
export const AI_PENDING_LABEL = "بانتظار اعتماد المسؤول";
export const AI_USER_FLAG_LABEL = "استخدام Bionic AI بلا اعتماد";
/** معاينةٌ وُقّعت بالأولى بلا Bionic AI — لا خطّةَ منها (لا ورقةَ سلامة)، **ولا يُفتح القسمُ في تنقيحها**: معاينةٌ جديدة والزرُّ قبل التوقيع. */
export const V1_NO_AI_NOTICE = "وُقّعت هذه المعاينة بلا Bionic AI فلا يكتب منها خطّة — لتستعين به ابدأ معاينةً جديدة واضغط «استعن بـ Bionic AI لكتابة الخطة العلاجية» في آخرها قبل التوقيع.";

/** يحقّ له الآن (مباشرةً أو باعتمادٍ لهذا الهدف). */
export const aiAllowed = (a: AiAccess | null | undefined): boolean => a?.verdict === "direct" || a?.verdict === "approved";
/** يكمل الوظيفةَ النشطة (يجيب أسئلتَها) — مباشرٌ أو معتمَد أو صاحبُ اعتمادها. */
export const aiMayContinue = (a: AiAccess | null | undefined): boolean => aiAllowed(a) || Boolean(a?.continues);

/** أسبابُ سقوط الطلب بالعربية — تُقال لطالبه حين يعود إلى «اطلب الاعتماد». */
export const AI_LAPSE_TEXTS: Record<string, string> = {
  draft_discarded: "تُجوهلت المسوّدة",
  signed_without_ai: "وُقّعت المعاينة بلا Bionic AI",
  patient_deleted: "نُقل المريض إلى السلّة",
  patient_merged: "دُمج ملفُّ المريض",
  exam_cancelled: "أُلغيت المعاينة",
  draft_superseded: "حلّت محلَّ المسوّدة معاينةٌ أخرى",
  draft_closed: "أُغلقت المسوّدة",
  exam_superseded: "وُقّعت بعدها معاينةٌ أحدث",
};

export const requestAiAccess = (target: { draftId: number } | { examId: number }, note: string) =>
  draftFetch<{ verdict: "pending"; request: AiAccessRequestView }>("/api/physio/ai-access/requests", "POST", { ...target, ...(note.trim() ? { note: note.trim() } : {}) });
export const withdrawAiAccess = (id: number) => draftFetch(`/api/physio/ai-access/requests/${id}/withdraw`, "POST", {});
export const decideAiAccess = (id: number, decision: "approve" | "reject", note: string) =>
  draftFetch(`/api/physio/ai-access/requests/${id}/decide`, "POST", { decision, ...(note.trim() ? { note: note.trim() } : {}) });

export const AI_ACCESS_REQUESTS_KEY = (view: "pending" | "decided") => [`/api/physio/ai-access/requests?view=${view}`];
