// §4.ia — **الجدولُ الفعليّ** (`shared/physio_plan_schedule.ts`) صرفاً بلا قاعدة: التجربتان ٢٨ و٢٩ بأرقامهما، والتناوبُ، والدوريُّ وما بعد الزيارات،
// ويومُ الموجات، والجرعةُ الفردية داخل المرجعية (`individualSchedule`)، والنصُّ الواحد للتكرار.
import { adjunctMetadataIssues, deviceCountAr, deviceFrequencyAr, planSchedule } from "@shared/physio_plan_schedule";
import { individualSchedule } from "@shared/physio_agent_gates";
import { intensityOf, splitDose } from "@shared/physio_plan_view";

let failures = 0;
function same(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${name}${ok ? "" : `\n      expected: ${JSON.stringify(want)}\n      got:      ${JSON.stringify(got)}`}`);
}
const d = (deviceCode: string, use: "core" | "adjunct", minutes: number | null, extra: Record<string, unknown> = {}) =>
  ({ deviceCode, nameAr: deviceCode, use, minutes, everyDays: null, times: null, ...extra });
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
  [false, "4 في الخطّة — ويبقى 6 لا تتّسع لها", "10 مرّات (4 في الخطّة + 6 بعدها)", "9 زيارات"]);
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
same("ش.٣ **الموجات بـ«عدد النبضات» وحده ⟵ ما يلزم ولم يُكتب «تحتاج ضبطاً قبل التنفيذ»** (الشدّةُ والتردّد) — لا رقمَ يُفترض",
  [swNone.items.map((x) => x.labelAr), swNone.needs.map((n) => n.replace("تحتاج ضبطاً قبل التنفيذ: ", "")), swNone.missing],
  [["عدد النبضات"], ["الشدّة (بالبار للشعاعيّ أو بالمللي جول/مم² للمركّز)", "التردّد"], true]);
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

console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
process.exit(failures ? 1 : 0);
