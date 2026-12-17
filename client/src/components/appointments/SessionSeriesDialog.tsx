// **مواعيدُ البكج تلقائياً** (قراراتُ المالك ٢٠٢٦-١٢-٠٣): بعد تسجيل جلسات علاجٍ طبيعيّ تُفتح هذه النافذة بجدولٍ مقترح — والموظّفُ يصادق أو يغيّر.
//   • البدايةُ والساعةُ والنمط (يومياً · يوماً بعد يوم · ثلاثاً في الأسبوع · مقسّماً: أوّلُ عددٍ يومياً والباقي يوماً بعد يوم)، والجمعةُ تُتخطّى.
//   • كلُّ موعدٍ يُغيَّر يومُه وساعتُه وحده أو يُحذف قبل المصادقة.
//   • الكلُّ مفروزاً: المدفوعُ أوّلاً ثمّ «مهداة من الدكتور ياسر» — والخادمُ يفرز بترتيب الزمن مهما رُتّبت السطور.
//   • لا يُحفظ شيءٌ بلا «صادِق»، والمريضُ يصله إشعارٌ واحد بالجدول كلِّه.
//   • **«تعديل ترتيب المواعيد»** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — للاستقبال ومدير الفرع، والمريضُ لا يعدّل موعداً): النافذةُ نفسُها مفتوحةً على
//     المواعيد القادمة القائمة بأيّامها وساعاتها ونمطها، ويُغيَّر منها البدايةُ والنمطُ والساعةُ والعدد؛ والحفظُ ينقلها في مكانها.
// تُفتح تلقائياً (`SessionSeriesNotice` من ترويسة `X-Session-Series`) أو من «ترتيب مواعيد الجلسات» في ملفّ المريض.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { useInviteQueueEmpty } from "@/components/PortalInviteNotice";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  SERIES_MAX, SERIES_PATTERNS, appointmentsPhrase, detectSeriesPattern, applySeriesChange, type SeriesParams, SERIES_PATTERN_LABELS, SESSION_PAY_LABELS, seriesDays, seriesPayOrder, weekdayOf, type SeriesPattern, type SessionPay,
} from "@shared/appointment_series";
import { invalidateAppointments, mayManageAppointmentsClient } from "./AppointmentDialog";

export interface SeriesOptions {
  /** اسمُ المريض ورمزُه — لنافذة ما بعد الشراء (طلبُ المالك ٢٠٢٦-١٢-٠٤). */
  patientName?: string | null; patientCode?: string | null;
  caseId: number; caseClosed: boolean; branchIds: number[]; paidRemaining: number; giftRemaining: number;
  /** مواعيدُ قادمة قائمة تأخذ من الباقي أوّلاً. */
  queued: number; toSchedule: { paid: number; gift: number };
  /** الطابورُ القائم بترتيب الزمن — لـ«تعديل ترتيب المواعيد». */
  queuedItems: { id: number; date: string; time: string; sessionPay: SessionPay | null; branchId: number; patientNote: string | null; stamp: string }[];
  /** ما يتّسع له الجدولُ حين يُعاد بناءُ الطابور كلِّه: الجلساتُ الباقية كلُّها. */
  rescheduleCapacity: { paid: number; gift: number };
}
export type SeriesMode = "new" | "reschedule";
/** «تعديل ترتيب المواعيد» متاحٌ لطابورٍ قائم وجلساتٍ باقية في قسمٍ مفتوح — قاعدةٌ واحدة للزرّ والنافذة. */
export const canRescheduleSeries = (o: SeriesOptions | null | undefined): boolean =>
  !!o && !o.caseClosed && (o.queuedItems?.length ?? 0) > 0 && (o.rescheduleCapacity?.paid ?? 0) + (o.rescheduleCapacity?.gift ?? 0) > 0;
type BranchRow = { id: number; name: string; temporarilyClosed?: boolean | null };
type Row = { date: string; time: string };

const WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const tomorrow = () => baghdadTodayYmd(new Date(Date.now() + 24 * 3600_000));
export const seriesOptionsKey = (patientId: number) => ["/api/patients", patientId, "session-series-options"];

