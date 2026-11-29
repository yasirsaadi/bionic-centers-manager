// **الأرقامُ الإنكليزية في التطبيق كلِّه، والمصطلحُ الطبّيّ الإنكليزيّ بجانب العربيّ** — قرارُ المالك ٢٠٢٦-١١-٢٩.
//   أ. `shared/digits.ts`: التطبيعُ والتنسيق — والمحلّيةُ العربية بأرقامٍ لاتينية.
//   ب. المدخل: خانةُ الأرقام (`sanitizeNumericInput` · `toAsciiDigits`) وتطبيعُ الهاتف.
//   ج. المخرجاتُ المشتقّة: الساعةُ والحرارةُ والجرعةُ والنسخةُ ونصُّ المعاينة — بأرقامٍ لاتينية.
//   د. ردُّ الخادم الحقيقيّ عبر `installEnglishDigitsJson`: ما خُزّن بأرقامٍ هنديّة يصل لاتينياً، وJSON سليم.
//   هـ. القاموسُ الطبّيّ: كلُّ مرضٍ أو مشكلةٍ مُدرجة لها مصطلحٌ إنكليزيّ.
//   و. حارسُ الشيفرة: لا رقمَ هنديّاً في نصٍّ ظاهر (سلسلةٌ أو نصُّ JSX) ولا محلّيةً عربية بلا `-u-nu-latn` ولا `toLocaleString()` بلا محلّية.
import express from "express";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import {
  AR_LATN_LOCALE, digitText, formatDate, formatMoney, formatNumber, formatPercent, formatTime, hasNonLatinDigits, parseNumberInput, toEnglishDigits,
} from "@shared/digits";
import { sanitizeNumericInput, toAsciiDigits } from "../client/src/lib/numeric_input";
import { normalizePhone } from "@shared/phone";
import { formatClock12, formatTemp } from "@shared/weather";
import { doseLine, arDigits } from "@shared/physio_exercises";
import { versionLabel } from "@shared/physio_plan_versions";
import { examV2ValueText, V2_CORE_FIELDS, V2_MODULES } from "@shared/physio_exam_v2";
import {
  AMPUTATION_LEVEL_EN, INJURY_TYPE_EN, LISTED_MEDICAL_NAMES, MEDICAL_TERMS_EN, RED_FLAG_EN, amputationSiteWithEnglish, englishTermFor,
  injuryTypesWithEnglish, protocolTitleBoth, redFlagEnglish, withEnglish, DISEASE_CORE_FIELD_KEYS,
} from "@shared/medical_terms_en";
import { installEnglishDigitsJson } from "./english_digits_json";
import { drRatioAutoNote, drRatioEntryNote, hospitalRatioAutoNote, hospitalRatioManualNote } from "@shared/cash_book";
import { sheetFingerprint } from "./cash_book/prints";
import { applyEditLocks, dropDigitOnlyChanges } from "@shared/patient_edit_rules";
import { contentFingerprint, examFingerprint } from "./physio_agent/fingerprint";
import { escapeCSV } from "./backup";
import { caretAfterConversion, digitFieldValue, isDigitInput } from "../client/src/lib/numeric_input";
import { amputationLevelWithEnglish, injuryTypeWithEnglish, limbDetailLabel, problemTextWithEnglish } from "@shared/medical_terms_en";
import { INJURY_AREA_OPTIONS, SILICONE_PARTS } from "@shared/case_fields";
import { inputDigitConverter } from "../client/src/lib/numeric_input";
import { dropDigitOnlyChanges as dropDigitOnly, sameJsonMeaning } from "@shared/digits";
import { editValueChanged } from "@shared/patient_edit_rules";
import { limbSlots, specChoiceProblems } from "@shared/limb_specs";
import { prepareSheetEdit } from "@shared/exam_sheet";
import { prepareAssessmentForRevise } from "./medical/physio_assessment_input";
import { minimalExamV3 } from "./test_fixtures/physio_exam_v2";

