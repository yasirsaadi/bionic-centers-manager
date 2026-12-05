// Migration 235: **الأسطرُ الحدّية تُفصل أيضاً** (جوابُ سليم Q4) و**إعداداتُ الأجهزة لا تُطلب قبل الاعتماد** (جوابُ سليم Q5) — ٢٠٢٦-١٢-٠٥ (§4.is التكملة · §4.dn التكملة).
//
// (١) **Q4 «نعم، افصلها أيضاً»**: الأسطرُ الخمسة التي تركها ترحيلُ ٢٣٣ بنداً لسليم (`PENDING` — `devices-modes-pending`) تُفصل بقواعده نفسِها:
//     ما دام السطرُ كما زرعه ترحيلُه (`seedEqualSql`) يُفصل في مكانه بسطر تدقيقٍ بالقديم كاملاً، وما عدّله المشرفُ بندٌ يقول «افصله من المحرّر»،
//     **ولا رقمَ يُخترع** — كلُّ قيمةٍ من نصّ السطر المزروع، وما لم يُتحقَّق منه «Device programme».
//       ١٢٤ ألمُ الظهر الحادّ: «TENS / IFC» ⟵ TENS · التيّارُ المتداخل.
//       ١٥٧ الجلطةُ المزمنة: الاستعمالُ الرابع «للكتف المؤلم تحفيزٌ عضليّ بعد مراجعة الطبيب» **يُضاف إلى أسطر ٢٣٣ الثلاثة ما دامت كما كتبها**؛
//           والمغناطيسُ «إن كان محفّزاً طرفياً … وإن كان نابضاً …» ⟵ سطران — والنابضُ «لا يُستخدم»: جهازُ المركز BTL-6000 Super Inductive System
//           محفّزٌ طرفيّ عالي الشدّة (`shared/btl_devices.ts` · `sis-elite`)، ولسليم أن يغيّره.
//       ١٥٩ الرباطُ الصليبيّ: الروسيُّ وبديلُه ⟵ سطران — والبديلُ «لا يُستخدم»: جهازُ المركز BTL-4825S يُخرج التيّارَ الحامل ٢٠٠٠–١٠٠٠٠ هرتز
//           (`btl-4825s-electro` · `carrier_hz`)، فيبقى مكتوباً لجهازٍ لا يُخرجه.
//       ١٧٦ الضفيرةُ الولادية: البيت · المركز.   ١٧٨ ما بعد الكفّة: TENS للألم · التحفيزُ المنزليّ للدالّية.
//     والبندُ `devices-modes-pending` يُعلَّم «تمّ» بسطر تدقيق **حيث فُصلت أسطرُ بروتوكوله كلُّها وحدها** — وإلّا يبقى مفتوحاً.
// (٢) **Q5 «نعم، ارفع شرطَ الإعدادات — الأجهزةُ ببرامجها الداخلية»**: بنودُ «اضغطه يا سليم» التي موضوعُها ملءُ إعدادات الموجات الصادمة قبل
//     الاعتماد (`settings` — أربعة) تُعلَّم «تمّ» بملاحظة Q5 وسطر تدقيق، ما لم يعلّمها سليم؛ وسؤالُ العمر في الشلل الدماغيّ يبقى بنداً مستقلّاً.
//     (الشيفرةُ نفسُها لا تطلب الإعدادات بعد اليوم — `shared/physio_device_settings.ts`؛ ولا يُعتمد بروتوكولٌ تلقائياً: سليم يعتمد.)
// يُعاد بلا أثر: لا سطرَ مطابقاً للبذرة بقي، والبنودُ المعلَّمة لا تُعلَّم ثانيةً، والإدراجُ `ON CONFLICT DO NOTHING`.
import { lit, num, type Bi, type DeviceSeed } from "./physio_content";
import { NOTE157_TAIL, SPLITS as SPLITS_233, seedEqualSql, splitSql, tail, type Split, type SplitBy, type VariantLine } from "./233_physio_device_modes_split";
import { PROTOCOL as P124 } from "./124_physio_lbp_acute_detail";
import { PROTOCOL as P157 } from "./157_physio_stroke_chronic_detail";
import { PROTOCOL as P159 } from "./159_physio_acl_reconstruction_detail";
import { PROTOCOL as P176 } from "./176_physio_brachial_plexus_birth_detail";
import { PROTOCOL as P178 } from "./178_physio_rotator_cuff_repair_detail";

