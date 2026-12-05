// **الخانةُ الناقصة تُرى وتُبلَغ** (طلبُ المالك ٢٠٢٦-١٢-٠٤): «حين أنسى إشارةً أو مقياساً يطلبه الوكيل تظهر رسالةٌ حمراء، لكنّ المكانَ لا يصير أحمر
// ولا يأخذني إليه». فهنا قاعدةٌ واحدة لكلّ مكانٍ في استمارة المعاينة يقول «ناقص»:
//  - `fieldTestId` — مفتاحُ الخانة (كما يردّه `examV2Missing` والخادم) ⟵ عنصرُها في الشاشة، **ومنها المفاتيحُ بلا نقطة** (`diagnosis` · `sensation` · `sensationRegions`)
//    التي كان القفزُ يبني لها «pt-v2-diagnosis-undefined» فيرجع صامتاً.
//  - `focusExamField` — يفتح كلَّ قسمٍ مطويّ فوقها، ثمّ ينزل إليها بعد أن يُرسم المفتوح، ويضع المؤشّر فيها؛ ويقول إن لم يجدها (لا رجوعَ صامت).
//  - `keepMarksAfterEdit` — **تعديلُ خانةٍ لا يمحو أحمرَ غيرها** (كان كلُّ تعديلٍ يمحو العلاماتِ كلَّها): الأحمرُ يزول عن الخانة التي تغيّرت وامتلأت وحدها.

import { emergencyHits } from "@shared/physio_exam_v2";

/** قيمةُ الخانة بمفتاحها في التقييم (الأولى أو الثالثة) — المفتاحُ مسارٌ بالنقاط. */
export function valueAtKey(a: unknown, key: string): unknown {
  if (!a || typeof a !== "object") return undefined;
  let cur: unknown = a;
  for (const part of key.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);

/**
 * العلاماتُ بعد تعديلٍ في التقييم: الخانةُ التي **تغيّرت** قيمتُها تفقد أحمرَها إن امتلأت ولم تعد ناقصةً بالقاعدة (`stillMissing` — مفاتيحُ القاعدة بعد التعديل،
 * أو `null` حين لا قاعدةَ إلزام: الاستمارةُ الأولى). وما لم يتغيّر يبقى أحمر حتى يُملأ.
 */
export function keepMarksAfterEdit(marks: readonly string[], before: unknown, after: unknown, stillMissing: readonly string[] | null,
  unknown: ReadonlySet<string> = new Set()): string[] {
  if (!marks.length) return marks as string[];
  const still = stillMissing ? new Set(stillMissing) : null;
  const groupChanged = !same(valueAtKey(before, "core.group"), valueAtKey(after, "core.group"));
  const out = marks.filter((k) => {
    if (k === "diagnosis") return true;
    //  «غير معروف / لم يُقَس» جوابٌ تامّ — لا أحمرَ عليها.
    if (unknown.has(k)) return false;
    //  §4.iv — علامةٌ طارئة «نعم»: يكفي للتوقيع ما في `stillMissing` (التشخيصُ والجنسُ والعمر) — فيزول أحمرُ خانات العلاج كلِّها.
    if (still && !still.has(k) && emergencyHits(after).length) return false;
    //  العلامةُ الحمراء التي لم تعد إلزامية (مجموعةٌ أخرى اختيرت) لا تبقى «بلا جواب»؛ وخاناتُ وحدة المجموعة القديمة تزول بتبديلها.
    if (still && k.startsWith("redFlags.") && !still.has(k)) return false;
    if (groupChanged && k.startsWith("module.") && !(still?.has(k))) return false;
    const b = valueAtKey(before, k), n = valueAtKey(after, k);
    if (same(b, n)) return true;
    if (isEmpty(n)) return true;
    return still ? still.has(k) : false;
  });
  return out.length === marks.length ? (marks as string[]) : out;
}

/** مجموعُ علاماتٍ بلا تكرار (الأقدمُ أوّلاً — ترتيبُ الشاشة يحكم النزولَ لا ترتيبُ المصفوفة). */
export const unionMarks = (a: readonly string[], b: readonly string[]): string[] => Array.from(new Set([...a, ...b]));

/** عنصرُ الخانة في الاستمارة الثالثة (`ExamV3Form` بالبادئة). */
export function fieldTestId(key: string, prefix = "pt-v2"): string {
  if (key === "core.group") return `${prefix}-group-pick`;
  if (key === "diagnosis") return `${prefix}-diagnosis`;
  if (key === "sensation") return `${prefix}-sensation`;
  if (key === "sensationRegions") return `${prefix}-sensation-regions`;
  const dot = key.indexOf(".");
  if (dot < 0) return `${prefix}-${key}`;
  const part = key.slice(0, dot), k = key.slice(dot + 1);
  if (part === "redFlags") return `${prefix}-rf-${k}`;
  return `${prefix}-${part}-${k}`;
}

/** جذرُ البحث: قسمُ Bionic AI ثمّ نافذةُ المعاينة نفسُها (لا أوّلُ نافذةٍ في الصفحة — قد تكون نافذةَ تأكيدٍ فوقها). */
export function examRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-exam-dialog="1"]') ?? document.querySelector<HTMLElement>('[role="dialog"]');
}

