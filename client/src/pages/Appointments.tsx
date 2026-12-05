// **«المواعيد»** (بوابةُ المريض — قراراتُ المالك ٢٠٢٦-١٢-٠٣، البند ٩): مواعيدُ فرعٍ في يومٍ بتوقيت بغداد، بأزرار الحالة
// (حضر · لم يحضر · إلغاء بسبب · تعديل) — للاستقبال ومدير الفرع والمسؤول وحدهم، والفرعُ من فروع الموظّف (والمسؤولُ كلُّها).
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CalendarClock, ChevronLeft, ChevronRight, Loader2, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBranchSession } from "@/components/BranchGate";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  AppointmentActions, AppointmentDialog, AppointmentStatusBadge, mayManageAppointmentsClient, type StaffAppointment,
} from "@/components/appointments/AppointmentDialog";
import { AppointmentReminderBadge, AppointmentReminderButton } from "@/components/appointments/ReminderSettingsDialog";

type BranchRow = { id: number; name: string; temporarilyClosed?: boolean | null };
const shiftDay = (ymd: string, d: number) => {
  const t = Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + d * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};
const WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const weekdayOf = (ymd: string) => WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()];

export default function Appointments() {
  const session = useBranchSession() as any;
  const allowed = mayManageAppointmentsClient(session);
  const { data: branches = [] } = useQuery<BranchRow[]>({ queryKey: ["/api/branches"], enabled: allowed });
  const branchOptions = useMemo(() => {
    const mine = new Set<number>((session?.accessibleBranches ?? (session?.branchId ? [session.branchId] : [])).map(Number));
    return sortBranchesForDisplay(branches.filter((b) => !b.temporarilyClosed && (session?.isAdmin || mine.has(b.id))));
  }, [branches, session]);
  const [branchId, setBranchId] = useState<number | null>(null);
  const [day, setDay] = useState(baghdadTodayYmd());
  const [edit, setEdit] = useState<StaffAppointment | null>(null);
  useEffect(() => {
    if (branchId != null || branchOptions.length === 0) return;
    const active = Number(session?.branchId);
    setBranchId(branchOptions.some((b) => b.id === active) ? active : branchOptions[0].id);
  }, [branchId, branchOptions, session]);

  const list = useQuery<{ appointments: StaffAppointment[] }>({
    queryKey: ["/api/appointments", branchId, day],
    enabled: allowed && branchId != null && /^\d{4}-\d{2}-\d{2}$/.test(day),
    queryFn: async () => {
      const r = await fetch(`/api/appointments?branchId=${branchId}&date=${day}`, { credentials: "include" });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(d?.message || "تعذّر تحميل المواعيد");
      return d;
    },
  });

  if (!allowed) return <div className="text-center py-16 text-muted-foreground">المواعيد للاستقبال ومدير الفرع.</div>;
  const rows = list.data?.appointments ?? [];
  const counts = { scheduled: 0, attended: 0, missed: 0, cancelled: 0 } as Record<string, number>;
  for (const a of rows) counts[a.status] = (counts[a.status] ?? 0) + 1;
  const isToday = day === baghdadTodayYmd();

  return (
    <div className="space-y-4" dir="rtl" data-testid="page-appointments">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl md:text-2xl font-bold flex items-center gap-2"><CalendarClock className="w-6 h-6 text-teal-700" />المواعيد</h1>
        <div className="flex flex-wrap items-center gap-2">
          <select value={branchId ?? ""} onChange={(e) => setBranchId(Number(e.target.value) || null)} className="h-9 rounded-md border border-input bg-background px-3 text-sm" data-testid="appointments-branch">
            {branchOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="h-9 w-9" onClick={() => setDay((d) => shiftDay(d, -1))} aria-label="اليوم السابق"><ChevronRight className="w-4 h-4" /></Button>
            <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="h-9 w-[150px]" dir="ltr" data-testid="appointments-date" />
            <Button size="icon" variant="outline" className="h-9 w-9" onClick={() => setDay((d) => shiftDay(d, 1))} aria-label="اليوم التالي"><ChevronLeft className="w-4 h-4" /></Button>
          </div>
          {!isToday && <Button size="sm" variant="ghost" onClick={() => setDay(baghdadTodayYmd())}>اليوم</Button>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-sm">
        <span className="font-semibold">{weekdayOf(day)} <span dir="ltr">{day}</span></span>
        <span className="text-muted-foreground">· {rows.length} موعد</span>
        {counts.attended > 0 && <span className="text-emerald-700">· حضر {counts.attended}</span>}
        {counts.missed > 0 && <span className="text-amber-700">· لم يحضر {counts.missed}</span>}
        {counts.cancelled > 0 && <span className="text-slate-500">· أُلغي {counts.cancelled}</span>}
      </div>

      {list.isLoading ? <div className="py-12 grid place-items-center"><Loader2 className="w-7 h-7 animate-spin text-primary" /></div>
        : list.isError ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{(list.error as Error).message}</div>
        : rows.length === 0 ? <div className="rounded-xl border bg-white py-12 text-center text-muted-foreground">لا مواعيد في هذا اليوم.</div>
        : (
          <ul className="space-y-2">
            {rows.map((a) => (
              <li key={a.id} className={`rounded-xl border bg-white p-3 flex flex-col sm:flex-row sm:items-center gap-3 ${a.status === "cancelled" ? "opacity-70" : ""}`} data-testid={`appointments-row-${a.id}`}>
                <div className="w-20 shrink-0 text-center rounded-lg bg-teal-50 border border-teal-100 py-1.5 self-start">
                  <div className="text-base font-extrabold text-teal-900">{a.time12}</div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link href={`/patients/${a.patientId}`} className="font-bold text-slate-900 hover:underline">{a.patientName}</Link>
                    {a.patientCode && <span className="text-xs font-mono text-muted-foreground" dir="ltr">{a.patientCode}</span>}
                    <AppointmentStatusBadge a={a} />
                    <AppointmentReminderBadge a={a} />
                  </div>
                  <div className="text-sm text-slate-700 mt-0.5">{a.title} · {a.departmentLabel}</div>
                  <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-3">
                    {a.patientPhone && <a href={`tel:${a.patientPhone}`} className="inline-flex items-center gap-1" dir="ltr"><Phone className="w-3 h-3" />{a.patientPhone}</a>}
                    {a.createdByName && <span>حدّده: {a.createdByName}</span>}
                    {a.statusReason && <span>السبب: {a.statusReason}</span>}
                  </div>
                  {a.patientNote && <div className="text-xs text-slate-600 mt-1">ملاحظة للمريض: {a.patientNote}</div>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <AppointmentActions a={a} onEdit={setEdit} />
                  <AppointmentReminderButton a={a} />
                </div>
              </li>
            ))}
          </ul>
        )}
      {edit && (
        <AppointmentDialog open={!!edit} onOpenChange={(v) => { if (!v) setEdit(null); }} patientId={edit.patientId} patientName={edit.patientName} existing={edit} />
      )}
    </div>
  );
}
