// **التقييمُ الأوّليّ للعلاج الطبيعي في بابَي المعاينة** (§4.da، ثمّ §4.gz) — يُفحَص قبل أيّ كتابة كالاستمارة.
//
//   • التوقيعُ (POST): **§4.hf (قرارُ المالك ٢٠٢٦-١١-٢٩)** — بلا Bionic AI ⟵ الاستمارةُ الأولى `BC-PT-01` بلا إلزام كما كانت قبل ٢٠٢٦-١١-٢٧
//     (§4.da)؛ ومع Bionic AI ⟵ الثالثةُ (`BC-PT-02` بـ`version: 3`) بإلزامها كاملاً (§4.gz · §4.hd): قيمةٌ غيرُ صالحة ⟵ ٤٠٠ `assessment_invalid`
//     يسمّي الخانة؛ وإلزاميٌّ ناقص ⟵ ٤٠٠ `assessment_incomplete` بقائمة الناقص ومعها أسماؤه بالعربية. وغيرُ العلاج الطبيعي لا يُقرأ فيه تقييم.
//   • التنقيح (PATCH): الغيابُ = «لم يُلمَس» فيبقى المخزَّن. **ومعاينةٌ قديمة (`BC-PT-01` أو بلا تقييم) تُنقَّح كما كانت** — بالأولى
//     بلا إلزام، ومعاينةٌ بلا تقييم تبقى بلا تقييم ما دام فارغاً؛ ومَن أرسل الثانيةَ عليها رقّاها فتُفحَص بإلزامها. والمعاينةُ على الثانية
//     تُنقَّح بالثانية كاملةً وحدها — لا تعود إلى الأولى. وتبديلُ اختصاصها عن العلاج الطبيعي يمحو التقييمَ من الصفّ الحيّ (يبقى في النسخة المؤرشفة).
//     **وتنقيحٌ يبدّل معاينةَ اختصاصٍ آخر إلى العلاج الطبيعي** معاينةُ علاجٍ طبيعيّ جديدة ⟵ بقاعدة التوقيع (الثانيةُ كاملةً) لا بقاعدة القديم.
//     **والثانيةُ المخزَّنة حين لا يُرسَل تقييمٌ تُفحَص مع التشخيص الجديد** — التنقيحُ يكتب التشخيصَ كما وصل، فلا يُمحى إلزاميٌّ من بابٍ جانبيّ.
import { assessmentHasContent, parseInitialAssessment } from "@shared/physio_initial_assessment";
import {
  examRuleset, examV2Missing, examV2MissingLabel, examV2MissingToSign, examV2MissingText, isExamV2, parseExamV2, PT_FORM_CODE_V2, PT_FORM_VERSION_V2,
  PT_FORM_VERSION_V3, withCurrentSheetRev, type ExamFieldSource,
} from "@shared/physio_exam_v2";
import { baghdadTodayYmd } from "@shared/visit_date";
import { sameJsonMeaning } from "@shared/digits";

export type AssessmentPrep =
  | { ok: true; value: Record<string, any> | null | undefined }
  | { ok: false; error: string; missing: string[]; code: "assessment_invalid" | "assessment_incomplete"; missingLabels?: string[] };

function parseV1(raw: unknown): AssessmentPrep {
  const r = parseInitialAssessment(raw, { today: baghdadTodayYmd() });
  if (!r.ok) return { ok: false, error: r.error, missing: r.missing, code: "assessment_invalid" };
  return { ok: true, value: r.value as unknown as Record<string, any> };
}

/** **الثانيةُ كاملةً أو لا شيء** — `diagnosis` نصُّ «التشخيص» في المعاينة نفسِها (خانةٌ إلزامية فيها). */
function parseV2(raw: unknown, diagnosis: unknown): AssessmentPrep {
  const r = parseExamV2(raw, { today: baghdadTodayYmd(), diagnosis: typeof diagnosis === "string" ? diagnosis : "" });
  if (!r.ok) return { ok: false, error: r.error, missing: r.missing, code: "assessment_invalid" };
  if (r.missing.length) {
    const group = r.value.core?.group;
    return {
      ok: false, code: "assessment_incomplete", missing: r.missing,
      missingLabels: r.missing.map((k) => examV2MissingLabel(k, group)),
      error: `معاينةُ العلاج الطبيعي إلزامية — ${examV2MissingText(r.missing, group)}`,
    };
  }
  return { ok: true, value: r.value as unknown as Record<string, any> };
}

