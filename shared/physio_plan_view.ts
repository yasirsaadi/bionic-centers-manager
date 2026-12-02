// **الخطّةُ كما يقرؤها الطبيب ويطبعها المعالج** (§4.hy — طلبُ المالك ٢٠٢٦-١٢-٠٢ «مساعدُ قرارٍ سريريّ سريع»). قاعدةٌ صرفة بلا قاعدة بيانات:
//   • `buildPlanView` — الخطّةُ مرتّبةً بمراحلها وتسلسل الجلسة: لكلّ مرحلةٍ هدفُها ونطاقُ جلساتها، وبنودُ المركز بالترتيب (الأجهزةُ ثمّ التمارين)
//     بوضعيتها وأداتها ومستوى المساعدة وجرعتها الدقيقة بوحداتها ومتى تتدرّج أو تُخفَّف أو تتوقّف، وموعدُ إعادة التقييم؛ والبرنامجُ المنزليّ وحده؛
//     والاحتياطاتُ والإحالةُ العاجلة في رأسها. **بلا تقارير النماذج ولا سجلّات البوّابات.** والتعليماتُ المعدَّلة لقيدٍ تحلّ محلَّ تعليمات البطاقة.
//   • `doctorSummary` — خلاصةُ الطبيب في خمس نقاطٍ على الأكثر: التشخيص · أهمُّ ما يدعمه · ما يستدعي الاستبعاد أو ما ينقص · أهمُّ قيود السلامة ·
//     القرارُ التالي — وكلُّ نقطةٍ تقول ما قاسه الطبيب وما استنتجه Bionic AI. حتميّةٌ بلا نموذج: لا تأخيرَ ولا كلفة.
//   • `doseChecks` — اتّساقُ الجرعة مع الهدف وقدرة المريض الموثَّقة (التهيّجُ والألمُ ومستوى المشي): تنبيهاتٌ للطبيب، لا تُطبع للمعالج.
import type { PlanSnapshot } from "./physio_plan_versions";
import { CONSTRAINT_LABELS, type ConstraintCardTexts, type ConstraintFinding, type ExamConstraint } from "./physio_constraint_gate";

export const REASSESS_DAYS = 28;

export interface PlanViewItem {
  kind: "device" | "exercise"; order: number; nameAr: string; nameEn: string | null;
  /** هدفُ البند في فحص القيود (`exercise:<مرحلة>:<رقم>` · `device:<رمز>`) — لتعليم المخالف في الورقة. */ target: string;
  position: string | null; equipment: string | null; assistance: string | null; steps: string[]; adapted: boolean;
  dose: string; progression: string | null; stopIf: string | null; note: string | null;
}
export interface PlanViewPhase {
  position: number; nameAr: string; sessions: string; goal: string | null; progressWhen: string | null; education: string | null;
  items: PlanViewItem[]; reassessAt: string | null;
}
export interface PlanView {
  draft: boolean; version: number | null; versionAt: string | null; versionBy: string | null;
  titleAr: string; protocolTitle: string | null; mode: PlanSnapshot["mode"];
  dose: { totalSessions: number | null; sessionsPerWeek: number | null; sessionMinutes: number | null; weeks: number | null };
  precautions: string[]; stopRules: string[]; forbidden: string[]; urgentReferral: string[]; constraints: string[];
  measures: { nameAr: string; unitAr: string | null; min: number; max: number; higherIsBetter: boolean }[];
  phases: PlanViewPhase[]; home: { text: string | null; exercises: { nameAr: string; dose: string }[] };
  reassessAt: string | null;
}

const lines = (t: string | null | undefined): string[] =>
  String(t ?? "").split(/\n+/).map((l) => l.replace(/^\s*(?:[0-9٠-٩]+[.)\-–]|[•\-–*])\s*/, "").trim()).filter(Boolean);
