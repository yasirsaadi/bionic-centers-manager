// عامل الصادر — يقرأ المستحقّ ويرسله عبر واتساب.
//
// ══ الموضع في السلسلة ═══════════════════════════════════════════════════
// حدثُ مريض (أو حفظُ ملفّ) ⇒ صفٌّ في الصادر **داخل معاملة العمل** ⇒ **هنا**
// ⇒ Meta. وهذا الفاصل هو ما يجعل عطلَ واتساب غيرَ مؤثّر: المعاملةُ التجارية
// انتهت وثُبِّتت قبل أن يبدأ هذا العامل، فلا شيءَ يتراجع مهما فشل الإرسال.
// **ولا يُردّ تسجيلُ مريضٍ لأن Meta متعثّرة.**
//
// ══ ولا حلقة ضيّقة ══════════════════════════════════════════════════════
// دورة كل دقيقة، وكل دورة تأخذ دفعةً محدودة. والفشل يؤجَّل بتباعد متزايد
// لا يُعاد فوراً. فرقمٌ حظر المركز لا يُنتج آلاف النداءات.
//
// ══ وقالبٌ لا يُضبَط ليس فشلاً ══════════════════════════════════════════
// مشغّلٌ لم يُنهِ اعتماد قالبه في Meta بعدُ **لا تُحرَق صفوفُه**: لا تُحجَز،
// ولا يُنادى المزوّد، ولا يُزاد عدّادُ محاولة. تبقى `pending` بـ٠ محاولات
// حتى يظهر اسمُ القالب — ثم تُرسَل الصفوفُ **نفسُها** بلا تدخّل.

import { renderNotification, renderTelegramText, templateKindFor, WELCOME_NOTIFICATION_TYPES } from "./render";
import { patientBotEnabled, patientBotStatusLine } from "../patient_telegram/config";
import { sendMessage } from "../patient_telegram/client";
import {
  patientWhatsappEnabled, patientWhatsappStatusLine, templateReady, type TemplateKind,
} from "../patient_whatsapp/config";
import { sendTemplate } from "../patient_whatsapp/client";
import { whatsappLive } from "../patient_whatsapp/gate";
import { patientCodeOf } from "../patient_code/store";
import { isCanonicalPatientCode } from "@shared/patient_code";
import {
  claimDue, contactForDelivery, markFailed, markSent, markSkipped,
  PATIENT_CHANNEL, TELEGRAM_CHANNEL, type DeliveryErrorCode, type TypeFilter,
} from "./outbox";

/** كل دقيقة. الإشعارُ ليس آنيّاً بطبعه، والدفعة تُفرِّغ المتراكم سريعاً. */
export const DISPATCH_INTERVAL_MS = 60_000;
const BATCH = 20;

