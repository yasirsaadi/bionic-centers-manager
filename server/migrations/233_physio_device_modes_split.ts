// Migration 233: **سطرٌ لكلّ استعمال** — جوابُ سليم ٣ «أ» (§4.is).
//
// سطرُ الجهاز في البروتوكول كان واحداً لكلّ جهاز (قيدٌ فريد على `(protocol_id, device_id)`)، فجمع بعضُها أوضاعاً مختلفة في سطرٍ واحد
// وخاناتٍ مختلطة («NMES (quadriceps) · TENS for pain»). فصار:
//   (١) **المخطّط**: `variant_key` (والفارغُ = السطرُ الوحيد، كلُّ ما قبله) ووصفُه `variant_ar`/`variant_en` على سطور البروتوكول والخطّة والجلسة،
//       والقيودُ الثلاثة الفريدة بالمفتاح معها. كلُّ صفٍّ قائم يأخذ `''` فلا يتغيّر شيءٌ فيه.
//   (٢) **البيانات**: ستّةُ أسطرٍ واضحة (`SPLITS`) تُفصل إلى استعمالاتها — **ما دام السطرُ كما زرعه ترحيلُه** (بمعنى الأرقام، §4.hg)؛
//       وما عدّله المشرفُ لا يُمسّ ويُكتب له بندٌ في «اضغطه يا سليم». والسطرُ القديم كاملاً في `audit_log` (`ترحيل ٢٣٣`) و`updated_at` يتقدّم،
//       فخططُ المرضى المنسوخة تُظهر «عُدّل بعد النسخ» ولا تُمسّ (نسخةُ المريض ولقطاتُ النسخ ثابتة).
//   (٣) **المحتوى بجواب سليم ٢**: لا رقمَ يُخترع — كلُّ قيمةٍ هنا من نصّ السطر المزروع نفسِه، وما لم يُتحقَّق منه «برنامج الجهاز».
//   والأسطرُ الحدّية (١٢٤ · ١٥٧ الاستعمالُ الرابع · ١٥٩ · ١٧٦ · ١٧٨) **لا تُفصل** — بنودٌ لسليم وحدها (`PENDING`).
// يُعاد بلا أثر: لا سطرَ `''` مطابقاً بقي، ولا بندٌ يتكرّر.
import { lit, num, type Bi, type DeviceSeed } from "./physio_content";
import { PROTOCOL as P129 } from "./129_physio_stroke_subacute_detail";
import { PROTOCOL as P155 } from "./155_physio_patellofemoral_detail";
import { PROTOCOL as P157 } from "./157_physio_stroke_chronic_detail";
import { PROTOCOL as P167 } from "./167_physio_sci_incomplete_detail";
import { PROTOCOL as P169 } from "./169_physio_rheumatoid_arthritis_detail";
import { PROTOCOL as P184 } from "./184_physio_multiple_sclerosis_detail";

export const name = "233_physio_device_modes_split";
export const AUDIT_USER = "ترحيل ٢٣٣";
/** برنامجُ الجهاز الداخليّ — جوابُ سليم ٢: حيث لا قيمةَ مُتحقَّقاً منها. */
const PROG = "Device programme";

export interface VariantLine extends DeviceSeed { variantKey: string; variant: Bi }
export interface Split { protocol: string; seed: DeviceSeed; lines: VariantLine[] }

function seedOf(p: { code: string; devices: DeviceSeed[] }, index: number): { protocol: string; seed: DeviceSeed } {
  const seed = p.devices[index];
  if (!seed || seed.code !== "electro") throw new Error(`233: ${p.code}[${index}] ليس سطرَ التحفيز الكهربائي`);
  return { protocol: p.code, seed };
}
/** يرث من السطر المزروع ما لم يُعطَ (الدليلُ والاستعمالُ والدقائق). */
const v = (seed: DeviceSeed, l: Omit<VariantLine, "code" | "evidence"> & Partial<Pick<VariantLine, "evidence">>): VariantLine => ({
  code: seed.code, evidence: seed.evidence, centreUse: seed.centreUse, minutes: seed.minutes, ...l,
});

const s129 = seedOf(P129, 2);
const s155 = seedOf(P155, 1);
const s157 = seedOf(P157, 2);
const s167 = seedOf(P167, 1);
const s169 = seedOf(P169, 4);
const s184 = seedOf(P184, 1);

const NOTE129_TAIL: Bi = ["ممنوعٌ مع منظّم ضربات القلب، وعلى جلدٍ لا يحسّ أو متضرّر، وعلى مقدّمة الرقبة.",
  "Contraindicated with a pacemaker, on insensate or damaged skin, and over the front of the neck."];
export const NOTE157_TAIL: Bi = ["لا يُعطى بدلَ التمرين. ممنوعٌ مع منظّم ضربات القلب وعلى الجلد ضعيف الإحساس، وحذرٌ مع الصرع.",
  "Never instead of exercise. Contraindicated with a pacemaker and over skin with poor sensation, with caution in epilepsy."];
const NOTE184_TAIL: Bi = ["ولا مع منظّم القلب، ولا فوق جلدٍ متشقّق أو فاقد الإحساس.", "Never with a pacemaker or over broken or numb skin."];
export const tail = (head: Bi, t: Bi): Bi => [`${head[0]} ${t[0]}`, `${head[1]} ${t[1]}`];

