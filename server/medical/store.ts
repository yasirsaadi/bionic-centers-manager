// Data layer for doctor medical examinations (معاينة الطبيب).
//
// Invariants enforced here — the routes layer assumes all of them:
//   1. Nothing is ever destroyed. An exam may be REVISED (030), but only
//      through `reviseExam`, which snapshots the outgoing version into
//      `medical_exam_revisions` inside the same transaction. There is no
//      delete anywhere. The 028 trigger still rejects any UPDATE that has not
//      opened the supervised `app.allow_exam_edit` door, so a stray write from
//      a console or a future bug is still refused.
//   2. The doctor's name is snapshotted onto the row at signing time, so a
//      record stays readable after the account is renamed or removed.
//   3. `caseType` is always one of the three specialties, validated by the
//      caller against the doctor's own grant before we get here.

import { db } from "../db";
import {
  medicalExams as EX,
  medicalExamAddenda as AD,
  medicalExamRevisions as REV,
  patientCases,
  patients,
  systemUsers,
  type MedicalExam,
  type MedicalExamAddendum,
  type MedicalExamRevision,
} from "@shared/schema";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { MEDICAL_SPECIALTIES, isMedicalSpecialty, type MedicalSpecialty } from "@shared/medical";
import { normalizeExtraComponents } from "@shared/prosthetic_parts";
import { PROSTHETIC_SPECS, SUPPORT_SPECS, buildAmputationSite, serializeInjuries } from "@shared/case_fields";
import { LIMB_SPEC_KEYS, limbSpecFlat, prostheticTypeText } from "@shared/limb_specs";
import { storage } from "../storage";
import { activePatientDrizzle } from "../patients/active_patient";
import { scopeReachesPatient, branchOrPatientAccessSql } from "../patients/branch_access";
import { ensureActiveCaseTx, reopenClosedCaseAuditedTx } from "../patient_cases/reopen";
import {
  claimAwaitingEpisodeForExam, markEpisodeExamined, DeviceEpisodeError,
  ExamEpisodeAmbiguousError, ExamEpisodeStaleError, ExamEpisodeBranchError,
  awaitingExamEpisodesForCase, episodeBranchOf, episodeCaseOf,
  retypableEpisodeForExam, retypeAwaitingEpisodeForExamTx, caseHasAnyEpisode,
} from "../device_episodes/store";
import { ensureFollowupForSignedExam } from "../followup/store";
import { activeExamDrizzle, activeExamSql } from "./active_exam";
import {
  closeRequestsAwaitingExam, specialtyLevelRequestSql,
  retagReviewRequestsForRetypedEpisode, type ClosedReviewRequest,
} from "../medical_review/store";
import { hasRole, writesPhysioExamByRole } from "@shared/user_roles";

export type ExamWithAddenda = MedicalExam & { addenda: MedicalExamAddendum[] };

/** Primary role whose whole job is clinical examination. */
export const DOCTOR_ROLE = "doctor";

/** One patient's full clinical thread, newest exam first, each with its addenda. */
export async function getExamsByPatient(patientId: number): Promise<ExamWithAddenda[]> {
  const exams = await db
    .select()
    .from(EX)
    .where(eq(EX.patientId, patientId))
    .orderBy(desc(EX.signedAt), desc(EX.id));

  if (exams.length === 0) return [];

  // Addenda are read in one round-trip and grouped in memory — a patient never
  // has enough exams for this to be worth a join.
  const addenda = await db
    .select()
    .from(AD)
    .where(inArray(AD.examId, exams.map((e) => e.id)))
    .orderBy(AD.signedAt, AD.id);

  const byExam = new Map<number, MedicalExamAddendum[]>();
  for (const a of addenda) {
    const list = byExam.get(a.examId);
    if (list) list.push(a);
    else byExam.set(a.examId, [a]);
  }

  return exams.map((e) => ({ ...e, addenda: byExam.get(e.id) ?? [] }));
}

export async function getExam(id: number): Promise<MedicalExam | undefined> {
  const [row] = await db.select().from(EX).where(eq(EX.id, id));
  return row;
}

/** يُرمى حين يُعاد استعمال مفتاح تطابقٍ لطلبٍ **مختلف فعلاً** عن الأصل. */
export class ExamIdempotencyConflictError extends Error {
  constructor() {
    super("مفتاح الحفظ هذا استُعمل من قبل لمعاينةٍ بمحتوًى مختلف — أعد فتح نافذة المعاينة والمحاولة من جديد");
    this.name = "ExamIdempotencyConflictError";
  }
}

/**
 * بصمةٌ ضيّقة وحتمية للمحتوى السريري لطلب الإنشاء — **للمقارنة فقط، لا
 * تُخزَّن ولا تُرسَل ولا تُستعمَل لأيّ غرضٍ آخر**.
 *
 * تُميّز إعادةَ إرسال **نفس** الطلب (فيُعاد الصفُّ الموجود بلا كتابة) عن
 * إعادةِ استعمال المفتاح لطلبٍ مختلف فعلاً (فيُردّ تعارضٌ بدل الصمت). ترتيبُ
 * مفاتيح `prescription` يُثبَّت أبجدياً — تركيبُ الكائن نفسِه بترتيبٍ مختلف
 * لا يجوز أن يُقرأ اختلافاً.
 */
function examContentFingerprint(v: {
  caseType: string;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  prescription: Record<string, any> | null | undefined;
  /** التقييمُ الأوّليّ للعلاج الطبيعي (ترحيل ١٢١) — جزءٌ من المحتوى: المفتاحُ نفسُه بتقييمٍ آخر تعارضٌ لا إعادة. */
  assessment?: Record<string, any> | null;
}): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(value as Record<string, unknown>).sort()) {
        out[k] = stable((value as Record<string, unknown>)[k]);
      }
      return out;
    }
    return value;
  };
  return JSON.stringify(stable({
    caseType: v.caseType,
    chiefComplaint: v.chiefComplaint,
    clinicalFindings: v.clinicalFindings,
    diagnosis: v.diagnosis,
    plan: v.plan,
    notes: v.notes,
    prescription: v.prescription ?? {},
    assessment: v.assessment ?? null,
  }));
}

/** الصفّ الحامل هذا المفتاح إن وُجد — بلا فلترة إلغاء: التطابقُ عن صفٍّ بعينه لا عن حالته السريرية. */
async function examByIdempotencyKey(key: string): Promise<MedicalExam | undefined> {
  const [row] = await db.select().from(EX).where(eq(EX.idempotencyKey, key)).limit(1);
  return row;
}

type ExamContent = {
  caseType: string;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  prescription: Record<string, any> | null | undefined;
  assessment?: Record<string, any> | null;
};

/**
 * **هويّةُ الصفّ — مِلكُ الخادم وحده، لا حرفاً من جسم الطلب** (تصحيحٌ لاحق،
 * ٢٠٢٦-٠٩). `patientId` من الرابط · `doctorId` من الجلسة · `branchId`
 * و`caseId` مُشتقّان في النقطة (`findCaseFor`) لا يُقبلان من العميل أبداً.
 */
type ExamIdentity = {
  patientId: number;
  doctorId: number | null;
  branchId: number | null;
  caseId: number | null;
  caseType: string;
  /** الجهازُ الذي طُلب توقيعُه — يُقارَن حين يحضر فقط. */
  deviceEpisodeId?: number | null;
};

/**
 * **تطابقُ الهويّة، لا المحتوى وحده** — العلّة التي تحرسها هذه الدالّة:
 * بصمةُ المحتوى وحدها كانت تعني أن مفتاحاً مُعاداً بمحتوًى مطابقٍ **صدفةً**
 * (تشخيصٌ نمطيّ متكرّر — «بتر تحت الركبة» يتكرّر بين عشرات المرضى) يُقرأ
 * «نفس الطلب»، فمريضان مختلفان بنفس المفتاح (خللُ عميلٍ لا حالةً طبيعية)
 * كانا سيتبادلان معاينةَ أحدهما بالكامل. فالتطابقُ الآن **الاثنان معاً**.
 */
function examIdentityMatches(existing: MedicalExam, expected: ExamIdentity): boolean {
  return existing.patientId === expected.patientId
    && existing.doctorId === expected.doctorId
    && existing.branchId === expected.branchId
    && existing.caseId === expected.caseId
    && existing.caseType === expected.caseType
    //  **والجهازُ من الهويّة** (مراجعة المرحلة الأولى: INV-02/REF-5): نفسُ
    //  المفتاح بجهازٍ آخر ليس إعادةَ إرسال — تعارضٌ. وغيابُ المعرّف في الطلب
    //  (عميلٌ قديم) لا يُقارَن، فيبقى الإعادةُ بلا معرّف كما كانت.
    && (expected.deviceEpisodeId == null
      || existing.deviceEpisodeId === expected.deviceEpisodeId);
}

/**
 * فحصٌ سريع **قبل** أيّ منطقٍ سريريّ — يُنادى من النقطة قبل `applyDecision`
 * عمداً، لا من `createExam` وحدها: إعادةُ إرسالٍ عاديّة بعد نجاح المحاولة
 * الأولى (الحالةُ الشائعة، لا السباقُ النادر) يجب أن تتوقّف هنا، قبل أن
 * تُطبَّق الوصفةُ على ملفّ المريض مرّةً ثانية بلا داعٍ.
 *
 * `null` = لا صفَّ بهذا المفتاح بعد، فليمضِ الطلبُ في مساره الطبيعيّ. صفٌّ
 * موجود **بنفس الهويّة ونفس المحتوى معاً** ⟶ يُعاد كما هو. صفٌّ موجود
 * بهويّةٍ مختلفة (مريضٌ آخر، طبيبٌ آخر، فرعٌ آخر، حالةٌ أخرى) **أو** بمحتوًى
 * مختلف ⟶ تعارض — ولو تطابق أحدُ الشرطين وحده.
 *
 * وهذا الفحصُ **لا يقفل شيئاً**: لا يمنع سباقاً حقيقياً بين محاولتين لم
 * ترَ أيٌّ منهما صفَّ الأخرى بعد — ذاك حصراً ما يحرسه فهرسُ القاعدة داخل
 * `createExam`. هذه الدالّةُ توفّر عملاً مكرَّراً في الحالة الشائعة فحسب.
 *
 * **ونفسُها بالضبط تُنادى من مساري الفحص السريع وخاسر السباق معاً** — لا
 * نسخةَ ثانية من قاعدة المطابقة يمكن أن تنحرف عن الأخرى.
 */
export async function findReplayableExam(
  idempotencyKey: string,
  expected: ExamIdentity & ExamContent,
): Promise<MedicalExam | null> {
  const existing = await examByIdempotencyKey(idempotencyKey);
  if (!existing) return null;
  const sameIdentity = examIdentityMatches(existing, expected);
  const sameContent = examContentFingerprint(existing) === examContentFingerprint(expected);
  if (sameIdentity && sameContent) return existing;
  throw new ExamIdempotencyConflictError();
}

/**
 * **الهويّةُ الحالية لنفس عملية الجهاز — بعد خسارة سباق التفرّد وحدها.**
 *
 * ══ العلّة ════════════════════════════════════════════════════════════
 * تصحيحُ نوع طلبٍ إلى اختصاصٍ **لا خيطَ له على الملفّ بعد** يفتح الخيطَ
 * الهدفَ **داخل معاملة التوقيع** (٤.y، تكملةٌ ثانية). فمحاولتان متزامنتان
 * بنفس المفتاح تبدآن كلتاهما و`caseId = null` — لا لأن الطلبَ بلا خيط، بل
 * لأن خيطَه **لم يكن قد وُلد بعد** حين قرأتاه. فالفائزةُ تفتحه وتكتب
 * المعاينةَ عليه، والخاسرةُ تعود إلى قاعدة إعادة الإرسال بهويّةٍ **بائتة**
 * فتُقرأ «هويّةٌ مختلفة» ويُردّ تعارضاً على إعادةِ إرسالٍ مشروعةٍ تماماً.
 *
 * ══ والعلاجُ إعادةُ قراءةٍ ضيّقة، لا تخفيفُ قاعدة ═══════════════════════
 * **لا يُجعَل الخيطُ الفارغ تطابقاً مفتوحاً**، ولا تُمَسّ `examIdentityMatches`
 * بحرف، ولا يتغيّر المسارُ السريع قبل السباق. هذه الدالّةُ تُنادى **في
 * مسارَي الخسارة وحدهما**، وتُطبَّق على الشكل الموصوف بالضبط لا غيره:
 *   · `caseId === null` — الهويّةُ التي قد تكون بائتةً بهذا المعنى وحدها؛
 *   · `retypeEpisode === true` — نيّةُ تصحيحٍ صريحة، لا استنتاج؛
 *   · و`deviceEpisodeId` حاضرٌ — **عمليةٌ بعينها بالمعرّف**، لا ترشيح.
 * وأيُّ شكلٍ آخر يمضي بهويّته كما هي حرفاً بحرف.
 *
 * ثمّ تُقرأ الهويّةُ من **صفّ العملية نفسِه** (`episodeCaseOf`، بشرطِ نوعِ
 * الخيط) لا من صفّ المعاينة الفائزة — فلا تدور المقارنةُ على نفسها:
 * المصدرُ مستقلٌّ عن الشيء الذي يُقارَن به. و`null` (لم تنتقل، أو انتقلت
 * إلى اختصاصٍ آخر) ⟶ تبقى الهويّةُ كما هي ⟶ تعارضٌ صريح، وهو الصواب.
 *
 * وبعدها تُطبَّق **قاعدةُ إعادة الإرسال الصارمة نفسُها** بلا استثناء:
 * مريضٌ آخر · طبيبٌ آخر · فرعٌ آخر · اختصاصٌ آخر · عمليةُ جهازٍ أخرى ·
 * محتوًى مختلف — كلُّها تبقى تعارضاً كما هي اليوم.
 */
async function identityAfterLostRace<T extends ExamIdentity>(
  values: T & { retypeEpisode?: boolean },
): Promise<T | null> {
  if (values.caseId !== null) return null;
  if (values.retypeEpisode !== true) return null;
  if (values.deviceEpisodeId === null || values.deviceEpisodeId === undefined) return null;
  const current = await episodeCaseOf({
    patientId: values.patientId,
    episodeId: values.deviceEpisodeId,
    caseType: values.caseType,
  });
  if (current === null) return null;
  return { ...values, caseId: current };
}

/**
 * **إعادةُ الإرسال بعد خسارة سباق التفرّد** — غلافٌ رقيق فوق
 * `findReplayableExam`، **وتلك لم يتغيّر فيها حرف**.
 *
 * لا يفعل شيئاً إطلاقاً إلّا حين تَرمي القاعدةُ الصارمة تعارضاً — وذاك
 * **هو** إشارةُ الخسارة: صفٌّ بهذا المفتاح موجودٌ ولم تكتبه هذه المحاولة.
 * فعندها وحدها تُقرأ الهويّةُ الحالية لنفس عملية الجهاز بعينها، **ثمّ
 * تُعاد القاعدةُ الصارمةُ نفسُها عليها** — لا مقارنةٌ ثانيةٌ أليَن، ولا
 * استثناء. وإن تعارضت ثانيةً صعد التعارضُ الأصليُّ كما هو.
 *
 * فالطلبُ العاديّ — إعادةُ إرسالٍ مطابقة، أو مفتاحٌ جديد، أو تعارضٌ حقيقيّ
 * من أيّ شكلٍ آخر — لا يمرّ من هذا المسار بحرف: لا استعلامَ إضافيّ، ولا
 * سلوكَ يتغيّر.
 *
 * ══ **ومسارا الخسارة اثنان، وهذه هي قاعدتُهما الواحدة** (٢٠٢٦-٠٩-١٨) ══
 * الخسارةُ تقع في موضعين لا واحد: **داخل `createExam`** (الفائزةُ التزمت
 * بينما هذه المحاولةُ تحت القفل) — وهو ما بُنيت له أصلاً؛ **وفي النقطة**
 * قبل أن تبلغ `createExam` أصلاً، حين يردّ `resolveExamEpisode` بياتاً
 * (`ExamEpisodeStaleError`) لأن الفائزةَ استهلكت الطلبَ للتوّ.
 *
 * **والشكلُ واحدٌ في الاثنين**: هويّةٌ قُرئت قبل أن يُولَد خيطُها. فتُصدَّر
 * هذه الدالّةُ ليناديها المساران معاً — **قاعدةُ تحديثِ هويّةٍ واحدة لا
 * ثانيةَ موازيةً لها**، ولا `identityAfterLostRace` تُستنسَخ في النقطة.
 */
export async function replayAfterLostRace(
  key: string,
  values: ExamIdentity & ExamContent & { retypeEpisode?: boolean },
): Promise<MedicalExam | null> {
  try {
    return await findReplayableExam(key, values);
  } catch (err) {
    if (!(err instanceof ExamIdempotencyConflictError)) throw err;
    const refreshed = await identityAfterLostRace(values);
    if (refreshed === null) throw err;
    //  **القاعدةُ الصارمة نفسُها بالهويّة المحدَّثة** — لا نسخةَ ثانية منها.
    return await findReplayableExam(key, refreshed);
  }
}

