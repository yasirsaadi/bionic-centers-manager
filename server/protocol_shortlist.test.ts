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
import { completeExamV2 } from "./test_fixtures/physio_exam_v2";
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
  same("أ.٥ **رمزُ المجموعة وحده يُدخل** البروتوكول (`hintCodes`) — ولا يغلب التشخيصَ المسمّى",
    shortlistProtocols(docs, ["خشونة الورك"], { hintCodes: ["knee-oa"] }).map((m) => [m.code, m.hint]), [["hip-oa", false], ["knee-oa", true], ["opus-9", false]]);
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
  ];
  for (const [dx, code, a] of cases) same(`ب. «${dx}» ⟵ ${code}`, await first(dx, a), code);
  same("ب.١ **تشخيصٌ لا يلائم شيئاً ⟵ لا قائمة** (فيبدأ الكاتبُ في وضع المكتبة)", await first("صداع نصفي مع دوار"), null);
  same("ب.٢ **ومجموعةُ المعاينة وحدها تكفي** بلا تشخيص: أسفلُ الظهر غيرُ النوعيّ ⟵ بروتوكولا الظهر (رمزا الحالة) أوّلاً",
    (await shortlistForExam(db, { diagnosis: null, chiefComplaint: null, assessment: completeExamV2() })).slice(0, 2).map((m) => [m.code, m.hint]).sort(),
    [["lbp-acute-adult", true], ["lbp-chronic-adult", true]]);

  console.log(`\n${failures === 0 ? "✅ كلُّ التأكيدات نجحت" : `❌ ${failures} تأكيداً سقط`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(async (e) => { console.error(e); await pool.end().catch(() => {}); process.exit(1); });
