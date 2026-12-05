// **القيودُ الافتراضية بعد العمليات** — جوابُ سليم Q7 (§4.iq، ٢٠٢٦-١٢-٠٥). قيدٌ يكتبه التطبيقُ من المعاينة (نوعُ العملية وتاريخُها ومدخلُها
// وتعليماتُ الجرّاح) ومن رمز البروتوكول، ويُضاف إلى قيود المعاينة (`examConstraints`) بمصدره `protocol_default` — فيصل الكاتبَ والاعتمادَ وكلَّ نسخة
// والورقةَ وخلاصةَ الطبيب بلا طريقٍ ثانٍ:
//   • **استبدالُ الركبة**: لا ثنيَ فوق 90° **أسبوعاً من تاريخ العملية** (حمايةُ الجرح) — ما لم تسمح تعليماتُ الجرّاح، أو تمنعه أطول.
//   • **خياطةُ الغضروف** (ومعها الرباطُ مع خياطة الغضروف): الثنيُ **بلا تحميل** بحسب تعليمات الجرّاح، و**مع التحميل** ممنوعٌ ٤–٦ أسابيع —
//     ستّةُ أسابيع افتراضاً (الأسوأ) ما لم تقل التعليماتُ غيرَها.
//   • **الرباطُ الصليبيّ**: لا قيدَ افتراضيّاً على الثني فوق 90° — **إلّا** تورّماً شديداً (3+) أو ألماً شديداً (7 من 10 فأكثر) في المعاينة، أو منعَ الجرّاح.
//   • **استبدالُ الورك**: الخلفيّ ⟵ لا دورانَ داخليّاً (والخارجيُّ الخفيف تنبيهٌ بحذر لا منع)؛ الأماميّ ⟵ لا دورانَ خارجيّاً؛
//     المجهولُ ⟵ الأسوأ (الدورانان). ستّةُ أسابيع على الأقلّ من العملية حتى التئام المحفظة، أو بحسب الجرّاح.
//     (والوحشيُّ والأماميُّ الوحشيّ لم يحدّد سليم قيدَهما — يُعامَلان بالأسوأ وسؤالُهما له.)
//   • **إصلاحُ الكفّة المدوّرة**: بلا تعليماتٍ واضحة من الجرّاح ⟵ التمارينُ السلبية والبندولية وحدها للكتف (حمايةً من التيبّس)؛ لا حركةَ فاعلة ولا مقاومة.
// **تعليماتُ الجرّاح** خانةٌ منظّمة (`surgeonDefaultOrder`): «تسمح» ⟵ يُرفع القيدُ الافتراضيّ · «تمنع» ⟵ يبقى حتى «تمنعه حتى» (`surgeonOrderUntil`) إن
// كان بعد مدّته، وبلا تاريخٍ بلا نهاية · «لا تذكره» أو فارغة ⟵ المدّةُ الافتراضية. والنصُّ (`surgeonOrderText`) يُعرض ولا يُقرأ آلياً هنا
// (ما يقوله صراحةً «لا انحناء…» يقرؤه `examConstraints` كما كان).
// **المدّةُ من تاريخ العملية** (`core.surgeryDate`، أو تاريخ الاستمارة الأولى) وتُقاس يومَ الخطّة (`asOf`): القيدُ المنتهي لا يُكتب. وتاريخُ عمليةٍ
// غير مسجَّل ⟵ بلا نهاية حتى يُسجَّل (الأسوأ). **ونطاقُ المراحل** في `constraintVerdict` (`shared/physio_constraint_gate.ts`): القيدُ ذو النهاية يحكم
// كلَّ مرحلةٍ قد تبدأ قبلها — بدايتُها الممكنة من اليوم بجلسةٍ في اليوم على الأكثر — والمرحلةُ التي تبدأ بعدها يقيناً حرّةٌ منه.
// (هذا الملفُّ يستورد الأنواعَ وحدها من ملفّ البوّابة — والبوّابةُ تستورد الدالّة — فلا حلقةَ في التشغيل.)
import type { ExamConstraint } from "./physio_constraint_gate";