/**
 * Sign a new exam. The only write path that exists for this table.
 *
 * ══ Binding the exam to the device it is about ═════════════════════════
 * When the patient has an OPEN device episode still `awaiting_exam`, this
 * exam is the one that episode was waiting for: the row records which
 * device it examined, and the episode advances to `examined`. Both writes
 * live in ONE transaction — an exam claiming an episode that never moved,
 * or an episode marked examined with no exam behind it, would each be a
 * silent lie in a clinical record.
 *
 * The episode is locked (`FOR UPDATE`) before it is read, so two doctors
 * signing at once cannot both claim the same one.
 *
 * Deliberately NOT automatic in reverse: an exam never CREATES an episode.
 * Most exams are ordinary follow-ups, not device purchases — minting a
 * device request from every consultation would fabricate demand.
 *
 * `medical_exams.device_episode_id` carries no foreign key on purpose (the
 * 028 seal trigger rejects the SET NULL that a FK would need), so the
 * patient/case match is verified HERE, in code. The absence of a database
 * constraint is exactly why this check may not be skipped.
 *
 * ══ التطابقُ من طرفٍ لطرف (migration 074) ═══════════════════════════════
 * `values.idempotencyKey` **إلزاميّ**: النقطةُ تتحقّق من شكله وتردّ ٤٠٠ قبل
 * أن تصل إلى هنا؛ هذه الدالّة تفترضه صالحاً وغير فارغ ولا تعيد فحصه.
 *
 * مسارٌ سريعٌ أوّلاً — قراءةٌ واحدة بلا معاملة، **قبل** أيّ مطالبةِ حلقةٍ أو
 * أيّ كتابة: إعادةُ إرسالٍ عاديّة بعد أن التزمت المحاولةُ الأولى تُحسَم هنا
 * فوراً بصفرِ أثرٍ جانبيّ إضافي. ولا يقفل هذا المسارُ شيئاً — محاولتان
 * متزامنتان قد تجتازانه معاً؛ **القاعدةُ هي الحَكَمُ الأخير**: الفهرسُ
 * الجزئيّ على `idempotency_key` (ترحيل ٠٧٤) يقبل واحدةً ويرفض الأخرى بخطأ
 * تفرّدٍ حقيقي (23505). والخاسرةُ **لا تُكمَل على معاملتها المتراجعة** —
 * `db.transaction` يتراجع (ROLLBACK) تلقائياً بمجرّد رمي الخطأ، فأيّ حلقةٍ
 * ادّعتها الخاسرةُ للتوّ (السطر الذي يسبق الإدراج) تعود `awaiting_exam`
 * معها بلا سطرٍ إضافيّ يعيدها — التراجعُ نفسُه هو الإرجاع. والقراءةُ
 * التالية بعد الالتقاط **جديدةٌ كلياً**، لا استمراراً على `tx` الفاسدة.
 */
export async function createExam(values: {
  patientId: number;
  caseId: number | null;
  caseType: MedicalSpecialty;
  branchId: number | null;
  doctorId: number | null;
  doctorName: string;
  prescription: Record<string, any>;
  deviceCost: number | null;
  proposedExpertUserId: number | null;
  chiefComplaint: string | null;
  clinicalFindings: string | null;
  diagnosis: string | null;
  plan: string | null;
  notes: string | null;
  /** **التقييمُ الأوّليّ للعلاج الطبيعي** (ترحيل ١٢١، §4.da) — مطبَّعاً في النقطة (`parseInitialAssessment`)، ويُختَم مع المعاينة. */
  assessment?: Record<string, any> | null;
  idempotencyKey: string;
  /**
   * **الجهازُ الذي تُعاينه هذه المعاينةُ بعينه** (تدقيق ٢٠٢٦-٠٩-١٢، INT-02).
   *
   * يصل من صفّ «معايناتي» أو من منتقي النافذة، ويُقفَل ويُتحقَّق منه تحت
   * المعاملة في `claimAwaitingEpisodeForExam`. وغيابُه (`null`/`undefined`)
   * مقبولٌ لعميلٍ قديم **فقط حين لا التباس**: صفرٌ أو حلقةٌ منتظرةٌ واحدة؛
   * وأكثرُ من واحدة ⟵ `ExamEpisodeAmbiguousError` ٤٠٩ بلا كتابة.
   */
  deviceEpisodeId?: number | null;
  /**
   * **تصحيحُ نوع هذا الطلب بعينه** (٤.y) — الطبيبُ بدّل الاختصاص على صفٍّ
   * وصله بهويّته. فـ`deviceEpisodeId` أعلاه يشير إلى طلبٍ **على خيطٍ آخر**،
   * ويُنقَل إلى خيط `caseType` **بمعرّفه** قبل أن يُحجَز للمعاينة.
   *
   * **ولا يُقرأ بلا معرّف**: راية تصحيحٍ بلا هويّةِ الطلب المقصود تفتح
   * البابَ الذي جاءت لتغلقه — اختيارَ طلبٍ آخر نيابةً عن الطبيب.
   */
  retypeEpisode?: boolean;
}, opts?: {
  /**
   * نطاقُ الجلسة الحيّ — يُفحَص **على فرع الحلقة تحت القفل**: إتاحةُ الملفّ
   * (٠٨٠) تفتح القراءةَ والعملَ الجديد ولا تعطي توقيعَ جهازٍ مسؤوليتُه لفرعٍ
   * آخر. غيابُه/`null` = بلا حراسةٍ هنا (مسؤولٌ عام، أو منادٍ داخليّ).
   */
  branchIds?: number[] | null;
  /**
   * §4.he — **معاينةُ العلاج الطبيعي**: `before` أوّلُ ما في المعاملة (القفلُ الاستشاريّ للمريض — قبل أيّ قفلٍ آخر، فترتيبُ «الوكيل ⟵ المعاينة ⟵ ٩١٩ ⟵ المريض»
   * لا ينقلب)، و`after` بعد إدراج المعاينة في المعاملة نفسِها (إغلاقُ المسوّدة ومصيرُ وظيفتها) — ورميُه يتراجع بالتوقيع كلِّه.
   * ولا يُنادى `after` في الإعادة (`created: false`).
   */
  physioTx?: { before(tx: any): Promise<void>; after(tx: any, exam: MedicalExam): Promise<void> } | null;
}): Promise<{
  exam: MedicalExam;
  created: boolean;
  /**
   * **الخيطُ الذي غادره الطلبُ** حين صُحِّح نوعُه (٤.y) — يقرؤه المنادي
   * ليُنظّف أثرَ الخطأ التشغيليّ بعد الالتزام. و`null` حين لا تصحيحَ وقع.
   */
  retypedFrom: string | null;
}> {
  const key = values.idempotencyKey;
  if (!key || !key.trim()) {
    throw new Error("createExam: idempotencyKey is required");
  }
  const isDevice = values.caseType === "prosthetic" || values.caseType === "medical_support";

  // نفسُ فحص `findReplayableExam` بالضبط — يُعاد هنا لأن الناديَ من النقطة
  // (قبل `applyDecision`) لا يمنع سباقاً وصل إلى هنا أصلاً بعد أن فات ذلك
  // الفحص. حزامٌ ثانٍ رخيص، لا تكراراً للمعنى.
  const already = await replayAfterLostRace(key, values);
  if (already) return { exam: already, created: false, retypedFrom: null };

  try {
    return await db.transaction(async (tx) => {
      if (opts?.physioTx) await opts.physioTx.before(tx);
      let episodeId: number | null = null;
      let retypedEpisode = false;
      let retypedFrom: string | null = null;
      //  **فرعُ العملية** — فرعُ الحلقة حين توجد، وإلّا فرعُ الحالة/التسجيل
      //  كما مرّره المنادي. فمعاينةُ جهازٍ نُقلت مسؤوليتُه تُسجَّل بفرع مَن
      //  يعمل عليه فعلاً، لا بفرع تسجيل المريض.
      let operationBranchId: number | null = values.branchId ?? null;

      //  ══ **والخيطُ الهدفُ يُفتَح هنا حين لا يوجد** (٤.y، تكملة) ═════════
      //  تصحيحُ النوع إلى اختصاصٍ لا خيطَ له بعد كان يُسقَط، فيهدم مسارُ
      //  §4.b الطلبَ نفسَه بدل أن ينقله. فيُفتَح الخيطُ **داخل هذه المعاملة**
      //  قبل النقل — ورفضٌ في أيّ خطوةٍ بعده يتراجع عنه معها.
      let targetCaseId = values.caseId;
      if (
        isDevice && targetCaseId === null &&
        values.retypeEpisode === true && values.deviceEpisodeId != null
      ) {
        targetCaseId = await ensureActiveCaseTx(tx, {
          patientId: values.patientId,
          caseType: values.caseType,
          branchId: values.branchId ?? null,
          reason: "معاينة طبيب",
          actor: { userId: values.doctorId, userName: values.doctorName },
        });
      }

      //  ══ **ومعاينةٌ على قسمٍ مغلق تفتحه — هو وحدَه، مُدقَّقاً** (§4.ar البند ٣) ══
      //  كانت المعاينةُ تُحفَظ على القسم المغلق، ثمّ تفتحه مزامنةُ `applyPrescription` **ومعه كلَّ قسمٍ مغلقٍ آخر**
      //  عَلَمُه مرفوع، بصمت. والمزامنةُ صارت لا تفتح شيئاً؛ فالمعاينةُ — عودةُ المريض لطبيب — تفتح قسمَها هنا.
      if (targetCaseId !== null) {
        await reopenClosedCaseAuditedTx(tx, {
          caseId: targetCaseId, reason: "معاينة طبيب",
          actor: { userId: values.doctorId, userName: values.doctorName },
        });
      }

      if (isDevice && targetCaseId !== null) {
        //  ══ **تصحيحُ نوع الطلب يسبق حجزَه** (٤.y) ═══════════════════════
        //  الطلبُ يُنقَل إلى خيط الاختصاص الذي وقّعه الطبيب **بمعرّفه**،
        //  ثمّ يُحجَز بالمسار القائم نفسِه — فحُرّاسُ الحجز (الحالة، المسار،
        //  الفرع) تبقى الكلمةَ الأخيرة، ولا بابَ ثانياً يلتفّ عليها.
        //  وكلُّ ذلك في معاملة التوقيع: رفضٌ في أيّ خطوة = صفرُ كتابة.
        if (values.retypeEpisode === true && values.deviceEpisodeId != null) {
          const moved = await retypeAwaitingEpisodeForExamTx(tx, {
            patientId: values.patientId,
            episodeId: values.deviceEpisodeId,
            targetCaseId,
            targetServiceType: values.caseType,
            branchIds: opts?.branchIds ?? null,
          });
          retypedEpisode = true;
          retypedFrom = moved.fromServiceType;
        }
        //  **بالمعرّف حين يُعطى، وبالوحدانية حين يغيب** — ولا `LIMIT 1`.
        //  والرميُ هنا يقع **قبل** إدراج المعاينة: الالتباسُ والبياتُ
        //  وخروجُ الفرع يتراجعون بصفر كتابة.
        const claimed = await claimAwaitingEpisodeForExam(tx, {
          patientId: values.patientId, caseId: targetCaseId,
          episodeId: values.deviceEpisodeId ?? null,
          branchIds: opts?.branchIds ?? null,
        });
        if (claimed) {
          episodeId = claimed.id;
          if (claimed.branchId !== null) operationBranchId = claimed.branchId;
        }
      } else if (values.deviceEpisodeId != null) {
        //  معرّفُ جهازٍ على معاينةٍ بلا خيط جهاز (علاجٌ طبيعي، أو حالةٌ لم
        //  تُنشأ بعد): لا حلقةَ يمكن أن تطابقه — شاشةٌ بائتة، لا تخمين.
        throw new ExamEpisodeStaleError();
      }

      const [row] = await tx
        .insert(EX)
        //  `caseId` من الخيط المحسوم أعلاه — لا من الطلب: الخيطُ قد يكون
        //  فُتح في هذه المعاملة لتصحيحٍ لم يجد خيطاً هدفاً.
        .values({ ...values, caseId: targetCaseId, branchId: operationBranchId, deviceEpisodeId: episodeId })
        .returning();

      if (episodeId !== null) await markEpisodeExamined(tx, episodeId);

      // ══ إغلاقُ ما كان ينتظر هذه المعاينة — **في معاملتها** (٠٥٥ + المرحلة
      //  الأولى) ═══════════════════════════════════════════════════════════
      //  كان يُنادى بعد الالتزام ويُبتلَع فشلُه، فطلبٌ بقي معلَّقاً على حلقةٍ
      //  عُوينت كان يختفي من كلّ الشاشات ويحبس «عاد للشراء» بفهرس التفرّد
      //  (مراجعة المرحلة الأولى: REF-8/CLOSE-1). فصار الإغلاقُ والتوقيعُ حدثاً
      //  واحداً: معاً أو لا شيء — وإغلاقُ صفٍّ لا يفشل إلّا بعطب قاعدةٍ يُفشل
      //  التوقيعَ معه على أي حال.
      //  **وطلبُ المراجعة يتبع طلبَ الجهاز حين يُصحَّح نوعه** (٤.y) —
      //  **قبل** الإغلاق أدناه، لأنه يطابق بـ`service_type`: صفٌّ بقي على
      //  النوع القديم لا يُغلَق فيبقى حيّاً في طابورٍ غادره طلبُه.
      //  **والحيُّ هو المعلَّق والمُحال معاً** (٢٠٢٦-٠٩-١٧): كلاهما ينتظر
      //  معاينتَه الكاملة، وكلاهما يقرؤه الإغلاقُ أدناه — فيتبعان معاً.
      //  ولا يُمَسّ منهما `status` ولا قرارُ الطبيب ولا سببُه.
      if (retypedEpisode && episodeId !== null) {
        await retagReviewRequestsForRetypedEpisode({
          patientId: values.patientId, episodeId,
          //  الخيطُ المحسوم — لا `values.caseId`: تصحيحٌ لم يجد خيطاً هدفاً
          //  يفتحه في هذه المعاملة، فكان الطلبُ يُعاد وسمُه بـ`case_id = NULL`.
          caseId: targetCaseId, serviceType: values.caseType, tx,
        });
      }

      const closedRequests = await closeRequestsAwaitingExam({
        patientId: values.patientId, serviceType: values.caseType, examId: row.id,
        deviceEpisodeId: episodeId, tx,
      });

      //  ══ **قرارُ ما بعد المعاينة للفرع الذي أرسل المريض** (قرارُ المالك
      //  ٢٠٢٦-٠٩-٢٥) ═══════════════════════════════════════════════════════
      //  «إن احتاج معاينةً إضافية أو أُرسل للمعاينة وهو متاحٌ لعدّة أفرع…
      //  يعود القرارُ لهذا الفرع حصراً». المعاينةُ **بجهاز** قرارُها لفرع
      //  الجهاز أصلاً — طلبُ الجهاز هو الإرسال. أمّا **بلا جهاز** فكان القرارُ
      //  يُفتَح في فرع الحالة ولو أرسلته بغداد، فتحسمه ذي قار وهي لا تعرف
      //  بالإرسال (مُعادٌ حيّاً). فصار لفرع أوّل طلبٍ أغلقته هذه المعاينة.
      //  **والمعاينةُ نفسُها على فرعها** — القرارُ وحده ما يتغيّر، ومعاينةٌ لم
      //  يُرسَل لها أحد تبقى على فرع الحالة كما كانت.
      const decisionBranchId = episodeId === null
        ? (await senderBranchOf(tx, values.patientId, closedRequests)) ?? operationBranchId
        : operationBranchId;

      // ══ متابعةُ ما بعد المعاينة (ترحيل ٠٥٣) ═══════════════════════════
      // الطبيب قرّر، والمريض لم يقرّر بعد. فتُفتح متابعةٌ بحالة «بانتظار قرار
      // المريض» **في معاملة التوقيع نفسها**: معاينةٌ موقّعة بلا متابعة تعني
      // مريضاً يختفي من كل شاشة، وهو بالضبط الفراغ الذي بُنيت له الميزة.
      //
      // **ولا تبدأ تصنيعاً ولا تغيّر الحلقة ولا تلمس المعاينة**: الحلقة تبقى
      // `examined` كما حرّكها السطر أعلاه، والبيع يمرّ من «تخصيص» وحده.
      //
      // idempotent بالبناء: التكرار يصطدم بفهرس التفرّد الجزئي فيُبتلع.
      //
      // وفشلُها لا يجوز أن يُسقط توقيع سجلٍّ سريري — الطبيب وقّع، والمتابعة
      // طبقةٌ تجارية فوقه. **وداخل نقطة حفظ لا مجرّد `try`**: خطأٌ في معاملة
      // Postgres يُفسدها كلّها، فالتقاطُه وحده كان سيجعل COMMIT يتحوّل إلى
      // ROLLBACK — فتضيع المعاينة صامتةً وهو أسوأ ما نحرس منه. والنقطة تحصر
      // الأثر في هذه الكتلة وتُبقي المعاملة صالحة.
      if (isDevice) {
        try {
          await tx.transaction(async (inner: any) => {
            await ensureFollowupForSignedExam(inner, {
              patientId: values.patientId,
              //  ══ **الخيطُ المحسوم — لا `values.caseId`** ══════════════════
              //  هو بعينه ما كُتب على صفّ المعاينة أعلاه. وتصحيحُ نوع الطلب
              //  إلى اختصاصٍ **لم يكن له خيطٌ قائم** (٤.y، تكملةٌ ثانية) يفتح
              //  الخيطَ الهدفَ **داخل هذه المعاملة**، بينما `values.caseId`
              //  لقطةٌ قُرئت قبلها فتصل `null`.
              //
              //  فكانت المتابعةُ تُولَد بـ`case_id = NULL` على أشيع شكلٍ من
              //  أشكال التصحيح، و`completeReceptionSale` تردّ **٤٠٩ «هوية
              //  الجهاز غير مكتملة»** على كلّ بيعٍ بدفعةٍ فورية
              //  (`server/followup/store.ts`: `sold.caseId === null`) —
              //  فالملفُّ يُعايَن ولا يُباع. وتصحيحُ السعر بعد البيع كان
              //  يتخطّى كلفةَ الحالة للسبب نفسِه.
              caseId: targetCaseId,
              deviceEpisodeId: episodeId,
              medicalExamId: row.id,
              //  **فرعُ العملية لا فرعُ التسجيل**: متابعةُ جهازٍ نُقلت
              //  مسؤوليتُه تُفتَح في فرع مَن يعمل عليه — وبلا جهازٍ في فرع
              //  مَن أرسل المريض (أعلاه).
              branchId: decisionBranchId,
              serviceType: values.caseType as "prosthetic" | "medical_support",
              deviceCost: values.deviceCost,
              //  اقتراحُ الطبيب يُبذَر في المتابعة — والاستعلامات تُبقيه أو
              //  تغيّره. فلا يُسأل الطبيبُ عنه ثانيةً لحظة اعتماد الشراء.
              proposedExpertUserId: values.proposedExpertUserId,
              actor: { userId: values.doctorId, userName: values.doctorName },
            });
          });
        } catch (err) {
          console.error("[medical] فتح متابعة ما بعد المعاينة فشل:", err);
        }
      }

      if (opts?.physioTx) await opts.physioTx.after(tx, row);
      return { exam: row, created: true, retypedFrom };
    });
  } catch (err: any) {
    // ══ خاسرُ سباقِ المفتاح الواحد يصطدم بالحلقة قبل الفهرس ═══════════════
    //  محاولتان بنفس المفتاح ونفس الجهاز: الأولى تُقفل الحلقةَ وتلتزم، والثانية
    //  تجدها `examined` فتُردّ بائتةً **قبل** أن تصل إلى إدراجٍ يصطدم بفهرس
    //  التفرّد. وهذا إعادةُ إرسالٍ لا خطأ (٠٧٤): يُعاد صفُّ الفائزة بنفس فحص
    //  الهويّة والمحتوى (مراجعة المرحلة الأولى: P1-C2).
    if (err instanceof ExamEpisodeStaleError) {
      //  والهويّةُ المقارَنة هي الحاليةُ لهذه العملية بعينها — لا لقطةُ ما
      //  قبل السباق حين لم يكن خيطُ الاختصاص الهدف قد وُلد بعد.
      const winner = await replayAfterLostRace(key, values);
      if (winner) return { exam: winner, created: false, retypedFrom: null };
      throw err;
    }
    if (err?.code === "23505" && String(err?.constraint ?? "") === "uq_medical_exams_idempotency_key") {
      // نفسُ فحص الهويّة والمحتوى بالضبط عبر `findReplayableExam` — لا
      // نسخةَ ثانية من قاعدة المطابقة يمكن أن تنحرف عن الفحص السريع أعلاه.
      const winner = await replayAfterLostRace(key, values);
      if (winner) return { exam: winner, created: false, retypedFrom: null };
      // القاعدةُ ضمنت وجودَ صفٍّ بهذا المفتاح — هذا هو معنى ٢٣٥٠٥ هنا — و
      // `findReplayableExam` كانت لتُرجعه أو تَرمي تعارضاً. هذا السطر شبكةُ
      // أمانٍ لحالةٍ لا يُفترَض بلوغها، لا مسارٌ متوقَّع.
      throw new ExamIdempotencyConflictError();
    }
    throw err;
  }
}

