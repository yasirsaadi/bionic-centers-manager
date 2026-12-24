// **طلبُ تغيير رقمٍ في قاصة ذمّة المستشفى** (قرارُ المالك ٢٠٢٦-١٢-٢٤ «أعتمد القاعدتين»، §4.jd التكملة ٤، ترحيل 251).
//
// المحاسبُ يطلب تغييرَ مبلغ «نهاية الوارد» أو أرقام تسويةٍ بسببٍ مكتوب، بعد أن يرى أثرَه ويضغط «فهمت» (في الواجهة).
// • **مرحلتان**: مديرُ الفرع (`manager`) ثمّ المسؤول (`admin`) — ولا يتغيّر رقمٌ قبل اعتماد المسؤول. طلبُ مدير الفرع، أو فرعٌ لا مديرَ فيه
//   غيرُ الطالب، يبدأ عند المسؤول. والمسؤولُ نفسُه يغيّر مباشرةً (صفٌّ معتمَد للسجلّ).
// • **خارجَ تحويل الاعتماد المتأخّر** (§4.jy) عمداً: مديرُ الفرع خطوةٌ إلزامية هنا من البداية، فلا يُنفَّذ طلبٌ باعتماد شخصٍ واحد.
// • **التنفيذ** بكاتبَي الذمّة (`changeSendAmountTx` · `changeSettlementNumbersTx` · `sendToCustodyTx`) بأرقام لحظة الطلب، في معاملة إغلاق الطلب
//   نفسِها بعد قفل صفّه: تغيّرت ⟵ ٤٠٩ والطلبُ باقٍ عند المسؤول.
// • طلبٌ مفتوحٌ واحد لكلّ هدف (`uq_ccr_open_target`). والتنبيهات: المديرُ `approval_escalated` موجَّهاً، والمسؤولُ `money_correction_pending`،
//   والطالبُ `hospital_delivery_decided` — أنواعٌ قائمة بنصٍّ يقول ما هو، بلا نوعٍ جديد.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { logAudit } from "../accounting/ledger";
import { enqueueStaffEvent } from "../staff_telegram/outbox";
import { activeManagers, managersFor } from "../approval_escalation/store";
import { CashBookError, branchConfigOf, getOpening } from "../cash_book/store";
import { baghdadTodayYmd } from "@shared/visit_date";
import * as custody from "./store";
import {
  CUSTODY_CHANGE_REASON_MIN, CUSTODY_CHANGE_STAGE_LABELS, custodyChangeLines, custodyChangeImpact, custodyApplies, custodySendable,
  custodySendExceeds, lateSendTargetId, lateSendDayOf, HOSPITAL_CUSTODY_START,
  type CustodyChangeStage, type CustodyChangeTarget,
} from "@shared/hospital_custody";
import type { CashBook } from "@shared/cash_book";

export interface Actor { userId: number | null; name: string | null; isAdmin: boolean; isManager: boolean; branches: number[] }

export interface ChangeRequestRow {
  id: number; branchId: number; book: CashBook; targetType: CustodyChangeTarget; targetId: number;
  beforeValues: any; afterValues: any; reason: string; stage: CustodyChangeStage;
  requestedBy: number | null; requestedByName: string | null; requestedAt: string;
  managerBy: number | null; managerByName: string | null; managerAt: string | null; managerNote: string | null;
  decidedBy: number | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; resultId: number | null;
}
const SELECT = sql`
  SELECT id, branch_id AS "branchId", book, target_type AS "targetType", target_id AS "targetId",
         before_values AS "beforeValues", after_values AS "afterValues", reason, stage,
         requested_by AS "requestedBy", requested_by_name AS "requestedByName", requested_at AS "requestedAt",
         manager_by AS "managerBy", manager_by_name AS "managerByName", manager_at AS "managerAt", manager_note AS "managerNote",
         decided_by AS "decidedBy", decided_by_name AS "decidedByName", decided_at AS "decidedAt", decision_note AS "decisionNote",
         result_id AS "resultId"
    FROM custody_change_requests`;

export async function listOpenById(id: number) { return await one(id); }