const ar = (n: number | null | undefined) => (n == null ? "" : String(n));
/** الجرعةُ الدقيقة بوحداتها — جرعةُ البند ثمّ جرعةُ البطاقة. */
export function doseText(x: { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; doseNote: string | null },
  card?: { sets: number | null; reps: number | null; holdSeconds: number | null; restSeconds: number | null; perSide?: boolean; doseNote: string | null } | null): string {
  const sets = x.sets ?? card?.sets ?? null, reps = x.reps ?? card?.reps ?? null, hold = x.holdSeconds ?? card?.holdSeconds ?? null, rest = x.restSeconds ?? card?.restSeconds ?? null;
  const side = card?.perSide ? " لكلّ جانب" : "";
  const bits = [
    sets && reps ? `${ar(sets)} مجموعات × ${ar(reps)} تكرار${side}` : sets ? `${ar(sets)} مجموعات` : reps ? `${ar(reps)} تكرار${side}` : null,
    hold ? `ثبات ${ar(hold)} ثانية` : null, rest ? `راحة ${ar(rest)} ثانية` : null, x.doseNote ?? card?.doseNote ?? null,
  ].filter(Boolean);
  return bits.join(" · ") || "حسب البطاقة";
}
const addDays = (iso: string, days: number): string => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export interface PlanViewInput {
  snapshot: PlanSnapshot; draft: boolean; version: number | null; versionAt: string | null; versionBy: string | null; protocolTitle: string | null;
  cards: ReadonlyMap<number, ConstraintCardTexts & { homeSuitable?: boolean }>; constraints: readonly ExamConstraint[];
  /** يومُ بدء العدّ لإعادة التقييم: يومُ الاعتماد، أو اليومُ للمسوّدة. */ startDay: string;
  urgentReferral: readonly string[];
}

/** قاعدةُ التوقّف للبند: ما في اللقطة إن حملت الحقلَ (ولو `null`)، وإلّا البطاقةُ الحيّة. */
export function snapStopIf(card: unknown, live: string | null): string | null {
  if (card && typeof card === "object" && Object.prototype.hasOwnProperty.call(card, "stopIf")) {
    const v = (card as { stopIf?: unknown }).stopIf;
    return typeof v === "string" ? v : null;
  }
  return live;
}

