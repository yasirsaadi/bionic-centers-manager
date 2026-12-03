// **حدُّ محاولات دخول الموظّفين** (قرارُ المالك ٢٠٢٦-١٢-٠٣: «٥ محاولات للموظفين مع تنبيه كم بقي لديه»).
// خمسُ محاولاتٍ خاطئة لاسم المستخدم من الجهاز نفسِه ⟵ إيقافٌ ربعَ ساعة، وكلُّ رفضٍ يقول كم بقي. ومن الجهاز نفسِه بأيّ أسماء ثلاثون في الساعة.
// الرسالةُ واحدة لا تقول أيَّ الحقلين أخطأ (فلا يُعرف من الرفض أيُّ اسمٍ موجود). قاعدةٌ واحدة للخادم والواجهة.
export const STAFF_LOGIN_MAX_FAILURES = 5;
export const STAFF_IP_MAX_FAILURES = 30;
export const STAFF_LOCK_MINUTES = 15;
export const STAFF_WINDOW_MINUTES = 60;

const ATTEMPTS: Record<number, string> = { 1: "محاولةٌ واحدة", 2: "محاولتان" };
export const attemptsLeftPhrase = (n: number): string => ATTEMPTS[n] ?? `${n} محاولات`;

export const STAFF_LOGIN_FAILED_MESSAGE = "اسم المستخدم أو كلمة السر غير صحيحة";
export function staffLoginFailedText(left: number): string {
  if (left <= 0) return STAFF_LOGIN_FAILED_MESSAGE;
  if (left === 1) return `${STAFF_LOGIN_FAILED_MESSAGE} — انتبه: بقيت لك محاولةٌ واحدة، وبعدها يُوقف الدخول ${STAFF_LOCK_MINUTES} دقيقة`;
  return `${STAFF_LOGIN_FAILED_MESSAGE} — بقيت لك ${attemptsLeftPhrase(left)}`;
}
export function staffLoginLockedText(retryAfterSec: number): string {
  const min = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `أُوقف الدخول بهذا الاسم مؤقتاً بعد ${STAFF_LOGIN_MAX_FAILURES} محاولات خاطئة — حاول بعد ${min} دقيقة، أو اطلب من المسؤول تغيير كلمة السر`;
}
