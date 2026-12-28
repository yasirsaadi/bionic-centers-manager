// نقاطُ «إتاحة الملفّ لفروع إضافية» — بديلُ `POST /api/patients/:id/transfer`.
//
// **والصلاحيةُ للمسؤول العام وحده**: الإتاحةُ تفتح ملفَّ مريضٍ كاملاً — مالَه
// وسجلَّه السريريّ — لفرعٍ آخر. ومديرُ فرعٍ كان يستطيع «النقل» قبل اليوم،
// لكنّ النقلَ كان يُخرج الملفَّ من فرعه، والإتاحةُ تُدخل فرعاً غيرَه إلى ملفٍّ
// ليس له. فالقرارُ للمسؤول العام — وهو ما طلبه المالك حرفاً: «فروع إضافية
// يحددها المسؤول».
//
// **والقراءةُ لمن يصل الملفَّ أصلاً** — ليرى الموظّفُ أن ملفَّه متاحٌ لفرعٍ آخر.

import { withLateCounts } from "../manufacturing/late_cap";
import type { Express } from "express";
import { closedBranchIds, BRANCH_CLOSED_MESSAGE } from "../branches/closure";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { scopeReachesPatient, sharedBranchIdsOf } from "./branch_access";
import {
  grantBranchAccess, revokeBranchAccess, listOpenOperations,
  BranchAccessError,
} from "./branch_access_store";
import { listPatientBranchAccess } from "./branch_access";
import { supervisorRequestsForPatient } from "../supervisor_approvals/scope";
import type { OperationDecisionInput } from "@shared/branch_access_operations";

type Req = any;

function session(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: s?.userId as number | undefined,
    userName: (s?.displayName ?? null) as string | null,
    isAdmin: Boolean(s?.isAdmin),
    branchId: s?.branchId as number | undefined,
    accessible: Array.isArray(s?.accessibleBranches) ? (s.accessibleBranches as number[]) : [],
  };
}

function scopeOf(req: Req): number[] | null {
  const s = session(req);
  if (s.isAdmin) return null;
  if (s.accessible.length > 0) return s.accessible;
  return s.branchId ? [s.branchId] : [];
}

