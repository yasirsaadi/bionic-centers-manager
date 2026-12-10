// نقطة webhook لبوت المريض — **النقطة العامّة الوحيدة في النظام**.
//
// ══ لماذا هي بلا جلسة، وما يحرسها بدلاً منها ═══════════════════════════
// تلغرام هو مَن يناديها، ولا جلسة له. فالحارس سرٌّ مشترك يرسله تلغرام في
// ترويسة `X-Telegram-Bot-Api-Secret-Token` — ويُقارَن **مقارنةً ثابتة
// الزمن**، ولا يُقبل من مسار العنوان ولا من جسم الطلب: الترويسة لا تُكتب
// في سجلّات الوسطاء ولا في مراجع المتصفّح، أما سلسلة الاستعلام فتُكتب في
// كليهما — فسرٌّ يمرّ فيها يُسرَّب بمجرّد استعماله.
//
// ══ ولا ثقة بشكل الرسالة ════════════════════════════════════════════════
// ما يصل هنا نصٌّ من الإنترنت. كل حقل يُفحص قبل قراءته، وما لا نفهمه
// يُتجاهَل بـ200: المجموعات والقنوات والرسائل المعدَّلة والأزرار وأي أمرٍ
// آخر. و200 هنا ليست تساهلاً — هي ما يمنع تلغرام من إعادة إرسال ما لن
// نعالجه أبداً حتى ييأس.
//
// ══ والربط أوّلاً، والرسالة بعده ════════════════════════════════════════
// الهوية تُربَط في القاعدة، ثم تُرسَل رسالة التأكيد. فشلُ الإرسال — شبكةً
// أو مهلةً — **لا يتراجع عن ربطٍ نجح**: المريض مرتبط فعلاً، وإلغاء ذلك
// لأن رسالةً لم تصل يقلب نجاحاً إلى فشل بلا سبب.
//
// ══ ولا تمييز في الرسائل ════════════════════════════════════════════════
// «غير موجودة» و«مسحوبة» و«مستهلَكة» و«منتهية» تُجيب بنصٍّ **واحد**. فرقٌ
// في الردّ يجعل الرابط أداةَ استكشاف: مَن يجرّب نصوصاً يعرف أيّها كان
// موجوداً يوماً. والمريض لا يحتاج التفريق أصلاً — علاجه واحد: اطلب رابطاً
// جديداً من المركز.

import type { Express } from "express";
import { createHash, timingSafeEqual } from "crypto";
import { redeemLinkToken, LinkTokenError, patientsForExternalId } from "../patient_contacts/store";
// الرمز وحده — هذه الوحدة لا تعرف الملفّ ولا تقرأ منه شيئاً آخر.
import { patientCodesFor } from "../patient_code/store";
import { patientBotConfig, patientBotStatusLine, PATIENT_TELEGRAM_RETIRED, PATIENT_WEBHOOK_PATH, publicBaseUrl } from "./config";
import { cardPatientIdsForTelegram } from "../patient_card/store";
import { sendMessage } from "./client";
// الوسيط: هو مَن يعرف التصنيع، لا هذه الوحدة.
import { redeemAndWelcome } from "../patient_notifications/telegram_link";
import { nudgeDispatcher } from "../patient_notifications/dispatcher";

export { PATIENT_WEBHOOK_PATH };
const SECRET_HEADER = "x-telegram-bot-api-secret-token";

/** رسائل المريض — عربية، قصيرة، وبلا معلومة داخلية واحدة. */
export const MESSAGES = {
  linked: "تم ربط حساب Telegram بملف المريض بنجاح.",
  invalid: "رابط الربط غير صالح أو انتهت صلاحيته. يرجى طلب رابط جديد من المركز.",
  noPayload: "لبدء الربط، افتح رابط الربط الذي زوّدك به المركز.",
  noLinkedPatient: "لا يوجد ملف مريض مرتبط بهذا الحساب حالياً. يرجى طلب رابط ربط جديد من المركز.",
  //  بطاقةُ المريض (§4.bv).
  cardReady: "بطاقتك في مراكز د. ياسر الساعدي جاهزة — اضغط الزرّ لفتحها.",
  cardUnavailable: "البطاقة غير متاحة لحسابك بعد. سيخبرك المركز حين تُفعَّل.",
  cardButton: "فتح بطاقتي",
} as const;

/** «/card» أو «بطاقتي» — بلا وسائط، كـ`/id`. */
export function isCardCommand(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const t = text.trim();
  return /^\/card(?:@[A-Za-z0-9_]+)?$/.test(t) || t === "بطاقتي";
}

/** زرُّ فتح البطاقة داخل تلغرام (`web_app`) — أو `null` حين لا عنوانَ عامّاً. */
export function cardButtonMarkup(): unknown | null {
  const base = publicBaseUrl();
  if (!base) return null;
  return { inline_keyboard: [[{ text: MESSAGES.cardButton, web_app: { url: `${base}/card` } }]] };
}

