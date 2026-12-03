// **علامةُ «هاتفُ مريض»** على الجهاز (طلبُ المالك ٢٠٢٦-١٢-٠٣: «المريضُ لا يرى صفحاتِ دخول الكادر» — §4.id التكملة ٢).
// تُكتب حين يدخل المريضُ صفحتَه (`/api/portal/me` ناجح)، وتُمحى بخروجه منها. وما دامت قائمةً فبوّابةُ الموظّفين
// لا تُعرَض على هذا الجهاز أبداً — تنقله إلى `/p` قبل أن يُرسَم شيء. وبلا تخزينٍ متاح تسقط بصمت إلى فحص الخادم.
const KEY = "bc_patient_device";

export function markPatientDevice(): void {
  try { localStorage.setItem(KEY, "1"); } catch { /* */ }
}

export function clearPatientDevice(): void {
  try { localStorage.removeItem(KEY); } catch { /* */ }
}

export function isPatientDevice(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
}