let failures = 0;
function same(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${label}`);
  if (!ok) console.log(`      expected: ${JSON.stringify(want)}\n      got:      ${JSON.stringify(got)}`);
}
const NON_LATIN = /[٠-٬۰-۹]/;

async function main() {
  console.log("── أ. shared/digits.ts ──");
  same("أ.١ الهنديّةُ والفارسيّةُ والفواصلُ العربية ⟵ لاتينية", toEnglishDigits("١٢٫٥ — ۴۷ — ١٬٢٥٠ — ٣٠٪"), "12.5 — 47 — 1,250 — 30%");
  same("أ.٢ النصُّ بلا أرقامٍ هنديّة يعود كما هو (والحروفُ العربية لا تُمسّ)", toEnglishDigits("تحت الركبة 12"), "تحت الركبة 12");
  same("أ.٣ `hasNonLatinDigits`", [hasNonLatinDigits("٣"), hasNonLatinDigits("3"), hasNonLatinDigits("ألم")], [true, false, false]);
  same("أ.٤ `digitText` (بديلُ arDigits)", [digitText(12), digitText("النسخة ٢")], ["12", "النسخة 2"]);
  same("أ.٥ `parseNumberInput`", [parseNumberInput("١٬٥٠٠"), parseNumberInput("٢٫٥"), parseNumberInput(""), parseNumberInput("abc")], [1500, 2.5, null, null]);
  same("أ.٦ `formatNumber` / `formatMoney` / `formatPercent`", [formatNumber(1250000), formatMoney(350000), formatPercent(12.345), formatNumber("١٠٠٠")],
    ["1,250,000", "350,000 د.ع", "12.3%", "1,000"]);
  const d = new Date("2026-11-29T09:05:00Z");
  const date = formatDate(d); const time = formatTime(d);
  same("أ.٧ التاريخُ بالعربية وأرقامٍ لاتينية (أسماءُ الأشهر عربية)", [NON_LATIN.test(date), /2026/.test(date), /29/.test(date), /[ء-ي]/.test(date)], [false, true, true, true]);
  same("أ.٨ الوقتُ بتوقيت بغداد بأرقامٍ لاتينية", [NON_LATIN.test(time), /12:05/.test(time)], [false, true]);
  same("أ.٩ `ar-IQ-u-nu-latn` يعطي أرقاماً لاتينية و`ar-IQ` وحده يعطي هنديّة (فالحارسُ و ضروريّ)",
    [new Intl.NumberFormat(AR_LATN_LOCALE).format(1234), NON_LATIN.test(new Intl.NumberFormat("ar-IQ").format(1234))], ["1,234", true]);

  console.log("\n── ب. المدخل ──");
  same("ب.١ خانةُ الأرقام: «١٢٫٥» ⟵ 12.5 و«۴۷» ⟵ 47", [sanitizeNumericInput("١٢٫٥"), sanitizeNumericInput("۴۷")], ["12.5", "47"]);
  same("ب.٢ فاصلُ الآلاف العربيّ يُنزع في خانة الأرقام", sanitizeNumericInput("١٬٥٠٠"), "1500");
  same("ب.٣ السالبُ بإذنٍ وحده كما كان", [sanitizeNumericInput("-٥", true), sanitizeNumericInput("-٥")], ["-5", "5"]);
  same("ب.٤ `toAsciiDigits` من المصدر الواحد", toAsciiDigits("٠٧٧٠١٢٣٤٥٦٧"), "07701234567");
  same("ب.٥ الهاتفُ بأرقامٍ هنديّة يُطبَّع", normalizePhone("٠٧٧٠١٢٣٤٥٦٧").e164, normalizePhone("07701234567").e164);

  console.log("\n── ج. المخرجاتُ المشتقّة ──");
  const ms = Date.UTC(2026, 10, 29, 7, 45); // 10:45 بغداد
  same("ج.١ ساعةُ الرأس «10:45 ص»", formatClock12(ms), "10:45 ص");
  same("ج.٢ الحرارة «32°» و«-2°»", [formatTemp(31.6), formatTemp(-2.2)], ["32°", "-2°"]);
  same("ج.٣ `arDigits` القديم صار لاتينياً", arDigits(30), "30");
  const dose = doseLine({ sets: 3, reps: 10, holdSeconds: 5, restSeconds: 30 }, false, "ar");
  same("ج.٤ سطرُ الجرعة بلا رقمٍ هنديّ", [NON_LATIN.test(dose), /3/.test(dose) && /10/.test(dose)], [false, true]);
  same("ج.٥ «النسخة 2»", versionLabel(2), "النسخة 2");
  const painNow = V2_CORE_FIELDS.find((f) => f.key === "painNow")!;
  same("ج.٦ نصُّ المعاينة «5/10»", examV2ValueText(painNow, 5, "ar"), "5/10");

  console.log("\n── د. ردُّ الخادم ──");
  const app = express();
  installEnglishDigitsJson(app);
  app.get("/x", (_req, res) => res.json({ title: "الجلسات ١–٦", dose: "٣ × ١٠", pct: "٣٠٪", n: 3, nested: [{ a: "١٢٫٥" }, null], q: "قال \"٤\"" }));
  app.get("/y", (_req, res) => res.status(409).json({ error: "تغيّر — 4" }));
  app.get("/s", (_req, res) => res.send({ text: "٧ أيام" }));
  app.get("/p", (_req, res) => res.json([{ displayName: "علي ٣", passwordPlain: "ab٪١٢٫x", passwordHash: "$2b$١٠", note: "٥٠٪", nested: { newPassword: "٩٩٬١", label: "٤" } }]));
  const srv = app.listen(0);
  const port = (srv.address() as any).port;
  same("د.١ **ما خُزّن بأرقامٍ هنديّة يصل لاتينياً** والمفاتيحُ والأرقامُ كما هي", await (await fetch(`http://127.0.0.1:${port}/x`)).json(),
    { title: "الجلسات 1–6", dose: "3 × 10", pct: "30%", n: 3, nested: [{ a: "12.5" }, null], q: "قال \"4\"" });
  const r2 = await fetch(`http://127.0.0.1:${port}/y`);
  same("د.٢ الحالةُ والنصُّ اللاتينيّ كما هما", [r2.status, await r2.json()], [409, { error: "تغيّر — 4" }]);
  same("د.٣ `res.send` لكائنٍ يمرّ بالطريق نفسِه", await (await fetch(`http://127.0.0.1:${port}/s`)).json(), { text: "7 أيام" });
  //  مراجعةُ Codex على #792 — **كلمةُ المرور المعروضة للمسؤول بحرفها**: «٪» «٫» «٬» والأرقامُ كما حُفظت، وما سواها يُحوَّل.
  same("د.٤ **المفتاحُ المعتم بحرفه** (`passwordPlain` وأخواتُها) والباقي لاتينيّ", await (await fetch(`http://127.0.0.1:${port}/p`)).json(),
    [{ displayName: "علي 3", passwordPlain: "ab٪١٢٫x", passwordHash: "$2b$١٠", note: "50%", nested: { newPassword: "٩٩٬١", label: "4" } }]);
  srv.close();

  console.log("\n── هـ. القاموسُ الطبّيّ ──");
  const missing = (list: readonly string[], dict: Readonly<Record<string, string>>) => list.filter((x) => !dict[x]);
  same("هـ.١ كلُّ نوع إصابةٍ في التسجيل له مصطلح", missing(LISTED_MEDICAL_NAMES.injuryTypes, INJURY_TYPE_EN), []);
  same("هـ.٢ كلُّ مستوى بترٍ له مصطلح", missing(LISTED_MEDICAL_NAMES.amputationLevels, AMPUTATION_LEVEL_EN), []);
  same("هـ.٣ كلُّ علامةٍ حمراء (٤٠) لها مصطلح", [LISTED_MEDICAL_NAMES.redFlags.length, missing(LISTED_MEDICAL_NAMES.redFlags, RED_FLAG_EN)], [40, []]);
  //  المجموعةُ مصطلحُها في تعريفها (`m.en`) ويُمرَّر صراحةً — اسمُها خارجَ البحث العامّ («الكتف» منطقةٌ لا مرض).
  same("هـ.٤ كلُّ مجموعة معاينةٍ لها مصطلحٌ في تعريفها وكلُّ حالةٍ في القاموس", [...V2_MODULES.filter((m) => !m.en?.trim()).map((m) => m.ar), ...missing(LISTED_MEDICAL_NAMES.examConditions, MEDICAL_TERMS_EN)], []);
  same("هـ.٥ خاناتُ المرض في ورقة السلامة موجودةٌ ولها `en`",
    DISEASE_CORE_FIELD_KEYS.filter((k) => !V2_CORE_FIELDS.find((f) => f.key === k)?.en), []);
  same("هـ.٦ لا مصطلحَ فارغاً ولا عربيّاً", Object.entries(MEDICAL_TERMS_EN).filter(([, v]) => !v.trim() || /[؀-ۿ]/.test(v)).map(([k]) => k), []);
  same("هـ.٧ `withEnglish` و`englishTermFor`", [withEnglish("تحت الركبة"), withEnglish("أخرى"), englishTermFor("جنف"), withEnglish("")],
    ["تحت الركبة — Transtibial amputation", "أخرى", "Scoliosis", ""]);
  same("هـ.٨ عنوانُ البروتوكول باللغتين", protocolTitleBoth("ألم أسفل الظهر المزمن", "Chronic low back pain"), "ألم أسفل الظهر المزمن — Chronic low back pain");
  same("هـ.٩ نوعُ الإصابة المخزَّن مجموعةً", injuryTypesWithEnglish("كسر، جنف"), "كسر — Fracture، جنف — Scoliosis");
  same("هـ.١٠ موقعُ البتر المخزَّن", [amputationSiteWithEnglish("احادي - طرف سفلي - يمين - تحت الركبة"),
    amputationSiteWithEnglish("ثنائي - سفلي | يمين: فوق الركبة | يسار: -")],
  ["احادي - طرف سفلي - يمين - تحت الركبة — Transtibial amputation", "ثنائي - سفلي | يمين: فوق الركبة — Transfemoral amputation | يسار: -"]);
  same("هـ.١١ العلامةُ الحمراء بمفتاحها", redFlagEnglish("cauda_equina"), "Cauda equina syndrome");
  const groupField = V2_CORE_FIELDS.find((f) => f.key === "group")!;
  same("هـ.١٢ مجموعةُ التشخيص في نصّ المعاينة بالعربية ومصطلحها", examV2ValueText(groupField, V2_MODULES[0].group, "ar"), `${V2_MODULES[0].ar} — ${V2_MODULES[0].en}`);
  same("هـ.١٣ والنصُّ الإنكليزيّ كما كان", examV2ValueText(groupField, V2_MODULES[0].group, "en"), V2_MODULES[0].en);
  const tr = readFileSync("client/src/i18n/translations.ts", "utf8");
  same("هـ.١٤ قائمةُ أنواع الإصابة العربية في الترجمة بالمصطلح نفسِه", LISTED_MEDICAL_NAMES.injuryTypes.filter((k) => !tr.includes(`"${k}": "${withEnglish(k)}"`)), []);


  console.log("\n── ز. ما يُقارَن بالمخزَّن (مراجعةُ §4.hg) ──");
  //  «٪» بحرفها في النصوص المخزَّنة — بصمةُ ورقةٍ طُبعت قبل يوم القطع لا تتغيّر.
  const PCT = "\u066A";
  same("ز.١ نصوصُ النسبة بحرفها القديم «٪» (تدخل البصمةَ والصفّ)",
    [drRatioAutoNote(10), drRatioEntryNote(10), hospitalRatioManualNote(5), hospitalRatioAutoNote(5)],
    [`عزل — 10${PCT} من وارد اليوم`, `نسبة الدكتور 10${PCT} من وارد اليوم`, `نسبة المستشفى 5${PCT} من وارد اليوم`, `نسبة مستشفى العين 5${PCT} من وارد اليوم — تُعزل تلقائياً`]);
  const sheetOf = (note: string) => ({ branch: { id: 1 }, book: "devices", day: "2026-10-01", opening: 0, totals: { income: 100, outflow: 10 }, ratio: null,
    rows: [{ source: "auto", id: 0, column: "expense", kind: "dr_ratio", amount: 10, note, category: null }] });
  same("ز.٢ **بصمةُ ورقةٍ قبل يوم القطع كما طُبعت** — الصفُّ الآليّ «عزل» يبني البصمةَ نفسَها",
    sheetFingerprint(sheetOf(drRatioAutoNote(10)), []), sheetFingerprint(sheetOf(`عزل — 10${PCT} من وارد اليوم`), []));
  const stored = { age: "٤٥", weight: "٧٠", name: "علي" };
  const patch1: Record<string, unknown> = { age: "45", weight: "70", phone: "0770" };
  const lock = applyEditLocks(patch1, stored, new Set(["age", "weight"]));
  same("ز.٣ **«٤٥» المخزَّنة و«45» المرسَلة ليست تعديلاً لخانةٍ مقفولة** — تُسقَط ولا تُردّ", [lock.changed, lock.dropped.sort(), Object.keys(patch1)], [[], ["age", "weight"], ["phone"]]);
  const lock2 = applyEditLocks({ age: "46" }, stored, new Set(["age"]));
  same("ز.٤ والتغييرُ الحقيقيّ يُردّ كما كان", lock2.changed, ["age"]);
  const patch2: Record<string, unknown> = { age: "45", name: "علي حسن", weight: "71" };
  same("ز.٥ `dropDigitOnlyChanges`: ما لم يتغيّر إلّا شكلُ أرقامه لا يُكتب ولا يُدقَّق", [dropDigitOnlyChanges(patch2, stored), Object.keys(patch2).sort()], [["age"], ["name", "weight"]]);
  const snap = { assessment: { form: "BC-PT-02", core: { duration: "٣ أشهر" }, fieldSources: { x: 1 } }, diagnosis: "ألم منذ ٢٫٥ سنة" };
  const signed = { assessment: { form: "BC-PT-02", core: { duration: "3 أشهر" } }, diagnosis: "ألم منذ 2.5 سنة" };
  same("ز.٦ **بصمةُ محتوى المسوّدة بالأرقام بمعناها** — اللقطةُ «٣ أشهر» والموقَّعُ «3 أشهر» محتوى واحد", contentFingerprint(snap), contentFingerprint(signed));
  const ascii = { assessment: { a: "x 3" }, diagnosis: "d" };
  same("ز.٧ والنصُّ اللاتينيّ بصمتُه كما كانت (فوظائفُ المسوّدة القائمة لا تتقادم)، وبصمةُ الصفّ بحرفه لم تتغيّر",
    [contentFingerprint(ascii) === examFingerprint(ascii), examFingerprint(snap) === examFingerprint(signed)], [true, false]);
  same("ز.٨ ملفُّ CSV المصدَّر بأرقامٍ لاتينية", [escapeCSV("٠٧٧٠١٢٣, ٤٥"), escapeCSV(null), escapeCSV(12)], ['"0770123, 45"', "", "12"]);
  same("ز.٩ خانةُ الأرقام: «٬» يُنزع لا يصير «,»، والمؤشّرُ بطول ما قبله", [digitFieldValue("١٬٥٠٠"), digitFieldValue("+٩٦٤ ٧٧"),
    caretAfterConversion("07٧0", 3, digitFieldValue), caretAfterConversion("1٬5", 3, digitFieldValue), caretAfterConversion("x", null, digitFieldValue)],
    ["1500", "+964 77", 3, 2, null]);
  same("ز.١٠ `isDigitInput`", [isDigitInput({ type: "tel" }), isDigitInput({ type: "text", inputMode: "numeric" }), isDigitInput({ type: "text", inputMode: "" }),
    isDigitInput({ type: "text", getAttribute: () => "decimal" })], [true, true, false, true]);
  same("ز.١١ **القطعةُ السليكونية ومنطقةُ الإصابة بلا مصطلح** — والمستوى ونوعُ الإصابة بمصطلحهما",
    [SILICONE_PARTS.map((d) => limbDetailLabel({ kind: "silicone", region: d === "قدم" ? "lower" : "upper" }, d)), limbDetailLabel({ kind: "prosthetic", region: "upper" }, "اصبع"), INJURY_AREA_OPTIONS.filter((x) => injuryTypeWithEnglish(x) !== x || amputationLevelWithEnglish(x) !== x),
      amputationLevelWithEnglish("تحت الركبة"), injuryTypeWithEnglish("جنف"), withEnglish("الكتف"), englishTermFor("_")],
    [SILICONE_PARTS, "اصبع — Digit amputation", [], "تحت الركبة — Transtibial amputation", "جنف — Scoliosis", "الكتف", null]);
  same("ز.١٢ موقعُ البتر السليكونيّ لا يُوسَم «بتر»", [amputationSiteWithEnglish("اطراف سليكونية تعويضية - اصبع - يمين"),
    amputationSiteWithEnglish("متعدد | يسار (سفلي): تحت الركبة | يمين (علوي، سليكوني): اصبع")],
    ["اطراف سليكونية تعويضية - اصبع - يمين", "متعدد | يسار (سفلي): تحت الركبة — Transtibial amputation | يمين (علوي، سليكوني): اصبع"]);
  same("ز.١٣ «شنو عنده» في القوائم بمصطلحاته وما سواه كما هو", [problemTextWithEnglish("كسر، جنف"), problemTextWithEnglish("ألم في الظهر"), problemTextWithEnglish(null)],
    ["كسر — Fracture، جنف — Scoliosis", "ألم في الظهر", ""]);
  same("ز.١٤ المصطلحاتُ المصحَّحة", [AMPUTATION_LEVEL_EN["خلال الحوض"], RED_FLAG_EN.quinolones, RED_FLAG_EN.shoulder_weakness, DISEASE_CORE_FIELD_KEYS.includes("anticoagulant")],
    ["Hemipelvectomy (transpelvic amputation)", "Recent fluoroquinolone use (tendon rupture risk)", "Acute rotator cuff tear / dislocation / nerve palsy", false]);

  console.log("\n── ح. مراجعةُ الدمج: مصطلحُ البتر في موضعه، والأقواس، ومحوِّلُ المدخل، وما يعود من الواجهة ──");
  same("ح.١ **مستوى البتر في نصٍّ حرّ ليس بتراً** — المسندُ والألمُ والجبيرةُ ومنطقةُ الإصابة بلا مصطلح بتر (ونوعُ الإصابة بمصطلحه)",
    [problemTextWithEnglish("مسند فوق الركبة"), problemTextWithEnglish("ألم تحت الركبة"), problemTextWithEnglish("جبيرة تحت المرفق"), problemTextWithEnglish("كسر، اصبع")],
    ["مسند فوق الركبة", "ألم تحت الركبة", "جبيرة تحت المرفق", "كسر — Fracture، اصبع"]);
  same("ح.٢ **وموقعُ البتر المخزَّن (صيغةُ `buildAmputationSite`) بمصطلحه** — الأحاديُّ والثنائيُّ والمتعدّد، والسليكونيُّ كلُّه وملاحظاتُه بلا مصطلح",
    [problemTextWithEnglish("احادي - طرف سفلي - يمين - تحت الركبة"),
      problemTextWithEnglish("ثنائي - علوي وسفلي | يمين (علوي): تحت المرفق | يسار (سفلي): فوق الركبة"),
      problemTextWithEnglish("متعدد | يسار (سفلي): خلال الكاحل | (الوجه، سليكوني): انف"),
      amputationSiteWithEnglish("اطراف سليكونية تعويضية - اصبع - يمين | ملاحظات: بتر فوق المرفق قديم")],
    ["احادي - طرف سفلي - يمين - تحت الركبة — Transtibial amputation",
      "ثنائي - علوي وسفلي | يمين (علوي): تحت المرفق — Transradial amputation | يسار (سفلي): فوق الركبة — Transfemoral amputation",
      "متعدد | يسار (سفلي): خلال الكاحل — Ankle disarticulation | (الوجه، سليكوني): انف",
      "اطراف سليكونية تعويضية - اصبع - يمين | ملاحظات: بتر فوق المرفق قديم"]);
  same("ح.٣ **لا قوسَ بين عربيّ ولاتينيّ ينقلب في سطرٍ عربيّ يلتفّ** — كلُّ مستوى بشكل `withEnglish` «المستوى — English» وبلا «(English)»",
    Object.keys(AMPUTATION_LEVEL_EN).filter((lv) => {
      const out = amputationSiteWithEnglish(`احادي - طرف سفلي - يمين - ${lv}`);
      return out !== `احادي - طرف سفلي - يمين - ${lv} — ${AMPUTATION_LEVEL_EN[lv]}` || out.includes(`(${AMPUTATION_LEVEL_EN[lv]})`);
    }), []);
  const attrs = (a: Record<string, string>) => (n: string) => (n in a ? a[n] : null);
  const conv = (el: any, raw: string) => inputDigitConverter(el)(raw);
  same("ح.٤ **المستمعُ العامّ للمدخل**: خانةُ الأرقام كاملاً، وغيرُها الأرقامُ وحدها («٪» «٫» «٬» كما كُتبت)، وكلمةُ المرور — ولو أظهرها زرُّها أو كانت لوحتُها أرقاماً — الأرقامُ وحدها",
    [conv({ type: "password" }, "ab٣٪٫٬۴"), conv({ type: "text", getAttribute: attrs({ "data-password-field": "" }) }, "x٪١٫"),
      conv({ type: "text", autocomplete: "current-password" }, "٪٫٢"), conv({ type: "password", inputMode: "numeric" }, "١٬٢"),
      conv({ type: "text" }, "خصم ٣٠٪ و١٢٫٥ و١٬٠٠٠"), conv({ type: "textarea" }, "٣٠٪"),
      conv({ type: "tel" }, "+٩٦٤ ٧٧٠"), conv({ type: "text", inputMode: "decimal" }, "١٢٫٥"), conv({ type: "text", inputMode: "numeric" }, "١٬٥٠٠")],
    ["ab3٪٫٬4", "x٪1٫", "٪٫2", "1٬2", "خصم 30٪ و12٫5 و1٬000", "30٪", "+964 770", "12.5", "1500"]);
  const patch3: Record<string, unknown> = { physioPlan: { note: "12 جلسة" }, description: "صيانة 3", amount: 5, other: "جديد" };
  same("ح.٥ `dropDigitOnlyChanges` العامّ (المصروفُ ودفترُ القاصة وتعديلُ المريض): النصُّ والكائنُ بمعناهما يُسقطان، والتغييرُ والرقمُ يبقيان",
    [dropDigitOnly(patch3, { physioPlan: { note: "١٢ جلسة" }, description: "صيانة ٣", amount: 5, other: "قديم" }).sort(), Object.keys(patch3).sort()],
    [["description", "physioPlan"], ["amount", "other"]]);
  same("ح.٦ **قفلُ «تعديل مريض» لخطّة العلاج الطبيعي بمعناها** — «١٢» مخزَّنة و«12» مرسَلة ليست تغييراً، والتغييرُ تغيير",
    [editValueChanged("physioPlan", { note: "12 جلسة" }, { physioPlan: { note: "١٢ جلسة" } }), editValueChanged("physioPlan", { note: "13 جلسة" }, { physioPlan: { note: "١٢ جلسة" } })],
    [false, true]);
  const BKs = { amputationType: "single", singleLimb: "lower", singleSide: "right", singleDetail: "تحت الركبة" } as const;
  same("ح.٧ **خانةُ الجهاز المكتوبةُ قبلُ بأرقامٍ هنديّة تبقى مقبولةً حين تعود لاتينية** — وتغييرُها إلى نصٍّ حرٍّ آخر مرفوض كما كان",
    [specChoiceProblems({ ...BKs, footType: "قدم 30 سم" }, limbSlots(BKs as any), { footType: "قدم ٣٠ سم" }),
      specChoiceProblems({ ...BKs, footType: "قدم ٣٠ سم" }, limbSlots(BKs as any), { footType: "قدم 30 سم" }),
      specChoiceProblems({ ...BKs, footType: "قدم 31 سم" }, limbSlots(BKs as any), { footType: "قدم ٣٠ سم" })],
    [[], [], ["footType"]]);
  same("ح.٨ **تعديلُ الطبيب لحقول الاستعلامات**: «٤٥» المخزَّنة و«45» المرسَلة لا تُكتب ولا تُدقَّق، والتغييرُ يُكتب",
    [prepareSheetEdit({ age: "٤٥", address: "شارع ٣" }, { age: "45", address: "شارع 3" }).patch, prepareSheetEdit({ age: "٤٥" }, { age: "46" }).patch],
    [{}, { age: "46" }]);
  {
    const src = { by: 7, byName: "م", jobId: 1, round: 1, version: 1, at: "2026-11-29T00:00:00Z" };
    const stored = { ...minimalExamV3({ core: { group: "lumbar", side: "right", diabetes: "no", fasting: "no", cancer: "past", cancerInField: "no", cancerSite: "الثدي قبل ٥ سنوات" } as any,
      module: { condition: "nonspecific" } }), fieldSources: { "core.cancerSite": src } };
    const { fieldSources: _f, ...rest } = stored as any;
    const back = JSON.parse(toEnglishDigits(JSON.stringify(rest)));
    const r = prepareAssessmentForRevise("physiotherapy", { assessment: back, diagnosis: "ألم أسفل الظهر" }, stored, "physiotherapy");
    const changed = JSON.parse(JSON.stringify(back)); changed.core.cancerSite = "الرئة";
    const r2 = prepareAssessmentForRevise("physiotherapy", { assessment: changed, diagnosis: "ألم أسفل الظهر" }, stored, "physiotherapy");
    same("ح.٩ **جوابُ Bionic AI في المعاينة يبقى منسوباً إليه** حين تعود قيمتُه من الواجهة بأرقامٍ لاتينية ولم يغيّرها الفاحص — وما غيّره يسقط مصدرُه",
      [r.ok && (r.value as any)?.fieldSources?.["core.cancerSite"]?.jobId, r2.ok && (r2.value as any)?.fieldSources?.["core.cancerSite"]], [1, undefined]);
  }

  same("ح.١٠ `sameJsonMeaning` (جوابُ المعاينة «أما زال فيها؟» ومصدرُه، وخطّةُ الملفّ، والإصابات): بمعنى الأرقام، والفرقُ فرق، و`undefined` = `null`",
    [sameJsonMeaning({ v: "٣ أشهر", n: [1, "٢"] }, { v: "3 أشهر", n: [1, "2"] }), sameJsonMeaning({ v: "3" }, { v: "4" }), sameJsonMeaning(undefined, null), sameJsonMeaning("٪", "%")],
    [true, false, true, true]);

  console.log("\n── و. حارسُ الشيفرة ──");
  //  ما يبقى فيه رقمٌ هنديّ عمداً — **قراءةُ المدخل** لا عرضُه.
  const ALLOW_FILES = new Set([
    "shared/digits.ts", "shared/phone.ts", "shared/patient_search.ts", "shared/patient_code.ts", "shared/physio_agent_privacy.ts",
    "client/src/lib/numeric_input.ts",
  ]);
  const isParsingLiteral = (n: ts.Node, sf: ts.SourceFile): boolean => {
    const t = n.getText(sf);
    if (/٠-٩|۰-۹|٠١٢٣٤٥٦٧٨٩|۰۱۲۳۴۵۶۷۸۹/.test(t)) return true;
    const p = n.parent;
    if (p && ts.isNewExpression(p) && p.expression.getText(sf) === "RegExp") return true;
    if (p && ts.isCallExpression(p) && p.arguments[0] === n && ts.isPropertyAccessExpression(p.expression)
      && ["replace", "replaceAll", "split", "includes", "indexOf", "startsWith", "endsWith", "match", "test", "search", "lastIndexOf"].includes(p.expression.name.text)) return true;
    return false;
  };
  const digitHits: string[] = []; const localeHits: string[] = []; const bareHits: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const f = join(d, name);
      if (statSync(f).isDirectory()) { if (name !== "node_modules" && f !== join("server", "migrations")) walk(f); continue; }
      if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
      const src = readFileSync(f, "utf8");
      const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const K = ts.SyntaxKind;
      const visit = (n: ts.Node) => {
        if ([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.JsxText].includes(n.kind)) {
          const t = n.getText(sf);
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
          //  وسطرٌ يحمل `keep-arabic-digits` نصٌّ مخزَّنٌ بحرفه القديم عمداً (بصمةُ ما طُبع — §4.hg) لا عرض.
          const keep = /keep-arabic-digits/.test(src.split("\n")[line - 1] ?? "");
          if (NON_LATIN.test(t) && !ALLOW_FILES.has(f) && !keep && !isParsingLiteral(n, sf)) digitHits.push(`${f}:${line}`);
          if (n.kind === K.StringLiteral && /^(ar|ar-[A-Z]{2})$/.test((n as ts.StringLiteral).text)) {
            //  «ar» قيمةُ لغة (`lang === "ar"`) لا محلّية — المحلّيةُ ما يُمرَّر إلى Intl أو toLocale*.
            const call = n.parent && ts.isCallExpression(n.parent) ? n.parent : n.parent?.parent && ts.isConditionalExpression(n.parent) && ts.isCallExpression(n.parent.parent) ? n.parent.parent : null;
            const callee = call ? call.expression.getText(sf) : "";
            if (/ar-[A-Z]{2}$/.test((n as ts.StringLiteral).text) || /toLocale(String|DateString|TimeString)|NumberFormat|DateTimeFormat/.test(callee)) {
              if (!/localeCompare|Collator/.test(callee)) localeHits.push(`${f}:${line} ${t}`);
            }
          }
        }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^toLocale(String|DateString|TimeString)$/.test(n.expression.name.text)
          && (n.arguments.length === 0 || n.arguments[0].kind === K.UndefinedKeyword || n.arguments[0].getText(sf) === "undefined")) {
          bareHits.push(`${f}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  };
  ["client/src", "shared", "server"].forEach(walk);
  same("و.١ لا رقمَ هنديّاً أو فارسيّاً في نصٍّ ظاهر (سلسلةٌ أو JSX)", digitHits, []);
  same("و.٢ لا محلّيةً عربية بلا `-u-nu-latn` في Intl / toLocale*", localeHits, []);
  same("و.٣ لا `toLocaleString()` بلا محلّية (محلّيةُ الجهاز قد تكون عربية)", bareHits, []);

  console.log(failures ? `\n❌ ${failures} فشل` : "\n✅ كلُّها نجحت");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