export const SPLITS: Split[] = [
  { ...s129, lines: [
    v(s129.seed, { variantKey: "fes-foot-drop", variant: ["هبوطُ القدم — تحفيزٌ وظيفيّ (FES)", "Drop foot — FES"],
      params: { currentType: "FES (dorsiflexors, during walking)", frequencyHz: "30–50", pulseWidthUs: "200–300", intensity: "Motor (visible contraction)", onOff: `${PROG} (during walking)`, durationMin: "20–30" },
      parameters: ["هبوطُ القدم: تحفيزٌ وظيفيّ (FES) لرافعات القدم أثناء المشي، بديلاً عن الدعامة أو معها. انقباضٌ مرئيّ مريح.",
        "Drop foot: functional electrical stimulation (FES) of the dorsiflexors during walking, instead of or with a brace. A visible, comfortable contraction."],
      note: tail(["مساعدٌ بالتناوب — يستعمله المركز (سليم). أثرُه على سرعة المشي يعادل الدعامة (Prenton 2016 · 2018) وتؤيّده NICE.",
        "Rotating adjunct — used by the centre (Saleem). Its effect on walking speed equals a brace (Prenton 2016 · 2018) and NICE supports it."], NOTE129_TAIL) }),
    v(s129.seed, { variantKey: "nmes-shoulder-subluxation", variant: ["الكتفُ المتدلّي مبكراً — تحفيزٌ عضليّ (NMES)", "Early shoulder subluxation — NMES"],
      params: { currentType: "NMES (supraspinatus and posterior deltoid)", frequencyHz: "30–50", pulseWidthUs: "200–300", intensity: "Motor (visible contraction)", onOff: "5/5 – 15/15", durationMin: "20–30" },
      parameters: ["الكتفُ المتدلّي مبكراً: على فوق الشوكة والدالّية الخلفية. انقباضٌ مرئيّ مريح، قبل التمارين أو أثناءها.",
        "Early shoulder subluxation: over supraspinatus and posterior deltoid. A visible, comfortable contraction, before or during exercise."],
      note: tail(["مساعدٌ بالتناوب — يستعمله المركز (سليم). يقلّل التدلّي إن بدأ مبكراً لا الألم (Ada 2002 · Vafadar 2015).",
        "Rotating adjunct — used by the centre (Saleem). It reduces the subluxation if started early, not the pain (Ada 2002 · Vafadar 2015)."], NOTE129_TAIL) }),
    v(s129.seed, { variantKey: "nmes-arm-task", variant: ["الذراعُ مع المهمّة — تحفيزٌ عضليّ (NMES)", "Arm with task practice — NMES"],
      params: { currentType: "NMES (arm, with voluntary effort in a task)", frequencyHz: "30–50", pulseWidthUs: "200–300", intensity: "Motor (visible contraction)", onOff: "5/5 – 15/15", durationMin: "20–30" },
      parameters: ["الذراعُ التي تنقبض ولا تتحرّك ضدّ المقاومة: مع المحاولة الإرادية في المهمّة. انقباضٌ مرئيّ مريح، قبل التمارين أو أثناءها.",
        "An arm that contracts but cannot move against resistance: combined with voluntary effort in a task. A visible, comfortable contraction, before or during exercise."],
      note: tail(["مساعدٌ بالتناوب — يستعمله المركز (سليم). «لا يُقدَّم روتينياً» عند NICE 2023 إلّا تجربةً لمن ينقبض ولا يقاوم، ويستمرّ إن تحسّن.",
        "Rotating adjunct — used by the centre (Saleem). NICE 2023 says do not offer routinely, except as a trial for those who contract but cannot move against resistance, continued only if improving."], NOTE129_TAIL) }),
  ] },
  { ...s155, lines: [
    v(s155.seed, { variantKey: "nmes-quadriceps", variant: ["الفخذ — تحفيزٌ عضليّ (NMES)", "Quadriceps — NMES"],
      params: { currentType: "NMES (quadriceps — vastus medialis)", frequencyHz: "35–50", pulseWidthUs: "200–400", intensity: "Max tolerated contraction", onOff: "10 s / 20–30 s", durationMin: "15–20" },
      parameters: ["تحفيزٌ عضليّ (NMES) على الفخذ — والقطبُ على العضلة المتّسعة الإنسية — بأقوى انقباضٍ يتحمّله، أثناءَ شدّ الفخذ أو الثبات على الحائط، لمن يعجز عن تنشيط عضلة الفخذ أو يؤلمه مدُّها بالمقاومة: ٣٥–٥٠ هرتز و٢٠٠–٤٠٠ ميكروثانية، ١٥–٢٠ دقيقة، أكثرَ من أربعة أسابيع إن استُعمل (التجاربُ ٢٠–٧٥ هرتز و٦٥–٤٠٠ ميكروثانية — Zheng 2025).",
        "Neuromuscular stimulation (NMES) of the quadriceps — the electrode over vastus medialis — at the strongest tolerated contraction, during quadriceps setting or wall holds, for those who cannot activate the quadriceps or whose resisted extension is painful: 35–50 Hz and 200–400 µs, 15–20 minutes, for more than four weeks if used (trials: 20–75 Hz and 65–400 µs — Zheng 2025)."],
      note: ["مساعدٌ بالتناوب بقاعدة المركز (سليم) — والإرشادُ ضدّه (Willy 2019 · Crossley 2016)؛ وفي التجارب أضاف التحفيزُ العضليّ إلى التمرين تخفيفاً صغيراً بيقينٍ منخفضٍ جداً (Martimbianco 2017)، ولا أثرَ في الألم في أربعة أسابيع أو أقلّ (Zheng 2025 · Abdelhamed 2025). لا يُعطى وحده ولا بدلَ التمرين. ممنوعٌ مع منظّم ضربات القلب أو على جلدٍ ضعيف الإحساس.",
        "Rotating adjunct by the centre's rule (Saleem) — and the guideline is against it (Willy 2019 · Crossley 2016); in trials NMES added a small reduction to exercise with very low certainty (Martimbianco 2017), with no pain effect at four weeks or less (Zheng 2025 · Abdelhamed 2025). Never alone and never instead of exercise. Contraindicated with a pacemaker or over skin with poor sensation."] }),
    v(s155.seed, { variantKey: "tens-pain", variant: ["تهدئةُ الألم — تحفيزٌ حسّيّ (TENS)", "Pain relief — TENS"],
      params: { currentType: "TENS (sensory, before exercise)", frequencyHz: "80–100", pulseWidthUs: "100–200", intensity: "Sensory", onOff: PROG, durationMin: "15–20" },
      parameters: ["تحفيزٌ عبر الجلد (TENS) حسّيّ قبل التمرين لتهدئة الألم وحدها — ويُقال للمريض إنّه يسكّن ولا يعالج.",
        "Sensory TENS before exercise for pain relief only — the patient is told it relieves but does not treat."],
      note: ["مساعدٌ بالتناوب بقاعدة المركز (سليم) — والإرشادُ ضدّه (Willy 2019 · Crossley 2016)، والتحفيزُ عبر الجلد مع التمرين المنزليّ لم يخفّف الألمَ أكثر (Talbot 2020). لا يُعطى وحده ولا بدلَ التمرين. ممنوعٌ مع منظّم ضربات القلب أو على جلدٍ ضعيف الإحساس.",
        "Rotating adjunct by the centre's rule (Saleem) — and the guideline is against it (Willy 2019 · Crossley 2016); TENS with home exercise did not reduce pain further (Talbot 2020). Never alone and never instead of exercise. Contraindicated with a pacemaker or over skin with poor sensation."] }),
  ] },
  { ...s157, lines: [
    v(s157.seed, { variantKey: "fes-foot-drop", variant: ["هبوطُ القدم — تحفيزٌ وظيفيّ لعصب الشظية (FES)", "Drop foot — peroneal FES"],
      params: { currentType: "FES (peroneal — foot drop during walking)", frequencyHz: PROG, pulseWidthUs: PROG, intensity: "Clears the toes", onOff: `${PROG} (during walking)`, durationMin: "During walking practice" },
      parameters: ["التحفيزُ الوظيفيّ لعصب الشظية للقدم المتدلّية أثناء المشي بديلاً للدعامة عند مَن يناسبه. وإعداداتُ النبضة من برنامج الجهاز.",
        "Peroneal functional electrical stimulation for foot drop during walking, as an alternative to the orthosis for those it suits. Pulse settings come from the device programme."],
      note: tail(["مساعدٌ بالتناوب بقاعدة المركز (سليم) — الدعامةُ أو التحفيزُ الوظيفيّ 1 A (Richards 2026) والتحفيزُ الوظيفيّ بقوّة (Salbach 2026) ومتكافئٌ مع الدعامة (Kluding 2013 · Bethoux 2014).",
        "Rotating adjunct by the centre's rule (Saleem) — an orthosis or functional stimulation 1 A (Richards 2026), functional stimulation strongly recommended (Salbach 2026) and equivalent to the orthosis (Kluding 2013 · Bethoux 2014)."], NOTE157_TAIL) }),
    v(s157.seed, { variantKey: "ces-weakness", variant: ["العضلةُ الضعيفة — تحفيزٌ دوريّ (CES)", "Weak muscle — cyclical stimulation (CES)"],
      params: { currentType: "CES (cyclical — weak muscle)", frequencyHz: PROG, pulseWidthUs: PROG, intensity: "Visible contraction", onOff: `Cyclical — ${PROG}`, durationMin: "30" },
      parameters: ["التحفيزُ الدوريّ للعضلة الضعيفة التي لا تغلب الجاذبية — رافعاتُ القدم وباسطاتُ الرسغ والأصابع — ٣٠ دقيقة خمساً في الأسبوع بانقباضٍ مرئيّ (Scrivener 2025). وإعداداتُ النبضة من برنامج الجهاز.",
        "Cyclical stimulation of a weak muscle that cannot overcome gravity — the ankle dorsiflexors and the wrist and finger extensors — 30 minutes five times a week with a visible contraction (Scrivener 2025). Pulse settings come from the device programme."],
      note: tail(["مساعدٌ بالتناوب بقاعدة المركز (سليم) — التحفيزُ الدوريّ زاد القوّةَ بيقينٍ عالٍ (Scrivener 2025)؛ وللذراع بعد السنة لم يحسّن الأنشطةَ اليومية (Eraifej 2017) و«لا يُقدَّم روتينياً» عند البريطانيّ إلّا تجربةً (NICE NG236).",
        "Rotating adjunct by the centre's rule (Saleem) — cyclical stimulation increased strength with high certainty (Scrivener 2025); for the arm after a year it did not improve daily activities (Eraifej 2017), and NICE says not routinely, except as a trial (NICE NG236)."], NOTE157_TAIL) }),
    v(s157.seed, { variantKey: "tens-spasticity", variant: ["التشنّج — تحفيزٌ عبر الجلد (TENS)", "Spasticity — TENS"],
      params: { currentType: "TENS (spasticity, before task practice)", frequencyHz: "100", pulseWidthUs: PROG, intensity: "Strong tingle", onOff: PROG, durationMin: "30 or more" },
      parameters: ["التحفيزُ عبر الجلد للتشنّج ٣٠ دقيقة فأكثر بـ١٠٠ هرتز قبل تدريب المهمّة (Mahmood 2019 · Diao 2025). وعرضُ النبضة من برنامج الجهاز.",
        "TENS for spasticity for 30 minutes or more at 100 Hz before task practice (Mahmood 2019 · Diao 2025). Pulse width comes from the device programme."],
      note: tail(["مساعدٌ بالتناوب بقاعدة المركز (سليم) — التحفيزُ عبر الجلد خفّف التشنّج (Mahmood 2019).",
        "Rotating adjunct by the centre's rule (Saleem) — TENS reduced spasticity (Mahmood 2019)."], NOTE157_TAIL) }),
  ] },
  { ...s167, lines: [
    v(s167.seed, { variantKey: "nmes-fes-strength", variant: ["القوّة والمهمّة — تحفيزٌ عضليّ (NMES / FES)", "Strength and task — NMES / FES"],
      params: { currentType: "NMES / FES — biphasic symmetrical", frequencyHz: "20–33", pulseWidthUs: "200–350", intensity: "Strong visible contraction (up to 140 mA)", onOff: `During the task, or ${PROG.toLowerCase()}`, durationMin: "30" },
      parameters: ["التحفيزُ العضليّ على العضلة الضعيفة فوق التمرين لا بدله: للقوّة (الفخذُ مع المقاومة — Harvey 2010)، ولليد في الرباعيّ مع المهمّة (Popovic 2011)، ولرافعات القدم أثناء المشي مع الدعامة القصيرة بمفصل (Kim 2004)، وللدراجة بالتحفيز لمن عنده جهازُها (van der Scheer 2021). انقباضٌ قويّ ظاهر بنبضةٍ ٢٠٠ ميكروثانية فأكثر و٢٠–٣٣ هرتز حتى ١٤٠ ملّي أمبير، ٣٠ دقيقة فأكثر ثلاثاً إلى خمساً في الأسبوع سنةً فأكثر (PVA 2022).",
        "Muscle stimulation of a weak muscle on top of exercise, not instead of it: for strength (the thigh with resistance — Harvey 2010), for the hand in tetraplegia with task practice (Popovic 2011), for the ankle dorsiflexors while walking with a hinged short brace (Kim 2004), and for stimulated cycling where the centre has the device (van der Scheer 2021). A strong visible contraction with a pulse of 200 microseconds or more at 20–33 Hz up to 140 mA, 30 minutes or more three to five times a week for a year or more (PVA 2022)."],
      note: ["مساعدٌ بقاعدة المركز — والدراجةُ بالتحفيز بعد عشرين جلسةً فأكثر (Fang 2021) وزادت كثافةَ عظم الفخذ ١٤٫٤٪ في سنة (Frotzler 2008)؛ لكنّه لم يزد المشيَ على التدريب وحده (Unger 2026)، وتجربةُ اليد الكبرى تساوت مع العلاج المعتاد (Anderson 2022). وهو مسبّبٌ معروف لفرط المنعكس — يُقاس الضغط (Krassioukov 2021) — ولا أقطابَ على جلدٍ لا يحسّ وفيه احمرار.",
        "Adjunct by the centre's rule — stimulated cycling did so after more than twenty sessions (Fang 2021) and raised femoral bone density by 14.4% in a year (Frotzler 2008); but it added nothing to walking over training alone (Unger 2026), and the largest hand trial found it equal to usual therapy (Anderson 2022). It is a known trigger of dysreflexia — blood pressure is measured (Krassioukov 2021) — and no electrodes go on insensate skin that is red."] }),
    v(s167.seed, { variantKey: "nmes-spasticity", variant: ["التشنّج — تحفيزٌ عضليّ (NMES)", "Spasticity — NMES"],
      params: { currentType: "NMES (spasticity)", frequencyHz: "20–30", pulseWidthUs: "300–350", intensity: "Over 100 mA", onOff: PROG, durationMin: "30" },
      parameters: ["للتشنّج: ٢٠–٣٠ هرتز و٣٠٠–٣٥٠ ميكروثانية وأكثرُ من ١٠٠ ملّي أمبير (Bekhet 2019)، فوق التمرين لا بدله.",
        "For spasticity: 20–30 Hz, 300–350 microseconds and over 100 mA (Bekhet 2019), on top of exercise, not instead of it."],
      note: ["مساعدٌ بقاعدة المركز — أنقص التشنّجَ ٤٥–٦٠٪ (Bekhet 2019). وهو مسبّبٌ معروف لفرط المنعكس — يُقاس الضغط (Krassioukov 2021) — ولا أقطابَ على جلدٍ لا يحسّ وفيه احمرار.",
        "Adjunct by the centre's rule — it reduced spasticity by 45–60% (Bekhet 2019). It is a known trigger of dysreflexia — blood pressure is measured (Krassioukov 2021) — and no electrodes go on insensate skin that is red."] }),
    v(s167.seed, { variantKey: "tens-neuropathic-pain", variant: ["الألمُ العصبيّ — تحفيزٌ حسّيّ (TENS)", "Neuropathic pain — TENS"],
      params: { currentType: "TENS (sensory — neuropathic pain)", frequencyHz: `Low frequency (${PROG.toLowerCase()})`, pulseWidthUs: PROG, intensity: "Sensory", onOff: PROG, durationMin: "30 (daily × 10 days)" },
      parameters: ["للألم العصبيّ: التحفيزُ الحسّيّ (TENS) اقتراحٌ مشروط — منخفضُ التردّد ٣٠ دقيقة يومياً عشرةَ أيّام (Celik 2013 · PVA 2026a).",
        "For neuropathic pain: sensory stimulation (TENS) is a conditional suggestion — low frequency for 30 minutes daily for ten days (Celik 2013 · PVA 2026a)."],
      note: ["مساعدٌ بقاعدة المركز. وهو مسبّبٌ معروف لفرط المنعكس — يُقاس الضغط (Krassioukov 2021) — ولا أقطابَ على جلدٍ لا يحسّ وفيه احمرار.",
        "Adjunct by the centre's rule. It is a known trigger of dysreflexia — blood pressure is measured (Krassioukov 2021) — and no electrodes go on insensate skin that is red."] }),
  ] },
  { ...s169, lines: [
    v(s169.seed, { variantKey: "al-tens-hand-pain", variant: ["ألمُ اليد — تحفيزٌ يشبه الوخز (TENS)", "Hand pain — acupuncture-like TENS"],
      everyDays: 7, times: 3,
      params: { currentType: "Acupuncture-like TENS (hand)", frequencyHz: PROG, pulseWidthUs: PROG, durationMin: "15" },
      parameters: ["للألم القصير: تحفيزٌ عصبيّ يشبه الوخز ١٥ دقيقة مرّةً في الأسبوع ثلاثةَ أسابيع على اليد — أنقص ألمَ الراحة ٤٥ من ١٠٠ مقابل الوهميّ، والتقليديُّ ٢٠ دقيقة لم يزد على الوهميّ (Brosseau 2003). والتردّدُ وعرضُ النبضة من جهاز المركز.",
        "For short-term pain: acupuncture-like nerve stimulation for 15 minutes once a week for three weeks on the hand — it reduced rest pain by 45 out of 100 against placebo, while conventional stimulation for 20 minutes was no better than placebo (Brosseau 2003). The frequency and pulse width come from the centre's device."],
      note: ["مساعدٌ بشرطه ولقرار سليم — والإرشاداتُ متضاربة: الأمريكيُّ ضدّ التحفيز الكهربائيّ توصيةً مشروطة بيقينٍ منخفض (ACR 2022)، والبريطانيُّ يذكر التحفيزَ العصبيّ لتسكينٍ قصير (NICE NG100 2018)، ولجنةُ أوتاوا معه وهي أقدم (Ottawa Panel 2004b)؛ ولا يحلّ محلَّ التمرين.",
        "Adjunct under its condition, for Saleem's decision — the guidelines conflict: the American one is conditionally against electrical stimulation at low certainty (ACR 2022), the British one lists nerve stimulation for short-term relief (NICE NG100 2018), and the Ottawa Panel supports it but is older (Ottawa Panel 2004b); it does not replace exercise."] }),
    v(s169.seed, { variantKey: "nmes-quadriceps", variant: ["الفخذ إن لم يتحمّل الحمل — تحفيزٌ عضليّ (NMES)", "Quadriceps when loading is not tolerated — NMES"],
      params: { currentType: "NMES (quadriceps)", frequencyHz: PROG, pulseWidthUs: PROG, intensity: "31% of maximal voluntary contraction (minimum about 15%)", durationMin: PROG },
      parameters: ["للفخذ إن لم يتحمّل الحمل: تحفيزٌ عضليّ للعضلة الرباعية ٣٦ جلسة في ١٦ أسبوعاً بشدّة ٣١٪ من أقصى انقباضٍ إراديّ ساوى التدريبَ الإراديّ (Piva 2019)، وأدناه نحو ١٥٪ (Almeida 2019). والتردّدُ وعرضُ النبضة من جهاز المركز.",
        "For the thigh when loading is not tolerated: muscle stimulation of the quadriceps, 36 sessions over 16 weeks at 31% of maximal voluntary contraction, matched volitional training (Piva 2019), with a minimum of about 15% (Almeida 2019). The frequency and pulse width come from the centre's device."],
      note: ["مساعدٌ بشرطه ولقرار سليم — لا يحلّ محلَّ التمرين، وانسحب ٢٩٪ من مجموعة التحفيز العضليّ مقابل ٧٪ من التمرين (Piva 2019).",
        "Adjunct under its condition, for Saleem's decision — it does not replace exercise, and 29% dropped out of muscle stimulation against 7% of exercise (Piva 2019)."] }),
  ] },
  { ...s184, lines: [
    v(s184.seed, { variantKey: "ttns-bladder", variant: ["إلحاحُ المثانة — تحفيزُ العصب الظنبوبيّ (TTNS)", "Bladder urgency — TTNS"],
      params: { currentType: "TENS (transcutaneous tibial nerve)", frequencyHz: "10", pulseWidthUs: "200", intensity: "Motor response (great-toe flexion), below pain", onOff: "Continuous", durationMin: "30" },
      parameters: ["تحفيزُ العصب الظنبوبيّ عبر الجلد لإلحاح المثانة — يُؤشَّر من الجلسة الأولى إن كان الإلحاحُ أو كثرةُ التبوّل هدفاً وبعد فحص البول المتبقّي (لا إن كان مرتفعاً — NICE CG148 2012): القطبان خلف الكعب الداخليّ، مستلقياً أو جالساً والركبةُ ممدودة، ١٠ هرتز و٢٠٠ ميكروثانية، والشدّةُ حتى ينثني الإصبعُ الكبير بلا ألم، ٣٠ دقيقة، ثلاثاً في الأسبوع ستّةَ أسابيع في المركز أو بجهازٍ منزليّ رخيص (Al Dandan 2022)، أو ٢٠ دقيقة يومياً ثلاثة أشهر (de Seze 2011).",
        "Transcutaneous tibial nerve stimulation for bladder urgency — ticked from session 1 when urgency or frequency is a goal, after the residual urine is checked (not if raised — NICE CG148 2012): electrodes behind the inner ankle, lying or sitting with the knee straight, 10 Hz and 200 µs, raised until the big toe flexes without pain, 30 minutes, three times a week for six weeks at the centre or with a cheap home unit (Al Dandan 2022), or 20 minutes daily for three months (de Seze 2011)."],
      note: tail(["مساعدٌ بشرطه ولقرار سليم — تحفيزُ العصب الظنبوبيّ ساوى تمارينَ قاع الحوض وفاقها في عدد مرّات التبوّل اليوميّ (Polat Dunya 2021)، وتحسّن معه ٨٢٫٦–٨٣٫٣٪ (de Seze 2011)، ونزل الإلحاحُ من ٦ مرّات إلى ٢ في اليوم (Al Dandan 2022).",
        "Adjunct under its condition, for Saleem's decision — tibial stimulation equalled pelvic-floor training and beat it on daily frequency (Polat Dunya 2021), 82.6–83.3% improved with it (de Seze 2011), and urgency fell from 6 to 2 a day (Al Dandan 2022)."], NOTE184_TAIL) }),
    v(s184.seed, { variantKey: "fes-foot-drop", variant: ["هبوطُ القدم — منبّهُ العصب الشظويّ", "Drop foot — peroneal stimulator"],
      params: { currentType: "Peroneal nerve stimulator (foot drop)", frequencyHz: PROG, pulseWidthUs: PROG, onOff: `${PROG} (during walking)`, durationMin: PROG },
      parameters: ["منبّهُ العصب الشظويّ لهبوط القدم — تجربةٌ في المرحلة الأولى إن حدّ المشيَ، بإعدادات برنامج المنبّه نفسِه (لم تُذكر).",
        "A peroneal stimulator for foot drop — a phase-1 trial when it limits walking, on the stimulator's own programme (settings not reported)."],
      note: tail(["مساعدٌ بشرطه ولقرار سليم — منبّهُ هبوط القدم ساوى الدعامةَ في ١٢ شهراً (Renfrew 2019) بأثرٍ ما دام يعمل وحده (Miller 2017) وسقطاتٍ أقلّ (Esnouf 2010) والإرشادُ البريطانيّ يجيزه (NICE HTG178 2009).",
        "Adjunct under its condition, for Saleem's decision — the foot-drop stimulator equalled the orthosis at 12 months (Renfrew 2019) with an effect only while on (Miller 2017), fewer falls (Esnouf 2010) and British support (NICE HTG178 2009)."], NOTE184_TAIL) }),
    v(s184.seed, { variantKey: "tens-spasm-pain", variant: ["التقلّصاتُ أو الألم — تحفيزٌ عبر الجلد (TENS)", "Spasms or pain — TENS"],
      params: { currentType: "TENS (spasms or pain)", frequencyHz: "100", pulseWidthUs: "125", onOff: PROG, durationMin: "8 hours a day" },
      parameters: ["للتقلّصات أو الألم: ١٠٠ هرتز و١٢٥ ميكروثانية ثماني ساعات في اليوم (Miller 2007).",
        "Spasms or pain: 100 Hz and 125 µs for eight hours a day (Miller 2007)."],
      note: tail(["مساعدٌ بشرطه ولقرار سليم — التحفيزُ العصبيّ لم ينقص درجةَ التشنّج (Amatya 2013) ودليلُه للألم ضعيفٌ جداً (Amatya 2018 · Warke 2006).",
        "Adjunct under its condition, for Saleem's decision — nerve stimulation did not lower spasticity scores (Amatya 2013) and its evidence for pain is very low (Amatya 2018 · Warke 2006)."], NOTE184_TAIL) }),
  ] },
];

