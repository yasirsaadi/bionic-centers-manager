import { useOldCaseCost, errorFromBody } from "@/components/OldCaseCostDialog";
import type { OldCaseCostInput } from "@shared/old_case_cost";
// **طلبات محوّلة إليك** (§4.jy — قرارُ المالك ٢٠٢٦-١٢-١٨): طلبٌ ماليّ لم يقرّره المسؤولُ خلال المهلة يتحوّل إلى مدير فرعه.
// المديرُ يعتمده أو يرفضه من هنا، والقرارُ يمرّ بباب نوعه القائم نفسِه (حارسُه وتدقيقُه وتنبيهُ الطالب). وأوّلُ قرارٍ يُغلق الطلب:
// ما قرّره المسؤولُ يظهر هنا «أُغلق» باسمه. والمسؤولُ يرى القائمةَ نفسَها قسماً في «طلبات التصحيح».

import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Loader2, AlertCircle, Forward, CheckCircle2, XCircle, Settings2, AlertTriangle } from "lucide-react";
import { BranchChip } from "@/components/BranchChip";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { DecisionChoices } from "@/components/PatientRefund";
import { NegativeReserveConfirm } from "@/components/ReserveWithdrawal";

export interface EscalationItem {
  kind: string; kindLabel: string; requestId: number; branchId: number; branchName: string | null;
  requestedAt: string; escalatedAt: string; remindedAt: string | null; managerNames: string[];
  title: string; patientId: number | null; patientName: string | null; patientCode: string | null;
  lines: string[]; reason: string | null; requestedByName: string | null;
  /** تنبيهٌ أصفر قبل القرار — حذفُ صفّ دفعةٍ يحمل جلسات (§4.jv). */
  warning?: string | null;
  open: boolean; decision: "approved" | "rejected" | null; decidedByName: string | null; closedAt: string | null; delegated: boolean;
  branchEnabled: boolean; askHospital: boolean; suggestDeduct: boolean | null;
  approvePath: string; rejectPath: string; noteKey: "decisionNote" | "note"; rejectNeedsNote: boolean;
  /** للاسترجاع المفتوح: قرارُ «تخفيض كلفة الحالة» كنافذة المسؤول (مراجعةُ Codex على #955). */
  /** لطلب السحب المفتوح: الرصيدُ الآن — نافذةُ «بالسالب» قبل الاعتماد (§4.kb). */
  reserve?: { boxLabel: string; balance: number; amount: number } | null;
  refund?: { amount: number; caseCost: number | null; caseType: string | null; hospitalCustody: boolean; suggestReduceCost: boolean } | null;
}

const fmt = (v: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", { timeZone: "Asia/Baghdad", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true });
};

export const ESCALATIONS_KEY = ["/api/approval-escalations"] as const;

