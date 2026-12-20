// **مرفقاتٌ لـ Bionic AI** (طلبُ المالك ٢٠٢٦-١٢-٠٤ — §4.im): تقريرٌ طبّيّ أو صورةُ رنينٍ أو أشعّة يدرسها مع المعاينة إن لزم.
// اختياريّ؛ والملفُّ يُحفظ في مستندات المريض أيضاً. وقرارُ المالك في الخصوصية: **يُرسَل كما هو بتنبيه** — فالتنبيهُ ظاهرٌ فوق زرّ الرفع.
// لا يُغيَّر والوكيلُ يعمل (الخادمُ يردّ ٤٠٩ `job_active`)، وتغييرُه بعد أن كتب يجعل ما كتبه «على النسخة السابقة».
import { useRef, useState } from "react";
import { FileText, ImageIcon, Paperclip, Trash2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ATTACHMENT_KINDS, ATTACHMENT_ACCEPT, ATTACHMENT_LIMITS, ATTACHMENT_PRIVACY_NOTE, attachmentKindAr } from "@shared/physio_exam_attachments";
import type { DraftAttachment } from "@/lib/exam_draft";
import { ar } from "@/lib/opus_agent";
import { useConfirmDelete } from "@/components/ConfirmDelete";

/** عددُ الصفحات بجمعه العربيّ: صفحة · صفحتان · ٣–١٠ صفحات · ١١ فما فوق صفحة. */
export const pagesText = (n: number) => (n === 1 ? "صفحة واحدة" : n === 2 ? "صفحتان" : n <= 10 ? `${ar(n)} صفحات` : `${ar(n)} صفحة`);

export const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} ميغابايت` : `${Math.max(1, Math.round(n / 1024))} كيلوبايت`);

export function AiAttachments({ items, busy, lockedReason, onUpload, onRemove }: {
  items: DraftAttachment[];
  busy: boolean;
  /** سببُ منع التغيير الآن (الوكيلُ يعمل، أو لا يحقّ للسائل) — `null` يسمح. */
  lockedReason: string | null;
  onUpload: (file: File, kind: string) => Promise<void> | void;
  onRemove: (id: number) => Promise<void> | void;
}) {
  const [kind, setKind] = useState<string>("");
  const inputRef = useRef<HTMLInputElement>(null);
  const full = items.length >= ATTACHMENT_LIMITS.maxCount;
  const disabled = busy || Boolean(lockedReason);
  //  **إزالةُ مرفقٍ طبّيّ تُسأل عنها** (قاعدةُ المالك ٢٠٢٦-١٢-٢٠، §4.kc).
  const { askDelete, confirmDeleteDialog } = useConfirmDelete();
  return (
    <section dir="rtl" className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 flex flex-col gap-2 min-w-0" data-testid="ai-attachments">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-bold text-sky-900 flex items-center gap-1"><Paperclip className="w-4 h-4" /> مرفقاتٌ لـ Bionic AI <span className="text-xs font-normal text-slate-600">(اختياري)</span></span>
        <span className="text-xs text-slate-600">تقريرٌ طبّي، رنين، أشعّة، مفراس، سونار — صورةٌ أو PDF</span>
      </div>
      <p className="m-0 flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="ai-attachments-privacy">
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" /><span>{ATTACHMENT_PRIVACY_NOTE}</span>
      </p>
      {items.length > 0 && (
        <ul className="m-0 p-0 list-none flex flex-col gap-1.5" data-testid="ai-attachments-list">
          {items.map((a, i) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-200 bg-white px-2 py-1.5 text-sm min-w-0" data-testid={`ai-attachment-${a.id}`}>
              <a href={a.fileUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 min-w-0 text-sky-900 hover:underline">
                {a.mime === "application/pdf" ? <FileText className="w-4 h-4 shrink-0" /> : <ImageIcon className="w-4 h-4 shrink-0" />}
                <span className="truncate">المرفق {ar(i + 1)} — {attachmentKindAr(a.kind)}</span>
              </a>
              <span className="flex items-center gap-2 text-xs text-slate-600">
                {a.pages ? <span>{pagesText(a.pages)}</span> : null}
                <span>{sizeText(a.sizeBytes)}</span>
                <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-red-700 hover:bg-red-50" disabled={disabled}
                  onClick={() => askDelete({
                    title: `إزالة المرفق ${ar(i + 1)} — ${attachmentKindAr(a.kind)}؟`,
                    note: "لن يقرأه Bionic AI بعد الإزالة، ويبقى الملفُّ في مستندات المريض.",
                    confirmLabel: "نعم، أزِل",
                    onConfirm: () => void onRemove(a.id),
                  })} data-testid={`button-ai-attachment-remove-${a.id}`} aria-label="أزِل المرفق">
                  <Trash2 className="w-4 h-4" />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {confirmDeleteDialog}
      {lockedReason ? (
        <p className="m-0 text-xs text-slate-700" data-testid="ai-attachments-locked">{lockedReason}</p>
      ) : full ? (
        <p className="m-0 text-xs text-slate-700">بلغت المرفقاتُ حدَّها ({ar(ATTACHMENT_LIMITS.maxCount)}) — أزِل واحداً لتضيف غيره.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value)} disabled={disabled}
            className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" data-testid="select-ai-attachment-kind" aria-label="نوعُ المرفق">
            <option value="">نوعُ المرفق…</option>
            {ATTACHMENT_KINDS.map((k) => <option key={k.code} value={k.code}>{k.ar}</option>)}
          </select>
          <input ref={inputRef} type="file" accept={ATTACHMENT_ACCEPT} className="hidden" data-testid="input-ai-attachment-file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (inputRef.current) inputRef.current.value = "";
              if (f && kind) { await onUpload(f, kind); setKind(""); }
            }} />
          <Button type="button" size="sm" variant="outline" className="gap-1 border-sky-400 text-sky-900" disabled={disabled || !kind}
            onClick={() => inputRef.current?.click()} data-testid="button-ai-attachment-add">
            <Paperclip className="w-4 h-4" /> {kind ? "اختر الملفّ" : "اختر النوعَ أوّلاً"}
          </Button>
          <span className="text-[11px] text-slate-600">حتى {ar(ATTACHMENT_LIMITS.maxCount)} ملفّات · الصورة بأيّ صيغة (ومنها صور الآيفون) حتى {ar(ATTACHMENT_LIMITS.maxUploadBytes / 1024 / 1024)} ميغابايت وتُصغَّر تلقائياً · PDF حتى {ar(ATTACHMENT_LIMITS.maxPdfBytes / 1024 / 1024)} ميغابايت و{ar(ATTACHMENT_LIMITS.maxPdfPages)} صفحة</span>
        </div>
      )}
    </section>
  );
}
