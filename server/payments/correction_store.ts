// تصحيحُ الدفعات المحمية — «تحكّمٌ في تصحيح الدفعات: احمِ المال، لا
// الجلسات التشغيلية» (2026-08-29).
//
// ══ التصنيف — قاعدة القسم ب ══════════════════════════════════════════════
// حقولٌ **محمية**: المبلغ، التاريخُ الماليّ، نوعُ العلاج المدفوع، علمُ
// «جلسات مجانية»، وحذفُ الدفعة نفسِها — تغييرُها الفعليّ يفتح تصحيحاً.
// حقلان **مباشران**: الملاحظات وعددُ الجلسات — يبقيان فوريَّين كما كانا،
// ولا يفتحان تصحيحاً ولا يعيدان بناء القيد أبداً، ولو رافقا تغييراً محمياً
// (عندئذٍ يدخلان **نفس** التصحيح لا مساراً منفصلاً — لا حقل يُطبَّق جزئياً
// بينما إخوته المحمية تنتظر).
//
// ══ مَن يطبّق مباشرةً ومَن يقدّم طلباً ═══════════════════════════════════
// المسؤولُ العامّ (`session.isAdmin`) وحده يطبّق فوراً عبر
// `applyPaymentCorrectionDirect`. **كلُّ** مَن سواه يحمل «طلب تصحيح المدفوعات»
// (`canRequestPaymentCorrection`، بما فيهم مديرُ الفرع — «تعديل المدفوعات»
// و«حذف المدفوعات» تقاعدا، ترحيل ٢٠٨) يقدّم طلباً معلَّقاً عبر `requestPaymentCorrection` — والمديرُ
// **طالبٌ لا معتمِدٌ نهائيّ أبداً**: لا اعتماد ولا رفض إلا للمسؤول العام،
// من `server/payments/correction_routes.ts`.
//
// ══ «طلب تصحيح المدفوعات (بموافقة المسؤول)» — كلُّ الحقول طلب (ترحيل ٢٠٦، §4.hh) ══════════════════
// حاملُ المفتاح (`paymentEditMode` ⟵ `request_all` في `shared/payment_correction_access.ts`) يعدّل
// كما يعدّل المسؤول — **وكلُّ ما يغيّره طلبٌ** (`requestPaymentCorrection(…, { allFields: true })`): الملاحظةُ وعددُ الجلسات
// أيضاً، فلا يُطبَّق شيءٌ قبل الاعتماد. والاعتمادُ يمرّ من الكاتب الواحد نفسِه. **ولا ثالثَ** (§4.hh التكملة ٤): «تعديل المدفوعات»
// لم يعد يفتح «المحميُّ طلبٌ والملاحظةُ مباشرة»، فكلُّ طلب تعديلٍ من الأبواب الثلاثة بـ`allFields`.
//
// ══ الكاتبُ الواحد ═══════════════════════════════════════════════════════
// `applyCorrectionWriteTx` هي **الكتابةُ الوحيدة** على صفّ الدفعة تحت هذا
// المسار — ينادِيها البابان: التصحيحُ المباشر للمسؤول، واعتمادُ طلبٍ
// معلَّق. لا نسخةَ ثانية من منطق التحديث أو الحذف أو بناء القيد.
//
// ══ المحاسبة — صارمةٌ لا تُبتلع ═══════════════════════════════════════════
// عكسُ القيدِ القائم (إن وُجد) ثم تطبيقُ الدفعة النهائية ثم إنشاءُ القيد
// الجديد — الثلاثة **داخل معاملةٍ واحدة** عبر `*Tx` من
// `server/accounting/auto_journal.ts`: فشلٌ حقيقيّ يُسقط كلَّ شيء، ويبقى
// الطلبُ معلَّقاً كأن شيئاً لم يقع.
//
// ══ التقادم عند الاعتماد ═════════════════════════════════════════════════
// كلُّ حقلٍ في `beforeSnapshot` (الهويّة والحقول القابلة للتغيير معاً) يُقارَن
// بالحاضر تحت القفل — أيّ انحرافٍ منذ تقديم الطلب ⟶ ٤٠٩ بلا كتابة.
//
// ══ إعادةُ إسناد الحالة — صارمةٌ داخل المعاملة نفسِها (متابعة 2026-08-29)
// ═══════════════════════════════════════════════════════════════════════
// تغييرٌ فعليّ في نوع العلاج المدفوع يعيد إسناد `payments.case_id` **داخل
// نفس معاملة التصحيح** — لا خطوةً بعديةً أطلِق-وانسَ بعد الالتزام. تُنادى
// دالّةُ `storage.reattachPaymentCase` القانونية نفسُها (لا منطقَ إسنادٍ
// موازٍ)، لكن **بتمرير `tx`** فتصير فشلاً صارماً يُسقط المعاملةَ كاملةً —
// القيدَ والدفعةَ وحالةَ الطلب معاً — لا خطأً يُبتلع بصمت. `storage`
// تحتفظ بسلوكها التاريخيّ (أطلِق وانسَ) لكلّ مُستدعٍ آخر لا يمرّر `tx`.

import { notifyPaymentCorrection } from "../staff_telegram/notify";
import { paymentCorrectionChangeLines } from "@shared/payment_correction_access";
import { db } from "../db";
import { payments, financialCorrectionRequests, patients, branches, patientCases } from "@shared/schema";
import type { Payment } from "@shared/schema";
import { eq, and, desc, sql, inArray } from "drizzle-orm";
import { logAudit } from "../accounting/ledger";
import { createJournalForPaymentTx, reverseJournalForPaymentTx, ClosedPeriodError } from "../accounting/auto_journal";
import { deviceServiceOfPaymentType } from "@shared/device_attribution";
import { sameText, toEnglishDigits } from "@shared/digits";
import { physioGiftAllowed } from "@shared/physio_gift_entry";
import { storage } from "../storage";
import { rehomePaymentCaseTx, paymentHomeTx, type RehomeResult } from "./case_home";
import { snapshotPlanOpeningSumsTx, rebaseFrozenPlansTx, type PlanRebase } from "../installments/store";
import { settleOldCaseCostTx, caseMoneyTx } from "./old_case_cost";
import type { OldCaseCostInput } from "@shared/old_case_cost";
import { CorrectionError, notifyCorrectionDecidedTx, lockRequestPatientTx, PATIENT_IN_TRASH_APPROVAL_MESSAGE } from "./correction_common";
import { approveCaseCostRequestTx } from "./case_cost_request";
import { isManagerApprovalTarget } from "@shared/manager_approval";
import { isPatientInTrash } from "../patients/active_patient";

//  خطأُ العمل في ملفٍّ مشترك مع طلب تكلفة القسم (`correction_common.ts`) — ويُصدَّر من هنا كما كان لكلّ مستورِدٍ قائم.
export { CorrectionError };

/**
 *  **دفعةُ الفاتورة لا تُصحَّح من هنا** (§4.ar البند ٦). مالُها يعيش في ثلاثة أماكن: صفُّ الدفعة، و`invoices.paid_amount`
 *  وحالتُها، وقيدُ `invoice_payment` (مدين صندوق / دائن ذمم). وهذا المسارُ يعرف الأوّلَ وحده: الحذفُ كان يترك الفاتورةَ
 *  «مدفوعة» وقيدَها قائماً، والتعديلُ يكتب فوق ذلك قيدَ إيرادٍ **ثانياً** (`createJournalForPaymentTx`). فيُرفض بدل أن يُفسد
 *  الدفاتر — ولا فواتيرَ على الإنتاج يومَ الإصلاح (استعلامُ المالك ٢٠٢٦-٠٩-٢٧: صفر).
 */
export function assertNotInvoicePayment(p: { invoiceId?: number | null }): void {
  if (p.invoiceId != null) {
    throw new CorrectionError(
      "هذه دفعةُ فاتورة — لا تُعدَّل ولا تُحذف من هنا، فالفاتورةُ وقيدُها يبقيان على حالهما. صحّحها من شاشة المحاسبة.", 409);
  }
}

export type CorrectionActor = {
  userId: number | null;
  userName: string | null;
  role: string | null;
};

/** الحقولُ كما تصل من نافذة التعديل — خامٌّ، `undefined` = «لم يُلمَس». */
export type RawPaymentPatch = {
  amount?: unknown;
  /** YYYY-MM-DD بتوقيت بغداد — نفسُ عقد `customDate` في PATCH القائمة. */
  customDate?: unknown;
  paymentTreatmentType?: unknown;
  isFreeSessions?: unknown;
  notes?: unknown;
  sessionCount?: unknown;
  /** «منها مهداة» (§4.ht التكملة ٣): كم من `sessionCount` (الكلّيّ) هدية — يُكتب صفَّ هديةٍ مستقلّاً، والدفعةُ بالباقي. */
  giftCount?: unknown;
};