export const name = "235_physio_device_modes_borderline";
export const AUDIT_USER = "ترحيل ٢٣٥";
const BY: SplitBy = { auditUser: AUDIT_USER, label: "٢٣٥", why: "جوابُ سليم Q4" };
/** برنامجُ الجهاز الداخليّ — حيث لا قيمةَ مُتحقَّقاً منها (جوابُ سليم ٢ و Q5). */
const PROG = "Device programme";
export const Q4_NOTE = "جوابُ سليم Q4 (٢٠٢٦-١٢-٠٥): فُصلت الأسطرُ — ترحيل ٢٣٥";
export const Q5_NOTE = "Salim Q5 ٢٠٢٦-١٢-٠٥: الأجهزة ببرامجها الداخلية";

function seedOf(p: { code: string; devices: DeviceSeed[] }, index: number, code: string): { protocol: string; seed: DeviceSeed } {
  const seed = p.devices[index];
  if (!seed || seed.code !== code) throw new Error(`235: ${p.code}[${index}] ليس سطرَ ${code}`);
  return { protocol: p.code, seed };
}
/** يرث من السطر المزروع ما لم يُعطَ (الدليلُ والاستعمالُ والدقائق). */
const v = (seed: DeviceSeed, l: Omit<VariantLine, "code" | "evidence"> & Partial<Pick<VariantLine, "evidence">>): VariantLine => ({
  code: seed.code, evidence: seed.evidence, centreUse: seed.centreUse, minutes: seed.minutes, ...l,
});

const s124 = seedOf(P124, 4, "electro");
const s157m = seedOf(P157, 5, "megnatik");
const s159 = seedOf(P159, 1, "electro");
const s176 = seedOf(P176, 1, "electro");
const s178 = seedOf(P178, 1, "electro");

const NOTE157_MAG_TAIL: Bi = ["ممنوعٌ مع منظّم ضربات القلب والمعدن قرب الملفّ والورم والحمل.",
  "Contraindicated with a pacemaker, metal near the coil, tumour and pregnancy."];

