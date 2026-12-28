// **تحويلُ الاعتماد المتأخّر — الدورةُ والوصف** (§4.jy).
//
// دورةٌ كلَّ دقيقة (`startApprovalEscalation`) — آمنةٌ مع أكثر من نسخةٍ للخادم: كلُّ خطوةٍ تحجز صفَّها بجملةٍ واحدة (`ON CONFLICT DO NOTHING`
// و`UPDATE … WHERE … IS NULL RETURNING`)، فلا يُرسَل تنبيهٌ مرّتين:
//   ١. **التحويل**: طلبٌ معلَّق مضت عليه المهلةُ (لا تتوقّف ليلاً) وفرعُه مُشعَل وقُدِّم بعد تشغيل الميزة ⟵ صفٌّ هنا وتنبيهٌ فوريّ لمدراء فرعه
//      (جرسُ التطبيق وإشعارُ الهاتف — النظامُ القائم). لا يُحوَّل لمن قدّمه، ولا لفرعٍ بلا مدير. وحذفُ صفّ دفعةٍ يحمل جلسات يتحوّل أيضاً
//      (قرارُ المالك ٢٠٢٦-١٢-١٨ «بلا سقف» ⟵ «نعم») ويصل المديرَ بالتنبيه الأصفر نفسِه (`warning` — §4.jv).
//   ٢. **الإغلاق**: طلبٌ قُرِّر (أو سقط) ⟵ يُغلق صفُّه بمن قرّر، وبالتفويض إن لم يكن المسؤول.
//   ٣. **التذكير**: ٦٠ دقيقة بعد التحويل بلا قرار ⟵ تذكيرٌ للمسؤول وللمدراء مرّةً واحدة. ولا اعتمادَ تلقائيّاً أبداً.
//   ٤. **ملخّصُ المالك اليوميّ**: بعد الثامنة صباحاً بتوقيت بغداد — ما قرّره المدراءُ بالتفويض قبل اليوم، مرّةً لكلّ صفّ.
import { isSupervisorManager } from "@shared/supervisor_approval";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { accessibleBranchesOf } from "../auth/session_refresh";
import { readEscalationSettings } from "./authority";
import { hasRole } from "@shared/user_roles";
import {
  ESCALATION_KINDS, ESCALATION_KIND_LABELS, ESCALATION_REMIND_AFTER_MINUTES, ESCALATION_TABLES, escalationBranchEnabled, waitText,
  type EscalationKind, type EscalationSettings,
} from "@shared/approval_escalation";
import { managerApprovalLines, isManagerApprovalTarget } from "@shared/manager_approval";
import { caseCostChangeLines, caseCostCaseLabel, paymentCorrectionChangeLines } from "@shared/payment_correction_access";
import { RESERVE_LABELS, type ReserveKey } from "@shared/cash_book";
import { deleteSessionsWarning } from "@shared/payment_delete_sessions";

const money = (n: unknown) => `${Math.round(Number(n) || 0).toLocaleString("en-US")} دينار`;

// ══ الوصف ═══════════════════════════════════════════════════════════════════════════════════════════════════

export interface EscalatedSummary {
  title: string;
  patientId: number | null;
  patientName: string | null;
  patientCode: string | null;
  lines: string[];
  reason: string | null;
  requestedByName: string | null;
  branchName: string | null;
  /** للاسترجاع: اسمُ الحالة ورقمُها لسؤال نسبة المستشفى. */
  caseId?: number | null;
  /** للاسترجاع: سببُه المرمَّز ومبلغُه — لقرار «تخفيض كلفة الحالة» كنافذة المسؤول. */
  refundReasonCode?: string | null;
  amount?: number | null;
  /** تنبيهٌ أصفر قبل القرار — حذفُ صفّ دفعةٍ يحمل جلسات (§4.jv). */
  warning?: string | null;
  /** لطلب السحب من القاصات: دفترُه وقاصتُه — لحساب الرصيد الآن ونافذة «بالسالب» (§4.kb). */
  reserveRef?: { branchId: number; book: string; reserve: string } | null;
}

