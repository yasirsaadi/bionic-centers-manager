// **دفترُ القاصة اليوميّ** (ترحيل ٠٩٨، §4.ca) — النقاط. الحارسُ الأخير لقرارات المالك:
//  • المحاسبُ ومديرُ الفرع والمسؤولُ وحدهم يقرؤون ويكتبون — ولا غيرُهم.
//  • الموظّفُ في فرعه النشط وحده (§4.ay)، والمسؤولُ في أيّ فرعٍ يختاره.
//  • الكتابةُ في اليوم نفسِه وحدَه، والأيامُ الماضيةُ للمسؤول — ولا يومَ قبل الرصيد الافتتاحيّ.
//  • ونسبتا الدكتور والمستشفى تُحسبان ولا تُكتبان بيد، و«استلام النسبة» للمسؤول وحده.
//  • والسحبُ من قاصة المواد وقاصة الرواتب والإيجار، ورصيدُ بدايتهما والهدفُ الشهريّ — للمسؤول وحده (§4.dj)؛
//    وحاملُ مفتاح «طلب سحب من القاصات» يطلبه، فيُكتب بعد اعتماد المسؤول (§4.fy — `server/reserve_withdrawals/`).
//  • وبابا «رواتب» و«إيجارات» تقاعدا: لا مصروفَ جديدٌ بهما ولا يُنقَل إليهما مصروف.
//  • و«سحب من قاصة الدكتور» يسجّله الفرعُ من دفتره، فيُسحب من قاصة الدكتور لفرعه — لا يمسّ نقدَ القاصة (§4.cb تكملةٌ ثالثة).
//  • وكلُّ كتابةٍ تكتب سطرَ تدقيق.
import { supervisorScopeBranch } from "../supervisor_approvals/scope";
import type { Express } from "express";
import { logAudit } from "../accounting/ledger";
import { storage } from "../storage";
import { getSession, type BranchSession } from "../sessions_module/permissions";
import { baghdadTodayYmd } from "@shared/visit_date";
import { sameText } from "@shared/digits";
import {
  type CashBook, ATABAH_RATIO_CATEGORY, HOSPITAL_RATIO_CATEGORY, canWriteCashBook, canWriteDay, isCashBook, isYmd, parseAmount,
  RESERVE_KEYS, RESERVE_LABELS, RETIRED_EXPENSE_CATEGORIES, RETIRED_CATEGORY_ERROR, reserveOfWithdrawKind, reserveOfCategory, reserveStartOf, RESERVES_START, type ReserveKey,
  DR_BOX_WITHDRAWAL_CATEGORY, DR_BOX_WITHDRAWAL_LABEL, DR_BOX_WITHDRAWAL_NOTE_ERROR, DR_RATIO_RETIRED_ERROR, drRatioApplies, missingCashBookMessage,
} from "@shared/cash_book";
import * as store from "./store";
import { addDrBoxExpense, drBoxLinesForDay } from "./dr_box";
import { sheetFingerprint, lastPrint, recordPrint } from "./prints";
import { registerDrBoxRoutes } from "./dr_box_routes";
import { pendingTargets } from "../money_corrections/store";
import { pendingForBook } from "../reserve_withdrawals/store";
import { amountInArabicWords, canRequestReserveWithdrawal } from "@shared/reserve_withdrawals";
import * as hospital from "../hospital_ratio/store";
import { HOSPITAL_AUTO_ERROR, hospitalAutoApplies, isAutoHospitalRow } from "@shared/hospital_ratio";
import * as custody from "../hospital_custody/store";
import * as custodyChanges from "../hospital_custody/change_requests";
import { isBranchManagerSession } from "../approval_escalation/authority";
import { accessibleBranchesFor } from "../sessions_module/permissions";
import { HOSPITAL_CUSTODY_START, custodyApplies, parseNonNegativeAmount } from "@shared/hospital_custody";

type Req = any;

/**
 * **ورقةُ اليوم كما تُعرض وتُطبع** — ولفرع نسبة المستشفى (ذي قار، §4.fz): يُطابَق العزلُ التلقائيّ قبل القراءة فتقرأ الورقةُ ما يجب أن يكون،
 * ومربّعُ «نسبة مستشفى العين» في دفتر «علاج طبيعي» وحده (قرارُ المالك) يجمع الدفترين.
 */
async function fullSheet(branchId: number, book: CashBook, day: string) {
  const b = await store.branchConfigOf(branchId);
  const hospitalBranch = Boolean(b?.config.hospitalRatioPct);
  if (hospitalBranch && hospitalAutoApplies(baghdadTodayYmd())) {
    await hospital.reconcileBranch(branchId).catch((e) => console.error("[hospital-ratio] reconcile on read failed:", e));
  }
  const sheet: any = await store.getSheet(branchId, book, day);
  sheet.hospitalBox = hospitalBranch && book === "physio" ? await hospital.boxFor(branchId, day) : null;
  //  «قاصة ذمة المستشفى» (§4.jd) — لكلّ دفترٍ في ذي قار من يوم البدء.
  sheet.custodyBox = b ? await custody.custodyBoxFor(branchId, b.config, book, day) : null;
  return sheet;
}

function sessionOf(req: Req): BranchSession {
  return getSession(req) ?? {};
}

/** الفرعُ المطلوب — المسؤولُ يختار، والموظّفُ في فرعه النشط وحده. */
function resolveBranch(s: BranchSession, raw: unknown): number | null {
  const requested = Number(raw);
  if (s.isAdmin) return Number.isInteger(requested) && requested > 0 ? requested : null;
  const active = Number(s.branchId);
  if (!Number.isInteger(active) || active <= 0) return null;
  if (raw !== undefined && raw !== null && raw !== "" && requested !== active) return -1;
  return active;
}

