import { redFlagEnglish } from "@shared/medical_terms_en";
// **اعتمادُ العلامة الحمراء على بطاقة المعاينة** (ترحيل ١٩٨، §4.gz — قرارُ المالك ٢٠٢٦-١١-٢٧).
//
// الإجراءُ العاجل ظهر للفاحص فوراً في الاستمارة؛ هنا ما بعده: يكتب الفاحصُ ملاحظتَه ويضغط «أرسل للاعتماد» فيصل المالكَ وسليم تلغرامٌ
// وشارةٌ في «اعتمادات العلاج الطبيعي»؛ والمعتمِدُ يعتمد بملاحظةٍ إلزامية أو يرفض. **ومعتمِدٌ يفحص يقرّر في الخطوة نفسِها**، أو يرسلها
// للمعتمِد الآخر. **ومعتمِدٌ على معاينة غيره يقرّر مباشرةً بملاحظة قراره وحدها** — لا يكتب «ملاحظةَ الفاحص» عن غيره، والفاحصُ يعلم.
// والخادمُ يحكم في كلّ خطوة (مَن يطلب ومَن يقرّر والملاحظتان والمرفوض) — الشاشةُ تعرض ما يقبله وحده.
// وتُستعمل في بطاقة المعاينة وفي خطوة «أرسل للاعتماد» بعد الحفظ داخل نافذة المعاينة (`onDone`).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { redFlagsOf, RED_FLAG_URGENCY_AR, type AgentGate, type RedFlagReviewSummary } from "@shared/physio_exam_v2";
import { formatDateIraq, formatTimeIraq } from "@/lib/utils";
import { cn } from "@/lib/utils";

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "تعذّر تنفيذ الطلب");
  return json;
}

/** اسمُ ملاحظة الطلب: الفاحصُ نفسُه، أو مَن أرسلها عنه. */
export function requestNoteLabel(review: Pick<RedFlagReviewSummary, "requestedById">, examinerId: number | null): string {
  return review.requestedById !== null && review.requestedById === examinerId ? "ملاحظةُ الفاحص" : "ملاحظةُ المرسِل";
}

export const APPROVE_LABEL = "اعتماد — يكمل Bionic AI";
/** §4.iv — العلامةُ الطارئة: الاعتمادُ توثيقٌ للإحالة، لا خطّةَ بعده. */
export const EMERGENCY_APPROVE_LABEL = "اعتماد — توثيق الإحالة (لا خطّة)";
export const REJECT_LABEL = "رفض — تتوقّف";
export const DECISION_NOTE_PLACEHOLDER = "ملاحظةُ الاعتماد (إلزامية — يقرؤها Bionic AI قيداً على الخطّة)";

/**
 * **أجهزةٌ ممنوعة بهذا الاعتماد** (§4.ha ١١.٦ — اختياريّ): يؤشّرها المعتمِدُ بجانب ملاحظته فتحذفها بوّابةُ الشيفرة من خطّة Opus مهما كتب،
 * ويراها في «قيود المعتمِدين». والخادمُ يقبل الأجهزةَ المعروفة النشطة وحدها.
 */
