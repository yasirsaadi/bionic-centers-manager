// **«البروتوكول أوّلاً»** (§4.ix — طلبُ المالك ٢٠٢٦-١٢-٠٥): قبل أن يبدأ الكاتب يطابق الخادمُ نصَّ التشخيص والشكوى ومجموعةَ المعاينة وحالتَها
// ببروتوكولات المكتبة — **المعتمَدةِ والمسوّداتِ معاً**، ومنها ما حفظه Bionic AI من خطّةٍ «خارج المكتبة» سابقة (`origin = 'opus'`، §4.ha) —
// بقاعدةٍ حتمية واحدة (`shortlistProtocols` في `shared/protocol_search.ts`). **لا يخرج نصُّ المعاينة من هنا**: الكاتبُ يرى الرموزَ والدرجات وحدها.
import { sql } from "drizzle-orm";
import { FIELD_WEIGHTS as W, shortlistProtocols, type SearchField, type ShortlistDoc, type ShortlistEntry } from "@shared/protocol_search";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { conditionOf, isExamV2, libraryProtocolGroupIssue, moduleOf } from "@shared/physio_exam_v2";
import { postOpProcedures } from "@shared/physio_postop_defaults";
import type { ExamRow } from "./context";

/**
 * §4.ix (المراجعة) — **البروتوكولُ القابلُ للاستعمال**: غيرُ مؤرشف، **ومسوّدةُ Bionic AI بلا خطّةٍ مصدر** (حُذفت خطّتُها «خارج المكتبة» — `source_plan_id`
 * يصير NULL) لا تُستعمل ولا تُطابَق حتى يعتمدها المشرف: لا يبقى بروتوكولٌ مقترَح حيّاً لحالاتٍ قادمة بعد أن سُحبت الخطّةُ التي وُلد منها.
 * شرطٌ واحد للفهرس و`get_protocol` والقائمة القصيرة والبوّابة. (`p` اسمُ جدول البروتوكولات في الاستعلام.)
 */
export const USABLE_PROTOCOL_SQL = sql`(NOT p.is_archived AND (p.origin <> 'opus' OR p.status = 'approved' OR p.source_plan_id IS NOT NULL))`;
export const protocolUsable = (p: Record<string, any>): boolean =>
  !p.is_archived && (p.origin !== "opus" || p.status === "approved" || p.source_plan_id != null);

/** §4.ix (المراجعة) — عملياتُ معاينة الخطّة المصدر لمسوّدة Bionic AI (القيودُ الافتراضية بعد العملية لا تتبع رمزَها). */
export async function opusDraftPostOp(ex: any, protocolIds: readonly number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!protocolIds.length) return out;
  const r = rows(await ex.execute(sql`
    SELECT p.id, me.assessment FROM physio_protocols p JOIN physio_plans pl ON pl.id = p.source_plan_id
      JOIN medical_exams me ON me.id = pl.source_exam_id
     WHERE p.origin = 'opus' AND p.id IN (${sql.join(protocolIds.map((i) => sql`${i}`), sql`, `)})`));
  for (const x of r) {
    const procs = postOpProcedures(readStoredAssessment(x.assessment), null).procedures;
    if (procs.length) out.set(Number(x.id), procs);
  }
  return out;
}

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const fld = (key: string, weight: number, text: unknown): SearchField => ({ key, label: key, labelEn: key, weight, text: typeof text === "string" ? text : null });

/** حقولُ التطابق لكلّ بروتوكولٍ غيرِ مؤرشف: الاسمان والرمزُ والموجزان والأهداف. */
export async function shortlistDocs(ex: any): Promise<ShortlistDoc[]> {
  const r = rows(await ex.execute(sql`
    SELECT p.id, p.code, p.title_ar, p.title_en, p.summary, p.summary_en, p.goals, p.goals_en, p.status, p.origin, p.age_group
      FROM physio_protocols p WHERE ${USABLE_PROTOCOL_SQL} ORDER BY p.id`));
  return r.map((p) => ({
    id: Number(p.id), code: String(p.code), approved: p.status === "approved", origin: p.origin === "opus" ? "opus" : "library", ageGroup: p.age_group ?? null,
    fields: [fld("title", W.title, p.title_ar), fld("titleEn", W.title, p.title_en), fld("code", W.code, String(p.code).replace(/[-_]/g, " ")),
      fld("summary", W.summary, p.summary), fld("summaryEn", W.summary, p.summary_en), fld("goals", W.goals, p.goals), fld("goalsEn", W.goals, p.goals_en)],
  }));
}

