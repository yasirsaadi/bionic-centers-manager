// **الإشعاراتُ داخل التطبيق** (ترحيل ٢١١ — قرارُ المالك ٢٠٢٦-١١-٣٠): ثوابتُ وقواعدُ خالصة يقرؤها الخادمُ والواجهة.
import { staffEventDef } from "./staff_notifications";

/** يُمحى الإشعارُ بعد تسعين يوماً (قرارُ المالك «نعم تكفي»)، والقراءةُ لا تُظهر ما تجاوزها ولو تأخّر المحو. */
export const STAFF_INBOX_RETENTION_DAYS = 90;
/** صفحةُ القائمة. */
export const STAFF_INBOX_PAGE = 30;

export interface StaffInboxItem {
  id: number;
  eventType: string;
  /** اسمُ النوع كما في «تنبيهات الموظفين». */
  label: string;
  text: string;
  /** **رأسُ العرض**: اسمُ الفرع (وإلّا اسمُ النوع) — والنصُّ تحته بلا « — فرع X» المكرَّر (`inboxDisplay` في `web_push.ts`). */
  title?: string;
  body?: string;
  /** مسارٌ داخليّ وحده (`/…`) — وغيرُه `null`. */
  linkPath: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface StaffInboxPage { items: StaffInboxItem[]; unread: number; hasMore: boolean }

/** **مسارٌ داخل التطبيق وحده** — لا عنوانَ خارجيّاً ولا `//host` ولا `javascript:`. */
export function safeInboxLink(p: unknown): string | null {
  if (typeof p !== "string") return null;
  const s = p.trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\")) return null;
  if (/[\u0000-\u001f]/.test(s)) return null;
  return s.slice(0, 500);
}

/** اسمُ النوع عنواناً قصيراً — ما قبل « — » (في «تنبيهات الموظفين» يتبعه شرحٌ للمسؤول لا يصلح عنواناً لإشعار). */
export function staffInboxLabel(eventType: string): string {
  const label = staffEventDef(eventType)?.label ?? "تنبيه";
  return label.split(" — ")[0].trim() || label;
}

/** **أيُّ الإشعارات جديدٌ يستحقّ نافذةً وصوتاً؟** — ما لم يُقرأ ورقمُه فوق أعلى ما رآه هذا الجهاز. وأوّلُ تحميلٍ (`seenMax = null`) لا يُعلن شيئاً. */
export function freshInboxItems(items: readonly StaffInboxItem[], seenMax: number | null): StaffInboxItem[] {
  if (seenMax === null) return [];
  return items.filter((i) => i.id > seenMax && i.readAt === null).sort((a, b) => a.id - b.id);
}