async function one(id: number, ex: any = db): Promise<ChangeRequestRow | null> {
  const r = await ex.execute(sql`${SELECT} WHERE id = ${id}`);
  return (r.rows as any[])[0] ?? null;
}

/** **«نهاية الوارد» ليومٍ فات** (§4.jd التكملة ٥): يومٌ قبل اليوم، من بداية الذمّة والدفتر، وله واردٌ لم يُرسَل يتّسع للمبلغ.
 *  يُفحص عند الطلب وعند التنفيذ (`sendToCustody` يعيد الفحص تحت القفل) — فما أُرسل بينهما يردّه ٤٠٩. */
export async function lateSendContext(branchId: number, book: CashBook, day: unknown) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new CashBookError(400, "اختر اليوم");
  const b = await branchConfigOf(branchId);
  if (!b || !custodyApplies(b.config, day)) throw new CashBookError(400, `قاصة ذمة المستشفى لفرع ذي قار من ${HOSPITAL_CUSTODY_START}`);
  if (day >= baghdadTodayYmd()) throw new CashBookError(400, "وارد اليوم يُرسَل من «نهاية الوارد» مباشرةً — هذا الطلب ليومٍ فات");
  const opening = await getOpening(branchId, book);
  if (!opening || day < opening.openingDate) throw new CashBookError(400, "هذا اليوم قبل بداية الدفتر");
  const { income } = await custody.dayCustodyIncome(branchId, b.config, book, day);
  const sent = await custody.sentOnDay(branchId, book, day);
  return { day, income, sent, sendable: custodySendable(income, sent) };
}

/** الهدفُ وأرقامُه الآن ويومُه — أو ٤٠٤. */
export async function loadTarget(type: CustodyChangeTarget, id: number) {
  if (type === "send") {
    const e = await custody.getCustodyOut(id);
    if (!e) throw new CashBookError(404, "سطر «نهاية الوارد» غير موجود");
    return { branchId: e.branchId, book: e.book, day: e.day, before: { amount: Number(e.amount) } };
  }
  const s = await custody.getSettlement(id);
  if (!s) throw new CashBookError(404, "التسوية غير موجودة");
  return { branchId: s.branchId, book: s.book, day: s.settledOn, before: custody.settlementNumbersOf(s) };
}

function parseAfter(type: CustodyChangeTarget, raw: any) {
  const n = (v: any) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN);
  if (type === "send") {
    const amount = n(raw?.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new CashBookError(400, "اكتب المبلغ الجديد رقماً صحيحاً أكبر من صفر");
    return { amount };
  }
  const v = { received: n(raw?.received), share: n(raw?.share), refundShare: n(raw?.refundShare) };
  if (![v.received, v.share, v.refundShare].every((x) => Number.isInteger(x) && x >= 0)) throw new CashBookError(400, "اكتب المبالغ أرقاماً صحيحة (الصفرُ مقبول)");
  if (v.received + v.share + v.refundShare <= 0) throw new CashBookError(400, "اكتب المبلغ المستلم أو نسبة المستشفى أو مستحقّ الاسترجاع");
  return v;
}

//  بالحقول لا بنصّ JSON — `jsonb` يعيد ترتيب المفاتيح.
const sameNumbers = (a: any, b: any) => Object.keys(b).every((k) => Number(a[k]) === Number(b[k])) && Object.keys(a).length === Object.keys(b).length;

/** التنفيذ — بأرقام لحظة الطلب، **داخل معاملة المُستدعي** فيُكتب مع إغلاق الطلب ذرّةً واحدة (مراجعةُ Codex على #977 و#978).
 *  يُرجع رقمَ الهدف بعده (التسويةُ الجديدة تحمل رقماً جديداً)، والقيودُ المحاسبية إلى `after` بعد التثبيت. */
async function execute(tx: any, r: Pick<ChangeRequestRow, "id" | "targetType" | "targetId" | "beforeValues" | "afterValues"> & { branchId: number; book: CashBook },
  actor: Actor, label: string, after: custody.AfterCommit): Promise<number> {
  if (r.targetType === "late_send") {
    const row: any = await custody.sendToCustodyTx(tx, {
      branchId: r.branchId, book: r.book, day: String(r.afterValues.day), amount: Number(r.afterValues.amount), note: label.slice(0, 500), userId: actor.userId,
    });
    return Number(row.id);
  }
  if (r.targetType === "send") {
    await custody.changeSendAmountTx(tx, r.targetId, Number(r.beforeValues.amount), Number(r.afterValues.amount));
    return r.targetId;
  }
  return await custody.changeSettlementNumbersTx(tx, r.targetId, r.beforeValues, r.afterValues, { userId: actor.userId, label }, after);
}

