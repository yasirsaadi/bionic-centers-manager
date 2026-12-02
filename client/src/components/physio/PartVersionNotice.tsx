// **«لديك نسخةٌ أحدث من المطبوعة»** وإقرارُها (§4.hj — قرارُ المالك ٩) والأوراقُ الثلاث (قرارُ المالك ٨). الخادمُ يحكم كلَّ شيء: مَن يحمل كلَّ جزءٍ
// اليوم، وما تغيّر في جزئه منذ آخر ما رآه أو طبعه، ومَن يفتح أيَّ ورقة — هنا العرضُ وحده.
//   • `PartVersionNotices` — لافتةٌ لكلّ جزءٍ يحمله السائلُ وتغيّر: الفرقُ مقصوراً على جزئه، و«اطبع النسخة الجديدة» و«قرأتُها».
//   • `PlanSheetsRow` — أزرارُ الأوراق التي يفتحها السائل، وآخرُ ما طُبع من كلّ ورقة.
//   • `AckStatusList` — «مَن أقرّ» للمعتمِد: حاملو كلّ جزءٍ وآخرُ نسخةٍ أقرّ بها كلٌّ منهم.
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronDown, FileText, Printer } from "lucide-react";
import { PART_LABELS, type PlanPart } from "@shared/physio_plan_assignment";
import { SHEET_LABELS, type PlanSheet } from "@shared/physio_plan_sheets";
import type { PlanDiff } from "@shared/physio_plan_versions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { arText } from "@/lib/opus_agent";
import { PlanDiffView } from "@/components/physio/OpusVersions";

export interface PartNoticeView { part: PlanPart; partLabel: string; fromVersion: number; toVersion: number; diff: PlanDiff }
export interface HolderAckView { userId: number; name: string | null; lastVersion: number | null; lastAt: string | null; lastHow: string | null; needsAck: boolean; fromVersion: number | null }
export interface SheetPrintView { sheet: PlanSheet; version: number; snapshotHash: string; printedByName: string | null; printedAt: string | null }

