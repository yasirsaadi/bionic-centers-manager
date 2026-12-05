// **التحكّمُ بتذكيرات المواعيد** (طلبُ المالك ٢٠٢٦-١٢-٠٥، §4.iu): للاستقبال ومدير الفرع والمسؤول.
//   • «إعدادات التذكير» — لمريضٍ بمواعيده القادمة كلِّها: الافتراضيّ (قبل الموعد بيومٍ 7:00 مساءً وفي يومه 8:00 صباحاً) أو مخصّصٌ أو بلا تذكير.
//   • «تذكيرات هذا الموعد» — لموعدٍ بعينه يغلب إعدادَ المريض: كإعداد المريض · مخصّص (ومنه تاريخٌ وساعةٌ بعينهما) · بلا تذكير.
// القاعدةُ والمعاينةُ من `shared/appointment_reminders.ts` نفسِه الذي يحرس به الخادمُ الحفظَ ويُطلق به المشغّلُ التذكير.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, BellRing, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { baghdadParts } from "@shared/patient_portal";
import {
  DEFAULT_REMINDER_RULES, REMINDER_DAYS_MAX, REMINDER_RULES_MAX, REMINDER_SOURCE_LABELS, appointmentReminderRuleIssue, parseReminderRules,
  reminderDaysOptionLabel, reminderMomentLabel, reminderOverrideKeys, reminderPlan, reminderRuleLabel, type ReminderRule,
} from "@shared/appointment_reminders";
import { invalidateAppointments, type AppointmentReminders, type StaffAppointment } from "./AppointmentDialog";

export type { AppointmentReminders };