const branchName = async (id: number) => ((await db.execute(sql`SELECT name FROM branches WHERE id = ${id}`)).rows as any[])[0]?.name ?? `#${id}`;
const targetLabel = (t: CustodyChangeTarget, id: number) =>
  t === "send" ? `«نهاية الوارد» رقم ${id}` : t === "late_send" ? `«نهاية الوارد» ليوم ${lateSendDayOf(id).split("-").reverse().join("/")}` : `التسوية رقم ${id}`;
const linkFor = (r: { branchId: number; book: string }) => `/cash-book?branchId=${r.branchId}&book=${r.book}`;

async function notifyStage(r: ChangeRequestRow, managerIds: number[]) {
  const what = r.targetType === "late_send" ? "طلب إرسال وارد يومٍ فات إلى قاصة ذمة المستشفى" : "طلب تغيير رقمٍ في قاصة ذمة المستشفى";
  const head = r.stage === "manager" ? `${what} ينتظر اعتمادك (ثمّ المسؤول)` : `${what} ينتظر اعتمادك`;
  const text = [
    `🏥 ${head} — فرع ${await branchName(r.branchId)}`,
    `${targetLabel(r.targetType, r.targetId)} — من ${r.requestedByName ?? "—"}`,
    ...custodyChangeLines(r.targetType, r.beforeValues, r.afterValues),
    `السبب: ${r.reason}`,
    r.managerByName ? `اعتمده مدير الفرع: ${r.managerByName}${r.managerNote ? ` — ${r.managerNote}` : ""}` : "",
  ].filter(Boolean).join("\n");
  if (r.stage === "manager") {
    await enqueueStaffEvent(null, { event: "approval_escalated", targetUserIds: managerIds, branchId: r.branchId, text, linkPath: linkFor(r) });
  } else {
    await enqueueStaffEvent(null, { event: "money_correction_pending", excludeUserId: r.requestedBy ?? null, text, linkPath: linkFor(r) });
  }
}

async function notifyDecided(r: ChangeRequestRow) {
  if (!r.requestedBy) return;
  const ok = r.stage === "approved";
  await enqueueStaffEvent(null, {
    event: "hospital_delivery_decided", targetUserIds: [r.requestedBy],
    text: [
      ok ? `✅ اعتُمد طلبُك #${r.id}: ${targetLabel(r.targetType, r.targetId)} — ونُفّذ` : `❌ رُفض طلبُك #${r.id}: ${targetLabel(r.targetType, r.targetId)} — لم يتغيّر شيء`,
      ...custodyChangeLines(r.targetType, r.beforeValues, r.afterValues),
      !ok && (r.decisionNote || r.managerNote) ? `السبب: ${r.decisionNote ?? r.managerNote}` : "",
    ].filter(Boolean).join("\n"),
    linkPath: linkFor(r),
  });
}

