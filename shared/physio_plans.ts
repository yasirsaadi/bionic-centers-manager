// **خطّةُ العلاج الطبيعي للمريض واعتمادُها** (ترحيل ١٠٩، §4.cm — المرحلةُ الثالثة، ٢٠٢٦-١٠-٠٧).
//
// قراراتُ المالك:
//   • الأخصائيُّ يكتب الخطّةَ من بروتوكول المكتبة (تمتلئ منه) ويعدّلها لهذا المريض — **والأجهزةُ المتوفّرة في فرعه وحدها**.
//   • **مسوّدةٌ لا يُنفّذها أحد** حتى تبدأ. **ويبدؤها كاتبُها بنفسه على أيّ بروتوكولٍ أو بلا بروتوكول** (§4.do — قرارُ المالك ٢٠٢٦-١٠-١١:
//     «تعديلُ أيّ خطّةٍ من الأخصائيّ لا يحتاج اعتمادَ سليم ليبدأ، وإنّما اطّلاعَه أنّ الأخصائيّ عدّل أو أضاف خطّةً للمريض فلان — كن مرناً»)،
//     والمشرفُ يُنبَّه ويراجعها بعدها. (وكان قبلها على بروتوكولٍ اعتمده المشرف وحده — §4.cz.) والمسؤولُ والمشرفُ يعتمدان كما كانا.
//   • **بروتوكولٌ غيرُ معتمَد يُبنى عليه** بشارةٍ ظاهرة «بروتوكول غير معتمد بعد» — للعلم لا للمنع.
//   • **تعديلُ المعتمَدة بيد الأخصائيّ لا يوقفها**: تبقى تُنفَّذ وتعود «بانتظار مراجعة المشرف». والمنفّذُ (معالج · تقنيّ · مدرّب) يرى ولا يعدّل.
//   • **الخططُ القديمة** (`treatment_plans`) تبقى للقراءة في التبويب نفسِه.
import { adjunctTurn, planLineUse, canApproveProtocols, canConsultProtocols, canReadProtocols, canWritePatientPlans, type ProtocolSessionLike } from "./physio_protocols";
import { hasAnyRole, hasRole, PHYSIO_ROLES } from "./user_roles";
import { isScheduled } from "./physio_device_settings";
import { deviceLineKey } from "./physio_device_variant";
import { CP_CHILD_EXERCISES, EXERCISES_WITH_DEVICES } from "./pricing";

export const PLAN_STATUSES = ["draft", "pending", "approved", "returned", "stopped", "graduated"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  draft: "مسوّدة",
  pending: "بانتظار الاعتماد",
  approved: "معتمَدة",
  returned: "أُعيدت بملاحظة",
  stopped: "موقوفة",
  //  §4.cp — القرارُ ٤: أنهى علاجَه بتحقّق أهدافه، منفصلةٌ عن «موقوفة» (انقطع).
  graduated: "تخرّج",
};
export const PLAN_STATUS_LABELS_EN: Record<PlanStatus, string> = {
  draft: "Draft",
  pending: "Pending approval",
  approved: "Approved",
  returned: "Returned with a note",
  stopped: "Stopped",
  graduated: "Graduated",
};

/** النصوصُ ذاتُ النسختين — والإنكليزيةُ في `<field>En`. */
export const PLAN_TEXT_FIELDS = ["goals", "exercises", "precautions", "notes"] as const;

/** **يكتب ويعدّل ويُسند ويوقف**: الأخصائيُّ والمشرفُ العام والمسؤول — ويعدّل نسخةَ المريض من البروتوكول كلَّها (§4.dd). */
export const canWritePlans = (s: ProtocolSessionLike | null | undefined): boolean => canWritePatientPlans(s);
/** **يعتمد ويعيد**: المسؤولُ والمشرفُ العام. */
export const canApprovePlans = (s: ProtocolSessionLike | null | undefined): boolean => canApproveProtocols(s);
/** **يحذف الخطّةَ ويغيّر نوعَها**: كاتبُها — الأخصائيُّ والمشرفُ العام والمسؤول (طلبُ المالك ٢٠٢٦-١٠-١٥: «مثل مصطفى وسارة»، وكانا
 *  للمشرف والمسؤول حصراً منذ ٢٠٢٦-١٠-٠٧). والمنفّذُ (معالجٌ · فنّيّ · مدرّب) لا؛ وخطّةٌ لها جلساتٌ أو تقييماتٌ لا تُحذف بيد أحد (§4.eh). */
export const canDeletePlans = (s: ProtocolSessionLike | null | undefined): boolean => canWritePlans(s);
/** **يقرأ** الخطط: مَن يقرأ المكتبة. */
export const canReadPlans = (s: ProtocolSessionLike | null | undefined): boolean => canReadProtocols(s);

/**
 * **الاستقبالُ يعرض الخطّةَ ويطبعها** (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.hj التكملة ٢): «هو مَن سيعطي الخطّةَ مطبوعةً للكادر من جهة وللمريض من جهة».
 * قارئُ طباعةٍ وحدها: يفتح الخطّةَ المعتمَدة (والموقوفةَ والمتخرّجة) في نطاق فروعه، ويطبع ورقتَي الأجهزة والتمارين والخطّةَ كاملةً وورقةَ البيت —
 * **ولا يكتب شيئاً** (لا اعتمادَ ولا تعديلَ ولا تنفيذَ ولا إسنادَ ولا إقرارَ ولا تلغرام ولا حذف)، ولا يرى المقترحةَ قبل اعتمادها.
 * ومَن يقرأ الخطط أصلاً (`canReadPlans`) بقاعدته — فلا تضيق صلاحيةُ استقبالٍ يحمل دوراً من القسم.
 */
export const canPrintPlansOnly = (s: ProtocolSessionLike | null | undefined): boolean => !!s && !canReadPlans(s) && hasRole(s, "reception");
/**
 * **يطبع أوراقَ الخطّة المعتمَدة للكادر والمريض** — ورقتا الأجهزة والتمارين، والخطّةُ كاملةً للمعالج، وورقةُ البيت لخطّة Bionic AI — بلا أن يحمل جزءاً:
 * الاستقبالُ (`canPrintPlansOnly`) ومديرُ الفرع (يقرأ الخطط أصلاً — مستشير). وطباعتُه سجلٌّ لا إقرار.
 */