export const SPLITS: Split[] = [
  { ...s124, lines: [
    v(s124.seed, { variantKey: "tens-pain", variant: ["تهدئةُ الألم — التحفيزُ عبر الجلد التقليديّ (TENS)", "Pain relief — conventional TENS"],
      params: { currentType: "Conventional TENS", frequencyHz: "80–100", pulseWidthUs: "50–100", intensity: "Sensory", durationMin: "15–20" },
      parameters: ["التحفيزُ الكهربائيّ عبر الجلد التقليديّ (Conventional TENS) لتهدئة الألم الحادّ: أربعةُ أقطابٍ حول منطقة الألم، بشدّةٍ تعطي وخزاً قوياً مريحاً بلا انقباضٍ عضليّ، قبل التمارين — ويُقال للمريض إنّه يسكّن ولا يعالج. وهو أو التيّارُ المتداخل في الجلسة، لا الاثنان.",
        "Conventional TENS to settle acute pain: four electrodes around the painful area, at a strong but comfortable tingling with no muscle contraction, before exercise — the patient is told it relieves pain but does not treat it. Either this or interferential current in a session, not both."],
      note: s124.seed.note }),
    v(s124.seed, { variantKey: "ifc-pain", variant: ["تهدئةُ الألم — التيّارُ المتداخل (IFC)", "Pain relief — interferential current (IFC)"],
      params: { currentType: "IFC", frequencyHz: "80–100", pulseWidthUs: PROG, intensity: "Sensory", durationMin: "15–20" },
      parameters: ["التيّارُ المتداخل (IFC) لتهدئة الألم الحادّ: أربعةُ أقطابٍ حول منطقة الألم، بشدّةٍ تعطي وخزاً قوياً مريحاً بلا انقباضٍ عضليّ، قبل التمارين — ويُقال للمريض إنّه يسكّن ولا يعالج. وهو أو التحفيزُ عبر الجلد في الجلسة، لا الاثنان؛ والتيّارُ الحامل من برنامج الجهاز.",
        "Interferential current (IFC) to settle acute pain: four electrodes around the painful area, at a strong but comfortable tingling with no muscle contraction, before exercise — the patient is told it relieves pain but does not treat it. Either this or TENS in a session, not both; the carrier comes from the device programme."],
      note: s124.seed.note }),
  ] },
  { ...s157m, lines: [
    v(s157m.seed, { variantKey: "pms-arm", variant: ["محفّزٌ مغناطيسيّ طرفيّ عالي الشدّة — الذراع", "High-intensity peripheral magnetic stimulation — arm"],
      params: { frequencyHz: "10 (trials)", durationMin: "10–20" },
      parameters: ["المحفّزُ المغناطيسيّ الطرفيّ عالي الشدّة (جهازُ المركز من هذا النوع): التجارب ١٠ هرتز ١٠–٢٠ دقيقة بـ٢٠–٥٥٪ من أقصى الجهاز ثلاثةَ أسابيع فأكثر على الذراع (Hui 2026).",
        "High-intensity peripheral magnetic stimulation (the centre's unit is of this type): trials used 10 Hz for 10–20 minutes at 20–55% of the maximum output for three weeks or more on the arm (Hui 2026)."],
      note: tail(["مساعدٌ بالتناوب بقاعدة المركز (سليم) — التحفيزُ الطرفيّ عالي الشدّة حسّن فوغل-ماير للذراع (Hui 2026 · Chen 2023) والتشنّجَ في بعضها لا كلّها — مستوى بحث، ولا إرشادَ يذكره. بندٌ لسليم.",
        "Rotating adjunct by the centre's rule (Saleem) — high-intensity peripheral stimulation improved arm Fugl-Meyer (Hui 2026 · Chen 2023) and spasticity in some trials but not all — research level, and no guideline mentions it. An item for Saleem."], NOTE157_MAG_TAIL) }),
    v(s157m.seed, { variantKey: "pemf", variant: ["مجالٌ نابضٌ منخفض الشدّة (PEMF)", "Low-intensity pulsed field (PEMF)"],
      centreUse: "not_used", minutes: undefined,
      params: { frequencyHz: PROG, durationMin: PROG },
      parameters: ["إن كان الجهازُ مجالاً نابضاً منخفض الشدّة (الأكثرُ في العيادات) فلا دليلَ له في الجلطة المزمنة — ويُكتب برنامجُ الجهاز.",
        "If the unit is a low-intensity pulsed field (the commonest in clinics), there is no chronic-stroke evidence — and the device programme is entered."],
      note: tail(["لا يُستخدم — جهازُ المركز (BTL-6000 Super Inductive System) محفّزٌ طرفيّ عالي الشدّة لا مجالٌ نابض، والمجالُ النابض بلا تجربةٍ في التعافي أو التشنّج بعد الجلطة (بحثٌ صفريّ). ولسليم أن يغيّره.",
        "Not used — the centre's unit (BTL-6000 Super Inductive System) is a high-intensity peripheral stimulator, not a pulsed field, and a pulsed field has no trial in recovery or spasticity after stroke (a documented zero result). Saleem may change this."], NOTE157_MAG_TAIL) }),
  ] },
  { ...s159, lines: [
    v(s159.seed, { variantKey: "russian-carrier", variant: ["الفخذ — التيّارُ الروسيّ بإعدادات ديلاوير", "Quadriceps — Russian current (Delaware settings)"],
      params: { currentType: "NMES quadriceps — 2500 Hz carrier, burst-modulated (Russian)", frequencyHz: "75 bursts/s", pulseWidthUs: "Burst AC", intensity: "Max tolerated, ≥50% MVIC", onOff: "12 s on / 50 s off, 2 s ramp", durationMin: "≈11 (10 contractions), knee at 60°" },
      parameters: ["تحفيزٌ عضليّ (NMES) لعضلة الفخذ الأمامية بإعدادات ديلاوير: تيّارٌ حامل ٢٥٠٠ هرتز بـ٧٥ دفعةً في الثانية، وصعودٌ ثانيتان، و١٢ ثانيةً عمل و٥٠ راحة، بأقوى انقباضٍ يتحمّله (٥٠٪ من أقصى انقباضٍ إراديّ على الأقلّ)، عشرُ انقباضات والركبةُ ثابتةٌ في ٦٠° (٤٥–٦٠° لطُعم وتر الرضفة بما يريحه)، والقطبان فوق أعلى الفخذ الوحشيّ وأسفله الإنسيّ بعيداً عن فتحة المنظار حتى تلتئم (Adams 2012)؛ ويمكن أثناء الجلوس والقيام (Labanca 2018).",
        "Neuromuscular stimulation (NMES) of the quadriceps with the Delaware settings: a 2500 Hz carrier at 75 bursts per second, a two-second ramp, 12 seconds on and 50 off, at the strongest tolerated contraction (at least 50% of maximal voluntary contraction), ten contractions with the knee fixed at 60° (45–60° for a patellar-tendon graft, whichever is comfortable), the electrodes over the upper outer and lower inner thigh, away from the arthroscopy portal until it heals (Adams 2012); it can be applied during sit-to-stand (Labanca 2018)."],
      note: s159.seed.note }),
    v(s159.seed, { variantKey: "biphasic-fallback", variant: ["الفخذ — ثنائيُّ الطور إن لم يُخرج الجهازُ التيّارَ الحامل", "Quadriceps — pulsed biphasic if the unit has no carrier"],
      centreUse: "not_used", minutes: undefined,
      params: { currentType: "NMES quadriceps — pulsed biphasic", frequencyHz: "≥50", pulseWidthUs: "250–300", onOff: "On:off 1:2–3", durationMin: PROG },
      parameters: ["إن لم يُخرج الجهازُ التيّارَ الحامل: ٥٠ هرتز فأكثر ثنائيُّ الطور ٢٥٠–٣٠٠ ميكروثانية وأقطابٌ كبيرة والعملُ إلى الراحة ١ : ٢–٣ (Conley 2021).",
        "If the unit cannot produce the carrier: 50 Hz or more, biphasic, 250–300 µs, large electrodes and an on-to-off ratio of 1:2–3 (Conley 2021)."],
      note: ["لا يُستخدم — جهازُ المركز (BTL-4825S) يُخرج التيّارَ الحامل ٢٠٠٠–١٠٠٠٠ هرتز، فالتيّارُ الروسيّ يكفي؛ ويبقى هذا البديلُ مكتوباً لجهازٍ لا يُخرجه. ولسليم أن يغيّره.",
        "Not used — the centre's unit (BTL-4825S) produces a 2000–10000 Hz carrier, so the Russian current suffices; this fallback stays written for a unit that cannot. Saleem may change this."] }),
  ] },
  { ...s176, lines: [
    v(s176.seed, { variantKey: "nmes-home", variant: ["في البيت — تحفيزٌ عضليّ يضعه الأهل", "Home — NMES applied by the parents"],
      params: { currentType: "NMES (home, biceps)", frequencyHz: "35", pulseWidthUs: "300", intensity: "Visible contraction (level 4 on the trial device)", onOff: "10 s on / 30 s off (2-s ramp)", durationMin: "30" },
      parameters: ["تحفيزٌ عضليّ وحده (لا لتسكين الألم) لضعف ثني المرفق — وبسطِه أو رفعِ الكتف — من الشهر ٢–٣، مع اللعب لا بدله: إعداداتُ التجربة المنزلية (Justice 2023، والإعداداتُ من جدول Celbek 2026): القطبان على العضلة ذات الرأسين، ٣٥ هرتز و٣٠٠ ميكروثانية، ١٠ ثوانٍ تشغيلاً و٣٠ إطفاءً بصعودٍ ثانيتين، حتى انقباضٍ مرئيّ، ٣٠ دقيقة يومياً أثناء اللعب ١٢ أسبوعاً، يضعه الأهلُ بعد تعليمهم في زيارة المركز؛ وللطفل ٣–٥ سنوات أثناء الاستناد ٤٠ دقيقة يومياً (Elnaggar 2016). والجلدُ والإحساسُ يُفحصان قبله وبعده، ولا مع جهازٍ مزروع أو نوباتٍ بلا الطبيب (Stavar 2026).",
        "Muscle stimulation only (not for pain) for weak elbow flexion — and extension or shoulder abduction — from 2–3 months, with play and not instead of it: the home-trial settings (Justice 2023, settings from the table in Celbek 2026): electrodes over the biceps, 35 Hz and 300 µs, 10 seconds on and 30 off with a 2-second ramp, to a visible contraction, 30 minutes daily during play for 12 weeks, applied by the parents after teaching at the centre visit; for a child of 3–5 years, during weight bearing for 40 minutes daily (Elnaggar 2016). Skin and sensation are checked before and after, and not with an implanted device or seizures without the doctor (Stavar 2026)."],
      note: s176.seed.note }),
    v(s176.seed, { variantKey: "nmes-centre", variant: ["في المركز — تحفيزٌ عضليّ بالتناوب (البديل)", "Centre — reciprocal NMES (alternative)"],
      minutes: 15,
      params: { currentType: "NMES (centre, reciprocal elbow flexors and extensors)", frequencyHz: "50", pulseWidthUs: "1000", intensity: "Gentle visible contraction", onOff: PROG, durationMin: "15" },
      parameters: ["البديلُ في المركز (Elnegamy 2024): ٥٠ هرتز و١٠٠٠ ميكروثانية حتى انقباضٍ لطيف مرئيّ بالتناوب على عضلات ثني المرفق وبسطه، ١٥ دقيقة ثلاثاً في الأسبوع ١٢ أسبوعاً — ولا يتّسع له جدولُ الزيارات الموزّعة. والجلدُ والإحساسُ يُفحصان قبله وبعده، ولا مع جهازٍ مزروع أو نوباتٍ بلا الطبيب (Stavar 2026).",
        "The centre alternative (Elnegamy 2024): 50 Hz and 1000 µs to a gentle visible contraction, reciprocal to the elbow flexors and extensors, 15 minutes three times a week for 12 weeks — which does not fit the spread visit schedule. Skin and sensation are checked before and after, and not with an implanted device or seizures without the doctor (Stavar 2026)."],
      note: ["مساعدٌ بشرطه ولقرار سليم — بديلُ المركز من تجربة Elnegamy 2024؛ والدليلُ العامّ للتحفيز في هذه الإصابة في سطر البيت (Celbek 2026 · Rompen 2026)، والرضيعُ لا يشكو الانزعاج (Stavar 2026).",
        "Adjunct under its condition, for Saleem's decision — the centre alternative from the Elnegamy 2024 trial; the general evidence for stimulation in this injury is on the home line (Celbek 2026 · Rompen 2026), and the infant cannot report discomfort (Stavar 2026)."] }),
  ] },
  { ...s178, lines: [
    v(s178.seed, { variantKey: "tens-pain", variant: ["الألم — تحفيزٌ عصبيّ عبر الجلد (TENS)", "Pain — TENS"],
      params: { currentType: "TENS", frequencyHz: "80", intensity: "Sensory, strong but comfortable (6 mA in one trial)", durationMin: "45" },
      parameters: ["تحفيزٌ عصبيّ عبر الجلد (TENS) للألم في الكتلتين الأوليين، مع التمرين والبرودة لا بدلهما: في التجربة أربعُ جلساتٍ × ٤٥ دقيقة في اليوم في الأسبوع الأوّل في البيت (Mahure 2017)، و٨٠ هرتز بشدّة ٦ ملّي أمبير (Likar 2001)؛ والأقطابُ حول الكتف لا فوق فتحات الجراحة غير الملتئمة، وعرضُ النبضة لم يُذكر فمن جهاز المركز. ولا يُستعمل مع منظّم القلب أو فوق جلدٍ فاقد الإحساس أو جرح.",
        "Transcutaneous nerve stimulation (TENS) for pain in blocks 1 and 2, with exercise and cold, not instead of them: in the trial four sessions × 45 minutes a day in the first week at home (Mahure 2017), and 80 Hz at 6 mA (Likar 2001); electrodes around the shoulder, not over unhealed portals, and the pulse width was not reported, so it comes from the centre's device. Not used with a pacemaker, over skin without sensation, or over a wound."],
      note: ["مساعدٌ لقرار سليم — الأكاديميةُ الأمريكية لا تذكره (AAOS 2025)، وإرشادُ الألم يراه محدودَ الدليل (PROSPECT 2019)، ومراجعةٌ تدعمه مساعداً للألم (Matlak 2021)؛ وفي تجربةٍ مزدوجة التعمية انخفض الألمُ في الأسبوع الأوّل ٣٫٦ مقابل ٥٫٨ وقلّت أقراصُ المسكّن الأفيونيّ ٢٥٫٢ مقابل ٣٣٫٨ (Mahure 2017)، وفي أخرى قلّ المورفين ولم يختلف الألم (Likar 2001)؛ والتيّارُ الدقيق نفع قليلاً (Yi 2021)؛ وفي مرض الكفّة بلا جراحة غيرُ مؤكَّد (Page 2016).",
        "Adjunct, for Saleem's decision — the American Academy does not mention it (AAOS 2025), the pain guideline rates the evidence as limited (PROSPECT 2019), and a review supports it as an adjunct for pain (Matlak 2021); in a double-blind trial pain at week 1 was 3.6 against 5.8 and opioid tablets 25.2 against 33.8 (Mahure 2017), and in another morphine use fell without a difference in pain (Likar 2001); microcurrent helped a little (Yi 2021); in cuff disease without surgery it is uncertain (Page 2016)."] }),
    v(s178.seed, { variantKey: "nmes-deltoid-home", variant: ["الدالية — تحفيزٌ عضليّ منزليّ (خيارٌ لسليم)", "Deltoid — home NMES (option for Saleem)"],
      params: { currentType: "NMES (deltoid, rectangular wave, home)", frequencyHz: "2–40 (variable)", pulseWidthUs: "360", intensity: "Tolerated", durationMin: "30" },
      parameters: ["خيارٌ لسليم: تحفيزٌ عضليّ منزليّ للعضلة الدالية من اليوم الأوّل خمساً في الأسبوع × ٣٠ دقيقة ستّةَ أسابيع، بموجةٍ مستطيلة ٣٦٠ ميكروثانية و٢–٤٠ هرتز متغيّرة وشدّةٍ يتحمّلها (Wang 2025a). ولا يُستعمل مع منظّم القلب أو فوق جلدٍ فاقد الإحساس أو جرح.",
        "An option for Saleem: home muscle stimulation of the deltoid from day one, five times a week × 30 minutes for six weeks, with a rectangular wave of 360 µs and a variable 2–40 Hz at a tolerated intensity (Wang 2025a). Not used with a pacemaker, over skin without sensation, or over a wound."],
      note: ["مساعدٌ لقرار سليم — التحفيزُ العضليّ المنزليّ رفع مقياسَ كونستانت ٧٦٫١ مقابل ٧١٫٢ في الأسبوع السادس وثخّن الدالية (Wang 2025a).",
        "Adjunct, for Saleem's decision — home muscle stimulation raised the Constant score to 76.1 against 71.2 at week 6 and thickened the deltoid (Wang 2025a)."] }),
  ] },
];