const parseId = (raw: unknown): number | null => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function registerPatientBranchAccessRoutes(app: Express, isAuthenticated: any) {
  /** حالةُ الإتاحة + العملياتُ المفتوحة — لبناء النافذة بلا تخمين. */
  app.get("/api/patients/:id/branch-access", isAuthenticated, async (req: Req, res) => {
    const patientId = parseId(req.params.id);
    if (patientId === null) return res.status(400).json({ message: "معرّف غير صالح" });
    const patient = await storage.getPatient(patientId);
    if (!patient) return res.status(404).json({ message: "المريض غير موجود" });
    if (!(await scopeReachesPatient(scopeOf(req), patient))) {
      return res.status(403).json({ message: "غير مصرح لك بهذا الفرع" });
    }
    const [access, openOperations, branches] = await Promise.all([
      listPatientBranchAccess(patientId),
      listOpenOperations(patientId),
      storage.getBranches(),
    ]);
    res.json({
      patientId,
      homeBranchId: patient.branchId,
      homeBranchName: branches.find((b: any) => b.id === patient.branchId)?.name ?? null,
      access,
      openOperations,
      //  **الفروعُ المؤهَّلة** — كلُّ فرعٍ ليس فرعَ التسجيل ولا مُتاحاً سلفاً.
      eligibleBranches: branches
        .filter((b: any) => b.id !== patient.branchId
          && !access.some((a) => a.branchId === b.id)
          && !b.temporarilyClosed)
        .map((b: any) => ({ id: b.id, name: b.name })),
      //  ولا يُعرَض زرُّ المنح لمن لا يملكه — والخادمُ هو الحارس.
      //  §4.kk — والمشرفُ العام للعلاج الطبيعي يطلبها على مريض قسمه، والتنفيذُ باعتماد المسؤول.
      canManage: session(req).isAdmin || await supervisorRequestsForPatient((req.session as any)?.branchSession, patientId),
    });
  });

  /** **منحُ الإتاحة** — للمسؤول العام وحده. */
  app.post("/api/patients/:id/branch-access", isAuthenticated, async (req: Req, res) => {
    const s = session(req);
    if (!s.isAdmin) {
      return res.status(403).json({
        message: "إتاحة الملف لفرع إضافي صلاحية المسؤول العام وحده",
      });
    }
    const patientId = parseId(req.params.id);
    const branchId = parseId(req.body?.branchId);
    if (patientId === null) return res.status(400).json({ message: "معرّف غير صالح" });
    if (branchId === null) return res.status(400).json({ message: "اختر الفرع المضاف" });
    //  **ولا إتاحةَ لفرعٍ مغلقٍ مؤقتاً** (ترحيل ٠٩٤، §4.bw).
    if ((await closedBranchIds()).has(branchId)) return res.status(400).json({ message: `${BRANCH_CLOSED_MESSAGE} — اختر فرعاً آخر` });

    //  **بوليانٌ صريح أو غياب** — نصٌّ أو `null` لا يُقرأ «لا» بصمت.
    const moveRaw = req.body?.moveOpenOperations;
    if (moveRaw !== undefined && typeof moveRaw !== "boolean") {
      return res.status(400).json({ message: "قيمة «نقل مسؤولية العملية» غير صالحة" });
    }
    const keepRaw = req.body?.keepExpert;
    if (keepRaw !== undefined && typeof keepRaw !== "boolean") {
      return res.status(400).json({ message: "قيمة «إبقاء الخبير الحالي» غير صالحة" });
    }
    const rawExpert = req.body?.newExpertUserId;
    let newExpertUserId: number | null = null;
    if (rawExpert !== undefined && rawExpert !== null && rawExpert !== "") {
      newExpertUserId = parseId(rawExpert);
      if (newExpertUserId === null) return res.status(400).json({ message: "خبير غير صالح" });
    }

    //  **قرارُ كلّ عمليةٍ على حدة** — شكلُه يُفحَص هنا، ومعناه يُحسَم في
    //  المخزن تحت القفل بالعملياتِ المقروءةِ لحظتَها (`resolveOperationDecisions`).
    //  فلا شاشةٌ تقرّر أيُّ عمليةٍ موجودة، ولا قيمةٌ مشوَّهة تُقرأ «تبقى» بصمت.
    const rawDecisions = req.body?.operationDecisions;
    let operationDecisions: OperationDecisionInput[] | undefined;
    if (rawDecisions !== undefined) {
      if (!Array.isArray(rawDecisions)) {
        return res.status(400).json({ message: "قرارات العمليات غير صالحة" });
      }
      const parsed: OperationDecisionInput[] = [];
      for (const d of rawDecisions) {
        const key = typeof d?.key === "string" ? d.key.trim() : "";
        if (!key) return res.status(400).json({ message: "قرار بلا معرّف عملية" });
        if (typeof d?.move !== "boolean") {
          return res.status(400).json({ message: "أجب لكل عملية: تبقى في فرعها أم تنتقل" });
        }
        //  `undefined` تعني «لم يُرسَل»، والمخزنُ يردّها حين تلزم — ولا
        //  تُقلَب هنا إلى «إبقاء» فيمرّ قرارٌ لم يتّخذه أحد.
        const e = d?.expert;
        let expert: "keep" | number | undefined;
        if (e === "keep") expert = "keep";
        else if (e !== undefined && e !== null && e !== "") {
          const id = parseId(e);
          if (id === null) return res.status(400).json({ message: "خبير غير صالح" });
          expert = id;
        }
        parsed.push({ key, move: d.move, expert });
      }
      operationDecisions = parsed;
    }

    try {
      //  **والتدقيقُ داخل معاملة المخزن** — لا سطرَ يبقى بعد تراجعها،
      //  ولا نجاحٌ يمضي بلا سطر.
      const out = await grantBranchAccess({
        patientId, branchId,
        actorUserId: s.userId ?? null, actorName: s.userName,
        note: typeof req.body?.note === "string" ? req.body.note.trim() || null : null,
        operationDecisions,
        moveOpenOperations: moveRaw as boolean | undefined,
        keepExpert: keepRaw as boolean | undefined,
        newExpertUserId,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      });
      res.status(out.created ? 201 : 200).json(out);
    } catch (e: any) {
      if (e instanceof BranchAccessError || e?.name === "BranchAccessError") {
        return res.status(e.status ?? 400).json({ message: e.message });
      }
      console.error("[branch-access] grant failed:", e);
      res.status(500).json({ message: "تعذّر إتاحة الملف — لم يتغيّر شيء" });
    }
  });

  /** **سحبُ الإتاحة** — الرؤيةُ وحدها، ولا صفَّ تاريخيّ يُمَسّ. */
  app.delete("/api/patients/:id/branch-access/:branchId", isAuthenticated, async (req: Req, res) => {
    const s = session(req);
    if (!s.isAdmin) {
      return res.status(403).json({
        message: "سحب الإتاحة صلاحية المسؤول العام وحده",
      });
    }
    const patientId = parseId(req.params.id);
    const branchId = parseId(req.params.branchId);
    if (patientId === null || branchId === null) {
      return res.status(400).json({ message: "معرّف غير صالح" });
    }
    try {
      const out = await revokeBranchAccess({
        patientId, branchId,
        actorUserId: s.userId ?? null, actorName: s.userName,
        ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      });
      if (!out.removed) return res.status(404).json({ message: "لا توجد إتاحة لهذا الفرع" });
      res.json(out);
    } catch (e: any) {
      if (e instanceof BranchAccessError || e?.name === "BranchAccessError") {
        return res.status(e.status ?? 400).json({ message: e.message });
      }
      console.error("[branch-access] revoke failed:", e);
      res.status(500).json({ message: "تعذّر سحب الإتاحة" });
    }
  });

  /** خبراءُ الفرع المضاف — لاختيار خبيرٍ منه عند نقل المسؤولية. */
  app.get("/api/patients/:id/branch-access/:branchId/experts", isAuthenticated,
    async (req: Req, res) => {
      if (!session(req).isAdmin && !(await supervisorRequestsForPatient((req.session as any)?.branchSession, Number(req.params.id)))) return res.status(403).json({ message: "غير مصرح" });
      const branchId = parseId(req.params.branchId);
      if (branchId === null) return res.status(400).json({ message: "معرّف غير صالح" });
      const r = await db.execute(sql`
        SELECT id, display_name FROM system_users
         WHERE is_active = true
           AND (role = 'prosthetics_expert' OR extra_roles @> '["prosthetics_expert"]'::jsonb OR can_work_as_expert = true)
           AND (branch_id = ${branchId}
                OR branch_ids @> ${JSON.stringify([branchId])}::jsonb)
         ORDER BY display_name
      `);
      //  §4.jt — عدّادُ المتأخّرين بجانب كلّ اسم (المسؤولُ لا يُحجَز، والعدّادُ للعلم).
      res.json(await withLateCounts((r.rows ?? []).map((x: any) => ({
        id: Number(x.id), displayName: x.display_name,
      }))));
    });
}

export { sharedBranchIdsOf };
