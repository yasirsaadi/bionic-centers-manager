// **«الوارد المباشر» على شاشة القفل** (§4.hu) — للمسؤول العام وحده، لنفسه: هل هو مشغَّل، وتشغيله أو إطفاؤه (والتشغيلُ يرسل الأرقامَ الآن).
import type { Express, RequestHandler } from "express";
import { getSession } from "../sessions_module/permissions";
import { liveIncomeEnabledFor, pushLiveIncome, setLiveIncomeFor } from "./push";
import { computeLivePhysioIncome } from "./snapshot";
import { branchScope } from "../intake_sheet/routes";
import { physioOfferingBranchIds } from "../physio_plans/store";
import { db } from "../db";
import { branches } from "@shared/schema";
import { inArray } from "drizzle-orm";
import { sortBranchesForDisplay } from "@shared/branch_order";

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

  //  **«الوارد المباشر للعلاج الطبيعي»** (§4.hw) — لمن أشعل له المالكُ المفتاحَ: مالُ العلاج الطبيعيّ وحده في فروعه التي فيها علاجٌ طبيعيّ
  //  (أجهزتُه متوفّرة — `physioOfferingBranchIds`)، والمفتاحُ من الجلسة كلَّ طلب. والمسؤولُ يرى الوارد كلَّه من بابه.
  app.get("/api/dashboard/live-physio-revenue", isAuthenticated, async (req: any, res) => {
    const s = getSession(req);
    if (!s || s.isAdmin || s.permissions?.canViewLivePhysioIncome !== true) return res.status(403).json({ message: "غير مصرح" });
    try {
      const offering = await physioOfferingBranchIds();
      //  **فروعُ الحساب كلُّها لا الفرعُ النشط وحده** — طلبُ المالك «لفرعي بغداد وذي قار» معاً: عرضٌ للقراءة لا يوسّع نطاقَ العمل (§4.ay يبقى لكلّ كتابة).
      const assigned = Array.isArray((s as any).assignedBranches) && (s as any).assignedBranches.length ? (s as any).assignedBranches as number[] : (branchScope(s) ?? []);
      const mine = assigned.map(Number).filter((id) => offering.has(id));
      const snap = await computeLivePhysioIncome(mine);
      //  **ولا اختفاءَ صامت** (واقعةُ سليم ٢٠٢٦-١٢-٠٢): المفتاحُ مشغَّلٌ ولا فرعَ من فروعه فيه علاجٌ طبيعيّ ⟵ أسماءُ فروعه ليقول اللوحُ السببَ.
      if (!mine.length) {
        const ids = Array.from(new Set(assigned.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
        const names = ids.length ? await db.select({ id: branches.id, name: branches.name, temporarilyClosed: branches.temporarilyClosed }).from(branches).where(inArray(branches.id, ids)).then(sortBranchesForDisplay) : [];
        return res.json({ ...snap, accountBranches: names.map((b) => ({ id: b.id, name: b.name })) });
      }
      res.json(snap);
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
