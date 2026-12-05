// **البحثُ في مكتبة البروتوكولات** (§4.dc — طلبُ المالك ٢٠٢٦-١٠-٠٩): «لا يقبل الألفَ بلا همزة — «الم الظهر» لا يجد «ألم الظهر» —
// وأريد البحثَ يغطّي ما في داخل البروتوكولات: إن بحث الأخصائيُّ عن «ركبة» يظهر اسمُ البروتوكول الذي يحويها، احترافياً مرتّباً».
//
//   • **تطبيعٌ واحد** — `normalizeSearchText` نفسُها التي يبحث بها سجلُّ المرضى: صورُ الألف ⟵ ا، ى ⟵ ي، ة ⟵ ه، ؤ ⟵ و، ئ ⟵ ي،
//     والتشكيلُ والتطويلُ يُحذفان، والإنكليزيةُ بلا حالة أحرف. فـ«الم» = «ألم»، و«ركبه» = «ركبة».
//   • **كلُّ ما في البروتوكول** حقلٌ بمكانه ووزنه: الاسمُ أثقلُها، ثمّ الموجزُ والأهدافُ والتمارين، ثمّ الأجهزةُ والمراحلُ وبطاقاتُ
//     تمارينها والمقاييس، ثمّ الموانعُ والاحتياطاتُ والمراجع — باللغتين.
//   • **كلُّ كلمةٍ في السؤال يجب أن توجد** في البروتوكول (في أيّ حقل)، و«ال» التعريف لا تُسقط مطابقة («الركبة» تجد «ركبة»).
//   • **والترتيبُ بالأدقّ**: ما وُجد في الاسم أوّلاً، والعبارةُ متّصلةً فوق كلماتها متفرّقة، ثمّ ثقلُ الحقل.
//   • **و«وُجدت في»**: لكلّ نتيجةٍ مكانُ الكلمة ومقتطفٌ حولها بمواضع التظليل — فيعرف الأخصائيُّ لماذا ظهر البروتوكول قبل أن يفتحه.
// منطقٌ خالص بلا قاعدة: الخادمُ يبني الحقولَ ويرتّب بها (`server/physio_protocols/search.ts`)، والاختبارُ يقيسها وحدها.
import { normalizeSearchText } from "./patient_search";

export interface SearchField {
  /** مفتاحٌ ثابت للحقل (`title`، `goals`، `device:tecar`…). */
  key: string;
  label: string;
  labelEn: string;
  /** وزنُ الحقل — الأثقلُ أدلُّ على أنّ البروتوكولَ «عن» الكلمة. */
  weight: number;
  text: string | null | undefined;
}
export interface ProtocolDoc { id: number; fields: SearchField[] }

/** موضعُ تظليلٍ داخل نصّ: [بداية، نهاية) بالمحارف. */
export type Range = [number, number];
export interface SearchHit { key: string; label: string; labelEn: string; snippet: string; ranges: Range[] }
export interface ProtocolMatch {
  id: number;
  score: number;
  /** وُجدت كلُّ الكلمات في اسم البروتوكول (بإحدى اللغتين). */
  inTitle: boolean;
  /** مواضعُ التظليل في الاسمين. */
  titleRanges: { ar: Range[]; en: Range[] };
  /** أين وُجدت الكلمات خارج الاسم — الأثقلُ أوّلاً، وثلاثةٌ على الأكثر. */
  hits: SearchHit[];
}

/** أوزانُ الحقول — مرجعٌ واحد يقرؤه الخادمُ حين يبني الحقول. */
export const FIELD_WEIGHTS = {
  title: 100, code: 60, summary: 30, goals: 22, exercises: 22, phaseName: 18, exerciseCard: 18, device: 16,
  assessment: 15, measure: 15, phaseText: 10, deviceText: 10, contraindications: 12, precautions: 12, reference: 6,
} as const;

/** أقلُّ طولٍ لكلمة السؤال — حرفٌ واحد يطابق كلَّ شيء. */
export const MIN_TOKEN = 2;
const SNIPPET_BEFORE = 45;
const SNIPPET_AFTER = 75;
const MAX_HITS = 3;

/**
 * **التطبيعُ بخريطة** — الناتجُ مطابقٌ لـ`normalizeSearchText` حرفاً بحرف (يحرسه الاختبار)، ومعه لكلّ حرفٍ ناتجٍ موضعُه في النصّ الأصلي،
 * فتُرَدّ المطابقةُ إلى مكانها لتظليلها ولو حُذف تشكيلٌ أو طُوي سطر.
 */
export function normalizeWithMap(input: string | null | undefined): { norm: string; map: number[] } {
  const src = String(input ?? "");
  const out: string[] = [];
  const map: number[] = [];
  let pendingSpace = -1;
  let i = 0;
  for (const ch of src) {
    const at = i;
    i += ch.length;
    if (/\s/.test(ch)) { if (out.length && pendingSpace < 0) pendingSpace = at; continue; }
    let c = normalizeSearchText(ch);
    //  التشكيلُ والتطويلُ تُحذف (يُرجعها التطبيعُ فراغاً).
    if (!c) continue;
    if (pendingSpace >= 0) { out.push(" "); map.push(pendingSpace); pendingSpace = -1; }
    for (const part of c) { out.push(part); map.push(at); }
  }
  return { norm: out.join(""), map };
}