/**
 * التوقيع — **§4.hf (قرارُ المالك ٢٠٢٦-١١-٢٩ «أ»)**: معاينةُ العلاج الطبيعي بلا Bionic AI تعود إلى الاستمارة الأولى `BC-PT-01` بلا خانةٍ إلزامية
 * (الناقصُ تنبيهٌ في الشاشة كما في §4.da)، والغيابُ ⟵ بلا تقييم كما كان. **ومع Bionic AI** (قسمُه فُتح في الاستمارة) تصل الثالثةَ (أو الثانيةَ من صفحةٍ قديمة)
 * فتُفحص كاملةً بإلزامها وبورقة سلامتها — لا يتغيّر فيها حرف. و`null` لغير العلاج الطبيعي.
 */
export function prepareAssessmentForCreate(caseType: unknown, body: any): AssessmentPrep {
  if (caseType !== "physiotherapy") return { ok: true, value: null };
  const raw = body?.assessment;
  //  إصدارُ ورقة السلامة الحاليّ يختمه الخادم (`withCurrentSheetRev`): كلُّ توقيعٍ جديد بخاناتها الإلزامية كلِّها.
  if (isExamV2(raw)) return parseV2(withCurrentSheetRev(raw), body?.diagnosis);
  if (raw === undefined || raw === null) return { ok: true, value: null };
  return parseV1(raw);
}

/** ما ينقص الثانيةَ المخزَّنة مع التشخيص الذي سيُكتب — بصيغة ردّ التوقيع. */
function incompleteOf(a: Parameters<typeof examV2Missing>[0], diagnosis: unknown): AssessmentPrep | null {
  //  §4.iv — معاينةٌ فيها علامةٌ طارئة «نعم» تبقى قابلةً للتوقيع والتنقيح بالتشخيص والجنس والعمر (الإحالةُ لا خطّةُ علاج).
  const missing = examV2MissingToSign(a, typeof diagnosis === "string" ? diagnosis : "");
  if (!missing.length) return null;
  const group = a.core?.group;
  return {
    ok: false, code: "assessment_incomplete", missing, missingLabels: missing.map((k) => examV2MissingLabel(k, group)),
    error: `معاينةُ العلاج الطبيعي إلزامية — ${examV2MissingText(missing, group)}`,
  };
}

/**
 * التنقيح: `undefined` = يبقى المخزَّنُ كما هو. `previousCaseType` اختصاصُ المعاينة قبل التنقيح — وتبديلُه إلى العلاج الطبيعي
 * معاينةٌ جديدة بإلزامها.
 */
