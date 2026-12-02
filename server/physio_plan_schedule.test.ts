// §4.ia — **الجدولُ الفعليّ** (`shared/physio_plan_schedule.ts`) صرفاً بلا قاعدة: التجربتان ٢٨ و٢٩ بأرقامهما، والتناوبُ، والدوريُّ وما بعد الزيارات،
// ويومُ الموجات، والجرعةُ الفردية داخل المرجعية (`individualSchedule`)، والنصُّ الواحد للتكرار.
import { deviceCountAr, deviceFrequencyAr, planSchedule } from "@shared/physio_plan_schedule";
import { individualSchedule } from "@shared/physio_agent_gates";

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

console.log(`\n${failures === 0 ? "✅ كل البنود ناجحة" : `❌ ${failures} بنداً فاشلاً`}`);
process.exit(failures ? 1 : 0);