export function ForbiddenDevicePicker({ value, onChange, testId }: { value: string[]; onChange: (v: string[]) => void; testId: string }) {
  const m = useQuery<{ devices: { id: number; code: string; nameAr: string }[] }>({ queryKey: ["/api/physio/devices"], retry: false,
    queryFn: async () => { const r = await fetch("/api/physio/devices", { credentials: "include" }); if (!r.ok) throw new Error("تعذّر التحميل"); return r.json(); } });
  const devices = m.data?.devices ?? [];
  if (!devices.length) return null;
  const toggle = (c: string) => onChange(value.includes(c) ? value.filter((x) => x !== c) : [...value, c]);
  return (
    <details className="text-xs" data-testid={testId}>
      <summary className="cursor-pointer text-slate-700">أجهزةٌ ممنوعة بهذا الاعتماد (اختياريّ){value.length ? ` — ${value.length}` : ""}</summary>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {devices.map((d) => (
          <button key={d.code} type="button" aria-pressed={value.includes(d.code)} onClick={() => toggle(d.code)}
            className={cn("rounded-full border px-3 py-1.5 min-h-[32px]", value.includes(d.code) ? "bg-red-600 border-red-600 text-white" : "bg-white border-slate-300 text-slate-800")}
            data-testid={`${testId}-${d.code}`}>{d.nameAr}</button>
        ))}
      </div>
      <p className="m-0 mt-1 text-[11px] text-slate-600">تحذفها البوّابةُ من خطّة Bionic AI مهما كتب — مع الاعتماد وحده.</p>
    </details>
  );
}

