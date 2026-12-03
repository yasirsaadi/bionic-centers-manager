import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { isPortalPagePath, portalIndexHtml } from "./patient_portal/html";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  // Vite emits content-hashed filenames under /assets, so they can be
  // cached "forever" — a changed file gets a new name. index.html (and any
  // non-hashed file) must always be revalidated so a new deploy is picked
  // up immediately.
  app.use(express.static(distPath, {
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  }));

  // fall through to index.html if the file doesn't exist
  //  صفحةُ المريض (`/p`) بدليلها هي من الخادم — فتُضاف إلى الشاشة الرئيسية بأيقونة المريض لا الموظّفين (§4.id).
  const indexPath = path.resolve(distPath, "index.html");
  let portalHtml: string | null = null;
  app.use("*", (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    if (isPortalPagePath(req.originalUrl)) {
      try {
        portalHtml ??= portalIndexHtml(fs.readFileSync(indexPath, "utf-8"));
        res.type("html").send(portalHtml);
        return;
      } catch { /* يسقط إلى الصفحة العادية */ }
    }
    res.sendFile(indexPath);
  });
}