/** **الخطّةُ مرتّبةً للمعالج** — من اللقطة نفسِها التي تُعتمد أو اعتُمدت. */
export function buildPlanView(i: PlanViewInput): PlanView {
  const s = i.snapshot;
  const weeks = s.totalSessions && s.sessionsPerWeek ? Math.ceil(s.totalSessions / s.sessionsPerWeek) : null;
  const perWeek = s.sessionsPerWeek && s.sessionsPerWeek > 0 ? s.sessionsPerWeek : null;
  //  إعادةُ التقييم: كلَّ ٢٨ يوماً (`REASSESS_EVERY_DAYS`)، وفي آخر كلّ مرحلة بعدد أسابيعها حين يُعرف العدد في الأسبوع.
  const phaseEndDay = (to: number | null) => (to && perWeek ? addDays(i.startDay, Math.ceil((to / perWeek) * 7)) : null);
  const devices: PlanViewItem[] = s.devices.map((d, k) => ({
    kind: "device", order: k + 1, target: `device:${d.deviceCode}`, nameAr: d.nameAr, nameEn: d.nameEn ?? null, position: null, equipment: null, assistance: null,
    steps: lines(d.parameters), adapted: false,
    dose: [d.minutes ? `${ar(d.minutes)} دقيقة` : null, d.everyDays ? `كلّ ${ar(d.everyDays)} ${d.everyDays === 1 ? "يوم" : "أيّام"}${d.times ? ` × ${ar(d.times)} مرّات` : ""}` : "كلّ جلسة",
      d.use === "adjunct" ? "مساعد" : "أساسيّ"].filter(Boolean).join(" · "),
    progression: null, stopIf: null, note: d.note ?? null,
  }));
  const phases: PlanViewPhase[] = s.phases.slice().sort((a, b) => a.position - b.position).map((ph) => {
    const ex: PlanViewItem[] = ph.exercises.map((x, k) => {
      const c = i.cards.get(x.exerciseId) ?? null;
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      return {
        kind: "exercise", order: devices.length + k + 1, target: `exercise:${ph.position}:${x.exerciseId}`, nameAr: x.nameAr, nameEn: x.nameEn ?? null,
        position: adapted ? null : (c?.startPosition ?? null), equipment: c?.equipment ?? null,
        //  مستوى المساعدة: الأسهلُ من البطاقة (يخفَّف إليه)، والأصعبُ للتدرّج.
        assistance: adapted ? null : (c?.easier ?? null),
        steps: adapted ? lines(x.adaptedAr) : lines(x.card?.steps ?? c?.steps),
        adapted, dose: doseText(x, x.card?.dose ?? null), progression: adapted ? null : (c?.harder ?? null),
        //  قاعدةُ التوقّف من لقطة النسخة — تعديلُ البطاقة في المكتبة بعد الاعتماد لا يغيّر ورقةً معتمَدة، **ولا الفارغةَ فيها** (`null` محفوظٌ عمداً)؛
        //  والبطاقةُ الحيّة للّقطة القديمة التي لا تحمل الحقلَ أصلاً (مراجعةُ Codex على #857).
        stopIf: snapStopIf(x.card, c?.stopIf ?? null), note: x.note ?? null,
      };
    });
    return {
      position: ph.position, nameAr: ph.nameAr,
      sessions: ph.sessionFrom && ph.sessionTo ? `الجلسات ${ar(ph.sessionFrom)}–${ar(ph.sessionTo)}` : ph.timeframe ?? "",
      goal: ph.goals, progressWhen: ph.progressCriteria, education: ph.education,
      items: [...devices, ...ex], reassessAt: phaseEndDay(ph.sessionTo),
    };
  });
  const homeEx = s.phases.flatMap((ph) => ph.exercises).filter((x) => i.cards.get(x.exerciseId)?.homeSuitable)
    .map((x) => ({ nameAr: x.nameAr, dose: doseText(x, x.card?.dose ?? null) }));
  return {
    draft: i.draft, version: i.version, versionAt: i.versionAt, versionBy: i.versionBy, titleAr: s.titleAr, protocolTitle: i.protocolTitle, mode: s.mode,
    dose: { totalSessions: s.totalSessions, sessionsPerWeek: s.sessionsPerWeek, sessionMinutes: s.sessionMinutes, weeks },
    precautions: lines(s.texts.precautionsAr), stopRules: lines(s.texts.stopRulesAr),
    forbidden: s.forbidden.map((f) => `${f.nameAr}: ${f.reasonAr}`), urgentReferral: i.urgentReferral.slice(),
    constraints: i.constraints.map((c) => c.labelAr),
    measures: (s.measures ?? []).map((m) => ({ nameAr: m.nameAr, unitAr: m.unitAr, min: m.min, max: m.max, higherIsBetter: m.higherIsBetter })),
    phases, home: { text: s.texts.homeProgramAr, exercises: homeEx }, reassessAt: addDays(i.startDay, REASSESS_DAYS),
  };
}

