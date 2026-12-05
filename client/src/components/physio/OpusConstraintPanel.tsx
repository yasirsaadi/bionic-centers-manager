// **«قيود المعاينة» في الخطّة المقترحة** (واقعةُ المقترح ١٣ للسجلّ الاصطناعي ٣٢٩٠): القيودُ الصريحة ومصدرُها، وكلُّ بندٍ يخالفها بنصّه وسببه وطريق تصحيحه،
// وما لم يُتحقَّق من توافقه. **لا إقرارَ هنا**: المخالفُ يُزال أو تُكتب له تعليماتٌ معدَّلة أو يُستبدل، وما لم يُتحقَّق منه يُراجَع بنداً بنداً.
// والخادمُ يعيد الفحصَ بعد كلّ تصحيح (`/opus-proposal/constraint-fix`) وقبل الاعتماد تحت القفل.
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ShieldAlert, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { opusPost } from "@/lib/opus_agent";
import type { ConstraintFinding, ExamConstraint } from "@shared/physio_constraint_gate";

export interface ConstraintCheck {
  constraints: ExamConstraint[];
  findings: ConstraintFinding[];
  reviewedTargets: string[];
  constraintIssueIds: string[];
  corrected: { at: string; byName: string | null } | null;
  items: { position: number; nameAr: string; education: string | null; notes: string | null;
    exercises: { exerciseId: number; nameAr: string; steps: string | null; adaptedAr: string | null; sets: number | null; reps: number | null; holdSeconds: number | null; doseNote: string | null }[] }[];
  homeProgramAr: string | null;
}

/** هل يمنع فحصُ القيود الاعتماد؟ — بندٌ مخالف أو لم يُراجَع، أو ملاحظةٌ عن قيدٍ لم يُصحَّح الاقتراحُ بعدها. */
export function constraintsBlockApproval(c: ConstraintCheck | null | undefined): boolean {
  if (!c) return false;
  return c.findings.length > 0 || (c.constraintIssueIds.length > 0 && !c.corrected);
}

const parseTarget = (t: string) => {
  const m = /^exercise:(\d+):(-?\d+)$/.exec(t);
  return m ? { phase: Number(m[1]), exerciseId: Number(m[2]) } : null;
};