/** **الأسطرُ الحدّية — لا تُفصل؛ بندٌ لسليم** (أو للمالك) في «اضغطه يا سليم». */
export const PENDING: { protocol: string; key: string; ar: string; en: string }[] = [
  { protocol: "lbp-acute-adult", key: "devices-modes-pending",
    ar: "سطرُ التحفيز الكهربائي «TENS / IFC» بإعدادٍ واحد: أيُفصل إلى سطرين (TENS · التيّارُ المتداخل)؟ — جوابُ سليم ٣ «أ» فصل الأسطرَ الواضحة وحدها.",
    en: "The electrical-stimulation line \"TENS / IFC\" has one setting: split it into two lines (TENS · interferential)? — Saleem's answer 3 \"A\" split only the clear lines." },
  { protocol: "stroke-chronic-adult", key: "devices-modes-pending",
    ar: "فُصل التحفيزُ الكهربائي إلى ثلاثة (القدمُ المتدلّية · العضلةُ الضعيفة · التشنّج). «للكتف المؤلم تحفيزٌ عضليّ بعد مراجعة الطبيب» لم يُجعل سطراً رابعاً — أيُضاف؟ والمغناطيسُ «إن كان محفّزاً طرفياً 10؛ إن كان نبضياً: الجهاز» — يُكتب بإعدادٍ واحد لجهاز المركز؟",
    en: "Electrical stimulation was split into three (foot drop · weak muscle · spasticity). \"For a painful shoulder, NMES after medical review\" was not made a fourth line — add it? And magnetic \"if peripheral magnetic stimulator: 10; if PEMF: device\" — rewrite with one setting for the centre's unit?" },
  { protocol: "acl-reconstruction-adult", key: "devices-modes-pending",
    ar: "التحفيزُ الروسيّ (2500 هرتز) ومعه بديلٌ «إن لم يستطع الجهاز: ≥50 هرتز ثنائيّ الطور 250–300 ميكروثانية» — بديلٌ لقدرة الجهاز لا استعمالٌ ثانٍ: أيُحذف البديلُ ويُكتفى ببرنامج الجهاز؟",
    en: "Russian stimulation (2500 Hz) with a fallback \"if the unit cannot: ≥50 Hz biphasic 250–300 µs\" — a device-capability fallback, not a second use: drop the fallback and keep the device programme?" },
  { protocol: "brachial-plexus-birth-pediatric", key: "devices-modes-pending",
    ar: "التحفيزُ العضليّ في البيت (35 هرتز / 300 ميكروثانية) وبديلُ المركز (50 هرتز / 1000 ميكروثانية متناوب): أيُفصل إلى سطرين (البيت · المركز)؟",
    en: "Home NMES (35 Hz / 300 µs) and the centre alternative (50 Hz / 1000 µs reciprocal): split into two lines (home · centre)?" },
  { protocol: "rotator-cuff-repair-adult", key: "devices-modes-pending",
    ar: "التحفيزُ عبر الجلد (80 هرتز، 45 دقيقة) ومعه «خيارٌ لسليم: تحفيزٌ عضليّ منزليّ للدالّية 2–40 هرتز 360 ميكروثانية»: أيُضاف سطراً ثانياً للدالّية؟",
    en: "TENS (80 Hz, 45 min) with \"an option for Saleem: home NMES deltoid 2–40 Hz 360 µs\": add it as a second line for the deltoid?" },
];

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫٬٪";
const EN_DIGITS = "01234567890123456789.,%";
/** بمعنى الأرقام (§4.hg): المحرّرُ يعيد النصَّ بأرقامٍ لاتينية فلا يُعدّ ذلك تعديلاً. */
const norm = (e: string) => `translate(${e}, ${lit(AR_DIGITS)}, ${lit(EN_DIGITS)})`;
const same = (col: string, val: string) => `${norm(col)} IS NOT DISTINCT FROM ${norm(val)}`;
const txt = (s: string | undefined) => (s === undefined ? "NULL::text" : lit(s));

