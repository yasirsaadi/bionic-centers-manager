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

/**
 * **ما لا يُلمَس أبداً** (مراجعةُ Codex على #792): قيمةٌ معتمةٌ تُستعمل بحرفها — كلمةُ المرور المعروضة للمسؤول (`passwordPlain`) وكلُّ ما يشبهها.
 * «٪» «٫» «٬» تبقى في خانة كلمة المرور كما كُتبت (§4.hg ح)، فتحويلُها في الردّ يُري المسؤولَ كلمةً غيرَ المحفوظة لا تُدخِل صاحبَها.
 */
const OPAQUE_KEY = /password|secret|token|api_?key/i;
export const isOpaqueJsonKey = (key: string): boolean => OPAQUE_KEY.test(key);

/** يحوّل نصوصَ القيمة كلَّها إلّا ما تحت مفتاحٍ معتم. */
export function englishDigitsDeep(v: unknown): unknown {
  if (typeof v === "string") return hasNonLatinDigits(v) ? toEnglishDigits(v) : v;
  if (Array.isArray(v)) return v.map(englishDigitsDeep);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[hasNonLatinDigits(k) ? toEnglishDigits(k) : k] = isOpaqueJsonKey(k) ? x : englishDigitsDeep(x);
    }
    return out;
  }
  return v;
}

export function installEnglishDigitsJson(app: Express): void {
  app.use((_req, res, next) => {
    const original = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (body === undefined) return original(body);
      const text = JSON.stringify(body);
      if (text === undefined || !hasNonLatinDigits(text)) return original(body);
      //  يُعاد بناؤه من النصّ المسلسَل (`toJSON` والتواريخُ كما يرسلها Express) ثمّ يُحوَّل قيمةً قيمة — والمفتاحُ المعتم بحرفه.
      return original(englishDigitsDeep(JSON.parse(text)));
    }) as typeof res.json;
    next();
  });
}
