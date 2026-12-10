import { protocolTitleBoth } from "@shared/medical_terms_en";
// **«اعتمادات العلاج الطبيعي»** (ترحيل ١٩٨، §4.gz — قرارُ المالك ٢٠٢٦-١١-٢٧): العلاماتُ الحمراء في معاينات العلاج الطبيعي التي أرسلها
// فاحصوها للاعتماد — للمسؤول والمشرف العام (سليم) بصلاحياتٍ واحدة. كلُّ طلبٍ بمريضه وفرعه وفاحصه وعلاماته وإجرائها وملاحظة الفاحص؛
// والقرارُ «اعتماد» أو «رفض» **بملاحظةٍ إلزامية** يقرؤها Opus قيداً على الخطّة — بألفاظ بطاقة المعاينة نفسِها. والمحسومُ للعلم في التبويب الثاني.
// **و«خطط Opus»** (§4.ha ١١.٣): ما كتبه Opus بانتظار الاعتماد، والقديمُ (تغيّرت معاينتُه)، والمحسوم — والشارةُ عددُ المنتظر.
import { RedFlagQuestion } from "@/components/physio/ExamFields";
import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, Sparkles } from "lucide-react";
import { JOB_ERROR_TEXTS, OPUS_OUT_OF_LIBRARY_LABEL } from "@shared/physio_agent";
import { arText, OPUS_PLANS_KEY, type OpusPlanRow, type OpusProposalRow } from "@/lib/opus_agent";
import { canApproveProtocols } from "@shared/physio_protocols";
import { useBranchSession } from "@/components/BranchGate";
import { usePermissions } from "@/hooks/usePermissions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { RED_FLAG_URGENCY_AR, type RedFlagReviewSummary } from "@shared/physio_exam_v2";
import { cn } from "@/lib/utils";
import { SubstitutionItem, type SubstitutionView } from "@/components/physio/OpusAssignment";
import { PART_LABELS, type PlanPart } from "@shared/physio_plan_assignment";
import { AI_BRAND } from "@shared/ai_brand";
import { AiAssistedBadge } from "@/components/physio/AiAssistedBadge";
import { AI_ACCESS_REQUESTS_KEY, AI_LAPSE_TEXTS, decideAiAccess, type AiAccessRequestView } from "@/lib/ai_access";
import { APPROVE_LABEL, DECISION_NOTE_PLACEHOLDER, ForbiddenDevicePicker, REJECT_LABEL, requestNoteLabel } from "@/components/physio/RedFlagReviewBox";
import { AttachmentDecision, examAttachmentsKey, type ExamAttachmentView } from "@/components/physio/ExamAttachments";
import { pagesText, sizeText } from "@/components/physio/AiAttachments";
import { attachmentKindAr } from "@shared/physio_exam_attachments";
import { BranchChip } from "@/components/BranchChip";

interface ReviewRow extends RedFlagReviewSummary {
  examId: number; patientId: number; patientName: string | null; patientCode: string | null; branchName: string | null;
  examinerId: number | null; examinerName: string | null; signedAt: string | null; diagnosis: string | null;
  /** §4.he — وسمُ Bionic AI على المعاينة (`null` للقديمة). */
  aiAssisted?: boolean | null;
}

/** نصُّ الخطأ من الخادم كما هو (الملاحظةُ الإلزامية، أو حُسم من قبل) — لا رمزُ الحالة. */
async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "تعذّر تنفيذ الطلب");
  return json;
}