/** **١٥٧ — الاستعمالُ الرابع للتحفيز الكهربائي** يُلحق بأسطر ٢٣٣ الثلاثة (لا سطرَ مزروعاً بقي يُفصل). */
const SPLIT157 = SPLITS_233.find((sp) => sp.protocol === "stroke-chronic-adult");
if (!SPLIT157) throw new Error("235: لا فصلَ لـ stroke-chronic-adult في ٢٣٣");
export const APPEND157: VariantLine = v(SPLIT157.seed, { variantKey: "nmes-shoulder-pain",
  variant: ["الكتفُ المؤلم — تحفيزٌ عضليّ (NMES) بعد مراجعة الطبيب", "Painful shoulder — NMES after medical review"],
  params: { currentType: "NMES (painful shoulder, after medical review)", frequencyHz: PROG, pulseWidthUs: PROG, intensity: PROG, onOff: PROG, durationMin: PROG },
  parameters: ["للكتف المؤلم تحفيزٌ عضليّ بعد مراجعة الطبيب وحدها. وإعداداتُ النبضة لم يُتحقَّق منها في التجارب — فمن برنامج الجهاز.",
    "For a painful shoulder, NMES after medical review only. The pulse settings were not verified in the trials — so they come from the device programme."],
  note: tail(["مساعدٌ بالتناوب بقاعدة المركز (سليم) — بعد مراجعة الطبيب وحدها؛ وللذراع بعد السنة لم يحسّن الأنشطةَ اليومية (Eraifej 2017) و«لا يُقدَّم روتينياً» عند البريطانيّ إلّا تجربةً (NICE NG236).",
    "Rotating adjunct by the centre's rule (Saleem) — only after medical review; for the arm after a year it did not improve daily activities (Eraifej 2017), and NICE says not routinely, except as a trial (NICE NG236)."], NOTE157_TAIL) });

