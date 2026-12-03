// **«الوارد المباشر» على شاشة القفل** (§4.hu) — للمسؤول العام وحده، لنفسه: هل هو مشغَّل، وتشغيله أو إطفاؤه (والتشغيلُ يرسل الأرقامَ الآن).
import type { Express, RequestHandler } from "express";
import { getSession } from "../sessions_module/permissions";
import { liveIncomeEnabledFor, pushLiveIncome, setLiveIncomeFor } from "./push";
import { computeLiveIncomeDetail, computeLivePhysioIncome } from "./snapshot";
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

/** فروعُ لوح العلاج الطبيعي لصاحب المفتاح (§4.hw): فروعُ حسابه كلُّها التي فيها علاجٌ طبيعيّ — اللوحُ وتفصيلُه (§4.ic) من هذه الدالّة وحدها. */
async function physioBoardBranches(s: any): Promise<{ assigned: number[]; mine: number[] }> {
  const offering = await physioOfferingBranchIds();
  //  **فروعُ الحساب كلُّها لا الفرعُ النشط وحده** — طلبُ المالك «لفرعي بغداد وذي قار» معاً: عرضٌ للقراءة لا يوسّع نطاقَ العمل (§4.ay يبقى لكلّ كتابة).
  const assigned = Array.isArray(s.assignedBranches) && s.assignedBranches.length ? s.assignedBranches as number[] : (branchScope(s) ?? []);
  return { assigned: assigned.map(Number), mine: assigned.map(Number).filter((id) => offering.has(id)) };
}

const mayViewPhysioBoard = (s: any): boolean => Boolean(s) && !s.isAdmin && s.permissions?.canViewLivePhysioIncome === true;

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
    if (!mayViewPhysioBoard(s)) return res.status(403).json({ message: "غير مصرح" });
    try {
      const { assigned, mine } = await physioBoardBranches(s);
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

  //  **تفصيلُ الفرع** (§4.ic — طلبُ المالك ٢٠٢٦-١٢-٠٣): ضغطُ الفرع في اللوح يفتح كلَّ مبلغٍ فيه بساعته وخدمته ومريضه وموظّفه.
  //  **بصلاحية اللوح الذي فُتح منه وحدها**: لوحُ المسؤول للمسؤول، ولوحُ العلاج الطبيعيّ لصاحب مفتاحه وفي فروع لوحه وحدها ومالِه وحده.
  //  قراءةٌ محضة.
  const branchParam = (req: any): number | null => {
    const id = Number(req.params.branchId);
    return Number.isInteger(id) && id > 0 ? id : null;
  };
  app.get("/api/dashboard/live-revenue/:branchId/details", isAuthenticated, async (req: any, res) => {
    if (getSession(req)?.isAdmin !== true) return res.status(403).json({ message: "غير مصرح" });
    const id = branchParam(req);
    if (!id) return res.status(400).json({ message: "فرع غير صالح" });
    try {
      const d = await computeLiveIncomeDetail(id, { physio: false });
      if (!d) return res.status(404).json({ message: "الفرع غير موجود" });
      res.json(d);
    } catch {
      res.status(500).json({ message: "تعذّرت القراءة — أعد المحاولة" });
    }
  });
  app.get("/api/dashboard/live-physio-revenue/:branchId/details", isAuthenticated, async (req: any, res) => {
    const s = getSession(req);
    if (!mayViewPhysioBoard(s)) return res.status(403).json({ message: "غير مصرح" });
    const id = branchParam(req);
    if (!id) return res.status(400).json({ message: "فرع غير صالح" });
    try {
      const { mine } = await physioBoardBranches(s);
      //  فرعٌ لا يعرضه لوحُه ⟵ ٤٠٣ — لا يرى السائلُ صفوفَ فرعٍ أو مالٍ لا يعرضه لوحُه.
      if (!mine.includes(id)) return res.status(403).json({ message: "غير مصرح" });
      const d = await computeLiveIncomeDetail(id, { physio: true });
      if (!d) return res.status(404).json({ message: "الفرع غير موجود" });
      res.json(d);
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
