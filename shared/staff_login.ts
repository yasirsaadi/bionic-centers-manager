// **حدُّ محاولات دخول الموظّفين** (قرارُ المالك ٢٠٢٦-١٢-٠٣: «٥ محاولات للموظفين مع تنبيه كم بقي لديه»).
//   • خمسُ محاولاتٍ خاطئة لاسم المستخدم من الجهاز نفسِه ⟵ إيقافُ ربعَ ساعة، وكلُّ رفضٍ يقول كم بقي.
//   • **والاسمُ من كلّ الأجهزة معاً** (المراجعةُ المستقلّة — تبديلُ العناوين): بعد عشرين خطأً في الساعة يُبطَّأ — محاولةٌ في الدقيقة — لا يُقفل،
//     فلا يستطيع أحدٌ أن يُغلق على الموظّف (ولا المالك) حسابَه بالتخمين.
//   • **والجهازُ (أو الشبكة) بأيّ أسماء**: ثلاثون خطأً في الساعة ⟵ تُردّ المحاولاتُ الخاطئة منه، **وكلمةُ السرّ الصحيحة تمرّ** (شبكةُ فرعٍ أو هاتفٍ مشتركة لا تُغلق على الجميع).
// الرسالةُ واحدة لا تقول أيَّ الحقلين أخطأ. قاعدةٌ واحدة للخادم والواجهة.
export const STAFF_LOGIN_MAX_FAILURES = 5;
export const STAFF_IP_MAX_FAILURES = 30;
export const STAFF_ACCOUNT_SLOW_AFTER = 20;
export const STAFF_ACCOUNT_SLOW_SECONDS = 60;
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
const minutes = (sec: number) => Math.max(1, Math.ceil(sec / 60));
export function staffLoginLockedText(retryAfterSec: number): string {
  return `أُوقف الدخول بهذا الاسم من هذا الجهاز مؤقتاً بعد ${STAFF_LOGIN_MAX_FAILURES} محاولات خاطئة — حاول بعد ${minutes(retryAfterSec)} دقيقة، أو من جهازٍ آخر، أو اطلب من المسؤول تغيير كلمة السر`;
}
export const STAFF_ACCOUNT_SLOW_MESSAGE = "كثرت المحاولات الخاطئة على هذا الاسم — انتظر دقيقةً ثمّ حاول، أو اطلب من المسؤول تغيير كلمة السر";
export const STAFF_IP_LOCKED_MESSAGE = "كثرت المحاولات الخاطئة من هذه الشبكة — تأكّد من اسم المستخدم وكلمة السر، أو حاول بعد ربع ساعة";
