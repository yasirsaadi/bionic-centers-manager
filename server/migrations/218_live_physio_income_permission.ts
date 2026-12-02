// Migration 218: مفتاحُ «الوارد المباشر للعلاج الطبيعي» لكلّ موظّف (§4.hw — ٢٠٢٦-١٢-٠٢).
//
// طلبُ المالك: «اريد ان تظهر لسليم ايضا في لوحة تحكمه الوارد المباشر لفرعي بغداد وذي قار للعلاج الطبيعي فقط». فاللوحةُ لغير المسؤول
// بمفتاحٍ يشعله المالكُ من نافذة المستخدم — لا يمنحه دور — بمال العلاج الطبيعيّ وحده في فروع صاحبه التي فيها علاجٌ طبيعيّ. مُطفأٌ لكلّ حسابٍ قائم.
export const name = "218_live_physio_income_permission";

export const sql = `
ALTER TABLE system_users ADD COLUMN IF NOT EXISTS can_view_live_physio_income BOOLEAN NOT NULL DEFAULT false;
`;