/** الحقيبةُ بعد التطبيع — فقط ما وصل وتغيّر فعلاً عن المخزَّن. */
type NormalizedPatch = {
  amount?: number;
  date?: Date;
  paymentTreatmentType?: string | null;
  isFreeSessions?: boolean;
  notes?: string | null;
  sessionCount?: number | null;
  /** جلساتٌ تخرج من الدفعة إلى صفّ هديةٍ جديد بلا مبلغ (`is_free_sessions`) — و`sessionCount` أعلاه المدفوعُ وحده. */
  giftSplit?: number;
};

const PROTECTED_KEYS = ["amount", "date", "paymentTreatmentType", "isFreeSessions"] as const;

function backdatedFromCustomDate(customDate: string): Date {
  // نفسُ حساب PATCH /api/visits/:id و/api/payments/:id القائم حرفياً —
  // لا خوارزميةَ ثانية لتفسير «التاريخ المالي».
  const baghdadOffset = 3 * 60 * 60 * 1000;
  const nowBaghdad = new Date(Date.now() + baghdadOffset);
  const currentHours = nowBaghdad.getUTCHours();
  const currentMinutes = nowBaghdad.getUTCMinutes();
  const currentSeconds = nowBaghdad.getUTCSeconds();
  const [year, month, day] = customDate.split("-").map(Number);
  const backdatedBaghdad = new Date(Date.UTC(year, month - 1, day, currentHours, currentMinutes, currentSeconds));
  return new Date(backdatedBaghdad.getTime() - baghdadOffset);
}

function toBaghdadYMD(d: Date): string {
  const baghdadOffset = 3 * 60 * 60 * 1000;
  return new Date(d.getTime() + baghdadOffset).toISOString().split("T")[0];
}

/**
 * **«منها مهداة» عددٌ أو نصُّ أرقامٍ لا غير** (§4.ht التكملة ٣ — المراجعةُ المستقلّة): قارئٌ واحد للنقطة ولـ`diffPaymentPatch`، فلا يقرأ أحدُهما
 * `true` صفراً (فيتخطّى حارسَ «اعتماد الخصم») ويقرؤه الآخرُ واحداً. الفراغُ `null`، وغيرُ العدد ٤٠٠.
 */
export function parseGiftCount(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    const t = toEnglishDigits(raw).trim();
    if (t === "") return null;
    if (!/^\d+$/.test(t)) throw new CorrectionError("«منها مهداة» عددٌ صحيح غير سالب", 400);
    return Number(t);
  }
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) return raw;
  throw new CorrectionError("«منها مهداة» عددٌ صحيح غير سالب", 400);
}

/**
 * يقارن الحقيبةَ الخام بالمخزَّن **مطبَّعةً**، ويُرجع فقط ما تغيّر فعلاً.
 *
 * «التاريخ الماليّ» يُقارَن بدقّة اليوم ببغداد — إعادةُ إرسال نفس اليوم لا
 * تُنتج قيمةً «متغيّرة» لمجرّد اختلاف وقت اليوم الحاليّ لحظةَ الحساب.
 */
export function diffPaymentPatch(before: Payment, raw: RawPaymentPatch): {
  changed: NormalizedPatch;
  touchesProtected: boolean;
} {
  const changed: NormalizedPatch = {};
  let touchesProtected = false;

  if (raw.amount !== undefined) {
    //  والمبلغُ المكتوب بأرقامٍ عربية رقمٌ (§4.hg) — لا «ليس رقماً».
    const n = Number(typeof raw.amount === "string" ? toEnglishDigits(raw.amount) : raw.amount);
    if (!Number.isFinite(n) || n < 0) {
      throw new CorrectionError("المبلغ يجب أن يكون رقماً غير سالب", 400);
    }
    const rounded = Math.round(n);
    if (rounded !== (before.amount ?? 0)) {
      changed.amount = rounded;
      touchesProtected = true;
    }
  }

  if (raw.customDate !== undefined && raw.customDate !== null && String(raw.customDate).trim() !== "") {
    const nextDate = backdatedFromCustomDate(toEnglishDigits(String(raw.customDate).trim()));
    const beforeYmd = toBaghdadYMD(before.date ? new Date(before.date as any) : new Date());
    if (toBaghdadYMD(nextDate) !== beforeYmd) {
      changed.date = nextDate;
      touchesProtected = true;
    }
  }

  //  ══ **الوسمُ والملاحظةُ بمعناهما** (§4.hg — `sameText`) ══
  //  ردُّ الخادم يحوّل الأرقامَ الهنديّة المخزَّنة إلى لاتينية، فيعود الوسمُ «مختلفاً» وما تغيّر فيه شيء — فيصير تعديلُ ملاحظةٍ
  //  «تغييراً محمياً» يطلب سبباً ويُعيد وسمَ الدفعة. فالمقارنةُ بالأرقام بمعناها وبلا مسافات الطرفين، وما لم يتغيّر لا يُكتب.
  if (raw.paymentTreatmentType !== undefined) {
    const next = raw.paymentTreatmentType ? String(raw.paymentTreatmentType).trim() || null : null;
    const cur = before.paymentTreatmentType ?? null;
    if (!sameText(next, cur?.trim() || null)) {
      changed.paymentTreatmentType = next;
      touchesProtected = true;
    }
  }

  if (raw.isFreeSessions !== undefined) {
    const next = Boolean(raw.isFreeSessions);
    if (next !== Boolean(before.isFreeSessions)) {
      changed.isFreeSessions = next;
      touchesProtected = true;
    }
  }

  // ── مباشران — يدخلان الحقيبة إن تغيّرا، لكن لا يرفعان `touchesProtected` ─
  if (raw.notes !== undefined) {
    const next = raw.notes ? String(raw.notes).trim() || null : null;
    const cur = before.notes ?? null;
    if (!sameText(next, cur?.trim() || null)) changed.notes = next;
  }
  if (raw.sessionCount !== undefined) {
    const next = raw.sessionCount === null || raw.sessionCount === ""
      ? null
      : Number(typeof raw.sessionCount === "string" ? toEnglishDigits(raw.sessionCount) : raw.sessionCount);
    const cur = before.sessionCount ?? null;
    const normalizedNext = next === null || Number.isNaN(next) ? null : next;
    if (normalizedNext !== cur) changed.sessionCount = normalizedNext;
  }

  //  ══ **«منها مهداة» على تعديل الدفعة** (§4.ht التكملة ٣ — واقعةُ وفاء طالب علوان) ══════════════════════════════════════════
  //  المسؤولُ غيّر جلساتِ دفعةٍ من ٨ إلى ١٤ يقصد ١٠ مدفوعة و٤ هدية، والنافذةُ لا تعرف الهدية فحُفظت الأربعَ عشرةَ مدفوعة — فيسعّر الاسترجاعُ
  //  الجلسةَ ٢٥٬٠٠٠ لا ٣٥٬٠٠٠ ولا يعرف ما يُلغى. فالكلّيُّ يُكتب في «عدد الجلسات» و«منها مهداة» بجانبه: **الدفعةُ تبقى بالمدفوع، والهديةُ
  //  صفٌّ مستقلّ** بالنوع نفسِه وتاريخها بلا مبلغ — كما تكتبها أبوابُ الإدخال الثلاثة. ولا مالَ يتحرّك فلا قيدَ يُعاد.
  const gift = parseGiftCount(raw.giftCount);
  if (gift !== null) {
    if (gift > 0) {
      const total = changed.sessionCount !== undefined ? changed.sessionCount : (raw.sessionCount !== undefined
        ? (raw.sessionCount === null || raw.sessionCount === "" ? null
          : Number(typeof raw.sessionCount === "string" ? toEnglishDigits(raw.sessionCount) : raw.sessionCount))
        : (before.sessionCount ?? null));
      const tag = changed.paymentTreatmentType !== undefined ? changed.paymentTreatmentType : (before.paymentTreatmentType ?? null);
      const free = changed.isFreeSessions !== undefined ? changed.isFreeSessions : Boolean(before.isFreeSessions);
      if (free) throw new CorrectionError("الدفعةُ كلُّها جلساتٌ مجانية — لا «منها مهداة» عليها", 400);
      if (!physioGiftAllowed(String(tag ?? ""))) {
        throw new CorrectionError("«منها مهداة» لدفعةٍ بنوع علاجٍ طبيعيّ واحد — اختر نوعَ الجلسات أوّلاً", 400);
      }
      const t = Number(total);
      if (!Number.isInteger(t) || t <= 0) throw new CorrectionError("اكتب عددَ الجلسات الكلّيّ قبل «منها مهداة»", 400);
      if (gift > t) throw new CorrectionError(`المهداة (${gift}) أكثر من العدد الكلّي (${t}) — صحّحها`, 400);
      if (gift === t) {
        throw new CorrectionError("الجلساتُ كلُّها مهداة والدفعةُ تحمل مبلغاً — اجعل المهداة أقلّ من الكلّيّ، أو علِّم «جلسات مجانية»", 400);
      }
      const paid = t - gift;
      if (paid !== (before.sessionCount ?? null)) changed.sessionCount = paid;
      else delete changed.sessionCount;
      changed.giftSplit = gift;
    }
  }

  return { changed, touchesProtected };
}

