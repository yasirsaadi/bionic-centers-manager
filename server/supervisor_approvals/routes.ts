// **بوّابةُ أوامر المشرف العام للعلاج الطبيعي** (§4.kk) — الطلبُ والاعتمادُ والرفض.
//
// (١) وسيطٌ قبل النقاط كلِّها: أمرٌ في القائمة (`GATE_RULES`) من مديرِ فرعٍ مشرفٍ عام في فرع علاجٍ طبيعيّ لا يصل نقطتَه — يُحفظ كما أُرسل
//     طلباً ويصل المسؤولَ، والردُّ ٤٠٩ `sent_for_approval` (لا نجاحَ كاذب في الشاشات). وكلُّ مَن سواه وما سواه يمرّ بلا أيّ تغيير.
// (٢) الاعتمادُ يعيد الأمرَ نفسَه إلى **نقطته الحقيقية** بقيودها كلِّها: يُبدَّل مسارُ طلب الاعتماد وجسمُه وجلستُه ثمّ يمرّ إلى بقيّة النقاط —
//     فلا نسخةَ ثانية من أيّ كاتب. والجلسةُ الأصلية تُعاد قبل الردّ، والحجزُ (`pending ⟵ executing`) يمنع تنفيذَ طلبٍ مرّتين.
import type { Express, NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { logAudit } from "../accounting/ledger";
import { notifyChange } from "../live/updates";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { closedBranchIds } from "../branches/closure";
import { applyFreshUser } from "../auth/session_refresh";
import { physioBranchOnly, supervisorScopeBranch } from "./scope";
import { gateRuleFor, hasOddRowId, stampOf, GATE_RULES, type GateContext, type GateRule } from "./rules";
import {
  ALREADY_PENDING_MESSAGE, APPROVAL_REASON_HEADER, APPROVAL_REASON_MESSAGE, APPROVAL_REASON_MIN, APPROVAL_REASON_REQUIRED_CODE, SENT_FOR_APPROVAL_CODE,
  SENT_FOR_APPROVAL_MESSAGE, SUPERVISOR_DRIFT_MESSAGE, isSupervisorManager, type SupervisorRequestRow,
} from "@shared/supervisor_approval";

type Req = Request & { session: any };
/** طلبٌ بقي «قيد التنفيذ» أطول من هذا انقطع خادمُه — لا يُعاد تنفيذُه (قد يكون نُفّذ)، ويُرفض بيد المسؤول بعد التحقّق. */
const STUCK_AFTER_MINUTES = 2;
const NOTE_MAX = 500;
/** ما يُعاد جلبُه عند طلبٍ جديد: قائمتا الطلبات — والردُّ ٤٠٩ فلا إشارةَ تلقائية له. */
export const REQUEST_CREATED_TOPICS: readonly string[] = ["admin"];
const sessionOf = (req: Req): any => req.session?.branchSession ?? null;
const adminOnly = (req: Req, res: Response): any | null => {
  const s = sessionOf(req);
  if (s?.isAdmin) return s;
  res.status(403).json({ error: "اعتماد هذه الطلبات للمسؤول وحده" });
  return null;
};

const ROW_SQL = sql`
  SELECT r.*, p.name AS patient_name, p.patient_code, b.name AS branch_name
    FROM supervisor_action_requests r
    LEFT JOIN patients p ON p.id = r.patient_id
    LEFT JOIN branches b ON b.id = r.branch_id`;
const iso = (v: any): string | null => (v == null ? null : new Date(v).toISOString());
function toRow(r: any): SupervisorRequestRow {
  return {
    id: Number(r.id), action: r.action, title: r.title, lines: Array.isArray(r.lines) ? r.lines : [], reason: r.reason ?? null,
    patientId: r.patient_id == null ? null : Number(r.patient_id), patientName: r.patient_name ?? null, patientCode: r.patient_code ?? null,
    branchId: Number(r.branch_id), branchName: r.branch_name ?? null, status: r.status,
    requestedByName: r.requested_by_name ?? null, requestedAt: iso(r.requested_at)!,
    decidedByName: r.decided_by_name ?? null, decidedAt: iso(r.decided_at), decisionNote: r.decision_note ?? null, lastError: r.last_error ?? null,
  };
}
async function rowById(id: number): Promise<any | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  return ((await db.execute(sql`${ROW_SQL} WHERE r.id = ${id}`)).rows as any[])[0] ?? null;
}