const txt = (s: string | undefined) => (s === undefined ? "NULL::text" : lit(s));

function append157Sql(): string {
  const sp = SPLIT157!;
  const l = APPEND157;
  const n = sp.lines.length;
  //  أسطرُ ٢٣٣ الثلاثة كما كتبها (مفتاحاً ووصفاً وكلَّ ما يكتبه)، ولا سطرَ آخرَ للجهاز في البروتوكول.
  const exact = sp.lines.map((x) => `EXISTS (SELECT 1 FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id
         AND pd.variant_key = ${lit(x.variantKey)} AND pd.variant_ar IS NOT DISTINCT FROM ${lit(x.variant[0])} AND pd.variant_en IS NOT DISTINCT FROM ${lit(x.variant[1])}
         AND ${seedEqualSql("pd", x)})`).join("\n     AND ");
  return `-- ${sp.protocol}: ${sp.seed.code} ⟵ الاستعمالُ الرابع (${l.variantKey})
WITH target AS MATERIALIZED (
  SELECT p.id AS pid, d.id AS did,
         (SELECT max(pd.display_order) FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id) AS k,
         (SELECT jsonb_agg(to_jsonb(pd) ORDER BY pd.display_order) FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id) AS line
    FROM physio_protocols p CROSS JOIN devices d
   WHERE p.code = ${lit(sp.protocol)} AND d.code = ${lit(sp.seed.code)}
     AND (SELECT count(*) FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id) = ${n}
     AND ${exact}
), shift AS (
  UPDATE physio_protocol_devices pd SET display_order = pd.display_order + 1
    FROM target t WHERE pd.protocol_id = t.pid AND pd.display_order > t.k RETURNING pd.id
), ins AS (
  INSERT INTO physio_protocol_devices (protocol_id, device_id, variant_key, variant_ar, variant_en, evidence, parameters, parameters_en,
    minutes, note, note_en, params, centre_use, every_days, times, display_order)
  SELECT t.pid, t.did, ${lit(l.variantKey)}, ${lit(l.variant[0])}, ${lit(l.variant[1])}, ${lit(l.evidence)}, ${txt(l.parameters?.[0])}, ${txt(l.parameters?.[1])},
         ${num(l.minutes)}::int, ${txt(l.note?.[0])}, ${txt(l.note?.[1])}, ${lit(JSON.stringify(l.params ?? {}))}::jsonb, ${txt(l.centreUse)},
         ${num(l.everyDays)}::int, ${num(l.times)}::int, t.k + 1
    FROM target t
  RETURNING *
), bump AS (
  UPDATE physio_protocols SET updated_at = now() WHERE id IN (SELECT pid FROM target) RETURNING id
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', t.pid, 'update', ${lit(AUDIT_USER)}, t.line::text, (SELECT jsonb_agg(to_jsonb(i)) FROM ins i)::text,
       ${lit(`أُضيف استعمالٌ رابع للتحفيز الكهربائي (${l.variantKey}) إلى أسطر ترحيل ٢٣٣ الثلاثة (جوابُ سليم Q4)`)}
  FROM target t;

-- وما عدّله المشرفُ بعد ٢٣٣: بندٌ لسليم بدل الإضافة.
INSERT INTO physio_protocol_checklist (protocol_id, item_key, topic, text_ar, text_en, position)
SELECT p.id, 'devices-modes-electro-shoulder', 'devices',
       ${lit("سطورُ التحفيز الكهربائي عُدّلت بيد المشرف بعد ترحيل ٢٣٣ فلم يُضِف ترحيلُ ٢٣٥ الاستعمالَ الرابع «للكتف المؤلم تحفيزٌ عضليّ بعد مراجعة الطبيب» — يُضاف من المحرّر إن شئت.")},
       ${lit("The electrical-stimulation lines were edited by the supervisor after migration 233, so migration 235 did not add the fourth use \"for a painful shoulder, NMES after medical review\" — add it in the editor if you wish.")},
       1001
  FROM physio_protocols p JOIN devices d ON d.code = ${lit(sp.seed.code)}
 WHERE p.code = ${lit(sp.protocol)}
   AND EXISTS (SELECT 1 FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id AND pd.variant_key <> '')
   AND NOT EXISTS (SELECT 1 FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id AND pd.device_id = d.id AND pd.variant_key = ${lit(l.variantKey)})
ON CONFLICT (protocol_id, item_key) DO NOTHING;`;
}

