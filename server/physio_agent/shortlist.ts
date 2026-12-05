// **«البروتوكول أوّلاً»** (§4.ix — طلبُ المالك ٢٠٢٦-١٢-٠٥): قبل أن يبدأ الكاتب يطابق الخادمُ نصَّ التشخيص والشكوى ومجموعةَ المعاينة وحالتَها
// ببروتوكولات المكتبة — **المعتمَدةِ والمسوّداتِ معاً**، ومنها ما حفظه Bionic AI من خطّةٍ «خارج المكتبة» سابقة (`origin = 'opus'`، §4.ha) —
// بقاعدةٍ حتمية واحدة (`shortlistProtocols` في `shared/protocol_search.ts`). **لا يخرج نصُّ المعاينة من هنا**: الكاتبُ يرى الرموزَ والدرجات وحدها.
import { sql } from "drizzle-orm";
import { FIELD_WEIGHTS as W, shortlistProtocols, type SearchField, type ShortlistDoc, type ShortlistEntry } from "@shared/protocol_search";
import { readStoredAssessment } from "@shared/physio_initial_assessment";
import { conditionOf, isExamV2, moduleOf } from "@shared/physio_exam_v2";
import type { ExamRow } from "./context";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];
const fld = (key: string, weight: number, text: unknown): SearchField => ({ key, label: key, labelEn: key, weight, text: typeof text === "string" ? text : null });

/** حقولُ التطابق لكلّ بروتوكولٍ غيرِ مؤرشف: الاسمان والرمزُ والموجزان والأهداف. */
export async function shortlistDocs(ex: any): Promise<ShortlistDoc[]> {
  const r = rows(await ex.execute(sql`
    SELECT id, code, title_ar, title_en, summary, summary_en, goals, goals_en, status, origin
      FROM physio_protocols WHERE NOT is_archived ORDER BY id`));
  return r.map((p) => ({
    id: Number(p.id), code: String(p.code), approved: p.status === "approved", origin: p.origin === "opus" ? "opus" : "library",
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

/** **القائمةُ القصيرة لمعاينة** — `[]` ⟵ لا بروتوكولَ يلائم (فيبدأ الكاتبُ في وضع المكتبة كما كان). */
export async function shortlistForExam(ex: any, exam: Pick<ExamRow, "diagnosis" | "chiefComplaint" | "assessment">): Promise<ShortlistEntry[]> {
  const { primary, context, hintCodes } = shortlistInputOf(exam);
  return shortlistProtocols(await shortlistDocs(ex), primary, { contextTexts: context, hintCodes });
}
