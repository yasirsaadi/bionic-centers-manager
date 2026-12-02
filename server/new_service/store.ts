// «خدمة جديدة» — **الكتابةُ الواحدة التي يناديها البابان**.
//
// ══ لماذا خرجت من `routes.ts` ═══════════════════════════════════════════
// كانت هذه الكتابةُ كتلةً داخل النقطة: كلفةُ المريض، وكلفةُ الحالة، وقيدُ
// الدفتر، والزيارة، والدفعة، وخطّةُ الجلسات — كلُّها في جسم `POST
// /api/patients/:id/new-service`. وما دام البابُ واحداً كان ذلك مقبولاً.
//
// ثم صار للخدمة **بابان**: السعرُ الكامل يمضي فوراً، والمخفَّضُ ينتظر
// اعتماداً ثم يُنفَّذ. ولو نُسخ المنطقُ في مسار الاعتماد لصار للنظام
// حقيقتان ماليّتان: تُصلَح إحداهما يوماً وتبقى الأخرى — وهو بالضبط ما وقع
// في الصيانة قبل ٠٦٠. فالكتلةُ نُقلت كما هي إلى هنا، ونادَتها النقطةُ
// والاعتمادُ معاً.
//
// ══ والمعاملةُ تُمرَّر لا تُفتَح ═══════════════════════════════════════════
// اعتمادُ الخصم يجب أن ينتج **قرارَ الاعتماد والخدمةَ معاً أو لا شيء**:
// صفُّ خصمٍ يقول «معتمَد» بلا خدمةٍ وقعت كذبةٌ في الشاشة، وخدمةٌ وقعت بلا
// صفٍّ يفسّرها ثقبٌ في التدقيق. فمَن ينادي من داخل معاملةٍ يمرّرها، ومَن
// ينادي من نقطته يفتح معاملته هنا كما كانت النقطةُ تفعل.

import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { logAudit } from "../accounting/ledger";
import { createJournalForPayment } from "../accounting/auto_journal";
import type { Payment } from "@shared/schema";
import { mergePhysioPlan, allocateApprovedCost, physioSessionsEnterPlan } from "@shared/pricing";
import { NEW_SERVICE_DEPARTMENT, NEW_SERVICE_LABELS } from "@shared/service_taxonomy";

export { NEW_SERVICE_LABELS };

export class NewServiceError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "NewServiceError";
    this.status = status;
  }
}

/** ما يُحوَّل إلى بابه الصحيح بدل أن يُنفَّذ هنا. */
export const NEW_SERVICE_REDIRECTS: Record<string, string> = {
  maintenance: "الصيانة تُسجَّل من «تسجيل زيارة» (زيارة صيانة) لتُقيَّد أجورها ويُفتح أمرها",
  new_prosthetic: "الطرف الجديد يمرّ عبر معاينة الطبيب ثم «إتمام البيع» من بطاقة قرار المريض",
  adjustment: "التعديل والضبط يُسجَّلان كزيارة صيانة من «تسجيل زيارة»",
};

export interface NewServiceEntry {
  treatmentType: string | null;
  sessionCount: number;
  cost: number;
  /** **سطرُ «منها مهداة»** (§4.ht): جلساتٌ هديةٌ بلا مبلغ — صفُّها `is_free_sessions` ويُعدّ في العدّاد ويُلغى مع الاسترجاع. */
  isFree?: boolean;
}

export interface NewServiceResult {
  newTotalCost: number;
  openedPhysiotherapyCase: boolean;
  caseId: number | null;
  /**
   * **الدفعاتُ التي كُتبت** — ليُكتب قيدُها المحاسبيّ **بعد** التزام المعاملة
   * (`journalNewServicePayments`)، كما تفعل أبوابُ القبض الأخرى كلُّها.
   */
  createdPayments: Payment[];
}