export function ApprovalEscalationsList({ owner = false }: { owner?: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useQuery<{ waitMinutes: number; items: EscalationItem[] }>({ queryKey: ESCALATIONS_KEY });
  const [pending, setPending] = useState<{ item: EscalationItem; decision: "approve" | "reject" } | null>(null);
  const [note, setNote] = useState("");
  const [deduct, setDeduct] = useState<boolean | null>(null);
  const [reduce, setReduce] = useState(false);
  const [warnNegative, setWarnNegative] = useState(false);

  const decide = useMutation({
    mutationFn: async (v: { oldCaseCost?: OldCaseCostInput }) => {
      if (!pending) return;
      const { item, decision } = pending;
      const body: Record<string, unknown> = { [item.noteKey]: note.trim() || null };
      if (decision === "approve" && item.askHospital) body.deductHospital = deduct;
      //  الاسترجاعُ يُرسل قرارَ الكلفة دائماً — بلاه يقع الخادمُ على الافتراض صامتاً.
      if (decision === "approve" && item.refund) body.reduceCost = reduce;
      //  اعتمادُ نقل دفعةٍ إلى قسمٍ آخر: الخادمُ يُري ما يبقى على القسم القديم قبل التنفيذ (§4.kl).
      if (decision === "approve" && item.kind === "fcr") body.oldCaseCost = v.oldCaseCost ?? "ask";
      const res = await fetch(decision === "approve" ? item.approvePath : item.rejectPath, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body),
      });
      if (!res.ok) throw errorFromBody(await res.json().catch(() => null), "حاول مرة أخرى");
    },
    onSuccess: () => {
      toast({ title: pending?.decision === "approve" ? "اعتُمد الطلب" : "رُفض الطلب" });
      oldCost.clear();
      setPending(null);
      queryClient.invalidateQueries({ queryKey: ESCALATIONS_KEY });
      queryClient.invalidateQueries({ queryKey: ["/api/sidebar/badges"] });
    },
    onError: (e: Error, v) => {
      if (oldCost.caught(e, v)) return;
      toast({ title: "لم يُنفَّذ القرار", description: e.message, variant: "destructive" });
      queryClient.invalidateQueries({ queryKey: ESCALATIONS_KEY });
    },
  });

  const oldCost = useOldCaseCost<{ oldCaseCost?: OldCaseCostInput }>((_v, oldCaseCost) => decide.mutate({ oldCaseCost }), decide.isPending);

  const items = data?.items ?? [];
  const open = items.filter((i) => i.open);
  const closed = items.filter((i) => !i.open);

  if (isLoading) return <Card><CardContent className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></CardContent></Card>;
  if (isError) {
    return <Card><CardContent className="py-8 text-center space-y-2">
      <AlertCircle className="w-7 h-7 mx-auto text-destructive" />
      <p className="text-sm text-destructive">{(error as Error)?.message}</p>
    </CardContent></Card>;
  }

  const startDecision = (item: EscalationItem, decision: "approve" | "reject") => {
    setNote("");
    setDeduct(item.askHospital ? item.suggestDeduct : null);
    setReduce(item.refund?.suggestReduceCost ?? false);
    setPending({ item, decision });
  };
  const noteMissing = pending?.decision === "reject" && pending.item.rejectNeedsNote && note.trim().length < 3;
  const deductMissing = pending?.decision === "approve" && pending.item.askHospital && deduct === null;

  return (
    <div className="space-y-3" data-testid="escalations-list">
      {open.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground" data-testid="text-escalations-empty">
          {owner ? "لا طلبَ محوَّلاً إلى مدراء الفروع الآن." : "لا طلبَ محوَّلاً إليك الآن."}
        </CardContent></Card>
      ) : open.map((i) => (
        <EscalationCard key={`${i.kind}-${i.requestId}`} item={i} owner={owner}
          onApprove={() => startDecision(i, "approve")} onReject={() => startDecision(i, "reject")} />
      ))}

      {closed.length > 0 && (
        <div className="space-y-2 pt-2">
          <h3 className="text-sm font-bold text-muted-foreground">أُغلقت في الأيّام الثلاثة الأخيرة</h3>
          {closed.map((i) => <EscalationCard key={`${i.kind}-${i.requestId}`} item={i} owner={owner} />)}
        </div>
      )}

      <AlertDialog open={pending !== null} onOpenChange={(o) => { if (!o && !decide.isPending) setPending(null); }}>
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle data-testid="text-escalation-dialog-title">
              {pending?.decision === "approve" ? "اعتماد الطلب" : "رفض الطلب"} — {pending?.item.title} #{pending?.item.requestId}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.decision === "approve"
                ? "يُنفَّذ الطلبُ الآن كما لو اعتمده المسؤول، ويُسجَّل باسمك «بالتفويض»."
                : "لا يتغيّر شيء، ويصل الطالبَ الرفضُ وسببُه."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pending?.decision === "approve" && pending.item.refund && (
            <div data-testid="escalation-refund-choices">
              <DecisionChoices askHospital={pending.item.askHospital} custody={pending.item.refund.hospitalCustody}
                amount={pending.item.refund.amount} deduct={deduct} setDeduct={setDeduct} reduce={reduce} setReduce={setReduce}
                caseCost={pending.item.refund.caseCost} caseType={pending.item.refund.caseType ?? ""} />
            </div>
          )}
          {pending?.decision === "approve" && pending.item.askHospital && !pending.item.refund && (
            <div className="space-y-1 text-sm" data-testid="escalation-hospital-choice">
              <p>هل يُخصم المسترجَع من نسبة مستشفى العين؟</p>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant={deduct === true ? "default" : "outline"} onClick={() => setDeduct(true)}>نعم</Button>
                <Button type="button" size="sm" variant={deduct === false ? "default" : "outline"} onClick={() => setDeduct(false)}>لا</Button>
              </div>
            </div>
          )}
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} data-testid="input-escalation-note"
            placeholder={pending?.decision === "reject" ? "سبب الرفض — يصل الطالب" : "ملاحظة (اختيارية)"} />
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={decide.isPending}>إلغاء</AlertDialogCancel>
            <Button onClick={() => (pending?.decision === "approve" && pending.item.reserve && pending.item.reserve.amount > pending.item.reserve.balance
                ? setWarnNegative(true) : decide.mutate({}))} disabled={decide.isPending || noteMissing || deductMissing}
              variant={pending?.decision === "reject" ? "destructive" : "default"} data-testid="button-escalation-confirm">
              {decide.isPending && <Loader2 className="h-4 w-4 animate-spin ml-1" />}
              {pending?.decision === "approve" ? "اعتماد" : "رفض"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {pending?.item.reserve && (
        <NegativeReserveConfirm open={warnNegative} boxLabel={pending.item.reserve.boxLabel} balance={pending.item.reserve.balance}
          amount={pending.item.reserve.amount} action="السحب المعتمَد"
          onBack={() => setWarnNegative(false)} onConfirm={() => { setWarnNegative(false); decide.mutate({}); }} />
      )}
      {oldCost.dialog}
    </div>
  );
}

