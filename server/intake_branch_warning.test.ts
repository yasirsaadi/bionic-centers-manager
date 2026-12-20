// `npm run test:intake-branch-warning` — §4.ka: مريضُ أجهزةٍ جديد في مركز العلاج الطبيعي ⟵ تنبيه؛ وغيرُه لا.
import assert from "node:assert/strict";
import { deviceIntakeInPhysioCenter, physioCenterIntakeText } from "../shared/intake_branch_warning";

let n = 0;
const ok = (name: string, fn: () => void) => { fn(); n++; console.log(`✓ ${name}`); };

ok("أ١ مركز بغداد للعلاج الطبيعي + مريضٌ جديد ⟵ تنبيه", () => assert.equal(deviceIntakeInPhysioCenter("مركز بغداد للعلاج الطبيعي", false), true));
ok("أ٢ بغداد أطراف ⟵ لا تنبيه", () => assert.equal(deviceIntakeInPhysioCenter("بغداد أطراف", false), false));
ok("أ٣ ذي قار (فيه القسمان) ⟵ لا تنبيه", () => assert.equal(deviceIntakeInPhysioCenter("ذي قار", false), false));
ok("أ٤ مريضٌ قائم («طلب معاينة جديدة») ⟵ لا تنبيه", () => assert.equal(deviceIntakeInPhysioCenter("مركز بغداد للعلاج الطبيعي", true), false));
ok("أ٥ الفرعُ غير معروف بعد ⟵ لا تنبيه", () => assert.equal(deviceIntakeInPhysioCenter(undefined, false), false));
ok("ب١ النصُّ يذكر الفرعَ المفتوح وفرعَ الأطراف", () => {
  const t = physioCenterIntakeText("مركز بغداد للعلاج الطبيعي");
  assert.match(t, /«مركز بغداد للعلاج الطبيعي»/);
  assert.match(t, /بغداد أطراف/);
});
console.log(`\n${n} تأكيدات — كلُّها نجحت`);
