// `npm run test:payment-delete-sessions` — تنبيهُ حذف صفٍّ يحمل جلسات (§4.jv، واقعةُ جهاد محمد).
import assert from "node:assert/strict";
import { deleteSessionsWarning, sessionsCarried } from "../shared/payment_delete_sessions";
import { parseDeletedSessionSnapshot, restoreAmountWarning, restoreExplainText, restoreHintText } from "../shared/payment_restore_sessions";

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
//  §4.jx — إعادةُ جلسات الدفعة المحذوفة: قراءةُ لقطة الحذف ونصوصُ النافذة.
t("لقطةُ الحذف تصلح للإعادة لمريضها وقسمها بجلساتٍ مدفوعة وحدها", () => {
  const snap = JSON.stringify({ id: 8003, patientId: 458, caseId: 9, amount: 350000, sessionCount: 10,
    isFreeSessions: false, paymentTreatmentType: "تمارين", date: "2026-12-13T17:46:00.000Z" });
  assert.deepEqual(parseDeletedSessionSnapshot(snap, 458, 9),
    { treatmentType: "تمارين", sessionCount: 10, amount: 350000, date: "2026-12-13T17:46:00.000Z" });
  assert.equal(parseDeletedSessionSnapshot(snap, 4580, 9), null, "مريضٌ آخر");
  assert.equal(parseDeletedSessionSnapshot(snap, 458, 10), null, "قسمٌ آخر");
  const gift = JSON.stringify({ patientId: 458, caseId: 9, amount: 0, sessionCount: 4, isFreeSessions: true, paymentTreatmentType: "تمارين" });
  assert.equal(parseDeletedSessionSnapshot(gift, 458, 9), null, "الهدية");
  const settle = JSON.stringify({ patientId: 458, caseId: 9, amount: 350000, sessionCount: null, paymentTreatmentType: "علاج طبيعي" });
  assert.equal(parseDeletedSessionSnapshot(settle, 458, 9), null, "سدادٌ بلا جلسات");
  assert.equal(parseDeletedSessionSnapshot("{bad", 458, 9), null, "لقطةٌ تالفة");
});
t("تنبيهُ المبلغ المختلف لا يمنع، والمطابقُ بلا تنبيه", () => {
  const r = { paymentId: 8003, treatmentType: "تمارين", sessionCount: 10, amount: 350000, date: null,
    deletedAt: "2026-12-13T18:22:00.000Z", deletedBy: "سليم", reason: "يجب ان يسجل خيار البطاقة" };
  assert.equal(restoreAmountWarning(350000, r), null);
  assert.equal(restoreAmountWarning(0, r), null);
  assert.match(restoreAmountWarning(300000, r)!, /يختلف عن مبلغ الدفعة المحذوفة \(350000\)/);
  assert.match(restoreExplainText(r), /13\/12\/2026.*10 جلسات \(تمارين\).*سليم.*«يجب ان يسجل خيار البطاقة».*لا دينٌ على المريض/);
  assert.match(restoreExplainText({ ...r, deletedAt: "2026-12-13T22:30:00.000Z" }), /14\/12\/2026/, "يومُ بغداد بعد منتصف الليل");
  assert.match(restoreHintText(r), /10 جلسات.*لا تُضاف كلفةٌ جديدة/);
});
console.log(`\n${n} اختبارات نجحت`);