export { ExamEpisodeAmbiguousError, ExamEpisodeStaleError, ExamEpisodeBranchError };

/**
 * **فرعُ الإرسال** — فرعُ أوّل طلبِ مراجعةٍ أغلقته المعاينةُ **ويصل ملفَّ
 * المريض الآن**، أو `null` حين لا إرسال.
 *
 * **والوصولُ شرطٌ لا زينة**: فرعٌ أرسل ثمّ سُحبت إتاحتُه قبل المعاينة لا
 * يفتح ملفَّ المريض أصلاً، فقرارٌ في فرعه لا يراه أحدٌ فيه — فيبقى القرارُ
 * لفرع الحالة كما كان.
 */
async function senderBranchOf(
  tx: { execute: (q: any) => Promise<any> },
  patientId: number,
  closed: ClosedReviewRequest[],
): Promise<number | null> {
  const senders = closed.map((c) => c.branchId).filter((b): b is number => b !== null);
  if (senders.length === 0) return null;
  const pr = await tx.execute(sql`SELECT branch_id FROM patients WHERE id = ${patientId}`);
  const home = (pr.rows ?? [])[0]?.branch_id;
  const patient = { id: patientId, branchId: home === null || home === undefined ? null : Number(home) };
  for (const b of senders) {
    if (await scopeReachesPatient([b], patient, tx)) return b;
  }
  return null;
}

/**
 * **فرعُ العملية لتوقيعٍ بعينه** — فرعُ الحلقة حين يُطلَب جهازٌ محدَّد، وإلّا
 * `null` فيبقى المنادي على فرع الحالة/التسجيل كما كان. تُقرأ في النقطة قبل
 * فحص التطابق ليتّسق ما يُقارَن مع ما يُخزَّن.
 */
export async function examOperationBranch(
  patientId: number, deviceEpisodeId: number | null,
): Promise<number | null> {
  if (deviceEpisodeId === null) return null;
  return await episodeBranchOf({ patientId, episodeId: deviceEpisodeId });
}

/**
 * **الفحصُ المبكّر لهويّة الجهاز — قبل أن يُكتب حرفٌ على ملفّ المريض.**
 *
 * نقطةُ التوقيع تكتب الوصفةَ على صفّ المريض (`applyDecision`) **قبل**
 * `createExam`، فلو اكتُشف الالتباسُ داخل المعاملة وحدها لكان ملفُّ المريض
 * قد تغيّر بينما الطلبُ يُردّ ٤٠٩ — نصفُ كتابةٍ لطلبٍ مرفوض. هذه قراءةٌ بلا
 * قفل تُطبِّق القاعدةَ نفسَها (`claimAwaitingEpisodeForExam`) على لقطةٍ
 * حاضرة: معرّفٌ صريح ⟵ يجب أن يكون ضمن المنتظرين؛ بلا معرّف ⟵ صفرٌ أو
 * واحدة، وأكثرُ ⟵ التباس. **والحَكَمُ الأخير يبقى القفلَ داخل المعاملة** —
 * سباقٌ بين الفحصين يُردّ هناك بائتاً.
 */
export async function resolveExamEpisode(params: {
  patientId: number; caseId: number | null; deviceEpisodeId: number | null;
  /** اختصاصُ المعاينة — يلزم لتصحيح نوع الطلب (٤.y). */
  caseType: string;
  /**
   * **الطبيبُ بدّل الاختصاصَ على هذا الطلب بعينه** (٤.y) — فالمعرّفُ يشير
   * إلى طلبٍ على خيطٍ آخر، والمقصودُ تصحيحُه هو لا اختيارُ بديلٍ عنه.
   * وبلا هذه الراية يبقى معرّفُ خيطٍ آخر بائتاً كما كان (٤٠٩).
   */
  retype?: boolean;
}): Promise<{ episodeId: number | null; retype: boolean }> {
  const retypeAsked = params.retype === true && params.deviceEpisodeId !== null;
  if (params.caseId === null) {
    //  ══ **ولا خيطَ للاختصاص الجديد بعد — والطلبُ يُصحَّح مع ذلك** (٤.y،
    //  تكملة) ══════════════════════════════════════════════════════════════
    //  كان التصحيحُ يُسقَط هنا فيتولّاه مسارُ §4.b: يُنشئ الخيطَ الجديد
    //  **ويهدم** الخيطَ الوحيد السابق بما فيه هذا الطلبُ نفسُه (حلقةٌ
    //  `awaiting_exam` = سقالةٌ بحكم §4.r). فيخرج المريضُ **بلا طلبِ جهازٍ
    //  إطلاقاً**، ومعاينتُه ومتابعتُه بلا هويّة — لا «كأنّه سُجّل أطرافاً
    //  من البداية».
    //
    //  فصار الطلبُ يُنقَل بهويّته إلى خيطٍ **يُفتَح داخل معاملة التوقيع**
    //  (`ensureActiveCaseTx`)، وتتولّى `retireRetypedSourceCase` رفعَ الخيط
    //  المصدر بعد أن يفرغ. **والصلاحيةُ هي هي**: `retypableEpisodeForExam`
    //  تُعيد التحقّق من كلّ شرط (المريض · الحالة · المسار · صلاحيةُ المطلوب
    //  للنوع الجديد)، والقفلُ في `retypeAwaitingEpisodeForExamTx` هو الحَكَم
    //  الأخير — ورفضٌ هناك يتراجع عن الخيط المفتوح معه.
    if (retypeAsked) {
      const ok = await retypableEpisodeForExam({
        patientId: params.patientId, episodeId: params.deviceEpisodeId!,
        targetServiceType: params.caseType,
      });
      if (ok) return { episodeId: params.deviceEpisodeId, retype: true };
      throw new ExamEpisodeStaleError();
    }
    if (params.deviceEpisodeId !== null) throw new ExamEpisodeStaleError();
    return { episodeId: null, retype: false };
  }
  const waiting = await awaitingExamEpisodesForCase({
    patientId: params.patientId, caseId: params.caseId,
  });
  if (params.deviceEpisodeId !== null) {
    //  الطلبُ على الخيط الصحيح أصلاً — المسارُ القائم بحرفه، ولا تصحيحَ يقع
    //  ولو وصلت الراية (الطبيبُ بدّل ثمّ عاد إلى النوع نفسِه).
    if (waiting.some((c) => c.id === params.deviceEpisodeId)) {
      return { episodeId: params.deviceEpisodeId, retype: false };
    }
    //  **وإن لم يكن عليه: يُصحَّح هو، ولا يُختار غيرُه أبداً** — فلو لم يعد
    //  صالحاً يُردّ ٤٠٩ بصفر كتابة، ولا سقوطَ إلى «الوحيدة المنتظرة» التي
    //  قد تكون طلباً مستقلّاً آخر لم ينظر فيه الطبيب.
    if (retypeAsked) {
      const ok = await retypableEpisodeForExam({
        patientId: params.patientId, episodeId: params.deviceEpisodeId,
        targetServiceType: params.caseType,
      });
      if (ok) return { episodeId: params.deviceEpisodeId, retype: true };
    }
    throw new ExamEpisodeStaleError();
  }
  if (waiting.length === 0) return { episodeId: null, retype: false };
  if (waiting.length > 1) throw new ExamEpisodeAmbiguousError(waiting);
  return { episodeId: waiting[0].id, retype: false };
}

// ── episode-aware readers (PR #217) ─────────────────────────────────────────
// The old helpers answer "has this PATIENT been examined for this specialty",
// which was right while a patient could only ever have one device per thread.
// It is wrong the moment he returns for a second one: an exam from two years
// ago would unlock manufacturing for a device nobody has looked at.
//
// These read ONE episode's own exam and nothing else — no fallback to
// (patient, caseType), because a fallback is precisely the bug. The old
// helpers stay for now; the current workflow still runs on them and is
// switched over in the next PR.

/** Has THIS device been examined? */
export async function hasSignedExamForEpisode(episodeId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: EX.id })
    .from(EX)
    .where(and(eq(EX.deviceEpisodeId, episodeId), activeExamDrizzle()))
    .limit(1);
  return !!row;
}

/** THIS device's proposed price, from its own exam only. */
export async function latestDeviceCostForEpisode(episodeId: number): Promise<number | null> {
  const [exam] = await db
    .select({ deviceCost: EX.deviceCost })
    .from(EX)
    .where(and(eq(EX.deviceEpisodeId, episodeId), activeExamDrizzle()))
    .orderBy(desc(EX.signedAt), desc(EX.id))
    .limit(1);
  return typeof exam?.deviceCost === "number" && exam.deviceCost > 0 ? exam.deviceCost : null;
}

/** THIS device's prescribed specs, from its own exam only. */
export async function prescribedSpecsForEpisode(
  episodeId: number,
  caseType: MedicalSpecialty,
): Promise<Record<string, string>> {
  const [exam] = await db
    .select({ prescription: EX.prescription })
    .from(EX)
    .where(and(eq(EX.deviceEpisodeId, episodeId), activeExamDrizzle()))
    .orderBy(desc(EX.signedAt), desc(EX.id))
    .limit(1);
  const rx = exam?.prescription;
  if (!rx || typeof rx !== "object") return {};
  const fields = caseType === "prosthetic" ? PROSTHETIC_SPECS : SUPPORT_SPECS;
  const out: Record<string, string> = {};
  for (const f of fields) {
    const v = rxSpecValue(rx as Record<string, unknown>, f.key);
    if (v) out[f.key] = v;
  }
  return out;
}

/**
 * Is this user a manufacturing expert reachable from `branchId`?
 *
 * The doctor's suggested expert is validated against the same roster
 * reception picks from, so a stale or hand-crafted id can never reach the
 * work order — it is dropped and the field simply stays empty.
 */
export async function isExpertInBranch(userId: number, branchId: number | null): Promise<boolean> {
  if (!Number.isFinite(userId) || branchId === null) return false;
  const [row] = await db
    .select({ id: systemUsers.id })
    .from(systemUsers)
    .where(
      and(
        eq(systemUsers.id, userId),
        eq(systemUsers.isActive, true),
        sql`(${systemUsers.role} = 'prosthetics_expert' OR ${systemUsers.extraRoles} @> '["prosthetics_expert"]'::jsonb OR ${systemUsers.canWorkAsExpert} = true)`,
        sql`(${systemUsers.branchIds} @> ${JSON.stringify([branchId])}::jsonb OR ${systemUsers.branchId} = ${branchId})`,
      ),
    );
  return !!row;
}

/** Append a dated correction. The original exam text is never touched. */
export async function addAddendum(values: {
  examId: number;
  doctorId: number | null;
  doctorName: string;
  body: string;
}): Promise<MedicalExamAddendum> {
  const [row] = await db.insert(AD).values(values).returning();
  return row;
}

/**
 * **قيمةُ خانةٍ من الوصفة لعمود ملفّ المريض** — مبتورُ الطرفين بمواصفاتٍ مختلفة (`footType:right` و`footType:left`، §4.de) يُكتب
 * في العمود الواحد «يمين: … | يسار: …» (`limbSpecFlat`) لا فراغاً؛ وغيرُ خانات الطرف كما هي.
 */
