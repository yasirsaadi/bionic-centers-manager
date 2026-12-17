// Migration 247: تحويلُ الطرف من خبيرٍ إلى خبير يُرى عند الاثنين (§4.ju — طلبُ المالك ٢٠٢٦-١٢-١٧).
//
// قولُ المالك: «حين يتم تحويل طرف من خبير لخبير آخر … يجب أن يظهر تاريخ التحويل عند القديم والجديد، وبالتالي نعرف متى استلم الخبير
// الجديد الطرف من القديم». سطرُ `reassigned` في `prosthetic_work_history` كان يحمل الاسمين نصّاً وحده، فلا يُسأل «ما حُوِّل منّي».
// فصار للسطر عمودا الخبيرين بالمعرّف، والقديمُ يُعبَّأ: الاسمُ من نصّ السطر إن طابق حساباً واحداً، ثمّ السلسلة (مستلمُ تحويلٍ هو مُرسِلُ
// التالي، وآخرُ تحويلٍ إلى الخبير الحاليّ). إضافيّ، idempotent، ولا يُكتب فوق قيمةٍ موجودة.
export const name = "247_work_history_transfer_experts";

export const sql = `
ALTER TABLE prosthetic_work_history ADD COLUMN IF NOT EXISTS from_expert_user_id INTEGER;
ALTER TABLE prosthetic_work_history ADD COLUMN IF NOT EXISTS to_expert_user_id INTEGER;
CREATE INDEX IF NOT EXISTS ix_pwh_transfer_from ON prosthetic_work_history (from_expert_user_id, created_at DESC)
  WHERE action_type = 'reassigned' AND from_expert_user_id IS NOT NULL;

-- (١) الاسمان من نصّ السطر «تحويل من الخبير س إلى ص — السبب: …» — حين يطابق الاسمُ حساباً واحداً وحده.
WITH parsed AS (
  SELECT h.id,
         btrim(substring(split_part(split_part(h.notes, ' — السبب:', 1), ' إلى ', 1) FROM 17)) AS from_name,
         btrim(substring(split_part(h.notes, ' — السبب:', 1)
                         FROM position(' إلى ' IN split_part(h.notes, ' — السبب:', 1)) + 5)) AS to_name
    FROM prosthetic_work_history h
   WHERE h.action_type = 'reassigned' AND h.notes LIKE 'تحويل من الخبير % إلى %'
     AND (h.from_expert_user_id IS NULL OR h.to_expert_user_id IS NULL)
), uniq AS (
  SELECT display_name, MIN(id) AS id FROM system_users GROUP BY display_name HAVING COUNT(*) = 1
)
UPDATE prosthetic_work_history h
   SET from_expert_user_id = COALESCE(h.from_expert_user_id, fu.id),
       to_expert_user_id   = COALESCE(h.to_expert_user_id, tu.id)
  FROM parsed p
  LEFT JOIN uniq fu ON fu.display_name = p.from_name
  LEFT JOIN uniq tu ON tu.display_name = p.to_name
 WHERE h.id = p.id;

-- (٢) السلسلة: آخرُ تحويلٍ في الأمر مستلمُه الخبيرُ الحاليّ، وكلُّ تحويلٍ مستلمُه مُرسِلُ التالي ومُرسِلُه مستلمُ السابق.
WITH seq AS (
  SELECT h.id, h.work_order_id, h.from_expert_user_id AS f, h.to_expert_user_id AS t,
         LEAD(h.from_expert_user_id) OVER w AS next_f,
         LAG(h.to_expert_user_id)    OVER w AS prev_t,
         LEAD(h.id) OVER w AS next_id
    FROM prosthetic_work_history h
   WHERE h.action_type = 'reassigned'
  WINDOW w AS (PARTITION BY h.work_order_id ORDER BY h.created_at, h.id)
)
UPDATE prosthetic_work_history h
   SET to_expert_user_id   = COALESCE(h.to_expert_user_id,
                                      CASE WHEN s.next_id IS NULL THEN o.expert_user_id ELSE s.next_f END),
       from_expert_user_id = COALESCE(h.from_expert_user_id, s.prev_t)
  FROM seq s JOIN prosthetic_work_orders o ON o.id = s.work_order_id
 WHERE h.id = s.id AND (h.to_expert_user_id IS NULL OR h.from_expert_user_id IS NULL);

-- (٣) ما بدّله المالكُ عند رفض إسنادٍ فوق حدّ المتأخرين (§4.jt): الخبيرُ المحجوز لم يستلم الأمرَ قطّ، فلا «حُوِّل منه».
UPDATE prosthetic_work_history SET from_expert_user_id = NULL
 WHERE action_type = 'reassigned' AND notes LIKE '%رفض الإسناد فوق حدّ المتأخرين%' AND from_expert_user_id IS NOT NULL;
`;
