// REST endpoints for doctor medical examinations (معاينة الطبيب).
//
// Authorization model:
//   READ  — any authenticated user who can reach the patient's branch. A
//           clinical record is meant to be seen by the whole care team; the
//           protection here is against writing, not reading.
//   WRITE — ONLY a user carrying `canWriteMedicalExam`, and only for a
//           specialty listed in their own `medicalSpecialties`. Admins are NOT
//           exempt: signing a clinical record is a professional act, not an
//           administrative one, so an admin who was never granted the
//           capability cannot sign either.
//   EDIT  — the doctor who SIGNED it, or the responsible manager (admin /
//           branch_manager). Nobody else, not even another doctor holding the
//           same specialty: they file an addendum rather than rewrite a
//           colleague's signature. Editing never destroys — the outgoing
//           version is archived first (see store.reviseExam).
//   EDIT (commercial sub-fields) — narrower than the above, and this is
//           deliberate (CLAUDE.md §4.h). A plain doctor editing their OWN
//           exam keeps FULL clinical authority (diagnosis, findings, chief
//           complaint, plan, notes, prescription/specifications — every
//           medical field) but ZERO commercial authority: legacy
//           `deviceCost`/`proposedExpertUserId`/`priceCorrectionReason`
//           submitted by that author are silently ignored — the stored
//           commercial value is preserved untouched, no price-sync logic
//           runs, nothing about the follow-up or `patients.total_cost` or
//           manufacturing moves — and the clinical part of the SAME request
//           still succeeds normally (never a 400 just because a stale client
//           also sent these). This restriction targets a PLAIN doctor-author
//           only — anyone who is also `isResponsibleManager` (admin or
//           branch_manager) is unaffected by it, exactly as before: the
//           global admin (`session.isAdmin`) keeps the existing, unrestricted
//           historical-correction authority over these fields, and
//           branch_manager keeps exactly the authority it already had here —
//           this task neither widens nor narrows either one.
//   DELETE — does not exist. There is deliberately no such endpoint.
//
// The grant is re-read from the database on every write rather than trusted
// from the session, so revoking a doctor's capability takes effect at once
// instead of at their next login.

import type { Express, Response } from "express";
import { sql } from "drizzle-orm";
import { aliasCodesByPatient } from "../patient_code/store";
import { logAudit } from "../accounting/ledger";
import * as store from "./store";
import { DeviceEpisodeError, isDeviceServiceType, getEpisodeDisplayFieldsByIds } from "../device_episodes/store";
import type * as FollowupStore from "../followup/store";
import * as reviewStore from "../medical_review/store";
import { canSuperviseReview, isReviewServiceType } from "@shared/medical_review";
import { cancelledExamIds, isExamCancelled } from "./active_exam";
import { cancelExam, ExamCancelError } from "./cancel_exam";
import { cancelExamRequest, CancelExamRequestError } from "./cancel_exam_request";
import { isMedicalSpecialty, specialtyLabel, type MedicalSpecialty } from "@shared/medical";
import {
  LOCK_CONFLICT_CODE, LOCK_CONFLICT_ERROR, isLockConflictError,
} from "@shared/lock_conflict";
import { hasRole, onlyRoles, rolesOf } from "@shared/user_roles";
import { prepareExamSheet, applyExamSheet, physioOnsetAtSigning, physioFileAgeAtSigning } from "./exam_sheet_edit";
import { limbSlots, specChoiceMessage, specChoiceProblems } from "@shared/limb_specs";
import type { AmputationParts } from "@shared/case_fields";
import { examAiAssisted as examAiTagOf, examTextColumns, prepareAssessmentForCreate, prepareAssessmentForRevise } from "./physio_assessment_input";
import { closeOpenDraftsTx, draftAuthorsOfExams, draftHasAgentJob, DraftSignError, getDraft, openDraftOfPatient, signDraftTx } from "../physio_exam_drafts/store";
import { signalJob } from "../physio_agent/store";
import { latestReviews } from "../physio_exam_reviews/store";
import { autoReconcile, nudgeWorkerNow, onExamRevised } from "../physio_agent/reconcile";

/** §4.he — رقمُ المسوّدة ونسختُها في جسم التوقيع: اختياريّان معاً (صفحةٌ قديمة بلاهما)، وشكلُهما يُشترط حين يحضران. */
function parseDraftRef(b: any): { ok: true; draftId: number | null; draftVersion: number | null } | { ok: false; error: string; code: string } {
  const raw = b?.draftId;
  if (raw === undefined || raw === null || raw === "") return { ok: true, draftId: null, draftVersion: null };
  const id = Number(raw); const v = Number(b?.draftVersion);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "رقمُ المسوّدة غير صالح", code: "draft_invalid" };
  if (!Number.isInteger(v) || v < 1) return { ok: false, error: "أعد تحميل الاستمارة (نسخةُ المسوّدة مفقودة)", code: "draft_version_required" };
  return { ok: true, draftId: id, draftVersion: v };
}
import { latestJobsOfExams, lockPatientAgent, planStatusesOfJobs } from "../physio_agent/store";
import { agentGateFor, examRuleset, examV2AgeConflict, isExamV2, newestOtherExamReview, redFlagsOf } from "@shared/physio_exam_v2";

/** §4.hd — «لا شيء ممّا يلي» في التدقيق: مَن ومتى، **وكم «نعم» بقيت عند الحفظ** (المراجعة: علامةٌ عُلّمت بعد الضغطة لا تجعل السطرَ يقول «لا كلُّها»). */
const bulkNoAuditOf = (session: { userId?: number | null }, assessment: unknown) =>
  ({ by: session.userId ?? null, at: new Date().toISOString(), yesAtSave: redFlagsOf(assessment).length });
import { canApproveProtocols } from "@shared/physio_protocols";

type Req = any;

/**
 * القدرةُ الحيّة على الإرجاع الإشرافيّ — تُقرأ من صفّ المستخدم لا من جلسته،
 * فسحبُ الصلاحية يسري فوراً. ونفسُ قاعدة `medical_review/routes.ts` حرفياً:
 * مسؤولٌ، أو مديرُ فرع، أو طبيبٌ مخوَّل. **ولا تمنح توقيعاً لأحد.**
 */
async function liveCanSuperviseWorklist(userId: number | null): Promise<boolean> {
  if (!userId) return false;
  const { db } = await import("../db");
  const { sql } = await import("drizzle-orm");
  const r = await db.execute<{
    role: string; extra_roles: unknown; can: boolean | null; active: boolean | null; admin: boolean | null;
  }>(sql`
    SELECT role, extra_roles, can_write_medical_exam AS can, is_active AS active,
           (role = 'admin') AS admin
      FROM system_users WHERE id = ${userId}
  `);
  const u = (r.rows ?? [])[0];
  if (!u || u.active === false) return false;
  return canSuperviseReview({
    role: String(u.role), roles: rolesOf({ role: u.role, extraRoles: u.extra_roles }), isAdmin: Boolean(u.admin),
    permissions: { canWriteMedicalExam: Boolean(u.can) },
  });
}

function getSession(req: Req) {
  const s = (req.session as any)?.branchSession;
  return {
    userId: (s?.userId ?? null) as number | null,
    userName: (s?.displayName ?? null) as string | null,
    role: (s?.role ?? "") as string,
    roles: rolesOf(s),
    isAdmin: Boolean(s?.isAdmin),
    branchId: (s?.branchId ?? null) as number | null,
    accessible: Array.isArray(s?.accessibleBranches) ? (s.accessibleBranches as number[]) : [],
  };
}

/** Branch IDs the caller may read. `null` = admin, i.e. every branch. */
import { scopeReachesPatient } from "../patients/branch_access";

function branchScope(req: Req): number[] | null {
  const s = getSession(req);
  if (s.isAdmin) return null;
  if (s.accessible.length > 0) return s.accessible;
  return s.branchId ? [s.branchId] : [];
}

/** **شارةُ «معايناتي»** (§4.ii) — البابُ `/api/medical/worklist/count` و`/api/sidebar/badges`. `null` = بلا اختصاص معاينة. */
export async function worklistBadge(req: Req): Promise<number | null> {
  const { userId } = getSession(req);
  const specialties = await store.doctorSpecialties(userId);
  if (specialties.length === 0) return null;
  return (await store.getWorklist(specialties, branchScope(req))).length;
}

function canReachBranch(req: Req, branchId: number | null): boolean {
  const scope = branchScope(req);
  if (scope === null) return true;
  if (branchId === null) return false;
  return scope.includes(branchId);
}

/** Trim to null so a whitespace-only field never counts as clinical content. */
function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * شكلُ مفتاح تطابقِ الإنشاء المقبول (migration 074) — رمزٌ يولّده العميلُ
 * (`crypto.randomUUID()` عادةً)، لا نصٌّ حرّ. طولٌ معقول وحروفٌ آمنة فقط.
 * **لا تحقّقَ من صيغة UUID حرفياً عمداً** — الشرطُ الحقيقيّ تفرّدُه في
 * القاعدة لا شكلُه هنا، فمولّدٌ بديل مستقبلاً لا ينكسر على هذا الفحص.
 */
/**
 * ردُّ خطأ هويّة الجهاز — الرمزُ والمرشَّحون للشاشة (تدقيق ٢٠٢٦-٠٩-١٢).
 *
 * `device_episode_ambiguous` يحمل المرشَّحين فتعرضهم النافذةُ ويختار الطبيبُ
 * صراحةً؛ و`device_episode_stale` يعني «حدّث الصفحة». وكلاهما ٤٠٩ لا ٥٠٠
 * — حالةُ عملٍ لا عطبُ نظام.
 */
function replyEpisodeError(res: any, err: DeviceEpisodeError) {
  return res.status(err.status).json({
    error: err.message,
    code: (err as any).code ?? "device_episode_error",
    candidates: (err as any).candidates ?? undefined,
  });
}

/**
 * **خاسرُ السباق عند فحص حالة الجهاز — إعادةُ إرسالٍ لا رفض** (٢٠٢٦-٠٩-١٧).
 *
 * ══ العلّة ════════════════════════════════════════════════════════════
 * طلبان متطابقان بنفس مفتاح التطابق. الأوّلُ يلتزم **بين** فحصِ التطابق
 * السريع في النقطة و`resolveExamEpisode` بعده مباشرةً. فيقرأ الثاني
 * `medical_exams` ولا يجد صفّاً (الفائزةُ لم تلتزم بعد)، ثمّ يقرأ الجهازَ
 * فيجده `examined` — فيُردّ **٤٠٩ `device_episode_stale`** («تغيّرت حالة
 * طلب الجهاز») **قبل أن يبلغ `createExam` أصلاً**، فلا يمرّ بحزامِ إعادة
 * الإرسال الذي هناك. وهو بعينه ما كان يُفشل البندين أ١/أ٢ في
 * `server/medical_exam_idempotency.test.ts` بمعدّل ٦ من ١٤ تشغيلة.
 *
 * ══ والعلاجُ إعادةُ تحقّقٍ بالقاعدة الصارمة القائمة، لا تخفيفُها ═══════
 * `findReplayableExam` **لم يتغيّر فيها حرف**: نفسُ المفتاح، ونفسُ مطابقة
 * الهويّة والمحتوى معاً. فإن وُجدت المعاينةُ المطابقة تُعاد كما هي **بصفر
 * كتابة** — لا تدقيقَ ثانٍ ولا متابعةَ ثانية ولا لمسَ جهازٍ آخر. وإلّا
 * **يبقى الرفضُ الأصليُّ كما هو**: لا صفَّ بهذا المفتاح (`null`)، أو صفٌّ
 * بهويّةٍ أو محتوًى مختلف (تعارض) — كلاهما ⟶ يُردّ البياتُ بحرفه.
 *
 * ══ **وهويّةُ الخيط قد تكون بائتةً هنا أيضاً** (٢٠٢٦-٠٩-١٨) ════════════
 * تصحيحُ نوع طلبٍ إلى اختصاصٍ **لا خيطَ له على الملفّ بعد** يفتح الخيطَ
 * الهدفَ **داخل معاملة التوقيع** (٤.y، تكملةٌ ثانية). فمحاولتان بنفس
 * المفتاح تبدآن كلتاهما و`caseId = null` — لا لأن الطلبَ بلا خيط، بل لأن
 * خيطَه لم يكن قد وُلد بعد حين قرأتاه. فالفائزةُ تفتحه وتكتب المعاينةَ
 * عليه، والخاسرةُ تبلغ هذا المخرجَ بهويّةٍ بائتة فتُقرأ «هويّةٌ مختلفة»
 * ويُردّ ٤٠٩ على إعادةِ إرسالٍ مشروعةٍ تماماً.
 *
 * **وهو الشكلُ الذي يعالجه `store.replayAfterLostRace` أصلاً** في مسار
 * الخسارة الآخر (داخل `createExam`)، فيُنادى هنا **هو بعينه** — لا نسخةٌ
 * ثانية من قاعدة تحديث الهويّة في النقطة. وشروطُه هي هي، بلا تخفيف:
 * `caseId === null` · **نيّةُ تصحيحٍ صريحة** (`retypeEpisode === true`،
 * تُمرَّر من راية الطلب لا تُستنتَج) · **وعمليةُ جهازٍ بعينها بالمعرّف**.
 * ثمّ يُعاد **`findReplayableExam` الصارمةُ نفسُها** على الهويّة المقروءة
 * من صفّ تلك العملية — فمريضٌ آخر أو طبيبٌ آخر أو فرعٌ آخر أو اختصاصٌ آخر
 * أو عمليةٌ أخرى أو محتوًى مختلف **يبقى تعارضاً كما هو اليوم**.
 *
 * وهذا المسارُ لا يُنادى إلّا على `ExamEpisodeStaleError` وحدها: الالتباسُ
 * (`device_episode_ambiguous`) وفرعُ الجهاز (`device_episode_branch`)
 * يُردّان كما كانا — ليسا شكلَ سباقٍ على مفتاحٍ واحد.
 */
async function replayAfterStaleEpisode(
  idempotencyKey: string,
  expected: Parameters<typeof store.replayAfterLostRace>[1],
) {
  try {
    return await store.replayAfterLostRace(idempotencyKey, expected);
  } catch (err) {
    //  تعارضٌ حقيقيّ (مفتاحٌ لطلبٍ آخر) ⟶ يبقى الرفضُ الأصليّ. وأيُّ خطأٍ
    //  غيرِ متوقَّع يصعد كما هو — لا يُبتلَع في رفضٍ يخفيه.
    if (err instanceof store.ExamIdempotencyConflictError) return null;
    throw err;
  }
}

function isValidIdempotencyKey(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(v);
}

/**
 * ══ **مقصورتان على تعديل معاينةٍ موقّعة سلفاً — لا على توقيع معاينةٍ جديدة** ═
 *
 * الطبيبُ لم يعد يكتب سعراً ولا خبيراً عند التوقيع: `POST .../exams` أدناه
 * لا يقرأ `deviceCost` ولا `proposedExpertUserId` من الجسم إطلاقاً، مهما
 * وصل فيه. وما بقي لهاتين الدالّتين مسارٌ إداريٌّ ضيّقٌ واحد على
 * `PATCH /api/medical/exams/:examId`: تصحيحُ رقمٍ كتبه طبيبٌ **يوماً**، على
 * معاينةٍ **قديمة** ما زالت تحمله من قبل هذا التبسيط. والمنطقُ الماليُّ
 * المرتبط بذلك التصحيح (`classifyExamPriceChange` وما بعدها) يبقى كما هو
 * بالضبط — بلا إعادة بناء — تحسّباً لإعادة استعماله في مرحلة الاستعلامات
 * القادمة (انظر ملاحظة `deviceCost`/`proposedExpertUserId` في نقطة PATCH).
 */
async function parseProposedExpert(
  raw: unknown,
  caseType: string,
  branchId: number | null,
): Promise<number | null> {
  if (caseType !== "prosthetic" && caseType !== "medical_support") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return (await store.isExpertInBranch(n, branchId)) ? Math.round(n) : null;
}

