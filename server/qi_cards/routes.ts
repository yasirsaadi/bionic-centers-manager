// **بطاقاتُ الكي كارت** — النقاط (§4.je). القراءةُ لكلّ موظّفٍ داخل (نافذةُ الدفع تختار منها)، والكتابةُ للمسؤول وحده بسطر تدقيق.
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { getSession } from "../sessions_module/permissions";
import { cleanQiCardLabel } from "@shared/qi_card";
import { createQiCard, listQiCards, updateQiCard, QiCardError } from "./store";

const ADMIN_ONLY = "تعديل بطاقات الكي كارت للمسؤول وحده";

function cleanBranchIds(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const ids = v.map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return Array.from(new Set(ids)).sort((a, b) => a - b);
}

export function registerQiCardRoutes(app: Express, isAuthenticated: any) {
  const view = (c: any) => ({ id: c.id, label: c.label, branchIds: c.branchIds ?? [], active: !!c.active });

  app.get("/api/qi-cards", isAuthenticated, async (req: any, res) => {
    try {
      const s = getSession(req) ?? {};
      const all = s.isAdmin && req.query.all === "1";
      res.json((await listQiCards(all)).map(view));
    } catch (e) {
      console.error("[qi-cards] list failed:", e);
      res.status(500).json({ error: "تعذّر جلب بطاقات الكي كارت" });
    }
  });

  const audit = (req: any, s: any, entityId: number, action: string, oldValues: any, newValues: any) =>
    logAudit({
      entityType: "qi_card", entityId, action, userId: s.userId ?? null, userName: s.displayName ?? null,
      oldValues, newValues, ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
    }).catch((e) => console.error("[qi-cards] audit failed:", e));

  app.post("/api/qi-cards", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) ?? {};
    if (!s.isAdmin) return res.status(403).json({ error: ADMIN_ONLY });
    const label = cleanQiCardLabel(req.body?.label);
    if (!label) return res.status(400).json({ error: "اكتب اسم البطاقة (حتى ٦٠ حرفاً) — مثلاً «كي كارت 2009»" });
    const branchIds = cleanBranchIds(req.body?.branchIds ?? []);
    if (!branchIds) return res.status(400).json({ error: "الفروع غير صالحة" });
    try {
      const card = await createQiCard(label, branchIds);
      await audit(req, s, card.id, "create", null, view(card));
      res.json(view(card));
    } catch (e) {
      console.error("[qi-cards] create failed:", e);
      res.status(500).json({ error: "تعذّر الحفظ — لم يتغيّر شيء" });
    }
  });

  app.patch("/api/qi-cards/:id", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) ?? {};
    if (!s.isAdmin) return res.status(403).json({ error: ADMIN_ONLY });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "البطاقة غير صالحة" });
    const patch: { label?: string; branchIds?: number[]; active?: boolean } = {};
    if (req.body?.label !== undefined) {
      const label = cleanQiCardLabel(req.body.label);
      if (!label) return res.status(400).json({ error: "اكتب اسم البطاقة (حتى ٦٠ حرفاً)" });
      patch.label = label;
    }
    if (req.body?.branchIds !== undefined) {
      const ids = cleanBranchIds(req.body.branchIds);
      if (!ids) return res.status(400).json({ error: "الفروع غير صالحة" });
      patch.branchIds = ids;
    }
    if (req.body?.active !== undefined) patch.active = req.body.active === true;
    if (!Object.keys(patch).length) return res.status(400).json({ error: "لا تغيير" });
    try {
      const r = await updateQiCard(id, patch);
      if (!r) return res.status(404).json({ error: "البطاقة غير موجودة" });
      await audit(req, s, id, "update", view(r.before), view(r.after));
      res.json(view(r.after));
    } catch (e) {
      if (e instanceof QiCardError) return res.status(e.status).json({ error: e.message });
      console.error("[qi-cards] update failed:", e);
      res.status(500).json({ error: "تعذّر الحفظ — لم يتغيّر شيء" });
    }
  });
}
