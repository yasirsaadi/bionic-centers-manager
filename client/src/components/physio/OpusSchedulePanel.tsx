// **«جدول الأجهزة» في الخطّة المقترحة** (مراجعةُ Codex على #867): موانعُ الجدول والجهاز المساعد قبل الاعتماد — دوريٌّ لا يتّسع للزيارات،
// زيارةٌ أطولُ من مدّة الجلسة، تباعدٌ أقصرُ من البروتوكول، جهازٌ مساعد بلا سببٍ خاصٍّ بالمريض أو بلا شرطٍ لإعادة النظر — يصحّحها المعتمِدُ هنا
// بلا إعادةٍ إلى Bionic AI: الدقائقُ، والعددُ، و«يُكمَل بعد الزيارات» للموجات الصادمة وحدها، والسببُ والشرط، أو إزالةُ الجهاز.
// والخادمُ يعيد البوّاباتِ كلَّها بعد الحفظ (`/opus-proposal/constraint-fix` بـ`deviceSchedule`) وقبل الاعتماد تحت القفل.
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { opusPost } from "@/lib/opus_agent";
import { snapLineKey } from "@shared/physio_device_variant";

export interface ScheduleCheck {
  /** §4.jk — `blocking: false` تنبيهٌ لا يحجب الاعتماد (الجدولُ والجهازُ المساعد)؛ وجرعةُ التمرين مانعةٌ كما كانت. */
  issues: { code: string; target: string | null; reasonAr: string; blocking?: boolean }[];
  devices: { deviceCode: string; variantKey?: string; nameAr: string; use: "core" | "adjunct"; minutes: number | null; everyDays: number | null; times: number | null;
    afterBlock: boolean; reasonAr: string | null; reassessAr: string | null; visitsFrom?: number | null; visitsTo?: number | null }[];
  /** §4.ia التكملة ٤ — عددُ الزيارات ونطاقُ كلّ مرحلة، ليكتب المعتمِدُ نطاقَ الجهاز بالزيارات. */
  totalSessions?: number | null;
  phases?: { position: number; nameAr: string; sessionFrom: number | null; sessionTo: number | null }[];
  /** §4.ib — تمارينُ المانع بجرعتها كما هي ونصُّ البطاقة للعلم — يكتب المعتمِدُ جرعةَ الزيارة وتكرارَ البيت منفصلين. */
  exercises?: { phase: number; exerciseId: number; nameAr: string; sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null;
    doseText: string | null; structured?: boolean; visitNote: string | null; home: { timesPerDay: number | null; daysPerWeek: number | null; noteAr: string | null } | null }[];
}
type ExDraft = { sets?: string; reps?: string; hold?: string; rest?: string; visitNote?: string; noHome?: boolean; times?: string; days?: string; homeNote?: string };
const RANGE_CODES = ["device_range_conflict", "device_range_unresolved", "device_range_invalid"];

export const scheduleBlocksApproval = (s: ScheduleCheck | null | undefined): boolean => Boolean(s && s.issues.some((i) => i.blocking !== false));

type Draft = { minutes?: string; times?: string; afterBlock?: boolean; reasonAr?: string; reassessAr?: string; remove?: boolean; visitsFrom?: string; visitsTo?: string };
const SHOCKWAVE = "shockwaves";
const intOrNull = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