/** نصوصُ المعاينة التي يُطابَق بها، ورموزُ مجموعتها وحالتِها. */
export function shortlistInputOf(exam: Pick<ExamRow, "diagnosis" | "chiefComplaint" | "assessment">): { primary: (string | null)[]; context: (string | null)[]; hintCodes: string[] } {
  const a = readStoredAssessment(exam.assessment);
  const v2 = isExamV2(a) ? a : null;
  const core = (v2?.core ?? {}) as Record<string, any>;
  const cond = v2 ? conditionOf(core.group, (v2.module ?? {} as any).condition) : null;
  const mod = v2 ? moduleOf(core.group) : null;
  const hintCodes = [...(cond?.protocols?.length ? cond.protocols : mod?.protocols ?? [])];
  //  التشخيصُ أوّلاً (كلامُ الفاحص)، وبلاه الشكوى؛ والباقي سياقٌ أخفّ.
  const hasDx = Boolean(exam.diagnosis && exam.diagnosis.trim());
  return { primary: [hasDx ? exam.diagnosis : exam.chiefComplaint],
    context: [hasDx ? exam.chiefComplaint : null, cond?.ar ?? null, cond?.en ?? null, mod?.ar ?? null, mod?.en ?? null], hintCodes };
}

/** **القائمةُ القصيرة لمعاينة** — `[]` ⟵ لا بروتوكولَ يلائم (فيبدأ الكاتبُ في وضع المكتبة كما كان).
 *  §4.ix (المراجعة) — بعمر المريض (المعاينةُ ثمّ الملفّ)، **ومسوّدةُ Bionic AI لحالةٍ بعد عملية لا تُطابَق لمريضٍ لا تسجّل معاينتُه العمليةَ نفسَها**
 *  (قيودُها الافتراضية لا تتبع رمزَها — والبوّابةُ G13g تمنعها كذلك إن اختارها الكاتبُ من الفهرس). */
export async function shortlistForExam(ex: any, exam: Pick<ExamRow, "diagnosis" | "chiefComplaint" | "assessment"> & { patientId?: number | null }): Promise<ShortlistEntry[]> {
  const { primary, context, hintCodes } = shortlistInputOf(exam);
  const a = readStoredAssessment(exam.assessment);
  const rawAge = isExamV2(a) ? ((a as any).core ?? {}).ageYears : null;
  const coreAge = rawAge === null || rawAge === undefined || rawAge === "" ? NaN : Number(rawAge);
  let ageYears: number | null = Number.isFinite(coreAge) && coreAge >= 0 ? coreAge : null;
  if (ageYears === null && exam.patientId) {
    const fileAge = Number(rows(await ex.execute(sql`SELECT age FROM patients WHERE id = ${exam.patientId}`))[0]?.age);
    ageYears = Number.isFinite(fileAge) && fileAge > 0 ? fileAge : null;
  }
  let docs = await shortlistDocs(ex);
  const postOp = await opusDraftPostOp(ex, docs.filter((d) => d.origin === "opus").map((d) => d.id));
  if (postOp.size) {
    const own = postOpProcedures(a, null).procedures as string[];
    docs = docs.filter((d) => !(postOp.get(d.id) ?? []).some((p) => !own.includes(p)));
  }
  //  تقريرُ وكيل كروم (D3) — **ما تردّه البوّابةُ لمجموعة المعاينة لا يُقدَّم**: بروتوكولُ مجموعةٍ على معاينة «غير ذلك» أو من غير مجموعتها المؤكَّدة
  //  (`libraryProtocolGroupIssue` — القاعدةُ نفسُها في `examConfirmIssues`) كان يدخل القائمةَ فيكتب الكاتبُ عليه ثمّ يُردّ بعد دقائق. يُقرَّر هنا قبل أيّ
  //  نداءٍ للنموذج؛ ومسوّدةُ Bionic AI لا مجموعةَ لها فتبقى — والتشخيصُ الحَكَم.
  //  §4.iz — والقائمةُ نفسُها هي ما طابقه التشخيص: ما لا مجموعةَ له مقبولٌ هنا، والبوّابةُ تقبله لأنّه فيها (`acceptedProtocolCodes`).
  //  §4.jl (واقعةُ ٣٣٦٨ — «باركنسون» على «غير ذلك»): **صار اختلافُ المجموعة تنبيهاً** تطبّق معه البوّابةُ موانعَ حالة البروتوكول — فلا يُسقط
  //  من القائمة: التشخيصُ يختار بروتوكولَ المكتبة أوّلاً.
  void libraryProtocolGroupIssue;
  return shortlistProtocols(docs, primary, { contextTexts: context, hintCodes, ageYears });
}
