// تبويبُ «المديونيات» (§4.kf — طلبُ المالك ٢٠٢٦-١٢-٢٢): مصنَّفةً بالفرع أو كلُّها، بفترة الصفحة، وتُطبع كما تُرى.
// الأسطرُ والمجاميعُ من الخادم (`debts-report`) — لا حسابَ هنا؛ والفرعُ والفترةُ مرشِّحا الصفحة نفسُهما فلا مرشِّحان لشيءٍ واحد.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Printer, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { BranchChip, branchFilterStyle } from "@/components/BranchChip";
import { openPrintPage } from "@/components/intake/DeviceSheetsBox";
import { apiRequest } from "@/lib/queryClient";
import { formatDateIraq } from "@/lib/utils";
import { formatNumber } from "@shared/digits";
import {
  DEBTS_PRINT_PATH, DEBTS_REPORT_API, SESSIONS_UNKNOWN_NOTE, debtFileNote, debtsPeriodText, debtsQuery, debtsRangeError, dmy, unattendedText, type DebtsReport,
} from "@shared/debts_report";

const Money = ({ n, className = "" }: { n: number; className?: string }) => (
  <span className={`whitespace-nowrap tabular-nums ${className}`}><bdi dir="ltr">{formatNumber(n)}</bdi> د.ع</span>
);