export const canPrintPlanSheets = (s: ProtocolSessionLike | null | undefined): boolean => canPrintPlansOnly(s) || (canReadPlans(s) && hasRole(s, "branch_manager"));
/** ما يُردّ به كلُّ بابٍ آخر على قارئ الطباعة (٤٠٣ `plan_print_only`). */
export const PRINT_ONLY_TEXT = "الاستقبالُ يعرض الخطّةَ المعتمَدة ويطبعها وحدهما — لا يعدّل ولا يعتمد ولا ينفّذ";
/** **يفتح الخطّة**: قارئُ الخطط، أو قارئُ الطباعة (`canPrintPlansOnly`). */
export const canViewPlans = (s: ProtocolSessionLike | null | undefined): boolean => canReadPlans(s) || canPrintPlansOnly(s);

/** **المنفّذُ يرى المعتمَدة والموقوفة وحدهما** — المسوّدةُ لم تُقرَّر بعد فلا تُنفَّذ. والمستشيرُ (الطبيبُ ومديرُ الفرع) يرى كلَّ شيء. */
export function planVisibleTo(s: ProtocolSessionLike | null | undefined, status: string): boolean {
  if (!canViewPlans(s)) return false;
  return canConsultProtocols(s) || status === "approved" || status === "stopped" || status === "graduated";
}

/** يُعدَّل ما لم يُوقَف. */
/** **خطّةٌ منتهية** — موقوفةٌ أو متخرّجة: لا تُعدَّل ولا تُسنَد ولا يُغيَّر نوعُها ولا تُقيَّم. */
export const isPlanClosed = (status: string): boolean => status === "stopped" || status === "graduated";
export const isPlanEditable = (status: string): boolean => !isPlanClosed(status);

/**
 * **الحالةُ بعد التعديل**: كلُّ حالةٍ تبقى كما هي — **والمعتمَدةُ تبقى تُنفَّذ بيد أيّ كاتب** (§4.do — «لا تحتاج اعتمادَ سليم»)؛ والمراجعةُ
 * (`awaiting`) والتنبيهُ يقرّرهما الخادم. والمعاملان باقيان لمَن يستدعيها — لم يعودا يغيّران شيئاً.
 */
export function planStatusAfterEdit(current: PlanStatus, _editor?: ProtocolSessionLike | null, _protocolStatus?: string | null): PlanStatus {
  return current;
}

// ══ الأخصائيُّ يبدأ خطّته بنفسه، والمشرفُ يراجعها بعدها (ترحيل ١٢٠، §4.cz — وعلى أيّ بروتوكول منذ §4.do) ═══════════════════════
//   • **«بدء العلاج»** لكاتب الخطّة من المسوّدة أو المُعادة أو المنتظِرة — فتنزل في ملفّ المريض وتُنفَّذ في الحال، **على أيّ بروتوكولٍ أو بلا
//     بروتوكول** (§4.do — قرارُ المالك ٢٠٢٦-١٠-١١). وكانت قبلها على بروتوكولٍ معتمَد وحده («الأفضل أن يعتمدها سليم ثمّ تبدأ» — تغيّر).
//   • **ويُنبَّه المشرفُ والمسؤول** «خطّةٌ جديدة بدأت — للمراجعة» باسم المريض وكاتبها وما تختلف به عن البروتوكول، فيراجع: يوافق، أو يعدّل،
//     أو يوقف، أو يستبدل نوعَها، أو يحذف.
//   • **ويُنبَّه كاتبُ الخطّة بكلّ ما فعله المشرفُ بها** — موافقةً وتعديلاً وإيقافاً واستبدالاً وحذفاً.
//   • **وتعديلُ الأخصائيّ خطّتَه المعتمَدة** لا يوقف العلاج: تبقى معتمَدةً وتعود «بانتظار مراجعة المشرف»، ويُنبَّه المشرفُ باسم مَن عدّل.
export const PLAN_REVIEW_STATES = ["awaiting", "reviewed"] as const;
export type PlanReviewState = (typeof PLAN_REVIEW_STATES)[number];
export const PLAN_REVIEW_LABELS: Record<PlanReviewState, string> = { awaiting: "بانتظار مراجعة المشرف", reviewed: "راجعها المشرف" };
export const PLAN_REVIEW_LABELS_EN: Record<PlanReviewState, string> = { awaiting: "Awaiting supervisor review", reviewed: "Reviewed by the supervisor" };

/** **يبدأها كاتبُها بنفسه**: من المسوّدة أو المُعادة أو المنتظِرة — على أيّ بروتوكول (§4.do). */
export const canSelfActivate = (status: string, _protocolStatus?: string | null): boolean =>
  status === "draft" || status === "returned" || status === "pending";
/** **يراجعها المشرف**: معتمَدةٌ بدأها كاتبُها وتنتظر نظرتَه. */
export const canReviewFrom = (status: string, reviewStatus: string | null | undefined): boolean =>
  status === "approved" && reviewStatus === "awaiting";
export const ALREADY_STARTED = "الخطّةُ بدأت من قبل أو انتهت";

export const canSubmitFrom = (status: string): boolean => status === "draft" || status === "returned";
/** يعتمد المعتمِدُ ما لم يُعتمَد بعد — مسوّدةً أو منتظِرةً أو مُعادة. */
export const canApproveFrom = (status: string): boolean => status === "draft" || status === "pending" || status === "returned";
export const canReturnFrom = (status: string): boolean => status === "pending";

/** **يُسنَد إليه**: أدوارُ القسم الأربعة (الأخصائيُّ قد ينفّذ بنفسه). */
export const isPlanAssigneeRole = (u: { role?: string | null; extraRoles?: unknown; roles?: unknown } | null | undefined): boolean =>
  hasAnyRole(u, PHYSIO_ROLES);

export const PLAN_NOT_FOUND = "الخطّة غير موجودة";
export const UNAPPROVED_PROTOCOL_BADGE = "بروتوكول غير معتمد بعد";

