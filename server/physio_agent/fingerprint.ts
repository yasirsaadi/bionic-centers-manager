// بصمةُ المعاينة (§4.ha) — تتغيّر بتنقيح أيّ شيءٍ يقرؤه Opus منها؛ فخطّةٌ كُتبت على بصمةٍ أقدم «قديمة» لا تُعتمد، ووظيفةٌ تعمل عليها تُلغى.
import { createHash } from "crypto";

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as any)[k])]));
  return v ?? null;
}
export function examFingerprint(e: { assessment: unknown; diagnosis?: unknown; chiefComplaint?: unknown; clinicalFindings?: unknown; plan?: unknown; notes?: unknown }): string {
  return createHash("sha256").update(JSON.stringify(stable({
    assessment: e.assessment ?? null, diagnosis: e.diagnosis ?? null, chiefComplaint: e.chiefComplaint ?? null,
    clinicalFindings: e.clinicalFindings ?? null, plan: e.plan ?? null, notes: e.notes ?? null,
  }))).digest("hex");
}

/** مفاتيحُ الخادم على التقييم — خارجَ «المحتوى السريريّ» (نسخةٌ من `SERVER_ONLY_ASSESSMENT_KEYS`؛ لا تستورد هذه الوحدةُ طبقةَ المعاينة). */
const SERVER_ONLY = ["onsetAtSigning", "fieldSources", "aiAssisted"];
/**
 * **بصمةُ المحتوى السريريّ** (§4.he) — للمقارنة بين لقطة المسوّدة التي عمل عليها Bionic AI والمعاينة التي وُقّعت منها:
 * التقييمُ بلا مفاتيح الخادم (تاريخُ البداية المختوم يومَ التوقيع، ومَن أجاب، ووسمُ Bionic AI)، وكلُّه بعد رحلة JSON
 * (فقيمةٌ `undefined` في الذاكرة وغيابُها في `jsonb` بصمةٌ واحدة).
 */
export function contentFingerprint(e: { assessment: unknown; diagnosis?: unknown; chiefComplaint?: unknown; clinicalFindings?: unknown; plan?: unknown; notes?: unknown }): string {
  const a = e.assessment && typeof e.assessment === "object" ? JSON.parse(JSON.stringify(e.assessment)) : e.assessment ?? null;
  if (a && typeof a === "object" && !Array.isArray(a)) for (const k of SERVER_ONLY) delete a[k];
  return examFingerprint({ assessment: a, diagnosis: e.diagnosis ?? null, chiefComplaint: e.chiefComplaint ?? null, clinicalFindings: e.clinicalFindings ?? null,
    plan: e.plan ?? null, notes: e.notes ?? null });
}
