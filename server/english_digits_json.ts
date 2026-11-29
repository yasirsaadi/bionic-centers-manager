// **ردُّ JSON بأرقامٍ إنكليزية** — قرارُ المالك ٢٠٢٦-١١-٢٩ (`shared/digits.ts`): ما خزّنته القاعدةُ بأرقامٍ هنديّة (نصوصُ البروتوكولات والتمارين
// المزروعة بالترحيلات، وما كتبه النموذج قديماً) يصل الشاشةَ بأرقام 0-9، والمخزَّنُ كما هو.
// النصُّ المسلسَل يُفحص مرّةً: الأرقامُ الهنديّة والفواصلُ العربية لا تقع في JSON إلّا داخل سلسلة، وبدائلُها («0-9» «.» «,» «%») لا تكسر JSON.
//
// **تنبيهٌ لكلّ مقارنة** (§4.hg): ما يصل الواجهةَ بأرقامٍ لاتينية يعود منها بها، والمخزَّنُ قد يكون هنديّاً — فكلُّ مساواةٍ أو بصمةٍ بين نصٍّ
// أرسلته الواجهةُ ونصٍّ مخزَّن تُطبِّع الأرقامَ أوّلاً (`sameText` · `toEnglishDigits` في `shared/digits.ts`): قفلُ تعديل المريض
// (`shared/patient_edit_rules.ts`)، وبصمةُ محتوى المسوّدة (`contentFingerprint`)، وفرقُ الخطّة (`shared/physio_plan_diff.ts`).
// وكلُّ ترحيلٍ يكتب «لا فوق تعديل المشرف» بمساواة النصّ المزروع يقارن بـ`sameText` — فحفظٌ أعاد الأرقامَ لاتينيةً وحدها ليس تعديلاً.
// وما يدخل بصمةَ ورقةٍ مطبوعة يُكتب بحرفه القديم (`LEGACY_PCT_SIGN` في `shared/cash_book.ts`).
import type { Express } from "express";
import { hasNonLatinDigits, toEnglishDigits } from "@shared/digits";

export function installEnglishDigitsJson(app: Express): void {
  app.use((_req, res, next) => {
    const original = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (body === undefined) return original(body);
      const text = JSON.stringify(body);
      if (text === undefined || !hasNonLatinDigits(text)) return original(body);
      return original(JSON.parse(toEnglishDigits(text)));
    }) as typeof res.json;
    next();
  });
}