/** كلماتُ السؤال مطبَّعةً بلا تكرار — وما دون حرفين يُترك. */
export function queryTokens(q: string | null | undefined): string[] {
  const words = normalizeSearchText(q).split(" ").filter((w) => w.length >= MIN_TOKEN);
  return Array.from(new Set(words));
}

/** صورُ الكلمة التي تُقبل: هي، وبلا «ال» التعريف إن بقي بعدها حرفان («الركبه» ⟵ «ركبه»). */
function variants(token: string): string[] {
  return token.startsWith("ال") && token.length >= 4 ? [token, token.slice(2)] : [token];
}

// ══ **بداياتُ الكلمات لا أجزاؤها** ══ بحثُ «الجزء من أيّ موضع» كان يجد «الم» داخل «المزمن» و«ركب» داخل «تركيب». فالكلمةُ تُطابَق
//  حيث تبدأ كلمةٌ في النصّ — أو بعد سابقةٍ عربية تلتصق بها (و · ف · ب · ك · ل · ال · وال · بال · لل…) — **وتامّةً** حين تنتهي الكلمةُ
//  عندها أو بلاحقةٍ قصيرة (ـه · ـات · ـين · ـها…). والتامّةُ أدلّ: تُرجَّح، وحين توجد في حقلٍ يُظلَّل التامُّ وحده.
//  والإنكليزيةُ مثلُها، ولكلمةٍ لاتينية من أربعة أحرفٍ فأكثر يُقبل الجزءُ داخل الكلمة أضعفَ (arthritis ⟵ osteoarthritis).
const CLITICS = new Set(["و", "ف", "ب", "ك", "ل", "ال", "وال", "فال", "بال", "كال", "لل", "ولل", "وب", "ول", "فب", "فل"]);
const SUFFIXES = new Set(["ه", "ها", "هم", "هما", "ات", "ان", "ين", "ون", "ي", "يه", "يا", "تين", "تان", "s", "es"]);
//  حرفُ كلمة في النصّ المطبَّع: لاتينيٌّ صغير أو رقم، أو حرفٌ عربيّ (بلا تشكيل — حذفه التطبيع). بلا \p{L} (يتطلّب علَم u وهدفاً أحدث).
const isWordChar = (c: string | undefined) => !!c && /[0-9a-z\u00c0-\u024f\u0621-\u064a\u0660-\u0669\u066e-\u06d3\u06fa-\u06ff]/.test(c);
const LATIN = /^[a-z0-9]/;

/** مطابقةٌ في المطبَّع: مداها، وهل هي كلمةٌ تامّة، وهل هي جزءٌ من داخل كلمة. */
interface Found { range: Range; whole: boolean; inner: boolean }

function findAll(norm: string, token: string): Found[] {
  const out: Found[] = [];
  for (const v of variants(token)) {
    let from = 0;
    for (;;) {
      const k = norm.indexOf(v, from);
      if (k < 0) break;
      from = k + 1;
      const e = k + v.length;
      let ws = k;
      while (ws > 0 && isWordChar(norm[ws - 1])) ws--;
      let we = e;
      while (we < norm.length && isWordChar(norm[we])) we++;
      const atStart = ws === k || CLITICS.has(norm.slice(ws, k));
      const inner = !atStart && LATIN.test(v) && v.length >= 4;
      if (!atStart && !inner) continue;
      const whole = atStart && (we === e || SUFFIXES.has(norm.slice(e, we)));
      out.push({ range: [k, e], whole, inner });
    }
  }
  return out;
}

/** وزنُ المطابقة: التامّةُ كاملة، وبدايةُ الكلمة أقلّ، وجزءُ الكلمة اللاتينية أضعف. */
const strength = (f: Found) => (f.whole ? 1 : f.inner ? 0.4 : 0.6);

/** ما يُظلَّل لكلمةٍ في حقل: التامُّ إن وُجد، وإلّا البدايات، وإلّا الأجزاء. */
function shown(found: Found[]): Range[] {
  const whole = found.filter((f) => f.whole);
  if (whole.length) return whole.map((f) => f.range);
  const starts = found.filter((f) => !f.inner);
  return (starts.length ? starts : found).map((f) => f.range);
}

/** مدىً في المطبَّع ⟵ مدىً في الأصل. */
const toOriginal = (r: Range, map: number[]): Range => [map[r[0]], map[r[1] - 1] + 1];

/** يدمج المتداخلَ — والمتجاورَ بينه مسافةٌ وحدها إن أُعطي النصّ («النتوء الأخرمي» تظليلٌ واحد). */
function mergeRanges(rs: Range[], text?: string): Range[] {
  const sorted = rs.slice().sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && (r[0] <= last[1] || (text !== undefined && /^\s+$/.test(text.slice(last[1], r[0]))))) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** مقتطفٌ حول أوّل مطابقة: سطرٌ واحد، يبدأ وينتهي عند كلمة، ومواضعُ التظليل فيه. */
