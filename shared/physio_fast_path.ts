// **المسارُ السريع — وضعُ الاختبار** (§4.hz): خشونةُ الركبة وألمُ أسفل الظهر غير النوعيّ وحدهما.
//
// قاعدةٌ حتمية تقرّر هل تصلح المعاينةُ للمسار السريع قبل أيّ نداءٍ للنموذج: شروطُ دخولٍ وشروطُ استبعاد، **وكلُّ خروجٍ بسببه بالعربية**.
// والمسارُ السريع كاتبٌ واحد بلا بحثٍ في الإنترنت ولا أسئلة، على بروتوكول المكتبة المختار وحده، **والبوّاباتُ الحتمية هي المراجع**.
// **وهو للتجربة وحدها** (`kind = 'eval'` — قيدُ القاعدة `ck_paj_fast_eval`): لا خطّةَ تُحفظ ولا مريضَ يُعالَج به.
//
// **حدودُ الدخول اقتراحٌ للتحقّق السريريّ** لا دليلٌ مكتوب: العمرُ ٤٥ لخشونة الركبة من معيار التشخيص السريريّ عند NICE (NG226 · 2022)،
// والباقي استبعادٌ محافظ — كلُّ ما يحتاج حكماً فردياً يخرج إلى المسار الكامل. يراجعها سليم قبل أيّ استعمالٍ سريريّ.
import {
  conditionOf, examCautionInputsMissing, examMustAskBeforePlan, examUnknownSet, examV2Acuity, isExamV2, redFlagsOf, sheetUnknownKeys,
  redFlagsUnknownOf, sheetUnknownFreeSet,
} from "./physio_exam_v2";
import { examConstraints } from "./physio_constraint_gate";

/** البروتوكولاتُ الثلاثة للمسار السريع — رموزُ المكتبة. */
export const FAST_PATH_PROTOCOLS = { knee_oa: "knee-oa-geriatric", lbp_acute: "lbp-acute-adult", lbp_chronic: "lbp-chronic-adult" } as const;
export type FastPathway = "knee_oa" | "lbp_nonspecific";
export const FAST_PATHWAY_AR: Record<FastPathway, string> = { knee_oa: "خشونةُ الركبة", lbp_nonspecific: "ألمُ أسفل الظهر غير النوعيّ" };

/** الهدفُ الذي طلبه المالك لزمن الخطّة. */
export const FAST_PATH_TARGET_MS = 60_000;
/** أقلُّ عيّنةٍ يُذكر عندها الوسيط، وأقلُّها للمئين ٩٥ — تحتها «عيّنةٌ غير كافية» لا رقمٌ مضلِّل. */
export const LATENCY_MIN_FOR_MEDIAN = 5;
export const LATENCY_MIN_FOR_P95 = 20;
/** عمرُ خشونة الركبة للتشخيص السريريّ بلا صورة (NICE NG226). */
export const KNEE_OA_MIN_AGE = 45;

export interface FastExit { code: string; ar: string }
export interface FastPathVerdict {
  eligible: boolean; pathway: FastPathway | null; protocolCode: string | null;
  /** شروطُ الدخول التي تحقّقت (للعرض). */ entry: string[];
  /** أسبابُ الخروج إلى المسار الكامل — فارغةٌ حين يصلح. */ exits: FastExit[];
}

const X = (code: string, ar: string): FastExit => ({ code, ar });

/**
 * **هل تصلح هذه المعاينةُ للمسار السريع؟** — `texts`: التشخيصُ والشكوى والملاحظاتُ وأجوبةُ Bionic AI (لقيود الحركة المكتوبة نصّاً ولتناقض البداية).
 * الأسبابُ كلُّها تُجمع (لا يقف عند أوّلها) فيرى الطبيبُ ما يُخرجها كاملاً.
 */