export function prepareAssessmentForRevise(caseType: unknown, body: any, existing: unknown, previousCaseType?: unknown): AssessmentPrep {
  if (caseType !== "physiotherapy") return { ok: true, value: existing ? null : undefined };
  if (previousCaseType !== undefined && previousCaseType !== "physiotherapy") return prepareAssessmentForCreate(caseType, body);
  const raw = body?.assessment;
  //  غيابٌ أو `null` ⟵ يبقى المخزَّن (لا محوَ لتقييمٍ مختوم من هذا الباب) — والثانيةُ تبقى كاملةً مع التشخيص الذي سيُكتب.
  if (raw === undefined || raw === null) {
    const bad = isExamV2(existing) ? incompleteOf(existing, body?.diagnosis) : null;
    return bad ?? { ok: true, value: undefined };
  }
  if (isExamV2(raw)) {
    //  §4.hd — **الإصدارُ لا يتبدّل في التنقيح**: الثانيةُ تبقى ثانية والثالثةُ ثالثة؛ والأولى (أو بلا تقييم) تُرقّى إلى أيّهما.
    if (isExamV2(existing) && examRuleset(existing) !== examRuleset(raw)) {
      const v = examRuleset(existing) === "v3" ? PT_FORM_VERSION_V3 : PT_FORM_VERSION_V2;
      return { ok: false, code: "assessment_invalid", missing: ["assessment"], error: `هذه المعاينة على نسخة الاستمارة ${v} — تُنقَّح بها` };
    }
    //  والتنقيحُ من الاستمارة يرفعها إلى الإصدار الحاليّ — الفاحصُ يرى الخاناتِ الجديدة فيملؤها (والقديمةُ بلا تنقيحٍ تبقى كاملة).
    const r = parseV2(withCurrentSheetRev(raw), body?.diagnosis);
    if (!r.ok) return r;
    //  §4.hd (المراجعة) — **«نعم» مسجَّلةٌ لا تسقط بالغياب**: في الثالثة علاماتُ غير مجموعتها اختيارية، فتنقيحٌ يُغفل «نعم» مخزَّنةً بلا «لا» صريحة ⟵ ٤٠٠.
    if (isExamV2(existing) && examRuleset(existing) === "v3") {
      const after = (r.value as any)?.redFlags ?? {};
      const dropped = Object.entries(existing.redFlags ?? {}).filter(([k, v]) => v === "yes" && after[k] !== "yes" && after[k] !== "no").map(([k]) => `redFlags.${k}`);
      if (dropped.length) {
        const group = (r.value as any)?.core?.group;
        return { ok: false, code: "assessment_incomplete", missing: dropped, missingLabels: dropped.map((k) => examV2MissingLabel(k, group)),
          error: `معاينةُ العلاج الطبيعي إلزامية — ${examV2MissingText(dropped, group)}` };
      }
    }
    return { ok: true, value: carryFieldSources(r.value, existing) };
  }
  //  **والمعاينةُ على الثانية لا تعود إلى الأولى** — الإلزامُ لا يُفكّ بإرسال الورقة القديمة.
  if (isExamV2(existing)) {
    return { ok: false, code: "assessment_invalid", missing: ["assessment"], error: `هذه المعاينة على الاستمارة ${PT_FORM_CODE_V2} — تُنقَّح بها كاملةً` };
  }
  //  معاينةٌ قديمة بلا تقييم واستمارةٌ فارغة ⟵ تبقى بلا تقييم؛ وإلّا تُفحَص بالأولى بلا إلزام، كما كانت.
  if (!existing && !assessmentHasContent(raw)) return { ok: true, value: undefined };
  //  §4.hf — ووسمُ «لم يستخدم المساعد الذكي» على الأولى يبقى كما خُتم (لا يكتبه العميل).
  const r = parseV1(raw);
  const tag = examAiAssisted(existing);
  return r.ok && r.value && tag !== null ? { ok: true, value: { ...r.value, aiAssisted: tag } } : r;
}

/**
 * **مَن كتب الخانةَ بجواب Bionic AI يبقى ما بقيت قيمتُها** (§4.hd): `fieldSources` يكتبه الخادمُ وحده — لا يُقبل من العميل (`parseExamV2` يُسقطه)،
 * والتنقيحُ المباشر يُبقي من المخزَّن ما لم تتغيّر قيمتُه، وما غيّره الفاحصُ يسقط (صار هو مَن يشهد به).
 */
function carryFieldSources(value: Record<string, any> | null | undefined, existing: unknown): Record<string, any> | null | undefined {
  //  §4.he — ووسمُ «بمساعدة Bionic AI» / «لم يستخدم المساعد الذكي» يبقى كما خُتم: لا يكتبه العميلُ في التنقيح ولا يمحوه.
  const tag = examAiAssisted(existing);
  if (value && tag !== null) value = { ...value, aiAssisted: tag };
  if (!value || !isExamV2(existing) || !existing.fieldSources) return value;
  const keep: Record<string, ExamFieldSource> = {};
  for (const [key, src] of Object.entries(existing.fieldSources)) {
    const [part, k] = key.split(".");
    const before = part === "core" ? existing.core?.[k] : part === "module" ? existing.module?.[k] : (existing.redFlags as any)?.[k];
    const after = part === "core" ? value.core?.[k] : part === "module" ? value.module?.[k] : value.redFlags?.[k];
    //  §4.hg — والقيمةُ بمعناها: جوابٌ كُتب «٣ أشهر» يعود من الواجهة «3 أشهر» ولم يغيّره الفاحص — فمصدرُه باقٍ.
    if (sameJsonMeaning(before, after)) keep[key] = src;
  }
  return Object.keys(keep).length ? { ...value, fieldSources: keep } : value;
}