// ══ التنفيذ — المرحلةُ الرابعة (ترحيل ١١١، §4.cn — قراراتُ المالك ٢٠٢٦-١٠-٠٧) ═════════════════════════════
//   ١. **ينفّذ أيُّ منفّذٍ من القسم في فرع الخطّة**، والمسنَدُ هو الافتراضيّ في «جلسات اليوم» — فغيابُ المعالج لا يُرجع المريض.
//   ٢. **«إنهاء الجلسة» يكتب زيارةَ جلسة العلاج الطبيعي** (فتُخصم من جلساته المدفوعة) — فلا تُسجَّل الجلسةُ مرّتين.
//   ٣. **العدّاداتُ من التنفيذ لكلّ فرعٍ من يومٍ يختاره المسؤول** (`branches.physio_counts_from`) ويُقفَل الإدخالُ اليدويّ من يومها؛
//      وقبله يعملان معاً فيُقارَن الرقمان. واليومُ يُختار من الغد فصاعداً — فلا يُجمع يدويٌّ وتنفيذٌ في يومٍ واحد.
//   ٤. **بندُ الإبر الجافة لا يُعلَّم «نُفّذ» إلّا بيد حامل «يطبّق الإبر الجافة»**.
//   ٥. **«ملاحظة للأخصائيّ» تنبيهٌ لكاتب الخطّة**، وصفحةٌ تجمع الجلسات التي اختلفت عن الخطّة.
//   والمنفّذُ لا يضيف جهازاً ولا يحذف بنداً — يسجّل ما حدث، والتعديلُ للأخصائيّ.

/** **ينفّذ**: أدوارُ القسم الأربعة، والمسؤولُ والمشرفُ العام. والفرعُ يُفحَص في الخادم. */
export const canExecutePlans = (s: ProtocolSessionLike | null | undefined): boolean =>
  hasAnyRole(s, PHYSIO_ROLES) || canApprovePlans(s);

/** يُلغي جلسةً نُفّذت خطأً (يُرجع الزيارةَ والعدّاد): المسؤولُ والمشرفُ العام. */
export const canCancelSessions = (s: ProtocolSessionLike | null | undefined): boolean => canApprovePlans(s);

export interface ExecutionItemInput { deviceId: number; done: boolean; minutes: number | null; note: string | null;
  /** ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز؛ الغائبُ السطرُ الوحيد. البندُ يُعرف بـ`deviceLineKey(deviceId, variantKey)`. */
  variantKey?: string }
/** مفتاحُ البند أو السطر (§4.is) — `String(deviceId)` للسطر الوحيد، فالأرقامُ القديمة مفاتيحُ صحيحة. */
export const lineKeyOf = (x: { deviceId: number | string; variantKey?: string | null }): string => deviceLineKey(Number(x.deviceId), x.variantKey);

/**
 * **البنودُ هي بنودُ الخطّة بأعيانها** — لا جهازَ زائد ولا بندَ ناقص ولا مكرَّر؛ وبندٌ واحدٌ نُفّذ على الأقلّ (جلسةٌ بلا شيءٍ نُفّذ لا تُخصم)؛
 * وما لم يُنفَّذ يقول لماذا؛ والإبرُ الجافة لحاملها وحده. يُرجع رسالةَ الخطأ أو `null`.
 */
export function executionItemsError(p: {
  planDeviceIds: number[]; items: ExecutionItemInput[]; needleDeviceId: number | null; canDryNeedle: boolean;
  /** §4.is — مفاتيحُ سطور الخطّة (`lineKeyOf`) حين يكون للجهاز أكثرُ من استعمال؛ وبلاها `planDeviceIds` كما كانت. */
  planLineKeys?: readonly string[];
  /** **المساعدون الذين ليس دورَهم هذه الجلسة** (ترحيل ١٢٢، §4.cx) — تركُهم ليس «لم يُنفَّذ» فلا يُطلب له سبب. أرقامٌ أو مفاتيحُ سطور. */
  offTurnDeviceIds?: readonly (number | string)[];
  /** §4.hc — جزءُ خطّة Bionic AI: «بندٌ منفّذ على الأقلّ» يُحسب مع التمارين (أو لا يُطلب في الإكمال) فيفحصه المُستدعي. والافتراضُ كما كان. */
  requireOneDone?: boolean;
}): string | null {
  const ids = p.items.map(lineKeyOf);
  if (new Set(ids).size !== ids.length) return "بندٌ مكرّر";
  const plan = new Set(p.planLineKeys ?? p.planDeviceIds.map(String));
  if (ids.length !== plan.size || ids.some((d) => !plan.has(d))) return "البنودُ بنودُ الخطّة بأعيانها — لا يُضاف جهازٌ ولا يُحذف بند";
  if (p.requireOneDone !== false && !p.items.some((i) => i.done)) return "لم يُعلَّم أيُّ بندٍ «نُفّذ» — لا جلسةَ تُسجَّل";
  const offTurn = new Set((p.offTurnDeviceIds ?? []).map(String));
  if (p.items.some((i) => !i.done && !offTurn.has(lineKeyOf(i)) && !(i.note ?? "").trim())) return "اكتب سببَ كلّ بندٍ لم يُنفَّذ";
  if (p.needleDeviceId != null && !p.canDryNeedle && p.items.some((i) => i.deviceId === p.needleDeviceId && i.done)) {
    return "بندُ الإبر الجافة يُعلَّم «نُفّذ» بيد حامل «يطبّق الإبر الجافة» وحده";
  }
  return null;
}

// ══ «بعد اكتمال جلسات الخطّة: زيارةُ الموجات الصادمة وحدها» (جوابُ سليم ٢٠٢٦-١٢-٠١ على السؤال الأوّل: «أ» — §4.hr) ══════════════════
//
// الشعاعيّ عشرُ جلساتٍ كلَّ ٥–١٠ أيّام لا تتّسع في كتلةٍ من ٢٤ × ٦ (نحو أربعة أسابيع). فما بقي منها **يُكمَل بعد انتهاء جلسات الخطّة بزياراتٍ
// للموجات وحدها** حتى يكتمل عددُها. فإذا بلغ عددُ جلسات الخطّة المسجَّلة عددَها الكلّيّ (`total_sessions`) وبقيت موجاتٌ صادمة دوريةٌ بعددٍ لم يكتمل (`shockwaveRemaining`):
// **كلُّ بندٍ غيرِ دوريّ «ليس دورَه»** بلا سببٍ يُطلب (كالمساعد الذي ليس دورَه) — ويُعلَّم «نُفّذ» إن نُفّذ فعلاً. والدوريُّ يُطلب حين يحين موعدُه كما كان.