export function snippetAround(text: string, ranges: Range[]): { snippet: string; ranges: Range[] } {
  const flat = text.replace(/[\r\n\t]/g, " ");
  const first = ranges.reduce((m, r) => (r[0] < m[0] ? r : m), ranges[0]);
  let start = Math.max(0, first[0] - SNIPPET_BEFORE);
  let end = Math.min(flat.length, first[1] + SNIPPET_AFTER);
  if (start > 0) { const sp = flat.indexOf(" ", start); if (sp >= 0 && sp < first[0]) start = sp + 1; }
  if (end < flat.length) { const sp = flat.lastIndexOf(" ", end); if (sp > first[1]) end = sp; }
  const lead = start > 0 ? "… " : "";
  const tail = end < flat.length ? " …" : "";
  const body = flat.slice(start, end);
  const inside = ranges.filter((r) => r[0] >= start && r[1] <= end).map((r): Range => [r[0] - start + lead.length, r[1] - start + lead.length]);
  const snippet = lead + body + tail;
  return { snippet, ranges: mergeRanges(inside, snippet) };
}

/**
 * **يرتّب البروتوكولات لسؤال** — ما لم توجد فيه كلُّ الكلمات لا يُعاد. الدرجة: لكلّ كلمةٍ أثقلُ حقلٍ وُجدت فيه، ومكافأةٌ للعبارة متّصلةً
 * (بضعف ثقل حقلها)، ولاسمٍ يبدأ بالسؤال. والترتيبُ بالدرجة ثمّ بالحقل الأثقل — ويُرجع `[]` لسؤالٍ بلا كلمةٍ صالحة.
 */
export function rankProtocols(
  docs: readonly ProtocolDoc[], q: string | null | undefined,
  /** لغةُ المقتطف حين يوجد الموضعُ بالنسختين — وبلا تحديد: لغةُ السؤال (عربيٌّ إن كان فيه حرفٌ عربيّ). */
  opts: { lang?: "ar" | "en" } = {},
): ProtocolMatch[] {
  const tokens = queryTokens(q);
  if (!tokens.length) return [];
  const preferEn = opts.lang ? opts.lang === "en" : !/[\u0600-\u06FF]/.test(String(q ?? ""));
  const phrase = tokens.join(" ");
  const out: ProtocolMatch[] = [];
  for (const doc of docs) {
    const prepared = doc.fields
      .filter((f) => f.text && String(f.text).trim())
      .map((f) => ({ f, ...normalizeWithMap(f.text) }));
    const best = new Map<string, number>();
    let phraseBonus = 0;
    let prefixBonus = 0;
    const hitsByField: { f: SearchField; norm: string; map: number[]; ranges: Range[] }[] = [];
    for (const p of prepared) {
      const ranges: Range[] = [];
      for (const t of tokens) {
        const found = findAll(p.norm, t);
        if (!found.length) continue;
        ranges.push(...shown(found));
        best.set(t, Math.max(best.get(t) ?? 0, p.f.weight * Math.max(...found.map(strength))));
      }
      if (!ranges.length) continue;
      //  العبارةُ متّصلةً («ألم الظهر» لا «ألم … الظهر») — بضعف ثقل حقلها.
      if (tokens.length > 1 && findAll(p.norm, phrase).length) phraseBonus = Math.max(phraseBonus, p.f.weight * 2);
      //  واسمٌ يبدأ بالسؤال أدلُّ من اسمٍ يحويه في وسطه.
      if (p.f.key.startsWith("title") && findAll(p.norm, tokens[0]).some((x) => x.range[0] === 0 || (x.range[0] <= 3 && !x.inner))) {
        prefixBonus = Math.max(prefixBonus, p.f.weight / 2);
      }
      hitsByField.push({ f: p.f, norm: p.norm, map: p.map, ranges });
    }
    if (best.size !== tokens.length) continue;
    const score = Array.from(best.values()).reduce((a, b) => a + b, 0) + phraseBonus + prefixBonus;

    const titleHit = (key: string) => hitsByField.find((h) => h.f.key === key);
    const titleRangesOf = (key: string): Range[] => {
      const h = titleHit(key);
      return h ? mergeRanges(h.ranges.map((r) => toOriginal(r, h.map)), String(h.f.text)) : [];
    };
    const titleTokens = new Set<string>();
    for (const h of hitsByField.filter((x) => x.f.key.startsWith("title"))) {
      for (const t of tokens) if (findAll(h.norm, t).length) titleTokens.add(t);
    }
    const inTitle = titleTokens.size === tokens.length;
    //  ما وُجد في اسمه يكفيه سطرٌ واحد «وأيضاً في…»؛ وما وُجد في محتواه وحده يقول أين — حتى ثلاثة مواضع.
    //  **الموضعُ مرّةً بلغةٍ واحدة**: نسختا الحقل (`goals` و`goalsEn`) موضعٌ واحد — تُعرَض المفضّلةُ إن وُجدت فيها الكلمة، وإلّا الأخرى.
    const byBase = new Map<string, (typeof hitsByField)[number]>();
    //  والرمزُ يرتّب ولا يُعرَض موضعاً — «الرمز: knee-oa-geriatric» لا يقول للأخصائيّ شيئاً.
    for (const h of hitsByField.filter((x) => !x.f.key.startsWith("title") && x.f.key !== "code")) {
      const base = h.f.key.replace(/En$/, "");
      const isEn = h.f.key.endsWith("En");
      const cur = byBase.get(base);
      if (!cur || (isEn === preferEn && cur.f.key.endsWith("En") !== preferEn)) byBase.set(base, h);
    }
    const hits: SearchHit[] = Array.from(byBase.values())
      .sort((a, b) => b.f.weight - a.f.weight || b.ranges.length - a.ranges.length)
      .slice(0, inTitle ? 1 : MAX_HITS)
      .map((h) => {
        const original = mergeRanges(h.ranges.map((r) => toOriginal(r, h.map)));
        const s = snippetAround(String(h.f.text), original);
        return { key: h.f.key, label: h.f.label, labelEn: h.f.labelEn, snippet: s.snippet, ranges: s.ranges };
      });
    out.push({
      id: doc.id, score, inTitle,
      titleRanges: { ar: titleRangesOf("title"), en: titleRangesOf("titleEn") }, hits,
    });
  }
  return out.sort((a, b) => b.score - a.score || Number(b.inTitle) - Number(a.inTitle));
}