/**
 * دفعةٌ مرتبطةٌ بجهاز لا يتغيّر وسمُها إلى خدمةٍ أخرى — نفسُ قاعدة
 * `PATCH /api/payments/:id` القائمة حرفياً (لا إضعافَ لإسناد الجهاز).
 */
export function assertDeviceAttributionCompatible(before: Payment, changed: NormalizedPatch): void {
  if (changed.paymentTreatmentType === undefined) return;
  if (before.deviceEpisodeId == null) return;
  const nextService = deviceServiceOfPaymentType(changed.paymentTreatmentType);
  const currentService = deviceServiceOfPaymentType(before.paymentTreatmentType);
  if (nextService !== currentService) {
    throw new CorrectionError(
      "هذه الدفعة مرتبطة بجهاز محدَّد — لا يمكن تغيير نوعها إلى خدمة أخرى",
      409,
    );
  }
}

function snapshotOf(p: Payment): Record<string, unknown> {
  return {
    patientId: p.patientId,
    branchId: p.branchId,
    amount: p.amount,
    notes: p.notes ?? null,
    paymentTreatmentType: p.paymentTreatmentType ?? null,
    sessionCount: p.sessionCount ?? null,
    isFreeSessions: Boolean(p.isFreeSessions),
    caseId: p.caseId ?? null,
    visitId: (p as any).visitId ?? null,
    invoiceId: (p as any).invoiceId ?? null,
    deviceEpisodeId: p.deviceEpisodeId ?? null,
    date: p.date ? new Date(p.date as any).toISOString() : null,
  };
}

function serializePatch(changed: NormalizedPatch): Record<string, unknown> {
  const out: Record<string, unknown> = { ...changed };
  if (changed.date instanceof Date) out.date = changed.date.toISOString();
  return out;
}

function deserializePatch(raw: Record<string, unknown> | null | undefined): NormalizedPatch {
  const out: NormalizedPatch = { ...(raw ?? {}) } as any;
  if (typeof (raw as any)?.date === "string") out.date = new Date((raw as any).date);
  return out;
}

/** أيّ حقلٍ من اللقطة اختلف عن الحاضر تحت القفل ⟶ تقادمٌ حقيقيّ. */
function isStale(current: Payment, snapshot: Record<string, unknown>): boolean {
  const cur = snapshotOf(current);
  for (const key of Object.keys(snapshot)) {
    if (JSON.stringify((cur as any)[key]) !== JSON.stringify((snapshot as any)[key])) return true;
  }
  return false;
}

/**
 * **تقادمُ طلبٍ معلَّق** — لقطتُه تقارَن بالدفعة الحاضرة تحت القفل، **ودفعةٌ طُلب تصحيحُها وهي بلا قسم ثمّ تبنّاها قسمُها** (فُتح قسمُها،
 * أو «انسبها»، أو تصحيحٌ — §4.hh) لم تتقادم: النسبةُ تصحيحٌ للإسناد لا للمال، وردُّ الطلب بها كان يُلزم الموظّفَ بطلبٍ ثانٍ لما لم يتغيّر.
 * وكلُّ حقلٍ آخر يُقارَن كما كان. قاعدةٌ واحدة للاعتماد ولإسقاط المتقادم عند طلبٍ جديد.
 */
async function requestIsStaleTx(tx: any, current: Payment, beforeSnapshot: unknown, requestId: number): Promise<boolean> {
  const snapshot = { ...((beforeSnapshot ?? {}) as Record<string, unknown>) };
  //  **وصفُّ «منها مهداة» جزءٌ من حال الدفعة في كلّ طلب** (ترحيل ٢١٧ — مراجعةُ Codex على #843): الهديةُ لا تمسّ صفَّ الدفعة، فطلبٌ يغيّر عددَ
  //  الجلسات (١٠ ⟵ ١٢) ثمّ هديةٌ مباشرة بكلّيٍّ ١٤ (١٠ + ٤) كان يُعتمد بعدها فيصير ١٢ + ٤ = ١٦ ولم يطلبها أحد. فاللقطةُ تحمل صفَّ الهدية
  //  (`giftSplitRowId` — رقمُه أو `null`) ويُقارَن عند كلّ اعتماد؛ والطلبُ القديم بلا المفتاح كان قبل الهدايا فيُقرأ `null`.
  //  **واللقطةُ القديمة بلا المفتاح لا تُقرأ `null`** (مراجعةُ Codex على #845): طلبٌ قُدّم بين نشر الهدية (#843) ونشر هذه المقارنة لا يحمله ولو
  //  كانت للدفعة هديةٌ يومَها — فقراءتُه `null` كانت تردّ كلَّ طلبٍ معلَّقٍ لم يتغيّر شيءٌ في دفعته ٤٠٩. فالقديمُ يتقادم بهديةٍ **مُنحت بعد تقديمه**
  //  وحدها (تاريخُ صفّ الهدية يومُ منحها — `writeGiftSplitRowTx`)، والجديدُ يُقارَن برقم الصفّ كما كان.
  const legacy = !Object.prototype.hasOwnProperty.call(snapshot, "giftSplitRowId");
  const snapGift = snapshot.giftSplitRowId == null ? null : Number(snapshot.giftSplitRowId);
  delete snapshot.giftSplitRowId;
  if (legacy) {
    //  **ووقتُ الإنشاء من سطر التدقيق لا من تاريخ الدفعة** (مراجعةُ Codex على #846): `payments.date` يصحّحه المسؤول («تعديل الدفعة» بتاريخها)، فهديةٌ مُنحت
    //  بعد الطلب ثمّ أُرجع تاريخُها كانت تُقرأ سابقةً له. فسطرُ التصحيح الذي كتبها (`GIFT_ROW_AUDIT_MARK`) هو وقتُها — وصفُّ هديةٍ لا سطرَ له ⟵ متقادم (الاتّجاهُ الآمن).
    const gift = await existingGiftSplitTx(tx, current.id);
    if (gift) {
      const made = ((await tx.execute(sql`
        SELECT MIN(a.created_at) < r.requested_at AS before_request FROM audit_log a, financial_correction_requests r
         WHERE r.id = ${requestId} AND a.entity_type = 'payment' AND a.entity_id = ${current.id}
           AND a.notes LIKE ${`%${GIFT_ROW_AUDIT_MARK(gift.id)}%`}
         GROUP BY r.requested_at`)).rows as any[])[0];
      if (!made || made.before_request !== true) return true;
    }
  } else if (((await existingGiftSplitTx(tx, current.id))?.id ?? null) !== snapGift) return true;
  if (snapshot.caseId == null && current.caseId != null && (await paymentHomeTx(tx, current.id))?.homed) {
    delete snapshot.caseId;
  }
  return isStale(current, snapshot);
}

/** نصُّ إسقاط الطلب المتقادم — يصل طالبَه في تلغرام و«طلباتي». */
export const STALE_REQUEST_LAPSE_NOTE =
  "سقط الطلب تلقائياً: تغيّرت الدفعة بعد تقديمه فلا يُطبَّق على ما لم يره صاحبُه — وقُدّم على الدفعة طلبٌ جديد على حالها الآن";

/** **فترةٌ مغلقة تُقال** (§4.hh): عكسُ القيد أو قيدُ الدفعة الجديد في فترةٍ مغلقة ⟵ ٤٠٩ بنصٍّ عربيّ لا ٥٠٠. */
async function inOpenPeriod<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ClosedPeriodError) {
      throw new CorrectionError(
        `الفترةُ المحاسبيةُ لتاريخ ${err.entryDate} مغلقة — لا يُصحَّح مالُ هذه الدفعة ما دامت مغلقة. افتح الفترةَ من شاشة المحاسبة ثمّ أعد التصحيح.`,
        409,
      );
    }
    throw err;
  }
}

export interface CorrectionWriteResult {
  payment: Payment | null;
  journalRebuilt: boolean;
  /** القيدُ الجديد لم يُكتب لأنّ الفرعَ بلا صندوقٍ أو حسابِ إيراد — كما يتخطّاه الإنشاء (§4.hh). */
  journalSkipped: "no_cash_account" | "no_revenue_account" | null;
  /** إعادةُ نسبة الدفعة إلى قسمها إن كانت بلا قسم أو على قسم مريضٍ آخر (`case_home.ts`). */
  rehome: RehomeResult | null;
  /** خططُ الأقساط التي أُعيد حسابُ مبلغها المجمَّد. */
  plans: PlanRebase[];
  /** صفُّ «منها مهداة» الذي كُتب بجانب الدفعة (§4.ht التكملة ٣). */
  giftRow?: Payment | null;
  /** ما فُعل بكلفة القسم القديم بعد نقل الدفعة منه (§4.kl). */
  oldCaseCost?: string | null;
}

/** **علامةُ صفّ الهدية في سطر التدقيق** — وقتُ ذلك السطر وقتُ إنشاء الصفّ الذي لا يُعدَّل (`requestIsStaleTx` يقرؤه؛ مراجعةُ Codex على #846). */
export const GIFT_ROW_AUDIT_MARK = (id: number) => `صفٌّ جديد #${id} بلا مبلغ`;

