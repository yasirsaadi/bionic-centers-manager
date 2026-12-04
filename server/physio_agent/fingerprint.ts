// بصمةُ المعاينة (§4.ha) — تتغيّر بتنقيح أيّ شيءٍ يقرؤه Opus منها؛ فخطّةٌ كُتبت على بصمةٍ أقدم «قديمة» لا تُعتمد، ووظيفةٌ تعمل عليها تُلغى.
import { createHash } from "crypto";
import { toEnglishDigits } from "@shared/digits";
import { attachmentsFingerprintPart, type AttachmentRef } from "@shared/physio_exam_attachments";

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as any)[k])]));
  return v ?? null;
}
type ExamLike = { assessment: unknown; diagnosis?: unknown; chiefComplaint?: unknown; clinicalFindings?: unknown; plan?: unknown; notes?: unknown;
  attachments?: readonly AttachmentRef[] | null };
function canonical(e: ExamLike): string {
  //  §4.im — **المرفقاتُ تدخل البصمة حين توجد وحدها**: معاينةٌ بلا مرفقٍ بصمتُها كما كانت حرفاً (فلا تصير كلُّ وظيفةٍ وخطّةٍ قائمة «قديمة» بالنشر).
  const att = attachmentsFingerprintPart(e.attachments);
  return JSON.stringify(stable({
    assessment: e.assessment ?? null, diagnosis: e.diagnosis ?? null, chiefComplaint: e.chiefComplaint ?? null,
    clinicalFindings: e.clinicalFindings ?? null, plan: e.plan ?? null, notes: e.notes ?? null, ...(att ? { attachments: att } : {}),
  }));
}
/** بصمةُ صفّ المعاينة بحرفه — **لا تُطبَّع أرقامُها**: بصماتُ الوظائف المخزَّنة حُسبت هكذا، والصفُّ لا يمرّ بالواجهة ليُقارن. */
export function examFingerprint(e: ExamLike): string {
  return createHash("sha256").update(canonical(e)).digest("hex");
}

/** مفاتيحُ الخادم على التقييم — خارجَ «المحتوى السريريّ» (نسخةٌ من `SERVER_ONLY_ASSESSMENT_KEYS`؛ لا تستورد هذه الوحدةُ طبقةَ المعاينة). */
const SERVER_ONLY = ["onsetAtSigning", "fieldSources", "aiAssisted", "sheetRev"];
/**
 * **بصمةُ المحتوى السريريّ** (§4.he) — للمقارنة بين لقطة المسوّدة التي عمل عليها Bionic AI والمعاينة التي وُقّعت منها:
 * التقييمُ بلا مفاتيح الخادم (تاريخُ البداية المختوم يومَ التوقيع، ومَن أجاب، ووسمُ Bionic AI)، وكلُّه بعد رحلة JSON
 * (فقيمةٌ `undefined` في الذاكرة وغيابُها في `jsonb` بصمةٌ واحدة). **والأرقامُ بمعناها** (§4.hg): المسوّدةُ تصل الواجهةَ بأرقامٍ
 * لاتينية (`installEnglishDigitsJson`) وتعود بها، فـ«٣ أشهر» في اللقطة و«3 أشهر» في الموقَّع محتوى واحد — ونصٌّ بلا أرقامٍ
 * هنديّة بصمتُه كما كانت.
 */
export function contentFingerprint(e: ExamLike): string {
  const a = e.assessment && typeof e.assessment === "object" ? JSON.parse(JSON.stringify(e.assessment)) : e.assessment ?? null;
  if (a && typeof a === "object" && !Array.isArray(a)) for (const k of SERVER_ONLY) delete a[k];
  return createHash("sha256").update(toEnglishDigits(canonical({ assessment: a, diagnosis: e.diagnosis ?? null, chiefComplaint: e.chiefComplaint ?? null,
    clinicalFindings: e.clinicalFindings ?? null, plan: e.plan ?? null, notes: e.notes ?? null, attachments: e.attachments ?? null }))).digest("hex");
}
