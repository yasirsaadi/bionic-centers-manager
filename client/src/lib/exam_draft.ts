// **مسوّدةُ معاينة العلاج الطبيعي وBionic AI داخل الاستمارة** (§4.he — الواجهة). أشكالُ ما يردّه الخادمُ ونداءاتُه، والجملُ الصرفة التي تقول
// للفاحص ما سيقع حين يضغط «حفظ وتوقيع» وما وقع بعده. والخادمُ يحكم كلَّ شيء (مَن يعمل على المسوّدة، والنسخة، وما يُتبنّى) — هنا العرضُ وحده.
import type { OpusJobView } from "@/lib/opus_agent";
import { JOB_STATUS_LABELS } from "@shared/physio_agent";

export interface DraftView {
  id: number; patientId: number; branchId: number | null; examRequestId: number | null; authorId: number | null; authorName: string;
  payload: Record<string, any>; version: number; status: "open" | "signed" | "discarded"; signedExamId: number | null; closeReason: string | null;
  createdAt: string; updatedAt: string;
}
export interface DraftProposal {
  mode: string | null; protocolId: number | null; protocolCode?: string | null; protocolTitleAr?: string | null;
  totalSessions: number | null; sessionsPerWeek: number | null;
  phases: { nameAr: string | null; sessionFrom: number | null; sessionTo: number | null }[];
  devices: { deviceCode: string | null; use: string | null }[];
  removed: { target: string | null; reasonAr: string | null; by: string | null }[];
  /** أسماءُ الأجهزة بالعربية من جدول `devices` (الخادم). */
  deviceNames?: Record<string, string>;
  fingerprint: string | null; at: string | null;
}
/** مرفقٌ لـ Bionic AI على المسوّدة (§4.im). */
export interface DraftAttachment { id: number; documentId: number; kind: string; mime: string; pages: number | null; sizeBytes: number; createdAt: string; addedByName: string | null; fileUrl: string }

export interface DraftState {
  draft: DraftView | null; job: OpusJobView | null; proposal: DraftProposal | null; stale: boolean; enabled: boolean;
  canEdit: boolean; canDiscard: boolean; canCancelJob: boolean;
  /** §4.im — مرفقاتُ المسوّدة لـ Bionic AI (تقريرٌ أو رنينٌ أو أشعّة) — الملفُّ برابطه في مستندات المريض. */
  attachments?: DraftAttachment[];
  /** الحدُّ الشهريّ بلغ (لغير المسؤول) — الزرُّ معطَّلٌ بسببه. */
  costCap: { code: string; reason: string } | null;
  /** §4.hf — حكمُ السائل على Bionic AI لهذه المسوّدة (مباشرةً، أو باعتماد، أو يطلبه، أو ينتظر، أو رُفض). */
  aiAccess?: import("@/lib/ai_access").AiAccess;
}
export const draftKey = (patientId: number) => [`/api/physio/patients/${patientId}/exam-draft`];
export const OPEN_DRAFTS_KEY = ["/api/physio/exam-drafts/open"];
/** `null` = الدورةُ الحاليّة كما يحسبها الخادمُ بيومها المضبوط (§4.he التكملة ٢). */
export const AI_COST_KEY = (month: string | null) => [month ? `/api/physio/ai-cost?month=${month}` : "/api/physio/ai-cost"];