/** **اسمُ البروتوكول يطابق السؤال؟** — للمنتقيات التي تختار بالاسم وحده (اختيارُ بروتوكول الخطّة): القاعدةُ نفسُها بلا محتوى. */
export function titleMatches(q: string | null | undefined, titleAr: string | null | undefined, titleEn: string | null | undefined): boolean {
  const tokens = queryTokens(q);
  if (!tokens.length) return true;
  const norm = `${normalizeSearchText(titleAr)} ${normalizeSearchText(titleEn)}`;
  return tokens.every((t) => findAll(norm, t).length > 0);
}

// ══ **«البروتوكول أوّلاً» — القائمةُ القصيرة لـ Bionic AI** (§4.ix — طلبُ المالك ٢٠٢٦-١٢-٠٥) ══
// «حين يُكتب التشخيصُ والحالة ابدأ بالبروتوكولات المخزَّنة، فإن كان أحدُها يلائم الحالة اعرضه مباشرةً أو عدّل عليه قليلاً».
// `rankProtocols` يشترط **كلَّ** كلمات السؤال — يصلح لبحث الأخصائيّ لا لتشخيصٍ حرّ («خشونة ركبة يسار مع ألم ليلي منذ سنتين»).
// فهنا **تغطيةٌ لا اشتراط**: لكلّ كلمةٍ أثقلُ حقلٍ وُجدت فيه في الاسم والرمز والموجز والأهداف وحدها (لا المراجعَ ولا إعداداتِ الأجهزة)،
// والكلمةُ العامّة («ألم» · «مزمن» · «يسار» · pain…) خُمسُ وزنها، وما لا يدلّ (حروفُ الجرّ والأرقام) يُترك. ورموزُ مجموعة المعاينة وحالتِها
// (`suggestedProtocolCodes`) مكافأةٌ قوية. **ولا يدخل القائمةَ إلّا ما وُجدت فيه كلمةٌ دالّة في اسمه أو رمزه أو كان من رموز المعاينة**،
// وما دون ثلث الأوّل يسقط. **والمعتمَدُ مقدَّم**: الدرجةُ مضروبةً بطبقته (المعتمَدُ من المكتبة · المعتمَدُ من Bionic AI · مسوّدةُ المكتبة · مسوّدةُ Bionic AI).
// منطقٌ خالص بلا قاعدة — الخادمُ يبني الحقولَ (`server/physio_agent/shortlist.ts`)، ولا يخرج منه إلى النموذج إلّا الرموزُ والدرجات.

