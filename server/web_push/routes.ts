// **إشعاراتُ الهاتف والتطبيق مغلق** (Web Push — ترحيل ٢١٢، §4.hl): نقاطُ صاحب الجلسة وحده.
// `GET /api/push/public-key` · `POST /api/push/subscribe` · `POST /api/push/unsubscribe` — والأخيران مستثنيان من إشارة الجميع (جهازُه وحده).
import type { Express, RequestHandler } from "express";
import { getSession } from "../sessions_module/permissions";
import { parsePushSubscription, isAllowedPushEndpoint } from "@shared/web_push";
import { getVapidKeys, removeSubscription, saveSubscription } from "./push";
import { pushLiveIncomeToNewDevice } from "../live_income/push";

function ownerId(req: any): number | null {
  const uid = Number(getSession(req)?.userId);
  return Number.isInteger(uid) && uid > 0 ? uid : null;
}

export function registerWebPushRoutes(app: Express, isAuthenticated: RequestHandler) {
  app.get("/api/push/public-key", isAuthenticated, async (_req, res) => {
    try { res.json({ publicKey: (await getVapidKeys()).publicKey }); } catch { res.status(503).json({ message: "خدمة إشعارات الهاتف غير جاهزة" }); }
  });

  app.post("/api/push/subscribe", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const parsed = parsePushSubscription(req.body);
    if ("error" in parsed) return res.status(400).json({ message: parsed.error });
    try {
      await saveSubscription(uid, parsed, req.get("user-agent") ?? null);
      res.json({ ok: true });
      //  §4.hu — مسؤولٌ شغّل «الوارد المباشر» يرى الأرقامَ على هذا الجهاز الآن (بعد الردّ، بلا انتظار).
      void pushLiveIncomeToNewDevice(uid);
    } catch { res.status(500).json({ message: "تعذّر تفعيل إشعارات الهاتف" }); }
  });

  app.post("/api/push/unsubscribe", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const endpoint = req.body?.endpoint;
    if (!isAllowedPushEndpoint(endpoint)) return res.status(400).json({ message: "بيانات غير صالحة" });
    try { res.json({ ok: true, removed: await removeSubscription(uid, endpoint) }); } catch { res.status(500).json({ message: "تعذّر إيقاف إشعارات الهاتف" }); }
  });
}