export const AFTER_BLOCK_NOTE = "اكتملت جلساتُ الخطّة — زيارةُ الموجات الصادمة الباقية";

/**
 * **هل بقيت موجاتٌ صادمة** تُكمَل بعد اكتمال جلسات الخطّة — بنودُ الموجات الدورية **ذاتُ العدد المحدود** وحدها (مراجعةٌ مستقلّة):
 * بندٌ دوريٌّ آخر (الإبرُ والليزرُ الدوريّان) لا يفتح هذه الحال، وبندٌ بلا عدد (`times` فارغ) لا يكتمل أبداً فلا يُبقيها إلى الأبد.
 * `stateOf` ⟵ حالُ البند بتاريخ الجلسة (`scheduleState`).
 */
export function shockwaveRemaining<L extends { code?: string | null; everyDays?: number | null; times?: number | null }>(
  lines: readonly L[], stateOf: (l: L) => { complete: boolean; due: boolean },
): { remaining: boolean; dueNow: L[] } {
  const sw = lines.filter((l) => l.code === SHOCKWAVE_DEVICE_CODE && isScheduled(l) && l.times != null && Number(l.times) > 0);
  const open = sw.filter((l) => !stateOf(l).complete);
  return { remaining: open.length > 0, dueNow: open.filter((l) => stateOf(l).due) };
}

/**
 * **البنودُ غيرُ الدورية التي ليست دورَها بعد اكتمال جلسات الخطّة** ⟵ معرّفاتُ أجهزتها، أو `[]` قبل اكتمالها أو حين لا يبقى بندٌ دوريّ.
 * `sessionsBefore`: جلساتُ الخطّة غيرُ الملغاة قبل هذه. `scheduledRemaining`: بندٌ دوريّ لم يكتمل عددُه (`scheduleState(...).complete === false`).
 */
export function afterBlockOffDevices(
  lines: readonly { deviceId: number | string; everyDays?: number | null; times?: number | null }[],
  sessionsBefore: number, totalSessions: number | null | undefined, scheduledRemaining: boolean,
): number[] {
  if (!isAfterBlock(sessionsBefore, totalSessions, scheduledRemaining)) return [];
  return lines.filter((l) => !isScheduled(l)).map((l) => Number(l.deviceId));
}
/** §4.is — مثلُها بمفاتيح السطور: استعمالٌ دوريّ واستعمالٌ غيرُه للجهاز نفسِه لا يختلطان. */
export function afterBlockOffKeys(
  lines: readonly { deviceId: number | string; variantKey?: string | null; everyDays?: number | null; times?: number | null }[],
  sessionsBefore: number, totalSessions: number | null | undefined, scheduledRemaining: boolean,
): string[] {
  if (!isAfterBlock(sessionsBefore, totalSessions, scheduledRemaining)) return [];
  return lines.filter((l) => !isScheduled(l)).map(lineKeyOf);
}

/** **حالُ «بعد اكتمال الجلسات»** نفسُها — ولو لم يكن في الخطّة بندٌ غيرُ دوريّ (خطّةُ موجاتٍ بتمارين مراحل وحدها). */
export const isAfterBlock = (sessionsBefore: number, totalSessions: number | null | undefined, scheduledRemaining: boolean): boolean =>
  totalSessions != null && Number(totalSessions) > 0 && sessionsBefore >= Number(totalSessions) && scheduledRemaining;

// ══ «يومُ الموجات الصادمة لا يُعطى أيُّ جهازٍ حراريّ» (قرارُ سليم ٢٠٢٦-١٢-٠١، الخيارُ أ — §4.hr) ═══════════════════════════════
//
// الجهازُ الحراريّ: التيكار والكمادات الحارة والشمع والأشعة تحت الحمراء — قائمةُ «لا يستطيع أن يقول حارّ» نفسُها في المعاينة.
// والأمواجُ فوق الصوتية تُحجب معها بجواب سليم الثاني (٢٠٢٦-١٢-٠١ — «ب»). فإذا عُلّمت الموجاتُ «نُفّذ» في الجلسة — أو نُفّذت للمريض في جلسةٍ أخرى من اليوم نفسِه —
// **تُلغى علامةُ الأجهزة الحرارية تلقائياً ولا تُعلَّم**، وتُحفظ «ليس دورَها» بلا سبب (كالمساعد الذي ليس دورَه) — فلا تدخل «لم يُنفَّذ» ولا الانحرافات.

export const SHOCKWAVE_DEVICE_CODE = "shockwaves";
export const HEAT_DEVICE_CODES: readonly string[] = ["tecar", "hot_pack", "wax", "infrared"];
//  **والأمواجُ فوق الصوتية أيضاً** (جوابُ سليم ٢٠٢٦-١٢-٠١ على السؤال الثاني: «ب» — تُحجب يومَ الموجات وإن لم تكن حرارية).
export const ULTRASOUND_DEVICE_CODE = "ultrasound";
export const SHOCKWAVE_DAY_OFF_CODES: readonly string[] = [...HEAT_DEVICE_CODES, ULTRASOUND_DEVICE_CODE];
export const SHOCKWAVE_DAY_HEAT_NOTE = "يومُ الموجات الصادمة — لا جهازَ حراريّ ولا أمواجَ فوق صوتية";
export const HEAT_ON_SHOCKWAVE_DAY = "heat_on_shockwave_day";
export const HEAT_ON_SHOCKWAVE_DAY_ERROR = "يومُ الموجات الصادمة لا يُعطى فيه أيُّ جهازٍ حراريّ ولا أمواجٌ فوق صوتية (تيكار · كمادات حارة · شمع · أشعة تحت حمراء · أمواج فوق صوتية) — أزِل علامةَ «نُفّذ» عنه";
export const isHeatDevice = (code: string | null | undefined): boolean => HEAT_DEVICE_CODES.includes(String(code ?? ""));
/** ما يُحجب يومَ الموجات الصادمة: الحراريُّ والأمواجُ فوق الصوتية. */
export const isOffOnShockwaveDay = (code: string | null | undefined): boolean => SHOCKWAVE_DAY_OFF_CODES.includes(String(code ?? ""));