export interface ShortlistDoc {
  id: number; code: string; approved: boolean; origin: "library" | "opus"; fields: SearchField[];
  /** §4.ix (المراجعة) — فئةُ العمر (`adult` · `geriatric` · `pediatric` · `all`): غائبةٌ ⟵ لا تُفحص. */ ageGroup?: string | null;
}
export interface ShortlistEntry {
  id: number; code: string; approved: boolean; origin: "library" | "opus";
  /** الدرجةُ بعد طبقة الاعتماد — مقرَّبة. */ score: number;
  /** من رموز مجموعة المعاينة وحالتِها. */ hint: boolean;
  /** أين وُجدت الكلمات — أسماءُ الحقول بلا لاحقة اللغة. */ matchedOn: string[];
}
/** أقلُّ درجةٍ تدخل بها القائمة (كلمةٌ دالّة في بداية كلمةٍ في الاسم ⟵ ٦٠). */
export const SHORTLIST_MIN_SCORE = 50;
/** ما دون هذه النسبة من درجة الأوّل يسقط — لا يُعرض على الكاتب بروتوكولٌ بعيد. */
export const SHORTLIST_RELATIVE = 0.34;
export const SHORTLIST_LIMIT = 5;
/** مكافأةُ رمزٍ من رموز مجموعة المعاينة وحالتِها. */
export const SHORTLIST_HINT_BONUS = 100;
/** مكافأةُ التشخيص المسمّى: نسبةُ كلماته الدالّة الموجودة في اسم البروتوكول أو رمزه × هذا. */
export const SHORTLIST_COVERAGE_BONUS = 300;
/** وزنُ الشكوى واسمِ المجموعة والحالة من وزن التشخيص. */
export const SHORTLIST_CONTEXT_FACTOR = 0.4;
/** وزنُ الكلمة العامّة («ألم» · pain …) من وزن الدالّة. */
export const SHORTLIST_GENERIC_FACTOR = 0.2;
/** **طبقةُ الاعتماد** — المعتمَدُ يُقدَّم على المسوّدة، ومسوّدةُ Bionic AI آخراً. */
export const SHORTLIST_TIER = { approvedLibrary: 1, approvedOpus: 0.97, draftLibrary: 0.9, draftOpus: 0.85 } as const;
/** §4.ix (المراجعة) — **المعتمَدُ أوّلاً ما قاربت درجتُه**: إن كان الأوّلُ مسوّدةً وفي القائمة معتمَدٌ درجتُه ≥ هذه النسبة من الأوّل قُدِّم عليه
 *  (فيُدرَج المعتمَدُ في سياق الكاتب لا المسوّدة) — والطبقاتُ وحدها لا تضمن ذلك أمام مكافأة التغطية. */
export const SHORTLIST_APPROVED_BAND = 0.75;
/** §4.ix (المراجعة) — حين لا يطابق الاسمَ من التشخيص إلّا اسمُ المنطقة: هذا العددُ من كلماته الدالّة الأخرى بلا مطابقة يُسقطه. */
export const SHORTLIST_REGION_ONLY_UNMATCHED = 2;
export const shortlistTier = (d: { approved: boolean; origin: string }): number =>
  d.approved ? (d.origin === "opus" ? SHORTLIST_TIER.approvedOpus : SHORTLIST_TIER.approvedLibrary)
    : d.origin === "opus" ? SHORTLIST_TIER.draftOpus : SHORTLIST_TIER.draftLibrary;

//  ما لا يدلّ على الحالة — مطبَّعاً (`normalizeSearchText`): حروفُ الجرّ والعطف والضمائر وكلماتُ الزمن.
const SHORTLIST_STOP = new Set([
  "مع", "في", "من", "على", "عن", "الي", "الى", "او", "ثم", "بعد", "قبل", "ما", "منذ", "لا", "لم", "غير", "عند", "هو", "هي", "ذلك", "هذا", "هذه", "التي", "الذي",
  "مريض", "المريض", "مريضه", "المريضه", "سنه", "سنوات", "سنتين", "شهر", "اشهر", "شهرين", "اسبوع", "اسابيع", "يوم", "ايام", "تقريبا", "حوالي",
  "the", "of", "with", "and", "in", "on", "for", "to", "an", "at", "by", "from", "since", "after", "before", "no", "not", "or", "is", "was", "has", "had",
  "patient", "year", "years", "month", "months", "week", "weeks", "day", "days", "old", "yo", "history", "hx", "complains", "complaint", "dx",
]);
//  كلماتٌ في كلّ مكان — تُحسب بخُمس وزنها فلا يُقدَّم «ألمُ الرقبة» على «خشونة الركبة» بكلمة «ألم». («مزمن» و«حاد» دالّتان: تفرّقان بين بروتوكولين.)
const SHORTLIST_GENERIC = new Set([
  "الم", "الام", "اوجاع", "وجع", "يمين", "يسار", "اليمني", "اليسري", "الايمن", "الايسر", "الجهتين", "شديد", "شديده", "خفيف",
  "متوسط", "التهاب", "متلازمه", "اصابه", "علاج", "طبيعي", "تاهيل", "حاله", "مشكله", "صعوبه", "ضعف",
  "pain", "left", "right", "bilateral", "severe", "mild", "moderate", "syndrome", "injury", "rehabilitation",
  "rehab", "therapy", "physiotherapy", "treatment", "disorder", "condition", "dysfunction", "weakness", "problem", "lt", "rt", "post",
  //  §4.ix (المراجعة) — **كلماتُ النسيج والسبب** لا تدلّ على حالةٍ بعينها: «شدّ عضليّ في الفخذ» لا يُدخل «الصعر الخلقيّ العضليّ» ولا «الألم العضليّ الليفيّ»،
  //  و«ألم ركبة بعد سقوط» لا يُدخل «الوقاية من السقوط» بكلمة السبب.
  "عضلي", "عضليه", "عضله", "عضلات", "عظم", "عظام", "عظمي", "مفصل", "مفاصل", "سقوط", "سقطه", "حادث",
  "muscle", "muscles", "muscular", "bone", "bones", "joint", "joints", "fall", "falls", "accident",
  "ايمن", "ايسر", "عمليه", "جراحه", "جراحي", "جراحيه", "surgery", "surgical", "operation", "postoperative", "postop", "low", "lower", "upper",
]);
//  §4.ix (المراجعة) — **كلماتُ المرحلة** («حادّ» · «مزمن» · acute …) تفرّق بين بروتوكولين لحالةٍ واحدة (ظهرٌ حادّ ومزمن) فتُحسب بوزنها،
//  **لكنها لا تُدخل بروتوكولاً ولا تُحسب في التغطية**: «ألم حادّ في الكتف» لا يُدخل «الجلطة تحت الحادّة» بكلمة «حادّ».
const SHORTLIST_QUALIFIER = new Set([
  "حاد", "حاده", "مزمن", "مزمنه", "تحت", "مبكر", "متاخر", "acute", "subacute", "chronic", "sub", "early", "late",
]);
const isQualifier = (w: string) => SHORTLIST_QUALIFIER.has(w) || (w.startsWith("ال") && w.length >= 4 && SHORTLIST_QUALIFIER.has(w.slice(2)));