/** نداءٌ بخطئه ورمزه وجسمه (العربيةُ من الخادم كما هي). */
export async function draftFetch<T = any>(url: string, method: "GET" | "POST" | "PUT", body?: unknown): Promise<T> {
  const res = await fetch(url, { method, credentials: "include", headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) { const e: any = new Error(json?.error || "تعذّر تنفيذ الطلب"); e.code = json?.code ?? null; e.status = res.status; e.body = json; throw e; }
  return json as T;
}

/** نصُّ الزرّ داخل الاستمارة — بحرف المالك. */
/** §4.hf — زرُّ البدء داخل قسم Bionic AI (بعد فتحه بزرّ آخر الاستمارة). */
export const AI_FORM_BUTTON_LABEL = "ابدأ: يقيّم Bionic AI الحالة ويكتب الخطة";
export const AI_ASSISTED_LABEL = "بمساعدة Bionic AI";
export const AI_NOT_USED_LABEL = "لم يستخدم المساعد الذكي";

/** **وسمُ المعاينة** من تقييمها المخزَّن: `true` · `false` · `null` (قديمة بلا وسم). */
export function aiAssistedOf(assessment: unknown): boolean | null {
  const v = assessment && typeof assessment === "object" ? (assessment as any).aiAssisted : undefined;
  return typeof v === "boolean" ? v : null;
}

/**
 * **ما سيقع حين يضغط «حفظ وتوقيع»** — سطرٌ واحد فوق الزرّ، بقاعدة `signDraftTx` في الخادم:
 * لا وظيفة ⟵ تُحفظ وحدها؛ اقتراحٌ على المحتوى نفسِه ⟵ يُرسَل للاعتماد؛ يعمل والمحتوى نفسُه ⟵ يكمل؛ تغيّر المحتوى أو ينتظر أجوبة ⟵ يكتب على الموقّعة؛
 * رفضٌ أو ما لم تسجّله أو بوّاباتٌ مانعة ⟵ لا خطّة (رأيُه أعلاه).
 */
export function signOutcomeLine(s: Pick<DraftState, "job" | "stale" | "proposal"> | null | undefined, hasRedFlag: boolean, hasEmergency = false): string {
  const j = s?.job ?? null;
  //  §4.iv — العلامةُ الطارئة إحالةٌ لا خطّة: لا يُقال «قبل الاعتماد» كأنّ خطّةً تتبعه.
  if (hasEmergency) return "فيها علامةٌ طارئة — تُحفظ موقّعةً وتوثّق الإحالةَ في الخطوة التالية، ولا خطّةَ علاجية لهذه المعاينة.";
  if (hasRedFlag) return "فيها علامةٌ حمراء — تُحفظ موقّعةً وتُرسلها للاعتماد في الخطوة التالية، ولا يكتب Bionic AI قبل الاعتماد.";
  if (!j || j.status === "cancelled") return `تُحفظ المعاينة موقّعةً باسمك — «${AI_NOT_USED_LABEL}»، ولا خطّةَ تلقائية (تُطلب من بطاقة المعاينة إن شئت).`;
  if (j.status === "needs_answers") return "تُحفظ موقّعةً، ويعود Bionic AI بأسئلته على بطاقة المعاينة (لم تُرسَل أجوبتُك بعد).";
  if (s?.stale) return "عدّلتَ الاستمارة بعد Bionic AI — تُحفظ موقّعةً ويكتب Bionic AI خطّتَه من جديد على المعاينة الموقّعة.";
  if (j.status === "succeeded" && s?.proposal) return "تُحفظ موقّعةً وتُرسَل خطّةُ Bionic AI المقترحة إلى المعتمِد (سليم أو المالك) ليراجعها.";
  if (j.status === "queued" || j.status === "running") return "تُحفظ موقّعةً، ويُكمل Bionic AI في الخادم ثمّ يرسل خطّتَه إلى المعتمِد — تستطيع الخروج.";
  if (j.status === "needs_exam_revision" || j.status === "failed") return "تُحفظ موقّعةً بلا خطّةٍ من Bionic AI (رأيُه أو سببُ توقّفه أعلاه) — تُكتب الخطّةُ يدوياً أو تُطلب لاحقاً.";
  return "تُحفظ المعاينة موقّعةً باسمك.";
}

/** **ما وقع بعد التوقيع** (`agent` في ردّ التوقيع) — وصفُ الإشعار. */
export function signedAgentToast(agent: string | null | undefined, reason?: string | null): string | null {
  switch (agent) {
    case "adopted": return "وأُرسلت خطّةُ Bionic AI إلى المعتمِد «بانتظار الاعتماد».";
    case "continuing": return "ويُكمل Bionic AI في الخادم — تصل خطّتُه إلى المعتمِد حين ينتهي.";
    case "queued": return "ويكتب Bionic AI خطّتَه على المعاينة الموقّعة — تجد حالَه على بطاقتها.";
    case "decided": return `ولن يكتب Bionic AI خطّة${reason ? `: ${reason}` : " — رأيُه على بطاقة المعاينة"}.`;
    case "skipped": return reason ? `ولم يبدأ Bionic AI: ${reason}` : null;
    case "none": return `«${AI_NOT_USED_LABEL}».`;
    default: return null;
  }
}

/** شهرُ بغداد الحاليّ `YYYY-MM` (+٣ ثابتة كبقيّة التطبيق). */
export function baghdadMonthNow(now = new Date()): string {
  const d = new Date(now.getTime() + 3 * 3600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
/** الدولارُ بأرقامٍ لاتينية ومنزلتين (المالك يقرأ فاتورةَ Anthropic بها). */
export const usd = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `$${n.toFixed(2)}`);
/** رموزٌ بالآلاف («٣٢٫٥ ألف»). */
export const kTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

/** **حالُ وظيفة المسوّدة بالعربية** — نجاحُها اقتراحٌ لا خطّةٌ محفوظة (لا «بانتظار الاعتماد» قبل التوقيع). */
export function draftJobStatusLabel(job: Pick<OpusJobView, "status">): string {
  if (job.status === "succeeded") return "اقترح خطّة — تُرسَل للاعتماد بعد التوقيع";
  if (job.status === "needs_answers") return "ينتظر جوابك";
  return JOB_STATUS_LABELS[job.status];
}
