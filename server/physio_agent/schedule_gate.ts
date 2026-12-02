// §4.ia — **الجدولُ الفعليّ في جولات الكاتب**: ما يمنع الاعتمادَ من الجدول (`planSchedule`)، ومعه ما يلزم الجهازَ المساعد لهذا المريض —
// سببٌ خاصٌّ به وشرطٌ يُعاد عنده النظر (طلبُ المالك: «لا تملأ الخطّة بالأجهزة المساعدة لمجرّد أنّها متاحة»). صرفٌ بلا قاعدة.
import type { GatedPlan, GateLogEntry } from "@shared/physio_agent_gates";
import { adjunctMetadataIssues, planSchedule } from "@shared/physio_plan_schedule";

export { ADJUNCT_REASON_MIN } from "@shared/physio_plan_schedule";
export function scheduleGateEntries(plan: Pick<GatedPlan, "totalSessions" | "sessionsPerWeek" | "sessionMinutes" | "devices">): GateLogEntry[] {
  return [...planSchedule(plan).issues.filter((i) => i.kind === "blocking"), ...adjunctMetadataIssues(plan.devices)]
    .map((i) => ({ code: i.code, kind: "blocking" as const, target: i.target, reasonAr: i.reasonAr }));
}