// ══ **منطقةُ الجسم** (§4.ix — المراجعة) ══ التشخيصُ الذي يسمّي منطقةً لا يُطابَق ببروتوكولٍ اسمُه يسمّي منطقةً أخرى:
//  «ألم ركبة حادّ» لا يُقدَّم له «ألم أسفل الظهر الحادّ»، و«كسر عظم الفخذ» لا يُقدَّم له «كسر الكعبرة»، و«اعتلال وتر الرضفة» لا يُقدَّم له «وتر العرقوب».
//  البروتوكولُ بلا منطقةٍ في اسمه (الجلطة · التصلّب · الألم العضليّ الليفيّ …) لا يُستبعد بها. والمطابقةُ ببداية الكلمة بعد السوابق، و`=` كلمةٌ تامّة.
type BodyRegion = "knee" | "hip" | "back" | "neck" | "shoulder" | "elbow" | "wrist" | "hand" | "foot" | "face";
const REGION_STEMS: readonly [string, readonly BodyRegion[]][] = [
  ["ركب", ["knee"]], ["رضف", ["knee"]], ["صابون", ["knee"]], ["هلالي", ["knee"]], ["صليبي", ["knee"]],
  ["knee", ["knee"]], ["patell", ["knee"]], ["menisc", ["knee"]], ["cruciate", ["knee"]], ["=acl", ["knee"]], ["=tka", ["knee"]],
  ["ورك", ["hip"]], ["حوض", ["hip"]], ["hip", ["hip"]], ["=tha", ["hip"]], ["pelvi", ["hip"]],
  ["فخذ", ["hip", "knee"]], ["thigh", ["hip", "knee"]], ["femor", ["hip", "knee"]], ["femur", ["hip", "knee"]], ["hamstring", ["hip", "knee"]], ["quadricep", ["hip", "knee"]],
  ["ظهر", ["back"]], ["قطن", ["back"]], ["=نسا", ["back"]], ["جنف", ["back"]], ["عجز", ["back"]],
  ["back", ["back"]], ["lumb", ["back"]], ["sciat", ["back"]], ["=lbp", ["back"]], ["scolio", ["back"]], ["sacr", ["back"]],
  ["فقر", ["back", "neck"]], ["فقار", ["back", "neck"]], ["شوكي", ["back", "neck"]], ["spine", ["back", "neck"]], ["spinal", ["back", "neck"]],
  ["vertebr", ["back", "neck"]], ["spondyl", ["back", "neck"]],
  ["رقب", ["neck"]], ["عنق", ["neck"]], ["صعر", ["neck"]], ["neck", ["neck"]], ["cervic", ["neck"]], ["whiplash", ["neck"]], ["torticol", ["neck"]],
  ["كتف", ["shoulder"]], ["اكتاف", ["shoulder"]], ["كفه", ["shoulder"]], ["اخرم", ["shoulder"]], ["shoulder", ["shoulder"]], ["cuff", ["shoulder"]],
  ["rotator", ["shoulder"]], ["subacrom", ["shoulder"]], ["acromi", ["shoulder"]],
  ["عضد", ["shoulder", "elbow"]], ["brachial", ["shoulder", "elbow"]],
  ["مرفق", ["elbow"]], ["كوع", ["elbow"]], ["elbow", ["elbow"]], ["epicond", ["elbow"]],
  ["رسغ", ["wrist", "hand"]], ["معصم", ["wrist", "hand"]], ["wrist", ["wrist", "hand"]], ["carpal", ["wrist", "hand"]], ["كعبر", ["wrist"]], ["radius", ["wrist"]],
  ["=يد", ["hand"]], ["=يدين", ["hand"]], ["=كف", ["hand"]], ["اصبع", ["hand"]], ["اصابع", ["hand"]], ["ابهام", ["hand"]], ["hand", ["hand"]], ["finger", ["hand"]], ["thumb", ["hand"]],
  ["كاحل", ["foot"]], ["عرقوب", ["foot"]], ["قدم", ["foot"]], ["=كعب", ["foot"]], ["اخمص", ["foot"]],
  ["ankle", ["foot"]], ["achill", ["foot"]], ["foot", ["foot"]], ["feet", ["foot"]], ["heel", ["foot"]], ["plantar", ["foot"]],
  ["وجه", ["face"]], ["face", ["face"]], ["facial", ["face"]], ["bell", ["face"]],
];
const AR_PREFIXES = ["وال", "بال", "فال", "كال", "لل", "ال", "و", "ب", "ل", "ف", "ك"];
/** §4.ix — مناطقُ الجسم التي تسمّيها النصوص (مطبَّعةً). */
export function bodyRegionsOf(texts: readonly (string | null | undefined)[]): Set<BodyRegion> {
  const out = new Set<BodyRegion>();
  for (const t of texts) {
    for (const w of normalizeSearchText(t).split(/[^0-9a-z\u0621-\u064a]+/).filter(Boolean)) {
      const forms = [w, ...AR_PREFIXES.filter((p) => w.startsWith(p) && w.length - p.length >= 2).map((p) => w.slice(p.length))];
      for (const [stem, regions] of REGION_STEMS) {
        const exact = stem.startsWith("=");
        const st = exact ? stem.slice(1) : stem;
        if (forms.some((f) => (exact ? f === st : f.startsWith(st)))) for (const r of regions) out.add(r);
      }
    }
  }
  return out;
}
/** §4.ix — **فئةُ العمر**: البالغُ (١٨ فأكثر) لا يُقدَّم له بروتوكولُ الأطفال، والقاصرُ لا يُقدَّم له بروتوكولُ كبار السنّ، والطفلُ (تحت ١٢) لا يُقدَّم له بروتوكولُ البالغين. */
export function ageGroupFits(ageGroup: string | null | undefined, ageYears: number | null | undefined): boolean {
  if (ageYears === null || ageYears === undefined || !Number.isFinite(ageYears) || !ageGroup) return true;
  if (ageGroup === "pediatric") return ageYears < 18;
  if (ageGroup === "geriatric") return ageYears >= 18;
  if (ageGroup === "adult") return ageYears >= 12;
  return true;
}
/** الحقولُ التي يقرؤها التطابق — والاسمُ والرمزُ وحدهما «دالّان» (يُدخلان القائمة). */
const SHORTLIST_STRONG = (key: string) => key === "title" || key === "titleEn" || key === "code";

