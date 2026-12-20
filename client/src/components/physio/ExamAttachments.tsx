// **مرفقاتُ المعاينة بعد توقيعها** (طلبُ المالك ٢٠٢٦-١٢-٠٤، ترحيل ٢٣٢ — §4.im التكملة): «إضافةُ مرفقٍ بعد التوقيع من المختصّ أو سليم أو أنا،
// وإن أضافه المختصّ نعتمده أنا أو سليم». المعتمِدُ يضيفه معتمَداً، والأخصائيُّ يضيفه «بانتظار الاعتماد» فلا يقرؤه Bionic AI قبل القرار.
// والقرارُ هنا على البطاقة أو في «اعتمادات العلاج الطبيعي». والمعتمَدُ يغيّر المعاينة: ما كتبه Bionic AI عليها ولم يُعتمد يقدُم،
// والخطّةُ المعتمَدة باقية — يأخذ المرفقَ «أعِده إلى Bionic AI».
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, ImageIcon, Paperclip, Trash2, ShieldAlert, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { compressImageForUpload } from "@/lib/compress_image";
import { ATTACHMENT_KINDS, ATTACHMENT_ACCEPT, ATTACHMENT_LIMITS, ATTACHMENT_PRIVACY_NOTE, attachmentKindAr } from "@shared/physio_exam_attachments";
import { ar } from "@/lib/opus_agent";
import { pagesText, sizeText } from "@/components/physio/AiAttachments";
import { useConfirmDelete } from "@/components/ConfirmDelete";

export interface ExamAttachmentView {
  id: number; documentId: number; kind: string; mime: string; pages: number | null; sizeBytes: number; createdAt: string; addedByName: string | null;
  fileUrl: string; examId: number | null; patientId: number; status: "pending" | "approved" | "rejected"; afterSign: boolean; addedById: number | null;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; removedAt: string | null;
}
interface ListResponse { attachments: ExamAttachmentView[]; canAdd: boolean; isApprover: boolean; viewerId: number | null }

export const examAttachmentsKey = (examId: number) => [`/api/physio/exams/${examId}/attachments`];

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "تعذّر تنفيذ الطلب");
  return json;
}

export const STATUS_LABEL: Record<ExamAttachmentView["status"], string> = { approved: "يقرؤه Bionic AI", pending: "بانتظار اعتماد المسؤول أو المشرف العام", rejected: "رُفض" };