/** وصفُ طلباتٍ من نوعٍ واحد — مقروءاً للمدير في صفحته وللتنبيه. */
export async function describeRequests(kind: EscalationKind, ids: number[]): Promise<Map<number, EscalatedSummary>> {
  const out = new Map<number, EscalatedSummary>();
  const clean = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
  if (clean.length === 0) return out;
  const idList = sql.join(clean.map((n) => sql`${n}`), sql`, `);
  const table = sql.raw(ESCALATION_TABLES[kind]);
  const withPatient = kind === "fcr" || kind === "refund";
  const r = await db.execute(sql`
    SELECT r.*, b.name AS branch_name
           ${withPatient ? sql`, p.name AS patient_name, p.patient_code AS patient_code` : sql``}
      FROM ${table} r
      LEFT JOIN branches b ON b.id = r.branch_id
      ${withPatient ? sql`LEFT JOIN patients p ON p.id = r.patient_id` : sql``}
     WHERE r.id IN (${idList})`);
  for (const row of r.rows as any[]) {
    const base = {
      patientId: withPatient ? Number(row.patient_id) : null,
      patientName: withPatient ? (row.patient_name ?? null) : null,
      patientCode: withPatient ? (row.patient_code ?? null) : null,
      requestedByName: row.requested_by_name ?? null,
      branchName: row.branch_name ?? null,
    };
    if (kind === "fcr") {
      const t = String(row.target_type);
      const before = row.before_snapshot ?? {};
      const patch = row.requested_patch ?? {};
      const title = t === "case_cost" ? `تعديل تكلفة قسم ${caseCostCaseLabel((before as any).caseType)}`
        : t === "sale_price" ? "تصحيح سعر البيع"
        : t === "operation_reversal" ? "تصحيح / إلغاء عملية"
        : row.action === "delete" ? "حذف دفعة" : "تصحيح دفعة";
      const lines = t === "case_cost" ? caseCostChangeLines(before, patch)
        : isManagerApprovalTarget(t) ? managerApprovalLines(t as any, before, patch)
        : paymentCorrectionChangeLines(String(row.action), before, patch);
      const warning = t === "payment" && row.action === "delete" ? deleteSessionsWarning(before) : null;
      out.set(Number(row.id), { ...base, title, lines, reason: row.reason ?? null, warning });
    } else if (kind === "mcr") {
      const snap = row.before_snapshot ?? {};
      const patch = row.requested_patch ?? null;
      const what = row.target_type === "expense" ? "مصروف" : "سطر في دفتر القاصة";
      const lines: string[] = [];
      if (row.action === "delete") lines.push(`المطلوب: حذفُ ${what} (${money(snap.amount)} بتاريخ ${snap.date ?? "—"})`);
      else {
        if (patch?.amount !== undefined) lines.push(`المبلغ: ${money(snap.amount)} ← ${money(patch.amount)}`);
        else lines.push(`المبلغ: ${money(snap.amount)}`);
        if (patch?.note !== undefined) lines.push(`الوصف: «${snap.note ?? ""}» ← «${patch.note ?? ""}»`);
        if (patch?.category !== undefined) lines.push(`الباب: ${snap.category ?? "—"} ← ${patch.category ?? "—"}`);
        lines.push(`بتاريخ ${snap.date ?? "—"}`);
      }
      out.set(Number(row.id), { ...base, title: row.action === "delete" ? `حذف ${what}` : `تصحيح ${what}`, lines, reason: row.reason ?? null });
    } else if (kind === "reserve") {
      const box = RESERVE_LABELS[row.reserve as ReserveKey]?.box ?? "القاصة";
      out.set(Number(row.id), { ...base, title: `سحب من ${box}`, lines: [`المبلغ: ${money(row.amount)}`], reason: row.purpose ?? null,
        amount: Number(row.amount) || 0, reserveRef: { branchId: Number(row.branch_id), book: String(row.book), reserve: String(row.reserve) } });
    } else if (kind === "refund") {
      const lines = [`المبلغ: ${money(row.amount)}`];
      const sessions = Array.isArray(row.sessions_returned) ? row.sessions_returned : [];
      for (const x of sessions) lines.push(`جلساتٌ تُرجَع: ${x?.sessionCount ?? 0} ${x?.treatmentType ?? ""}`.trim());
      out.set(Number(row.id), {
        ...base, title: "استرجاع مبلغ لمريض", lines, caseId: Number(row.case_id) || null,
        refundReasonCode: typeof row.reason === "string" ? row.reason : null, amount: Number(row.amount) || 0,
        reason: [row.reason, row.detail].filter((x: unknown) => typeof x === "string" && x.trim()).join(" — ") || null,
      });
    } else {
      out.set(Number(row.id), { ...base, title: "تسليم مبلغ لمستشفى العين", lines: [`المبلغ: ${money(row.amount)}`], reason: row.note ?? null });
    }
  }
  return out;
}

