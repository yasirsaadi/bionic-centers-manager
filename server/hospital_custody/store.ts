// **قاصةُ ذمّة المستشفى — ذي قار** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.jd) — طبقةُ البيانات. القواعدُ والنصوصُ في `shared/hospital_custody.ts`.
//
// • **الإرسال** («نهاية الوارد»): سطرُ `custody_out` في جدول الدفتر — لا يتجاوز واردَ يومه كاملاً (الدفعاتُ الموجبة + «وارد آخر»،
//   والاسترجاعُ لا يُطرح — يُدفع من رصيد قاصة المركز، التكملة ٢) ناقصاً ما أُرسل منه قبلُ، تحت قفل اليوم وقفل الذمّة.
// • **التسوية**: صفٌّ في `hospital_custody_settlements` ومعه في معاملةٍ واحدة سطرُ `custody_return` بمجموع الرقمين، ومصروفُ «نسبة المستشفى»
//   بالرقم الثاني (موسوماً `custody_settlement` فلا يمسّه مطابِقُ العزل)، وتسليمٌ معتمَد لمربّع «نسبة مستشفى العين» بالمبلغ نفسِه.
//   **لا تتجاوز رصيدَ الذمّة** ولا تتداخل أيّامُها مع تسويةٍ قائمة — والنسبةُ والفرقُ عمّا أُرسل تنبيهٌ لا منع.
import { sql } from "drizzle-orm";
import { db } from "../db";
import { expenses } from "@shared/schema";
import { createJournalForExpense, reverseJournalForSource } from "../accounting/auto_journal";
import { baghdadDayBounds } from "../storage";
import { BOOK_EXPENSE_SECTION, HOSPITAL_RATIO_CATEGORY, type BranchCashConfig, type CashBook } from "@shared/cash_book";
import {
  CUSTODY_SHARE_SUBCATEGORY, HOSPITAL_CUSTODY_START, custodyApplies, custodyBox, custodySendable, custodySendExceeds,
  custodySettlementNote, custodyShareNote, settlementWarnings, refundHospitalShare, refundOwed, refundShareExceeds, type RefundOwedItem,
} from "@shared/hospital_custody";
import { addDays, branchConfigOf, lockDay, CashBookError } from "../cash_book/store";

type Tx = { execute: (q: any) => Promise<any> };
async function rows<T = Record<string, any>>(ex: Tx, q: any): Promise<T[]> {
  const r = await ex.execute(q);
  return (r.rows ?? []) as T[];
}

