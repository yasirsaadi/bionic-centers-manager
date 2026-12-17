// `npm run test:payment-delete-sessions` — تنبيهُ حذف صفٍّ يحمل جلسات (§4.jv، واقعةُ جهاد محمد).
import assert from "node:assert/strict";
import { deleteSessionsWarning, sessionsCarried } from "../shared/payment_delete_sessions";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("✓", name); };

t("بلا جلسات ⟵ لا تنبيه", () => {
  assert.equal(deleteSessionsWarning({ sessionCount: null }), null);
  assert.equal(deleteSessionsWarning({ sessionCount: 0 }), null);
  assert.equal(deleteSessionsWarning(null), null);
  assert.equal(deleteSessionsWarning({ sessionCount: "abc" }), null);
});
t("المدفوعةُ بصفر دينار (الواقعة) ⟵ العددُ والكلفةُ تبقى و«تسجيل دفعة»", () => {
  const w = deleteSessionsWarning({ sessionCount: 10, isFreeSessions: false, paymentTreatmentType: "تمارين وأجهزة" })!;
  assert.match(w, /يحمل 10 جلسات \(تمارين وأجهزة\)/);
  assert.match(w, /تبقى كلفةُ القسم/);
  assert.match(w, /تسجيل دفعة/);
});
t("الهديةُ ⟵ لا ذكرَ للكلفة", () => {
  const w = deleteSessionsWarning({ sessionCount: 4, isFreeSessions: true })!;
  assert.match(w, /4 جلسات هدية/);
  assert.doesNotMatch(w, /كلفة/);
});
t("صيغةُ العدد", () => {
  assert.match(deleteSessionsWarning({ sessionCount: 1 })!, /1 جلسة\./);
  assert.match(deleteSessionsWarning({ sessionCount: 2 })!, /2 جلستين\./);
  assert.match(deleteSessionsWarning({ sessionCount: 12 })!, /12 جلسة\./);
  assert.equal(sessionsCarried({ sessionCount: "6" }), 6);
});
console.log(`\n${n} اختبارات نجحت`);