export type PostOpProcedure = "tka" | "tha" | "acl" | "meniscal_repair" | "rotator_cuff";
export type SurgeonOrder = "allows" | "forbids" | "not_stated";
export const SURGEON_ORDER_OPTIONS: readonly { value: SurgeonOrder; en: string; ar: string }[] = [
  { value: "allows", en: "Allow what the default restriction forbids", ar: "تسمح بما يمنعه القيدُ الافتراضيّ" },
  { value: "forbids", en: "Forbid it (possibly longer)", ar: "تمنعه (وقد يكون أطول)" },
  { value: "not_stated", en: "Not stated", ar: "لا تذكره" },
];
/** رموزُ البروتوكولات التي تعني العملية نفسَها (ترحيلات ١٣٨ · ١٤٠ · ١٥٩ · ١٧٨). والغضروفُ لا يعني عمليةً بنفسه — يُقرأ من المعاينة. */
const PROTOCOL_PROCEDURE: Record<string, PostOpProcedure> = {
  "tka-geriatric": "tka", "tha-geriatric": "tha", "acl-reconstruction-adult": "acl", "rotator-cuff-repair-adult": "rotator_cuff",
};
/** §4.iq (البند ٤ من المراجعة) — رموزُ البروتوكولات التي تضيف قيداً افتراضيّاً بنفسها (لسياق الكاتب قبل أن يختار بروتوكوله). */
export const POSTOP_PROTOCOL_CODES: readonly string[] = Object.keys(PROTOCOL_PROCEDURE);
export const POSTOP_DEFAULT_DAYS = { tka: 7, meniscal_repair: 42, tha: 42 } as const;
/** الألمُ الشديد (من 10) والتورّمُ الشديد في اختبار المسح — شرطا قيد الرباط الصليبيّ. */
export const ACL_SEVERE_PAIN = 7;
export const ACL_SEVERE_SWELLING: readonly string[] = ["3+"];

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const ymdOf = (v: unknown): string | null => (typeof v === "string" && YMD.test(v.slice(0, 10)) ? v.slice(0, 10) : null);
const empty = (v: unknown) => v === null || v === undefined || v === "";

export interface PostOpCaution { key: string; ar: string; en: string }
export interface PostOpDefaults {
  procedures: PostOpProcedure[];
  constraints: ExamConstraint[];
  /** تنبيهٌ لا منع (الدورانُ الخارجيّ الخفيف بعد المدخل الخلفيّ، والثنيُ بلا تحميل بحسب الجرّاح) — للكاتب والورقة والخلاصة. */
  cautions: PostOpCaution[];
}

/** **العملياتُ** من المعاينة (نوعُ العملية والحالةُ والمسار) ومن رمز البروتوكول. */
export function postOpProcedures(assessment: unknown, protocolCode: string | null | undefined): { procedures: PostOpProcedure[]; meniscalWorstCase: boolean } {
  const a = (assessment && typeof assessment === "object" ? assessment : {}) as Record<string, any>;
  const core = (a.core && typeof a.core === "object" ? a.core : {}) as Record<string, any>;
  const mod = (a.module && typeof a.module === "object" ? a.module : {}) as Record<string, any>;
  const cond = typeof mod.condition === "string" ? mod.condition : null;
  const op = core.surgery === "yes" ? core.surgeryType : null;
  const byCode = protocolCode ? PROTOCOL_PROCEDURE[protocolCode] ?? null : null;
  const out = new Set<PostOpProcedure>();
  if (op === "tka" || cond === "tka" || byCode === "tka") out.add("tka");
  if (op === "tha" || cond === "tha" || byCode === "tha") out.add("tha");
  if (op === "rotator_cuff" || cond === "cuff_repair" || byCode === "rotator_cuff") out.add("rotator_cuff");
  const acl = op === "acl" || (cond === "acl" && mod.aclStage === "postop") || (byCode === "acl" && mod.aclStage !== "preop");
  if (acl) out.add("acl");
  let meniscalWorstCase = false;
  if (mod.meniscalTrack === "post_repair" || (acl && mod.concurrentMeniscalRepair === "yes")) out.add("meniscal_repair");
  //  «عمليةٌ في الغضروف» بلا مسارٍ مسجَّل ⟵ الأسوأ (خياطة) — والاستئصالُ أو غيرُ الجراحيّ المسجَّل لا قيدَ له.
  else if (op === "meniscus" && empty(mod.meniscalTrack)) { out.add("meniscal_repair"); meniscalWorstCase = true; }
  return { procedures: Array.from(out), meniscalWorstCase };
}