/**
 * مقارنة ثابتة الزمن للسرّ.
 *
 * تُقارَن **بصمتا** النصّين لا النصّان: `timingSafeEqual` ترمي على اختلاف
 * الطول، فالمقارنة المباشرة كانت تُسرّب طول السرّ عبر فرق المسار. والبصمتان
 * بطولٍ واحد دائماً، فلا يبقى إلا زمنٌ ثابت.
 */
function secretMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || provided.length === 0) return false;
  const a = createHash("sha256").update(provided, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * حمولة `/start` إن وُجدت.
 *
 * `null` تعني «ليس أمر بدء» فيُتجاهَل الطلب، و`""` تعني «بدءٌ بلا حمولة»
 * فيُرشَد المريض. والتفريق مقصود: أمرٌ آخر لا يستحقّ رسالة، وبدءٌ عارٍ
 * يستحقّها.
 */
export function parseStartPayload(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const match = text.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?$/);
  if (!match) return null;
  return match[1] ?? "";
}

/**
 * هل هي `/id` — أمرُ «ما رمز ملفّي؟».
 *
 * بلا وسائط إطلاقاً: `/id 5` ليست أمراً بل محاولةُ استعلامٍ عن ملفٍّ آخر،
 * فتُتجاهَل صامتةً كأي أمرٍ مجهول. والهوية من تلغرام وحده على أي حال.
 */
export function isIdCommand(text: unknown): boolean {
  if (typeof text !== "string") return false;
  return /^\/id(?:@[A-Za-z0-9_]+)?$/.test(text.trim());
}

/**
 * نصّ الردّ على `/id`.
 *
 * حسابٌ واحد قد يكون مربوطاً بأكثر من ملفّ مشروعاً (أبٌ يتابع ابنيه)، فكلّ
 * الرموز الحالية تُعرَض. **ولا شيء غيرها**: لا اسم، ولا تشخيص، ولا جهاز،
 * ولا مال، ولا هاتف، ولا رقم صفّ — فمن يصل إلى الحساب لا يصل إلى الملفّ.
 *
 * وبلا ربطٍ نشِط: نصٌّ عامّ واحد. لا يفرّق بين «لا حساب» و«حسابٌ سُحب
 * ربطه» — الفرقُ في الردّ يجعل البوت أداةَ استكشاف، وعلاجُ الحالتين واحد.
 */
export function patientCodesMessage(codes: string[]): string {
  if (codes.length === 0) return MESSAGES.noLinkedPatient;
  if (codes.length === 1) return `رمز المريض الخاص بك: ${codes[0]}`;
  return "رموز الملفّات المرتبطة بحسابك:\n" + codes.map((c) => `• ${c}`).join("\n");
}

/**
 *  **ضبطُ الـwebhook تلقائياً عند الإقلاع** (§4.bl) — كي لا يحتاج المالكُ طرفيّةً تحمل السرّ. إن كان البوتُ مُعدّاً وعنوانُ
 *  الخادم معروفاً (`PATIENT_TELEGRAM_WEBHOOK_BASE_URL`، وإلّا `RENDER_EXTERNAL_URL` الذي تضعه Render بنفسها) ⟵ `setWebhook`
 *  بالسرّ في ترويسة تلغرام. «أطلق وانسَ»: فشلُه يُطبع سطراً بلا توكن ولا يُسقط الإقلاع. والسكربتُ اليدويّ باقٍ للتشخيص.
 */
export async function ensurePatientWebhook(): Promise<"set" | "skipped" | "failed"> {
  const config = patientBotConfig();
  const base = publicBaseUrl();
  if (!config || !base) return "skipped";
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.token}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `${base}${PATIENT_WEBHOOK_PATH}`,
        secret_token: config.webhookSecret,
        allowed_updates: ["message"],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const out = (await res.json().catch(() => ({}))) as { ok?: boolean };
    if (out.ok) {
      console.log(`[patient-telegram] webhook set on ${base}${PATIENT_WEBHOOK_PATH}`);
      return "set";
    }
    console.error(`[patient-telegram] setWebhook failed with status ${res.status}`);
    return "failed";
  } catch (err) {
    console.error(`[patient-telegram] setWebhook error (${err instanceof Error ? err.name : "Unknown"})`);
    return "failed";
  }
}

