// **«تعديل سريع» لخطّة Bionic AI المعتمَدة** (§4.iw الجزء ٣ — قرارُ المالك ٢٠٢٦-١٢-٠٥: «قابلةٌ للتعديل والحذف والإضافة»).
//
// على هيئة الخطّة المختصرة نفسِها: جهازاً جهازاً بعدد جلساته ودقائقه (يُغيَّران أو يُحذف الجهاز أو يُضاف من أجهزة الفرع)، ثمّ التمارين
// مرحلةً مرحلة بجرعتها (تُغيَّر أو تُحذف أو تُضاف من بطاقات المكتبة). للمعتمِد ولأخصائيّ فرع الخطّة (`canEditOpusPlan`).
// «احفظ» يراجع البوّاباتِ في الخادم ثمّ يحفظ في ضغطةٍ واحدة — وما يمنع يُقال سطراً قصيراً لكلّ مانع، ولا يُحفظ شيء.
// والحفظُ نسخةٌ جديدة من الباب نفسِه (`opus-edit`): باسم المعدِّل ووقته في سجلّ النسخ والتدقيق، وتنبيهُ «عُدّلت» للمعتمِد وحاملي الأجزاء.
// «كم جلسة» يكتب نطاقَ الزيارات أو مرّاتِ الدوريّ (`setDeviceSessions` — يعطي العددَ المكتوب فعلاً ولو بالتناوب، ويقول ما تغيّر من غيره) والعددُ الظاهر هو الفعليّ من الجدول (`draftDeviceSessions`).
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Save, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { toEnglishDigits } from "@shared/digits";
import { normalizeSearchText } from "@shared/patient_search";
import { btlModelsFor } from "@shared/btl_devices";
import { editFromSnapshot, type PlanEdit, type PlanEditDevice, type PlanSnapshot } from "@shared/physio_plan_versions";
import { allAddableDeviceLines, planLineName, snapLineKey, type ProtocolLineView } from "@shared/physio_device_variant";
import { briefText } from "@shared/physio_plan_view";
import { draftDeviceSessions, QUICK_EDIT_DEFAULT_REASON, setDeviceSessions } from "@shared/physio_quick_edit";
import type { GateLogEntry } from "@shared/physio_agent_gates";
import { GATE_REASONS } from "@shared/physio_agent_gates";
import { ar, opusGet, opusPost, versionKey, type EditPreviewResponse, type VersionDetail } from "@/lib/opus_agent";
import { invalidateOpusPlan } from "@/components/physio/OpusAmend";
import { targetText } from "@/components/physio/OpusProposalView";

interface Matrix { devices: { id: number; code: string; nameAr: string; nameEn: string }[]; available: string[] }
type Lib = { id: number; nameAr: string; nameEn: string; status: string; isArchived?: boolean }[];
type ProtoLines = { devices: ProtocolLineView[] };

const toInt = (v: string): number | null => {
  const t = toEnglishDigits(v).trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};
const numStr = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** خانةُ رقمٍ صغيرة تُبقي ما يُكتب وتعيد الرقمَ وحده. */
function Num({ value, onChange, label, testId, width = "w-16" }: { value: number | null; onChange: (n: number | null) => void; label: string; testId?: string; width?: string }) {
  const [s, setS] = useState(numStr(value));
  const [focused, setFocused] = useState(false);
  //  ما يُكتب يبقى حتى تخرج من الخانة — ثمّ تعرض الرقمَ الفعليّ (عددُ المساعد بالتناوب قد يقلّ عمّا كُتب).
  useEffect(() => { if (!focused && toInt(s) !== value) setS(numStr(value)); }, [value, focused]);
  return (
    <label className="inline-flex items-center gap-1 text-xs text-slate-700">
      <Input inputMode="numeric" value={s} aria-label={label} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={(e) => { setS(e.target.value); onChange(toInt(e.target.value)); }}
        className={`h-8 ${width} bg-white text-center px-1`} data-testid={testId} />
      <span>{label}</span>
    </label>
  );
}

/** سطرُ مانعٍ قصير: «على ماذا: لماذا» — بلا رموزٍ ولا سجلّ. */
export function shortGateLine(g: GateLogEntry, devName: (c: string) => string, exName: (id: number | null) => string): string {
  const what = g.target ? targetText(g.target, devName, exName) : "";
  const why = briefText(g.reasonAr || GATE_REASONS[g.code as keyof typeof GATE_REASONS] || g.code, 110) ?? g.code;
  return what ? `${what}: ${why}` : why;
}