/** كلماتُ النصوص مطبَّعةً بلا تكرار — بلا ما لا يدلّ وبلا الأرقام. */
export function shortlistTokens(texts: readonly (string | null | undefined)[]): { token: string; generic: boolean }[] {
  const out = new Map<string, boolean>();
  for (const t of texts) {
    for (const w of queryTokens(t)) {
      if (/^[0-9]+$/.test(w) || SHORTLIST_STOP.has(w)) continue;
      const bare = w.startsWith("ال") && w.length >= 4 ? w.slice(2) : w;
      out.set(w, SHORTLIST_GENERIC.has(w) || SHORTLIST_GENERIC.has(bare));
    }
  }
  return Array.from(out, ([token, generic]) => ({ token, generic }));
}

/**
 * **القائمةُ القصيرة** — البروتوكولاتُ التي تلائم التشخيصَ والحالة، الأقربُ أوّلاً والمعتمَدُ قبل المسوّدة. `[]` ⟵ لا شيء يلائم
 * (فيبدأ الكاتبُ في وضع المكتبة كما كان).
 *   • `primary` — **التشخيص** (كلامُ الفاحص): كلماتُه بوزنها كاملاً، **ونسبةُ ما وُجد منها الدالُّ في اسم البروتوكول أو رمزه** مكافأةٌ كبيرة
 *     (`SHORTLIST_COVERAGE_BONUS`) — فالتشخيصُ المسمّى يغلب البروتوكولاتِ التي تشاركه المجموعةَ وحدها.
 *   • `contextTexts` — الشكوى واسمُ المجموعة والحالة: بخُمسَي الوزن (`SHORTLIST_CONTEXT_FACTOR`).
 *   • `hintCodes` — رموزُ المجموعة والحالة: مكافأةٌ ثابتة.
 */
