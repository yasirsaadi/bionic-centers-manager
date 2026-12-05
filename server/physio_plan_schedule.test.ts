// §4.ia — **الجدولُ الفعليّ** (`shared/physio_plan_schedule.ts`) صرفاً بلا قاعدة: التجربتان ٢٨ و٢٩ بأرقامهما، والتناوبُ، والدوريُّ وما بعد الزيارات،
// ويومُ الموجات، والجرعةُ الفردية داخل المرجعية (`individualSchedule`)، والنصُّ الواحد للتكرار.
import { adjunctMetadataIssues, deviceCountAr, deviceFrequencyAr, planSchedule } from "@shared/physio_plan_schedule";
import { defaultOffTurn, offTurnAtFinish, sessionAdjuncts } from "@shared/physio_plans";
import { readFileSync } from "fs";
import { addableDeviceLines, planLineName } from "@shared/physio_device_variant";
import { individualSchedule } from "@shared/physio_agent_gates";
import { buildExecSheet, DEVICE_INTERNAL_PROGRAM_AR, intensityOf, minutesCountAr, sessionsCountAr, shortPlan, splitDose, therapistBrief } from "@shared/physio_plan_view";

let failures = 0;
function same(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${name}${ok ? "" : `\n      expected: ${JSON.stringify(want)}\n      got:      ${JSON.stringify(got)}`}`);
}
const d = (deviceCode: string, use: "core" | "adjunct", minutes: number | null, extra: Record<string, unknown> = {}) =>
  ({ deviceCode, nameAr: deviceCode, use, minutes, everyDays: null, times: null, ...extra });
const plainText = (t: string) => t.replace(/[\u2066\u2069]/g, "");
const blocking = (s: ReturnType<typeof planSchedule>) => s.issues.filter((i) => i.kind === "blocking").map((i) => i.code).sort();

// «٢٨»: ظهرٌ مزمن ١٨ × ٥ × ٥٠ — التمرينُ ٣٥ والتيكارُ والمغناطيسُ مساعدان.
const s28 = planSchedule({ totalSessions: 18, sessionsPerWeek: 5, sessionMinutes: 50, devices: [d("exercise", "core", 35), d("tecar", "adjunct", 15), d("megnatik", "adjunct", 15)] });
same("ص.١ «٢٨»: المساعدان يتناوبان — زيارتان من ٥٠ دقيقة، التيكارُ في الفردية والمغناطيسُ في الزوجية، بلا مانع",
  [s28.templates.map((t) => [t.items.map((i) => i.deviceCode).join("+"), t.minutes, t.sessions.length]), s28.rotation.map((r) => r.sessions.slice(0, 3)), blocking(s28)],
  [[["exercise+tecar", 50, 9], ["exercise+megnatik", 50, 9]], [[1, 3, 5], [2, 4, 6]], []]);
same("ص.٢ والنصُّ «بالتناوب مع …» لا «كلّ جلسة»، والأساسيُّ «كلّ جلسة»",
  [deviceFrequencyAr("tecar", s28).startsWith("بالتناوب مع megnatik"), deviceFrequencyAr("exercise", s28)], [true, "كلّ جلسة"]);
const s28core = planSchedule({ totalSessions: 18, sessionsPerWeek: 5, sessionMinutes: 50, devices: [d("exercise", "core", 35), d("tecar", "core", 15), d("megnatik", "core", 15)] });
same("ص.٣ والاثنان في كلّ زيارة ⟵ ٦٥ > ٥٠ مانع", [blocking(s28core), s28core.maxMinutes], [["session_minutes_exceeded"], 65]);

// «٢٩»: ركبة ١٨ × ٦ × ٥٠ — التمرينُ ٣٠، والموجاتُ كلَّ ٥ أيّام × ١٠، والتيكارُ والمغناطيسُ مساعدان.
const k = (sw: Record<string, unknown>, ex = 30) => planSchedule({ totalSessions: 18, sessionsPerWeek: 6, sessionMinutes: 50, devices: [d("exercise", "core", ex),
  d("shockwaves", "core", 10, { everyDays: 5, times: 10, protocolEveryDays: 5, protocolTimes: 10, ...sw }), d("tecar", "adjunct", 15), d("megnatik", "adjunct", 15)] });
const s29 = k({});
const swT = s29.templates.filter((t) => t.items.some((i) => i.deviceCode === "shockwaves"));
same("ص.٤ «٢٩»: الموجاتُ في الجلسات ١ و٦ و١٠ و١٤ (٤ مرّات) ويبقى ٦ لا تتّسع، ويومَها لا تيكار، ودورُ المغناطيس يومَها ٥٥ > ٥٠",
  [s29.periodic[0].inBlock, s29.periodic[0].afterBlock, swT.every((t) => !t.items.some((i) => i.deviceCode === "tecar")), swT.map((t) => t.minutes).sort(), blocking(s29)],
  [[1, 6, 10, 14], 6, true, [40, 55], ["periodic_exceeds_block", "session_minutes_exceeded"]]);
same("ص.٥ المصحَّحُ بعددٍ فرديّ يتّسع (٤) والتمرين ٢٥ ⟵ بلا مانع، والنصُّ «(البروتوكول × 10)»",
  [blocking(k({ times: 4 }, 25)), deviceFrequencyAr("shockwaves", k({ times: 4 }, 25)).includes("(البروتوكول × 10)")], [[], true]);
same("ص.٦ و«يُكمَل بعد الزيارات» صراحةً ⟵ بلا مانع والبرنامجُ ٤٦ يوماً بعد ٢٠، والنصُّ «ثمّ 6 زيارات له وحده بعد الخطّة»",
  [blocking(k({ afterBlock: true }, 25)), k({ afterBlock: true }, 25).programDays, k({ afterBlock: true }, 25).blockDays, deviceFrequencyAr("shockwaves", k({ afterBlock: true }, 25)).endsWith("ثمّ 6 زيارات له وحده بعد الخطّة")],
  [[], 46, 20, true]);
same("ص.٧ التباعدُ أقصرُ من البروتوكول والمرّاتُ أكثرُ منه ⟵ مانعان",
  [blocking(k({ everyDays: 3, times: 4 }, 25)), blocking(k({ times: 12, afterBlock: true }, 25))], [["periodic_interval_below_protocol"], ["periodic_times_above_protocol"]]);
same("ص.٨ `individualSchedule`: التباعدُ من البروتوكول دائماً، والمرّاتُ الفردية ≤ البروتوكول تُقبل وما فوقها يعود إليه، وغيرُ الدوريّ لا يصير دوريّاً",
  [individualSchedule({ everyDays: 3, times: 4 }, { everyDays: 5, times: 10 }), individualSchedule({ everyDays: 5, times: 12 }, { everyDays: 5, times: 10 }).times,
    individualSchedule({ everyDays: 7, times: 3 }, { everyDays: null, times: null })].map((x: any) => (typeof x === "object" && x ? [x.everyDays, x.times, x.entry?.code ?? null] : x)),
  [[5, 4, "schedule_from_protocol"], 10, [null, null, "schedule_from_protocol"]]);
same("ص.٨ب العددُ مرّةً واحدة: التكرارُ بلا «ويبقى» حين يُطلب ذلك، وعمودُ العدد يقولها",
  [deviceFrequencyAr("shockwaves", s29, { after: false }).includes("ويبقى"), deviceCountAr("shockwaves", s29), deviceCountAr("shockwaves", k({ afterBlock: true }, 25)), deviceCountAr("tecar", s29)],
  //  التيكارُ دورُه ٩ زيارات، ودورُه في الزيارة ١ يومُ الموجات فلا يُعطى ⟵ ما طُبِّق فعلاً ٨ (تقريرُ وكيل المتصفّح، الحالة ٥).
  [false, "4 في الخطّة — ويبقى 6 لا تتّسع لها", "10 مرّات (4 في الخطّة + 6 بعدها)", "8 زيارات"]);
same("ص.٩ دقائقُ مجهولة ⟵ تنبيهٌ لا مانع", planSchedule({ totalSessions: 6, sessionsPerWeek: 3, sessionMinutes: 50, devices: [d("exercise", "core", null)] }).issues.map((i) => [i.code, i.kind]),
  [["device_minutes_unknown", "warning"]]);

//  مراجعةُ Codex على #863: الإكمالُ بعد الزيارات للموجات الصادمة وحدها، والمساعدُ بسببٍ خاصٍّ وشرطِ إعادة نظر.
const needle = planSchedule({ totalSessions: 12, sessionsPerWeek: 6, sessionMinutes: 50, devices: [d("exercise", "core", 30),
  d("needle", "adjunct", 10, { everyDays: 7, times: 6, protocolEveryDays: 7, protocolTimes: 6, afterBlock: true })] });
same("ص.١٠ **«يُكمَل بعد الزيارات» لغير الموجات لا يرفع المانع** (الإبرُ كلَّ ٧ × ٦ في ١٢ زيارة) ولا يُقترح في النصّ، والبرنامجُ لا يطول به",
  [blocking(needle), needle.periodic[0].afterBlockAllowed, /للموجات الصادمة وحدها/.test(needle.issues[0]?.reasonAr ?? ""), needle.programDays], [["periodic_exceeds_block"], false, true, needle.blockDays]);
same("ص.١١ `adjunctMetadataIssues`: بلا سببٍ خاصّ وبلا شرط ⟵ مانعان، والأساسيُّ والتمرينُ خارجها",
  [adjunctMetadataIssues([{ deviceCode: "tecar", use: "adjunct", reasonAr: "للألم", reassessAr: null }, { deviceCode: "electro", use: "core", reasonAr: null },
    { deviceCode: "megnatik", use: "adjunct", reasonAr: "تشنّجٌ عضليّ موضعيّ عند الفحص", reassessAr: "بعد 6 جلسات" }]).map((i) => i.code)],
  [["adjunct_reason_missing", "adjunct_reassess_missing"]]);

// ══ ش. الورقةُ المختصرة — تحقّقُ المالك على النسخة المنشورة (٢٠٢٦-١٢-٠٢) ══
const dev = (deviceCode: string, protocolParams: Record<string, string>, btl: unknown = null) => ({ deviceCode, nameAr: deviceCode, use: "adjunct", minutes: 15,
  everyDays: null, times: null, protocolParams, btl } as any);
const items = (r: ReturnType<typeof intensityOf>) => r.items.map((x) => `${x.labelAr}: ${x.value}${x.unit ? ` ${x.unit}` : ""}`);
same("ش.١ **التيكار بأسماء قيمه ووحداتها**: «النمط: CAP → RES» و«القدرة: 20–40 %» — والدقائقُ (10–15) خارجَ الشدّة، والاتّجاهُ معزول",
  [items(intensityOf(dev("tecar", { mode: "CAP → RES", powerPct: "20–40", durationMin: "10–15" }))), intensityOf(dev("tecar", { mode: "CAP → RES", powerPct: "20–40" })).text?.includes("\u2066CAP → RES\u2069"),
    intensityOf(dev("tecar", { mode: "CAP → RES", powerPct: "20–40", durationMin: "10–15" })).needs],
  [["النمط: CAP → RES", "القدرة: 20–40 %"], true, []]);
same("ش.٢ **المغناطيس**: «التردّد: 10–50 Hz» و«الشدّة المغناطيسية: 2–10 mT» بلا الدقائق (15–20)",
  items(intensityOf(dev("megnatik", { durationMin: "15–20", frequencyHz: "10–50", intensityMt: "2–10" }))), ["التردّد: 10–50 Hz", "الشدّة المغناطيسية: 2–10 mT"]);
const swBtl = { modelId: "rswt-elite", program: null, fallback: [{ key: "shocks", value: 2500, unit: "shocks" }], flags: [] };
const swNone = intensityOf(dev("shockwaves", {}, swBtl));
//  §4.ir — **تغييرٌ مقصود بقرار سليم ٢** (لا تخفيفُ اختبار): كان ما لم يُكتب «تحتاج ضبطاً قبل التنفيذ» بالأحمر؛ وصار الجهازُ يعمل ببرنامجه الداخليّ
//  ويختار إعداداتِه — فما كُتب يُطبع، والباقي «من البرنامج الداخليّ للجهاز»، ولا رقمَ يُفترض.
same("ش.٣ **الموجات بـ«عدد النبضات» وحده ⟵ الباقي من البرنامج الداخليّ للجهاز** (لا «تحتاج ضبطاً») — لا رقمَ يُفترض",
  [swNone.items.map((x) => x.labelAr), swNone.needs, swNone.missing, swNone.internalProgram, /والباقي من البرنامج الداخليّ للجهاز$/.test(swNone.text ?? ""), /تحتاج ضبطاً/.test(swNone.text ?? "")],
  [["عدد النبضات"], [], false, true, true, false]);
const swKnee = intensityOf(dev("shockwaves", { mode: "شعاعي أو مركّز", energyMj: "0.35", impulses: "2500", sessions: "الشعاعي 10 · المركّز 6", frequencyHz: "أعلى تردّد يسمح به الجهاز عند الشدّة المختارة", pressureBar: "أعلى ما يتحمّله المريض (الشعاعي)" }, swBtl));
same("ش.٤ **وبإعدادات المشرف المعتمدة**: طريقةُ ضبط الشدّة منصوصةٌ فتُعرض («أعلى ما يتحمّله المريض» بلا وحدةٍ مفترضة، و0.35 mJ/mm²)، وعددُ الجلسات خارجها، وقيمةُ الموديل تحلّ محلَّ نظيرتها لا تتكرّر",
  [items(swKnee), swKnee.needs, swKnee.items.find((x) => x.labelAr === "عدد النبضات")?.ltr, swKnee.items.find((x) => x.labelAr === "كثافة الطاقة")?.ltr], [["النمط: شعاعي أو مركّز", "الضغط: أعلى ما يتحمّله المريض (الشعاعي)", "كثافة الطاقة: 0.35 mJ/mm²", "عدد النبضات: 2500 نبضة", "التردّد: أعلى تردّد يسمح به الجهاز عند الشدّة المختارة"], [], false, true]);
const pelvic = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null }, { sets: 2, reps: 10, holdSeconds: 3, restSeconds: null, perSide: false, doseNote: "مرّتان يومياً." });
const quad = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null }, { sets: 2, reps: 10, holdSeconds: 5, restSeconds: 5, perSide: true, doseNote: "مرّتان أو ثلاثٌ يومياً." });
same("ش.٥ **«إمالة الحوض» و«شدّ الفخذ»: جرعةُ الزيارة بلا «يومياً»**، والتكرارُ اليوميّ منفصلٌ للبيت",
  [pelvic.units, pelvic.frequency, quad.units, quad.frequency],
  ["2 مجموعات × 10 تكرار · ثبات 3 ثانية", ["مرّتان يومياً"], "2 مجموعات × 10 تكرار لكلّ جانب · ثبات 5 ثانية · راحة 5 ثانية", ["مرّتان أو ثلاثٌ يومياً"]]);
const sts = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null }, { sets: 3, reps: 10, holdSeconds: null, restSeconds: 60, doseNote: "يوماً بعد يوم في البيت، وفي كلّ جلسة." });
const dl = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: "يوماً بعد يوم في المركز — لا يومين متتاليين؛ وفي البيت مرّتين أو ثلاثاً في الأسبوع." }, null);
const bike = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null }, { sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: "١٠ دقائق إحماءً في كلّ جلسة، ويزيد حتى ٢٠–٣٠ دقيقة." });
same("ش.٦ **الجملةُ بمكانها**: «في كلّ جلسة» للمركز و«في البيت» للبيت، و«يوماً بعد يوم في المركز» تبقى للمركز، والعشريُّ لا يقطع",
  [sts.center, sts.home, dl.center, dl.home, dl.frequency, bike.center, bike.units, splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: "ثقل 2.5 كغم" }, null).units],
  [["في كلّ جلسة"], ["يوماً بعد يوم في البيت"], ["يوماً بعد يوم في المركز"], ["في البيت مرّتين أو ثلاثاً في الأسبوع"], ["لا يومين متتاليين"], ["١٠ دقائق إحماءً في كلّ جلسة"], "يزيد حتى ٢٠–٣٠ دقيقة", "ثقل 2.5 كغم"]);

//  مراجعةُ Codex على #866: (١) جملةُ المكانين (ترحيلُ ١٧٤ — باركنسون) تُقسم بمكانها ولا تُسقط جرعةَ الزيارة؛ و«في المركز والبيت» جرعةٌ للاثنين؛
//  و«وضعية» لا تفقد واوَها. (٢) الوحدةُ للرقم الصرف وحده — نصُّ ترحيل ١٥٥ الشارح لا يُطبع «٪».
const pd = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: "١٥–٢٠ دقيقة في الجلسة ويومياً في البيت" }, null);
const both = splitDose({ sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: "وضعية الجلوس في المركز والبيت" }, null);
same("ش.٧ **المكانان في جملةٍ واحدة**: «١٥–٢٠ دقيقة في الجلسة» للمركز و«يومياً في البيت» للبيت، و«في المركز والبيت» للاثنين بواوِ «وضعية»",
  [pd.center, pd.home, both.center, both.home], [["١٥–٢٠ دقيقة في الجلسة"], ["يومياً في البيت"], ["وضعية الجلوس في المركز والبيت"], ["وضعية الجلوس في المركز والبيت"]]);
same("ش.٨ **الوحدةُ للرقم الصرف وحده**: «Low (trial: 640 kHz pulsed, 30 V)» بلا «%»، و«20–40» و«≤ 30» بها",
  [items(intensityOf(dev("tecar", { powerPct: "Low (trial: 640 kHz pulsed, 30 V)" }))), items(intensityOf(dev("tecar", { powerPct: "20–40" }))), items(intensityOf(dev("tecar", { powerPct: "≤ 30" })))],
  [["القدرة: Low (trial: 640 kHz pulsed, 30 V)"], ["القدرة: 20–40 %"], ["القدرة: ≤ 30 %"]]);

//  **التجربة ٣١ حرفياً** (ظهرٌ ٢٠ زيارة × ٣ × ٤٥، والمراحل ١–٦ · ٧–١٤ · ١٥–٢٠): سببُ التيكار «في المرحلة الأولى» والجدولُ «كلّ جلسة … ٢٠ زيارة».
const R31 = "يُعطى التيكار قبل التمرين لتسهيل الحركة في المرحلة الأولى";
const PH31 = [{ position: 1, sessionFrom: 1, sessionTo: 6 }, { position: 2, sessionFrom: 7, sessionTo: 14 }, { position: 3, sessionFrom: 15, sessionTo: 20 }];
const p31 = (tecar: Record<string, unknown>, texts: Record<string, string | null> = {}) => planSchedule({ totalSessions: 20, sessionsPerWeek: 3, sessionMinutes: 45,
  devices: [d("exercise", "core", 30), d("tecar", "core", 15, { nameAr: "تيكار", reasonAr: R31, ...tecar })], phases: PH31, texts });
const s31 = p31({});
same("ن.١ **«٣١»: النصُّ يقصر التيكار على المرحلة الأولى والجدولُ يطبّقه في الزيارات العشرين ⟵ مانعٌ بنصّه** (لا يُفترض ٦ بدل ٢٠)، والورقةُ كما هي «كلّ جلسة · 20 زيارة»",
  [blocking(s31), /الزيارات 1–6، والجدولُ يطبّقه في الزيارات 1–20/.test(plainText(s31.issues[0]?.reasonAr ?? "")), deviceFrequencyAr("tecar", s31), deviceCountAr("tecar", s31)],
  [["device_range_conflict"], true, "كلّ جلسة", "20 زيارة"]);
const s31ok = p31({ visitsFrom: 1, visitsTo: 6 });
same("ن.٢ **والنطاقُ الصريح الموافق يُقبل**: الزيارات 1–6 بلا مانع، و«كلّ جلسة في الزيارات 1–6 · 6 زيارات»، وزيارتان: ٤٥ دقيقة ×٦ و٣٠ ×١٤",
  [blocking(s31ok), plainText(deviceFrequencyAr("tecar", s31ok)), deviceCountAr("tecar", s31ok), s31ok.templates.map((t) => [t.minutes, t.sessions.length])],
  [[], "كلّ جلسة في الزيارات 1–6", "6 زيارات", [[45, 6], [30, 14]]]);
same("ن.٣ **وتعليلُ الخطّة يُقابَل أيضاً**: «تيكار في كلّ جلسة» والنطاقُ 1–6 ⟵ تعارض؛ ونطاقٌ 1–8 لنصّ «المرحلة الأولى» ⟵ تعارض",
  [blocking(p31({ visitsFrom: 1, visitsTo: 6 }, { rationaleAr: "عشرون زيارة، مع التيكار في كل جلسة لتخفيف الألم." })), blocking(p31({ visitsFrom: 1, visitsTo: 8 }))],
  [["device_range_conflict"], ["device_range_conflict"]]);
same("ن.٤ **ما لا يُحسم يُطلب تصحيحُه**: «بعد المرحلة الأولى» ⟵ غيرُ محسوم، ومرحلةٌ بلا نطاق جلسات كذلك، ونطاقٌ خارج الخطّة ⟵ غيرُ صالح",
  [blocking(p31({ reasonAr: "يُعطى بعد المرحلة الأولى لزيادة الحمل", visitsFrom: 7 })),
    blocking(planSchedule({ totalSessions: 20, sessionsPerWeek: 3, sessionMinutes: 45, devices: [d("tecar", "core", 15, { reasonAr: R31 })], phases: [{ position: 1, sessionFrom: null, sessionTo: null }] })),
    blocking(p31({ reasonAr: "لتخفيف الألم", visitsFrom: 0, visitsTo: 25 }))],
  [["device_range_unresolved"], ["device_range_unresolved"], ["device_range_invalid"]]);
same("ن.٥ **بلا ذكرٍ لمرحلةٍ ولا زيارات، وبلا نطاق ⟵ لا شيء**؛ و«كلّ جلسة» مع الخطّة كلِّها متّسق؛ وبلا مراحل لا يُفحص النصّ (الورقةُ القديمة كما كانت)",
  [blocking(p31({ reasonAr: "لتخفيف الألم قبل التمرين" })), blocking(p31({ reasonAr: "في كل جلسة قبل التمرين" })),
    blocking(planSchedule({ totalSessions: 20, sessionsPerWeek: 3, sessionMinutes: 45, devices: [d("tecar", "core", 15, { reasonAr: R31 })] }))],
  [[], [], []]);
//  **التنفيذ = الورقة**: لكلّ زيارة، ما لا يُترك «ليس دورَه» في التنفيذ (`sessionAdjuncts`) هو أجهزةُ قالب الورقة نفسُها — بمساعدَين أحدُهما بنطاق.
const exLines = [{ deviceId: 1, centreUse: "core", displayOrder: 0 }, { deviceId: 2, centreUse: "core", displayOrder: 1, visitsFrom: 1, visitsTo: 6 },
  { deviceId: 3, centreUse: "adjunct", displayOrder: 2, visitsFrom: 4, visitsTo: 12 }, { deviceId: 4, centreUse: "adjunct", displayOrder: 3 }];
const codeOf: Record<number, string> = { 1: "exercise", 2: "tecar", 3: "megnatik", 4: "electro" };
const schE = planSchedule({ totalSessions: 20, sessionsPerWeek: 3, sessionMinutes: 120, devices: [d("exercise", "core", 30), d("tecar", "core", 15, { visitsFrom: 1, visitsTo: 6 }),
  d("megnatik", "adjunct", 15, { visitsFrom: 4, visitsTo: 12 }), d("electro", "adjunct", 15)] });
const mism: number[] = [];
for (let s = 1; s <= 20; s++) {
  const off = new Set(sessionAdjuncts(exLines, s - 1).offTurnDeviceIds);
  const exec = exLines.filter((l) => !off.has(l.deviceId)).map((l) => codeOf[l.deviceId]).sort().join("+");
  const sheet = schE.templates.find((t) => t.sessions.includes(s))!.items.map((i) => i.deviceCode).sort().join("+");
  if (exec !== sheet) mism.push(s);
}
const out7 = sessionAdjuncts(exLines, 6).outOfRange;
same("ن.٦ **التنفيذُ والورقةُ من القاعدة نفسِها** زيارةً زيارة (٢٠ من ٢٠)، والتيكارُ في الزيارة ٧ خارج نطاقه بملاحظةٍ تقوله",
  [mism, out7.map((o) => o.deviceId), plainText(out7.find((o) => o.deviceId === 2)?.note ?? "")], [[], [2], "خارج نطاق استعماله في الخطّة (الزيارات 1–6)"]);

//  مراجعةُ Codex على #869: (١) الدوريُّ الذي حان خارجَ نطاقه لا يُعلَّم «نُفّذ» افتراضاً؛ (٢) عبورُ حدّ النطاق بجلسةٍ سجّلها زميل يعيد العلامات.
const off = (o: Partial<Parameters<typeof defaultOffTurn>[0]>) => defaultOffTurn({ outOfRange: false, scheduled: false, due: false, afterBlock: false, adjunct: false, isTurn: false, ...o });
same("ن.٧ **خارجَ النطاق «ليس دورَه» ولو حان الدوريّ**، وداخلَه الدوريُّ بموعده والمساعدُ بدوره والأساسيُّ «نُفّذ» كما كان",
  [off({ outOfRange: true, scheduled: true, due: true }), off({ scheduled: true, due: true }), off({ scheduled: true, due: false }), off({ adjunct: true, isTurn: true }),
    off({ adjunct: true }), off({}), off({ afterBlock: true }), off({ outOfRange: true })],
  [true, false, true, false, true, false, true, true]);
const execSrc = readFileSync(new URL("../client/src/components/physio/ExecuteSession.tsx", import.meta.url), "utf8");
same("ن.٨ **وشاشةُ التنفيذ تعيد العلاماتِ حين يعبر عددُ الجلسات حدَّ نطاق جهاز** (النطاقُ في مفاتيح الحساب) وتأخذ القاعدةَ من المصدر المشترك",
  [/outOfRangeFor\(q\.data\)\.keys\(\)/.test(execSrc), /defaultOffTurn\(\{ outOfRange: out\.has/.test(execSrc)], [true, true]);

//  مراجعةُ Codex على #870: **الدوريُّ الذي حان خارجَ نطاقه لا يطلب سبباً عند الإنهاء** (كان يقفل «إنهاء الجلسة») — والباقي بترتيبه القديم.
const fin = (o: Partial<Parameters<typeof offTurnAtFinish>[0]>) => offTurnAtFinish({ heatOff: false, outOfRange: false, afterBlock: false, scheduled: false, due: false, adjunct: false, isTurn: false, ...o });
same("ن.٩ **عند الإنهاء: خارجَ النطاق «ليس دورَه» ولو حان الدوريّ** فلا سببَ يُطلب، والحراريُّ يومَ الموجات وما بعد الزيارات كما كانا، والدوريُّ بموعده والمساعدُ بدوره والأساسيُّ يطلب سبباً",
  [fin({ outOfRange: true, scheduled: true, due: true }), fin({ scheduled: true, due: true }), fin({ scheduled: true, due: false }), fin({ heatOff: true, scheduled: true, due: true }),
    fin({ afterBlock: true, scheduled: true, due: true }), fin({ adjunct: true }), fin({ adjunct: true, isTurn: true }), fin({}), fin({ outOfRange: true })],
  [true, false, true, true, true, true, false, false, true]);
same("ن.١٠ **وشاشةُ التنفيذ تتحقّق بالقاعدة نفسِها** (`offTurnAtFinish` بنطاق الجهاز) — لا نسخةَ محلّية تُغفل النطاق",
  //  §4.is — النطاقُ بمفتاح السطر (`key` — استعمالُ الجهاز)، والحجبُ يومَ الموجات بالجهاز.
  [/offTurnAtFinish\(\{ heatOff: heatOff\.has\(d\.deviceId\), outOfRange: outOfRange\.has\(key\)/.test(execSrc), /if \(isScheduled\(d\)\) return !stateOf\(d\)\.due;/.test(execSrc)], [true, false]);

//  تقريرُ وكيل المتصفّح (الحالة ٥، الكتفُ المتجمّد): القائمةُ المختصرة تقول الحراريَّ «كلّ جلسة» والقالبُ يحجبه يومَ الموجات — **ما طُبِّق فعلاً
//  مصدرُ القوائم والأعداد**، والزياراتُ المحجوبة تُقال.
const hw = planSchedule({ totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, devices: [d("exercise", "core", 30), d("tecar", "core", 15),
  d("shockwaves", "core", 10, { everyDays: 7, times: 4, protocolEveryDays: 7, protocolTimes: 4 }), d("hot_pack", "adjunct", 10), d("megnatik", "adjunct", 10)] });
const swAt = hw.periodic.find((x) => x.deviceCode === "shockwaves")!.inBlock;
const appliedHw = (c: string) => hw.applied.find((x) => x.deviceCode === c)!.sessions;
const tplHas = (c: string) => hw.templates.flatMap((t) => (t.items.some((i) => i.deviceCode === c) ? t.sessions : [])).sort((a, b) => a - b);
same("ي.١ الموجاتُ في 1، 4، 7، 10 — والتيكارُ الأساسيّ يُطبَّق في الثماني الباقية وحدها، ومحجوبٌ في أيّامها",
  [swAt, appliedHw("tecar"), hw.offOnShockwave.find((x) => x.deviceCode === "tecar")?.sessions], [[1, 4, 7, 10], [2, 3, 5, 6, 8, 9, 11, 12], [1, 4, 7, 10]]);
same("ي.٢ **القائمةُ والقالبُ من مصدرٍ واحد**: زياراتُ كلّ جهازٍ في القوالب هي ما طُبِّق، والتناوبُ بما طُبِّق (الكمادةُ دورُها يومَ الموجات لا يُحسب)",
  [["exercise", "tecar", "hot_pack", "megnatik", "shockwaves"].every((c) => JSON.stringify(tplHas(c)) === JSON.stringify(appliedHw(c))),
    hw.rotation.find((r) => r.deviceCode === "hot_pack")!.sessions, hw.offOnShockwave.find((x) => x.deviceCode === "hot_pack")?.sessions,
    hw.offOnShockwave.some((x) => x.deviceCode === "megnatik")],
  [true, [3, 5, 9, 11], [1, 7], false]);
same("ي.٣ النصُّ المختصر «كلّ جلسة عدا أيام الموجات (الجلسات …)» والعددُ ٨ لا ١٢، والمساعدُ «ودورُه يومَ الموجات لا يُعطى»، والمغناطيسُ بلا ذكرٍ للموجات",
  [deviceFrequencyAr("tecar", hw), deviceCountAr("tecar", hw), deviceCountAr("exercise", hw), deviceFrequencyAr("hot_pack", hw).includes("ودورُه يومَ الموجات لا يُعطى (الجلسات 1، 7)"),
    deviceCountAr("hot_pack", hw), deviceFrequencyAr("megnatik", hw).includes("الموجات")],
  ["كلّ جلسة عدا أيام الموجات (الجلسات 1، 4، 7، 10)", "8 زيارات", "12 زيارة", true, "4 زيارات", false]);
{
  //  الورقةُ وملخّصُ المعالج يقرآن النصَّ نفسَه.
  const snap: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, phases: [], texts: {},
    devices: [d("tecar", "core", 15), d("shockwaves", "core", 10, { everyDays: 7, times: 4, protocolEveryDays: 7, protocolTimes: 4 })]
      .map((x) => ({ ...x, parameters: null, protocolParams: {}, btl: null })) };
  const exec = buildExecSheet({ snapshot: snap, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null });
  const brief = therapistBrief({ forbidden: [], constraints: [], stopRules: [], phases: [], home: { text: null } } as any, exec);
  const tr = exec.devices.find((x) => x.deviceCode === "tecar")!;
  same("ي.٤ ورقةُ التنفيذ: التكرارُ والعددُ بما طُبِّق، و«كيف» في ملخّص المعالج يقولها",
    [tr.frequency, tr.count, brief.devices.find((x) => x.nameAr === "tecar")!.how.includes("كلّ جلسة عدا أيام الموجات (الجلسات 1، 4، 7، 10)")],
    ["كلّ جلسة عدا أيام الموجات (الجلسات 1، 4، 7، 10)", "8 زيارات", true]);
}

{
  //  §4.ir (قرارُ سليم ٢) — **جهازٌ بلا أيّ إعدادٍ مكتوب يعمل ببرنامجه الداخليّ**: النصُّ «البرنامج الداخليّ للجهاز» في الورقة وملخّص المعالج، لا «تحتاج ضبطاً»؛
  //  والجهازُ بإعداداتٍ كاملة لا يُذكر فيه البرنامجُ الداخليّ؛ والكمّادةُ بلا قيمٍ رقمية أصلاً لا شيء.
  const bare = intensityOf(dev("shockwaves", {}, { modelId: "rswt-elite", program: null, fallback: [], flags: [] }));
  const full = intensityOf(dev("shockwaves", { mode: "radial", pressureBar: "2.5", frequencyHz: "8", impulses: "2000" }, { modelId: "rswt-elite", program: null, fallback: [], flags: [] }));
  const hot = intensityOf(dev("hot_pack", {}));
  const snap: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, phases: [], texts: {},
    devices: [{ ...dev("shockwaves", {}, { modelId: "rswt-elite", program: null, fallback: [], flags: [] }), nameAr: "موجات", use: "core", everyDays: 7, times: 3, parameters: null }] };
  const exec = buildExecSheet({ snapshot: snap, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null });
  const brief = therapistBrief({ forbidden: [], constraints: [], stopRules: [], phases: [], home: { text: null } } as any, exec);
  same("ش.٩ **بلا أيّ إعداد ⟵ «البرنامج الداخليّ للجهاز»** في الورقة وملخّص المعالج، وبإعداداتٍ كاملة لا، والكمّادةُ بلا قيمٍ لا شيء",
    [bare.text, bare.internalProgram, exec.devices[0].intensity, exec.devices[0].internalProgram, exec.devices[0].intensityNeeds, brief.devices[0].setting,
      full.internalProgram, /البرنامج الداخليّ/.test(full.text ?? ""), hot.text, hot.internalProgram],
    [DEVICE_INTERNAL_PROGRAM_AR, true, DEVICE_INTERNAL_PROGRAM_AR, true, [], DEVICE_INTERNAL_PROGRAM_AR, false, false, null, false]);
}

{
  //  §4.is — **محرّرُ خطّة Bionic AI بالسطر**: استعمالا التحفيز في البروتوكول كلٌّ سطرٌ يُضاف وحده (بمفتاحه)، والمستبعَدُ السطرُ الذي في المسوّدة
  //  لا الجهازُ كلُّه، و«لا يُستخدم» لا يُعرض، والجهازُ غيرُ المفصول سطرُه الوحيد؛ والاسمُ بالسطر لا اسمُ أوّل سطرٍ بالرمز.
  const branch = [{ code: "electro", nameAr: "التحفيز الكهربائي" }, { code: "tecar", nameAr: "التيكار" }];
  const proto = [{ code: "electro", nameAr: "التحفيز الكهربائي", variantKey: "fes", variantAr: "للقدم" }, { code: "electro", nameAr: "التحفيز الكهربائي", variantKey: "tens", variantAr: "للألم" },
    { code: "electro", nameAr: "التحفيز الكهربائي", variantKey: "off", variantAr: "معطّل", centreUse: "not_used" }, { code: "tecar", nameAr: "التيكار", variantKey: "" }];
  const add = addableDeviceLines(branch, proto, [{ deviceCode: "electro", variantKey: "fes" }]);
  const base = [{ deviceCode: "electro", variantKey: "fes", nameAr: "التحفيز الكهربائي — للقدم" }, { deviceCode: "electro", nameAr: "التحفيز الكهربائي" }];
  same("ش.١٠ **المحرّرُ يضيف استعمالاً ثانياً بمفتاحه ويسمّي كلَّ سطرٍ باستعماله**",
    [add.map((x) => [x.key, x.nameAr]), planLineName({ deviceCode: "electro", variantKey: "tens" }, base, proto, "التحفيز الكهربائي"),
      planLineName({ deviceCode: "electro", variantKey: "fes" }, base, proto, "x"), planLineName({ deviceCode: "electro" }, base, proto, "x")],
    [[["electro#tens", "التحفيز الكهربائي — للألم"], ["tecar", "التيكار"]], "التحفيز الكهربائي — للألم", "التحفيز الكهربائي — للقدم", "التحفيز الكهربائي"]);
  const edSrc = readFileSync(new URL("../client/src/components/physio/OpusPlanEditor.tsx", import.meta.url), "utf8");
  same("ش.١١ **وشاشةُ المحرّر تأخذ القاعدةَ من المصدر المشترك** (الإضافةُ والاسمُ) وتفتح صفَّ الجهاز ومعرّفاتِه بمفتاح السطر، والإضافةُ تحمل `variantKey`",
    [/addableDeviceLines\(/.test(edSrc), /planLineName\(/.test(edSrc), /key=\{lk\}/.test(edSrc), /opus-edit-device-\$\{lk\}/.test(edSrc), /variantKey: dv\.variantKey/.test(edSrc),
      /key=\{d\.deviceCode\}/.test(edSrc)], [true, true, true, true, true, false]);
}
{
  //  §4.is — **صفوفُ الأجهزة بالسطر** في الورقة والخطّة كاملة: استعمالا التحفيز هدفان مختلفان (`device:electro#a` · `device:electro#b`)، والسطرُ الوحيد برمزه؛
  //  ومفاتيحُ React ومعرّفاتُ الاختبار في صفحات Bionic AI بمفتاح السطر لا برمز الجهاز.
  const two: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, phases: [], texts: {},
    devices: [{ ...dev("electro", {}), variantKey: "a", nameAr: "تحفيز أ" }, { ...dev("electro", {}), variantKey: "b", nameAr: "تحفيز ب" }, { ...dev("tecar", {}), nameAr: "تيكار" }] };
  const exec = buildExecSheet({ snapshot: two, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null });
  const src = (f: string) => readFileSync(new URL(`../client/src/${f}`, import.meta.url), "utf8");
  const files = ["pages/PhysioPlanViewPrint.tsx", "pages/PhysioPlanSheetPrint.tsx", "components/physio/OpusProposalView.tsx", "components/physio/OpusVersions.tsx", "components/physio/OpusSchedulePanel.tsx"];
  same("ش.١٢ **أهدافُ صفوف الأجهزة بالسطر، ولا مفتاحَ ولا معرّفَ برمز الجهاز وحده في صفحات Bionic AI الخمس**",
    [exec.devices.map((d) => d.target), files.filter((f) => /key=\{d\.deviceCode\}|key: `dev-\$\{d\.deviceCode\}`|-\$\{d\.deviceCode\}`\}/.test(src(f)))],
    [["device:electro#a", "device:electro#b", "device:tecar"], []]);
}

{
  //  §4.iw الجزء ٢ — **الخطّةُ المختصرة** (قرارُ المالك ٢٠٢٦-١٢-٠٥): جهازاً جهازاً «الاسم — N جلسات — M دقائق كلّ جلسة» والعددُ من الجدول الفعليّ
  //  (`applied` بعد حجب يوم الموجات، ونطاقُ الزيارات، والتناوب، والدوريُّ وما بعد الزيارات المسموح)، ثمّ التمارين بصورتها وجرعتها وسطرٍ شارح.
  const snap: any = { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60, phases: [], texts: {},
    devices: [d("tecar", "core", 15, { nameAr: "التيكار" }), d("laser", "core", 10, { nameAr: "الليزر", visitsFrom: 1, visitsTo: 7 }),
      d("hot_pack", "adjunct", 10, { nameAr: "الكمّادة", reasonAr: "سببٌ خاصّ بهذا المريض", reassessAr: "بعد ست جلسات" }),
      d("megnatik", "adjunct", 20, { nameAr: "المغناطيس", reasonAr: "سببٌ خاصّ بهذا المريض", reassessAr: "بعد ست جلسات" }),
      d("shockwaves", "core", 10, { nameAr: "الموجات الصادمة", everyDays: 7, times: 5, protocolEveryDays: 7, protocolTimes: 5, afterBlock: true })]
      .map((x) => ({ ...x, parameters: null, protocolParams: {}, btl: null })) };
  const exec = buildExecSheet({ snapshot: snap, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null });
  exec.exercises.push(
    { target: "exercise:1:7", targets: ["exercise:1:7", "exercise:2:7"], group: "center", phase: 1, phases: [1, 2], nameAr: "جسر الورك", image: { key: "k", url: "/x.png", credit: null },
      imageMissing: false, dose: "3 مجموعات × 10 تكرار", when: "المراحل 1، 2 · الجلسات 1–12 · في كلّ زيارة", adapted: false, steps: [], stopIf: null, needs: [] },
    { target: "exercise:2:9", targets: ["exercise:2:9"], group: "center", phase: 2, phases: [2], nameAr: "القرفصاء", image: null,
      imageMissing: true, dose: "2 مجموعات × 8 تكرار", when: "المرحلة 2 · الجلسات 7–12 · في كلّ زيارة", adapted: false, steps: [], stopIf: null, needs: [] },
    { target: "exercise:2:7", targets: ["exercise:2:7"], group: "home", phase: null, phases: [], nameAr: "جسر الورك", image: null,
      imageMissing: true, dose: "10 تكرار", when: "في البيت — مرّتين يومياً", adapted: false, steps: [], stopIf: null, needs: [] });
  const view: any = { dose: { totalSessions: 12, sessionsPerWeek: 3, sessionMinutes: 60 }, forbidden: ["الليزر فوق الغدة الدرقية"], constraints: [], cautions: [],
    stopRules: ["توقّف إذا زاد الألم فوق 5 من 10"],
    phases: [{ position: 1, items: [{ kind: "exercise", target: "exercise:1:7", steps: ["استلقِ على ظهرك واثنِ الركبتين ثمّ ارفع الحوض ببطء", "ثانية"] }] }] };
  const sp = shortPlan(view, exec, ["تأكّد من السكر قبل الجلسة الأولى", "تأكّد من السكر قبل الجلسة الأولى"]);
  const sch = exec.schedule;
  const appliedN = (k: string) => sch.applied.find((x) => x.deviceCode === k)!.sessions.length;
  same("خ.١ **سطرُ كلّ جهاز من الجدول الفعليّ**: التيكارُ يُحجب يومَ الموجات، والليزرُ بنطاقه 1–7، والمساعدان بالتناوب، والموجاتُ ٥ (٤ في الخطّة + ١ بعدها)",
    [sp.devices.map((x) => [x.nameAr, x.sessions, x.minutes]), sp.devices.find((x) => x.nameAr === "التيكار")!.sessions === appliedN("tecar"),
      sp.devices.find((x) => x.nameAr === "الكمّادة")!.sessions === appliedN("hot_pack")],
    [[["التيكار", appliedN("tecar"), 15], ["الليزر", 7, 10], ["الكمّادة", appliedN("hot_pack"), 10], ["المغناطيس", appliedN("megnatik"), 20], ["الموجات الصادمة", 5, 10]], true, true]);
  same("خ.٢ **النصُّ كما طلبه المالك**: «الليزر — 7 جلسات — 10 دقائق كلّ جلسة»، ومتى حين لا يُعطى كلَّ جلسة، والأرقامُ إنكليزية",
    [sp.devices.find((x) => x.nameAr === "الليزر")!.line, sp.devices.find((x) => x.nameAr === "الليزر")!.when?.replace(/[⁦⁩]/g, ""),
      sp.devices.find((x) => x.nameAr === "الموجات الصادمة")!.when, sp.devices.find((x) => x.nameAr === "الكمّادة")!.when,
      sp.devices.some((x) => /[٠-٩]/.test(x.line))],
    ["الليزر — 7 جلسات — 10 دقائق كلّ جلسة", "الجلسات 1–7", "مرّة كلّ 7 أيّام (منها 1 بعد آخر جلسة)", "بالتناوب مع المغناطيس — أحدهما في الجلسة", false]);
  same("خ.٣ **التمارين**: الصورةُ والجرعة، والنطاقُ حين لا يكون الخطّةَ كلَّها، والسطرُ الشارح أوّلُ خطوة البطاقة، والبيتُ بتكراره",
    [sp.exercises.map((x) => [x.place, x.nameAr, x.image?.url ?? null, x.dose, x.when, x.line])],
    [[["center", "جسر الورك", "/x.png", "3 مجموعات × 10 تكرار", null, "استلقِ على ظهرك واثنِ الركبتين ثمّ ارفع الحوض ببطء"],
      ["center", "القرفصاء", null, "2 مجموعات × 8 تكرار", "الجلسات \u20667–12\u2069", null],
      ["home", "جسر الورك", null, "10 تكرار", "مرّتين يومياً", null]]]);
  same("خ.٤ **التنبيهاتُ قصيرة بلا تكرار**: تنبيهاتُ الخطّة ثمّ الممنوعُ ثمّ «أوقف إذا»، والرأسُ بعدد الجلسات",
    [sp.alerts, sp.header], [["تأكّد من السكر قبل الجلسة الأولى", "ممنوع: الليزر فوق الغدة الدرقية", "أوقف إذا: زاد الألم فوق 5 من 10"], "12 جلسة · 3 في الأسبوع · 60 دقيقة للجلسة"]);
  same("خ.٥ **تمييزُ العدد**", [sessionsCountAr(1), sessionsCountAr(2), sessionsCountAr(7), sessionsCountAr(12), minutesCountAr(10), minutesCountAr(15), minutesCountAr(2)],
    ["جلسة واحدة", "جلستان", "7 جلسات", "12 جلسة", "10 دقائق", "15 دقيقة", "دقيقتان"]);
  const noTotal = buildExecSheet({ snapshot: { ...snap, totalSessions: null }, cards: new Map(), diagnosisLine: null, findings: [], imageUrl: () => null });
  same("خ.٦ **بلا عددٍ للخطّة لا عددَ يُخترع**", shortPlan({ ...view, dose: { totalSessions: null } }, noTotal, []).devices.map((x) => [x.sessions, x.line]),
    [[null, "التيكار — 15 دقيقة كلّ جلسة"], [null, "الليزر — 10 دقائق كلّ جلسة"], [null, "الكمّادة — 10 دقائق كلّ جلسة"], [null, "المغناطيس — 20 دقيقة كلّ جلسة"], [null, "الموجات الصادمة — 10 دقائق كلّ جلسة"]]);
  const src = (f: string) => readFileSync(new URL(`../client/src/${f}`, import.meta.url), "utf8");
  same("خ.٧ **المختصرةُ افتراضاً والتفصيلُ خلف «التفاصيل»** في الاقتراح والخطّة المعتمدة واللوح والطباعة",
    [/PlanShortSheet/.test(src("components/physio/OpusProposalView.tsx")), /\{details && finalLog/.test(src("components/physio/OpusProposalView.tsx")),
      /PlanShortSheet/.test(src("pages/PhysioPlan.tsx")), /detailsHidden \? "hidden"/.test(src("pages/PhysioPlan.tsx")),
      /if \(!full && sp\)/.test(src("pages/PhysioPlanViewPrint.tsx")), /params\.get\("full"\) === "1"/.test(src("pages/PhysioPlanViewPrint.tsx"))],
    [true, true, true, true, true, true]);
}

console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
process.exit(failures ? 1 : 0);
