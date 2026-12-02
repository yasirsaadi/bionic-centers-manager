// §4.ia — **الجدولُ الفعليّ في جولات الكاتب**: ما يمنع الاعتمادَ من الجدول (`planSchedule`)، ومعه ما يلزم الجهازَ المساعد لهذا المريض —
// سببٌ خاصٌّ به وشرطٌ يُعاد عنده النظر (طلبُ المالك: «لا تملأ الخطّة بالأجهزة المساعدة لمجرّد أنّها متاحة»). صرفٌ بلا قاعدة.
import type { GatedPlan, GateLogEntry } from "@shared/physio_agent_gates";
import { planSchedule } from "@shared/physio_plan_schedule";
import { EXERCISE_DEVICE_CODE } from "@shared/physio_plans";

export const ADJUNCT_REASON_MIN = 12;
export function scheduleGateEntries(plan: Pick<GatedPlan, "totalSessions" | "sessionsPerWeek" | "sessionMinutes" | "devices">): GateLogEntry[] {
  const out: GateLogEntry[] = planSchedule(plan).issues.filter((i) => i.kind === "blocking")
    .map((i) => ({ code: i.code, kind: "blocking" as const, target: i.target, reasonAr: i.reasonAr }));
  for (const d of plan.devices) {
    if (d.use !== "adjunct" || d.deviceCode === EXERCISE_DEVICE_CODE) continue;
    if ((d.reasonAr ?? "").trim().length < ADJUNCT_REASON_MIN) {
      out.push({ code: "adjunct_reason_missing", kind: "blocking", target: `device:${d.deviceCode}`, reasonAr: `${d.deviceCode}: جهازٌ مساعد بلا سببٍ خاصٍّ بهذا المريض — اكتبه أو أزل الجهاز` });
    }
    if (!(d.reassessAr ?? "").trim()) {
      out.push({ code: "adjunct_reassess_missing", kind: "blocking", target: `device:${d.deviceCode}`, reasonAr: `${d.deviceCode}: متى يُعاد النظرُ فيه (reassess_ar) — اكتبه أو أزل الجهاز` });
    }
  }
  return out;
}
