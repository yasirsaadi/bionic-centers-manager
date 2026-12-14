// **Bionic AI داخل استمارة المعاينة** (§4.he — طلبُ المالك ٢٠٢٦-١١-٢٩ وتحديثُه في اليوم نفسِه): الاستمارةُ عاديةٌ كما كانت، **ولا يعمل Bionic AI إلّا بزرّه**
// «استعن بـ Bionic AI للمعاينة والخطّة». بعده هذه البطاقة: حالُه بمراحله، وأسئلتُه — **ما كان عن خانةٍ يُجاب في الاستمارة نفسِها** (تُعلَّم بالبنفسجيّ)
// والنصّيُّ هنا — ثمّ «أكمل»، ثمّ ملخّصُ ما يقترحه (للقراءة)، وسببُ التوقّف إن توقّف (ومنه نفادُ رصيد الحساب بنصٍّ صريح). والفاحصُ يخرج ويعود من ملفّ المريض
// فيجد ما عمله — الوظيفةُ في الخادم على لقطةٍ من المسوّدة لا على الشاشة.
// **بلا `refetchInterval`** (قرارُ المالك ٢٠٢٦-٠٩-٢٣): الخادمُ يرسل إشارةً بعد كلّ مرحلة (`signalJob`) فيُعاد جلبُ حال المسوّدة.
import { useEffect, useMemo, useState } from "react";
import { Sparkles, AlertTriangle, CheckCircle2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { JOB_ERROR_TEXTS, MAX_QUESTION_ROUNDS, isActiveJobStatus } from "@shared/physio_agent";
import { V2_DEVICE_NAMES, canBeUnknown, emergencyHits, examUnknownSet, moduleOf, type PhysioExamV2, type V2Value } from "@shared/physio_exam_v2";
import { StageList, errorText } from "@/components/physio/OpusPanel";
import { ar } from "@/lib/opus_agent";
import { AI_FORM_BUTTON_LABEL, draftJobStatusLabel, type DraftProposal, type DraftState } from "@/lib/exam_draft";
import { examFieldLabel } from "@/lib/exam_field_label";
import { PlanViewPanel } from "@/components/physio/PlanViewPanel";

/** اسمُ الجهاز في ملخّص الاقتراح — من جدول الأجهزة (الخادم) ثمّ أسماءِ المعاينة، ولا رمزَ خاماً إلّا لجهازٍ مجهول. */
const proposalDeviceName = (p: DraftProposal, code: string | null): string =>
  (code ? p.deviceNames?.[code] ?? V2_DEVICE_NAMES[code] ?? code : "—");

const emptyV = (v: V2Value | undefined) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
/** قيمةُ الخانة بمفتاحها الكامل في الاستمارة الحيّة. */
function valueIn(a: PhysioExamV2 | null, key: string): V2Value | undefined {
  if (!a) return undefined;
  const [part, k] = key.split(".");
  if (part === "core") return a.core?.[k] as V2Value;
  if (part === "module") return a.module?.[k] as V2Value;
  if (part === "redFlags") return (a.redFlags as Record<string, V2Value> | undefined)?.[k];
  return undefined;
}
/** **الخاناتُ التي سأل عنها** في جولته المفتوحة — تُعلَّم في الاستمارة. */
/** مفتاحُ الجواب المكتوب في المسوّدة — جولةٌ جديدة لا ترث أجوبةَ سابقتها. */
export const draftAnswerKey = (jobId: number, round: number, questionId: string) => `${jobId}:${round}:${questionId}`;

export function askedFieldsOf(state: DraftState | undefined | null): string[] {
  const j = state?.job;
  if (!j || j.status !== "needs_answers") return [];
  return Array.from(new Set(j.questions.flatMap((q) => q.examFields ?? [])));
}
/** أُجيبت في الاستمارة؟ — «الحالة» لمجموعةٍ بلا حالات تُعدّ مُجابة. */
function filledIn(a: PhysioExamV2 | null, key: string): boolean {
  if (key === "module.condition" && a?.core?.group && !(moduleOf(a.core.group)?.conditions?.length)) return true;
  return !emptyV(valueIn(a, key));
}

/** نصُّ «غير معروف» لسؤالٍ مكتوب — جوابٌ تامّ، ويُذكر نقصاً في الخطّة. */
export const UNKNOWN_TEXT_ANSWER = "غير معروف / لم يُقَس";

export function DraftAiCard({ state, assessment, busy, onStart, onContinue, onCancel, onJumpTo, onMarkMissing, mayStart, answers, onAnswersChange, onToggleUnknown }: {
  state: DraftState | undefined;
  /** الاستمارةُ كما هي الآن (لا المحفوظة) — لتقول أيُّ خاناتِ الأسئلة أُجيبت. */
  assessment: PhysioExamV2 | null;
  busy: boolean;
  /** الحفظُ ثمّ الطلب — في `NewExamDialog` (المسوّدةُ تُنشأ إن لم تكن). */
  onStart: () => void;
  onContinue: (textAnswers: { id: string; answer: string }[]) => void;
  onCancel: (jobId: number) => void;
  /** ينقل إلى الخانة في الاستمارة. */
  onJumpTo: (key: string) => void;
  /** طلبُ المالك ٢٠٢٦-١٢-٠٤ — يعلّم الخاناتِ بالأحمر وينزل إلى أوّلها. */
  onMarkMissing?: (keys: string[], focus?: string) => void;
  /** لكاتب المعاينة والمعتمِد والمسؤول وحدهم (الخادمُ يقول — `canEdit`). */
  mayStart: boolean;
  /** المراجعة — **الأجوبةُ المكتوبة تُحفظ مع المسوّدة** (`payload.aiAnswerDrafts`، خارجَ بصمة المحتوى): الخروجُ والعودةُ لا يضيّعانها.
   *  المفتاح `<الوظيفة>:<الجولة>:<السؤال>` (`draftAnswerKey`). وبلاهما حالٌ محلّية كما كانت. */
  answers?: Record<string, string>;
  onAnswersChange?: (next: Record<string, string>) => void;
  /** تقريرُ وكيل المتصفّح (قرارُ المالك ٢٠٢٦-١١-٣٠) — **«غير معروف / لم يُقَس»** لخانةٍ سأل عنها: تُعلَّم في الاستمارة (`unknownFields`) فلا يُخترع رقم. */
  onToggleUnknown?: (key: string) => void;
}) {
  const [localText, setLocalText] = useState<Record<string, string>>({});
  const job = state?.job ?? null;
  const all = answers ?? localText;
  const keyOf = (qid: string) => (job ? draftAnswerKey(job.id, job.questionRounds, qid) : qid);
  const text: Record<string, string> = useMemo(() => {
    const out: Record<string, string> = {};
    for (const q of job?.questions ?? []) { const v = all[keyOf(q.id)]; if (typeof v === "string") out[q.id] = v; }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, job?.id, job?.questionRounds, job?.questions]);
  const setText = (f: (t: Record<string, string>) => Record<string, string>) => {
    const nextByQ = f(text);
    const next = { ...all };
    for (const [qid, v] of Object.entries(nextByQ)) next[keyOf(qid)] = v;
    if (onAnswersChange) onAnswersChange(next); else setLocalText(next);
  };
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = Boolean(job && isActiveJobStatus(job.status));
  const group = (assessment?.core?.group as string | undefined) ?? null;
  const cap = state?.costCap ?? null;
  //  §4.iv — **علامةٌ طارئة «نعم»**: إحالةٌ لا خطّة — الزرُّ معطَّلٌ بسببه (لا «أكمل ٢٤ جواباً»).
  const emergencyBlocked = emergencyHits(assessment).length > 0;
  const disabledReason = !state?.enabled ? "Bionic AI غيرُ مفعّل على هذا الخادم بعد — املأ الاستمارة وأرسلها كما كانت."
    : emergencyBlocked ? "علامةٌ حمراء طارئة — لا خطّةَ علاجية لهذه المعاينة: وقّعها ووثّق الإحالةَ في «أرسل للاعتماد»." : cap ? cap.reason : null;
  const unknownKeys = useMemo(() => examUnknownSet(assessment), [assessment]);
  const typedMissing = useMemo(() => {
    if (!job || job.status !== "needs_answers") return [] as string[];
    return Array.from(new Set(job.questions.flatMap((q) => q.examFields ?? []))).filter((k) => !filledIn(assessment, k) && !unknownKeys.has(k));
  }, [job, assessment, unknownKeys]);
  const textLeft = job?.status === "needs_answers" ? job.questions.filter((q) => !(q.examFields?.length) && !(text[q.id] ?? "").trim()).length : 0;

  /** أوّلُ جوابٍ مكتوبٍ فارغ: إطارُه أحمر والمؤشّرُ فيه. */
  const [textMarked, setTextMarked] = useState(false);
  //  جولةٌ جديدة تبدأ بلا أحمر على أجوبتها.
  useEffect(() => { setTextMarked(false); }, [job?.id, job?.questionRounds]);
  const focusFirstTextAnswer = () => {
    setTextMarked(true);
    const q = job?.questions.find((x) => !(x.examFields?.length) && !(text[x.id] ?? "").trim());
    if (!q) return;
    const el = document.querySelector<HTMLTextAreaElement>(`[data-testid="draft-ai-answer-${q.id}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.focus({ preventScroll: true });
  };
  const startButton = (label: string) => mayStart ? (
    <div className="flex flex-col gap-1">
      <Button type="button" size="sm" className="bg-violet-700 hover:bg-violet-800 gap-1 self-start" disabled={busy || Boolean(disabledReason)}
        onClick={onStart} data-testid="button-draft-ai-start">
        <Sparkles className="w-4 h-4" /> {label}
      </Button>
      {disabledReason && <p className="m-0 text-xs text-amber-900" data-testid="draft-ai-disabled">{disabledReason}</p>}
    </div>
  ) : null;

  //  لم يُطلب بعد: سطرٌ واحد وزرٌّ — الاستمارةُ عاديةٌ، وهذا اختياريّ.
  if (!job || (job.status === "cancelled" && !job.error)) {
    if (!mayStart) return null;
    return (
      <section dir="rtl" className="rounded-xl border border-violet-200 bg-violet-50/50 p-3 flex flex-col gap-2 min-w-0" data-testid="draft-ai-card" data-state="idle">
        <p className="m-0 text-xs text-violet-950">
          يقرأ Bionic AI الاستمارةَ كلَّها وما كتبتَه أعلاه (التشخيص وورقة السلامة والعلامات الحمراء)، ويسألك هنا عمّا يحتاجه، ثمّ يقترح خطّةً — تُرسَل للاعتماد بعد «حفظ وتوقيع».
        </p>
        {startButton(AI_FORM_BUTTON_LABEL)}
      </section>
    );
  }

  return (
    <section dir="rtl" className="rounded-xl border border-violet-300 bg-violet-50/60 p-3 flex flex-col gap-2 min-w-0" style={{ boxShadow: "inset 0 3px 0 rgb(109 40 217)" }}
      data-testid="draft-ai-card" data-state={job.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-bold text-violet-900 flex items-center gap-1"><Sparkles className="w-4 h-4" /> Bionic AI في هذه المعاينة</span>
        <span className="text-xs text-violet-900" data-testid="draft-ai-status">{draftJobStatusLabel(job)}</span>
      </div>

      {state?.stale && (
        <p className="m-0 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900" data-testid="draft-ai-stale">
          عدّلتَ الاستمارة بعد أن بدأ Bionic AI — ما يعرضه على النسخة السابقة.{" "}
          {active ? "ألغِه وأعِده على الحالية إن كان التعديلُ مهمّاً، أو وقّع فيكتب من جديد على المعاينة الموقّعة." : "أعِده على الحالية، أو وقّع فيكتب من جديد على المعاينة الموقّعة."}
        </p>
      )}

      {(job.status === "queued" || job.status === "running") && (
        <>
          <StageList job={job} />
          {job.failures > 0 && <p className="m-0 text-[11px] text-amber-800">تعذّر الاتّصال بخدمة Bionic AI — إعادةُ المحاولة {ar(job.failures)} من {ar(job.maxFailures)}.</p>}
          <p className="m-0 text-[11px] text-slate-600" data-testid="draft-ai-leave">يعمل في الخادم — تستطيع إغلاق الاستمارة، وتعود إليها من ملفّ المريض «متابعة المعاينة» فتجد ما عمله.</p>
        </>
      )}

      {job.status === "needs_answers" && (
        <div className="rounded-md bg-white/80 border border-violet-200 p-2 flex flex-col gap-2 min-w-0" data-testid="draft-ai-questions">
          {job.questions.map((q, i) => {
            const fields = q.examFields ?? [];
            return (
              <div key={q.id} className="flex flex-col gap-1 min-w-0" data-testid={`draft-ai-q-${q.id}`}>
                <p className="m-0 text-sm"><b>سؤال {ar(i + 1)}:</b> {q.textAr}</p>
                {fields.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {fields.map((k) => {
                      const ok = filledIn(assessment, k);
                      const unk = !ok && unknownKeys.has(k);
                      const tid = k.replace(".", "-");
                      return (
                        <span key={k} className="inline-flex flex-wrap items-center gap-1">
                          <button type="button" onClick={() => onJumpTo(k)}
                            className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs",
                              ok ? "border-emerald-300 bg-emerald-50 text-emerald-800" : unk ? "border-amber-400 bg-amber-50 text-amber-900" : "border-violet-400 bg-violet-100 text-violet-900")}
                            data-testid={`draft-ai-field-${tid}`} data-filled={ok ? "1" : unk ? "unknown" : "0"}>
                            {ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <span aria-hidden>{unk ? "؟" : "↙"}</span>}
                            {examFieldLabel(k, group)}{ok ? "" : unk ? " — غير معروف" : " — أجبها في الاستمارة"}
                          </button>
                          {!ok && onToggleUnknown && canBeUnknown(k) && (
                            <button type="button" aria-pressed={unk} onClick={() => onToggleUnknown(k)}
                              className={cn("rounded-md border px-1.5 py-0.5 text-[11px]", unk ? "border-amber-500 bg-amber-100 text-amber-900" : "border-slate-300 bg-white text-slate-700")}
                              data-testid={`draft-ai-unknown-${tid}`}>
                              {unk ? "تراجع" : "غير معروف / لم يُقَس"}
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 min-w-0">
                    <Textarea rows={2} value={text[q.id] ?? ""} onChange={(e) => setText((t) => ({ ...t, [q.id]: e.target.value }))}
                      placeholder="الجواب" data-testid={`draft-ai-answer-${q.id}`}
                      className={cn(textMarked && !(text[q.id] ?? "").trim() && "border-red-500 ring-2 ring-red-400 bg-red-50")}
                      data-missing={textMarked && !(text[q.id] ?? "").trim() ? "1" : undefined} />
                    {!(text[q.id] ?? "").trim() && (
                      <button type="button" className="self-start rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-700"
                        onClick={() => setText((t) => ({ ...t, [q.id]: UNKNOWN_TEXT_ANSWER }))} data-testid={`draft-ai-answer-unknown-${q.id}`}>
                        غير معروف / لم يُقَس
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            {/*  طلبُ المالك ٢٠٢٦-١٢-٠٤ — **الزرُّ لا يُعطَّل بالناقص**: ضغطُه يعلّم ما بقي بالأحمر وينزل إلى أوّله (كان معطَّلاً فلا يدلّ على شيء). */}
            <Button type="button" size="sm" className="bg-violet-700 hover:bg-violet-800" disabled={busy}
              onClick={() => {
                if (typedMissing.length > 0) { onMarkMissing ? onMarkMissing(typedMissing) : onJumpTo(typedMissing[0]); return; }
                if (textLeft > 0) { focusFirstTextAnswer(); return; }
                onContinue(job.questions.filter((q) => !(q.examFields?.length)).map((q) => ({ id: q.id, answer: (text[q.id] ?? "").trim() })));
              }}
              data-testid="button-draft-ai-continue" data-left={typedMissing.length + textLeft}>أكمل — أرسل لـ Bionic AI</Button>
            {(typedMissing.length > 0 || textLeft > 0) && (
              <span className="flex flex-wrap items-center gap-1 text-[11px] font-semibold text-red-700 min-w-0" data-testid="draft-ai-left">
                <span>بقي:</span>
                {typedMissing.map((k) => (
                  <button key={k} type="button" className="rounded border border-red-400 bg-red-50 px-1.5 py-0.5 text-red-800 hover:bg-red-100"
                    onClick={() => (onMarkMissing ? onMarkMissing([k], k) : onJumpTo(k))} data-testid={`draft-ai-left-${k.replace(".", "-")}`}>
                    {examFieldLabel(k, group)}
                  </button>
                ))}
                {textLeft > 0 && (
                  <button type="button" className="rounded border border-red-400 bg-red-50 px-1.5 py-0.5 text-red-800 hover:bg-red-100" onClick={focusFirstTextAnswer}
                    data-testid="draft-ai-left-text">{`${ar(textLeft)} ${textLeft === 1 ? "جوابٌ مكتوب" : "أجوبةٌ مكتوبة"}`}</button>
                )}
              </span>
            )}
          </div>
          <p className="m-0 text-[11px] text-slate-600">ما لا تعرفه أو لم تقِسه اضغط فيه «غير معروف / لم يُقَس» — لا تخترع رقماً: يُعامَل بأسوأ قيمه ويُذكر نقصاً في الخطّة.</p>
          <p className="m-0 text-[11px] text-slate-600">ما سأل عنه من خاناتٍ معلَّمٌ بالبنفسجيّ في الاستمارة — الجولة {ar(job.questionRounds + 1)} من {ar(MAX_QUESTION_ROUNDS)}.</p>
        </div>
      )}

      {job.status === "succeeded" && state?.proposal && (
        <div className="rounded-md bg-white/80 border border-emerald-300 p-2 flex flex-col gap-1.5 min-w-0 text-sm" data-testid="draft-ai-proposal">
          <div className="flex items-center gap-1 font-bold text-emerald-900"><CheckCircle2 className="w-4 h-4" /> اقترح Bionic AI خطّة</div>
          <div data-testid="draft-ai-proposal-protocol">
            <span className="text-slate-600">البروتوكول: </span>
            <b dir="auto">{state.proposal.mode === "out_of_library" ? "خارج المكتبة (يُراجع كبروتوكولٍ جديد)" : state.proposal.protocolTitleAr ?? (state.proposal.protocolId ? `#${ar(state.proposal.protocolId)}` : "—")}</b>
          </div>
          {state.proposal.totalSessions !== null && (
            <div data-testid="draft-ai-proposal-dose"><span className="text-slate-600">الجرعة: </span>
              <b>{ar(state.proposal.totalSessions)} جلسة{state.proposal.sessionsPerWeek ? ` × ${ar(state.proposal.sessionsPerWeek)} في الأسبوع` : ""}</b></div>
          )}
          {/*  §4.iw الجزء ٢ — المراحلُ والأجهزةُ في الخطّة المختصرة تحتها (عددُ جلسات كلّ جهازٍ ودقائقُه) — لا تُكرَّر. */}
          {!state.draft?.id && state.proposal.phases.length > 0 && (
            <div className="text-xs text-slate-700">{state.proposal.phases.map((ph, i) => (
              <span key={i} className="inline-block me-2">{ph.nameAr ?? `المرحلة ${ar(i + 1)}`} ({ar(ph.sessionFrom)}–{ar(ph.sessionTo)})</span>
            ))}</div>
          )}
          {!state.draft?.id && state.proposal.devices.length > 0 && (
            <div className="text-xs" data-testid="draft-ai-proposal-devices"><span className="text-slate-600">الأجهزة: </span>
              {state.proposal.devices.map((d) => `${proposalDeviceName(state.proposal!, d.deviceCode)}${d.use === "adjunct" ? " (مساعد)" : ""}`).join("، ")}</div>
          )}
          {state.proposal.removed.length > 0 && (
            <div className="text-xs text-amber-900" data-testid="draft-ai-proposal-removed"><b>حذفته البوّابات:</b> {state.proposal.removed.map((r) => (r.target ? `${proposalDeviceName(state.proposal!, r.target)} — ${r.reasonAr ?? ""}`.replace(/ — $/, "") : r.reasonAr)).filter(Boolean).join("؛ ")}</div>
          )}
          {state.draft?.id ? <PlanViewPanel draftId={state.draft.id} refreshKey={`${job.id}:${state.proposal.at ?? ""}`} testId="draft-ai-plan-view" /> : null}
          <p className="m-0 text-[11px] text-slate-600">للقراءة — لا تُحفظ الخطّة قبل «حفظ وتوقيع»، ثمّ يراجعها المعتمِد (سليم أو المالك) قبل أن تبدأ.</p>
        </div>
      )}

      {job.status === "needs_exam_revision" && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900" data-testid="draft-ai-finding">
          <b>وجد Bionic AI ما لم تسجّله المعاينة{job.newFinding?.textAr ? ":" : ""}</b> {job.newFinding?.textAr ?? errorText(job)}
          {" "}— صحّح الاستمارة أو أكملها، ثمّ أعِده عليها أو وقّع بلا خطّة.
        </div>
      )}

      {job.status === "failed" && (
        job.errorCode === "api_spend_limit" ? (
          //  §4.he التكملة ٢ — **حدُّ الإنفاق في لوحة المنصّة**: كالرصيد — يُقال صريحاً، والمالكُ يُنبَّه، ولا يُعاد تلقائياً.
          <div role="alert" className="rounded-md border border-red-400 bg-red-50 p-2 text-sm text-red-900 flex gap-1.5" data-testid="draft-ai-spend-limit">
            <Wallet className="w-5 h-5 shrink-0" />
            <div className="min-w-0"><b>{JOB_ERROR_TEXTS.api_spend_limit}</b>
              <div className="text-xs mt-0.5">أُبلغ المالكُ والمعتمِدون. تستطيع توقيعَ المعاينة الآن بلا خطّة، أو تنتظر رفعَ الحدّ ثمّ تعيد.</div></div>
          </div>
        ) : job.errorCode === "api_credit" ? (
          //  §4.he — **نفادُ الرصيد فوترةٌ لا خطأُ شيفرة**: يُقال صريحاً لمن يراه، والمالكُ يُنبَّه في تلغرام.
          <div role="alert" className="rounded-md border border-red-400 bg-red-50 p-2 text-sm text-red-900 flex gap-1.5" data-testid="draft-ai-credit">
            <Wallet className="w-5 h-5 shrink-0" />
            <div className="min-w-0"><b>{JOB_ERROR_TEXTS.api_credit}</b>
              <div className="text-xs mt-0.5">أُبلغ المالكُ والمعتمِدون. تستطيع توقيعَ المعاينة الآن بلا خطّة، أو تنتظر الشحن ثمّ تعيد.</div></div>
          </div>
        ) : (
          <div className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 flex gap-1.5" data-testid="draft-ai-failed">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              {job.decline ? (
                <><div><b>يرى Bionic AI ألّا تُكتب خطّةٌ الآن:</b> {job.decline.reasonAr}</div>
                  {job.decline.recommendedActionAr && <div><b>المقترح:</b> {job.decline.recommendedActionAr}</div>}</>
              ) : <div><b>لم يكتب Bionic AI الخطّة:</b> {errorText(job)}</div>}
              {/* طلبُ المالك ٢٠٢٦-١٢-١٤ (المريض ٣٣٩١): «بقيت ملاحظةٌ حرجة» بلا نصّها لا يفيد — نصُّ كلّ ملاحظةٍ حرجة كما في لوح المعاينة الموقَّعة. */}
              {(job.unresolvedCritical ?? []).length > 0 && (
                <div data-testid="draft-ai-unresolved-critical">
                  <b>الملاحظة الحرجة:</b>
                  <ul className="m-0 ps-4 list-disc">{job.unresolvedCritical.map((i) => <li key={i.id}>{i.problemAr}</li>)}</ul>
                </div>
              )}
              {(job.blockingGates ?? []).length > 0 && (
                <ul className="m-0 ps-4 list-disc">{job.blockingGates!.map((g) => <li key={g.code}>{g.reasonAr}</li>)}</ul>
              )}
              {(job.errorFields ?? []).length > 0 && (
                <Button type="button" size="sm" variant="outline" className="h-7 border-red-400 bg-white text-red-800 hover:bg-red-100"
                  onClick={() => (onMarkMissing ? onMarkMissing(job.errorFields!) : onJumpTo(job.errorFields![0]))} data-testid="button-draft-ai-failed-go">
                  اذهب إلى الخانات ({ar(job.errorFields!.length)}) — مُعلَّمةٌ بالأحمر
                </Button>
              )}
            </div>
          </div>
        )
      )}

      {job.status === "cancelled" && <p className="m-0 text-xs text-slate-700" data-testid="draft-ai-cancelled">أُلغي: {errorText(job)}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {!active && (state?.stale || job.status === "failed" || job.status === "cancelled" || job.status === "needs_exam_revision")
          && startButton(job.status === "failed" && (job.errorCode === "api_credit" || job.errorCode === "api_spend_limit") ? "أعِد المحاولة" : "أعِده على الاستمارة الحالية")}
        {active && state?.canCancelJob && (!confirmCancel ? (
          <Button type="button" size="sm" variant="outline" disabled={busy || job.cancelRequested} onClick={() => setConfirmCancel(true)} data-testid="button-draft-ai-cancel">
            {job.cancelRequested ? "يُلغى…" : "أوقف Bionic AI"}
          </Button>
        ) : (
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-red-800">يتوقّف ويضيع ما كتبه حتى الآن — والاستمارةُ كما هي. متأكّد؟</span>
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => { setConfirmCancel(false); onCancel(job.id); }}
              data-testid="button-draft-ai-cancel-confirm">نعم، أوقفه</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>لا</Button>
          </span>
        ))}
      </div>
    </section>
  );
}
