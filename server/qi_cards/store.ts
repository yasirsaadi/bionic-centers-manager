// **بطاقاتُ الكي كارت** (ترحيل ٢٤٠ — §4.je): القراءةُ والكتابة وختمُ الدفعة.
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { qiCards, type QiCard } from "@shared/schema";
import { parseQiCardId, QI_CARD_INVALID_ERROR } from "@shared/qi_card";
import { currentRequestBody } from "../payments/payment_actor";

export class QiCardError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function listQiCards(includeInactive: boolean): Promise<QiCard[]> {
  const rows = await db.select().from(qiCards).orderBy(asc(qiCards.id));
  return includeInactive ? rows : rows.filter((r) => r.active);
}

export async function createQiCard(label: string, branchIds: number[]): Promise<QiCard> {
  const [row] = await db.insert(qiCards).values({ label, branchIds }).returning();
  return row;
}

export async function updateQiCard(id: number, patch: { label?: string; branchIds?: number[]; active?: boolean }): Promise<{ before: QiCard; after: QiCard } | null> {
  const [before] = await db.select().from(qiCards).where(eq(qiCards.id, id));
  if (!before) return null;
  const [after] = await db.update(qiCards).set({ ...patch, updatedAt: new Date() }).where(eq(qiCards.id, id)).returning();
  return { before, after };
}

/**
 * **بطاقةُ الصفّ الذي يُكتب الآن** — يناديها `insertPaymentRow` وحده. المُمرَّرُ صراحةً من شيفرة الخادم يُحترم، وإلّا ما اختارته نافذةُ
 * الدفع في جسم الطلب الجاري. ولا بطاقةَ لصفٍّ بلا مالٍ موجب (الهديةُ والاسترجاع). والبطاقةُ الموقوفة أو المجهولة ⟵ خطأٌ يُسقط المعاملة.
 */
export async function qiCardForNewPayment(explicit: unknown, amount: number, isFree: boolean, tx?: any): Promise<number | null> {
  if (!(Number(amount) > 0) || isFree) return null;
  const raw = explicit !== undefined ? explicit : currentRequestBody()?.qiCardId;
  const id = parseQiCardId(raw);
  if (id == null) return null;
  if (Number.isNaN(id)) throw new QiCardError(400, QI_CARD_INVALID_ERROR);
  const r = await (tx ?? db).execute(sql`SELECT 1 FROM qi_cards WHERE id = ${id} AND active`);
  if (!r.rows.length) throw new QiCardError(400, QI_CARD_INVALID_ERROR);
  return id;
}

/** حارسٌ مبكّر لكلّ طلب يحمل `qiCardId`: بطاقةٌ مجهولة أو موقوفة ⟵ ٤٠٠ بنصّها قبل أن يبدأ شيء (المساراتُ تلتقط أخطاءها بـ٥٠٠ عامّة). */
export async function qiCardRequestGuard(req: any, res: any, next: any) {
  const raw = req.body && typeof req.body === "object" ? (req.body as any).qiCardId : undefined;
  if (raw === undefined || req.method === "GET") return next();
  try {
    const id = parseQiCardId(raw);
    if (id == null) return next();
    if (Number.isNaN(id)) return res.status(400).json({ message: QI_CARD_INVALID_ERROR, error: QI_CARD_INVALID_ERROR });
    const r = await db.execute(sql`SELECT 1 FROM qi_cards WHERE id = ${id} AND active`);
    if (!r.rows.length) return res.status(400).json({ message: QI_CARD_INVALID_ERROR, error: QI_CARD_INVALID_ERROR });
    next();
  } catch (e) { next(e); }
}