/** سطرٌ يُلحق بملاحظة التدقيق بما فعله الكاتبُ فوق التصحيح نفسِه. */
export function correctionSideNotes(r: CorrectionWriteResult): string {
  const parts: string[] = [];
  if (r.rehome?.changed) {
    parts.push(r.rehome.to != null ? `نُسبت الدفعةُ إلى القسم #${r.rehome.to}` : "فُكّت الدفعةُ من قسم مريضٍ آخر وبقيت بلا قسم");
  } else if (r.rehome && r.rehome.to == null && r.rehome.reason) {
    parts.push("بقيت الدفعةُ بلا قسم — لا قسمَ لصاحبها بوسمها");
  }
  if (r.giftRow) parts.push(`منها مهداة: ${r.giftRow.sessionCount} جلسة هدية — ${GIFT_ROW_AUDIT_MARK(r.giftRow.id)}`);
  if (r.journalSkipped) parts.push("بلا قيدٍ محاسبيّ جديد: الفرعُ بلا صندوقٍ أو حسابِ إيراد في الدليل");
  if (r.oldCaseCost) parts.push(r.oldCaseCost);
  for (const p of r.plans) parts.push(`خطّةُ الأقساط #${p.planId}: ${p.totalBefore} ⟵ ${p.totalAfter} (${p.countBefore} ⟵ ${p.countAfter} قسطاً)`);
  return parts.length ? ` — ${parts.join(" · ")}` : "";
}

/**
 * **صفُّ «منها مهداة» بجانب الدفعة** (§4.ht التكملة ٣): بنوعها وقسمها وفرعها وتاريخها، بلا مبلغ، موسوماً `is_free_sessions` — كما تكتبه
 * «إضافة دفعة» حرفاً بحرف: الإدراجُ ثمّ `creditGiftToPlanTx` (يرفع خطّةَ صاحب الخطّة ويَسِم `plan_credited` بالحقيقة). وقفلُ المريض أخذه
 * المستدعي قبل صفّ الدفعة (`lockPatientForPaymentWriteTx`)، فلا جمودَ مع هديةٍ متزامنة. وبلا مالٍ فلا قيدَ ولا تنبيهَ مبلغ.
 */
async function writeGiftSplitRowTx(tx: any, paid: Payment, gift: number): Promise<Payment> {
  //  **هديةٌ واحدة لكلّ دفعة** (ترحيل ٢١٧): تعديلٌ مكرَّر، أو اعتمادُ طلبٍ بعد تعديلٍ مباشرٍ بالهدية نفسِها، كان يكتب صفّاً ثانياً (١٤ ⟵ ١٨).
  const existing = await existingGiftSplitTx(tx, paid.id);
  if (existing) throw new CorrectionError(GIFT_SPLIT_EXISTS(existing), 409);
  const tag = String(paid.paymentTreatmentType ?? "").trim();
  //  **وتاريخُها يومُ منحها لا تاريخُ الدفعة** (المراجعةُ المستقلّة): الخطّةُ ترتفع بها الآن، والاسترجاعُ يُلغي الهدايا بترتيب الزمن (§4.ht التكملة ١)
  //  — فصفٌّ بتاريخٍ قديم كان يأكله إلغاءُ استرجاعٍ سبق منحَه.
  const inserted = await storage.createPayment({
    patientId: paid.patientId, branchId: paid.branchId, caseId: paid.caseId ?? null,
    amount: 0, isFreeSessions: true, paymentTreatmentType: tag, sessionCount: gift, giftOfPaymentId: paid.id,
    notes: `${tag} (${gift} جلسة هدية) — منها مهداة من دفعة #${paid.id}`,
  } as any, tx);
  await storage.creditGiftToPlanTx(tx, inserted);
  const [fresh] = await tx.select().from(payments).where(eq(payments.id, inserted.id));
  return (fresh ?? inserted) as Payment;
}

/** صفُّ «منها مهداة» القائم لهذه الدفعة إن وُجد (ترحيل ٢١٧). */
async function existingGiftSplitTx(tx: any, paymentId: number): Promise<{ id: number; n: number } | null> {
  const [row] = (await tx.execute(sql`SELECT id, session_count FROM payments WHERE gift_of_payment_id = ${paymentId} ORDER BY id LIMIT 1`)).rows as any[];
  return row ? { id: Number(row.id), n: Number(row.session_count) || 0 } : null;
}

const GIFT_SPLIT_EXISTS = (g: { id: number; n: number }) =>
  `لهذه الدفعة هديةٌ مسجّلة (${g.n} جلسة — الصفّ #${g.id}) — عدّل صفَّ الهدية نفسَه أو احذفه، ولا تُكتب هديةٌ ثانية`;

/**
 * الكتابةُ الوحيدة على صفّ الدفعة — تحت معاملة المستدعي دائماً.
 * ترتيبٌ ملزَم: (٠) لقطةُ خطط الأقساط · (١) عكسُ القيد القائم إن لَمس التصحيحُ حقلاً مالياً · (٢) تطبيقُ الدفعة النهائية ·
 * (٣) إعادةُ إسناد الحالة **صارمةً** إن تغيّر نوعُ العلاج فعلاً — تحت نفس `tx`، بلا try يبتلع فشلها · (٣ب) **وإعادتُها إلى قسمها
 * إن كانت بلا قسم أو على قسم مريضٍ آخر** (§4.hh) · (٤) القيدُ الجديد إن كان المبلغُ موجباً والدفعةُ ليست جلسةً مجانية — **وبلا صندوقٍ
 * أو حسابِ إيراد يُتخطّى كما يتخطّاه الإنشاء، والفترةُ المغلقة ٤٠٩** · (٥) خططُ الأقساط بفرق ما دُفع حتى دفعة فتحها.
 * فشلٌ حقيقيّ في أيّ خطوةٍ يُسقط المعاملةَ كاملةً — لا نصفَ كتابة.
 */