export function useSeriesOptions(patientId: number | null, enabled: boolean, refetchOnMount = true) {
  return useQuery<SeriesOptions | null>({
    queryKey: seriesOptionsKey(patientId ?? 0),
    enabled: enabled && patientId != null,
    retry: false,
    staleTime: 0,
    refetchOnMount,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/session-series-options`, { credentials: "include" });
      return r.ok ? r.json() : null;
    },
  });
}

export function SessionSeriesDialog({ open, onOpenChange, patientId, patientName, afterPurchase, mode: initialMode = "new" }: {
  open: boolean; onOpenChange: (v: boolean) => void; patientId: number; patientName?: string | null; afterPurchase?: boolean; mode?: SeriesMode;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const session = useBranchSession() as any;
  //  بعد الشراء: النافذةُ التلقائية جلبت نسخةً بعد الإشارة، فلا جلبَ عند التركيب — كان التركيبُ يجلب فتختفي النافذةُ أثناء الجلب
  //  ثمّ تُركَّب فتجلب… حلقةٌ بلا نهاية (§4.jw — ستُّ طلباتٍ في الثانية ثلاثَ ساعات يوم ٢٠٢٦-١٢-١٣).
  const opts = useSeriesOptions(patientId, open, !afterPurchase);
  const { data: branches = [] } = useQuery<BranchRow[]>({ queryKey: ["/api/branches"], enabled: open });
  const o = opts.data ?? null;
  const [mode, setMode] = useState<SeriesMode>(initialMode);
  //  لا طابورَ قائم أو لا جلساتٍ باقية أو القسمُ مغلق ⟵ لا «تعديل» (المراجعةُ المستقلّة).
  const canReschedule = canRescheduleSeries(o);
  const reschedule = mode === "reschedule" && canReschedule;
  const cap = reschedule ? o!.rescheduleCapacity : o?.toSchedule;
  const paidLeft = cap?.paid ?? 0, giftLeft = cap?.gift ?? 0, total = paidLeft + giftLeft;

  const branchOptions = useMemo(() => {
    const mine = new Set<number>((session?.accessibleBranches ?? (session?.branchId ? [session.branchId] : [])).map(Number));
    const pts = new Set<number>(o?.branchIds ?? []);
    return sortBranchesForDisplay(branches.filter((b) => !b.temporarilyClosed && pts.has(b.id) && (session?.isAdmin || mine.has(b.id))));
  }, [branches, session, o]);

  const [branchId, setBranchId] = useState<number | null>(null);
  //  الإعداداتُ والسطورُ حالةٌ واحدة: كلُّ تغييرٍ يحسب الجدولَ الجديد في لحظته (`applySeriesChange`) — لا أثرَ يتبع الحالة فيمحو البذرَ أو تعديلَ الموظّف.
  //  و`pattern = null`: الجدولُ القائم عُدّل يدوياً فلا نمطَ يولّده.
  const [st, setSt] = useState<{ p: SeriesParams; rows: Row[] }>({ p: { start: tomorrow(), time: "10:00", pattern: "alternate", dailyFirst: 7, count: 0 }, rows: [] });
  const { start, time, pattern, dailyFirst, count } = st.p;
  const rows = st.rows;
  const change = (patch: Partial<SeriesParams>) => setSt((cur) => { const p = { ...cur.p, ...patch }; return { p, rows: applySeriesChange(cur.rows, cur.p, p) }; });
  const setRows = (f: (rs: Row[]) => Row[]) => setSt((cur) => ({ ...cur, rows: f(cur.rows) }));
  const [note, setNote] = useState("");
  //  في التعديل: ملاحظةُ كلّ موعدٍ تبقى له ما لم تُكتب ملاحظةٌ جديدة (المراجعةُ المستقلّة).
  const [noteTouched, setNoteTouched] = useState(false);
  //  الطابورُ كما رآه الموظّف لحظةَ فتح التعديل — يُرسَل هو لا ما أعاد الجلبُ (فيكشف الخادمُ ما تغيّر بعده).
  const seenQueue = useRef<{ id: number; stamp: string }[]>([]);

  //  البذرُ مرّةً لكلّ فتحٍ ووضع، وبعدها يُقصّ العددُ إن نقص الباقي فقط — فإعادةُ الجلب لا تمحو تعديلَ الموظّف.
  const seeded = useRef<SeriesMode | null>(null);
  useEffect(() => { if (open) setMode(initialMode); else seeded.current = null; }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || !o) return;
    const capN = Math.min(SERIES_MAX, paidLeft + giftLeft);
    if (seeded.current === mode) { if (count > capN) change({ count: capN }); return; }
    seeded.current = mode;
    setNote(""); setNoteTouched(false);
    if (reschedule) {
      //  تُفتح على الجدول القائم: كلُّ موعدٍ بيومه وساعته، وأوّلُه وفرعُه، ونمطُه إن كان يولّده.
      const items = o.queuedItems.slice(0, capN);
      seenQueue.current = o.queuedItems.map((r) => ({ id: r.id, stamp: r.stamp }));
      const first = items[0];
      const found = detectSeriesPattern(items.map((r) => r.date));
      setBranchId(first.branchId);
      setSt({ p: { start: first.date, time: first.time, pattern: found?.pattern ?? null, dailyFirst: found?.dailyFirst ?? 7, count: items.length },
        rows: items.map((r) => ({ date: r.date, time: r.time })) });
    } else {
      seenQueue.current = [];
      setBranchId(null);
      const p: SeriesParams = { start: tomorrow(), time: "10:00", pattern: "alternate", dailyFirst: 7, count: capN };
      setSt({ p, rows: applySeriesChange([], { ...p, count: -1 }, p) });
    }
  }, [open, o, mode, reschedule, paidLeft, giftLeft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && branchId == null && branchOptions.length) setBranchId(branchOptions[0].id); }, [open, branchId, branchOptions]);

  //  الفرزُ بترتيب الزمن: أوّلُ المدفوع ثمّ المهدى — كما يحفظه الخادم.
  const shown = useMemo(() => {
    const sorted = rows.map((r, i) => ({ ...r, i })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const pays = seriesPayOrder(sorted.length, paidLeft, giftLeft);
    const payOf = new Map<number, SessionPay>(sorted.map((r, k) => [r.i, pays[k]]));
    return rows.map((r, i) => ({ ...r, i, pay: payOf.get(i) ?? "paid" }));
  }, [rows, paidLeft, giftLeft]);
  const paidCount = Math.min(rows.length, paidLeft);
  const giftCount = Math.max(0, rows.length - paidCount);
  const dup = new Set(rows.map((r) => `${r.date} ${r.time}`)).size !== rows.length;
  //  الوقتُ كاملاً بتوقيت بغداد كالخادم — ساعةُ اليوم التي مضت والساعةُ الفارغة (مراجعةُ الفرع).
  const nowKey = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  const badTime = rows.some((r) => !/^\d{1,2}:\d{2}$/.test(r.time) || !/^\d{4}-\d{2}-\d{2}$/.test(r.date));
  const past = !badTime && rows.some((r) => `${r.date} ${r.time.padStart(5, "0")}` <= nowKey);
  const over = rows.length > total;

  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/appointments/series`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branchId, items: shown.map((r) => ({ date: r.date, time: r.time, sessionPay: r.pay })),
          ...(!reschedule || noteTouched ? { patientNote: note.trim() || null } : {}),
          ...(reschedule ? { replace: seenQueue.current } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "تعذّر حفظ المواعيد");
      return data;
    },
    onSuccess: (d: any) => {
      invalidateAppointments(qc, patientId);
      qc.invalidateQueries({ queryKey: seriesOptionsKey(patientId) });
      toast(d?.rescheduled
        ? { title: `عُدّل ترتيب ${appointmentsPhrase(d?.count ?? rows.length)}`, description: "يصل المريضَ إشعارٌ واحد بالترتيب الجديد، وتذكيرٌ قبل كلّ موعد." }
        : { title: `رُتّب ${appointmentsPhrase(d?.count ?? rows.length)}`, description: "يصل المريضَ إشعارٌ واحد بالجدول، وتذكيرٌ قبل كلّ موعد." });
      onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "لم تُحفظ المواعيد", description: e?.message, variant: "destructive" }),
  });

  const canSave = branchId != null && branchOptions.some((b) => b.id === branchId) && rows.length > 0 && !dup && !past && !badTime && !over;
  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  //  حذفُ سطرٍ ينقص العددَ معه — فلا يعود السطرُ المحذوف بتغيير الساعة.
  const removeRow = (i: number) => setSt((cur) => ({ p: { ...cur.p, count: Math.max(0, cur.p.count - 1) }, rows: cur.rows.filter((_, k) => k !== i) }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-2xl max-h-[92dvh] overflow-y-auto" data-testid="session-series-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarRange className="w-5 h-5 text-teal-700" />{reschedule ? "تعديل ترتيب المواعيد" : "ترتيب مواعيد الجلسات"}</DialogTitle>
          <DialogDescription>
            {patientName ? <>للمريض: <b className="text-slate-800">{patientName}</b> — </> : null}
            {reschedule ? "هذا ترتيبُ المواعيد القادمة الآن: غيّر البدايةَ أو النمطَ أو الساعةَ أو أيَّ موعد، ثمّ احفظ."
              : afterPurchase ? "سُجّلت جلساتٌ للتوّ: هذا جدولٌ مقترح، صادِق عليه أو غيّر ما تريد." : "جدولٌ مقترح للجلسات الباقية، صادِق عليه أو غيّر ما تريد."}
          </DialogDescription>
        </DialogHeader>

        {opts.isLoading || !opts.isFetched ? <div className="py-10 grid place-items-center"><Loader2 className="w-7 h-7 animate-spin text-teal-700" /></div>
          : !o ? <p className="text-sm text-muted-foreground py-4" data-testid="series-no-physio">لا قسمَ علاجٍ طبيعيّ لهذا المريض.</p>
          : total === 0 ? (
            <div className="py-4 grid gap-3" data-testid="series-nothing">
              <p className="text-sm text-muted-foreground">لا جلساتٍ باقية بلا موعد — كلُّ الجلسات الباقية لها مواعيد.</p>
              {canReschedule && (
                <Button variant="outline" className="justify-self-start gap-1.5 text-teal-800 border-teal-200" onClick={() => setMode("reschedule")} data-testid="series-switch-reschedule">
                  <CalendarRange className="w-4 h-4" />تعديل ترتيب المواعيد القائمة ({o.queuedItems.length})
                </Button>
              )}
            </div>
          ) : (
          <div className="grid gap-3">
            <div className="flex flex-wrap gap-2 text-sm" data-testid="series-counts">
              <span className="rounded-full bg-teal-50 border border-teal-200 px-3 py-1 font-semibold text-teal-800">{reschedule ? "مدفوعة باقية" : "مدفوعة بلا موعد"}: {paidLeft}</span>
              {giftLeft > 0 && <span className="rounded-full bg-amber-50 border border-amber-200 px-3 py-1 font-semibold text-amber-800">{reschedule ? "مهداة باقية" : "مهداة بلا موعد"}: {giftLeft}</span>}
            </div>
            {reschedule && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="series-reschedule-note">
                المواعيد القادمة ({o.queuedItems.length}) تُنقل إلى هذا الترتيب عند الحفظ، وما زاد منها يُلغى — ويصل المريضَ إشعارٌ واحد بالترتيب الجديد.
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="grid gap-1.5 min-w-0">
                <Label htmlFor="series-start">أوّل موعد</Label>
                <Input id="series-start" type="date" value={start} min={baghdadTodayYmd()} onChange={(e) => change({ start: e.target.value })} dir="ltr" data-testid="series-start" />
              </div>
              <div className="grid gap-1.5 min-w-0">
                <Label htmlFor="series-time">الساعة</Label>
                <Input id="series-time" type="time" value={time} step={300} onChange={(e) => change({ time: e.target.value })} dir="ltr" data-testid="series-time" />
              </div>
              <div className="grid gap-1.5 min-w-0">
                <Label htmlFor="series-count">عدد المواعيد</Label>
                <Input id="series-count" type="number" min={1} max={Math.min(SERIES_MAX, total)} value={count}
                  onChange={(e) => change({ count: Math.max(0, Math.min(Math.min(SERIES_MAX, total), Math.floor(Number(e.target.value) || 0))) })} dir="ltr" data-testid="series-count" />
              </div>
              <div className="grid gap-1.5 min-w-0">
                <Label htmlFor="series-branch">الفرع</Label>
                {branchOptions.length === 0 ? <p className="text-xs text-amber-800" data-testid="series-branch-none">فرعُ قسم المريض خارجَ فروعك.</p> : (
                  <select id="series-branch" value={branchId ?? ""} disabled={branchOptions.length === 1} onChange={(e) => setBranchId(Number(e.target.value) || null)}
                    className="h-10 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-100 disabled:bg-slate-50" data-testid="series-branch">
                    {branchOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                )}
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>الترتيب</Label>
              <div className="flex flex-wrap gap-2" data-testid="series-patterns">
                {SERIES_PATTERNS.map((p) => (
                  <button key={p} type="button" onClick={() => change({ pattern: p })} data-testid={`series-pattern-${p}`}
                    className={`rounded-lg border px-3 py-1.5 text-sm ${pattern === p ? "bg-teal-700 text-white border-teal-700" : "bg-white text-slate-700 border-slate-200"}`}>
                    {SERIES_PATTERN_LABELS[p]}
                  </button>
                ))}
              </div>
              {pattern == null && <p className="text-xs text-amber-800" data-testid="series-pattern-custom">المواعيد الحاليّة معدّلة يدوياً — اختر نمطاً لإعادة بنائها، أو غيّر أيَّ موعدٍ بنفسه.</p>}
              {pattern === "split" && (
                <div className="flex items-center gap-2 text-sm">
                  <span>أوّل</span>
                  <Input type="number" min={1} max={count} value={dailyFirst} onChange={(e) => change({ dailyFirst: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                    className="w-20 h-9" dir="ltr" data-testid="series-daily-first" />
                  <span>جلسات يومياً، والباقي يوماً بعد يوم.</span>
                </div>
              )}
              <p className="text-xs text-muted-foreground">الجمعةُ تُتخطّى. ويمكنك تغيير أيّ موعدٍ بنفسه في الجدول أو حذفه.</p>
            </div>

            <div className="rounded-xl border divide-y" data-testid="series-rows">
              {shown.map((r) => (
                <div key={r.i} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid={`series-row-${r.i}`}>
                  <span className="w-7 text-center text-sm font-bold text-slate-500">{r.i + 1}</span>
                  <span className={`w-16 text-sm ${weekdayOf(r.date) === 5 ? "text-red-700 font-bold" : "text-slate-700"}`}>{WEEKDAYS[weekdayOf(r.date)] ?? ""}</span>
                  <Input type="date" value={r.date} min={baghdadTodayYmd()} onChange={(e) => setRow(r.i, { date: e.target.value })} className="h-9 w-40" dir="ltr" data-testid={`series-row-date-${r.i}`} />
                  <Input type="time" value={r.time} step={300} onChange={(e) => setRow(r.i, { time: e.target.value })} className="h-9 w-28" dir="ltr" data-testid={`series-row-time-${r.i}`} />
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${r.pay === "paid" ? "bg-teal-50 text-teal-800 border-teal-200" : "bg-amber-50 text-amber-800 border-amber-200"}`}
                    data-testid={`series-row-pay-${r.i}`}>{SESSION_PAY_LABELS[r.pay]}</span>
                  <button type="button" className="ms-auto text-red-700 hover:bg-red-50 rounded p-1" onClick={() => removeRow(r.i)}
                    aria-label="حذف هذا الموعد" data-testid={`series-row-remove-${r.i}`}><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
            <div className="text-sm font-semibold text-slate-800" data-testid="series-summary">
              {appointmentsPhrase(rows.length)}: {paidCount} مدفوعة{giftCount > 0 ? ` و${giftCount} مهداة` : ""}
            </div>
            {dup && <p className="text-sm text-red-700">في الجدول موعدان في الوقت نفسِه.</p>}
            {badTime && <p className="text-sm text-red-700">في الجدول يومٌ أو ساعةٌ فارغة.</p>}
            {past && <p className="text-sm text-red-700">في الجدول موعدٌ في وقتٍ مضى.</p>}
            {!reschedule && (o?.queued ?? 0) > 0 && (
              <p className="text-xs text-muted-foreground" data-testid="series-queued-note">
                للمريض {o!.queued} موعدَ جلسةٍ قادمٌ قائم — يُثبَّت الفرزُ عند الحفظ بالزمن مع المواعيد القائمة: المدفوعُ أوّلاً.{" "}
                {canReschedule && (
                  <button type="button" className="font-semibold text-teal-700 hover:underline" onClick={() => setMode("reschedule")} data-testid="series-switch-reschedule-inline">
                    أو عدّل ترتيبها كلَّها مع الباقي
                  </button>
                )}
              </p>
            )}
            {over && <p className="text-sm text-red-700">المواعيدُ أكثرُ من الجلسات الباقية بلا موعد.</p>}
            <div className="grid gap-1.5">
              <Label htmlFor="series-note">ملاحظة تظهر للمريض <span className="text-muted-foreground font-normal">(اختيارية)</span></Label>
              <Input id="series-note" value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); setNoteTouched(true); }} placeholder={reschedule ? "اتركها فارغة لتبقى ملاحظةُ كلّ موعدٍ كما هي" : "مثلاً: احضر بملابس رياضية"} data-testid="series-note" />
            </div>
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="series-later">لاحقاً</Button>
          {o && total > 0 && (
            <Button onClick={() => save.mutate()} disabled={!canSave || save.isPending} className="gap-1.5" data-testid="series-confirm">
              {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}{reschedule ? `احفظ الترتيب الجديد (${appointmentsPhrase(rows.length)})` : `صادِق على ${appointmentsPhrase(rows.length)}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ══ الفتحُ التلقائيّ بعد تسجيل الجلسات ══════════════════════════════════════════════════════════════════════════
let queue: number[] = [];
//  لحظةُ وصول الإشارة لكلّ مريض — النافذةُ تقرّر من جلبٍ بعدها لا من نسخةٍ مخزّنة قبل الشراء (مراجعةُ الفرع).
const pushedAt = new Map<number, number>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
/** من غلاف `fetch`: رقمُ المريض من ترويسة `X-Session-Series`. */
export function pushSessionSeries(raw: string | null): void {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return;
  pushedAt.set(id, Date.now());
  if (!queue.includes(id)) queue = [...queue, id];
  emit();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function SessionSeriesNotice() {
  const list = useSyncExternalStore(subscribe, () => queue);
  const session = useBranchSession();
  const inviteDone = useInviteQueueEmpty();
  const patientId = list[0] ?? null;
  const allowed = mayManageAppointmentsClient(session);
  //  بعد نافذة «نزّل التطبيق» إن ظهرت — نافذةٌ واحدة في كلّ مرّة.
  const ready = patientId != null && allowed && inviteDone;
  const opts = useSeriesOptions(patientId, ready);
  //  ظهرت النافذةُ لهذا المريض ⟵ تبقى ظاهرةً أثناء أيّ جلبٍ لاحق (إشارةُ التحديث الحيّ مثلاً)، فلا تُهدم وتُركَّب (§4.jw).
  const [shownFor, setShownFor] = useState<number | null>(null);
  const done = () => { setShownFor(null); if (patientId != null) pushedAt.delete(patientId); queue = queue.filter((x) => x !== patientId); emit(); };
  const fresh = opts.isFetched && !opts.isFetching && opts.dataUpdatedAt >= (pushedAt.get(patientId ?? 0) ?? 0);
  useEffect(() => { if (ready && opts.isFetched && !fresh && !opts.isFetching) void opts.refetch(); }); // eslint-disable-line react-hooks/exhaustive-deps
  //  مَن لا يحدّد المواعيد، أو لا شيءَ باقٍ بلا موعد ⟵ لا نافذة.
  const nothing = !allowed || (fresh && shownFor !== patientId && (!opts.data || opts.data.toSchedule.paid + opts.data.toSchedule.gift === 0));
  useEffect(() => { if (patientId != null && nothing) done(); }); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = fresh || (patientId != null && shownFor === patientId);
  const show = ready && !nothing && visible;
  useEffect(() => { if (show && shownFor !== patientId) setShownFor(patientId); }); // eslint-disable-line react-hooks/exhaustive-deps
  if (!show) return null;
  //  مفتاحٌ لكلّ مريض: نافذةٌ جديدة بلا فرع المريض السابق وملاحظته (مراجعةُ الفرع).
  return <SessionSeriesDialog key={patientId!} open onOpenChange={(v) => { if (!v) done(); }} patientId={patientId!} afterPurchase
    patientName={opts.data?.patientName ? `${opts.data.patientName}${opts.data.patientCode ? ` (${opts.data.patientCode})` : ""}` : null} />;
}
