// مواعيدُ البكج تلقائياً — القاعدةُ المشتركة (`shared/appointment_series.ts`): الأيّامُ بأنماطها والجمعةُ تُتخطّى، والفرزُ والباقي ونصُّ الإشعار.
import { seriesDays, seriesPayOrder, seriesNoticeText, weekdayOf, appointmentsPhrase, toScheduleOf, detectSeriesPattern, rescheduleCapacityOf, applySeriesChange } from "@shared/appointment_series";

let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
//  ٢٠٣٠-٠٢-٠٢ سبت.
same("٠. ٢٠٣٠-٠٢-٠٢ سبت و٠٨ جمعة", [weekdayOf("2030-02-02"), weekdayOf("2030-02-08")], [6, 5]);
same("١. يومياً: ستّة أيّام بلا جمعة", seriesDays({ startYmd: "2030-02-02", count: 7, pattern: "daily" }),
  ["2030-02-02", "2030-02-03", "2030-02-04", "2030-02-05", "2030-02-06", "2030-02-07", "2030-02-09"]);
same("٢. يوماً بعد يوم: الأربعاء ⟵ الجمعة تصير السبت ثمّ يكمل منه", seriesDays({ startYmd: "2030-02-02", count: 5, pattern: "alternate" }),
  ["2030-02-02", "2030-02-04", "2030-02-06", "2030-02-09", "2030-02-11"]);
same("٣. ثلاثاً في الأسبوع من السبت: سبت · إثنين · أربعاء", seriesDays({ startYmd: "2030-02-02", count: 6, pattern: "three_weekly" }),
  ["2030-02-02", "2030-02-04", "2030-02-06", "2030-02-09", "2030-02-11", "2030-02-13"]);
same("٤. ثلاثاً في الأسبوع من الأحد: أحد · ثلاثاء · خميس", seriesDays({ startYmd: "2030-02-03", count: 4, pattern: "three_weekly" }),
  ["2030-02-03", "2030-02-05", "2030-02-07", "2030-02-10"]);
same("٥. مثالُ المالك: ١٠ جلسات، أوّلُ ٧ يومياً والباقي يوماً بعد يوم", seriesDays({ startYmd: "2030-02-02", count: 10, pattern: "split", dailyFirst: 7 }),
  ["2030-02-02", "2030-02-03", "2030-02-04", "2030-02-05", "2030-02-06", "2030-02-07", "2030-02-09", "2030-02-11", "2030-02-13", "2030-02-16"]);
same("٦. البدايةُ يومَ جمعة ⟵ السبت", seriesDays({ startYmd: "2030-02-08", count: 2, pattern: "daily" }), ["2030-02-09", "2030-02-10"]);
same("٧. لا جمعةَ في أيّ نمطٍ على ستّين موعداً",
  (["daily", "alternate", "three_weekly", "split"] as const).map((p) => seriesDays({ startYmd: "2030-02-02", count: 60, pattern: p, dailyFirst: 7 }).some((d) => weekdayOf(d) === 5)),
  [false, false, false, false]);
same("٨. ولا أكثرَ من ستّين، ولا شيءَ لتاريخٍ غير صالح", [seriesDays({ startYmd: "2030-02-02", count: 99, pattern: "daily" }).length, seriesDays({ startYmd: "x", count: 3, pattern: "daily" }).length], [60, 0]);
same("٩. المدفوعُ أوّلاً ثمّ المهدى", seriesPayOrder(5, 3, 2), ["paid", "paid", "paid", "gift", "gift"]);
const Q = (paid: number, gift: number, queued: number, closed = false) => toScheduleOf({ caseId: 1, caseBranchId: null, caseClosed: closed, paidRemaining: paid, giftRemaining: gift, queue: Array.from({ length: queued }, (_, k) => ({ id: k, current: null, pay: null, scheduledAt: "2030-01-01T07:00:00.000Z", branchId: 1, patientNote: null })) });
same("١٠. الباقي بلا موعد بعد الطابور (المدفوعُ أوّلاً): ٧/٥ وطابورٌ ٣ ⟵ ٤/٥؛ وطابورٌ ١٠ ⟵ ٠/٢ (لا عجزٌ يضيع)؛ وطابورٌ أكثرُ من الكلّ ⟵ ٠/٠؛ والمغلقُ ⟵ ٠/٠",
  [Q(7, 5, 3), Q(7, 5, 10), Q(7, 5, 20), Q(7, 5, 0, true)], [{ paid: 4, gift: 5 }, { paid: 0, gift: 2 }, { paid: 0, gift: 0 }, { paid: 0, gift: 0 }]);