function audit(req: Req, s: BranchSession, p: { entityType: string; entityId: number; action: string; branchId: number; oldValues?: any; newValues?: any; notes?: string }) {
  return logAudit({
    ...p, userId: s.userId ?? null, userName: s.displayName ?? null,
    ipAddress: req.ip ?? null, userAgent: req.get?.("user-agent") ?? null,
  }).catch((e) => console.error("[cash-book] audit failed:", e));
}

function fail(res: any, e: unknown) {
  if (e instanceof store.CashBookError) return res.status(e.status).json({ error: e.message });
  console.error("[cash-book] failed:", e);
  return res.status(500).json({ error: "تعذّر الحفظ — لم يتغيّر شيء. أعد المحاولة." });
}

export function registerCashBookRoutes(app: Express, isAuthenticated: any) {
  /** الحارسُ المشترك: الدور، والفرع، والدفتر. */
  async function gate(req: Req, res: any, branchRaw: unknown, bookRaw: unknown) {
    const s = sessionOf(req);
    if (!canWriteCashBook(s)) { res.status(403).json({ error: "دفتر القاصة للمحاسب ومدير الفرع والمسؤول" }); return null; }
    const branchId = resolveBranch(s, branchRaw);
    if (branchId === -1) { res.status(403).json({ error: "دفتر القاصة لفرعك النشط وحده" }); return null; }
    if (!branchId) { res.status(400).json({ error: "اختر الفرع" }); return null; }
    if (!isCashBook(bookRaw)) { res.status(400).json({ error: "اختر الدفتر" }); return null; }
    const b = await store.branchConfigOf(branchId);
    if (!b) { res.status(404).json({ error: "الفرع غير موجود" }); return null; }
    if (!b.config.books.includes(bookRaw)) { res.status(400).json({ error: missingCashBookMessage(bookRaw as CashBook) }); return null; }
    return { s, branchId, book: bookRaw as CashBook, config: b.config };
  }

  /** بابُ قاصةٍ (§4.dj) لا يُكتب في يومٍ قبل بدايتها — فلا يخرج مالٌ من القاصة باسمها ولا يصلها. */
  async function reserveDayOk(res: any, branchId: number, book: CashBook, category: string, day: string) {
    const reserve = reserveOfCategory(category);
    if (!reserve) return true;
    const start = reserveStartOf((await store.getOpening(branchId, book))?.openingDate);
    if (start && day >= start) return true;
    res.status(400).json({ error: `«${RESERVE_LABELS[reserve].category}» تبدأ من ${start ?? "بداية الدفتر"} — اختر باباً آخر لما قبله` });
    return false;
  }

  /** اليومُ مفتوحٌ للكتابة؟ — والسببُ بالعربية إن لم يكن. */
  async function dayOpen(res: any, s: BranchSession, branchId: number, book: CashBook, day: string) {
    const opening = await store.getOpening(branchId, book);
    const today = baghdadTodayYmd();
    if (!opening) { res.status(409).json({ error: "سجّل الرصيد الافتتاحيّ للدفتر أوّلاً" }); return false; }
    if (!canWriteDay(s, day, today, opening.openingDate)) {
      res.status(403).json({
        error: day > today ? "لا كتابة في يومٍ لم يأتِ" : day < opening.openingDate ? "هذا اليوم قبل بداية الدفتر" : "الأيام الماضية مقفلة — تعديلها للمسؤول وحده",
      });
      return false;
    }
    return true;
  }

  // ---- صفحةُ اليوم -----------------------------------------------------------------
  app.get("/api/cash-book", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.query.branchId, req.query.book);
    if (!g) return;
    const day = isYmd(req.query.date) ? String(req.query.date) : baghdadTodayYmd();
    try {
      const sheet = await fullSheet(g.branchId, g.book, day);
      const today = baghdadTodayYmd();
      //  ما صُرف من قاصة الدكتور لهذا الفرع في هذا اليوم: البابُ وحده، بلا مبلغٍ ولا ملاحظة (§4.cb).
      const drBoxLines = await drBoxLinesForDay(g.branchId, day);
      //  آخرُ طباعةٍ لهذه الورقة، وهل تغيّر ما تطبعه بعدها (بصمةُ ما طُبع ≠ بصمةُ الآن).
      const printed = await lastPrint(g.branchId, g.book, day);
      //  §4.kk — المشرفُ العام في دفتر العلاج الطبيعي: ما للمسؤول وحده يطلبه، ويُنفَّذ باعتماده.
      const supervisorRequests = g.book === "physio" && (await supervisorScopeBranch(g.s)) === g.branchId;
      res.json({
        ...sheet, today,
        canWrite: canWriteDay(g.s, day, today, sheet.opening?.date ?? null),
        supervisorRequests,
        //  يومٌ مضى: يكتبه المسؤولُ وحده — والمشرفُ العام يطلب السطرَ فيه.
        canRequestRow: supervisorRequests && canWriteDay({ isAdmin: true }, day, today, sheet.opening?.date ?? null),
        isAdmin: Boolean(g.s.isAdmin), userId: g.s.userId ?? null,
        //  «نهاية الوارد» ليومٍ فات (§4.jd التكملة ٥): مديرُ الفرع ينفّذ مباشرةً، وغيرُه يطلب.
        isBranchManager: isBranchManagerSession(g.s),
        canManageExpenses: Boolean(g.s.isAdmin || g.s.permissions?.canManageAccounting),
        drBoxLines,
        //  سطورٌ عليها «طلب تصحيح» معلَّق (§4.ce) — «expense:12» و«cash_book_entry:7».
        pendingCorrections: await pendingTargets(g.branchId),
        //  «طلب سحب من القاصات» (§4.fy): مَن يحمل المفتاحَ يطلب، والمعلَّقُ يظهر تحت مربّع قاصته بانتظار المسؤول.
        canRequestReserveWithdrawal: canRequestReserveWithdrawal(g.s),
        pendingReserveWithdrawals: (await pendingForBook(g.branchId, g.book)).map((r) => ({
          id: r.id, reserve: r.reserve, amount: r.amount, amountWords: amountInArabicWords(r.amount), purpose: r.purpose,
          requestedByName: r.requestedByName, requestedAt: r.requestedAt, mine: r.requestedBy != null && r.requestedBy === g.s.userId,
        })),
        //  «نسبة مستشفى العين» (§4.fz): المحاسبُ والمديرُ يطلبان التسليمَ من المربّع، والمعلَّقُ يظهر تحته بانتظار المسؤول.
        pendingHospitalDeliveries: sheet.hospitalBox
          ? (await hospital.listDeliveries({ status: "pending", branchId: g.branchId })).map((r) => ({
            id: r.id, amount: r.amount, amountWords: amountInArabicWords(r.amount), note: r.note,
            requestedByName: r.requestedByName, requestedAt: r.requestedAt, mine: r.requestedBy != null && r.requestedBy === g.s.userId,
          }))
          : [],
        lastPrint: printed ? { at: printed.printedAt.toISOString(), by: printed.printedByName ?? null } : null,
        changedAfterPrint: printed ? printed.fingerprint !== sheetFingerprint(sheet, drBoxLines) : false,
      });
    } catch (e) { fail(res, e); }
  });

  // ---- طباعةُ ورقة اليوم: تُسجَّل مع بصمة ما طُبع (§4.ca تكملة) -------------------------------------
  app.post("/api/cash-book/printed", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.body?.branchId, req.body?.book);
    if (!g) return;
    const day = req.body?.date;
    if (!isYmd(day) || day > baghdadTodayYmd()) return res.status(400).json({ error: "التاريخ غير صالح" });
    try {
      const sheet = await fullSheet(g.branchId, g.book, day);
      if (!sheet.opening || day < sheet.opening.date) return res.status(409).json({ error: "هذا اليوم قبل بداية الدفتر" });
      const row = await recordPrint({
        branchId: g.branchId, book: g.book, day,
        fingerprint: sheetFingerprint(sheet, await drBoxLinesForDay(g.branchId, day)),
        userId: g.s.userId ?? null, userName: g.s.displayName ?? null,
      });
      res.json({ at: row.printedAt.toISOString(), by: row.printedByName });
    } catch (e) { fail(res, e); }
  });

  // ---- الرصيدُ الافتتاحيّ ----------------------------------------------------------------
  app.post("/api/cash-book/opening", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.body?.branchId, req.body?.book);
    if (!g) return;
    //  قرارُ المالك (٢٠٢٦-١٠-٠٦): بدايةُ الدفتر يسجّلها المسؤولُ وحده، ويعدّلها متى شاء — والحسابُ يبدأ منها.
    if (!g.s.isAdmin) return res.status(403).json({ error: "بداية الدفتر يسجّلها المسؤول وحده" });
    const today = baghdadTodayYmd();
    const openingDate = req.body?.openingDate;
    if (!isYmd(openingDate) || openingDate > today) return res.status(400).json({ error: "تاريخ البداية غير صالح" });
    const cash = Number(req.body?.cash);
    const ratio = req.body?.ratio === undefined || req.body?.ratio === "" ? 0 : Number(req.body?.ratio);
    if (!Number.isInteger(cash) || !Number.isInteger(ratio) || ratio < 0) {
      return res.status(400).json({ error: "اكتب النقد الموجود في القاصة والمتبقي في النسبة أرقاماً صحيحة" });
    }
    try {
      const r = await store.setOpening({
        branchId: g.branchId, book: g.book, openingDate, cash, ratio, userId: g.s.userId ?? null, isAdmin: Boolean(g.s.isAdmin),
      });
      await audit(req, g.s, { entityType: "cash_book_opening", entityId: r.after.id, action: r.before ? "update" : "create",
        branchId: g.branchId, oldValues: r.before, newValues: r.after });
      res.json(r.after);
    } catch (e) { fail(res, e); }
  });

  // ---- قاصةُ المواد وقاصةُ الرواتب والإيجار: رصيدُ البداية والهدفُ الشهريّ — للمسؤول وحده (§4.dj) ------------------
  app.post("/api/cash-book/reserves", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.body?.branchId, req.body?.book);
    if (!g) return;
    if (!g.s.isAdmin) return res.status(403).json({ error: "رصيدُ القاصتين وهدفُهما للمسؤول وحده" });
    const reserve = req.body?.reserve as ReserveKey;
    if (!RESERVE_KEYS.includes(reserve)) return res.status(400).json({ error: "اختر القاصة" });
    const rawOpening = req.body?.openingBalance;
    const rawTarget = req.body?.monthlyTarget;
    let openingBalance: number | undefined;
    if (rawOpening !== undefined) {
      const n = rawOpening === "" || rawOpening === null ? 0 : Number(String(rawOpening).replace(/[,\s]/g, ""));
      if (!Number.isInteger(n) || n < 0 || n > 10_000_000_000) return res.status(400).json({ error: "اكتب رصيد البداية رقماً صحيحاً — صفراً أو أكثر" });
      openingBalance = n;
    }
    let monthlyTarget: number | null | undefined;
    if (rawTarget !== undefined) {
      if (reserve !== "payroll") return res.status(400).json({ error: "الهدفُ الشهريّ لقاصة الرواتب والإيجار وحدها" });
      if (rawTarget === null || rawTarget === "" || rawTarget === 0 || rawTarget === "0") monthlyTarget = null;
      else {
        const n = parseAmount(rawTarget);
        if (n === null) return res.status(400).json({ error: "اكتب الهدف الشهريّ رقماً صحيحاً أكبر من صفر — أو اتركه فارغاً" });
        monthlyTarget = n;
      }
    }
    if (openingBalance === undefined && monthlyTarget === undefined) return res.status(400).json({ error: "لم يتغيّر شيء" });
    if (!(await store.getOpening(g.branchId, g.book))) return res.status(409).json({ error: "سجّل الرصيد الافتتاحيّ للدفتر أوّلاً" });
    try {
      const r = await store.setReserveSetting({ branchId: g.branchId, book: g.book, reserve, openingBalance, monthlyTarget, userId: g.s.userId ?? null });
      await audit(req, g.s, { entityType: "cash_book_reserve", entityId: r.after.id, action: r.before ? "update" : "create",
        branchId: g.branchId, oldValues: r.before, newValues: r.after, notes: RESERVE_LABELS[reserve].box });
      res.json(r.after);
    } catch (e) { fail(res, e); }
  });

  // ---- سطرٌ جديد: وارد آخر · مصروف · تحويل · سحب من قاصة الدكتور · نسبة العتبة · استلام النسبة · السحبُ من القاصتين ------
  app.post("/api/cash-book/rows", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.body?.branchId, req.body?.book);
    if (!g) return;
    const day = req.body?.date;
    if (!isYmd(day)) return res.status(400).json({ error: "التاريخ غير صالح" });
    const kind = String(req.body?.kind ?? "");
    const amount = parseAmount(req.body?.amount);
    if (amount === null) return res.status(400).json({ error: "اكتب المبلغ رقماً صحيحاً أكبر من صفر" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : null;
    if (!(await dayOpen(res, g.s, g.branchId, g.book, day))) return;
    const userId = g.s.userId ?? null;
    try {
      //  السحبُ من القاصتين للمالك وحده (§4.dj) — ولا سحبَ في يومٍ قبل بدايتهما.
      const reserve = reserveOfWithdrawKind(kind);
      if (reserve) {
        if (!g.s.isAdmin) return res.status(403).json({ error: `${RESERVE_LABELS[reserve].withdraw} للمسؤول وحده` });
        const start = reserveStartOf((await store.getOpening(g.branchId, g.book))?.openingDate);
        if (!start || day < start) return res.status(400).json({ error: `${RESERVE_LABELS[reserve].box} تبدأ من ${start ?? "بداية الدفتر"}` });
        const row = await store.addEntry({ branchId: g.branchId, book: g.book, day, kind: kind as "materials_withdrawn" | "payroll_withdrawn", amount, note, userId });
        await audit(req, g.s, { entityType: "cash_book_entry", entityId: row.id, action: "create", branchId: g.branchId, newValues: row,
          notes: RESERVE_LABELS[reserve].withdraw });
        return res.json(row);
      }
      //  «سحب من قاصة الدكتور» (قرارُ المالك ٢٠٢٦-١٠-١٤، §4.cb تكملةٌ ثالثة): المالكُ حوّل من حسابه للفرع — رواتبَ مثلاً — والموظّفُ
      //  يسجّله حين يصله الإيصال. **صفٌّ في قاصة الدكتور لفرع الدفتر، لا في الدفتر**: لا يمسّ نقدَ القاصة ولا مجموعَها ولا المحاسبة.
      //  والفرعُ والدفترُ واليومُ من البوّابة نفسِها (فرعُه النشط، واليومُ نفسُه لغير المسؤول)، والملاحظةُ إلزامية.
      if (kind === "dr_box_withdrawal") {
        if (!note) return res.status(400).json({ error: DR_BOX_WITHDRAWAL_NOTE_ERROR });
        const row = await addDrBoxExpense({ branchId: g.branchId, day, category: DR_BOX_WITHDRAWAL_CATEGORY, amount, note, userId });
        await audit(req, g.s, { entityType: "dr_box_expense", entityId: row.id, action: "create", branchId: g.branchId, newValues: row,
          notes: `${DR_BOX_WITHDRAWAL_LABEL} — من دفتر القاصة` });
        return res.json(row);
      }
      if (kind === "income_other" || kind === "dr_transfer" || kind === "ratio_received") {
        if (kind === "ratio_received" && !g.s.isAdmin) return res.status(403).json({ error: "استلام النسبة للمسؤول وحده" });
        //  **ولا استلامَ من النسبة بعد إلغائها** (§4.dj التكملة ٢) — رصيدُها صفرٌ من يوم القطع، فاستلامٌ بعده لا يُستلم من شيء.
        if (kind === "ratio_received" && !drRatioApplies(day)) return res.status(400).json({ error: DR_RATIO_RETIRED_ERROR });
        if (kind === "income_other" && !note) return res.status(400).json({ error: "اكتب مصدر الوارد في الملاحظات" });
        const row = await store.addEntry({ branchId: g.branchId, book: g.book, day, kind, amount, note, userId });
        await audit(req, g.s, { entityType: "cash_book_entry", entityId: row.id, action: "create", branchId: g.branchId, newValues: row });
        return res.json(row);
      }
      if (kind === "expense" || kind === "atabah_ratio") {
        let category: string;
        if (kind === "atabah_ratio") {
          if (!g.config.hasAtabahRatio) return res.status(400).json({ error: "نسبة العتبة لفرع كربلاء وحده" });
          category = ATABAH_RATIO_CATEGORY;
        } else {
          category = typeof req.body?.category === "string" ? req.body.category.trim() : "";
          if (!category) return res.status(400).json({ error: "اختر باب الصرف" });
          if (category === HOSPITAL_RATIO_CATEGORY || category === ATABAH_RATIO_CATEGORY) {
            return res.status(400).json({ error: "النسب لها خياراتها في الصادر" });
          }
          if (RETIRED_EXPENSE_CATEGORIES.includes(category)) return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
          if (!(await reserveDayOk(res, g.branchId, g.book, category, day))) return;
          if (category === "other" && !note) return res.status(400).json({ error: "عند اختيار «أخرى» اكتب ما هو المصروف في الملاحظات" });
        }
        const row = await store.addExpense({ branchId: g.branchId, book: g.book, day, category, amount, note, userId });
        await audit(req, g.s, { entityType: "expense", entityId: row.id, action: "create", branchId: g.branchId, newValues: row,
          notes: "من دفتر القاصة" });
        return res.json(row);
      }
      return res.status(400).json({ error: "نوع السطر غير صالح" });
    } catch (e) { fail(res, e); }
  });

  // ---- نسبةُ الدكتور / نسبةُ المستشفى: تُحسب من وارد اليوم ------------------------------------
  app.post("/api/cash-book/ratio", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.body?.branchId, req.body?.book);
    if (!g) return;
    const day = req.body?.date;
    const kind = req.body?.kind;
    if (!isYmd(day)) return res.status(400).json({ error: "التاريخ غير صالح" });
    //  نسبةُ الدكتور كانت تُحسب تلقائياً من وارد اليوم (قرارُ المالك ٢٠٢٦-١٠-٠٦) — وأُلغيت من يوم القطع (§4.dj). لا تُضاف بزرّ.
    if (kind === "dr_ratio") {
      return res.status(400).json({ error: `نسبة الدكتور لا تُضاف بزرّ — كانت تُحسب تلقائياً، وأُلغيت من ${RESERVES_START} وبدلها قاصة المواد وقاصة الرواتب والإيجار` });
    }
    if (kind !== "hospital_ratio") return res.status(400).json({ error: "نوع النسبة غير صالح" });
    //  **ومن يوم البدء تُعزل وحدها** (قرارُ المالك ٢٠٢٦-١١-٠٥، §4.fz) — لا زرّ.
    if (hospitalAutoApplies(day)) return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });
    if (!(await dayOpen(res, g.s, g.branchId, g.book, day))) return;
    try {
      const r = await store.syncRatio({ branchId: g.branchId, book: g.book, day, kind, userId: g.s.userId ?? null });
      await audit(req, g.s, {
        entityType: r.source === "expense" ? "expense" : "cash_book_entry", entityId: r.id, action: r.before === null ? "create" : "update",
        branchId: g.branchId, oldValues: r.before === null ? undefined : { amount: r.before }, newValues: { kind, amount: r.amount },
        notes: "نسبة محسوبة من وارد اليوم — دفتر القاصة",
      });
      res.json(r);
    } catch (e) { fail(res, e); }
  });

  /** سطرٌ قائم — فرعُه ودفترُه ويومُه منه هو، لا من الطلب. */
  async function loadRow(req: Req, res: any) {
    const source = req.params.source;
    const id = parseInt(req.params.id);
    if (Number.isNaN(id) || (source !== "entry" && source !== "expense")) { res.status(400).json({ error: "سطر غير صالح" }); return null; }
    //  **تعديلُ سطرٍ مكتوب وحذفُه للمسؤول وحده** (قرارُ المالك ٢٠٢٦-١٠-٠٧، §4.ca تكملة ٦): «إذا أدخل موظّفٌ رقماً غلطاً — صادراً
    //  أو تحويلاً إلى قاصة الدكتور أو وارداً — فأنا أعدّله له قبل أن يطبع». فالموظّفُ يضيف ولا يغيّر ما كُتب، ولا يحذفه ليعيد كتابته.
    if (!sessionOf(req)?.isAdmin) {
      res.status(403).json({ error: "تصحيحُ سطرٍ في الدفتر للمسؤول وحده — اطلب منه التعديل قبل الطباعة" });
      return null;
    }
    if (source === "entry") {
      const e = await store.getEntry(id);
      if (!e) { res.status(404).json({ error: "السطر غير موجود" }); return null; }
      const g = await gate(req, res, e.branchId, e.book);
      if (!g) return null;
      if (!(await dayOpen(res, g.s, g.branchId, g.book, e.entryDate))) return null;
      if (e.kind === "ratio_received" && !g.s.isAdmin) { res.status(403).json({ error: "استلام النسبة للمسؤول وحده" }); return null; }
      return { g, source, entry: e, expense: null as any };
    }
    const x = await storage.getExpense(id);
    if (!x) { res.status(404).json({ error: "السطر غير موجود" }); return null; }
    const book: CashBook = x.section === "physio" ? "physio" : "devices";
    const g = await gate(req, res, x.branchId, book);
    if (!g) return null;
    if (!(await dayOpen(res, g.s, g.branchId, g.book, x.expenseDate))) return null;
    return { g, source, entry: null as any, expense: x };
  }

  app.patch("/api/cash-book/rows/:source/:id", isAuthenticated, async (req: Req, res) => {
    const l = await loadRow(req, res);
    if (!l) return;
    const amount = req.body?.amount === undefined ? undefined : parseAmount(req.body.amount);
    if (amount === null) return res.status(400).json({ error: "اكتب المبلغ رقماً صحيحاً أكبر من صفر" });
    const sentNote = typeof req.body?.note === "string" ? (req.body.note.trim().slice(0, 500) || null) : undefined;
    //  §4.hg — الملاحظةُ تعود من الواجهة بأرقامٍ لاتينية: ما لم يتغيّر إلّا شكلُ أرقامه لا يُكتب (فبصمةُ الورقة المطبوعة لا تتغيّر به).
    const storedNote = l.source === "entry" ? l.entry.note : l.expense.description;
    const note = sentNote && storedNote && sentNote !== storedNote && sameText(sentNote, storedNote) ? undefined : sentNote;
    //  **نقلُ المصروف إلى يومٍ آخر** (طلبُ المالك ٢٠٢٦-١٠-١٧ — مصروفاتٌ كُتبت في الجمعة وهي للخميس): المصروفُ وحده،
    //  واليومُ الجديد بقاعدة الكتابة نفسِها (لا يومٌ لم يأتِ ولا ما قبل بداية الدفتر)، والقيدُ المحاسبيّ يتبعه.
    const rawDate = req.body?.date;
    if (rawDate !== undefined && !isYmd(rawDate)) return res.status(400).json({ error: "التاريخ غير صالح" });
    try {
      if (l.source === "entry") {
        if (rawDate !== undefined && rawDate !== String(l.entry.entryDate)) {
          return res.status(400).json({ error: "لا يُنقل هذا السطر إلى يومٍ آخر — احذفه واكتبه في يومه" });
        }
        //  سطرا قاصة الذمّة (§4.jd): العودةُ تكتبها التسويةُ ولا تُعدَّل إلّا بحذفها، والإرسالُ مبلغُه بقاعدة وارد يومه — يُحذف ويُكتب.
        if (l.entry.kind === "custody_return") return res.status(400).json({ error: "سطرُ تسويةٍ مع المستشفى — احذف التسوية من «قاصة ذمة المستشفى» واكتبها من جديد" });
        if (l.entry.kind === "custody_out" && amount !== undefined && amount !== l.entry.amount) {
          return res.status(400).json({ error: "مبلغُ الإرسال إلى قاصة الذمّة لا يُعدَّل — احذفه واكتبه من جديد" });
        }
        if (l.entry.kind === "dr_ratio" && amount !== undefined) {
          return res.status(400).json({ error: "نسبة الدكتور تُحسب من وارد اليوم — استعمل «تحديث النسبة»" });
        }
        if (l.entry.kind === "income_other" && note === null) return res.status(400).json({ error: "اكتب مصدر الوارد في الملاحظات" });
        const row = await store.updateEntry(l.entry.id, { ...(amount !== undefined ? { amount } : {}), ...(note !== undefined ? { note } : {}) });
        await audit(req, l.g.s, { entityType: "cash_book_entry", entityId: l.entry.id, action: "update", branchId: l.g.branchId,
          oldValues: l.entry, newValues: row });
        return res.json(row);
      }
      const x = l.expense;
      if (isAutoHospitalRow(x)) return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });
      if (x.category === HOSPITAL_RATIO_CATEGORY && amount !== undefined) {
        return res.status(400).json({ error: "نسبة المستشفى تُحسب من وارد اليوم — استعمل «تحديث النسبة»" });
      }
      const category = typeof req.body?.category === "string" && req.body.category.trim() ? req.body.category.trim() : undefined;
      if (category && (x.category === HOSPITAL_RATIO_CATEGORY || x.category === ATABAH_RATIO_CATEGORY
        || category === HOSPITAL_RATIO_CATEGORY || category === ATABAH_RATIO_CATEGORY)) {
        return res.status(400).json({ error: "لا يُغيَّر باب النسب" });
      }
      //  لا يُنقَل مصروفٌ إلى بابٍ متقاعد — والمكتوبُ به قبلُ يُعدَّل مبلغُه وملاحظتُه كما هو.
      if (category && category !== x.category && RETIRED_EXPENSE_CATEGORIES.includes(category)) {
        return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
      }
      const day = rawDate !== undefined && rawDate !== String(x.expenseDate) ? String(rawDate) : undefined;
      if (day !== undefined) {
        //  النسبةُ تُحسب من وارد يومها — فلا تُنقل إلى يومٍ آخر.
        if (x.category === HOSPITAL_RATIO_CATEGORY || x.category === ATABAH_RATIO_CATEGORY) {
          return res.status(400).json({ error: "النسبة تُحسب من وارد يومها — لا تُنقل إلى يومٍ آخر" });
        }
        if (!(await dayOpen(res, l.g.s, l.g.branchId, l.g.book, day))) return;
      }
      const nextCategory = category ?? x.category;
      //  وبابٌ متقاعد لا يُحمل إلى ما بعد يوم القطع (§4.dj) — يُغيَّر بابُه معه إلى «رواتب وإيجار».
      if (day !== undefined && day >= RESERVES_START && RETIRED_EXPENSE_CATEGORIES.includes(nextCategory)) {
        return res.status(400).json({ error: RETIRED_CATEGORY_ERROR });
      }
      //  بابُ قاصةٍ لا يُكتب قبل يوم بدايتها — بابُه الجديد أو يومُه الجديد.
      if (((category && category !== x.category) || day !== undefined)
        && !(await reserveDayOk(res, l.g.branchId, l.g.book, nextCategory, day ?? String(x.expenseDate)))) return;
      const nextNote = note !== undefined ? note : x.description;
      if (nextCategory === "other" && !nextNote) return res.status(400).json({ error: "عند اختيار «أخرى» اكتب ما هو المصروف في الملاحظات" });
      const row = await store.updateExpenseRow(x.id, {
        ...(amount !== undefined ? { amount } : {}),
        ...(note !== undefined ? { description: note, ...(nextCategory === "other" ? { subcategory: note } : {}) } : {}),
        ...(category ? { category } : {}),
        ...(day !== undefined ? { expenseDate: day } : {}),
      }, l.g.s.userId ?? null);
      await audit(req, l.g.s, { entityType: "expense", entityId: x.id, action: "update", branchId: l.g.branchId,
        oldValues: x, newValues: row, notes: day !== undefined ? `من دفتر القاصة — نُقل من ${x.expenseDate} إلى ${day}` : "من دفتر القاصة" });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  app.delete("/api/cash-book/rows/:source/:id", isAuthenticated, async (req: Req, res) => {
    const l = await loadRow(req, res);
    if (!l) return;
    try {
      if (l.source === "entry") {
        if (l.entry.kind === "custody_return") return res.status(400).json({ error: "سطرُ تسويةٍ مع المستشفى — احذف التسوية من «قاصة ذمة المستشفى»" });
        const row = l.entry.kind === "custody_out"
          ? await custody.deleteCustodyOut(l.entry, l.g.s.userId ?? null)
          : await store.deleteEntry(l.entry.id, l.g.s.userId ?? null);
        await audit(req, l.g.s, { entityType: "cash_book_entry", entityId: l.entry.id, action: "delete", branchId: l.g.branchId,
          oldValues: l.entry, newValues: row });
        return res.json({ success: true });
      }
      if (isAutoHospitalRow(l.expense)) return res.status(400).json({ error: HOSPITAL_AUTO_ERROR });
      await audit(req, l.g.s, { entityType: "expense", entityId: l.expense.id, action: "delete", branchId: l.g.branchId,
        oldValues: l.expense, notes: "من دفتر القاصة" });
      await store.deleteExpenseRow(l.expense.id, l.g.s.userId ?? null);
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // ---- قاصةُ ذمّة المستشفى — ذي قار (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd) -------------------------------------
  //  للمحاسب والمسؤول ومدير الفرع (بوّابة الدفتر نفسُها)، واليومُ بقاعدة الكتابة نفسِها (اليومُ نفسُه، والماضي للمسؤول).
  async function custodyGate(req: Req, res: any, branchRaw: unknown, bookRaw: unknown, day: unknown) {
    const g = await gate(req, res, branchRaw, bookRaw);
    if (!g) return null;
    if (!isYmd(day)) { res.status(400).json({ error: "التاريخ غير صالح" }); return null; }
    if (!custodyApplies(g.config, day)) { res.status(400).json({ error: `قاصة ذمة المستشفى لفرع ذي قار من ${HOSPITAL_CUSTODY_START}` }); return null; }
    return g;
  }

  /** «نهاية الوارد» — من قاصة المركز إلى قاصة الذمّة، لا يتجاوز وارد اليوم الذي لم يُرسَل. */
  app.post("/api/cash-book/custody/send", isAuthenticated, async (req: Req, res) => {
    const day = req.body?.date;
    const g = await custodyGate(req, res, req.body?.branchId, req.body?.book, day);
    if (!g) return;
    const amount = parseAmount(req.body?.amount);
    if (amount === null) return res.status(400).json({ error: "اكتب المبلغ رقماً صحيحاً أكبر من صفر" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : null;
    if (!(await dayOpen(res, g.s, g.branchId, g.book, day))) return;
    try {
      const row: any = await custody.sendToCustody({ branchId: g.branchId, book: g.book, day, amount, note, userId: g.s.userId ?? null });
      await audit(req, g.s, { entityType: "cash_book_entry", entityId: row.id, action: "create", branchId: g.branchId, newValues: row,
        notes: "نهاية الوارد — إرسال إلى قاصة ذمة المستشفى" });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  /** معاينةُ التسوية: ما أُرسل في الأيّام المؤشَّرة، والتسويةُ المتداخلة، ورصيدُ الذمّة. */
  app.get("/api/cash-book/custody/preview", isAuthenticated, async (req: Req, res) => {
    const day = req.query.date;
    const g = await custodyGate(req, res, req.query.branchId, req.query.book, day);
    if (!g) return;
    const from = req.query.from, to = req.query.to;
    if (!isYmd(from) || !isYmd(to) || from > to) return res.status(400).json({ error: "اختر أيّام التسوية" });
    try { res.json(await custody.previewSettlement(g.branchId, g.config, g.book, from, to, String(day))); } catch (e) { fail(res, e); }
  });

  app.get("/api/cash-book/custody/settlements", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.query.branchId, req.query.book);
    if (!g) return;
    try { res.json(await custody.listSettlements(g.branchId, g.book)); } catch (e) { fail(res, e); }
  });

  /** **التسوية مع المستشفى** — الرقمان والأيّامُ المؤشَّرة، ويومُها يومُ الورقة. والتنبيهاتُ الحمراء في الردّ لا تمنع. */
  app.post("/api/cash-book/custody/settlements", isAuthenticated, async (req: Req, res) => {
    const day = req.body?.date;
    const g = await custodyGate(req, res, req.body?.branchId, req.body?.book, day);
    if (!g) return;
    const from = req.body?.from, to = req.body?.to;
    if (!isYmd(from) || !isYmd(to)) return res.status(400).json({ error: "اختر أيّام التسوية (من — إلى)" });
    const received = parseNonNegativeAmount(req.body?.received);
    const share = parseNonNegativeAmount(req.body?.share);
    const refundShare = parseNonNegativeAmount(req.body?.refundShare);
    if (received === null || share === null || refundShare === null) return res.status(400).json({ error: "اكتب المبالغ أرقاماً صحيحة (الصفرُ مقبول)" });
    const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : null;
    if (!(await dayOpen(res, g.s, g.branchId, g.book, day))) return;
    try {
      const row = await custody.createSettlement({
        branchId: g.branchId, book: g.book, settledOn: day, fromDay: from, toDay: to, received, share, refundShare, note,
        userId: g.s.userId ?? null, userName: g.s.displayName ?? null,
      });
      await audit(req, g.s, { entityType: "hospital_custody_settlement", entityId: row.id, action: "create", branchId: g.branchId, newValues: row,
        notes: row.warnings.length ? `تسوية مع المستشفى — تنبيه: ${row.warnings.map((w) => w.text).join(" · ")}` : "تسوية مع المستشفى" });
      res.json(row);
    } catch (e) { fail(res, e); }
  });

  /** حذفُ تسوية — للمسؤول وحده، كتصحيح أيّ سطرٍ في الدفتر. يعود مبلغُها إلى الذمّة. */
  app.delete("/api/cash-book/custody/settlements/:id", isAuthenticated, async (req: Req, res) => {
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ error: "تسوية غير صالحة" });
    if (!sessionOf(req)?.isAdmin) return res.status(403).json({ error: "حذفُ التسوية للمسؤول وحده" });
    const cur = await custody.getSettlement(id);
    if (!cur) return res.status(404).json({ error: "التسوية غير موجودة" });
    const g = await gate(req, res, cur.branchId, cur.book);
    if (!g) return;
    try {
      await custody.deleteSettlement(id, g.s.userId ?? null);
      await audit(req, g.s, { entityType: "hospital_custody_settlement", entityId: id, action: "delete", branchId: g.branchId, oldValues: cur,
        notes: "حذف تسوية مع المستشفى — عاد مبلغُها إلى قاصة الذمّة" });
      res.json({ success: true });
    } catch (e) { fail(res, e); }
  });

  // ---- طلبُ تغيير رقمٍ في الذمّة (§4.jd التكملة ٤، ترحيل 251) — مديرُ الفرع ثمّ المسؤول ------------------------------
  const actorOf = (req: Req, s: any): custodyChanges.Actor => ({
    userId: s?.userId ?? null, name: s?.displayName ?? null, isAdmin: Boolean(s?.isAdmin),
    isManager: isBranchManagerSession(s), branches: accessibleBranchesFor(req as any) ?? [],
  });

  /** الإرسالاتُ الأخيرة إلى الذمّة — لسجلّ المربّع. */
  app.get("/api/cash-book/custody/sends", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.query.branchId, req.query.book);
    if (!g) return;
    try { res.json(await custody.listSends(g.branchId, g.book)); } catch (e) { fail(res, e); }
  });

  app.get("/api/cash-book/custody/change-requests", isAuthenticated, async (req: Req, res) => {
    const g = await gate(req, res, req.query.branchId, req.query.book);
    if (!g) return;
    try { res.json(await custodyChanges.listOpen(g.branchId, g.book, actorOf(req, g.s))); } catch (e) { fail(res, e); }
  });

  /** طلبُ التغيير (أو تنفيذُه المباشر للمسؤول) — بعد «فهمت» في الواجهة. */
  app.post("/api/cash-book/custody/change-requests", isAuthenticated, async (req: Req, res) => {
    try {
      const type = req.body?.targetType;
      //  «نهاية الوارد» ليومٍ فات (§4.jd التكملة ٥): الدفترُ من الجسم، ولا سطرَ قبله.
      const t = type === "late_send" ? { branchId: req.body?.branchId, book: req.body?.book }
        : await custodyChanges.loadTarget(type === "send" ? "send" : "settlement", Number(req.body?.targetId));
      const g = await gate(req, res, t.branchId, t.book);
      if (!g) return;
      res.json(await custodyChanges.requestChange(actorOf(req, g.s), req.body ?? {}));
    } catch (e) { fail(res, e); }
  });

  app.post("/api/cash-book/custody/change-requests/:id/:decision", isAuthenticated, async (req: Req, res) => {
    const id = parseInt(req.params.id);
    const decision = req.params.decision;
    if (Number.isNaN(id) || (decision !== "approve" && decision !== "reject")) return res.status(400).json({ error: "طلب غير صالح" });
    try {
      const cur = (await custodyChanges.listOpenById(id));
      if (!cur) return res.status(404).json({ error: "الطلب غير موجود" });
      const g = await gate(req, res, cur.branchId, cur.book);
      if (!g) return;
      res.json(await custodyChanges.decideChange(actorOf(req, g.s), id, decision === "approve", req.body?.note));
    } catch (e) { fail(res, e); }
  });

  //  قاصةُ الدكتور (§4.cb) — نقاطُها للمسؤول وحده.
  registerDrBoxRoutes(app, isAuthenticated);
}
