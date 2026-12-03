// حارسُ نطاق المرضى — يُركَّب قبل المسارات والملفّات الثابتة (`server/index.ts`). القاعدةُ في `html.ts`.
import type { NextFunction, Request, Response } from "express";
import { onPatientHost, patientHostDecision, patientPortalHost } from "./html";

export function patientHostGuard(req: Request, res: Response, next: NextFunction): void {
  const host = patientPortalHost();
  if (!host || !onPatientHost(req.get("host"), host)) return next();
  const d = patientHostDecision(req.method, req.path);
  if (d === "pass") return next();
  res.setHeader("Cache-Control", "no-store");
  if (d === "redirect") { res.redirect(302, "/p"); return; }
  res.status(404).json({ error: "not_found", message: "غير موجود" });
}
