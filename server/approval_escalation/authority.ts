// **مَن يقرّر الطلبَ الماليّ المحوَّل** (§4.jy) — الحارسُ الواحد لأبواب القرار الخمسة (الدفعاتُ وتكلفتُها والبيع · الصرفُ وسطرُ الدفتر ·
// السحبُ من القاصات · الاسترجاع · تسليمُ مستشفى العين).
//
// المسؤولُ يقرّر دائماً كما كان. ومديرُ الفرع يقرّر **بالتفويض** حين: تحوّل الطلبُ (صفٌّ مفتوح في `approval_escalations`) والطلبُ ما زال
// معلَّقاً، والفرعُ مُشعَلٌ في الإعداد الآن، والفرعُ من فروعه، ولم يقدّم الطلبَ هو. وكلُّ ما سواه يُردّ كما كان يُردّ.
// ولا يُستورد هنا بابُ قرار — الأبوابُ تستورد هذا الملفّ (لا دائرة).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { getSession, accessibleBranchesFor } from "../sessions_module/permissions";
import { hasRole } from "@shared/user_roles";
import { isSupervisorManager } from "@shared/supervisor_approval";
import {
  ESCALATION_KIND_LABELS, ESCALATION_SETTINGS_KEY, ESCALATION_TABLES, escalationBranchEnabled, normalizeEscalationSettings,
  type EscalationKind, type EscalationSettings,
} from "@shared/approval_escalation";

export async function readEscalationSettings(ex: { execute: (q: any) => Promise<any> } = db): Promise<EscalationSettings> {
  const r = await ex.execute(sql`SELECT setting_value FROM system_settings WHERE setting_key = ${ESCALATION_SETTINGS_KEY}`);
  return normalizeEscalationSettings((r.rows as any[])[0]?.setting_value ?? null);
}

export interface EscalationAuthority {
  allowed: boolean;
  /** قرارٌ بالتفويض — مديرُ الفرع على طلبٍ محوَّل. */
  delegated: boolean;
  /** سببُ الردّ لغير المسؤول — يُكتب بدل رسالة «للمسؤول وحده» حين يفيد. */
  message?: string;
}

/** هل هذا الحسابُ مديرُ فرع؟ (والمسؤولُ ليس «مديراً» هنا — يقرّر بسلطته). */
export const isBranchManagerSession = (s: any): boolean => Boolean(s) && !s.isAdmin && hasRole(s, "branch_manager");

export async function escalationAuthority(req: any, kind: EscalationKind, requestId: number): Promise<EscalationAuthority> {
  const s = getSession(req) as any;
  if (s?.isAdmin) return { allowed: true, delegated: false };
  if (!isBranchManagerSession(s) || !Number.isInteger(requestId) || requestId <= 0) return { allowed: false, delegated: false };
  const table = sql.raw(ESCALATION_TABLES[kind]);
  const r = await db.execute(sql`
    SELECT e.branch_id, r.requested_by, r.status, u.role, u.extra_roles, u.can_supervise_physio
      FROM approval_escalations e
      JOIN ${table} r ON r.id = e.request_id
      LEFT JOIN system_users u ON u.id = r.requested_by
     WHERE e.kind = ${kind} AND e.request_id = ${requestId}`);
  const row = (r.rows as any[])[0];
  if (!row) return { allowed: false, delegated: false };
  if (row.status !== "pending") return { allowed: false, delegated: false, message: "أُغلق هذا الطلب — قرّره غيرُك. حدّث الصفحة." };
  const branchId = Number(row.branch_id);
  if (!escalationBranchEnabled(await readEscalationSettings(), branchId)) {
    return { allowed: false, delegated: false, message: "أطفأ المسؤولُ تحويلَ الاعتماد لهذا الفرع — القرارُ له وحده." };
  }
  const branches = accessibleBranchesFor(req) ?? [];
  if (!branches.includes(branchId)) return { allowed: false, delegated: false };
  if (row.requested_by != null && Number(row.requested_by) === Number(s.userId)) {
    return { allowed: false, delegated: false, message: "هذا طلبُك — لا يعتمده إلّا المسؤول." };
  }
  //  §4.kk (قرارُ المالك ٢٠٢٦-١٢-٢٨): طلبُ المشرف العام للمسؤول وحده — ولو تحوّل قبل هذا القرار.
  if (isSupervisorManager(row)) {
    return { allowed: false, delegated: false, message: "طلبُ المشرف العام للعلاج الطبيعي لا يعتمده إلّا المسؤول." };
  }
  return { allowed: true, delegated: true };
}

/**
 * **بعد قرارٍ ناجح** — يُغلق صفَّ التحويل (إن وُجد) باسم مَن قرّر، ويكتب سطرَ «بالتفويض» في سجلّ التدقيق لقرار المدير.
 * لا يرمي: القرارُ نفسُه التزم، والدورةُ الدورية تُغلق الصفَّ من الطلب إن فشل هذا.
 */
export async function noteEscalationDecided(req: any, kind: EscalationKind, requestId: number, decision: "approved" | "rejected", delegated: boolean): Promise<void> {
  try {
    const s = getSession(req) as any;
    const r = await db.execute(sql`
      UPDATE approval_escalations
         SET closed_at = COALESCE(closed_at, now()), decision = ${decision},
             decided_by = ${s?.userId ?? null}, decided_by_name = ${s?.displayName ?? null},
             delegated = ${delegated}
       WHERE kind = ${kind} AND request_id = ${requestId}
      RETURNING id, branch_id`);
    const row = (r.rows as any[])[0];
    if (!row || !delegated) return;
    await logAudit({
      entityType: "approval_escalation", entityId: Number(row.id), action: decision === "approved" ? "approve" : "reject",
      userId: s?.userId ?? null, userName: s?.displayName ?? null, branchId: Number(row.branch_id),
      ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
      newValues: { kind, requestId, decision, delegated: true },
      notes: `${decision === "approved" ? "اعتماد" : "رفض"} بالتفويض — ${ESCALATION_KIND_LABELS[kind]} #${requestId}: تحوّل إلى مدير الفرع بعد مهلة المسؤول`,
    });
  } catch (err) {
    console.error(`[approval-escalation] note decision failed (${kind} #${requestId}):`, err);
  }
}
