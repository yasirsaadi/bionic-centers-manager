// **إلغاءُ طلبِ معاينةٍ لم تبدأ** — زرُّ «إلغاء المعاينة» في «معايناتي».
//
// ══ الواقعة ═══════════════════════════════════════════════════════════════
// الاستقبالُ يفتح «طلب جهاز» أو يضيف نوعَ حالةٍ بالخطأ، أو يعود المريضُ فلا
// يريد شيئاً. فيظهر في قائمة عمل الطبيب صفٌّ لا معاينةَ فيه ولا عملَ — ولم
// يكن للطبيب إلّا بابان: أن **يوقّع معاينةً يعرف أنها لا لزوم لها** ليُخرجها
// من قائمته، أو «إرجاع للاستعلامات» الذي يقول «صحّح البيانات وأعد الإرسال»
// — وكلاهما يصف شيئاً لم يحدث.
//
// ══ القاعدة ═══════════════════════════════════════════════════════════════
// **ما لم تبدأ معاينتُه يُلغى طلبُه، وما بدأ لا يُمَسّ.** والفعلُ يقع على
// **صفٍّ بعينه** لا على المريض كلِّه (تدقيق ٢٠٢٦-٠٩-١٢، هويّةُ الجهاز):
//   • صفٌّ بحلقة  ⟶ تُلغى **حلقتُه هي** ويُسحَب طلبُ مراجعتها معها.
//   • صفٌّ بلا حلقة ⟶ يُسحَب **الطلبُ على مستوى الاختصاص** الذي يُبقيه.
// وحلقةٌ أخرى منتظرةٌ على الخيط نفسِه **لا تُمَسّ**: هي صفٌّ آخر بزرّه.
//
// ══ وما لا يفعله ══════════════════════════════════════════════════════════
// **لا يُنشئ معاينةً ولا يُلغي واحدة**: لا صفَّ في `medical_exams` ولا في
// `medical_exam_cancellations` — فالمعاينةُ لم تُكتب أصلاً، وتلفيقُ سجلٍّ
// سريريٍّ لإغلاق طابورٍ يكتب ماضياً لم يقع. ولا يمسّ الحالةَ ولا يحذف صفَّها
// (بابُه الإدارة)، ولا مالاً، ولا أمرَ تصنيع، ولا دفعة، ولا قيداً.
//
// ══ والكتابةُ من طبقتها لا من هنا ═════════════════════════════════════════
// الحلقةُ تُلغى بـ`cancelPreManufacturingDeviceEpisodeTx` — **الدالّة
// القانونية نفسُها** التي تناديها نقطةُ إلغاء الجهاز، بحرّاسها كاملةً
// (`in_manufacturing` مرفوضة) وبسحبِ طلبِ مراجعتها وتقاعدِ متابعتها الحيّة.
// والطلبُ يُسحَب بـ`cancelScaffoldRequestsById` — كاتبُ «يضيف ولا يمحو»
// نفسُه (المرحلة الثالثة). **ولا نسخةَ ثانية من أيٍّ منهما هنا.**

import { sql } from "drizzle-orm";
import { db } from "../db";
import { PATIENT_IN_TRASH_ERROR } from "@shared/patient_trash";
import type { MedicalSpecialty } from "@shared/medical";
import { cancelPreManufacturingDeviceEpisodeTx } from "../device_episodes/store";
import { cancelScaffoldRequestsById } from "../patient_cases/disposal";
import { lockSpecialtyLevelQueueRequestsTx } from "../medical_review/store";

/** خطأُ عملٍ يحمل رمزَه ورسالتَه العربية — فتردّ النقطةُ ٤٠٩ لا ٥٠٠. */
export class CancelExamRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "CancelExamRequestError";
  }
}

export interface CancelExamRequestResult {
  /** الحلقةُ التي أُلغيت — `null` لصفٍّ بلا حلقة. */
  cancelledEpisodeId: number | null;
  /** أرقامُ طلبات المراجعة التي سُحبت (المرساة والعارية معاً). */
  cancelledRequestIds: number[];
  /**
   * **فرعُ العملية وقتَ الإلغاء** — فرعُ الحلقة حين يكون للصفّ حلقة، وإلّا
   * فرعُ الحالة ثمّ التسجيل. وهو ما يُقيَّد في `audit_log`: الحدثُ وقع في
   * الفرع الذي كان يملك العمل، لا في فرع تسجيل المريض.
   */
  branchId: number | null;
}

type Executor = { execute: (q: any) => Promise<any> };