export function fastPathEligibility(a: unknown, opts: { today: string; texts: readonly (string | null | undefined)[] }): FastPathVerdict {
  const entry: string[] = [];
  const exits: FastExit[] = [];
  const out = (pathway: FastPathway | null, protocolCode: string | null): FastPathVerdict =>
    ({ eligible: exits.length === 0 && Boolean(protocolCode), pathway, protocolCode, entry, exits });
  if (!isExamV2(a)) { exits.push(X("not_v2", "المعاينةُ ليست على الاستمارة الإلزامية")); return out(null, null); }
  const core = (a.core ?? {}) as Record<string, any>;
  const mod = (a.module ?? {}) as Record<string, any>;
  const cond = conditionOf(core.group, mod.condition);

  //  ١. المسار: المجموعةُ والحالةُ المحدّدة في المعاينة — لا تخمينَ من النصّ.
  let pathway: FastPathway | null = null;
  let protocolCode: string | null = null;
  if (core.group === "hip_knee" && cond?.code === "knee_oa") {
    pathway = "knee_oa"; protocolCode = FAST_PATH_PROTOCOLS.knee_oa; entry.push("المجموعة: خشونةُ الورك والركبة · الحالة: خشونةُ الركبة");
  } else if (core.group === "lumbar" && cond?.code === "nonspecific") {
    pathway = "lbp_nonspecific"; entry.push("المجموعة: أسفل الظهر · الحالة: ألمُ ظهرٍ غير نوعيّ");
    const acuity = examV2Acuity(core, opts.today);
    if (!acuity) exits.push(X("onset_unknown", "بدايةُ الأعراض غير معروفة — الحادُّ والمزمن بروتوكولان مختلفان"));
    else { protocolCode = acuity.code === "chronic" ? FAST_PATH_PROTOCOLS.lbp_chronic : FAST_PATH_PROTOCOLS.lbp_acute; entry.push(`المرحلة: ${acuity.ar}`); }
  } else {
    exits.push(X("pathway", "ليست خشونةَ ركبة ولا ألمَ ظهرٍ غير نوعيّ في المعاينة (المجموعةُ والحالة)"));
    return out(null, null);
  }

  //  ٢. العمر.
  const age = typeof core.ageYears === "number" ? core.ageYears : null;
  if (age == null) exits.push(X("age_missing", "العمرُ غير مسجَّل في المعاينة"));
  else if (age < 18) exits.push(X("minor", "دون 18 سنة — بروتوكولاتُ البالغين"));
  else if (pathway === "knee_oa" && age < KNEE_OA_MIN_AGE) exits.push(X("knee_oa_young", `خشونةُ ركبةٍ دون ${KNEE_OA_MIN_AGE} سنة — يُستبعد غيرُها أوّلاً`));
  else entry.push(`العمر: ${age}`);

  //  ٣. السلامة: علاماتُ الخطر، وما ينقص المعاينة، والمجهول، ومدخلاتُ الحذر.
  const flags = redFlagsOf(a);
  if (flags.length) exits.push(X("red_flag", `علامةُ خطر: ${flags.map((f) => f.questionAr.replace(/؟$/, "").slice(0, 60)).join(" · ")}`));
  const mustAsk = examMustAskBeforePlan(a, opts.texts);
  if (mustAsk.length) exits.push(X("exam_incomplete", `ناقصٌ في المعاينة يلزم قبل الخطّة (${mustAsk.length})`));
  const unknown = Array.from(examUnknownSet(a));
  if (unknown.length) exits.push(X("unknown_fields", `«غير معروف / لم يُقَس» في المعاينة (${unknown.length})`));
  const caution = examCautionInputsMissing(a);
  if (caution.length) exits.push(X("caution_inputs", `مدخلاتُ حذرٍ ناقصة (${caution.length})`));

  //  ٤. ما يحتاج حكماً فردياً — يخرج إلى المسار الكامل.
  if (core.surgery === "yes") exits.push(X("post_surgery", "بعد عمليةٍ جراحية لهذه الحالة"));
  if (core.pregnant === "yes") exits.push(X("pregnancy", "حامل"));
  //  «غير معروف — يُعامَل بالأسوأ» في ورقة السلامة (قرارُ المالك ٢٠٢٦-١٢-٠٤) — حكمٌ فرديّ لا مسارٌ سريع.
  //  §4.iv — ومعها النصّيةُ والتواريخ «غير معروف / لم يُقَس» والعلاماتُ الحمراء «لم تُفحص».
  const sheetUnk = [...sheetUnknownKeys(core), ...Array.from(sheetUnknownFreeSet(a)), ...redFlagsUnknownOf(a).map((q) => `redFlags.${q.key}`)];
  if (sheetUnk.length) exits.push(X("sheet_unknown", `ورقةُ السلامة فيها «غير معروف» (${sheetUnk.length})`));
  if (core.cancer === "current" || core.cancerInField === "yes") exits.push(X("cancer", "ورمٌ حاليّ أو في منطقة العلاج"));
  if (core.irritability === "high") exits.push(X("high_irritability", "التهيّجُ عالٍ — الجرعةُ تحتاج حكماً فردياً"));
  const constraints = examConstraints(a, opts.texts);
  if (constraints.length) exits.push(X("explicit_restrictions", `قيودُ حركةٍ أو تحميلٍ صريحة: ${constraints.map((c) => c.labelAr).join(" · ")}`));
  //  الخانةُ الفارغة ليست FAC 0 (`Number(null)` = 0) — مراجعةُ Codex على #858.
  const fac = core.fac == null || core.fac === "" ? NaN : Number(core.fac);
  if (Number.isFinite(fac) && fac <= 3) exits.push(X("low_fac", `مستوى المشي FAC ${fac} — يحتاج إشرافاً أو مساعدة`));

  //  ٥. ما يخصّ كلَّ مسار.
  if (pathway === "lbp_nonspecific") {
    if (mod.belowKnee === "yes") exits.push(X("radicular", "ألمٌ تحت الركبة مع علامةٍ عصبية — اعتلالٌ جذريّ لا غير نوعيّ"));
    if (typeof mod.legPain === "number" && typeof mod.backPain === "number" && mod.legPain > mod.backPain) exits.push(X("leg_dominant", "ألمُ الساق أشدُّ من الظهر"));
    if (mod.startBack === "high") exits.push(X("startback_high", "STarT Back عالٍ — مسارٌ نفسيّ معرفيّ يقرّره الطبيب"));
  } else {
    if (mod.swellingStroke === "2+" || mod.swellingStroke === "3+") exits.push(X("effusion", "تورّمٌ واضح في الركبة (2+ فأكثر)"));
  }
  return out(pathway, protocolCode);
}