async function applyCorrectionWriteTx(tx: any, params: {
  before: Payment;
  action: "update" | "delete";
  changed: NormalizedPatch;
  reversedBy: number | null;
  actorName?: string | null;
  /** كلفةُ القسم القديم إن نُقلت الدفعةُ منه — `ask` أو الجواب (§4.kl). */
  oldCaseCost?: OldCaseCostInput;
  delegated?: boolean;
}): Promise<CorrectionWriteResult> {
  const { before, action, changed } = params;
  //  والحارسُ هنا أيضاً: طلبٌ معلَّقٌ قديم يُعتمَد بعد اليوم يمرّ من هذه الكتابة وحدها.
  assertNotInvoicePayment(before);
  const touchesJournal = action === "delete"
    || PROTECTED_KEYS.some((k) => (changed as any)[k] !== undefined);
  //  (٠) ما دُفع حتى دفعة الفتح لكلّ خطّةٍ نشطة — قبل أيّ كتابة، وتحت قفل الخطط.
  const planSnap = await snapshotPlanOpeningSumsTx(tx, before.patientId, [before.caseId]);
  const rebase = (why: string) => rebaseFrozenPlansTx(tx, planSnap, {
    paymentId: before.id, actorUserId: params.reversedBy, actorName: params.actorName ?? null,
    branchId: before.branchId ?? null, why,
  });

  if (action === "delete") {
    if (touchesJournal) {
      await inOpenPeriod(() => reverseJournalForPaymentTx(tx, before.id, params.reversedBy, "حذفٌ مصحَّح"));
    }
    await tx.delete(payments).where(eq(payments.id, before.id));
    await storage.reconcileGiftPlanTx(tx, before, null);
    const plans = await rebase("حذف");
    return { payment: null, journalRebuilt: touchesJournal, journalSkipped: null, rehome: null, plans };
  }

  if (touchesJournal) {
    await inOpenPeriod(() => reverseJournalForPaymentTx(tx, before.id, params.reversedBy, "تصحيحٌ ماليّ"));
  }

  //  أقسامُ المريض بكلفتها ومدفوعها قبل النقل — إعادةُ الإسناد أدناه قد تحرّكها (§4.kl).
  const casesBefore = params.oldCaseCost !== undefined && changed.paymentTreatmentType !== undefined
    ? await caseMoneyTx(tx, before.patientId) : null;

  const setFields: Record<string, unknown> = {};
  if (changed.amount !== undefined) setFields.amount = changed.amount;
  if (changed.notes !== undefined) setFields.notes = changed.notes;
  if (changed.sessionCount !== undefined) setFields.sessionCount = changed.sessionCount;
  if (changed.paymentTreatmentType !== undefined) setFields.paymentTreatmentType = changed.paymentTreatmentType;
  if (changed.isFreeSessions !== undefined) setFields.isFreeSessions = changed.isFreeSessions;
  if (changed.date !== undefined) setFields.date = changed.date;

  //  ══ **والمجّانيُّ صفرٌ حتماً هنا أيضاً** (مراجعةُ Codex الحادية عشرة) ══
  //  الثابتُ واحد: صفٌّ موسومٌ `is_free_sessions` لا يحمل مالاً. وقد وُجد
  //  توأمُ عطبِ نقطةِ الإنشاء وأنا أتحقّق منه: تحويلُ دفعةٍ مقبوضة إلى
  //  «مجّانيّة» بلا إرسال مبلغٍ يُبقي المالَ في `payments.amount` (فيبقى في
  //  «الوارد») بينما **يُعكَس قيدُها ولا يُعاد** (`touchesJournal` يفيره
  //  تغيُّرُ العلم، و`!updated.isFreeSessions` يمنع إعادةَ البناء) — فيقول
  //  الدفترُ إن المالَ رُدّ ويقول جدولُ الدفعات إنه ما زال مقبوضاً.
  //
  //  **ولا يُلمَس صفٌّ متّسقٌ أصلاً**: الكتابةُ تقع فقط حين يكون الناتجُ
  //  مجّانياً بمبلغٍ غيرِ صفر — فتعديلُ ملاحظةٍ على صفٍّ مجّانيٍّ صفريّ لا
  //  يُضيف حقلاً إلى `setFields` ولا يُنتج تحديثاً لم يُطلَب.
  const willBeFree = changed.isFreeSessions !== undefined
    ? changed.isFreeSessions
    : Boolean(before.isFreeSessions);
  const resultingAmount = changed.amount !== undefined
    ? Number(changed.amount)
    : Number(before.amount ?? 0);
  if (willBeFree && resultingAmount !== 0) setFields.amount = 0;

  const [updated] = Object.keys(setFields).length > 0
    ? await tx.update(payments).set(setFields).where(eq(payments.id, before.id)).returning()
    : [before];

  // ── إعادةُ إسنادِ الحالة — داخل المعاملة، صارمة ──────────────────────
  // تغييرٌ فعليّ في نوع العلاج المدفوع (لا كلّ لمسٍ للحقل — `changed`
  // موجودةٌ فقط حين اختلفت القيمةُ فعلاً عن المخزَّن، بحكم `diffPaymentPatch`)
  // يستدعي الدالّةَ القانونية نفسَها بتمرير `tx`: لا try هنا، ففشلٌ حقيقيّ
  // يصعد فيُسقط المعاملةَ (القيدَ والدفعةَ وحالةَ الطلب معاً).
  if (changed.paymentTreatmentType !== undefined) {
    await storage.reattachPaymentCase(before.id, before.patientId, changed.paymentTreatmentType, tx);
  }
  //  ── (٣ب) **وإلى قسمها إن كانت بلا قسم** (§4.hh): وإلّا تحرّك بتصحيحها كلُّ موضعٍ إلّا بطاقةَ القسم. قبل القيد الجديد، فحسابُ
  //  إيراده يتبع قسمَها (`resolvePaymentRevenueCode` يقرأ القسمَ من الصفّ الآن). **صفُّ هذه الدفعة وحده** — قسمٌ قائم بوسمها، لا مزامنةَ
  //  تفتح قسماً أو تحرّك كلفةً أو تنسب غيرَها (`case_home.ts`).
  //  **وتعديلُ الملاحظة أو عدد الجلسات وحده لا يعيد النسبة** (طلبٌ معتمَد من «طلب تصحيح المدفوعات» — §4.hh التكملة): لا مالَ تغيّر
  //  ولا قيدَ يُعاد، فنسبةٌ جديدة بلا قيدٍ جديد تترك حسابَ الإيراد على غير قسمه. («انسبها إلى قسمها» بابُ ذلك.)
  const rehome = touchesJournal
    ? await rehomePaymentCaseTx(tx, before.id, {
      actorUserId: params.reversedBy, actorName: params.actorName ?? null, why: "تصحيح الدفعة",
    })
    : null;
  //  الصفُّ كما هو بعد إعادة الإسناد — قسمُه الحاضر، لا ما التقطه `returning()` قبلها.
  const [fresh] = await tx.select().from(payments).where(eq(payments.id, before.id));
  const final: Payment = fresh ?? updated;

  let journalSkipped: CorrectionWriteResult["journalSkipped"] = null;
  if (touchesJournal && final.amount > 0 && !final.isFreeSessions) {
    const j = await inOpenPeriod(() => createJournalForPaymentTx(tx, final, params.reversedBy, { lenient: true }));
    if (!j.posted && (j.reason === "no_cash_account" || j.reason === "no_revenue_account")) journalSkipped = j.reason;
  }

  await storage.reconcileGiftPlanTx(tx, before, final);
  const giftRow = changed.giftSplit && changed.giftSplit > 0 ? await writeGiftSplitRowTx(tx, final, changed.giftSplit) : null;
  const plans = await rebase("تصحيح");
  //  **ولا تبقى كلفةٌ على القسم القديم بصمت** (§4.kl): بقي عليه متبقٍّ لم يكن ⟵ يُسأل (٤٠٩ يُسقط ما سبق كلَّه) أو يُطبَّق الجواب.
  const oldCaseCost = casesBefore
    ? await settleOldCaseCostTx(tx, {
      patientId: before.patientId, oldCaseId: before.caseId ?? null, newCaseId: final.caseId ?? null, moved: before.amount ?? 0,
      before: casesBefore, input: params.oldCaseCost, actorUserId: params.reversedBy, actorName: params.actorName ?? null,
      delegated: params.delegated,
    })
    : null;

  return { payment: final, journalRebuilt: touchesJournal && !journalSkipped, journalSkipped, rehome, plans, giftRow, oldCaseCost };
}

/**
 * **«انسبها إلى قسمها»** — للمسؤول العامّ وحده (§4.hh): دفعةٌ «بلا قسم» صحيحةُ المبلغ لا تحتاج تصحيحاً لتعود إلى قسمها. الأقفالُ نفسُها
 * والقيدُ يُعاد بحساب إيراد قسمها (والفترةُ المغلقة ٤٠٩، وبلا صندوقٍ يُتخطّى) وخططُ الأقساط بالفرق — كلُّه بمعاملةٍ واحدة وسطرِ تدقيق.
 */