/** **طلبٌ جديد** — أو تنفيذٌ مباشر للمسؤول. */
export async function requestChange(actor: Actor, p: {
  targetType: unknown; targetId?: unknown; after: unknown; reason: unknown; branchId?: unknown; book?: unknown; day?: unknown;
}) {
  const type = p.targetType === "send" || p.targetType === "settlement" || p.targetType === "late_send" ? p.targetType : null;
  if (!type) throw new CashBookError(400, "اختر السطر أو التسوية");
  const reason = typeof p.reason === "string" ? p.reason.trim().slice(0, 1000) : "";
  if (reason.length < CUSTODY_CHANGE_REASON_MIN) throw new CashBookError(400, type === "late_send" ? "اكتب سبب الإرسال المتأخّر" : "اكتب سبب التغيير");
  let targetId: number;
  let t: { branchId: number; book: CashBook; day: string; before: any };
  let after0: any;
  if (type === "late_send") {
    const branchId = Number(p.branchId), book = p.book === "devices" || p.book === "physio" ? p.book : null;
    if (!Number.isInteger(branchId) || !book) throw new CashBookError(400, "اختر الدفتر");
    const c = await lateSendContext(branchId, book, p.day);
    const amount = (parseAfter("send", p.after) as { amount: number }).amount;
    if (amount > c.sendable) throw new CashBookError(409, custodySendExceeds(c.sendable));
    targetId = lateSendTargetId(c.day);
    t = { branchId, book, day: c.day, before: { day: c.day, income: c.income, sent: c.sent } };
    after0 = { day: c.day, amount };
  } else {
    targetId = Number(p.targetId);
    if (!Number.isInteger(targetId) || targetId <= 0) throw new CashBookError(400, "اختر السطر أو التسوية");
    t = await loadTarget(type, targetId);
    after0 = parseAfter(type, p.after);
    if (sameNumbers(after0, t.before)) throw new CashBookError(400, "الأرقام الجديدة هي نفسُها — لا تغيير");
  }
  if (!actor.isAdmin && !actor.branches.includes(t.branchId)) throw new CashBookError(403, "ليس من فروعك");
  const audit = (id: number, action: string, notes: string, newValues: any) => logAudit({
    entityType: "custody_change_request", entityId: id, action, userId: actor.userId, userName: actor.name, branchId: t.branchId,
    oldValues: { targetType: type, targetId, ...t.before }, newValues, notes,
  });

  //  المسؤولُ يغيّر مباشرةً — وإرسالُ وارد يومٍ فات لمدير الفرع مباشرةً أيضاً (طلبُ المالك ٢٠٢٦-١٢-٢٤ «افتحه لمدير الفرع ليعمله»)،
  //  بعد التنبيه و«فهمت» في الواجهة. وتغييرُ الأرقام القائمة لمدير الفرع يبقى طلباً يعتمده المسؤول.
  const direct = actor.isAdmin || (type === "late_send" && actor.isManager);
  if (direct) {
    //  صفٌّ معتمَد للسجلّ بعد أن ينجح التنفيذ.
    const who = actor.isAdmin ? "المسؤول" : "مدير الفرع";
    const label = type === "late_send" ? `إرسالٌ متأخّر من ${who} (${actor.name ?? "—"}): ${reason}` : `تغيير المسؤول (${actor.name ?? "—"}): ${reason}`;
    const after: custody.AfterCommit = [];
    const { id, resultId } = await db.transaction(async (tx: any) => {
      const resultId = await execute(tx, { id: 0, targetType: type, targetId, beforeValues: t.before, afterValues: after0, branchId: t.branchId, book: t.book }, actor, label, after);
      const r = await tx.execute(sql`
        INSERT INTO custody_change_requests (branch_id, book, target_type, target_id, before_values, after_values, reason, stage,
               requested_by, requested_by_name, decided_by, decided_by_name, decided_at, decision_note, result_id)
        VALUES (${t.branchId}, ${t.book}, ${type}, ${targetId}, ${JSON.stringify(t.before)}::jsonb, ${JSON.stringify(after0)}::jsonb, ${reason}, 'approved',
                ${actor.userId}, ${actor.name}, ${actor.userId}, ${actor.name}, now(), ${`تنفيذٌ مباشر من ${who}`}, ${resultId}) RETURNING id`);
      return { id: Number((r.rows as any[])[0].id), resultId };
    });
    await custody.runAfterCommit(after);
    await audit(id, "update", `${type === "late_send" ? "" : "تغيير "}${targetLabel(type, targetId)} مباشرةً من ${who} — ${custodyChangeLines(type, t.before, after0).join(" · ")} — السبب: ${reason}`, { ...after0, resultId });
    return { ...(await one(id))!, executed: true };
  }

  //  مديرُ الفرع يطلب فيكفيه المسؤول؛ وغيرُه يمرّ بمدير الفرع أوّلاً — إلّا فرعاً لا مديرَ فيه غيرُ الطالب.
  const managers = managersFor(await activeManagers(), t.branchId, actor.userId);
  const stage: CustodyChangeStage = actor.isManager || managers.length === 0 ? "admin" : "manager";
  const note = actor.isManager ? null : managers.length === 0 ? "لا مدير فرعٍ غيرُ الطالب — إلى المسؤول مباشرةً" : null;
  let id: number;
  try {
    const r = await db.execute(sql`
      INSERT INTO custody_change_requests (branch_id, book, target_type, target_id, before_values, after_values, reason, stage,
             requested_by, requested_by_name, manager_note)
      VALUES (${t.branchId}, ${t.book}, ${type}, ${targetId}, ${JSON.stringify(t.before)}::jsonb, ${JSON.stringify(after0)}::jsonb, ${reason}, ${stage},
              ${actor.userId}, ${actor.name}, ${note}) RETURNING id`);
    id = Number((r.rows as any[])[0].id);
  } catch (e: any) {
    if (String(e?.code) === "23505") throw new CashBookError(409, type === "late_send" ? "لهذا اليوم طلبُ إرسالٍ مفتوح — انتظر قراره" : "على هذا الرقم طلبُ تغييرٍ مفتوح — انتظر قراره");
    throw e;
  }
  await audit(id, "request", `طلب تغيير ${targetLabel(type, targetId)} — ${custodyChangeLines(type, t.before, after0).join(" · ")} — السبب: ${reason} — ${CUSTODY_CHANGE_STAGE_LABELS[stage]}`, { ...after0, stage });
  const row = (await one(id))!;
  await notifyStage(row, managers.map((m) => m.id)).catch((e) => console.error("[custody-change] notify failed:", e));
  return { ...row, executed: false };
}

