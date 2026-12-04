// **اسمُ ملفّ الطباعة يحمل اسمَ المريض** (طلبُ المالك ٢٠٢٦-١٢-٠٤): «نعم أضف اسم المريض لملفّات الطباعة».
// كان الملفُّ «WB-01234-record.pdf» فلا يُعرف صاحبُه في مجلّد التنزيلات أو في محادثة واتساب. صار «سعاد كاظم - WB-01234 - السجل الكامل»:
// الاسمُ ثمّ رمزُ الملفّ ثمّ الورقة، كاسم ملفّ الدفتر (`cashBookFileBase`). وهو نفسُه عنوانُ الصفحة فيقترحه «حفظ كملف PDF» في الحاسوب.

/** ما لا يصلح في اسم ملفٍّ على أيّ جهاز يُحذف، والمسافاتُ تُطوى، والطويلُ يُقصّ. */
export function safeFilePart(v: unknown, max = 80): string {
  return String(v ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * أساسُ اسم الملفّ (بلا امتداد): «الاسم - الرمز - الورقة - إضافة». ما غاب يُترك، ولا اسمَ ولا رمز ⟵ `fallback`.
 */
export function patientPrintFileBase(p: { name?: string | null; code?: string | null; title: string; extra?: string | null; fallback?: string | number | null }): string {
  const name = safeFilePart(p.name);
  const code = safeFilePart(p.code, 30);
  const who = [name, code].filter(Boolean);
  if (!who.length && p.fallback != null && String(p.fallback) !== "") who.push(safeFilePart(p.fallback, 30));
  return [...who, safeFilePart(p.title, 60), safeFilePart(p.extra, 40)].filter(Boolean).join(" - ");
}
