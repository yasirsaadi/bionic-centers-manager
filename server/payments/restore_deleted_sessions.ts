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

/** معرّفُ ما أعادته الدفعةُ في لقطة حذفها (`restoresPaymentId`) أو `null`. */
function restoresOfSnapshot(oldValues: unknown): number | null {
  let v: any = oldValues;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return null; }
  }
  const n = Number(v?.restoresPaymentId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * الدفعاتُ المحذوفة على قسم العلاج الطبيعيّ هذا التي تحمل جلساتٍ مدفوعة ولم تُعَد جلساتُها بعد — الأحدثُ أوّلاً.
 * `tx` اختياريّ: داخل معاملة الدفعة تُقرأ بعد قفل المريض.
 *
 * **السلسلة** (مراجعةُ PR 950): دفعةُ إعادةٍ (ب أعادت أ) قد تُحذف هي أيضاً — فـ«أ» و«ب» حقٌّ واحد لا حقّان. فكلُّ محذوفةٍ
 * تُنسب إلى أصل سلسلتها (`restoresPaymentId` في لقطتها، إلى آخره)، والسلسلةُ التي فيها دفعةٌ حيّة تُعيد أيَّ عضوٍ منها
 * مُستهلَكة، وإلّا عُرض منها مرشّحٌ واحد: أحدثُ محذوفاتها (نوعُها وعددُها آخرُ ما كُتب).
 */
export async function listRestorableDeletedSessions(
  patientId: number, caseId: number, tx?: any,
): Promise<RestorableDeletedPayment[]> {
  const exec = tx ?? db;
  //  الفلترُ الأوّل بالنصّ (`old_values` نصٌّ لا jsonb) ثمّ التحقّقُ الحقيقيّ بالتحليل. وبلا نافذة الأيّام هنا:
  //  أصلُ السلسلة قد يكون أقدم من ٦٠ يوماً — النافذةُ تحكم المرشّحَ المعروض وحده.
  const pattern = `"patientId":${Math.trunc(patientId)}[,}]`;
  const r = await exec.execute(sql`
    SELECT a.entity_id, a.old_values, a.notes, a.user_name, a.created_at,
           (a.created_at > now() - make_interval(days => ${RESTORE_WINDOW_DAYS})) AS in_window,
           fcr.reason AS request_reason, fcr.requested_by_name
      FROM audit_log a
      LEFT JOIN LATERAL (
        SELECT f.reason, f.requested_by_name FROM financial_correction_requests f
         WHERE f.target_type = 'payment' AND f.target_id = a.entity_id AND f.action = 'delete' AND f.status = 'approved'
         ORDER BY f.decided_at DESC NULLS LAST LIMIT 1
      ) fcr ON TRUE
     WHERE a.entity_type = 'payment' AND a.action = 'delete'
       AND a.old_values ~ ${pattern}
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = a.entity_id)
     ORDER BY a.created_at DESC, a.id DESC`);
  const rows = r.rows as any[];

  //  خريطةُ السلسلة: المحذوفةُ ⟵ ما أعادته.
  const parent = new Map<number, number>();
  for (const row of rows) {
    const id = Number(row.entity_id);
    if (parent.has(id)) continue;
    const of = restoresOfSnapshot(row.old_values);
    if (of !== null) parent.set(id, of);
  }
  const rootOf = (id: number): number => {
    let cur = id;
    const guard = new Set<number>();
    while (parent.has(cur) && !guard.has(cur)) { guard.add(cur); cur = parent.get(cur)!; }
    return cur;
  };
  //  السلاسلُ المستهلَكة: دفعةٌ حيّة للمريض تعيد أيَّ عضو.
  const live = await exec.execute(sql`
    SELECT restores_payment_id FROM payments WHERE patient_id = ${patientId} AND restores_payment_id IS NOT NULL`);
  const consumed = new Set<number>((live.rows as any[]).map((x) => rootOf(Number(x.restores_payment_id))));

  const out: RestorableDeletedPayment[] = [];
  const seen = new Set<number>();
  const chains = new Set<number>();
  for (const row of rows) {
    const paymentId = Number(row.entity_id);
    if (seen.has(paymentId)) continue;
    seen.add(paymentId);
    const root = rootOf(paymentId);
    if (consumed.has(root) || chains.has(root)) continue;
    if (row.in_window !== true) continue;
    const snap = parseDeletedSessionSnapshot(row.old_values, patientId, caseId);
    if (!snap) continue;
    chains.add(root);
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