// ══ اتّساقُ الجرعة ═══════════════════════════════════════════════════════════════════════════════════════
export interface DoseCheck { severity: "warning" | "info"; textAr: string }
/** **اتّساقُ الجرعة مع قدرة المريض الموثَّقة** — التهيّجُ العالي والألمُ الشديد ومستوى المشي المنخفض ضدّ جرعاتٍ عالية أو وقوف. */
export function doseChecks(s: PlanSnapshot, exam: { irritability?: string | null; painNow?: number | null; painWorstWeek?: number | null; fac?: string | number | null }): DoseCheck[] {
  const out: DoseCheck[] = [];
  const first = s.phases.slice().sort((a, b) => a.position - b.position)[0];
  const heavy = (first?.exercises ?? []).filter((x) => (x.sets ?? x.card?.dose?.sets ?? 0) >= 4 || (x.reps ?? x.card?.dose?.reps ?? 0) >= 20);
  if (exam.irritability === "high" && heavy.length) {
    out.push({ severity: "warning", textAr: `التهيّجُ «عالٍ» في المعاينة، وفي المرحلة الأولى جرعةٌ عالية (${heavy.map((x) => x.nameAr).join("، ")}) — خفّفها أو أكّد أنّها مقصودة` });
  }
  if ((exam.painWorstWeek ?? exam.painNow ?? 0) >= 8 && (s.sessionMinutes ?? 0) > 60) {
    out.push({ severity: "warning", textAr: "الألمُ 8 من 10 فأكثر والجلسةُ أطولُ من ستّين دقيقة — راجِع مدّتها" });
  }
  const fac = typeof exam.fac === "string" ? Number(exam.fac.replace(/\D/g, "")) : exam.fac ?? null;
  if (fac != null && Number.isFinite(fac) && fac <= 2) {
    const standing = s.phases.flatMap((p) => p.exercises).filter((x) => /(واقف|وقوف|stand|squat|walk|مشي)/i.test(`${x.nameAr} ${x.nameEn} ${x.card?.steps ?? ""}`));
    if (standing.length) out.push({ severity: "warning", textAr: `مستوى المشي (FAC ${fac}) منخفض، وفي الخطّة تمارينُ وقوفٍ أو مشي (${standing.slice(0, 4).map((x) => x.nameAr).join("، ")}) — بمساعدةٍ مباشرة أو استبدال` });
  }
  if (!s.phases.some((p) => p.goals && p.goals.trim())) out.push({ severity: "info", textAr: "لا هدفَ مكتوبٌ للمراحل — أضِف هدفاً قابلاً للقياس" });
  return out;
}

// ══ خلاصةُ الطبيب ═══════════════════════════════════════════════════════════════════════════════════════
export type SummarySource = "doctor" | "agent" | "system";
export interface SummaryPart { textAr: string; source: SummarySource; sourceAr: string }
/** نقطةٌ بمصدرها، و`also` جزءٌ ثانٍ بمصدرٍ مختلف في النقطة نفسِها (المسارُ الذي اختاره Bionic AI بجانب تشخيص الطبيب) — لا يُنسب ما استنتجه النموذجُ إلى الطبيب. */
export interface SummaryPoint { key: "diagnosis" | "support" | "missing" | "safety" | "next"; titleAr: string; textAr: string; source: SummarySource; sourceAr: string; also?: SummaryPart }
export const SOURCE_AR: Record<SummarySource, string> = { doctor: "قاسه الطبيب", agent: "استنتجه Bionic AI", system: "من قواعد التطبيق" };