function summaryText(kind: EscalationKind, id: number, s: EscalatedSummary | undefined): string[] {
  if (!s) return [`${ESCALATION_KIND_LABELS[kind]} (#${id})`];
  return [
    `${s.title} (#${id})${s.branchName ? ` — ${s.branchName}` : ""}`,
    s.patientName ? `المريض: ${s.patientName}${s.patientCode ? ` (${s.patientCode})` : ""}` : "",
    s.requestedByName ? `الطالب: ${s.requestedByName}` : "",
    ...s.lines,
    s.reason ? `السبب: ${s.reason}` : "",
    s.warning ? `⚠ ${s.warning}` : "",
  ].filter(Boolean);
}

// ══ المدراء ═════════════════════════════════════════════════════════════════════════════════════════════════

export interface ManagerRow {
  id: number; name: string | null; branches: number[];
  /** مديرٌ مشرفٌ عام للعلاج الطبيعي (§4.kk) — طلباتُه للمسؤول وحده فلا تتحوّل إلى مديرٍ آخر. */
  supervisor?: boolean;
}

export async function activeManagers(): Promise<ManagerRow[]> {
  const r = await db.execute(sql`
    SELECT id, display_name, role, extra_roles, branch_id, branch_ids, can_supervise_physio FROM system_users
     WHERE COALESCE(is_active, true) = true AND role <> 'admin'`);
  return (r.rows as any[])
    .filter((u) => hasRole({ role: u.role, extraRoles: u.extra_roles }, "branch_manager"))
    .map((u) => ({ id: Number(u.id), name: u.display_name ?? null, branches: accessibleBranchesOf({ branchId: u.branch_id, branchIds: u.branch_ids }),
      supervisor: isSupervisorManager(u) }));
}

/** مدراءُ الفرع الذين يقرّرون الطلب — بلا مَن قدّمه. */
export function managersFor(all: ManagerRow[], branchId: number, requestedBy: number | null): ManagerRow[] {
  if (requestedBy != null && all.some((m) => m.id === requestedBy && m.supervisor)) return [];
  return all.filter((m) => m.branches.includes(branchId) && (requestedBy == null || m.id !== requestedBy));
}

/**
 * **شرطُ الأهليّة في SQL**: لكلّ فرعٍ مشغَّلٍ له مدير — والمديرُ الوحيدُ لا يقرّر طلبَه هو (`managersFor`). `null` ⟵ لا فرعَ مؤهَّل.
 */
export function eligibleBranchSql(all: ManagerRow[], settings: EscalationSettings) {
  const byBranch = new Map<number, Set<number>>();
  for (const m of all) for (const b of m.branches) {
    if (!escalationBranchEnabled(settings, b)) continue;
    if (!byBranch.has(b)) byBranch.set(b, new Set());
    byBranch.get(b)!.add(m.id);
  }
  if (byBranch.size === 0) return null;
  const supervisors = all.filter((m) => m.supervisor).map((m) => m.id);
  const any = sql.join(Array.from(byBranch.entries()).map(([b, ids]) => {
    if (ids.size > 1) return sql`r.branch_id = ${b}`;
    const only = Array.from(ids)[0];
    return sql`(r.branch_id = ${b} AND r.requested_by IS DISTINCT FROM ${only})`;
  }), sql` OR `);
  if (supervisors.length === 0) return any;
  //  §4.kk — طلباتُ المشرف العام لا تدخل الاستعلام أصلاً، فلا تحجب غيرَها عند الحدّ.
  return sql`(${any}) AND (r.requested_by IS NULL OR r.requested_by NOT IN (${sql.join(supervisors.map((n) => sql`${n}`), sql`, `)}))`;
}

async function activeAdminIds(): Promise<number[]> {
  const r = await db.execute(sql`SELECT id FROM system_users WHERE COALESCE(is_active, true) = true AND role = 'admin'`);
  return (r.rows as any[]).map((u) => Number(u.id));
}

// ══ الدورة ══════════════════════════════════════════════════════════════════════════════════════════════════

export interface EscalationCycleResult { escalated: number; closed: number; reminded: number; digested: number }

