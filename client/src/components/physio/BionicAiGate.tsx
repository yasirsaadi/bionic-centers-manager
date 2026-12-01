// **زرُّ Bionic AI في آخر استمارة المعاينة وعلى بطاقتها** (§4.hf — طلبُ المالك ٢٠٢٦-١١-٢٩): الاستمارةُ بهيئتها القديمة بلا Bionic AI، وفي آخرها زرٌّ واحد.
//   · المسؤولُ العام وحاملُ «استخدام Bionic AI بلا اعتماد» (أو مَن اعتُمد طلبُه لهذه المعاينة) ⟵ الزرُّ يفتح القسمَ تحته مباشرةً؛
//   · غيرُهم ⟵ الزرُّ نفسُه يطلب اعتمادَ المسؤول أو المشرف العام (بملاحظةٍ اختيارية)، ثمّ «بانتظار اعتماد المسؤول» و«سحب الطلب»؛
//   · رُفض ⟵ «رُفض الطلب: …» و«اطلب ثانيةً».
// والخادمُ يحكم كلَّ باب يكلّف (٤٠٣ `ai_approval_required`) — هذا عرضُ الحال وحده.
import { useState } from "react";
import { Sparkles, Hourglass, XCircle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn, formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { AI_GATE_BUTTON_LABEL, AI_LAPSE_TEXTS, AI_PENDING_LABEL, aiAllowed, type AiAccess } from "@/lib/ai_access";

export function BionicAiGate({ access, opened = false, keepOpen = false, onOpen, onRequest, onWithdraw, busy = false, canClose = false, onClose, compact = false,
  label = AI_GATE_BUTTON_LABEL, testIdPrefix = "ai-gate", hint }: {
  access: AiAccess | null | undefined;
  /** القسمُ مفتوحٌ تحت الزرّ (للاستمارة) — يُعرض سطرُ الحال وزرُّ الإغلاق بدل الزرّ. */
  opened?: boolean;
  /** القسمُ مفتوحٌ ويبقى (وظيفتُه تكمل باعتمادها، أو اقترحت فيُتبنّى بالتوقيع) ولو لم يعد يحقّ له بدءُ وظيفةٍ جديدة. */
  keepOpen?: boolean;
  onOpen: () => void;
  onRequest: (note: string) => Promise<unknown>;
  onWithdraw: (requestId: number) => Promise<unknown>;
  busy?: boolean;
  /** قبل أيّ وظيفة وحده — بعدها لا تُوقَّع المعاينةُ بالأولى. */
  canClose?: boolean;
  onClose?: () => void;
  compact?: boolean;
  label?: string;
  testIdPrefix?: string;
  /** سطرٌ تحت الزرّ يقول ما يفعله. */
  hint?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const tid = (s: string) => `${testIdPrefix}-${s}`;
  const verdict = access?.verdict ?? null;
  const req = access?.request ?? null;
  const allowed = aiAllowed(access);
  const disabled = busy || sending || !access;
  const send = async () => {
    setSending(true);
    try { await onRequest(note); setAsking(false); setNote(""); } finally { setSending(false); }
  };
  const mainButton = (onClick: () => void, text = label) => (
    <Button type="button" size={compact ? "sm" : "default"} disabled={disabled} onClick={onClick}
      className={cn("bg-violet-700 hover:bg-violet-800 gap-1.5 whitespace-normal h-auto min-h-9 py-2 text-right", compact ? "self-start" : "w-full sm:w-auto sm:self-start")}
      data-testid={tid("button")}>
      <Sparkles className="w-4 h-4 shrink-0" /> <span className="min-w-0">{text}</span>
    </Button>
  );
  const when = (iso: string | null | undefined) => (iso ? `${formatDateIraq(iso)} ${formatTimeIraq(iso)}` : "");

  return (
    <section dir="rtl" className={cn("rounded-xl border border-violet-200 bg-violet-50/50 flex flex-col gap-2 min-w-0", compact ? "p-2" : "p-3")}
      data-testid={tid("box")} data-verdict={verdict ?? "loading"} data-opened={opened ? "1" : "0"}>
      {opened && (allowed || keepOpen) ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-bold text-violet-900 flex items-center gap-1"><Sparkles className="w-4 h-4" /> قسمُ Bionic AI مفتوحٌ أدناه</span>
          {canClose && onClose && (
            <Button type="button" size="sm" variant="ghost" className="h-8 text-xs text-slate-700" onClick={onClose} disabled={busy} data-testid={tid("close")}>
              إغلاق قسم Bionic AI — الاستمارةُ بلاه
            </Button>
          )}
        </div>
      ) : allowed ? (
        <>
          {verdict === "approved" && (
            <p className="m-0 text-xs text-emerald-800 flex items-center gap-1" data-testid={tid("approved")}>
              <CheckCircle2 className="w-4 h-4 shrink-0" /> اعتمد {req?.decidedByName ?? "المسؤول"} طلبَك لهذه المعاينة{req?.decisionNote ? `: «${req.decisionNote}»` : ""}{compact ? " — اضغط الزرّ ليبدأ." : " — اضغط الزرّ لفتح القسم، ولا توقّع قبله."}
            </p>
          )}
          {mainButton(onOpen)}
          {hint && <p className="m-0 text-[11px] text-slate-600">{hint}</p>}
        </>
      ) : verdict === "pending" ? (
        <div className="flex flex-col gap-2" data-testid={tid("pending")}>
          <p className="m-0 text-sm font-bold text-amber-900 flex items-center gap-1.5"><Hourglass className="w-4 h-4 shrink-0" /> {AI_PENDING_LABEL}</p>
          <p className="m-0 text-xs text-slate-700">
            أرسلتَ الطلبَ {when(req?.requestedAt)}{req?.note ? ` — «${req.note}»` : ""}. تستطيع الخروج والعودة إلى المعاينة؛ حين يعتمده المسؤولُ أو المشرفُ العام يُفتح لك الزرُّ هنا. <b>لا توقّع قبل أن يُفتح القسم</b> — التوقيعُ الآن بلا Bionic AI يُسقط الطلب.
          </p>
          {req && (
            <Button type="button" size="sm" variant="outline" className="self-start h-8 text-xs" disabled={disabled}
              onClick={async () => { setSending(true); try { await onWithdraw(req.id); } finally { setSending(false); } }} data-testid={tid("withdraw")}>
              سحب الطلب
            </Button>
          )}
        </div>
      ) : (
        <>
          {verdict === "rejected" && (
            <p className="m-0 text-sm text-red-800 flex items-start gap-1.5" data-testid={tid("rejected")}>
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="min-w-0">رُفض الطلب{req?.decisionNote ? `: ${req.decisionNote}` : ""}{req?.decidedByName ? ` — ${req.decidedByName}` : ""}</span>
            </p>
          )}
          {verdict === "needs_approval" && req?.status === "lapsed" && req.lapseReason && (
            <p className="m-0 text-xs text-slate-600" data-testid={tid("lapsed")}>سقط طلبُك السابق: {AI_LAPSE_TEXTS[req.lapseReason] ?? "تغيّرت المعاينة"}.</p>
          )}
          {!asking ? (
            <>
              {mainButton(() => setAsking(true), verdict === "rejected" ? "اطلب ثانيةً" : label)}
              <p className="m-0 text-[11px] text-slate-600" data-testid={tid("needs")}>
                استعمالُ Bionic AI لهذه المعاينة يحتاج اعتمادَ المسؤول العام أو المشرف العام — الضغطُ يرسل لهما الطلب.
              </p>
            </>
          ) : (
            <div className="flex flex-col gap-2" data-testid={tid("ask")}>
              <label className="text-xs font-semibold text-slate-800" htmlFor={tid("note")}>طلبُ الاعتماد — ملاحظة (اختيارية)</label>
              <Textarea id={tid("note")} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className="bg-white text-sm"
                placeholder="لماذا تحتاج Bionic AI لهذه الحالة؟" data-testid={tid("note")} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" className="bg-violet-700 hover:bg-violet-800" disabled={disabled} onClick={() => void send()} data-testid={tid("send")}>
                  {sending ? "يُرسَل…" : "أرسل طلب الاعتماد"}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => setAsking(false)} data-testid={tid("ask-cancel")}>تراجع</Button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
