// **الخطّةُ كاملةً للطبيب** (§4.hy): خلاصةُ الطبيب بخمس نقاط، ورابطُ معاينة الخطّة كاملةً وطباعتها (`/physio-plan/print`).
// يُستعمل في استمارة المعاينة قبل التوقيع (`draftId`) وفي «الخطّة المقترحة» للمعتمِد (`planId`). والصفحةُ نفسُها تُحمَّل عند فتحها وحدها.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { DoseCheck, ExecSheet, PlanView, ShortPlan, SummaryPoint, TherapistBrief } from "@shared/physio_plan_view";

export const DRAFT_MARK = "مسودة — لا تُنفّذ";
/** §4.iw الجزء ٢ — الطباعةُ مختصرةٌ افتراضاً، و`full` للتفصيل كاملاً (`&full=1`). */
export const planPrintHref = (p: { planId?: number | null; draftId?: number | null }, full = false) =>
  `${p.draftId ? `/physio-plan/print?draft=${p.draftId}` : `/physio-plan/print?plan=${p.planId}`}${full ? "&full=1" : ""}`;

export interface PlanViewResponse {
  view: PlanView; summary: SummaryPoint[] | null; doseChecks: DoseCheck[] | null;
  /** §4.iw — تنبيهاتٌ قصيرة أوّلَ الخطّة بدل أسئلة Bionic AI. */ alerts?: string[];
  /** §4.ia — ورقةُ التنفيذ المختصرة من الجدول الفعليّ. */ exec?: ExecSheet;
  /** ملخّصُ المعالج المبتدئ (ملاحظةُ سليم ٢٠٢٦-١٢-٠٣). */ brief?: TherapistBrief;
  /** §4.iw الجزء ٢ — الخطّةُ المختصرة: ما يُعرض ويُطبع افتراضاً. */ short?: ShortPlan;
  findings: { target: string; kind: string; itemLabelAr: string }[];
  patient: { id: number; name: string | null; code: string | null }; branchName: string | null;
  exam: { diagnosis: string | null; chiefComplaint: string | null; signedAt: string | null; doctorName: string | null } | null;
  planId?: number; draftId?: number; stale?: boolean;
}
export const planViewUrl = (p: { planId?: number | null; draftId?: number | null }) =>
  p.draftId ? `/api/physio/exam-drafts/${p.draftId}/plan-view` : `/api/physio/plans/${p.planId}/plan-view`;

/** خلاصةُ الطبيب — خمسُ نقاطٍ على الأكثر، وكلٌّ بمصدرها. تُستعمل في الاستمارة والاقتراح وفوق صفحات الطباعة. */
export function DoctorSummary({ summary, doseChecks, testId = "doctor-summary" }: { summary: SummaryPoint[] | null; doseChecks?: DoseCheck[] | null; testId?: string }) {
  if (!summary?.length) return null;
  const tone: Record<string, string> = { doctor: "bg-sky-100 text-sky-900", agent: "bg-violet-100 text-violet-900", system: "bg-slate-100 text-slate-800" };
  return (
    <div className="rounded-md border border-slate-300 bg-white p-2.5 space-y-1.5 min-w-0" data-testid={testId}>
      <div className="text-sm font-bold text-slate-900">خلاصةُ الطبيب</div>
      <ol className="m-0 ps-4 space-y-1 text-sm">
        {summary.map((p) => (
          <li key={p.key} data-testid={`${testId}-${p.key}`} className="min-w-0">
            <b>{p.titleAr}: </b><span dir="auto">{p.textAr}</span>
            <span className={`ms-1.5 inline-block rounded-full px-1.5 text-[11px] font-semibold ${tone[p.source]}`}>{p.sourceAr}</span>
            {p.also && (
              <span className="block" data-testid={`${testId}-${p.key}-also`}>
                <span dir="auto">{p.also.textAr}</span>
                <span className={`ms-1.5 inline-block rounded-full px-1.5 text-[11px] font-semibold ${tone[p.also.source]}`}>{p.also.sourceAr}</span>
              </span>
            )}
          </li>
        ))}
      </ol>
      {doseChecks && doseChecks.length > 0 && (
        <ul className="m-0 ps-4 text-xs text-amber-900 space-y-0.5" data-testid={`${testId}-dose`}>
          {doseChecks.map((d, i) => <li key={i}>{d.textAr}</li>)}
        </ul>
      )}
    </div>
  );
}


