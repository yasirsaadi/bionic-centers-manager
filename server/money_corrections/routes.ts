// **طلبُ تصحيح المال** (ترحيل ١٠٢، §4.ce) — النقاط.
//
//   POST /api/money-corrections               — الموظّفُ يطلب تعديلَ مصروفٍ أو سطرِ دفتر، أو حذفَه، بسبب.
//   GET  /api/money-corrections               — المسؤولُ: كلُّ الطلبات (أو المعلَّقة)؛ وغيرُه: طلباتُه هو.
//   GET  /api/money-corrections/pending-count — المسؤولُ وحده: عددُ المعلَّق، لرقم «طلبات التصحيح» في الشريط (§4.ce التكملة).
//   POST /api/money-corrections/:id/approve   — المسؤولُ وحده: يُطبَّق.
//   POST /api/money-corrections/:id/reject    — المسؤولُ وحده.
import { escalationAuthority, noteEscalationDecided } from "../approval_escalation/authority";
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { db } from "../db";
import { notifyMoneyCorrection } from "../staff_telegram/notify";
import { getSession } from "../sessions_module/permissions";
import { sameText } from "@shared/digits";
import {
  canWriteCashBook, parseAmount, HOSPITAL_RATIO_CATEGORY, ATABAH_RATIO_CATEGORY, RETIRED_EXPENSE_CATEGORIES, RETIRED_CATEGORY_ERROR,
  INCOME_OTHER_LABEL, OUTFLOW_LABELS,
} from "@shared/cash_book";
import * as store from "./store";
import { correctionScopeFor } from "@shared/money_correction_scope";
import { HOSPITAL_AUTO_ERROR } from "@shared/hospital_ratio";

const RATIO_CATEGORIES = [HOSPITAL_RATIO_CATEGORY, ATABAH_RATIO_CATEGORY];

const money = (n: number) => n.toLocaleString("en-US");
const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;

/** نصُّ تنبيه المسؤول: ما الهدف، وما المطلوب منه — من لقطة السطر والمطلوب، كما يقرؤهما في «طلبات التصحيح». */
function describeRequest(type: string, kind: string | undefined, action: string, snap: store.Snapshot, patch: Record<string, unknown> | null) {
  const entryLabel = kind === "income_other" ? INCOME_OTHER_LABEL : kind === "custody_out" ? "نهاية الوارد إلى قاصة ذمة المستشفى" : OUTFLOW_LABELS.dr_transfer;
  const what = type === "expense"
    ? (snap.category === HOSPITAL_RATIO_CATEGORY ? `مصروف «${OUTFLOW_LABELS.hospital_ratio}»` : snap.category === ATABAH_RATIO_CATEGORY ? `مصروف «${OUTFLOW_LABELS.atabah_ratio}»` : "مصروف")
    : `سطر «${entryLabel}» في دفتر القاصة`;
  const day = `بتاريخ ${dmy(snap.date)}`;
  if (action === "delete") return { what, change: `المطلوب: حذفُ السطر (${money(snap.amount)} ${day})` };
  const parts: string[] = [];
  if (patch?.amount !== undefined) parts.push(`المبلغ ${money(snap.amount)} ← ${money(Number(patch.amount))}`);
  if (patch?.category !== undefined) parts.push("والبابُ يتغيّر");
  if (patch?.note !== undefined) parts.push(`الوصف «${snap.note ?? ""}» ← «${patch.note ?? ""}»`);
  if (patch?.amount === undefined) parts.unshift(`المبلغ ${money(snap.amount)}`);
  return { what, change: `المطلوب: ${parts.join(" · ")} — ${day}` };
}

function fail(res: any, e: unknown) {
  if (e instanceof store.CorrectionError) return res.status(e.status).json({ error: e.message });
  console.error("[money-corrections]", e);
  res.status(500).json({ error: "تعذّر تنفيذ الطلب" });
}

//  ══ **رقمُ الشريط** (§4.ii) — البابُ `/api/money-corrections/pending-count` و`/api/sidebar/badges`: للمسؤول وحده وكلُّ الفروع.
const moneyCorrectionsEligible = (req: any): boolean => Boolean((getSession(req) ?? ({} as any)).isAdmin);
/** `null` = ليس المسؤول. */
export async function moneyCorrectionsBadge(req: any): Promise<number | null> {
  if (!moneyCorrectionsEligible(req)) return null;
  return await store.pendingCount(null);
}