function ReviewCard({ r, decided }: { r: ReviewRow; decided: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [forbidden, setForbidden] = useState<string[]>([]);
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") => postJson(`/api/physio/red-flag-reviews/${r.id}/decide`,
      { decision, note, ...(decision === "approve" && forbidden.length ? { forbiddenDevices: forbidden } : {}) }),
    onSuccess: (_x, decision) => {
      qc.invalidateQueries({ queryKey: ["/api/physio/red-flag-reviews"] });
      qc.invalidateQueries({ queryKey: [`/api/medical/patients/${r.patientId}/exams`] });
      qc.invalidateQueries({ queryKey: [OPUS_PLANS_KEY] });
      toast({ title: decision === "approve" ? "اعتُمدت العلامةُ الحمراء — يعلم الفاحص" : "رُفضت العلامةُ الحمراء — يعلم الفاحص" });
    },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  return (
    <Card className="p-3 space-y-2 min-w-0" data-testid={`approval-row-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className="text-xs text-muted-foreground">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · الفاحص: {r.examinerName ?? "—"}{r.signedAt ? ` · ${formatDateIraq(r.signedAt)} ${formatTimeIraq(r.signedAt)}` : ""}</span>
        <AiAssistedBadge assessment={{ aiAssisted: r.aiAssisted ?? undefined }} testId={`approval-ai-tag-${r.id}`} />
        {decided && (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", r.status === "approved" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800")}>
            {r.status === "approved" ? "اعتُمدت" : "رُفضت"} — {r.decidedByName ?? ""}
          </span>
        )}
      </div>
      {r.diagnosis && <div className="text-xs"><span className="text-muted-foreground">التشخيص: </span><b dir="auto">{r.diagnosis}</b></div>}
      <ul className="m-0 ps-5 list-disc text-sm space-y-1">
        {r.flags.map((f) => (
          <li key={f.key}>
            <RedFlagQuestion flagKey={f.key} questionAr={f.questionAr} className="text-slate-800" />
            <div className="text-xs text-red-800"><b>{RED_FLAG_URGENCY_AR[f.urgency as keyof typeof RED_FLAG_URGENCY_AR] ?? f.urgency}:</b> {f.actionAr}</div>
          </li>
        ))}
      </ul>
      {r.examinerNote && <div className="text-xs text-slate-700">{requestNoteLabel(r, r.examinerId)} ({r.requestedByName ?? "—"}): {r.examinerNote}</div>}
      {decided ? (
        r.decisionNote && <div className="text-xs text-slate-700">ملاحظةُ القرار: {r.decisionNote}</div>
      ) : (
        <div className="space-y-1.5">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={DECISION_NOTE_PLACEHOLDER}
            data-testid={`input-approval-note-${r.id}`} />
          <ForbiddenDevicePicker value={forbidden} onChange={setForbidden} testId={`approval-forbidden-${r.id}`} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="bg-emerald-700 hover:bg-emerald-800" disabled={decide.isPending || !note.trim()} onClick={() => decide.mutate("approve")}
              data-testid={`button-approval-approve-${r.id}`}>{APPROVE_LABEL}</Button>
            <Button size="sm" variant="outline" className="text-red-700 border-red-300" disabled={decide.isPending || !note.trim()} onClick={() => decide.mutate("reject")}
              data-testid={`button-approval-reject-${r.id}`}>{REJECT_LABEL}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

const OPUS_VIEWS = { pending: "بانتظار الاعتماد", unassigned: "بانتظار الإسناد", proposals: "تعديلاتٌ مقترحة", stale: "قدُمت", decided: "المحسومة" } as const;
type OpusView = keyof typeof OPUS_VIEWS;

/** **خطّةُ Opus في الطابور** (§4.ha ١١.٣) — تُفتح «الخطّة المقترحة» في صفحتها، والاعتمادُ هناك بعد قراءتها. */
/** §4.hc — **خطّةٌ معتمَدة بجزءٍ بلا مُسنَد**: لا ينفّذها إلّا المعتمِد حتى تُسنَد. */
interface UnassignedRow { id: number; titleAr: string; patientId: number; patientName: string; patientCode: string | null; branchName: string | null;
  opusVersion: number | null; decidedAt: string | null; decidedByName: string | null; sessionsDone: number; totalSessions: number | null; missingParts: PlanPart[]; parts: PlanPart[] }
function UnassignedCard({ r }: { r: UnassignedRow }) {
  return (
    <Card className="p-3 space-y-1.5 min-w-0 border-amber-300" data-testid={`opus-unassigned-row-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-900">ينقصه: {r.missingParts.map((p) => PART_LABELS[p]).join(" و")}</span>
      </div>
      <div className="text-sm" dir="auto">{protocolTitleBoth(r.titleAr, (r as { titleEn?: string | null }).titleEn)}</div>
      <div className="text-xs text-muted-foreground">
        {r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · {arText(r.sessionsDone)}{r.totalSessions ? ` من ${arText(r.totalSessions)}` : ""} جلسة نُفّذت
        {r.decidedByName ? ` · اعتمدها ${r.decidedByName}` : ""}{r.decidedAt ? ` ${arText(formatDateIraq(r.decidedAt))}` : ""}
      </div>
      <div>
        <Link href={`/physio/plans/${r.id}?assign=1`}>
          <Button size="sm" className="bg-violet-700 hover:bg-violet-800" data-testid={`button-assign-unassigned-${r.id}`}>إسناد</Button>
        </Link>
      </div>
    </Card>
  );
}

function OpusPlanCard({ r, view }: { r: OpusPlanRow; view: Exclude<OpusView, "proposals" | "unassigned"> }) {
  return (
    <Card className="p-3 space-y-1.5 min-w-0 border-violet-200" data-testid={`opus-plan-row-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", r.outOfLibrary ? "bg-violet-100 text-violet-800" : "bg-teal-100 text-teal-800")}>
          {r.outOfLibrary ? OPUS_OUT_OF_LIBRARY_LABEL : "من المكتبة"}
        </span>
        {r.revising && <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-violet-600 text-white" data-testid={`opus-plan-revising-${r.id}`}>يعيد Bionic AI كتابتها</span>}
        <AiAssistedBadge assessment={{ aiAssisted: r.aiAssisted ?? undefined }} testId={`opus-plan-ai-tag-${r.id}`} />
        {view === "decided" && <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-emerald-100 text-emerald-800">{r.status === "approved" ? "اعتُمدت" : "أُغلقت"}{r.decidedByName ? ` — ${r.decidedByName}` : ""}</span>}
      </div>
      <div className="text-sm" dir="auto">{protocolTitleBoth(r.titleAr, (r as { titleEn?: string | null }).titleEn)}</div>
      <div className="text-xs text-muted-foreground">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · الفاحص: {r.examinerName ?? "—"} · كتبها Bionic AI {arText(formatDateIraq(r.createdAt))} {arText(formatTimeIraq(r.createdAt))}</div>
      {r.staleReason && <div className="text-xs text-amber-900">قدُمت: {JOB_ERROR_TEXTS[r.staleReason] ?? "تغيّرت المعاينةُ بعد كتابتها"}</div>}
      <div>
        <Link href={`/physio/plans/${r.id}`}>
          <Button size="sm" className="bg-violet-700 hover:bg-violet-800 gap-1" data-testid={`button-open-opus-plan-${r.id}`}>
            <Sparkles className="w-4 h-4" /> {view === "decided" ? "افتح الخطّة" : "اعرض الخطّة المقترحة"}
          </Button>
        </Link>
      </div>
    </Card>
  );
}

/** **اقتراحُ Opus على خطّةٍ معتمَدة** (§4.hb ١٠.٥) — يُفتح في صفحة الخطّة، والحفظُ هناك بعد قراءة الفرق. */
function OpusProposalCard({ r }: { r: OpusProposalRow & { stale?: boolean } }) {
  return (
    <Card className="p-3 space-y-1.5 min-w-0 border-violet-200" data-testid={`opus-proposal-row-${r.jobId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-violet-100 text-violet-800">على النسخة {arText(r.baseVersion ?? 0)}</span>
        {r.stale && <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-900">قدُم — عُدّلت الخطّة بعده</span>}
      </div>
      <div className="text-sm" dir="auto">{protocolTitleBoth(r.titleAr, (r as { titleEn?: string | null }).titleEn)}</div>
      {r.request && <div className="text-xs" dir="auto"><span className="text-muted-foreground">الطلب: </span>«{r.request}»</div>}
      {r.diffSummaryAr && <div className="text-xs text-slate-700">ما يتغيّر: {r.diffSummaryAr}</div>}
      <div className="text-xs text-muted-foreground">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · طلبه {r.requestedByName ?? "—"}{r.finishedAt ? ` · أنهاه Bionic AI ${arText(formatDateIraq(r.finishedAt))} ${arText(formatTimeIraq(r.finishedAt))}` : ""}</div>
      <div>
        <Link href={`/physio/plans/${r.planId}`}>
          <Button size="sm" className="bg-violet-700 hover:bg-violet-800 gap-1" data-testid={`button-open-opus-proposal-${r.jobId}`}><Sparkles className="w-4 h-4" /> راجِع الفرق واحفظ</Button>
        </Link>
      </div>
    </Card>
  );
}

/** §4.hf — **طلبُ استعمال Bionic AI** لمعاينةٍ بعينها: للمسؤول العام وحده — «اعتماد» يفتح القسمَ لتلك المسوّدة أو المعاينة وحدها، و«رفض» بملاحظةٍ اختيارية تصل الطالب. */
type AiAccessRow = AiAccessRequestView & { mine?: boolean; patientId: number; patientName: string | null; patientCode: string | null; branchName: string | null };
function AiAccessCard({ r, decided }: { r: AiAccessRow; decided: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") => decideAiAccess(r.id, decision, note),
    onSuccess: (_d, decision) => {
      toast({ title: decision === "approve" ? "اعتُمد الطلب — يُفتح قسمُ Bionic AI لهذه المعاينة" : "رُفض الطلب — يصل الطالبَ سببُه" });
      qc.invalidateQueries({ queryKey: ["/api/physio/red-flag-reviews", "pending-count"] });
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/physio/ai-access") });
    },
    onError: (e: any) => {
      toast({ title: "خطأ", description: e?.message ?? "تعذّر القرار", variant: "destructive" });
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/physio/ai-access") });
    },
  });
  const when = (iso: string | null) => (iso ? `${arText(formatDateIraq(iso))} ${arText(formatTimeIraq(iso))}` : "");
  return (
    <Card className="p-3 space-y-2 min-w-0 border-violet-200" data-testid={`ai-access-row-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold",
          r.status === "approved" ? "bg-emerald-100 text-emerald-800" : r.status === "rejected" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-900")}>
          {r.status === "approved" ? "اعتُمد" : r.status === "rejected" ? "رُفض" : r.status === "lapsed" ? "سقط" : r.status === "withdrawn" ? "سُحب" : "بانتظار قرارك"}
        </span>
        <span className="text-[11px] text-muted-foreground">{r.draftId ? "معاينةٌ لم تُوقَّع" : "معاينةٌ موقَّعة — «اطلب خطّة»"}</span>
      </div>
      <div className="text-xs text-muted-foreground">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · طلبه {r.requestedByName} {when(r.requestedAt)}</div>
      {r.note && <div className="text-sm" dir="auto"><span className="text-muted-foreground">ملاحظتُه: </span>«{r.note}»</div>}
      {decided ? (
        <div className="text-xs text-slate-700">قرار {r.decidedByName ?? "—"} {when(r.decidedAt)}{r.decisionNote ? ` — «${r.decisionNote}»` : ""}
          {r.lapseReason ? ` — ${AI_LAPSE_TEXTS[r.lapseReason] ?? ""}` : ""}</div>
      ) : (
        <>
          <Textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختيارية) — تصل الطالب" className="text-sm"
            data-testid={`ai-access-note-${r.id}`} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="bg-violet-700 hover:bg-violet-800 gap-1" disabled={decide.isPending} onClick={() => decide.mutate("approve")}
              data-testid={`button-ai-access-approve-${r.id}`}><Sparkles className="w-4 h-4" /> اعتماد</Button>
            <Button size="sm" variant="outline" className="text-red-700 border-red-300" disabled={decide.isPending} onClick={() => decide.mutate("reject")}
              data-testid={`button-ai-access-reject-${r.id}`}>رفض</Button>
          </div>
        </>
      )}
    </Card>
  );
}

function Seg<T extends string>({ value, options, onChange, prefix, counts, muted }: { value: T; options: Record<T, string>; onChange: (v: T) => void; prefix: string;
  counts?: Partial<Record<T, number>>; /** عددٌ باهت (يُنتبه له، لا ينتظر قراراً) — «قدُمت». */ muted?: Partial<Record<T, number>> }) {
  return (
    <div className="inline-flex flex-wrap rounded-md border overflow-hidden text-sm" role="group">
      {(Object.keys(options) as T[]).map((v) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={cn("px-3 py-1.5 inline-flex items-center gap-1.5", value === v ? "bg-primary text-primary-foreground" : "bg-white")} data-testid={`${prefix}-${v}`}>
          {options[v]}
          {counts?.[v] ? <span className={cn("rounded-full px-1.5 text-[11px] font-bold", value === v ? "bg-white/25" : "bg-red-600 text-white")}>{arText(counts[v]!)}</span> : null}
          {!counts?.[v] && muted?.[v] ? <span className={cn("rounded-full px-1.5 text-[11px] font-semibold", value === v ? "bg-white/25" : "bg-slate-200 text-slate-700")}
            data-testid={`${prefix}-${v}-muted`}>{arText(muted[v]!)}</span> : null}
        </button>
      ))}
    </div>
  );
}

export default function PhysioApprovals() {
  //  الصفحةُ للمعتمِد وحده (الخادمُ يردّ غيرَه ٤٠٣) — فلا تبويبان و«تعذّر التحميل» لمن فتح الرابطَ بيده.
  const branchSession = useBranchSession();
  const permissions = usePermissions();
  const approver = canApproveProtocols(branchSession ? { ...branchSession, permissions } as any : null);
  if (branchSession && !approver) {
    return (
      <div className="max-w-4xl mx-auto space-y-3" dir="rtl">
        <h1 className="text-xl font-bold flex items-center gap-2"><ShieldAlert className="w-5 h-5 text-red-700" /> اعتمادات العلاج الطبيعي</h1>
        <Card className="p-4 text-sm text-muted-foreground" data-testid="approvals-not-approver">لصلاحية المعتمِد وحده (المسؤول والمشرف العام).</Card>
      </div>
    );
  }
  return <PhysioApprovalsInner />;
}

type AttachmentApprovalRow = ExamAttachmentView & { patientName: string | null; patientCode: string | null; branchName: string | null;
  diagnosis: string | null; signedAt: string | null; examinerName: string | null };

/** §4.im التكملة — بطاقةُ مرفقٍ بعد التوقيع في طابور المعتمِد. */
function AttachmentApprovalCard({ r }: { r: AttachmentApprovalRow }) {
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["/api/physio/exam-attachments"] });
    void qc.invalidateQueries({ queryKey: ["/api/physio/red-flag-reviews", "pending-count"] });
    if (r.examId) void qc.invalidateQueries({ queryKey: examAttachmentsKey(r.examId) });
  };
  return (
    <Card className="p-3 space-y-2 min-w-0" data-testid={`attachment-approval-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/patients/${r.patientId}`} className="font-semibold hover:underline">{r.patientName ?? "—"}{r.patientCode ? ` (${r.patientCode})` : ""}</Link>
        <span className="text-xs text-muted-foreground">{r.branchName ? <BranchChip name={r.branchName} size="xs" /> : "—"} · الفاحص: {r.examinerName ?? "—"}{r.signedAt ? ` · ${formatDateIraq(r.signedAt)}` : ""}</span>
        {r.status !== "pending" && (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", r.status === "approved" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800")}>
            {r.status === "approved" ? "اعتُمد" : "رُفض"} — {r.decidedByName ?? ""}
          </span>
        )}
      </div>
      {r.diagnosis && <div className="text-xs"><span className="text-muted-foreground">التشخيص: </span><b dir="auto">{r.diagnosis}</b></div>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <a href={r.fileUrl} target="_blank" rel="noreferrer" className="text-sky-900 hover:underline font-semibold" data-testid={`attachment-approval-file-${r.id}`}>
          {attachmentKindAr(r.kind)} — افتح الملفّ
        </a>
        <span className="text-xs text-muted-foreground">{r.pages ? `${pagesText(r.pages)} · ` : ""}{sizeText(r.sizeBytes)} · أضافه {r.addedByName ?? "—"}{r.createdAt ? ` · ${formatDateIraq(r.createdAt)} ${formatTimeIraq(r.createdAt)}` : ""}</span>
      </div>
      {r.status === "rejected" && r.decisionNote && <div className="text-xs text-red-800">السبب: {r.decisionNote}</div>}
      {r.status === "pending" && <AttachmentDecision a={r} onDone={done} testPrefix="attachment-approval" />}
    </Card>
  );
}

function PhysioApprovalsInner() {
  const isAdmin = Boolean(useBranchSession()?.isAdmin);
  const [kind, setKind] = useState<"redflags" | "opus" | "substitutes" | "aiaccess" | "attachments">(() => {
    const t = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") : null;
    return t === "opus" || t === "substitutes" || t === "aiaccess" || t === "attachments" ? t : "redflags";
  });
  //  §4.im التكملة — مرفقاتٌ أضافها الأخصائيُّ بعد توقيع المعاينة تنتظر الاعتماد.
  const [attView, setAttView] = useState<"pending" | "decided">("pending");
  const tq = useQuery<{ rows: AttachmentApprovalRow[] }>({
    queryKey: ["/api/physio/exam-attachments", attView],
    queryFn: async () => (await apiRequest("GET", `/api/physio/exam-attachments?view=${attView}`)).json(),
    enabled: kind === "attachments",
  });
  const trows = tq.data?.rows ?? [];
  //  §4.hf — طلباتُ استعمال Bionic AI: للمسؤول العام والمشرف العام (قرارُ المالك ٢٠٢٦-١٢-٠١) — والصفحةُ كلُّها للمعتمِد.
  const [aiView, setAiView] = useState<"pending" | "decided">("pending");
  const aq = useQuery<{ rows: AiAccessRow[] }>({
    queryKey: AI_ACCESS_REQUESTS_KEY(aiView),
    queryFn: async () => (await apiRequest("GET", `/api/physio/ai-access/requests?view=${aiView}`)).json(),
    enabled: kind === "aiaccess",
  });
  const arows = aq.data?.rows ?? [];
  const [subView, setSubView] = useState<"pending" | "decided">("pending");
  const viewerId = useBranchSession()?.userId ?? null;
  const [view, setView] = useState<"pending" | "decided">("pending");
  const [opusView, setOpusView] = useState<OpusView>("pending");
  const counts = useQuery<{ count: number; aiAccess?: number; redFlags?: number; opusPlans?: number; opusStale?: number; opusProposals?: number; opusUnassigned?: number; substitutes?: number; attachments?: number }>({
    queryKey: ["/api/physio/red-flag-reviews", "pending-count"],
    queryFn: async () => (await apiRequest("GET", "/api/physio/red-flag-reviews/pending-count")).json(),
  });
  const q = useQuery<{ rows: ReviewRow[] }>({
    queryKey: ["/api/physio/red-flag-reviews", view],
    queryFn: async () => (await apiRequest("GET", `/api/physio/red-flag-reviews?view=${view}`)).json(),
    enabled: kind === "redflags",
  });
  const oq = useQuery<{ rows: any[] }>({
    queryKey: [OPUS_PLANS_KEY, opusView],
    queryFn: async () => (await apiRequest("GET", `${OPUS_PLANS_KEY}?view=${opusView}`)).json(),
    enabled: kind === "opus",
  });
  //  §4.hc — طلباتُ البديل لغياب المُسنَد.
  const sq = useQuery<{ rows: SubstitutionView[] }>({
    queryKey: ["/api/physio/substitutes", subView],
    queryFn: async () => (await apiRequest("GET", `/api/physio/substitutes?view=${subView}`)).json(),
    enabled: kind === "substitutes",
  });
  const srows = sq.data?.rows ?? [];
  const rows = q.data?.rows ?? [];
  const orows = oq.data?.rows ?? [];
  return (
    <div className="max-w-4xl mx-auto space-y-3" dir="rtl">
      <h1 className="text-xl font-bold flex items-center gap-2"><ShieldAlert className="w-5 h-5 text-red-700" /> اعتمادات العلاج الطبيعي</h1>
      <Seg value={kind} onChange={setKind} prefix="approvals-kind"
        options={{ redflags: "العلامات الحمراء", opus: `خطط ${AI_BRAND}`, substitutes: "البدلاء", aiaccess: `طلبات ${AI_BRAND}`, attachments: "المرفقات" }}
        counts={{ redflags: counts.data?.redFlags ?? 0, opus: (counts.data?.opusPlans ?? 0) + (counts.data?.opusProposals ?? 0) + (counts.data?.opusUnassigned ?? 0),
          substitutes: counts.data?.substitutes ?? 0, aiaccess: counts.data?.aiAccess ?? 0, attachments: counts.data?.attachments ?? 0 }} />
      {kind === "attachments" ? (
        <>
          <p className="text-xs text-muted-foreground">
            تقاريرُ وصورُ رنينٍ وأشعّة أضافها الأخصائيّون إلى معاينةٍ بعد توقيعها. لا يقرؤها {AI_BRAND} قبل اعتمادك؛ والاعتمادُ يجعل ما كتبه على المعاينة
            ولم يُعتمد «قديماً»، والخطّةُ المعتمَدة لا تتغيّر — «أعِده إلى {AI_BRAND}» ليأخذ المرفق. والرفضُ بسببٍ يصل مَن أضافه، والملفُّ يبقى في مستندات المريض.
          </p>
          <Seg value={attView} onChange={setAttView} prefix="attachments-view" options={{ pending: "بانتظار القرار", decided: "المحسومة" }}
            counts={{ pending: counts.data?.attachments ?? 0 }} />
          {tq.isLoading ? <Card className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</Card>
            : tq.isError ? <Card className="p-4 text-sm text-red-700">تعذّر التحميل.</Card>
              : trows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground" data-testid="attachments-empty">{attView === "pending" ? "لا مرفقَ ينتظر القرار." : "لا قرارات بعد."}</Card>
                : <div className="space-y-2">{trows.map((r) => <AttachmentApprovalCard key={r.id} r={r} />)}</div>}
        </>
      ) : kind === "aiaccess" ? (
        <>
          <p className="text-xs text-muted-foreground">
            أخصائيّون ضغطوا «استعن بـ {AI_BRAND} لكتابة الخطة العلاجية» وليس لهم «استخدام {AI_BRAND} بلا اعتماد». الاعتمادُ يفتح القسمَ لتلك المعاينة وحدها
            (لا إذناً دائماً)، والرفضُ تصل ملاحظتُه الطالب. والحدُّ الشهريّ لتكلفة {AI_BRAND} باقٍ مع كلّ اعتماد.
            {isAdmin ? " ولمن تثق به أشعِل المفتاحَ في نافذة المستخدم فلا يحتاج طلباً." : ""}
          </p>
          <Seg value={aiView} onChange={setAiView} prefix="ai-access-view" options={{ pending: "بانتظار القرار", decided: "المحسومة" }}
            counts={{ pending: counts.data?.aiAccess ?? 0 }} />
          {aq.isLoading ? <Card className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</Card>
            : aq.isError ? <Card className="p-4 text-sm text-red-700">تعذّر التحميل.</Card>
              : arows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground" data-testid="ai-access-empty">{aiView === "pending" ? `لا طلبَ لاستعمال ${AI_BRAND} ينتظر القرار.` : "لا قرارات بعد."}</Card>
                : <div className="space-y-2">{arows.map((r) => <AiAccessCard key={r.id} r={r} decided={aiView === "decided"} />)}</div>}
        </>
      ) : kind === "substitutes" ? (
        <>
          <p className="text-xs text-muted-foreground">
            مُسنَدون سيغيبون طلبوا بديلاً من منفّذي فرعهم. لا ينفّذ البديلُ شيئاً قبل اعتمادك، ويصل القرارُ صاحبَ الطلب والبديل. والرفضُ بسببٍ يصله.
          </p>
          <Seg value={subView} onChange={setSubView} prefix="substitutes-view" options={{ pending: "بانتظار القرار", decided: "المحسومة" }}
            counts={{ pending: counts.data?.substitutes ?? 0 }} />
          {sq.isLoading ? <Card className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</Card>
            : sq.isError ? <Card className="p-4 text-sm text-red-700">تعذّر التحميل.</Card>
              : srows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground" data-testid="substitutes-empty">{subView === "pending" ? "لا طلبَ بديلٍ ينتظر القرار." : "لا قرارات بعد."}</Card>
                : <div className="space-y-2">{srows.map((r) => <SubstitutionItem key={r.id} s={r} viewerId={viewerId} approver testPrefix="approval-sub" />)}</div>}
        </>
      ) : kind === "redflags" ? (
        <>
          <p className="text-xs text-muted-foreground">
            علاماتٌ حمراء في معاينات العلاج الطبيعي أرسلها الفاحصون. الإجراءُ العاجل ظهر للفاحص لحظةَ المعاينة؛ وهنا القرار: الاعتمادُ يسمح لـ Bionic AI
            بكتابة الخطّة وملاحظتُك قيدٌ عليها، والرفضُ يوقفها وتبقى الإحالة.
          </p>
          <Seg value={view} onChange={setView} prefix="approvals-view" options={{ pending: "بانتظار القرار", decided: "المحسومة" }} />
          {q.isLoading ? <Card className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</Card>
            : q.isError ? <Card className="p-4 text-sm text-red-700">تعذّر التحميل.</Card>
              : rows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground" data-testid="approvals-empty">{view === "pending" ? "لا علامةَ حمراء تنتظر القرار." : "لا قرارات بعد."}</Card>
                : <div className="space-y-2">{rows.map((r) => <ReviewCard key={r.id} r={r} decided={view === "decided"} />)}</div>}
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            خططٌ كتبها Bionic AI من معاينات العلاج الطبيعي. لا يراها المعالجون قبل اعتمادك؛ افتح كلّاً منها واقرأها ثمّ اعتمدها أو احذفها.
            و«تعديلاتٌ مقترحة» ما كتبه Bionic AI بطلبك على خططٍ معتمَدة — تُحفظ نسخةً جديدة بعد قراءة الفرق.
            و«بانتظار الإسناد» خططٌ معتمَدة لم يُسنَد جزءٌ منها — لا ينفّذها أحدٌ قبل إسنادها إلّا المسؤولُ والمشرفُ العام.
            و«قدُمت» خططٌ تغيّرت معاينتُها بعد كتابتها — لا تُعتمد، تُحذف ويُعاد الكتابة.
          </p>
          <Seg value={opusView} onChange={setOpusView} prefix="opus-view" options={OPUS_VIEWS}
            counts={{ pending: counts.data?.opusPlans ?? 0, unassigned: counts.data?.opusUnassigned ?? 0, proposals: counts.data?.opusProposals ?? 0 }}
            muted={{ stale: counts.data?.opusStale ?? 0 }} />
          {oq.isLoading ? <Card className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</Card>
            : oq.isError ? <Card className="p-4 text-sm text-red-700">تعذّر التحميل.</Card>
              : orows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground" data-testid="opus-plans-empty">{opusView === "pending" ? "لا خطّةَ من Bionic AI تنتظر الاعتماد."
                : opusView === "unassigned" ? "كلُّ الخطط المعتمَدة مُسنَدة."
                : opusView === "proposals" ? "لا تعديلَ من Bionic AI ينتظر حفظك." : opusView === "stale" ? "لا خطّةَ قديمة." : "لا قرارات بعد."}</Card>
                : opusView === "unassigned" ? <div className="space-y-2">{orows.map((r) => <UnassignedCard key={r.id} r={r as UnassignedRow} />)}</div>
                : opusView === "proposals" ? <div className="space-y-2">{orows.map((r) => <OpusProposalCard key={r.jobId} r={r as OpusProposalRow} />)}</div>
                : <div className="space-y-2">{orows.map((r) => <OpusPlanCard key={r.id} r={r as OpusPlanRow} view={opusView} />)}</div>}
        </>
      )}
    </div>
  );
}
