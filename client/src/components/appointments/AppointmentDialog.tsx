// **مواعيدُ المرضى** (بوابةُ المريض — قراراتُ المالك ٢٠٢٦-١٢-٠٣، البنود ٨–١٠): يحدّدها الاستقبالُ ومديرُ الفرع والمسؤول وحدهم
// (`mayManageAppointmentsClient` كحارس الخادم `mayManageAppointments`)، وكلُّ تحديدٍ أو تغييرٍ أو إلغاءٍ يصل المريضَ إشعاراً يذكر القسم.
// هذا الملفّ: نافذةُ التحديد والتعديل، وأزرارُ الحالة (حضر · لم يحضر · إلغاء بسبب · تعديل) — تستعملها صفحةُ المريض وصفحةُ «المواعيد».
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Check, Loader2, Pencil, UserX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { hasRole } from "@shared/user_roles";
import { sortBranchesForDisplay } from "@shared/branch_order";
import { baghdadTodayYmd } from "@shared/visit_date";
import {
  APPOINTMENT_KINDS, APPOINTMENT_KIND_LABELS, APPOINTMENT_KIND_NOTE_MAX, APPOINTMENT_PATIENT_NOTE_MAX,
  APPOINTMENT_REASON_MAX,
} from "@shared/patient_portal";
import type { ReminderRule } from "@shared/appointment_reminders";

export interface StaffAppointment {
  id: number; patientId: number; patientName: string; patientCode: string | null; patientPhone: string | null;
  caseId: number | null; branchId: number; branchName: string | null; department: string; departmentLabel: string;
  kind: string; kindNote: string | null; title: string; scheduledAt: string; day: string; time: string; time12: string; weekday: string;
  patientNote: string | null; status: string; statusLabel: string; statusReason: string | null;
  createdByName: string | null; createdAt: string; updatedByName: string | null;
  /** تذكيراتُ الموعد (§4.iu): مصدرُها وقواعدُها ولحظاتُها — من الخادم. */
  reminders?: AppointmentReminders;
}

export interface AppointmentReminders {
  mode: "inherit" | "custom" | "none"; source: "default" | "patient" | "appointment"; off: boolean;
  rules: ReminderRule[] | null; effective: ReminderRule[]; times: { key: string; at: string; label: string }[];
  /** ما يرثه الموعدُ «كإعداد المريض» أيّاً كان وضعُه الآن، وما أُرسل لوقته الحاليّ. */
  patientEffective?: ReminderRule[]; sentKeys?: string[];
}

/** حارسُ الواجهة كحارس الخادم: المسؤولُ ومديرُ الفرع والاستقبالُ بـ«عرض المرضى» — لا المعالجُ ولا الطبيبُ ولا الخبير. */
export function mayManageAppointmentsClient(s: any): boolean {
  if (!s) return false;
  return Boolean(s.isAdmin) || hasRole(s, "branch_manager") || (hasRole(s, "reception") && s.permissions?.canViewPatients === true);
}

async function send(method: string, url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, {
    method, credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* */ }
  if (!res.ok) throw new Error(data?.message || "تعذّر الحفظ");
  return data;
}

/** بعد أيّ كتابة: قائمةُ المريض وقائمةُ اليوم. */
export function invalidateAppointments(qc: ReturnType<typeof useQueryClient>, patientId?: number | null) {
  if (patientId) {
    qc.invalidateQueries({ queryKey: ["/api/patients", patientId, "appointments"] });
    qc.invalidateQueries({ queryKey: ["/api/patients", patientId, "session-series-options"] });
  }
  qc.invalidateQueries({ queryKey: ["/api/appointments"] });
}

type BranchRow = { id: number; name: string; temporarilyClosed?: boolean | null };
/** خيارٌ من `GET /api/patients/:id/appointment-options` — القسمُ وفروعُه وأنواعُه من قاعدة الخادم نفسِها. */
export type ApptOption = { value: string; caseId: number | null; department: string; label: string; closed: boolean; branchIds: number[]; kinds: string[] };

/** القسمُ الافتراضيّ في «تحديد موعد»: أوّلُ أقسام المريض المفتوحة، و«عام» إن لم يكن له قسم. */
export const defaultDept = (opts: readonly { value: string }[]): string => (opts.length > 1 ? opts[0].value : "general");

const tomorrow = () => baghdadTodayYmd(new Date(Date.now() + 24 * 3600_000));

