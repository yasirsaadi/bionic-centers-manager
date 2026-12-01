// Migration 215: **اسمُ الفرع يُحفظ مع الإشعار لحظةَ تسليمه** (مراجعةُ Codex على #828): كان رأسُ الإشعار في القائمة يُشتقّ عند كلّ قراءة
// من جدول `branches` — فإن حُذف فرعٌ أو غُيّر اسمُه عادت إشعاراتُه المحفوظة (تسعين يوماً) إلى اسم النوع و« — فرع X» المكرَّر.
//  • `staff_inbox.branch_name` — الاسمُ كما كان يوم التسليم، و`''` = «لا فرعَ لهذا الإشعار» (محسومٌ)، و`NULL` = لم يُحسم (صفٌّ كتبه خادمٌ قبل النشر) فيُشتقّ كما كان.
//  • التعبئةُ للقديم: فرعُ `branch_id` في الصادر، وإلّا أطولُ اسمِ فرعٍ يطابق « — فرع X» في النصّ (قاعدةُ `branchNameFromText`)، وإلّا `''`.
export const name = "215_staff_inbox_branch_name";

/** **التعبئةُ نفسُها** — يعيدها تسليمُ الصندوق في كلّ دورة لما كتبه خادمٌ قديم أثناء النشر (مراجعةُ Codex على #829). */
export const BACKFILL_SQL = `
UPDATE staff_inbox si
   SET branch_name = COALESCE(
         (SELECT b.name FROM staff_notification_outbox o JOIN branches b ON b.id = o.branch_id WHERE o.id = si.outbox_id),
         (SELECT b.name FROM branches b
           WHERE btrim(b.name) <> '' AND position((' — فرع ' || btrim(b.name)) IN si.text) > 0
           ORDER BY length(btrim(b.name)) DESC LIMIT 1),
         '')
 WHERE si.branch_name IS NULL;
`;

export const sql = `
ALTER TABLE staff_inbox ADD COLUMN IF NOT EXISTS branch_name TEXT;
${BACKFILL_SQL}`;
