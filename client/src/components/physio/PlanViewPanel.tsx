// **الخطّةُ كاملةً للطبيب** (§4.hy): خلاصةُ الطبيب بخمس نقاط، ورابطُ معاينة الخطّة كاملةً وطباعتها (`/physio-plan/print`).
// يُستعمل في استمارة المعاينة قبل التوقيع (`draftId`) وفي «الخطّة المقترحة» للمعتمِد (`planId`). والصفحةُ نفسُها تُحمَّل عند فتحها وحدها.
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { DoseCheck, ExecSheet, PlanView, SummaryPoint, TherapistBrief } from "@shared/physio_plan_view";

export const DRAFT_MARK = "مسودة — لا تُنفّذ";
export const planPrintHref = (p: { planId?: number | null; draftId?: number | null }) =>
  p.draftId ? `/physio-plan/print?draft=${p.draftId}` : `/physio-plan/print?plan=${p.planId}`;

export interface PlanViewResponse {
  view: PlanView; summary: SummaryPoint[] | null; doseChecks: DoseCheck[] | null;
  /** §4.iw — تنبيهاتٌ قصيرة أوّلَ الخطّة بدل أسئلة Bionic AI. */ alerts?: string[];
  /** §4.ia — ورقةُ التنفيذ المختصرة من الجدول الفعليّ. */ exec?: ExecSheet;
  /** ملخّصُ المعالج المبتدئ (ملاحظةُ سليم ٢٠٢٦-١٢-٠٣). */ brief?: TherapistBrief;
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

/** الخلاصةُ ورابطُ الخطّة كاملةً — يجلب `plan-view` لمسوّدة المعاينة أو للخطّة المنتظرة. */
export function PlanViewPanel({ planId, draftId, refreshKey, testId = "plan-view-panel", showAlerts = true }: { planId?: number | null; draftId?: number | null; refreshKey?: string | null; testId?: string; showAlerts?: boolean }) {
  const url = planViewUrl({ planId, draftId });
  const { data, error } = useQuery<PlanViewResponse>({
    queryKey: [url, refreshKey ?? ""], queryFn: async () => (await apiRequest("GET", url)).json(), enabled: Boolean(planId || draftId), retry: false,
  });
  if (error || !data) return null;
  return (
    <div className="space-y-1.5 min-w-0" data-testid={testId}>
      {showAlerts && <PlanAlerts alerts={data.alerts} testId={`${testId}-alerts`} />}
      <DoctorSummary summary={data.summary} doseChecks={data.doseChecks} testId={`${testId}-summary`} />
      <a href={planPrintHref({ planId, draftId })} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        data-testid={`${testId}-print`}>
        <FileText className="w-3.5 h-3.5" /> الخطّةُ كاملةً بالمراحل — وأوّلُها ملخّصٌ للمعالج — معاينةٌ وطباعة{data.view.draft ? ` («${DRAFT_MARK}»)` : ""}
      </a>
    </div>
  );
}