export function OpusConstraintPanel({ planId, check, agentJobId, proposalHash, onChanged }: {
  planId: number; check: ConstraintCheck; agentJobId: number | null; proposalHash: string | null; onChanged: () => void;
}) {
  const { toast } = useToast();
  const [adapt, setAdapt] = useState<Record<string, string>>({});
  const [remove, setRemove] = useState<Set<string>>(new Set());
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());
  const [home, setHome] = useState<string | null>(null);
  const [phaseTexts, setPhaseTexts] = useState<Record<number, { education?: string; notes?: string }>>({});
  const [removeDevices, setRemoveDevices] = useState<Set<string>>(new Set());
  const fix = useMutation({
    mutationFn: () => opusPost<{ findings: ConstraintFinding[] }>(`/api/physio/plans/${planId}/opus-proposal/constraint-fix`, {
      agentJobId, proposalHash,
      removeExercises: Array.from(remove).map(parseTarget).filter(Boolean),
      adapt: Object.entries(adapt).map(([t, v]) => ({ ...parseTarget(t)!, adaptedAr: v })).filter((x) => x.phase),
      ...(home !== null ? { texts: { homeProgramAr: home } } : {}),
      phaseTexts: Object.entries(phaseTexts).map(([ph, v]) => ({ phase: Number(ph), ...v })),
      removeDevices: Array.from(removeDevices),
      reviewTargets: Array.from(reviewed),
    }),
    onSuccess: (r) => {
      setAdapt({}); setRemove(new Set()); setReviewed(new Set()); setHome(null); setPhaseTexts({}); setRemoveDevices(new Set());
      onChanged();
      toast({ title: "حُفظ التصحيح وأُعيد الفحص", description: r.findings.length ? `بقي ${r.findings.length} بنداً يمنع الاعتماد` : "لا بندَ يخالف القيود — راجِع الخطّةَ ثمّ اعتمد" });
    },
    onError: (e: any) => { onChanged(); toast({ title: "لم يُحفظ التصحيح", description: e.message, variant: "destructive" }); },
  });
  if (!check.constraints.length && !check.constraintIssueIds.length) return null;
  const violations = check.findings.filter((f) => f.kind === "violation");
  const unverified = check.findings.filter((f) => f.kind === "unverified");
  const dirty = Object.keys(adapt).length > 0 || remove.size > 0 || reviewed.size > 0 || home !== null || Object.keys(phaseTexts).length > 0 || removeDevices.size > 0;
  const exOf = (t: string) => { const k = parseTarget(t); if (!k) return null; return check.items.find((p) => p.position === k.phase)?.exercises.find((x) => x.exerciseId === k.exerciseId) ?? null; };

  return (
    <section className="rounded-md border-2 border-red-400 bg-red-50/60 p-2.5 space-y-2.5 min-w-0" data-testid="opus-constraints">
      <h3 className="m-0 text-sm font-bold text-red-950 flex items-center gap-1.5"><ShieldAlert className="w-4 h-4" /> قيود المعاينة — تمنع الاعتمادَ حتى تُحلّ، ولا يرفعها إقرار</h3>
      <ul className="m-0 ps-4 text-sm text-red-950 space-y-0.5" data-testid="opus-constraints-list">
        {check.constraints.map((c, ci) => <li key={`${c.key}-${ci}`}><b>{c.labelAr}</b> <span className="text-xs text-red-900/80">— {c.evidenceAr}</span></li>)}
      </ul>
      {check.constraintIssueIds.length > 0 && !check.corrected && (
        <div className="text-xs text-red-900" data-testid="opus-constraints-issue">
          ملاحظةُ المراجِع أو المدقّق عن قيدٍ طبّيّ لا تُقرّ: صحّح البنودَ أو راجِعها هنا ثمّ «حفظ التصحيح وإعادة الفحص».
        </div>
      )}
      {check.findings.length === 0 && (
        <div className="text-sm text-emerald-800 flex items-center gap-1" data-testid="opus-constraints-clear"><CheckCircle2 className="w-4 h-4" /> لا بندَ يخالف القيود، وكلُّ البنود رُوجعت.</div>
      )}

      {violations.map((f) => {
        const x = exOf(f.target);
        const isHome = f.target === "texts:home_program";
        const phaseNo = /^phase_text:(\d+)$/.exec(f.target)?.[1];
        //  §4.is — مفتاحُ سطر الجهاز (`code` أو `code#variant`) كما في هدف البند — يُرسَل كما هو.
        const devCode = /^device:(.+)$/.exec(f.target)?.[1];
        const ph = phaseNo ? check.items.find((p) => p.position === Number(phaseNo)) : null;
        return (
          <div key={f.target} className="rounded border border-red-300 bg-white p-2 space-y-1.5 min-w-0" data-testid={`opus-constraint-violation-${f.target}`}>
            <div className="text-sm font-semibold text-red-900">مخالفة: {f.itemLabelAr}</div>
            <ul className="m-0 ps-4 text-xs text-slate-800 space-y-0.5">
              {f.hits.map((h, i) => <li key={i}>{h.fieldLabelAr} — {h.term}: <span dir="auto">«{h.excerpt}»</span></li>)}
            </ul>
            <div className="text-xs text-slate-600">طريقُ التصحيح: {f.fixAr}</div>
            {x && (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox checked={remove.has(f.target)} data-testid={`opus-constraint-remove-${f.target}`}
                    onCheckedChange={(v) => setRemove((s) => { const n = new Set(s); if (v) n.add(f.target); else n.delete(f.target); return n; })} />
                  أزِل هذا التمرين من الخطّة
                </label>
                {!remove.has(f.target) && (
                  <Textarea dir="rtl" rows={3} className="text-sm" data-testid={`opus-constraint-adapt-${f.target}`}
                    placeholder="أو اكتب تعليماتٍ معدَّلة تحلّ محلَّ تعليمات البطاقة لهذا المريض — بلا ما يخالف القيد"
                    value={adapt[f.target] ?? x.adaptedAr ?? ""} onChange={(e) => setAdapt((s) => ({ ...s, [f.target]: e.target.value }))} />
                )}
              </div>
            )}
            {ph && (["education", "notes"] as const).map((k) => (
              <div key={k} className="space-y-0.5">
                <div className="text-xs text-slate-600">{k === "education" ? "تعليمُ المرحلة" : "ملاحظاتُ المرحلة"}</div>
                <Textarea dir="rtl" rows={3} className="text-sm" data-testid={`opus-constraint-phase-${phaseNo}-${k}`}
                  value={phaseTexts[ph.position]?.[k] ?? ph[k] ?? ""}
                  onChange={(e) => setPhaseTexts((s) => ({ ...s, [ph.position]: { ...s[ph.position], [k]: e.target.value } }))} />
              </div>
            ))}
            {devCode && (
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={removeDevices.has(devCode)} data-testid={`opus-constraint-remove-device-${devCode}`}
                  onCheckedChange={(v) => setRemoveDevices((s) => { const n = new Set(s); if (v) n.add(devCode); else n.delete(devCode); return n; })} />
                أزِل هذا الجهاز من الخطّة
              </label>
            )}
            {isHome && (
              <Textarea dir="rtl" rows={4} className="text-sm" data-testid="opus-constraint-home"
                value={home ?? check.homeProgramAr ?? ""} onChange={(e) => setHome(e.target.value)} />
            )}
          </div>
        );
      })}

      {unverified.length > 0 && (
        <div className="rounded border border-amber-300 bg-white p-2 space-y-1 min-w-0" data-testid="opus-constraints-unverified">
          <div className="text-sm font-semibold text-amber-950">لم يُتحقَّق من توافقها مع القيود — راجِع نصَّ كلٍّ منها</div>
          {unverified.map((f) => {
            const x = exOf(f.target);
            return (
              <label key={f.target} className="flex items-start gap-2 text-sm cursor-pointer min-w-0">
                <Checkbox checked={reviewed.has(f.target)} className="mt-0.5" data-testid={`opus-constraint-review-${f.target}`}
                  onCheckedChange={(v) => setReviewed((s) => { const n = new Set(s); if (v) n.add(f.target); else n.delete(f.target); return n; })} />
                <span className="min-w-0">
                  راجعتُه: متوافق — <b>{f.itemLabelAr}</b>
                  {x && (x.adaptedAr || x.steps) && <span className="block text-xs text-slate-600 whitespace-pre-line" dir="auto">{x.adaptedAr || x.steps}</span>}
                  {f.target === "texts:home_program" && check.homeProgramAr && <span className="block text-xs text-slate-600 whitespace-pre-line" dir="auto">{check.homeProgramAr}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {(check.findings.length > 0 || dirty) && (
        <Button size="sm" disabled={!dirty || fix.isPending} onClick={() => fix.mutate()} data-testid="opus-constraint-save">
          {fix.isPending ? "يُحفظ ويُعاد الفحص…" : "حفظ التصحيح وإعادة الفحص"}
        </Button>
      )}
    </section>
  );
}