export function RedFlagReviewBox({
  examId, patientId, assessment, review, gate, isAuthor, canApprove, examinerId = null, onDone,
}: {
  examId: number;
  patientId: number;
  assessment: unknown;
  review: RedFlagReviewSummary | null;
  gate: AgentGate | null;
  isAuthor: boolean;
  canApprove: boolean;
  /** كاتبُ المعاينة — به تُسمّى ملاحظةُ الطلب. */
  examinerId?: number | null;
  /** بعد نجاح الإرسال أو القرار (خطوةُ ما بعد الحفظ في نافذة المعاينة تُغلَق به). */
  onDone?: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [examinerNote, setExaminerNote] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [forbidden, setForbidden] = useState<string[]>([]);
  const hits = redFlagsOf(assessment);
  const done = () => {
    qc.invalidateQueries({ queryKey: [`/api/medical/patients/${patientId}/exams`] });
    qc.invalidateQueries({ queryKey: ["/api/physio/red-flag-reviews"] });
    setExaminerNote("");
    setDecisionNote("");
    setForbidden([]);
    onDone?.();
  };
  const request = useMutation({
    mutationFn: (decision: "approve" | "reject" | null) => post(`/api/physio/exams/${examId}/red-flag-review`,
      { ...(isAuthor || decision === null ? { examinerNote } : {}), ...(decision ? { decision, decisionNote } : {}),
        ...(decision === "approve" && forbidden.length ? { forbiddenDevices: forbidden } : {}) }),
    onSuccess: (_r, decision) => { done(); toast({ title: decision === "approve" ? "اعتُمدت العلامةُ الحمراء" : decision === "reject" ? "رُفضت العلامةُ الحمراء" : "أُرسلت للاعتماد — وصلت المسؤولَ والمشرفَ العام" }); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") => post(`/api/physio/red-flag-reviews/${review!.id}/decide`, { decision, note: decisionNote,
      ...(decision === "approve" && forbidden.length ? { forbiddenDevices: forbidden } : {}) }),
    onSuccess: (_r, decision) => { done(); toast({ title: decision === "approve" ? "اعتُمدت العلامةُ الحمراء" : "رُفضت العلامةُ الحمراء" }); },
    onError: (e: any) => toast({ title: "خطأ", description: e.message, variant: "destructive" }),
  });
  const pending = review?.status === "pending";
  const rejected = review?.status === "rejected";
  //  بلا «نعم» لا شيءَ هنا — إلّا طلبٌ معلَّقٌ أو مرفوضٌ ما زال يوقف المعاينة (مُحيت علاماتُه بعده: يرفعه معتمِد).
  if (!hits.length && !pending && !rejected) return null;
  const busy = request.isPending || decide.isPending;
  //  طلبٌ جديد: لا طلبَ بعد، أو تغيّرت العلاماتُ بعد الاعتماد، أو رُفضت ومَن يراها معتمِد.
  //  §4.iv — والطارئةُ تقول البوّابةُ «إحالةٌ لا خطّة» قبل أيّ اعتماد، فـ«تغيّرت» تُقرأ من الطلب نفسِه.
  const changedSinceApproval = review?.status === "approved" && hits.some((h) => !review.flags.some((f) => f.key === h.key));
  const emergency = gate?.code === "red_flag_emergency";
  const canRequest = !pending && (isAuthor || canApprove)
    && (review === null || gate?.code === "red_flag_changed" || (emergency && changedSinceApproval) || (rejected && canApprove));
  //  معتمِدٌ على معاينة غيره: قرارٌ مباشرٌ بملاحظة قراره وحدها.
  const direct = canRequest && canApprove && !isAuthor;
  const pill = pending ? { t: "بانتظار المسؤول أو المشرف العام", c: "bg-amber-100 text-amber-900" }
    : rejected ? { t: "رُفضت — توقّفت المعاينة", c: "bg-red-100 text-red-800" }
      : emergency && review?.status === "approved" && !changedSinceApproval ? { t: `وُثّقت الإحالة (${review?.decidedByName ?? ""}) — لا خطّةَ علاجية`, c: "bg-red-100 text-red-800" }
      : gate?.code === "red_flag_other_exam" ? { t: "موقوفة — علامةٌ في معاينةٍ أخرى لم تُعتمد", c: "bg-amber-100 text-amber-900" }
        : gate?.code === "red_flag_approved" ? { t: `اعتمدها ${review?.decidedByName ?? ""}`, c: "bg-emerald-100 text-emerald-800" }
          : gate?.code === "red_flag_changed" ? { t: "تغيّرت العلامات — اعتمادٌ جديد", c: "bg-amber-100 text-amber-900" }
            : { t: "لم تُرسَل للاعتماد", c: "bg-red-100 text-red-800" };
  const decisionButtons = (onPick: (d: "approve" | "reject") => void, disabled: boolean, idPrefix: string) => (
    <>
      <Button size="sm" className="bg-emerald-700 hover:bg-emerald-800" disabled={disabled} onClick={() => onPick("approve")} data-testid={`button-redflag-${idPrefix}approve-${examId}`}>{emergency ? EMERGENCY_APPROVE_LABEL : APPROVE_LABEL}</Button>
      <Button size="sm" variant="outline" className="text-red-700 border-red-300" disabled={disabled} onClick={() => onPick("reject")} data-testid={`button-redflag-${idPrefix}reject-${examId}`}>{REJECT_LABEL}</Button>
    </>
  );

  return (
    <div className="mb-2 rounded-lg border border-red-300 bg-red-50/60 p-2 flex flex-col gap-2 min-w-0" data-testid={`exam-redflag-${examId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert className="w-4 h-4 text-red-700" />
        <span className="text-xs font-bold text-red-900">اعتمادُ العلامة الحمراء</span>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", pill.c)} data-testid={`exam-redflag-status-${examId}`}>{pill.t}</span>
      </div>
      {emergency && (
        <p className="m-0 text-xs font-semibold text-red-900" data-testid={`exam-redflag-emergency-${examId}`}>
          علامةٌ طارئة: الإحالةُ فوراً — يُوثَّق هنا مكانُها ووقتُها، ولا يكتب Bionic AI خطّةً لهذه المعاينة ولو اعتُمدت.
        </p>
      )}
      {hits.length > 0 ? (
        <ul className="m-0 ps-5 list-disc text-xs text-red-900">
          {hits.map((h) => <li key={h.key}><b>{RED_FLAG_URGENCY_AR[h.urgency]}:</b> {h.actionAr}{redFlagEnglish(h.key) && <bdi dir="ltr" className="ms-1 text-xs font-semibold text-red-800/80" data-medical-en="">({redFlagEnglish(h.key)})</bdi>}</li>)}
        </ul>
      ) : (
        <p className="m-0 text-xs text-slate-700">أُجيبت العلاماتُ «لا» بعد الطلب — ويبقى القرارُ للمسؤول أو المشرف العام.</p>
      )}
      {review && (
        <div className="text-[11px] text-slate-700 space-y-0.5">
          {review.examinerNote && (
            <div>{requestNoteLabel(review, examinerId)} ({review.requestedByName ?? "—"}{review.requestedAt ? ` · ${formatDateIraq(review.requestedAt)} ${formatTimeIraq(review.requestedAt)}` : ""}): {review.examinerNote}</div>
          )}
          {review.decisionNote && <div>ملاحظةُ {review.status === "approved" ? "الاعتماد" : "الرفض"} ({review.decidedByName ?? "—"}): {review.decisionNote}</div>}
        </div>
      )}
      {pending && canApprove && (
        <div className="flex flex-col gap-1.5">
          <Textarea rows={2} value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} placeholder={DECISION_NOTE_PLACEHOLDER}
            data-testid={`input-redflag-decision-${examId}`} />
          <ForbiddenDevicePicker value={forbidden} onChange={setForbidden} testId={`redflag-forbidden-${examId}`} />
          <div className="flex flex-wrap gap-2">{decisionButtons((d) => decide.mutate(d), busy || !decisionNote.trim(), "")}</div>
        </div>
      )}
      {canRequest && (
        <div className="flex flex-col gap-1.5">
          {direct ? (
            //  **قرارٌ مباشرٌ لمعتمِدٍ على معاينة غيره** — ملاحظةُ قراره وحدها، والفاحصُ يعلم بالقرار.
            <>
              <Textarea rows={2} value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} placeholder={DECISION_NOTE_PLACEHOLDER}
                data-testid={`input-redflag-self-decision-${examId}`} />
              <ForbiddenDevicePicker value={forbidden} onChange={setForbidden} testId={`redflag-forbidden-self-${examId}`} />
              <div className="flex flex-wrap gap-2">{decisionButtons((d) => request.mutate(d), busy || !decisionNote.trim(), "self-")}</div>
              {hits.length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-slate-700">أو أرسلها للمعتمِد الآخر بملاحظتك</summary>
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    <Textarea rows={2} value={examinerNote} onChange={(e) => setExaminerNote(e.target.value)} placeholder="ملاحظةُ المرسِل للمعتمِد (إلزامية)"
                      data-testid={`input-redflag-note-${examId}`} />
                    <div><Button size="sm" variant="outline" disabled={busy || !examinerNote.trim()} onClick={() => request.mutate(null)} data-testid={`button-redflag-request-${examId}`}>أرسل للاعتماد</Button></div>
                  </div>
                </details>
              )}
            </>
          ) : (
            <>
              <Textarea rows={2} value={examinerNote} onChange={(e) => setExaminerNote(e.target.value)} placeholder="ملاحظةُ الفاحص للمعتمِد (إلزامية)"
                data-testid={`input-redflag-note-${examId}`} />
              {canApprove && (
                <Textarea rows={2} value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)}
                  placeholder="أنت معتمِد: ملاحظةُ الاعتماد هنا تكفي في الخطوة نفسِها (إلزامية لقرارك — يقرؤها Bionic AI)" data-testid={`input-redflag-self-decision-${examId}`} />
              )}
              {canApprove && <ForbiddenDevicePicker value={forbidden} onChange={setForbidden} testId={`redflag-forbidden-own-${examId}`} />}
              <div className="flex flex-wrap gap-2">
                {hits.length > 0 && (
                  <Button size="sm" variant={canApprove ? "outline" : "default"} disabled={busy || !examinerNote.trim()} onClick={() => request.mutate(null)}
                    data-testid={`button-redflag-request-${examId}`}>{canApprove ? "أرسل للمعتمِد الآخر" : "أرسل للاعتماد"}</Button>
                )}
                {canApprove && decisionButtons((d) => request.mutate(d), busy || !examinerNote.trim() || !decisionNote.trim(), "self-")}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
