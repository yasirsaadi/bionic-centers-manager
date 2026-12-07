// **أثرُ الفريق بالأرقام** (§4.jf — اختيارُ المالك ٢٠٢٦-١٢-٠٧). قراءةٌ محضة — لا كتابةَ هنا.
//
// ما أنجزته المراكزُ كلُّها في آخر ٣٠ يوماً بيوم بغداد حتى نهاية أمس (`teamImpactRange`) — للجميع الأرقامُ نفسُها:
//   deliveries      — أوامرُ تصنيعٍ سُلّمت (`prosthetic_work_history.action_type = 'delivered'`، مرّةً للأمر) والأمرُ غيرُ ملغى ولا مُبطَل.
//   maintenanceDone — أوامرُ بلغت مرحلةَ إنجاز الصيانة (`MAINTENANCE_DONE_STAGES`، مرّةً للأمر) بالشرط نفسِه.
//   physioSessions  — زياراتٌ على قسم العلاج الطبيعيّ بقاعدة تبويب الزيارات (`isNonSessionVisit`) كتقرير المنقطعين (`physio_dropouts.ts`).
//   exams           — معاينات (`medical_exams.signed_at`) لم تُلغَ.
//   newPatients     — `patients.created_at` والمريضُ خارجَ السلّة.
// ومريضُ السلّة لا يُعدّ في شيء. والأعمدةُ بلا منطقة (`created_at` · `visit_date`) تُقرأ UTC كما في `yesterday.ts`.
// **ويُحسب مرّةً لكلّ يوم** في ذاكرة الخادم: التحيّةُ تُطلب مرّةً لكلّ موظّفٍ يومياً، والأرقامُ لا تتغيّر يومَها.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { MAINTENANCE_DONE_STAGES } from "@shared/manufacturing";
import { baghdadDayBounds, teamImpactRange, type TeamImpact } from "@shared/staff_greeting";

const n = (v: unknown): number => Number(v ?? 0) || 0;

export async function computeTeamImpact(todayYmd: string): Promise<TeamImpact> {
  const { fromYmd, toYmd } = teamImpactRange(todayYmd);
  const start = baghdadDayBounds(fromYmd).start, end = baghdadDayBounds(toYmd).start;
  const s0 = start.toISOString().slice(0, 23), e0 = end.toISOString().slice(0, 23);
  const sTz = start.toISOString(), eTz = end.toISOString();
  const done = sql.join(Array.from(MAINTENANCE_DONE_STAGES).map((x) => sql`${x}`), sql`, `);
  const r = await db.execute(sql`
    SELECT
      (SELECT COUNT(DISTINCT h.work_order_id) FROM prosthetic_work_history h
         JOIN prosthetic_work_orders o ON o.id = h.work_order_id
         JOIN patients p ON p.id = o.patient_id AND p.deleted_at IS NULL
        WHERE h.action_type = 'delivered' AND o.status <> 'cancelled' AND o.admin_void_reversal_id IS NULL
          AND h.created_at >= ${sTz}::timestamptz AND h.created_at < ${eTz}::timestamptz)::int AS deliveries,
      (SELECT COUNT(DISTINCT h.work_order_id) FROM prosthetic_work_history h
         JOIN prosthetic_work_orders o ON o.id = h.work_order_id
         JOIN patients p ON p.id = o.patient_id AND p.deleted_at IS NULL
        WHERE h.action_type = 'stage_change' AND h.to_stage IN (${done}) AND h.to_stage IS DISTINCT FROM h.from_stage
          AND o.status <> 'cancelled' AND o.admin_void_reversal_id IS NULL
          AND h.created_at >= ${sTz}::timestamptz AND h.created_at < ${eTz}::timestamptz)::int AS maintenance,
      (SELECT COUNT(*) FROM visits v
         JOIN patients p ON p.id = v.patient_id AND p.deleted_at IS NULL
        WHERE v.deleted_at IS NULL AND v.device_episode_id IS NULL
          AND v.visit_date >= ${s0}::timestamp AND v.visit_date < ${e0}::timestamp
          AND EXISTS (SELECT 1 FROM patient_cases pc WHERE pc.patient_id = v.patient_id AND pc.case_type = 'physiotherapy'
                        AND (v.case_id = pc.id OR (v.case_id IS NULL AND NOT EXISTS (
                              SELECT 1 FROM patient_cases o2 WHERE o2.patient_id = v.patient_id AND o2.case_type <> 'physiotherapy'))))
          AND COALESCE(v.details, '') NOT IN ('خدمة جديدة', 'إضافة نوع حالة')
          AND COALESCE(v.notes, '') NOT LIKE ${"خدمة جديدة:%"}
          AND COALESCE(v.treatment_type, '') <> 'استشارة طبية')::int AS sessions,
      (SELECT COUNT(*) FROM medical_exams e
         JOIN patients p ON p.id = e.patient_id AND p.deleted_at IS NULL
        WHERE NOT EXISTS (SELECT 1 FROM medical_exam_cancellations c WHERE c.exam_id = e.id)
          AND e.signed_at >= ${sTz}::timestamptz AND e.signed_at < ${eTz}::timestamptz)::int AS exams,
      (SELECT COUNT(*) FROM patients p
        WHERE p.deleted_at IS NULL AND p.created_at >= ${s0}::timestamp AND p.created_at < ${e0}::timestamp)::int AS new_patients`);
  const row = (r.rows[0] ?? {}) as Record<string, unknown>;
  return { deliveries: n(row.deliveries), maintenanceDone: n(row.maintenance), physioSessions: n(row.sessions),
    exams: n(row.exams), newPatients: n(row.new_patients) };
}

let cached: { day: string; value: Promise<TeamImpact> } | null = null;

/** أثرُ الفريق ليوم بغداد — مرّةً لكلّ يوم، والفشلُ لا يُحفظ (يُعاد في الطلب التالي). */
export function loadTeamImpact(todayYmd: string): Promise<TeamImpact> {
  if (cached?.day === todayYmd) return cached.value;
  const value = computeTeamImpact(todayYmd);
  cached = { day: todayYmd, value };
  value.catch(() => { if (cached?.value === value) cached = null; });
  return value;
}

/** للاختبار وحده. */
export function clearTeamImpactCache(): void { cached = null; }