/** **السطرُ كما زرعه ترحيلُه** — كلُّ ما يكتبه `protocolContentSql` للسطر. */
export function seedEqualSql(alias: string, s: DeviceSeed): string {
  return [
    `${alias}.evidence = ${lit(s.evidence)}`,
    same(`${alias}.parameters`, txt(s.parameters?.[0])), same(`${alias}.parameters_en`, txt(s.parameters?.[1])),
    same(`${alias}.note`, txt(s.note?.[0])), same(`${alias}.note_en`, txt(s.note?.[1])),
    `${alias}.minutes IS NOT DISTINCT FROM ${num(s.minutes)}::int`,
    same(`${alias}.params::text`, `${lit(JSON.stringify(s.params ?? {}))}::jsonb::text`),
    `${alias}.centre_use IS NOT DISTINCT FROM ${txt(s.centreUse)}`,
    `${alias}.every_days IS NOT DISTINCT FROM ${num(s.everyDays)}::int`,
    `${alias}.times IS NOT DISTINCT FROM ${num(s.times)}::int`,
  ].join("\n     AND ");
}

/** مَن يفصل ولماذا — ترحيلُ ٢٣٣ افتراضاً، وترحيلُ ٢٣٥ يعيد استعمالَه للأسطر الحدّية (جوابُ سليم Q4). */
export interface SplitBy { auditUser: string; label: string; why: string }
const BY_233: SplitBy = { auditUser: AUDIT_USER, label: "٢٣٣", why: "جوابُ سليم ٣" };