function rxSpecValue(rx: Record<string, unknown>, key: string): string {
  if (LIMB_SPEC_KEYS.includes(key)) return limbSpecFlat(rx, key);
  const v = rx[key];
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Apply the doctor's signed decision to the patient's record.
 *
 * Writes the SAME legacy `patients` columns reception has always written, then
 * lets `syncPatientCases` derive `patient_cases.details` from them — the
 * existing, proven propagation path. Nothing downstream (manufacturing, the
 * expert board, the case panel, reports) needs to know the values now come
 * from a doctor rather than a receptionist.
 *
 * Only non-empty values are written: a prescription that leaves a field blank
 * means "not specified", never "erase what is already there".
 *
 * Physiotherapy's prescribed course is deliberately NOT written here. Treatment
 * types and session counts drive the price, and pricing belongs to reception —
 * they open «الكلفة والجلسات» pre-filled from this prescription and confirm it.
 * The doctor decides the treatment; the clerk decides the money.
 */
export async function applyPrescription(
  patientId: number,
  caseType: MedicalSpecialty,
  prescription: Record<string, any>,
  /** معاملةُ المُستدعي — تنقيحُ المعاينة يكتب الوصفةَ والنسخةَ معاً تحت قفل صفّ المعاينة (§4.hd). وبلاها كما كان. */
  tx?: any,
): Promise<void> {
  const patch: Record<string, any> = {};

  const put = (column: string, value: unknown) => {
    if (typeof value === "string" && value.trim()) patch[column] = value.trim();
  };

  if (caseType === "prosthetic") {
    // The amputation builder's structured parts live in the prescription; the
    // legacy column stores the COMPOSED string, in the exact format the
    // registration form has always produced — EditPatient's parser and the
    // expert order page keep reading doctor-written values unchanged.
    const site = buildAmputationSite(prescription);
    for (const f of PROSTHETIC_SPECS) {
      //  **ونوعُ الطرف مبنيّاً** (§4.dw التكملة ٢) — الاسمُ نفسُه الذي تقوله الاستمارةُ وأمرُ التصنيع، لا خانةٌ يختارها الطبيب.
      put(f.key, f.key === "prostheticType" ? prostheticTypeText(prescription, site) : rxSpecValue(prescription, f.key));
    }
    put("injurySide", prescription.injurySide);
    if (site) patch.amputationSite = site;
    // Raise the legacy flag too. `syncPatientCases` would infer the case from
    // the detail columns alone, but a great deal of UI still reads the FLAG:
    // the registry chips, the manufacturing card on the patient page, and —
    // most consequentially — AssignExpertDialog, which derives the work order's
    // serviceType from it. Leaving the flag false produced a prosthesis order
    // for a patient the doctor had prescribed a support for.
    patch.isAmputee = true;
  } else if (caseType === "medical_support") {
    for (const f of SUPPORT_SPECS) put(f.key, prescription[f.key]);
    put("injurySide", prescription.injurySide);
    patch.isMedicalSupport = true;
  } else {
    //  ══ **وعَلَمُ القسم يُرفَع كالجهازين** (٢٠٢٦-٠٩-٢٦) ═══════════════════
    //  كان الفرعُ يكتب التفاصيلَ وحدها بلا `isPhysiotherapy`، و`wantedServices`
    //  لا تُنشئ خيطَ العلاج الطبيعي إلّا بالعَلَم أو بدفعةٍ موسومة — فمعاينةُ
    //  علاجٍ طبيعيّ لمريضٍ سجّله الاستعلاماتُ مسنداً كانت تُحفَظ **معاينةً بلا
    //  قسم** (`case_id = NULL`)، ويبقى الملفُّ مسنداً. (واقعةُ زين العابدين.)
    //  **ومرفوعٌ قبل الخروج المبكّر** أدناه: معاينةٌ بلا تشخيصٍ ولا جلساتٍ
    //  مكتوبة قرارٌ سريريّ بالقسم مثلُ غيرها.
    patch.isPhysiotherapy = true;
    put("diseaseType", prescription.diseaseType);
    // Injuries travel as three columns kept in sync, exactly as the patient
    // form writes them: the JSON array plus the two joined legacy strings.
    if (Array.isArray(prescription.injuries)) {
      const { injuries, injuryType, injuryArea } = serializeInjuries(prescription.injuries);
      if (injuries) {
        patch.injuries = injuries;
        patch.injuryType = injuryType;
        patch.injuryArea = injuryArea;
      }
    }
    // The prescribed course lands on the patient row THE MOMENT the exam is
    // signed. Doctors reported their session counts "not showing in the
    // patient record": they lived only inside the exam card until reception
    // priced them, so the file looked untreated and patients waited. This
    // writes the SAME treatmentType column the pricing step writes — with the
    // counts, e.g. "روبوت (10 جلسات)، أبر صينية (5 جلسات)" — and pricing later
    // overwrites it with the confirmed plan through the same proven path.
    // Money still never moves here: pricing remains reception's alone.
    if (Array.isArray(prescription.treatments)) {
      const course = (prescription.treatments as any[])
        .filter((t) => t && typeof t.treatmentType === "string" && t.treatmentType)
        .map((t) => {
          const n = Number(t.sessionCount) || 0;
          return n > 0 ? `${t.treatmentType} (${n} جلسات)` : t.treatmentType;
        });
      if (course.length > 0) patch.treatmentType = course.join("، ");
    }
  }

  if (Object.keys(patch).length === 0) return;

  await (tx ?? db).update(patients).set(patch).where(eq(patients.id, patientId));
  // Re-derive the case's `details` from the columns we just wrote.
  await storage.syncPatientCases(patientId, tx);
}

// NOTE deliberately absent: nothing here writes the doctor's device price onto
// the case. The price stays on the exam as a PROPOSAL (`medical_exams.
// device_cost`) until reception confirms it in «تخصيص وإسناد خبير» — whose
// save path (storage.assignManufacturing) is the single place a device sale
// enters the books: it sets the case cost AND bumps patients.total_cost, which
// is what totalRevenue actually sums. Writing the case cost directly from the
// exam (the first implementation) put the amount into the per-section split
// while totalRevenue never saw it — and then assignManufacturing's delta
// (price − oldCaseCost) came out 0, so the sale never reached the books at
// all. A patient who walks out without paying now leaves no trace in the
// accounts, exactly as the owner specified.

/**
 * The doctor changed WHICH device the patient needs (أطراف ⇄ مساند).
 *
 * Reception's initial pick is a first guess; the doctor's decision replaces it
 * rather than adding a second thread — otherwise the superseded case stays
 * active forever, nagging in the pending badge and the worklist, which is
 * exactly what happened in practice.
 *
 * Reuses `storage.deleteCaseType`, which already carries the guards this needs:
 * it refuses when a work order or a tagged payment exists for the old type, and
 * it moves any visits/payments onto the remaining case before clearing the old
 * columns. So a case that has REAL history is never silently discarded — the
 * caller reports the refusal and both cases simply stay.
 *
 * Returns true when the switch happened.
 */
export async function retireSupersededCase(
  patientId: number,
  keepType: MedicalSpecialty,
  /**
   * The patient's device case types as they stood BEFORE this prescription was
   * applied. Essential: applying the prescription creates the new case, so
   * reading the state afterwards can no longer tell a CHANGE apart from an
   * addition.
   */
  deviceTypesBefore: string[],
  /** معاملةُ المُستدعي (تنقيحُ المعاينة، §4.hd) — والسحبُ نقطةُ حفظٍ داخلها، فحارسٌ يردّه لا يُسقطها. */
  tx?: any,
): Promise<{ switched: boolean; reason?: string }> {
  // Only the two device specialties trade places. Physiotherapy is a different
  // service entirely, not an alternative reading of the same need.
  if (keepType !== "prosthetic" && keepType !== "medical_support") {
    return { switched: false };
  }
  const dropType = keepType === "prosthetic" ? "medical_support" : "prosthetic";

  // A switch is ONLY when reception had made exactly one device determination
  // and the doctor picked the other one. If the patient already carried BOTH —
  // a legitimate combination reception adds through «إضافة نوع حالة» — then the
  // doctor is documenting one of two real threads, and retiring the other would
  // silently destroy a service the patient actually needs.
  const hadOnlyTheOther =
    deviceTypesBefore.length === 1 && deviceTypesBefore[0] === dropType;
  if (!hadOnlyTheOther) return { switched: false };

  try {
    await storage.deleteCaseType(patientId, dropType, undefined, tx);
    return { switched: true };
  } catch (err: any) {
    // Guard tripped — the old case has real history (a work order, or tagged
    // payments). Keep both and let the caller say so.
    return { switched: false, reason: err?.message || "تعذّر استبدال الحالة السابقة" };
  }
}

/**
 * **أثرُ الخطأ التشغيليّ يُرفَع مع الطلب الذي صُحِّح** (٤.y).
 *
 * الاستعلاماتُ سجّلت العمليةَ مسنداً بالخطأ، والطبيبُ صحّحها إلى أطراف
 * فانتقل الطلبُ بهويّته إلى خيط الأطراف. فإن لم يبقَ على خيط المساند **شيء**،
 * فوجودُه على الملفّ أثرٌ لخطأِ إدخالٍ لا خدمةٌ يحتاجها المريض: يبقى مصنَّفاً
 * «مساند»، وتبقى الحالةُ في لوحته، وتظهر شارةُ «بانتظار معاينة مساند». فيُسحَب
 * الخيطُ فتصير العمليةُ أطرافاً **كما لو سُجّلت أطرافاً من أوّلها**.
 *
 * ══ **وثلاثةُ حُرّاسٍ تمنع أن يمسّ هذا عمليةً حقيقية** ═══════════════════
 * ① **أيُّ طلبِ جهازٍ باقٍ على الخيط ⟶ لا يُمَسّ إطلاقاً.** وهذا الحارسُ
 *   **ليس** غنيّاً عن الذي تحته: `classifyCaseDisposal` تعدّ الحلقةَ
 *   `awaiting_exam` **سقالةً** (وهو صوابُها في بابها — سحبُ نوع الحالة)، فلو
 *   نُودِيت وحدَها لهدمت **طلبَ مساندٍ ثانياً مشروعاً** ما زال ينتظر طبيبه.
 * ② **وكلفةٌ غيرُ صفرية ⟶ لا يُمَسّ**، فيبقى هذا التنظيفُ **محايداً مالياً
 *   بالبناء**: لا `total_cost` يتحرّك ولا قيدَ `case_retired` يُكتب ولا دينار.
 * ③ **ثمّ الحُرّاسُ الثمانية القائمة** (٤.r) عبر `storage.deleteCaseType`
 *   **نفسِها بلا حرفٍ يتغيّر** — معاينةٌ موقّعة ولو مُلغاة · متابعة · أمرُ
 *   عمل · دفعةٌ موسومة · مبلغٌ معلَّق · طلبُ خصم · حلقةٌ حيّة · طلبُ مراجعةٍ
 *   حسمه إنسان. فما له تاريخٌ حقيقيّ **يبقى**، ويُقال للطبيب لماذا.
 *
 * **ويُنادى بعد التزام معاملة التوقيع** لا داخلها: `deleteCaseType` تفتح
 * معاملتَها وتأخذ قفلَ المريض (٩١٩) بنفسها، ونداؤها من داخل معاملةٍ أخرى
 * يعشّش المعاملات. والتوقيعُ ثبت سلفاً، وفشلُ التنظيف لا يُسقطه.
 */
export async function retireRetypedSourceCase(
  patientId: number,
  sourceType: MedicalSpecialty,
): Promise<{ retired: boolean; reason?: string }> {
  if (sourceType !== "prosthetic" && sourceType !== "medical_support") {
    return { retired: false };
  }
  const [row] = await db
    .select({ id: patientCases.id, cost: patientCases.cost })
    .from(patientCases)
    .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, sourceType)));
  //  سُحب سلفاً بمنطقٍ آخر (تبديلُ §4.b مثلاً) — لا شيءَ يُفعَل ولا شيءَ يُقال.
  if (!row) return { retired: true };
  //  ① طلبٌ آخر قائم على الخيط = عمليةٌ مستقلّةٌ حقيقية.
  if (await caseHasAnyEpisode(row.id)) return { retired: false };
  //  ② وكلفةٌ مسجَّلة = مالٌ تحرّك يوماً — بابُه الإدارة لا تنظيفُ خطأ إدخال.
  if ((row.cost || 0) !== 0) {
    return {
      retired: false,
      reason: "على الخيط السابق كلفةٌ مسجَّلة — يُراجَع إدارياً",
    };
  }
  try {
    await storage.deleteCaseType(patientId, sourceType);
    return { retired: true };
  } catch (err: any) {
    return { retired: false, reason: err?.message || "تعذّر رفع الخيط السابق" };
  }
}

/**
 * **قرارُ الطبيب يحلّ محلَّ تخمين الاستعلامات — والعلاجُ الطبيعيُّ منه** (٢٠٢٦-٠٩-٢٦).
 *
 * ══ الواقعة ══════════════════════════════════════════════════════════════
 * زين العابدين — سجّله استعلاماتُ كربلاء «مساند»، وعاينه الطبيبُ فوجده علاجاً
 * طبيعياً. `retireSupersededCase` تبادل الجهازين وحدهما (أطراف ⇄ مساند)
 * وتستثني العلاجَ الطبيعيَّ بالاسم، فبقي الملفُّ مسنداً. وقرارُ المالك:
 * «حين يختار الطبيبُ في المعاينة القسمَ يتغيّر النظامُ إلى ذلك القسم، لأن
 * قرارَ الطبيب أهمّ، وتُلغى القسمَ الذي كتبه الموظّف».
 *
 * ══ متى — القاعدةُ نفسُها التي يقوم عليها التبادلُ القائم ════════════════
 * **حين كان على الملفّ قسمٌ واحد لا غير، واختار الطبيبُ غيرَه**، وأحدُ
 * الطرفين علاجٌ طبيعيّ. (والجهازان بينهما يتولّاهما `retireSupersededCase`
 * بحرفها — لا يتغيّر فيها شيء.) فمريضٌ يحمل قسمين مشروعين لا يُمَسّ: الطبيبُ
 * يوثّق أحدهما، ولا يُهدَم الآخر.
 *
 * ══ وحُرّاسٌ — فما له تاريخٌ حقيقيّ يبقى، ويُقال للطبيب لماذا ═══════════
 * ① **كلفةٌ غيرُ صفرية ⟶ لا يُمَسّ**: سحبُ القسم ينقل كلفتَه إلى القسم الباقي
 *   (`deleteCaseType`)، فثمنُ مسندٍ كان سيصير دَيناً على العلاج الطبيعي. فيبقى
 *   هذا البابُ **محايداً مالياً بالبناء** — كنظيره في ٤.y.
 * ② **علاجٌ طبيعيٌّ له جلساتٌ أو خطّةُ علاج ⟶ لا يُمَسّ**: المريضُ يُعالَج
 *   فعلاً، وحارسُ السحب القائم لا يعدّ الجلسات.
 * ③ **ثمّ الحُرّاسُ الثمانية القائمة** عبر `storage.deleteCaseType` بلا حرفٍ
 *   يتغيّر — معاينةٌ موقّعة · متابعة · أمرُ عمل · دفعةٌ موسومة · مبلغٌ معلَّق ·
 *   طلبُ خصم · حلقةٌ حيّة · طلبُ مراجعةٍ حسمه إنسان. فالمعاينةُ الموقّعة تحمي
 *   قرارَ الطبيب نفسِه: معاينةٌ ثانيةٌ لقسمٍ آخر لا تهدم الأولى.
 */
/**
 *  **القسمُ الذي سيُسحَب عبر العلاج الطبيعي** — شروطُ السحب الأولى وحدها (قسمٌ واحدٌ سابق،
 *  غيرُ ما اختاره الطبيب، وأحدُهما علاجٌ طبيعيّ، وبلا كلفة). `null` = لا سحبَ أصلاً.
 */
async function crossRetireCandidate(
  patientId: number, keepType: string, caseTypesBefore: string[],
): Promise<{ dropType: string; caseId: number; cost: number } | null> {
  if (caseTypesBefore.length !== 1) return null;
  const dropType = caseTypesBefore[0];
  if (dropType === keepType) return null;
  if (keepType !== "physiotherapy" && dropType !== "physiotherapy") return null;
  if (dropType !== "prosthetic" && dropType !== "medical_support" && dropType !== "physiotherapy") {
    return null;
  }
  const [row] = await db
    .select({ id: patientCases.id, cost: patientCases.cost })
    .from(patientCases)
    .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, dropType)));
  if (!row) return null;
  return { dropType, caseId: row.id, cost: row.cost || 0 };
}

/**
 *  الطلباتُ المنتظرة على القسم، قسمين: **ما ينتظر طبيباً** (بمعرّفاتها — الطبيبُ يُسأل عنها بعينها)
 *  و**عملياتُ «بلا معاينة»** (لا طبيبَ لها يُسأل، وسحبُ القسم كان سيحذفها سقالةً — فتحجب السحبَ).
 *  والحدُّ هو حدُّ قائمة العمل بالحرف: `service_path IS DISTINCT FROM 'no_exam'`.
 */
async function awaitingRequestsOnCase(caseId: number): Promise<{ examIds: number[]; noExam: number }> {
  const r = await db.execute(sql`
    SELECT id, (service_path IS NOT DISTINCT FROM 'no_exam') AS no_exam
      FROM patient_device_episodes
     WHERE case_id = ${caseId} AND status = 'awaiting_exam'
     ORDER BY id
  `);
  const rows = (r.rows ?? []) as any[];
  return {
    examIds: rows.filter((x) => !x.no_exam).map((x) => Number(x.id)),
    noExam: rows.filter((x) => x.no_exam).length,
  };
}