function EscalationCard({ item: i, owner, onApprove, onReject }: {
  item: EscalationItem; owner: boolean; onApprove?: () => void; onReject?: () => void;
}) {
  const testId = `escalation-${i.kind}-${i.requestId}`;
  return (
    <Card data-testid={testId} className={i.open ? "border-amber-300" : "opacity-90"}>
      <CardContent className="p-4 space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">{i.title}</span>
          <span className="text-xs font-mono text-muted-foreground">#{i.requestId}</span>
          <BranchChip name={i.branchName} size="xs" />
          {i.patientName && (
            i.patientId
              ? <Link href={`/patients/${i.patientId}`} className="text-primary underline underline-offset-2">{i.patientName}{i.patientCode ? ` (${i.patientCode})` : ""}</Link>
              : <span>{i.patientName}</span>
          )}
        </div>
        <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
          <span>الطالب: {i.requestedByName ?? "—"}</span>
          <span>قُدِّم: {fmt(i.requestedAt)}</span>
          <span>تحوّل: {fmt(i.escalatedAt)}</span>
          {owner && i.managerNames.length > 0 && <span>إلى: {i.managerNames.join("، ")}</span>}
        </div>
        {i.lines.length > 0 && (
          <div className="rounded-md border bg-muted/30 px-3 py-2 space-y-0.5" data-testid={`${testId}-lines`}>
            {i.lines.map((l, k) => <p key={k}>{l}</p>)}
          </div>
        )}
        {i.reason && <p><span className="text-muted-foreground">السبب: </span>{i.reason}</p>}
        {i.open && i.warning && (
          <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
            data-testid={`${testId}-sessions-warning`}>
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <p>{i.warning}</p>
          </div>
        )}
        {i.open ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" onClick={onApprove} data-testid={`${testId}-approve`}><CheckCircle2 className="h-4 w-4 ml-1" />اعتماد</Button>
            <Button size="sm" variant="outline" className="text-destructive" onClick={onReject} data-testid={`${testId}-reject`}>
              <XCircle className="h-4 w-4 ml-1" />رفض
            </Button>
            {!i.branchEnabled && <Badge variant="outline" className="text-xs">التحويلُ مطفأٌ لهذا الفرع الآن</Badge>}
            {i.remindedAt && <Badge variant="outline" className="text-xs">ذُكِّر بعد ساعة</Badge>}
          </div>
        ) : (
          <p className={i.decision === "approved" ? "text-emerald-700" : "text-red-700"} data-testid={`${testId}-closed`}>
            أُغلق — {i.decision === "approved" ? "اعتمده" : "رفضه"} {i.decidedByName ?? "تلقائياً لتغيّر الطلب"}
            {i.delegated ? " (بالتفويض)" : ""} · {fmt(i.closedAt)}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

interface EscalationSettingsResponse {
  waitMinutes: number; disabledBranchIds: number[];
  branches: Array<{ id: number; name: string; enabled: boolean; managerNames: string[] }>;
}
const SETTINGS_KEY = ["/api/admin/settings/approval-escalation"] as const;

/** إعداداتُ المالك: المهلةُ بالدقائق وتشغيلُ التحويل لكلّ فرع (§4.jy). */
export function ApprovalEscalationSettingsCard() {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<EscalationSettingsResponse>({ queryKey: SETTINGS_KEY });
  const [wait, setWait] = useState("");
  const [disabled, setDisabled] = useState<number[]>([]);
  useEffect(() => {
    if (!data) return;
    setWait(String(data.waitMinutes));
    setDisabled(data.disabledBranchIds);
  }, [data]);

  const save = useMutation({
    mutationFn: async () => {
      await apiRequest("PUT", "/api/admin/settings/approval-escalation", {
        waitMinutes: Number(wait), disabledBranchIds: disabled,
      });
    },
    onSuccess: () => {
      toast({ title: "حُفظت إعداداتُ التحويل" });
      queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      queryClient.invalidateQueries({ queryKey: ESCALATIONS_KEY });
    },
    onError: (e: Error) => toast({ title: "لم تُحفظ", description: e.message, variant: "destructive" }),
  });

  if (isLoading || !data) return null;
  const dirty = String(data.waitMinutes) !== wait
    || [...data.disabledBranchIds].sort().join(",") !== [...disabled].sort().join(",");

  return (
    <Card data-testid="escalation-settings">
      <CardContent className="p-4 space-y-3 text-sm">
        <div className="flex items-center gap-2">
          <Settings2 className="h-4 w-4 text-primary" />
          <span className="font-bold">تحويلُ الاعتماد إلى مدير الفرع</span>
        </div>
        <p className="text-muted-foreground">
          الطلبُ الماليّ الذي لا تقرّره خلال المهلة يتحوّل إلى مدير فرعه أيضاً، وتبقى أنت قادراً على القرار في أيّ وقت.
          وحذفُ دفعةٍ تحمل جلسات يتحوّل أيضاً، ويرى المديرُ أمامه التنبيهَ الأصفر بعدد الجلسات.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span>المهلة بالدقائق:</span>
          <Input className="w-24" inputMode="numeric" value={wait}
            onChange={(e) => setWait(e.target.value.replace(/[^0-9]/g, ""))} data-testid="input-escalation-wait" />
          <span className="text-xs text-muted-foreground">من 5 إلى 1440</span>
        </div>
        <div className="space-y-2">
          {data.branches.map((b) => {
            const on = !disabled.includes(b.id);
            return (
              <div key={b.id} className="flex flex-wrap items-center gap-2" data-testid={`escalation-branch-${b.id}`}>
                <Switch checked={on} data-testid={`switch-escalation-branch-${b.id}`}
                  onCheckedChange={(v) => setDisabled((d) => v ? d.filter((x) => x !== b.id) : [...d, b.id])} />
                <BranchChip name={b.name} size="xs" />
                <span className="text-xs text-muted-foreground">
                  {b.managerNames.length > 0 ? `المدير: ${b.managerNames.join("، ")}` : "لا مديرَ فرعٍ فعّال — يبقى الطلبُ لك"}
                </span>
              </div>
            );
          })}
        </div>
        <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()} data-testid="button-save-escalation">
          {save.isPending && <Loader2 className="h-4 w-4 ml-1 animate-spin" />}حفظ
        </Button>
      </CardContent>
    </Card>
  );
}

/** قسمُ المالك في «طلبات التصحيح»: ما تحوّل إلى مدراء الفروع ومَن قرّره (§4.jy). */
export function OwnerEscalationsSection() {
  return (
    <section id="escalations" className="space-y-3">
      <div className="flex items-center gap-2">
        <Forward className="h-5 w-5 text-primary" />
        <h2 className="text-lg font-bold">طلباتٌ حُوِّلت إلى مدراء الفروع</h2>
      </div>
      <ApprovalEscalationSettingsCard />
      <ApprovalEscalationsList owner />
    </section>
  );
}

export default function ApprovalEscalations() {
  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex items-center gap-2">
        <Forward className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold text-primary">طلبات محوّلة إليك</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        طلبٌ ماليّ في فرعك لم يقرّره المسؤولُ خلال المهلة يتحوّل إليك هنا لتعتمده أو ترفضه. المسؤولُ يستطيع القرار أيضاً، وأوّلُ قرارٍ يُغلق الطلب.
        وكلُّ قرارٍ منك يُسجَّل باسمك «بالتفويض» ويصل المسؤولَ في ملخّصه اليوميّ. وطلبُك أنت لا يتحوّل إليك.
      </p>
      <ApprovalEscalationsList />
    </div>
  );
}
