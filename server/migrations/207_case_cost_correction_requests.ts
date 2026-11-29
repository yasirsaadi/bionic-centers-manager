// Migration 207: «طلب تعديل تكلفة القسم» في طابور طلبات التصحيح (§4.hh التكملة ٣ — قرارُ المالك ٢٠٢٦-١١-٢٩: طلبُ الاستعلامات واعتمادُ المسؤول
// يشمل تغييرَ تكلفة القسم من قلم «التكلفة» في بطاقته، كما يغيّرها المسؤول).
//
//  • **لا جدولَ جديد**: الطلبُ صفٌّ في `financial_correction_requests` (ترحيل ٠٧١) بنوع هدفٍ جديد `case_cost` — والطابورُ صُمّم ليتّسع له
//    («`target_type`/`target_id` … مصمَّمٌ ليتّسع لاحقاً لأهدافَ غير الدفعة» — ٠٧١). `target_id` رقمُ القسم (`patient_cases.id`) لقطةً بلا مفتاح،
//    واللقطةُ تكلفةُ القسم ومصدرُها وإجماليُّ المريض، والمطلوبُ التكلفةُ الجديدة. وفهرسُ ٠٧١ الجزئيّ (`target_type`, `target_id`) يجعل طلباً معلَّقاً
//    واحداً لكلّ قسم بلا فهرسٍ جديد.
//  • **وقيدُ النوع في نصّ الترحيل** (درسُ §4.fl): ٠٧١ كتب `CHECK (target_type IN ('payment'))` فيرفض الإنتاجُ `case_cost` ما لم يُوسَّع هنا —
//    وقالبُ `db:push` يكتبه من `shared/schema.ts` (وُسّع هناك أيضاً). فيُحذف القيدُ القديم **إن لم يعرف `case_cost`** ويُكتب بالنوعين؛ ويُعاد بلا خطأ.
//  • ولا مفتاحَ جديد: «طلب تصحيح المدفوعات وتكلفة الأقسام (بموافقة المسؤول)» هو `can_request_payment_correction` نفسُه (ترحيل ٢٠٦) — تغيّر اسمُه الظاهر وحده.
export const name = "207_case_cost_correction_requests";

export const sql = `
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'financial_correction_requests_target_type_check'
       AND conrelid = 'financial_correction_requests'::regclass
       AND pg_get_constraintdef(oid) NOT LIKE '%case_cost%'
  ) THEN
    ALTER TABLE financial_correction_requests DROP CONSTRAINT financial_correction_requests_target_type_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'financial_correction_requests_target_type_check'
       AND conrelid = 'financial_correction_requests'::regclass
  ) THEN
    ALTER TABLE financial_correction_requests
      ADD CONSTRAINT financial_correction_requests_target_type_check
      CHECK (target_type IN ('payment', 'case_cost'));
  END IF;
END $$;
`;
