// Migration 216: **فهرسٌ جزئيّ لصفوف الصندوق بلا اسم فرع** (مراجعةُ Codex على #829): خادمٌ قديم يكتب أثناء النشر صفّاً بلا `branch_name`
// بعد أن عبّأ ترحيلُ ٢١٥ القديم — فيعيد تسليمُ الصندوق التعبئةَ في كلّ دورة (`backfillInboxBranchNames`)، وهذا الفهرسُ يجعل الفحصَ لا يقرأ الجدول.
export const name = "216_staff_inbox_branch_null_index";

export const sql = `
CREATE INDEX IF NOT EXISTS idx_staff_inbox_branch_null ON staff_inbox(id) WHERE branch_name IS NULL;
`;