export function shortlistProtocols(docs: readonly ShortlistDoc[], primary: readonly (string | null | undefined)[],
  opts: { contextTexts?: readonly (string | null | undefined)[]; hintCodes?: readonly string[]; limit?: number; ageYears?: number | null } = {}): ShortlistEntry[] {
  const main = shortlistTokens(primary);
  //  §4.ix (المراجعة) — منطقةُ التشخيص، والكلماتُ الدالّة فيه (بلا العامّة وكلمات المرحلة).
  const dxRegions = bodyRegionsOf(primary);
  const ctxTokens = shortlistTokens(opts.contextTexts ?? []).filter((t) => !main.some((m) => m.token === t.token));
  const tokens = [...main.map((t) => ({ ...t, factor: 1 })), ...ctxTokens.map((t) => ({ ...t, factor: SHORTLIST_CONTEXT_FACTOR }))];
  const mainSpecific = main.filter((t) => !t.generic && !isQualifier(t.token)).map((t) => t.token);
  const hints = new Set(opts.hintCodes ?? []);
  const scored: ShortlistEntry[] = [];
  for (const doc of docs) {
    if (!ageGroupFits(doc.ageGroup, opts.ageYears)) continue;
    if (dxRegions.size) {
      const own = bodyRegionsOf(doc.fields.filter((f) => SHORTLIST_STRONG(f.key)).map((f) => f.text));
      if (own.size && !Array.from(own).some((r) => dxRegions.has(r))) continue;
    }
    const hint = hints.has(doc.code);
    const best = new Map<string, number>();
    let strong = false, strongContext = false;
    const inTitle = new Set<string>();
    const matched = new Set<string>();
    for (const f of doc.fields) {
      if (!f.text || !String(f.text).trim()) continue;
      const norm = normalizeSearchText(f.text);
      for (const t of tokens) {
        const found = findAll(norm, t.token);
        if (!found.length) continue;
        const w = f.weight * Math.max(...found.map(strength)) * (t.generic ? SHORTLIST_GENERIC_FACTOR : 1) * t.factor;
        best.set(t.token, Math.max(best.get(t.token) ?? 0, w));
        matched.add(f.key.replace(/En$/, ""));
        if (!t.generic && !isQualifier(t.token) && SHORTLIST_STRONG(f.key)) {
          if (t.factor === 1) { strong = true; inTitle.add(t.token); } else strongContext = true;
        }
      }
    }
    //  §4.ix (المراجعة) — **الدخول**: كلمةٌ دالّة من التشخيص في الاسم أو الرمز؛ وتشخيصٌ بلا كلمةٍ دالّة يدخل برمز المجموعة أو بكلمة السياق في الاسم.
    //  **ورمزُ المجموعة (ومعه اسمُ المجموعة والحالة) لا يكفي حين للتشخيص كلماتٌ دالّة لا تلائمه** — التشخيصُ كلامُ الفاحص وهو الحَكَم،
    //  وبلا قائمةٍ يبدأ الكاتبُ في وضع المكتبة كما كان (بميزانية البحث القليلة لأسئلة السلامة).
    if (!(strong || (mainSpecific.length === 0 && (strongContext || hint)))) continue;
    const coverage = mainSpecific.length ? mainSpecific.filter((t) => inTitle.has(t)).length / mainSpecific.length : 0;
    //  §4.ix (المراجعة) — **اسمُ المنطقة وحده دخولٌ ضعيف**: حين لا يطابق الاسمَ من التشخيص إلّا كلماتُ المنطقة («الفخذي» في «ألم الرضفة الفخذي»)
    //  وبقيت كلمتان دالّتان أو أكثر من غير المنطقة بلا مطابقة («كسر … التثبيت» في «كسر عظم الفخذ بعد التثبيت») لا يُدخله —
    //  ويُدخله «ألم ركبة» و«ألم ركبة مع تورّم» و«ألم رقبة مع تنميل في اليد».
    if (strong && !hint && Array.from(inTitle).every((t) => bodyRegionsOf([t]).size > 0)
      && mainSpecific.filter((t) => !inTitle.has(t) && bodyRegionsOf([t]).size === 0).length >= SHORTLIST_REGION_ONLY_UNMATCHED) continue;
    const raw = Array.from(best.values()).reduce((a, b) => a + b, 0) + coverage * SHORTLIST_COVERAGE_BONUS + (hint ? SHORTLIST_HINT_BONUS : 0);
    if (raw < SHORTLIST_MIN_SCORE) continue;
    scored.push({ id: doc.id, code: doc.code, approved: doc.approved, origin: doc.origin, score: Math.round(raw * shortlistTier(doc) * 10) / 10,
      hint, matchedOn: Array.from(matched) });
  }
  scored.sort((a, b) => b.score - a.score || Number(b.approved) - Number(a.approved) || a.id - b.id);
  const top = scored[0]?.score ?? 0;
  //  §4.ix (المراجعة) — المعتمَدُ القريبُ يتقدّم المسوّدةَ الأولى (`SHORTLIST_APPROVED_BAND`).
  if (scored.length && !scored[0].approved) {
    const k = scored.findIndex((x) => x.approved && x.score >= top * SHORTLIST_APPROVED_BAND);
    if (k > 0) scored.unshift(...scored.splice(k, 1));
  }
  return scored.filter((s) => s.score >= top * SHORTLIST_RELATIVE).slice(0, opts.limit ?? SHORTLIST_LIMIT);
}