same("١٠ب. العددُ بالعربية", [1, 2, 5, 14].map(appointmentsPhrase), ["موعدٌ واحد", "موعدان", "5 مواعيد", "14 موعداً"]);
same("١٠ج. موعدٌ واحد بلا «أوّلها وآخرها»",
  seriesNoticeText({ firstName: "حسن", count: 1, paid: 0, gift: 1, first: { weekday: "السبت", dm: "02/02", time12: "10:00 ص" }, last: { weekday: "السبت", dm: "02/02" }, branchPhrase: "" }),
  "تمّ تحديد موعد جلسة علاج طبيعي مهداة من الدكتور ياسر لـحسن يوم السبت 02/02 الساعة 10:00 ص. تجد الموعدَ في صفحة «المواعيد».");
same("١١. نصُّ الإشعار الواحد بالعدد والفرز والأوّل والآخر",
  seriesNoticeText({ firstName: "حسن", count: 10, paid: 7, gift: 3, first: { weekday: "السبت", dm: "02/02", time12: "10:00 ص" }, last: { weekday: "السبت", dm: "16/02" }, branchPhrase: "فرع ذي قار" }),
  "تمّ تحديد مواعيد 10 جلسات علاج طبيعي لـحسن (7 مدفوعة و3 مهداة من الدكتور ياسر) في فرع ذي قار — أوّلها يوم السبت 02/02 الساعة 10:00 ص، وآخرها يوم السبت 16/02. تجد المواعيدَ كلَّها في صفحة «المواعيد».");
//  «تعديل ترتيب المواعيد» (طلبُ المالك ٢٠٢٦-١٢-٠٣).
same("١٢. النمطُ القائم يُعرف من أيّامه: يوماً بعد يوم · يومياً · ثلاثاً · مقسّماً ٧ (الأكبرُ حين تقع الجمعة بين ٦ و٧)، والمعدَّلُ يدوياً ⟵ لا نمط",
  [detectSeriesPattern(seriesDays({ startYmd: "2030-02-02", count: 6, pattern: "alternate" })),
   detectSeriesPattern(seriesDays({ startYmd: "2030-02-02", count: 6, pattern: "daily" })),
   detectSeriesPattern(seriesDays({ startYmd: "2030-02-03", count: 6, pattern: "three_weekly" })),
   detectSeriesPattern(seriesDays({ startYmd: "2030-02-02", count: 10, pattern: "split", dailyFirst: 7 })),
   detectSeriesPattern(["2030-02-02", "2030-02-05", "2030-02-06"]), detectSeriesPattern([])],
  [{ pattern: "alternate", dailyFirst: 7 }, { pattern: "daily", dailyFirst: 7 }, { pattern: "three_weekly", dailyFirst: 7 }, { pattern: "split", dailyFirst: 7 }, null, null]);
