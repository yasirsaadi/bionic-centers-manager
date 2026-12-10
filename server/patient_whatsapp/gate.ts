// بوّابةُ تفعيل واتساب المرضى (§4.jm — قرارُ المالك ٢٠٢٦-١٢-٠٩).
//
// ══ لماذا بوّابةٌ فوق الإعداد ═══════════════════════════════════════════
// حسابُ Meta الجديد («مركز بايونك للعلاج الطبيعي») والقالبان `bionic_patient_welcome` و`bionic_patient_update` قيد المراجعة.
// وقرارُ المالك: **لا رسالةَ واتساب لأيّ مريض قبل موافقة Meta وتجربةٍ واحدة ناجحة إلى رقمٍ يوافق عليه هو**. فلصقُ التوكن
// واسمَي القالبين في Render وحدهما **لا يكفيان** ليبدأ الطابور — كان يكفيان قبل اليوم.
//
// الطابورُ يرسل حين تجتمع الثلاثة كلُّها:
//   ١. الإعدادُ كاملاً (`patientWhatsappConfig` واسمُ قالب النوع) — كما كان.
//   ٢. **تجربةٌ ناجحة** إلى `PATIENT_WHATSAPP_TEST_RECIPIENT` من «الإعدادات ⟵ واتساب المرضى» — يُختم وقتُها في
//      `system_settings` (`patient_whatsapp_test_ok_at`)، والتوكنُ لا يُخزَّن.
//   ٣. **مفتاحُ المالك** `PATIENT_WHATSAPP_SENDING_ENABLED=true` في Render — يضعه بنفسه بعد أن يرى التجربة تصل.
//
// **والموافقةُ والمنعُ الافتراضيّ كما هما**: رايةُ `whatsapp_notifications_enabled` على المريض وجهاتُه لا تُمسّ هنا.
// **والتجربةُ لا تصل مريضاً**: الوجهةُ من البيئة وحدها (لا من الطلب)، وتُردّ إن طابقت رقمَ أيّ ملفّ.

import { sql } from "drizzle-orm";
import { normalizePhone } from "@shared/phone";
import { db } from "../db";
import { storage } from "../storage";
import { sendTemplate, type WhatsappSendResult } from "./client";
import { patientWhatsappConfig, templateNameFor, whatsappDestination, type TemplateKind } from "./config";

export const WHATSAPP_GATE_ENV = {
  sendingEnabled: "PATIENT_WHATSAPP_SENDING_ENABLED",
  testRecipient: "PATIENT_WHATSAPP_TEST_RECIPIENT",
} as const;

/** وقتُ آخر تجربةٍ ناجحة (ISO) — في `system_settings`، بلا رقمٍ ولا توكن. */
export const WHATSAPP_TEST_OK_SETTING = "patient_whatsapp_test_ok_at";

/** أسماءُ القالبين كما أُرسلت للمراجعة في Meta — للعرض والمقارنة، والمعتمَدُ ما في البيئة. */
export const EXPECTED_TEMPLATE_NAMES: Record<TemplateKind, string> = {
  welcome: "bionic_patient_welcome",
  update: "bionic_patient_update",
};

function readEnv(name: string): string {
  const v = process.env[name];
  return typeof v === "string" ? v.trim() : "";
}

/** مفتاحُ المالك — `true` حرفاً وحده؛ أيُّ قيمةٍ أخرى أو غيابُه = مطفأ. */
export function sendingSwitchOn(): boolean {
  return readEnv(WHATSAPP_GATE_ENV.sendingEnabled).toLowerCase() === "true";
}

/** رقمُ التجربة بصيغة E.164 أو `null`. */
export function testRecipientE164(): string | null {
  const raw = readEnv(WHATSAPP_GATE_ENV.testRecipient);
  if (!raw) return null;
  const n = normalizePhone(raw);
  return n.ok ? n.e164 : null;
}

/** آخرُ ثلاثة أرقام — للعرض وحده، فلا يُكشف الرقمُ كاملاً في ردّ. */
export function maskPhone(e164: string | null): string | null {
  return e164 ? `…${e164.slice(-3)}` : null;
}

export async function lastTestOkAt(): Promise<string | null> {
  const v = await storage.getSystemSetting(WHATSAPP_TEST_OK_SETTING);
  return v && v.trim() ? v.trim() : null;
}

/**
 * **سؤالُ الطابور**: هل يجوز إرسالُ واتساب لمريض الآن؟ يُسأل في كلّ دورة. ولا يلمس القاعدةَ إلّا إن كان الإعدادُ والمفتاحُ
 * حاضرين — فمركزٌ لم يُعدّ واتساب لا يدفع استعلاماً كلَّ دقيقة.
 */
export async function whatsappLive(): Promise<boolean> {
  if (!patientWhatsappConfig() || !sendingSwitchOn()) return false;
  try {
    return (await lastTestOkAt()) !== null;
  } catch {
    return false; //  لا قاعدة ⟵ لا إرسال — الإغلاقُ هو الافتراض.
  }
}