async function rows(tx: Executor, q: any): Promise<Record<string, any>[]> {
  const r = await tx.execute(q);
  return (r.rows ?? []) as Record<string, any>[];
}

/**
 * **الفعلُ كلُّه في معاملةٍ واحدة تحت قفل المريض.**
 *
 * وحالةُ الشاشة ليست حدَّ أمان: بين رسم الصفّ والضغطة قد يوقّع طبيبٌ آخر
 * معاينةً على هذه الحلقة بعينها، أو يُحيل الطلبَ، أو يُنقَل المريضُ فرعاً.
 * فكلُّ ما يقرّر يُقرأ **الآن وتحت القفل** ويُطابَق، والتناقضُ يُردّ ٤٠٩
 * **بصفر كتابة** — لا نصفَ إلغاء.
 */
type CancelExamRequestParams = {
  patientId: number;
  caseType: MedicalSpecialty;
  /** هويّةُ الجهاز من الصفّ — `null` لصفٍّ بلا حلقة. لا يُخمَّن أبداً. */
  deviceEpisodeId: number | null;
  reason: string;
  actor: { userId: number | null; userName: string | null };
  /** نطاقُ الجلسة الحيّ — `null` للمسؤول العام. */
  branchIds: number[] | null;
  /**
   * **الحلقةُ وطلباتُها وحدها** (مراجعةُ Codex على #758): إلغاءُ الطلب المُرجَع وتحويلُه يخصّان جهازاً بعينه — فلا تُسحَب معه
   * طلباتُ الاختصاص العارية المستقلّة (ولا يردّه قرارُ إحالةٍ عليها)، وإلّا ضاع طلبٌ مشروع وأُغلق القسمُ لأنّه لم يعد يمنع.
   */
  episodeOnly?: boolean;
};

export async function cancelExamRequest(params: CancelExamRequestParams): Promise<CancelExamRequestResult> {
  return await db.transaction(async (tx) => cancelExamRequestTx(tx, params));
}

/**
 * **الفعلُ نفسُه داخل معاملة المُنادي** (§4.gu): إلغاءُ الطلب المُرجَع من الاستعلامات وتحويلُ المريض إلى قسمٍ آخر يسحبان حلقةً
 * تنتظر بهذه القاعدة بحرفها — مع إغلاق القسم الفارغ وإنشاء الطلب الجديد — حدثاً واحداً أو لا شيء. والقفلُ (٩١٩) يُعاد أخذُه
 * في المعاملة نفسِها بلا أثر.
 */