/** §4.iw — **تنبيهاتُ الخطّة القصيرة** (قرارُ المالك ٢٠٢٦-١٢-٠٥): ما كان Bionic AI يسأل عنه — أوّلَ الخطّة، سطراً سطراً. */
export function PlanAlerts({ alerts, testId = "plan-alerts" }: { alerts: readonly string[] | null | undefined; testId?: string }) {
  if (!alerts?.length) return null;
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-2.5 min-w-0" dir="rtl" data-testid={testId}>
      <div className="text-sm font-bold text-amber-950">تنبيهات</div>
      <ul className="m-0 ps-4 space-y-0.5 text-sm text-amber-950">
        {alerts.map((a, i) => <li key={i} dir="auto" className="break-words" data-testid={`${testId}-${i}`}>{a}</li>)}
      </ul>
    </div>
  );
}

/** يجلب `plan-view` (الخطّةُ المختصرة والتفصيلُ معاً) — لمسوّدة المعاينة أو للخطّة. */
export function usePlanView(p: { planId?: number | null; draftId?: number | null; refreshKey?: string | null; enabled?: boolean }) {
  const url = planViewUrl(p);
  return useQuery<PlanViewResponse>({
    queryKey: [url, p.refreshKey ?? ""], queryFn: async () => (await apiRequest("GET", url)).json(),
    enabled: (p.enabled ?? true) && Boolean(p.planId || p.draftId), retry: false,
  });
}

/**
 * **الخطّةُ المختصرة** (§4.iw الجزء ٢ — قرارُ المالك ٢٠٢٦-١٢-٠٥: «اجعلها مختصرة جدّاً وواضحة»): جهازاً جهازاً بعدد جلساته ودقائقه،
 * ثمّ التمارينُ بصورتها وجرعتها وسطرٍ شارح، ثمّ التنبيهاتُ القصيرة. العرضُ الافتراضيّ في الشاشة والطباعة — والتفصيلُ خلف «التفاصيل».
 */