/**
 * **البنودُ المحجوبة في هذه الجلسة** (الحراريةُ والأمواجُ فوق الصوتية) ⟵ معرّفاتُ أجهزتها، أو `[]` حين لا موجاتٍ صادمةَ نُفّذت اليوم.
 * `shockwaveEarlierToday`: نُفّذت الموجاتُ للمريض في جلسةٍ أخرى (غير ملغاة) بتاريخ هذه الجلسة.
 */
export function heatOffOnShockwaveDay(
  lines: readonly { deviceId: number | string; code: string | null }[],
  items: readonly { deviceId: number; done: boolean }[],
  shockwaveEarlierToday = false,
): number[] {
  const codeOf = (id: number) => lines.find((l) => Number(l.deviceId) === Number(id))?.code;
  const today = shockwaveEarlierToday || items.some((i) => i.done && codeOf(i.deviceId) === SHOCKWAVE_DEVICE_CODE);
  return today ? lines.filter((l) => isOffOnShockwaveDay(l.code)).map((l) => Number(l.deviceId)) : [];
}

// ══ تعليمُ كلّ تمرينٍ في الجلسة (ترحيل ١٣٤ — «الطلب الثاني»، §4.dr) ═══════════════════════════════════════════════════════
//
// قرارُ المالك (§4.cx): «ضع شيئاً عالمياً وستاندرد» — تمارينُ مرحلة الخطّة الحالية في «إنهاء الجلسة»، **كلُّها «نُفّذ» افتراضاً، ويُلغى ما لم يُنفَّذ بسبب**.

export interface ExerciseItemInput { exerciseId: number; done: boolean; note: string | null }

/**
 * **مرحلةُ هذه الجلسة** — بنطاقات جلسات المراحل (`sessionFrom`–`sessionTo`، §4.dd): التي تحوي رقمَ الجلسة؛ وبعد آخر نطاقٍ الأخيرةُ ذاتُ النطاق؛
 * وبلا نطاقاتٍ الأولى. ⟵ موضعُ المرحلة أو `null` لخطّةٍ بلا مراحل. والمعالجُ يختار غيرَها إن كان مريضُه في مرحلةٍ أخرى.
 */
export function phaseForSession(phases: readonly { position: number; sessionFrom?: number | null; sessionTo?: number | null }[], sessionNumber: number): number | null {
  if (!phases.length) return null;
  const sorted = [...phases].sort((a, b) => a.position - b.position);
  const ranged = sorted.filter((p) => p.sessionFrom != null || p.sessionTo != null);
  const hit = ranged.find((p) => (p.sessionFrom ?? 1) <= sessionNumber && sessionNumber <= (p.sessionTo ?? Number.MAX_SAFE_INTEGER));
  if (hit) return hit.position;
  if (ranged.length) {
    const last = ranged.reduce((a, b) => ((b.sessionTo ?? 0) >= (a.sessionTo ?? 0) ? b : a));
    if (sessionNumber > (last.sessionTo ?? 0)) return last.position;
    return ranged[0].position;
  }
  return sorted[0].position;
}

/** **تمارينُ الجلسة هي تمارينُ المرحلة بأعيانها** — لا زائد ولا ناقص ولا مكرّر، وما لم يُنفَّذ يقول لماذا. ⟵ رسالةُ الخطأ أو `null`. */
export function exerciseItemsError(p: { phaseExerciseIds: readonly number[]; items: readonly ExerciseItemInput[] }): string | null {
  const ids = p.items.map((i) => i.exerciseId);
  if (new Set(ids).size !== ids.length) return "تمرينٌ مكرّر";
  const phase = new Set(p.phaseExerciseIds);
  if (ids.length !== phase.size || ids.some((d) => !phase.has(d))) return "التمارينُ تمارينُ المرحلة بأعيانها — لا يُضاف تمرينٌ ولا يُحذف";
  if (p.items.some((i) => !i.done && !(i.note ?? "").trim())) return "اكتب سببَ كلّ تمرينٍ لم يُنفَّذ";
  return null;
}

/**
 * **بندُ «تمارين» وتمارينُه يقولان الشيءَ نفسَه** (§4.dr — ملاحظةُ المراجعة على #622): البندُ «لم يُنفَّذ» (أو ليس دورَه) ⟵ لا تُعلَّم تمارينُه
 * (الشاشةُ لا ترسلها، وسببُه في البند)؛ والبندُ «نُفّذ» وتمارينُه كلُّها «لم يُنفَّذ» ⟵ تناقضٌ يُكتب «نُفّذ» في الزيارة والعدّاد. و`null` = لا بندَ تمارين في الخطّة.
 */
export function exerciseDeviceError(p: { deviceDone: boolean | null; items: readonly ExerciseItemInput[] }): string | null {
  if (p.deviceDone === null || p.items.length === 0) return null;
  if (!p.deviceDone) return "بندُ «تمارين» لم يُنفَّذ — فلا تُعلَّم تمارينُه";
  if (p.items.every((x) => !x.done)) return "لم يُنفَّذ أيُّ تمرين — أزل علامةَ بند «تمارين» واكتب سببه";
  return null;
}

/** رمزُ بند «تمارين» بين أجهزة الخطّة (`devices.code`). */
export const EXERCISE_DEVICE_CODE = "exercise";

/** **مرحلةُ الجلسة الافتراضية تغيّرت تحت يد المعالج** — جلسةٌ سُجّلت للخطّة بعد أن فتح النافذة (§4.dr). */
export const PHASE_MOVED = "سُجّلت جلسةٌ لهذه الخطّة قبل لحظات فتغيّرت مرحلةُ هذه الجلسة — أُعيد تحميلُ تمارينها، راجعها واحفظ";