export async function runApprovalEscalationOnce(now: Date = new Date()): Promise<EscalationCycleResult> {
  const out: EscalationCycleResult = { escalated: 0, closed: 0, reminded: 0, digested: 0 };
  const settings = await readEscalationSettings();
  const nowIso = now.toISOString();
  let managers: ManagerRow[] | null = null;

  for (const kind of ESCALATION_KINDS) {
    const table = sql.raw(ESCALATION_TABLES[kind]);

    // ── ٢. الإغلاق أوّلاً — فلا يُذكَّر بطلبٍ قُرِّر.
    const closed = await db.execute(sql`
      UPDATE approval_escalations e
         SET closed_at = COALESCE(r.decided_at, ${nowIso}::timestamptz),
             decision = CASE WHEN r.status = 'approved' THEN 'approved' ELSE 'rejected' END,
             decided_by = COALESCE(e.decided_by, r.decided_by),
             decided_by_name = COALESCE(e.decided_by_name, r.decided_by_name),
             delegated = e.delegated OR (r.decided_by IS NOT NULL
               AND EXISTS (SELECT 1 FROM system_users u WHERE u.id = r.decided_by AND u.role <> 'admin'))
        FROM ${table} r
       WHERE e.kind = ${kind} AND r.id = e.request_id AND e.closed_at IS NULL AND r.status <> 'pending'
      RETURNING e.id`);
    out.closed += (closed.rows as any[]).length;

    // ── ١. التحويل — **الأهليّةُ قبل الحدّ** (مراجعةُ Codex على #955): فرعٌ مطفأٌ أو بلا مديرٍ غيرِ الطالب لا يدخل الاستعلام،
    //  فلا تحجب مئتا طلبٍ قديمٍ غيرِ مؤهَّلٍ طلباً أحدثَ مؤهَّلاً عن التحويل إلى الأبد.
    managers ??= await activeManagers();
    const eligible = eligibleBranchSql(managers, settings);
    if (!eligible) continue;
    const due = await db.execute(sql`
      SELECT r.id, r.branch_id, r.requested_by, r.requested_at
        FROM ${table} r
       WHERE r.status = 'pending'
         AND r.requested_at <= ${nowIso}::timestamptz - make_interval(mins => ${settings.waitMinutes})
         ${settings.since ? sql`AND r.requested_at >= ${settings.since}::timestamptz` : sql``}
         AND NOT EXISTS (SELECT 1 FROM approval_escalations e WHERE e.kind = ${kind} AND e.request_id = r.id)
         AND (${eligible})
       ORDER BY r.requested_at
       LIMIT 200`);
    const rows = (due.rows as any[]).filter((x) => escalationBranchEnabled(settings, Number(x.branch_id)));
    if (rows.length === 0) continue;
    const described = await describeRequests(kind, rows.map((x) => Number(x.id)));
    for (const x of rows) {
      const id = Number(x.id), branchId = Number(x.branch_id);
      const requestedBy = x.requested_by == null ? null : Number(x.requested_by);
      const targets = managersFor(managers, branchId, requestedBy);
      if (targets.length === 0) continue; //  فرعٌ بلا مديرٍ غيرِ الطالب — يبقى للمسؤول، ويُعاد فحصُه في الدورة التالية.
      const ids = targets.map((m) => m.id);
      const ins = await db.execute(sql`
        INSERT INTO approval_escalations (kind, request_id, branch_id, requested_by, requested_at, escalated_at, manager_user_ids)
        VALUES (${kind}, ${id}, ${branchId}, ${requestedBy}, ${x.requested_at}, ${nowIso}::timestamptz,
                ARRAY[${sql.join(ids.map((n) => sql`${n}`), sql`, `)}]::int[])
        ON CONFLICT (kind, request_id) DO NOTHING
        RETURNING id`);
      if ((ins.rows as any[]).length === 0) continue;
      out.escalated++;
      await enqueueStaffEvent(null, {
        event: "approval_escalated", targetUserIds: ids, branchId,
        text: [
          `⏳ طلبٌ ماليّ لم يقرّره المسؤول خلال ${waitText(settings.waitMinutes)} — صار بإمكانك اعتمادُه أو رفضُه`,
          ...summaryText(kind, id, described.get(id)),
          "المسؤولُ يستطيع القرار أيضاً — أوّلُ قرارٍ يُغلق الطلب.",
        ].join("\n"),
        linkPath: "/approval-escalations",
      });
    }
  }

  // ── ٣. التذكير بعد ٦٠ دقيقة من التحويل.
  const remind = await db.execute(sql`
    UPDATE approval_escalations SET reminded_at = ${nowIso}::timestamptz
     WHERE closed_at IS NULL AND reminded_at IS NULL
       AND escalated_at <= ${nowIso}::timestamptz - make_interval(mins => ${ESCALATION_REMIND_AFTER_MINUTES})
    RETURNING id, kind, request_id, branch_id, requested_by`);
  const toRemind = (remind.rows as any[]).filter((x) => escalationBranchEnabled(settings, Number(x.branch_id)));
  if (toRemind.length > 0) {
    managers ??= await activeManagers();
    const admins = await activeAdminIds();
    for (const kind of ESCALATION_KINDS) {
      const mine = toRemind.filter((x) => x.kind === kind);
      if (mine.length === 0) continue;
      const described = await describeRequests(kind, mine.map((x) => Number(x.request_id)));
      for (const x of mine) {
        const id = Number(x.request_id);
        const body = summaryText(kind, id, described.get(id));
        const head = `⏰ تذكير: طلبٌ ماليّ محوَّل منذ ساعة وما زال بلا قرار — لا يُعتمد تلقائياً`;
        const mgrs = managersFor(managers, Number(x.branch_id), x.requested_by == null ? null : Number(x.requested_by)).map((m) => m.id);
        if (mgrs.length > 0) {
          await enqueueStaffEvent(null, { event: "approval_escalation_reminder", targetUserIds: mgrs, branchId: Number(x.branch_id),
            text: [head, ...body].join("\n"), linkPath: "/approval-escalations" });
        }
        if (admins.length > 0) {
          await enqueueStaffEvent(null, { event: "approval_escalation_reminder", targetUserIds: admins, branchId: Number(x.branch_id),
            text: [head, ...body, mgrs.length ? "وصل التذكيرُ مديرَ الفرع أيضاً." : ""].filter(Boolean).join("\n"), linkPath: "/payment-corrections#escalations" });
        }
        out.reminded++;
      }
    }
  }

  // ── ٤. ملخّصُ المالك اليوميّ — بعد الثامنة صباحاً بتوقيت بغداد (+٣ ثابتة)، لما قُرِّر قبل اليوم.
  const baghdadHour = (now.getUTCHours() + 3) % 24;
  if (baghdadHour >= 8) {
    const shifted = now.getTime() + 3 * 3600_000;
    const dayStartUtc = new Date(Math.floor(shifted / 86_400_000) * 86_400_000 - 3 * 3600_000);
    const digest = await db.execute(sql`
      UPDATE approval_escalations e SET summarized_at = ${nowIso}::timestamptz
        FROM branches b
       WHERE b.id = e.branch_id AND e.delegated AND e.summarized_at IS NULL
         AND e.closed_at IS NOT NULL AND e.closed_at < ${dayStartUtc.toISOString()}::timestamptz
      RETURNING e.id, e.kind, e.request_id, e.decision, e.decided_by_name, e.closed_at, b.name AS branch_name`);
    const rows = digest.rows as any[];
    if (rows.length > 0) {
      const admins = await activeAdminIds();
      const lines: string[] = [];
      for (const kind of ESCALATION_KINDS) {
        const mine = rows.filter((x) => x.kind === kind);
        if (mine.length === 0) continue;
        const described = await describeRequests(kind, mine.map((x) => Number(x.request_id)));
        for (const x of mine) {
          const s = described.get(Number(x.request_id));
          const verb = x.decision === "approved" ? "اعتمده" : "رفضه";
          lines.push(`• ${x.branch_name ?? ""} — ${s?.title ?? ESCALATION_KIND_LABELS[kind as EscalationKind]} (#${x.request_id})`
            + `${s?.patientName ? ` — ${s.patientName}` : ""}${s?.lines[0] ? ` — ${s.lines[0]}` : ""} — ${verb} ${x.decided_by_name ?? "مدير الفرع"}`);
        }
      }
      if (admins.length > 0) {
        await enqueueStaffEvent(null, {
          event: "approval_delegated_digest", targetUserIds: admins,
          text: [`📋 ما قرّره مدراءُ الفروع بالتفويض (${rows.length})`, ...lines].join("\n"),
          linkPath: "/payment-corrections#escalations",
        });
      }
      out.digested = rows.length;
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
export function startApprovalEscalation(): void {
  if (timer) return;
  const tick = () => { runApprovalEscalationOnce().catch((e) => console.error("[approval-escalation] cycle failed:", e)); };
  timer = setInterval(tick, 60_000);
  setTimeout(tick, 20_000);
}