/** تنبيهٌ لا يُسقط الأمرَ إن فشل — النوعان القائمان لطلبات التصحيح، فيصلان بلا تفعيلٍ جديد. */
async function notify(row: any, kind: "pending" | "approved" | "rejected", note?: string | null): Promise<void> {
  try {
    const who = [
      row.patient_name ? `المريض: ${row.patient_name}${row.patient_code ? ` (${row.patient_code})` : ""}` : "",
      row.branch_name ? `الفرع: ${row.branch_name}` : "",
    ];
    if (kind === "pending") {
      await enqueueStaffEvent(null, {
        event: "payment_correction_pending", excludeUserId: row.requested_by ?? null,
        text: [`🗂️ طلب ينتظر اعتمادك (#${row.id}): ${row.title}`, ...who, row.requested_by_name ? `الطالب: ${row.requested_by_name}` : "",
          ...(row.lines ?? []), row.reason ? `السبب: ${row.reason}` : ""].filter(Boolean).join("\n"),
        linkPath: "/payment-corrections#supervisor-requests",
      });
    } else if (row.requested_by != null) {
      await enqueueStaffEvent(null, {
        event: "payment_correction_decided", targetUserIds: [Number(row.requested_by)], branchId: Number(row.branch_id),
        text: [`${kind === "approved" ? "✅ اعتمد المسؤول طلبك ونُفّذ" : "❌ رفض المسؤول طلبك — لم يتغيّر شيء"} (#${row.id}): ${row.title}`, ...who,
          note ? `ملاحظة المسؤول: ${note}` : ""].filter(Boolean).join("\n"),
        linkPath: "/payment-corrections/mine#supervisor-requests",
      });
    }
  } catch (err) { console.error(`[supervisor-approvals] notify failed (#${row?.id}):`, err); }
}
function audit(req: Req, row: any, action: string, s: any, notes: string) {
  return logAudit({
    entityType: "supervisor_request", entityId: Number(row.id), action, userId: s?.userId ?? null, userName: s?.displayName ?? null,
    branchId: Number(row.branch_id), ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
    newValues: { action: row.action, title: row.title, patientId: row.patient_id ?? null, lines: row.lines ?? [], reason: row.reason ?? null }, notes,
  }).catch((e) => console.error("[supervisor-approvals] audit failed:", e));
}

// ══ (١) البوّابة ════════════════════════════════════════════════════════════════════════════════════════════

function headerReason(req: Req): string {
  const raw = req.get(APPROVAL_REASON_HEADER);
  if (!raw) return "";
  try { return decodeURIComponent(raw).trim(); } catch { return ""; }
}

/** المسارُ كما تطابقه النقاط: بلا فرقِ حالةِ الأحرف ولا شرطةٍ أخيرة ولا ترميز — فلا يفوت البوّابةَ ما يصل النقطة. */
function canonicalPath(raw: string): string {
  let p = raw;
  try { p = decodeURIComponent(raw); } catch { /* كما هو */ }
  return p.toLowerCase().replace(/\/+$/, "");
}