export function registerPatientTelegramWebhook(app: Express) {
  console.log(patientBotStatusLine());
  void ensurePatientWebhook();

  app.post(PATIENT_WEBHOOK_PATH, async (req: any, res) => {
    //  **متقاعد (§4.jm)**: ٢٠٠ بلا قراءةٍ ولا ردّ — فلا يعيد تلغرامُ المحاولةَ إلى ما لا نهاية، ولا تخرج رسالةٌ لمريض، ولا ربط.
    if (PATIENT_TELEGRAM_RETIRED) return res.json({ ok: true });
    const config = patientBotConfig();
    // معطَّل ⇒ لا يُقبل شيء. غياب السرّ لا يعني «بلا حارس».
    if (!config) return res.status(503).json({ ok: false });

    // **الترويسة وحدها** — لا سلسلة استعلام ولا جسم.
    if (!secretMatches(req.headers?.[SECRET_HEADER], config.webhookSecret)) {
      return res.status(401).json({ ok: false });
    }

    try {
      const update = req.body;
      if (!isObject(update)) return res.json({ ok: true });

      // `message` وحدها: تُتجاهَل `edited_message` و`callback_query`
      // و`channel_post` وكل ما سواها بلا أثر.
      const message = update.message;
      if (!isObject(message)) return res.json({ ok: true });

      const chat = message.chat;
      if (!isObject(chat) || chat.type !== "private") return res.json({ ok: true });

      const from = message.from;
      if (!isObject(from)) return res.json({ ok: true });
      const fromId = from.id;
      if (typeof fromId !== "number" && typeof fromId !== "string") return res.json({ ok: true });

      const chatId = String(
        typeof chat.id === "number" || typeof chat.id === "string" ? chat.id : fromId,
      );

      // ══ `/id` — رمزُ ملفّي ═══════════════════════════════════════════
      // **الهوية من تلغرام وحده** (`message.from.id`)، لا من نصّ الرسالة:
      // مَن يكتب رقم ملفٍّ آخر لا يحصل على شيء. والمسحوب ربطُه لا يُحتسب.
      // ولا حدث مريض يُسجَّل: سؤالُ المريض عن رمزه ليس واقعةً في ملفّه.
      if (isIdCommand(message.text)) {
        const contacts = await patientsForExternalId("telegram", String(fromId));
        const codes = await patientCodesFor(contacts.map((c) => c.patientId));
        await sendMessage(chatId, patientCodesMessage(codes));
        return res.json({ ok: true });
      }

      // ══ `/card` · «بطاقتي» — زرُّ البطاقة لمن فُعّلت له (§4.bv) ══════════
      //  الهويّةُ من تلغرام وحده، والبطاقةُ نفسُها تتحقّق من التوقيع ثانيةً عند الفتح.
      if (isCardCommand(message.text)) {
        const ids = await cardPatientIdsForTelegram(String(fromId));
        const markup = ids.length ? cardButtonMarkup() : null;
        await sendMessage(chatId, markup ? MESSAGES.cardReady : MESSAGES.cardUnavailable, markup ?? undefined);
        return res.json({ ok: true });
      }

      const payload = parseStartPayload(message.text);
      if (payload === null) return res.json({ ok: true }); // أمرٌ آخر ⇒ تجاهل صامت

      if (payload === "") {
        await sendMessage(chatId, MESSAGES.noPayload);
        return res.json({ ok: true });
      }

      // **الهوية من تلغرام، وكل ما عداها من التذكرة.** المعرّف نصّاً لا
      // رقماً (معرّفات تلغرام تتجاوز ٣٢-بت)، ولا يُستعمل `username` هويةً
      // فهو يتغيّر، ولا رقم هاتف — ولا ندّعي تحقّقاً لم يجرِ.
      const externalId = String(fromId);

      // **الاستهلاك ورسائله في معاملة واحدة.** تعثّرُ القاعدة يُرجِع
      // الاستهلاك والجهة والصفوف معاً، فيعيد تلغرام المحاولة على تذكرةٍ
      // ما زالت صالحة — بدل مريضٍ مربوط لا يصله شيء ولا أحد يعلم.
      let linked = false;
      try {
        await redeemAndWelcome({ rawToken: payload, externalId });
        linked = true;
      } catch (err) {
        // **الخطأ التقني يصعد** إلى المعالج الخارجي فيردّ 500 ويعيد تلغرام
        // المحاولة. والمبتلَع هنا هو ما كان يصنع الضياع الصامت.
        if (!(err instanceof LinkTokenError)) throw err;
        // منتهية · مسحوبة · مستهلَكة · غير موجودة ⇒ نصٌّ واحد.
        // والمعاد إرساله من تلغرام يقع هنا بـ«مستهلَكة»: بلا صفٍّ ثانٍ،
        // وبلا 500، وبلا تغيير صلة — وهو المطلوب من إعادة المحاولة.
      }

      if (!linked) {
        // لا جهة اتصال ⇒ لا صفّ صادر يُستحقّ له. الردّ مباشر.
        await sendMessage(chatId, MESSAGES.invalid);
        return res.json({ ok: true });
      }

      // كبسة كي يصل الترحيب في ثوانٍ لا في دقيقة. «أطلق وانسَ»، وبعد
      // الحفظ لا قبله.
      nudgeDispatcher();
      return res.json({ ok: true });
    } catch (err) {
      // خطأ غير متوقَّع (قاعدة بيانات مثلاً): **500 عمداً** كي يعيد تلغرام
      // المحاولة. و200 هنا كانت ستبتلع التحديث إلى الأبد.
      // ولا يُطبع الخطأ: قد يحمل نصّ التذكرة من الطلب.
      console.error("[patient-telegram] webhook failed");
      return res.status(500).json({ ok: false });
    }
  });
}