export function PlanShortSheet({ short, draft, testId = "plan-short" }: { short: ShortPlan | null | undefined; draft?: boolean; testId?: string }) {
  if (!short) return null;
  const center = short.exercises.filter((x) => x.place === "center");
  const home = short.exercises.filter((x) => x.place === "home");
  const Ex = ({ x }: { x: ShortPlan["exercises"][number] }) => (
    <li className="flex gap-2.5 items-start rounded-md border border-slate-200 bg-white p-2 min-w-0 break-inside-avoid" data-testid={`${testId}-ex-${x.target}`}>
      {x.image
        ? <img src={x.image.url} alt="" loading="lazy" className="w-16 h-16 sm:w-20 sm:h-20 shrink-0 rounded object-contain bg-slate-50 border" />
        : <div className="w-16 h-16 sm:w-20 sm:h-20 shrink-0 rounded bg-slate-100 border text-[10px] text-slate-500 flex items-center justify-center text-center">بلا صورة</div>}
      <div className="min-w-0 space-y-0.5">
        <div className="font-bold text-sm text-slate-900 break-words">{x.nameAr}</div>
        <div className="text-sm text-emerald-900 break-words" dir="auto">{x.dose}</div>
        {x.when && <div className="text-xs text-slate-600 break-words" dir="auto">{x.when}</div>}
        {x.line && <div className="text-xs text-slate-700 break-words" dir="auto">{x.line}</div>}
      </div>
    </li>
  );
  return (
    <div className="space-y-3 min-w-0" dir="rtl" data-testid={testId}>
      {draft && <div className="rounded-md bg-red-50 border border-red-300 px-2 py-1 text-xs font-bold text-red-800" data-testid={`${testId}-draft`}>{DRAFT_MARK}</div>}
      {short.header && <div className="text-sm font-semibold text-slate-800" data-testid={`${testId}-header`}>{short.header}</div>}
      {short.blockers.length > 0 && (
        <ul className="m-0 ps-4 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900 space-y-0.5" data-testid={`${testId}-blockers`}>
          {short.blockers.map((b, i) => <li key={i} dir="auto" className="break-words">لا تبدأ قبل: {b}</li>)}
        </ul>
      )}
      <PlanAlerts alerts={short.alerts} testId={`${testId}-alerts`} />
      <section className="space-y-1 min-w-0" data-testid={`${testId}-devices`}>
        <h3 className="text-sm font-bold text-slate-900 m-0">الأجهزة</h3>
        {short.devices.length === 0 ? <p className="m-0 text-sm text-muted-foreground">لا جهاز — تمارين فقط.</p> : (
          <ol className="m-0 ps-5 space-y-1 text-sm">
            {short.devices.map((d) => (
              <li key={d.target} className="min-w-0 break-words" data-testid={`${testId}-device-${d.target}`}>
                <b>{d.line}</b>
                {d.when && <span className="block text-xs text-slate-600" dir="auto">{d.when}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>
      {center.length > 0 && (
        <section className="space-y-1 min-w-0" data-testid={`${testId}-exercises`}>
          <h3 className="text-sm font-bold text-slate-900 m-0">التمارين</h3>
          <ul className="m-0 p-0 list-none grid gap-1.5 sm:grid-cols-2">{center.map((x) => <Ex key={x.target} x={x} />)}</ul>
        </section>
      )}
      {home.length > 0 && (
        <section className="space-y-1 min-w-0" data-testid={`${testId}-home`}>
          <h3 className="text-sm font-bold text-slate-900 m-0">في البيت</h3>
          <ul className="m-0 p-0 list-none grid gap-1.5 sm:grid-cols-2">{home.map((x) => <Ex key={`h-${x.target}`} x={x} />)}</ul>
        </section>
      )}
    </div>
  );
}

/** زرُّ «التفاصيل» — يفتح التفصيلَ الكامل تحت الخطّة المختصرة. */
export function DetailsToggle({ open, onToggle, testId = "plan-details-toggle" }: { open: boolean; onToggle: () => void; testId?: string }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open}
      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 print:hidden"
      data-testid={testId}>
      {open ? "إخفاء التفاصيل" : "التفاصيل"}
    </button>
  );
}

/** الخلاصةُ ورابطُ الخطّة كاملةً — يجلب `plan-view` لمسوّدة المعاينة أو للخطّة المنتظرة. §4.iw الجزء ٢: افتراضاً **الخطّةُ المختصرة**
 *  وتحتها «التفاصيل» (خلاصةُ الطبيب ورابطُ الخطّة كاملةً)؛ و`detailOnly` للتفصيل وحده (داخل تفاصيل «الخطّة المقترحة»). */
export function PlanViewPanel({ planId, draftId, refreshKey, testId = "plan-view-panel", showAlerts = true, detailOnly = false }: { planId?: number | null; draftId?: number | null; refreshKey?: string | null; testId?: string; showAlerts?: boolean; detailOnly?: boolean }) {
  const { data, error } = usePlanView({ planId, draftId, refreshKey });
  const [open, setOpen] = useState(false);
  if (error || !data) return null;
  const detail = (
    <>
      <DoctorSummary summary={data.summary} doseChecks={data.doseChecks} testId={`${testId}-summary`} />
      <a href={planPrintHref({ planId, draftId }, true)} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        data-testid={`${testId}-print`}>
        <FileText className="w-3.5 h-3.5" /> الخطّةُ كاملةً بالمراحل — معاينةٌ وطباعة{data.view.draft ? ` («${DRAFT_MARK}»)` : ""}
      </a>
    </>
  );
  if (detailOnly) return <div className="space-y-1.5 min-w-0" data-testid={testId}>{showAlerts && <PlanAlerts alerts={data.alerts} testId={`${testId}-alerts`} />}{detail}</div>;
  return (
    <div className="space-y-2 min-w-0" data-testid={testId}>
      {data.short ? <PlanShortSheet short={showAlerts ? data.short : { ...data.short, alerts: [] }} draft={data.view.draft} testId={`${testId}-short`} />
        : showAlerts && <PlanAlerts alerts={data.alerts} testId={`${testId}-alerts`} />}
      <div className="flex flex-wrap gap-2 items-center">
        <DetailsToggle open={open} onToggle={() => setOpen((v) => !v)} testId={`${testId}-details-toggle`} />
        <a href={planPrintHref({ planId, draftId })} target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          data-testid={`${testId}-print-short`}>
          <FileText className="w-3.5 h-3.5" /> طباعة الخطّة المختصرة
        </a>
      </div>
      {open && <div className="space-y-1.5 min-w-0" data-testid={`${testId}-details`}>{detail}</div>}
    </div>
  );
}