// ══ الزمن ═══════════════════════════════════════════════════════════════════════════════════════════════
export interface LatencyStats {
  n: number; medianMs: number | null; p95Ms: number | null; minMs: number | null; maxMs: number | null;
  withinTarget: number; noteAr: string | null;
}
/** المئينُ بطريقة «أقرب رتبة» (nearest-rank) — قيمةٌ قيست فعلاً لا تقديرٌ بين قيمتين. */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}
/** **الوسيطُ والمئينُ ٩٥** — لا يُذكر أيٌّ منهما تحت حدّ عيّنته. */
export function latencyStats(samplesMs: readonly number[]): LatencyStats {
  const s = samplesMs.filter((x) => Number.isFinite(x) && x >= 0).slice().sort((x, y) => x - y);
  const n = s.length;
  const median = n >= LATENCY_MIN_FOR_MEDIAN ? (n % 2 ? s[(n - 1) / 2] : Math.round((s[n / 2 - 1] + s[n / 2]) / 2)) : null;
  const p95 = n >= LATENCY_MIN_FOR_P95 ? percentile(s, 95) : null;
  const noteAr = n === 0 ? "لا قياس بعد"
    : n < LATENCY_MIN_FOR_MEDIAN ? `عيّنةٌ غير كافية (${n} من ${LATENCY_MIN_FOR_MEDIAN} للوسيط)`
    : n < LATENCY_MIN_FOR_P95 ? `المئينُ 95 يحتاج ${LATENCY_MIN_FOR_P95} قياساً (لدينا ${n})` : null;
  return { n, medianMs: median, p95Ms: p95, minMs: n ? s[0] : null, maxMs: n ? s[n - 1] : null, withinTarget: s.filter((x) => x <= FAST_PATH_TARGET_MS).length, noteAr };
}
/**
 * **الحكمُ الإحصائيّ على هدف الدقيقة** — منفصلٌ عن زمن كلّ تجربة: لا حكمَ دون خمس خطط، والوسيطُ وحده دون عشرين، والهدفُ يُحكم عليه بالمئين 95.
 * (زمنُ تجربةٍ واحدة تحت الدقيقة لا يقول إنّ المسارَ يحقّق الهدف.)
 */