export function DebtsTab({ title, isAdmin, branchId, from, to, onBranch, onClearDates, onView }: {
  title: string; isAdmin: boolean; branchId: string; from: string; to: string;
  onBranch: (id: string) => void; onClearDates: () => void; onView: (patientId: number) => void;
}) {
  const rangeError = debtsRangeError(from, to);
  //  المسؤولُ يجلب كلَّ الفروع مرّةً: أزرارُ الفروع تحمل مجاميعها، واختيارُ الفرع عرضٌ لمجموعته.
  const { data, isLoading, isError, refetch } = useQuery<DebtsReport>({
    queryKey: [DEBTS_REPORT_API, from, to],
    enabled: !rangeError,
    queryFn: async () => (await apiRequest("GET", `${DEBTS_REPORT_API}${debtsQuery({ branchId: null, from, to })}`)).json(),
  });
  const all = data?.groups ?? [];
  const one = isAdmin && branchId !== "all";
  const groups = one ? all.filter((g) => String(g.branchId) === branchId) : all;
  const total = one ? groups.reduce((s, g) => s + g.total, 0) : data?.total ?? 0;
  const patients = one ? groups.reduce((s, g) => s + g.count, 0) : data?.patients ?? 0;
  //  ما لم يُحضر في المعروض: لفرعٍ واحد من مجموعته، وللكلّ من الخادم (المريضُ يُعدّ مرّة).
  const waiting = groups.flatMap((g) => [...g.rows, ...g.idle]).filter((r) => r.unattended > 0);
  const unattended = one ? { patients: waiting.length, total: waiting.reduce((s, r) => s + r.unattended, 0) } : data?.unattended ?? { patients: 0, total: 0 };
  const filesDiff = !one && data?.filesTotal != null ? data.total - data.filesTotal : 0;

  return (
    <div dir="rtl" className="space-y-4" data-testid="debts-tab">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{title}</h2>
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <span data-testid="debts-period">{debtsPeriodText(from || null, to || null)}</span>
            {(from || to) && (
              <Button size="sm" variant="ghost" className="h-7 gap-1 px-2" onClick={onClearDates} data-testid="button-debts-all-dates">
                <X className="h-3.5 w-3.5" /> كل التواريخ
              </Button>
            )}
          </div>
        </div>
        <Button className="gap-2 max-md:w-full" disabled={!data || !groups.some((g) => g.rows.length)} data-testid="button-print-debts"
          onClick={() => openPrintPage(`${DEBTS_PRINT_PATH}${debtsQuery({ branchId: isAdmin ? branchId : null, from, to })}`)}>
          <Printer className="h-4 w-4" /> طباعة المعروض
        </Button>
      </div>

      {rangeError ? <p className="text-destructive" data-testid="debts-range-error">{rangeError}</p>
        : isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin" /></div>
        : isError || !data ? (
          <Card className="flex flex-col items-center gap-3 p-8 text-destructive">تعذّر تحميل المديونيات
            <Button size="sm" variant="outline" onClick={() => refetch()}>إعادة المحاولة</Button>
          </Card>
        ) : (
          <>
            {isAdmin && all.length > 0 && (
              <div className="flex flex-wrap gap-2" data-testid="debts-branches">
                <button type="button" onClick={() => onBranch("all")} aria-pressed={!one} data-testid="debts-branch-all"
                  className={`min-h-11 rounded-lg border px-3 py-1.5 text-start text-sm max-md:w-full ${!one ? "border-slate-800 bg-slate-800 text-white" : "bg-white"}`}>
                  <b className="block">كل الفروع</b><Money n={data.total} /> · {data.patients}
                </button>
                {all.map((g) => (
                  <button key={g.branchId} type="button" onClick={() => onBranch(String(g.branchId))} aria-pressed={branchId === String(g.branchId)}
                    data-testid={`debts-branch-${g.branchId}`} style={branchFilterStyle(g.branchName, branchId === String(g.branchId))}
                    className="min-h-11 rounded-lg border px-3 py-1.5 text-start text-sm max-md:w-full">
                    <b className="block">{g.branchName}</b><Money n={g.total} /> · {g.count}
                  </button>
                ))}
              </div>
            )}

            <Card className="flex flex-wrap items-center justify-between gap-2 p-4">
              <span>إجمالي المديونيات: <Money n={total} className="text-lg font-bold text-red-600" /></span>
              <span className="text-muted-foreground" data-testid="debts-patients">عدد المرضى: <b className="text-foreground">{patients}</b></span>
              {unattended.total > 0 && (
                <p className="w-full text-sm text-muted-foreground" data-testid="debts-unattended">
                  وخارجَ الديون جلساتُ علاجٍ طبيعي محدَّدة لم تُحضر: <Money n={unattended.total} className="font-semibold text-foreground" /> لـ {unattended.patients} مريض.
                </p>
              )}
              {filesDiff !== 0 && (
                <p className="w-full text-sm text-amber-800" data-testid="debts-files-diff">
                  مجموعُ الدين في ملفّات المرضى <Money n={data.filesTotal!} />، والفرقُ <Money n={filesDiff} /> لمرضى عليهم دينٌ في فرعٍ ولهم رصيدٌ في فرعٍ آخر — معلَّمون بالأصفر أدناه.
                </p>
              )}
            </Card>

            {groups.length === 0 ? (
              <Card className="py-10 text-center text-muted-foreground" data-testid="debts-empty">
                <CheckCircle2 className="mx-auto mb-2 h-12 w-12 text-green-500" />
                {from || to ? "لا ديونَ بدأت في هذه الفترة وما زالت باقية" : "لا مديونيات"}
              </Card>
            ) : groups.map((g) => (
              <Card key={g.branchId} className="overflow-hidden" data-testid={`debts-group-${g.branchId}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3">
                  <BranchChip name={g.branchName} />
                  <span className="text-sm">{g.count} مريض · <Money n={g.total} className="font-bold text-red-600" /></span>
                </div>
                <div className="divide-y">
                  {g.rows.map((r, i) => {
                    const note = debtFileNote(r);
                    return (
                      <div key={r.patientId} data-testid={`debt-row-${g.branchId}-${r.patientId}`}
                        className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 py-3 text-sm lg:grid-cols-[2rem_minmax(10rem,1.6fr)_repeat(3,minmax(7rem,1fr))_minmax(9rem,1fr)_auto] lg:items-center">
                        <span className="text-muted-foreground max-lg:hidden">{i + 1}</span>
                        <div className="max-lg:col-span-2 min-w-0">
                          <div className="font-semibold"><span className="lg:hidden text-muted-foreground">{i + 1}. </span>{r.patientName}</div>
                          <div className="text-xs text-muted-foreground"><bdi dir="ltr">{[r.patientCode, r.phone].filter(Boolean).join(" · ")}</bdi></div>
                          {r.unattended > 0 && <div className="mt-1 text-xs text-sky-800" data-testid={`debt-unattended-${g.branchId}-${r.patientId}`}>{unattendedText(r)}</div>}
                          {r.sessionsUnknown && <div className="mt-1 text-xs text-muted-foreground" data-testid={`debt-unknown-${g.branchId}-${r.patientId}`}>{SESSIONS_UNKNOWN_NOTE}</div>}
                          {note && (
                            <div className="mt-1 inline-flex items-start gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-900" data-testid={`debt-note-${g.branchId}-${r.patientId}`}>
                              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> <span>{note}</span>
                            </div>
                          )}
                        </div>
                        <div><small className="block text-muted-foreground">الكلفة</small><Money n={r.cost} /></div>
                        <div><small className="block text-muted-foreground">المدفوع</small><Money n={r.paid} className="text-green-600" /></div>
                        <div><small className="block text-muted-foreground">الدين</small><Money n={r.remaining} className="font-bold text-red-600" /></div>
                        <div className="text-xs leading-5">
                          <div>بدأ الدين: <bdi dir="ltr">{dmy(r.since)}</bdi></div>
                          <div>{r.lastPaymentDate ? <>آخر دفعة: <bdi dir="ltr">{formatDateIraq(r.lastPaymentDate)}</bdi></> : <span className="font-semibold text-red-600">لم يدفع</span>}</div>
                        </div>
                        <Button size="sm" variant="outline" className="gap-1.5 max-lg:col-span-2" onClick={() => onView(r.patientId)} data-testid={`button-view-debtor-${r.patientId}`}>
                          <Users className="h-3.5 w-3.5" /> معاينة السجل
                        </Button>
                      </div>
                    );
                  })}
                </div>
                {g.idle.length > 0 && (
                  <details className="border-t" data-testid={`debts-idle-${g.branchId}`}>
                    <summary className="min-h-11 cursor-pointer bg-sky-50 px-4 py-3 text-sm text-sky-900">
                      جلسات لم تُحضر، بلا دين: {g.idle.length} مريض · <Money n={g.idle.reduce((s, r) => s + r.unattended, 0)} className="font-semibold" />
                    </summary>
                    <div className="divide-y">
                      {g.idle.map((r) => (
                        <div key={r.patientId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm" data-testid={`idle-row-${g.branchId}-${r.patientId}`}>
                          <div className="min-w-0">
                            <span className="font-semibold">{r.patientName}</span> <bdi dir="ltr" className="text-xs text-muted-foreground">{[r.patientCode, r.phone].filter(Boolean).join(" · ")}</bdi>
                            <div className="text-xs text-sky-800">{unattendedText(r)}</div>
                          </div>
                          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onView(r.patientId)} data-testid={`button-view-idle-${r.patientId}`}>
                            <Users className="h-3.5 w-3.5" /> معاينة السجل
                          </Button>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </Card>
            ))}
          </>
        )}
    </div>
  );
}