/** قرارُ المعتمِد على مرفقٍ منتظر — الرفضُ بسببٍ يصل مَن أضافه. */
export function AttachmentDecision({ a, onDone, testPrefix = "exam-attachment" }: { a: ExamAttachmentView; onDone: () => void; testPrefix?: string }) {
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "approve" | "reject") => {
    setBusy(true);
    try {
      await postJson(`/api/physio/exam-attachments/${a.id}/decide`, { decision, note });
      toast({ title: decision === "approve" ? "اعتُمد المرفق — صار يقرؤه Bionic AI" : "رُفض المرفق — بقي في مستندات المريض", description: "يعلم مَن أضافه." });
      onDone();
    } catch (e: any) { toast({ title: "خطأ", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-1.5 w-full" data-testid={`${testPrefix}-decide-${a.id}`}>
      <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="text-sm" placeholder="ملاحظة (إلزاميةٌ للرفض — تصل مَن أضافه)"
        data-testid={`${testPrefix}-note-${a.id}`} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className="gap-1 bg-emerald-700 hover:bg-emerald-800" disabled={busy} onClick={() => void decide("approve")}
          data-testid={`${testPrefix}-approve-${a.id}`}><Check className="w-4 h-4" /> اعتماد</Button>
        <Button type="button" size="sm" variant="outline" className="gap-1 border-red-300 text-red-800" disabled={busy || !note.trim()} onClick={() => void decide("reject")}
          data-testid={`${testPrefix}-reject-${a.id}`}><X className="w-4 h-4" /> رفض</Button>
      </div>
    </div>
  );
}

export function ExamAttachments({ examId }: { examId: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const q = useQuery<ListResponse>({ queryKey: examAttachmentsKey(examId) });
  const [kind, setKind] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  const data = q.data;
  if (!data) return null;
  const items = data.attachments;
  if (!items.length && !data.canAdd) return null;
  const live = items.filter((a) => a.status !== "rejected");
  const full = live.length >= ATTACHMENT_LIMITS.maxCount;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: examAttachmentsKey(examId) });
    void qc.invalidateQueries({ queryKey: ["/api/physio/exam-attachments"] });
    void qc.invalidateQueries({ queryKey: ["/api/physio/red-flag-reviews", "pending-count"] });
  };
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", await compressImageForUpload(file));
      fd.append("kind", kind);
      const res = await fetch(`/api/physio/exams/${examId}/attachments`, { method: "POST", credentials: "include", body: fd });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "تعذّر رفع الملفّ");
      toast({
        title: json?.attachment?.status === "approved" ? "أُرفق الملفّ بالمعاينة" : "أُرفق الملفّ — بانتظار الاعتماد",
        description: json?.attachment?.status === "approved"
          ? "يقرؤه Bionic AI من الآن، وحُفظ في مستندات المريض. الخطّةُ المعتمَدة لا تتغيّر — «أعِده إلى Bionic AI» ليأخذه."
          : "لا يقرؤه Bionic AI قبل أن يعتمده المسؤولُ أو المشرفُ العام، وقد نُبّها. وحُفظ في مستندات المريض.",
      });
      setKind("");
      refresh();
    } catch (e: any) { toast({ title: "خطأ", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };
  const remove = async (id: number) => {
    setBusy(true);
    try { await postJson(`/api/physio/exam-attachments/${id}/remove`, {}); toast({ title: "أُزيل المرفق من المعاينة", description: "يبقى في مستندات المريض." }); refresh(); }
    catch (e: any) { toast({ title: "خطأ", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };
  return (
    <section dir="rtl" className="mb-2 rounded-lg border border-sky-200 bg-sky-50/50 p-2 flex flex-col gap-2 min-w-0" data-testid={`exam-attachments-${examId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-sky-900 flex items-center gap-1"><Paperclip className="w-4 h-4" /> مرفقاتُ المعاينة لـ Bionic AI</span>
        {data.canAdd && !open && !full && (
          <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs border-sky-400 text-sky-900" onClick={() => setOpen(true)}
            data-testid={`button-exam-attachment-open-${examId}`}><Paperclip className="w-3.5 h-3.5" /> إضافة مرفق</Button>
        )}
      </div>
      {items.length > 0 && (
        <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
          {items.map((a, i) => {
            const own = a.addedById != null && a.addedById === data.viewerId;
            const mayRemove = a.status !== "rejected" && (data.isApprover || (own && a.status === "pending"));
            return (
              <li key={a.id} className={cn("flex flex-col gap-1.5 rounded-md border bg-white px-2 py-1.5 text-sm min-w-0",
                a.status === "pending" ? "border-amber-300" : a.status === "rejected" ? "border-red-200 opacity-80" : "border-sky-200")}
                data-testid={`exam-attachment-${a.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                  <a href={a.fileUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 min-w-0 text-sky-900 hover:underline">
                    {a.mime === "application/pdf" ? <FileText className="w-4 h-4 shrink-0" /> : <ImageIcon className="w-4 h-4 shrink-0" />}
                    <span className="truncate">المرفق {ar(i + 1)} — {attachmentKindAr(a.kind)}</span>
                  </a>
                  <span className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    {a.pages ? <span>{pagesText(a.pages)}</span> : null}
                    <span>{sizeText(a.sizeBytes)}</span>
                    {mayRemove && (
                      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-red-700 hover:bg-red-50" disabled={busy}
                        onClick={() => askDelete({
                          title: `إزالة المرفق ${ar(i + 1)} — ${attachmentKindAr(a.kind)} من المعاينة؟`,
                          note: "يبقى الملفُّ في مستندات المريض.",
                          confirmLabel: "نعم، أزِل",
                          onConfirm: () => void remove(a.id),
                        })} data-testid={`button-exam-attachment-remove-${a.id}`} aria-label="أزِل المرفق من المعاينة">
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className={cn("rounded-full px-2 py-0.5 font-semibold", a.status === "approved" ? "bg-emerald-100 text-emerald-800"
                    : a.status === "pending" ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800")} data-testid={`exam-attachment-status-${a.id}`}>
                    {STATUS_LABEL[a.status]}
                  </span>
                  {a.afterSign && <span className="text-slate-600">أُضيف بعد التوقيع{a.addedByName ? ` — ${a.addedByName}` : ""}</span>}
                  {a.decidedByName && a.afterSign && a.status !== "pending" && <span className="text-slate-600">{a.status === "approved" ? "اعتمده" : "رفضه"} {a.decidedByName}</span>}
                  {a.status === "rejected" && a.decisionNote && <span className="text-red-800">السبب: {a.decisionNote}</span>}
                </div>
                {a.status === "pending" && data.isApprover && <AttachmentDecision a={a} onDone={refresh} />}
              </li>
            );
          })}
        </ul>
      )}
      {confirmDeleteDialog}
      {data.canAdd && open && (
        full ? <p className="m-0 text-xs text-slate-700">بلغت المرفقاتُ حدَّها ({ar(ATTACHMENT_LIMITS.maxCount)}) — أزِل واحداً لتضيف غيره.</p> : (
          <div className="flex flex-col gap-2" data-testid={`exam-attachment-add-${examId}`}>
            <p className="m-0 flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" /><span>{ATTACHMENT_PRIVACY_NOTE}{data.isApprover ? "" : " ولا يقرؤه Bionic AI قبل أن يعتمده المسؤولُ أو المشرفُ العام."}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={busy}
                className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" data-testid={`select-exam-attachment-kind-${examId}`} aria-label="نوعُ المرفق">
                <option value="">نوعُ المرفق…</option>
                {ATTACHMENT_KINDS.map((k) => <option key={k.code} value={k.code}>{k.ar}</option>)}
              </select>
              <input ref={inputRef} type="file" accept={ATTACHMENT_ACCEPT} className="hidden" data-testid={`input-exam-attachment-file-${examId}`}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (inputRef.current) inputRef.current.value = "";
                  if (f && kind) await upload(f);
                }} />
              <Button type="button" size="sm" variant="outline" className="gap-1 border-sky-400 text-sky-900" disabled={busy || !kind}
                onClick={() => inputRef.current?.click()} data-testid={`button-exam-attachment-add-${examId}`}>
                <Paperclip className="w-4 h-4" /> {kind ? "اختر الملفّ" : "اختر النوعَ أوّلاً"}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>إغلاق</Button>
            </div>
          </div>
        )
      )}
    </section>
  );
}
