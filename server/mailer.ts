// **بريدُ النظام إلى المالك** (§4.km) — ناقلٌ واحد للنسخة الاحتياطية وتقرير الدخل، وسببُ الفشل بالعربية.
import nodemailer from "nodemailer";

export interface MailCredentials { user: string; pass: string }

/** الاعتمادُ من البيئة. Google تعرض كلمةَ مرور التطبيقات أربعَ مجموعاتٍ بينها فراغات — فتُلصق كما هي وتُنزع هنا. */
export function mailCredentials(env: NodeJS.ProcessEnv = process.env): MailCredentials | null {
  const user = (env.GMAIL_USER ?? "").trim();
  const pass = (env.GMAIL_APP_PASSWORD ?? "").replace(/\s+/g, "");
  return user && pass ? { user, pass } : null;
}

export function ownerMailTransport(c: MailCredentials) {
  return nodemailer.createTransport({ service: "gmail", auth: { user: c.user, pass: c.pass } });
}

export const MAIL_MISSING_REASON = "إعداد البريد ناقص في الخادم: GMAIL_USER أو GMAIL_APP_PASSWORD.";

/** سببٌ يفهمه المالك ويعرف منه الخطوةَ التالية — ولا يحمل نصَّ الخطأ الخام ولا أيَّ سرّ. */
export function mailFailureReason(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  if (e.code === "EAUTH" || Number(e.responseCode) === 535) {
    return "رفض Gmail كلمةَ مرور التطبيقات. تغييرُ كلمة مرور البريد يُبطلها، فأنشئ واحدةً جديدة وضعها في GMAIL_APP_PASSWORD في Render.";
  }
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNRESET"].includes(String(e.code))) {
    return "تعذّر الاتصال بخادم البريد.";
  }
  return "خطأ غير متوقّع — تفصيلُه في سجلّ الخادم.";
}
