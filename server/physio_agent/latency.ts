// **زمنُ خطّة Bionic AI — المسارُ السريع والكامل** (§4.hz): من التجارب وحدها (`kind = 'eval'` — لا أسئلةَ تنتظر فاحصاً فيها، فالزمنُ زمنُ الكتابة).
// **لا يُخلط قياسٌ بقياس**: الخادمُ المنشور والتطوير، والنموذجُ الحقيقيّ والمزيّف (`runEnv` · `simulated` في نتيجة الوظيفة)، وما قبل الترحيل ٢٢٠
// بلا وسم يُعدّ وحده «غير موسوم» ولا يدخل رقماً. والوسيطُ والمئينُ ٩٥ لا يُذكران تحت حدّ عيّنتهما (`latencyStats`).
import { sql } from "drizzle-orm";
import { db } from "../db";
import { summarizeTiming } from "@shared/physio_agent_timing";
import { FAST_PATH_TARGET_MS, RUN_ENV_AR, latencyStats, latencyVerdictAr, type LatencyStats, type RunEnv } from "@shared/physio_fast_path";

/** §4.ix — المسارُ في القياس: السريع، و«من المكتبة مباشرةً» (البروتوكول أوّلاً)، والكاملُ (المكتبةُ ببحثٍ أو خارجها، وما قبل §4.ix). */
/** §4.iy — و«من المكتبة مع المراجع» فئةٌ مستقلّة: مطابَقةٌ راجعها المراجعُ الثاني (قبل ٢٠٢٦-١٢-٠٥، أو على بروتوكولٍ من خارج القائمة) لا تُخلط بما قُبل بالبوّابات وحدها. */
export type LatencyMode = "fast" | "matched" | "matched_reviewed" | "full";

const rows = (r: any): Record<string, any>[] => (r?.rows ?? []) as Record<string, any>[];

export interface LatencyGroup {
  env: RunEnv; envAr: string; mode: LatencyMode; simulated: boolean;
  /** إصدارُ النموذج بترتيب أوّل ظهوره («الإصدار 1» …) — لا يُعرض اسمُ النموذج في الواجهة (`AI_BRAND`)، ولا يُخلط إصداران في وسيطٍ واحد. */
  modelLabel: string;
  /** من الطلب حتى النهاية — ما ينتظره الطبيب. */ total: LatencyStats;
  /** من بدء التشغيل حتى النهاية — بلا انتظار الطابور. */ processing: LatencyStats;
  outcomes: Record<string, number>; exits: Record<string, number>;
  /** الحكمُ الإحصائيّ على هدف الدقيقة — منفصلٌ عن زمن كلّ تجربة. */ verdictAr: string;
  /** §4.ib — وسيطُ أجزاء الزمن للخطط المكتملة التي حُفظ تفصيلُها: نداءاتُ الكاتب وأوّلُ رمزٍ فيها والمراجعُ والمدقّقُ وخطواتُ الخادم. */
  breakdown: { writerModel: LatencyStats; writerFirstToken: LatencyStats; reviewModel: LatencyStats; gates: LatencyStats; server: LatencyStats } | null;
  /** آخرُ عشر تجارب بزمن كلٍّ منها (الأحدثُ أوّلاً) — `ms` للخطّة المكتملة وحدها. */
  recent: { jobId: number; at: string; ms: number | null; outcome: string; code: string | null; patientName: string | null }[];
}
export interface LatencyReport { targetMs: number; groups: LatencyGroup[]; unlabeled: number; window: number }