/** مَن يقرّر الطلبَ الآن؟ — المديرُ في مرحلته (فرعُه، وليس طلبَه)، والمسؤولُ في مرحلته (ويرفض في أيّ مرحلة). */
export function decideRights(r: ChangeRequestRow, actor: Actor): { approve: boolean; reject: boolean } {
  if (r.stage === "manager") {
    const mgr = actor.isManager && !actor.isAdmin && actor.branches.includes(r.branchId) && r.requestedBy !== actor.userId;
    return { approve: mgr, reject: mgr || actor.isAdmin };
  }
  if (r.stage === "admin") return { approve: actor.isAdmin, reject: actor.isAdmin };
  return { approve: false, reject: false };
}

/** **القرار** — المديرُ ينقله إلى المسؤول، والمسؤولُ ينفّذ. والرفضُ يُغلقه بسببه. */
export async function decideChange(actor: Actor, id: number, approve: boolean, noteRaw: unknown) {
  const r = await one(id);
  if (!r) throw new CashBookError(404, "الطلب غير موجود");
  if (r.stage !== "manager" && r.stage !== "admin") throw new CashBookError(409, "أُغلق هذا الطلب — حدّث الصفحة");
  const rights = decideRights(r, actor);
  const note = typeof noteRaw === "string" && noteRaw.trim() ? noteRaw.trim().slice(0, 1000) : null;
  if (approve ? !rights.approve : !rights.reject) {
    if (r.stage === "manager" && actor.isAdmin && approve) throw new CashBookError(403, "يعتمده مدير الفرع أوّلاً ثمّ المسؤول");
    if (r.requestedBy === actor.userId) throw new CashBookError(403, "هذا طلبُك — لا تعتمده بنفسك");
    throw new CashBookError(403, r.stage === "manager" ? "ينتظر اعتماد مدير الفرع" : "ينتظر اعتماد المسؤول");
  }
  if (!approve && (!note || note.length < 3)) throw new CashBookError(400, "اكتب سبب الرفض");
  const audit = (action: string, notes: string) => logAudit({
    entityType: "custody_change_request", entityId: id, action, userId: actor.userId, userName: actor.name, branchId: r.branchId,
    oldValues: { stage: r.stage }, newValues: { approve, note }, notes,
  });

  if (!approve) {
    const u = await db.execute(sql`
      UPDATE custody_change_requests SET stage = 'rejected', decided_by = ${actor.userId}, decided_by_name = ${actor.name}, decided_at = now(),
             decision_note = ${note} WHERE id = ${id} AND stage = ${r.stage} RETURNING id`);
    if (!(u.rows as any[]).length) throw new CashBookError(409, "أُغلق هذا الطلب — حدّث الصفحة");
    await audit("reject", `رفض طلب تغيير ${targetLabel(r.targetType, r.targetId)} — ${note}`);
    const row = (await one(id))!;
    await notifyDecided(row).catch(() => undefined);
    return row;
  }

  if (r.stage === "manager") {
    const u = await db.execute(sql`
      UPDATE custody_change_requests SET stage = 'admin', manager_by = ${actor.userId}, manager_by_name = ${actor.name}, manager_at = now(),
             manager_note = ${note} WHERE id = ${id} AND stage = 'manager' RETURNING id`);
    if (!(u.rows as any[]).length) throw new CashBookError(409, "أُغلق هذا الطلب — حدّث الصفحة");
    await audit("approve", `اعتماد مدير الفرع لطلب تغيير ${targetLabel(r.targetType, r.targetId)} — إلى المسؤول${note ? ` — ${note}` : ""}`);
    const row = (await one(id))!;
    await notifyStage(row, []).catch((e) => console.error("[custody-change] notify failed:", e));
    return row;
  }

  //  المسؤول: التنفيذ أوّلاً (بأرقام الطلب)، ثمّ يُغلق الطلب — والانحرافُ ٤٠٩ والطلبُ باقٍ عنده.
  const label = `اعتماد طلب #${id} (من ${r.requestedByName ?? "—"}${r.managerByName ? `، ومدير الفرع ${r.managerByName}` : ""}): ${r.reason}`;
  //  ذرّةٌ واحدة: قفلُ صفّ الطلب وإعادةُ فحص مرحلته، ثمّ التنفيذ، ثمّ إغلاقُه — فاعتمادان متزامنان لا ينفّذان مرّتين،
  //  ورفضٌ متزامن ينتظر القفل ثمّ لا يجد الطلبَ مفتوحاً (أو يسبق فلا يُنفَّذ شيء). مراجعةُ Codex على #977 و#978.
  const after: custody.AfterCommit = [];
  await db.transaction(async (tx: any) => {
    const locked = ((await tx.execute(sql`SELECT stage FROM custody_change_requests WHERE id = ${id} FOR UPDATE`)).rows as any[])[0];
    if (!locked || locked.stage !== "admin") throw new CashBookError(409, "أُغلق هذا الطلب — حدّث الصفحة");
    const resultId = await execute(tx, r, actor, label, after);
    await tx.execute(sql`
      UPDATE custody_change_requests SET stage = 'approved', decided_by = ${actor.userId}, decided_by_name = ${actor.name}, decided_at = now(),
             decision_note = ${note}, result_id = ${resultId} WHERE id = ${id} AND stage = 'admin'`);
  });
  await custody.runAfterCommit(after);
  await audit("approve", `اعتماد المسؤول ونُفّذ: ${targetLabel(r.targetType, r.targetId)} — ${custodyChangeLines(r.targetType, r.beforeValues, r.afterValues).join(" · ")}`);
  const row = (await one(id))!;
  await notifyDecided(row).catch(() => undefined);
  return row;
}

/** الطلباتُ المفتوحة لدفتر — ومعها حقُّ القارئ في القرار وأثرُ التغيير. */
export async function listOpen(branchId: number, book: CashBook, actor: Actor) {
  const r = await db.execute(sql`${SELECT} WHERE branch_id = ${branchId} AND book = ${book} AND stage IN ('manager', 'admin') ORDER BY id`);
  const list = r.rows as unknown as ChangeRequestRow[];
  const out = [];
  for (const x of list) {
    const day = x.targetType === "late_send" ? String(x.afterValues.day)
      : x.targetType === "send" ? (await custody.getCustodyOut(x.targetId))?.day : (await custody.getSettlement(x.targetId))?.settledOn;
    out.push({
      ...x, stageLabel: CUSTODY_CHANGE_STAGE_LABELS[x.stage], rights: decideRights(x, actor),
      lines: custodyChangeLines(x.targetType, x.beforeValues, x.afterValues),
      impact: day ? custodyChangeImpact(x.targetType, x.beforeValues, x.afterValues, day) : [],
    });
  }
  return out;
}