interface Window { untilDate: string | null; ar: string; en: string }
/**
 * **مدّةُ القيد** — `null` ⟵ رفعته تعليماتُ الجرّاح أو انتهى يومَ الخطّة. و`untilDate: null` ⟵ بلا نهاية (لا تاريخَ عملية، أو منعٌ بلا تاريخ، أو قيدٌ بلا مدّة).
 * `untilDate` أوّلُ يومٍ يُرفع فيه القيد.
 */
function windowOf(days: number | null, surgeryDate: string | null, order: SurgeonOrder | null, orderUntil: string | null, asOf: string, daysAr: string, daysEn: string): Window | null {
  if (order === "allows") return null;
  let w: Window;
  if (order === "forbids") {
    if (orderUntil) {
      const lift = addDaysYmd(orderUntil, 1);
      const def = days !== null && surgeryDate ? addDaysYmd(surgeryDate, days) : null;
      w = def && def > lift ? { untilDate: def, ar: daysAr, en: daysEn } : { untilDate: lift, ar: `بتعليمات الجرّاح حتى ${orderUntil}`, en: `surgeon's orders until ${orderUntil}` };
    } else w = { untilDate: null, ar: "تعليماتُ الجرّاح تمنعه بلا تاريخ — حتى يرفعه كتابةً", en: "the surgeon forbids it with no end date — until lifted in writing" };
  } else if (days === null) w = { untilDate: null, ar: daysAr, en: daysEn };
  else if (!surgeryDate) w = { untilDate: null, ar: "تاريخُ العملية غير مسجَّل — بلا نهاية حتى يُسجَّل (الأسوأ)", en: "surgery date not recorded — no end until it is recorded (worst case)" };
  else w = { untilDate: addDaysYmd(surgeryDate, days), ar: daysAr, en: daysEn };
  if (w.untilDate && w.untilDate <= asOf) return null;
  return w;
}
const windowLabel = (w: Window) => (w.untilDate ? `حتى ${w.untilDate} (${w.ar})` : `بلا نهاية — ${w.ar}`);

/**
 * **القيودُ الافتراضية للعملية** — بمصدرها `protocol_default` ونهايتها (`untilDate`) ونصِّها بنهايتها. `asOf` يومُ الخطّة (بتوقيت بغداد).
 * الواجهةُ الموعودة في §4.iq و§4.ir (`protocolDefaultConstraintsForCode`).
 */
