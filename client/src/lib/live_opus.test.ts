// **حالُ Bionic AI يتحدّث والاستمارةُ مفتوحة** (تقريرُ وكيل المتصفّح ٢٠٢٦-١١-٣٠): التحديثُ العامّ يؤجَّل ما دامت نافذةٌ مفتوحة، فكانت أسئلتُه وخطّتُه
// لا تظهر حتى يخرج الفاحصُ ويعود. إشارةُ «opus» تستدعي `onOpus` في الحال — ومفاتيحُ القراءة المقصودة وحدها.
import { isOpusStateKey, startLiveUpdates } from "./live_updates";

let failures = 0;
function same(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${label}${ok ? "" : `\n      expected: ${JSON.stringify(want)}\n      got:      ${JSON.stringify(got)}`}`);
}
class FakeES {
  static last: FakeES | null = null;
  listeners: Record<string, Function[]> = {};
  readyState = 1;
  onerror: any = null;
  constructor() { FakeES.last = this; }
  addEventListener(t: string, fn: Function) { (this.listeners[t] ??= []).push(fn); }
  close() { this.readyState = 2; }
  emit(t: string) { for (const fn of this.listeners[t] ?? []) fn({ data: "{}" }); }
}
const out = { refresh: 0, opus: 0 };
//  نافذةٌ مفتوحة (`role="dialog"`) — التحديثُ العامّ مؤجَّل.
const doc = { hidden: false, visibilityState: "visible", activeElement: null, querySelector: () => ({}), querySelectorAll: () => [{}], addEventListener() {}, removeEventListener() {} };
const stop = startLiveUpdates({
  EventSourceCtor: FakeES as any, doc: doc as any, win: { addEventListener() {}, removeEventListener() {} } as any, now: () => 0,
  setTimeout: () => 0 as any, clearTimeout: () => {}, setInterval: () => 0 as any, clearInterval: () => {},
  refresh: () => { out.refresh++; }, reload: () => {}, onUpdateAvailable: () => {}, onOpus: () => { out.opus++; }, storage: null,
});
FakeES.last!.emit("opus");
same("و.١ **إشارةُ Bionic AI تحدّث حالَه في الحال والنافذةُ مفتوحة** — والتحديثُ العامّ ينتظر كما كان", [out.opus, out.refresh], [1, 0]);
stop();
same("و.٢ **المفاتيحُ المقصودة وحدها**: مسوّدةُ المعاينة ووظيفةُ المعاينة — لا غيرُهما",
  [isOpusStateKey(["/api/physio/patients/12/exam-draft"]), isOpusStateKey(["/api/physio/exams/7/opus-job"]), isOpusStateKey(["/api/physio/patients/12"]),
    isOpusStateKey(["/api/physio/exams/7/opus-job/x"]), isOpusStateKey(["/api/patients/12/exam-draft"])],
  [true, true, false, false, false]);
console.log(failures ? `\n❌ ${failures} فشل` : "\n✅ كلُّها نجحت");
process.exit(failures ? 1 : 0);