/** المجموعتان متساويتان — التأكيدُ يخصّ الطلباتِ التي رآها الطبيبُ بعينها لا عددَها. */
function sameIds(a: number[] | null | undefined, b: number[]): boolean {
  const x = Array.from(new Set((a ?? []).map(Number))).sort((m, n) => m - n);
  const y = Array.from(new Set(b)).sort((m, n) => m - n);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 *  **البند ١ من فحص المنطق — قرارُ المالك ٢٠٢٦-٠٩-٢٧ (الخيار «أ»)**: سحبُ القسم عبر العلاج
 *  الطبيعي يهدم طلبَ الجهاز المنتظرَ معه (سقالةً في عين `deleteCaseType`) — والتطبيقُ لا يفرّق
 *  بين خطأ إدخالٍ ومريضٍ يحتاج القسمين وطلبُه ينتظر طبيبَه. **فالطبيبُ يُسأل.**
 *  تُعيد القسمَ وعددَ طلباته المنتظرة حين يكون السحبُ سيقع **وعليه طلبٌ ينتظر**؛ وإلّا `null`
 *  فيبقى السحبُ تلقائياً كما كان.
 */
export async function crossRetirePendingRequest(
  patientId: number, keepType: string, caseTypesBefore: string[],
): Promise<{ dropType: string; pendingCount: number; episodeIds: number[] } | null> {
  const c = await crossRetireCandidate(patientId, keepType, caseTypesBefore);
  if (!c || c.cost !== 0) return null;
  const w = await awaitingRequestsOnCase(c.caseId);
  //  عمليةُ «بلا معاينة» تحجب السحبَ أصلاً (في `retireAcrossPhysiotherapy`) — فلا سؤالَ عن شيءٍ لن يقع.
  if (w.noExam > 0 || w.examIds.length === 0) return null;
  return { dropType: c.dropType, pendingCount: w.examIds.length, episodeIds: w.examIds };
}

export async function retireAcrossPhysiotherapy(
  patientId: number,
  keepType: MedicalSpecialty,
  /** كلُّ أقسام المريض **قبل** تطبيق الوصفة — للسبب نفسِه في `retireSupersededCase`. */
  caseTypesBefore: string[],
  /**
   *  **الطلباتُ المنتظرة التي أكّد الطبيبُ أن تسجيلَها خطأ — بمعرّفاتها** (البند ١، ومراجعة Codex):
   *  شرطٌ لسحب قسمٍ عليه طلبٌ ينتظر، **ويجب أن تطابق ما على القسم الآن بعينه**. فطلبٌ فُتح أو
   *  تبدّل بين السؤال والجواب لم يُعرَض على الطبيب — فلا يُهدَم، ويبقى القسمُ ويُقال لماذا.
   */
  opts: { confirmedPendingEpisodeIds?: number[] | null } = {},
): Promise<{ switched: boolean; reason?: string }> {
  const c = await crossRetireCandidate(patientId, keepType, caseTypesBefore);
  if (!c) return { switched: false };
  const { dropType } = c;
  const row = { id: c.caseId, cost: c.cost };
  if ((row.cost || 0) !== 0) {
    return { switched: false, reason: "على القسم السابق كلفةٌ مسجَّلة — يُراجَع إدارياً" };
  }
  const waiting = await awaitingRequestsOnCase(row.id);
  if (waiting.noExam > 0) {
    return { switched: false, reason: "على القسم السابق عمليةٌ «بلا معاينة» مفتوحة" };
  }
  if (waiting.examIds.length > 0 && !sameIds(opts.confirmedPendingEpisodeIds, waiting.examIds)) {
    return {
      switched: false,
      reason: "على القسم السابق طلبُ جهازٍ ينتظر معاينته، ولم يُؤكَّد أن تسجيله خطأ",
    };
  }
  if (dropType === "physiotherapy") {
    const r = await db.execute(sql`
      SELECT 1 FROM visits WHERE patient_id = ${patientId} AND deleted_at IS NULL
      UNION ALL
      SELECT 1 FROM treatment_plans WHERE patient_id = ${patientId}
      LIMIT 1
    `);
    if ((r.rows ?? []).length > 0) {
      return { switched: false, reason: "للعلاج الطبيعي جلساتٌ أو خطّةُ علاجٍ مسجَّلة" };
    }
  }
  try {
    await storage.deleteCaseType(patientId, dropType as MedicalSpecialty, {
      reason: "قرارُ الطبيب في المعاينة: قسمٌ آخر غيرُ الذي سجّله الاستعلامات",
      //  **والفحصُ أعلاه يُعاد تحت قفل الحذف** — ما رآه الطبيبُ بعينه، أو لا شيءَ ينتظر.
      pendingGuard: { expectedExamEpisodeIds: waiting.examIds },
    });
    return { switched: true };
  } catch (err: any) {
    return { switched: false, reason: err?.message || "تعذّر استبدال القسم السابق" };
  }
}

/** كلُّ أقسام المريض كما هي الآن — الثلاثة. */
export async function allCaseTypes(patientId: number): Promise<string[]> {
  const rows = await db
    .select({ caseType: patientCases.caseType })
    .from(patientCases)
    .where(eq(patientCases.patientId, patientId));
  return rows.map((r) => r.caseType);
}

/** The patient's DEVICE case types (أطراف/مساند) as they stand right now. */
export async function deviceCaseTypes(patientId: number): Promise<string[]> {
  const rows = await db
    .select({ caseType: patientCases.caseType })
    .from(patientCases)
    .where(eq(patientCases.patientId, patientId));
  return rows
    .map((r) => r.caseType)
    .filter((t) => t === "prosthetic" || t === "medical_support");
}

/**
 * Replace an exam with a new version, keeping the old one.
 *
 * The whole transaction runs behind `app.allow_exam_edit`, the supervised door
 * the 028 trigger leaves open: the previous version is copied into
 * `medical_exam_revisions` FIRST, and only then is the live row replaced. If
 * anything fails the transaction rolls back and the record is untouched — there
 * is no window in which a version exists nowhere.
 */
export const EXAM_VERSION_CHANGED_TEXT = "عُدّلت المعاينة بعد فتحها (أجوبةٌ لـ Bionic AI أو تعديلٌ آخر) — أعد التحميل";
/** §4.hd — نسخةُ المعاينة تغيّرت بين القراءة والكتابة. */
export class ExamVersionChangedError extends Error {
  status = 409;
  code = "exam_version_changed";
  /** النسخةُ التي وُجدت تحت القفل — فالردُّ ٤٠٩ بالشكل نفسِه أينما وقع السباق (`currentVersion`). */
  constructor(public currentVersion?: number) { super(EXAM_VERSION_CHANGED_TEXT); this.name = "ExamVersionChangedError"; }
}

export async function reviseExam(
  examId: number,
  values: {
    caseType: MedicalSpecialty;
    prescription: Record<string, any>;
    deviceCost: number | null;
    proposedExpertUserId: number | null;
    chiefComplaint: string | null;
    clinicalFindings: string | null;
    diagnosis: string | null;
    plan: string | null;
    notes: string | null;
    /** `undefined` = لم يُرسَل فيبقى المخزَّن كما هو؛ قيمةٌ = يحلّ محلَّه (والسابقُ في النسخة المؤرشفة). */
    assessment?: Record<string, any> | null;
  },
  editor: { userId: number | null; userName: string },
  /**
   * **معاملةُ المُستدعي** — يمرّرها تصحيحُ السعر فيصير التنقيحُ والتزامنُ
   * والحدثُ معاملةً واحدة: تنجح معاً أو تسقط معاً. ومَن لا يمرّر شيئاً
   * يفتح معاملته كما كان — نفسُ نمط `createMaintenanceOrderWithVisit`.
   *
   * ولا نسخةَ ثانية من منطق النسخ: الجسمُ واحد، والفرقُ مَن يملك المعاملة.
   */
  opts?: { tx?: any; expectedVersion?: number },
): Promise<MedicalExam> {
  const body = async (tx: any) => {
    //  ختمُ ٠٢٨ يرفض أيّ تعديلٍ لم يفتح البابَ المراقَب — ويُفتَح داخل
    //  المعاملة العاملة أيّاً كان صاحبُها، فـ`SET LOCAL` نطاقُها المعاملة.
    await tx.execute(sql`SET LOCAL app.allow_exam_edit = 'on'`);

    //  §4.hd — الصفُّ مقفولٌ حتى آخر المعاملة، و`expectedVersion` (النسخةُ التي فُتح عليها التعديل أو قرأها الجوابُ) تطابق الحيّة أو ٤٠٩.
    const [current] = await tx.select().from(EX).where(eq(EX.id, examId)).for("update");
    if (!current) throw new Error("المعاينة غير موجودة");
    if (opts?.expectedVersion !== undefined && current.version !== opts.expectedVersion) throw new ExamVersionChangedError(current.version);

    // ══ A LINKED EXAM MAY NOT CHANGE SPECIALTY ═══════════════════════════
    // Below, `caseType` is rewritten and `caseId` re-resolved for the new
    // specialty — but `deviceEpisodeId` is not, and cannot be: it names ONE
    // physical device on ONE thread. Letting the type change would leave a
    // medical_support exam still pointing at a prosthetic episode, which is
    // not a stale field but a false clinical record — and the column carries
    // no foreign key (the 028 seal trigger forbids the SET NULL one needs),
    // so nothing downstream would catch it.
    //
    // Refused BEFORE the revision row is written and before any UPDATE, so a
    // rejected edit leaves no trace at all. And refused rather than repaired:
    // silently clearing the link, moving the exam to another episode, or
    // cancelling the device would each be this code guessing at a decision
    // that belongs to a human. The doctor cancels the wrong device request
    // and starts the right one.
    if (current.deviceEpisodeId !== null && values.caseType !== current.caseType) {
      throw new DeviceEpisodeError(
        "لا يمكن تغيير اختصاص معاينة مرتبطة بجهاز — ألغِ طلب الجهاز وابدأ الطلب الصحيح",
        409,
      );
    }

    await tx.insert(REV).values({
      examId: current.id,
      version: current.version,
      caseType: current.caseType,
      doctorId: current.doctorId,
      doctorName: current.doctorName,
      chiefComplaint: current.chiefComplaint,
      clinicalFindings: current.clinicalFindings,
      diagnosis: current.diagnosis,
      plan: current.plan,
      notes: current.notes,
      prescription: current.prescription,
      assessment: current.assessment ?? null,
      deviceCost: current.deviceCost,
      proposedExpertUserId: current.proposedExpertUserId,
      signedAt: current.signedAt,
      editedBy: editor.userId,
      editedByName: editor.userName,
    });

    // `caseId` is re-resolved for the (possibly new) specialty so a type change
    // does not leave the exam pointing at the case it used to belong to.
    const [caseRow] = await tx
      .select({ id: patientCases.id })
      .from(patientCases)
      .where(
        and(
          eq(patientCases.patientId, current.patientId),
          eq(patientCases.caseType, values.caseType),
        ),
      );

    const [updated] = await tx
      .update(EX)
      .set({
        caseType: values.caseType,
        caseId: caseRow?.id ?? current.caseId,
        prescription: values.prescription,
        ...(values.assessment !== undefined ? { assessment: values.assessment } : {}),
        deviceCost: values.deviceCost,
        proposedExpertUserId: values.proposedExpertUserId,
        chiefComplaint: values.chiefComplaint,
        clinicalFindings: values.clinicalFindings,
        diagnosis: values.diagnosis,
        plan: values.plan,
        notes: values.notes,
        version: current.version + 1,
        editedAt: new Date(),
        editedBy: editor.userId,
        editedByName: editor.userName,
      })
      .where(eq(EX.id, examId))
      .returning();

    // ══ **علاجٌ طبيعيّ صار جهازاً ⟵ «بانتظار الحسم»** (البند ١٠ — §4.ar) ═══
    //  التوقيعُ الجديد لمعاينة جهاز يفتح متابعتَه في معاملته (`createExam`).
    //  أمّا تعديلُ معاينةِ علاجٍ طبيعيّ إلى أطراف/مساند فكان يُضيف القسمَ
    //  ولا يفتح شيئاً — فيخرج المريضُ بلا بطاقةٍ في أيّ طابور. فالقاعدةُ
    //  هنا هي نفسُها بحرفها: `ensureFollowupForSignedExam` بحرّاسها (لا بعد
    //  تصنيعٍ أو تسليم، ولا تكرارَ لمتابعةٍ حيّة)، **وداخل نقطة حفظ** — فشلُها
    //  لا يُسقط تنقيحاً سريرياً. والمعاينةُ المرتبطة بحلقة لا تبلغ هذا:
    //  تغييرُ اختصاصها مردودٌ أعلاه.
    const wasDevice = current.caseType === "prosthetic" || current.caseType === "medical_support";
    const isDevice = values.caseType === "prosthetic" || values.caseType === "medical_support";
    if (!wasDevice && isDevice && current.deviceEpisodeId === null) {
      try {
        await tx.transaction(async (inner: any) => {
          await ensureFollowupForSignedExam(inner, {
            patientId: current.patientId,
            caseId: updated.caseId ?? null,
            deviceEpisodeId: null,
            medicalExamId: current.id,
            branchId: current.branchId ?? null,
            serviceType: values.caseType as "prosthetic" | "medical_support",
            deviceCost: values.deviceCost,
            proposedExpertUserId: values.proposedExpertUserId,
            actor: { userId: editor.userId, userName: editor.userName },
          });
        });
      } catch (err) {
        console.error("[medical] opening followup after physio→device revision failed:", err);
      }
    }

    return updated;
  };
  return opts?.tx ? await body(opts.tx) : await db.transaction(body);
}

/** Every superseded version of an exam, oldest first. */
export async function getRevisions(examIds: number[]): Promise<MedicalExamRevision[]> {
  if (examIds.length === 0) return [];
  return await db
    .select()
    .from(REV)
    .where(inArray(REV.examId, examIds))
    .orderBy(REV.examId, REV.version);
}

/**
 * Does a signed exam exist for (patient, specialty)?
 *
 * The workflow gate: an INITIAL-BUILD work order (تخصيص / بدء التصنيع) may not
 * be created before the doctor has examined the patient — on what basis would
 * an expert be assigned? Maintenance episodes are exempt: the device already
 * exists and was prescribed once.
 */
export async function hasSignedExam(
  patientId: number,
  caseType: MedicalSpecialty,
): Promise<boolean> {
  const [row] = await db
    .select({ id: EX.id })
    .from(EX)
    .where(and(eq(EX.patientId, patientId), eq(EX.caseType, caseType), activeExamDrizzle()))
    .limit(1);
  return !!row;
}

// ---- legacy exemption (owner's decision 2026-07-29) -------------------------
// Patients registered BEFORE the exam system went live were prescribed and
// fitted under the old workflow; holding their routine work hostage to a
// retroactive exam served no one — reception froze waiting for the doctor,
// and the doctor's worklist drowned in old files. "Legacy" is pinned to the
// moment migration 028 was applied in THIS database: deterministic, exact per
// environment, and a NEW patient can never age into the exemption. The doctor
// may still examine a legacy patient — the exemption removes the OBLIGATION,
// not the possibility.
let examActivationCache: Date | null | undefined;
export async function examSystemActivatedAt(): Promise<Date | null> {
  if (examActivationCache !== undefined) return examActivationCache;
  try {
    const r = await db.execute<{ applied_at: string | Date }>(sql`
      SELECT applied_at FROM _migrations WHERE name = '028_medical_exams' LIMIT 1
    `);
    const v = (r.rows ?? [])[0]?.applied_at;
    examActivationCache = v ? new Date(v) : null;
  } catch {
    examActivationCache = null;
  }
  return examActivationCache;
}

// ══ متى بدأت حقبةُ «مسار العملية»؟ (ترحيل ٠٦٥) ═══════════════════════════
//
// ── العطبُ الذي تغلقه ──────────────────────────────────────────────────
// «خيطُ اختصاصٍ مفتوحٌ بلا معاينة» كان يعني «ينتظر الطبيب». وكان ذلك صحيحاً
// يوم كان فتحُ الخيط **هو** طلبَ الجهاز. ثمّ صار الطلبُ حلقةً مستقلّة
// (`patient_device_episodes`) تُفتَح بمسارٍ صريح — فصار تسجيلُ المريض أو
// إضافةُ نوع حالةٍ له **قراراً هيكلياً بلا طلب**: لا جهازَ طُلب، ولا شيءَ
// ينتظره الطبيب. ومع ذلك بقي المريضُ يظهر «بانتظار معاينة» فور تسجيله،
// فامتلأ الطابورُ بمن لم يطلب شيئاً وفقدت الشارةُ معناها.
//
// ── ولا يُخمَّن الماضي ──────────────────────────────────────────────────
// وخيطٌ فُتح **قبل** هذه الحقبة لم يكن يملك أن يفتح حلقةً أصلاً، فغيابُها
// عنه لا يقول «لم يُطلَب شيء» — يقول «لم يكن هناك ما يُطلَب به». فيبقى
// على قاعدته القديمة حرفاً بحرف.
//
// والحدُّ الفاصل **واقعةٌ قائمة لا علمٌ جديد**: لحظةُ تطبيق الترحيل في هذه
// القاعدة بعينها — نفسُ مصدر `examSystemActivatedAt` ونفسُ حراسته.
let servicePathEraCache: Date | null | undefined;

export async function servicePathEraStartedAt(): Promise<Date | null> {
  if (servicePathEraCache !== undefined) return servicePathEraCache;
  try {
    const r = await db.execute<{ applied_at: string | Date }>(sql`
      SELECT applied_at FROM _migrations
       WHERE name = '065_service_path_and_prior_history' LIMIT 1
    `);
    const v = (r.rows ?? [])[0]?.applied_at;
    servicePathEraCache = v ? new Date(v) : null;
  } catch {
    servicePathEraCache = null;
  }
  return servicePathEraCache;
}

/**
 * **معاينةُ العلاج الطبيعي إلزاميةٌ للجديد — والدفعُ لا ينتظرها** (البند ١٧، قرارُ المالك ٢٠٢٦-١٠-٠٢، §4.bi).
 * «المعاينة إجبارية مثل الأطراف والمساند، لكن الدفع لا يشترط إتمام المعاينة». فمريضُ علاجٍ طبيعيّ جديد ينتظر
 * الطبيبَ في الشاشات الثلاث (سجلّ المرضى · ملفّ المريض · «معايناتي») حتى تُكتب معاينتُه، ولا يُمنَع شيءٌ قبلها.
 * **وكلُّ قسمِ علاجٍ طبيعيّ أُنشئ قبل بداية يوم ٢٠٢٦-١٠-٠٢ ببغداد مُعفى** («يُعفى السجلُّ كلُّه ونبدأ غداً يوماً جديداً»):
 * يبقى في القائمة الاختيارية (يجوز أن تُكتب له) لا في الطابور.
 */
export const PHYSIO_EXAM_MANDATORY_FROM = new Date("2026-10-01T21:00:00.000Z");
function physioExamExemptSql() {
  return sql`(pc.case_type = 'physiotherapy' AND pc.created_at < ${PHYSIO_EXAM_MANDATORY_FROM})`;
}

/**
 * **قسمُ العلاج الطبيعيّ الذي أرجعه الطبيبُ للاستعلامات** (§4.gu — قرارُ المالك ٢٠٢٦-١١-٢٢).
 *
 * مريضُ علاجٍ طبيعيّ جديد ينتظر الطبيبَ **بلا طلبٍ قطّ** (القاعدةُ «③» — البند ١٧): قسمٌ نشط بلا معاينة. فإن أرجعه الطبيبُ
 * («إرجاع للاستعلامات») كُتب له طلبٌ مُرجَعٌ عارٍ (`decision = 'return_to_reception'`)، **وهذا الطلبُ يُطفئ القاعدةَ ③ للقسم**
 * في المواضع الثلاثة معاً (الشارةُ · «معايناتي» · بطاقةُ المريض) — ولو ألغاه الاستعلاماتُ بعدها (الإلغاءُ يُبقي قرارَ الطبيب).
 * **ولا يعود إلّا بطلبٍ صريح** («طلب معاينة جديدة» — القاعدةُ «②») **أو بفتح القسم من إغلاقه** (عودةٌ للخدمة). والطلبُ الملغى
 * بلا إرجاع (`decision` فارغ) لا يُطفئ شيئاً.
 */
export function physioReturnedToReceptionSql() {
  return sql`(pc.case_type = 'physiotherapy' AND EXISTS (
    SELECT 1 FROM medical_review_requests rw
     WHERE rw.patient_id = pc.patient_id AND rw.service_type = pc.case_type
       AND rw.device_episode_id IS NULL
       AND rw.decision = 'return_to_reception'
       AND rw.status IN ('returned', 'cancelled')
       --  **وفي فترة القسم الحاليّة وحدها** (مراجعةُ ما بعد البناء): قسمٌ أُغلق ثمّ فُتح لعودة المريض لخدمة («خدمة أخرى» ·
       --  «إضافة نوع حالة» · تسعيرُ جلسات — كلُّها «ensureCaseTx») يدخل الطابورَ من جديد، فإرجاعٌ قبل الفتح لا يُطفئه بعده.
       --  وكلُّ فتحٍ يكتب سطرَ تدقيقه («reopenClosedCaseAuditedTx» — §4.ar البند 3)، وقسمٌ حُذف ثمّ أُنشئ له «created_at» جديد.
       AND GREATEST(rw.created_at, rw.decided_at) >= GREATEST(pc.created_at, COALESCE((
         SELECT MAX(al.created_at) FROM audit_log al
          WHERE al.entity_type = 'patient_case' AND al.entity_id = pc.id
            AND al.new_values LIKE '%"status":"active"%'), pc.created_at))))`;
}

/**
 * **خيطٌ بلا حلقةٍ إطلاقاً — أيُقرأ «ينتظر معاينة»؟**
 *
 * `TRUE` فقط لمن تبقى القاعدةُ القديمة سارية عليه:
 * - **العلاجُ الطبيعي** — لا حلقاتِ أجهزةٍ له أصلاً، فمسارُه لم يتغيّر بحرف.
 * - **خيطُ أجهزةٍ سابقٌ للحقبة** — لم يكن يملك أن يفتح حلقة.
 *
 * وخيطُ أجهزةٍ **وُلد بعدها بلا حلقة** = تسجيلٌ أو إضافةُ نوعٍ لم يتبعها
 * طلب ⟶ لا ينتظر أحداً. وبلا حقبةٍ معروفة (قاعدةٌ بلا سجلّ ترحيل) تبقى
 * القاعدةُ القديمة كما هي — **ولا يُضيَّق شيءٌ على شكٍّ**.
 */
function preServicePathThreadSql(era: Date | null) {
  if (!era) return sql`TRUE`;
  return sql`(pc.case_type = 'physiotherapy' OR pc.created_at < ${era})`;
}

export async function isLegacyPatient(patientId: number): Promise<boolean> {
  const [p] = await db
    .select({ createdAt: patients.createdAt, classification: patients.patientClassification })
    .from(patients)
    .where(eq(patients.id, patientId));
  if (!p) return false;
  // Reception's own classification counts too: a returning patient whose
  // paper file is years old often gets his SYSTEM file created today —
  // createdAt alone would wrongly treat him as new (caught by the owner on
  // patient نعمه, classified "مريض قديم" but registered hours after go-live).
  if (p.classification === "past") return true;
  const activated = await examSystemActivatedAt();
  if (!activated) return false;
  return !!p.createdAt && p.createdAt < activated;
}

/** The newest signed exam's proposed device price, or null when unset. */
export async function latestDeviceCost(
  patientId: number,
  caseType: MedicalSpecialty,
): Promise<number | null> {
  const [exam] = await db
    .select({ deviceCost: EX.deviceCost })
    .from(EX)
    .where(and(eq(EX.patientId, patientId), eq(EX.caseType, caseType), activeExamDrizzle()))
    .orderBy(desc(EX.signedAt), desc(EX.id))
    .limit(1);
  return typeof exam?.deviceCost === "number" && exam.deviceCost > 0 ? exam.deviceCost : null;
}

/**
 * The newest signed exam's non-empty device specs for (patient, specialty).
 *
 * Read by the تخصيص endpoint so the doctor's signed specification always wins
 * over whatever the request body carries: reception may FILL fields the doctor
 * left blank, but may not rewrite the ones the doctor decided.
 */
export async function prescribedSpecs(
  patientId: number,
  caseType: MedicalSpecialty,
): Promise<Record<string, string>> {
  const [exam] = await db
    .select({ prescription: EX.prescription })
    .from(EX)
    .where(and(eq(EX.patientId, patientId), eq(EX.caseType, caseType), activeExamDrizzle()))
    .orderBy(desc(EX.signedAt), desc(EX.id))
    .limit(1);
  const rx = exam?.prescription;
  if (!rx || typeof rx !== "object") return {};
  const fields = caseType === "prosthetic" ? PROSTHETIC_SPECS : SUPPORT_SPECS;
  const out: Record<string, string> = {};
  for (const f of fields) {
    const v = rxSpecValue(rx as Record<string, unknown>, f.key);
    if (v) out[f.key] = v;
  }
  return out;
}

/** Resolve the patient's case row for a specialty, so the exam can point at it. */
export async function findCaseFor(
  patientId: number,
  caseType: MedicalSpecialty,
): Promise<{ id: number; branchId: number | null } | null> {
  const [row] = await db
    .select({ id: patientCases.id, branchId: patientCases.branchId })
    .from(patientCases)
    .where(and(eq(patientCases.patientId, patientId), eq(patientCases.caseType, caseType)));
  return row ?? null;
}

/**
 * The "بانتظار معاينة" signal: every ACTIVE case that has no exam yet.
 *
 * One row per (patient, specialty), so a patient in two departments can be
 * waiting on the prosthetics doctor while the physiotherapy side is already
 * seen. Scoped by branch for non-admins; `branchIds === null` means admin/all.
 */
/**
 * **شاراتُ سجلّ المرضى تتبع الملفَّ لا فرعَ الصفّ** (قرارُ المالك: «إتاحةُ المريض لفرعٍ تجعله كالفرع الأصليّ تماماً»).
 * مريضٌ مُتاحٌ لذي قار يُرى فيها بشاراته كما يراها فرعُ تسجيله والمسؤول. **للشارات وحدها** (`/api/medical/pending`):
 * عدُّ التقارير وطابورُ الطبيب يبقيان بفرع الصفّ، فلا يُعدّ مريضٌ في فرعين ولا ينتقل طابور.
 */
function withSharedAccess(scoped: SQL, branchIds: number[] | null, viaAccess: boolean): SQL {
  if (!viaAccess || branchIds === null || branchIds.length === 0) return scoped;
  return sql`(${scoped} OR ${branchOrPatientAccessSql(branchIds, null, "p.id")})`;
}

export async function getPendingExams(
  branchIds: number[] | null,
  /**
   * `false` (default) → the MANDATORY queue: new patients only.
   * `true` → the OPTIONAL list: exam-exempt legacy patients who still have an
   * un-examined active case. They carry no amber badge and no obligation, but
   * a doctor must still be able to open «كتابة معاينة» for them from the
   * registry — the exemption lifted the requirement, not the possibility.
   */
  legacyOnly = false,
  viaAccess = false,
): Promise<{ patientId: number; caseType: string }[]> {
  const scopedRow =
    branchIds === null
      ? sql`TRUE`
      : branchIds.length === 0
        ? sql`FALSE`
        : (() => {
            //  **وفرعُ الشارة فرعُ قائمة الطبيب** (§4.ar البند ١١): طلبُ جهازٍ نُقلت مسؤوليتُه إلى فرعٍ آخر يظهر
            //  عند طبيب ذلك الفرع (`getWorklist`: `COALESCE(ep.branch_id, pc.branch_id, p.branch_id)`)، وكانت الشارةُ
            //  تبقى في سجلّ الفرع القديم. فطلبٌ ينتظر يُقاس بفرعه، وما عداه بفرع القسم فالمريض.
            const inList = sql.join(branchIds.map((id) => sql`${id}`), sql`, `);
            return sql`(
              EXISTS (SELECT 1 FROM patient_device_episodes eb
                       WHERE eb.case_id = pc.id AND eb.status = 'awaiting_exam'
                         AND eb.service_path IS DISTINCT FROM 'no_exam'
                         AND COALESCE(eb.branch_id, pc.branch_id, p.branch_id) IN (${inList}))
              OR (NOT EXISTS (SELECT 1 FROM patient_device_episodes eb
                               WHERE eb.case_id = pc.id AND eb.status = 'awaiting_exam'
                                 AND eb.service_path IS DISTINCT FROM 'no_exam')
                  AND COALESCE(pc.branch_id, p.branch_id) IN (${inList}))
            )`;
          })();

  const scoped = withSharedAccess(scopedRow, branchIds, viaAccess);

  // Legacy patients are exempt from the exam requirement, so they never
  // appear as "waiting" — the amber badges and the doctor's queue stay clean
  // for genuinely new patients. Legacy = registered before go-live OR
  // classified «مريض قديم» by reception (same rule as isLegacyPatient).
  const activated = await examSystemActivatedAt();
  const isLegacy = activated
    ? sql`(p.created_at < ${activated} OR COALESCE(p.patient_classification, '') = 'past')`
    : sql`COALESCE(p.patient_classification, '') = 'past'`;
  // PHYSIOTHERAPY (owner, 2026-08-01): reception registers, prices and runs the
  // whole course on its own — nothing is ever BLOCKED waiting for the exam.
  // Until 2026-10-02 the exam was optional too (no amber badge); see below.
  //  **ومن ٢٠٢٦-١٠-٠٢ صار إلزامياً للجديد** (البند ١٧ أعلاه) — والقديمُ وحده مُعفى.
  const isExempt = sql`(${isLegacy} OR ${physioExamExemptSql()})`;

  // ══ A NEW DEVICE IS ALWAYS WAITING ═══════════════════════════════════
  // An open episode still `awaiting_exam` means the patient asked for a
  // device NOW. Nothing about his past excuses that exam: not an exam from
  // two years ago, not a device already delivered, not «مريض قديم», not a
  // pre-go-live file. The legacy exemption forgave the RETROACTIVE exam for
  // devices fitted under the old workflow — it cannot forgive one for a
  // device requested today, or the doctor would be asked to approve
  // manufacturing he never looked at.
  //  ══ **إلّا ما قيل صراحةً إنه لا يحتاجها** (ترحيل ٠٦٥) ══════════════
  //  الجملةُ أعلاه بقيت صحيحة: طلبٌ جديد لا يعفيه ماضي صاحبه. لكنّ سؤالاً
  //  جديداً صار يُطرَح على **الطلب نفسِه** عند فتحه: «أتحتاج هذه العملية
  //  معاينةَ طبيب؟». فمَن أجاب «لا» لا يُساق إلى طابور الطبيب — ليس لأن
  //  المريض قديم، بل لأن **هذه العملية بعينها** قيل إنها لا تحتاجه.
  //
  //  و`IS DISTINCT FROM` لا `<>`: حلقةُ ما قبل ٠٦٥ تحمل `NULL` (لم تُسأل)،
  //  و`<>` كانت ستُقيَّم `NULL` فتُسقطها من الطابور — أي تُعفي بصمتٍ ما لم
  //  يُعفِه أحد. فالغيابُ يُقرأ «تنتظر» تماماً كما كان قبل هذه المرحلة.
  const awaitingEpisode = sql`EXISTS (
    SELECT 1 FROM patient_device_episodes e
     WHERE e.case_id = pc.id AND e.status = 'awaiting_exam'
       AND e.service_path IS DISTINCT FROM 'no_exam')`;
  // The old path stays EXACTLY as it was, but only for threads that carry no
  // episode at all. A thread whose episodes are all delivered/cancelled is
  // settled: its devices were handled, and it must not drag the patient back
  // into the queue.
  const noEpisodes = sql`NOT EXISTS (
    SELECT 1 FROM patient_device_episodes e WHERE e.case_id = pc.id)`;
  const neverExamined = sql`NOT EXISTS (
    SELECT 1 FROM medical_exams me
     WHERE me.patient_id = pc.patient_id AND me.case_type = pc.case_type
       AND ${activeExamSql("me")})`;

  // ══ المنتظِرُ معاينةً كاملة من المراجعة (ترحيل ٠٥٥) ══════════════════
  // بابان يلتقيان هنا: ما **أرسله الاستقبال كاملاً** من أوّله (جهازٌ جديد،
  // تغيّرٌ سريري)، وما **أحاله الطبيب** بعد نظرةٍ سريعة. وكلاهما يُلزِم مهما
  // كان تصنيفُ المريض أو تاريخُه — لا «مريض قديم» ولا معاينةٌ قديمة تُسقطه.
  //
  // والخروج بتوقيع معاينةٍ **بعد** لحظة الطلب: `COALESCE` يختار لحظةَ
  // الإحالة إن وُجدت وإلّا لحظةَ الإنشاء. فمعاينةٌ **سابقة** لا تكتم طلباً
  // لاحقاً — وهذا هو الثابت الذي جاء الشرط ليحرسه.
  const awaitingExamReview = sql`EXISTS (
    SELECT 1 FROM medical_review_requests r
     WHERE r.patient_id = pc.patient_id
       AND r.service_type = pc.case_type
       AND (r.status = 'escalated'
            OR (r.status = 'pending' AND r.requested_path = 'full'))
       -- **بهويّة الجهاز** (المرحلة الأولى): المرساةُ المنتظرة تُحتسَب عبر
       -- حلقتها أعلاه؛ وهنا الطلبُ على مستوى الاختصاص وحده — لا مرساةً ملغاة.
       AND ${specialtyLevelRequestSql("r")}
       AND NOT EXISTS (
         SELECT 1 FROM medical_exams me2
          WHERE me2.patient_id = r.patient_id
            AND me2.case_type = r.service_type
            AND me2.created_at >= COALESCE(r.decided_at, r.created_at)
            AND ${activeExamSql("me2")}))`;
  //  **وتسجيلُ المريض وحده لا يعني انتظاراً** (أعلاه): خيطُ أجهزةٍ وُلد في
  //  حقبة المسار بلا حلقةٍ قطّ لم يُطلَب فيه جهاز. والقائمةُ **الاختيارية**
  //  لا تُضيَّق بهذا: هي «يجوز أن تُكتَب» لا «تنتظر»، وسحبُ إمكانيةٍ من
  //  الطبيب ليس ما يُصلحه هذا التغيير.
  const preServicePath = preServicePathThreadSql(await servicePathEraStartedAt());
  const legacyPath = legacyOnly
    ? sql`(${noEpisodes} AND ${isExempt} AND ${neverExamined})`
    : sql`(${noEpisodes} AND NOT ${isExempt} AND ${neverExamined} AND ${preServicePath} AND NOT ${physioReturnedToReceptionSql()})`;
  // The optional list is for the exempt only; a mandatory awaiting-exam
  // episode belongs in the amber queue, never in the quiet one.
  //  والمنتظِرُ معاينةً كاملة يقع في الطابور الإلزامي دائماً — لا في الهادئة.
  const filter = legacyOnly
    ? sql`(${legacyPath} AND NOT ${awaitingExamReview})`
    : sql`(${awaitingEpisode} OR ${awaitingExamReview} OR ${legacyPath})`;

  const rows = await db.execute<{ patient_id: number; case_type: string }>(sql`
    SELECT pc.patient_id, pc.case_type
    FROM patient_cases pc
    JOIN patients p ON p.id = pc.patient_id
    WHERE pc.status = 'active'
      -- **والمحذوفُ يخرج من كلّ طابور** (ترحيل 068).
      AND p.deleted_at IS NULL
      AND ${scoped}
      AND ${filter}
  `);

  return (rows.rows ?? []).map((r) => ({
    patientId: Number(r.patient_id),
    caseType: String(r.case_type),
  }));
}

/**
 * **قسمُ جهازٍ لم يُحدَّد سببُ حضوره** (واقعةُ سامان خليل ابراهيم، ٢٠٢٦-٠٩-٢٧).
 *
 * بعد تسجيل مريض أطرافٍ أو مساند تُطرَح «ما سبب حضور المريض اليوم؟» مرّةً واحدة، واختيارُها هو ما يُنشئ طلبَ
 * الجهاز (معاينة · بيع جزء · صيانة). وإغلاقُها بلا اختيار كان يُبقي القسمَ **بلا أيّ طلب** — فلا يظهر عند الطبيب
 * ولا في أيّ طابور، ولا أثرَ يدلّ عليه. فهذه القائمةُ تجعله مرئيّاً حتى يُختار السبب.
 *
 * الشرطُ: قسمُ أطرافٍ أو مساند **نشط**، أُنشئ **بعد بدء عهد «مسار العملية»** (ما قبله يمرّ من المسار القديم ولا يُسأل)،
 * **بلا أيّ طلبِ جهاز**، ولا طلبِ معاينةٍ معلَّق، ولا معاينةٍ فعّالة، والمريضُ ليس في السلّة.
 *
 * **ولا أمرَ عملٍ لخدمته** (واقعةُ دموع جاسم عطية، ٢٠٢٦-٠٩-٣٠): صيانةُ «جهازٍ قديمٍ غير مسجَّل» تفتح أمرَ صيانةٍ **بلا
 * حلقة**، فبقيت الشارةُ بعد صيانتين. وأمرُ العمل — أيّاً كان غرضُه، ما لم يُلغَ — جوابٌ عن «سبب الحضور» كالحلقة تماماً.
 *
 * **ولا زيارةَ على القسم** (٢٠٢٦-٠٩-٣٠): «متابعة أو تعديل على جهاز قائم» تكتب زيارةً وطلبَ مراجعة — والطلبُ يُحسَم فتعود
 * الشارةُ لو كان وحده الجواب. والزيارةُ نفسُها واقعةٌ لا تزول، فهي الجواب.
 */
export async function getUnroutedDeviceCases(
  branchIds: number[] | null,
  viaAccess = false,
): Promise<{ patientId: number; caseType: string }[]> {
  const era = await servicePathEraStartedAt();
  if (!era) return [];
  const scoped = withSharedAccess(
    branchIds === null
      ? sql`TRUE`
      : branchIds.length === 0
        ? sql`FALSE`
        : sql`COALESCE(pc.branch_id, p.branch_id) IN (${sql.join(branchIds.map((id) => sql`${id}`), sql`, `)})`,
    branchIds, viaAccess);
  const rows = await db.execute<{ patient_id: number; case_type: string }>(sql`
    SELECT pc.patient_id, pc.case_type
      FROM patient_cases pc
      JOIN patients p ON p.id = pc.patient_id
     WHERE pc.status = 'active'
       AND pc.case_type IN ('prosthetic', 'medical_support')
       AND pc.created_at >= ${era}
       AND p.deleted_at IS NULL
       AND ${scoped}
       AND NOT EXISTS (SELECT 1 FROM patient_device_episodes e WHERE e.case_id = pc.id)
       AND NOT EXISTS (SELECT 1 FROM prosthetic_work_orders wo
                        WHERE wo.patient_id = pc.patient_id AND wo.service_type = pc.case_type
                          AND wo.status <> 'cancelled')
       --  «متابعة أو تعديل على جهاز قائم» (فصلُ الزرّين، 4.av): زيارةٌ **تحمل طلبَ مراجعة** — أيّاً كان قرارُ الطبيب
       --  بعدها. ولا تُعدّ زيارةٌ بلا طلب: زيارةُ أمر الصيانة تبقى بعد إلغائه، فتُطفئ العلامةَ عن أمرٍ لم يعد قائماً.
       AND NOT EXISTS (SELECT 1 FROM visits v
                         JOIN medical_review_requests vr ON vr.visit_id = v.id
                        WHERE v.case_id = pc.id AND v.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM medical_review_requests r
                        WHERE r.patient_id = pc.patient_id AND r.service_type = pc.case_type
                          AND r.status IN ('pending', 'escalated'))
       AND NOT EXISTS (SELECT 1 FROM medical_exams me
                        WHERE me.patient_id = pc.patient_id AND me.case_type = pc.case_type
                          AND ${activeExamSql("me")})
  `);
  return (rows.rows ?? []).map((r) => ({ patientId: Number(r.patient_id), caseType: String(r.case_type) }));
}

/**
 * The positive counterpart: specialties the doctor has already DECIDED, so the
 * registry can say "تم تحديد مسند" rather than merely dropping the amber chip.
 * Reception reads this as their cue to assign an expert and take payment.
 *
 * Scoped by the exam's own branch, since that is where the exam was signed.
 */
export async function getDecidedExams(
  branchIds: number[] | null,
  viaAccess = false,
): Promise<{ patientId: number; caseType: string }[]> {
  const scoped = withSharedAccess(
    branchIds === null
      ? sql`TRUE`
      : branchIds.length === 0
        ? sql`FALSE`
        : sql`COALESCE(me.branch_id, p.branch_id) IN (${sql.join(
            branchIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
    branchIds, viaAccess);

  // ══ "تم تحديد" must describe the device in hand ══════════════════════
  // Reception reads this badge as its cue to assign an expert and take money,
  // so it must answer for the CURRENT device — never for a previous one.
  //
  // Once a thread has entered the episode-aware flow, the episodes are the
  // whole truth: `examined` means decided, and anything else — awaiting,
  // in manufacturing, cancelled, delivered — does not. A cancelled request
  // whose exam still sits in the table must NOT keep telling reception to
  // collect payment for a device nobody is building.
  //
  // The marker for "this thread entered the new flow" is an exam actually
  // LINKED to one of its episodes — not the mere existence of an episode.
  // Migration 050 created 102 historical episodes and deliberately linked no
  // exams to them; treating those as new-flow threads would strip the badge
  // from devices delivered years ago. So a thread with episodes but no
  // linked exam keeps the old signal exactly as it was.
  const episodeAware = sql`EXISTS (
    SELECT 1 FROM medical_exams m2
      JOIN patient_device_episodes e2 ON e2.id = m2.device_episode_id
     WHERE e2.case_id = pc.id AND ${activeExamSql("m2")})`;
  //  ══ **و«لم يشترِ» يُطفئها** (§4.ar البند ١٩) ══════════════════════════
  //  «لم يشترِ» يغلق المتابعةَ ويُبقي الحلقةَ `examined` — فكانت الشارةُ تقول
  //  «خصّص واقبض» عن مريضٍ رفض، و«تخصيص» نفسُه يُردّ عليه
  //  (`purchaseGovernedByFollowup`: آخرُ متابعةٍ ليست `converted`). فالشرطُ
  //  هنا **قاعدتُها بحرفها**: آخرُ متابعةٍ للحلقة — أو للخدمة بلا حلقة — ليست
  //  `closed_without_purchase`. و«إلغاء الحسم» أو معاينةٌ جديدة تُعيدها.
  const lastFollowupDeclined = (episodeIdExpr: SQL | null) => episodeIdExpr === null
    ? sql`COALESCE((SELECT f.status FROM post_exam_followups f
                     WHERE f.patient_id = me.patient_id AND f.service_type = me.case_type
                       AND f.device_episode_id IS NULL
                     ORDER BY f.id DESC LIMIT 1), '') = 'closed_without_purchase'`
    : sql`COALESCE((SELECT f.status FROM post_exam_followups f
                     WHERE f.device_episode_id = ${episodeIdExpr}
                     ORDER BY f.id DESC LIMIT 1), '') = 'closed_without_purchase'`;
  const openExamined = sql`EXISTS (
    SELECT 1 FROM patient_device_episodes e
     WHERE e.case_id = pc.id AND e.status = 'examined'
       AND NOT ${lastFollowupDeclined(sql`e.id`)})`;
  const noOpenEpisode = sql`NOT EXISTS (
    SELECT 1 FROM patient_device_episodes e
     WHERE e.case_id = pc.id AND e.status NOT IN ('delivered', 'cancelled'))`;

  const rows = await db.execute<{ patient_id: number; case_type: string }>(sql`
    SELECT DISTINCT me.patient_id, me.case_type
    FROM medical_exams me
    JOIN patients p ON p.id = me.patient_id
    LEFT JOIN patient_cases pc
      ON pc.patient_id = me.patient_id AND pc.case_type = me.case_type
    WHERE p.deleted_at IS NULL
      AND ${scoped}
      AND ${activeExamSql("me")}
      AND (
        ${openExamined}
        OR (${noOpenEpisode} AND NOT ${episodeAware} AND NOT ${lastFollowupDeclined(null)})
      )
      --  ══ **والعلاجُ الطبيعيّ: لا «تم تحديد» بعد الشراء ولا لقسمٍ مغلق** ══
      --  ملاحظةُ المالك 2026-12-03 (أزرارٌ لا تناسب حالةَ المريض): الشارةُ تقول
      --  «يمكن إسناد الخبير والقبض» — فمريضٌ اشترى جلساتِه بعد المعاينة، أو أُغلق
      --  قسمُه، لا يُدعى إلى القبض ثانيةً. والشراءُ بقاعدة أهليّة البوابة نفسِها
      --  (جلساتٌ مدفوعة لا هدية — patient_portal/eligibility.ts) بعد توقيع المعاينة.
      --  والأجهزةُ والموروثُ كما كانا حرفاً.
      AND NOT (me.case_type = 'physiotherapy' AND (
        (pc.id IS NOT NULL AND pc.status <> 'active')
        OR EXISTS (SELECT 1 FROM payments pay
                    WHERE pay.patient_id = me.patient_id
                      AND COALESCE(pay.session_count, 0) > 0
                      AND COALESCE(pay.is_free_sessions, false) = false
                      AND pay.amount > 0
                      AND pay.date >= me.signed_at)))
  `);

  return (rows.rows ?? []).map((r) => ({
    patientId: Number(r.patient_id),
    caseType: String(r.case_type),
  }));
}

export interface WorklistRow {
  patientId: number;
  patientName: string;
  phone: string | null;
  /** الرمز العلني الدائم — الطبيب يبحث برمزٍ كما يبحث باسم. */
  patientCode: string | null;
  /** رموزُ ملفّاتٍ دُمجت في هذا الملفّ — تُرفَق في النقطة دفعةً واحدة. */
  aliasCodes?: string[];
  branchId: number | null;
  branchName: string | null;
  caseType: string;
  waitingSince: string | null;
  /**
   * **هويّةُ الجهاز المنتظر** (تدقيق ٢٠٢٦-٠٩-١٢): صفٌّ لكلّ حلقةٍ منتظرة،
   * يحمل معرّفَها ليصل التوقيعُ إليها بعينها. و`null` لصفٍّ بلا حلقة —
   * طلبُ مراجعةٍ عارٍ أو خيطٌ موروث بلا جهاز.
   */
  episodeId: number | null;
  /** ما طُلب على تلك الحلقة (`full_device` أو جزء) — للعرض. */
  requestedItem: string | null;
  /** أجزاءُ الطلب الإضافيّة (§4.ct) — للعرض. */
  extraComponents: string[];
  /** ترتيبُ الجهاز في خيطه (#١، #٢…) — للعرض. */
  sequenceNumber: number | null;
}

/**
 * The doctor's own queue: active cases with no exam yet, restricted to the
 * specialties THEY may sign for, oldest wait first.
 *
 * This is the difference between a registry and a worklist — the registry
 * answers "who are our patients", this answers "who is waiting on me". Filtered
 * server-side by specialty so a physiotherapy doctor is never shown a
 * prosthetics case they cannot act on.
 */
export async function getWorklist(
  specialties: MedicalSpecialty[],
  branchIds: number[] | null,
  /**
   * **مريضٌ واحد** (٢٠٢٦-١٢-٠٦، §4.jc): «هل هذا المريضُ في «معايناتي» الآن؟» — بالقاعدة نفسِها حرفاً لا بنسخةٍ ثانية،
   * فحارسُ البيع أثناء انتظار المعاينة (`server/medical/pending_exam_sale_block.ts`) لا يختلف عن القائمة أبداً.
   */
  opts: { patientId?: number } = {},
): Promise<WorklistRow[]> {
  if (specialties.length === 0) return [];
  const onePatient = typeof opts.patientId === "number"
    ? sql`pc.patient_id = ${opts.patientId}` : sql`TRUE`;

  //  ══ **ونطاقُ الفرع بفرع الحلقة حين توجد** (٢٠٢٦-٠٩-١٤) ═══════════════
  //  الجهازُ عملٌ له فرعُه: نقلُ مسؤولية العملية إلى فرعٍ آخر (ترحيل ٠٨٠)
  //  ينقل `ep.branch_id`، فيصير الجهازُ في طابور طبيب ذلك الفرع ويخرج من
  //  طابور الأوّل — وهو معنى «نقل المسؤولية» حرفياً.
  //
  //  **والإتاحةُ وحدها لا تنقل طابوراً**: صفُّ `patient_branch_access` لا
  //  يحرّك `ep.branch_id`، فملفٌّ أُتيح لفرعٍ بلا نقلِ مسؤولية يبقى عملُه
  //  حيث هو — **ولا يُقرأ `patient_branch_access` هنا إطلاقاً**.
  //
  //  **والصفُّ بلا حلقة بفرع طلبه** (٢٠٢٦-١١-١٧): `rq.branch_id` — آخرُ طلبٍ على مستوى الاختصاص — ثمّ فرعُ الحالة ثمّ
  //  التسجيل كما كان. فـ«طلب معاينة جديدة» من فرعٍ أُتيح له الملفّ يذهب إلى طابوره.
  //  (وخريطتا الانتظار على قاعدتهما — هذا طابورُ العمل وحده.)
  const scoped =
    branchIds === null
      ? sql`TRUE`
      : branchIds.length === 0
        ? sql`FALSE`
        : sql`COALESCE(ep.branch_id, rq.branch_id, pc.branch_id, p.branch_id) IN (${sql.join(
            branchIds.map((id) => sql`${id}`),
            sql`, `,
          )})`;

  // Legacy patients never enter the doctor's queue (same rule as the pending
  // maps): the worklist is for genuinely new patients only.
  const activatedWl = await examSystemActivatedAt();
  const notLegacyWl = activatedWl
    ? sql`(p.created_at >= ${activatedWl} AND COALESCE(p.patient_classification, '') <> 'past')`
    : sql`COALESCE(p.patient_classification, '') <> 'past'`;

  const rows = await db.execute<{
    patient_id: number;
    patient_name: string;
    phone: string | null;
    patient_code: string | null;
    branch_id: number | null;
    branch_name: string | null;
    case_type: string;
    waiting_since: string | null;
    episode_id: number | null;
    requested_item: string | null;
    extra_components: string[] | null;
    sequence_number: number | null;
  }>(sql`
    SELECT pc.patient_id, p.name AS patient_name, p.phone, p.patient_code,
           -- **ورقمُ الفرع واسمُه من فرع الحلقة حين توجد** — الصفُّ يقول
           -- مَن يملك هذا العمل الآن لا أين سُجّل المريضُ يوماً. والصفُّ بلا
           -- حلقة يبقى على فرع الحالة ثمّ التسجيل كما كان.
           -- **والصفُّ بلا حلقة بفرع طلبه** (طلبُ المالك 2026-11-17): ملفُّ ذي قار أُتيح لبغداد وطلبت بغدادُ المعاينة ⟵ «بغداد»
           -- لا فرعُ القسم — والطلبُ يحفظ فرعَه (createReviewRequestTx). والنطاقُ بالقاعدة نفسِها فيراه أخصائيُّ الفرع الطالب.
           COALESCE(ep.branch_id, rq.branch_id, pc.branch_id, p.branch_id) AS branch_id,
           b.name AS branch_name,
           pc.case_type,
           -- **منذ متى ينتظر الطبيبَ** = آخرُ دخولٍ إلى الطابور (ترحيل 077):
           -- «عاد للشراء» اليوم ينتظر منذ اليوم لا منذ فتح الطلب قبل شهرين.
           -- والصفُّ السابق للترحيل (awaiting_since NULL) يُقرأ بتاريخ فتح
           -- الطلب كما كان، والخيطُ بلا حلقة بتاريخ إنشائه.
           -- **والصفُّ بلا حلقة يدخله طلبٌ عارٍ بتاريخ الطلب** (§4.el): «طلب معاينة جديدة» للعلاج الطبيعي كان يأخذ تاريخَ
           -- فتح القسم قبل شهر، فيهبط آخرَ «الأحدث أولاً» ويُحسب غائباً عن القائمة. والطلبُ نفسُه شرطُ الإدراج أدناه.
           -- **وآخرُ دخولٍ للطلب لا أوّلُه** (من مراجعة Codex على #660): إلغاءُ المعاينة يعيد طلبَها منتظراً ويكتب updated_at
           -- وحده (cancel_exam.ts) — فطلبٌ أُرسل قبل شهرٍ وأُلغيت معاينتُه اليوم ينتظر منذ اليوم، كالجهاز العائد (awaiting_since).
           COALESCE(ep.awaiting_since, ep.created_at,
             (SELECT MAX(GREATEST(r.created_at, r.decided_at, r.updated_at)) FROM medical_review_requests r
               WHERE r.patient_id = pc.patient_id AND r.service_type = pc.case_type
                 AND (r.status = 'escalated' OR (r.status = 'pending' AND r.requested_path = 'full'))
                 AND ${specialtyLevelRequestSql("r")}),
             pc.created_at) AS waiting_since,
           ep.id AS episode_id,
           ep.requested_item,
           ep.extra_components,
           ep.sequence_number
    FROM patient_cases pc
    JOIN patients p ON p.id = pc.patient_id
    -- ══ صفٌّ لكلّ حلقةٍ منتظرة — **لا صفٌّ لكلّ خيط** ═══════════════════
    -- بعد ترحيل 073 (إسقاطُ uq_pde_case_open) قد ينتظر على الخيط الواحد
    -- أكثرُ من جهاز، وكلٌّ منها عملٌ مستقلٌّ للطبيب بهويّته (episode_id).
    -- فالانضمامُ يُكثِّر الصفوفَ عمداً، والمفتاحُ في الشاشة بالحلقة.
    LEFT JOIN patient_device_episodes ep
      ON ep.case_id = pc.id AND ep.status = 'awaiting_exam'
      -- **والمسارُ يحسم لا التصنيف** (ترحيل 065): طلبٌ قيل صراحةً إنه بلا
      -- معاينة لا ينضمّ، فلا يظهر في قائمة عمل الطبيب. و«NULL» (حلقةُ ما
      -- قبل 065) تنضمّ كما كانت — الغيابُ ليس إعفاءً.
     AND ep.service_path IS DISTINCT FROM 'no_exam'
      -- **والمُرجَعُ للاستعلامات يخرج من القائمة** (§4.ar البند 18): آخرُ طلبٍ على
      -- الحلقة returned ⟵ لا صفّ، حتى يُعيد الاستعلاماتُ إرسالَه. والحلقةُ بلا
      -- طلبٍ قطّ (ما قبل 055) تبقى كما كانت.
     AND COALESCE((SELECT r.status FROM medical_review_requests r
                    WHERE r.device_episode_id = ep.id
                    ORDER BY r.created_at DESC, r.id DESC LIMIT 1), '') <> 'returned'
    -- فرعُ آخر طلبٍ «على مستوى الاختصاص» للصفّ بلا حلقة — بشرط الإدراج نفسِه أدناه وبترتيب «منذ» أعلاه.
    LEFT JOIN LATERAL (
      SELECT r.branch_id FROM medical_review_requests r
       WHERE ep.id IS NULL AND r.patient_id = pc.patient_id AND r.service_type = pc.case_type
         AND (r.status = 'escalated' OR (r.status = 'pending' AND r.requested_path = 'full'))
         AND ${specialtyLevelRequestSql("r")}
       ORDER BY GREATEST(r.created_at, r.decided_at, r.updated_at) DESC NULLS LAST, r.id DESC
       LIMIT 1
    ) rq ON TRUE
    -- **واسمُ الفرع بعد الحلقة لا قبلها**: الانضمامُ يقرأ عمودَ فرع الحلقة،
    -- ولا يراه لو سبقه. فرُتِّب بعده ليطابق الاسمُ الرقمَ المعروض.
    LEFT JOIN branches b ON b.id = COALESCE(ep.branch_id, rq.branch_id, pc.branch_id, p.branch_id)
    WHERE pc.status = 'active'
      AND p.deleted_at IS NULL
      AND ${onePatient}
      AND ${scoped}
      AND pc.case_type IN (${sql.join(
        specialties.map((s) => sql`${s}`),
        sql`, `,
      )})
      AND (
        -- A device requested now is on the doctor's list whoever the patient
        -- is — legacy or not, examined before or not.
        ep.id IS NOT NULL
        -- ══ المنتظِرُ معاينةً كاملة من المراجعة (ترحيل 055) ═══════════
        -- بابان: ما أرسله الاستقبال **كاملاً** من أوّله، وما أحاله الطبيب
        -- بعد نظرةٍ سريعة. ولا استثناءَ يعلو على أيّهما: لا «مريض قديم»،
        -- ولا خيطٌ بلا حلقة، ولا معاينةٌ قديمة.
        -- والشرط أن **لا معاينةَ بعد لحظة الطلب** — فيخرج بتوقيع معاينةٍ
        -- جديدة لا بوجود واحدةٍ من قبل.
        -- **وبهويّة الجهاز**: الطلبُ المرساةُ إلى حلقةٍ منتظرة يظهر عبر صفّ
        -- حلقته أعلاه. والطلبُ «على مستوى الاختصاص» — عارٍ، أو مرساتُه جهازٌ
        -- حيّ لم يعد ينتظر (زيارةُ متابعةٍ على مسلَّم أُحيلت إلى معاينة
        -- كاملة) — يبقى على قاعدته كما كان: يُدرج المريضَ حتى يُوقَّع بعده.
        -- والمرساةُ الملغاة لا تُبقي وحدها صفّاً شبحاً لجهازٍ لم يعد قائماً.
        OR EXISTS (
          SELECT 1 FROM medical_review_requests r
           WHERE r.patient_id = pc.patient_id
             AND r.service_type = pc.case_type
             AND (r.status = 'escalated'
                  OR (r.status = 'pending' AND r.requested_path = 'full'))
             AND ${specialtyLevelRequestSql("r")}
             AND NOT EXISTS (
               SELECT 1 FROM medical_exams me2
                WHERE me2.patient_id = r.patient_id
                  AND me2.case_type = r.service_type
                  AND me2.created_at >= COALESCE(r.decided_at, r.created_at)
                  AND ${activeExamSql("me2")}
             )
        )
        OR (
          NOT EXISTS (SELECT 1 FROM patient_device_episodes e WHERE e.case_id = pc.id)
          AND ${notLegacyWl}
          -- **وتسجيلُ المريض وحده لا يضع أحداً في قائمة عمل الطبيب**: خيطُ
          -- أجهزةٍ وُلد في حقبة المسار بلا حلقةٍ قطّ لم يُطلَب فيه جهاز.
          -- والسابقُ للحقبة يبقى على قاعدته حرفاً، والعلاجُ الطبيعي كذلك.
          AND ${preServicePathThreadSql(await servicePathEraStartedAt())}
          -- **وعلاجٌ طبيعيّ سبق 2026-10-02 مُعفى** (البند 17) — فلا يعلق في القائمة صفٌّ لا يُلغى.
          AND NOT ${physioExamExemptSql()}
          -- **وما أرجعه الطبيبُ للاستعلامات خرج** (§4.gu) — ولا يعود إلّا بطلبٍ صريح.
          AND NOT ${physioReturnedToReceptionSql()}
          AND NOT EXISTS (
            SELECT 1 FROM medical_exams me
            WHERE me.patient_id = pc.patient_id
              AND me.case_type = pc.case_type
              AND ${activeExamSql("me")}
          )
        )
      )
    ORDER BY waiting_since ASC, ep.sequence_number ASC NULLS FIRST
  `);

  return (rows.rows ?? []).map((r) => ({
    patientId: Number(r.patient_id),
    patientName: String(r.patient_name ?? ""),
    phone: r.phone ?? null,
    patientCode: r.patient_code ? String(r.patient_code) : null,
    branchId: r.branch_id === null ? null : Number(r.branch_id),
    branchName: r.branch_name ?? null,
    caseType: String(r.case_type),
    waitingSince: r.waiting_since ? String(r.waiting_since) : null,
    episodeId: r.episode_id === null || r.episode_id === undefined ? null : Number(r.episode_id),
    requestedItem: r.requested_item ?? null,
    //  **وأجزاءُ الطلب الإضافيّة** (§4.ct) — الطبيبُ يعرف أنه يعاين لقالبٍ وسليكونٍ معاً.
    extraComponents: normalizeExtraComponents(r.requested_item, r.extra_components),
    sequenceNumber: r.sequence_number === null || r.sequence_number === undefined
      ? null : Number(r.sequence_number),
  }));
}

/**
 * **الحلقاتُ المنتظرةُ المعاينةَ لمريضٍ واحد — لمنتقي نافذة المعاينة.**
 *
 * حين تُفتح النافذةُ من صفحة المريض أو السجلّ (لا من صفّ «معايناتي» الذي
 * يحمل الحلقةَ بعينها) يجب أن تعرف الشاشةُ أيَّ جهازٍ تُعاين: واحدةٌ
 * تُنتقى تلقائياً، وأكثرُ من واحدة تُعرَض للاختيار الصريح. نفسُ حدّ قائمة
 * العمل بالحرف (`awaiting_exam` على مسارٍ ليس «بلا معاينة»)، مع سبب
 * الزيارة من الطلب المعلَّق المرساة إليها إن وُجد.
 */
export async function awaitingEpisodesForPatient(patientId: number): Promise<{
  id: number; caseType: string; sequenceNumber: number; requestedItem: string; extraComponents: string[];
  awaitingSince: string | null; reviewKind: string | null;
}[]> {
  const rows = await db.execute<Record<string, any>>(sql`
    SELECT ep.id, pc.case_type, ep.sequence_number, ep.requested_item, ep.extra_components,
           COALESCE(ep.awaiting_since, ep.created_at) AS awaiting_since,
           (SELECT r.review_kind FROM medical_review_requests r
             WHERE r.device_episode_id = ep.id
               AND (r.status = 'escalated'
                    OR (r.status = 'pending' AND r.requested_path = 'full'))
             ORDER BY r.created_at DESC LIMIT 1) AS review_kind
      FROM patient_device_episodes ep
      JOIN patient_cases pc ON pc.id = ep.case_id
     WHERE ep.patient_id = ${patientId}
       AND ep.status = 'awaiting_exam'
       AND ep.service_path IS DISTINCT FROM 'no_exam'
       AND pc.status = 'active'
     ORDER BY pc.case_type ASC, ep.sequence_number ASC
  `);
  return (rows.rows ?? []).map((r) => ({
    id: Number(r.id),
    caseType: String(r.case_type),
    sequenceNumber: Number(r.sequence_number),
    requestedItem: String(r.requested_item ?? "full_device"),
    extraComponents: normalizeExtraComponents(r.requested_item, r.extra_components),
    awaitingSince: r.awaiting_since ? new Date(r.awaiting_since).toISOString() : null,
    reviewKind: r.review_kind ? String(r.review_kind) : null,
  }));
}

/** User id → display name, for showing WHO the doctor suggested. */
export async function userNames(ids: number[]): Promise<Record<number, string>> {
  const unique = Array.from(new Set(ids.filter((n) => Number.isFinite(n))));
  if (unique.length === 0) return {};
  const rows = await db
    .select({ id: systemUsers.id, displayName: systemUsers.displayName })
    .from(systemUsers)
    .where(inArray(systemUsers.id, unique));
  const out: Record<number, string> = {};
  for (const r of rows) out[r.id] = r.displayName;
  return out;
}

/**
 * معاينة ⟶ متابعتُها — **الرابطُ الذي كتبه التوقيعُ نفسُه**.
 *
 * ══ لماذا يُقرأ هنا ═════════════════════════════════════════════════════
 * بطاقةُ المعاينة أحدُ أبواب «تصحيح / إلغاء العملية» الثلاثة، **لكنّ معاينةً
 * سريريةً عاديةً ليست عمليةَ جهاز**: معاينةُ علاجٍ طبيعي لا تولّد متابعةً
 * أصلاً، فعرضُ الزرّ عليها يَعِد بتصحيحٍ لا هدفَ له.
 *
 * فالشرطُ **وجودُ المتابعة** — وهي الهويّةُ نفسُها التي يفتح بها الزرُّ
 * النافذةَ، لا قرينةً ثانية. **ولا نقطةَ تصحيحٍ ثانية تُخترَع**: هذه قراءةٌ
 * تقول «أيّ معاينةٍ لها عملية»، والتصحيحُ يبقى في نقطته الواحدة.
 */
export async function followupIdsForExams(
  examIds: number[],
): Promise<Record<number, number>> {
  const unique = Array.from(new Set(examIds.filter((n) => Number.isFinite(n))));
  if (unique.length === 0) return {};
  const rows = await db.execute<{ medical_exam_id: number; id: number }>(sql`
    SELECT medical_exam_id, id
    FROM post_exam_followups
    WHERE medical_exam_id IN (${sql.join(unique.map((n) => sql`${n}`), sql`, `)})
  `);
  const out: Record<number, number> = {};
  //  والأقدمُ لا يزيح الأحدث: التوقيعُ يكتب متابعةً واحدة لكلّ معاينة،
  //  وإن وُجدت أكثرُ (صفٌّ تاريخيّ) فالأحدثُ هي العملية القائمة.
  for (const r of rows.rows ?? []) {
    const exam = Number(r.medical_exam_id);
    const id = Number(r.id);
    if (!out[exam] || id > out[exam]) out[exam] = id;
  }
  return out;
}

/** Branch id → name, for error messages that must name the branch. */
export async function branchNames(): Promise<Record<number, string>> {
  const rows = await db.execute<{ id: number; name: string }>(sql`SELECT id, name FROM branches`);
  const out: Record<number, string> = {};
  for (const r of rows.rows ?? []) out[Number(r.id)] = String(r.name);
  return out;
}

/**
 * Which specialties of THIS patient are still waiting for an exam.
 *
 * ══ **وتقول ما يقوله الطابورُ وقائمةُ الطبيب — حرفاً** ═══════════════════
 * كانت هذه الدالّةُ تخالف أختيها في موضعين، فيقرأ الموظّفُ على بطاقة
 * المريض غيرَ ما يقرؤه في السجلّ وغيرَ ما يراه الطبيبُ في قائمته:
 *
 * ① **كلُّ حلقةٍ `awaiting_exam` كانت تعني انتظاراً** — بلا نظرٍ إلى
 *    مسارها. فعمليةٌ قيل عنها صراحةً «بلا معاينة» (ترحيل ٠٦٥) كانت تضع
 *    المريضَ «بانتظار معاينة» على بطاقته وحدها، بينما الطابورُ وقائمةُ
 *    الطبيب يستثنيانها بحقّ. وهذا هو العطبُ الأصلُ في هذا الملفّ.
 * ② **ولم تكن تعرف طلبَ المراجعة الكاملة** (ترحيل ٠٥٥): طلبٌ أرسله
 *    الاستقبالُ أو أحاله الطبيبُ يُلزِم في الطابور وفي قائمة العمل، ولا
 *    يظهر على بطاقة صاحبه.
 *
 * والقاعدةُ الآن واحدةٌ في المواضع الثلاثة.
 */
/**
 * **أينتظر قسمُ العلاج الطبيعيّ الطبيبَ بالقاعدة ③ الآن؟** — تحت قفل المُنادي (§4.gu).
 *
 * «إرجاع للاستعلامات» لصفٍّ بلا طلبٍ قطّ يُعاد فيه الفحصُ داخل معاملته: بين رسم الصفّ والضغطة قد تُكتب معاينةٌ أو يُرسَل طلبٌ صريح
 * أو يُرجَع من طبيبٍ آخر. **ونفسُ شروط المواضع الثلاثة بحرفها** (`getPendingForPatient` ③) — لا قاعدةٌ ثالثة. ويُرجع صفَّ القسم
 * (لنطاقه وفرعه) أو `null`.
 */
export async function physioImplicitWaitTx(
  tx: { execute: (q: any) => Promise<any> },
  patientId: number,
): Promise<{ caseId: number; branchId: number | null } | null> {
  if (await isLegacyPatient(patientId)) return null;
  const preServicePath = preServicePathThreadSql(await servicePathEraStartedAt());
  const r = await tx.execute(sql`
    SELECT pc.id, COALESCE(pc.branch_id, p.branch_id) AS branch_id
      FROM patient_cases pc
      JOIN patients p ON p.id = pc.patient_id
     WHERE pc.patient_id = ${patientId} AND pc.case_type = 'physiotherapy' AND pc.status = 'active'
       AND p.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM patient_device_episodes e WHERE e.case_id = pc.id)
       AND ${preServicePath}
       AND NOT ${physioExamExemptSql()}
       AND NOT ${physioReturnedToReceptionSql()}
       AND NOT EXISTS (
         SELECT 1 FROM medical_exams me
          WHERE me.patient_id = pc.patient_id AND me.case_type = pc.case_type
            AND ${activeExamSql("me")})
  `);
  const row = ((r.rows ?? []) as Record<string, any>[])[0];
  return row ? { caseId: Number(row.id), branchId: row.branch_id == null ? null : Number(row.branch_id) } : null;
}

export async function getPendingForPatient(patientId: number): Promise<string[]> {
  // The legacy exemption is evaluated INSIDE the query now, not as an early
  // return. Returning [] up front was the bug: it answered "waits on no one"
  // before ever looking at whether the patient had just requested a new
  // device — and a new device is never exempt, whoever asked for it.
  const legacy = await isLegacyPatient(patientId);
  const preServicePath = preServicePathThreadSql(await servicePathEraStartedAt());
  const rows = await db.execute<{ case_type: string }>(sql`
    SELECT pc.case_type
    FROM patient_cases pc
    WHERE pc.patient_id = ${patientId}
      AND pc.status = 'active'
      AND (
        -- ① الحلقةُ المنتظِرة — **ما لم يُقَل صراحةً إنها بلا معاينة**.
        --    و«IS DISTINCT FROM» لا المساواةُ النافية: حلقةُ ما قبل 065
        --    تحمل NULL (لم تُسأل)، والنافيةُ كانت ستُقيَّم NULL فتُعفيها
        --    بصمتٍ — أي تُسقط عن عمليةٍ شرطاً وُلدت تحته.
        EXISTS (
          SELECT 1 FROM patient_device_episodes e
           WHERE e.case_id = pc.id AND e.status = 'awaiting_exam'
             AND e.service_path IS DISTINCT FROM 'no_exam')
        -- ② طلبُ معاينةٍ كاملة لم يُحسَم — يُلزِم مهما كان تصنيفُ المريض،
        --    ويخرج بتوقيع معاينةٍ **بعد** لحظة الطلب لا بواحدةٍ سبقته.
        OR EXISTS (
          SELECT 1 FROM medical_review_requests r
           WHERE r.patient_id = pc.patient_id
             AND r.service_type = pc.case_type
             AND (r.status = 'escalated'
                  OR (r.status = 'pending' AND r.requested_path = 'full'))
             -- نفسُ قاعدة الطابور وقائمة العمل: على مستوى الاختصاص وحده.
             AND ${specialtyLevelRequestSql("r")}
             AND NOT EXISTS (
               SELECT 1 FROM medical_exams me2
                WHERE me2.patient_id = r.patient_id
                  AND me2.case_type = r.service_type
                  AND me2.created_at >= COALESCE(r.decided_at, r.created_at)
                  AND ${activeExamSql("me2")}))
        OR (
          ${!legacy}
          AND NOT EXISTS (SELECT 1 FROM patient_device_episodes e WHERE e.case_id = pc.id)
          -- **وتسجيلُ المريض وحده لا يعني انتظاراً** — كما في الطابور
          -- وقائمة الطبيب بالضبط.
          AND ${preServicePath}
          -- **وعلاجٌ طبيعيّ سبق 2026-10-02 مُعفى** — كالطابور وقائمة الطبيب (البند 17).
          AND NOT ${physioExamExemptSql()}
          -- **وما أرجعه الطبيبُ للاستعلامات خرج** — كالطابور وقائمة الطبيب (§4.gu).
          AND NOT ${physioReturnedToReceptionSql()}
          AND NOT EXISTS (
            SELECT 1 FROM medical_exams me
            WHERE me.patient_id = pc.patient_id
              AND me.case_type = pc.case_type
              AND ${activeExamSql("me")}
          )
        )
      )
  `);
  return (rows.rows ?? []).map((r) => String(r.case_type));
}

/**
 * The specialties a user may sign for, read fresh from the database rather than
 * from the session: a grant revoked by the admin must take effect immediately,
 * not at the doctor's next login.
 *
 * Returns [] for anyone without the capability — including admins. Signing a
 * clinical record is a professional act, not an administrative one.
 */
export async function doctorSpecialties(userId: number | null): Promise<MedicalSpecialty[]> {
  if (!userId) return [];
  const [user] = await db
    .select({
      role: systemUsers.role,
      extraRoles: systemUsers.extraRoles,
      canWrite: systemUsers.canWriteMedicalExam,
      specialties: systemUsers.medicalSpecialties,
      isActive: systemUsers.isActive,
      canSupervisePhysio: systemUsers.canSupervisePhysio,
    })
    .from(systemUsers)
    .where(eq(systemUsers.id, userId));

  if (!user || user.isActive === false) return [];
  //  **العلاجُ الطبيعيُّ للأخصائيّ والمشرف العامّ والمسؤول أيضاً** (قرارُ المالك ٢٠٢٦-١٠-٠٩، §4.da) — بلا علَمٍ ولا دورِ طبيب،
  //  وللعلاج الطبيعي وحده. والقائمةُ هي مصدرُ كلّ بابٍ للمعاينة (التوقيع، التنقيح، «معايناتي»، الإلغاء) — فلا بابَ يُنسى.
  const physioByRole = writesPhysioExamByRole(user);
  // A user whose PRIMARY role is doctor carries the capability implicitly;
  // anyone else needs the explicit flag. Mirrors how a pure prosthetics_expert
  // works as an expert without needing can_work_as_expert set.
  const isDoctor = hasRole(user, DOCTOR_ROLE) || Boolean(user.canWrite);
  if (!isDoctor) return physioByRole ? ["physiotherapy"] : [];
  const raw = Array.isArray(user.specialties) ? user.specialties : [];
  const chosen = raw.filter(isMedicalSpecialty);
  // An empty list means "no restriction", not "nothing". Most centres have one
  // doctor who covers everything, and forcing them to tick three boxes to
  // achieve the default was pure friction. Narrowing stays available for
  // centres that run separate departments.
  const list: MedicalSpecialty[] = chosen.length > 0 ? chosen : [...MEDICAL_SPECIALTIES];
  return physioByRole && !list.includes("physiotherapy") ? [...list, "physiotherapy"] : list;
}

/**
 * **ما سجّله الاستقبالُ سريرياً عند التسجيل** — لتفتح نافذةُ المعاينة عليه
 * (٢٠٢٦-٠٩-٢٤).
 *
 * كانت النافذةُ تقرؤه من ملفّ المريض (`GET /api/patients/:id`)، وذلك البابُ
 * يردّ **صامتاً** طبيباً لا يحمل «عرض المرضى»، وطبيباً يعمل في فرعين والمريضُ
 * في غير فرع جلسته — فتفتح المعاينةُ فارغةً من نوع البتر ونوع المسند وجهة
 * الإصابة (شكوى المالك، مُعادٌ حيّاً). فصار يُقرأ من باب المعاينة نفسِها
 * بنطاقها الذي يفتح قائمةَ الطبيب — **حقولٌ سريريةٌ وحدها، بلا مال**.
 */
export async function registrationClinicalOf(patientId: number): Promise<{
  amputationSite: string | null;
  supportType: string | null;
  injurySide: string | null;
  diseaseType: string | null;
  injuries: string | null;
  injuryType: string | null;
  injuryArea: string | null;
} | null> {
  const [row] = await db
    .select({
      amputationSite: patients.amputationSite,
      supportType: patients.supportType,
      injurySide: patients.injurySide,
      diseaseType: patients.diseaseType,
      injuries: patients.injuries,
      injuryType: patients.injuryType,
      injuryArea: patients.injuryArea,
    })
    .from(patients)
    .where(and(eq(patients.id, patientId), activePatientDrizzle()));
  return (row as any) ?? null;
}

/**
 * **حقولُ الاستعلامات في «استمارة المراجع»** — تفتح عليها معاينةُ الطبيب للأطراف والمساند فيعدّلها (§4.cq، ٢ب).
 * من باب المعاينة نفسِه وبنطاقه، كـ`registrationClinicalOf` — فالطبيبُ بلا «عرض المرضى» يراها في معاينته. ومعها رمزُ دولة الهاتف
 * (يُفحَص به الرقمُ المعدَّل) وتاريخُ التسجيل واسمُ الفرع للترويسة.
 */
export async function intakeSheetOf(patientId: number): Promise<Record<string, unknown> | null> {
  const r = await db.execute(sql`
    SELECT p.name, p.phone, p.phone_country AS "phoneCountry", p.governorate, p.address,
           p.referral_source AS "referralSource", p.referral_sub_source AS "referralSubSource",
           p.had_prior_center_history AS "hadPriorCenterHistory", p.age, p.weight, p.height,
           p.injury_cause AS "injuryCause", p.injury_date::text AS "injuryDate", p.injury_date_status AS "injuryDateStatus",
           p.general_notes AS "generalNotes", p.presenting_complaint AS "presentingComplaint",
           p.created_at AS "registeredAt", b.name AS "branchName"
      FROM patients p LEFT JOIN branches b ON b.id = p.branch_id
     WHERE p.id = ${patientId} AND p.deleted_at IS NULL
  `);
  return ((r.rows ?? [])[0] as Record<string, unknown> | undefined) ?? null;
}

/** Patient identity + branch, for authorization and for stamping the exam. */
export async function getPatientScope(
  patientId: number,
): Promise<{ id: number; name: string | null; branchId: number | null } | null> {
  //  **ولا تُوقَّع معاينةٌ على ملفٍّ في السلّة**: هذه النقطةُ هي ما تقرؤه
  //  طبقةُ الإذن قبل التوقيع، فغيابُ الصفّ منها يُردّ ٤٠٤ قبل أيّ كتابة.
  const [row] = await db
    .select({ id: patients.id, name: patients.name, branchId: patients.branchId })
    .from(patients)
    .where(and(eq(patients.id, patientId), activePatientDrizzle()));
  return row ?? null;
}
