// Migration 225: «مَن سجّل الدفعة» — `payments.created_by` (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: «في ذي قار يظهر سجّله غير معروف»، §4.ic التكملة).
//
//  • العمود: معرّفُ الموظّف بلا مفتاحٍ أجنبيّ (كـ`visit_id`) — يكتبه `storage.insertPaymentRow` من موظّف الطلب.
//  • التعبئةُ للقديم، **بلا تخمين**:
//    (١) سطرُ التدقيق `payment`/`create` للدفعة نفسِها — صاحبُه.
//    (٢) وإلّا سطرُ تدقيقٍ على المريض نفسِه («إضافة خدمة جديدة» و«الكلفة والجلسات» تدقّقان على المريض) في ١٠ ثوانٍ من الدفعة —
//        **إن كان كلُّ ما في النافذة موظّفاً واحداً**؛ وإن تعدّدوا بقيت فارغة («غير معروف»).
//  • لا يكتب فوق قيمةٍ قائمة، ويُعاد بلا أثر.
export const name = "225_payment_created_by";

export const sql = `
ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by INTEGER NULL;

UPDATE payments p SET created_by = a.user_id
  FROM (SELECT DISTINCT ON (entity_id) entity_id, user_id FROM audit_log
         WHERE entity_type = 'payment' AND action = 'create' AND user_id IS NOT NULL
         ORDER BY entity_id, id) a
 WHERE p.created_by IS NULL AND a.entity_id = p.id;

UPDATE payments p SET created_by = w.user_id
  FROM (SELECT p2.id AS payment_id, MIN(a.user_id) AS user_id
          FROM payments p2
          JOIN audit_log a ON a.entity_type = 'patient' AND a.entity_id = p2.patient_id AND a.user_id IS NOT NULL
                          AND a.created_at BETWEEN p2.date - interval '10 seconds' AND p2.date + interval '10 seconds'
         WHERE p2.created_by IS NULL AND p2.date IS NOT NULL
         GROUP BY p2.id
        HAVING COUNT(DISTINCT a.user_id) = 1) w
 WHERE p.id = w.payment_id AND p.created_by IS NULL;
`;