function parseDeviceCost(raw: unknown, caseType: string): number | null {
  if (caseType !== "prosthetic" && caseType !== "medical_support") return null;
  const n = typeof raw === "string" ? Number(raw.replace(/,/g, "")) : Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

/**
 * Land the doctor's decision on the patient's record, in the order the rest of
 * the app depends on:
 *
 *   1. the prescription (which CREATES the case when the doctor decides a
 *      specialty the patient had none for),
 *   2. the superseded device case is retired — reception's initial pick was a
 *      guess and the doctor's decision replaces it, so nothing is left hanging
 *      in the pending badge.
 *
 * The device price is deliberately NOT applied here. It stays on the exam as a
 * proposal until reception confirms it in «تخصيص وإسناد خبير» — the one save
 * that puts a device sale into the books (case cost + patients.total_cost). A
 * patient who walks out without paying therefore leaves the accounts untouched.
 *
 * Every step is isolated: a signed clinical record must never be undone by a
 * bookkeeping failure downstream, so problems are logged and reported, not
 * thrown.
 */
/**
 *  **جوابُ الطبيب عن القسم السابق** (البند ١ — قرارُ المالك ٢٠٢٦-٠٩-٢٧): `retire` — تسجيلُه كان
 *  خطأً فيُسحَب مع طلبه · `keep` — المريضُ يحتاج القسمين فيبقيان. وغيرُهما = لم يُسأل بعد.
 */
type CrossRetireDecision = "retire" | "keep";
interface CrossRetireAnswer {
  decision: CrossRetireDecision | null;
  /** الطلباتُ التي عُرضت على الطبيب بعينها — يعيدها العميلُ كما وصلته في الـ٤٠٩. */
  episodeIds: number[];
}
function parseCrossRetire(body: any): CrossRetireAnswer {
  const v = body?.crossRetireDecision;
  const ids = Array.isArray(body?.crossRetireEpisodeIds)
    ? body.crossRetireEpisodeIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];
  return { decision: v === "retire" || v === "keep" ? v : null, episodeIds: ids };
}
function sameIdSet(a: number[], b: number[]): boolean {
  const x = Array.from(new Set(a)).sort((m, n) => m - n);
  const y = Array.from(new Set(b)).sort((m, n) => m - n);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 *  **السؤالُ قبل أيّ كتابة**: حين سيسحب قرارُ الطبيب قسماً عليه طلبُ جهازٍ ينتظر معاينته، ولم
 *  يُجِب الطبيبُ بعد ⟵ ٤٠٩ بصفر كتابة، والنافذةُ تسأله ثمّ تعيد الإرسالَ بجوابه. `true` = رُدّ.
 *  والحارسُ الأخير في `retireAcrossPhysiotherapy` نفسِها: بلا تأكيدٍ لا يُسحَب طلبٌ ينتظر.
 */
async function askCrossRetireIfNeeded(
  res: Response, patientId: number, caseType: string, answer: CrossRetireAnswer,
): Promise<boolean> {
  //  «يحتاج القسمين» لا يهدم شيئاً — يصحّ أيّاً كانت الطلبات.
  if (answer.decision === "keep") return false;
  const pending = await store.crossRetirePendingRequest(
    patientId, caseType, await store.allCaseTypes(patientId));
  if (!pending) return false;
  //  و«نعم، ألغِه» يخصّ الطلباتِ التي رآها بعينها: تبدّلت بعد السؤال ⟵ يُسأل من جديد.
  if (answer.decision === "retire" && sameIdSet(answer.episodeIds, pending.episodeIds)) return false;
  const label = specialtyLabel(pending.dropType as MedicalSpecialty);
  res.status(409).json({
    error: `على ملف المريض طلبُ ${label} ينتظر معاينته. هل كان تسجيلُ ${label} خطأً؟`,
    code: "cross_retire_decision_required",
    dropType: pending.dropType,
    dropLabel: label,
    pendingCount: pending.pendingCount,
    episodeIds: pending.episodeIds,
  });
  return true;
}

//  §4.hd — خطّافُ اختبارٍ ضيّق: يُنادى في تعديل المعاينة بعد فحوص ما قبل الكتابة وقبل معاملتها (فيه يُغيّر الاختبارُ النسخةَ «في اللحظة نفسِها»).
let examPatchRaceHook: ((examId: number) => Promise<void>) | null = null;
export function setExamPatchRaceHookForTests(fn: ((examId: number) => Promise<void>) | null): void { examPatchRaceHook = fn; }

async function applyDecision(
  patientId: number,
  caseType: MedicalSpecialty,
  prescription: Record<string, any>,
  /**
   * **الخيطُ الذي غادره الطلبُ حين صُحِّح نوعُه** (٤.y) — يأتي من
   * `createExam` بعد التزامها. غيابُه يعني «لا تصحيحَ وقع»، فلا تُنادى
   * دالّةُ التنظيف إطلاقاً ويبقى المسارُ القديم بحرفه.
   */
  retypedFromCaseType?: string | null,
  /**
   * **تنقيحُ معاينةٍ قائمة يؤجّل سحبَ القسم عبر العلاج الطبيعي** (٢٠٢٦-٠٩-٢٦):
   * هذه الدالّةُ تُنادى هناك **قبل** أن تنتقل المعاينةُ إلى قسمها الجديد،
   * فالقسمُ القديم ما زال يحمل معاينتَها الموقّعة ويردّه حارسُها — فيُسحَب
   * بعد التنقيح بـ`caseTypesBefore` المُعادة من هنا.
   */
  opts: {
    deferCrossRetire?: boolean; crossRetire?: CrossRetireAnswer;
    /**
     *  **معاملةُ التنقيح** (§4.hd، مراجعة Codex على #779) — الوصفةُ وسحبُ القسم المستبدَل يُكتبان فيها بعد قفل صفّ المعاينة وفحص
     *  نسختها، فنسخةٌ تغيّرت (جوابٌ لـ Bionic AI أو تعديلٌ آخر) تُرجع الكلَّ ولا يبقى قسمٌ تحرّك وردٌّ يقول «لم يُحفظ شيء».
     *  وكلُّ خطوةٍ نقطةُ حفظٍ فيها: فشلُها يُسجَّل ويمضي كما كان بلا معاملة، ولا يُفسد المعاملة. ويلزمها `deferCrossRetire`
     *  (السحبُ عبر العلاج الطبيعي بعد التنقيح، بمعاملته) ولا تصحيحَ نوع.
     */
    tx?: any;
  } = {},
): Promise<{ switchNote?: string; caseTypesBefore: string[] }> {
  let switchNote: string | undefined;
  if (opts.tx && (!opts.deferCrossRetire || retypedFromCaseType)) {
    throw new Error("applyDecision: معاملةُ التنقيح لا تحمل السحبَ عبر العلاج الطبيعي ولا تصحيحَ النوع");
  }
  //  نقطةُ حفظٍ لكلّ خطوة داخل معاملة المُستدعي، وبلاها الخطوةُ كما كانت.
  const step = <T>(fn: (tx?: any) => Promise<T>): Promise<T> => opts.tx ? opts.tx.transaction((sp: any) => fn(sp)) : fn(undefined);

  // Read the device cases BEFORE anything is applied — once the prescription
  // has run, the new case exists and a change is indistinguishable from an
  // addition.
  let deviceTypesBefore: string[] = [];
  let caseTypesBefore: string[] = [];
  try {
    deviceTypesBefore = await store.deviceCaseTypes(patientId);
    caseTypesBefore = await store.allCaseTypes(patientId);
  } catch (err) {
    console.error("[medical] reading device cases failed:", err);
  }

  try {
    await step((t) => store.applyPrescription(patientId, caseType, prescription, t));
  } catch (err) {
    console.error("[medical] applying prescription to case failed:", err);
  }

  try {
    const result = await step((t) => store.retireSupersededCase(patientId, caseType, deviceTypesBefore, t));
    if (result.reason) {
      switchNote = `بقيت الحالة السابقة مفتوحة: ${result.reason}`;
    }
  } catch (err) {
    console.error("[medical] retiring superseded case failed:", err);
  }

  //  ══ **والعلاجُ الطبيعيُّ طرفٌ في الاستبدال أيضاً** (٢٠٢٦-٠٩-٢٦) ═════════
  //  قسمٌ واحدٌ سجّله الاستعلامات والطبيبُ اختار غيرَه، وأحدُهما علاجٌ طبيعيّ
  //  ⟶ يُسحَب قسمُ الاستعلامات بحُرّاسه. والجهازان بينهما بقيا لما فوق بحرفه.
  //  **وجوابُ الطبيب «يحتاج القسمين»** يُبقي القسمَ السابق كما هو — لا سحبَ ولا ملاحظة.
  if (!opts.deferCrossRetire && opts.crossRetire?.decision !== "keep") try {
    const crossed = await store.retireAcrossPhysiotherapy(patientId, caseType, caseTypesBefore, {
      confirmedPendingEpisodeIds: opts.crossRetire?.decision === "retire" ? opts.crossRetire.episodeIds : null,
    });
    if (crossed.reason) {
      switchNote = `بقي القسم السابق مفتوحاً: ${crossed.reason}`;
    }
  } catch (err) {
    console.error("[medical] retiring case across physiotherapy failed:", err);
  }

  // ══ **وأثرُ الخطأ التشغيليّ يُرفَع مع الطلب الذي صُحِّح** (٤.y) ═════════
  //  تصحيحُ النوع ينقل الطلبَ بهويّته إلى الخيط الصحيح، فيبقى الخيطُ القديم
  //  على الملفّ فارغاً — تصنيفاً وحالةً وشارةَ انتظار — أثراً لخطأِ إدخالٍ
  //  لا لخدمةٍ يحتاجها المريض. وحُرّاسُ الدالّة (طلبٌ باقٍ · كلفة · الثمانيةُ
  //  القائمة) هي ما يمنع أن يمسّ هذا عمليةً مستقلّةً حقيقية.
  //
  //  **وفشلُه لا يُسقط توقيعاً ثبت**: المعاينةُ التزمت قبل هذا السطر.
  const retypedFrom = retypedFromCaseType ?? null;
  if (retypedFrom && retypedFrom !== caseType) {
    try {
      const cleaned = await store.retireRetypedSourceCase(
        patientId, retypedFrom as MedicalSpecialty,
      );
      if (cleaned.reason) {
        switchNote = `بقيت الحالة السابقة مفتوحة: ${cleaned.reason}`;
      }
    } catch (err) {
      console.error("[medical] retiring retyped source case failed:", err);
    }
  }

  return { switchNote, caseTypesBefore };
}

/**
 * **مَن يُلغي معاينةً موقّعة** — نفسُ طرفَي «تعديل» بلا توسيعٍ ولا دورٍ جديد.
 *
 * صاحبُ المعاينة، أو المديرُ المسؤول (مسؤولٌ عام / مديرُ فرع). وطبيبٌ آخر
 * — ولو حمل الاختصاص نفسه — **لا يسحب توقيع زميله**؛ فذلك سجلٌّ باسم غيره.
 * والاستقبالُ والمحاسبُ والخبير ليسوا منهم إطلاقاً.
 *
 * ونطاقُ الفرع يُفرَض فوق هذا في النقطة (`canReachBranch`) — هذه تقول
 * «أيملك هذه القدرة؟»، والنطاقُ يقول «على أيّ الصفوف؟».
 *
 * ══ والاختصاصُ يُقرأ حيّاً، لا كما كان يوم التوقيع ═══════════════════════
 * `specialties` هي **اختصاصاتُ الطالب الآن** من القاعدة (`doctorSpecialties`)
 * لا من جلسته. فصاحبُ المعاينة يُلغيها بشرطين معاً:
 *   ١) أن يبقى طبيباً — قائمةٌ غيرُ فارغة هي `canWriteMedicalExam` حرفياً؛
 *   ٢) وأن يبقى اختصاصُ **هذه المعاينة بعينها** ضمن اختصاصاته.
 *
 * وبلا الشرط الثاني كان طبيبُ العلاج الطبيعي — بعد أن سُحب منه اختصاصُ
 * الأطراف — يظلّ قادراً على سحب توقيعٍ لم يعد يملك أن يكتب مثلَه. وسحبُ
 * المنح يجب أن يسري فوراً في **كلا** الاتجاهين: لا يكتب، ولا يمحو.
 *
 * والمديرُ المسؤول خارج هذا الشرط: إذنُه إداريٌّ لا سريريّ، فلا يُطلَب منه
 * اختصاصٌ طبّيٌّ ليمارس إشرافَه — كما لا يُطلَب منه ليوقّع (وهو لا يوقّع).
 */
function mayCancelExam(
  session: { userId: number | null; isAdmin: boolean; role: string },
  exam: { doctorId: number | null; caseType: string | null },
  specialties: readonly MedicalSpecialty[],
): boolean {
  if (session.isAdmin || hasRole(session, "branch_manager")) return true;
  if (exam.doctorId === null || exam.doctorId !== session.userId) return false;
  //  قائمةٌ فارغة = لم يعد طبيباً أصلاً (أو عُطّل حسابُه) ⇒ لا يلغي شيئاً.
  if (specialties.length === 0) return false;
  return isMedicalSpecialty(exam.caseType) && specialties.includes(exam.caseType);
}

export function registerMedicalRoutes(app: Express, isAuthenticated: any) {
  // ── The current user's doctor grant ──────────────────────────────────────
  // The UI asks this to decide whether to offer the "معاينة جديدة" button and
  // which specialties to put in its dropdown.
  app.get("/api/medical/me", isAuthenticated, async (req: Req, res) => {
    try {
      const { userId } = getSession(req);
      const specialties = await store.doctorSpecialties(userId);
      res.json({ canWriteMedicalExam: specialties.length > 0, specialties });
    } catch (err: any) {
      console.error("[medical] GET /me failed:", err);
      res.status(500).json({ error: "تعذّر قراءة صلاحية المعاينة" });
    }
  });

  // ── **هل ينتظر المريضُ معاينةً تحجب البيع؟** (§4.jc) ─────────────────────
  //  تقرؤه نوافذُ البيع لتقول السببَ قبل الضغط وتعطّل الحفظ — والحارسُ الحقيقيّ في أبواب البيع نفسِها.
  app.get("/api/medical/patients/:patientId/pending-sale-block", isAuthenticated, async (req: Req, res) => {
    try {
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId)) return res.status(400).json({ error: "معرّف مريض غير صالح" });
      const patient = await store.getPatientScope(patientId);
      if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
      if (!(await scopeReachesPatient(branchScope(req), patient))) {
        return res.status(403).json({ error: "لا يمكنك الاطّلاع على مرضى فرع آخر" });
      }
      const { pendingDeviceExamsFor } = await import("./pending_exam_sale_block");
      const { pendingExamSaleMessage } = await import("@shared/pending_exam_sale");
      const items = await pendingDeviceExamsFor(patientId);
      //  **ومعاينةٌ موقَّعة تنتظر الحسم في الأطراف — تنبيهٌ أصفر لا منع** (§4.jz): «شراء جزء» للأطراف وحدها.
      const { pendingDecisionsForPatient } = await import("../followup/decision_queue_store");
      const { pendingDecisionItemOf, pendingDecisionSaleMessage } = await import("@shared/pending_decision_sale");
      const decisions = (await pendingDecisionsForPatient(patientId, "prosthetic"))
        .map((r) => pendingDecisionItemOf(r, "prosthetic"));
      res.json({
        blocked: items.length > 0, items, message: items.length > 0 ? pendingExamSaleMessage(items) : null,
        decisionPending: decisions.length > 0, decisions, decisionMessage: pendingDecisionSaleMessage(decisions),
      });
    } catch (err: any) {
      console.error("[medical] GET pending-sale-block failed:", err);
      res.status(500).json({ error: "تعذّر قراءة حالة المعاينة" });
    }
  });

  // ── One patient's clinical thread ────────────────────────────────────────
  app.get("/api/medical/patients/:patientId/exams", isAuthenticated, async (req: Req, res) => {
    try {
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId)) {
        return res.status(400).json({ error: "معرّف مريض غير صالح" });
      }

      const patient = await store.getPatientScope(patientId);
      if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
      if (!(await scopeReachesPatient(branchScope(req), patient))) {
        return res.status(403).json({ error: "لا يمكنك الاطّلاع على مرضى فرع آخر" });
      }

      const session = getSession(req);
      const [allExams, pending, specialties, awaitingEpisodes, registration] = await Promise.all([
        store.getExamsByPatient(patientId),
        store.getPendingForPatient(patientId),
        store.doctorSpecialties(session.userId),
        //  **الأجهزةُ المنتظرةُ المعاينةَ بهويّتها** — لمنتقي النافذة حين
        //  تُفتح من صفحة المريض لا من صفّ «معايناتي».
        store.awaitingEpisodesForPatient(patientId),
        //  **ما سجّله الاستقبالُ عند التسجيل** — تفتح عليه نافذةُ المعاينة.
        store.registrationClinicalOf(patientId),
      ]);
      //  **الملغاةُ لا تُعرَض في السجلّ الفعّال** (ترحيل ٠٦١): الشاشةُ
      //  السريرية تقول «ما حالُ هذا المريض»، ومعاينةٌ أُلغيت ليست حالَه.
      //  وهي محفوظةٌ كاملةً في القاعدة وفي `audit_log` لمن يدقّق.
      const cancelledIds = await cancelledExamIds(allExams.map((e) => e.id));
      const exams = allExams.filter((e) => !cancelledIds.has(e.id));

      // Superseded versions, grouped onto their exam. Read by everyone: the
      // history is the reason editing is safe, so hiding it would defeat it.
      const revisions = await store.getRevisions(exams.map((e) => e.id));
      const byExam: Record<number, typeof revisions> = {};
      for (const r of revisions) (byExam[r.examId] ||= []).push(r);

      // A PURE prosthetics expert is financially locked out everywhere else in
      // the app; the exam carries a device price now, so strip it for them
      // rather than let the clinical record become a side channel to it.
      const hideMoney = onlyRoles(session, ["prosthetics_expert"]); // حصر (§4.ch)
      const scrub = <T extends { deviceCost?: number | null }>(row: T): T =>
        hideMoney ? { ...row, deviceCost: null } : row;

      // Resolve the suggested experts' names once, so the card and reception's
      // dialog can show a person rather than an id.
      const expertNames = await store.userNames(
        exams.map((e) => e.proposedExpertUserId).filter((n): n is number => typeof n === "number"),
      );

      //  **أيُّ معاينةٍ لها عمليةُ جهاز** — بالرابط الذي كتبه التوقيع.
      //  بطاقةُ المعاينة أحدُ أبواب التصحيح الإداريّ الثلاثة، ومعاينةٌ
      //  سريريةٌ بلا متابعة (علاجٌ طبيعي مثلاً) ليست عمليةً تُصحَّح.
      const followupOfExam = await store.followupIdsForExams(exams.map((e) => e.id));
      //  **«المطلوب» لجهاز كلّ معاينة** — تفتح عليه الاستمارةُ عند التنقيح (§4.cq، ٢ب).
      const episodeFields = await getEpisodeDisplayFieldsByIds(
        exams.map((e) => e.deviceEpisodeId).filter((n): n is number => typeof n === "number"));
      //  **اعتمادُ العلامة الحمراء لكلّ معاينة علاجٍ طبيعيّ** (ترحيل ١٩٨، §4.gz) — آخرُ طلبٍ وحالُ بوّابة الوكيل، فتقول البطاقةُ حالَها.
      const redFlagReviews = await latestReviews(exams.filter((e) => e.caseType === "physiotherapy").map((e) => e.id));
      //  **حالُ وظيفة Opus لكلّ معاينة** (§4.ha) — الحالةُ والمرحلةُ وحدهما، بلا ما بداخلها (فلا طلبَ لكلّ معاينة).
      const opusJobs = await latestJobsOfExams(exams.filter((e) => e.caseType === "physiotherapy").map((e) => e.id));
      //  وحالُ خطّتها (منتظرة · اعتُمدت · حُذفت) — فلا يبقى «بانتظار الاعتماد» عند مَن لا يقرأ الوظيفة بعد أن تُعتمد.
      const opusPlans = await planStatusesOfJobs(Array.from(opusJobs.values()).map((j) => j.id));
      //  §4.hf (التكملة) — **مَن كتب المعاينةَ في مسوّدتها** حين وقّعها غيرُه: يعدّلها كصاحبها، والبطاقةُ تقول «كتبتها · وقّعها».
      const draftAuthors = await draftAuthorsOfExams(exams.filter((e) => e.caseType === "physiotherapy").map((e) => e.id));

      res.json({
        exams: exams.map((e) => ({
          ...scrub(e),
          proposedExpertName: e.proposedExpertUserId != null
            ? expertNames[e.proposedExpertUserId] ?? null
            : null,
          revisions: (byExam[e.id] ?? []).map(scrub),
          //  **مَن يجوز له الإلغاء — يقوله الخادم لا تخمّنه الشاشة.**
          //  نفسُ قاعدة «تعديل» حرفياً: صاحبُ المعاينة أو المدير المسؤول.
          //  وطبيبٌ آخر — ولو بنفس الاختصاص — لا يسحب توقيع زميله.
          //
          //  **وبالدالّة نفسِها التي تحرس النقطة** وباختصاصات الطالب التي
          //  قُرئت مرّةً واحدة أعلاه — لا استعلامَ لكلّ معاينة، ولا قاعدةَ
          //  ثانية تنحرف. فزرُّ «حذف» لا يظهر حيث كان الخادمُ سيردّ ٤٠٣.
          draftAuthorId: draftAuthors.get(e.id)?.id ?? null,
          draftAuthorName: draftAuthors.get(e.id)?.name ?? null,
          //  **مَن يعدّلها — يقوله الخادمُ بقاعدة `PATCH` نفسِها**: الموقِّعُ أو كاتبةُ مسوّدتها أو المديرُ المسؤول.
          //  وصاحبُها بشرط الاختصاص كما يحرسه `PATCH` (مراجعةُ Codex على #787) — فلا يظهر «تعديل» حيث يردّ الخادمُ ٤٠٣.
          canEdit: session.isAdmin || hasRole(session, "branch_manager")
            || (session.userId != null && (e.doctorId === session.userId || draftAuthors.get(e.id)?.id === session.userId)
              && isMedicalSpecialty(e.caseType) && specialties.includes(e.caseType)),
          canCancel: mayCancelExam(
            session,
            { doctorId: e.doctorId ?? null, caseType: e.caseType ?? null },
            specialties,
          ),
          //  هويّةُ العملية التي يفتح بها زرُّ «تصحيح / إلغاء العملية»
          //  نافذتَه — و`null` تعني «لا عمليةَ هنا» فلا يظهر الزرّ.
          reversalFollowupId: followupOfExam[e.id] ?? null,
          deviceRequestedItem: e.deviceEpisodeId != null ? episodeFields.get(e.deviceEpisodeId)?.requestedItem ?? null : null,
          deviceExtraComponents: e.deviceEpisodeId != null ? episodeFields.get(e.deviceEpisodeId)?.extraComponents ?? [] : [],
          redFlagReview: redFlagReviews.get(e.id) ?? null,
          opusJob: (() => { const j = opusJobs.get(e.id); return j ? { id: j.id, status: j.status, stage: j.stage, errorCode: j.errorCode, failures: j.failures,
            questionRounds: j.questionRounds, planStatus: j.status === "succeeded" ? opusPlans.get(j.id)?.status ?? null : null } : null; })(),
          agentGate: e.caseType === "physiotherapy" && isExamV2(e.assessment)
            ? agentGateFor({ assessment: e.assessment, diagnosis: e.diagnosis ?? "", cancelled: false, review: redFlagReviews.get(e.id) ?? null,
              //  والمعلَّقُ أو المرفوضُ الأحدثُ على معاينةٍ أخرى للمريض يوقفها كذلك — بالقاعدة التي تقرؤها `examAgentGate`.
              otherExamReview: newestOtherExamReview(redFlagReviews, e.id) })
            : null,
        })),
        //  **مَن يعتمد العلامةَ الحمراء** — المسؤولُ والمشرفُ العام (`canApproveProtocols`)، يقوله الخادم.
        canApproveRedFlags: canApproveProtocols((req.session as any)?.branchSession ?? null),
        pending, // active specialties with no exam yet → "بانتظار معاينة"
        //  **الأجهزةُ المنتظرةُ بهويّتها** (تدقيق ٢٠٢٦-٠٩-١٢): تعرضها نافذةُ
        //  المعاينة منتقياً — واحدةٌ تُنتقى تلقائياً، وأكثرُ تُختار صراحةً.
        awaitingEpisodes,
        //  **ما سجّله الاستقبالُ سريرياً** (نوعُ البتر · نوعُ المسند · الجهة ·
        //  التشخيصُ والإصابات) — تفتح عليه نافذةُ المعاينة بهذا الباب لا ببابِ
        //  ملفّ المريض، فلا تفتح فارغةً لطبيبٍ يصل المعاينةَ ولا يصل الملفّ.
        registration,
        //  **وحقولُ الاستعلامات في الاستمارة** (§4.cq، ٢ب) — لمَن يكتب المعاينة أو ينقّحها وحده: عليها يفتح الطبيبُ الورقةَ ويعدّلها.
        sheet: specialties.length > 0 || session.isAdmin || hasRole(session, "branch_manager")
          ? await store.intakeSheetOf(patientId) : null,
        canWriteMedicalExam: specialties.length > 0,
        specialties,
        // Who may press "تعديل" — the author, or the responsible manager. Sent
        // from the server so the UI can never offer an action the server would
        // then refuse.
        canManageExams: session.isAdmin || hasRole(session, "branch_manager"),
        userId: session.userId,
        // Registered before the exam system went live ⇒ exempt from the exam
        // requirement (تخصيص unlocks, reception enters the cost directly).
        legacyExempt: await store.isLegacyPatient(patientId),
      });
    } catch (err: any) {
      console.error("[medical] GET exams failed:", err);
      res.status(500).json({ error: "تعذّر تحميل المعاينات" });
    }
  });

  // ── Sign a new exam ──────────────────────────────────────────────────────
  app.post("/api/medical/patients/:patientId/exams", isAuthenticated, async (req: Req, res) => {
    try {
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId)) {
        return res.status(400).json({ error: "معرّف مريض غير صالح" });
      }

      const session = getSession(req);
      const specialties = await store.doctorSpecialties(session.userId);
      if (specialties.length === 0) {
        return res.status(403).json({ error: "المعاينة الطبية يكتبها الطبيب فقط" });
      }

      const caseType = req.body?.caseType;
      if (!isMedicalSpecialty(caseType)) {
        return res.status(400).json({ error: "اختصاص المعاينة غير صالح" });
      }
      if (!specialties.includes(caseType)) {
        return res
          .status(403)
          .json({ error: `لا تملك صلاحية المعاينة في اختصاص ${specialtyLabel(caseType)}` });
      }

      // ══ **هويّةُ الجهاز الذي تُعاينه هذه المعاينة** (تدقيق ٢٠٢٦-٠٩-١٢) ═══
      //  يصل من صفّ «معايناتي» أو من منتقي النافذة. اختياريٌّ لتوافق عميلٍ
      //  قديم، **لكنّ شكلَه إن حضر يُشترَط** — معرّفٌ مشوَّه يُردّ ٤٠٠ لا
      //  يسقط صامتاً إلى «بلا معرّف» فيصير تخميناً.
      const rawEpisode = req.body?.deviceEpisodeId;
      let deviceEpisodeId: number | null = null;
      if (rawEpisode !== undefined && rawEpisode !== null && rawEpisode !== "") {
        const n = typeof rawEpisode === "number" || typeof rawEpisode === "string"
          ? Number(rawEpisode) : NaN;
        if (!Number.isInteger(n) || n <= 0) {
          return res.status(400).json({ error: "معرّف الجهاز غير صالح", code: "device_episode_invalid" });
        }
        deviceEpisodeId = n;
      }

      // ══ **تصحيحُ نوع الطلب — نيّةٌ صريحة لا استنتاج** (٤.y) ══════════════
      //  الاستعلاماتُ تفتح الطلبَ بنوعٍ تخمّنه، والطبيبُ يصحّحه على الصفّ
      //  الذي وصله. فحين يبدّل الاختصاص، تُرسل الشاشةُ **معرّفَ الطلب نفسِه**
      //  ومعه هذه الراية — فيُصحَّح هو ولا يُختطف طلبٌ مستقلٌّ آخر من النوع
      //  الجديد. **وإسقاطُ المعرّف ليس حلّاً**: التوقيعُ بلا هويّة يلتقط
      //  «الوحيدةَ المنتظرة» وقد تكون جهازاً لم ينظر فيه الطبيب.
      //
      //  **وشكلُها يُشترَط**: قيمةٌ ليست بوليانياً تُردّ ٤٠٠ ولا تُقرأ صدقاً
      //  ولا كذباً. **ولا تُقرأ بلا معرّف**: رايةُ تصحيحٍ بلا هويّة الطلب
      //  المقصود تفتح البابَ الذي جاءت لتغلقه.
      const rawRetype = req.body?.retypeDeviceEpisode;
      if (rawRetype !== undefined && rawRetype !== null && typeof rawRetype !== "boolean") {
        return res.status(400).json({
          error: "قيمة تصحيح نوع الطلب غير صالحة", code: "retype_flag_invalid",
        });
      }
      const retypeDeviceEpisode = rawRetype === true;
      if (retypeDeviceEpisode && deviceEpisodeId === null) {
        return res.status(400).json({
          error: "تصحيح نوع الطلب يحتاج معرّف الطلب المقصود — أعد فتح النافذة",
          code: "retype_without_episode",
        });
      }

      const patient = await store.getPatientScope(patientId);
      if (!patient) return res.status(404).json({ error: "المريض غير موجود" });
      if (!(await scopeReachesPatient(branchScope(req), patient))) {
        // Name both sides: a bare "another branch" left the doctor guessing
        // why a save he had every right to make was refused.
        const names = await store.branchNames();
        const mine = branchScope(req)?.map((b) => names[b] ?? `#${b}`).join("، ") || "لا شيء";
        //  **فرعُ المريض من فروع حسابك؟ بدّل إليه** (§4.ay) — تعمل في الفرع المختار وحده، فلا يُقال «راجع المسؤول»
        //  لمن يملك الفرعَ أصلاً.
        const assigned: number[] = Array.isArray((req.session as any)?.branchSession?.assignedBranches)
          ? (req.session as any).branchSession.assignedBranches : [];
        const patientBranch = names[patient.branchId ?? -1] ?? "غير معروف";
        return res.status(403).json({
          error: patient.branchId !== null && assigned.includes(patient.branchId)
            ? `المريض في فرع ${patientBranch} وأنت تعمل الآن في ${mine} — بدّل الفرع إلى ${patientBranch} من «تبديل الفرع» ثمّ احفظ`
            : `المريض في فرع ${patientBranch} وحسابك على فرع ${mine} — راجع المسؤول لإضافة الفرع لحسابك`,
        });
      }

      //  §4.he — أعمدةُ النصّ بالقاعدة نفسِها التي تُبنى بها لقطةُ المسوّدة (`examTextColumns`)، فبصمتاهما من تحويلٍ واحد.
      const body = examTextColumns(req.body);

      // ══ **مسوّدةُ الاستمارة** (§4.he، ترحيل ٢٠٢) — التوقيعُ من المسوّدة يحمل رقمَها ونسختَها؛ والصفحةُ القديمة بلاهما كما كانت ══
      const draftRef = caseType === "physiotherapy" ? parseDraftRef(req.body) : { ok: true as const, draftId: null, draftVersion: null };
      if (!draftRef.ok) return res.status(400).json({ error: draftRef.error, code: draftRef.code });
      const draft = draftRef.draftId ? await getDraft(draftRef.draftId) : null;
      if (draftRef.draftId && (!draft || draft.patientId !== patientId)) {
        return res.status(400).json({ error: "المسوّدةُ لا تخصّ هذا المريض — أعد فتح الاستمارة", code: "draft_invalid" });
      }

      // The structured clinical decision. Sealed into the exam row alongside
      // the narrative, so what the doctor prescribed is as unalterable as what
      // they wrote — and attributable to them rather than to whoever typed it
      // into the patient file afterwards.
      const prescription =
        req.body?.prescription && typeof req.body.prescription === "object"
          ? (req.body.prescription as Record<string, any>)
          : {};

      // A signed record must actually say something — either half counts: a
      // narrative, or a prescription on its own, since specifying the device IS
      // a clinical decision even with no prose around it.
      const hasNarrative = Object.values(body).some((v) => v !== null);
      const hasPrescription = Object.values(prescription).some((v) =>
        Array.isArray(v)
          ? v.some((row: any) => row && Object.values(row).some((x) => x !== "" && x !== 0))
          : typeof v === "string" && v.trim().length > 0,
      );
      //  **واستمارةُ العلاج الطبيعي تُحفَظ ولو بلا نصّ** — والجديدةُ إلزاميةٌ بخاناتها هي (`BC-PT-02`، §4.gz) فلا تكون «فارغة».
      const physioSheetSave = caseType === "physiotherapy" && req.body?.assessment !== null && typeof req.body?.assessment === "object";
      if (!hasNarrative && !hasPrescription && !physioSheetSave) {
        return res.status(400).json({ error: "لا يمكن حفظ معاينة فارغة" });
      }

      //  ══ **تعديلُ الطبيب لحقول الاستعلامات على الاستمارة** (§4.cq، ٢ب) — يُفحَص هنا قبل أيّ كتابة، ويُكتب بعد التوقيع ══
      const sheetPrep = await prepareExamSheet(patientId, caseType, req.body);
      if (!sheetPrep.ok) return res.status(400).json({ error: sheetPrep.error, missing: sheetPrep.missing, code: "exam_sheet_invalid" });
      //  ══ **وخاناتُ الجهاز من قوائمها** (قرارُ المالك ٢٠٢٦-١٠-١٢، §4.dw) — قبل أيّ كتابة؛ والمعاينةُ الجديدة لا تحمل قديماً ══
      const specBad = caseType === "prosthetic" ? specChoiceProblems(prescription, limbSlots(prescription as AmputationParts)) : [];
      if (specBad.length) return res.status(400).json({ error: specChoiceMessage(specBad), missing: specBad, code: "spec_choice_invalid" });
      //  ══ **والتقييمُ الأوّليّ للعلاج الطبيعي** (§4.da) — يُفحَص هنا قبل أيّ كتابة، ويُختَم مع المعاينة نفسِها ══
      //  **والجديدُ على `BC-PT-02` وإلزاميّ** (قرارُ المالك ٢٠٢٦-١١-٢٧، §4.gz): الناقصُ ⟵ ٤٠٠ `assessment_incomplete` بقائمته.
      const assessPrep = prepareAssessmentForCreate(caseType, req.body);
      if (!assessPrep.ok) {
        return res.status(400).json({ error: assessPrep.error, missing: assessPrep.missing, code: assessPrep.code, missingLabels: assessPrep.missingLabels ?? [] });
      }
      //  **والعمرُ يطابق الملفّ حين يغيّر الفرقُ سؤالَ سلامة** (الحمل · صفائح النموّ · العمر المصحَّح) — قبل أيّ كتابة.
      if (isExamV2(assessPrep.value)) {
        const ageBad = examV2AgeConflict(assessPrep.value.core?.ageYears, await physioFileAgeAtSigning(patientId, sheetPrep.prepared));
        if (ageBad) return res.status(400).json({ error: ageBad, missing: ["core.ageYears"], code: "assessment_invalid", missingLabels: ["العمر"] });
      }
      //  «تاريخ بداية الإصابة» هو «تاريخ الإصابة» نفسُه — يُختَم نصُّه يومَ الحفظ (بعد تعديل الفاحص له إن عدّله).
      //  §4.he — **وسمُ Bionic AI** (`aiAssisted`) لمعاينة الإصدار الثالث يُختم من وظائف المسوّدة وحدها (لا يُقبل من العميل: `parseExamV2` يُسقطه):
      //  طُلب Bionic AI في الاستمارة ⟵ `true` «بمساعدة Bionic AI»، وإلّا (أو صفحةٌ بلا مسوّدة) ⟵ `false` «لم يستخدم المساعد الذكي». ويُعاد فحصُه تحت القفل.
      //  §4.hf — **والأولى (بلا Bionic AI) تُختم `false`** «لم يستخدم المساعد الذكي»؛ ومسوّدةٌ عليها وظيفةٌ لا تُوقَّع بالأولى (٤٠٩ `draft_ai_changed` تحت القفل).
      const aiAssisted = isExamV2(assessPrep.value)
        ? (examRuleset(assessPrep.value) === "v3" ? (draft ? await draftHasAgentJob(draft.id) : false) : null)
        : (assessPrep.value || draft) ? false : null;
      const assessment = assessPrep.value
        ? { ...assessPrep.value, onsetAtSigning: await physioOnsetAtSigning(patientId, sheetPrep.prepared), ...(aiAssisted === null ? {} : { aiAssisted }) }
        : null;

      // ══ مفتاحُ تطابقِ الإنشاء (migration 074) — إلزاميّ ═══════════════════
      //  حادثةُ سبع معاينات لطلبٍ واحد (٢٠٢٦-٠٩) لم يكن لها حارسٌ من أيّ نوع:
      //  لا مفتاحَ طلب، ولا قيدَ قاعدة، وزرُّ الحفظِ المعطَّل أثناء الإرسال
      //  وحده — لا يصمد أمام إعادة إرسالٍ شبكيّة أو ضغطتين متزامنتين.
      //  فصار المفتاحُ إلزامياً هنا: **غيابُه أو فسادُ شكله يُردّ صراحةً**،
      //  لا يسقط صامتاً إلى سلوكٍ غير تطابقيّ — عميلٌ قديم لا يرسله يُطلَب
      //  منه صراحةً إعادة تحميل النافذة، لا أن يُخاطَر بصفٍّ مكرَّر باسمه.
      const idempotencyKey = req.body?.idempotencyKey;
      if (!isValidIdempotencyKey(idempotencyKey)) {
        return res.status(400).json({
          error: "أعد فتح نافذة المعاينة وحاول مجدداً",
          code: "idempotency_key_required",
        });
      }

      // ══ فحصٌ سريع **قبل** أيّ منطقٍ سريريّ ═══════════════════════════════
      //  إعادةُ إرسالٍ عاديّة بعد أن التزمت المحاولةُ الأولى فعلاً (الحالةُ
      //  الشائعة، لا السباقُ النادر) يجب أن تتوقّف هنا — **قبل** استدعاء
      //  `applyDecision` — وإلا أعادت كتابةَ نفس القيم على ملفّ المريض بلا
      //  داعٍ في كلّ إعادة إرسال. `createExam` تحمل حزاماً ثانياً للسباق
      //  الحقيقيّ الذي يفلت من هذا الفحص (انظر تعليقها).
      //
      //  ══ والهويّةُ تُقرأ هنا أيضاً — لا المحتوى وحده (تصحيحٌ لاحق) ══════
      //  قراءةٌ مسبَّقة خفيفة لحالة المريض/الاختصاص (`findCaseFor` بلا أثرٍ
      //  جانبيّ) تُعطي `caseId`/`branchId` **قبل** أن يخلقهما `applyDecision`
      //  — فتُقارَن هويّةُ أيّ صفٍّ سابقٍ بهذا المفتاح بما يملكه الخادم فعلاً
      //  (المريضُ من الرابط، الطبيبُ من الجلسة، الفرعُ والحالةُ من القاعدة)
      //  لا بمحتوًى قد يتطابق صدفةً بين مريضين. وحين يكون الطلبُ الأصليّ
      //  قد أنشأ الحالةَ للتوّ (لم تكن موجودة قبله)، هذه القراءةُ **تجدها**:
      //  الحالةُ صفٌّ قائمٌ الآن في القاعدة، لا لقطةٌ محلّية بائتة.
      const earlyCaseRow = await store.findCaseFor(patientId, caseType as MedicalSpecialty);
      //  ══ **فرعُ العملية — فرعُ الحلقة حين يُطلَب جهازٌ بعينه** ═══════════
      //  الجهازُ عملٌ له فرعُه، ونقلُ مسؤوليته (٠٨٠) ينقله. فيُقرأ هنا **قبل**
      //  فحص التطابق ليتّسق ما يُقارَن مع ما سيُخزَّن — وإلّا قرأت إعادةُ
      //  إرسالٍ مشروعة «تعارضاً» لأن الصفَّ المحفوظ يحمل فرعَ الحلقة والطلبُ
      //  يتوقّع فرعَ التسجيل. والصفُّ بلا حلقة يبقى على فرع الحالة/التسجيل.
      const operationBranchId =
        (await store.examOperationBranch(patientId, deviceEpisodeId))
        ?? earlyCaseRow?.branchId ?? patient.branchId;
      const replayContent = {
        patientId,
        doctorId: session.userId,
        branchId: operationBranchId,
        caseId: earlyCaseRow?.id ?? null,
        caseType,
        //  والجهازُ من الهويّة حين يحضر: نفسُ المفتاح بجهازٍ آخر تعارضٌ لا إعادة.
        deviceEpisodeId,
        ...body,
        prescription,
        assessment,
      };
      try {
        const replay = await store.findReplayableExam(idempotencyKey, replayContent);
        if (replay) {
          return res.json({ ...replay, switchNote: null, created: false });
        }
      } catch (err) {
        if (err instanceof store.ExamIdempotencyConflictError) {
          return res.status(409).json({ error: err.message, code: "idempotency_conflict" });
        }
        throw err;
      }

      //  المسوّدةُ ما زالت مفتوحة؟ (والإعادةُ بالمفتاح نفسِه أُجيبت أعلاه قبل هذا الفحص.) والحَكَمُ الأخير القفلُ في المعاملة (`signDraftTx`).
      if (draft && draft.status !== "open") {
        return res.status(409).json({ error: draft.status === "signed" ? "وُقّعت هذه المعاينة من قبل" : "أُغلقت هذه المسوّدة", code: "draft_closed",
          status: draft.status, signedExamId: draft.signedExamId });
      }

      //  ══ **القسمُ السابق وطلبُه المنتظر — الطبيبُ يُسأل قبل أيّ كتابة** (البند ١) ══
      const crossRetire = parseCrossRetire(req.body);
      if (await askCrossRetireIfNeeded(res, patientId, caseType, crossRetire)) return;

      const doctorName = session.userName?.trim() || "طبيب";

      // ══ **بلا مسؤوليةٍ تجارية على الإطلاق** ═══════════════════════════════
      //  الطبيبُ يشخّص ويصف ويوقّع فقط. لا سعرَ ولا خصمَ ولا نوعَ سعرٍ ولا
      //  خبيرَ ولا قرارَ شراء يُقرأ من هذا الجسم — ولو وصل فيه (`deviceCost`،
      //  `proposedExpertUserId`، `commercial`، أو أيّ اسمٍ آخر): يُتجاهَل
      //  تماماً، لا يُقرأ ولا يُتحقَّق منه ولا يُكتب في أيّ صفّ. فعميلٌ قديم
      //  ما زال يرسل هذه الحقول لا يُعطَّل (المعاينةُ تُحفَظ سريرياً كما هي)
      //  ولا يُصدَّق ضمناً (لا أثرَ لِما أرسله).
      //
      //  تلك المسؤوليةُ كلُّها من عمل الاستعلامات بعد المعاينة — بطاقةُ
      //  المريض ونقطةُ `POST /api/followups/:id/commercial`
      //  (`server/followup/routes.ts`) هي البابُ الوحيد لأيّ تفصيلٍ تجاريّ،
      //  **ولم تتغيّر بحرف**: أوّلُ حلقةٍ ماليةٍ تفتحها هذه المعاينةُ
      //  (`ensureFollowupForSignedExam` في `server/followup/store.ts`) تبقى
      //  تُنشَأ **بلا سعرٍ ولا خبير** — `deviceCost`/`proposedExpertUserId`
      //  أدناه يُمرَّران `null` صراحةً، فلا فرقَ بين مريضٍ كان الطبيبُ
      //  ليقترح له سعراً يوماً ومريضٍ آخر، لأن الاقتراحَ لم يعد يصل الخادمَ
      //  إطلاقاً. راجع القسم 4.f/4.b في CLAUDE.md لتفصيل ذلك النظام القائم.

      // ORDER MATTERS. The prescription is applied FIRST, because when the
      // doctor decides a specialty the patient had no case for, applying it is
      // what creates that case. Resolving the case before this step returned
      // null, and the exam was saved permanently orphaned from its own case.
      // ══ هويّةُ الجهاز تُحسم **قبل** أن يُكتب حرفٌ على ملفّ المريض ═══════
      //  `applyDecision` أدناه يكتب الوصفةَ على صفّ المريض. فالالتباسُ
      //  (أكثرُ من طلبِ جهازٍ ينتظر ولم يُحدَّد أيُّها) والبياتُ (جهازٌ محدَّد
      //  لم يعد ينتظر) يُردّان هنا ٤٠٩ **بصفر كتابة** — لا وصفةَ تُطبَّق لطلبٍ
      //  مرفوض. والحَكَمُ الأخير يبقى القفلَ داخل `createExam`.
      let resolvedEpisodeId: number | null;
      let retypeEpisode = false;
      try {
        const resolved = await store.resolveExamEpisode({
          patientId, caseId: earlyCaseRow?.id ?? null, deviceEpisodeId,
          caseType, retype: retypeDeviceEpisode,
        });
        resolvedEpisodeId = resolved.episodeId;
        retypeEpisode = resolved.retype;
      } catch (err) {
        //  **البياتُ هنا قد يكون خسارةَ سباقٍ لا شاشةً بائتة** — الفائزةُ
        //  التزمت بين فحص التطابق أعلاه وهذا الفحص. فيُعاد التحقّق بالمفتاح
        //  نفسِه وبالقاعدة الصارمة نفسِها (`replayAfterStaleEpisode`): تُعاد
        //  المعاينةُ المطابقة بصفر كتابة، وإلّا يبقى الرفضُ كما هو.
        if (err instanceof store.ExamEpisodeStaleError) {
          //  **ونيّةُ التصحيح تُمرَّر صراحةً** — من راية الطلب نفسِها، لا
          //  من `retypeEpisode` المحلّية (لم تُسنَد: المحاولةُ رمت). وهي
          //  أحدُ شروط إعادة قراءة الهويّة الثلاثة، فبلا تمريرها يبقى
          //  المسارُ على الهويّة البائتة كما كان.
          const winner = await replayAfterStaleEpisode(idempotencyKey,
            { ...replayContent, retypeEpisode: retypeDeviceEpisode });
          if (winner) return res.json({ ...winner, switchNote: null, created: false });
        }
        if (err instanceof DeviceEpisodeError) return replyEpisodeError(res, err);
        throw err;
      }

      // ══ الترتيب — **التوقيعُ تحت القفل قبل كتابة الوصفة على الملفّ** ═════
      //  (مراجعة المرحلة الأولى: P1-C1/REF-1/INV-03) كان `applyDecision`
      //  يسبق `createExam`، فطلبٌ يُردّ ٤٠٩ **تحت القفل** (زميلٌ سبق إلى
      //  الحلقة، أو أُلغيت) كان قد كتب وصفتَه على ملفّ المريض بينما السجلُّ
      //  الموقَّع لغيره. فحين تكون الحالةُ قائمةً — وهي كذلك لكلّ طلبِ جهاز —
      //  يُوقَّع أوّلاً ثمّ تُطبَّق الوصفة: رفضٌ تحت القفل = صفرُ كتابة.
      //  وحين لا حالةَ بعد (اختصاصٌ جديد على المريض) يبقى الترتيبُ القديم:
      //  الوصفةُ هي ما يُنشئ الحالة، ولا حلقةَ يمكن أن تتنازع عليها.
      //  **وتصحيحُ النوع يوجب الترتيبَ الآمن دائماً** (٤.y، تكملة): الطلبُ
      //  المقصودُ حلقةٌ حيّةٌ يمكن أن يتنازع عليها زميلٌ، والخيطُ الهدف —
      //  حين لا يوجد — يُفتَح داخل معاملة التوقيع نفسِها لا قبلها. ولو سبقت
      //  `applyDecision` هنا لسحبت الخيطَ القديم بما فيه الطلبُ نفسُه، فينقل
      //  التصحيحُ صفّاً لم يعد موجوداً.
      const caseFirst =
        (earlyCaseRow !== null && earlyCaseRow !== undefined) || retypeEpisode;
      let applied: Partial<Awaited<ReturnType<typeof applyDecision>>> = {};
      if (!caseFirst) applied = await applyDecision(patientId, caseType, prescription, null, { crossRetire });

      const caseRow = caseFirst
        ? earlyCaseRow
        : await store.findCaseFor(patientId, caseType as MedicalSpecialty);

      let created: boolean;
      let retypedFrom: string | null = null;
      //  مصيرُ وظيفة المسوّدة — يكتبه `physioTx.after` داخل المعاملة (كائنٌ لا متغيّرٌ: الإسنادُ في الإغلاق لا يضيق نوعُه).
      const signOut: { v: Awaited<ReturnType<typeof signDraftTx>> | null } = { v: null };
      let exam: Awaited<ReturnType<typeof store.createExam>>["exam"];
      try {
        ({ exam, created, retypedFrom } = await store.createExam({
          patientId,
          caseId: caseRow?.id ?? null,
          caseType: caseType as MedicalSpecialty,
          branchId: operationBranchId,
          doctorId: session.userId,
          doctorName,
          prescription,
          assessment,
          deviceCost: null,
          proposedExpertUserId: null,
          idempotencyKey,
          //  **المعرّفُ المحسوم أعلاه** — لا «أوّلُ حلقةٍ منتظرة»: القفلُ في
          //  المخزن يتحقّق منه ثانيةً، وسباقٌ غيّر الحالَ بين الفحصين يُردّ.
          deviceEpisodeId: resolvedEpisodeId,
          //  **وتصحيحُ النوع يقع تحت القفل نفسِه** — لا نداءَ ثانٍ خارجه.
          retypeEpisode,
          ...body,
        }, {
          //  **ونطاقُ الجلسة يُفحَص على فرع الحلقة تحت القفل**: إتاحةُ الملفّ
          //  (٠٨٠) تفتح القراءةَ والعملَ الجديد — لا توقيعَ جهازٍ مسؤوليتُه
          //  لفرعٍ آخر. وفحصُ النقطة أعلاه على المريض يبقى ردّاً مبكّراً.
          branchIds: branchScope(req),
          //  §4.he — معاينةُ العلاج الطبيعي: القفلُ الاستشاريّ أوّلاً، ثمّ بعد الإدراج المسوّدةُ ووظيفتُها — أو تُغلق مسوّدةٌ مفتوحة صارت قديمة.
          physioTx: caseType === "physiotherapy" ? {
            before: async (tx) => {
              await lockPatientAgent(tx, patientId);
              //  طُلب Bionic AI في المسوّدة بين قراءة الوسم وهذا القفل ⟵ الوسمُ تغيّر: يُعاد التوقيعُ (لا معاينةَ بوسمٍ خاطئ).
              if (draft && aiAssisted !== null && (await draftHasAgentJob(draft.id, tx)) !== aiAssisted) {
                //  §4.hf — مسوّدةٌ عمل عليها Bionic AI لا تُوقَّع بالاستمارة الأولى (بلا ورقة السلامة): قسمُه لا يُغلق بعد وظيفة.
                throw new DraftSignError(409, isExamV2(assessPrep.value) ? "بدأ Bionic AI في هذه الاستمارة للتوّ — راجعها ثمّ وقّع"
                  : "عمل Bionic AI على هذه المعاينة — وقّعها بقسم Bionic AI وورقة السلامة", "draft_ai_changed");
              }
            },
            after: async (tx, row) => {
              //  `isAdmin` — المصالحةُ في التوقيع بصفة الموقِّع: المسؤولُ مُعفى من الحدّ الشهريّ (مراجعةُ Codex على #782).
              const actor = { userId: session.userId ?? null, name: doctorName, ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null, isAdmin: Boolean(session.isAdmin) };
              if (draft) {
                signOut.v = await signDraftTx(tx, { draftId: draft.id, draftVersion: draftRef.draftVersion!, patientId, examId: row.id, actor });
              } else {
                //  المراجعة — **لا تُغلق مسوّدةُ الموقِّع نفسِه بصمت**: توقيعٌ بلا `draftId` ولصاحبه مسوّدةٌ مفتوحة لهذا المريض (حفظٌ فشل قبله، أو صفحةٌ
                //  قديمة) ⟵ ٤٠٩ ولا معاينة، إلّا أن يقول صراحةً إنّه يتركها (`discardDraft: true`). ومسوّدةُ زميلٍ تُغلق «حلّ محلَّها» كما كانت.
                const mine = await openDraftOfPatient(patientId, tx);
                if (mine && mine.authorId != null && mine.authorId === (session.userId ?? null) && req.body?.discardDraft !== true) {
                  throw new DraftSignError(409, "لك معاينةٌ لهذا المريض لم تُوقَّع (مسوّدة) — افتحها من «متابعة المعاينة» ووقّعها منها؛ لم يُوقَّع شيء", "open_draft_exists",
                    { draftId: mine.id, draftVersion: mine.version });
                }
                await closeOpenDraftsTx(tx, patientId, "draft_superseded", actor);
              }
            },
          } : null,
        }));
      } catch (err) {
        if (err instanceof DraftSignError) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
        if (err instanceof store.ExamIdempotencyConflictError) {
          return res.status(409).json({ error: err.message, code: "idempotency_conflict" });
        }
        if (err instanceof DeviceEpisodeError) return replyEpisodeError(res, err);
        throw err;
      }

      //  الوصفةُ على الملفّ **بعد** توقيعٍ التزم فعلاً — ومرّةً واحدة لكلّ
      //  محاولةٍ منطقية: إعادةُ إرسالٍ (`created: false`) لا تعيد كتابتها.
      if (caseFirst && created) {
        applied = await applyDecision(patientId, caseType, prescription, retypedFrom, { crossRetire });
      }

      // ══ ما دون هذا كلُّه **آثارٌ يُنشئها الإنشاءُ الحقيقيّ وحده** ═══════
      //  محاولةٌ خسرت سباقاً حقيقياً على نفس المفتاح تعود هنا بـ
      //  `created: false` — نفسُ صفّ الفائزة، بلا تدقيقٍ ثانٍ ولا إغلاقِ
      //  طلبِ مراجعةٍ ثانٍ. فالتدقيقُ يبقى **واحداً بالضبط** لكلّ محاولةٍ
      //  منطقية، مهما تكرّرت الطلباتُ HTTP التي حملتها.
      if (created) {
        await logAudit({
          entityType: "medical_exam",
          entityId: exam.id,
          action: "create",
          userId: session.userId,
          userName: doctorName,
          branchId: exam.branchId,
          //  §4.hd — «لا شيء ممّا يلي» في العلامات الحمراء: إقرارُ الفاحص بضغطةٍ واحدة يُسجَّل (مَن ومتى) مع المعاينة.
          newValues: req.body?.redFlagsBulkNo === true ? { ...exam, redFlagsBulkNo: bulkNoAuditOf(session, exam.assessment) } : exam,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent") ?? null,
          notes: `معاينة ${specialtyLabel(caseType)} للمريض ${patient.name ?? patientId} — بتوقيع ${doctorName}`,
        });

        //  إغلاقُ طلبات المراجعة صار **داخل** معاملة التوقيع (`store.createExam`)
        //  — معاً أو لا شيء؛ لا نداءَ بعد الالتزام يُبتلَع فشلُه.
      }
      //  **وما عدّله الطبيبُ من الاستمارة — بعد توقيعٍ التزم، ومرّةً واحدة** (إعادةُ الإرسال لا تعيده).
      const sheetNote = created
        ? await applyExamSheet(sheetPrep.prepared, {
          examId: exam.id, episodeId: exam.deviceEpisodeId ?? null, userId: session.userId, userName: doctorName,
          ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        })
        : null;

      // ══ **ولا بابَ تجارياً ثانياً يُفتَح هنا** ═══════════════════════════
      //  المعاينةُ ثبتت سريرياً تماماً. المتابعةُ التي فتحها التوقيعُ (إن
      //  فُتحت أصلاً — `ensureFollowupForSignedExam` داخل `store.createExam`،
      //  بلا تغيير) تبقى **بلا سعرٍ ولا خبير**، بانتظار الاستعلامات من
      //  بطاقة المريض. لا نداءَ هنا إلى `setCommercialFields` ولا إلى أيّ
      //  دالّةٍ مالية أخرى — فلا مجالَ لفشلٍ ماليٍّ صامتٍ يُبتلَع، لأن لا
      //  شيءَ مالياً يقع أصلاً.

      // `switchNote` is surfaced, not swallowed: when the superseded case could
      // not be retired (it already carries a work order or tagged payments) the
      // doctor must know both cases are still open. Only meaningful when THIS
      // call actually ran the decision — a raced-away loser never did.
      res.json({ ...exam, switchNote: created ? (applied.switchNote ?? null) : null, sheetNote, created,
        ...(draft ? { draft: { id: draft.id, status: "signed" }, agent: signOut.v?.agent ?? null, agentReason: signOut.v?.reason ?? null, agentCode: signOut.v?.code ?? null } : {}),
        aiAssisted: created ? aiAssisted : examAiTagOf(exam.assessment) });
      //  **وكيلُ Opus** (§4.ha): معاينةُ علاجٍ طبيعيّ وُقّعت ⟵ مصالحةٌ تضع وظيفةَ الخطّة إن فتحت البوّابة (أطلق وانسَ؛ والعاملُ يصلح ما يضيع).
      //  §4.he — ومن المسوّدة: تُبنّيت خطّتُه أو يكمل أو قرّر أو «بدون المساعد» ⟵ لا مصالحة (العاملُ يُنبَّه للمتبنّاة).
      const draftSign = signOut.v;
      if (created && caseType === "physiotherapy") {
        //  والمصالحةُ لا تضع وظيفةً لمعاينةٍ لم يُطلب لها Bionic AI (`aiRequestedForExamTx`) — تُلغي ما على الأقدم وتُقدِم خططَه وحدها.
        //  ومن المسوّدة صارت المصالحةُ في معاملة التوقيع (`signDraftTx` — `reconciled`)؛ وما بقي (بلا مسوّدة، أو فشلت نقطةُ الحفظ) بعد الالتزام وبعلَم المسؤول.
        const actorA = { userId: session.userId ?? null, name: doctorName, isAdmin: Boolean(session.isAdmin) };
        if (draftSign?.reconciled) { if (draftSign.job) { nudgeWorkerNow(); void signalJob(draftSign.job); } }
        else if (!draftSign || draftSign.agent === "queued" || draftSign.agent === "none") void autoReconcile(patientId, "exam_signed", actorA);
        else if (draftSign.job) { nudgeWorkerNow(); void signalJob(draftSign.job); }
      }
    } catch (err: any) {
      console.error("[medical] POST exam failed:", err);
      res.status(500).json({ error: err?.message || "تعذّر حفظ المعاينة" });
    }
  });

  // ── Revise an exam ───────────────────────────────────────────────────────
  // The doctor who signed it, or branch management / admin. Nothing is lost:
  // the outgoing version is archived before the live row is replaced.
  app.patch("/api/medical/exams/:examId", isAuthenticated, async (req: Req, res) => {
    try {
      const examId = Number(req.params.examId);
      if (!Number.isFinite(examId)) {
        return res.status(400).json({ error: "معرّف معاينة غير صالح" });
      }

      const session = getSession(req);
      const exam = await store.getExam(examId);
      if (!exam) return res.status(404).json({ error: "المعاينة غير موجودة" });
      if (!canReachBranch(req, exam.branchId)) {
        return res.status(403).json({ error: "لا يمكنك التعديل على معاينة فرع آخر" });
      }

      // Exactly two parties, as agreed: the author, or the responsible manager.
      // A different doctor — even one holding the same specialty — may not
      // rewrite a colleague's signature; they file an addendum instead.
      //  §4.hf (التكملة — واقعةُ أمير سداد صباح): **وكاتبةُ المسوّدة التي وُقّعت منها المعاينة** صاحبتُها كذلك — ولو ضغط «حفظ وتوقيع» غيرُها
      //  (المسؤولُ يوقّع ما كتبته). معاينةٌ بلا مسوّدة ⟵ الموقِّعُ وحده كما كان. وتمرّ بشرط الاختصاص أدناه كالموقِّع.
      const draftAuthor = exam.caseType === "physiotherapy" ? (await draftAuthorsOfExams([examId])).get(examId) ?? null : null;
      const isAuthor = session.userId != null && ((exam.doctorId !== null && exam.doctorId === session.userId) || (draftAuthor !== null && draftAuthor.id === session.userId));
      const isResponsibleManager = session.isAdmin || hasRole(session, "branch_manager");
      //  ══ **الطبيبُ العاديّ — سلطةٌ سريريةٌ كاملة، وتجاريةٌ صفر** ═══════════
      //  نفسُ شرط فحص الاختصاص أدناه، مرفوعٌ هنا لاستعماله في حجب الحقول
      //  التجارية أيضاً: صاحبُ التوقيع الذي لا يحمل صفةً إدارية (لا مسؤولٌ
      //  عام ولا مديرُ فرع) وقتَ هذا الطلب. **ولا يُقاس بالدور المخزَّن على
      //  حساب المعاينة يوم التوقيع، بل بجلسة الطلب الحالية** — فمَن صار
      //  مسؤولاً أو مديرَ فرعٍ بعد أن وقّع كطبيبٍ عاديّ يحمل سلطتَه الحالية
      //  لا القديمة، ومَن سُحبت عنه الصفةُ الإدارية يفقدها فوراً. هذا هو
      //  الفارقُ الوحيد بين «مَن يجوز له التعديل» (فوق) و«مَن يملك الحقولَ
      //  التجارية داخل التعديل» (أدناه، عند `deviceCost`/`proposedExpertUserId`).
      const isNormalDoctorAuthor = isAuthor && !isResponsibleManager;
      if (!isAuthor && !isResponsibleManager) {
        return res
          .status(403)
          .json({ error: "تعديل المعاينة للطبيب صاحبها أو للمدير المسؤول فقط" });
      }
      //  **ولا تعديلَ لملغاة** (ترحيل ٠٦١): تحريرُها يُنتج نسخةً جديدة من
      //  سجلٍّ سُحبت سلطتُه — تصحيحٌ في مكانٍ لا يُقرأ. والمسار: معاينةٌ جديدة.
      if (await isExamCancelled(examId)) {
        return res.status(409).json({ error: "هذه المعاينة ملغاة — اكتب معاينة جديدة بدل التعديل" });
      }
      //  ══ **النسخةُ التي فُتح عليها التعديل** (§4.hd) ══ أجوبةُ Bionic AI تكتب في المعاينة نسخاً، فتعديلٌ فُتح قبلها لا يمحوها صامتاً:
      //  `baseVersion` إلزاميٌّ لمعاينة الإصدار الثالث، واختياريٌّ لغيرها كما كان؛ والمختلفُ ٤٠٩ — هنا قبل أيّ كتابة، ثمّ تحت قفل صفّ المعاينة في معاملة الحفظ قبل القرار (أدناه).
      const baseVersionRaw = req.body?.baseVersion;
      const baseVersion = Number.isInteger(baseVersionRaw) && baseVersionRaw > 0 ? Number(baseVersionRaw) : undefined;
      if (baseVersion === undefined && exam.caseType === "physiotherapy" && isExamV2(exam.assessment) && examRuleset(exam.assessment) === "v3") {
        return res.status(400).json({ error: "أعد تحميل المعاينة ثمّ عدّلها (لا رقمَ لنسختها في الطلب)", code: "base_version_required" });
      }
      if (baseVersion !== undefined && baseVersion !== exam.version) {
        return res.status(409).json({ error: store.EXAM_VERSION_CHANGED_TEXT, code: "exam_version_changed", currentVersion: exam.version });
      }

      const caseType = req.body?.caseType ?? exam.caseType;
      if (!isMedicalSpecialty(caseType)) {
        return res.status(400).json({ error: "اختصاص المعاينة غير صالح" });
      }
      // ══ REFUSE BEFORE ANYTHING WRITES ════════════════════════════════════
      // `reviseExam` carries this same guard, but it runs too late to be the
      // only one: `applyDecision` below writes the patient's device fields and
      // its `patient_cases` row BEFORE the revision is attempted. A request
      // destined for 409 would still have moved the patient's record — the
      // refusal would be honest about the exam and silent about everything it
      // had already changed.
      //
      // So the answer is given here, before the first write. The inner guard
      // stays as defence for any other caller of `reviseExam`.
      if (exam.deviceEpisodeId !== null && caseType !== exam.caseType) {
        return res.status(409).json({
          error: "لا يمكن تغيير اختصاص معاينة مرتبطة بجهاز — ألغِ طلب الجهاز وابدأ الطلب الصحيح",
        });
      }

      // The author must still hold the specialty they are moving the exam to;
      // a manager editing on someone's behalf is not bound by that.
      if (isAuthor && !isResponsibleManager) {
        const specialties = await store.doctorSpecialties(session.userId);
        if (!specialties.includes(caseType)) {
          return res
            .status(403)
            .json({ error: `لا تملك صلاحية المعاينة في اختصاص ${specialtyLabel(caseType)}` });
        }
      }

      const body = {
        chiefComplaint: clean(req.body?.chiefComplaint),
        clinicalFindings: clean(req.body?.clinicalFindings),
        diagnosis: clean(req.body?.diagnosis),
        plan: clean(req.body?.plan),
        notes: clean(req.body?.notes),
      };
      const prescription =
        req.body?.prescription && typeof req.body.prescription === "object"
          ? (req.body.prescription as Record<string, any>)
          : {};
      //  ══ **الغيابُ يعني «لم يُلمَس» لا «امحُه»** ═══════════════════════════
      //  الشاشةُ الطبّية الجديدة لم تعد ترسل `deviceCost`/`proposedExpertUserId`
      //  إطلاقاً (القسمُ 4.b/4.f في CLAUDE.md) — فتغيّرت دلالةُ الغياب: لم يعد
      //  يعني «الطبيبُ محا الرقم» بل «هذه الشاشةُ لا تعرف هذا الحقل». وبلا هذا
      //  الحرس كان كلُّ تعديلٍ نصّيّ بسيط (تصحيحُ فقرةٍ في التشخيص مثلاً) يمسح
      //  كلفةَ جهازٍ ومقترَحَ خبيرٍ حقيقيَّين كتبهما طبيبٌ قبل هذا التبسيط —
      //  بياناتٌ تاريخيةٌ حيّة، لا مسوَّدةٌ تُعاد كتابتُها كلَّ مرّة.
      //
      //  ══ **وطبيبٌ عاديّ لا يملك هذين الحقلين — ولو أرسلهما صراحةً** ═══════
      //  «الغائبُ يبقى» يحرس عميلاً نسي الحقل. لكنّ طبيباً عادياً — لا
      //  مسؤولاً ولا مديرَ فرع — قد يرسلهما **عمداً**: نموذجٌ محفوظٌ من قبل
      //  هذا التبسيط، أو نداءٌ مباشر للنقطة. فالحارسُ هنا **بالهويّة لا
      //  بالحضور**: `isNormalDoctorAuthor` ⟶ القيمةُ المخزَّنة تبقى كما هي
      //  حتماً، حتى لو وصل الحقلُ صراحةً وبقيمةٍ صالحة. **ولا يُردّ الطلبُ
      //  لهذا السبب** — الشقُّ السريريُّ من نفس الطلب ينجح كالمعتاد؛ يُتجاهَل
      //  الحقلُ التجاريّ فحسب، فلا `priceChanged` يصير صحيحاً أدناه، ولا شيءَ
      //  من منطق التزامن/الاعتماد/التصنيع الذي يتفرّع منه يُستدعى.
      //
      //  **والاستثناءُ `isResponsibleManager` كما كان — لا جديدَ فيه.** هذا
      //  الحارسُ يضيف قيداً على الطبيب العاديّ وحدَه؛ لا يمسّ مَن هو أصلاً
      //  خارج `isNormalDoctorAuthor`. فالمسؤولُ العام (`session.isAdmin`)
      //  يحتفظ بسلطته القانونية الوحيدة للتصحيح الإداريّ التاريخيّ كاملةً —
      //  الآليّةُ المعتمَدة التي توثّقها CLAUDE.md. ومديرُ الفرع يبقى كما كان
      //  تماماً أيضاً — لم تُوسَّع صلاحيتُه ولم تُقيَّد في هذه المهمّة، لأنه
      //  لم يكن يوماً مقصوداً بهذا القيد: القيدُ للطبيب الذي لا صفةَ إدارية
      //  معه، لا لكلّ مَن ليس مسؤولاً بعينه.
      let deviceCost = (req.body?.deviceCost === undefined || isNormalDoctorAuthor)
        ? exam.deviceCost
        : parseDeviceCost(req.body?.deviceCost, caseType);
      const proposedExpertUserId = (req.body?.proposedExpertUserId === undefined || isNormalDoctorAuthor)
        ? exam.proposedExpertUserId
        : await parseProposedExpert(req.body?.proposedExpertUserId, caseType, exam.branchId);

      // ══ **تصحيحُ الطبيب لسعره الأصلي** ═══════════════════════════════
      //  الواقعة: كتب ٦,٠٠٠,٠٠٠ ثم صحّحها إلى ٦,٥٠٠,٠٠٠ — ولم يتغيّر سعرُ
      //  المتابعة، فاضطرّ المالك إلى «تحديد السعر النهائي» ليصلح رقماً.
      //  وذاك قرارٌ تجاريٌّ لمدير الفرع، وهذا تصحيحُ طبيبٍ لما أراد قولَه.
      //
      //  والتصنيفُ يقرّر: يُزامَن · يبقى القرارُ التجاري · يُجمَّد بعد
      //  البيع · أو يُردّ لأن طلبَ خصمٍ معلَّقٌ محسوبٌ على الرقم القديم.
      let priceSyncNote: string | null = null;
      let priceVerdict: Awaited<ReturnType<typeof FollowupStore.classifyExamPriceChange>> | null = null;
      const correctionReason = typeof req.body?.priceCorrectionReason === "string"
        ? req.body.priceCorrectionReason.trim() : "";
      const priceChanged = isDeviceServiceType(caseType)
        && deviceCost !== null && deviceCost !== (exam.deviceCost ?? null);
      if (priceChanged) {
        //  استيرادٌ ديناميّ كبقيّة نداءات المتابعة في هذا الملفّ — ترتيبُ
        //  تحميل الوحدات يبقى كما كان بالضبط.
        const fs = await import("../followup/store");
        priceVerdict = await fs.classifyExamPriceChange({
          patientId: exam.patientId,
          serviceType: caseType as "prosthetic" | "medical_support",
          deviceEpisodeId: exam.deviceEpisodeId ?? null,
          //  **الرابطُ الأقوى**: معاينةٌ مختومة بلا `device_episode_id`
          //  تجد متابعتَها ولو أُصلحت المتابعةُ بحلقةٍ بعد ختمها — بلا
          //  فتح الختم لملء هويّةٍ إدارية.
          medicalExamId: examId,
        });
        //  **الردُّ الوحيد**: طلبٌ معلَّقٌ يُحسَم بيد إنسان لا يُلغى بصمت.
        if (priceVerdict.kind === "blocked") {
          return res.status(409).json({ error: priceVerdict.reason });
        }
        //  ومسارٌ قديمٌ بلا هويّة جهاز يبقى مجمَّداً بصدق: لا مكانَ نظيفاً
        //  يُنزَل عليه الفرق، والتخمينُ أسوأ من الردّ.
        if (priceVerdict.kind === "frozen") {
          return res.status(409).json({ error: priceVerdict.reason });
        }
        if (priceVerdict.kind === "keep_commercial") priceSyncNote = priceVerdict.reason;
        //  ══ **وبعد البيع لا يمضي تصحيحُ مالٍ بلا سببٍ مكتوب** ══════════
        //  التصحيحُ قبل البيع رقمٌ لم يقبضه أحد بعد. وبعده مالٌ قُيِّد في
        //  الدفتر ودخل التقارير، فمَن يقرأ القيدَ بعد سنة يحتاج أن يعرف
        //  **لماذا** تحرّك — لا أن يجد فرقاً بلا رواية.
        if (priceVerdict.kind === "sync_after_sale" && correctionReason.length === 0) {
          return res.status(400).json({
            error: "تصحيح سعر جهاز بعد البيع يتطلّب سبباً مكتوباً — اكتب سبب التصحيح ثم أعد المحاولة",
          });
        }
      }

      const hasNarrative = Object.values(body).some((v) => v !== null);
      const hasPrescription = Object.values(prescription).some((v) =>
        Array.isArray(v)
          ? v.some((row: any) => row && Object.values(row).some((x) => x !== "" && x !== 0))
          : typeof v === "string" && v.trim().length > 0,
      );
      //  **واستمارةُ العلاج الطبيعي تُحفَظ ولو بلا حقلٍ واحد** (قرارُ المالك ٢٠٢٦-١٠-١٠) — الشاشةُ تنبّه على الناقص ولا تمنع، والتعديلُ متاحٌ بعدها.
      const physioSheetSave = caseType === "physiotherapy" && req.body?.assessment !== null && typeof req.body?.assessment === "object";
      if (!hasNarrative && !hasPrescription && !physioSheetSave) {
        return res.status(400).json({ error: "لا يمكن حفظ معاينة فارغة" });
      }
      //  **وتعديلُ الاستمارة يُفحَص قبل أيّ كتابة** — كالتوقيع (§4.cq، ٢ب). وصاحبُ التنقيح هو مَن يصحّح: الطبيبُ أو المديرُ أو المسؤول.
      const sheetPrep = await prepareExamSheet(exam.patientId, caseType, req.body);
      if (!sheetPrep.ok) return res.status(400).json({ error: sheetPrep.error, missing: sheetPrep.missing, code: "exam_sheet_invalid" });
      //  **وخاناتُ الجهاز من قوائمها** (§4.dw) — وما كان في المعاينة قبل التعديل يبقى مقبولاً (ملفٌّ قديمٌ يُعدَّل وهو فيه).
      const specBad = caseType === "prosthetic"
        ? specChoiceProblems(prescription, limbSlots(prescription as AmputationParts), (exam.prescription ?? {}) as Record<string, unknown>) : [];
      if (specBad.length) return res.status(400).json({ error: specChoiceMessage(specBad), missing: specBad, code: "spec_choice_invalid" });
      //  **والتقييمُ الأوّليّ** (§4.da) — قبل أيّ كتابة كالتوقيع. الغيابُ يُبقي المخزَّن.
      //  **والمعاينةُ القديمة (`BC-PT-01`) تُنقَّح كما كانت بلا إلزام، والثانيةُ كاملةً** (§4.gz).
      //  **وتبديلُ معاينةٍ من اختصاصٍ آخر إلى العلاج الطبيعي معاينةٌ جديدة بإلزامها** (`exam.caseType`).
      const assessPrep = prepareAssessmentForRevise(caseType, req.body, exam.assessment ?? null, exam.caseType);
      if (!assessPrep.ok) {
        return res.status(400).json({ error: assessPrep.error, missing: assessPrep.missing, code: assessPrep.code, missingLabels: assessPrep.missingLabels ?? [] });
      }
      //  **والعمرُ يطابق الملفّ** — للثانية الجديدة أو المخزَّنة، بعمر الملفّ كما سيُكتب بعد هذا الطلب.
      {
        const finalV2 = assessPrep.value !== undefined ? assessPrep.value : (caseType === "physiotherapy" ? exam.assessment : null);
        if (isExamV2(finalV2)) {
          const ageBad = examV2AgeConflict(finalV2.core?.ageYears, await physioFileAgeAtSigning(exam.patientId, sheetPrep.prepared));
          if (ageBad) return res.status(400).json({ error: ageBad, missing: ["core.ageYears"], code: "assessment_invalid", missingLabels: ["العمر"] });
        }
      }
      const assessment = assessPrep.value
        ? { ...assessPrep.value, onsetAtSigning: await physioOnsetAtSigning(exam.patientId, sheetPrep.prepared) }
        : assessPrep.value;

      //  ══ **والتنقيحُ يسأل كالإنشاء** (البند ١) — قبل أيّ كتابة ══
      const crossRetire = parseCrossRetire(req.body);
      if (await askCrossRetireIfNeeded(res, exam.patientId, caseType, crossRetire)) return;

      const editorName = session.userName?.trim() || "مستخدم";
      const revisionValues = {
        caseType, prescription, deviceCost, proposedExpertUserId, ...body,
        ...(assessment !== undefined ? { assessment } : {}),
      };
      const editor = { userId: session.userId, userName: editorName };
      const auditNote = (version: number) =>
        `تعديل المعاينة #${examId} إلى النسخة ${version} — بواسطة ${editorName}${isAuthor ? "" : " (مدير)"}`
        + (priceChanged
          ? ` — تصحيح كلفة الجهاز: ${(exam.deviceCost ?? 0).toLocaleString("en-US")}`
            + ` ⟶ ${(deviceCost ?? 0).toLocaleString("en-US")} د.ع`
            + (priceVerdict?.kind === "sync" ? " (زُوّمن السعر المعتمد)"
              : priceVerdict?.kind === "sync_after_sale"
                ? ` (تصحيح بعد البيع — زُوّمن السعر والحلقة والمال؛ السبب: ${correctionReason})`
                : " (بقي السعر التجاري)")
          : "");
      const auditFor = (version: number, tx?: any) => logAudit({
        entityType: "medical_exam",
        entityId: examId,
        action: "update",
        userId: session.userId,
        userName: editorName,
        branchId: exam.branchId,
        oldValues: exam,
        newValues: { ...revisionValues, version,
          ...(req.body?.redFlagsBulkNo === true ? { redFlagsBulkNo: bulkNoAuditOf(session, assessment ?? exam.assessment) } : {}) },
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
        notes: auditNote(version),
        tx,
      });

      //  ══ **النسخةُ والقرارُ والتنقيحُ ذرّةٌ واحدة** (§4.hd، مراجعة Codex على #779) ═══════════════════
      //  كان الفحصُ الثاني للنسخة قبل `applyDecision` بلا قفل، و`applyDecision` يلتزم بالقسم والوصفة وحده، ثمّ يأخذ `reviseExam`
      //  القفلَ ويجد النسخةَ تغيّرت (جوابٌ لـ Bionic AI بين الاثنين) فيردّ ٤٠٩ «لم يُحفظ شيء» — والقسمُ تحرّك. فصار الثلاثةُ معاملةً
      //  واحدة: قفلُ وكيل المريض أوّلاً لمعاينة العلاج الطبيعي (ترتيبُ الجواب والإلغاء: الوكيلُ ⟵ صفُّ المعاينة)، ثمّ صفُّ المعاينة
      //  `FOR UPDATE` والنسخةُ تحته — قبل أوّل كتابة — ثمّ القرارُ والتنقيحُ وتصحيحُ السعر والتدقيقُ فيها. والمردودُ يُرجع الكلّ.
      await examPatchRaceHook?.(examId);
      const { db } = await import("../db");
      const fs = priceVerdict?.kind === "sync" || priceVerdict?.kind === "sync_after_sale" ? await import("../followup/store") : null;
      let applied!: Awaited<ReturnType<typeof applyDecision>>;
      const updated = await db.transaction(async (tx) => {
        if (exam.caseType === "physiotherapy" || caseType === "physiotherapy") await lockPatientAgent(tx, exam.patientId);
        const cur = ((await tx.execute(sql`SELECT version FROM medical_exams WHERE id = ${examId} FOR UPDATE`)).rows ?? [])[0] as { version: number } | undefined;
        if (!cur) throw new Error("المعاينة غير موجودة");
        if (baseVersion !== undefined && Number(cur.version) !== baseVersion) throw new store.ExamVersionChangedError(Number(cur.version));
        //  **ثمّ قفلُ المريض (٩١٩) قبل أوّل كتابةٍ على صفّه** (المراجعة الثانية): `applyPrescription` يكتب `patients` ثمّ يأخذ ٩١٩ في
        //  `syncPatientCases` — عكسُ ترتيب البيت (٩١٩ ⟵ صفُّ المريض) الذي تأخذه الخدمةُ الجديدة والدفعُ والاسترجاعُ والإغلاق، فيتبادلان
        //  الانتظار؛ والضحيّةُ نقطةُ حفظٍ تُبلَع فيلتزم تنقيحٌ بلا وصفته. فالترتيبُ هنا: الوكيلُ ⟵ صفُّ المعاينة ⟵ ٩١٩ ⟵ صفُّ المريض.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${exam.patientId})`);
        // Same ordering rule as signing: the decision lands on the case first, so
        // a specialty change has a case to point the revised exam at.
        applied = await applyDecision(exam.patientId, caseType, prescription, null, { deferCrossRetire: true, tx });
        const revised = await store.reviseExam(examId, revisionValues, editor, { tx, expectedVersion: baseVersion });
        if (priceVerdict?.kind === "sync" && deviceCost !== null) {
          // ══ **التصحيحُ والتزامنُ معاملةٌ واحدة** ═══════════════════════
          //  كان التنقيحُ يُحفَظ أوّلاً ثم يُحاوَل التزامن. وسقوطُ الثانية كان
          //  يترك حالاً لا يجوز أن توجد: معاينةٌ تقول ٦,٥٠٠,٠٠٠ ومتابعةٌ تقول
          //  ٦,٠٠٠,٠٠٠ — والاستعلاماتُ تقبض على الثانية.
          //
          //  **والسجلُّ معهما**: تدقيقٌ يصف تصحيحاً لم يقع كذبٌ على السجلّ.
          //  فالأربعة — النسخة، والسعر، وحدثُ المتابعة، والتدقيق — تنجح معاً
          //  أو تسقط معاً، ويبقى الرقمُ القديم في الجهتين.
          //
          //  وأيُّ انحرافٍ يكتشفه القفلُ داخلها يُرمى، فيُرجِع التنقيحَ نفسه.
          await fs!.applyExamPriceCorrection({
            followupId: priceVerdict.followupId,
            newPrice: deviceCost, actor: editor, tx,
          });
        } else if (priceVerdict?.kind === "sync_after_sale" && deviceCost !== null) {
          // ══ **بعد البيع: المعاينةُ والمالُ كلُّه ذرّةٌ واحدة** ═════════════
          //  ستّةُ مواضعَ تتحرّك (المتابعة · الحلقة · كلفةُ الخيط · مجموعُ
          //  المريض · قيدُ الدفتر · الحدث) ومعها النسخةُ والتدقيق. وسقوطُ
          //  أيّها يُرجِع الجميعَ — فلا يبقى مريضٌ سعرُ معاينته يقول شيئاً
          //  وسعرُ حلقته يقول غيرَه، وهي الحالُ التي وُلد لها هذا الباب.
          const vd = priceVerdict;
          const done = await fs!.applyExamPriceCorrectionAfterSale({
            followupId: vd.followupId,
            medicalExamId: examId,
            examDeviceEpisodeId: exam.deviceEpisodeId ?? null,
            newPrice: deviceCost, reason: correctionReason, actor: editor, tx,
          });
          priceSyncNote = "تم تصحيح السعر بعد البيع: "
            + `${vd.previousPrice.toLocaleString("en-US")} ⟶ ${deviceCost.toLocaleString("en-US")} د.ع`
            + ` (الفرق ${done.delta > 0 ? "+" : ""}${done.delta.toLocaleString("en-US")})`
            + " — حُدّث سعر الجهاز وكلفة المريض وقُيّد الفرق في الدفتر.";
        }
        await auditFor(revised.version, tx);
        return revised;
      });

      //  ══ **وسحبُ القسم عبر العلاج الطبيعي بعد أن انتقلت المعاينة** ═══════
      //  (٢٠٢٦-٠٩-٢٦) — الآن لا يحمل القسمُ القديم معاينتَها، فحارسُ «معاينةٌ
      //  موقّعة» يقيس ما بقي عليه فعلاً. وفشلُه لا يُسقط تنقيحاً التزم.
      let switchNote = applied.switchNote ?? null;
      if (crossRetire.decision !== "keep") try {
        const crossed = await store.retireAcrossPhysiotherapy(
          exam.patientId, caseType, applied.caseTypesBefore, {
            confirmedPendingEpisodeIds: crossRetire.decision === "retire" ? crossRetire.episodeIds : null,
          });
        if (crossed.reason) switchNote = `بقي القسم السابق مفتوحاً: ${crossed.reason}`;
      } catch (err) {
        console.error("[medical] retiring case across physiotherapy after revision failed:", err);
      }

      const sheetNote = await applyExamSheet(sheetPrep.prepared, {
        examId, episodeId: exam.deviceEpisodeId ?? null, userId: session.userId, userName: editorName,
        ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
      });

      res.json({
        ...updated, switchNote, sheetNote,
        priceNote: priceSyncNote,
      });
      //  **وكيلُ Opus** (§4.ha): التنقيحُ يلغي وظيفةَ هذه المعاينة ويُقدِم خطّتَها المنتظرة، ثمّ يعيد الكتابةَ على النصّ الجديد.
      if (exam.caseType === "physiotherapy" || caseType === "physiotherapy") {
        void onExamRevised(examId, exam.patientId, { userId: session.userId ?? null, name: editorName, isAdmin: Boolean(session.isAdmin) });
      }
    } catch (err: any) {
      // A refused edit is a business answer, not a server fault: the doctor
      // must read WHY and what to do instead, not a bare 500.
      if (err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (err instanceof store.ExamVersionChangedError) {
        return res.status(409).json({ error: err.message, code: "exam_version_changed", ...(err.currentVersion !== undefined ? { currentVersion: err.currentVersion } : {}) });
      }
      //  **وانحرافُ الملفّ التجاري تحت القفل جوابُ عملٍ أيضاً**: المعاملةُ
      //  رجعت كلُّها — لا نسخةَ حُفظت ولا سعرَ تحرّك — والطبيبُ يحتاج أن
      //  يعرف ذلك ليحدّث ويعيد، لا خمسمئةً غامضة.
      if (err?.name === "FollowupError") {
        return res.status(err.status ?? 409).json({ error: err.message });
      }
      console.error("[medical] PATCH exam failed:", err);
      res.status(500).json({ error: err?.message || "تعذّر تعديل المعاينة" });
    }
  });

  // ── Append a correction to an existing exam ──────────────────────────────
  // ── إلغاءُ معاينةٍ موقّعة ──────────────────────────────────────────────
  //  زرُّ «حذف» في الشاشة يصل هنا. **ولا حذفَ**: صفُّ إلغاءٍ يُضاف، والسجلّ
  //  ونسخُه وملاحقُه وتوقيعُ الطبيب تبقى كما هي. والحُرّاسُ التجارية في
  //  `cancel_exam.ts` — تُردّ ٤٠٩ متى وقع بيعٌ أو تصنيع.
  app.post("/api/medical/exams/:examId/cancel", isAuthenticated, async (req: Req, res) => {
    try {
      const examId = Number(req.params.examId);
      if (!Number.isFinite(examId)) {
        return res.status(400).json({ error: "معرّف معاينة غير صالح" });
      }
      const session = getSession(req);
      const exam = await store.getExam(examId);
      if (!exam) return res.status(404).json({ error: "المعاينة غير موجودة" });
      if (!canReachBranch(req, exam.branchId)) {
        return res.status(403).json({ error: "لا يمكنك إلغاء معاينة فرع آخر" });
      }
      //  **والمنحُ السريريّ يُقرأ من القاعدة لا من الجلسة**: سحبُ الاختصاص
      //  يسري فوراً لا عند الدخول التالي — نفسُ قاعدة الكتابة حرفياً.
      //  والمديرُ المسؤول لا يُستعلَم عن اختصاصه: إذنُه إداريٌّ لا سريريّ.
      const isManager = session.isAdmin || hasRole(session, "branch_manager");
      const specialties = isManager ? [] : await store.doctorSpecialties(session.userId);
      if (!mayCancelExam(session, exam, specialties)) {
        //  ورسالةٌ تقول أيُّ بابٍ أُغلق: صاحبُ المعاينة الذي سُحب منه
        //  الاختصاص يحتاج أن يعرف أنه سُحب، لا أن يظنّ النظامَ لا يعرفه.
        const isAuthor = exam.doctorId !== null && exam.doctorId === session.userId;
        return res.status(403).json({
          error: isAuthor
            ? `لم تعد تملك اختصاص ${specialtyLabel(exam.caseType)} — إلغاء المعاينة لطبيب اختصاصها أو للمدير المسؤول`
            : "إلغاء المعاينة للطبيب صاحبها أو للمدير المسؤول فقط",
        });
      }

      const out = await cancelExam({
        examId,
        reason: String(req.body?.reason ?? ""),
        actor: { userId: session.userId, userName: session.userName },
        audit: { ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null },
      });
      res.json({ ok: true, ...out });
    } catch (err: any) {
      if (err instanceof ExamCancelError) {
        //  **والرمزُ يُمرّر حين يوجد** — الرسالةُ للإنسان والرمزُ
        //  للمسار. فرفضُ «وقعت العملية فعلاً» له بابٌ آخر تفتحُه الشاشةُ
        //  لمن يملكه، وبقيّةُ الرفوض تصل بـ`code: null` فتُعرَض كما كانت.
        //
        //  **ولا إذنَ في الرمز**: مَن يفتح ذلك الباب تقرّره نقطتا
        //  `/api/admin/operation-reversal/*` بحارسهما وحده — لم يُمَسّ بحرف.
        return res.status(err.status).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
        });
      }
      //  ══ **تعارضُ الأقفال يُقال تعارضاً** ══════════════════════════
      //   بيعٌ يجري على الملفّ نفسِه في اللحظة نفسِها يُنتج جموداً حقيقياً،
      //   وتُسقط القاعدةُ هذه المعاملةَ **كاملةً** — فلا شاهدةَ إلغاءٍ ولا
      //   نصفَ كتابة. وكان الردُّ ٥٠٠ «تعذّر إلغاء المعاينة»، فيقرؤها
      //   الطبيبُ عطباً في النظام بدل «أعد المحاولة».
      //
      //   **ولا إعادةَ تلقائية هنا**: القرارُ للطبيب، والرسالةُ تقول له إن
      //   شيئاً لم يقع.
      if (isLockConflictError(err)) {
        return res.status(409).json({
          error: LOCK_CONFLICT_ERROR, code: LOCK_CONFLICT_CODE,
        });
      }
      console.error("[medical] cancel exam failed:", err);
      res.status(500).json({ error: "تعذّر إلغاء المعاينة" });
    }
  });

  app.post("/api/medical/exams/:examId/addenda", isAuthenticated, async (req: Req, res) => {
    try {
      const examId = Number(req.params.examId);
      if (!Number.isFinite(examId)) {
        return res.status(400).json({ error: "معرّف معاينة غير صالح" });
      }

      const session = getSession(req);
      const specialties = await store.doctorSpecialties(session.userId);
      if (specialties.length === 0) {
        return res.status(403).json({ error: "الملحق يكتبه الطبيب فقط" });
      }

      const exam = await store.getExam(examId);
      if (!exam) return res.status(404).json({ error: "المعاينة غير موجودة" });
      if (!specialties.includes(exam.caseType as MedicalSpecialty)) {
        return res
          .status(403)
          .json({ error: `لا تملك صلاحية الكتابة في اختصاص ${specialtyLabel(exam.caseType)}` });
      }
      if (!canReachBranch(req, exam.branchId)) {
        return res.status(403).json({ error: "لا يمكنك الكتابة على معاينة فرع آخر" });
      }
      //  **ولا كتابةَ على ملغاة** (ترحيل ٠٦١): ملحقٌ على سجلٍّ سُحبت سلطتُه
      //  يوهم قارئَه بأنه حيّ. والتصحيحُ يُكتب في معاينةٍ جديدة.
      if (await isExamCancelled(examId)) {
        return res.status(409).json({ error: "هذه المعاينة ملغاة — اكتب معاينة جديدة بدل الملحق" });
      }

      const bodyText = clean(req.body?.body);
      if (!bodyText) return res.status(400).json({ error: "نص الملحق مطلوب" });

      const doctorName = session.userName?.trim() || "طبيب";
      const addendum = await store.addAddendum({
        examId,
        doctorId: session.userId,
        doctorName,
        body: bodyText,
      });

      await logAudit({
        entityType: "medical_exam_addendum",
        entityId: addendum.id,
        action: "create",
        userId: session.userId,
        userName: doctorName,
        branchId: exam.branchId,
        newValues: addendum,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
        notes: `ملحق على المعاينة #${examId} — بتوقيع ${doctorName}`,
      });

      res.json(addendum);
    } catch (err: any) {
      console.error("[medical] POST addendum failed:", err);
      res.status(500).json({ error: err?.message || "تعذّر حفظ الملحق" });
    }
  });

  // ── The doctor's own worklist ────────────────────────────────────────────
  // Who is waiting on ME, in MY specialties, oldest first. Empty for anyone who
  // is not a doctor — the queue only exists for someone who can act on it.
  app.get("/api/medical/worklist", isAuthenticated, async (req: Req, res) => {
    try {
      const { userId } = getSession(req);
      const specialties = await store.doctorSpecialties(userId);
      if (specialties.length === 0) return res.json({ rows: [], specialties: [] });
      const rows = await store.getWorklist(specialties, branchScope(req));
      //  الأسماء البديلة دفعةً واحدة لصفوف هذه القائمة — والقائمة نفسها مرّت
      //  بـ`branchScope` أعلاه، فلا يتّسع نطاقٌ بإرفاق رمزٍ لمريضٍ فيها.
      const aliasByPatient = await aliasCodesByPatient(rows.map((r) => r.patientId));
      //  ══ **هويّةُ الطلب — أقلُّ ما يلزم الزرّ** ═══════════════════════
      //  الصفُّ هنا (مريض، اختصاص) لا طلب، فلا رقمَ يُرجِعه زرُّ «إرجاع
      //  للاستعلامات». ويُرفَق `returnableRequestId` لمن يملك القدرة —
      //  ومَن أنشأ الطلبَ بنفسه لا يُعرَض له الزرّ (والخادم يردّه أيضاً).
      const mayReturn = await liveCanSuperviseWorklist(userId);
      //  **وصفُّ العلاج الطبيعيّ يُرجعه مَن يكتب معاينتَه** (§4.gu — قرارُ المالك ٢٠٢٦-١١-٢٢): القائمةُ نفسُها من `doctorSpecialties`،
      //  فمَن فيها العلاجُ الطبيعيّ يكتب معاينتَه — والإرجاعُ أقلُّ أثراً من التوقيع. **وللعلاج الطبيعيّ وحده.**
      const mayReturnPhysio = mayReturn || specialties.includes("physiotherapy");
      const pend = mayReturn || mayReturnPhysio
        ? await reviewStore.pendingFullRequestsFor({
          patientIds: rows.map((r) => r.patientId), branchIds: branchScope(req),
        })
        : [];
      //  ══ **المطابقةُ بالحلقة حين يملكها الصفّ** (تدقيق ٢٠٢٦-٠٩-١٢) ═══
      //  صفٌّ لكلّ حلقةٍ منتظرة الآن، والطلبُ المرساةُ إليها هو طلبُها هي
      //  — لا أقدمُ طلبٍ على الخيط. والصفُّ بلا حلقة يطابق الطلبَ العاري
      //  (بلا `device_episode_id`) وحده؛ ولا يُقرَض طلبُ جهازٍ لصفٍّ غيره.
      //  **والأقدمُ أوّلاً** (كما كان `DISTINCT ON`): الصفوفُ تصل مرتّبةً
      //  تصاعدياً، والأوّلُ لكلّ مفتاحٍ هو الذي يبقى — لا الأحدث.
      const reqByEpisode = new Map<number, typeof pend[number]>();
      const specialtyByKey = new Map<string, typeof pend[number]>();
      for (const p of pend) {
        const k = `${p.patientId}:${p.serviceType}`;
        if (p.deviceEpisodeId !== null && !p.specialtyLevel) {
          //  مرساتُه حلقةٌ منتظرة (أو ملغاة — ولا صفَّ لها فلا تُطابَق أبداً).
          if (!reqByEpisode.has(p.deviceEpisodeId)) reqByEpisode.set(p.deviceEpisodeId, p);
        }
        //  الطلبُ على مستوى الاختصاص (عارٍ، أو مرساتُه جهازٌ حيّ لا ينتظر —
        //  `specialtyLevel` من `specialtyLevelRequestSql` نفسِها التي تحكم
        //  القائمةَ والإغلاق، لا قاعدةٌ ثانية) يُرفَق بصفٍّ بلا حلقة، **أو
        //  بصفّ حلقةٍ لا طلبَ لها هي**: إرسالُ الاستعلامات المصحَّح بعد الإرجاع
        //  عارٍ (مراجعة المرحلة الأولى: REF-3)، وزيارةُ متابعةٍ على مسلَّم
        //  أُحيلت إلى معاينةٍ كاملة مرساتُها الجهازُ المسلَّم (LEG-01).
        //  **والأقدمُ أوّلاً** — الصفوفُ تصل مرتّبةً تصاعدياً.
        if (p.specialtyLevel && !specialtyByKey.has(k)) specialtyByKey.set(k, p);
      }
      res.json({
        rows: rows.map((r) => {
          const hit = (r.episodeId !== null ? reqByEpisode.get(r.episodeId) : undefined)
            ?? specialtyByKey.get(`${r.patientId}:${r.caseType}`);
          const withAlias = aliasByPatient.has(r.patientId)
            ? { ...r, aliasCodes: aliasByPatient.get(r.patientId) } : { ...r };
          //  **سببُ الزيارة** — يُعرَض دائماً حين يوجد طلبٌ حاكم، بصرف النظر
          //  عن مالك الإرجاع (`returnableRequestId` وحده مقصورٌ على مَن لم
          //  يُنشئ الطلبَ بنفسه). فالطبيبُ يعرف «عاد للشراء» ولو كان هو
          //  نفسُه مَن أحال المريض سابقاً.
          const withKind = hit ? { ...withAlias, reviewKind: hit.reviewKind } : withAlias;
          //  **والعلاجُ الطبيعيّ يُرجَع كالأطراف والمساند** (§4.gu — قرارُ المالك ٢٠٢٦-١١-٢٢، وكان «لا إرجاع» منذ ترحيل ١٥٤):
          //  «حين أعيد معاينة للاستعلامات يجب أن يتمكّن من إمّا إلغائها أو تحويل المريض» — فطلبُه المُرجَع في «المُرجَعون من الطبيب».
          const mayReturnRow = isReviewServiceType(r.caseType) ? mayReturn
            : r.caseType === "physiotherapy" ? mayReturnPhysio : false;
          if (hit && hit.createdBy !== userId && mayReturnRow) return { ...withKind, returnableRequestId: hit.requestId };
          //  **وصفُّ العلاج الطبيعيّ بلا طلبٍ قطّ** (القاعدةُ ③ — مريضٌ جديد لم يُعايَن) يُرجَع ببابه: يُكتب الطلبُ مُرجَعاً عند الإرجاع.
          //  **و«إلغاء المعاينة» له بضغطةٍ واحدة** (قرارُ المالك ٢٠٢٦-١٢-١٠): لكلّ مَن يرى الصفّ — الطابورُ نفسُه صلاحيتُه
          //  (`doctorSpecialties`)، كزرّ الإلغاء لطلبٍ صريح.
          if (!hit && r.episodeId === null && r.caseType === "physiotherapy") {
            return mayReturnPhysio
              ? { ...withKind, returnableImplicit: true, cancellableImplicit: true }
              : { ...withKind, cancellableImplicit: true };
          }
          return withKind;
        }),
        specialties,
        canReturnRequests: mayReturn,
      });
    } catch (err: any) {
      console.error("[medical] GET worklist failed:", err);
      res.status(500).json({ error: "تعذّر تحميل قائمة المعاينات" });
    }
  });

  // ── إلغاءُ طلبِ معاينةٍ لم تبدأ — زرُّ «إلغاء المعاينة» ────────────────
  //
  //  **الصلاحيةُ هي الطابورُ نفسُه.** `doctorSpecialties` تُقرأ من القاعدة في
  //  كلّ طلب (لا من الجلسة، فسحبُ الاختصاص يسري فوراً — قاعدةُ هذا الملفّ
  //  كلِّه)، وتشترط حساباً فعّالاً دورُه `doctor` أو يحمل `canWriteMedicalExam`.
  //  فمَن يستطيع أن **يوقّع** على هذا الصفّ يستطيع أن يقول «لا معاينةَ له» —
  //  والثاني أقلُّ أثراً من الأوّل: لا سجلَّ سريرياً يُكتب، ولا ديناراً.
  //  **والاختصاصُ شرطٌ لا زينة**: طبيبُ العلاج الطبيعي لا يُلغي طلبَ أطراف.
  app.post("/api/medical/worklist/cancel-request", isAuthenticated, async (req: Req, res) => {
    try {
      const session = getSession(req);
      const patientId = Number(req.body?.patientId);
      if (!Number.isInteger(patientId) || patientId <= 0) {
        return res.status(400).json({ error: "معرّف المريض غير صالح" });
      }
      const caseType = String(req.body?.caseType ?? "");
      if (!isMedicalSpecialty(caseType)) {
        return res.status(400).json({ error: "اختصاص غير معروف" });
      }
      //  **وشكلُ معرّفِ الجهاز يُشترَط إن حضر** (المرحلة الأولى): مشوَّهٌ يُردّ
      //  ٤٠٠ ولا يسقط صامتاً إلى «بلا جهاز» فيصير الإلغاءُ تخميناً.
      const rawEpisode = req.body?.deviceEpisodeId;
      let deviceEpisodeId: number | null = null;
      if (rawEpisode !== undefined && rawEpisode !== null && rawEpisode !== "") {
        const n = typeof rawEpisode === "number" || typeof rawEpisode === "string"
          ? Number(rawEpisode) : NaN;
        if (!Number.isInteger(n) || n <= 0) {
          return res.status(400).json({ error: "معرّف الجهاز غير صالح", code: "device_episode_invalid" });
        }
        deviceEpisodeId = n;
      }
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      if (!reason) return res.status(400).json({ error: "سبب الإلغاء إلزامي" });

      const specialties = await store.doctorSpecialties(session.userId);
      if (!specialties.includes(caseType)) {
        return res.status(403).json({ error: "هذا الاختصاص ليس من اختصاصاتك" });
      }

      //  **وصفُّ العلاج الطبيعيّ بلا طلبٍ قطّ** (القاعدةُ ③ — قرارُ المالك ٢٠٢٦-١٢-١٠ «اظهر زرّ الإلغاء أفضل»): لا طلبَ يُسحَب، فيُكتب
      //  طلبُه المُرجَع ويُسحَب ويُغلَق القسمُ الفارغ **في معاملةٍ واحدة** (`cancelImplicitPhysioExam`) — بدل الإرجاع ثمّ «إلغاء الطلب».
      //  والطلبُ الصريح يبقى على بابه أدناه بحرفه. وقسمٌ عليه مالٌ أو جلسةٌ يبقى مفتوحاً بسببه في الردّ — تنبيهٌ لا منع.
      if (caseType === "physiotherapy" && deviceEpisodeId === null) {
        const { cancelImplicitPhysioExam } = await import("../medical_review/returned_actions");
        //  الطلبُ الصريح يُفحص تحت القفل داخلها (`explicit_request_exists`) ⟵ فيُكمل إلى بابه أدناه.
        const out = await cancelImplicitPhysioExam({
          patientId, reason, actor: { userId: session.userId, userName: session.userName ?? null },
          branchIds: branchScope(req), ipAddress: req.ip ?? null, userAgent: req.get("user-agent") ?? null,
        }).catch((e: any) => {
          if (e instanceof CancelExamRequestError && (e as any).code === "explicit_request_exists") return null;
          throw e;
        });
        if (out) {
          let stillListed = false;
          try {
            const after = await store.getWorklist(specialties, branchScope(req));
            stillListed = after.some((r) => r.patientId === patientId && r.caseType === caseType);
          } catch (probeErr) {
            console.error("[medical] worklist re-check after implicit cancel failed:", probeErr);
          }
          return res.json({
            ...out, implicit: true, stillListed,
            caseClosed: out.caseClosure.closed,
            caseKeptBecause: out.caseClosure.closed ? null : out.caseClosure.keptBecause,
          });
        }
      }

      const done = await cancelExamRequest({
        patientId,
        caseType,
        deviceEpisodeId,
        reason,
        actor: { userId: session.userId, userName: session.userName ?? null },
        branchIds: branchScope(req),
      });

      //  ══ **ونوعُ الكيان يتبع معرّفَه — لا نوعٌ ومعرّفُ غيرِه** ═══════════
      //  سطرٌ يقول `medical_review_request` ويحمل **رقمَ حلقة** يُنسَب إلى
      //  طلبِ مراجعةٍ لا علاقةَ له به (قراءةُ `audit_log` ترشّح بالثنائيّة
      //  نوع/رقم)، ويغيب عن تاريخ الحلقة التي أُلغيت فعلاً.
      //  فالحلقةُ تُقيَّد `patient_device_episode` بمعرّفها — **نفسُ عقد نقطة
      //  إلغاء الجهاز بحرفه** (`device_episodes/routes.ts`)، وأرقامُ الطلبات
      //  المسحوبة تُسمّى في الملاحظة كما تفعل هي. وصفٌّ بلا حلقة يُقيَّد
      //  بطلبه. والفرعُ الثالث لا يقع: `cancelExamRequest` تردّ
      //  `nothing_to_cancel` قبل أن تكتب حرفاً — وهو مكتوبٌ ليبقى النوعُ
      //  متّسقاً مع معرّفه إن تغيّرت تلك الدالّة يوماً.
      const audited = done.cancelledEpisodeId !== null
        ? { entityType: "patient_device_episode", entityId: done.cancelledEpisodeId }
        : done.cancelledRequestIds.length > 0
          ? { entityType: "medical_review_request", entityId: done.cancelledRequestIds[0] }
          : { entityType: "patient", entityId: patientId };

      await logAudit({
        entityType: audited.entityType,
        entityId: audited.entityId,
        action: "update",
        userId: session.userId,
        userName: session.userName ?? null,
        branchId: done.branchId,
        newValues: done,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
        notes: `إلغاء طلب معاينة ${specialtyLabel(caseType)} للمريض #${patientId} — ${reason}`
          + (done.cancelledEpisodeId !== null ? ` — أُلغي طلبُ الجهاز #${done.cancelledEpisodeId}` : "")
          + (done.cancelledRequestIds.length
            ? ` — وسُحبت طلباتُ المراجعة ${done.cancelledRequestIds.map((i) => `#${i}`).join("، ")}`
            : ""),
      });

      //  ══ **ويُقال للطبيب ما جرى فعلاً، لا ما وُعد به** ═══════════════════
      //  الصفُّ قد يقف على أكثر من قاعدة: خيطُ خدمةٍ سابقٌ لحقبة المسار يبقى
      //  «ينتظر معاينة» بحكم القاعدة القديمة ولو سُحب طلبُه كلُّه — وبابُه
      //  الإدارة لا هذا الزرّ. فبدل أن تَعِد الرسالةُ بخروجٍ لم يقع، تُسأل
      //  **الدالّةُ الحقيقية نفسُها** (`getWorklist`) — لا نسخةٌ ثانية من
      //  قاعدة العضوية — ويُقال الجواب كما هو.
      let stillListed = false;
      try {
        const after = await store.getWorklist(specialties, branchScope(req));
        stillListed = after.some((r) => r.patientId === patientId && r.caseType === caseType);
      } catch (probeErr) {
        //  **وفشلُ الاستطلاع ليس فشلَ الإلغاء**: الكتابةُ التزمت سلفاً،
        //  والقائمةُ تُعاد جلبُها في الواجهة على كل حال.
        console.error("[medical] worklist re-check after cancel failed:", probeErr);
      }

      res.json({ ...done, stillListed });
    } catch (err: any) {
      if (err instanceof CancelExamRequestError || err instanceof DeviceEpisodeError) {
        return res.status(err.status).json({
          error: err.message,
          code: (err as any).code ?? undefined,
        });
      }
      console.error("[medical] cancel exam request failed:", err);
      res.status(500).json({ error: "تعذّر إلغاء طلب المعاينة" });
    }
  });

  // ── شارةُ «معايناتي» — العددُ وحده (تحكّمُ شاراتِ الشريط الجانبي،
  // 2026-08-31) ═══════════════════════════════════════════════════════════
  // نفسُ حارس `/api/medical/worklist` بحرفه — `doctorSpecialties` ثمّ
  // `branchScope` — لا نسخةَ ثانية من قاعدة «مَن طبيب». **وهذا طابورُ عملٍ
  // لا إشعاراً معلوماتياً**: لا يُطفَأ بفتح الصفحة، يبقى حتى يُحسَم كلُّ صفّ
  // فيه (يوقّع الطبيبُ معاينته)، تماماً كـ«بانتظار الحسم». ومَن ليس طبيباً
  // يقرأ صفراً بلا ٤٠٣ — نفسُ نمط كلّ شارات الشريط الجانبيّ.
  app.get("/api/medical/worklist/count", isAuthenticated, async (req: Req, res) => {
    try {
      res.json({ count: (await worklistBadge(req)) ?? 0 });
    } catch (err: any) {
      console.error("[medical] GET worklist/count failed:", err);
      res.json({ count: 0 });
    }
  });

  // ── مرضى الطبيب الذين اشتروا مؤخّراً — **قراءةٌ محضة** ───────────────────
  //
  // لا بنيةَ تنبيهاتٍ داخلية في هذا النظام (تلغرام للمالك، وصندوقُ رسائلِ
  // المرضى — وكلاهما لغير هذا الغرض)، وبناءُ واحدةٍ لأجل سطرٍ يُقرأ مرّةً في
  // اليوم كلفةٌ لا تُسترَدّ. فالمعلومة تُوضَع **حيث يقف الطبيب أصلاً**:
  // قائمةُ عمله. لا صندوقَ يُقرأ ولا رايةَ تُطفأ ولا فعلَ مطلوب.
  //
  // **والفلترةُ في الخادم**: `doctor_id` من المعاينة الموقَّعة، ثم نطاقُ
  // الفرع فوقه. فلا يرى طبيبٌ بيعَ زميلِه ولا مرضى فرعٍ لا يصله.
  app.get("/api/medical/recent-purchases", isAuthenticated, async (req: Req, res) => {
    try {
      const { userId } = getSession(req);
      //  والصلاحيةُ تُقرأ من القاعدة لا من الجلسة — كبقيّة نقاط المعاينة.
      const specialties = await store.doctorSpecialties(userId);
      if (specialties.length === 0 || userId === null) return res.json({ rows: [] });
      const followupStore = await import("../followup/store");
      const rows = await followupStore.recentPurchasesForDoctor({
        doctorUserId: userId, scope: branchScope(req),
      });
      res.json({ rows });
    } catch (err: any) {
      console.error("[medical] GET recent-purchases failed:", err);
      res.status(500).json({ error: "تعذّر تحميل قائمة المشتريات الأخيرة" });
    }
  });

  // ── Pending-exam signal for the patients list ────────────────────────────
  // Returns one entry per patient who still has an unexamined active case, so
  // each doctor can see who is waiting on THEIR specialty.
  app.get("/api/medical/pending", isAuthenticated, async (req: Req, res) => {
    try {
      const scope = branchScope(req);
      const [rows, decidedRows, optionalRows, unroutedRows] = await Promise.all([
        //  **شاراتُ السجلّ تتبع الملفّ**: مريضٌ مُتاحٌ للفرع يُرى بشاراته كفرع تسجيله (قرارُ المالك، §4.t).
        store.getPendingExams(scope, false, true),
        store.getDecidedExams(scope, true),
        store.getPendingExams(scope, true, true),
        store.getUnroutedDeviceCases(scope, true),
      ]);
      //  **قسمُ جهازٍ بلا سبب حضور** — شارةٌ حمراء في السجلّ وشريطٌ في صفحة المريض حتى يُختار السبب.
      const unroutedByPatient: Record<number, string[]> = {};
      for (const r of unroutedRows) (unroutedByPatient[r.patientId] ||= []).push(r.caseType);
      const byPatient: Record<number, string[]> = {};
      for (const r of rows) {
        (byPatient[r.patientId] ||= []).push(r.caseType);
      }
      // Legacy patients with an un-examined case: no badge, no obligation —
      // but the doctor still gets the «كتابة معاينة» button for them.
      const optionalByPatient: Record<number, string[]> = {};
      for (const r of optionalRows) {
        (optionalByPatient[r.patientId] ||= []).push(r.caseType);
      }
      const decidedByPatient: Record<number, string[]> = {};
      for (const r of decidedRows) {
        (decidedByPatient[r.patientId] ||= []).push(r.caseType);
      }
      res.json({
        pending: byPatient,
        decided: decidedByPatient,
        optional: optionalByPatient,
        unrouted: unroutedByPatient,
        total: rows.length,
        // The exam system's go-live moment: patients registered before it are
        // legacy-exempt, and the registry compares createdAt against this to
        // unlock تخصيص without a signed exam.
        activatedAt: (await store.examSystemActivatedAt())?.toISOString() ?? null,
      });
    } catch (err: any) {
      console.error("[medical] GET pending failed:", err);
      res.status(500).json({ error: "تعذّر تحميل قائمة الانتظار" });
    }
  });
}