async function supervisorGate(req: Req, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD") return next();
  const s = sessionOf(req);
  const path = canonicalPath(req.path);
  const hit = gateRuleFor(req.method, path);
  if (!isSupervisorManager(s)) return next();
  if (hasOddRowId(req.method, req.path)) return res.status(400).json({ message: "رقمٌ غير صالح", error: "رقمٌ غير صالح" });
  if (!hit) return next();
  try {
    const { rule, m } = hit;
    const branchId = rule.branchOf ? await physioBranchOnly(await rule.branchOf({ m })) : await supervisorScopeBranch(s);
    if (!branchId) return next();
    const body = req.body && typeof req.body === "object" ? { ...req.body } : {};
    const ctx: GateContext = { m, body, branchId };
    const scope = await rule.scope(ctx);
    if (!scope) return next();

    const both = (message: string) => ({ message, error: message });
    let reason = (scope.reason ?? "").trim();
    if (rule.needsReason && !reason) {
      reason = headerReason(req);
      if (reason.length < APPROVAL_REASON_MIN) {
        return res.status(409).json({ ...both(APPROVAL_REASON_MESSAGE), code: APPROVAL_REASON_REQUIRED_CODE, title: rule.title });
      }
      //  والنقطةُ نفسُها تشترط السببَ في جسمها (الإلغاءُ والإغلاق) — فيُكمَل بما كُتب.
      body.reason = reason;
    }
    const stamp = await stampOf(rule, ctx);
    const ins = await db.execute(sql`
      INSERT INTO supervisor_action_requests
        (action, target_key, method, path, body, patient_id, branch_id, title, lines, reason, stamp, requested_by, requested_by_name)
      VALUES (${rule.key}, ${scope.target}, ${req.method}, ${path}, ${JSON.stringify(body)}::jsonb, ${scope.patientId}, ${branchId},
              ${rule.title}, ${JSON.stringify(scope.lines)}::jsonb, ${reason.slice(0, 1000) || null}, ${stamp}, ${s.userId ?? null}, ${s.displayName ?? null})
      ON CONFLICT (action, target_key) WHERE status IN ('pending', 'executing') DO NOTHING
      RETURNING id`);
    const id = Number((ins.rows as any[])[0]?.id ?? 0);
    if (!id) return res.status(409).json({ ...both(ALREADY_PENDING_MESSAGE), code: SENT_FOR_APPROVAL_CODE, title: rule.title, already: true });
    const row = await rowById(id);
    await audit(req, row, "request", s, `طلبُ ${rule.title} — ينتظر اعتماد المسؤول`);
    await notify(row, "pending");
    notifyChange(null, { topics: REQUEST_CREATED_TOPICS });
    return res.status(409).json({ ...both(SENT_FOR_APPROVAL_MESSAGE), code: SENT_FOR_APPROVAL_CODE, title: rule.title, requestId: id });
  } catch (err) {
    //  **لا تمريرَ عند العطل** — أمرٌ يجب أن يُعتمد لا يُنفَّذ مباشرةً لأنّ الطلبَ تعذّر حفظُه.
    console.error("[supervisor-approvals] gate failed:", err);
    const message = "تعذّر إرسال الطلب — لم يُنفَّذ شيء. أعد المحاولة.";
    return res.status(500).json({ message, error: message });
  }
}

// ══ (٢) الاعتماد ═════════════════════════════════════════════════════════════════════════════════════════════

const ruleOf = (key: string): GateRule | null => GATE_RULES.find((r) => r.key === key) ?? null;

/** جلسةُ التنفيذ: سلطةُ المسؤول في فرع الطلب، أو الطالبُ بصلاحياته الحاليّة في ذلك الفرع. */
async function replaySession(rule: GateRule, row: any, admin: any, permissionsOf: (u: any) => any): Promise<any | string> {
  const branchId = Number(row.branch_id);
  if (rule.replay === "admin") {
    return { ...admin, branchId, branchName: row.branch_name, displayName: `${admin.displayName ?? "المسؤول"} (بطلب ${row.requested_by_name ?? "المشرف العام"})` };
  }
  const user = row.requested_by == null ? undefined : await storage.getSystemUser(Number(row.requested_by));
  if (!user || user.isActive === false) return "حساب صاحب الطلب لم يعد نشطاً — ارفض الطلب.";
  const bs: any = { userId: user.id, username: user.username, displayName: user.displayName, role: user.role, isAdmin: false, branchId, branchName: row.branch_name };
  const { revoked } = applyFreshUser(bs, user, permissionsOf(user), await closedBranchIds());
  if (revoked || Number(bs.branchId) !== branchId) return "صاحب الطلب لم يعد يعمل في هذا الفرع — ارفض الطلب.";
  bs.branchName = row.branch_name;
  //  اعتمادُ المسؤول يغني عن مفاتيح «إضافة مرضى» و«إضافة مدفوعات» و«اعتماد الخصم» لهذا الأمر وحده.
  bs.permissions = { ...bs.permissions, canAddPatients: true, canAddPayments: true, canApproveDiscount: true };
  return bs;
}

const errorTextOf = (raw: string, status: number): string => {
  try {
    const j = JSON.parse(raw);
    const t = j?.error ?? j?.message;
    if (typeof t === "string" && t.trim()) return t.trim().slice(0, 1000);
  } catch { /* ليس نصّ خطأ */ }
  return `تعذّر التنفيذ (${status})`;
};

