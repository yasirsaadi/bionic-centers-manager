// **الإشعاراتُ داخل التطبيق** (ترحيل ٢١١ — قرارُ المالك ٢٠٢٦-١١-٣٠): نقاطُ صاحب الصندوق وحده — مَن في الجلسة يقرأ صندوقَه ويعلّمه، ولا غير.
// والتعليمُ لا يُحرّك شاشاتِ الجميع (مستثنىً في `BROADCAST_EXEMPT`) — أجهزتُه الأخرى تصلها إشارتُها (`notifyUser(…, "inbox")`).
import type { Express, RequestHandler } from "express";
import cron from "node-cron";
import { getSession } from "../sessions_module/permissions";
import { notifyUser } from "../live/updates";
import { STAFF_INBOX_RETENTION_DAYS } from "@shared/staff_inbox";
import { listInbox, markAllRead, markRead, purgeExpiredInbox } from "./store";

function ownerId(req: any): number | null {
  const uid = Number(getSession(req)?.userId);
  return Number.isInteger(uid) && uid > 0 ? uid : null;
}

export async function runInboxPurge(): Promise<number> {
  try {
    const n = await purgeExpiredInbox();
    if (n > 0) console.log(`[staff-inbox] purged ${n} row(s) older than ${STAFF_INBOX_RETENTION_DAYS} days`);
    return n;
  } catch (e: any) {
    console.error("[staff-inbox] purge failed:", e?.message ?? e);
    return 0;
  }
}

export function registerStaffInboxRoutes(app: Express, isAuthenticated: RequestHandler) {
  //  ٠٣:٤٥ UTC = ٠٦:٤٥ بغداد — بعد محو سجلّ المحادثات بربع ساعة.
  cron.schedule("45 3 * * *", () => { void runInboxPurge(); }, { timezone: "UTC" });

  app.get("/api/inbox", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.json({ items: [], unread: 0, hasMore: false });
    const before = Number(req.query.before);
    const limit = Number(req.query.limit);
    try {
      res.json(await listInbox(uid, Number.isInteger(before) && before > 0 ? before : null, Number.isFinite(limit) ? limit : undefined));
    } catch {
      res.status(500).json({ message: "تعذّر تحميل الإشعارات" });
    }
  });

  app.post("/api/inbox/read-all", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    try {
      const n = await markAllRead(uid);
      if (n) notifyUser(uid, "inbox");
      res.json({ ok: true, marked: n });
    } catch { res.status(500).json({ message: "تعذّر تعليم الإشعارات" }); }
  });

  app.post("/api/inbox/:id/read", isAuthenticated, async (req: any, res) => {
    const uid = ownerId(req);
    if (!uid) return res.status(403).json({ message: "غير مصرح" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "بيانات غير صالحة" });
    try {
      const changed = await markRead(uid, id);
      if (changed) notifyUser(uid, "inbox");
      res.json({ ok: true, changed });
    } catch { res.status(500).json({ message: "تعذّر تعليم الإشعار" }); }
  });
}
