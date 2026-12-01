// §4.hr — **جلسةٌ من النوع نفسِه للمريض في اليوم نفسِه** (قرارُ سليم): تقرأ ما يُنبَّه عليه بابا تسجيل الجلسة — تنفيذُ الخطّة و«تسجيل زيارة».
// الجلسةُ: زيارةٌ غيرُ محذوفة، بلا جهاز، ليست سجلَّ شراء («خدمة جديدة» · «إضافة نوع حالة»)، بنوعٍ من أنواع جلسات العلاج الطبيعي — ويومُها يومُ بغداد.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { isSameDaySessionType, type SameDayExisting } from "@shared/same_day_session";

/**
 * **قفلُ «جلسة اليوم» للمريض** (مراجعةُ Codex على #824): الفحصُ والكتابةُ تحت قفلٍ واحد للمريض في معاملةٍ واحدة — فطلبان متزامنان
 * (استقبالان، أو استقبالٌ وتنفيذُ خطّة) لا يمرّان معاً بلا سؤال. قفلٌ استشاريّ ينتهي بالمعاملة، ولا يمسّ صفَّ المريض.
 */
export const SAME_DAY_LOCK_KEY = 918214;
export async function lockSameDayTx(tx: any, patientId: number): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${SAME_DAY_LOCK_KEY}, ${patientId})`);
}

export async function findSameDaySession(
  ex: any, p: { patientId: number; treatmentType: string | null | undefined; day: string },
): Promise<SameDayExisting | null> {
  const type = String(p.treatmentType ?? "").trim();
  if (!isSameDaySessionType(type)) return null;
  const r = await (ex ?? db).execute(sql`SELECT v.id, v.treatment_type, v.details,
         to_char((v.visit_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baghdad', 'HH24:MI') AS t, u.display_name AS by_name
      FROM visits v LEFT JOIN system_users u ON u.id = v.created_by
     WHERE v.patient_id = ${p.patientId} AND v.deleted_at IS NULL AND v.device_episode_id IS NULL
       AND btrim(COALESCE(v.treatment_type, '')) = ${type}
       AND ((v.visit_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baghdad')::date = ${p.day}::date
       AND COALESCE(v.details, '') NOT IN ('خدمة جديدة', 'إضافة نوع حالة')
       AND COALESCE(v.notes, '') NOT LIKE ${"خدمة جديدة:%"}
     ORDER BY v.visit_date DESC, v.id DESC LIMIT 1`);
  const row = ((r as any).rows ?? [])[0];
  if (!row) return null;
  return { visitId: Number(row.id), treatmentType: String(row.treatment_type).trim(), time: row.t ?? null, byName: row.by_name ?? null,
    fromPlan: String(row.details ?? "").startsWith("جلسة من الخطة:") };
}