const R = (paid: number, gift: number, queued: number, closed = false) => rescheduleCapacityOf({ caseId: 1, caseBranchId: null, caseClosed: closed, paidRemaining: paid, giftRemaining: gift, queue: Array.from({ length: queued }, (_, k) => ({ id: k, current: null, pay: null, scheduledAt: "2030-01-01T07:00:00.000Z", branchId: 1, patientNote: null })) });
same("١٣. التعديلُ يتّسع للباقي كلِّه مهما كان الطابور، والمغلقُ لا شيء", [R(7, 5, 3), R(7, 5, 20), R(7, 5, 3, true)], [{ paid: 7, gift: 5 }, { paid: 7, gift: 5 }, { paid: 0, gift: 0 }]);
same("١٤. نصُّ إشعار التعديل يقول «أُعيد ترتيب» لا «تمّ تحديد»",
  [seriesNoticeText({ firstName: "حسن", count: 3, paid: 2, gift: 1, first: { weekday: "السبت", dm: "02/02", time12: "10:00 ص" }, last: { weekday: "الأربعاء", dm: "06/02" }, branchPhrase: "", rescheduled: true }),
   seriesNoticeText({ firstName: "حسن", count: 1, paid: 1, gift: 0, first: { weekday: "السبت", dm: "02/02", time12: "10:00 ص" }, last: { weekday: "السبت", dm: "02/02" }, branchPhrase: "", rescheduled: true })],
  ["أُعيد ترتيب مواعيد 3 جلسات علاج طبيعي لـحسن (2 مدفوعة و1 مهداة من الدكتور ياسر) — أوّلها يوم السبت 02/02 الساعة 10:00 ص، وآخرها يوم الأربعاء 06/02. المواعيدُ السابقة تغيّرت، وتجد الجديدةَ كلَّها في صفحة «المواعيد».",
   "أُعيد ترتيب مواعيد جلساتك: صار موعدُ جلسة علاج طبيعي مدفوعة لـحسن يوم السبت 02/02 الساعة 10:00 ص. تجد الموعدَ في صفحة «المواعيد»."]);
//  النافذة: الجدولُ يُحسب عند التغيير.
const P0 = { start: "2030-02-02", time: "10:00", pattern: "alternate" as const, dailyFirst: 7, count: 3 };
const R0 = [{ date: "2030-02-02", time: "10:00" }, { date: "2030-02-04", time: "09:00" }, { date: "2030-02-06", time: "10:00" }];
same("١٥. الساعةُ وحدها تُطبَّق على الكلّ والأيّامُ كما هي (ولو عُدّل يومٌ يدوياً)", applySeriesChange([{ ...R0[0] }, { date: "2030-02-05", time: "09:00" }, R0[2]], P0, { ...P0, time: "16:00" }).map((r) => r.date + " " + r.time),
  ["2030-02-02 16:00", "2030-02-05 16:00", "2030-02-06 16:00"]);
same("١٦. تغييرُ البداية بنمطٍ يولّد الجدولَ من جديد", applySeriesChange(R0, P0, { ...P0, start: "2030-02-09" }).map((r) => r.date), ["2030-02-09", "2030-02-11", "2030-02-13"]);
const PN = { ...P0, pattern: null };
same("١٧. بلا نمط: البدايةُ تُزيح كلَّ السطور بالفرق (والجمعةُ ⟵ السبت) وساعاتُها كما هي، والعددُ يقصّ أو يمدّ يوماً بعد يوم",
  [applySeriesChange(R0, PN, { ...PN, start: "2030-02-04" }).map((r) => r.date + " " + r.time),
   applySeriesChange(R0, PN, { ...PN, count: 2 }).length, applySeriesChange(R0, PN, { ...PN, count: 4 }).map((r) => r.date)],
  [["2030-02-04 10:00", "2030-02-06 09:00", "2030-02-09 10:00"], 2, ["2030-02-02", "2030-02-04", "2030-02-06", "2030-02-09"]]);
same("١٨. ولا تغييرَ ⟵ السطورُ كما هي (لا يُمحى البذر)", applySeriesChange(R0, P0, { ...P0 }), R0);
console.log(`\n${failures === 0 ? "✅ كل فحوص مواعيد البكج نجحت" : `❌ ${failures} فشل`}`);
process.exit(failures === 0 ? 0 : 1);