/**
 * **قيدُ الدفتر لدفعات «خدمة جديدة»** (٢٠٢٦-٠٩-٢٧).
 *
 * كان هذا البابُ وحدَه يكتب الدفعةَ في `payments` ولا يكتب قيدَها: الدفعةُ في
 * الوارد اليوميّ وصفحة المريض، **وغائبةٌ عن قائمة الدخل وميزان المراجعة**.
 * وكلُّ بابِ قبضٍ آخر (`/api/payments` · إتمامُ البيع · العمليةُ المعلَّقة)
 * ينادي `createJournalForPayment` **بعد** التزام معاملته — وهو ما يُفعَل هنا
 * بحرفه: فشلُ القيد يُسجَّل ولا يُسقط دفعةً ثبتت. والمجّانيّةُ والصفريّةُ بلا قيد
 * (الدالّةُ نفسُها تتخطّى الصفر، و`/api/payments` تتخطّى الهديّة).
 */
export async function journalNewServicePayments(
  created: Payment[] | null | undefined,
  createdBy: number | null,
): Promise<void> {
  for (const p of created ?? []) {
    if ((p as any).isFreeSessions || !(p.amount > 0)) continue;
    await createJournalForPayment(p, createdBy);
  }
}

/** تنقيةُ بنود الجلسات كما كانت النقطةُ تنقّيها حرفياً. */
export function normalizeEntries(raw: unknown): NewServiceEntry[] | null {
  return Array.isArray(raw)
    ? raw.map((e: any) => ({
      treatmentType: typeof e?.treatmentType === "string" && e.treatmentType ? e.treatmentType : null,
      sessionCount: Math.max(0, Math.floor(Number(e?.sessionCount) || 0)),
      cost: Math.max(0, Math.round(Number(e?.cost) || 0)),
      ...(e?.isFree === true ? { isFree: true } : {}),
    }))
    : null;
}

/**
 * تنفيذُ الخدمة — **الدالّةُ القانونية الوحيدة**.
 *
 * `serviceCost` هي الكلفةُ الفعلية: السعرُ الكامل في المسار المباشر،
 * **والسعرُ المعتمد** في مسار الخصم. ولا تعرف هذه الدالّةُ شيئاً عن الخصم
 * ولا عن الطابور — تكتب الخدمةَ بالمبلغ الذي وصلها.
 *
 * **والمجّانيُّ خدمةٌ حقيقية بقيمةٍ صفر**: الجلسةُ تُسجَّل بدفعةٍ مبلغُها صفر
 * موسومةٍ `is_free_sessions` — وهو المسارُ القائم نفسه الذي تسلكه الجلسةُ
 * المجّانية من نقطة الدفعات منذ زمن. فلا دينارَ ملفَّق، ولا جلسةٌ تضيع من
 * العدّاد.
 */
