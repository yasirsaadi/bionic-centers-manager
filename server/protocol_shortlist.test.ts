// **«البروتوكول أوّلاً» — القائمةُ القصيرة** (§4.ix — طلبُ المالك ٢٠٢٦-١٢-٠٥).
// `npm run test:protocol-shortlist` — القاعدةُ الصرفة (`shortlistProtocols` في `shared/protocol_search.ts`) على وثائقَ مصنوعة، ثمّ على
// البروتوكولات الأربعة والأربعين المزروعة (`shortlistDocs` · `shortlistForExam`) بتشخيصاتٍ عربية وإنكليزية كما يكتبها الفاحص.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

import { db, pool } from "./db";
import { shortlistDocs, shortlistForExam } from "./physio_agent/shortlist";
import { completeExamV2, minimalExamV3 } from "./test_fixtures/physio_exam_v2";
import { SHORTLIST_LIMIT, shortlistProtocols, shortlistTier, shortlistTokens, type ShortlistDoc } from "@shared/protocol_search";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg, `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const doc = (id: number, code: string, titleAr: string, titleEn: string, approved = true, origin: "library" | "opus" = "library", summary: string | null = null): ShortlistDoc => ({
  id, code, approved, origin, fields: [
    { key: "title", label: "", labelEn: "", weight: 100, text: titleAr }, { key: "titleEn", label: "", labelEn: "", weight: 100, text: titleEn },
    { key: "code", label: "", labelEn: "", weight: 60, text: code.replace(/-/g, " ") }, { key: "summary", label: "", labelEn: "", weight: 30, text: summary },
  ],
});

async function main() {
  console.log("\n── أ. القاعدةُ الصرفة ──");
  same("أ.١ **الكلماتُ بلا ما لا يدلّ**: حروفُ الجرّ والأرقام تُترك، و«ألم» عامّة، و«مزمن» دالّة", shortlistTokens(["ألم في الركبة منذ 3 أشهر مزمن"]),
    [{ token: "الم", generic: true }, { token: "الركبه", generic: false }, { token: "مزمن", generic: false }]);
  const docs = [doc(1, "knee-oa", "خشونة الركبة", "Knee Osteoarthritis"), doc(2, "neck-pain", "ألم الرقبة", "Neck Pain"),
    doc(3, "hip-oa", "خشونة الورك", "Hip Osteoarthritis"), doc(4, "opus-9", "خشونة الركبة عند الرياضيين", "Knee OA in athletes", false, "opus")];
  same("أ.٢ **التشخيصُ الحرّ يكفي** (لا يُشترط كلُّ كلماته): «خشونة ركبة يسار مع ألم ليلي» ⟵ خشونةُ الركبة أوّلاً، والمسوّدةُ بعدها",
    shortlistProtocols(docs, ["خشونة ركبة يسار مع ألم ليلي"]).map((m) => m.code).slice(0, 2), ["knee-oa", "opus-9"]);
  same("أ.٣ **«ألم» وحدها لا تُدخل بروتوكولاً** (كلمةٌ عامّة) — «ألم الرقبة» لا يدخل لتشخيص الركبة",
    shortlistProtocols(docs, ["ألم ركبة"]).some((m) => m.code === "neck-pain"), false);
  same("أ.٤ **ما لا يلائم ⟵ لا شيء**: تشخيصٌ بلا كلمةٍ مشتركة", shortlistProtocols(docs, ["صداع نصفي"]), []);
  //  §4.ix (المراجعة) — غُيّر عمداً: رمزُ المجموعة وحده لا يُدخل بروتوكولاً **حين للتشخيص كلماتٌ دالّة لا تلائمه** (ولا يُدخل منطقةً أخرى)؛
  //  ويُدخله حين التشخيصُ بلا كلمةٍ دالّة.
  same("أ.٥ **رمزُ المجموعة لا يغلب التشخيصَ المسمّى ولا يُدخل وحده بروتوكولاً لا يلائمه**؛ ويُدخل حين التشخيصُ بلا كلمةٍ دالّة",
    [shortlistProtocols(docs, ["خشونة الورك"], { hintCodes: ["knee-oa"] }).map((m) => [m.code, m.hint]),
      shortlistProtocols(docs, ["ألم مزمن"], { hintCodes: ["knee-oa"] }).map((m) => [m.code, m.hint])],
    [[["hip-oa", false]], [["knee-oa", true]]]);
  {
    const twins = [doc(10, "a-opus", "التهاب الوتر", "Tendinitis", false, "opus"), doc(11, "a-draft", "التهاب الوتر", "Tendinitis", false), doc(12, "a-ok", "التهاب الوتر", "Tendinitis", true)];
    same("أ.٦ **المعتمَدُ مقدَّم** على مسوّدة المكتبة، وهي على مسوّدة Bionic AI — بالدرجة نفسِها قبل طبقة الاعتماد",
      shortlistProtocols(twins, ["التهاب الوتر"]).map((m) => [m.code, m.approved, m.origin]), [["a-ok", true, "library"], ["a-draft", false, "library"], ["a-opus", false, "opus"]]);
    check(shortlistTier({ approved: true, origin: "opus" }) > shortlistTier({ approved: false, origin: "library" }), "أ.٧ ومسوّدةُ Bionic AI التي اعتُمدت فوق مسوّدة المكتبة");
  }
  same("أ.٨ **الإنكليزيةُ واللغتان**: «knee osteoarthritis» ⟵ خشونةُ الركبة", shortlistProtocols(docs, ["knee osteoarthritis"])[0]?.code, "knee-oa");
  same("أ.٩ **والقائمةُ خمسٌ على الأكثر، وما دون ثلث الأوّل يسقط**", (() => {
    const many = Array.from({ length: 9 }, (_, i) => doc(100 + i, `k${i}`, `ركبة ${i}`, `Knee ${i}`));
    return [shortlistProtocols(many, ["ركبة"]).length <= SHORTLIST_LIMIT,
      shortlistProtocols([doc(1, "a", "خشونة الركبة الشديدة المزمنة", "x"), doc(2, "b", "شيء", "y", true, "library", "الركبة")], ["خشونة الركبة الشديدة المزمنة"]).map((m) => m.code)];
  })(), [true, ["a"]]);

  same("أ.١٠ **كلماتٌ في الموجز وحده لا تُدخل بروتوكولاً** (لا كلمةَ دالّة في اسمه ولا رمزٌ للمعاينة)",
    shortlistProtocols([doc(1, "x-y", "شيء آخر", "Other", true, "library", "خشونة الركبة الشديدة")], ["خشونة الركبة الشديدة"]), []);
  same("أ.١١ **الكلماتُ العامّة لا تغلب الدالّة**: «متلازمة ألم التهاب» لا تقدّم بروتوكولاً على «اعتلال وتر الكتف»",
    shortlistProtocols([doc(1, "a", "متلازمة ألم التهاب الكتف", "A"), doc(2, "b", "اعتلال وتر الكتف", "B")], ["متلازمة ألم التهاب وتر الكتف"])[0]?.code, "b");

  //  §4.ix (المراجعة) — المنطقةُ وكلماتُ المرحلة والنسيج والعمرُ والمعتمَدُ القريب.
  {
    const R = [doc(1, "lbp-acute", "ألم أسفل الظهر الحاد", "Acute low back pain"), doc(2, "stroke-sub", "الجلطة الدماغية تحت الحادة", "Subacute stroke"),
      doc(3, "knee-oa", "خشونة الركبة", "Knee OA"), doc(4, "radius-fx", "ما بعد كسر الكعبرة", "Distal radius fracture"),
      doc(5, "achilles", "اعتلال وتر العرقوب", "Achilles tendinopathy"), doc(6, "pfp", "ألم الرضفة الفخذي", "Patellofemoral pain"),
      doc(7, "fibro", "الألم العضلي الليفي", "Fibromyalgia"), doc(8, "cmt", "الصعر الخلقي العضلي", "Congenital muscular torticollis")];
    same("أ.١٢ **منطقةُ الجسم**: «ألم ركبة حاد» لا يُدخل «ألم أسفل الظهر الحاد»، و«كسر عظم الفخذ» لا يُدخل «كسر الكعبرة»، و«التهاب وتر الرضفة» لا يُدخل «وتر العرقوب»",
      [shortlistProtocols(R, ["ألم ركبة حاد"]).map((m) => m.code), shortlistProtocols(R, ["كسر عظم الفخذ بعد التثبيت"]).map((m) => m.code),
        shortlistProtocols(R, ["التهاب وتر الرضفة"]).map((m) => m.code)],
      [["knee-oa"], [], ["pfp"]]);
    same("أ.١٣ **كلمةُ المرحلة لا تُدخل بروتوكولاً**: «ألم حاد في الكتف» لا يُدخل «الجلطة تحت الحادة»", shortlistProtocols(R, ["ألم حاد في الكتف"]), []);
    same("أ.١٤ **كلمةُ النسيج لا تُدخل بروتوكولاً**: «شد عضلي في الساق» لا يُدخل «الصعر الخلقي العضلي» ولا «الألم العضلي الليفي»",
      shortlistProtocols(R, ["شد عضلي في الساق"]).map((m) => m.code), []);
    same("أ.١٥ **وكلمةُ المرحلة تفرّق بين بروتوكولَي المنطقة**: «ألم أسفل الظهر الحاد» ⟵ الحادّ أوّلاً",
      shortlistProtocols([doc(1, "lbp-chronic", "ألم أسفل الظهر المزمن", "Chronic LBP"), doc(2, "lbp-acute", "ألم أسفل الظهر الحاد", "Acute LBP")], ["ألم أسفل الظهر الحاد"])[0]?.code, "lbp-acute");
    const aged = [{ ...doc(1, "bpp-ped", "شلل الضفيرة العضدية الولادي", "Obstetric brachial plexus palsy"), ageGroup: "pediatric" },
      { ...doc(2, "ra-adult", "التهاب المفاصل الروماتويدي", "Rheumatoid arthritis"), ageGroup: "adult" },
      { ...doc(3, "jia-ped", "التهاب المفاصل اليفعي", "Juvenile idiopathic arthritis"), ageGroup: "pediatric" }];
    same("أ.١٦ **فئةُ العمر**: البالغُ لا يُقدَّم له بروتوكولُ الأطفال، والطفلُ (٨) لا يُقدَّم له بروتوكولُ البالغين، والعمرُ المجهول لا يُستبعد به",
      [shortlistProtocols(aged, ["شلل الضفيرة العضدية"], { ageYears: 40 }).map((m) => m.code),
        shortlistProtocols(aged, ["التهاب المفاصل الروماتويدي اليفعي"], { ageYears: 8 }).map((m) => m.code),
        shortlistProtocols(aged, ["شلل الضفيرة العضدية"], { ageYears: null }).map((m) => m.code)],
      [[], ["jia-ped"], ["bpp-ped"]]);
    same("أ.١٧ **المعتمَدُ القريب يتقدّم المسوّدةَ الأولى** (ولو غطّت المسوّدةُ كلمةً أكثر)",
      shortlistProtocols([doc(1, "opus-1", "خشونة الركبة المتقدمة", "Advanced knee OA", false, "opus"), doc(2, "knee-oa", "خشونة الركبة", "Knee OA", true)],
        ["خشونة الركبة المتقدمة"]).map((m) => [m.code, m.approved]), [["knee-oa", true], ["opus-1", false]]);
  }

  console.log("\n── ب. على المكتبة المزروعة ──");
  const lib = await shortlistDocs(db);
  same("ب.٠ المكتبةُ المزروعة ٤٤ بروتوكولاً", lib.filter((d) => d.origin === "library").length, 44);
  const first = async (diagnosis: string, assessment: unknown = null) => (await shortlistForExam(db, { diagnosis, chiefComplaint: null, assessment }))[0]?.code ?? null;
  const cases: [string, string, unknown][] = [
    ["ألم أسفل الظهر المزمن", "lbp-chronic-adult", completeExamV2()],
    ["الم اسفل الظهر الحاد", "lbp-acute-adult", null],
    ["خشونة ركبة يسار", "knee-oa-geriatric", null],
    ["knee osteoarthritis bilateral", "knee-oa-geriatric", null],
    ["عرق النسا يمين", "lumbar-radiculopathy-adult", null],
    ["كتف متجمد", "frozen-shoulder-adult", null],
    ["frozen shoulder", "frozen-shoulder-adult", null],
    ["Tennis elbow", "lateral-elbow-adult", null],
    ["ما بعد عملية استبدال مفصل الركبة", "tka-geriatric", null],
    ["جلطة دماغية مزمنة مع شلل نصفي", "stroke-chronic-adult", null],
    ["التهاب اللفافة الاخمصية", "plantar-heel-pain-adult", null],
    ["شلل بل", "bells-palsy-all", null],
    //  §4.ix (المراجعة) — «ما» ليست كلمةً دالّة («ما بعد» لا يُدخل «ما قبل تركيب الطرف»)، والمنطقةُ مع عَرَضٍ آخر تكفي.
    ["ما بعد عملية الرباط الصليبي", "acl-reconstruction-adult", null],
    ["ألم رقبة مع تنميل في اليد", "neck-pain-mechanical-adult", null],
  ];
  for (const [dx, code, a] of cases) same(`ب. «${dx}» ⟵ ${code}`, await first(dx, a), code);
  same("ب.١ **تشخيصٌ لا يلائم شيئاً ⟵ لا قائمة** (فيبدأ الكاتبُ في وضع المكتبة)", await first("صداع نصفي مع دوار"), null);
  //  §4.ix (المراجعة) — أمثلةُ المراجعة على المكتبة المزروعة: لا بروتوكولَ لمنطقةٍ أخرى أوّلاً.
  const codesOf = async (diagnosis: string, assessment: unknown = null) => (await shortlistForExam(db, { diagnosis, chiefComplaint: null, assessment })).map((m) => m.code);
  {
    const knee = await codesOf("ألم ركبة حاد");
    check(knee.length > 0 && /knee|patell|tka|acl/.test(knee[0]) && !knee.includes("lbp-acute-adult"), "ب.٣ «ألم ركبة حاد» ⟵ بروتوكولُ ركبةٍ أوّلاً ولا «ألم الظهر الحاد»", JSON.stringify(knee));
    const sh = await codesOf("ألم حاد في الكتف");
    check(!sh.includes("stroke-subacute-adult") && sh.every((c) => /shoulder|subacromial|cuff|calcific/.test(c)), "ب.٤ «ألم حاد في الكتف» ⟵ لا «الجلطة تحت الحادة»", JSON.stringify(sh));
    same("ب.٥ «كسر عظم الفخذ بعد التثبيت» ⟵ لا «كسر الكعبرة»", (await codesOf("كسر عظم الفخذ بعد التثبيت")).includes("distal-radius-fracture-adult"), false);
    const pt = await codesOf("patellar tendinopathy");
    check(pt.every((c) => !/subacromial|calcific|elbow|achilles/.test(c)), "ب.٦ «patellar tendinopathy» ⟵ لا كتفَ ولا مرفقَ ولا عرقوب", JSON.stringify(pt));
    const st = await codesOf("شد عضلي في الفخذ");
    check(!st.includes("torticollis-cmt-pediatric") && !st.includes("fibromyalgia-adult"), "ب.٧ «شد عضلي في الفخذ» ⟵ لا الصعر ولا الألم العضلي الليفي", JSON.stringify(st));
    same("ب.٧ب «ما بعد عملية الرباط الصليبي» ⟵ الرباطُ وحده (لا «ما قبل تركيب الطرف السفلي»)", await codesOf("ما بعد عملية الرباط الصليبي"), ["acl-reconstruction-adult"]);
    same("ب.٨ «التهاب وتر الرضفة» ⟵ ألمُ الرضفة الفخذي وحده (لا وتر العرقوب)", await codesOf("التهاب وتر الرضفة"), ["patellofemoral-pain-adult"]);
    same("ب.٩ **ورمزُ المجموعة لا يُدخل بروتوكولاً لتشخيصٍ لا يلائمه**: مجموعةُ الظهر وتشخيصٌ «صداع نصفي» ⟵ لا قائمة",
      await codesOf("صداع نصفي", completeExamV2()), []);
    const adult = completeExamV2();
    (adult as any).core.ageYears = 40;
    same("ب.١٠ **البالغُ لا يُقدَّم له بروتوكولُ الأطفال**: «شلل الضفيرة العضدية» لبالغٍ ⟵ لا «الولادي»",
      (await codesOf("شلل الضفيرة العضدية", adult)).includes("brachial-plexus-birth-pediatric"), false);
  }
  //  تقريرُ وكيل كروم (D3) — **ما تردّه البوّابةُ لمجموعة المعاينة لا يدخل القائمة** (قبل أيّ نداءٍ للنموذج): بروتوكولُ مجموعةٍ على معاينة «غير ذلك»
  //  أو من غير مجموعتها المؤكَّدة — والثانيةُ (بلا «غير ذلك» ولا تأكيد) كما كانت.
  //  §4.jl (واقعةُ ٣٣٦٨) — **التشخيصُ يختار بروتوكولَ المكتبة ولو كانت مجموعةُ المعاينة «غير ذلك» أو غيرَها**: اختلافُ المجموعة صار تنبيهاً في البوّابة
  //  (وموانعُ حالة البروتوكول تُطبَّق)، فلا يُسقط من القائمة. وكان D3 يُسقطه فيرفض الكاتبُ الكتابة.
  same("ب.١١ §4.jl **«باركنسون» على «غير ذلك» ⟵ بروتوكولُ باركنسون أوّلاً**، والجلطةُ على مجموعة الظهر ⟵ في القائمة، والثانيةُ كما كانت",
    [await first("باركنسون", minimalExamV3({ core: { group: "other" } })),
      (await codesOf("ألم أسفل الظهر المزمن", minimalExamV3({ core: { group: "other" } }))).includes("lbp-chronic-adult"),
      (await codesOf("جلطة دماغية مزمنة مع شلل نصفي", minimalExamV3({ core: { group: "lumbar" }, module: { condition: "nonspecific" } }))).includes("stroke-chronic-adult"),
      (await codesOf("جلطة دماغية مزمنة مع شلل نصفي", minimalExamV3({ core: { group: "neuro_adult" }, module: { condition: "stroke" } }))).includes("stroke-chronic-adult"),
      await first("ألم أسفل الظهر المزمن", completeExamV2())],
    ["parkinsons-geriatric", true, true, true, "lbp-chronic-adult"]);
  same("ب.٢ **ومجموعةُ المعاينة وحدها تكفي** بلا تشخيص: أسفلُ الظهر غيرُ النوعيّ ⟵ بروتوكولا الظهر (رمزا الحالة) أوّلاً",
    (await shortlistForExam(db, { diagnosis: null, chiefComplaint: null, assessment: completeExamV2() })).slice(0, 2).map((m) => [m.code, m.hint]).sort(),
    [["lbp-acute-adult", true], ["lbp-chronic-adult", true]]);

  console.log(`\n${failures === 0 ? "✅ كلُّ التأكيدات نجحت" : `❌ ${failures} تأكيداً سقط`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(async (e) => { console.error(e); await pool.end().catch(() => {}); process.exit(1); });
