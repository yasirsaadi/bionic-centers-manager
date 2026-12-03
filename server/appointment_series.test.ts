// مواعيدُ البكج تلقائياً — القاعدةُ المشتركة (`shared/appointment_series.ts`): الأيّامُ بأنماطها والجمعةُ تُتخطّى، والفرزُ والباقي ونصُّ الإشعار.
import { seriesDays, seriesPayOrder, seriesRemaining, seriesNoticeText, weekdayOf } from "@shared/appointment_series";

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
same("١٠. الباقي ناقصاً ما رُتّب — والقديمُ بلا فرزٍ على المدفوع أوّلاً",
  [seriesRemaining({ paidRemaining: 7, giftRemaining: 3, scheduledPaid: 2, scheduledGift: 1, scheduledUnsorted: 0 }),
   seriesRemaining({ paidRemaining: 2, giftRemaining: 3, scheduledPaid: 0, scheduledGift: 0, scheduledUnsorted: 4 })],
  [{ paid: 5, gift: 2 }, { paid: 0, gift: 1 }]);
same("١١. نصُّ الإشعار الواحد بالعدد والفرز والأوّل والآخر",
  seriesNoticeText({ firstName: "حسن", count: 10, paid: 7, gift: 3, first: { weekday: "السبت", dm: "02/02", time12: "10:00 ص" }, last: { weekday: "السبت", dm: "16/02" }, branchPhrase: "فرع ذي قار" }),
  "تمّ تحديد مواعيد 10 جلسات علاج طبيعي لـحسن (7 مدفوعة و3 مهداة من الدكتور ياسر) في فرع ذي قار — أوّلها يوم السبت 02/02 الساعة 10:00 ص، وآخرها يوم السبت 16/02. تجد المواعيدَ كلَّها في صفحة «المواعيد».");
console.log(`\n${failures === 0 ? "✅ كل فحوص مواعيد البكج نجحت" : `❌ ${failures} فشل`}`);
process.exit(failures === 0 ? 0 : 1);
