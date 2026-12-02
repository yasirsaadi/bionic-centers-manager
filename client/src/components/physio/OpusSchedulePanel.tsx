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

export interface ScheduleCheck {
  issues: { code: string; target: string | null; reasonAr: string }[];
  devices: { deviceCode: string; nameAr: string; use: "core" | "adjunct"; minutes: number | null; everyDays: number | null; times: number | null;
    afterBlock: boolean; reasonAr: string | null; reassessAr: string | null }[];
}

export const scheduleBlocksApproval = (s: ScheduleCheck | null | undefined): boolean => Boolean(s && s.issues.length > 0);

type Draft = { minutes?: string; times?: string; afterBlock?: boolean; reasonAr?: string; reassessAr?: string; remove?: boolean };
const SHOCKWAVE = "shockwaves";
const intOrNull = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

export function OpusSchedulePanel({ planId, check, agentJobId, proposalHash, onChanged }: {
  planId: number; check: ScheduleCheck; agentJobId: number | null; proposalHash: string | null; onChanged: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<Record<string, Draft>>({});
  const set = (code: string, patch: Draft) => setDraft((s) => ({ ...s, [code]: { ...s[code], ...patch } }));
  const fix = useMutation({
    mutationFn: () => opusPost<{ blocking: { code: string }[] }>(`/api/physio/plans/${planId}/opus-proposal/constraint-fix`, {
      agentJobId, proposalHash,
      deviceSchedule: Object.entries(draft).map(([deviceCode, d]) => {
        if (d.remove) return { deviceCode, remove: true };
        const o: Record<string, unknown> = { deviceCode };
        const m = intOrNull(d.minutes); if (d.minutes !== undefined && m !== null) o.minutes = m;
        const t = intOrNull(d.times); if (d.times !== undefined && t !== null) o.times = t;
        if (d.afterBlock !== undefined) o.afterBlock = d.afterBlock;
        if (d.reasonAr !== undefined && d.reasonAr.trim()) o.reasonAr = d.reasonAr;
        if (d.reassessAr !== undefined && d.reassessAr.trim()) o.reassessAr = d.reassessAr;
        return o;
      }).filter((o) => Object.keys(o).length > 1),
    }),
    onSuccess: () => { setDraft({}); onChanged(); toast({ title: "حُفظ تصحيحُ الجدول وأُعيد الفحص" }); },
    onError: (e: any) => { onChanged(); toast({ title: "لم يُحفظ التصحيح", description: e.message, variant: "destructive" }); },
  });
  if (!check.issues.length) return null;
  const byDevice = new Map<string, string[]>();
  const general: string[] = [];
  for (const i of check.issues) {
    const code = /^device:(.+)$/.exec(i.target ?? "")?.[1];
    if (code) byDevice.set(code, [...(byDevice.get(code) ?? []), i.code]); else general.push(i.reasonAr);
  }
  //  زيارةٌ أطولُ من الجلسة: الدقائقُ لكلّ جهاز؛ وإلّا الأجهزةُ المعنيّة وحدها.
  const minutesFor = general.length > 0;
  const shown = check.devices.filter((d) => byDevice.has(d.deviceCode) || minutesFor);
  const dirty = Object.values(draft).some((d) => Object.keys(d).length > 0);

  return (
    <section className="rounded-md border-2 border-red-400 bg-red-50/60 p-2.5 space-y-2.5 min-w-0" data-testid="opus-schedule">
      <h3 className="m-0 text-sm font-bold text-red-950 flex items-center gap-1.5"><CalendarClock className="w-4 h-4" /> جدول الأجهزة — يمنع الاعتمادَ حتى يُصحَّح</h3>
      <ul className="m-0 ps-4 text-sm text-red-950 space-y-0.5" data-testid="opus-schedule-issues">
        {check.issues.map((i, k) => <li key={k}>{i.reasonAr}</li>)}
      </ul>
      {shown.map((d) => {
        const codes = byDevice.get(d.deviceCode) ?? [];
        const dr = draft[d.deviceCode] ?? {};
        const periodic = Boolean(d.everyDays);
        return (
          <div key={d.deviceCode} className="rounded border border-red-300 bg-white p-2 space-y-1.5 min-w-0" data-testid={`opus-schedule-device-${d.deviceCode}`}>
            <div className="text-sm font-semibold text-red-900">{d.nameAr}{d.use === "adjunct" ? " — مساعد" : ""}</div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={Boolean(dr.remove)} data-testid={`opus-schedule-remove-${d.deviceCode}`} onCheckedChange={(v) => set(d.deviceCode, { remove: Boolean(v) })} />
              أزِل هذا الجهاز من الخطّة
            </label>
            {!dr.remove && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {minutesFor && (
                  <label className="text-xs text-slate-700 space-y-0.5">
                    <span>الدقائق في الزيارة (الآن: {d.minutes ?? "غيرُ محدّدة"})</span>
                    <Input inputMode="numeric" className="h-8 text-sm" data-testid={`opus-schedule-minutes-${d.deviceCode}`}
                      value={dr.minutes ?? ""} onChange={(e) => set(d.deviceCode, { minutes: e.target.value })} />
                  </label>
                )}
                {periodic && (
                  <label className="text-xs text-slate-700 space-y-0.5">
                    <span>عددُ المرّات (الآن: {d.times ?? "—"} · كلَّ {d.everyDays} أيّام)</span>
                    <Input inputMode="numeric" className="h-8 text-sm" data-testid={`opus-schedule-times-${d.deviceCode}`}
                      value={dr.times ?? ""} onChange={(e) => set(d.deviceCode, { times: e.target.value })} />
                  </label>
                )}
                {periodic && d.deviceCode === SHOCKWAVE && (
                  <label className="flex items-center gap-2 text-sm cursor-pointer sm:col-span-2">
                    <Checkbox checked={dr.afterBlock ?? d.afterBlock} data-testid={`opus-schedule-after-${d.deviceCode}`}
                      onCheckedChange={(v) => set(d.deviceCode, { afterBlock: Boolean(v) })} />
                    يُكمَل ما لا يتّسع بعد انتهاء الزيارات
                  </label>
                )}
                {d.use === "adjunct" && codes.includes("adjunct_reason_missing") && (
                  <label className="text-xs text-slate-700 space-y-0.5 sm:col-span-2">
                    <span>سببُه لهذا المريض</span>
                    <Textarea dir="rtl" rows={2} className="text-sm" data-testid={`opus-schedule-reason-${d.deviceCode}`}
                      value={dr.reasonAr ?? d.reasonAr ?? ""} onChange={(e) => set(d.deviceCode, { reasonAr: e.target.value })} />
                  </label>
                )}
                {d.use === "adjunct" && codes.includes("adjunct_reassess_missing") && (
                  <label className="text-xs text-slate-700 space-y-0.5 sm:col-span-2">
                    <span>متى يُعاد النظرُ فيه</span>
                    <Textarea dir="rtl" rows={2} className="text-sm" data-testid={`opus-schedule-reassess-${d.deviceCode}`}
                      value={dr.reassessAr ?? d.reassessAr ?? ""} onChange={(e) => set(d.deviceCode, { reassessAr: e.target.value })} />
                  </label>
                )}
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
