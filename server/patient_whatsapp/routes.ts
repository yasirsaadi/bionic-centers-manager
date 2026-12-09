// «واتساب المرضى» في الإعدادات (§4.jm) — حالةُ البوّابة وتجربةٌ واحدة إلى رقم المالك. **للمسؤول وحده.**
// لا توكنَ ولا معرّفَ حسابٍ ولا رقمَ كاملاً في أيّ ردّ، ولا نصَّ Meta.
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { sendWhatsappTest, whatsappGateState, whatsappLive, WhatsappTestError } from "./gate";

function adminOf(req: any) {
  const s = (req.session as any)?.branchSession;
  return s?.isAdmin ? s : null;
}

export function registerPatientWhatsappRoutes(app: Express, isAuthenticated: any) {
  app.get("/api/admin/patient-whatsapp/status", isAuthenticated, async (req: any, res) => {
    if (!adminOf(req)) return res.status(403).json({ message: "غير مصرح" });
    try {
      return res.json(await whatsappGateState());
    } catch {
      console.error("[patient-whatsapp] status failed");
      return res.status(500).json({ message: "تعذّرت قراءة حالة واتساب" });
    }
  });

  /** حالةٌ مختصرة لكلّ موظّف (سطرُ «لم يُفعّل بعد» في ملفّ المريض) — نعم/لا وحدها. */
  app.get("/api/patient-whatsapp/live", isAuthenticated, async (_req: any, res) => {
    try {
      return res.json({ live: await whatsappLive() });
    } catch {
      return res.json({ live: false });
    }
  });

  app.post("/api/admin/patient-whatsapp/test-send", isAuthenticated, async (req: any, res) => {
    const s = adminOf(req);
    if (!s) return res.status(403).json({ message: "التجربة للمسؤول وحده" });
    const kind = req.body?.kind;
    if (kind !== "welcome" && kind !== "update") return res.status(400).json({ message: "النوع: welcome أو update" });
    try {
      const { result, okAt } = await sendWhatsappTest(kind);
      await logAudit({
        entityType: "patient_whatsapp", entityId: 0, action: result.ok ? "test_send_ok" : "test_send_failed",
        userId: typeof s.userId === "number" ? s.userId : null, userName: s.displayName ?? null, branchId: null,
        oldValues: null, newValues: { kind, ok: result.ok, reason: result.reason ?? null },
        ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
      }).catch(() => console.error("[patient-whatsapp] audit failed"));
      if (!result.ok) {
        return res.status(502).json({ message: "لم تصل التجربة — راجع حالة القالب في Meta", reason: result.reason ?? null });
      }
      return res.json({ ok: true, okAt });
    } catch (err) {
      if (err instanceof WhatsappTestError) return res.status(err.status).json({ message: err.message, code: err.code });
      console.error("[patient-whatsapp] test send failed");
      return res.status(500).json({ message: "تعذّرت التجربة" });
    }
  });
}