// ══ §4.he — مسوّدةُ المعاينة قبل التوقيع (ترحيل ٢٠٢) ══════════════════════════════════════════════════════════════════════════════
/** نصٌّ مقصوصُ الطرفين أو `null` — **القاعدةُ نفسُها التي يكتب بها التوقيعُ أعمدةَ النصّ** (فبصمةُ المسوّدة وبصمةُ المعاينة من تحويلٍ واحد). */
export function cleanExamText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
/** أعمدةُ النصّ الخمسة من جسم الحفظ — التوقيعُ (`POST …/exams`) ولقطةُ المسوّدة كلاهما من هنا. */
export function examTextColumns(body: any): { chiefComplaint: string | null; clinicalFindings: string | null; diagnosis: string | null; plan: string | null; notes: string | null } {
  return {
    chiefComplaint: cleanExamText(body?.chiefComplaint), clinicalFindings: cleanExamText(body?.clinicalFindings),
    diagnosis: cleanExamText(body?.diagnosis), plan: cleanExamText(body?.plan), notes: cleanExamText(body?.notes),
  };
}
/** مفاتيحُ يكتبها الخادمُ وحده على تقييم المعاينة — لا تُقبل من العميل ولا تدخل بصمةَ المحتوى السريريّ. */
export const SERVER_ONLY_ASSESSMENT_KEYS = ["onsetAtSigning", "fieldSources", "aiAssisted", "sheetRev"] as const;
/**
 * **وسمُ Bionic AI على المعاينة** (`assessment.aiAssisted` — تحديثُ المالك ٢٠٢٦-١١-٢٩): يكتبه الخادمُ وحده عند التوقيع — `true` «بمساعدة Bionic AI» حين
 * طُلب Bionic AI في الاستمارة (وظيفةٌ ما على مسوّدتها)، و`false` «لم يستخدم المساعد الذكي» لمعاينة الإصدار الثالث بلاه؛ والغيابُ (`null`) = قديمة.
 */
export const examAiAssisted = (a: unknown): boolean | null => {
  const v = a && typeof a === "object" ? (a as any).aiAssisted : undefined;
  return typeof v === "boolean" ? v : null;
};

/**
 * **لقطةُ المسوّدة كما سيختمها التوقيع** — أعمدةُ النصّ بـ`examTextColumns`، والتقييمُ بـ`parseExamV2` نفسِه الذي يطبّعه به `prepareAssessmentForCreate`
 * (الناقصُ لا يمنع: المسوّدةُ تُكتب ناقصة)، بلا مفاتيح الخادم. قيمةٌ غيرُ صالحة ⟵ تُترك كما هي (فلا تطابق المعاينةَ ولا تُتبنّى خطّتُها — الاتّجاهُ الآمن).
 */
export function draftSubjectOf(payload: any): { assessment: Record<string, any> | null } & ReturnType<typeof examTextColumns> {
  const cols = examTextColumns(payload);
  const raw = payload?.assessment;
  let assessment: Record<string, any> | null = null;
  if (isExamV2(raw)) {
    const r = parseExamV2(raw, { today: baghdadTodayYmd(), diagnosis: typeof payload?.diagnosis === "string" ? payload.diagnosis : "" });
    assessment = r.ok ? (r.value as unknown as Record<string, any>) : { ...(raw as Record<string, any>) };
  }
  if (assessment) for (const k of SERVER_ONLY_ASSESSMENT_KEYS) delete assessment[k];
  return { assessment, ...cols };
}