export async function executeNewService(params: {
  /** فرعُ الحركة (ترحيل ٠٨٠) — غيابُه = فرعُ تسجيل المريض. */
  actingBranchId?: number | null;
  patientId: number;
  serviceType: string;
  serviceCost: number;
  entries: NewServiceEntry[] | null;
  notes?: string | null;
  paymentTreatmentType?: string | null;
  sessionCount?: number | null;
  /**
   * ما دفعه المريضُ الآن فعلاً — يُقصَر على الكلفة.
   *
   * **وفي مسار البنود (تصحيحٌ تشغيليّ — صدقُ الإيصال) لم يعد يُتجاهَل**:
   * كان المسار القديم يكتب حصّةَ كلفة كلّ بندٍ بوصفها دفعتَه — أي «خصمٌ
   * يعني قبضاً كاملاً» — فيظهر واردٌ لم يُقبَض فعلاً. الآن يُوزَّع **هذا
   * الحقلُ وحده**، تناسبياً على البنود، ومجموعُه هو المكتوب لا كلفتُها.
   */
  initialPayment?: number | null;
  /** تبرّعٌ معتمَد: الجلسةُ تُسجَّل بقيمةٍ صفر بدل أن تختفي. */
  isFree?: boolean;
  actor: { userId: number | null; userName: string | null };
  audit?: { ipAddress?: string | null; userAgent?: string | null };
  tx?: any;
}): Promise<NewServiceResult> {
  //  **فرعُ الحركة** (ترحيل ٠٨٠) — يمرّره المُستدعي بعد التحقّق أنه يصل
  //  هذا الملفّ؛ وغيابُه يُبقي السلوكَ القائم: فرعُ تسجيل المريض.
  const opBranchId = params.actingBranchId ?? null;
  const serviceLabel = NEW_SERVICE_LABELS[params.serviceType];
  if (!serviceLabel) throw new NewServiceError("نوع الخدمة غير صالح", 400);
  const serviceCost = Math.max(0, Math.round(Number(params.serviceCost) || 0));
  const isFree = params.isFree === true;

  // ══ **الجهوزيةُ الماليةُ — بابٌ واحدٌ أخيرٌ قبل الكتابة** (تصحيحٌ
  //  تشغيليّ) ═══════════════════════════════════════════════════════════
  //  كان مبلغٌ غائبٌ أو صفريّ في `initialPayment` يُقرأ «لم يُقبَض شيءٌ
  //  الآن» بصمت — وهذا صحيحٌ كحقيقةِ دفع، لكنّ النافذةَ لم تكن تسأل
  //  الموظّفَ عن قصده: خدمةٌ حقيقيةٌ موجبةُ الكلفة كانت تُسجَّل ودَينُها
  //  كاملٌ **بلا أن يكتب أحدٌ رقماً ولا يقرّر ذلك عمداً** — لا فرقَ بين
  //  موظّفٍ نسي الحقلَ وآخرَ قرَّر تأجيلَ القبض. فصار البابُ الأخيرَ هنا —
  //  **الكاتبُ القانونيُّ الوحيد**، فيُغلَق على كلّ الأبواب معاً (`/new-service`
  //  المباشرة، ومسارُ الخصم/التبرّع الفوريّ عبر `applyDiscountImmediatelyTx`،
  //  والبابُ التاريخيُّ لبقايا `service_discount_requests` القديمة) —
  //  لا حارسٌ في نقطةٍ واحدة يلتفّ عليه نداءٌ من أخرى.
  //
  //  **ويُستثنى فقط**: `isFree` (تبرّعٌ صريح — الخادمُ يفرض الصفرَ عليه
  //  بصرف النظر عمّا وصل، فلا معنى لإلزامه مبلغاً) و`serviceCost === 0`
  //  (استشارةٌ طبية لا كلفةَ فيها أصلاً — لا شيءَ يُقبَض). **وليس مضاعفَ
  //  سعر الجلسة**: أيّ مبلغٍ موجبٍ يكفي، جزئياً كان أو كاملاً.
  if (!isFree && serviceCost > 0) {
    const receivedNow = Math.max(0, Math.min(Number(params.initialPayment) || 0, serviceCost));
    if (receivedNow <= 0) {
      throw new NewServiceError("«أدخل المبلغ المدفوع الآن»", 400);
    }
  }

  const body = async (tx: any): Promise<NewServiceResult> => {
    const createdPayments: Payment[] = [];
    //  ══ **وكلُّ كاتبٍ للخطة يقفل صفَّ المريض أوّلاً** ═════════════════════
    //  هذه الدالّةُ قراءةٌ‑تعديلٌ‑كتابةٌ على `physio_plan` أيضاً (سطرُ
    //  `mergePhysioPlan` أدناه): تقرأ الخطةَ هنا وتكتبها بعد عشرات الأسطر.
    //  فهديّةٌ تُقيَّد في تلك الفجوة تضيع — تُكتب الخطةُ القديمةُ + الجديدُ
    //  فوقها وصفُّ الهديّة باقٍ يقول إنها قُيِّدت. فالقفلُ هو قفلُ
    //  `adjustPhysioPlanForGift` و`pricePhysiotherapy` نفسُه، فيتسلسل
    //  الثلاثةُ على صفٍّ واحد.
    //
    //  **وترتيبُ القفل ترتيبُ البيت**: القفلُ الإرشاديُّ (٩١٩) ثمّ صفُّ
    //  المريض ثمّ صفُّ الحالة — كما في `ensurePhysiotherapyCase` و
    //  `syncPatientCases` بحرفهما. وهذه الدالّةُ تنادي الأولى بعد أسطر،
    //  فلو أُخذ صفُّ المريض قبل الإرشاديّ لانقلب الترتيبُ عليهما وصار
    //  الجمودُ ممكناً.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(919, ${params.patientId})`);
    await tx.execute(sql`SELECT id FROM patients WHERE id = ${params.patientId} FOR UPDATE`);
    const patient = await storage.getPatient(params.patientId, tx);
    if (!patient) throw new NewServiceError("المريض غير موجود", 404);

    const entries = params.entries;
    const notes = params.notes ?? null;

    // Update totalCost. Extra physiotherapy sessions top up the stored plan
    // (036) — but ONLY when a plan already exists. A per-session patient
    // (يدفع مفرد) has no plan: his whole history lives on his payments, and
    // creating a one-session plan here OVERRODE that history in the counter —
    // a patient with 15 paid sessions read "1 purchased" the moment he bought
    // one more, and went deeply negative (ذي قار incident, 2026-07-29). For
    // him we write no plan: the payment rows this function creates below
    // carry the session counts, which is exactly where his counter reads.
    const newTotalCost = (patient.totalCost || 0) + serviceCost;
    const hasPlan = Array.isArray(patient.physioPlan) && patient.physioPlan.length > 0;
    const planPatch = hasPlan && entries && entries.length > 0
      ? {
        physioPlan: mergePhysioPlan(patient.physioPlan, entries.map((e) => ({
          treatmentType: e.treatmentType ?? "", sessionCount: e.sessionCount,
        }))),
      }
      : {};

    //  ══ **والهديّةُ تُوسَم بأنها قُيِّدت في الخطة** (ترحيل ٠٨٧) ═══════════
    //  هذا البابُ يرفع الخطةَ بنفسه أعلاه — فصفُّ الدفعة المجّانيّة كان
    //  يبقى `plan_credited = NULL`، ومعناه «لم يُقيَّد». فحذفُ تلك الهديّة
    //  أو تصحيحُها لاحقاً لا يُنقص الخطةَ، **فتبقى جلساتُها فيها إلى الأبد**.
    //
    //  والشرطُ `physioSessionsEnterPlan` — **الدالّةُ الواحدة** التي تجمع
    //  ركنَي الأمر: أن تدخل الجلساتُ الخطةَ فعلاً (قاعدةُ `mergePhysioPlan`
    //  نفسُها)، وأن يكون النوعُ ممّا **يقدر** `adjustPhysioPlanForGift` أن
    //  يُنقصه. فوسمٌ لا يستطيع الطرحُ الوفاءَ به وسمٌ كاذب. (كان التركيبُ
    //  مكتوباً هنا بشقَّيه، فانحرف عنه حارسُ `creditGiftToPlanTx` فقبل
    //  الاستشارةَ — فصار في موضعٍ واحد.)
    const planMerged = hasPlan && Boolean(entries && entries.length > 0);
    const creditedToPlan = (treatmentType: unknown, sessionCount: unknown) =>
      planMerged && physioSessionsEnterPlan(String(treatmentType ?? ""), Number(sessionCount) || 0);

    // ══ قسمُ «خدمة جديدة» — علاجٌ طبيعي بحكم التصنيف ═══════════════════
    //  الأنواعُ الثلاثة — جلساتٌ إضافية · استشارة · خدمة أخرى — **كلُّها
    //  علاجٌ طبيعي**، تحسمها خريطةٌ مهيكلة على نوع الخدمة لا مطابقةُ نصٍّ حرّ.
    //
    //  **والخيطُ يُفتح قبل أن يتحرّك دينار**، ومعرّفُه هو المستعمَل في
    //  الأربعة كلّها: قيدُ الكلفة، وكلفةُ الحالة، والزيارة، والدفعة. فلا
    //  يقول أحدُها قسماً ويقول الآخرُ غيرَه.
    const nsDepartment = NEW_SERVICE_DEPARTMENT[String(params.serviceType)] ?? null;
    //  هل كان الخيطُ مفتوحاً قبلنا؟ يُقرأ **قبل** الفتح كي يُذكَر في التدقيق
    //  ويُخبَر به الموظّف — فتحُ قسمٍ للمريض حدثٌ يُعلَن لا أثرٌ صامت.
    const casesBefore = await storage.getCasesByPatientId(params.patientId, tx);
    const hadPhysioBefore = Boolean(patient.isPhysiotherapy)
      || casesBefore.some((c: any) => c.caseType === "physiotherapy");
    //  **والفتحُ من إغلاقٍ يُعلَن كذلك** (§4.ar البند ٤، وجارُه البند ٣ «إغلاقٌ يُفتَح بصمت»):
    //  `ensurePhysiotherapyCase` تفتح الخيطَ المغلق، وسطرُ التدقيق يقول ذلك باسمه.
    const reopenedPhysioCase = nsDepartment === "physiotherapy"
      && casesBefore.some((c: any) => c.caseType === "physiotherapy" && c.status === "closed");
    const nsCaseId = nsDepartment === "physiotherapy"
      ? await storage.ensurePhysiotherapyCase(params.patientId, tx, params.actor, opBranchId)
      : null;
    const openedPhysioCase = nsDepartment === "physiotherapy" && !hadPhysioBefore;
    if (nsDepartment === "physiotherapy" && nsCaseId === null) {
      //  تعذّر فتحُ الخيط ⟹ **لا مال يُكتب**. قيدٌ بلا قسمٍ من مسارٍ يومي
      //  هو بالضبط ما جاء هذا الإصلاح يمنعه، فالفشلُ الصريح خيرٌ منه.
      throw new NewServiceError("تعذّر فتح حالة العلاج الطبيعي — لم تُسجَّل الخدمة", 500);
    }
    await storage.updatePatient(
      params.patientId, { totalCost: newTotalCost, ...planPatch } as any,
      //  **وقيدُ الكلفة في فرع الحركة** (ترحيل ٠٨٠) — لا في فرع التسجيل.
      "new_service", nsCaseId, tx, false, opBranchId,
    );

    // Keep the per-case split in step: the same amount the aggregate just
    // gained is added onto the case(s) the service belongs to — otherwise
    // sum(case costs) permanently diverges from total_cost.
    if (entries) {
      let distributed = 0;
      for (const entry of entries) {
        if (entry.cost > 0) {
          await storage.addToCaseCostById(params.patientId, nsCaseId!, entry.cost, tx);
          distributed += entry.cost;
        }
      }
      // The aggregate gained `serviceCost`, but the lines only account for
      // `distributed` — they differ whenever the total was typed by hand, and
      // **whenever a discount was approved**: the lines still carry the
      // standard price while the total carries the agreed one. Booking only
      // the lines left the remainder on the patient and on NO case, so
      // sum(cases) fell short of total_cost permanently — the 25,000 gap the
      // owner found on امل عويز.
      const remainder = serviceCost - distributed;
      if (remainder > 0) await storage.addToCaseCostById(params.patientId, nsCaseId!, remainder, tx);
    } else {
      await storage.addToCaseCostById(params.patientId, nsCaseId!, serviceCost, tx);
    }

    // Create payment records and visit records - either from treatmentEntries
    // or single entry.
    if (entries) {
      //  ══ **حقيقةُ الدفع منفصلةٌ عن حصّة الكلفة** (تصحيحٌ تشغيليّ —
      //  صدقُ الإيصال) ═══════════════════════════════════════════════════
      //  `entry.cost` هو حصّةُ البند من **الكلفة المتَّفَق عليها** (القياسية
      //  عبر النقطة، أو المخفَّضة عبر الاعتماد الفوريّ) — وهذا صحيحٌ ويبقى
      //  كما هو تماماً؛ به وحده تُقيَّد كلفةُ الحالة أعلاه.
      //
      //  أمّا **ما قُبض فعلاً** فحقيقةٌ مستقلّة: خصمٌ أو موافقةٌ على السعر
      //  لا يعنيان قبضاً كاملاً، والمريضُ قد يدفع جزءاً الآن ويُكمل لاحقاً.
      //  فالمقبوضُ الفعليّ (`params.initialPayment`، مقصوراً على الكلفة)
      //  **وحده** يُوزَّع على البنود — بنفس التوزيع التناسبيّ
      //  (`allocateApprovedCost`) وبنفس أوزان حصص الكلفة، لا بحصص الكلفة
      //  نفسها — ومجموعُ صفوف الدفعة يساوي المقبوضَ بالضبط لا الكلفة.
      const receivedTotal = Math.max(0, Math.min(Number(params.initialPayment) || 0, serviceCost));
      const paymentShares = isFree
        ? entries.map(() => 0)
        : allocateApprovedCost(entries.map((e) => e.cost), receivedTotal);

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        //  `caseId` صريحة في الزيارة والدفعة معاً: بدونها يعيد كلٌّ منهما
        //  الحلَّ من وسمه فينتهيان إلى حالتين مختلفتين لخدمةٍ واحدة.
        await storage.createVisit({
          patientId: params.patientId,
          branchId: opBranchId ?? patient.branchId,
          caseId: nsCaseId!,
          treatmentType: entry.treatmentType,
          details: "خدمة جديدة",
          notes: `${serviceLabel} - ${entry.treatmentType} (${entry.sessionCount} جلسة${entry.isFree === true ? " هدية" : ""})`
            + ` (تكلفة: ${entry.cost.toLocaleString("en-US")} د.ع)${notes ? ` - ${notes}` : ""}`,
        } as any, tx);

        //  ══ **الجلسةُ تُسجَّل ولو كان نصيبُها من المال صفراً** ═══════════
        //  دفعةُ البند هي **ذاكرةُ جلساته** لمريض المفرد (٠٣٦): عدّادُه يقرأ
        //  `payments.session_count` لا شيئاً آخر. فشرطُ `cost > 0` وحده كان
        //  يُسقط صفَّ كلِّ بندٍ نصيبُه صفر — والخصمُ الموزَّع على بندين قد
        //  يُنزل أحدَهما إلى صفر، فتضيع جلستُه من العدّاد نهائياً.
        //
        //  فالشرطُ صار: كلفةٌ موجبة (لا قبضٌ)، أو تبرّعٌ صريح، **أو جلسةٌ
        //  اشتُريت**. **والمبلغُ المكتوب حصّةُ هذا البند من المقبوض الفعليّ
        //  لا من كلفته** — فقد يُسجَّل صفراً على بندٍ كلفتُه موجبة، ولو لم
        //  يُقبَض شيءٌ الآن.
        //  **وسطرُ «منها مهداة»** (§4.ht) صفُّ هديةٍ بلا مبلغ كتبرّع الخدمة كلِّها — فيعرفه الاسترجاع (`freeKnown`).
        const entryFree = isFree || entry.isFree === true;
        if (entry.cost > 0 || entryFree || entry.sessionCount > 0) {
          createdPayments.push(await storage.createPayment({
            patientId: params.patientId,
            branchId: opBranchId ?? patient.branchId,
            caseId: nsCaseId!,
            amount: entryFree ? 0 : (paymentShares[i] ?? 0),
            isFreeSessions: entryFree,
            //  ══ **والمدفوعةُ تُوسَم كالمُهداة — `planPatch` رفعتهما معاً** ══
            //  الدمجُ أعلاه لا يسأل عن المجّانيّة إطلاقاً: كلُّ بندٍ يدخل
            //  `mergePhysioPlan`. فوسمُ الهديّة وحدها كان يُبقي صفَّ البند
            //  المدفوع `NULL` («لم يُقيَّد») وجلساتُه في الخطة فعلاً —
            //  فتصحيحُه لاحقاً من «مدفوع» إلى «مجاني» يقرؤه
            //  `reconcileGiftPlanTx` صفّاً جديداً فيضيف جلساتِه **ثانيةً**
            //  (خطةُ عشرٍ + خدمةُ خمسٍ = ١٥، ثمّ ٢٠ بعد التصحيح).
            //
            //  **ومعنى الوسم واحد**: «جلساتُ هذا الصفّ في الخطة الآن» —
            //  مُهدىً كان أم مدفوعاً (مراجعةُ Codex الخامسة). فالوسمُ يتبع
            //  ما فعله `planPatch` لا وصفَ المال.
            planCredited: creditedToPlan(entry.treatmentType, entry.sessionCount),
            notes: `${serviceLabel} - ${entry.treatmentType} (${entry.sessionCount} جلسة${entry.isFree === true ? " هدية" : ""})${notes ? ` - ${notes}` : ""}`,
            paymentTreatmentType: entry.treatmentType,
            sessionCount: entry.sessionCount,
          } as any, tx));
        }
      }
    } else {
      const sc = params.sessionCount ?? null;
      await storage.createVisit({
        patientId: params.patientId,
        branchId: opBranchId ?? patient.branchId,
        caseId: nsCaseId!,
        treatmentType: params.paymentTreatmentType || null,
        details: "خدمة جديدة",
        notes: `${serviceLabel}${sc ? ` (${sc} جلسة)` : ""}`
          + ` (تكلفة: ${serviceCost.toLocaleString("en-US")} د.ع)${notes ? ` - ${notes}` : ""}`,
      } as any, tx);

      // Record ONLY the amount actually paid now (may be partial or zero).
      // The service still raised totalCost above, so any unpaid part stays
      // as a remaining balance the accountant collects later.
      const paidNow = Math.max(0, Math.min(Number(params.initialPayment) || 0, serviceCost));
      if (paidNow > 0 || isFree) {
        createdPayments.push(await storage.createPayment({
          patientId: params.patientId,
          branchId: opBranchId ?? patient.branchId,
          caseId: nsCaseId!,
          amount: isFree ? 0 : paidNow,
          isFreeSessions: isFree,
          //  هذا الفرعُ بلا `entries`، فـ`planPatch` لم يمسّ الخطةَ إطلاقاً:
          //  هديّةٌ مُنحت ولم تُقيَّد — وهو ما يقوله `false` بصدق.
          planCredited: isFree ? false : undefined,
          notes: `${serviceLabel}${sc ? ` (${sc} جلسة)` : ""}${notes ? ` - ${notes}` : ""}`,
          paymentTreatmentType: params.paymentTreatmentType || null,
          sessionCount: sc ? Number(sc) : null,
        } as any, tx));
      }
    }

    const giftSessions = (entries ?? []).filter((e) => e.isFree === true).reduce((s, e) => s + (e.sessionCount || 0), 0);
    await logAudit({
      entityType: "patient", entityId: params.patientId, action: "update",
      userId: params.actor.userId, userName: params.actor.userName,
      branchId: opBranchId ?? patient.branchId,
      ipAddress: params.audit?.ipAddress ?? null,
      userAgent: params.audit?.userAgent ?? null,
      notes: `خدمة جديدة (${serviceLabel}) بكلفة ${serviceCost.toLocaleString("en-US")} د.ع`
        + `${isFree ? " — مجّانية (تبرع معتمد)" : ""}`
        + `${giftSessions > 0 ? ` — منها ${giftSessions} جلسة هدية من الدكتور ياسر` : ""}`
        + `${openedPhysioCase ? " — وفُتحت حالة علاج طبيعي للمريض" : ""}`
        + `${reopenedPhysioCase ? " — وأُعيد فتح حالة العلاج الطبيعي المغلقة" : ""}`,
      tx,
    });

    return { newTotalCost, openedPhysiotherapyCase: openedPhysioCase, caseId: nsCaseId, createdPayments };
  };

  return params.tx ? await body(params.tx) : await db.transaction(body);
}
