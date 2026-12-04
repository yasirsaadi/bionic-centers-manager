// **التاريخُ الناقص لا يُفرَّغ صامتاً** (تقريرُ وكيل المتصفّح، الإعادة ٣): خانةُ التاريخ الأصلية تُرجع `""` ما دام جزءٌ من اليوم أو الشهر أو السنة
// ناقصاً أو خاطئاً — فتبدو مكتوبةً والقيمةُ فارغة، ويبقى «مطلوب» وتضيع بعد التحديث. فالناقصُ يُعلَّم بسطرٍ أحمر ولا يُرسَل.

/** نصُّ الأحمر تحت خانة تاريخٍ لم تكتمل. */
export const DATE_INCOMPLETE_NOTE = "التاريخ غير مكتمل — أكمل اليوم والشهر والسنة";

/** **الخانةُ فيها كتابةٌ ليست تاريخاً تامّاً** — القيمةُ فارغة والمتصفّحُ يقول إنّ المدخل غيرُ صالح (`validity.badInput`). */
export function dateEntryIncomplete(el: { value: string; validity?: { badInput?: boolean } | null }): boolean {
  return el.value === "" && Boolean(el.validity?.badInput);
}

/** **قيمةُ تاريخٍ تامّة** (`YYYY-MM-DD`) — حين تصل الخانةَ من خارجها (فتحُ مسوّدة، جوابٌ يُكتب في الاستمارة) يزول سطرُ «غير مكتمل». */
export function dateValueComplete(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}