export interface DispatchSummary {
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * أنواعُ القوالب الجاهزة الآن — تُحسَب في كلّ دورة.
 *
 * متغيّرٌ يُضاف على Render يبدأ الإرسالَ في الدورة التالية بلا نشرِ شيفرة،
 * والصفوفُ التي كانت تنتظر تجد طريقَها من تلقائها.
 */
function readyKinds(): TemplateKind[] {
  return (["welcome", "update"] as const).filter((k) => templateReady(k));
}

/**
 * تصفيةُ الأنواع المؤهَّلة — **تدخل جملةَ الاختيار قبل `LIMIT`**.
 *
 * ══ ولماذا قبله لا بعده ════════════════════════════════════════════════
 * الدفعةُ محدودة والترتيبُ بالأقدم. فلو صُفّيت بعد الحجز لاستهلك غيرُ
 * المؤهَّل سعةَ الدفعة كلَّها ثم أُعيد — ويبقى المؤهَّلُ خلفه **لا يُحجَز
 * أبداً**. مركزٌ لم يعتمد قالبَ ترحيبه وعنده ثلاثون ترحيباً مستحقّاً كان
 * سيمنع تحديثَ تصنيعٍ واحداً خلفها إلى الأبد.
 *
 * والاشتقاقُ من `WELCOME_NOTIFICATION_TYPES` وحدها — **ولا كتالوجَ ثانٍ**:
 * «التحديث» فئةٌ مفتوحة (كلُّ نوعٍ ليس ترحيباً)، فتُوصَف بالنفي لا بالعدّ.
 */
function eligibleTypes(kinds: TemplateKind[]): TypeFilter {
  const welcome = kinds.includes("welcome");
  const update = kinds.includes("update");
  if (welcome && update) return null;                       // الكلّ مؤهَّل
  if (welcome) return { only: WELCOME_NOTIFICATION_TYPES }; // الترحيبُ وحده
  return { except: WELCOME_NOTIFICATION_TYPES };            // كلُّ ما عداه
}

/**
 * دورة واحدة. تُصدَّر كي يستدعيها الاختبار مباشرةً — وكي يُكبَس عليها فور
 * حفظ المريض فيصل الترحيب في ثوانٍ لا في دقيقة.
 *
 * **لا ترمي أبداً**: هي تعمل في مؤقّت، ورميةٌ غير ملتقَطة هناك تُسقط
 * العملية كلّها على Render.
 */
/**
 *  **دورةٌ واحدة = قناتان مستقلّتان** (§4.bl): واتساب كما كانت بحرفها، ثمّ تلغرام. كلٌّ تطالب بصفوف قناتها وحدها
 *  (`claimDue(..., [channel])`) فلا تلمس إحداهما صفَّ الأخرى، وتعطّلُ واحدة لا يوقف الثانية.
 */
//  **وتلغرامُ المرضى تقاعد (§4.jm — قرارُ المالك ٢٠٢٦-١٢-٠٩)**: الدورةُ واتساب وحده. `dispatchTelegram` باقيةٌ للتاريخ
//  ولا تطالب بصفّ (`patientBotEnabled()` = خطأ دائماً)، وصفوفُ تلغرام القديمة المعلَّقة تبقى كما هي — لا تُحذف ولا تُرسَل.
export async function dispatchOnce(limit = BATCH): Promise<DispatchSummary> {
  return await dispatchWhatsapp(limit);
}

/**
 *  **تلغرام** — نصٌّ كامل من `renderTelegramText` (لا قوالب)، والرمزُ يُقرأ حيّاً. معطَّلٌ بلا متغيّرات البيئة ⟵ لا يطالب
 *  بصفّ، فتبقى صفوفُه `pending` حتى يُفعَّل. وجهةٌ مسحوبة أو قناةٌ مختلفة ⟵ `skipped` (كواتساب).
 */
export async function dispatchTelegram(limit = BATCH): Promise<DispatchSummary> {
  const summary: DispatchSummary = { claimed: 0, sent: 0, failed: 0, skipped: 0 };
  if (!patientBotEnabled()) return summary;

  let claimed: Awaited<ReturnType<typeof claimDue>>;
  try {
    claimed = await claimDue(limit, [TELEGRAM_CHANNEL], null);
  } catch {
    console.error("[patient-notifications] telegram claim failed");
    return summary;
  }

  for (const row of claimed) {
    try {
      summary.claimed++;
      const contact = await contactForDelivery(row.patientContactId);
      if (!contact || contact.revokedAt !== null || contact.channel !== row.channel) {
        await markSkipped(row.id);
        summary.skipped++;
        continue;
      }
      const text = renderTelegramText(row.notificationType, row.payload as any, await patientCodeOf(row.patientId));
      if (!text) {
        await markSkipped(row.id, "render_failed");
        summary.skipped++;
        continue;
      }
      const res = await sendMessage(contact.externalId, text);
      if (res.ok) {
        await markSent(row.id);
        summary.sent++;
        continue;
      }
      const code: DeliveryErrorCode =
        res.reason === "timeout" ? "telegram_timeout"
        : res.reason === "network" ? "telegram_network"
        : res.reason === "disabled" ? "telegram_disabled"
        : "telegram_api_error";
      await markFailed(row.id, row.attemptCount, code);
      summary.failed++;
    } catch {
      console.error("[patient-notifications] telegram delivery failed");
      try {
        await markFailed(row.id, row.attemptCount, "telegram_api_error");
        summary.failed++;
      } catch { /* القاعدة نفسها متعثّرة — الدورة التالية تلتقطه */ }
    }
  }
  return summary;
}

/** **واتساب — بحرفها كما كانت** قبل عودة تلغرام (لا تغيير في السلوك). */
export async function dispatchWhatsapp(limit = BATCH): Promise<DispatchSummary> {
  const summary: DispatchSummary = { claimed: 0, sent: 0, failed: 0, skipped: 0 };
  if (!patientWhatsappEnabled()) return summary;
  //  **بوّابةُ التفعيل (§4.jm)**: الإعدادُ وحده لا يكفي — تجربةٌ ناجحة إلى رقم المالك ومفتاحُه في Render. وقبلهما لا حجزَ
  //  ولا نداء: الصفوفُ تبقى `pending` بـ٠ محاولات كما تبقى بلا قالب.
  if (!(await whatsappLive())) return summary;

  // **ولا حجزَ لنوعٍ لا قالبَ له.** الحجزُ يعني نداءً ثم فشلاً ثم تباعدَ
  // إعادةٍ لا يعالج شيئاً — والمشغّلُ لم يخطئ، هو فقط لم ينتهِ بعد.
  const kinds = readyKinds();
  if (kinds.length === 0) return summary;

  let claimed: Awaited<ReturnType<typeof claimDue>>;
  try {
    // **والتصفيةُ بالقالب تدخل SQL** — فلا يستهلك غيرُ المؤهَّل سعةَ الدفعة
    // ولا يُقفَل، ويبقى `pending` بـ٠ محاولات، ويُحجَز المؤهَّلُ خلفه.
    claimed = await claimDue(limit, [PATIENT_CHANNEL], eligibleTypes(kinds));
  } catch {
    console.error("[patient-notifications] claim failed");
    return summary;
  }

  for (const row of claimed) {
    try {
      const kind = templateKindFor(row.notificationType);
      // **حزامُ سباقٍ لا مسارٌ عاديّ**: التصفيةُ وقعت في SQL أعلاه، فلا يصل
      // هنا غيرُ مؤهَّل إلا إن تغيّر الإعدادُ بين الحجز والإرسال. ويُعاد
      // حينها إلى الطابور **بلا عدّ محاولة** — لا فشلاً ولا تخطّياً.
      if (!kinds.includes(kind)) {
        await markPendingAgain(row.id);
        continue;
      }
      summary.claimed++;

      // ── جهة الاتصال تُقرأ الآن لا وقت الاستحقاق ──────────────────────
      // بينهما قد تُسحَب: الموظّف أوقف الإشعارات، أو غيّر الرقم. فالمسحوبة
      // تُخطّى ولا تُرسَل — والقراءةُ الحيّة هي ما يجعل ذلك ممكناً أصلاً،
      // ولذلك لا يُخزَّن الرقمُ في الصادر.
      const contact = await contactForDelivery(row.patientContactId);
      if (!contact || contact.revokedAt !== null || contact.channel !== row.channel) {
        await markSkipped(row.id);
        summary.skipped++;
        continue;
      }

      const param = renderNotification(row.notificationType, row.payload as any);
      if (!param) {
        // نوعٌ لا نصّ له أو حمولة ناقصة: يُخطّى ولا يُعاد إلى الأبد.
        await markSkipped(row.id, "render_failed");
        summary.skipped++;
        continue;
      }

      // ── معامِلاتُ القالب: واحدٌ للترحيب، اثنان للتحديث ─────────────────
      // الترحيبُ لا يحتاج شيئاً إضافياً: `param` هو رمزُ المريض نفسُه أصلاً
      // (`welcomeParam` في `render.ts`). والتحديثُ يحتاج **هويّةَ الملفّ**
      // إلى جانب نصّ الحالة — فيُقرأ رمزُ المريض القانونيّ حيّاً من صفّه
      // عبر `patientCodeOf` (المرجعُ الوحيد لهذه القراءة،
      // `patient_code/store.ts`) بمعرّف الصفّ نفسِه (`row.patientId`)، لا
      // من الحمولة المخزَّنة ولا من أيّ نسخةٍ ثانية.
      let bodyParams: string[];
      if (kind === "welcome") {
        bodyParams = [param];
      } else {
        const code = await patientCodeOf(row.patientId);
        // رمزٌ مفقودٌ أو فاسد — لا يُفترَض وقوعه (العمودُ مقفلٌ بـNOT NULL
        // وقيدِ صيغةٍ معاً، ترحيل ٠٥٢) لكنّ الحارس لا يفترض. ونفسُ رمز «لا
        // نصّ له» أعلاه: قالبٌ بمعامِل هويّةٍ ناقص أخطرُ من رسالةٍ لا تصل.
        if (!isCanonicalPatientCode(code)) {
          await markSkipped(row.id, "render_failed");
          summary.skipped++;
          continue;
        }
        bodyParams = [code, param];
      }

      const res = await sendTemplate(contact.externalId, kind, bodyParams);
      if (res.ok) {
        await markSent(row.id);
        summary.sent++;
        continue;
      }

      const code: DeliveryErrorCode =
        res.reason === "timeout" ? "whatsapp_timeout"
        : res.reason === "network" ? "whatsapp_network"
        : res.reason === "disabled" ? "whatsapp_disabled"
        : res.reason === "template_error" ? "whatsapp_template_error"
        : res.reason === "no_template" ? "whatsapp_template_error"
        : "whatsapp_api_error";
      await markFailed(row.id, row.attemptCount, code);
      summary.failed++;
    } catch {
      // خطأ غير متوقَّع على صفٍّ واحد لا يوقف الدفعة. ولا يُطبع نصّه: قد
      // يحمل جسمَ خطأ Graph وفيه معرّفات.
      console.error("[patient-notifications] delivery failed");
      try {
        await markFailed(row.id, row.attemptCount, "whatsapp_api_error");
        summary.failed++;
      } catch { /* القاعدة نفسها متعثّرة — الدورة التالية تلتقطه */ }
    }
  }
  return summary;
}

/**
 * يعيد صفّاً محجوزاً إلى الطابور **بلا عدّ محاولة ولا رمزِ خطأ**.
 *
 * لأن ما وقع ليس فشلَ إرسال: لم يُنادَ مزوّدٌ أصلاً. وعدُّه محاولةً كان
 * سيدفعه في تباعدٍ متزايد حتى ستّ ساعات — عقوبةً على إعدادٍ لم يكتمل.
 */
async function markPendingAgain(id: number): Promise<void> {
  const { deliveriesTable, eq } = await import("./outbox");
  const { db } = await import("../db");
  await db.update(deliveriesTable)
    .set({ status: "pending", lockedAt: null, nextAttemptAt: new Date(), updatedAt: new Date() })
    .where(eq(deliveriesTable.id, id));
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/**
 * يبدأ العامل الدوري. **لا تداخل**: دورة لا تبدأ قبل أن تنتهي سابقتها،
 * وإلا تسابقتا على الطابور نفسه في كل دقيقة بطيئة.
 */
export function startNotificationDispatcher(): void {
  if (timer) return;

  // ── سطرُ الحالةِ الواحد — **أسماءُ الناقص لا قيمُه** ─────────────────────
  // كان هنا نصّان مكتوبان باليد، وكلاهما يُخفي ما يلزم لتشخيص العطل:
  // «غيرُ مضبوط» بلا أن **يسمّي** المتغيّرَ الناقص، فلا يعرف المشغّل أيَّ
  // اسمٍ يضيف؛ و«بدأ العامل» ولو لم يُضبَط اسمُ قالبٍ واحد — فحالةٌ لا
  // تُرسِل حرفاً واحداً تُقرأ في سجلّ الإقلاع سليمةً تماماً.
  //
  // و`patientWhatsappStatusLine` كُتبت لهذا بعينه (`patient_whatsapp/
  // config.ts`) **وبقيت بلا مُنادٍ واحد** — شيفرةٌ ميّتة لا سطرَ حالة.
  // وأشكالُها الثلاثة تقول حالةَ العامل كاملةً بلا سطرٍ ثانٍ:
  //   `disabled — missing env: …`     ⟶ لا مؤقّتَ يبدأ، والناقصُ مسمّى.
  //   `enabled — templates pending: …` ⟶ المؤقّتُ يبدأ، وكلُّ دورةٍ تعيد
  //                                       قراءةَ القوالب فيبدأ الإرسالُ
  //                                       من تلقائه حين يظهر الاسم.
  //   `enabled`                        ⟶ مضبوطٌ بالكامل.
  //
  // **وأسماءٌ لا قيم**: التوكنُ سرٌّ، وسجلُّ Render يُقرأ ويُحفَظ.
  console.log(patientWhatsappStatusLine());
  console.log(patientBotStatusLine());

  //  المؤقّتُ لواتساب وحده (تلغرامُ المرضى تقاعد — §4.jm)، وكلُّ دورةٍ تسأل البوّابةَ قبل أن تحجز.
  if (!patientWhatsappEnabled()) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    void dispatchOnce()
      .catch(() => { /* dispatchOnce لا ترمي، وهذا حزامٌ ثانٍ */ })
      .finally(() => { running = false; });
  }, DISPATCH_INTERVAL_MS);
  // لا يمنع الخروج: خدمةٌ تُغلق لا تنتظر مؤقّتاً.
  timer.unref?.();
}

export function stopNotificationDispatcher(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

/**
 * كبسة واحدة بعد فعلٍ يستحقّ رسالةً فوريّة (حفظُ مريضٍ مثلاً) — «أطلق
 * وانسَ». فشلها لا يعني شيئاً: الدورة الدورية ستلتقط ما بقي.
 */
export function nudgeDispatcher(): void {
  void dispatchOnce().catch(() => { /* الدورة الدورية تكفي */ });
}