/**
 * **نوعُ العلاج في زيارة الجلسة** — من البنود المنفّذة، بقائمة «تسجيل زيارة جلسة علاج طبيعي» نفسِها.
 *
 * و**«تمارين مع أجهزة»** (§4.ft) لمن اشتراها وحده (`boughtByType` — `resolvePurchasedSessions().byType`):
 * جلسةٌ فيها التمرينُ وجهازٌ معاً تُعدّ عليها، وجلسةُ تمارينَ وحدها أو أجهزةٍ وحدها تُعدّ عليها **ما لم يشترِ ذلك النوعَ بعينه**
 * — فلا يبقى «باقٍ» على ما اشتراه وجلساتُه تُعدّ على نوعٍ لم يشترِه. ومَن لم يشترِها فقاعدتُه كما كانت حرفاً.
 *
 * و**«تمارين CP للأطفال»** (§4.fu) بالقاعدة نفسِها: طفلٌ اشتراها ولم يشترِ نوعَ البنود بعينه تُعدّ جلستُه عليها.
 * والروبوتُ والإبرُ كما كانا لكلّ أحد.
 */
export function sessionTreatmentType(doneCodes: readonly string[], boughtByType: Readonly<Record<string, number>> = {}): string {
  if (doneCodes.includes("robotik")) return "روبوت";
  const withDevice = doneCodes.some((c) => c !== "exercise" && c !== "needle");
  const base = withDevice ? "أجهزة علاج طبيعي" : doneCodes.includes("needle") ? "أبر صينية" : "تمارين تأهيلية";
  if (base === "أبر صينية") return base;
  const bought = (t: string) => (boughtByType[t] ?? 0) > 0;
  if (bought(EXERCISES_WITH_DEVICES) && withDevice && doneCodes.includes("exercise")) return EXERCISES_WITH_DEVICES;
  if (bought(base)) return base;
  if (bought(EXERCISES_WITH_DEVICES)) return EXERCISES_WITH_DEVICES;
  if (bought(CP_CHILD_EXERCISES)) return CP_CHILD_EXERCISES;
  return base;
}

/** هل تُكتب جلسةُ هذا اليوم في عدّادات الأجهزة؟ من يوم القفل فصاعداً وحده. */
export const countsFromExecution = (countsFrom: string | null | undefined, sessionDate: string): boolean =>
  Boolean(countsFrom) && sessionDate >= String(countsFrom);