export function registerSupervisorApprovals(app: Express, isAuthenticated: any, permissionsOf: (u: any) => any) {
  app.get("/api/supervisor-requests", isAuthenticated, async (req: any, res) => {
    if (!adminOnly(req, res)) return;
    const st = String(req.query.status ?? "pending");
    if (!["pending", "approved", "rejected"].includes(st)) return res.status(400).json({ error: "حالةٌ غير معروفة" });
    const r = await db.execute(st === "pending"
      ? sql`${ROW_SQL} WHERE r.status IN ('pending', 'executing') ORDER BY r.requested_at DESC, r.id DESC LIMIT 200`
      : sql`${ROW_SQL} WHERE r.status = ${st} ORDER BY r.decided_at DESC NULLS LAST, r.id DESC LIMIT 200`);
    res.json((r.rows as any[]).map(toRow));
  });

  app.get("/api/supervisor-requests/mine", isAuthenticated, async (req: any, res) => {
    const s = sessionOf(req);
    const st = String(req.query.status ?? "pending");
    if (!s?.userId) return res.json([]);
    const r = await db.execute(st === "pending"
      ? sql`${ROW_SQL} WHERE r.requested_by = ${Number(s.userId)} AND r.status IN ('pending', 'executing') ORDER BY r.requested_at DESC LIMIT 200`
      : sql`${ROW_SQL} WHERE r.requested_by = ${Number(s.userId)} AND r.status = ${st === "approved" ? "approved" : "rejected"} ORDER BY r.decided_at DESC NULLS LAST LIMIT 200`);
    res.json((r.rows as any[]).map(toRow));
  });

  app.post("/api/supervisor-requests/:id/reject", isAuthenticated, async (req: any, res) => {
    const s = adminOnly(req, res);
    if (!s) return;
    const row = await rowById(Number(req.params.id));
    if (!row) return res.status(404).json({ error: "الطلب غير موجود" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, NOTE_MAX) : null;
    const r = await db.execute(sql`
      UPDATE supervisor_action_requests
         SET status = 'rejected', decided_by = ${s.userId ?? null}, decided_by_name = ${s.displayName ?? null}, decided_at = now(), decision_note = ${note}
       WHERE id = ${row.id} AND (status = 'pending' OR (status = 'executing' AND executing_at < now() - make_interval(mins => ${STUCK_AFTER_MINUTES})))
      RETURNING id`);
    if (!(r.rows as any[]).length) return res.status(409).json({ error: "قُرِّر هذا الطلب أو يُنفَّذ الآن — حدّث الصفحة" });
    await audit(req, row, "reject", s, `رفضُ طلب ${row.requested_by_name ?? ""}: ${row.title}${note ? ` — ${note}` : ""}`);
    await notify(row, "rejected", note);
    res.json({ ok: true });
  });

  //  **الاعتماد** — يحجز الطلبَ ويفحص بصمتَه ثمّ يمرّ به إلى نقطته الحقيقية (`next()` بمسارها)، ويقرأ نتيجتَها قبل أن يردّ.
  app.post("/api/supervisor-requests/:id/approve", isAuthenticated, async (req: any, res: any, next: NextFunction) => {
    const s = adminOnly(req, res);
    if (!s) return;
    const id = Number(req.params.id);
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, NOTE_MAX) : null;
    let claimed = false;
    const release = async (error: string) => {
      await db.execute(sql`UPDATE supervisor_action_requests SET status = 'pending', executing_at = NULL, last_error = ${error} WHERE id = ${id} AND status = 'executing'`);
    };
    try {
      const claim = Number.isInteger(id) && id > 0 ? await db.execute(sql`
        UPDATE supervisor_action_requests SET status = 'executing', executing_at = now(), last_error = NULL
         WHERE id = ${id} AND status = 'pending' RETURNING id`) : { rows: [] };
      if (!(claim.rows as any[]).length) return res.status(409).json({ error: "قُرِّر هذا الطلب أو يُنفَّذ الآن — حدّث الصفحة" });
      claimed = true;
      const row = await rowById(id);
      const hit = gateRuleFor(row.method, row.path);
      const rule = ruleOf(row.action);
      const stop = async (status: number, error: string, code?: string) => { await release(error); claimed = false; return res.status(status).json({ error, code }); };
      if (!hit || !rule || hit.rule.key !== rule.key) return await stop(409, "هذا النوع من الطلبات لم يعد مدعوماً — ارفض الطلب.");
      const body = row.body ?? {};
      const now = await stampOf(rule, { m: hit.m, body, branchId: Number(row.branch_id) });
      if (now !== (row.stamp ?? null)) return await stop(409, SUPERVISOR_DRIFT_MESSAGE, "request_drift");
      const virtual = await replaySession(rule, row, s, permissionsOf);
      if (typeof virtual === "string") return await stop(409, virtual);

      // ── التنفيذُ بنقطته الحقيقية ──────────────────────────────────────────────────────────────────────────
      const realSession = req.session;
      const sentEnd = res.end;
      const headersBefore = new Set<string>(res.getHeaderNames());
      let finished = false;
      res.end = function (chunk?: any, encoding?: any) {
        if (finished) return res;
        finished = true;
        const status = Number(res.statusCode) || 500;
        const raw = chunk == null ? "" : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        const ok = status >= 200 && status < 300;
        void (async () => {
          let out: any;
          let code = 200;
          try {
            if (ok) {
              await db.execute(sql`
                UPDATE supervisor_action_requests
                   SET status = 'approved', decided_by = ${s.userId ?? null}, decided_by_name = ${s.displayName ?? null}, decided_at = now(),
                       decision_note = ${note}, last_error = NULL
                 WHERE id = ${id} AND status = 'executing'`);
              await audit(req, row, "approve", s, `اعتمادُ طلب ${row.requested_by_name ?? ""} وتنفيذُه: ${row.title}${note ? ` — ${note}` : ""}`);
              await notify(row, "approved", note);
              out = { ok: true };
            } else {
              const error = errorTextOf(raw, status);
              await release(error);
              code = status >= 400 ? status : 409;
              out = { error: `لم يُنفَّذ الطلب: ${error}`, code: "execution_failed" };
            }
          } catch (err) {
            console.error(`[supervisor-approvals] finalize failed (#${id}, status ${status}):`, err);
            code = 500;
            out = { error: ok ? "نُفّذ الأمر لكن تعذّر تسجيل الاعتماد — تحقّق من الملفّ قبل أيّ إعادة" : "تعذّر تسجيل نتيجة الطلب — حدّث الصفحة" };
          }
          //  الجلسةُ الأصلية قبل نهاية الردّ (وسيطُ الجلسات يحفظ ما يجده هنا)، وترويساتُ «ما بعد الحفظ» تخصّ شاشةَ الطالب لا المعتمِد.
          req.session = realSession;
          res.end = sentEnd;
          for (const h of res.getHeaderNames()) if (/^x-/i.test(h) && !headersBefore.has(h)) res.removeHeader(h);
          res.removeHeader("ETag"); res.removeHeader("Content-Disposition");
          const buf = Buffer.from(JSON.stringify(out), "utf8");
          res.statusCode = code;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Content-Length", buf.length);
          res.end(buf);
        })();
        return res;
      };
      const noSave = (cb?: any) => { if (typeof cb === "function") cb(null); return virtualSession; };
      const virtualSession: any = { branchSession: virtual, cookie: realSession.cookie, id: realSession.id, save: noSave, touch: noSave, reload: noSave, regenerate: noSave, destroy: noSave };
      req.session = virtualSession;
      req.method = row.method;
      req.url = row.path;
      req.query = {};
      req.body = body;
      req.supervisorReplay = true;
      next();
    } catch (err) {
      console.error(`[supervisor-approvals] approve failed (#${id}):`, err);
      if (claimed) await release("تعذّر الاعتماد").catch(() => {});
      if (!res.headersSent) res.status(500).json({ error: "تعذّر الاعتماد — لم يُنفَّذ شيء. أعد المحاولة." });
    }
  });

  //  البوّابةُ **بعد** نقاطها هي: طلبُ الاعتماد المعاد يمرّ بها بجلسة المسؤول أو الطالب — والعلامةُ تُمرّره (الطالبُ مشرفٌ عام أيضاً).
  app.use((req: any, res: any, next: NextFunction) => (req.supervisorReplay === true ? next() : supervisorGate(req, res, next)));
}

/** شارةُ «طلبات التصحيح» — نصيبُ طلبات المشرف العام، للمسؤول وحده. */
export async function supervisorRequestsBadge(req: any): Promise<number | null> {
  if (!sessionOf(req)?.isAdmin) return null;
  const r = await db.execute(sql`SELECT COUNT(*)::int AS n FROM supervisor_action_requests WHERE status IN ('pending', 'executing')`);
  return Number((r.rows as any[])[0]?.n ?? 0);
}