const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};
export const sheetHref = (planId: number, sheet: PlanSheet) => `/physio-plan-sheet/print?plan=${planId}&sheet=${sheet}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: "Asia/Baghdad" }) : "");

/** **اللافتة** — لكلّ جزءٍ تغيّر منذ رآه حاملُه. `compact` في «تنفيذ جلسة»: الفرقُ مطويٌّ ويُفتح. */
/** `date` — يومُ جلسةٍ سابقة يسجّلها بديلٌ ليومها (اللافتةُ من ردّ ٤٠٩): الإقرارُ بيومها، وبلا «اطبع» (الورقةُ لحاملي اليوم). */
export function PartVersionNotices({ planId, notices, onAcked, compact = false, canPrint = {}, date }: {
  planId: number; notices: PartNoticeView[]; onAcked: (part?: PlanPart) => void; compact?: boolean; canPrint?: Partial<Record<PlanSheet, boolean>>; date?: string;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const m = useMutation({
    mutationFn: async (n: PartNoticeView) => (await apiRequest("POST", `/api/physio/plans/${planId}/part-ack`, { part: n.part, version: n.toVersion, ...(date ? { date } : {}) })).json(),
    onSuccess: (_r, n) => { toast({ title: `أقررتَ بالنسخة ${arText(n.toVersion)}`, description: `تسجّل جزءَ «${PART_LABELS[n.part]}» عليها الآن` }); onAcked(n.part); },
    onError: (e) => { onAcked(); toast({ title: "تعذّر الإقرار", description: errText(e), variant: "destructive" }); },
  });
  if (!notices.length) return null;
  return (
    <div className="space-y-2 print:hidden" dir="rtl" data-testid="part-version-notices">
      {notices.map((n) => {
        const shown = !compact || open[n.part];
        return (
          <div key={n.part} className="rounded-md border border-amber-400 bg-amber-50 p-2.5 space-y-2 min-w-0" data-testid={`part-version-notice-${n.part}`}>
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-bold text-amber-950">لديك نسخةٌ أحدث من المطبوعة — النسخة {arText(n.toVersion)}</div>
                <div className="text-xs text-amber-900">
                  تغيّر جزءُ «{n.partLabel}» منذ النسخة {arText(n.fromVersion)} التي رأيتَها. لا تنفّذ من الورقة القديمة — اقرأ ما تغيّر ثمّ اضغط «قرأتُها» أو اطبع النسخة الجديدة.
                </div>
              </div>
            </div>
            {compact && (
              <button type="button" className="flex items-center gap-1 text-xs text-amber-900 underline underline-offset-2"
                onClick={() => setOpen((o) => ({ ...o, [n.part]: !o[n.part] }))} data-testid={`part-version-toggle-${n.part}`}>
                <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", shown && "rotate-180")} /> ما تغيّر في جزئك
              </button>
            )}
            {shown && (
              <div className="rounded border border-amber-200 bg-white p-2 min-w-0">
                {!compact && <div className="text-xs font-semibold text-slate-800 mb-1">ما تغيّر في جزئك</div>}
                <PlanDiffView diff={n.diff} testId={`part-version-diff-${n.part}`} />
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="gap-1 bg-amber-700 hover:bg-amber-800" disabled={m.isPending} onClick={() => m.mutate(n)} data-testid={`button-part-ack-${n.part}`}>
                <CheckCircle2 className="w-4 h-4" /> قرأتُها
              </Button>
              {canPrint[n.part] && (
                <a href={sheetHref(planId, n.part)} target="_blank" rel="noopener noreferrer" data-testid={`link-part-print-${n.part}`}>
                  <Button size="sm" variant="outline" className="gap-1 border-amber-400"><Printer className="w-4 h-4" /> اطبع النسخة الجديدة</Button>
                </a>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const SHEET_TONE: Record<PlanSheet, string> = {
  file: "border-slate-300 text-slate-800", devices: "border-sky-300 text-sky-900", exercises: "border-emerald-300 text-emerald-900",
};
/** **الأوراق** — ما يفتحه السائلُ منها، وآخرُ ما طُبع من كلٍّ («طُبعت من النسخة ن»). */
export function PlanSheetsRow({ planId, sheets, prints, currentVersion }: {
  planId: number; sheets: Partial<Record<PlanSheet, boolean>>; prints: SheetPrintView[]; currentVersion: number | null;
}) {
  const open = (["devices", "exercises", "file"] as PlanSheet[]).filter((s) => sheets[s]);
  if (!open.length) return null;
  return (
    <div className="space-y-1.5 print:hidden" data-testid="plan-sheets">
      <div className="text-xs font-semibold flex items-center gap-1"><FileText className="w-3.5 h-3.5" /> الأوراق المطبوعة</div>
      <div className="flex flex-wrap gap-2">
        <a href={`/physio-plan/print?plan=${planId}`} target="_blank" rel="noopener noreferrer" className="min-w-0" data-testid="link-plan-full">
          <span className="inline-flex flex-col rounded-md border border-emerald-400 bg-white px-2.5 py-1.5 text-xs hover:bg-slate-50">
            <span className="font-semibold flex items-center gap-1"><Printer className="w-3.5 h-3.5" /> الخطّةُ كاملةً للمعالج</span>
            <span className="text-[11px] text-muted-foreground">بالمراحل وتسلسل الجلسة — النسخةُ النافذة{currentVersion ? ` ${arText(currentVersion)}` : ""}</span>
          </span>
        </a>
        {open.map((s) => {
          const last = prints.find((p) => p.sheet === s);
          const stale = last && currentVersion && last.version < currentVersion;
          return (
            <a key={s} href={sheetHref(planId, s)} target="_blank" rel="noopener noreferrer" className="min-w-0" data-testid={`link-sheet-${s}`}>
              <span className={cn("inline-flex flex-col rounded-md border bg-white px-2.5 py-1.5 text-xs hover:bg-slate-50", SHEET_TONE[s])}>
                <span className="font-semibold flex items-center gap-1"><Printer className="w-3.5 h-3.5" /> {SHEET_LABELS[s]}</span>
                <span className={cn("text-[11px]", stale ? "text-amber-800" : "text-muted-foreground")} data-testid={`sheet-last-${s}`}>
                  {last ? `طُبعت من النسخة ${arText(last.version)}${stale ? " — أقدم من النافذة" : ""}` : "لم تُطبع بعد"}
                </span>
              </span>
            </a>
          );
        })}
      </div>
    </div>
  );
}

/** **مَن أقرّ** — للمعتمِد وحده: حاملو كلّ جزءٍ اليوم، وآخرُ نسخةٍ أقرّ بها كلٌّ منهم، ومَن لم يقرّ بالأحدث. */
export function AckStatusList({ acks, currentVersion }: { acks: Partial<Record<PlanPart, HolderAckView[]>>; currentVersion: number | null }) {
  const parts = (["devices", "exercises"] as PlanPart[]).filter((p) => (acks[p] ?? []).length);
  if (!parts.length) return null;
  return (
    <div className="space-y-1 print:hidden" data-testid="ack-status">
      <div className="text-xs font-semibold">الإقرار بالنسخة {currentVersion ? arText(currentVersion) : ""}</div>
      <ul className="m-0 p-0 list-none space-y-0.5">
        {parts.flatMap((p) => (acks[p] ?? []).map((a) => (
          <li key={`${p}-${a.userId}`} className="text-[11px] flex flex-wrap items-center gap-x-1.5 min-w-0" data-testid={`ack-${p}-${a.userId}`}>
            <span className="text-muted-foreground">«{PART_LABELS[p]}»:</span>
            <b className="min-w-0 break-words">{a.name ?? "—"}</b>
            {a.needsAck
              ? <span className="rounded-full bg-amber-100 text-amber-900 px-1.5 font-semibold">لم يقرّ بالأحدث — رأى النسخة {arText(a.fromVersion ?? 0)}</span>
              : <span className="rounded-full bg-emerald-100 text-emerald-800 px-1.5">يعمل على الأحدث</span>}
            {a.lastVersion != null && (
              <span className="text-muted-foreground">· {a.lastHow === "printed" ? "طبع" : "قرأ"} النسخة {arText(a.lastVersion)}{a.lastAt ? ` ${when(a.lastAt)}` : ""}</span>
            )}
          </li>
        )))}
      </ul>
    </div>
  );
}