export interface WhatsappGateState {
  /** مفعّلٌ للمرضى فعلاً — الثلاثةُ مجتمعة. */
  live: boolean;
  configured: boolean;
  templates: Record<TemplateKind, { configured: boolean; matchesExpected: boolean }>;
  expectedTemplates: Record<TemplateKind, string>;
  testRecipient: string | null;
  testOkAt: string | null;
  switchOn: boolean;
  /** ما ينقص بالعربية، بالترتيب الذي يُكمَل به. */
  missingAr: string[];
}

export async function whatsappGateState(): Promise<WhatsappGateState> {
  const configured = patientWhatsappConfig() !== null;
  const tpl = (k: TemplateKind) => {
    const name = templateNameFor(k);
    return { configured: name.length > 0, matchesExpected: name === EXPECTED_TEMPLATE_NAMES[k] };
  };
  const templates = { welcome: tpl("welcome"), update: tpl("update") };
  const recipient = testRecipientE164();
  const testOkAt = await lastTestOkAt().catch(() => null);
  const switchOn = sendingSwitchOn();
  const missingAr: string[] = [];
  if (!configured) missingAr.push("موافقةُ Meta وإعدادُ الحساب في Render (التوكن ومعرّف الرقم)");
  if (configured && (!templates.welcome.configured || !templates.update.configured)) missingAr.push("اسما القالبين المعتمدَين في Render");
  if (!recipient) missingAr.push("رقمُ التجربة الذي يوافق عليه المالك في Render");
  if (!testOkAt) missingAr.push("تجربةٌ واحدة ناجحة إلى رقم التجربة");
  if (!switchOn) missingAr.push("مفتاحُ التشغيل في Render بعد نجاح التجربة");
  const live = configured && switchOn && testOkAt !== null;
  return { live, configured, templates, expectedTemplates: EXPECTED_TEMPLATE_NAMES, testRecipient: maskPhone(recipient), testOkAt, switchOn, missingAr };
}

export class WhatsappTestError extends Error {
  constructor(public status: number, message: string, public code: string) { super(message); }
}

/** نصوصُ التجربة — لا اسمَ مريض ولا رمزَ ملفٍّ حقيقيّاً. */
export const TEST_BODY_PARAMS: Record<TemplateKind, string[]> = {
  welcome: ["TEST-0000"],
  update: ["TEST-0000", "رسالة تجريبية من النظام — لا إجراء مطلوب"],
};

/**
 *  **رقمُ التجربة ليس رقمَ مريض** — يُقارَن بأرقام الملفّات (ولو في السلّة) وبجهات واتساب كلِّها. والمطابقُ يُردّ:
 *  التجربةُ لا تخرج إلى مريضٍ مهما كتب المشغّلُ في البيئة.
 */
async function recipientIsPatient(e164: string): Promise<boolean> {
  const digits = e164.slice(1);
  const r = await db.execute(sql`
    SELECT 1 FROM patients WHERE phone_e164 = ${e164}
    UNION ALL
    SELECT 1 FROM patient_contacts WHERE channel = 'whatsapp' AND external_id = ${digits}
    LIMIT 1`);
  return (r.rows?.length ?? 0) > 0;
}

let lastTestAt = 0;
const TEST_COOLDOWN_MS = 30_000;

/**
 * تجربةٌ واحدة إلى رقم المالك. **لا تحتاج المفتاح** (هي ما يسبقه)، وتحتاج الإعدادَ واسمَ قالب النوع ورقمَ التجربة.
 * والنجاحُ يُختم في `system_settings`؛ والفشلُ يُردّ بسببه المصنَّف بلا نصّ Meta.
 */
export async function sendWhatsappTest(kind: TemplateKind): Promise<{ result: WhatsappSendResult; okAt: string | null }> {
  if (!patientWhatsappConfig()) throw new WhatsappTestError(409, "واتساب غيرُ مُعدّ بعد — ينتظر موافقة Meta وإعدادَ الحساب في Render", "not_configured");
  if (!templateNameFor(kind)) throw new WhatsappTestError(409, "اسمُ القالب لهذا النوع غيرُ مضبوط في Render", "no_template");
  const recipient = testRecipientE164();
  if (!recipient) throw new WhatsappTestError(409, "رقمُ التجربة غيرُ مضبوط في Render", "no_test_recipient");
  const to = whatsappDestination(recipient);
  if (!to) throw new WhatsappTestError(409, "رقمُ التجربة غيرُ صالح", "no_test_recipient");
  if (await recipientIsPatient(recipient)) {
    throw new WhatsappTestError(409, "رقمُ التجربة مسجَّلٌ لمريض — اختر رقماً ليس لأيّ ملفّ", "recipient_is_patient");
  }
  const now = Date.now();
  if (now - lastTestAt < TEST_COOLDOWN_MS) throw new WhatsappTestError(429, "انتظر نصفَ دقيقة بين تجربتين", "cooldown");
  lastTestAt = now;

  const result = await sendTemplate(to, kind, TEST_BODY_PARAMS[kind]);
  let okAt: string | null = null;
  if (result.ok) {
    okAt = new Date().toISOString();
    await storage.setSystemSetting(WHATSAPP_TEST_OK_SETTING, okAt);
  }
  return { result, okAt };
}

/** للاختبار وحده. */
export function resetWhatsappTestCooldownForTests(): void { lastTestAt = 0; }
