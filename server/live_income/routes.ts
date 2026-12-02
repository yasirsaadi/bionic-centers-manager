// **«الوارد المباشر» على شاشة القفل** (§4.hu) — للمسؤول العام وحده، لنفسه: هل هو مشغَّل، وتشغيله أو إطفاؤه (والتشغيلُ يرسل الأرقامَ الآن).
import type { Express, RequestHandler } from "express";
import { getSession } from "../sessions_module/permissions";
import { liveIncomeEnabledFor, pushLiveIncome, setLiveIncomeFor } from "./push";

function adminId(req: any): number | null {
  const s = getSession(req);
  const uid = Number(s?.userId);
  return s?.isAdmin === true && Number.isInteger(uid) && uid > 0 ? uid : null;
}

export function registerLiveIncomeRoutes(app: Express, isAuthenticated: RequestHandler) {
  app.get("/api/live-income-push", isAuthenticated, async (req: any, res) => {
    const uid = adminId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    //  **وتعثّرُ القاعدة ٥٠٠ لا طلبٌ معلَّق** (مراجعةُ Codex على #845): رفضٌ بلا `next` في Express 4 يترك الزرَّ ينتظر بلا نهاية.
    try {
      res.json({ enabled: await liveIncomeEnabledFor(uid) });
    } catch {
      res.status(500).json({ message: "تعذّرت القراءة — أعد المحاولة" });
    }
  });

  app.put("/api/live-income-push", isAuthenticated, async (req: any, res) => {
    const uid = adminId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ message: "بيانات غير صالحة" });
    try {
      await setLiveIncomeFor(uid, req.body.enabled);
      //  التشغيلُ يرسل الأرقامَ الآن لجهازه — فيرى على شاشة القفل ما سيتحدّث، بلا انتظار أوّل دفعة.
      const sent = req.body.enabled ? await pushLiveIncome({ force: true, onlyUser: uid }) : 0;
      res.json({ enabled: req.body.enabled, sent });
    } catch {
      res.status(500).json({ message: "تعذّر الحفظ — أعد المحاولة" });
    }
  });
}
