// **صندوقُ الإشعارات داخل التطبيق** (ترحيل ٢١١) — القراءةُ والتعليمُ لصاحب الصندوق وحده، والمحوُ بعد النافذة.
// الكتابةُ الوحيدة إلى `staff_inbox` تسليمُ الصادر (`deliverInboxOnce` في `server/staff_telegram/dispatcher.ts`).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { inboxDisplay } from "@shared/web_push";
import { STAFF_INBOX_PAGE, STAFF_INBOX_RETENTION_DAYS, safeInboxLink, staffInboxLabel, type StaffInboxItem, type StaffInboxPage } from "@shared/staff_inbox";

const inWindow = sql`created_at > now() - make_interval(days => ${STAFF_INBOX_RETENTION_DAYS})`;

function toItem(r: any, knownBranchNames: readonly string[]): StaffInboxItem {
  const text = String(r.text ?? "");
  //  **المحفوظُ يوم التسليم يحكم** (ترحيل ٢١٥): `''` = لا فرع، ولا اشتقاقَ من جدول الفروع الحاليّ. و`NULL` (صفٌّ قبل الترحيل لم يُعبَّأ) يُشتقّ كما كان.
  const stored = r.branch_name == null ? null : String(r.branch_name);
  const shown = stored == null
    ? inboxDisplay({ eventType: String(r.event_type), text, knownBranchNames })
    : inboxDisplay({ eventType: String(r.event_type), text, branchName: stored || null, knownBranchNames: [] });
  return {
    id: Number(r.id), eventType: String(r.event_type), label: staffInboxLabel(String(r.event_type)), text, title: shown.title, body: shown.body,
    linkPath: safeInboxLink(r.link_path),
    createdAt: new Date(r.created_at).toISOString(), readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
  };
}

export async function unreadCount(userId: number): Promise<number> {
  const r = await db.execute(sql`SELECT COUNT(*)::int AS n FROM staff_inbox WHERE user_id = ${userId} AND read_at IS NULL AND ${inWindow}`);
  return Number((r.rows[0] as any)?.n ?? 0);
}

/** الأحدثُ أوّلاً، و`before` لصفحةٍ أقدم. */
export async function listInbox(userId: number, before: number | null, limit = STAFF_INBOX_PAGE): Promise<StaffInboxPage> {
  const lim = Math.max(1, Math.min(100, Math.trunc(limit) || STAFF_INBOX_PAGE));
  const r = await db.execute(sql`
    SELECT id, event_type, text, link_path, branch_name, created_at, read_at
      FROM staff_inbox
     WHERE user_id = ${userId} AND ${inWindow} ${before ? sql`AND id < ${before}` : sql``}
     ORDER BY id DESC
     LIMIT ${lim + 1}`);
  const rows = r.rows as any[];
  const names = rows.some((row) => row.branch_name == null) ? ((await db.execute(sql`SELECT name FROM branches`)).rows as any[]).map((b) => String(b.name)) : [];
  return { items: rows.slice(0, lim).map((row) => toItem(row, names)), unread: await unreadCount(userId), hasMore: rows.length > lim };
}

/** ⟵ هل تغيّر شيء. صفُّ غيره لا يُمسّ (يُرجع `false` كأنّه غير موجود). */
export async function markRead(userId: number, id: number): Promise<boolean> {
  const r = await db.execute(sql`UPDATE staff_inbox SET read_at = now() WHERE id = ${id} AND user_id = ${userId} AND read_at IS NULL RETURNING id`);
  return r.rows.length > 0;
}

export async function markAllRead(userId: number): Promise<number> {
  const r = await db.execute(sql`UPDATE staff_inbox SET read_at = now() WHERE user_id = ${userId} AND read_at IS NULL RETURNING id`);
  return r.rows.length;
}

/** المحوُ الفيزيائيّ — idempotent بطبعه. */
export async function purgeExpiredInbox(): Promise<number> {
  const r = await db.execute(sql`DELETE FROM staff_inbox WHERE created_at <= now() - make_interval(days => ${STAFF_INBOX_RETENTION_DAYS}) RETURNING id`);
  return r.rows.length;
}