/** **البندُ `devices-modes-pending` لكلّ بروتوكول** — يُعلَّم «تمّ» حين فُصلت أسطرُه كلُّها (أوّلُ مفتاحٍ من كلّ فصلٍ موجود). */
export const PENDING_DONE_WHEN: Record<string, { device: string; variantKey: string }[]> = {
  "lbp-acute-adult": [{ device: "electro", variantKey: "tens-pain" }],
  "stroke-chronic-adult": [{ device: "electro", variantKey: APPEND157.variantKey }, { device: "megnatik", variantKey: "pms-arm" }],
  "acl-reconstruction-adult": [{ device: "electro", variantKey: "russian-carrier" }],
  "brachial-plexus-birth-pediatric": [{ device: "electro", variantKey: "nmes-home" }],
  "rotator-cuff-repair-adult": [{ device: "electro", variantKey: "tens-pain" }],
};

/** يعلّم البنودَ «تمّ» بملاحظةٍ وسطرِ تدقيقٍ بصيغة «اضغطه يا سليم» — ما لم تكن معلَّمة. */
function markDoneSql(rows: { code: string; key: string; when: string }[], note: string, notes: string): string {
  return rows.map((r) => `WITH marked AS (
  UPDATE physio_protocol_checklist c SET done_at = now(), done_by = NULL, done_by_name = ${lit(AUDIT_USER)}, note = ${lit(note)}
    FROM physio_protocols p
   WHERE p.id = c.protocol_id AND p.code = ${lit(r.code)} AND c.item_key = ${lit(r.key)} AND c.done_at IS NULL
     AND ${r.when}
  RETURNING c.protocol_id, c.item_key
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', m.protocol_id, 'update', ${lit(AUDIT_USER)},
       jsonb_build_object('checklist', m.item_key, 'done', false, 'note', NULL)::text,
       jsonb_build_object('checklist', m.item_key, 'done', true, 'note', ${lit(note)})::text,
       ${lit(notes)}
  FROM marked m;`).join("\n\n");
}

