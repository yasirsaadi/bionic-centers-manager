// `npm run test:exam-missing` — **الخانةُ الناقصة تُرى ويُنزَل إليها** (طلبُ المالك ٢٠٢٦-١٢-٠٤): القواعدُ الصرفة خلفَ الأحمر والقفز.
import { fieldTestId, keepMarksAfterEdit, unionMarks, valueAtKey } from "./exam_missing";
import { V2_CORE_FIELDS, V2_MODULES, V2_RED_FLAGS, moduleFieldsOf, examV2Missing } from "@shared/physio_exam_v2";
import { examConfirmFields, examConfirmDetail } from "@shared/physio_agent";
import { minimalExamV3 } from "../../../server/test_fixtures/physio_exam_v2";
import { DATE_INCOMPLETE_NOTE, dateEntryIncomplete, dateValueComplete } from "./date_entry";
import { readFileSync } from "fs";

let failed = 0;
function same(msg: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n     got:  ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
}

console.log("── أ. مفتاحُ الخانة ⟵ عنصرُها (كما يرسمه `ExamV3Form`: `tid(key.replace(\".\", \"-\"))`) ──");
{
  //  كلُّ خانات النواة والوحدات — بقاعدة `fieldRow` نفسِها.
  const keys = [...V2_CORE_FIELDS.map((f) => `core.${f.key}`), ...V2_MODULES.flatMap((m) => moduleFieldsOf(m.group).map((f) => `module.${f.key}`))]
    .filter((k) => k !== "core.group");
  const bad = keys.filter((k) => fieldTestId(k) !== `pt-v2-${k.replace(".", "-")}`);
  same("أ.١ خاناتُ النواة والوحدات كلُّها بعنصر `fieldRow`", bad, []);
  same("أ.٢ **المفاتيحُ بلا نقطة** (كانت «pt-v2-diagnosis-undefined» فيرجع القفزُ صامتاً)",
    [fieldTestId("diagnosis"), fieldTestId("sensation"), fieldTestId("sensationRegions")], ["pt-v2-diagnosis", "pt-v2-sensation", "pt-v2-sensation-regions"]);
  same("أ.٣ العلاماتُ الحمراء والمجموعة", [fieldTestId(`redFlags.${V2_RED_FLAGS[0].key}`), fieldTestId("core.group")], [`pt-v2-rf-${V2_RED_FLAGS[0].key}`, "pt-v2-group-pick"]);
  //  وكلُّ مفتاحٍ تردّه القاعدةُ له عنصر (لا `undefined` في العنصر).
  const a = minimalExamV3(); a.redFlags = {};
  same("أ.٤ كلُّ ما يردّه `examV2Missing` يُترجَم بلا `undefined`", examV2Missing(a, "").filter((k) => /undefined/.test(fieldTestId(k))), []);
}

