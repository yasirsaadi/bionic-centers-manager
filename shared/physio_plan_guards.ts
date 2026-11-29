// **ثلاثةُ قيودٍ على تنفيذ خطط العلاج الطبيعي** (§4.hi — قراراتُ المالك ٢٠٢٦-١١-٢٩: OQ-1 «اعمل بتوصيتك»، والثغرتان ١ و٣ «نعم»). قواعدُ صرفة
// يقرؤها الخادمُ والواجهةُ معاً — فالشاشةُ تقول ما يحكم به الحفظ بحرفه.
//
//  ١. **جهازٌ تمنعه معاينةٌ أحدث لا يُعلَّم «نُفّذ»** في خطّة Bionic AI حتى تُعدَّل (`device_forbidden_now`).
//  ٢. **خطّةٌ يدوية لا تبدأ ولا تُنفَّذ** والمريضُ له خطّةُ Bionic AI معتمَدة — إلّا بسماحٍ مكتوب من المسؤول أو المشرف العام (`parallel_opus_plan_active`).
//  ٣. **ورقةُ تمارين البيت لخطّة Bionic AI** لحامل جزء «التمارين» (المُسنَد وبديلُه المعتمَد النافذ) وللمعتمِد وحدهم.
//
// **وليست منها زيارةُ الاستقبال** (الثغرةُ ٢): قرارُ المالك «عدد الجلسات لدينا مرتبط بالدفعات المالية فلا تخربط هذا النظام» — لا يُمسّ.
import { AI_BRAND } from "./ai_brand";

// ══ ١. جهازٌ ممنوعٌ الآن ══════════════════════════════════════════════════════════════════════════════
export const DEVICE_FORBIDDEN_NOW_CODE = "device_forbidden_now";
/** مَن يصلح الخطّة — المعتمِدُ وحده يعدّل خطّة Bionic AI (نسخةٌ جديدة بلا الجهاز، أو «أعِده إلى Bionic AI»). */
export const DEVICE_FORBIDDEN_FIX_TEXT = "يعدّل الخطّةَ المسؤولُ أو المشرفُ العام (نسخةٌ جديدة بلا هذا الجهاز) — وحتى ذلك يُعلَّم «لم يُنفَّذ» بسببه";
/** رسالةُ الرفض — باسم الجهاز وسببه من المعاينة. */
export const deviceForbiddenNowText = (list: readonly { nameAr: string; reasonAr: string }[]): string =>
  `معاينةٌ أحدث تمنع ${list.map((f) => `«${f.nameAr}» (${f.reasonAr})`).join(" و")} — لا يُعلَّم «نُفّذ». ${DEVICE_FORBIDDEN_FIX_TEXT}.`;
/** سببُ «لم يُنفَّذ» الذي يُملأ افتراضاً في الشاشة — يُعدَّل. */
export const deviceForbiddenNote = (reasonAr: string): string => `ممنوعٌ بمعاينةٍ أحدث: ${reasonAr}`.slice(0, 500);
/** **البنودُ المعلَّمة «نُفّذ» وجهازُها ممنوعٌ الآن** — قاعدةٌ واحدة للخادم والشاشة. */
export function forbiddenDoneItems<T extends { deviceId: number; done: boolean }>(items: readonly T[],
  codeOf: (deviceId: number) => string | null | undefined, forbidden: readonly { deviceCode: string }[]): T[] {
  const banned = new Set(forbidden.map((f) => f.deviceCode));
  return items.filter((i) => i.done && banned.has(String(codeOf(i.deviceId) ?? "")));
}

// ══ ٢. خطّةٌ يدويةٌ موازية ═════════════════════════════════════════════════════════════════════════════
export const PARALLEL_OPUS_CODE = "parallel_opus_plan_active";
export const PARALLEL_REASON_MAX = 1000;
/** ما يقف بلا سماح: «بدء العلاج» و«اعتماد» وتنفيذُ الجلسات — والمسوّدةُ تُكتب وتُعدَّل وتُرسَل للاعتماد كما كانت. */
export const parallelBlockedText = (opusTitle: string | null): string =>
  `لهذا المريض خطّةُ ${AI_BRAND} معتمَدة${opusTitle ? ` («${opusTitle}»)` : ""} — لا تبدأ خطّةٌ يدوية ولا تُنفَّذ جلساتُها بجانبها `
  + `حتى تُوقَف تلك أو تتخرّج، أو يسمح بها المسؤولُ أو المشرفُ العام بسببٍ مكتوب`;
/** سببُ السماح: إلزاميٌّ ومكتوب. */
export function parallelReasonError(raw: unknown): string | null {
  const r = typeof raw === "string" ? raw.trim() : "";
  if (r.length < 3) return "اكتب سببَ السماح بخطّةٍ يدويةٍ موازية";
  if (r.length > PARALLEL_REASON_MAX) return `السببُ حتى ${PARALLEL_REASON_MAX} حرف`;
  return null;
}

// ══ ٣. ورقةُ تمارين البيت لخطّة Bionic AI ══════════════════════════════════════════════════════════════
export const HOME_SHEET_OPUS_HOLDERS_CODE = "home_sheet_exercise_holders_only";
/**
 * **مَن يطبع الورقةَ ويرسلها** لخطّة Bionic AI: المعتمِد (المسؤولُ أو المشرفُ العام)، أو حاملُ جزء «التمارين» اليوم (`partHoldersOf` — المُسنَدُ المؤهَّل
 * وبديلُه المعتمَد النافذ). واليدويةُ بقاعدتها القديمة (لا تمرّ هنا).
 */
export function homeSheetOpusAccess(p: { approver: boolean; userId: number | null; exerciseHolderIds: readonly number[]; exerciseHolderNames: readonly string[];
  /** هل في الخطّة جزءُ «تمارين» أصلاً (`partsOfPlanTx`) — بلاه لا «بانتظار الإسناد» بل «لا تمارين». الافتراضُ: نعم. */
  exercisePart?: boolean }):
  { ok: boolean; reasonAr: string | null } {
  if (p.approver) return { ok: true, reasonAr: null };
  if (p.userId != null && p.exerciseHolderIds.includes(p.userId)) return { ok: true, reasonAr: null };
  if (p.exercisePart === false) {
    return { ok: false, reasonAr: `خطّةُ ${AI_BRAND} هذه بلا جزء «تمارين» — ورقةُ تمارين البيت لها يطبعها ويرسلها المسؤولُ أو المشرفُ العام وحدهما` };
  }
  const who = p.exerciseHolderNames.length ? p.exerciseHolderNames.join(" أو ") : null;
  return { ok: false, reasonAr: who
    ? `ورقةُ تمارين البيت لخطّة ${AI_BRAND} يطبعها ويرسلها حاملُ جزء «التمارين» (${who}) أو المسؤولُ أو المشرفُ العام`
    : `ورقةُ تمارين البيت لخطّة ${AI_BRAND}: جزءُ «التمارين» بلا حاملٍ اليوم (بانتظار الإسناد أو بديلٍ معتمَد) — يطبعها ويرسلها المسؤولُ أو المشرفُ العام حتى يُسنَد` };
}