/** يومُ القفل من الغد فصاعداً — فلا يجتمع في يومٍ واحد يدويٌّ وتنفيذ. `null` يرفع القفل. */
export function countsFromError(date: string | null, today: string): string | null {
  if (date === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "اختر تاريخاً صحيحاً";
  if (date <= today) return "يُختار يومُ القفل من الغد فصاعداً — اليومُ وما قبله بقيا يدويّين";
  return null;
}

export const MANUAL_COUNTS_LOCKED_ERROR = "عدّاداتُ هذا الفرع تُحسب من تنفيذ خطط العلاج الطبيعي من هذا اليوم — الإدخالُ اليدويّ مقفل";

// ══ «اقترح خطّة» بالمساعد (§4.co — المرحلةُ الخامسة، ٢٠٢٦-١٠-٠٨) ═══════════════════════════════════════════════
//
// قراراتُ المالك (الأربعُ «توصيتك»):
//   ١. **يختار البروتوكولَ ويعدّله لهذا المريض داخل حدوده** — والخادمُ يتحقّق من كلّ تعديل: **يحذف جهازاً بسبب**، **ويُنقص** الدقائقَ أو الجرعة
//      ولا يزيدها على البروتوكول، **ويكتب ملاحظاتٍ لهذا المريض**. ولا يضيف جهازاً، ولا يختار بروتوكولاً من خارج المكتبة. وما خالف يُرفض ويُقال.
//   ٢. **يقترح من المسوّدات أيضاً** بشارة «بروتوكول غير معتمد بعد» — كاختيار الأخصائيّ اليدويّ اليوم.
//   ٣. **لكاتبي الخطط وحدهم** (الأخصائيّ · المشرف العام · المسؤول).
//   ٤. **حالةُ المريض من معاينة العلاج الطبيعي تلقائياً، وسطرٌ يكتبه الأخصائيّ** — وبلا معاينةٍ يصير السطرُ إلزامياً.
// والمساعدُ **لا يرسل للاعتماد ولا يعتمد**: القبولُ يفتح مسوّدةً يعدّلها الأخصائيّ ويرسلها كالعادة.

/** **يطلب الاقتراح**: كاتبو الخطط وحدهم (قرارُ المالك ٣). */
export const canSuggestPlans = (s: ProtocolSessionLike | null | undefined): boolean => canWritePlans(s);

const clipText = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

export interface SuggestionChoice { protocolId: number; reasonAr: string | null; reasonEn: string | null }

/** **اختيارُ البروتوكولات** — من المكتبة وحدها، بلا تكرار، ثلاثةٌ على الأكثر. ورقمٌ ليس في المكتبة يُسقَط. */
export function validateChoices(raw: unknown, libraryIds: Set<number>): SuggestionChoice[] {
  const list: any[] = Array.isArray((raw as any)?.choices) ? (raw as any).choices : [];
  const out: SuggestionChoice[] = [];
  for (const c of list) {
    const id = Number(c?.protocolId);
    if (!Number.isInteger(id) || !libraryIds.has(id) || out.some((o) => o.protocolId === id)) continue;
    out.push({ protocolId: id, reasonAr: clipText(c?.reasonAr, 500), reasonEn: clipText(c?.reasonEn, 500) });
    if (out.length === 3) break;
  }
  return out;
}

/** سطرُ جهازٍ يجوز في الخطّة: من البروتوكول، غيرُ «غير موصى به»، ومتوفّرٌ في فرعها — ما تمتلئ به الخطّةُ اليدويّةُ نفسُه. */
export interface AllowedLine { deviceId: number; minutes: number | null; nameAr: string; nameEn: string }
export interface PlanDose { sessionsPerWeek: number | null; durationWeeks: number | null; sessionMinutes: number | null }
export const DOSE_FIELDS = ["sessionsPerWeek", "durationWeeks", "sessionMinutes"] as const;
export type DoseField = (typeof DOSE_FIELDS)[number];
const DOSE_CAP: Record<DoseField, number> = { sessionsPerWeek: 7, durationWeeks: 52, sessionMinutes: 240 };
/** سقفُ دقائق جهازٍ لم تُكتب دقائقُه في البروتوكول. */
export const DEVICE_MINUTES_CAP = 60;

export type SuggestionChange =
  | { kind: "remove"; deviceId: number; nameAr: string; nameEn: string; reasonAr: string; reasonEn: string | null }
  | { kind: "minutes"; deviceId: number; nameAr: string; nameEn: string; from: number | null; to: number; reasonAr: string; reasonEn: string | null }
  | { kind: "dose"; field: DoseField; from: number | null; to: number; reasonAr: string; reasonEn: string | null };

export interface SuggestionResult {
  devices: { deviceId: number; minutes: number | null }[];
  dose: PlanDose;
  changes: SuggestionChange[];
  /** ما اقترحه المساعدُ خارج الحدود فرفضه الخادم — يُعرض للأخصائيّ كما هو. */
  rejected: { what: string; whyAr: string }[];
  notesAr: string | null; notesEn: string | null;
  rationaleAr: string | null; rationaleEn: string | null;
}

/**
 * **تعديلاتُ المساعد على البروتوكول المختار** — يُبدأ من سطور البروتوكول الجائزة ودقائقها وجرعته، ثمّ يُقبل من اقتراحه ما كان داخل الحدود وحده:
 *   • **الحذف** لجهازٍ من السطور، بسببٍ مكتوب، ويبقى جهازٌ واحدٌ على الأقلّ.
 *   • **الدقائق** لجهازٍ باقٍ: عددٌ صحيح من ١ إلى دقائق البروتوكول (أو ٦٠ إن لم تُكتب)، غيرُ الحاليّة، بسبب.
 *   • **الجرعة**: من ١ إلى قيمة البروتوكول (أو السقف إن لم تُكتب)، غيرُ الحاليّة، بسبب.
 *   • **الإضافة** — جهازٌ من خارج السطور — تُرفض كلُّها.
 */
export function validateAdjustments(raw: unknown, allowed: AllowedLine[], dose: PlanDose): SuggestionResult {
  const r: any = raw && typeof raw === "object" ? raw : {};
  const lineOf = new Map(allowed.map((l) => [l.deviceId, l]));
  const kept = new Map(allowed.map((l) => [l.deviceId, l.minutes]));
  const out: SuggestionResult = {
    devices: [], dose: { ...dose }, changes: [], rejected: [],
    notesAr: clipText(r.notesAr, 2000), notesEn: clipText(r.notesEn, 2000),
    rationaleAr: clipText(r.rationaleAr, 1500), rationaleEn: clipText(r.rationaleEn, 1500),
  };
  const nameOf = (id: number) => lineOf.get(id)?.nameAr ?? `#${id}`;
  for (const x of Array.isArray(r.remove) ? r.remove : []) {
    const id = Number(x?.deviceId);
    const reasonAr = clipText(x?.reasonAr, 500);
    if (!lineOf.has(id)) { out.rejected.push({ what: `حذف جهاز #${x?.deviceId}`, whyAr: "ليس من أجهزة البروتوكول المتاحة" }); continue; }
    if (!kept.has(id)) continue;
    if (!reasonAr) { out.rejected.push({ what: `حذف ${nameOf(id)}`, whyAr: "بلا سبب" }); continue; }
    if (kept.size === 1) { out.rejected.push({ what: `حذف ${nameOf(id)}`, whyAr: "لا تُحذف أجهزةُ الخطّة كلُّها" }); continue; }
    kept.delete(id);
    const l = lineOf.get(id)!;
    out.changes.push({ kind: "remove", deviceId: id, nameAr: l.nameAr, nameEn: l.nameEn, reasonAr, reasonEn: clipText(x?.reasonEn, 500) });
  }
  for (const x of Array.isArray(r.minutes) ? r.minutes : []) {
    const id = Number(x?.deviceId);
    const to = Number(x?.minutes);
    const reasonAr = clipText(x?.reasonAr, 500);
    const l = lineOf.get(id);
    if (!l || !kept.has(id)) { out.rejected.push({ what: `دقائق جهاز #${x?.deviceId}`, whyAr: "ليس من أجهزة الخطّة" }); continue; }
    const cap = l.minutes ?? DEVICE_MINUTES_CAP;
    if (!Number.isInteger(to) || to < 1 || to > cap) { out.rejected.push({ what: `${l.nameAr}: ${x?.minutes} د`, whyAr: `خارج الحدود (1–${cap})` }); continue; }
    if (to === kept.get(id)) continue;
    if (!reasonAr) { out.rejected.push({ what: `${l.nameAr}: ${to} د`, whyAr: "بلا سبب" }); continue; }
    out.changes.push({ kind: "minutes", deviceId: id, nameAr: l.nameAr, nameEn: l.nameEn, from: kept.get(id) ?? null, to, reasonAr, reasonEn: clipText(x?.reasonEn, 500) });
    kept.set(id, to);
  }
  for (const x of Array.isArray(r.dose) ? r.dose : []) {
    const field = x?.field as DoseField;
    const to = Number(x?.value);
    const reasonAr = clipText(x?.reasonAr, 500);
    if (!(DOSE_FIELDS as readonly string[]).includes(field)) { out.rejected.push({ what: `جرعة «${x?.field}»`, whyAr: "حقلٌ غيرُ معروف" }); continue; }
    const cap = dose[field] ?? DOSE_CAP[field];
    if (!Number.isInteger(to) || to < 1 || to > cap) { out.rejected.push({ what: `${field}: ${x?.value}`, whyAr: `خارج الحدود (1–${cap})` }); continue; }
    if (to === out.dose[field]) continue;
    if (!reasonAr) { out.rejected.push({ what: `${field}: ${to}`, whyAr: "بلا سبب" }); continue; }
    out.changes.push({ kind: "dose", field, from: out.dose[field], to, reasonAr, reasonEn: clipText(x?.reasonEn, 500) });
    out.dose[field] = to;
  }
  for (const x of Array.isArray(r.add) ? r.add : []) {
    out.rejected.push({ what: `إضافة جهاز #${x?.deviceId ?? "?"}`, whyAr: "لا يُضاف جهازٌ من خارج البروتوكول" });
  }
  out.devices = allowed.filter((l) => kept.has(l.deviceId)).map((l) => ({ deviceId: l.deviceId, minutes: kept.get(l.deviceId) ?? null }));
  return out;
}

/** نصُّ ردّ المساعد ⟵ كائن. يقبل نصّاً قبل `{` أو بعد `}` (والردُّ يبدأ بـ`{` مملوءاً). */
export function parseModelJson(text: string): Record<string, any> | null {
  const s = String(text ?? "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(s.slice(a, b + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/**
 * **المساعدُ في الجلسة القادمة** (ترحيل ١٢٢، §4.cx — قرارُ المالك: «يتناوب لأنّ جلساتنا ٥٠ دقيقة فقط»): المساعدون بترتيبهم في الخطّة،
 * ودورُ أحدهم بعدد الجلسات المسجَّلة قبلها (`adjunctTurn`)؛ والباقون «ليس دورَهم» — تركُهم ليس انحرافاً. والأساسيُّ في كلّ جلسة.
 * **والبندُ الدوريّ** (§4.dn) لا يدخل التناوب — يحكمه موعدُه.
 */
export function sessionAdjuncts(
  lines: readonly { deviceId: number; variantKey?: string | null; centreUse?: unknown; displayOrder?: number | null; everyDays?: number | null; visitsFrom?: number | null; visitsTo?: number | null }[],
  sessionsSoFar: number,
): { turnDeviceId: number | null; offTurnDeviceIds: number[]; outOfRange: { deviceId: number; note: string }[] } {
  const r = sessionAdjunctLines(lines, sessionsSoFar);
  const idOf = (k: string) => lines.find((l) => lineKeyOf(l) === k)!.deviceId;
  return { turnDeviceId: r.turnKey === null ? null : Number(idOf(r.turnKey)), offTurnDeviceIds: r.offTurnKeys.map((k) => Number(idOf(k))),
    outOfRange: r.outOfRange.map((o) => ({ deviceId: Number(idOf(o.key)), note: o.note })) };
}
/** §4.is — **القاعدةُ نفسُها بمفاتيح السطور** (`lineKeyOf`): استعمالان للجهاز نفسِه سطران في التناوب والنطاق — وبها يحكم التنفيذُ وشاشتُه. */
export function sessionAdjunctLines(
  lines: readonly { deviceId: number; variantKey?: string | null; centreUse?: unknown; displayOrder?: number | null; everyDays?: number | null; visitsFrom?: number | null; visitsTo?: number | null }[],
  sessionsSoFar: number,
): { turnKey: string | null; offTurnKeys: string[]; outOfRange: { key: string; note: string }[] } {
  //  §4.ia التكملة ٤ (التجربة ٣١) — **نطاقُ الاستعمال بالزيارات**: الجهازُ خارج نطاقه في هذه الزيارة (رقمُها ما قبلها + ١) «ليس دورَه» بملاحظةٍ تقوله،
  //  والمساعدون في نطاقهم وحدهم يتناوبون — بالقاعدة نفسِها التي يحسب بها `planSchedule` الورقة.
  const visit = Math.max(0, Math.trunc(sessionsSoFar)) + 1;
  const inRange = (l: (typeof lines)[number]) => (l.visitsFrom == null || visit >= l.visitsFrom) && (l.visitsTo == null || visit <= l.visitsTo);
  const outOfRange = lines.filter((l) => !inRange(l)).map((l) => ({ key: lineKeyOf(l), note: deviceRangeOffNote(l.visitsFrom ?? null, l.visitsTo ?? null) }));
  //  §4.dn — **البندُ الدوريّ خارجَ التناوب**: له موعدُه (`scheduleState`)، فلا يأخذ دوراً ولا يُحسب «ليس دورَه».
  const adj = lines.filter((l) => planLineUse(l.centreUse) === "adjunct" && !isScheduled(l) && inRange(l))
    .slice().sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)).map(lineKeyOf);
  //  التناوبُ بالسطر: `adjunctTurn` على ترتيب السطور لا على رقم الجهاز.
  const i = adjunctTurn(adj.map((_, j) => j), sessionsSoFar);
  const turnKey = i === null ? null : adj[i];
  return { turnKey, offTurnKeys: [...adj.filter((k) => k !== turnKey), ...outOfRange.map((x) => x.key)], outOfRange };
}
/**
 * **العلامةُ الافتراضية لبند الجلسة: «ليس دورَه»؟** — خارجَ نطاق الاستعمال دائماً (ولو حان موعدُ الدوريّ — مراجعةُ Codex على #869)،
 * ثمّ الدوريُّ بموعده، ثمّ زياراتُ ما بعد الخطّة، ثمّ المساعدُ الذي ليس دورَه. والمعالجُ يعلّم ما شاء بعدها كما كان.
 */
export function defaultOffTurn(x: { outOfRange: boolean; scheduled: boolean; due: boolean; afterBlock: boolean; adjunct: boolean; isTurn: boolean }): boolean {
  if (x.outOfRange) return true;
  if (x.scheduled) return !x.due;
  return x.afterBlock || (x.adjunct && !x.isTurn);
}
/** **«ليس دورَه» عند إنهاء الجلسة** — بندٌ بلا علامة «نُفّذ» يُترك بلا سبب إن كان هذا صادقاً. ترتيبُ القديم كما هو (الحراريُّ يومَ الموجات ثمّ
 *  ما بعد الزيارات ثمّ الدوريُّ بموعده ثمّ المساعدُ بدوره) — **وخارجَ النطاق قبلها كلّها** (مراجعةُ Codex على #870: الدوريُّ الذي حان خارجَ نطاقه كان
 *  يطلب سبباً فيُقفل «إنهاء الجلسة» والشاشةُ تقول «لا يُطلب سبب» — والخادمُ يقبله بلا سبب). */
export function offTurnAtFinish(x: { heatOff: boolean; outOfRange: boolean; afterBlock: boolean; scheduled: boolean; due: boolean; adjunct: boolean; isTurn: boolean }): boolean {
  if (x.heatOff || x.outOfRange || x.afterBlock) return true;
  if (x.scheduled) return !x.due;
  return x.adjunct && !x.isTurn;
}
/** ملاحظةُ الجهاز خارج نطاق استعماله — تُكتب مع الجلسة بدل «سبب عدم التنفيذ». */
export const deviceRangeOffNote = (from: number | null, to: number | null) =>
  `خارج نطاق استعماله في الخطّة (الزيارات ${to == null ? `من ${from ?? 1} إلى آخر الخطّة` : `\u2066${from ?? 1}–${to}\u2069`})`;