export function AppointmentDialog({ open, onOpenChange, patientId, patientName, existing }: {
  open: boolean; onOpenChange: (v: boolean) => void; patientId: number; patientName?: string | null; existing?: StaffAppointment | null;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const session = useBranchSession() as any;
  const isEdit = Boolean(existing);
  const { data: branches = [] } = useQuery<BranchRow[]>({ queryKey: ["/api/branches"], enabled: open });
  const { data: optData } = useQuery<{ options: ApptOption[] }>({
    queryKey: ["/api/patients", patientId, "appointment-options"],
    enabled: open,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/appointment-options`, { credentials: "include" });
      return r.ok ? r.json() : { options: [] };
    },
  });
  const allOptions = optData?.options ?? [];
  //  الأقسامُ المفتوحة و«عام» — والمغلقُ لا يُحدَّد له موعدٌ جديد.
  const deptOptions = useMemo(() => allOptions.filter((o) => !o.closed), [allOptions]);
  const [dept, setDept] = useState("general");
  const [branchId, setBranchId] = useState<number | null>(null);
  const [date, setDate] = useState(tomorrow());
  const [time, setTime] = useState("10:00");
  const [kind, setKind] = useState<string>("doctor_review");
  const [kindNote, setKindNote] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open) return;
    if (existing) {
      setBranchId(existing.branchId); setDate(existing.day); setTime(existing.time); setKind(existing.kind);
      setKindNote(existing.kindNote ?? ""); setNote(existing.patientNote ?? "");
    } else {
      //  **القسمُ الافتراضيّ يُحسب هنا مع إعادة الضبط** — نافذةٌ ثانية على الملفّ نفسِه كانت تعود «عام (بلا قسم)»: أثرُ الاختيار
      //  التلقائيّ كان يقرأ القسمَ السابق في الدورة نفسِها فيتخطّى، ثمّ لا يعود (مراجعةُ البوابة).
      setDate(tomorrow()); setTime("10:00"); setKind("doctor_review"); setKindNote(""); setNote(""); setDept(defaultDept(deptOptions)); setBranchId(null);
    }
  }, [open, existing]); // eslint-disable-line react-hooks/exhaustive-deps
  //  الأقسامُ وصلت بعد فتح النافذة (جلبٌ أبطأ) ⟵ الأوّلُ منها ما دام «عام» لم يُختَر يدوياً.
  const touchedDept = useRef(false);
  useEffect(() => { if (open) touchedDept.current = false; }, [open]);
  useEffect(() => { if (open && !isEdit && !touchedDept.current) setDept(defaultDept(deptOptions)); }, [open, isEdit, deptOptions]);
  //  **الفرعُ والنوعُ من القسم** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣): موعدُ قسمٍ في فرع قسمه وحده، و«عام» فرعُ التسجيل وما أُتيح له الملفّ —
  //  وفوقها نطاقُ الموظّف والمغلقُ مؤقتاً؛ والأنواعُ أنواعُ القسم. وفي التعديل خيارُ الموعد نفسِه (وفرعُه ونوعُه القديمان يبقيان).
  const current = useMemo<ApptOption | null>(() => {
    if (existing) {
      return allOptions.find((o) => (existing.caseId != null ? o.caseId === existing.caseId : o.value === "general" && existing.department === "general"))
        ?? allOptions.find((o) => o.department === existing.department) ?? null;
    }
    return deptOptions.find((o) => o.value === dept) ?? null;
  }, [existing, allOptions, deptOptions, dept]);
  const branchOptions = useMemo(() => {
    const mine = new Set<number>((session?.accessibleBranches ?? (session?.branchId ? [session.branchId] : [])).map(Number));
    const patients = new Set<number>(current?.branchIds ?? []);
    if (existing) patients.add(existing.branchId);
    return sortBranchesForDisplay(branches.filter((b) => !b.temporarilyClosed && patients.has(b.id) && (session?.isAdmin || mine.has(b.id))));
  }, [branches, session, current, existing]);
  const kindOptions = useMemo(() => {
    const ks = new Set<string>(current?.kinds ?? (existing ? [] : ["doctor_review", "other"]));
    if (existing) ks.add(existing.kind);
    return APPOINTMENT_KINDS.filter((k) => ks.has(k));
  }, [current, existing]);
  //  تغيّر القسمُ ⟵ الفرعُ والنوعُ يتبعانه إن لم يعودا منه.
  useEffect(() => {
    if (!open) return;
    if (branchId != null && !branchOptions.some((b) => b.id === branchId)) setBranchId(null);
    if (kindOptions.length > 0 && !kindOptions.includes(kind as any)) setKind(kindOptions[0]);
  }, [open, branchOptions, kindOptions]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || branchId != null || branchOptions.length === 0) return;
    const active = Number(session?.branchId);
    setBranchId(branchOptions.some((b) => b.id === active) ? active : branchOptions[0].id);
  }, [open, branchId, branchOptions, session]);

  const save = useMutation({
    mutationFn: async () => {
      const body: any = { branchId, date, time, kind, kindNote: kind === "other" ? kindNote : null, patientNote: note.trim() || null };
      if (existing) return send("PATCH", `/api/appointments/${existing.id}`, body);
      if (dept.startsWith("case:")) body.caseId = Number(dept.slice(5)); else body.department = "general";
      return send("POST", `/api/patients/${patientId}/appointments`, body);
    },
    onSuccess: () => {
      invalidateAppointments(qc, patientId);
      toast({ title: isEdit ? "عُدّل الموعد" : "حُدّد الموعد", description: "يصل المريضَ إشعارٌ على تطبيقه إن كان مفعّلاً." });
      onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "لم يُحفظ الموعد", description: e?.message, variant: "destructive" }),
  });

  const canSave = branchId != null && branchOptions.some((b) => b.id === branchId) && kindOptions.includes(kind as any) && /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{1,2}:\d{2}$/.test(time) && (kind !== "other" || kindNote.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-lg" data-testid="appointment-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarPlus className="w-5 h-5 text-teal-700" />{isEdit ? "تعديل الموعد" : "تحديد موعد"}</DialogTitle>
          {patientName && <DialogDescription>للمريض: <b className="text-slate-800">{patientName}</b> — يصله إشعارٌ بالموعد وقسمه وتذكيرٌ قبله.</DialogDescription>}
        </DialogHeader>
        <div className="grid gap-3">
          {!isEdit && (
            <div className="grid gap-1.5">
              <Label htmlFor="appt-dept">القسم</Label>
              <select id="appt-dept" value={dept} onChange={(e) => { touchedDept.current = true; setDept(e.target.value); }} className="h-10 rounded-md border border-input bg-background px-3 text-sm" data-testid="appt-dept">
                {deptOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="appt-branch">الفرع</Label>
            {branchOptions.length === 0 ? (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="appt-branch-none">
                فرعُ هذا القسم للمريض خارجَ فروعك — يحدّد الموعدَ فرعُه.
              </p>
            ) : (
              <select id="appt-branch" value={branchId ?? ""} disabled={branchOptions.length === 1} onChange={(e) => setBranchId(Number(e.target.value) || null)}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-100 disabled:bg-slate-50" data-testid="appt-branch">
                {branchOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5 min-w-0">
              <Label htmlFor="appt-date">اليوم</Label>
              <Input id="appt-date" type="date" value={date} min={baghdadTodayYmd()} onChange={(e) => setDate(e.target.value)} dir="ltr" data-testid="appt-date" />
            </div>
            <div className="grid gap-1.5 min-w-0">
              <Label htmlFor="appt-time">الساعة</Label>
              <Input id="appt-time" type="time" value={time} step={300} onChange={(e) => setTime(e.target.value)} dir="ltr" data-testid="appt-time" />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="appt-kind">نوع الموعد</Label>
            <select id="appt-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="h-10 rounded-md border border-input bg-background px-3 text-sm" data-testid="appt-kind">
              {kindOptions.map((k) => <option key={k} value={k}>{APPOINTMENT_KIND_LABELS[k]}</option>)}
            </select>
          </div>
          {kind === "other" && (
            <div className="grid gap-1.5">
              <Label htmlFor="appt-kind-note">اكتب نوع الموعد</Label>
              <Input id="appt-kind-note" value={kindNote} maxLength={APPOINTMENT_KIND_NOTE_MAX} onChange={(e) => setKindNote(e.target.value)} placeholder="مثلاً: استلام تقرير" data-testid="appt-kind-note" />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="appt-note">ملاحظة تظهر للمريض <span className="text-muted-foreground font-normal">(اختيارية)</span></Label>
            <Textarea id="appt-note" value={note} maxLength={APPOINTMENT_PATIENT_NOTE_MAX} rows={2} onChange={(e) => setNote(e.target.value)}
              placeholder="مثلاً: احضر الجهاز القديم معك" data-testid="appt-note" />
          </div>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button onClick={() => save.mutate()} disabled={!canSave || save.isPending} className="gap-1.5" data-testid="appt-save">
            {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}{isEdit ? "حفظ التعديل" : "تحديد الموعد"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_TONE: Record<string, string> = {
  scheduled: "bg-teal-50 text-teal-800 border-teal-200",
  attended: "bg-emerald-50 text-emerald-800 border-emerald-200",
  missed: "bg-amber-50 text-amber-800 border-amber-200",
  cancelled: "bg-slate-100 text-slate-600 border-slate-200",
};
export const AppointmentStatusBadge = ({ a }: { a: StaffAppointment }) => (
  <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[a.status] ?? STATUS_TONE.cancelled}`}>{a.statusLabel}</span>
);

/** أزرارُ الحالة للموعد المحدَّد: حضر · لم يحضر · إلغاء بسبب · تعديل. */
export function AppointmentActions({ a, onEdit }: { a: StaffAppointment; onEdit: (a: StaffAppointment) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const setStatus = useMutation({
    mutationFn: (v: { status: string; reason?: string }) => send("POST", `/api/appointments/${a.id}/status`, v),
    onSuccess: (_r, v) => {
      invalidateAppointments(qc, a.patientId);
      setCancelOpen(false); setReason("");
      toast({ title: v.status === "cancelled" ? "أُلغي الموعد" : v.status === "attended" ? "سُجّل الحضور" : "سُجّل عدم الحضور" });
    },
    onError: (e: any) => toast({ title: "لم تُحفظ الحالة", description: e?.message, variant: "destructive" }),
  });
  const busy = setStatus.isPending;
  //  الحضورُ والغيابُ يُصحَّح أحدُهما بالآخر (الخادمُ يقبل التبديل) — فضغطةٌ خاطئة لا تبقى بلا باب (مراجعةُ Codex على #874).
  if (a.status === "attended" || a.status === "missed") {
    const to = a.status === "attended" ? "missed" : "attended";
    return (
      <div className="flex flex-wrap gap-1.5" data-testid={`appt-actions-${a.id}`}>
        <Button size="sm" variant="outline" className={`h-8 gap-1 ${to === "attended" ? "text-emerald-700 border-emerald-200" : "text-amber-700 border-amber-200"}`} disabled={busy}
          onClick={() => setStatus.mutate({ status: to })} data-testid={`appt-correct-${a.id}`}>
          {to === "attended" ? <Check className="w-3.5 h-3.5" /> : <UserX className="w-3.5 h-3.5" />}
          {to === "attended" ? "تصحيح: حضر" : "تصحيح: لم يحضر"}
        </Button>
      </div>
    );
  }
  if (a.status !== "scheduled") return null;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`appt-actions-${a.id}`}>
      <Button size="sm" variant="outline" className="h-8 gap-1 text-emerald-700 border-emerald-200" disabled={busy}
        onClick={() => setStatus.mutate({ status: "attended" })} data-testid={`appt-attended-${a.id}`}><Check className="w-3.5 h-3.5" />حضر</Button>
      <Button size="sm" variant="outline" className="h-8 gap-1 text-amber-700 border-amber-200" disabled={busy}
        onClick={() => setStatus.mutate({ status: "missed" })} data-testid={`appt-missed-${a.id}`}><UserX className="w-3.5 h-3.5" />لم يحضر</Button>
      <Button size="sm" variant="outline" className="h-8 gap-1" disabled={busy} onClick={() => onEdit(a)} data-testid={`appt-edit-${a.id}`}><Pencil className="w-3.5 h-3.5" />تعديل</Button>
      <Button size="sm" variant="outline" className="h-8 gap-1 text-red-700 border-red-200" disabled={busy}
        onClick={() => setCancelOpen(true)} data-testid={`appt-cancel-${a.id}`}><X className="w-3.5 h-3.5" />إلغاء</Button>
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle>إلغاء الموعد</DialogTitle>
            <DialogDescription>{a.title} — {a.weekday} <span dir="ltr">{a.day}</span> الساعة {a.time12}. يصل المريضَ إشعارُ الإلغاء (والسببُ لا يظهر له).</DialogDescription>
          </DialogHeader>
          <Textarea value={reason} maxLength={APPOINTMENT_REASON_MAX} rows={3} onChange={(e) => setReason(e.target.value)} placeholder="سبب الإلغاء (إلزامي)" data-testid="appt-cancel-reason" />
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setCancelOpen(false)}>رجوع</Button>
            <Button variant="destructive" disabled={!reason.trim() || busy} onClick={() => setStatus.mutate({ status: "cancelled", reason: reason.trim() })} data-testid="appt-cancel-confirm">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}إلغاء الموعد
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