export function latencyVerdictAr(s: LatencyStats): string {
  const sec = (ms: number) => (ms / 1000).toFixed(ms < 10_000 ? 1 : 0);
  if (s.n < LATENCY_MIN_FOR_MEDIAN) return `لا حكمَ إحصائيّ — ${s.n} ${s.n === 1 ? "تجربة" : "تجارب"} (يلزم ${LATENCY_MIN_FOR_MEDIAN} للوسيط و${LATENCY_MIN_FOR_P95} للحكم على الهدف)`;
  if (s.n < LATENCY_MIN_FOR_P95 || s.p95Ms == null) return `الوسيط ${sec(s.medianMs ?? 0)} ث — لا حكمَ على هدف الدقيقة قبل ${LATENCY_MIN_FOR_P95} تجربة (لدينا ${s.n})`;
  return s.p95Ms <= FAST_PATH_TARGET_MS ? `الهدفُ متحقّق: المئين 95 = ${sec(s.p95Ms)} ث (≤ 60 ث) في ${s.n} تجربة`
    : `الهدفُ غيرُ متحقّق: المئين 95 = ${sec(s.p95Ms)} ث (> 60 ث) في ${s.n} تجربة`;
}
/** أين قيس: على الخادم المنشور أم في بيئة التطوير — لا يُخلطان أبداً. */
export type RunEnv = "deployed" | "local";
export const RUN_ENV_AR: Record<RunEnv, string> = { deployed: "على الخادم المنشور", local: "قياسٌ محلّيّ (بيئة التطوير)" };

// ══ §4.ix — **أيُّ طريقٍ كُتبت به الخطّة** — للفرق في الزمن والكلفة («تكلفة Bionic AI») ══
//  `fast` المسارُ السريع · `matched` «البروتوكول أوّلاً» (طابق الخادمُ بروتوكولاً وكُتبت بلا بحث) · `library` المكتبةُ ببحثٍ قليل ·
//  `out_of_library` بحثٌ أعمق. ومن نتيجة الوظيفة (`protocolFirst.path`)، وما قبل §4.ix بلا طريق (`null`) إلّا السريع.
export type AgentPath = "fast" | "matched" | "library" | "out_of_library";
export const AGENT_PATH_AR: Record<AgentPath, string> = {
  fast: "المسارُ السريع", matched: "من المكتبة مباشرةً", library: "من المكتبة ببحثٍ قليل", out_of_library: "بحثٌ أعمق (خارج المكتبة)",
};
export function agentPathOf(result: unknown, fastPath: boolean): AgentPath | null {
  if (fastPath) return "fast";
  const p = (result as any)?.protocolFirst?.path;
  return p === "matched" || p === "library" || p === "out_of_library" ? p : null;
}