/** قفلُ ذمّة الدفتر — الإرسالُ والتسويةُ وحذفُهما يتسلسلان عليه. */
export async function lockCustody(tx: Tx, branchId: number, book: CashBook) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`hospital_custody:${branchId}:${book}`}))`);
}

function bookSql(cfg: BranchCashConfig, book: CashBook) {
  if (cfg.books.length === 1) return sql`TRUE`;
  return book === "physio" ? sql`pc.case_type = 'physiotherapy'` : sql`(pc.case_type IS NULL OR pc.case_type <> 'physiotherapy')`;
}

/**
 * **واردُ اليوم كاملاً** — الدفعاتُ الموجبة + «وارد آخر»، **بلا طرح الاسترجاع** (قرارُ المالك ٢٠٢٦-١٢-٢٤، §4.jd التكملة ٢):
 * الواردُ كلُّه يذهب إلى ذمّة المستشفى، والمسترجعُ يُدفع من رصيد قاصة المركز يومَ دفعه (سطرُه في صادر الدفتر كما كان) —
 * فلا يُنقص ما يُرسَل. ومعه مجموعُ الاسترجاع للعرض وحده.
 */
export async function dayCustodyIncome(branchId: number, cfg: BranchCashConfig, book: CashBook, day: string, ex: Tx = db as any): Promise<{ income: number; refunds: number }> {
  const { start, endExclusive } = baghdadDayBounds(day, day);
  const [p] = await rows<{ pos: string; neg: string }>(ex, sql`
    SELECT COALESCE(SUM(p.amount) FILTER (WHERE p.amount > 0), 0)::bigint AS pos,
           COALESCE(-SUM(p.amount) FILTER (WHERE p.amount < 0), 0)::bigint AS neg
      FROM payments p
      JOIN patients pt ON pt.id = p.patient_id
      LEFT JOIN patient_cases pc ON pc.id = p.case_id
     WHERE p.branch_id = ${branchId} AND p.date >= ${start!.toISOString()} AND p.date < ${endExclusive!.toISOString()}
       AND pt.deleted_at IS NULL AND ${bookSql(cfg, book)}`);
  const [o] = await rows<{ t: string }>(ex, sql`
    SELECT COALESCE(SUM(amount), 0)::bigint AS t FROM cash_book_entries
     WHERE branch_id = ${branchId} AND book = ${book} AND kind = 'income_other' AND deleted_at IS NULL AND entry_date = ${day}`);
  return { income: Number(p?.pos ?? 0) + Number(o?.t ?? 0), refunds: Number(p?.neg ?? 0) };
}

async function sentSum(branchId: number, book: CashBook, from: string, toExclusive: string, ex: Tx = db as any): Promise<number> {
  if (from >= toExclusive) return 0;
  const [r] = await rows<{ t: string }>(ex, sql`
    SELECT COALESCE(SUM(amount), 0)::bigint AS t FROM cash_book_entries
     WHERE branch_id = ${branchId} AND book = ${book} AND kind = 'custody_out' AND deleted_at IS NULL
       AND entry_date >= ${from} AND entry_date < ${toExclusive}`);
  return Number(r?.t ?? 0);
}

async function settledSum(branchId: number, book: CashBook, from: string, toExclusive: string, ex: Tx = db as any): Promise<number> {
  if (from >= toExclusive) return 0;
  const [r] = await rows<{ t: string }>(ex, sql`
    SELECT COALESCE(SUM(received_amount + hospital_share), 0)::bigint AS t FROM hospital_custody_settlements
     WHERE branch_id = ${branchId} AND book = ${book} AND deleted_at IS NULL
       AND settled_on >= ${from} AND settled_on < ${toExclusive}`);
  return Number(r?.t ?? 0);
}

/** رصيدُ الذمّة في نهاية يوم — كلُّ ما أُرسل منذ البداية − كلُّ ما سُوّي. */
export async function custodyBalanceAt(branchId: number, book: CashBook, dayInclusive: string, ex: Tx = db as any): Promise<number> {
  const next = addDays(dayInclusive, 1);
  return (await sentSum(branchId, book, HOSPITAL_CUSTODY_START, next, ex)) - (await settledSum(branchId, book, HOSPITAL_CUSTODY_START, next, ex));
}

/** رصيدُ الذمّة الآن — كلُّ ما أُرسل وكلُّ ما سُوّي أيّاً كان يومُه (لحذف إرسالٍ لا يُنزل الذمّةَ تحت الصفر). */
async function custodyBalanceAll(branchId: number, book: CashBook, ex: Tx): Promise<number> {
  return (await sentSum(branchId, book, HOSPITAL_CUSTODY_START, "9999-12-31", ex)) - (await settledSum(branchId, book, HOSPITAL_CUSTODY_START, "9999-12-31", ex));
}

export interface SettlementRow {
  id: number; branchId: number; book: CashBook; settledOn: string; fromDay: string; toDay: string;
  receivedAmount: number; hospitalShare: number; refundShareReceived: number; sentInRange: number; pct: number | null; note: string | null;
  returnEntryId: number | null; shareExpenseId: number | null; deliveryId: number | null;
  createdBy: number | null; createdByName: string | null; createdAt: string;
}
const SELECT_SETTLEMENT = sql`
  SELECT id, branch_id AS "branchId", book, settled_on::text AS "settledOn", from_day::text AS "fromDay", to_day::text AS "toDay",
         received_amount AS "receivedAmount", hospital_share AS "hospitalShare",
         refund_share_received AS "refundShareReceived", sent_in_range AS "sentInRange", pct, note,
         return_entry_id AS "returnEntryId", share_expense_id AS "shareExpenseId", delivery_id AS "deliveryId",
         created_by AS "createdBy", created_by_name AS "createdByName", created_at AS "createdAt"
    FROM hospital_custody_settlements`;

//  تسويةُ مستحقّ الاسترجاع وحده لا تمسّ الذمّة — فلا تنبيهَ نسبةٍ ولا فرقٍ عمّا أُرسل.
const withWarnings = (s: SettlementRow) => ({
  ...s, warnings: s.receivedAmount + s.hospitalShare > 0
    ? settlementWarnings({ received: s.receivedAmount, share: s.hospitalShare, pct: s.pct, sentInRange: s.sentInRange }) : [],
});

export async function listSettlements(branchId: number, book: CashBook, limit = 200) {
  const list = await rows<SettlementRow>(db as any, sql`${SELECT_SETTLEMENT}
    WHERE branch_id = ${branchId} AND book = ${book} AND deleted_at IS NULL
    ORDER BY settled_on DESC, id DESC LIMIT ${Math.min(Math.max(limit, 1), 500)}`);
  return list.map(withWarnings);
}

export async function getSettlement(id: number): Promise<SettlementRow | null> {
  return (await rows<SettlementRow>(db as any, sql`${SELECT_SETTLEMENT} WHERE id = ${id} AND deleted_at IS NULL`))[0] ?? null;
}

/** ما أُرسل إلى الذمّة يوماً يوماً في أيّامٍ مؤشَّرة [from, to]. */
async function sentByDay(branchId: number, book: CashBook, from: string, to: string, ex: Tx = db as any) {
  return (await rows<{ day: string; sent: string }>(ex, sql`
    SELECT entry_date::text AS day, SUM(amount)::bigint AS sent FROM cash_book_entries
     WHERE branch_id = ${branchId} AND book = ${book} AND kind = 'custody_out' AND deleted_at IS NULL
       AND entry_date >= ${from} AND entry_date <= ${to}
     GROUP BY entry_date ORDER BY entry_date`)).map((r) => ({ day: r.day, sent: Number(r.sent) }));
}

/** التسويةُ القائمة التي تتداخل أيّامُها مع [from, to] — إن وُجدت. */
async function overlapping(branchId: number, book: CashBook, from: string, to: string, ex: Tx = db as any) {
  return (await rows<SettlementRow>(ex, sql`${SELECT_SETTLEMENT}
    WHERE branch_id = ${branchId} AND book = ${book} AND deleted_at IS NULL AND from_day <= ${to} AND ${from} <= to_day
      AND received_amount + hospital_share > 0
    ORDER BY from_day LIMIT 1`))[0] ?? null;
}

/** أيّامٌ أُرسل فيها إلى الذمّة ولم تدخل أيَّ تسوية بعد — ليعرف منتظر ما بقي على المستشفى. */
async function unsettledDays(branchId: number, book: CashBook, upTo: string) {
  return (await rows<{ day: string; sent: string }>(db as any, sql`
    SELECT e.entry_date::text AS day, SUM(e.amount)::bigint AS sent FROM cash_book_entries e
     WHERE e.branch_id = ${branchId} AND e.book = ${book} AND e.kind = 'custody_out' AND e.deleted_at IS NULL
       AND e.entry_date >= ${HOSPITAL_CUSTODY_START} AND e.entry_date <= ${upTo}
       AND NOT EXISTS (SELECT 1 FROM hospital_custody_settlements s
                        WHERE s.branch_id = e.branch_id AND s.book = e.book AND s.deleted_at IS NULL
                          AND s.received_amount + s.hospital_share > 0
                          AND e.entry_date BETWEEN s.from_day AND s.to_day)
     GROUP BY e.entry_date ORDER BY e.entry_date`)).map((r) => ({ day: r.day, sent: Number(r.sent) }));
}

/**
 * **استرجاعاتُ الدفتر التي على المستشفى نسبتُها** (ترحيل ٢٤٠): طلبٌ معتمَد بـ«يُطالَب المستشفى بنسبته»، دفعتُه في هذا الفرع
 * من يوم بدء الذمّة حتى نهاية `upTo`، وحالتُه في هذا الدفتر. والمريضُ في السلّة يبقى — المالُ خرج فعلاً.
 */
async function refundOwedItems(branchId: number, cfg: BranchCashConfig, book: CashBook, upTo: string, ex: Tx = db as any): Promise<RefundOwedItem[]> {
  const { start } = baghdadDayBounds(HOSPITAL_CUSTODY_START, HOSPITAL_CUSTODY_START);
  const { endExclusive } = baghdadDayBounds(upTo, upTo);
  const list = await rows<{ id: number; day: string; patient_id: number; name: string | null; code: string | null; amount: number }>(ex, sql`
    SELECT r.id, to_char(p.date AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') AS day, r.patient_id, pt.name, pt.patient_code AS code, r.amount
      FROM patient_refund_requests r
      JOIN payments p ON p.id = r.payment_id
      JOIN patients pt ON pt.id = r.patient_id
      LEFT JOIN patient_cases pc ON pc.id = r.case_id
     WHERE r.status = 'approved' AND r.deduct_hospital IS TRUE AND p.branch_id = ${branchId}
       AND p.date >= ${start!.toISOString()} AND p.date < ${endExclusive!.toISOString()} AND ${bookSql(cfg, book)}`);
  return list.map((r) => ({
    refundId: Number(r.id), day: r.day, patientId: Number(r.patient_id), patientName: r.name ?? "", patientCode: r.code ?? "",
    amount: Number(r.amount), share: refundHospitalShare(Number(r.amount), cfg.hospitalRatioPct),
  }));
}

async function refundCollectedSum(branchId: number, book: CashBook, upTo: string, ex: Tx = db as any): Promise<number> {
  const [r] = await rows<{ t: string }>(ex, sql`
    SELECT COALESCE(SUM(refund_share_received), 0)::bigint AS t FROM hospital_custody_settlements
     WHERE branch_id = ${branchId} AND book = ${book} AND deleted_at IS NULL AND settled_on <= ${upTo}`);
  return Number(r?.t ?? 0);
}

/** **«مستحقّ على المستشفى عن الاسترجاع»** حتى نهاية يوم — المجموعُ وما حُصّل وما بقي، واسمُ كلِّ مريضٍ بقي عليه شيء. */
export async function refundOwedAt(branchId: number, cfg: BranchCashConfig, book: CashBook, upTo: string, ex: Tx = db as any) {
  return refundOwed(await refundOwedItems(branchId, cfg, book, upTo, ex), await refundCollectedSum(branchId, book, upTo, ex));
}

/**
 * **مربّعُ «قاصة ذمة المستشفى» ليومٍ من دفتر** — ويومٌ قبل البداية أو فرعٌ بلا نسبة مستشفى: لا مربّع.
 * الباقي من أمس + ما أُرسل اليوم − ما سُوّي اليوم، وواردُ اليوم وما بقي منه يُرسَل، والأيّامُ التي لم يُتحاسب عليها بعد.
 */
export async function custodyBoxFor(branchId: number, cfg: BranchCashConfig, book: CashBook, day: string) {
  if (!custodyApplies(cfg, day)) return null;
  const next = addDays(day, 1);
  const prev = (await sentSum(branchId, book, HOSPITAL_CUSTODY_START, day)) - (await settledSum(branchId, book, HOSPITAL_CUSTODY_START, day));
  const sent = await sentSum(branchId, book, day, next);
  const settlements = (await rows<SettlementRow>(db as any, sql`${SELECT_SETTLEMENT}
    WHERE branch_id = ${branchId} AND book = ${book} AND deleted_at IS NULL AND settled_on = ${day} ORDER BY id`)).map(withWarnings);
  const settled = settlements.reduce((t, s) => t + s.receivedAmount + s.hospitalShare, 0);
  const { income: dayIncome, refunds: dayRefunds } = await dayCustodyIncome(branchId, cfg, book, day);
  return {
    start: HOSPITAL_CUSTODY_START, pct: cfg.hospitalRatioPct, ...custodyBox(prev, sent, settled),
    dayIncome, dayRefunds, sendable: custodySendable(dayIncome, sent), settlements, unsettled: await unsettledDays(branchId, book, day),
    refundOwed: await refundOwedAt(branchId, cfg, book, day),
  };
}

/** **«نهاية الوارد»** — يُرسَل مبلغٌ من قاصة المركز إلى قاصة الذمّة، لا يتجاوز وارد اليوم الذي لم يُرسَل. */
export async function sendToCustody(p: { branchId: number; book: CashBook; day: string; amount: number; note: string | null; userId: number | null }) {
  const b = await branchConfigOf(p.branchId);
  if (!b || !custodyApplies(b.config, p.day)) throw new CashBookError(400, `قاصة ذمة المستشفى لفرع ذي قار من ${HOSPITAL_CUSTODY_START}`);
  return await db.transaction(async (tx: any) => {
    await lockDay(tx, p.branchId, p.book, p.day);
    await lockCustody(tx, p.branchId, p.book);
    const { income } = await dayCustodyIncome(p.branchId, b.config, p.book, p.day, tx);
    const sent = await sentSum(p.branchId, p.book, p.day, addDays(p.day, 1), tx);
    const available = custodySendable(income, sent);
    if (p.amount > available) throw new CashBookError(409, custodySendExceeds(available));
    const [row] = await rows(tx, sql`
      INSERT INTO cash_book_entries (branch_id, book, entry_date, kind, amount, note, created_by)
      VALUES (${p.branchId}, ${p.book}, ${p.day}, 'custody_out', ${p.amount}, ${p.note}, ${p.userId}) RETURNING *`);
    return row;
  });
}

/** معاينةُ التسوية قبل الحفظ: ما أُرسل في الأيّام المؤشَّرة يوماً يوماً، والتسويةُ المتداخلة إن وُجدت، ورصيدُ الذمّة. */
export async function previewSettlement(branchId: number, cfg: BranchCashConfig, book: CashBook, from: string, to: string, settledOn: string) {
  const days = await sentByDay(branchId, book, from, to);
  return {
    refundOutstanding: (await refundOwedAt(branchId, cfg, book, settledOn)).outstanding,
    days, sentInRange: days.reduce((t, d) => t + d.sent, 0),
    overlap: await overlapping(branchId, book, from, to),
    balance: await custodyBalanceAt(branchId, book, settledOn),
  };
}

/**
 * **التسوية** — الرقمان والأيّامُ المؤشَّرة، ويومُها يومُ الورقة. في معاملةٍ واحدة: الصفُّ، وسطرُ العودة إلى قاصة المركز بمجموع الرقمين،
 * ومصروفُ نسبة المستشفى بالرقم الثاني، وتسليمٌ معتمَد للمربّع بالمبلغ نفسِه. والقيدُ المحاسبيّ للمصروف بعد المعاملة.
 */
export async function createSettlement(p: {
  branchId: number; book: CashBook; settledOn: string; fromDay: string; toDay: string;
  received: number; share: number; refundShare?: number; note: string | null; userId: number | null; userName: string | null;
}) {
  const refundShare = p.refundShare ?? 0;
  const b = await branchConfigOf(p.branchId);
  if (!b || !custodyApplies(b.config, p.settledOn)) throw new CashBookError(400, `قاصة ذمة المستشفى لفرع ذي قار من ${HOSPITAL_CUSTODY_START}`);
  if (p.fromDay < HOSPITAL_CUSTODY_START) throw new CashBookError(400, `أيّامُ التسوية من ${HOSPITAL_CUSTODY_START} فما بعد — وما قبله بالطريقة القديمة («تسليم للمستشفى»)`);
  if (p.fromDay > p.toDay) throw new CashBookError(400, "يومُ «من» بعد يوم «إلى»");
  if (p.toDay > p.settledOn) throw new CashBookError(400, "لا تُسوّى أيّامٌ بعد يوم التسوية");
  if (p.received + p.share + refundShare <= 0) throw new CashBookError(400, "اكتب المبلغ المستلم أو نسبة المستشفى أو مستحقّ الاسترجاع");
  const cfg = b.config;
  const section = BOOK_EXPENSE_SECTION[p.book];
  const out = await db.transaction(async (tx: any) => {
    await lockCustody(tx, p.branchId, p.book);
    await lockDay(tx, p.branchId, p.book, p.settledOn);
    //  تسويةٌ بمستحقّ الاسترجاع وحده لا تحجز أيّاماً — فلا تتعارض مع تسويةٍ للذمّة في أيّامها.
    const clash = p.received + p.share > 0 ? await overlapping(p.branchId, p.book, p.fromDay, p.toDay, tx) : null;
    if (clash) {
      throw new CashBookError(409, `هذه الأيّام أو بعضُها في التسوية رقم ${clash.id} (${clash.fromDay} إلى ${clash.toDay}) — لا تُسوّى مرّتين`);
    }
    const balance = await custodyBalanceAt(p.branchId, p.book, p.settledOn, tx);
    const total = p.received + p.share;
    if (total > balance) {
      throw new CashBookError(409, `مجموع التسوية ${total.toLocaleString("en-US")} أكبر من رصيد قاصة ذمة المستشفى (${balance.toLocaleString("en-US")})`);
    }
    if (refundShare > 0) {
      const owed = await refundOwedAt(p.branchId, cfg, p.book, p.settledOn, tx);
      if (refundShare > owed.outstanding) throw new CashBookError(409, refundShareExceeds(owed.outstanding));
    }
    const sentInRange = (await sentByDay(p.branchId, p.book, p.fromDay, p.toDay, tx)).reduce((t, d) => t + d.sent, 0);
    const [s] = await rows<{ id: number }>(tx, sql`
      INSERT INTO hospital_custody_settlements
        (branch_id, book, settled_on, from_day, to_day, received_amount, hospital_share, refund_share_received, sent_in_range, pct, note,
         created_by, created_by_name)
      VALUES (${p.branchId}, ${p.book}, ${p.settledOn}, ${p.fromDay}, ${p.toDay}, ${p.received}, ${p.share}, ${refundShare}, ${sentInRange},
              ${cfg.hospitalRatioPct}, ${p.note}, ${p.userId}, ${p.userName}) RETURNING id`);
    const [entry] = await rows<{ id: number }>(tx, sql`
      INSERT INTO cash_book_entries (branch_id, book, entry_date, kind, amount, note, created_by)
      VALUES (${p.branchId}, ${p.book}, ${p.settledOn}, 'custody_return', ${total + refundShare},
              ${custodySettlementNote(s.id, p.fromDay, p.toDay, p.received, p.share, refundShare)}, ${p.userId}) RETURNING id`);
    let expenseId: number | null = null;
    let deliveryId: number | null = null;
    if (p.share > 0) {
      const shareNote = custodyShareNote(s.id, p.fromDay, p.toDay);
      const [x] = await rows<{ id: number }>(tx, sql`
        INSERT INTO expenses (branch_id, category, section, subcategory, description, amount, expense_date, payment_method, created_by)
        VALUES (${p.branchId}, ${HOSPITAL_RATIO_CATEGORY}, ${section}, ${CUSTODY_SHARE_SUBCATEGORY}, ${shareNote}, ${p.share}, ${p.settledOn},
                'نقدي', ${p.userId === null ? "unknown" : String(p.userId)}) RETURNING id`);
      expenseId = x.id;
      //  الحصّةُ أخذها المستشفى عند التسوية — فتُسجَّل في مربّع «نسبة مستشفى العين» مسلَّمةً، لا معلَّقةً تنتظر تسليماً.
      const [d] = await rows<{ id: number }>(tx, sql`
        INSERT INTO hospital_ratio_deliveries (branch_id, amount, note, status, requested_by, requested_by_name,
               decided_by, decided_by_name, decided_at, decision_note, delivered_on)
        VALUES (${p.branchId}, ${p.share}, ${shareNote}, 'approved', ${p.userId}, ${p.userName},
                ${p.userId}, ${p.userName}, now(), 'خصمها المستشفى عند التسوية', ${p.settledOn}) RETURNING id`);
      deliveryId = d.id;
    }
    await tx.execute(sql`UPDATE hospital_custody_settlements SET return_entry_id = ${entry.id}, share_expense_id = ${expenseId}, delivery_id = ${deliveryId}
                          WHERE id = ${s.id}`);
    return s.id;
  });
  const row = (await getSettlement(out))!;
  if (row.shareExpenseId) {
    const [x] = await db.select().from(expenses).where(sql`${expenses.id} = ${row.shareExpenseId}`);
    if (x) await createJournalForExpense(x as any, p.userId).catch((e) => console.error("[hospital-custody] journal failed:", e));
  }
  return withWarnings(row);
}

/** **حذفُ تسوية** (للمسؤول) — يُعاد مبلغُها إلى الذمّة: سطرُ العودة يُحذف ناعماً، ومصروفُ النسبة وتسليمُها يُحذفان، والقيدُ يُعكَس. */
export async function deleteSettlement(id: number, userId: number | null) {
  const cur = await getSettlement(id);
  if (!cur) throw new CashBookError(404, "التسوية غير موجودة");
  await db.transaction(async (tx: any) => {
    await lockCustody(tx, cur.branchId, cur.book);
    await lockDay(tx, cur.branchId, cur.book, cur.settledOn);
    const claimed = await rows(tx, sql`UPDATE hospital_custody_settlements SET deleted_at = now(), deleted_by = ${userId}
                                        WHERE id = ${id} AND deleted_at IS NULL RETURNING id`);
    if (!claimed.length) throw new CashBookError(409, "حُذفت هذه التسويةُ قبلُ");
    if (cur.returnEntryId) {
      await tx.execute(sql`UPDATE cash_book_entries SET deleted_at = now(), deleted_by = ${userId}, updated_at = now()
                            WHERE id = ${cur.returnEntryId} AND deleted_at IS NULL`);
    }
    if (cur.shareExpenseId) await tx.execute(sql`DELETE FROM expenses WHERE id = ${cur.shareExpenseId}`);
    if (cur.deliveryId) await tx.execute(sql`DELETE FROM hospital_ratio_deliveries WHERE id = ${cur.deliveryId}`);
  });
  if (cur.shareExpenseId) {
    await reverseJournalForSource("expense", cur.shareExpenseId, userId, `حذف التسوية رقم ${id} مع المستشفى`)
      .catch((e) => console.error("[hospital-custody] reverse journal failed:", e));
  }
  return cur;
}

/** التسويةُ التي كتبت هذا السطر — لا يُعدَّل سطرُ العودة ولا مصروفُ نسبتها إلّا بحذف التسوية نفسِها. */
export async function settlementOfEntry(entryId: number): Promise<number | null> {
  const [r] = await rows<{ id: number }>(db as any, sql`SELECT id FROM hospital_custody_settlements WHERE return_entry_id = ${entryId} AND deleted_at IS NULL`);
  return r?.id ?? null;
}

/**
 * **حذفُ إرسالٍ إلى الذمّة** (للمسؤول، من قلم الدفتر) — لا يُنزل الذمّةَ تحت ما سُوّي منها. يُرجع رسالةَ الرفض أو null.
 * داخل قفل الذمّة فلا تسبقه تسويةٌ على المبلغ نفسِه.
 */
export async function deleteCustodyOut(entry: { id: number; branchId: number; book: string; amount: number }, userId: number | null) {
  return await db.transaction(async (tx: any) => {
    await lockCustody(tx, entry.branchId, entry.book as CashBook);
    const balance = await custodyBalanceAll(entry.branchId, entry.book as CashBook, tx);
    if (entry.amount > balance) {
      throw new CashBookError(409, `لا يُحذف — سُوّي من قاصة الذمّة ما يجعل رصيدها ${(balance - entry.amount).toLocaleString("en-US")}. احذف التسوية أوّلاً`);
    }
    const [row] = await rows(tx, sql`UPDATE cash_book_entries SET deleted_at = now(), deleted_by = ${userId}, updated_at = now()
                                      WHERE id = ${entry.id} AND deleted_at IS NULL RETURNING *`);
    return row ?? null;
  });
}