async function put(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, { method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let d: any = null;
  try { d = await r.json(); } catch { /* */ }
  if (!r.ok) throw new Error(d?.message || "تعذّر الحفظ");
  return d;
}

const reminderSettingsKey = (patientId: number) => ["/api/patients", patientId, "reminder-settings"];

/** شارةٌ صغيرة على الموعد: «تذكيرٌ مخصّص» أو «بلا تذكير» (وما يرث الافتراضيّ بلا شارة). */
export function AppointmentReminderBadge({ a }: { a: StaffAppointment }) {
  const r = a.reminders;
  if (!r || a.status !== "scheduled") return null;
  if (r.off) {
    return <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600" data-testid={`appt-reminder-badge-${a.id}`}>
      <BellOff className="w-3 h-3" />{REMINDER_SOURCE_LABELS.none}</span>;
  }
  if (r.source === "default") return null;
  return <span className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-800" data-testid={`appt-reminder-badge-${a.id}`}>
    <BellRing className="w-3 h-3" />{REMINDER_SOURCE_LABELS.custom}</span>;
}

type Draft = { id: number; kind: "offset" | "at"; daysBefore: number; time: string; date: string; atTime: string };
let seq = 1;
const draftOf = (r: ReminderRule): Draft => r.kind === "offset"
  ? { id: seq++, kind: "offset", daysBefore: r.daysBefore, time: r.time, date: "", atTime: "09:00" }
  : { id: seq++, kind: "at", daysBefore: 1, time: "19:00", date: r.at.slice(0, 10), atTime: r.at.slice(11, 16) };
const ruleOf = (d: Draft): unknown => d.kind === "offset" ? { kind: "offset", daysBefore: d.daysBefore, time: d.time } : { kind: "at", at: `${d.date}T${d.atTime}` };

/** محرّرُ القواعد: سطرٌ لكلّ تذكير (الأيّامُ والساعة، أو التاريخُ والساعة لموعدٍ بعينه)، خمسةٌ على الأكثر. */
function RulesEditor({ drafts, setDrafts, allowAt, defaultDate }: {
  drafts: Draft[]; setDrafts: (d: Draft[]) => void; allowAt: boolean; defaultDate?: string;
}) {
  const set = (id: number, patch: Partial<Draft>) => setDrafts(drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  return (
    <div className="grid gap-2" data-testid="reminder-rules">
      {drafts.length === 0 && <p className="text-xs text-muted-foreground">لا تذكير — أضف واحداً.</p>}
      {drafts.map((d, i) => (
        <div key={d.id} className="rounded-lg border border-slate-200 bg-white p-2 grid gap-2" data-testid={`reminder-rule-${i}`}>
          <div className="flex flex-wrap items-center gap-2">
            {allowAt && (
              <select value={d.kind} onChange={(e) => set(d.id, { kind: e.target.value as Draft["kind"], date: d.date || defaultDate || "" })}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm" aria-label="نوع التذكير" data-testid={`reminder-kind-${i}`}>
                <option value="offset">قبل الموعد بأيّام</option>
                <option value="at">تاريخ وساعة محدّدان</option>
              </select>
            )}
            {d.kind === "offset" ? (
              <>
                <select value={d.daysBefore} onChange={(e) => set(d.id, { daysBefore: Number(e.target.value) })}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm min-w-0" aria-label="اليوم" data-testid={`reminder-days-${i}`}>
                  {Array.from({ length: REMINDER_DAYS_MAX + 1 }, (_, n) => <option key={n} value={n}>{reminderDaysOptionLabel(n)}</option>)}
                </select>
                <span className="text-sm text-slate-600">الساعة</span>
                <Input type="time" value={d.time} step={300} onChange={(e) => set(d.id, { time: e.target.value })} dir="ltr" className="h-9 w-28" data-testid={`reminder-time-${i}`} />
              </>
            ) : (
              <>
                <Input type="date" value={d.date} onChange={(e) => set(d.id, { date: e.target.value })} dir="ltr" className="h-9 w-40" data-testid={`reminder-date-${i}`} />
                <Input type="time" value={d.atTime} step={300} onChange={(e) => set(d.id, { atTime: e.target.value })} dir="ltr" className="h-9 w-28" data-testid={`reminder-at-time-${i}`} />
              </>
            )}
            <Button type="button" size="sm" variant="ghost" className="h-9 px-2 text-red-700 ms-auto" onClick={() => setDrafts(drafts.filter((x) => x.id !== d.id))}
              aria-label="حذف التذكير" data-testid={`reminder-remove-${i}`}><Trash2 className="w-4 h-4" /></Button>
          </div>
        </div>
      ))}
      {drafts.length < REMINDER_RULES_MAX && (
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1 justify-self-start" data-testid="reminder-add"
          onClick={() => setDrafts([...drafts, { id: seq++, kind: "offset", daysBefore: 1, time: "19:00", date: defaultDate ?? "", atTime: "09:00" }])}>
          <Plus className="w-3.5 h-3.5" />إضافة تذكير
        </Button>
      )}
    </div>
  );
}

function parseDrafts(drafts: Draft[], allowAt: boolean) {
  return parseReminderRules(drafts.map(ruleOf), { allowAt });
}

/** معاينةُ متى يصل كلُّ تذكيرٍ للموعد القادم — بالقاعدة نفسِها التي يُطلق بها الخادم. */
function Preview({ rules, appointment, sentKeys }: { rules: ReminderRule[]; appointment: { scheduledAt: string; title: string; weekday: string; day: string; time12: string } | null; sentKeys?: string[] }) {
  if (!appointment) return <p className="text-xs text-muted-foreground" data-testid="reminder-preview">لا موعدَ قادم الآن — يُطبَّق الإعدادُ على كلّ موعدٍ يُحدَّد.</p>;
  const at = new Date(appointment.scheduledAt);
  const plan = reminderPlan(rules, at);
  const now = Date.now();
  return (
    <div className="rounded-lg border border-teal-100 bg-teal-50/50 p-2 text-sm grid gap-1" data-testid="reminder-preview">
      <div className="font-semibold text-slate-800">الموعد القادم: {appointment.title} — {appointment.weekday} <span dir="ltr">{appointment.day}</span> {appointment.time12}</div>
      {plan.length === 0 ? <div className="text-slate-600">لا يصله أيُّ تذكير.</div> : plan.map((p) => {
        const sent = sentKeys?.includes(p.key);
        const past = p.at.getTime() <= now;
        return (
          <div key={p.key} className="flex flex-wrap items-center gap-2 text-slate-700">
            <BellRing className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            <span>{reminderMomentLabel(p.at)}</span>
            {sent ? <span className="text-xs text-emerald-700">أُرسل</span> : past ? <span className="text-xs text-muted-foreground">فات — لا يُرسَل</span> : null}
          </div>
        );
      })}
      {rules.length > plan.length && <div className="text-xs text-amber-700">تذكيرٌ يقع بعد هذا الموعد لا يُرسَل له.</div>}
    </div>
  );
}

type Mode = "default" | "custom" | "off";

/** **«إعدادات التذكير» لمريض** — لمواعيده القادمة كلِّها (وما خُصّص لموعدٍ بعينه يغلبه). */
export function PatientReminderSettingsDialog({ open, onOpenChange, patientId, patientName }: {
  open: boolean; onOpenChange: (v: boolean) => void; patientId: number; patientName?: string | null;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const q = useQuery<{
    mode: Mode; rules: ReminderRule[] | null; defaults: ReminderRule[]; updatedByName: string | null; updatedAt: string | null;
    upcoming: (StaffAppointment & { reminders: AppointmentReminders; sentKeys: string[] })[];
  }>({
    queryKey: reminderSettingsKey(patientId),
    enabled: open,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/reminder-settings`, { credentials: "include" });
      if (!r.ok) throw new Error("تعذّر القراءة");
      return r.json();
    },
  });
  const [mode, setMode] = useState<Mode>("default");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  useEffect(() => {
    if (!open || !q.data) return;
    setMode(q.data.mode);
    setDrafts((q.data.rules ?? DEFAULT_REMINDER_RULES).map(draftOf));
  }, [open, q.data]);
  const parsed = useMemo(() => parseDrafts(drafts, false), [drafts]);
  const effective: ReminderRule[] = mode === "off" ? [] : mode === "default" ? [...DEFAULT_REMINDER_RULES] : ("rules" in parsed ? parsed.rules : []);
  //  الموعدُ القادم الذي يرث إعدادَ المريض (المخصَّصُ لموعده لا يتأثّر).
  const next = (q.data?.upcoming ?? []).find((u) => u.reminders?.mode === "inherit") ?? null;
  const overridden = (q.data?.upcoming ?? []).filter((u) => u.reminders?.mode !== "inherit").length;
  const save = useMutation({
    mutationFn: () => put(`/api/patients/${patientId}/reminder-settings`, mode === "custom" ? { mode, rules: "rules" in parsed ? parsed.rules : [] } : { mode }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: reminderSettingsKey(patientId) });
      invalidateAppointments(qc, patientId);
      toast({ title: "حُفظت إعدادات التذكير" });
      onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "لم تُحفظ", description: e?.message, variant: "destructive" }),
  });
  const error = mode === "custom" ? ("error" in parsed ? parsed.error : drafts.length === 0 ? "أضف تذكيراً واحداً على الأقلّ، أو اختر «بلا تذكير»" : null) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="reminder-settings-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><BellRing className="w-5 h-5 text-teal-700" />إعدادات التذكير</DialogTitle>
          <DialogDescription>
            {patientName ? <>للمريض: <b className="text-slate-800">{patientName}</b> — </> : null}
            تذكيراتُ مواعيده القادمة كلِّها على تطبيقه (بتوقيت بغداد).
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (
          <div className="grid gap-3">
            <div className="grid gap-1.5" role="radiogroup" aria-label="التذكير">
              {([["default", "الافتراضيّ — قبل الموعد بيومٍ 7:00 مساءً، وفي يومه 8:00 صباحاً"], ["custom", "مخصّص — أختار العدد والأيّام والساعات"], ["off", "بلا تذكير"]] as [Mode, string][]).map(([v, label]) => (
                <label key={v} className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer text-sm ${mode === v ? "border-teal-400 bg-teal-50" : "border-slate-200 bg-white"}`}>
                  <input type="radio" name="reminder-mode" className="mt-1" checked={mode === v} onChange={() => { setMode(v); if (v === "custom" && drafts.length === 0) setDrafts(DEFAULT_REMINDER_RULES.map(draftOf)); }}
                    data-testid={`reminder-mode-${v}`} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            {mode === "custom" && (
              <>
                <RulesEditor drafts={drafts} setDrafts={setDrafts} allowAt={false} />
                <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 justify-self-start" onClick={() => setDrafts(DEFAULT_REMINDER_RULES.map(draftOf))} data-testid="reminder-reset">
                  <RotateCcw className="w-3.5 h-3.5" />الافتراضيّ
                </Button>
              </>
            )}
            {error && <p className="text-sm text-red-700" data-testid="reminder-error">{error}</p>}
            <Preview rules={effective} appointment={next} sentKeys={next?.sentKeys} />
            {overridden > 0 && <p className="text-xs text-violet-800">{overridden === 1 ? "موعدٌ قادم له" : `${overridden} مواعيد قادمة لها`} تذكيراتٌ خاصّة به لا يغيّرها هذا الإعداد.</p>}
            {q.data?.updatedAt && <p className="text-xs text-muted-foreground">آخر تغيير: {q.data.updatedByName ?? "—"} — <span dir="ltr">{baghdadParts(new Date(q.data.updatedAt)).ymd}</span></p>}
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button onClick={() => save.mutate()} disabled={!q.data || !!error || save.isPending} className="gap-1.5" data-testid="reminder-settings-save">
            {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}حفظ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ApptMode = "inherit" | "custom" | "none";

/** **«تذكيرات هذا الموعد»** — يغلب إعدادَ المريض لهذا الموعد وحده. */
export function AppointmentRemindersDialog({ open, onOpenChange, a }: { open: boolean; onOpenChange: (v: boolean) => void; a: StaffAppointment }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const r = a.reminders;
  const [mode, setMode] = useState<ApptMode>("inherit");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const at = useMemo(() => new Date(a.scheduledAt), [a.scheduledAt]);
  //  ما كان محفوظاً في تخصيص الموعد: تذكيرٌ بتاريخٍ مضى (أُرسل) يبقى ولا يمنع الحفظ — كالخادم.
  const kept = useMemo(() => reminderOverrideKeys(r?.mode === "custom" ? r.rules : null), [r]);
  useEffect(() => {
    if (!open) return;
    setMode(r?.mode ?? "inherit");
    if (r?.mode === "custom" && r.rules) setDrafts(r.rules.map(draftOf));
    else {
      //  البدايةُ من القائمة النافذة بلا ما لا يقبله هذا الموعد (تذكيرٌ يقع بعده أو معه) — فلا يُعرض «حفظ» لما يرفضه الخادم.
      const start = (r?.effective?.length ? r.effective : DEFAULT_REMINDER_RULES).filter((x) => !appointmentReminderRuleIssue(x, at, new Date()));
      setDrafts(start.map(draftOf));
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = useMemo(() => parseDrafts(drafts, true), [drafts]);
  //  «كإعداد المريض»: ما يرثه الموعدُ من إعداد المريض (من الخادم) أيّاً كان وضعُه الآن.
  const inherited: ReminderRule[] | null = r?.patientEffective ?? (r?.mode === "inherit" ? r.effective : null);
  const effective: ReminderRule[] = mode === "none" ? [] : mode === "inherit" ? (inherited ?? []) : ("rules" in parsed ? parsed.rules : []);
  const save = useMutation({
    mutationFn: () => put(`/api/appointments/${a.id}/reminders`, mode === "custom" ? { mode, rules: "rules" in parsed ? parsed.rules : [] } : { mode }),
    onSuccess: () => {
      invalidateAppointments(qc, a.patientId);
      qc.invalidateQueries({ queryKey: reminderSettingsKey(a.patientId) });
      toast({ title: "حُفظت تذكيرات الموعد" });
      onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "لم تُحفظ", description: e?.message, variant: "destructive" }),
  });
  //  الحارسُ نفسُه الذي يردّ به الخادم (`appointmentReminderRuleIssue`): ما يقع بعد الموعد أو معه، والتاريخُ الذي مضى — يُكتب هنا ويعطّل «حفظ».
  const error = mode === "custom"
    ? ("error" in parsed ? parsed.error : drafts.length === 0 ? "أضف تذكيراً واحداً على الأقلّ، أو اختر «بلا تذكير»"
      : parsed.rules.map((x) => appointmentReminderRuleIssue(x, at, new Date(), kept)).find(Boolean) ?? null)
    : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-lg max-h-[90dvh] overflow-y-auto" data-testid="appointment-reminders-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><BellRing className="w-5 h-5 text-teal-700" />تذكيرات هذا الموعد</DialogTitle>
          <DialogDescription>{a.title} — {a.weekday} <span dir="ltr">{a.day}</span> {a.time12}{a.patientName ? ` · ${a.patientName}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5" role="radiogroup" aria-label="تذكيرات الموعد">
            {([["inherit", "كإعداد المريض"], ["custom", "مخصّص لهذا الموعد"], ["none", "بلا تذكير لهذا الموعد"]] as [ApptMode, string][]).map(([v, label]) => (
              <label key={v} className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer text-sm ${mode === v ? "border-teal-400 bg-teal-50" : "border-slate-200 bg-white"}`}>
                <input type="radio" name={`appt-reminder-mode-${a.id}`} className="mt-1" checked={mode === v} onChange={() => setMode(v)} data-testid={`appt-reminder-mode-${v}`} />
                <span>{label}{v === "inherit" && inherited ? ` — ${inherited.length ? inherited.map(reminderRuleLabel).join("، ") : "بلا تذكير"}` : ""}</span>
              </label>
            ))}
          </div>
          {mode === "custom" && <RulesEditor drafts={drafts} setDrafts={setDrafts} allowAt defaultDate={a.day} />}
          {error && <p className="text-sm text-red-700" data-testid="reminder-error">{error}</p>}
          {(mode !== "inherit" || inherited) && <Preview rules={effective} appointment={a} sentKeys={r?.sentKeys} />}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button onClick={() => save.mutate()} disabled={!!error || save.isPending} className="gap-1.5" data-testid="appt-reminders-save">
            {save.isPending && <Loader2 className="w-4 h-4 animate-spin" />}حفظ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/** زرُّ «تذكيرات» بجانب أزرار الموعد المحدَّد — يفتح «تذكيرات هذا الموعد». */
export function AppointmentReminderButton({ a }: { a: StaffAppointment }) {
  const [open, setOpen] = useState(false);
  if (a.status !== "scheduled" || !a.reminders) return null;
  return (
    <>
      <Button size="sm" variant="outline" className="h-8 gap-1 text-violet-800 border-violet-200" onClick={() => setOpen(true)} data-testid={`appt-reminders-${a.id}`}>
        <BellRing className="w-3.5 h-3.5" />تذكيرات هذا الموعد
      </Button>
      {open && <AppointmentRemindersDialog open onOpenChange={setOpen} a={a} />}
    </>
  );
}