/** **فصلُ سطرٍ ما دام كما زرعه ترحيلُه** (`seedEqualSql`) — وما عدّله المشرفُ بندٌ لسليم بدل الفصل. مُصدَّرٌ لترحيل ٢٣٥. */
export function splitSql(sp: Split, by: SplitBy = BY_233): string {
  const n = sp.lines.length;
  const rows = sp.lines.map((l, i) => `(${[
    lit(l.variantKey), lit(l.variant[0]), lit(l.variant[1]), lit(l.evidence), txt(l.parameters?.[0]), txt(l.parameters?.[1]),
    `${num(l.minutes)}::int`, txt(l.note?.[0]), txt(l.note?.[1]), `${lit(JSON.stringify(l.params ?? {}))}::jsonb`, txt(l.centreUse),
    `${num(l.everyDays)}::int`, `${num(l.times)}::int`, String(i),
  ].join(", ")})`).join(",\n    ");
  return `-- ${sp.protocol}: ${sp.seed.code} ⟵ ${n} استعمالات
WITH target AS MATERIALIZED (
  SELECT pd.id, pd.protocol_id AS pid, pd.device_id AS did, pd.display_order AS k, to_jsonb(pd) AS line
    FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
   WHERE p.code = ${lit(sp.protocol)} AND d.code = ${lit(sp.seed.code)} AND pd.variant_key = ''
     AND ${seedEqualSql("pd", sp.seed)}
     AND NOT EXISTS (SELECT 1 FROM physio_protocol_devices o WHERE o.protocol_id = pd.protocol_id AND o.device_id = pd.device_id AND o.variant_key <> '')
), del AS (
  DELETE FROM physio_protocol_devices pd USING target t WHERE pd.id = t.id RETURNING pd.id
), shift AS (
  UPDATE physio_protocol_devices pd SET display_order = pd.display_order + ${n - 1}
    FROM target t WHERE pd.protocol_id = t.pid AND pd.id <> t.id AND pd.display_order > t.k RETURNING pd.id
), ins AS (
  INSERT INTO physio_protocol_devices (protocol_id, device_id, variant_key, variant_ar, variant_en, evidence, parameters, parameters_en,
    minutes, note, note_en, params, centre_use, every_days, times, display_order)
  SELECT t.pid, t.did, v.variant_key, v.variant_ar, v.variant_en, v.evidence, v.parameters, v.parameters_en,
         v.minutes, v.note, v.note_en, v.params, v.centre_use, v.every_days, v.times, t.k + v.i
    FROM target t CROSS JOIN (VALUES
    ${rows}
  ) AS v(variant_key, variant_ar, variant_en, evidence, parameters, parameters_en, minutes, note, note_en, params, centre_use, every_days, times, i)
  RETURNING *
), bump AS (
  UPDATE physio_protocols SET updated_at = now() WHERE id IN (SELECT pid FROM target) RETURNING id
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', t.pid, 'update', ${lit(by.auditUser)}, t.line::text,
       (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.display_order) FROM ins i)::text,
       ${lit(`سطرُ الجهاز فُصل إلى ${n} استعمالات بإعداداتها (${by.why}): ${sp.lines.map((l) => l.variantKey).join(" · ")}`)}
  FROM target t;

-- وما عدّله المشرف: بندٌ لسليم بدل الفصل.
INSERT INTO physio_protocol_checklist (protocol_id, item_key, topic, text_ar, text_en, position)
SELECT pd.protocol_id, 'devices-modes-${sp.seed.code}', 'devices',
       ${lit(`سطرُ «${sp.seed.code}» يجمع ${n} استعمالات (${sp.lines.map((l) => l.variant[0]).join(" · ")}) وقد عُدّل بيد المشرف فلم يفصله ترحيلُ ${by.label} — يُفصل من المحرّر: سطرٌ لكلّ استعمال بإعداداته.`)},
       ${lit(`The "${sp.seed.code}" line combines ${n} uses (${sp.lines.map((l) => l.variant[1]).join(" · ")}) and was edited by the supervisor, so migration ${by.label === "٢٣٣" ? "233" : "235"} did not split it — split it in the editor: one line per use with its settings.`)},
       1000
  FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
 WHERE p.code = ${lit(sp.protocol)} AND d.code = ${lit(sp.seed.code)} AND pd.variant_key = ''
   AND NOT EXISTS (SELECT 1 FROM physio_protocol_devices o WHERE o.protocol_id = pd.protocol_id AND o.device_id = pd.device_id AND o.variant_key <> '')
ON CONFLICT (protocol_id, item_key) DO NOTHING;`;
}