const WINDOW = 2000;
export async function latencyReport(ex: any = db): Promise<LatencyReport> {
  const r = rows(await ex.execute(sql`
    SELECT j.id, j.fast_path, j.status, j.error_code, j.created_at, j.started_at, j.finished_at,
           j.result->>'runEnv' AS env, j.result->>'simulated' AS simulated, j.result->'eval'->>'outcome' AS outcome, j.result->>'model' AS model, j.result->'protocolFirst'->>'path' AS path, j.result->>'reviewSkipped' AS review_skipped,
           (jsonb_array_length(CASE WHEN jsonb_typeof(j.result->'reviews') = 'array' THEN j.result->'reviews' ELSE '[]'::jsonb END) > 0
             OR COALESCE(NULLIF(j.result->'usage'->'reviewer'->>'turns', '')::numeric, 0) > 0) AS reviewer_ran, j.timing,
           p.name AS patient_name
      FROM physio_agent_jobs j LEFT JOIN patients p ON p.id = j.patient_id
     WHERE j.kind = 'eval' AND j.finished_at IS NOT NULL ORDER BY j.id DESC LIMIT ${WINDOW}`));
  //  الإصداراتُ بترتيب أوّل ظهورها (الأقدمُ أوّلاً) — رقمٌ ثابتٌ ما بقي الإصدارُ الأقدم في النافذة.
  //  و**التجربةُ بلا نموذجٍ مسجَّل** (قبل #859) فئةٌ مستقلّة: مع إصدارٍ واحدٍ مسجَّل تُسمّى الفئتان — كانتا سطرين بلا تسمية (مراجعةُ Codex على #859).
  const labeled = r.filter((x) => x.env === "deployed" || x.env === "local");
  const models = Array.from(new Set(labeled.slice().reverse().map((x) => String(x.model ?? "")))).filter(Boolean);
  const hasUnrecorded = labeled.some((x) => !x.model);
  const modelLabel = (m: string) => (models.length + (hasUnrecorded ? 1 : 0) <= 1 ? "" : m ? `الإصدار ${models.indexOf(m) + 1}` : "إصدارٌ غير مسجَّل");
  type Parts = { writerModel: number[]; writerFirstToken: number[]; reviewModel: number[]; gates: number[]; server: number[] };
  const map = new Map<string, { env: RunEnv; mode: LatencyMode; simulated: boolean; modelLabel: string; recent: LatencyGroup["recent"]; total: number[]; processing: number[]; parts: Parts; outcomes: Record<string, number>; exits: Record<string, number> }>();
  let unlabeled = 0;
  for (const x of r) {
    const env = x.env === "deployed" || x.env === "local" ? (x.env as RunEnv) : null;
    if (!env) { unlabeled++; continue; }
    //  §4.iy (المراجعة) — **الفئةُ بما جرى لا بالقبول وحده**: «مع المراجع» لمن استُدعي فيها المراجعُ فعلاً (مراجعةٌ محفوظة أو جولةٌ محسوبة)؛
    //  ووظيفةُ «matched» انتهت قبله (بوّابةٌ مانعة · رفضُ الكاتب · لا تقديم) لم يرها مراجعٌ — فلا تُحسب نتيجتُها على فئة «مع المراجع».
    const mode: LatencyMode = x.fast_path === true ? "fast" : x.path === "matched" ? (x.review_skipped === "matched" || x.reviewer_ran !== true ? "matched" : "matched_reviewed") : "full";
    const simulated = x.simulated === "true";
    const model = String(x.model ?? "");
    const key = `${env}|${mode}|${simulated}|${model}`;
    const g = map.get(key) ?? { env, mode, simulated, modelLabel: modelLabel(model), recent: [], total: [], processing: [], parts: { writerModel: [], writerFirstToken: [], reviewModel: [], gates: [], server: [] }, outcomes: {}, exits: {} };
    map.set(key, g);
    const outcome = String(x.outcome ?? x.status);
    g.outcomes[outcome] = (g.outcomes[outcome] ?? 0) + 1;
    if (x.status !== "succeeded" && x.error_code) g.exits[x.error_code] = (g.exits[x.error_code] ?? 0) + 1;
    if (g.recent.length < 10) g.recent.push({ jobId: Number(x.id), at: new Date(x.created_at).toISOString(), outcome,
      ms: outcome === "plan" ? new Date(x.finished_at).getTime() - new Date(x.created_at).getTime() : null, code: x.error_code ?? null,
      //  طلبُ المالك ٢٠٢٦-١٢-٠٤ — اسمُ المريض بجانب رقم التجربة (صفحةُ المسؤول وحده).
      patientName: x.patient_name ?? null });
    //  الزمنُ لخطّةٍ اكتملت وحدها — خروجٌ مبكّر (عدمُ الأهلية) أسرعُ بلا خطّة فيُضلّل الوسيط.
    if (outcome !== "plan") continue;
    const fin = new Date(x.finished_at).getTime();
    g.total.push(fin - new Date(x.created_at).getTime());
    if (x.started_at) g.processing.push(fin - new Date(x.started_at).getTime());
    const t = summarizeTiming(x.timing);
    if (t) {
      g.parts.writerModel.push(t.model.writer.ms); g.parts.reviewModel.push(t.model.reviewer.ms + t.model.auditor.ms);
      if (t.model.writer.ttftMs > 0) g.parts.writerFirstToken.push(t.model.writer.ttftMs);
      g.parts.gates.push(t.steps.gates.ms); g.parts.server.push(t.serverMs);
    }
  }
  const order = (g: { env: RunEnv; mode: string; simulated: boolean }) => (g.env === "deployed" ? 0 : 2) + (g.simulated ? 4 : 0) + (g.mode === "fast" ? 0 : g.mode === "matched" ? 0.5 : g.mode === "matched_reviewed" ? 0.75 : 1);
  const groups = Array.from(map.values()).sort((a, b) => order(a) - order(b)).map((g) => ({
    env: g.env, envAr: RUN_ENV_AR[g.env], mode: g.mode, simulated: g.simulated, modelLabel: g.modelLabel,
    total: latencyStats(g.total), processing: latencyStats(g.processing), outcomes: g.outcomes, exits: g.exits,
    verdictAr: latencyVerdictAr(latencyStats(g.total)), recent: g.recent,
    breakdown: g.parts.writerModel.length ? { writerModel: latencyStats(g.parts.writerModel), writerFirstToken: latencyStats(g.parts.writerFirstToken),
      reviewModel: latencyStats(g.parts.reviewModel), gates: latencyStats(g.parts.gates), server: latencyStats(g.parts.server) } : null,
  }));
  return { targetMs: FAST_PATH_TARGET_MS, groups, unlabeled, window: WINDOW };
}