export async function cancelExamRequestTx(
  tx: Executor,
  params: CancelExamRequestParams,
): Promise<CancelExamRequestResult> {
  const reason = (params.reason ?? "").trim();
  if (!reason) {
    throw new CancelExamRequestError("سبب الإلغاء إلزامي", 400, "reason_required");
  }

  {
    //  §4.he (المراجعة) — **قفلُ وكيل المريض قبل ٩١٩ وصفِّ المريض**: الترتيبُ الواحد (التوقيعُ والتنقيحُ والسلّة) — فأبوابُ المسوّدة
    //  (القفلُ الاستشاريّ ⟵ صفُّ المسوّدة ⟵ إدراجُ وظيفةٍ بـ`FOR KEY SHARE` على المريض) لا تتبادل الانتظارَ مع إغلاق المسوّدة هنا.
    await (await import("../physio_agent/store")).lockPatientAgent(tx, params.patientId);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${params.patientId})`);

    // ── ① المريضُ تحت القفل — لا لقطةَ ما قبلَه ────────────────────────────
    const [patient] = await rows(tx, sql`
      SELECT id, branch_id, deleted_at FROM patients
       WHERE id = ${params.patientId} FOR UPDATE
    `);
    if (!patient) throw new CancelExamRequestError("المريض غير موجود", 404, "patient_missing");
    if (patient.deleted_at) {
      throw new CancelExamRequestError(PATIENT_IN_TRASH_ERROR, 409, "patient_in_trash");
    }
    //  فرعُ المريض للتدقيق — والنطاقُ يُحسَم بفرع الحلقة أدناه.
    const branchId = patient.branch_id === null ? null : Number(patient.branch_id);

    // ── ② الحالةُ والحلقةُ تُقرآن تحت القفل — **والرمي بعدهما** ───────────
    //  تُقرآن أوّلاً لأن النطاقَ يُحسَب منهما، **ولا يُرمى شيءٌ قبل ٤٠٣**:
    //  عزلُ الفرع يسبق كلَّ خطأٍ يكشف هويّة (قاعدةُ ٤.p بحرفها) — فلا يعرف
    //  طبيبُ فرعٍ آخر من الردّ أللمريض حالةٌ من هذا النوع أم لا.
    const [caseRow] = await rows(tx, sql`
      SELECT id, status, branch_id FROM patient_cases
       WHERE patient_id = ${params.patientId} AND case_type = ${params.caseType}
       FOR UPDATE
    `);
    //  الحلقةُ **بمعرّفها** لا بـ«الحلقة المنتظرة»: للخيط الواحد أكثرُ من
    //  حلقةٍ منتظرة بعد ترحيل ٠٧٣، وكلٌّ صفٌّ مستقلّ.
    let episodeRow: Record<string, any> | undefined;
    if (params.deviceEpisodeId !== null && caseRow) {
      [episodeRow] = await rows(tx, sql`
        SELECT id, status, service_path, branch_id FROM patient_device_episodes
         WHERE id = ${params.deviceEpisodeId}
           AND patient_id = ${params.patientId}
           AND case_id = ${caseRow.id}
         FOR UPDATE
      `);
    }

    // ── ③ نطاقُ الفرع — **بفرع الحلقة حين توجد** (٢٠٢٦-٠٩-١٤) ─────────────
    //  **الحارسُ يطابق القائمة** (`getWorklist`): الجهازُ عملٌ له فرعُه، فنقلُ
    //  مسؤولية العملية (ترحيل ٠٨٠) ينقل `ep.branch_id` — ومَن صار الصفُّ في
    //  طابوره هو مَن يُلغيه. وبلا هذا يبقى صفٌّ ظاهرٌ لا يُلغى، وهو العطبُ
    //  الذي وُضع له هذا القسم أصلاً.
    //
    //  **والإتاحةُ وحدها لا تكفي**: صفُّ `patient_branch_access` لا يحرّك
    //  `ep.branch_id` — **ولا يُقرأ هنا إطلاقاً**، فملفٌّ أُتيح لفرعٍ بلا
    //  نقلِ مسؤولية يبقى طلبُه على فرعه الأوّل ويُردّ ٤٠٣.
    //
    //  **والصفُّ بلا حلقة** (طلبٌ عارٍ، أو معرّفٌ لا يطابق صفّاً) يسقط إلى
    //  فرع الحالة ثمّ التسجيل — وهو ما تقرؤه القائمةُ له بالضبط.
    const scopeBranch = episodeRow
      ? (episodeRow.branch_id === null || episodeRow.branch_id === undefined
        ? (caseRow?.branch_id === null || caseRow?.branch_id === undefined
          ? branchId : Number(caseRow.branch_id))
        : Number(episodeRow.branch_id))
      : (caseRow?.branch_id === null || caseRow?.branch_id === undefined
        ? branchId : Number(caseRow.branch_id));
    if (params.branchIds !== null
      && (scopeBranch === null || !params.branchIds.includes(scopeBranch))) {
      throw new CancelExamRequestError(
        "لا يمكنك التعديل على مريض فرع آخر", 403, "branch_out_of_scope",
      );
    }

    // ── ④ ثمّ الحالةُ والحلقةُ يُحكَم عليهما — والنشطةُ وحدها لها طابور ────
    if (!caseRow) {
      throw new CancelExamRequestError(
        "لا توجد حالة من هذا النوع لهذا المريض", 404, "case_missing",
      );
    }
    if (String(caseRow.status) !== "active") {
      throw new CancelExamRequestError(
        "هذه الحالة مغلقة — لم تعد في طابور المعاينة", 409, "case_not_active",
      );
    }

    // ── ⑤ القراراتُ كلُّها قبل أيّ كتابة — ولا نصفَ إلغاء ──────────────────
    let episodeToCancel: number | null = null;
    if (params.deviceEpisodeId !== null) {
      //  **والبياتُ يُقال بياتاً**: حلقةٌ وُقّعت عليها معاينةٌ للتوّ صارت
      //  `examined` — والصفُّ الذي ضغطه الطبيبُ لم يعد قائماً. ولا يُلغى
      //  ما بدأت معاينتُه.
      if (!episodeRow || String(episodeRow.status) !== "awaiting_exam") {
        throw new CancelExamRequestError(
          "تغيّر هذا الطلب — حدّث الصفحة", 409, "device_episode_stale",
        );
      }
      //  ومسارُ «بلا معاينة» ليس من هذا الطابور أصلاً (ترحيل ٠٦٥): لا يُعرَض
      //  فيه ولا يُلغى منه — وبابُه التصحيحُ الإداريّ.
      if (String(episodeRow.service_path ?? "") === "no_exam") {
        throw new CancelExamRequestError(
          "هذا الطلب على مسار «بلا معاينة» — لا يُلغى من قائمة المعاينات",
          409, "no_exam_path",
        );
      }
      episodeToCancel = Number(episodeRow.id);
    }

    //  الطلباتُ على مستوى الاختصاص — هي ما يُبقي **الصفَّ بلا حلقة** قائماً.
    //  وتُقرأ في الحالتين: صفٌّ بحلقة قد يحمل طلباً عارياً بجانبه، وسحبُه
    //  معه يمنع الصفَّ من العودة بلا جهاز بعد لحظة (المُعادُ إنتاجُه حيّاً).
    //  **ولا تُمرَّر إليها نطاقُ فرع**: النطاقُ فُرض للتوّ على صفّ المريض
    //  المقفول أعلاه، و`getWorklist` نفسُها لا تفلتر `r.branch_id` — فطلبُ
    //  مريضٍ نُقل بين فرعين يبقى قابلاً للإلغاء كما يبقى صفُّه ظاهراً.
    const specialtyRequests = params.episodeOnly && episodeToCancel !== null
      ? []
      : await lockSpecialtyLevelQueueRequestsTx(tx, {
        patientId: params.patientId,
        serviceType: params.caseType,
      });
    //  **وقرارُ الطبيب لا يُسحَب من هنا**: `escalated` إحالةٌ وقعت — طبيبٌ
    //  نظر وقال «يتطلّب معاينة كاملة». وبابُها «إرجاع للاستعلامات» بسببه،
    //  لا زرٌّ يمحوها بلا أثر.
    const escalated = specialtyRequests.filter((r) => r.status === "escalated");
    if (escalated.length > 0) {
      throw new CancelExamRequestError(
        "هذه الحالة أحالها طبيبٌ إلى معاينة كاملة — استعمل «إرجاع للاستعلامات» بسببها",
        409, "request_escalated",
      );
    }
    const pendingIds = specialtyRequests.filter((r) => r.status === "pending").map((r) => r.id);

    //  **ولا ضغطةٌ بلا أثر**: صفٌّ لا حلقةَ له ولا طلبَ لم يعد فيه ما يُلغى
    //  — إمّا سبقه غيرُه، وإمّا يقف على قاعدةٍ أخرى بابُها الإدارة.
    if (episodeToCancel === null && pendingIds.length === 0) {
      throw new CancelExamRequestError(
        "لا يوجد طلبُ معاينةٍ قابلٌ للإلغاء على هذا الصفّ — حدّث الصفحة",
        409, "nothing_to_cancel",
      );
    }

    // ── ④ الكتابة — بالدالّات القانونية وحدها ─────────────────────────────
    const cancelledRequestIds: number[] = [];
    if (episodeToCancel !== null) {
      const done = await cancelPreManufacturingDeviceEpisodeTx(tx, {
        patientId: params.patientId,
        episodeId: episodeToCancel,
        reason,
        actor: params.actor,
      });
      cancelledRequestIds.push(...done.cancelledReviewRequestIds);
    }
    if (pendingIds.length > 0) {
      await cancelScaffoldRequestsById(tx, {
        ids: pendingIds, reason, actor: params.actor,
      });
      cancelledRequestIds.push(...pendingIds);
    }

    //  §4.he — طلبُ معاينة العلاج الطبيعي أُلغي ⟵ مسوّدتُه المفتوحة (ووظيفةُ Bionic AI عليها) تُغلق في المعاملة نفسِها؛ فلا تحجز المريضَ.
    if (params.caseType === "physiotherapy") {
      await (await import("../physio_exam_drafts/store")).closeOpenDraftsTx(tx, params.patientId, "draft_closed", { userId: params.actor.userId, name: params.actor.userName });
    }
    return {
      cancelledEpisodeId: episodeToCancel,
      //  فرزٌ وإزالةُ تكرارٍ بلا `Set` مُفكَّك: هدفُ TypeScript في هذا
      //  المستودع يسبق `downlevelIteration`.
      cancelledRequestIds: cancelledRequestIds
        .filter((id, i) => cancelledRequestIds.indexOf(id) === i)
        .sort((a, b) => a - b),
      //  **فرعُ العملية لا فرعُ التسجيل** — نفسُ الرقم الذي حرس الطلب.
      branchId: scopeBranch,
    };
  }
}