/** يفتح كلَّ `<details>` فوق العنصر. */
export function openFolds(el: HTMLElement) {
  for (let d = el.parentElement?.closest("details"); d; d = d.parentElement?.closest("details")) if (!(d as HTMLDetailsElement).open) (d as HTMLDetailsElement).open = true;
}

const nextFrame = () => new Promise<void>((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => r()) : setTimeout(r, 16)));

/** ينزل إلى العنصر ويضع المؤشّر فيه — بعد أن يُرسم ما فُتح فوقه. */
export async function revealElement(el: HTMLElement, focus = true) {
  openFolds(el);
  await nextFrame();
  await nextFrame();
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  //  **لا مؤشّرَ في مربّع العلامة الحمراء** — ضغطُه يسجّل «نعم»؛ والنزولُ إليها يكفي (و«لا شيء ممّا فوق» معلَّمٌ أسفلها).
  if (focus) el.querySelector<HTMLElement>('input:not([type="checkbox"]), select, textarea, button')?.focus({ preventScroll: true });
}

/**
 * ينقل إلى الخانة بمفتاحها. **لا يرجع صامتاً**: الخانةُ التي لا تُرسم (خانةُ وحدةٍ قبل اختيار المجموعة) يُنزَل إلى «مجموعة التشخيص» ويُقال ذلك.
 * يعيد `"field"` · `"group"` (نزل إلى المجموعة بدلها) · `"none"`.
 */
export async function focusExamField(key: string, root: HTMLElement | null = examRoot(), prefix = "pt-v2"): Promise<"field" | "group" | "none"> {
  if (!root) return "none";
  const scopes = [root.querySelector<HTMLElement>('[data-testid="exam-ai-section"]'), root].filter((x): x is HTMLElement => Boolean(x));
  const find = (tid: string) => {
    for (const sc of scopes) { const el = sc.querySelector<HTMLElement>(`[data-testid="${tid}"]`); if (el) return el; }
    return null;
  };
  const el = find(fieldTestId(key, prefix));
  if (el) { await revealElement(el); return "field"; }
  const g = find(fieldTestId("core.group", prefix));
  //  بلا مؤشّرٍ على أوّل مجموعة (Enter كان يختارها بلا قصد) — النزولُ ورسالةُ «اختر مجموعة التشخيص أوّلاً» يكفيان.
  if (g) { await revealElement(g, false); return "group"; }
  return "none";
}

/** ينزل إلى أوّل خانةٍ معلَّمة بالأحمر ظاهرة (قسمُ Bionic AI أوّلاً). */
export async function revealFirstMissing(root: HTMLElement | null = examRoot()): Promise<boolean> {
  if (!root) return false;
  const scopes = [root.querySelector<HTMLElement>('[data-testid="exam-ai-section"]'), root].filter((x): x is HTMLElement => Boolean(x));
  for (const sc of scopes) {
    for (const c of Array.from(sc.querySelectorAll<HTMLElement>('[data-missing="1"]'))) {
      openFolds(c);
      await nextFrame();
      if (c.getClientRects().length > 0) { await revealElement(c); return true; }
    }
  }
  return false;
}
