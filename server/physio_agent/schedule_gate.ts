// §4.ia — **الجدولُ الفعليّ في جولات الكاتب**: ما يمنع الاعتمادَ من الجدول (`planSchedule`)، ومعه ما يلزم الجهازَ المساعد لهذا المريض —
// سببٌ خاصٌّ به وشرطٌ يُعاد عنده النظر (طلبُ المالك: «لا تملأ الخطّة بالأجهزة المساعدة لمجرّد أنّها متاحة»). صرفٌ بلا قاعدة.
// والتكملة ٤ (التجربة ٣١): نصُّ الجهاز وتعليلُ الخطّة مقابلَ نطاق استعماله بالزيارات — بالمصدر نفسِه الذي تقرأ منه الورقةُ والاعتماد.
import type { GatedPlan, GateLogEntry } from "@shared/physio_agent_gates";
import { adjunctMetadataIssues, planSchedule } from "@shared/physio_plan_schedule";
import { V2_DEVICE_NAMES } from "@shared/physio_exam_v2";

export { ADJUNCT_REASON_MIN } from "@shared/physio_plan_schedule";
export function scheduleGateEntries(plan: Pick<GatedPlan, "totalSessions" | "sessionsPerWeek" | "sessionMinutes" | "devices">
  & Partial<Pick<GatedPlan, "phases" | "rationaleAr" | "rationaleEn">>): GateLogEntry[] {
  const sch = planSchedule({ totalSessions: plan.totalSessions, sessionsPerWeek: plan.sessionsPerWeek, sessionMinutes: plan.sessionMinutes,
    devices: plan.devices.map((d) => ({ ...d, nameAr: V2_DEVICE_NAMES[d.deviceCode] ?? d.deviceCode })),
    ...(plan.phases ? { phases: plan.phases, texts: { rationaleAr: plan.rationaleAr ?? null, rationaleEn: plan.rationaleEn ?? null } } : {}) });
  return [...sch.issues.filter((i) => i.kind === "blocking"), ...adjunctMetadataIssues(plan.devices)]
    .map((i) => ({ code: i.code, kind: "blocking" as const, target: i.target, reasonAr: i.reasonAr }));
}