export function OpusSchedulePanel({ planId, check, agentJobId, proposalHash, onChanged }: {
  planId: number; check: ScheduleCheck; agentJobId: number | null; proposalHash: string | null; onChanged: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  //  §4.is — المسوّدةُ **بالسطر** (`snapLineKey`): استعمالان للجهاز نفسِه سطران مستقلّان.
  const set = (lineKey: string, patch: Draft) => setDraft((s) => ({ ...s, [lineKey]: { ...s[lineKey], ...patch } }));
  const [exDraft, setExDraft] = useState<Record<string, ExDraft>>({});
  const setEx = (key: string, patch: ExDraft) => setExDraft((s) => ({ ...s, [key]: { ...s[key], ...patch } }));
  const exKey = (x: { phase: number; exerciseId: number }) => `${x.phase}:${x.exerciseId}`;
  const fix = useMutation({
    mutationFn: () => opusPost<{ blocking: { code: string }[] }>(`/api/physio/plans/${planId}/opus-proposal/constraint-fix`, {
      agentJobId, proposalHash,
      deviceSchedule: Object.entries(draft).flatMap(([lineKey, d]) => {
        const line = check.devices.find((x) => snapLineKey(x) === lineKey);
        return line ? [{ line, d }] : [];
      }).map(({ line, d }) => {
        const id: Record<string, unknown> = { deviceCode: line.deviceCode, ...(line.variantKey ? { variantKey: line.variantKey } : {}) };
        if (d.remove) return { ...id, remove: true };
        const o: Record<string, unknown> = { ...id };
        const m = intOrNull(d.minutes); if (d.minutes !== undefined && m !== null) o.minutes = m;
        const t = intOrNull(d.times); if (d.times !== undefined && t !== null) o.times = t;
        if (d.afterBlock !== undefined) o.afterBlock = d.afterBlock;
        //  فارغٌ = بلا حدّ (أوّلُ الخطّة أو آخرُها) — يُرسَل `null` صراحةً.
        for (const k of ["visitsFrom", "visitsTo"] as const) if (d[k] !== undefined) o[k] = d[k]!.trim() === "" ? null : intOrNull(d[k]);
        if (d.reasonAr !== undefined && d.reasonAr.trim()) o.reasonAr = d.reasonAr;
        if (d.reassessAr !== undefined && d.reassessAr.trim()) o.reassessAr = d.reassessAr;
        return o;
      }).filter((o) => Object.keys(o).some((k) => k !== "deviceCode" && k !== "variantKey")),
      //  §4.ib — القرارُ المنظّم كاملاً لكلّ تمرينٍ لُمس: الأرقامُ (فارغٌ = رقمُ البطاقة) وملاحظةُ الزيارة، والبيتُ أو «لا بيت».
      exerciseDose: (check.exercises ?? []).filter((x) => exDraft[exKey(x)]).map((x) => {
        const d = exDraft[exKey(x)];
        const num = (v: string | undefined, cur: number | null) => (v === undefined ? cur : intOrNull(v));
        return { phase: x.phase, exerciseId: x.exerciseId, sets: num(d.sets, x.sets), reps: num(d.reps, x.reps), holdSeconds: num(d.hold, x.holdSeconds),
          restSeconds: num(d.rest, x.restSeconds), visitNote: d.visitNote ?? x.visitNote ?? null,
          home: (d.noHome ?? Boolean(x.structured && x.home === null)) ? null : { timesPerDay: num(d.times, x.home?.timesPerDay ?? null), daysPerWeek: num(d.days, x.home?.daysPerWeek ?? null), noteAr: d.homeNote ?? x.home?.noteAr ?? null } };
      }),
    }),
    onSuccess: () => { setDraft({}); setExDraft({}); onChanged(); toast({ title: "حُفظ تصحيحُ الجدول وأُعيد الفحص" }); },
    onError: (e: any) => { onChanged(); toast({ title: "لم يُحفظ التصحيح", description: e.message, variant: "destructive" }); },
  });
  if (!check.issues.length) return null;
  const byDevice = new Map<string, string[]>();
  const general: string[] = [];
  for (const i of check.issues) {
    const code = /^device:(.+)$/.exec(i.target ?? "")?.[1];
    if (code) byDevice.set(code, [...(byDevice.get(code) ?? []), i.code]);
    //  §4.ib — مانعُ جرعة التمرين يُصحَّح في محرّره أدناه، لا بدقائق كلّ جهاز.
    else if (!/^exercise:/.test(i.target ?? "")) general.push(i.reasonAr);
  }
  //  زيارةٌ أطولُ من الجلسة: الدقائقُ لكلّ جهاز؛ وإلّا الأجهزةُ المعنيّة وحدها.
  const minutesFor = general.length > 0;
  const shown = check.devices.filter((d) => byDevice.has(snapLineKey(d)) || minutesFor);
  const dirty = Object.values(draft).some((d) => Object.keys(d).length > 0) || Object.values(exDraft).some((d) => Object.keys(d).length > 0);
  const exercises = check.exercises ?? [];
  const blocks = scheduleBlocksApproval(check);

  return (
    <section className={`rounded-md border-2 ${blocks ? "border-red-400 bg-red-50/60" : "border-amber-300 bg-amber-50/60"} p-2.5 space-y-2.5 min-w-0`} data-testid="opus-schedule">
      <h3 className="m-0 text-sm font-bold text-red-950 flex items-center gap-1.5" data-testid={blocks ? "opus-schedule-blocks" : "opus-schedule-warns"}><CalendarClock className="w-4 h-4" /> {blocks
        ? "جدول الأجهزة وجرعة التمارين — يمنع الاعتمادَ حتى يُصحَّح"
        : "جدول الأجهزة — تنبيه: يمكنك الاعتمادُ كما هو، أو صحّحه هنا"}</h3>
      <ul className="m-0 ps-4 text-sm text-red-950 space-y-0.5" data-testid="opus-schedule-issues">
        {check.issues.map((i, k) => <li key={k}>{i.reasonAr}</li>)}
      </ul>
      {shown.map((d) => {
        const lk = snapLineKey(d);
        const codes = byDevice.get(lk) ?? [];
        const dr = draft[lk] ?? {};
        const periodic = Boolean(d.everyDays);
        return (
          <div key={lk} className="rounded border border-red-300 bg-white p-2 space-y-1.5 min-w-0" data-testid={`opus-schedule-device-${lk}`}>
            <div className="text-sm font-semibold text-red-900">{d.nameAr}{d.use === "adjunct" ? " — مساعد" : ""}</div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={Boolean(dr.remove)} data-testid={`opus-schedule-remove-${lk}`} onCheckedChange={(v) => set(lk, { remove: Boolean(v) })} />
              أزِل هذا الجهاز من الخطّة
            </label>
            {!dr.remove && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {minutesFor && (
                  <label className="text-xs text-slate-700 space-y-0.5">
                    <span>الدقائق في الزيارة (الآن: {d.minutes ?? "غيرُ محدّدة"})</span>
                    <Input inputMode="numeric" className="h-8 text-sm" data-testid={`opus-schedule-minutes-${lk}`}
                      value={dr.minutes ?? ""} onChange={(e) => set(lk, { minutes: e.target.value })} />
                  </label>
                )}
                {periodic && (
                  <label className="text-xs text-slate-700 space-y-0.5">
                    <span>عددُ المرّات (الآن: {d.times ?? "—"} · كلَّ {d.everyDays} أيّام)</span>
                    <Input inputMode="numeric" className="h-8 text-sm" data-testid={`opus-schedule-times-${lk}`}
                      value={dr.times ?? ""} onChange={(e) => set(lk, { times: e.target.value })} />
                  </label>
                )}
                {periodic && d.deviceCode === SHOCKWAVE && (
                  <label className="flex items-center gap-2 text-sm cursor-pointer sm:col-span-2">
                    <Checkbox checked={dr.afterBlock ?? d.afterBlock} data-testid={`opus-schedule-after-${lk}`}
                      onCheckedChange={(v) => set(lk, { afterBlock: Boolean(v) })} />
                    يُكمَل ما لا يتّسع بعد انتهاء الزيارات
                  </label>
                )}
                {codes.some((c) => RANGE_CODES.includes(c)) && (
                  <div className="sm:col-span-2 space-y-1" data-testid={`opus-schedule-range-${lk}`}>
                    <div className="text-xs text-slate-700">نطاقُ الاستعمال بالزيارات (الآن: <bdi dir="ltr">{d.visitsFrom ?? 1}–{d.visitsTo ?? check.totalSessions ?? "؟"}</bdi>) — فارغٌ = من أوّل الخطّة أو إلى آخرها</div>
                    {(check.phases ?? []).length > 0 && (
                      <div className="text-[11px] text-slate-600">المراحل: {(check.phases ?? []).map((p) => <span key={p.position} className="me-2">{p.position}: <bdi dir="ltr">{p.sessionFrom ?? "؟"}–{p.sessionTo ?? "؟"}</bdi></span>)}</div>
                    )}
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-slate-700 flex items-center gap-1">من
                        <Input inputMode="numeric" className="h-8 w-20 text-sm" data-testid={`opus-schedule-from-${lk}`}
                          value={dr.visitsFrom ?? (d.visitsFrom != null ? String(d.visitsFrom) : "")} onChange={(e) => set(lk, { visitsFrom: e.target.value })} />
                      </label>
                      <label className="text-xs text-slate-700 flex items-center gap-1">إلى
                        <Input inputMode="numeric" className="h-8 w-20 text-sm" data-testid={`opus-schedule-to-${lk}`}
                          value={dr.visitsTo ?? (d.visitsTo != null ? String(d.visitsTo) : "")} onChange={(e) => set(lk, { visitsTo: e.target.value })} />
                      </label>
                    </div>
                  </div>
                )}
                {((d.use === "adjunct" && codes.includes("adjunct_reason_missing")) || codes.some((c) => RANGE_CODES.includes(c) && c !== "device_range_invalid")) && (
                  <label className="text-xs text-slate-700 space-y-0.5 sm:col-span-2">
                    <span>سببُه لهذا المريض{codes.some((c) => RANGE_CODES.includes(c)) ? " — أو صحّح النصَّ ليوافق النطاق" : ""}</span>
                    <Textarea dir="rtl" rows={2} className="text-sm" data-testid={`opus-schedule-reason-${lk}`}
                      value={dr.reasonAr ?? d.reasonAr ?? ""} onChange={(e) => set(lk, { reasonAr: e.target.value })} />
                  </label>
                )}
                {d.use === "adjunct" && codes.includes("adjunct_reassess_missing") && (
                  <label className="text-xs text-slate-700 space-y-0.5 sm:col-span-2">
                    <span>متى يُعاد النظرُ فيه</span>
                    <Textarea dir="rtl" rows={2} className="text-sm" data-testid={`opus-schedule-reassess-${lk}`}
                      value={dr.reassessAr ?? d.reassessAr ?? ""} onChange={(e) => set(lk, { reassessAr: e.target.value })} />
                  </label>
                )}
              </div>
            )}
          </div>
        );
      })}
      {exercises.map((x) => {
        const k = exKey(x); const d = exDraft[k] ?? {};
        //  قرارُ «لا بيت» القائم يبقى ما لم يغيّره المعتمِد (مراجعةُ Codex على #872) — وإلّا صار بيتاً بلا عددٍ فمانعاً ثانياً.
        const noHome = d.noHome ?? Boolean(x.structured && x.home === null);
        const field = (label: string, key: keyof ExDraft, cur: number | null, id: string) => (
          <label className="text-xs text-slate-700 space-y-0.5">
            <span>{label}</span>
            <Input inputMode="numeric" className="h-8 text-sm" data-testid={`opus-dose-${id}-${k}`} value={(d[key] as string | undefined) ?? (cur == null ? "" : String(cur))}
              onChange={(e) => setEx(k, { [key]: e.target.value } as ExDraft)} />
          </label>
        );
        return (
          <div key={k} className="rounded border border-red-300 bg-white p-2 space-y-1.5 min-w-0" data-testid={`opus-dose-exercise-${k}`}>
            <div className="text-sm font-semibold text-red-900">{x.nameAr} — المرحلة {x.phase}</div>
            {check.issues.filter((i) => i.target === `exercise:${x.phase}:${x.exerciseId}`).map((i, n) => (
              <div key={n} className="text-xs text-red-800" data-testid={`opus-dose-reason-${k}`}>{i.reasonAr}</div>
            ))}
            {x.doseText && <div className="text-xs text-slate-600" dir="auto">نصُّ الجرعة الآن: «{x.doseText}»</div>}
            <div className="text-xs font-semibold text-slate-800">جرعةُ الزيارة في المركز</div>
            <div className="grid gap-1.5 grid-cols-2 sm:grid-cols-4">
              {field("المجموعات", "sets", x.sets, "sets")}{field("التكرار", "reps", x.reps, "reps")}{field("الثبات (ث)", "hold", x.holdSeconds, "hold")}{field("الراحة (ث)", "rest", x.restSeconds, "rest")}
            </div>
            <label className="text-xs text-slate-700 space-y-0.5 block">
              <span>ملاحظةُ الزيارة (بلا «يومياً» ولا «في البيت»)</span>
              <Input className="h-8 text-sm" data-testid={`opus-dose-visit-note-${k}`} value={d.visitNote ?? x.visitNote ?? ""} onChange={(e) => setEx(k, { visitNote: e.target.value })} />
            </label>
            <div className="text-xs font-semibold text-slate-800">تكرارُه في البيت</div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={noHome} data-testid={`opus-dose-no-home-${k}`} onCheckedChange={(v) => setEx(k, { noHome: Boolean(v) })} />
              لا بيتَ لهذا التمرين
            </label>
            {!noHome && (
              <div className="grid gap-1.5 grid-cols-2 sm:grid-cols-3">
                {field("مرّات في اليوم", "times", x.home?.timesPerDay ?? null, "times")}{field("أيّام في الأسبوع", "days", x.home?.daysPerWeek ?? null, "days")}
                <label className="text-xs text-slate-700 space-y-0.5 col-span-2 sm:col-span-1">
                  <span>ملاحظةُ البيت</span>
                  <Input className="h-8 text-sm" data-testid={`opus-dose-home-note-${k}`} value={d.homeNote ?? x.home?.noteAr ?? ""} onChange={(e) => setEx(k, { homeNote: e.target.value })} />
                </label>
              </div>
            )}
          </div>
        );
      })}
      <Button size="sm" disabled={!dirty || fix.isPending} onClick={() => fix.mutate()} data-testid="opus-schedule-save">
        {fix.isPending ? "يُحفظ ويُعاد الفحص…" : "حفظ تصحيح الجدول وإعادة الفحص"}
      </Button>
    </section>
  );
}
