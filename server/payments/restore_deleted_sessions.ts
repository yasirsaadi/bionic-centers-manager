// إعادةُ جلسات دفعةٍ حُذفت (§4.jx — `shared/payment_restore_sessions.ts`): القراءةُ من سطور تدقيق الحذف وحدها.
//
// كلُّ حذفٍ لصفّ دفعة يمرّ من كاتبَي التصحيح (المباشرُ للمسؤول · اعتمادُ الطلب) وكلاهما يكتب `audit_log` بـ`action = 'delete'`
// ولقطةِ الصفّ كاملةً في `old_values` — فهي المصدرُ لنوع الجلسات وعددها ومبلغها، لا ما يرسله العميل.
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  RESTORE_WINDOW_DAYS, parseDeletedSessionSnapshot, type RestorableDeletedPayment,
} from "@shared/payment_restore_sessions";

const DIRECT_PREFIX = /^تصحيحٌ ماليٌّ مباشر من المسؤول العام — /;

/**
 * الدفعاتُ المحذوفة على قسم العلاج الطبيعيّ هذا التي تحمل جلساتٍ مدفوعة ولم تُعَد جلساتُها بعد — الأحدثُ أوّلاً.
 * `tx` اختياريّ: داخل معاملة الدفعة تُقرأ بعد قفل المريض.
 */
export async function listRestorableDeletedSessions(
  patientId: number, caseId: number, tx?: any,
): Promise<RestorableDeletedPayment[]> {
  const exec = tx ?? db;
  //  الفلترُ الأوّل بالنصّ (`old_values` نصٌّ لا jsonb) ثمّ التحقّقُ الحقيقيّ بالتحليل.
  const pattern = `"patientId":${Math.trunc(patientId)}[,}]`;
  const r = await exec.execute(sql`
    SELECT a.entity_id, a.old_values, a.notes, a.user_name, a.created_at,
           fcr.reason AS request_reason, fcr.requested_by_name
      FROM audit_log a
      LEFT JOIN LATERAL (
        SELECT f.reason, f.requested_by_name FROM financial_correction_requests f
         WHERE f.target_type = 'payment' AND f.target_id = a.entity_id AND f.action = 'delete' AND f.status = 'approved'
         ORDER BY f.decided_at DESC NULLS LAST LIMIT 1
      ) fcr ON TRUE
     WHERE a.entity_type = 'payment' AND a.action = 'delete'
       AND a.created_at > now() - make_interval(days => ${RESTORE_WINDOW_DAYS})
       AND a.old_values ~ ${pattern}
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.restores_payment_id = a.entity_id)
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = a.entity_id)
     ORDER BY a.created_at DESC, a.id DESC`);
  const out: RestorableDeletedPayment[] = [];
  const seen = new Set<number>();
  for (const row of r.rows as any[]) {
    const paymentId = Number(row.entity_id);
    if (seen.has(paymentId)) continue;
    const snap = parseDeletedSessionSnapshot(row.old_values, patientId, caseId);
    if (!snap) continue;
    seen.add(paymentId);
    const direct = typeof row.notes === "string" ? row.notes.replace(DIRECT_PREFIX, "") : null;
    const reason = (row.request_reason as string | null)
      ?? (typeof row.notes === "string" && DIRECT_PREFIX.test(row.notes) ? direct : null);
    out.push({
      paymentId, ...snap,
      deletedAt: new Date(row.created_at).toISOString(),
      deletedBy: (row.requested_by_name as string | null) ?? (row.user_name as string | null) ?? null,
      reason: reason ? String(reason).trim() || null : null,
    });
  }
  return out;
}