export function OpusQuickEdit({ planId, patientId, branchId, opusVersion, onDone, onCancel, onFull }: {
  planId: number; patientId: number; branchId: number; opusVersion: number; onDone: () => void; onCancel: () => void;
  /** «التعديل الكامل» — النموذجُ المفصَّل للحالات النادرة (المراحل والنصوص والمقاييس). */ onFull?: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [baseVersion, setBaseVersion] = useState(opusVersion);
  const vq = useQuery<VersionDetail>({ queryKey: versionKey(planId, baseVersion), queryFn: () => opusGet(`/api/physio/plans/${planId}/versions/${baseVersion}`) });
  const matrix = useQuery<Matrix>({ queryKey: ["/api/physio/devices"], queryFn: () => opusGet("/api/physio/devices") });
  const lib = useQuery<Lib>({ queryKey: ["/api/physio/exercises"], queryFn: () => opusGet("/api/physio/exercises") });
  const base: PlanSnapshot | null = vq.data?.snapshot ?? null;
  const protoId = base?.mode === "library" ? base.protocolId : null;
  const proto = useQuery<ProtoLines>({ queryKey: ["/api/physio/protocols", protoId], queryFn: () => opusGet(`/api/physio/protocols/${protoId}`), enabled: Boolean(protoId) });
  const [draft, setDraft] = useState<PlanEdit | null>(null);
  const [reason, setReason] = useState("");
  const [problems, setProblems] = useState<string[] | null>(null);
  //  §4.iw (المراجعة) — رسالةُ «N جلسة» لا تقع، وما تغيّر عددُه من غيره بالتناوب (تحت كلّ جهاز).
  const [sessNotes, setSessNotes] = useState<Map<string, string>>(new Map());
  useEffect(() => { if (base && !draft) setDraft(editFromSnapshot(base)); }, [base]);
  const changedUnderneath = opusVersion !== baseVersion;

  const deviceName = (d: { deviceCode: string; variantKey?: string | null }) =>
    planLineName(d, base?.devices ?? [], proto.data?.devices ?? [], matrix.data?.devices.find((x) => x.code === d.deviceCode)?.nameAr ?? d.deviceCode);
  const exName = (id: number | null) => (id === null ? "—" : base?.phases.flatMap((p) => p.exercises).find((x) => x.exerciseId === id)?.nameAr
    ?? lib.data?.find((x) => x.id === id)?.nameAr ?? `تمرين ${ar(id)}`);
  const devName = (key: string) => { const [code, v] = key.split("#"); return deviceName({ deviceCode: code, variantKey: v ?? null }); };

  //  «احفظ»: مراجعةُ البوّابات في الخادم ثمّ الحفظُ ببصمتها — ضغطةٌ واحدة. المانعُ يُقال ولا يُحفظ شيء.
  const save = useMutation({
    mutationFn: async () => {
      const edit = draft!;
      const pv = await opusPost<EditPreviewResponse>(`/api/physio/plans/${planId}/opus-edit/preview`, { baseVersion, edit });
      if (pv.noChange) return { kind: "nochange" as const };
      if (pv.blocking.length) return { kind: "blocked" as const, lines: Array.from(new Set(pv.blocking.map((g) => shortGateLine(g, devName, exName)))) };
      const r = await opusPost<{ version: number; needsAssignment?: string[] }>(`/api/physio/plans/${planId}/opus-edit`,
        { baseVersion, edit, reason: reason.trim() || QUICK_EDIT_DEFAULT_REASON, gateHash: pv.gateHash });
      return { kind: "saved" as const, version: r.version, unassigned: (r.needsAssignment ?? []).length > 0 };
    },
    onSuccess: (r) => {
      if (r.kind === "nochange") { setProblems(null); toast({ title: "لم يتغيّر شيء" }); return; }
      if (r.kind === "blocked") { setProblems(r.lines); return; }
      setProblems(null);
      invalidateOpusPlan(qc, planId, patientId);
      toast({ title: `حُفظ التعديل — النسخة ${ar(r.version)}`, description: r.unassigned ? "فيها جزءٌ جديد بلا إسناد — يُسنده المعتمِد." : "ووصل المعتمِدَ والمعالجين تنبيهٌ بما تغيّر." });
      onDone();
    },
    onError: (e: any) => toast({ title: e.code === "version_conflict" ? "عُدّلت الخطّة من غيرك" : "لم يُحفظ", description: e.message, variant: "destructive" }),
  });

  const counts = useMemo(() => (base && draft ? draftDeviceSessions(base, draft) : new Map<string, number | null>()), [base, draft]);
  if (vq.isError) return <Card><CardContent className="p-4 text-sm text-red-700">تعذّر تحميل الخطّة.</CardContent></Card>;
  if (!draft || !base) return <Card><CardContent className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</CardContent></Card>;

  const library = base.mode === "library";
  const set = (patch: Partial<PlanEdit>) => { setProblems(null); setDraft((d) => (d ? { ...d, ...patch } : d)); };
  const setDev = (i: number, next: PlanEditDevice) => set({ devices: draft.devices.map((x, j) => (j === i ? next : x)) });
  const forbidden = new Map(base.forbidden.map((f) => [f.deviceCode, f.reasonAr]));
  //  §4.jm التكملة — كلُّ الأجهزة بتنبيهها (قولُ المالك «ضيف كلشي حتى اذا ممنوعات واحنا نقرر»): الممنوعُ وغيرُ المتوفّر و«لا يُستخدم» تُعرض ولا تُخفى.
  const addable = allAddableDeviceLines((matrix.data?.devices ?? []).map((d) => ({ code: d.code, nameAr: d.nameAr, available: (matrix.data?.available ?? []).includes(`${d.id}:${branchId}`) })),
    proto.data?.devices ?? [], draft.devices, { library, forbidden });
  const inBasePhase = (pos: number, id: number) => Boolean(base.phases.find((p) => p.position === pos)?.exercises.some((x) => x.exerciseId === id));
  const reasonOf = (pos: number, id: number) => draft.exerciseReasons.find((r) => r.phase === pos && r.exerciseId === id)?.reasonAr ?? "";
  const setReasonOf = (pos: number, id: number, v: string) => set({ exerciseReasons: [...draft.exerciseReasons.filter((r) => !(r.phase === pos && r.exerciseId === id)),
    ...(v.trim() ? [{ phase: pos, exerciseId: id, reasonAr: v }] : [])] });
  const setPhaseEx = (pi: number, exercises: PlanEdit["phases"][number]["exercises"]) => set({ phases: draft.phases.map((p, j) => (j === pi ? { ...p, exercises } : p)) });
  const total = draft.totalSessions;

  return (
    <Card className="border-violet-300" dir="rtl"><CardContent className="p-3 sm:p-4 space-y-3" data-testid="opus-quick-edit">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-base font-bold">تعديل سريع</h2>
        {onFull && <Button variant="ghost" size="sm" className="h-auto px-1 py-0.5 text-xs underline" onClick={onFull} data-testid="button-quick-edit-full">التعديل الكامل (المراحل والنصوص)</Button>}
      </div>
      {changedUnderneath && (
        <div className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900 flex flex-wrap items-center gap-2" data-testid="quick-edit-changed">
          <span className="min-w-0">عُدّلت الخطّة من غيرك الآن.</span>
          <Button size="sm" variant="outline" onClick={() => { setDraft(null); setProblems(null); setBaseVersion(opusVersion); }}>أعد التحميل</Button>
        </div>
      )}

      <section className="space-y-1.5" data-testid="quick-edit-devices">
        <h3 className="m-0 text-sm font-bold">الأجهزة {total ? <span className="text-xs font-normal text-muted-foreground">— الخطّة {ar(total)} جلسة</span> : null}</h3>
        {draft.devices.length === 0 && <p className="m-0 text-sm text-muted-foreground">لا جهاز.</p>}
        {draft.devices.map((d, i) => {
          const lk = snapLineKey(d);
          const real = counts.get(lk) ?? null;
          return (
            <div key={lk} className="rounded-md border bg-white p-2 flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid={`quick-device-${lk}`}>
              <b className="text-sm min-w-0 flex-1 basis-40">{deviceName(d)}</b>
              <Num label="جلسات" value={real} testId={`quick-device-sessions-${lk}`} onChange={(n) => {
                if (!n || n <= 0) return;
                const r = setDeviceSessions(base, draft, i, n);
                const notes = new Map<string, string>();
                if (!r.ok) { notes.set(lk, r.messageAr); setSessNotes(notes); return; }
                for (const o of r.others) notes.set(o.key, `تغيّر عددُه بتعديل «${deviceName(d)}»: ${ar(o.before ?? 0)} ⟵ ${ar(o.after ?? 0)}`);
                if (r.warningAr) notes.set(lk, `⚠ ${r.warningAr}`);
                setSessNotes(notes);
                set({ devices: r.edit.devices, totalSessions: r.edit.totalSessions });
              }} />
              <Num label="دقيقة" value={d.minutes} onChange={(n) => setDev(i, { ...d, minutes: n })} testId={`quick-device-minutes-${lk}`} />
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="احذف الجهاز" onClick={() => set({ devices: draft.devices.filter((_, j) => j !== i) })}
                data-testid={`quick-device-remove-${lk}`}><Trash2 className="w-4 h-4 text-destructive" /></Button>
              {forbidden.has(d.deviceCode) && <span className="basis-full text-[11px] text-red-800" data-testid={`quick-device-forbidden-${lk}`}>⚠ ممنوع لهذا المريض: {forbidden.get(d.deviceCode)} — يبقى بقرارك.</span>}
              {d.use === "adjunct" && !d.everyDays && <span className="basis-full text-[11px] text-muted-foreground">بالتناوب مع غيره.</span>}
              {sessNotes.get(lk) && <span className="basis-full text-[11px] text-amber-900" data-testid={`quick-device-note-${lk}`}>{sessNotes.get(lk)}</span>}
            </div>
          );
        })}
        {addable.length > 0 && (
          <select className="w-full min-w-0 rounded-md border px-2 py-2 text-sm bg-white" value="" data-testid="quick-device-add"
            onChange={(e) => {
              const dv = addable.find((x) => x.key === e.target.value);
              if (!dv) return;
              const pl = (proto.data?.devices ?? []).find((l) => l.code === dv.code && (l.variantKey ?? "") === (dv.variantKey ?? ""));
              set({ devices: [...draft.devices, { deviceCode: dv.code, use: pl?.centreUse === "adjunct" ? "adjunct" : "core", minutes: 10, everyDays: null, times: null, noteAr: null,
                btlModelId: btlModelsFor(dv.code)[0]?.id ?? null, program: null, fallback: [], ...(dv.variantKey ? { variantKey: dv.variantKey } : {}) }] });
            }}>
            <option value="">+ أضف جهازاً</option>
            {addable.map((dv) => <option key={dv.key} value={dv.key}>{dv.warnings.length ? `⚠ ${dv.nameAr} — ${dv.warnings.join(" · ")}` : dv.nameAr}</option>)}
          </select>
        )}
      </section>

      <section className="space-y-2" data-testid="quick-edit-exercises">
        <h3 className="m-0 text-sm font-bold">التمارين</h3>
        {draft.phases.map((p, pi) => (
          <PhaseExercises key={p.position} phase={p} multi={draft.phases.length > 1} lib={lib.data ?? []} exName={exName}
            onChange={(ex) => setPhaseEx(pi, ex)} needsReason={(id) => library && !inBasePhase(p.position, id)}
            reasonOf={(id) => reasonOf(p.position, id)} setReason={(id, v) => setReasonOf(p.position, id, v)} />
        ))}
      </section>

      <label className="grid gap-1 text-xs">سبب التعديل (اختياريّ)
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={QUICK_EDIT_DEFAULT_REASON} className="bg-white h-9 text-sm" data-testid="quick-edit-reason" />
      </label>

      {problems && problems.length > 0 && (
        <div className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900" data-testid="quick-edit-problems">
          <div className="font-bold mb-1">لم يُحفظ:</div>
          <ul className="m-0 ps-5 list-disc space-y-0.5">{problems.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t">
        <Button className="gap-1 bg-emerald-700 hover:bg-emerald-800" disabled={save.isPending || changedUnderneath} onClick={() => save.mutate()} data-testid="quick-edit-save">
          {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} احفظ
        </Button>
        <Button variant="ghost" onClick={onCancel} data-testid="quick-edit-cancel"><X className="w-4 h-4" /> إلغاء</Button>
        <span className="text-[11px] text-muted-foreground">يُحفظ نسخةً جديدة باسمك ووقتك، ويُنبَّه المعتمِد.</span>
      </div>
    </CardContent></Card>
  );
}

function PhaseExercises({ phase, multi, lib, exName, onChange, needsReason, reasonOf, setReason }: {
  phase: PlanEdit["phases"][number]; multi: boolean; lib: Lib; exName: (id: number | null) => string;
  onChange: (ex: PlanEdit["phases"][number]["exercises"]) => void; needsReason: (id: number) => boolean; reasonOf: (id: number) => string; setReason: (id: number, v: string) => void;
}) {
  const [q, setQ] = useState("");
  const options = useMemo(() => {
    const t = normalizeSearchText(q);
    if (!t) return [];
    return lib.filter((x) => x.status === "approved" && !x.isArchived && !phase.exercises.some((y) => y.exerciseId === x.id)
      && (normalizeSearchText(x.nameAr).includes(t) || normalizeSearchText(x.nameEn).includes(t))).slice(0, 8);
  }, [q, lib, phase.exercises]);
  const setEx = (id: number, patch: Partial<PlanEdit["phases"][number]["exercises"][number]>) => onChange(phase.exercises.map((x) => (x.exerciseId === id ? { ...x, ...patch } : x)));
  const span = phase.sessionFrom && phase.sessionTo ? `⁦${phase.sessionFrom}–${phase.sessionTo}⁩` : null;
  return (
    <div className="space-y-1.5" data-testid={`quick-phase-${phase.position}`}>
      {multi && <div className="text-xs font-semibold text-slate-600">{phase.nameAr}{span ? ` — الجلسات ${span}` : ""}</div>}
      {phase.exercises.map((x) => (
        <div key={x.exerciseId} className="rounded-md border bg-white p-2 space-y-1.5" data-testid={`quick-ex-${phase.position}-${x.exerciseId}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-sm min-w-0 flex-1 basis-40">{exName(x.exerciseId)}</span>
            <Num label="مجموعات" value={x.sets} onChange={(n) => setEx(x.exerciseId, { sets: n })} width="w-12" testId={`quick-ex-sets-${phase.position}-${x.exerciseId}`} />
            <Num label="تكرار" value={x.reps} onChange={(n) => setEx(x.exerciseId, { reps: n })} width="w-12" testId={`quick-ex-reps-${phase.position}-${x.exerciseId}`} />
            <Num label="ثانية ثبات" value={x.holdSeconds} onChange={(n) => setEx(x.exerciseId, { holdSeconds: n })} width="w-12" />
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="احذف التمرين" onClick={() => onChange(phase.exercises.filter((y) => y.exerciseId !== x.exerciseId))}
              data-testid={`quick-ex-remove-${phase.position}-${x.exerciseId}`}><Trash2 className="w-4 h-4 text-destructive" /></Button>
          </div>
          <Input placeholder="أو جرعةٌ بكلماتك (مثل: 10 دقائق مشي)" value={x.doseNote ?? ""} onChange={(e) => setEx(x.exerciseId, { doseNote: e.target.value.trim() ? e.target.value : null })}
            className="bg-white h-8 text-xs" data-testid={`quick-ex-note-${phase.position}-${x.exerciseId}`} />
          {needsReason(x.exerciseId) && (
            <Input placeholder="لماذا أضفته؟ (ليس في هذه المرحلة من البروتوكول)" value={reasonOf(x.exerciseId)} onChange={(e) => setReason(x.exerciseId, e.target.value)}
              className="bg-amber-50 border-amber-300 h-8 text-xs" data-testid={`quick-ex-reason-${phase.position}-${x.exerciseId}`} />
          )}
        </div>
      ))}
      <div className="relative">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="+ أضف تمريناً — ابحث بالاسم" className="bg-white h-9 text-sm" data-testid={`quick-ex-search-${phase.position}`} />
        {options.length > 0 && (
          <ul className="absolute z-20 inset-x-0 top-full mt-1 rounded-md border bg-white shadow max-h-56 overflow-y-auto m-0 p-0 list-none">
            {options.map((o) => (
              <li key={o.id}>
                <button type="button" className="w-full text-right px-2 py-1.5 text-sm hover:bg-slate-50 flex items-center gap-1" data-testid={`quick-ex-option-${o.id}`}
                  onClick={() => { onChange([...phase.exercises, { exerciseId: o.id, sets: null, reps: null, holdSeconds: null, restSeconds: null, doseNote: null }]); setQ(""); }}>
                  <Plus className="w-3.5 h-3.5" /> {o.nameAr}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
