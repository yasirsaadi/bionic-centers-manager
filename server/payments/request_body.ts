// **ما يُتحقَّق منه في `POST /api/payments`** — الجسمُ بلا حقولِ الطلب التي ليست أعمدةً في الجدول.
// مصدرٌ واحد للنقطة ولبوّابة اعتماد المشرف (§4.kk): لو تحقّقت البوّابةُ من جسمٍ آخر لمرّ منها ما تقبله النقطة.
const REQUEST_ONLY_FIELDS = ["treatmentEntries", "deviceEpisodeId", "unallocatedDeviceBalance", "installmentPlan", "settleCaseId", "restoresPaymentId"] as const;

export function paymentRowBody(body: any): Record<string, unknown> {
  const row = { ...(body ?? {}) };
  for (const f of REQUEST_ONLY_FIELDS) delete row[f];
  return row;
}
