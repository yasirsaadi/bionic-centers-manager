// **أسئلةُ الخادم الحتمية** (§4.it — تقريرُ وكيل كروم، المرحلةُ الثانية): ما يلزم قبل الخطّة (`examMustAskBeforePlan`) والمجموعةُ مؤكَّدة
// يكتبه الخادمُ سؤالاً بنفسه — بلا نداءٍ للنموذج ولا جولة «اسأل أوّلاً» مدفوعة. والمجموعةُ أو حالتُها ناقصةٌ ⟵ يبقى سؤالُ الكاتب (يقترح المجموعةَ والحالة).
// ونصُّ «استئناف الكتابة» بعد إعادة التشغيل في منتصفها (نقطةُ `submitted`) — هنا لا في `prompts.ts`.
import { MAX_QUESTIONS_PER_ROUND, parseQuestions, type AgentQuestion } from "@shared/physio_agent";
import type { AskableField } from "@shared/physio_exam_v2";

/** مفاتيحُ يقترح لها الكاتبُ قيمةً (`suggestions`) — فتبقى للنموذج. */
const MODEL_ASKED_KEYS: ReadonlySet<string> = new Set(["core.group", "module.condition"]);
const ONSET_KEY = "core.onsetKind";

export type DeterministicQuestions = { kind: "questions"; questions: AgentQuestion[] } | { kind: "not_askable"; keys: string[] };

/**
 * أسئلةُ الخادم لما يلزم قبل الخطّة، أو `null` (لا شيء يلزم، أو المجموعةُ/حالتُها ناقصة فيسأل الكاتب، أو لم يمرّ فحصُ المحلّل).
 * - كلُّ مفتاحٍ لا يُسأل (ليس في `askableFields`) وحده ⟵ `not_askable` (يكمله الفاحصُ في المعاينة).
 * - «بدايةُ الأعراض» سؤالٌ وحدها (تاريخُها يفرضه جوابُ «بتاريخ» — `answerFollowUps`)، والباقي سؤالٌ واحد بخاناته كلِّها.
 */
export function deterministicExamQuestions(mustAsk: readonly string[], askableFields: readonly AskableField[], askable: ReadonlySet<string>): DeterministicQuestions | null {
  if (!mustAsk.length || mustAsk.some((k) => MODEL_ASKED_KEYS.has(k))) return null;
  const byKey = new Map(askableFields.map((f) => [f.key, f]));
  const keys = Array.from(new Set(mustAsk)).filter((k) => byKey.has(k));
  const notAskable = Array.from(new Set(mustAsk)).filter((k) => !byKey.has(k));
  if (!keys.length) return { kind: "not_askable", keys: notAskable };
  const raw: Record<string, unknown>[] = [];
  if (keys.includes(ONSET_KEY)) {
    raw.push({ id: "server_onset", text_ar: "التشخيص أو الشكوى يذكر مدّةً وبدايةُ الأعراض «غير معروف» — متى بدأت الأعراض؟", why_en: "server",
      affects: "exam_field", exam_fields: [ONSET_KEY] });
  }
  const rest = keys.filter((k) => k !== ONSET_KEY);
  if (rest.length) {
    raw.push({ id: "server_fields", text_ar: `قبل أن يكتب Bionic AI الخطّة أكمل: ${rest.map((k) => byKey.get(k)!.ar).join(" · ")}`, why_en: "server",
      affects: "exam_field", exam_fields: rest });
  }
  //  فحصٌ ذاتيّ بمحلّل أسئلة الكاتب نفسِه — فلا يصل الفاحصَ سؤالٌ لا يقبله مسارُ الأجوبة.
  const parsed = parseQuestions({ questions: raw.slice(0, MAX_QUESTIONS_PER_ROUND) }, { askable, v3: true });
  return parsed.ok ? { kind: "questions", questions: parsed.value } : null;
}

/** أوّلُ رسالةٍ للكاتب بعد إعادة التشغيل وقد قُدّمت خطّتُه قبلها (نقطةُ `submitted`): تقديمُه السابق (منقّىً) وردُّ الخادم عليه الآن. */
export const resumeRewriteNote = (previousSubmission: unknown, serverReply: string): string =>
  `RESUMED JOB: the job restarted after you had already called submit_plan. Your previous submission (DATA, redacted):\n${JSON.stringify(previousSubmission)}\n`
  + `The server re-checked it now and replied (DATA):\n${serverReply}\nSubmit a corrected plan with submit_plan (keep what was not flagged).`;
