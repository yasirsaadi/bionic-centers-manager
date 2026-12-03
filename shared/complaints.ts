// **رقمُ الشكاوى لمجموعة مراكز الدكتور ياسر الساعدي** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il التكملة ٢):
// زرٌّ آخرَ كلّ صفحةٍ في تطبيق المريض يفتح واتساب على هذا الرقم برسالةٍ أولى فيها اسمُ المريض ورمزُ ملفّه،
// فيكتب شكواه بعدها. والرقمُ نفسُه في الموقع العام.
export const COMPLAINTS_PHONE_LOCAL = "07844000933";
export const COMPLAINTS_WHATSAPP = "9647844000933";

/** رابطُ واتساب للشكوى برسالةٍ أولى تعرّف بالمريض — بلا هاتفه ولا أيّ بيانٍ آخر. */
export function complaintWhatsappUrl(patient?: { name?: string | null; code?: string | null }): string {
  const who = [patient?.name?.trim(), patient?.code?.trim() ? `(${patient.code.trim()})` : ""].filter(Boolean).join(" ");
  const text = who ? `شكوى من المريض ${who}:\n` : "شكوى:\n";
  return `https://wa.me/${COMPLAINTS_WHATSAPP}?text=${encodeURIComponent(text)}`;
}