export interface SummaryInput {
  diagnosis: string | null; chiefComplaint: string | null;
  /** التشخيصُ كما اختاره الطبيبُ في خانات المعاينة (الحالةُ والمرحلةُ والعملية) — يُقدَّم على النصّ الحرّ. */ diagnosisStructured?: string | null;
  measured: { labelAr: string; value: string }[];
  protocolTitle: string | null; mode: PlanSnapshot["mode"] | null; agentAssumptions: readonly string[];
  missing: readonly string[]; redFlags: readonly { questionAr: string; actionAr: string }[];
  constraints: readonly ExamConstraint[]; forbidden: readonly string[]; findings: readonly ConstraintFinding[];
  questionsPending: number; doseChecks: readonly DoseCheck[]; hasPlan: boolean;
}
const clip = (t: string, n = 220) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
/** **نصٌّ قصيرٌ كاملٌ أو لا شيء** — الجملةُ الأولى إن قصرت؛ لا يُقطع نصُّ الطبيب في وسطه بعلامة حذف (ملاحظةُ المالك على المقترح ١٣). */
export function shortWhole(t: string | null | undefined, max = 110): string | null {
  const s = (t ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const first = s.split(/(?<=[.!؟?؛\n])\s|[\n]/)[0]?.replace(/[.؛]$/, "").trim() ?? "";
  return first && first.length <= max ? first : null;
}
const hasLatin = (t: string) => /[A-Za-z]{3,}/.test(t);
/** «بندٌ واحد · بندان · ٣ بنود · ١١ بنداً» — العددُ مع معدوده. */
const items = (n: number) => (n === 1 ? "بنداً واحداً" : n === 2 ? "بندين" : n <= 10 ? `${n} بنود` : `${n} بنداً`);

/** **خمسُ نقاطٍ على الأكثر**، وكلٌّ بمصدره — بلا تقارير النماذج. */
export function doctorSummary(i: SummaryInput): SummaryPoint[] {
  const pts: SummaryPoint[] = [];
  const pt = (key: SummaryPoint["key"], titleAr: string, textAr: string, source: SummarySource, also?: { textAr: string; source: SummarySource }) => pts.push({
    key, titleAr, textAr: clip(textAr), source, sourceAr: SOURCE_AR[source], ...(also ? { also: { textAr: clip(also.textAr, 160), source: also.source, sourceAr: SOURCE_AR[also.source] } } : {}) });
  //  ١. التشخيص — **ما وثّقه الطبيب**: الحالةُ المختارة في خانات المعاينة أوّلاً (قصيرةٌ ومفهومة)، ثمّ نصُّه الحرّ إن كان قصيراً كاملاً أو جملتُه الأولى —
  //  لا مطلعُ الشكوى مقطوعاً. والبروتوكولُ الذي اختاره Bionic AI جزءٌ ثانٍ بمصدره، لا تحت «قاسه الطبيب».
  const pathway = i.protocolTitle ? `المسارُ المقترح: ${i.protocolTitle}` : i.mode === "out_of_library" ? "المسارُ المقترح خارج المكتبة" : null;
  const dx = (i.diagnosisStructured ?? "").trim() || shortWhole(i.diagnosis) || shortWhole(i.chiefComplaint);
  if (dx) pt("diagnosis", "التشخيص", dx, "doctor", pathway ? { textAr: pathway, source: "agent" } : undefined);
  else if (i.diagnosis || i.chiefComplaint) pt("diagnosis", "التشخيص", "مكتوبٌ نصّاً طويلاً في المعاينة — اقرأه هناك", "doctor", pathway ? { textAr: pathway, source: "agent" } : undefined);
  else pt("diagnosis", "التشخيص", "لا تشخيصَ موثّقاً في المعاينة", "system", pathway ? { textAr: pathway, source: "agent" } : undefined);
  //  ٢. أهمُّ النتائج الداعمة — ما قاسه الطبيب وحده.
  if (i.measured.length) pt("support", "أهمُّ ما يدعمه من المعاينة", i.measured.slice(0, 5).map((m) => `${m.labelAr}: ${m.value}`).join(" · "), "doctor");
  //  ٣. ما يستدعي الاستبعاد أو ما ينقص — **بالعربية وحدها وبلا نسخ**: افتراضاتُ Bionic AI مكتوبةٌ بالإنكليزية في الخطّة، فتُذكر بعددها والعربيةُ منها وحدها
  //  (ملاحظةُ المالك على المقترح ١٣)، والنقصُ يُقال مباشرةً — ولا يُسكت عنه حين لا نقص.
  const arAssumptions = i.agentAssumptions.filter((a) => a && !hasLatin(a)).slice(0, 1);
  const enAssumptions = i.agentAssumptions.length - arAssumptions.length;
  const miss = [
    ...i.redFlags.map((r) => `علامةُ خطر: ${r.questionAr.replace(/؟$/, "").slice(0, 60)} ⟵ ${r.actionAr.split(/[،,.]/)[0].slice(0, 60)}`),
    ...(i.missing.length ? [`ناقصٌ في المعاينة: ${i.missing.slice(0, 4).join("، ")}${i.missing.length > 4 ? ` وغيرُها (${i.missing.length})` : ""}`] : []),
    ...(i.questionsPending ? [`${i.questionsPending} سؤالٌ من Bionic AI ينتظر جوابك`] : []),
    ...arAssumptions.map((a) => `افترض Bionic AI: ${clip(a, 90)}`),
    ...(enAssumptions > 0 ? [`بنى Bionic AI الخطّةَ على ${enAssumptions} ${enAssumptions === 1 ? "افتراضٍ" : "افتراضات"} لم تؤكّدها المعاينة — تفاصيلُها في الاقتراح`] : []),
  ];
  if (miss.length) pt("missing", "ما يستدعي الاستبعاد أو ما ينقص", miss.join(" · "), i.redFlags.length || i.missing.length ? "doctor" : "agent");
  else pt("missing", "ما يستدعي الاستبعاد أو ما ينقص", "لا علامةَ خطر ولا نقصَ في المعاينة", "system");
  //  ٤. أهمُّ قيود السلامة.
  const safety = [...i.constraints.map((c) => CONSTRAINT_LABELS[c.key] ?? c.labelAr), ...i.forbidden.slice(0, 3)];
  if (safety.length) pt("safety", "أهمُّ قيود السلامة", safety.join(" · "), i.constraints.some((c) => c.source === "exam_field" || c.source === "exam_text") ? "doctor" : "system");
  //  ٥. القرارُ التالي.
  const violations = i.findings.filter((f) => f.kind === "violation").length, unverified = i.findings.filter((f) => f.kind === "unverified").length;
  const next = i.redFlags.some(Boolean) ? "أحِل المريضَ بحسب علامة الخطر أوّلاً — الخطّةُ لا تُنفَّذ قبل قرارها"
    : i.questionsPending ? "أجب أسئلةَ Bionic AI في الاستمارة (جولةٌ واحدة) ليكمل الخطّة"
    : violations ? `صحّح ${items(violations)} ${violations === 1 ? "يخالف" : "تخالف"} قيودَ المعاينة في «قيود المعاينة»`
    : unverified ? `راجِع ${items(unverified)} لم يُتحقَّق من توافقها مع القيود`
    : i.doseChecks.some((d) => d.severity === "warning") ? "راجِع تنبيهاتِ الجرعة ثمّ اعتمد أو عدّل"
    : i.hasPlan ? "راجِع الخطّةَ كاملةً واطبع المسوّدة إن شئت، ثمّ وقّع واعتمد" : "اطلب خطّةً من Bionic AI أو اكتبها يدوياً";
  pt("next", "القرارُ التالي", next, "system");
  return pts.slice(0, 5);
}

// ══ ورقةُ التنفيذ المختصرة (§4.ia — توجيهُ المالك ٢٠٢٦-١٢-٠٢) ═══════════════════════════════════════════════
//   أربعةُ أقسامٍ بالترتيب يقرؤها الطبيبُ والمعالجُ فوراً: التشخيصُ وما يمنع البدء · جدولُ الأجهزة بجرعتها الفردية المنفَّذة · جدولُ التمارين بصورها ·
//   توصياتٌ قصيرة للمريض. كلُّ رقمٍ فيها من الجدول الفعليّ (`planSchedule`) — المصدرُ نفسُه للشاشة والطباعة وملخّص التجربة.
import { blockingScheduleIssues, deviceCountAr, deviceFrequencyAr, planSchedule, sessionsText, type PlanSchedule } from "./physio_plan_schedule";
import { DEVICE_REQUIRED_SETTINGS } from "./physio_device_settings";
import { EXERCISE_DEVICE_CODE, SHOCKWAVE_DEVICE_CODE, isOffOnShockwaveDay } from "./physio_plans";
import { btlModelById, unitAr } from "./btl_devices";

export interface ExecDeviceRow {
  deviceCode: string; target: string; nameAr: string;
  /** أيّامُ الاستخدام أو التباعد — من الجدول الفعليّ. */ frequency: string;
  /** عددُ مرّاته في الخطّة كلِّها (ومعه ما بعد الزيارات). */ count: string;
  minutes: number | null; intensity: string | null; intensityMissing: boolean; stop: string | null;
  /** بديلان يتناوبان — «أحدهما فقط» في الزيارة. */ alternates: string[];
}
export interface ExecImage { key: string; url: string; credit: string | null }
export interface ExecExerciseRow {
  target: string; group: "center" | "home"; phase: number | null; nameAr: string; image: ExecImage | null; imageMissing: boolean;
  dose: string; when: string; adapted: boolean; steps: string[]; stopIf: string | null;
}
export interface ExecSheet {
  diagnosis: { line: string | null; blockers: string[] };
  devices: ExecDeviceRow[]; noDevices: boolean;
  exercises: ExecExerciseRow[]; missingImages: number;
  tips: string[];
  schedule: PlanSchedule; sessionLines: string[];
}
export interface ExecSheetInput {
  snapshot: PlanSnapshot; cards: PlanViewInput["cards"]; diagnosisLine: string | null; extraBlockers?: readonly string[];
  findings: readonly { target: string; kind: string; itemLabelAr: string }[];
  /** رابطُ صورة البطاقة من رمزها — `null` إن لم يكن ملفُّها في المكتبة. */ imageUrl: (key: string) => ExecImage | null;
}

/** الشدّةُ كما كُتبت: البرنامجُ أو القيمُ الاحتياطية من موديل الجهاز، أو إعداداتُ البروتوكول — ولا تُخترع. */
function intensityOf(d: PlanSnapshot["devices"][number]): { text: string | null; missing: boolean } {
  const bits: string[] = [];
  if (d.btl?.program) bits.push(`البرنامج: ${d.btl.program}`);
  const model = d.btl ? btlModelById(d.btl.modelId) : null;
  for (const f of d.btl?.fallback ?? []) bits.push(`${f.labelAr ?? model?.params.find((p) => p.key === f.key)?.labelAr ?? f.key} ${f.value} ${unitAr(f.unit)}`);
  const proto = Object.entries(d.protocolParams ?? {}).filter(([, v]) => String(v ?? "").trim()).map(([, v]) => String(v).trim());
  if (!bits.length && proto.length) bits.push(...proto.slice(0, 3));
  if (bits.length) return { text: bits.join(" · "), missing: false };
  const needs = (DEVICE_REQUIRED_SETTINGS[d.deviceCode] ?? []).length > 0 || (model?.params.length ?? 0) > 0;
  return { text: null, missing: needs };
}

export function buildExecSheet(i: ExecSheetInput): ExecSheet {
  const s = i.snapshot;
  const sch = planSchedule(s);
  const hasShock = s.devices.some((d) => d.deviceCode === SHOCKWAVE_DEVICE_CODE);
  const rotationNames = sch.rotation.map((r) => r.nameAr);
  const devices: ExecDeviceRow[] = s.devices.filter((d) => d.deviceCode !== EXERCISE_DEVICE_CODE).map((d) => {
    const rot = sch.rotation.find((x) => x.deviceCode === d.deviceCode);
    const count = deviceCountAr(d.deviceCode, sch);
    const it = intensityOf(d);
    const stop = d.deviceCode === SHOCKWAVE_DEVICE_CODE ? "لا جهازَ حراريّ ولا أمواجَ فوق صوتية في يومها"
      : hasShock && isOffOnShockwaveDay(d.deviceCode) ? "لا يُعطى يومَ الموجات الصادمة" : null;
    return { deviceCode: d.deviceCode, target: `device:${d.deviceCode}`, nameAr: d.nameAr, frequency: deviceFrequencyAr(d.deviceCode, sch, { after: false }), count,
      minutes: d.minutes, intensity: it.text, intensityMissing: it.missing, stop,
      alternates: rot && rotationNames.length > 1 ? rotationNames.filter((n) => n !== rot.nameAr) : [] };
  });
  //  التمارين: في المركز بمراحلها، ثمّ ما يصلح للبيت مرّةً واحدة — بصورة البطاقة المعتمدة أو نقصِها صراحةً.
  const perWeek = s.sessionsPerWeek;
  const imageOf = (x: PlanSnapshot["phases"][number]["exercises"][number]): ExecImage | null => {
    for (const im of (x.card?.images ?? []) as any[]) { const k = typeof im?.key === "string" ? im.key : null; const r = k ? i.imageUrl(k) : null; if (r) return r; }
    return null;
  };
  const exRows: ExecExerciseRow[] = [];
  const phases = s.phases.slice().sort((a, b) => a.position - b.position);
  for (const ph of phases) {
    const range = ph.sessionFrom && ph.sessionTo ? `الجلسات ${ph.sessionFrom}–${ph.sessionTo}` : ph.timeframe ?? `المرحلة ${ph.position}`;
    for (const x of ph.exercises) {
      const c = i.cards.get(x.exerciseId) ?? null;
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      const image = adapted ? null : imageOf(x);
      exRows.push({ target: `exercise:${ph.position}:${x.exerciseId}`, group: "center", phase: ph.position, nameAr: x.nameAr, image,
        imageMissing: !image, dose: doseText(x, x.card?.dose ?? null),
        when: `المرحلة ${ph.position} · ${range} · في المركز${perWeek ? ` (${perWeek} مرّات في الأسبوع)` : ""}`, adapted,
        steps: adapted ? lines(x.adaptedAr) : [], stopIf: snapStopIf(x.card, c?.stopIf ?? null) });
    }
  }
  const seenHome = new Set<number>();
  for (const ph of phases.slice().reverse()) {
    for (const x of ph.exercises) {
      if (seenHome.has(x.exerciseId) || !i.cards.get(x.exerciseId)?.homeSuitable) continue;
      seenHome.add(x.exerciseId);
      const adapted = Boolean(x.adaptedAr && x.adaptedAr.trim());
      const image = adapted ? null : imageOf(x);
      exRows.push({ target: `exercise:${ph.position}:${x.exerciseId}`, group: "home", phase: null, nameAr: x.nameAr, image, imageMissing: !image,
        dose: doseText(x, x.card?.dose ?? null), when: "في البيت بين الزيارات", adapted, steps: adapted ? lines(x.adaptedAr) : [], stopIf: null });
    }
  }
  //  ما يمنع البدء: الجدولُ وقيودُ المعاينة وما يمرّره الخادم (علامةُ خطرٍ تنتظر قراراً، سؤالٌ ينتظر جواباً).
  const blockers = [
    ...blockingScheduleIssues(sch).map((x) => x.reasonAr),
    ...i.findings.filter((f) => f.kind === "violation").map((f) => `يخالف قيدَ المعاينة: ${f.itemLabelAr}`),
    ...(i.findings.some((f) => f.kind === "unverified") ? [`بنودٌ لم يُتحقَّق من توافقها مع قيود المعاينة: ${i.findings.filter((f) => f.kind === "unverified").length}`] : []),
    ...(i.extraBlockers ?? []),
  ];
  const tips = [
    ...lines(s.texts.stopRulesAr).slice(0, 4).map((l) => `أوقف واطلب المساعدة إذا: ${l.replace(/^(?:توقّف|أوقف)\s*(?:إذا|عند)?\s*/, "")}`),
    ...lines(s.texts.precautionsAr).slice(0, 4),
  ];
  return { diagnosis: { line: i.diagnosisLine, blockers }, devices, noDevices: devices.length === 0, exercises: exRows,
    missingImages: exRows.filter((r) => r.imageMissing).length, tips, schedule: sch,
    sessionLines: sch.templates.map((t) => `${sessionsText(t.sessions).replace(/^/, "الجلسات ")}: ${t.items.map((x) => `${x.nameAr} ${x.minutes ?? "؟"}`).join(" + ")} = ${t.minutes} دقيقة${t.over ? ` — أكثرُ من ${s.sessionMinutes}` : ""}`) };
}