export function registerMoneyCorrectionRoutes(app: Express, isAuthenticated: any) {
  app.post("/api/money-corrections", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) ?? {};
    if (s.isAdmin) return res.status(400).json({ error: "المسؤولُ يعدّل مباشرةً — لا يحتاج طلباً" });
    const type = req.body?.targetType;
    const id = Number(req.body?.targetId);
    const action = req.body?.action;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
    if ((type !== "expense" && type !== "cash_book_entry") || !Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "سطر غير صالح" });
    if (action !== "update" && action !== "delete") return res.status(400).json({ error: "اختر: تعديل أو حذف" });
    if (reason.length < 3) return res.status(400).json({ error: "اكتب سبب التصحيح" });
    try {
      const target = await store.loadTarget(type, id);
      if (!target) return res.status(404).json({ error: "السطر غير موجود" });
      //  فرعُ الجلسة النشط وحده (§4.ay) — ومَن يكتب المصاريفَ أو الدفتر.
      if (!s.branchId || target.branchId !== s.branchId) return res.status(403).json({ error: "تصحيحُ سطور فرعك النشط وحده" });
      const canExpenses = Boolean(s.permissions?.canManageAccounting || s.permissions?.canAddExpenses) || canWriteCashBook(s);
      if (type === "expense" ? !canExpenses : !canWriteCashBook(s)) return res.status(403).json({ error: "لا صلاحيةَ لك على هذا السطر" });
      //  ما يعدّله المسؤولُ مباشرةً من الدفتر يطلبه غيرُه — لا أقلّ ولا أكثر (§4.ce التكملة ٢، `shared/money_correction_scope.ts`).
      const scope = correctionScopeFor({ type, kind: target.entry?.kind, category: target.snapshot.category, date: target.snapshot.date });
      if (!scope) {
        if (type === "expense") return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });
        return res.status(403).json({ error: "هذا السطرُ للمسؤول وحده" });
      }
      if (action === "delete" && !scope.delete) return res.status(400).json({ error: "هذا السطرُ لا يُحذف" });

      let patch: Record<string, unknown> | null = null;
      if (action === "update") {
        patch = {};
        if (req.body?.amount !== undefined && req.body.amount !== null && req.body.amount !== "") {
          const amount = parseAmount(req.body.amount);
          if (amount === null) return res.status(400).json({ error: "اكتب المبلغ رقماً صحيحاً أكبر من صفر" });
          if (amount !== target.snapshot.amount) {
            if (!scope.amount) return res.status(400).json({ error: "مبلغُ هذا السطر لا يُعدَّل — اطلب حذفَه ويُكتب من جديد" });
            patch.amount = amount;
          }
        }
        if (typeof req.body?.note === "string") {
          const note = req.body.note.trim().slice(0, 500) || null;
          //  §4.hg — الملاحظةُ تعود من الواجهة بأرقامٍ لاتينية: ما لم يتغيّر إلّا شكلُ أرقامه ليس تصحيحاً.
          if (note === null || target.snapshot.note == null ? note !== (target.snapshot.note ?? null) : !sameText(note, target.snapshot.note)) patch.note = note;
        }
        if (type === "expense" && typeof req.body?.category === "string" && req.body.category.trim()) {
          const category = req.body.category.trim();
          if (category !== target.snapshot.category && RATIO_CATEGORIES.includes(category)) return res.status(400).json({ error: "لا يُختار بابُ النسب" });
          if (category !== target.snapshot.category && RETIRED_EXPENSE_CATEGORIES.includes(category)) {
            return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
          }
          if (category !== target.snapshot.category) {
            if (!scope.category) return res.status(400).json({ error: "لا يُغيَّر باب النسب" });
            patch.category = category;
          }
        }
        if (Object.keys(patch).length === 0) return res.status(400).json({ error: "لم يتغيّر شيء — اكتب القيمة الصحيحة" });
        const nextCategory = (patch.category as string | undefined) ?? target.snapshot.category;
        const nextNote = patch.note !== undefined ? patch.note : target.snapshot.note;
        if (type === "expense" && nextCategory === "other" && !nextNote) return res.status(400).json({ error: "عند «أخرى» اكتب ما هو المصروف" });
        if (type === "cash_book_entry" && target.entry.kind === "income_other" && !nextNote) return res.status(400).json({ error: "اكتب مصدر الوارد" });
      }
      //  الطلبُ وتنبيهُ المسؤول في معاملةٍ واحدة — طلبٌ ارتدّ لا يُنبَّه به (§4.ce التكملة).
      const said = describeRequest(type, target.entry?.kind, action, target.snapshot, patch);
      const row = await db.transaction(async (tx) => {
        const r = await store.createRequest({
          targetType: type, targetId: id, branchId: target.branchId, action, snapshot: target.snapshot, patch, reason,
          userId: s.userId ?? null, userName: s.displayName ?? null,
        }, tx);
        await notifyMoneyCorrection(tx, {
          branchId: target.branchId, what: said.what, change: said.change, reason, actorName: s.displayName ?? null, actorUserId: s.userId ?? null,
        });
        return r;
      });
      await logAudit({ entityType: "money_correction_request", entityId: row.id, action: "create", userId: s.userId ?? null,
        userName: s.displayName ?? null, branchId: target.branchId, newValues: row, ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  //  رقمُ «طلبات التصحيح» في الشريط يجمع الدفعات وهذه — للمسؤول وحده، كعدّاد الدفعات (§4.ce التكملة).
  app.get("/api/money-corrections/pending-count", isAuthenticated, async (req: any, res) => {
    if (!moneyCorrectionsEligible(req)) return res.status(403).json({ error: "للمسؤول وحده" });
    try { res.json({ count: (await moneyCorrectionsBadge(req))! }); } catch (e) { fail(res, e); }
  });

  app.get("/api/money-corrections", isAuthenticated, async (req: any, res) => {
    const s = getSession(req) ?? {};
    const status = ["pending", "approved", "rejected"].includes(String(req.query.status)) ? String(req.query.status) : null;
    try {
      const rows = await store.listRequests({
        status,
        branchId: s.isAdmin ? (Number(req.query.branchId) > 0 ? Number(req.query.branchId) : null) : (s.branchId ?? -1),
        requestedBy: s.isAdmin ? null : (s.userId ?? -1),
        limit: 200,
      });
      res.json(rows.map(({ r, branchName }) => ({ ...r, branchName })));
    } catch (e) { fail(res, e); }
  });

  for (const decision of ["approve", "reject"] as const) {
    app.post(`/api/money-corrections/:id/${decision}`, isAuthenticated, async (req: any, res) => {
      const s = getSession(req) ?? {};
      const id = Number(req.params.id);
      //  المسؤولُ — أو مديرُ الفرع على طلبٍ تحوّل إليه بعد المهلة (§4.jy).
      const esc = await escalationAuthority(req, "mcr", id);
      if (!esc.allowed) return res.status(403).json({ error: esc.message ?? "اعتمادُ التصحيح للمسؤول وحده" });
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "طلب غير صالح" });
      const note = typeof req.body?.note === "string" ? (req.body.note.trim().slice(0, 500) || null) : null;
      const by = s.userId ?? null, byName = s.displayName ?? null;
      const meta = { userId: by, userName: byName, ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null };
      try {
        if (decision === "reject") {
          const r = await store.reject(id, by, byName, note);
          await logAudit({ entityType: "money_correction_request", entityId: id, action: "reject", branchId: r.branchId, newValues: r, ...meta });
          await noteEscalationDecided(req, "mcr", id, "rejected", esc.delegated);
          return res.json(r);
        }
        const out = await store.approve(id, by, byName, note);
        const r = out.request;
        await logAudit({ entityType: "money_correction_request", entityId: id, action: "approve", branchId: r.branchId, newValues: r, ...meta });
        //  والتغييرُ نفسُه بسطرٍ على الهدف — كما لو عدّله المسؤولُ يدوياً.
        await logAudit({ entityType: r.targetType, entityId: r.targetId, action: r.action, branchId: r.branchId,
          oldValues: out.before, newValues: out.after ?? undefined, notes: `باعتماد طلب تصحيح #${id} من ${r.requestedByName ?? "موظّف"}`, ...meta });
        await noteEscalationDecided(req, "mcr", id, "approved", esc.delegated);
        res.json(r);
      } catch (e) { fail(res, e); }
    });
  }
}