console.log("\n── ب. تعديلُ خانةٍ لا يمحو أحمرَ غيرها ──");
{
  const before = { core: { pain: null, irritability: null }, redFlags: {} };
  const marks = ["core.pain", "core.irritability", "redFlags.cauda_equina", "diagnosis"];
  const after1 = { core: { pain: 5, irritability: null }, redFlags: {} };
  same("ب.١ مُلئت «الألم» وحدها ⟵ يزول أحمرُها وحدها", keepMarksAfterEdit(marks, before, after1, ["core.irritability", "redFlags.cauda_equina"]),
    ["core.irritability", "redFlags.cauda_equina", "diagnosis"]);
  const after2 = { core: { pain: null, irritability: null }, redFlags: { cauda_equina: "no" } };
  same("ب.٢ العلامةُ الحمراء أُجيبت «لا» ⟵ يزول أحمرُها", keepMarksAfterEdit(marks, before, after2, ["core.pain", "core.irritability"]),
    ["core.pain", "core.irritability", "diagnosis"]);
  const after3 = { core: { pain: 5, irritability: null }, redFlags: {} };
  same("ب.٣ تغيّرت وما زالت ناقصةً بالقاعدة (قيمةٌ غيرُ صالحة) ⟵ تبقى", keepMarksAfterEdit(["core.pain"], before, after3, ["core.pain"]), ["core.pain"]);
  same("ب.٤ تغيّرت ثمّ فُرّغت ⟵ تبقى حمراء", keepMarksAfterEdit(["core.pain"], { core: { pain: 3 } }, { core: { pain: null } }, null), ["core.pain"]);
  same("ب.٥ الاستمارةُ الأولى (بلا قاعدة إلزام): المملوءةُ تزول", keepMarksAfterEdit(["core.pain", "core.irritability"], before, after1, null), ["core.irritability"]);
  same("ب.٦ التشخيصُ ليس في التقييم — يبقى حتى يُكتب في خانته", keepMarksAfterEdit(["diagnosis"], before, after1, []), ["diagnosis"]);
  same("ب.٧ بلا تغيير ⟵ المصفوفةُ نفسُها (لا إعادةَ رسم)", keepMarksAfterEdit(marks, before, before, marks) === marks, true);
  same("ب.٨ المجموعُ بلا تكرار", unionMarks(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  //  مراجعةٌ مستقلّة: علاماتٌ كانت تبقى على ما لم يعد ناقصاً.
  same("ب.١٠ «غير معروف / لم يُقَس» جوابٌ تامّ ⟵ يزول أحمرُها ولو لم تتغيّر قيمتُها",
    keepMarksAfterEdit(["core.diabetes", "core.pain"], before, before, ["core.pain"], new Set(["core.diabetes"])), ["core.pain"]);
  same("ب.١١ العلامةُ الحمراء التي لم تعد إلزامية (مجموعةٌ أخرى) تزول", keepMarksAfterEdit(["redFlags.x", "redFlags.y"], before, before, ["redFlags.y"]), ["redFlags.y"]);
  same("ب.١٢ تبديلُ المجموعة يُزيل خاناتِ وحدتها القديمة، وما زال إلزامياً يبقى",
    keepMarksAfterEdit(["module.odi", "module.oxford", "core.pain"], { core: { group: "lumbar" } }, { core: { group: "knee" } }, ["module.oxford", "core.pain"]),
    ["module.oxford", "core.pain"]);
  same("ب.١٣ خانةُ الوحدة المسؤولُ عنها تبقى حمراء ما دامت المجموعةُ نفسُها (ليست إلزاميةً بالقاعدة)",
    keepMarksAfterEdit(["module.odi"], { core: { group: "lumbar", pain: 1 } }, { core: { group: "lumbar", pain: 2 } }, []), ["module.odi"]);
  same("ب.٩ القيمةُ بالمسار", [valueAtKey(after1, "core.pain"), valueAtKey(after1, "module.x"), valueAtKey(null, "core.pain")], [5, undefined, undefined]);
}

console.log("\n── ج. توقّف Bionic AI يطلب خاناتٍ: مفاتيحُها لا أسماؤها وحدها ──");
{
  const detail = examConfirmDetail([{ code: "exam_confirmation_needed", target: "core.inr" }, { code: "exam_text_safety_conflict", target: "pacemaker,dvt" },
    { code: "x", target: "module.tendonType" }]);
  same("ج.١ الخاناتُ وحدها — وتناقضُ النصّ ليس خانةً ناقصة", examConfirmFields("exam_confirmation_needed", detail), ["core.inr", "module.tendonType"]);
  same("ج.٢ رمزٌ آخر ⟵ لا شيء", [examConfirmFields("api_error", "core.inr"), examConfirmFields("exam_confirmation_needed", null)], [[], []]);
  same("ج.٣ العلامةُ الحمراء القديمة في التفصيل تناقضٌ لا خانة", examConfirmFields("exam_confirmation_needed", "redFlags.cauda_equina,core.inr"), ["core.inr"]);
}

console.log("\n── د. التاريخُ الناقص لا يُفرَّغ صامتاً (تقريرُ وكيل المتصفّح، الإعادة ٣) ──");
{
  same("د.١ الكتابةُ الناقصة (القيمةُ فارغة و`badInput`) ⟵ ناقص؛ والتامّ والفارغُ حقّاً ⟵ لا",
    [dateEntryIncomplete({ value: "", validity: { badInput: true } }), dateEntryIncomplete({ value: "2026-11-02", validity: { badInput: false } }),
      dateEntryIncomplete({ value: "", validity: { badInput: false } }), dateEntryIncomplete({ value: "", validity: null })], [true, false, false, false]);
  const src = readFileSync(new URL("../components/physio/ExamFields.tsx", import.meta.url), "utf8");
  const dateBranch = src.slice(src.indexOf('if (f.kind === "date")'), src.indexOf('if (f.kind === "int"'));
  const dateInput = src.slice(src.indexOf("function DateInput("));
  same("د.٢ خانةُ التاريخ في الاستمارة هي `DateInput`: تفحص عند الكتابة وعند الخروج، وسطرٌ أحمر بنصّه، والناقصُ يُرسَل فارغاً",
    [/<DateInput /.test(dateBranch), /onInput=\{\(e\) => check\(e\.currentTarget\)\}/.test(dateInput), /onBlur=\{\(e\) => check\(e\.currentTarget\)\}/.test(dateInput),
      /dateEntryIncomplete\(el\)/.test(dateInput), /\{incomplete && <span[^>]*role="alert"[^>]*>\{DATE_INCOMPLETE_NOTE\}/.test(dateInput),
      /onChange\(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(v\) \? v : null\)/.test(dateInput), DATE_INCOMPLETE_NOTE],
    [true, true, true, true, true, true, "التاريخ غير مكتمل — أكمل اليوم والشهر والسنة"]);
  same("د.٣ **القيمةُ التامّة من الخارج تُزيل السطرَ الأحمر**: `dateValueComplete` للتامّ وحده، و`useEffect` على القيمة يطفئ «غير مكتمل»",
    [dateValueComplete("2026-11-02"), dateValueComplete("2026-11"), dateValueComplete(""), dateValueComplete(null), dateValueComplete(20261102),
      /useEffect\(\(\) => \{ if \(dateValueComplete\(value\)\) setIncomplete\(false\); \}, \[value\]\)/.test(dateInput)],
    [true, false, false, false, false, true]);
}

if (failed) { console.log(`\n❌ ${failed} تأكيداً سقط`); process.exit(1); }
console.log("\n✅ كلُّ التأكيدات نجحت");