export async function rehomePaymentDirect(params: {
  paymentId: number; actor: CorrectionActor; tx?: any;
}): Promise<{ payment: Payment; rehome: RehomeResult; journalSkipped: CorrectionWriteResult["journalSkipped"]; plans: PlanRebase[] }> {
  const body = async (tx: any) => {
    await storage.lockPatientForPaymentWriteTx(tx, params.paymentId);
    await tx.execute(sql`SELECT id FROM payments WHERE id = ${params.paymentId} FOR UPDATE`);
    const [before] = await tx.select().from(payments).where(eq(payments.id, params.paymentId));
    if (!before) throw new CorrectionError("الدفعة غير موجودة", 404);
    assertNotInvoicePayment(before);
    const home = await paymentHomeTx(tx, before.id);
    if (home?.homed) throw new CorrectionError("الدفعةُ على قسمها — لا شيءَ يُنسب", 409);
    const planSnap = await snapshotPlanOpeningSumsTx(tx, before.patientId, [before.caseId]);
    const rehome = await rehomePaymentCaseTx(tx, before.id, {
      actorUserId: params.actor.userId, actorName: params.actor.userName, why: "«انسبها إلى قسمها» من المسؤول العام",
    });
    //  لا قسمَ لها بوسمها بين أقسام صاحبها ⟵ ٤٠٩ بالسبب، **ولا شيءَ يتغيّر** (فكُّ قسم مريضٍ آخر يرتدّ مع المعاملة): «انسبها» نسبةٌ أو لا شيء.
    if (rehome.to == null || !rehome.changed) {
      throw new CorrectionError(rehome.reason ?? "لا قسمَ لهذا المريض تُنسب إليه الدفعة — افتح قسمَه أوّلاً («إضافة خدمة جديدة») ثمّ أعد المحاولة", 409);
    }
    const [after] = await tx.select().from(payments).where(eq(payments.id, before.id));
    //  حسابُ الإيراد يتبع القسم ⟵ القيدُ يُعاد بقسمها الجديد.
    let journalSkipped: CorrectionWriteResult["journalSkipped"] = null;
    if (after.amount > 0 && !after.isFreeSessions) {
      await inOpenPeriod(() => reverseJournalForPaymentTx(tx, before.id, params.actor.userId, "إعادةُ نسبة الدفعة إلى قسمها"));
      const j = await inOpenPeriod(() => createJournalForPaymentTx(tx, after, params.actor.userId, { lenient: true }));
      if (!j.posted && (j.reason === "no_cash_account" || j.reason === "no_revenue_account")) journalSkipped = j.reason;
    }
    const plans = await rebaseFrozenPlansTx(tx, planSnap, {
      paymentId: before.id, actorUserId: params.actor.userId, actorName: params.actor.userName,
      branchId: before.branchId ?? null, why: "إعادة نسبة",
    });
    return { payment: after as Payment, rehome, journalSkipped, plans };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ══ الطلبُ المعلَّق — لغير المسؤول العام ═══════════════════════════════

export async function requestPaymentCorrection(params: {
  paymentId: number;
  action: "update" | "delete";
  rawPatch: RawPaymentPatch;
  reason: string;
  actor: CorrectionActor;
  /** `null` = بلا قيدِ فرع (لا يصل هذا المسار عادةً إلا لغير المسؤول). */
  accessibleBranches: number[] | null;
  /**
   * **كلُّ الحقول طلب** (`request_all` — حاملُ «طلب تصحيح المدفوعات»، §4.hh): الملاحظةُ وعددُ الجلسات تدخلان الطلبَ
   * وحدهما أيضاً، فلا شرطَ حقلٍ محميّ — يكفي أن يتغيّر شيء. وبلاه الشرطُ القديم (حقلٌ محميّ) — ولا بابَ يرسله بلاه بعد التكملة ٤.
   */
  allFields?: boolean;
  tx?: any;
}): Promise<{ request: any }> {
  const reason = String(params.reason ?? "").trim();
  if (!reason) throw new CorrectionError("سبب التصحيح مطلوب", 400);

  const body = async (tx: any) => {
    //  صفُّ المريض أوّلاً ثمّ صفُّ الدفعة — ترتيبٌ واحد مع بذرة التسعير،
    //  وإلّا وقع جمودٌ حقيقيّ (راجع `storage.lockPatientForPaymentWriteTx`).
    await storage.lockPatientForPaymentWriteTx(tx, params.paymentId);
    await tx.execute(sql`SELECT id FROM payments WHERE id = ${params.paymentId} FOR UPDATE`);
    const [before] = await tx.select().from(payments).where(eq(payments.id, params.paymentId));
    if (!before) throw new CorrectionError("الدفعة غير موجودة", 404);
    assertNotInvoicePayment(before);
    if (params.accessibleBranches !== null && !params.accessibleBranches.includes(before.branchId)) {
      throw new CorrectionError("لا يمكنك تعديل دفعة من فرع آخر", 403);
    }

    let changed: NormalizedPatch = {};
    if (params.action === "update") {
      const diff = diffPaymentPatch(before, params.rawPatch);
      assertDeviceAttributionCompatible(before, diff.changed);
      if (params.allFields) {
        if (Object.keys(diff.changed).length === 0) {
          throw new CorrectionError("لم يتغيّر شيءٌ في الدفعة — لم يُرسَل طلب", 400);
        }
      } else if (!diff.touchesProtected) {
        throw new CorrectionError("لا يوجد تغييرٌ في حقلٍ محميّ يستدعي تصحيحاً", 400);
      }
      changed = diff.changed;
      if (changed.giftSplit) {
        const g = await existingGiftSplitTx(tx, before.id);
        if (g) throw new CorrectionError(GIFT_SPLIT_EXISTS(g), 409);
      }
    }

    const [dup] = await tx.select()
      .from(financialCorrectionRequests)
      .where(and(
        eq(financialCorrectionRequests.targetType, "payment"),
        eq(financialCorrectionRequests.targetId, params.paymentId),
        eq(financialCorrectionRequests.status, "pending"),
      ));
    //  ══ **والمعلَّقُ المتقادم لا يحبس الدفعة** (تحقّقُ الفرع ٢٠٢٦-١١-٢٩) ══
    //  طلبٌ تغيّرت دفعتُه بعده (تعديلٌ مباشر من المدير أو المسؤول) لا يُعتمد أبداً — الاعتمادُ يردّه ٤٠٩ — وكان يبقى معلَّقاً فيردّ كلَّ طلبٍ
    //  جديد على الدفعة حتى يرفضه المسؤولُ بيده. فيسقط هنا، تحت قفل الدفعة نفسِه، **بسببٍ مكتوب وردٍّ لطالبه**، ويُقدَّم الجديدُ على حالها الآن.
    if (dup && await requestIsStaleTx(tx, before, dup.beforeSnapshot, dup.id)) {
      await lapseStaleRequestTx(tx, dup, STALE_REQUEST_LAPSE_NOTE);
    } else if (dup) {
      //  **طلبٌ معلَّقٌ واحد للدفعة** (فهرسُ ٠٧١ الجزئيّ حارسٌ ثانٍ) — والرسالةُ تقول مَن ينتظر ومتى يُفتح البابُ ثانية.
      throw new CorrectionError(
        `على هذه الدفعة طلبُ تصحيحٍ ينتظر اعتمادَ المسؤول (#${dup.id}${dup.requestedByName ? ` من ${dup.requestedByName}` : ""}) — لا يُقدَّم طلبٌ ثانٍ عليها حتى يُعتمد أو يُرفض.`,
        409,
      );
    }

    const [inserted] = await tx.insert(financialCorrectionRequests).values({
      targetType: "payment",
      targetId: before.id,
      patientId: before.patientId,
      branchId: before.branchId,
      action: params.action,
      beforeSnapshot: { ...snapshotOf(before), giftSplitRowId: (await existingGiftSplitTx(tx, before.id))?.id ?? null },
      requestedPatch: params.action === "update" ? serializePatch(changed) : null,
      reason,
      status: "pending",
      requestedBy: params.actor.userId,
      requestedByName: params.actor.userName,
      requestedRole: params.actor.role,
    }).returning();
    //  **تنبيهُ المسؤول** (§4.by) — طلبُ تصحيحٍ ينتظر قراره، **بما تغيّر قبل ← بعد** (§4.hh).
    await notifyPaymentCorrection(tx as any, {
      patientId: before.patientId, branchId: before.branchId ?? null,
      kind: params.action === "delete" ? "حذف" : "تعديل", reason,
      actorName: params.actor.userName ?? null, actorUserId: params.actor.userId ?? null,
      requestId: inserted.id,
      changes: paymentCorrectionChangeLines(params.action, inserted.beforeSnapshot as any, inserted.requestedPatch as any),
    });
    return { request: inserted };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ══ التطبيقُ المباشر — للمسؤول العامّ وحده ═══════════════════════════════

export async function applyPaymentCorrectionDirect(params: {
  paymentId: number;
  action: "update" | "delete";
  rawPatch: RawPaymentPatch;
  reason: string;
  actor: CorrectionActor;
  oldCaseCost?: OldCaseCostInput;
  tx?: any;
}): Promise<{ payment: Payment | null; before: Payment; result: CorrectionWriteResult }> {
  const reason = String(params.reason ?? "").trim();
  if (!reason) throw new CorrectionError("سبب التصحيح مطلوب", 400);

  const body = async (tx: any) => {
    //  صفُّ المريض أوّلاً ثمّ صفُّ الدفعة — ترتيبٌ واحد مع بذرة التسعير،
    //  وإلّا وقع جمودٌ حقيقيّ (راجع `storage.lockPatientForPaymentWriteTx`).
    await storage.lockPatientForPaymentWriteTx(tx, params.paymentId);
    await tx.execute(sql`SELECT id FROM payments WHERE id = ${params.paymentId} FOR UPDATE`);
    const [before] = await tx.select().from(payments).where(eq(payments.id, params.paymentId));
    if (!before) throw new CorrectionError("الدفعة غير موجودة", 404);
    assertNotInvoicePayment(before);

    let changed: NormalizedPatch = {};
    if (params.action === "update") {
      const diff = diffPaymentPatch(before, params.rawPatch);
      assertDeviceAttributionCompatible(before, diff.changed);
      //  و«منها مهداة» وحدها تصحيحٌ بلا مال (§4.ht التكملة ٣) — تمرّ من الكاتب الواحد بصفّ هديتها.
      if (!diff.touchesProtected && !diff.changed.giftSplit) throw new CorrectionError("لا يوجد ما يُصحَّح", 400);
      changed = diff.changed;
    }

    const result = await applyCorrectionWriteTx(tx, {
      before, action: params.action, changed, reversedBy: params.actor.userId, actorName: params.actor.userName,
      oldCaseCost: params.oldCaseCost,
    });

    await logAudit({
      entityType: "payment",
      entityId: before.id,
      action: params.action,
      userId: params.actor.userId,
      userName: params.actor.userName,
      branchId: before.branchId,
      oldValues: before,
      newValues: result.payment ?? undefined,
      notes: `تصحيحٌ ماليٌّ مباشر من المسؤول العام — ${reason}${correctionSideNotes(result)}`,
      tx,
    });

    return { payment: result.payment, before, result };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ══ الاعتماد والرفض — نقاط المسؤول العام في correction_routes.ts ═══════

export async function approveCorrection(params: {
  requestId: number;
  actor: CorrectionActor;
  decisionNote?: string | null;
  oldCaseCost?: OldCaseCostInput;
  /** مديرُ الفرع يعتمد بالتفويض (§4.jy). */
  delegated?: boolean;
  tx?: any;
}): Promise<{ request: any; payment: Payment | null; case?: any; totalCost?: number; outcome?: unknown }> {
  //  ══ **أوامرُ مدير الفرع باعتماد المسؤول** (§4.jh): «تصحيح سعر البيع» و«تصحيح / إلغاء العملية» — كاتبُ كلٍّ منهما يفتح معاملتَه
  //  بأقفاله، فيُعتمد الطلبُ في خطّافها (`approveManagerRequest`) لا هنا.
  if (!params.tx) {
    const [peek] = await db.select({ targetType: financialCorrectionRequests.targetType }).from(financialCorrectionRequests)
      .where(eq(financialCorrectionRequests.id, params.requestId));
    if (peek && isManagerApprovalTarget(peek.targetType)) {
      const { approveManagerRequest } = await import("../manager_approvals/store");
      return await approveManagerRequest({ requestId: params.requestId, actor: params.actor, decisionNote: params.decisionNote ?? null });
    }
  }
  const body = async (tx: any) => {
    //  **مريضُ الطلب أوّلاً ثمّ صفُّ الطلب** (`lockRequestPatientTx` — ترتيبُ الطلب الجديد الذي يُسقط المتقادم، فلا جمودَ بينهما).
    const requestPatientId = await lockRequestPatientTx(tx, params.requestId);
    if (requestPatientId == null) throw new CorrectionError("طلب التصحيح غير موجود", 404);
    await tx.execute(sql`SELECT id FROM financial_correction_requests WHERE id = ${params.requestId} FOR UPDATE`);
    const [reqRow] = await tx.select().from(financialCorrectionRequests)
      .where(eq(financialCorrectionRequests.id, params.requestId));
    if (!reqRow) throw new CorrectionError("طلب التصحيح غير موجود", 404);
    if (reqRow.status !== "pending") throw new CorrectionError("طلبُ التصحيح لم يعد معلَّقاً", 409);
    //  **ومريضُ «المحذوفات» لا يتغيّر مالُه بالاعتماد** — تحت قفله، فحذفٌ يسبق الاعتمادَ يردّه وحذفٌ يليه يلتقط لقطتَه بعده.
    if (await isPatientInTrash(requestPatientId, tx)) throw new CorrectionError(PATIENT_IN_TRASH_APPROVAL_MESSAGE, 409);
    //  **طلبُ تعديل تكلفة القسم** (§4.hh التكملة ٣) — يُطبَّق من كاتب القلم الواحد (`applyCaseCostEditTx`) بحرّاسه وتدقيقه في هذه المعاملة.
    if (reqRow.targetType === "case_cost") {
      return await approveCaseCostRequestTx(tx, reqRow, params.actor, params.decisionNote ?? null);
    }
    if (reqRow.targetType !== "payment") throw new CorrectionError("نوعُ الهدف غير مدعوم", 400);

    //  وكذلك هنا — راجع `storage.lockPatientForPaymentWriteTx`.
    await storage.lockPatientForPaymentWriteTx(tx, reqRow.targetId);
    await tx.execute(sql`SELECT id FROM payments WHERE id = ${reqRow.targetId} FOR UPDATE`);
    const [current] = await tx.select().from(payments).where(eq(payments.id, reqRow.targetId));
    if (!current) throw new CorrectionError("الدفعة الهدف لم تعد موجودة", 409);

    //  **والتبنّي ليس تقادماً** (`requestIsStaleTx` — §4.hh). والمتقادمُ يُردّ ٤٠٩ ويبقى معلَّقاً للمسؤول (يرفضه بسببه)، ويُسقطه تلقائياً
    //  أوّلُ طلبٍ جديد على الدفعة (`requestPaymentCorrection`) — فلا يحبسها.
    if (await requestIsStaleTx(tx, current, reqRow.beforeSnapshot, reqRow.id)) {
      throw new CorrectionError(
        "تغيّرت بيانات الدفعة منذ تقديم الطلب — أُلغي الاعتماد. راجِع الطلب من جديد.",
        409,
      );
    }

    let changed: NormalizedPatch = {};
    if (reqRow.action === "update") {
      changed = deserializePatch(reqRow.requestedPatch as any);
      assertDeviceAttributionCompatible(current, changed);
    }

    const result = await applyCorrectionWriteTx(tx, {
      before: current, action: reqRow.action as "update" | "delete", changed,
      reversedBy: params.actor.userId, actorName: params.actor.userName,
      oldCaseCost: params.oldCaseCost, delegated: params.delegated,
    });

    const [updatedRequest] = await tx.update(financialCorrectionRequests)
      .set({
        status: "approved",
        decidedBy: params.actor.userId,
        decidedByName: params.actor.userName,
        decidedAt: new Date(),
        decisionNote: params.decisionNote ?? null,
        appliedAt: new Date(),
      })
      .where(and(
        eq(financialCorrectionRequests.id, reqRow.id),
        eq(financialCorrectionRequests.status, "pending"),
      ))
      .returning();
    if (!updatedRequest) throw new CorrectionError("تغيّرت حالة الطلب أثناء الاعتماد", 409);

    await logAudit({
      entityType: "payment",
      entityId: current.id,
      action: reqRow.action,
      userId: params.actor.userId,
      userName: params.actor.userName,
      branchId: current.branchId,
      oldValues: current,
      newValues: result.payment ?? undefined,
      notes: `اعتمادُ طلب تصحيحٍ مالي #${reqRow.id} — ${reqRow.reason}${correctionSideNotes(result)}`,
      tx,
    });
    await notifyDecidedTx(tx, reqRow, true, params.decisionNote ?? null);

    return { request: updatedRequest, payment: result.payment };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

/**
 * **إسقاطُ طلبٍ معلَّقٍ متقادم** — «مرفوض» بلا معتمِدٍ بشريّ (`decided_by` فارغ، كإغلاق الدمج) وبسببه مكتوباً، وسطرُ تدقيقٍ على الدفعة، وردٌّ
 * لطالبه في المعاملة نفسِها. ولا مالَ يتحرّك ولا `applied_at`: الطلبُ لم يُطبَّق قط.
 */
async function lapseStaleRequestTx(tx: any, reqRow: any, note: string): Promise<boolean> {
  const [closed] = await tx.update(financialCorrectionRequests)
    .set({ status: "rejected", decidedAt: new Date(), decisionNote: note })
    .where(and(eq(financialCorrectionRequests.id, reqRow.id), eq(financialCorrectionRequests.status, "pending")))
    .returning();
  if (!closed) return false;
  await logAudit({
    entityType: "payment", entityId: reqRow.targetId, action: "update",
    userId: null, userName: null, branchId: reqRow.branchId ?? null,
    oldValues: { correctionRequestId: reqRow.id, status: "pending" },
    newValues: { correctionRequestId: reqRow.id, status: "rejected" },
    notes: `سقط طلبُ التصحيح #${reqRow.id}${reqRow.requestedByName ? ` (من ${reqRow.requestedByName})` : ""} تلقائياً — ${note}`,
    tx,
  });
  await notifyDecidedTx(tx, reqRow, false, note);
  return true;
}

/** **ردُّ القرار لطالبه** (§4.hh — `payment_correction_decided`) — المصدرُ المشترك بنوع الهدف (`correction_common.ts`). */
const notifyDecidedTx = (tx: any, reqRow: any, approved: boolean, note: string | null) =>
  notifyCorrectionDecidedTx(tx, reqRow, approved, note);

export async function rejectCorrection(params: {
  requestId: number;
  actor: CorrectionActor;
  decisionNote?: string | null;
  tx?: any;
}): Promise<{ request: any }> {
  const body = async (tx: any) => {
    await tx.execute(sql`SELECT id FROM financial_correction_requests WHERE id = ${params.requestId} FOR UPDATE`);
    const [reqRow] = await tx.select().from(financialCorrectionRequests)
      .where(eq(financialCorrectionRequests.id, params.requestId));
    if (!reqRow) throw new CorrectionError("طلب التصحيح غير موجود", 404);
    if (reqRow.status !== "pending") throw new CorrectionError("طلبُ التصحيح لم يعد معلَّقاً", 409);

    const [updated] = await tx.update(financialCorrectionRequests)
      .set({
        status: "rejected",
        decidedBy: params.actor.userId,
        decidedByName: params.actor.userName,
        decidedAt: new Date(),
        decisionNote: params.decisionNote ?? null,
      })
      .where(and(
        eq(financialCorrectionRequests.id, reqRow.id),
        eq(financialCorrectionRequests.status, "pending"),
      ))
      .returning();
    if (!updated) throw new CorrectionError("تغيّرت حالة الطلب", 409);
    await notifyDecidedTx(tx, reqRow, false, params.decisionNote ?? null);
    return { request: updated };
  };
  return params.tx ? await body(params.tx) : await db.transaction(body);
}

// ══ قراءةٌ فقط — قائمةُ الاعتماد وشارةُ العدّ ═══════════════════════════

/**
 * إثراءُ نموذج القراءة — بلا كتابةٍ ولا منطقَ اعتمادٍ جديد (متابعةٌ إلى
 * تحكّم تصحيح الدفعات، 2026-08-30). بطاقةُ الاعتماد المرتقَبة تحتاج اسمَ
 * المريض ورمزَه واسمَ الفرع وحالةَ الدفعة **الحالية** دون أن تستنتجها هي
 * بنفسها من طلباتٍ متفرّقة (N+1 على العميل) — فصار الانضمامُ هنا، في
 * استعلامٍ واحد، مصدرُ الحقيقة الوحيد لهذا العرض.
 *
 * **هويّةٌ من القاعدة لا من العميل**: `patientId`/`branchId` تُقرآن من
 * صفّ الطلب نفسِه (كُتبتا وقت تقديمه من الدفعة المخزَّنة، لا من جسم
 * الطلب — انظر `requestPaymentCorrection`/`applyPaymentCorrectionDirect`
 * أعلاه)، لا من أيّ حقلٍ يصل الآن.
 *
 * **والدفعةُ الحالية غير `beforeSnapshot`**: اللقطةُ تبقى كما سُجِّلت
 * لحظةَ الطلب (تاريخٌ لا يتغيّر)، بينما `current*` تقرأ صفّ `payments`
 * **الآن** عبر `target_id` — وحصراً حين `target_type = 'payment'`
 * (الطابورُ مصمَّمٌ ليتّسع لاحقاً لأهدافَ غيرها). دفعةٌ حُذفت (تصحيحُ حذفٍ
 * سابقٌ اعتُمد مثلاً) تُرجع `currentPaymentExists: false` وكلَّ حقول
 * الدفعة الحالية `null` — لا خطأ، ولا تخمين.
 *
 * **وLEFT JOIN على المريض والفرع أيضاً**: كلاهما مفتاحٌ أجنبيّ حقيقيّ
 * (فحذفُ مريضٍ نهائياً يحذف طلباته أوّلاً، القسم ٨ من CLAUDE.md)، فالحالة
 * العادية INNER تماماً — لكنّ LEFT أرخصُ حمايةً: طلبٌ لا يجد صاحبَه يظهر
 * باسمٍ فارغ لا يختفي من طابور المسؤول صامتاً.
 */
const CURRENT_PAYMENT_EXISTS = sql<boolean>`(${payments.id} IS NOT NULL)`;

function correctionListSelection() {
  return {
    // ── حقولُ الطلب كما هي — بلا تغيير ─────────────────────────────────
    id: financialCorrectionRequests.id,
    targetType: financialCorrectionRequests.targetType,
    targetId: financialCorrectionRequests.targetId,
    patientId: financialCorrectionRequests.patientId,
    branchId: financialCorrectionRequests.branchId,
    action: financialCorrectionRequests.action,
    beforeSnapshot: financialCorrectionRequests.beforeSnapshot,
    requestedPatch: financialCorrectionRequests.requestedPatch,
    reason: financialCorrectionRequests.reason,
    status: financialCorrectionRequests.status,
    requestedBy: financialCorrectionRequests.requestedBy,
    requestedByName: financialCorrectionRequests.requestedByName,
    requestedRole: financialCorrectionRequests.requestedRole,
    requestedAt: financialCorrectionRequests.requestedAt,
    decidedBy: financialCorrectionRequests.decidedBy,
    decidedByName: financialCorrectionRequests.decidedByName,
    decidedAt: financialCorrectionRequests.decidedAt,
    decisionNote: financialCorrectionRequests.decisionNote,
    appliedAt: financialCorrectionRequests.appliedAt,
    // ── إثراءُ العرض — من القاعدة حصراً ─────────────────────────────────
    patientName: patients.name,
    patientCode: patients.patientCode,
    branchName: branches.name,
    currentPaymentExists: CURRENT_PAYMENT_EXISTS,
    currentAmount: payments.amount,
    currentDate: payments.date,
    currentPaymentTreatmentType: payments.paymentTreatmentType,
    currentIsFreeSessions: payments.isFreeSessions,
    currentSessionCount: payments.sessionCount,
    currentNotes: payments.notes,
    //  **طلبُ تعديل تكلفة القسم** (§4.hh التكملة ٣): القسمُ كما هو الآن وإجماليُّ المريض — للمعلَّق، فيرى المسؤولُ أتغيّر شيءٌ منذ الطلب.
    currentCaseExists: sql<boolean>`(${patientCases.id} IS NOT NULL)`,
    currentCaseType: patientCases.caseType,
    currentCaseCost: patientCases.cost,
    currentPatientTotalCost: patients.totalCost,
  };
}

/** القسمُ الهدف لطلب التكلفة وحده — كربط الدفعة بنوعها. */
const caseCostJoin = and(
  eq(patientCases.id, financialCorrectionRequests.targetId),
  eq(financialCorrectionRequests.targetType, "case_cost"),
  eq(patientCases.patientId, financialCorrectionRequests.patientId),
);

export async function listCorrectionRequests(status?: "pending" | "approved" | "rejected") {
  if (status) {
    return db
      .select(correctionListSelection())
      .from(financialCorrectionRequests)
      .leftJoin(patients, eq(patients.id, financialCorrectionRequests.patientId))
      .leftJoin(branches, eq(branches.id, financialCorrectionRequests.branchId))
      .leftJoin(payments, and(
        eq(payments.id, financialCorrectionRequests.targetId),
        eq(financialCorrectionRequests.targetType, "payment"),
      ))
      .leftJoin(patientCases, caseCostJoin)
      .where(eq(financialCorrectionRequests.status, status))
      .orderBy(desc(financialCorrectionRequests.requestedAt));
  }
  return db
    .select(correctionListSelection())
    .from(financialCorrectionRequests)
    .leftJoin(patients, eq(patients.id, financialCorrectionRequests.patientId))
    .leftJoin(branches, eq(branches.id, financialCorrectionRequests.branchId))
    .leftJoin(payments, and(
      eq(payments.id, financialCorrectionRequests.targetId),
      eq(financialCorrectionRequests.targetType, "payment"),
    ))
    .leftJoin(patientCases, caseCostJoin)
    .orderBy(desc(financialCorrectionRequests.requestedAt));
}

/**
 * **طلباتي** (§4.hh) — ما قدّمه السائلُ وحده (`requested_by`)، بالإثراء نفسِه الذي يقرؤه المسؤول (المريضُ والفرعُ والدفعةُ الآن)
 * وبقرار المسؤول وملاحظته. **ولا مرشِّحَ يوسّعها**: الهويّةُ من الجلسة وحدها.
 */
export async function listMyCorrectionRequests(
  userId: number, status?: "pending" | "approved" | "rejected",
  /** فروعُ السائل الآن (`null` = كلُّها) — طلبٌ في فرعٍ لم يعد له لا يُقرأ. */
  branchIds: number[] | null = null,
) {
  const own = eq(financialCorrectionRequests.requestedBy, userId);
  const mine = branchIds === null
    ? own
    : branchIds.length === 0
      ? sql`false`
      : and(own, inArray(financialCorrectionRequests.branchId, branchIds));
  return db
    .select(correctionListSelection())
    .from(financialCorrectionRequests)
    .leftJoin(patients, eq(patients.id, financialCorrectionRequests.patientId))
    .leftJoin(branches, eq(branches.id, financialCorrectionRequests.branchId))
    .leftJoin(payments, and(
      eq(payments.id, financialCorrectionRequests.targetId),
      eq(financialCorrectionRequests.targetType, "payment"),
    ))
    .leftJoin(patientCases, caseCostJoin)
    .where(status ? and(mine, eq(financialCorrectionRequests.status, status)) : mine)
    .orderBy(desc(financialCorrectionRequests.requestedAt));
}

export interface PendingCorrectionMark {
  requestId: number;
  action: string;
  requestedBy: number | null;
  requestedByName: string | null;
  requestedAt: string | null;
}

/**
 * **«بانتظار اعتماد المسؤول» على صفّ الدفعة** (§4.hh) — الطلبُ المعلَّق لكلّ دفعةٍ من دفعات المريض (واحدٌ لكلّ دفعة بفهرس ٠٧١).
 * يصل مع الدفعات نفسِها في `GET /api/patients/:id`، فلا يراه إلّا مَن يرى الدفعات.
 */
export async function pendingCorrectionsForPatient(patientId: number): Promise<Map<number, PendingCorrectionMark>> {
  const rows = await db.select({
    requestId: financialCorrectionRequests.id,
    targetId: financialCorrectionRequests.targetId,
    action: financialCorrectionRequests.action,
    requestedBy: financialCorrectionRequests.requestedBy,
    requestedByName: financialCorrectionRequests.requestedByName,
    requestedAt: financialCorrectionRequests.requestedAt,
  }).from(financialCorrectionRequests)
    .where(and(
      eq(financialCorrectionRequests.patientId, patientId),
      eq(financialCorrectionRequests.targetType, "payment"),
      eq(financialCorrectionRequests.status, "pending"),
    ));
  const out = new Map<number, PendingCorrectionMark>();
  for (const r of rows) {
    out.set(Number(r.targetId), {
      requestId: r.requestId, action: r.action, requestedBy: r.requestedBy ?? null,
      requestedByName: r.requestedByName ?? null,
      requestedAt: r.requestedAt ? new Date(r.requestedAt as any).toISOString() : null,
    });
  }
  return out;
}

export async function countPendingCorrections(): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` })
    .from(financialCorrectionRequests)
    .where(eq(financialCorrectionRequests.status, "pending"));
  return row?.n ?? 0;
}
