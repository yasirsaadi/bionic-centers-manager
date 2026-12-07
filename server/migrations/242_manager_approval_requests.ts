// Migration 242: أوامرُ المسؤول لمدير الفرع باعتماد المسؤول (§4.jh — طلبُ المالك ٢٠٢٦-١٢-٠٧).
//
//  • **لا جدولَ جديد**: الطلبُ صفٌّ في `financial_correction_requests` (٠٧١) — الطابورُ صُمّم ليتّسع لأهدافٍ غير الدفعة، ووسّعه ٢٠٧
//    لتكلفة القسم. ونوعا الهدف الجديدان: `sale_price` («تصحيح سعر البيع» — `target_id` رقمُ المتابعة) و`operation_reversal`
//    («تصحيح / إلغاء العملية» — `target_id` رقمُ الجهاز، أو سالبُ رقم أمر العمل لما بلا جهاز). وفهرسُ ٠٧١ الجزئيّ يجعل طلباً معلَّقاً
//    واحداً لكلّ هدف.
//  • **وقيدُ النوع في نصّ الترحيل** (درسُ §4.fl): يُحذف القيدُ إن لم يعرف `operation_reversal` ويُكتب بالأنواع الأربعة؛ ويُعاد بلا خطأ.
export const name = "242_manager_approval_requests";

export const sql = `
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'financial_correction_requests_target_type_check'
       AND conrelid = 'financial_correction_requests'::regclass
       AND pg_get_constraintdef(oid) NOT LIKE '%operation_reversal%'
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
      CHECK (target_type IN ('payment', 'case_cost', 'sale_price', 'operation_reversal'));
  END IF;
END $$;
`;