function pendingSql(): string {
  const rows = PENDING.map((p) => `(${[lit(p.protocol), lit(p.key), lit(p.ar), lit(p.en)].join(", ")})`).join(",\n    ");
  return `INSERT INTO physio_protocol_checklist (protocol_id, item_key, topic, text_ar, text_en, position)
SELECT p.id, v.item_key, 'devices', v.text_ar, v.text_en, 1000
  FROM physio_protocols p JOIN (VALUES
    ${rows}
  ) AS v(code, item_key, text_ar, text_en) ON v.code = p.code
ON CONFLICT (protocol_id, item_key) DO NOTHING;`;
}

export const SCHEMA_SQL = `
-- (١) المخطّط: مفتاحُ الاستعمال ووصفُه على السطور الثلاثة، والقيودُ الفريدة به.
${["physio_protocol_devices", "physio_plan_devices", "physio_plan_session_items"].map((t) => `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS variant_key text NOT NULL DEFAULT '';
ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS variant_ar text;
ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS variant_en text;`).join("\n")}
${([["physio_protocol_devices", "protocol_id"], ["physio_plan_devices", "plan_id"], ["physio_plan_session_items", "session_id"]] as const).map(([t, owner]) => `ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_${owner}_device_id_key;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${t}_${owner}_device_id_variant_key_key') THEN
    ALTER TABLE ${t} ADD CONSTRAINT ${t}_${owner}_device_id_variant_key_key UNIQUE (${owner}, device_id, variant_key);
  END IF;
END $$;`).join("\n")}
`;

export const DATA_SQL = `${SPLITS.map((sp) => splitSql(sp)).join("\n\n")}

-- (٣) الأسطرُ الحدّية: بنودٌ لسليم، لا فصل.
${pendingSql()}
`;

export const sql = `${SCHEMA_SQL}\n${DATA_SQL}`;