const pendingRows = Object.entries(PENDING_DONE_WHEN).map(([code, need]) => ({
  code, key: "devices-modes-pending",
  when: need.map((x) => `EXISTS (SELECT 1 FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id
       WHERE pd.protocol_id = p.id AND d.code = ${lit(x.device)} AND pd.variant_key = ${lit(x.variantKey)})`).join("\n     AND "),
}));

/** **Q5 — بنودُ ملء إعدادات الموجات الصادمة قبل الاعتماد** (موضوعُها `settings`). */
export const SETTINGS_ITEMS: { code: string; key: string }[] = [
  { code: "lbp-chronic-adult", key: "reapprove-shockwave" },
  { code: "frozen-shoulder-adult", key: "device-shockwaves" },
  { code: "stroke-chronic-adult", key: "device-shockwaves" },
  { code: "cerebral-palsy-pediatric", key: "device-shockwaves" },
];

/** البنودُ التي يضيفها هذا الترحيلُ على قاعدةٍ لم يعدّلها أحد (لحساب البنود في الاختبار). */
export const ADDED_ITEMS: { protocol: string; key: string }[] = [{ protocol: "cerebral-palsy-pediatric", key: "shockwaves-age" }];

/** سؤالُ العمر في بند الشلل الدماغيّ ليس عن الإعدادات — يبقى بنداً مستقلّاً حين يُعلَّم بندُه «تمّ». */
const CP_AGE_SQL = `INSERT INTO physio_protocol_checklist (protocol_id, item_key, topic, text_ar, text_en, position)
SELECT p.id, 'shockwaves-age', 'devices',
       ${lit("الموجاتُ الصادمة للتشنّج الموضعيّ: من أيّ عمرٍ تُعطى في المركز؟ (بقي من بند الإعدادات بعد أن رُفع شرطُها — جوابُ سليم Q5)")},
       ${lit("Shockwave for focal spasticity: from what age is it given in the centre? (Kept from the settings item after that requirement was lifted — Saleem's answer Q5)")},
       1002
  FROM physio_protocols p JOIN physio_protocol_checklist c ON c.protocol_id = p.id AND c.item_key = 'device-shockwaves'
 WHERE p.code = 'cerebral-palsy-pediatric' AND c.note = ${lit(Q5_NOTE)} AND c.done_by_name = ${lit(AUDIT_USER)}
ON CONFLICT (protocol_id, item_key) DO NOTHING;`;

export const DATA_SQL = `${SPLITS.map((sp) => splitSql(sp, BY)).join("\n\n")}

${append157Sql()}

-- (١) البندُ الحدّيّ «تمّ» حيث فُصلت أسطرُ بروتوكوله كلُّها.
${markDoneSql(pendingRows, Q4_NOTE, "«اضغطه يا سليم»: بندٌ تمّ — فصلُ الأسطر الحدّية (جوابُ سليم Q4، ترحيل ٢٣٥)")}

-- (٢) Q5: بنودُ ملء إعدادات الموجات الصادمة «تمّ» — الأجهزةُ ببرامجها الداخلية.
${markDoneSql(SETTINGS_ITEMS.map((r) => ({ ...r, when: "true" })), Q5_NOTE, "«اضغطه يا سليم»: بندٌ تمّ — إعداداتُ الجهاز لا تُطلب قبل الاعتماد (جوابُ سليم Q5، ترحيل ٢٣٥)")}

${CP_AGE_SQL}
`;

export const sql = DATA_SQL;