export function protocolDefaultConstraintsForCode(protocolCode: string | null | undefined, assessment: unknown, opts: { asOf: string }): PostOpDefaults {
  const a = (assessment && typeof assessment === "object" ? assessment : {}) as Record<string, any>;
  const core = (a.core && typeof a.core === "object" ? a.core : {}) as Record<string, any>;
  const mod = (a.module && typeof a.module === "object" ? a.module : {}) as Record<string, any>;
  const { procedures, meniscalWorstCase } = postOpProcedures(a, protocolCode);
  const out: PostOpDefaults = { procedures, constraints: [], cautions: [] };
  if (!procedures.length) return out;
  const surgeryDate = ymdOf(core.surgeryDate) ?? ymdOf(a.surgeryDate);
  const order: SurgeonOrder | null = ["allows", "forbids", "not_stated"].includes(core.surgeonDefaultOrder) ? core.surgeonDefaultOrder : null;
  const orderUntil = ymdOf(core.surgeonOrderUntil);
  const orderText = typeof core.surgeonOrderText === "string" && core.surgeonOrderText.trim() ? core.surgeonOrderText.trim() : null;
  const surgeonNote = orderText ? ` — تعليماتُ الجرّاح: «${orderText.length > 120 ? `${orderText.slice(0, 117)}…` : orderText}»` : "";
  const push = (c: Omit<ExamConstraint, "source"> & { rule: string; untilDate: string | null; windowEn: string }) =>
    out.constraints.push({ ...c, source: "protocol_default" });

  if (procedures.includes("tka")) {
    const w = windowOf(POSTOP_DEFAULT_DAYS.tka, surgeryDate, order, orderUntil, opts.asOf, "أسبوعٌ من تاريخ العملية", "one week from surgery");
    if (w) push({ key: "knee_flexion_limit", limitDeg: 90, joint: "knee", rule: "tka_knee_flexion_90", untilDate: w.untilDate, windowEn: w.en,
      labelAr: `لا ثنيَ للركبة فوق 90° — ${windowLabel(w)}`,
      evidenceAr: `قاعدةُ ما بعد استبدال الركبة (سليم): لا ثنيَ فوق 90° أسبوعاً من تاريخ العملية لحماية الجرح، ما لم تقل تعليماتُ الجرّاح غيرَ ذلك${surgeonNote}` });
  }
  if (procedures.includes("meniscal_repair")) {
    const w = windowOf(POSTOP_DEFAULT_DAYS.meniscal_repair, surgeryDate, order, orderUntil, opts.asOf, "ستّةُ أسابيع من تاريخ العملية (الأسوأ من 4–6)", "6 weeks from surgery (worst of 4–6)");
    if (w) {
      push({ key: "no_loaded_knee_flexion", rule: "meniscal_repair_loaded_flexion", untilDate: w.untilDate, windowEn: w.en,
        labelAr: `لا ثنيَ للركبة مع التحميل — ${windowLabel(w)}`,
        evidenceAr: `قاعدةُ ما بعد خياطة الغضروف (سليم): الثنيُ مع التحميل ممنوعٌ 4–6 أسابيع (ستّةٌ افتراضاً)${meniscalWorstCase ? "؛ ومسارُ الغضروف غيرُ مسجَّل فيُعامَل خياطةً (الأسوأ)" : ""}${surgeonNote}` });
      out.cautions.push({ key: "meniscal_unloaded_flexion", ar: "خياطةُ الغضروف: الثنيُ بلا تحميل مسموحٌ بحسب تعليمات الجرّاح (ونطاقُه منها)",
        en: "Meniscal repair: non-weight-bearing knee flexion is allowed only within the surgeon's instructions (range per the surgeon)." });
    }
  }
  if (procedures.includes("acl")) {
    const swelling = typeof mod.swellingStroke === "string" && ACL_SEVERE_SWELLING.includes(mod.swellingStroke);
    const pain = typeof core.painNow === "number" && core.painNow >= ACL_SEVERE_PAIN;
    if (swelling || pain) {
      const why = [swelling ? `تورّمٌ شديد (${mod.swellingStroke})` : null, pain ? `ألمٌ شديد (${core.painNow} من 10)` : null].filter(Boolean).join(" و");
      push({ key: "knee_flexion_limit", limitDeg: 90, joint: "knee", rule: "acl_severe_swelling_pain", untilDate: null, windowEn: "while the examination records severe swelling or pain",
        labelAr: `لا ثنيَ للركبة فوق 90° — بلا نهاية ما دامت المعاينةُ تسجّل ${why}`,
        evidenceAr: `قاعدةُ ما بعد الرباط الصليبيّ (سليم): لا قيدَ افتراضيّاً على الثني فوق 90° إلّا مع ${why} في المعاينة` });
    }
    if (order === "forbids") {
      const w = windowOf(null, surgeryDate, order, orderUntil, opts.asOf, "", "");
      if (w) push({ key: "knee_flexion_limit", limitDeg: 90, joint: "knee", rule: "acl_surgeon_forbids", untilDate: w.untilDate, windowEn: w.en,
        labelAr: `لا ثنيَ للركبة فوق 90° — ${windowLabel(w)}`,
        evidenceAr: `قاعدةُ ما بعد الرباط الصليبيّ (سليم): تعليماتُ الجرّاح تمنع الثنيَ فوق 90°${surgeonNote}` });
    }
  }
  if (procedures.includes("tha")) {
    const w = windowOf(POSTOP_DEFAULT_DAYS.tha, surgeryDate, order, orderUntil, opts.asOf, "ستّةُ أسابيع من تاريخ العملية حتى التئام المحفظة", "6 weeks from surgery until capsule healing");
    if (w) {
      const approach = typeof mod.thaApproach === "string" ? mod.thaApproach : "";
      const internal = approach !== "anterior", external = approach !== "posterior";
      const approachAr = approach === "posterior" ? "المدخلُ الخلفيّ" : approach === "anterior" ? "المدخلُ الأماميّ"
        : approach === "lateral" || approach === "anterolateral" ? "مدخلٌ وحشيّ لم يحدّد سليم قيدَه — يُعامَل بالأسوأ (الدورانان)"
        : "مدخلُ العملية غير معروف — يُعامَل بالأسوأ (الدورانان)";
      const ev = (what: string) => `قاعدةُ ما بعد استبدال الورك (سليم): ${approachAr} ⟵ ${what} ستّةَ أسابيع على الأقلّ من العملية أو بحسب الجرّاح${surgeonNote}`;
      if (internal) push({ key: "no_hip_internal_rotation", rule: "tha_no_internal_rotation", untilDate: w.untilDate, windowEn: w.en,
        labelAr: `لا تدويرَ داخليّاً للورك (ولا ساقاً على ساق) — ${windowLabel(w)}`, evidenceAr: ev("لا دورانَ داخليّاً (تجنّبُ الخلع الخلفيّ)") });
      if (external) push({ key: "no_hip_external_rotation", rule: "tha_no_external_rotation", untilDate: w.untilDate, windowEn: w.en,
        labelAr: `لا تدويرَ خارجيّاً للورك — ${windowLabel(w)}`, evidenceAr: ev("لا دورانَ خارجيّاً (تجنّبُ الخلع الأماميّ)") });
      if (approach === "posterior") out.cautions.push({ key: "tha_posterior_mild_er", ar: `المدخلُ الخلفيّ: الدورانُ الخارجيّ الخفيف للورك ليس ممنوعاً — بحذر (${windowLabel(w)})`,
        en: `Posterior approach: mild hip external rotation is not forbidden but needs caution (${w.untilDate ? `until ${w.untilDate}` : "no end date"}).` });
    }
  }
  if (procedures.includes("rotator_cuff")) {
    const w = windowOf(null, surgeryDate, order, orderUntil, opts.asOf, "لا تعليماتٍ واضحة من الجرّاح — حتى تُسجَّل", "no clear surgeon instructions — until they are recorded");
    if (w) push({ key: "shoulder_passive_only", rule: "rotator_cuff_passive_only", untilDate: w.untilDate, windowEn: w.en,
      labelAr: `الكتفُ بعد إصلاح الكفّة: تمارينُ سلبية وبندولية وحدها — ${windowLabel(w)}`,
      evidenceAr: `قاعدةُ ما بعد إصلاح الكفّة (سليم): بلا تعليماتٍ واضحة من الجرّاح تُسمح التمارينُ السلبية والبندولية وحدها (حمايةً من التيبّس)${surgeonNote}` });
  }
  return out;
}
