export * from "./models/auth";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { pgTable, text, serial, integer, smallint, bigint, bigserial, boolean, timestamp, varchar, date, jsonb, numeric, check, foreignKey, index, unique, uniqueIndex, primaryKey, customType } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const branches = pgTable("branches", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(), // بغداد، كربلاء، ذي قار، الموصل، كركوك
  location: text("location"),
  createdAt: timestamp("created_at").defaultNow(),
  //  **مغلقٌ مؤقتاً** (ترحيل ٠٩٤، §4.bw): يختفي من قوائم العمل الجديد ولا يدخله موظّفوه، وتاريخُه باقٍ.
  temporarilyClosed: boolean("temporarily_closed").notNull().default(false),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: integer("closed_by"),
  //  **من أيّ يومٍ تُحسب عدّاداتُ أجهزة الفرع من تنفيذ الخطط ويُقفَل الإدخالُ اليدويّ** (ترحيل ١١١، §4.cn). فارغٌ = اليدويّ.
  physioCountsFrom: date("physio_counts_from"),
});

// Update users to associate with a branch
export const users = pgTable("users", {
  id: varchar("id").primaryKey(), // Replit Auth sub
  email: varchar("email").unique(),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  branchId: integer("branch_id").references(() => branches.id),
  role: text("role").default("staff"), // admin, staff
  createdAt: timestamp("created_at").defaultNow(),
});

export const patients = pgTable("patients", {
  id: serial("id").primaryKey(),
  // الهوية العلنية الدائمة (migration 052): WB-01629. تُطبع وتُقال وتُرسَل
  // عبر تلغرام ويُبحَث بها. تولّدها القاعدة من تسلسل مخصَّص ولا يختارها
  // عميل، ولا تتغيّر أبداً بعد الإنشاء — ولا تُشتقّ من أي بيانٍ للمريض.
  // و`id` يبقى المفتاح الداخلي لكلّ الصلات؛ هذا للبشر لا للجداول.
  patientCode: text("patient_code").notNull(),
  name: text("name").notNull(),
  // رقم الاتصال الأساسي — بالمريض أو بالمسؤول عنه (طفل برقم أبيه مثلاً).
  // `phone` هو ما كتبه الموظف حرفياً ولا يُمسّ؛ الأعمدة الثلاثة تحته
  // مشتقّة منه عبر `shared/phone.ts` (migration 043). عمداً nullable على
  // مستوى القاعدة: آلاف الصفوف القديمة بلا رقم، والإلزام يُفرض في طبقة
  // الـAPI للمرضى الجدد وحدهم.
  phone: text("phone"),
  phoneE164: text("phone_e164"),       // +9647701234567 — مفتاح المطابقة وكشف التكرار
  phoneCountry: text("phone_country"), // IQ | TR | ISO أخرى | INTL
  phoneStatus: text("phone_status"),   // ok | needs_review
  // ترحيل ١٤٧ (§4.ef): رقمٌ مشترك مع قريبٍ له ملفّ — الملفُّ الذي أُكّد عليه الرقم وصلتُه بهذا المريض. يكتبهما الخادمُ وحده بعد فحص الرقم
  // (`duplicate_guard.ts`)، وتُنزعان من كلّ طلبٍ يرسلهما مباشرة. والمفتاحُ `ON DELETE SET NULL` في الترحيل.
  phoneSharedWithPatientId: integer("phone_shared_with_patient_id"),
  phoneSharedRelation: text("phone_shared_relation"),

  // ══ إشعاراتُ واتساب — قرارٌ صغير عند التسجيل (ترحيل ٠٦٢) ═════════════
  // **الافتراضُ في القاعدة `FALSE` عمداً**، والنموذجُ الجديد يرسل `true`.
  // فالمرضى القدامى لا يستيقظون على رسالةِ ترحيبٍ بعد النشر — وهذا هو
  // الفرقُ بين ميزةٍ تبدأ اليوم وبين رسالةٍ جماعية لم يطلبها أحد.
  whatsappNotificationsEnabled: boolean("whatsapp_notifications_enabled").notNull().default(false),
  // مَن قرّر ومتى — الموافقةُ واقعةٌ تُسجَّل لا رايةٌ تُرفع.
  whatsappConsentAt: timestamp("whatsapp_consent_at", { withTimezone: true }),
  whatsappConsentByUserId: integer("whatsapp_consent_by_user_id"),

  // ══ أعمدةُ البحث المشتقّة (migration 054) ════════════════════════════
  // `GENERATED ALWAYS … STORED`: تحسبها القاعدة عند كل كتابة، فلا تُدرَج ولا
  // تُحدَّث من التطبيق أبداً — ولذلك تُسقطها `createInsertSchema` تلقائياً.
  //
  // **ولماذا عمودٌ لا فهرسُ تعبير**: فهرسُ التعبير كان يُسرّع الترشيح ثمّ
  // يعيد استدعاء المطبِّع لكل صفٍّ عند إعادة الفحص والترتيب — قياسٌ على
  // ٦٠٬٠٠٠ صفّ: ١٢٤٤ مللي ثانية. والعمود المخزَّن ٣٠. والفرقُ ليس تحسيناً
  // تجميلياً: هو الفرق بين `Bitmap Index Scan` و`Parallel Seq Scan`.
  //
  // مصدرُهما `patient_search_norm` و`patient_digits_only`، وهما مطابقتان
  // خطوةً بخطوة لـ`shared/patient_search.ts` — واختبارٌ يحرس التطابق.
  nameNorm: text("name_norm").generatedAlwaysAs(sql`patient_search_norm(name)`),
  phoneDigits: text("phone_digits").generatedAlwaysAs(sql`patient_digits_only(phone)`),
  codeDigits: text("code_digits").generatedAlwaysAs(sql`patient_digits_only(patient_code)`),
  address: text("address"),
  /** المحافظة (ترحيل ١١٤، §4.cq) — من `GOVERNORATE_OPTIONS` في `shared/intake_sheet.ts`؛ إلزاميةٌ في «استمارة المراجع» وحدها. */
  governorate: text("governorate"),
  referralSource: text("referral_source").notNull(), // الجهة المحول منها
  // كيف عرف «الشخص الآخر» بالمركز — يُملأ فقط حين تكون الجهة «من شخص آخر».
  // عمود مستقل لا جزء من referral_source، لأن الإحصاءات تجمّع بذلك العمود.
  referralSubSource: text("referral_sub_source"),
  referralNotes: text("referral_notes"), // ملاحظات إضافية عن الجهة المحول منها
  age: text("age").notNull(),
  weight: text("weight"),
  height: text("height"),
  medicalCondition: text("medical_condition").notNull(),
  injuryCause: text("injury_cause"),
  injuryDate: date("injury_date"),
  /** تاريخُ الإصابة حين لا تاريخ (ترحيل ١١٤): `congenital` «منذ الولادة» · `unknown` «غير معروف» — ولا يجتمع مع `injury_date`. */
  injuryDateStatus: text("injury_date_status"),
  /** **«سبب المراجعة»** (ترحيل ١٢١، §4.da) — شكوى المراجع بكلماته يكتبها الاستقبالُ في استمارة العلاج الطبيعي، منفصلةً عن «التشخيص» الذي يكتبه الفاحص. */
  presentingComplaint: text("presenting_complaint"),
  /**
   * **بُعدُ تقريرٍ تاريخيّ** («جديد» / «قديم») — يبقى مقروءاً كما هو.
   *
   * ولم يعد نموذجُ التسجيل يسأله (ترحيل ٠٦٥): كان جوابُه الإداريُّ يقع
   * أثراً سريرياً عبر `isLegacyPatient` فيُعفي من المعاينة مَن لم يُقصَد
   * إعفاؤه. والسؤالُ السريريُّ صار على الحلقة (`servicePath`)، وهذا العمود
   * بقي لما بُني له أصلاً: التقارير، والصفوفُ القائمة، وتصحيحُ الإدارة من
   * «تعديل مريض». والخادمُ يختم الجديدَ `'new'` — وهو الصدق: الصفُّ أُنشئ
   * اليوم.
   */
  patientClassification: text("patient_classification"),
  /**
   * **سبق أن تعامل أو اشترى من المركز قبل تسجيله في النظام** (ترحيل ٠٦٥).
   *
   * واقعةٌ إدارية وحدها. **ولا تعني**: إعفاءً من معاينة · ولا جهازاً قائماً ·
   * ولا حلقةً مسلَّمة · ولا شراءً مؤكَّداً · ولا استثناءً في مسار العمل.
   * ولا يُشتقّ منها صفٌّ واحد في أيّ جدولٍ آخر — التفاصيلُ في
   * `shared/service_path.ts`.
   *
   * **ثلاثيةٌ كـ`servicePath`**: `NULL` = لم يُسأل (صفٌّ سابقٌ للترحيل) ·
   * `TRUE`/`FALSE` = جوابٌ صريحٌ من الموظّف. و`FALSE` **ليست فراغاً**:
   * ختمُها على صفٍّ قديم يقول «نعلم أنه لم يتعامل معنا» — وهذا كذب.
   * والتسجيلُ الجديد يكتب بولياناً صريحاً دائماً، والتعديلُ لا يكتب إلّا
   * بولياناً صريحاً (نقطةُ الخنق في `PUT /api/patients/:id`).
   */
  hadPriorCenterHistory: boolean("had_prior_center_history"),
  generalNotes: text("general_notes"),
  
  // Branch tracking
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  
  // For amputees
  isAmputee: boolean("is_amputee").default(false),
  amputationSite: text("amputation_site"),
  prostheticType: text("prosthetic_type"), // نوع الطرف
  siliconType: text("silicon_type"), // نوع السليكون
  siliconSize: text("silicon_size"), // حجم السليكون
  suspensionSystem: text("suspension_system"), // نظام التعليق
  footType: text("foot_type"), // نوع القدم
  footSize: text("foot_size"), // حجم القدم
  kneeJointType: text("knee_joint_type"), // نوع مفصل الركبة
  
  // For physiotherapy
  isPhysiotherapy: boolean("is_physiotherapy").default(false),
  diseaseType: text("disease_type"),
  injuryType: text("injury_type"), // نوع الإصابة (legacy)
  injuryArea: text("injury_area"), // منطقة الإصابة (legacy)
  injuries: text("injuries"), // JSON array of {type, area, side} objects
  treatmentType: text("treatment_type"), // نوع العلاج
  // The physiotherapy course the patient BOUGHT: [{treatmentType, sessionCount}]
  // (migration 036). Written by «الكلفة والجلسات» and topped up by «جلسات علاج
  // إضافية», it is what the session counter measures consumption against.
  // NULL on patients from the old flow, whose sessions live on their payments —
  // the counter falls back to those, so nothing about them changes.
  physioPlan: jsonb("physio_plan").$type<{ treatmentType: string; sessionCount: number }[]>(),

  // For medical support (مساند طبية)
  isMedicalSupport: boolean("is_medical_support").default(false),
  supportType: text("support_type"), // نوع المسند
  injurySide: text("injury_side"), // جهة الاصابة
  
  totalCost: integer("total_cost").default(0), // in IQD
  createdAt: timestamp("created_at").defaultNow(),

  // ══ سلّةُ المحذوفات — حالةٌ على الملفّ لا هدمٌ له (ترحيل ٠٦٨) ═══════════
  /**
   * **الحذفُ العاديّ لم يعد يهدم شيئاً.** `NULL` = ملفٌّ فعّال، وهو الشرطُ
   * الوحيد الذي يفصل الفعّالَ عن المحذوف في كلّ قارئٍ تشغيليّ.
   *
   * **ولا صفَّ تابعاً واحداً يُمَسّ**: المعايناتُ بأختامها · أوامرُ التصنيع
   * بسجلّها · الدفعاتُ وقيودُ الكلف · الفواتيرُ والأقساط · المبالغُ
   * المعلَّقة · جهاتُ الاتصال — كلُّها تبقى بايتاً بايت، وتخرج من النظام
   * الفعّال لأن **صاحبَها** خرج لا لأنها تغيّرت. والاستعادةُ تُزيل هذه
   * الحالةَ فحسب، فتعود الصفوفُ نفسُها بمعرّفاتها ومبالغها.
   */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  //  بطاقةُ المريض في تلغرام (ترحيل ٠٩٣، §4.bv) — تُفتح لمن فُعّلت له صراحةً.
  patientCardEnabled: boolean("patient_card_enabled").notNull().default(false),
  patientCardEnabledAt: timestamp("patient_card_enabled_at", { withTimezone: true }),
  patientCardEnabledBy: integer("patient_card_enabled_by"),
  deletedByUserId: integer("deleted_by_user_id"),
  /**
   * **لقطةُ اسمِ مَن حذف — لا `join`**: الحسابُ قد يُعاد تسميتُه أو يُحذف،
   * ويبقى سطرُ السلّة مقروءاً. نفسُ درس `doctor_name` على المعاينة (٠٢٨).
   */
  deletedByName: text("deleted_by_name"),
  deletedByRole: text("deleted_by_role"),
  /** **إلزاميّ حين يكون الصفُّ محذوفاً** — تفرضه القاعدة لا الشاشةُ وحدها. */
  deletedReason: text("deleted_reason"),
  /**
   * **نهايةُ مدّة الاستعادة** — يولّدها الخادمُ من ختم الحذف
   * (`RESTORE_WINDOW_DAYS`)، وتُقارَن بـ`NOW()` في القاعدة داخل المعاملة.
   * **فساعةُ المتصفّح لا تُقرَّر بها استعادةٌ ولا يُمنَع بها ملفّ.**
   */
  restoreUntil: timestamp("restore_until", { withTimezone: true }),
  /**
   * **لقطةُ الحال الماليّ يوم الحذف — للتدقيق والعرض وحدها.**
   *
   * والمالُ نفسُه يبقى في `payments` و`cost_entries` و`total_cost` كما هو،
   * **فليست مصدرَ حقيقةٍ ماليّاً** ولا يُحسَب منها تقرير. تجيب سؤالاً واحداً
   * بعد شهور: بماذا كان الملفُّ يوم حُذف؟
   */
  deletedTotalCost: integer("deleted_total_cost"),
  deletedTotalPaid: integer("deleted_total_paid"),
  deletedRemaining: integer("deleted_remaining"),
  deletedPendingJson: jsonb("deleted_pending_json").$type<Record<string, number>>(),
  /** أَلَزِم المسؤولُ العام لهذا الحذف؟ يُقرأ في السلّة بلا إعادة حساب. */
  deletedNeededAdmin: boolean("deleted_needed_admin"),
}, (t) => [
  //  ══ **ولا بياناتِ حذفٍ نصفَ مكتوبة** (ترحيل ٠٦٨) ══════════════════════
  //  صفٌّ محذوفٌ بلا سببٍ أو بلا مهلةِ استعادة يجعل السلّة تعرض فراغاً
  //  ويجعل الاستعادةَ بلا حدّ. والقاعدةُ تمنع الحالةَ المستحيلة من الوجود.
  check("patients_deleted_shape_check", sql`
    ${t.deletedAt} IS NULL
    OR (COALESCE(BTRIM(${t.deletedReason}), '') <> ''
        AND ${t.restoreUntil} IS NOT NULL
        AND ${t.restoreUntil} > ${t.deletedAt})`),
  //  ══ وعكسُها: لا ذرّةَ حذفٍ — أحدَ عشرَ عموداً لا أربعة — على ملفٍّ فعّال
  //     (تشديدٌ في نفس ٠٦٨، مراجعة ٢٠٢٦-٠٨-٢٤؛ راجع الشرحَ الكامل في
  //     server/migrations/068_patient_trash.ts) ══════════════════════════
  check("patients_active_clean_check", sql`
    ${t.deletedAt} IS NOT NULL
    OR (${t.restoreUntil} IS NULL
        AND ${t.deletedByUserId} IS NULL
        AND ${t.deletedByName} IS NULL
        AND ${t.deletedByRole} IS NULL
        AND ${t.deletedReason} IS NULL
        AND ${t.deletedTotalCost} IS NULL
        AND ${t.deletedTotalPaid} IS NULL
        AND ${t.deletedRemaining} IS NULL
        AND ${t.deletedPendingJson} IS NULL
        AND ${t.deletedNeededAdmin} IS NULL)`),
  //  ══ واللقطةُ الماليةُ تُكتب كاملةً أو لا تُكتب — لا نصفَ لقطة (تشديدٌ
  //     في نفس ٠٦٨، مراجعة ٢٠٢٦-٠٨-٢٤) ═══════════════════════════════════
  //  الحقولُ الخمسةُ تُكتب معاً دائماً حين `deletedAt` مكتوب
  //  (`computeSnapshot` تضمنها جميعاً بلا مسارٍ جزئيّ)، مع مساواةِ الحساب
  //  ووجودِ المفاتيح الخمسة داخل `deletedPendingJson` — فلا «NULL-كصفر»
  //  ولا لقطةٌ ناقصة. **وأعمدةُ الفاعل بلا هذا الشرط عمداً**: نوعُ الجلسة
  //  `TrashSessionLike` يُعلن `userId` و`role` و`displayName` اختياريةً
  //  صراحةً، فإلزامُها هنا `NOT NULL` كان يدّعي ضماناً لا يملكه الكود.
  check("patients_deleted_financial_snapshot_check", sql`
    ${t.deletedAt} IS NULL
    OR (${t.deletedTotalCost} IS NOT NULL
        AND ${t.deletedTotalPaid} IS NOT NULL
        AND ${t.deletedRemaining} IS NOT NULL
        AND ${t.deletedPendingJson} IS NOT NULL
        AND ${t.deletedNeededAdmin} IS NOT NULL
        AND ${t.deletedRemaining} = ${t.deletedTotalCost} - ${t.deletedTotalPaid}
        AND ${t.deletedPendingJson} ? 'pendingCharges'
        AND ${t.deletedPendingJson} ? 'pendingDiscounts'
        AND ${t.deletedPendingJson} ? 'pendingPriceRequests'
        AND ${t.deletedPendingJson} ? 'openFollowups'
        AND ${t.deletedPendingJson} ? 'openSettlements')`),
  //  **فهرسُ الفعّالين — الجزئيّ هو المهمّ**: كلُّ قارئٍ تشغيليّ يصفّي «غير
  //  محذوف»، وهم السوادُ الأعظم، فيخدمهم الفهرسُ بلا أن يثقله المحذوفون.
  index("ix_patients_active_branch").on(t.branchId, t.createdAt.desc())
    .where(sql`deleted_at IS NULL`),
  //  وفهرسا السلّة: الأحدثُ حذفاً أوّلاً، إجمالاً وضمن الفرع.
  index("ix_patients_trash").on(t.deletedAt.desc()).where(sql`deleted_at IS NOT NULL`),
  index("ix_patients_trash_branch").on(t.branchId, t.deletedAt.desc())
    .where(sql`deleted_at IS NOT NULL`),
  //  ومهلةُ الاستعادة: «ما زال قابلاً للاستعادة» و«انقضت مدّته».
  index("ix_patients_restore_until").on(t.restoreUntil)
    .where(sql`deleted_at IS NOT NULL`),
  //  و«يستعمله أيضاً» (ترحيل ١٤٨، §4.ef): مَن يشير إلى هذا الملفّ برقمه — في كلّ فتحٍ للملفّ وفي الحذف النهائيّ والدمج.
  index("ix_patients_phone_shared_with").on(t.phoneSharedWithPatientId)
    .where(sql`phone_shared_with_patient_id IS NOT NULL`),
]);

// ── Independent cases per patient (Phase 1 foundation) ──────────────────────
// One patient identity, but each specialty (physiotherapy / prosthetic /
// medical_support) is its OWN case with its own details, cost, visits and
// payments. This replaces the flat, physio-centric patient row where all
// case types shared one set of columns (the source of the merge/payment bugs).
// The legacy patient columns/flags remain populated in parallel until later
// phases cut over, so this table is purely additive and non-breaking.
export const patientCases = pgTable("patient_cases", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  caseType: text("case_type").notNull(), // physiotherapy | prosthetic | medical_support
  status: text("status").notNull().default("active"), // active | closed
  cost: integer("cost").notNull().default(0), // total cost for THIS case, IQD
  // Who owns this cost figure. 'auto' = derived (migration/sync/cost-floor) and
  // MAY be adjusted by the automatic cost floor; 'manual' = a human priced it
  // (per-case ✏️ editor, تخصيص, add-case-type) and automation must NEVER touch it.
  costSource: text("cost_source").notNull().default("auto"), // auto | manual
  // Type-specific fields live here (amputationSite, prostheticType, siliconSize,
  // diseaseType, supportType, …) so each case owns its own details.
  details: jsonb("details").$type<Record<string, any>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // ONE case row per (patient, type) — the database-level backstop against
  // concurrent syncPatientCases runs duplicating a case. Also created by
  // migration 020 (after de-duplicating) for existing databases.
  uniqueIndex("uq_patient_cases_patient_type").on(t.patientId, t.caseType),
  /**
   * يقبله المفتاح المركّب في `patientDeviceEpisodes`.
   *
   * **قيدُ تفرّدٍ لا فهرسَ تفرّد**: `drizzle-kit push` يضيف المفاتيح الأجنبية
   * **قبل** أن ينشئ الفهارس، فمفتاحٌ يشير إلى فهرسٍ لم يُنشأ بعد يسقط بـ
   * «no unique constraint matching given keys». والقيد يُكتب داخل
   * `CREATE TABLE` فيسبقها جميعاً. (وPostgres يبني له فهرساً ضمناً، فلا
   * فرق في الأثر.)
   *
   * ولا يضيف شرطاً جديداً على البيانات — `id` مفتاحٌ أساسي أصلاً فالزوج
   * فريدٌ حتماً.
   */
  unique("uq_patient_cases_id_patient").on(t.patientId, t.id),
]);

// ── حلقات أجهزة المريض (migration 049) ──────────────────────────────────────
// **عملية شراء جهاز واحد.** المريض يشتري طرفاً، يُصنَّع ويُسلَّم، ثم يعود بعد
// سنتين ليشتري طرفاً آخر من النوع نفسه — و`patient_cases` خيطُ اختصاصٍ دائم
// (صفٌّ واحد لكل نوع) لا يتّسع لشراءين، و`prosthetic_work_orders` مهمّةُ
// تصنيع تبدأ بعد المعاينة والتخصيص. فالحلقة هي الكيان الذي **يبدأ قبلهما
// وينتهي بعدهما**: من قرار الشراء إلى صيانةٍ بعد سنوات.
//
// والقسمة صارمة: الحلقة تملك **الشراء** (الهوية، التسلسل، الحالة، السعر
// المتفق عليه)، وأمرُ التصنيع يملك **التنفيذ** (الخبير، المراحل، الموعد،
// التسليم). ولا حقيقة مكرَّرة في الاثنين — فلا مصدر ثانٍ ينحرف.
export const patientDeviceEpisodes = pgTable("patient_device_episodes", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  // خيط الاختصاص. إلزامي: شراءٌ بلا خيط لا معنى له.
  // و`serviceType` غير موجود عمداً — يُشتقّ من `patientCases.caseType`،
  // والحالة واحدة لكل نوع فيكفي `caseId` لكل فهرس ولكل استعلام.
  caseId: integer("case_id").references(() => patientCases.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  /** ترتيب الجهاز داخل خيطه: ١، ٢، ٣… فيُقال «طرف صناعي #٢» بلا حساب. */
  sequenceNumber: integer("sequence_number").notNull(),
  status: text("status").notNull().default("awaiting_exam"),
  /**
   * السعر المتفق عليه لهذا الجهاز وحده — لا مجموع الخيط.
   * يبقى صفراً حتى تُبنى نقطة اعتماده («تخصيص») في مرحلة لاحقة.
   */
  agreedCost: integer("agreed_cost").notNull().default(0),
  /** خاناتُ الجهاز التي يملؤها الاستعلاماتُ عند «اشترى» حين تركها الطبيب (ترحيل ١١٥، §4.cq) — وكلمةُ الطبيب تغلب عند القراءة. */
  deviceSpecs: jsonb("device_specs").$type<Record<string, string>>().notNull().default({}),
  /**
   * **ما طُلب شراؤه** (ترحيل ٠٦٠): جهازٌ كامل أو أحدُ أجزاء الطرف الثمانية.
   *
   * المريضُ العائد نادراً ما يطلب طرفاً كاملاً — تنكسر ركبةٌ أو يبلى غلاف.
   * وكان الجزءُ يُكتب في ملاحظةٍ حرّة إن كُتب، فلا يُبحَث ولا يُحصى ولا
   * يقرؤه الطبيبُ في طلبه. والقيمُ في `shared/prosthetic_parts`.
   *
   * و`full_device` **محايدةٌ عمداً**: هذا الجدول مشترَك بين الأطراف
   * والمساند، فقيمةٌ اسمُها «طرفٌ كامل» على حلقةِ مسندٍ كذبٌ في العمود
   * نفسه. والعنوانُ يُشتقّ من نوع الخدمة عند العرض.
   */
  requestedItem: text("requested_item").notNull().default("full_device"),
  /**
   * الجزءُ وحده — **مشتقٌّ من `requestedItem` ومحروسٌ بقيدٍ يلازمه**:
   * جهازٌ كامل ⟺ `NULL`، وجزءٌ ⟺ الاسمُ نفسه. وعمودان لأن السؤالين
   * مختلفان، ولأن «كم ركبةً بعنا» يصير فهرساً ضيّقاً لا مسحَ جدول.
   *
   * **وأنّ الأجزاء للأطراف وحدها** شرطٌ عبر جدولين (نوعُ الحالة على
   * `patientCases`)، و`CHECK` لا تقرأ جدولاً آخر — فيُحرَس في المخزن.
   */
  component: text("component"),
  /**
   * **الأجزاءُ الإضافيّة في الطلب نفسِه** (ترحيل ١١٦، §4.ct): قالبٌ وسليكونٌ وقدمٌ في استمارةٍ واحدة. الأوّلُ في `requestedItem`/`component`
   * كما كان، وما بعده هنا بترتيب الورقة — فارغٌ لجهازٍ كامل ولطلبِ جزءٍ واحد. والكلُّ يُقرأ بـ`requestedParts` لا بعمودٍ وحده.
   */
  extraComponents: text("extra_components").array().notNull().default(sql`'{}'::text[]`),
  /**
   * **لحظةُ بيع أجزاءٍ جاهزة بلا أمر تصنيع** (ترحيل ١١٧، §4.cu): السليكونُ والقدمُ وأخواتُهما تُسلَّم يومَ البيع، فالجهازُ `delivered`
   * بلا أمر. وبه يُعدّ البيعُ ويُلغى. (القالبُ والغلافُ الإسفنجيّ والجهازُ الكامل أمرُ تصنيعٍ كما كان، وهذا `NULL` لها.)
   */
  soldReadyAt: timestamp("sold_ready_at", { withTimezone: true }),
  /** **أسطرُ السعر لكلّ جزء** (ترحيل ١١٧): `[{item, originalPrice, discountAmount, finalPrice}]`، ومجموعُها `agreedCost`. */
  saleLines: jsonb("sale_lines"),
  /**
   * **مسارُ هذه العملية بعينها** (ترحيل ٠٦٥): `exam` أو `no_exam`.
   *
   * سؤالٌ عن **الطلب** لا عن صاحبه: «هل يحتاج هذا الجهازُ تقييمَ طبيب قبل
   * المتابعة؟». يُسأل مرّةً عند فتح الطلب، ويحسم بعدها طابورَ الطبيب
   * وبوّابةَ التصنيع — **بلا رجوعٍ إلى تصنيف المريض في أيّ اتجاه**.
   *
   * **و`NULL` غيابُ سؤالٍ لا قيمةٌ ثالثة**: حلقةٌ وُلدت قبل ٠٦٥ لم يُسأل
   * عنها أحد ومسارُها غيرُ معلوم، فتُقرأ **بالقاعدة القديمة حرفاً بحرف**
   * (`isLegacyPatient`). ولا تُكتب `NULL` على حلقةٍ جديدة أبداً.
   */
  servicePath: text("service_path"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * **آخرُ دخولٍ إلى طابور المعاينة** (ترحيل ٠٧٧) — لا لحظةُ فتح الطلب.
   *
   * «منذ متى ينتظر الطبيبَ» سؤالٌ عن **الدخول الحاليّ** إلى الطابور: طلبٌ
   * فُتح قبل شهرين ثمّ «لم يشترِ» ثمّ «عاد للشراء» اليوم ينتظر منذ اليوم.
   * فيُكتب هنا عند كلّ عودةٍ إلى `awaiting_exam` (`revertEpisodeToAwaitingExam`)
   * وعند الإنشاء (افتراضُ القاعدة). و`created_at` **لا يُعاد كتابتُه أبداً**
   * — هو تاريخُ الطلب الحقيقيّ. والقارئُ يستعمل `COALESCE(awaiting_since,
   * created_at)`: صفٌّ سابقٌ للترحيل (`NULL`) يُقرأ بالقاعدة القديمة.
   */
  awaitingSince: timestamp("awaiting_since", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  /**
   * **وسمُ البطلان الإداريّ** (ترحيل ٠٦٤) — يرفع السلطةَ ولا يمحو الشهادة.
   *
   * حلقةٌ سُلِّمت فعلاً واقعةٌ فيزيائية: المريضُ يحمل الجهاز. فتحويلُ حالتها
   * إلى «ملغاة» وتصفيرُ ختم تسليمها يكتب ماضياً لم يقع. والوسمُ يُخرجها من
   * الطوابير والسلطة التجارية ويُبقي تاريخَها كما هو.
   *
   * وحلقةٌ لم تُسلَّم بعد تأخذ الوسمَ **وحالةَ `cancelled`** معاً — تلك
   * حالتُها الصحيحة فعلاً، ولا شهادةَ تُمحى.
   */
  adminVoidReversalId: integer("admin_void_reversal_id"),
  /**
   * **الشروطُ التجاريةُ المُهيكَلة لبيع الجزء المبسّط** (ترحيل ٠٧٠،
   * المرحلة الرابعة) — الأصلُ ونوعُ السعر. `agreed_cost` أعلاه يبقى
   * **النهائيَّ** القانونيّ وحده؛ العمودان هنا يقولان مِمَّ تكوَّن ذلك
   * الرقم، لا رقماً ثانياً. `NULL` لكلّ ما ليس بيعَ جزءٍ بلا معاينة —
   * جهازٌ كامل، أو مسند، أو حلقةٌ على مسار المعاينة، أو صفٌّ قبل هذا
   * الترحيل — صدقٌ لا نقص.
   */
  componentSaleOriginalPrice: integer("component_sale_original_price"),
  componentSalePriceKind: text("component_sale_price_kind"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // الحالات الخمس محروسةً في القاعدة لا في التطبيق: قيمةٌ مخترَعة من سكربت
  // أو من Console تُردّ عند الكتابة لا تُكتشَف بعد شهر.
  check("patient_device_episodes_status_check",
    sql`${t.status} IN ('awaiting_exam', 'examined', 'in_manufacturing', 'delivered', 'cancelled')`),
  //  التسعةُ محروسةً في القاعدة (ترحيل ٠٦٠) — قيمةٌ مخترَعة تُردّ عند الكتابة.
  check("patient_device_episodes_requested_item_check",
    sql`${t.requestedItem} IN ('full_device', 'socket', 'silicone', 'knee', 'tube', 'adapter', 'foot', 'foam_cover', 'foot_shell')`),
  //  **العمودان متلازمان**: طرفٌ كامل ⟺ لا جزء، وجزءٌ ⟺ الاسمُ نفسه فيهما.
  //  فلا صفَّ يقول «طرف كامل» ويحمل ركبةً، ولا عكسُه.
  //
  //  و`IS NOT NULL` **صريحةٌ عمداً**: `component = requested_item` وحدها
  //  تُقيَّم `NULL` حين يكون العمود فارغاً، و`CHECK` تقبل `NULL` (لا تردّ
  //  إلّا `FALSE`) — فصفٌّ يقول «ركبة» بلا جزءٍ كان يمرّ. كشفه اختبارُ
  //  التطابق حين حاول كتابته فقُبل.
  check("patient_device_episodes_component_check",
    sql`(${t.requestedItem} = 'full_device' AND ${t.component} IS NULL) OR (${t.requestedItem} <> 'full_device' AND ${t.component} IS NOT NULL AND ${t.component} = ${t.requestedItem})`),
  //  مسارُ العملية (ترحيل ٠٦٥): قيمتان تُكتبان، و`NULL` للحلقة التي وُلدت
  //  قبل السؤال — مقبولةٌ صراحةً لأنها غيابُ جوابٍ لا جوابٌ ثالث.
  check("patient_device_episodes_service_path_check",
    sql`${t.servicePath} IS NULL OR ${t.servicePath} IN ('exam', 'no_exam')`),
  //  ══ بيعُ الجزء المُهيكَل (ترحيل ٠٧٠) — الاثنان معاً أو لا شيء ══════════
  check("pde_component_sale_shape_check",
    sql`(${t.componentSaleOriginalPrice} IS NULL AND ${t.componentSalePriceKind} IS NULL)
        OR (${t.componentSaleOriginalPrice} IS NOT NULL AND ${t.componentSalePriceKind} IS NOT NULL)`),
  //  والأهليّة: جزءٌ حقيقيّ لا جهازاً كاملاً، ومسارُ العملية بعينه.
  check("pde_component_sale_eligibility_check",
    sql`${t.componentSaleOriginalPrice} IS NULL
        OR (${t.requestedItem} <> 'full_device' AND ${t.servicePath} = 'no_exam')`),
  //  والحدود: الأصلُ موجب، والنهائيُّ (agreed_cost) بين الصفر والأصل.
  check("pde_component_sale_bounds_check",
    sql`${t.componentSaleOriginalPrice} IS NULL
        OR (${t.componentSaleOriginalPrice} > 0
            AND ${t.agreedCost} >= 0 AND ${t.agreedCost} <= ${t.componentSaleOriginalPrice})`),
  //  والنوعُ لا يكذب على العلاقة بين الأصلي والنهائي — نفسُ ثوابت
  //  computeCommercialOffer بحرفها.
  check("pde_component_sale_kind_check",
    sql`${t.componentSalePriceKind} IS NULL
        OR (${t.componentSalePriceKind} = 'normal' AND ${t.agreedCost} = ${t.componentSaleOriginalPrice})
        OR (${t.componentSalePriceKind} = 'discount' AND ${t.agreedCost} > 0
            AND ${t.agreedCost} < ${t.componentSaleOriginalPrice})
        OR (${t.componentSalePriceKind} = 'free' AND ${t.agreedCost} = 0)`),
  uniqueIndex("uq_pde_case_seq").on(t.caseId, t.sequenceNumber),
  // **شراءٌ مفتوحٌ واحد لكل خيط لم يعد قاعدة** (ترحيل ٠٧٣ — قرارُ المالك:
  // أيّ عددٍ من عمليات الأجهزة المستقلّة لمريضٍ واحد في آنٍ واحد). فُهرس
  // `uq_pde_case_open` رُفع، والحمايةُ الباقية أضيق: أمرا عملٍ مفتوحان لنفس
  // حلقة الجهاز بعينها فقط (`uq_pwo_one_open_build_per_episode` في الترحيل
  // نفسه، على `prosthetic_work_orders` — لا تُعلَن هنا لأن فهارس ذلك
  // الجدول كلَّها ترحيلٌ بحت أصلاً، كما كانت قبل هذه الجملة).
  index("ix_pde_patient").on(t.patientId),
  //  فهرسٌ ضيّقٌ للسؤال التجاري (ترحيل ٠٦٠): «كم ركبةً بعنا هذا الشهر»
  //  يصير قراءةَ فهرسٍ لا مسحَ جدول. وجزئيٌّ لأن أغلب الحلقات أطرافٌ كاملة.
  index("ix_pde_component").on(t.component).where(sql`component IS NOT NULL`),
  // يقبله المفتاح المركّب في الجداول الأربعة التابعة — قيداً لا فهرساً،
  // للسبب نفسه المشروح على `patientCases`.
  unique("uq_pde_id_patient").on(t.patientId, t.id),
  /**
   * **لا حلقةٌ لمريضٍ على خيط مريضٍ آخر.**
   *
   * المفتاحان المفردان يحرسان الوجود لا الانتماء: صفٌّ يحمل `patientId`
   * للمريض «أ» و`caseId` لخيط المريض «ب» يمرّ من كليهما — كلٌّ منهما صادق
   * وحده، والكذبة في الجمع بينهما. والمركّب يطابق **الزوج** بأكمله.
   */
  foreignKey({
    name: "patient_device_episodes_patient_case_fk",
    columns: [t.patientId, t.caseId],
    foreignColumns: [patientCases.patientId, patientCases.id],
  }),
]);

export const PATIENT_DEVICE_EPISODE_STATUSES = [
  "awaiting_exam", "examined", "in_manufacturing", "delivered", "cancelled",
] as const;
export type PatientDeviceEpisodeStatus = (typeof PATIENT_DEVICE_EPISODE_STATUSES)[number];

// ── سجل أحداث المريض (migration 044) ────────────────────────────────────────
// سرد مشتقّ لما حدث للمريض عبر كل الأقسام — **وليس مصدر حقيقة لأي عملية
// تجارية**. لا يملك مالاً ولا رصيداً ولا حالة تصنيع ولا موعداً ولا حالة
// مريض، ولا يقرأ منه أحد ليقرّر شيئاً. الجداول التجارية تبقى صاحبة الحقيقة.
//
// مفتاح أجنبي واحد فقط — إلى `patients` — وكل ما عداه لقطات بلا مفاتيح
// (`case_id`, `source_id`, `branch_id`, `actor_user_id`)، بنفس درس
// `payments.visit_id` و `medical_exams.proposed_expert_user_id`: مفتاح
// أجنبي هنا كان سيقيّد ترتيب الكاسكيد ويكسر الدمج عند تحريك الحالات.
//
// غير قابل للتعديل: ترِكر `BEFORE UPDATE` يرفض كل تعديل إلا عبر الباب
// المراقَب `app.allow_event_edit`، ومستعمِله الوحيد المشروع هو إعادة توجيه
// الأحداث في `mergePatients`. و`DELETE` يبقى مسموحاً لأن كاسكيد حذف المريض
// يحتاجه.
// رموزُ ملفّاتٍ دُمجت (migration 052) — تبقى حيّةً تشير إلى الملفّ الباقي.
//
// الرمز قد يكون طُبع أو أُرسل عبر تلغرام أو قيل للمريض قبل الدمج. فلو مات
// بموت صفّه لصار بيد المريض ورقةٌ لا تدلّ على شيء. والرمز مفتاحٌ أوّلي هنا،
// فتفرّده عبر الجدولين مضمونٌ بنيوياً لا بفحصٍ في التطبيق.
export const patientCodeAliases = pgTable("patient_code_aliases", {
  code: text("code").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reason: text("reason").notNull().default("merge"),
});

// ══ **إتاحةُ ملفّ المريض لفروعٍ إضافية** (ترحيل ٠٨٠) — بديلُ «نقل المريض»
//
// فرعُ التسجيل (`patients.branch_id`) يبقى كما هو إلى الأبد، وكلُّ صفٍّ
// تاريخيّ يبقى بفرعه الذي وقع فيه. وهذا الجدولُ يقول **مَن يرى الملفَّ
// أيضاً** — ومَن يراه يعمل عليه، وتُنسَب حركتُه الجديدة **لفرعه هو**.
//
// صفٌّ لكلّ (مريض، فرعٍ إضافيّ). ولا يُمنَح فرعُ التسجيل نفسُه (يفرضه
// الخادم: لا يُقرأ عمودُ جدولٍ آخر في `CHECK`).
export const patientBranchAccess = pgTable("patient_branch_access", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  grantedByUserId: integer("granted_by_user_id"),
  //  لقطةُ اسمٍ لا join — يبقى مقروءاً بعد تغيير اسم الحساب أو حذفه،
  //  نفسُ مبدأ `medical_exams.doctor_name`.
  grantedByName: text("granted_by_name"),
  note: text("note"),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
});

export const patientEvents = pgTable("patient_events", {
  // BIGSERIAL: ينمو مع كل زيارة ودفعة ومرحلة تصنيع، فحدّ الـ32-بت قريب
  // على مدى سنوات. `mode: "number"` آمن حتى 2^53، وهو أبعد من أي أفق.
  id: bigserial("id", { mode: "number" }).primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  caseId: integer("case_id"),
  caseType: text("case_type"), // prosthetic | medical_support | physiotherapy
  // من سجل `shared/patient_events.ts` حصراً — لا نصّ حرّ من أي مكان.
  eventType: text("event_type").notNull(),
  // الإشارة إلى الجدول المصدر بلا ارتباط به: 'work_order' | 'payment' | …
  sourceType: text("source_type"),
  // BIGINT لا INTEGER: مصادر اليوم كلها serial، لكن أي مصدر مستقبلي بمفتاح
  // كبير كان سيفيض صامتاً.
  sourceId: bigint("source_id", { mode: "number" }),
  // كل ما يلزم لعرض الحدث **بلا join** — نفس مبدأ لقطة `doctor_name`.
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  visibility: text("visibility").notNull().default("internal"), // internal | patient
  actorUserId: integer("actor_user_id"),
  actorName: text("actor_name"), // لقطة الاسم — يبقى مقروءاً بعد حذف الحساب
  // الزمن التجاري لا زمن الصفّ: تسجيل بأثر رجعي يحمل تاريخه هو، وإلا ناقض
  // السرد دفتر الكلف (نفس علّة ترحيل 034).
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // منع التكرار — نطاقه **لكل مريض** لا عالمي. انظر `eventDedupeKey`.
  dedupeKey: text("dedupe_key"),
}, (t) => [
  index("idx_patient_events_patient").on(t.patientId, t.occurredAt.desc()),
  index("idx_patient_events_branch").on(t.branchId, t.occurredAt.desc()),
  index("idx_patient_events_type").on(t.eventType, t.occurredAt.desc()),
  uniqueIndex("uq_patient_events_dedupe")
    .on(t.patientId, t.dedupeKey)
    .where(sql`dedupe_key IS NOT NULL`),
  // آخر خطّ دفاع عن الوجهة، مطابق حرفياً لما في migration 044. السياسة
  // تُفرَض في `resolveVisibility` قبل كل كتابة؛ هذا يمنع قيمةً ثالثة من
  // التسلّل عبر كتابة مباشرة أو ترحيل لاحق.
  check("patient_events_visibility_check", sql`${t.visibility} IN ('internal', 'patient')`),
]);

export type PatientEvent = typeof patientEvents.$inferSelect;
export type InsertPatientEvent = typeof patientEvents.$inferInsert;

// ── هوية تواصل المريض (migration 047) ───────────────────────────────────
// حساب تواصل خارجي مرتبط بملفّ مريض. **لا عمود في `patients`**: أبٌ واحد
// يتابع ثلاثة أبناء بحسابٍ واحد، والابن يكبر فيربط حسابه، والوصاية تُسحَب —
// وعمودٌ واحد يعجز عن الثلاثة.
//
// ووجود الصفّ يعني **الربط وحده**: لا أن الرقم يساوي `patients.phone`، ولا
// أن صاحب الحساب هو المريض، ولا أن ملكيةً تحقّقت. حقائق أخرى لأعمدة أخرى
// لم تُكتب بعد.
export const patientContacts = pgTable("patient_contacts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  channel: text("channel").notNull(),          // telegram (الوحيد اليوم)
  // نصّ لا رقم: معرّف تلغرام يتجاوز 32-بت، وغيره ليس رقماً أصلاً.
  externalId: text("external_id").notNull(),
  // self | guardian | family | caregiver | other — تُحسم عند إنشاء الرابط.
  relation: text("relation").notNull(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  // النشِط هو ما هذا فارغ فيه. لا عمود `status` موازٍ ينحرف عنه.
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // نشِطٌ واحد لكل (مريض، قناة، حساب). جزئي: السحب يُبقي التاريخ، وإعادة
  // الربط بعده تُنشئ صفّاً جديداً بلا تصادم.
  uniqueIndex("uq_patient_contacts_active")
    .on(t.patientId, t.channel, t.externalId)
    .where(sql`revoked_at IS NULL`),
  // ولا تفرّد عالمي على `external_id`: حسابٌ واحد لعدّة مرضى حالةٌ طبيعية.
  index("idx_patient_contacts_external").on(t.channel, t.externalId),
  index("idx_patient_contacts_patient").on(t.patientId),
]);

export type PatientContact = typeof patientContacts.$inferSelect;
export type InsertPatientContact = typeof patientContacts.$inferInsert;

// تذكرة ربط لمرّة واحدة. **نصّها لا يُخزَّن** — بصمته وحدها، فتسريب نسخة
// القاعدة لا يعطي رابطاً صالحاً.
export const patientLinkTokens = pgTable("patient_link_tokens", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  channel: text("channel").notNull(),
  // الصلة تُحسم هنا وتُنسَخ إلى جهة الاتصال عند الاستهلاك — فلا يعلن
  // المستهلِك عن نفسه ما ليس له.
  relation: text("relation").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  consumedByExternalId: text("consumed_by_external_id"),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdByUserId: integer("created_by_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("idx_patient_link_tokens_patient").on(t.patientId),
  // المعلَّقة: غير مستهلَكة وغير مسحوبة.
  index("idx_patient_link_tokens_pending")
    .on(t.expiresAt)
    .where(sql`consumed_at IS NULL AND revoked_at IS NULL`),
]);

export type PatientLinkToken = typeof patientLinkTokens.$inferSelect;
export type InsertPatientLinkToken = typeof patientLinkTokens.$inferInsert;

// صندوق الصادر: رسالة مستحقّة **لجهة اتصال بعينها**. الوحدة (حدث، جهة)
// لأنها وحدة النجاح والفشل — أبٌ وأمٌّ يتابعان الابن نفسه، فتنجح إحداهما
// وتفشل الأخرى. ولا يُخزَّن هنا معرّف حساب ولا سرّ ولا نصّ خطأ خام.
export const patientNotificationDeliveries = pgTable("patient_notification_deliveries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  // فارغ لرسائل الربط: ليست حدثاً في تاريخ المريض، ولا يُخترع لها حدث.
  patientEventId: bigint("patient_event_id", { mode: "number" }).references(() => patientEvents.id),
  patientContactId: bigint("patient_contact_id", { mode: "number" })
    .references(() => patientContacts.id).notNull(),
  channel: text("channel").notNull(),
  notificationType: text("notification_type").notNull(),
  // ما يحتاجه النصّ فقط: المرحلة أو الموعد. لا سبب ولا فاعل ولا حالة.
  payload: jsonb("payload").notNull().default({}),
  // pending | processing | sent | failed | skipped
  status: text("status").notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  // ختم الحجز — عاملٌ مات وهو يرسل يُستردّ صفّه بعد انقضاء المهلة.
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  // **رمز** من قائمة مغلقة: نصّ خطأ الشبكة قد يحمل عنوان Bot API وفيه التوكن.
  lastErrorCode: text("last_error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // رسالة واحدة لكل (حدث، جهة). جزئي: رسائل الربط بلا حدث.
  uniqueIndex("uq_pnd_event_contact")
    .on(t.patientEventId, t.patientContactId)
    .where(sql`patient_event_id IS NOT NULL`),
  // ورسالةٌ واحدة من كل نوع ربط لكل جهة — رسائل الربط بلا حدث فلا يمسّها
  // الفهرس الأول.
  uniqueIndex("uq_pnd_contact_link_type")
    .on(t.patientContactId, t.notificationType)
    //  وتذكيرُ القسط خارجه (ترحيل ١٤٢): يتكرّر كلَّ شهر، وتكرارُه محروسٌ بسجلّ `installment_reminders`.
    .where(sql`patient_event_id IS NULL AND notification_type <> 'installment_due'`),
  index("idx_pnd_due").on(t.nextAttemptAt).where(sql`status IN ('pending', 'failed')`),
  index("idx_pnd_locked").on(t.lockedAt).where(sql`status = 'processing'`),
  index("idx_pnd_patient").on(t.patientId),
  index("idx_pnd_contact").on(t.patientContactId),
]);

export type PatientNotificationDelivery = typeof patientNotificationDeliveries.$inferSelect;
export type InsertPatientNotificationDelivery = typeof patientNotificationDeliveries.$inferInsert;

export const visits = pgTable("visits", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  visitDate: timestamp("visit_date").defaultNow(),
  details: text("details"),
  notes: text("notes"),
  treatmentType: text("treatment_type"),
  sessionCount: integer("session_count"),
  cost: integer("cost"),
  shift: text("shift"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  // Which case (physiotherapy / prosthetic / medical_support) this visit belongs
  // to. Nullable during the additive phase; backfilled best-effort.
  caseId: integer("case_id").references(() => patientCases.id),
  /**
   * حلقة الجهاز التي يخصّها هذا الصفّ (migration 049). فارغة لكل صفٍّ قائم،
   * ولا يكتبها أحد بعد — هذه المرحلة أساسٌ بلا سلوك.
   */
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  // Soft delete. Reads always filter `deleted_at IS NULL` so the row
  // stays recoverable indefinitely. Hard deletes only happen during the
  // deletePatient cascade — the BEFORE DELETE trigger captures those
  // rows into `visits_forensic_log`.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [
  /**
   * **لا صفَّ لمريضٍ على حلقة مريضٍ آخر** — سلامةٌ مرجعية مركّبة.
   *
   * المفتاح المفرد يحرس وجودَ الحلقة لا انتماءها: صفٌّ للمريض «أ» يشير إلى
   * حلقة المريض «ب» يمرّ منه، فيذهب ماله وتاريخه إلى ملفٍّ ليس ملفَّه.
   * والمركّب يطابق `(patient_id, id)` معاً فيُغلق الباب.
   *
   * و`MATCH SIMPLE` (السلوك الافتراضي) يجعله آمناً للصفوف القائمة: حين
   * تكون الحلقة فارغة لا يُفحَص القيد إطلاقاً.
   */
  foreignKey({
    name: "visits_patient_episode_fk",
    columns: [t.patientId, t.deviceEpisodeId],
    foreignColumns: [patientDeviceEpisodes.patientId, patientDeviceEpisodes.id],
    // يتبع التابعُ حلقتَه حين تنتقل إلى ملفٍّ آخر في الدمج — ولولاه لسقط
    // الدمج في منتصفه على زوجٍ لم يعد موجوداً. والحذف يبقى NO ACTION.
  }).onUpdate("cascade"),
]);

// Captures every visit row that gets physically deleted, regardless of
// source — app cascade, manual SQL from Neon Console, anything that
// issues DELETE FROM visits. Populated by a BEFORE DELETE trigger in
// migration 011 so we always have a row-level forensic trail even when
// the application audit_log can't see the operation.
export const visitsForensicLog = pgTable("visits_forensic_log", {
  id: serial("id").primaryKey(),
  loggedAt: timestamp("logged_at", { withTimezone: true }).notNull().defaultNow(),
  // The trigger (migration 011) does NOT pass this column — Postgres fills it
  // from the default. Declaring notNull() without the default made this file
  // disagree with the real table, so a `db:push` would have dropped the
  // default and broken every visit delete (and with it every patient delete,
  // which cascades through visits). Mirrors migration 011 exactly.
  pgUser: text("pg_user").notNull().default(sql`current_user`),
  pgAppName: text("pg_app_name"),
  pgClientAddr: text("pg_client_addr"),
  visitId: integer("visit_id").notNull(),
  patientId: integer("patient_id"),
  branchId: integer("branch_id"),
  visitDate: timestamp("visit_date"),
  details: text("details"),
  notes: text("notes"),
  treatmentType: text("treatment_type"),
  sessionCount: integer("session_count"),
  cost: integer("cost"),
  shift: text("shift"),
  createdBy: integer("created_by"),
});

export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  amount: integer("amount").notNull(),
  notes: text("notes"),
  paymentTreatmentType: text("payment_treatment_type"),
  sessionCount: integer("session_count"),
  isFreeSessions: boolean("is_free_sessions").default(false),
  //  **أدخلت هذه الهديّةُ خطةَ الجلسات؟** (ترحيل ٠٨٧) — ثلاثيّةٌ صادقة:
  //  `null` لم يُسأل (صفٌّ سابقٌ للترحيل) · `false` مُنح ولم يُقيَّد في خطة ·
  //  `true` قُيِّد فعلاً، وهو وحدَه يُطرَح عند الحذف أو التصحيح. بلا افتراض.
  planCredited: boolean("plan_credited"),
  /** جلساتٌ أُرجعت باسترجاعٍ معتمَد — على صفّ الاسترجاع السالب وحده (ترحيل ١٩٣، §4.fz): `[{treatmentType, sessionCount}]`. */
  returnedSessions: jsonb("returned_sessions").$type<{ treatmentType: string; sessionCount: number }[]>(),
  // Which case this payment settles. Nullable during the additive phase;
  // backfilled best-effort from the treatment-type tag.
  caseId: integer("case_id").references(() => patientCases.id),
  // What created this payment (migration 038): the paid visit or the invoice
  // collection. Plain ids, no FK — deletePatient removes invoices before
  // payments, and an FK here would break that cascade order.
  visitId: integer("visit_id"),
  invoiceId: integer("invoice_id"),
  /** صفُّ «منها مهداة» من «تعديل الدفعة»: الدفعةُ التي خرج منها (ترحيل ٢١٧ — §4.ht التكملة ٣). معرّفٌ صرف بلا مفتاحٍ أجنبيّ. */
  giftOfPaymentId: integer("gift_of_payment_id"),
  /** مَن سجّلها — موظّفُ الطلب الذي كتبها (ترحيل ٢٢٥ — §4.ic التكملة). معرّفٌ صرف بلا مفتاحٍ أجنبيّ، و`null` لما سبقه أو خارج طلب. */
  createdBy: integer("created_by"),
  /** البطاقةُ التي وصلها المبلغ حوالةً (ترحيل ٢٤٠ — §4.je): `null` نقد. يكتبها `insertPaymentRow` من نافذة الدفع وحدها. */
  qiCardId: integer("qi_card_id"),
  /** الدفعةُ المحذوفة التي أعادت هذه الدفعةُ جلساتِها (ترحيل ٢٤٨ — §4.jx). معرّفٌ صرف بلا مفتاحٍ أجنبيّ، وفريدٌ حين يوجد. */
  restoresPaymentId: integer("restores_payment_id"),
  /**
   * حلقة الجهاز التي يخصّها هذا الصفّ (migration 049). فارغة لكل صفٍّ قائم،
   * ولا يكتبها أحد بعد — هذه المرحلة أساسٌ بلا سلوك.
   */
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  date: timestamp("date").defaultNow(),
}, (t) => [
  /**
   * **لا صفَّ لمريضٍ على حلقة مريضٍ آخر** — سلامةٌ مرجعية مركّبة.
   *
   * المفتاح المفرد يحرس وجودَ الحلقة لا انتماءها: صفٌّ للمريض «أ» يشير إلى
   * حلقة المريض «ب» يمرّ منه، فيذهب ماله وتاريخه إلى ملفٍّ ليس ملفَّه.
   * والمركّب يطابق `(patient_id, id)` معاً فيُغلق الباب.
   *
   * و`MATCH SIMPLE` (السلوك الافتراضي) يجعله آمناً للصفوف القائمة: حين
   * تكون الحلقة فارغة لا يُفحَص القيد إطلاقاً.
   */
  foreignKey({
    name: "payments_patient_episode_fk",
    columns: [t.patientId, t.deviceEpisodeId],
    foreignColumns: [patientDeviceEpisodes.patientId, patientDeviceEpisodes.id],
    // يتبع التابعُ حلقتَه حين تنتقل إلى ملفٍّ آخر في الدمج — ولولاه لسقط
    // الدمج في منتصفه على زوجٍ لم يعد موجوداً. والحذف يبقى NO ACTION.
  }).onUpdate("cascade"),
]);

// ══ طلباتُ التصحيح الماليّ (ترحيل ٠٧١) — «احمِ المال، لا الجلسات
// التشغيلية» (2026-08-29) ═══════════════════════════════════════════════
//
// حقولُ الدفعة **محمية** (المبلغ، التاريخُ الماليّ، نوعُ العلاج المدفوع،
// علمُ «جلسات مجانية»، والحذف) تحتاج تصحيحاً موثَّقاً هنا؛ الملاحظات
// وعددُ الجلسات **مباشرتان** ولا تفتحان طلباً أبداً. المسؤولُ العامّ يطبّق
// التصحيح فوراً؛ غيرُه يقدّم طلباً معلَّقاً يعتمده المسؤولُ وحده.
//
// شكلٌ مطابقٌ لِـ`priceChangeRequests` (٠٥٣) عمداً — طابورُ طلبٍ/قرارٍ
// مألوفٌ في هذا المشروع — و`targetType`/`targetId` بدل مفتاحٍ مباشر لأن
// هذا الطابور **مصمَّمٌ ليتّسع لاحقاً** لأهدافَ غير الدفعة (اليوم: `payment`
// فقط) بلا ترحيلٍ ثانٍ يبدّل الشكل.
export const financialCorrectionRequests = pgTable("financial_correction_requests", {
  id: serial("id").primaryKey(),
  targetType: text("target_type").notNull(), // "payment" (٠٧١) · "case_cost" تكلفةُ القسم (٢٠٧، §4.hh التكملة ٣) · "sale_price" · "operation_reversal" (٢٤٢، §4.jh)
  /**
   * لقطةُ رقمٍ بلا مفتاح أجنبي — درسُ `payments.visitId`/`invoiceId` (٠٣٨)
   * و`proposed_expert_user_id` (٠٣٥) نفسُه: الاعتمادُ قد **يحذف** الدفعة
   * (تصحيحُ حذف)، فسجلُّ الطلب يجب أن يبقى مقروءاً بعدها.
   */
  targetId: integer("target_id").notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  action: text("action").notNull(), // update | delete
  /** لقطةٌ كاملة لصفّ الدفعة لحظةَ الطلب — تكشف التقادم عند الاعتماد. */
  beforeSnapshot: jsonb("before_snapshot").notNull(),
  /** الحقولُ التي **تغيّرت فعلاً** فقط — لا الصفّ كاملاً. فارغةٌ للحذف. */
  requestedPatch: jsonb("requested_patch"),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedRole: text("requested_role"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
}, (t) => [
  check("financial_correction_requests_target_type_check",
    sql`${t.targetType} IN ('payment', 'case_cost', 'sale_price', 'operation_reversal')`),
  check("financial_correction_requests_action_check",
    sql`${t.action} IN ('update', 'delete')`),
  check("financial_correction_requests_status_check",
    sql`${t.status} IN ('pending', 'approved', 'rejected')`),
  // **طلبٌ معلَّقٌ واحد لكل هدف** — نفسُ حارس `uq_pcr_one_pending` في ٠٥٣.
  uniqueIndex("uq_fcr_one_pending_per_target").on(t.targetType, t.targetId).where(sql`status = 'pending'`),
  index("ix_fcr_pending").on(t.status),
  index("ix_fcr_patient").on(t.patientId),
  index("ix_fcr_branch").on(t.branchId, t.status),
  index("ix_fcr_requester").on(t.requestedBy),
]);

export type FinancialCorrectionRequest = typeof financialCorrectionRequests.$inferSelect;

// **تحويلُ الاعتماد المتأخّر إلى مدير الفرع** (ترحيل ٢٤٩، §4.jy) — صفٌّ لكلّ طلبٍ ماليّ تحوّل بعد المهلة إلى مدراء فرعه.
// `kind` نوعُ الطلب (`shared/approval_escalation.ts`) و`request_id` معرّفُه في جدوله — بلا مفتاحٍ أجنبيّ (خمسةُ جداول).
export const approvalEscalations = pgTable("approval_escalations", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(),
  requestId: integer("request_id").notNull(),
  branchId: integer("branch_id").notNull(),
  requestedBy: integer("requested_by"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
  escalatedAt: timestamp("escalated_at", { withTimezone: true }).notNull().defaultNow(),
  managerUserIds: integer("manager_user_ids").array().notNull().default(sql`'{}'::int[]`),
  remindedAt: timestamp("reminded_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  decision: text("decision"),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  delegated: boolean("delegated").notNull().default(false),
  summarizedAt: timestamp("summarized_at", { withTimezone: true }),
}, (t) => [
  check("approval_escalations_kind_check", sql`${t.kind} IN ('fcr', 'mcr', 'reserve', 'refund', 'hospital')`),
  check("approval_escalations_decision_check", sql`${t.decision} IS NULL OR ${t.decision} IN ('approved', 'rejected')`),
  uniqueIndex("uq_approval_escalations_request").on(t.kind, t.requestId),
  index("ix_approval_escalations_open").on(t.branchId).where(sql`closed_at IS NULL`),
  index("ix_approval_escalations_digest").on(t.closedAt).where(sql`delegated AND summarized_at IS NULL`),
]);

export const documents = pgTable("documents", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  documentType: text("document_type").notNull(),
  fileName: text("file_name").notNull(),
  fileUrl: text("file_url").notNull(),
  uploadedAt: timestamp("uploaded_at").defaultNow(),
});

/** محتوى الملفّ بايتاتٍ — `bytea` في Postgres. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/**
 * **محتوى مستند المريض** (ترحيل ١٠٣، §4.cf) — صفٌّ واحد لكلّ مستند، يُحذف معه بقيده. وكان الملفُّ على قرص الخادم فيضيع مع كلّ نشر.
 */
export const documentFiles = pgTable("document_files", {
  documentId: integer("document_id").primaryKey().references(() => documents.id, { onDelete: "cascade" }),
  content: bytea("content").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Dated cost ledger (migration 033). `patients.total_cost` is a single
// running number with no history, so no report could ever answer "how much
// cost was CREATED on day X" — the daily report used to fake it from the
// day's registrees and produced meaningless per-day remainders. Every path
// that moves total_cost writes a dated entry here with the SAME delta, so
// sum(entries per patient) == patients.total_cost from the backfill onward.
// Negative amounts are legitimate (case retirement, re-pricing downward).
export const costEntries = pgTable("cost_entries", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  amount: integer("amount").notNull(),
  // 'opening' (backfill) | 'registration' | 'assign_manufacturing' |
  // 'physio_pricing' | 'maintenance' | 'new_service' | 'add_case_type' |
  // 'visit' | 'case_retired' | 'manual_edit'
  source: text("source").notNull(),
  notes: text("notes"),
  /**
   * حلقة الجهاز التي يخصّها هذا الصفّ (migration 049). فارغة لكل صفٍّ قائم،
   * ولا يكتبها أحد بعد — هذه المرحلة أساسٌ بلا سلوك.
   */
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  /**
   * حالةُ المريض التي يخصّها هذا القيد (ترحيل ٠٥٦) — **وهي قسمُه**.
   *
   * القسمُ لا يُخزَّن نصّاً: `patient_cases.case_type` هو القسم، فالرابطُ
   * يُبقي مصدرَ الحقيقة واحداً ولا ينحرف عنه صفٌّ يوماً. وفارغةٌ لكلّ صفٍّ
   * كُتب قبل الترحيل، ولمعاملةٍ إدارية لا تخصّ قسماً بعينه — ويظهر ذلك
   * «غير مبوَّب» في التقرير بدل أن يُخمَّن.
   *
   * **و`SET NULL` مقصودة**: «سحبُ نوع حالة» يحذف صفَّ الحالة فعلاً وقيودُ
   * كلفتها تبقى تاريخاً. فبلا هذا البند ينكسر السحبُ على المفتاح؛ ومعه
   * تصير تلك القيود «غير مبوَّبة» — وهو الصدقُ عينُه: العلاقةُ التي كانت
   * تحملُ قسمَها لم تعد موجودة. (ترحيل ٠٥٦ يعرّفها هكذا، وهذا السطرُ
   * يطابقه حرفاً كي لا تنحرف قاعدةُ `db:push` عن قاعدةِ الترحيل.)
   */
  caseId: integer("case_id").references(() => patientCases.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  /**
   * **لا صفَّ لمريضٍ على حلقة مريضٍ آخر** — سلامةٌ مرجعية مركّبة.
   *
   * المفتاح المفرد يحرس وجودَ الحلقة لا انتماءها: صفٌّ للمريض «أ» يشير إلى
   * حلقة المريض «ب» يمرّ منه، فيذهب ماله وتاريخه إلى ملفٍّ ليس ملفَّه.
   * والمركّب يطابق `(patient_id, id)` معاً فيُغلق الباب.
   *
   * و`MATCH SIMPLE` (السلوك الافتراضي) يجعله آمناً للصفوف القائمة: حين
   * تكون الحلقة فارغة لا يُفحَص القيد إطلاقاً.
   */
  foreignKey({
    name: "cost_entries_patient_episode_fk",
    columns: [t.patientId, t.deviceEpisodeId],
    foreignColumns: [patientDeviceEpisodes.patientId, patientDeviceEpisodes.id],
    // يتبع التابعُ حلقتَه حين تنتقل إلى ملفٍّ آخر في الدمج — ولولاه لسقط
    // الدمج في منتصفه على زوجٍ لم يعد موجوداً. والحذف يبقى NO ACTION.
  }).onUpdate("cascade"),
  /**
   * فهرسُ تبويب التقارير (ترحيل ٠٥٦) — التقريرُ يجمع قيودَ فترةٍ ويقسّمها
   * بالحالة، فالفهرسُ على الرابط.
   *
   * **والجزئيةُ مقصودة**: أكثرُ الصفوف القائمة فارغةُ `case_id` ولا تُقرأ
   * من هنا أبداً (الاستعلامُ يربط الحالة، فالفارغُ يسقط من الربط أصلاً).
   * وإدراجُها فهرساً كاملاً كان سيضاعف حجمه بصفوفٍ لا يقرؤها أحد.
   *
   * ومطابقٌ حرفاً لما ينشئه الترحيل — اسماً وعموداً وشرطاً — كي لا تفترق
   * قاعدةُ `db:push` عن قاعدةِ الإنتاج. ويحرسه `npm run test:schema-parity`.
   */
  index("ix_cost_entries_case").on(t.caseId).where(sql`case_id IS NOT NULL`),
]);

// Expenses table for accounting system
export const expenses = pgTable("expenses", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  category: text("category").notNull(), // رواتب، إيجارات، مستلزمات طبية، صيانة، كهرباء ومياه، أخرى
  // القسم/الجهة التي يخصّها المصروف: أطراف ومساند | علاج طبيعي | مشترك (عام).
  // Added in migration 027. NULL on legacy rows (before the field existed);
  // reports treat NULL as "shared/غير محدّد" so the grand total is unchanged.
  section: text("section"), // 'prosthetic' | 'physio' | 'shared'
  subcategory: text("subcategory"), // تصنيف فرعي
  description: text("description"), // وصف المصروف
  amount: integer("amount").notNull(), // المبلغ بالدينار العراقي
  expenseDate: date("expense_date").notNull(), // تاريخ المصروف
  paymentMethod: text("payment_method"), // طريقة الدفع: نقدي، تحويل، شيك
  vendor: text("vendor"), // الجهة المستفيدة
  invoiceNumber: text("invoice_number"), // رقم الفاتورة
  notes: text("notes"),
  createdBy: text("created_by"), // معرف المستخدم
  createdAt: timestamp("created_at").defaultNow(),
});

// ══ دفترُ القاصة اليوميّ (ترحيل ٠٩٨، §4.ca) ══════════════════════════════════
//  ما ليس مصروفاً من صفحة الدفتر: «وارد آخر» · التحويلُ إلى قاصة الدكتور · نسبةُ الدكتور · استلامُ النسبة.
//  والمصاريفُ ونسبتا المستشفى والعتبة صفوفٌ في `expenses` نفسِها — لا تُكتب مرّتين.
/** **بطاقاتُ الكي كارت** (ترحيل ٢٤٠ — §4.je): ما يحوّل عليه المرضى، والفروعُ التي تستلم عليها. يعدّلها المالكُ، وتُطفأ لا تُحذف. */
export const qiCards = pgTable("qi_cards", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),
  branchIds: integer("branch_ids").array().notNull().default(sql`'{}'::integer[]`),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type QiCard = typeof qiCards.$inferSelect;

export const cashBookEntries = pgTable("cash_book_entries", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(), // 'devices' | 'physio'
  entryDate: date("entry_date").notNull(),
  kind: text("kind").notNull(), // 'income_other' | 'dr_transfer' | 'dr_ratio' | 'ratio_received' | 'materials_withdrawn' | 'payroll_withdrawn' (١٢٧) | 'custody_out' | 'custody_return' (٢٣٩)
  amount: integer("amount").notNull(),
  note: text("note"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: integer("deleted_by").references(() => systemUsers.id),
}, (t) => [
  index("ix_cash_book_entries_day").on(t.branchId, t.book, t.entryDate).where(sql`deleted_at IS NULL`),
  uniqueIndex("uq_cash_book_dr_ratio_day").on(t.branchId, t.book, t.entryDate)
    .where(sql`kind = 'dr_ratio' AND deleted_at IS NULL`),
]);

/** **تسويةُ قاصة ذمّة المستشفى** (ترحيل ٢٣٩، §4.jd) — ذي قار: الرقمان والأيّامُ المؤشَّرة وما كُتب معها. */
export const hospitalCustodySettlements = pgTable("hospital_custody_settlements", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  settledOn: date("settled_on").notNull(),
  fromDay: date("from_day").notNull(),
  toDay: date("to_day").notNull(),
  receivedAmount: integer("received_amount").notNull(),
  hospitalShare: integer("hospital_share").notNull(),
  refundShareReceived: integer("refund_share_received").notNull().default(0), // ترحيل ٢٤٠ — ما استُلم عن نسبة الاسترجاع
  sentInRange: integer("sent_in_range").notNull().default(0),
  pct: integer("pct"),
  note: text("note"),
  returnEntryId: integer("return_entry_id").references(() => cashBookEntries.id),
  shareExpenseId: integer("share_expense_id"),
  deliveryId: integer("delivery_id"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: integer("deleted_by").references(() => systemUsers.id),
}, (t) => [
  index("ix_hcs_branch_book").on(t.branchId, t.book, t.settledOn).where(sql`deleted_at IS NULL`),
]);

/** طلبُ تغيير رقمٍ في قاصة ذمّة المستشفى (ترحيل 251، §4.jd التكملة ٤) — مديرُ الفرع ثمّ المسؤول. */
export const custodyChangeRequests = pgTable("custody_change_requests", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  targetType: text("target_type").notNull(), // send | settlement
  targetId: integer("target_id").notNull(),
  beforeValues: jsonb("before_values").notNull(),
  afterValues: jsonb("after_values").notNull(),
  reason: text("reason").notNull(),
  stage: text("stage").notNull(), // manager | admin | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  managerBy: integer("manager_by"),
  managerByName: text("manager_by_name"),
  managerAt: timestamp("manager_at", { withTimezone: true }),
  managerNote: text("manager_note"),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  resultId: integer("result_id"),
}, (t) => [
  uniqueIndex("uq_ccr_open_target2").on(t.branchId, t.book, t.targetType, t.targetId).where(sql`stage IN ('manager', 'admin')`),
  index("ix_ccr_open_branch").on(t.branchId, t.book).where(sql`stage IN ('manager', 'admin')`),
]);

/** الرصيدُ الافتتاحيّ لكلّ دفتر — من يومه يبدأ حسابُ «الباقي من أمس» و«المتبقي من نسبة أمس». */
export const cashBookOpenings = pgTable("cash_book_openings", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  openingDate: date("opening_date").notNull(),
  cashBalance: integer("cash_balance").notNull().default(0),
  ratioBalance: integer("ratio_balance").notNull().default(0),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("cash_book_openings_branch_id_book_key").on(t.branchId, t.book),
]);

/** **قاصةُ المواد وقاصةُ الرواتب والإيجار** (ترحيل ١٢٧، §4.dj) — رصيدُ البداية والهدفُ الشهريّ لكلّ فرعٍ ودفترٍ وقاصة، يضعهما المالكُ وحده.
 *  والواردُ إليها مصروفُ بابها في `expenses`، والسحبُ منها سطرٌ في `cash_book_entries` — لا يُكتبان هنا. */
export const cashBookReserves = pgTable("cash_book_reserves", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  reserve: text("reserve").notNull(), // 'materials' | 'payroll'
  openingBalance: integer("opening_balance").notNull().default(0),
  monthlyTarget: integer("monthly_target"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  updatedBy: integer("updated_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("cash_book_reserves_branch_id_book_reserve_key").on(t.branchId, t.book, t.reserve),
]);

/** قاصةُ الدكتور (ترحيل ٠٩٩، §4.cb) — ما يصرفه المالكُ منها لكلّ فرع. خارجَ `expenses` وتقارير الفرع عمداً. */
export const drBoxExpenses = pgTable("dr_box_expenses", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  expenseDate: date("expense_date").notNull(),
  category: text("category").notNull(),
  amount: integer("amount").notNull(),
  note: text("note"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: integer("deleted_by").references(() => systemUsers.id),
}, (t) => [
  index("ix_dr_box_expenses_day").on(t.branchId, t.expenseDate).where(sql`deleted_at IS NULL`),
]);

/** رصيدُ قاصة الدكتور الافتتاحيّ لكلّ فرع (ترحيل ١٠٠) — يضعه المالك، ومن يومه يبدأ الحساب. */
export const drBoxOpenings = pgTable("dr_box_openings", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  openingDate: date("opening_date").notNull(),
  amount: integer("amount").notNull().default(0),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("dr_box_openings_branch_id_key").on(t.branchId),
]);

/** سجلُّ طباعة ورقة الدفتر (ترحيل ١٠١): مَن ومتى، وبصمةُ ما طُبع — فيُعرف «عُدّل بعد الطباعة». */
export const cashBookPrints = pgTable("cash_book_prints", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  day: date("day").notNull(),
  fingerprint: text("fingerprint").notNull(),
  printedBy: integer("printed_by").references(() => systemUsers.id),
  printedByName: text("printed_by_name"),
  printedAt: timestamp("printed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ix_cash_book_prints_day").on(t.branchId, t.book, t.day, t.printedAt),
]);

/** طلبُ تصحيح مصروفٍ أو سطرِ دفترٍ يعتمده المسؤول (ترحيل ١٠٢، §4.ce). */
export const moneyCorrectionRequests = pgTable("money_correction_requests", {
  id: serial("id").primaryKey(),
  targetType: text("target_type").notNull(), // expense | cash_book_entry
  targetId: integer("target_id").notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  action: text("action").notNull(), // update | delete
  beforeSnapshot: jsonb("before_snapshot").notNull(),
  requestedPatch: jsonb("requested_patch"),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
}, (t) => [
  uniqueIndex("uq_mcr_one_pending_per_target").on(t.targetType, t.targetId).where(sql`status = 'pending'`),
  index("ix_mcr_status").on(t.status, t.branchId),
]);

// **طلبُ سحبٍ من قاصة المواد أو قاصة الرواتب والإيجار** (ترحيل ١٨٩، §4.fy) — يطلبه حاملُ المفتاح، ويعتمده المسؤولُ فيُكتب
// سطرُ السحب نفسُه (`entry_id`) بيوم الاعتماد، أو يرفضه فلا يتغيّر شيء.
export const reserveWithdrawalRequests = pgTable("reserve_withdrawal_requests", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  book: text("book").notNull(),
  reserve: text("reserve").notNull(), // materials | payroll
  amount: integer("amount").notNull(),
  purpose: text("purpose").notNull(),
  /** رصيدُ القاصة لحظةَ الطلب — للعلم؛ والبطاقةُ تعرض الرصيدَ الحاليّ. */
  balanceAtRequest: integer("balance_at_request"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  /** سطرُ السحب الذي كتبه الاعتماد في `cash_book_entries`. */
  entryId: integer("entry_id"),
}, (t) => [
  //  أكثرُ من طلبٍ معلَّقٍ على القاصة نفسِها (ترحيل ١٩٠ — طلبُ المالك): لا قيدَ تفرّد.
  index("ix_rwr_status").on(t.status, t.branchId),
]);

// **طلبُ استرجاع مبلغٍ لمريض** (ترحيل ١٩١، §4.fz) — يطلبه حاملُ المفتاح، ويعتمده المسؤولُ فتُكتب دفعةُ الاسترجاع السالبة (`payment_id`)
// بيوم الاعتماد بقيدها، أو يرفضه فلا يتغيّر شيء. ورقمُ الطلب رقمُ السند. و`deduct_hospital` قرارُ المسؤول في ذي قار.
export const patientRefundRequests = pgTable("patient_refund_requests", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  /** حالةُ المريض التي يُستردّ منها — بلا مفتاحٍ أجنبيّ عمداً: سحبُ الحالة لا يتعثّر بطلبٍ مرفوض. */
  caseId: integer("case_id").notNull(),
  caseType: text("case_type").notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  amount: integer("amount").notNull(),
  reason: text("reason").notNull(),
  detail: text("detail").notNull(),
  netPaidAtRequest: integer("net_paid_at_request"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  deductHospital: boolean("deduct_hospital"),
  /** أتنقص كلفةُ الحالة بالمبلغ نفسِه — فلا يُعدّ المريضُ مديناً بما استُرجع (قرارُ المسؤول عند الاعتماد). */
  reduceCost: boolean("reduce_cost"),
  costBefore: integer("cost_before"),
  costAfter: integer("cost_after"),
  paymentId: integer("payment_id"),
  /** جلساتُ العلاج الطبيعي المُرجَعة مع المبلغ (ترحيل ١٩٣) — `[{treatmentType, sessionCount}]`، ولغير العلاج الطبيعي `null`. */
  sessionsReturned: jsonb("sessions_returned").$type<{ treatmentType: string; sessionCount: number }[]>(),
  /** «استمارة استرداد مبلغ» (ترحيل ١٩٥، §4.gi) — اسمُ المرافق ورقمُ الجنسية، يُحفظان وغيرُ إلزاميَّين. */
  companionName: text("companion_name"),
  nationalId: text("national_id"),
}, (t) => [
  index("ix_prr_status").on(t.status, t.branchId),
  index("ix_prr_patient").on(t.patientId),
]);

// **طلبُ تسليمٍ لمستشفى العين** (ترحيل ١٩٢، §4.fz) — من مربّع «نسبة مستشفى العين»؛ يعتمده المسؤولُ فينقص المربّع بيوم الاعتماد
// (`delivered_on`)، ولا يمسّ القاصةَ ولا المصاريف: المالُ خرج منها يومَ العزل.
export const hospitalRatioDeliveries = pgTable("hospital_ratio_deliveries", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  amount: integer("amount").notNull(),
  note: text("note"),
  remainingAtRequest: integer("remaining_at_request"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  deliveredOn: date("delivered_on"),
}, (t) => [
  index("ix_hrd_status").on(t.status, t.branchId),
]);

// Admin-managed CUSTOM expense categories — added on top of the built-in list
// (رواتب، إيجارات، …) without a code change. The expense row stores the
// category as free text (its label), so a custom category needs no slug and
// existing records are unaffected if it is later deactivated.
export const expenseCategories = pgTable("expense_categories", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),               // the Arabic name shown + stored on expenses
  branchId: integer("branch_id").references(() => branches.id), // null = all branches
  color: text("color"),                          // optional chart color
  isActive: boolean("is_active").notNull().default(true), // soft-remove from the picker
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // The real index is created in migration 026 with NULLS NOT DISTINCT so two
  // global rows (branch_id NULL) with the same label collide. This Drizzle
  // version's IndexBuilder does not expose .nullsNotDistinct(), and this table
  // is created by the raw-SQL migration (not drizzle-kit push), so the plain
  // declaration here is for type inference only — the migration is the source
  // of truth for the constraint.
  uniqueIndex("uq_expense_category_label_branch").on(t.label, t.branchId),
]);
export const insertExpenseCategorySchema = createInsertSchema(expenseCategories).omit({ id: true, createdAt: true });
export type ExpenseCategory = typeof expenseCategories.$inferSelect;

// Installment plans for patient debt management
export const installmentPlans = pgTable("installment_plans", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  totalAmount: integer("total_amount").notNull(), // المبلغ الإجمالي
  installmentAmount: integer("installment_amount").notNull(), // قيمة القسط
  numberOfInstallments: integer("number_of_installments").notNull(), // عدد الأقساط
  startDate: date("start_date").notNull(), // تاريخ البداية
  intervalDays: integer("interval_days").default(30), // الفترة بين الأقساط بالأيام
  status: text("status").default("active"), // active, completed, cancelled
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  //  نظامُ الأقساط (ترحيل ١٤٢، §4.ea): القسمُ، والدفعةُ التي فتحت الخطّة (ما بعدها يُحسب على الأقساط)، وساعةُ التذكير، والكفيل، والأثر.
  caseId: integer("case_id").references(() => patientCases.id),
  openingPaymentId: integer("opening_payment_id"),
  reminderTime: text("reminder_time").notNull().default("10:00"),
  guarantorName: text("guarantor_name"),
  guarantorPhone: text("guarantor_phone"),
  createdByUserId: integer("created_by_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  updatedByName: text("updated_by_name"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledByName: text("cancelled_by_name"),
  cancelReason: text("cancel_reason"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("uq_installment_active_case").on(t.caseId).where(sql`status = 'active' AND case_id IS NOT NULL`),
  index("idx_installment_plans_patient").on(t.patientId),
]);

/** ما أُرسل من تذكيرات الأقساط — (خطّة، قسط، قبل/في يومه) مرّةً واحدة (ترحيل ١٤٢). */
export const installmentReminders = pgTable("installment_reminders", {
  planId: integer("plan_id").notNull().references(() => installmentPlans.id, { onDelete: "cascade" }),
  dueIndex: integer("due_index").notNull(),
  kind: text("kind").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.planId, t.dueIndex, t.kind] })]);

// Patient invoices for accounting system
export const invoices = pgTable("invoices", {
  id: serial("id").primaryKey(),
  invoiceNumber: text("invoice_number").notNull().unique(), // رقم الفاتورة التلقائي
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  invoiceDate: date("invoice_date").notNull(), // تاريخ الفاتورة
  dueDate: date("due_date"), // تاريخ الاستحقاق
  subtotal: integer("subtotal").notNull(), // المبلغ قبل الخصم
  discount: integer("discount").default(0), // الخصم
  total: integer("total").notNull(), // المبلغ الإجمالي
  paidAmount: integer("paid_amount").default(0), // المبلغ المدفوع
  //  ما في `paid_amount` جاء من دفعاتٍ سُجّلت في ملفّ المريض بعد الفاتورة (ترحيل ٢٥٠، §4.ke التكملة) — يكتبه `invoice_follow.ts` وحده.
  filePaid: integer("file_paid").notNull().default(0),
  followAfterPaymentId: integer("follow_after_payment_id"),
  followAll: boolean("follow_all").notNull().default(false),
  status: text("status").default("pending"), // pending, partial, paid, cancelled
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Invoice line items
export const invoiceItems = pgTable("invoice_items", {
  id: serial("id").primaryKey(),
  invoiceId: integer("invoice_id").references(() => invoices.id).notNull(),
  description: text("description").notNull(), // وصف الخدمة
  serviceType: text("service_type"), // نوع الخدمة (طرف صناعي، علاج طبيعي، مسند)
  quantity: integer("quantity").default(1),
  unitPrice: integer("unit_price").notNull(), // سعر الوحدة
  total: integer("total").notNull(), // الإجمالي
});

// Vendors / suppliers — used for credit purchases tracking
export const vendors = pgTable("vendors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  contactPerson: text("contact_person"),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  currency: text("currency").default("IQD"),
  notes: text("notes"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Purchases from vendors (credit or cash). Each purchase posts a journal
// entry: Dr Expense (5xxx) / Cr Accounts Payable 2110 (credit) or Cr Cash
// 1111XX (cash). Vendor payments later post Dr AP / Cr Cash.
export const purchases = pgTable("purchases", {
  id: serial("id").primaryKey(),
  purchaseNumber: text("purchase_number").notNull().unique(),
  vendorId: integer("vendor_id").references(() => vendors.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  purchaseDate: date("purchase_date").notNull(),
  dueDate: date("due_date"),
  category: text("category").notNull(),
  description: text("description"),
  vendorInvoiceNumber: text("vendor_invoice_number"),
  totalAmount: integer("total_amount").notNull(),
  paidAmount: integer("paid_amount").default(0),
  status: text("status").default("pending"), // pending, partial, paid, cancelled
  paymentMethod: text("payment_method").default("credit"), // cash, credit
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Records the accountant's decisions on detected anomalies so the rule
// engine doesn't keep flagging the same record after a human reviewed it.
// `decision = 'reviewed'` is a soft acknowledge with an expiry; `decision
// = 'not_error'` is permanent ("yes we know about this — stop nagging").
export const anomalyDecisions = pgTable("anomaly_decisions", {
  id: serial("id").primaryKey(),
  anomalyType: text("anomaly_type").notNull(), // expense_amount_outlier | expense_duplicate | invoice_overdue | patient_no_payment
  sourceType: text("source_type").notNull(), // expense | invoice | patient
  sourceId: integer("source_id").notNull(),
  decision: text("decision").notNull(), // 'reviewed' | 'not_error'
  reason: text("reason"),
  branchId: integer("branch_id").references(() => branches.id),
  userId: integer("user_id").references(() => systemUsers.id),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// AI memory notes — manager-written context that the AI explainer reads
// when generating anomaly explanations. Lets the system "learn" the
// business without any actual ML: e.g. seasonal patterns, regular vendors,
// VIP patients, normal large expenses.
export const aiMemoryNotes = pgTable("ai_memory_notes", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id), // null = applies to all branches
  scope: text("scope").notNull(), // 'general' | 'expense' | 'invoice' | 'patient'
  category: text("category"), // optional refinement, e.g. 'hospitality' for ramadan note
  title: text("title").notNull(),
  note: text("note").notNull(),
  createdBy: integer("created_by").references(() => systemUsers.id),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ══ معرفةٌ موثوقة للمساعد الذكي — Trusted Knowledge Layer (AI Assistant v2،
// migration 075) ═══════════════════════════════════════════════════════
//
// مستقلٌّ تماماً عن `aiMemoryNotes` أعلاه: ذاك سياقٌ لمفسِّر الشذوذ
// الإحصائي وحده (`server/ai/explain_anomaly.ts`) — لا يقرؤه المساعد
// المحادثي إطلاقاً. هذان الجدولان خاصّان بمساعد الدردشة وحده.
//
// `aiKnowledgeArticles` — المعرفةُ الفعّالة المعتمَدة. **لا تُمحى صفوفها
// ولا يُكتَب فوقها**: تعديلٌ يُنشئ صفّاً جديداً بـ`supersedesId` يشير
// للقديم، ويُطفَأ القديم (`isActive=false`) — فالتاريخ الكامل يبقى
// مقروءاً. `supersedesId` بلا `.references()` هنا عمداً — القيدُ الحقيقيّ
// مكتوبٌ في SQL الترحيل مباشرة (المرجعُ ذاتيٌّ داخل نفس الجدول)، وهذا
// الملفّ يعكس الترحيل للأنواع لا يولّده.
export const aiKnowledgeArticles = pgTable("ai_knowledge_articles", {
  id: serial("id").primaryKey(),
  // مفتاحٌ ثابتٌ للمقالات المزروعة بالترحيل وحدها — فارغٌ لكل مقالةٍ من
  // إنشاء بشريّ (اقتراحٍ مُعتمَد أو تحريرٍ مباشر من المسؤول).
  seedKey: text("seed_key").unique(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  scope: text("scope").notNull(),
  // 'general' | 'reception' | 'medical' | 'manufacturing' | 'physiotherapy'
  // | 'finance' | 'administration'
  branchId: integer("branch_id").references(() => branches.id), // null = كل الفروع
  isActive: boolean("is_active").notNull().default(true),
  version: integer("version").notNull().default(1),
  supersedesId: integer("supersedes_id"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name").notNull(),
  approvedBy: integer("approved_by").references(() => systemUsers.id),
  approvedByName: text("approved_by_name").notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  // ══ تدريبُ الموظّفين (migration 076) ══════════════════════════════════
  // `audience` — مصفوفةُ قدراتٍ من `shared/ai_capabilities.ts` (jsonb).
  // `NULL` = لا فلترةَ قدرةٍ إضافية (السلوكُ القديم بالحرف، قبل ٠٧٦). صفّان
  // موسومان صراحةً منذ الزرع (`operational_reports_overview`،
  // `ai_knowledge_admin_workflow`) وحدهما يملآن هذا العمود اليوم.
  audience: jsonb("audience"),
  // 'workflow' | 'troubleshooting' — نفس جدول المعرفة ودورة حياته بالحرف،
  // لا جدولٌ ثانٍ لمحتوى استكشاف الأعطال (القسم H من مهمّة ٠٧٦).
  contentType: text("content_type").notNull().default("workflow"),
});

export type AiKnowledgeArticle = typeof aiKnowledgeArticles.$inferSelect;

// `aiKnowledgeSuggestions` — اقتراحُ تصحيحٍ من موظّف. **لا يغيّر المعرفة
// الفعّالة بذاته أبداً** — حالتُه `pending` حتى يقرّر المسؤول العام
// صراحةً، ولا يُحذف الصفّ في أيّ اتجاه — القرارُ يُسجَّل لا يُمحى.
export const aiKnowledgeSuggestions = pgTable("ai_knowledge_suggestions", {
  id: serial("id").primaryKey(),
  submittedBy: integer("submitted_by").references(() => systemUsers.id).notNull(),
  submittedByName: text("submitted_by_name").notNull(),
  submittedByRole: text("submitted_by_role"),
  branchId: integer("branch_id").references(() => branches.id),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  sourceQuestion: text("source_question"),
  sourceAnswer: text("source_answer"),
  // مصفوفةُ أرقام مقالاتٍ استُعملت في الجواب المتحدَّى — لقطةٌ مرجعية،
  // بلا مفتاحٍ أجنبيّ (نفسُ درس ٠٣٥/٠٣٨: مقالةٌ قد تُستبدَل بنسخةٍ لاحقة).
  referencedArticleIds: jsonb("referenced_article_ids"),
  suggestedText: text("suggested_text").notNull(),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  decidedBy: integer("decided_by").references(() => systemUsers.id),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  resultingArticleId: integer("resulting_article_id").references(() => aiKnowledgeArticles.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AiKnowledgeSuggestion = typeof aiKnowledgeSuggestions.$inferSelect;

// ══ سجلُّ محادثات المساعد (migration 084) ════════════════════════════════
// **⚠ يعكس قاعدةً موثَّقة بقرار المالك (٢٠٢٦-٠٩-٢١)**: القسمُ ٤.n يقول «ولا
// محادثةٌ عادية تُحفَظ أبداً». سأل المالكُ لماذا لا تُحفَظ، ثمّ قرّر حفظها
// ليقرأ ما يكتبه الموظّفون. فالعكسُ معلَنٌ لا سهو.
//
// **صفٌّ لكلّ تبادلٍ واحد** (سؤالٌ وجوابُه)، لا لكلّ محادثة: النقطةُ تستقبل
// التاريخَ كاملاً في كلّ طلب، فحفظُه كلِّه يكرّر الرسائلَ القديمة صفّاً بعد
// صفّ. و`conversationId` يجمع صفوفَ الجلسة الواحدة في خيط.
//
// **والأسماءُ والأدوارُ لقطاتٌ لا `join`** — درسُ `medical_exams.doctor_name`
// بحرفه: يبقى السجلُّ مقروءاً بعد تغيير اسم الحساب أو حذفه.
export const aiChatConversations = pgTable("ai_chat_conversations", {
  id: serial("id").primaryKey(),
  //  **معرّفُ تجميعٍ لا هويّة** — تسكّه الشاشة، والإذنُ يُقرأ من `userId`
  //  وحده. معرّفٌ ملفَّق يخلط خيوطَ صاحبه ولا يبلغ صفَّ أحدٍ غيره.
  conversationId: text("conversation_id"),
  userId: integer("user_id").references(() => systemUsers.id).notNull(),
  userName: text("user_name").notNull(),
  userRole: text("user_role"),
  //  **`SET NULL` لا `NO ACTION`**: `storage.deleteBranch` يحذف تابعيه ثمّ
  //  الفرعَ ولا يعرف هذا الجدول — فمفتاحٌ صارم كان يُفشل حذفَ فرعٍ تحادث
  //  فيه أحد. و`branchName` لقطةُ نصٍّ أصلاً، فالصفُّ يبقى مقروءاً كما كُتب.
  branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
  branchName: text("branch_name"),
  //  'general' | 'financial' — وضعُ المساعد الذي جرى فيه التبادل.
  mode: text("mode").notNull(),
  //  مسارُ الصفحة كما نظّفه الخادم (`resolvePageContext`) — بلا استعلامٍ
  //  ولا مرساة، والأرقامُ مستبدَلةٌ بـ`:id` أصلاً قبل أن تصل هنا.
  pagePath: text("page_path"),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  //  **أسماءُ الأدوات والمعرفةِ لقطاتٌ مرجعية بلا مفتاحٍ أجنبيّ** — نفسُ درس
  //  ٠٣٥/٠٣٨: مقالةٌ تُستبدَل بنسخةٍ لاحقة، فالرقمُ شاهدٌ لا رابط.
  toolNames: jsonb("tool_names"),
  knowledgeIds: jsonb("knowledge_ids"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AiChatConversation = typeof aiChatConversations.$inferSelect;

// ══ تدريبُ الموظّفين — فوق المعرفة الموثوقة أعلاه، لا بديلاً عنها (migration
// 076) ═══════════════════════════════════════════════════════════════════
// «الموظّف لا يدرّب المساعد»: المسؤولُ العام يزرع المسارات والوحدات
// (مباشرةً، أو باعتماد اقتراحٍ يُصبح مقالةً تربطها وحدةٌ لاحقاً)، والمساعدُ
// يدرّب الموظّف. الكتابةُ الوحيدة التي يفعلها المساعد نفسُه هي
// `employeeTrainingProgress` — تتبّعٌ لا معرفة.

export const trainingTracks = pgTable("training_tracks", {
  id: serial("id").primaryKey(),
  seedKey: text("seed_key").unique(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  // مصفوفةُ قدراتٍ (`shared/ai_capabilities.ts`) — إلزاميّة هنا (بخلاف عمود
  // المقالة الاختياري)، فكلّ مسارٍ يُبنى لجمهورٍ محدَّد منذ إنشائه.
  audience: jsonb("audience").notNull().default(["general"]),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name").notNull(),
  approvedBy: integer("approved_by").references(() => systemUsers.id),
  approvedByName: text("approved_by_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type TrainingTrack = typeof trainingTracks.$inferSelect;

export const trainingModules = pgTable("training_modules", {
  id: serial("id").primaryKey(),
  trackId: integer("track_id").references(() => trainingTracks.id).notNull(),
  seedKey: text("seed_key").unique(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  position: integer("position").notNull().default(0),
  // لقطةُ أرقام مقالاتٍ — بلا FK صارم (نفسُ درس proposed_expert_user_id
  // ٠٣٥). القراءةُ تحلّ السلسلةَ الفعّالة حيّاً، لا هذا الرقم حرفياً —
  // راجع `resolveActiveArticleChain` في `server/training/store.ts`.
  knowledgeArticleIds: jsonb("knowledge_article_ids").notNull().default([]),
  learningObjectives: jsonb("learning_objectives"), // string[] | null
  // {question, requiredConcepts:[{keywords:[...], hint}]} | null — راجع
  // `shared/ai_training.ts: QuizSpec`.
  quiz: jsonb("quiz"),
  practiceOnly: boolean("practice_only").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type TrainingModule = typeof trainingModules.$inferSelect;

// **الكتابةُ الوحيدة الجديدة** التي يفعلها المساعدُ نفسُه (عبر أداتَين
// ضيّقتين لا مساراً عامّاً) — تتبّعُ تقدّمٍ، لا معرفةٌ ولا سجلُّ محادثة.
// `status` يحمل دورةَ الحياة والنتيجة معاً — لا عمود `result` ثانٍ يكرّر
// القيمة نفسَها لوحدات الاختبار.
export const employeeTrainingProgress = pgTable("employee_training_progress", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => systemUsers.id).notNull(),
  trackId: integer("track_id").references(() => trainingTracks.id).notNull(),
  moduleId: integer("module_id").references(() => trainingModules.id).notNull(),
  status: text("status").notNull().default("started"), // started|completed|needs_review|practice_only
  // بياناتُ تقييمٍ مدمَجة للتدقيق — مفاهيمُ تحقّقت/فاتت وعددُ الإجابة
  // المقتطَع، لا نصّ محادثةٍ كامل.
  answerSummary: jsonb("answer_summary"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  lastAttemptedAt: timestamp("last_attempted_at", { withTimezone: true }).notNull().defaultNow(),
  attemptCount: integer("attempt_count").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type EmployeeTrainingProgress = typeof employeeTrainingProgress.$inferSelect;

// Follow-up call reminders for physiotherapy patients who stopped coming.
// Active reminders are computed on the fly (physio patient whose last
// non-deleted visit is >= 7 days ago). A row here marks a *handled* episode:
// once the call outcome is recorded the reminder is suppressed. last_visit_anchor
// pins the suppression to the patient's last-visit timestamp at handling time,
// so a later visit re-arms the reminder for the new stop-episode.
export const followUpCalls = pgTable("follow_up_calls", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  lastVisitAnchor: timestamp("last_visit_anchor").notNull(),
  outcomeNote: text("outcome_note").notNull(),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ==================== Prosthetic / medical-support manufacturing ====================
// One work order = one patient assigned to exactly ONE expert. The expert is
// never stored on the patients table; a patient may accumulate several work
// orders over time. History and rework rows are append-only (never deleted).
export const prostheticWorkOrders = pgTable("prosthetic_work_orders", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  expertUserId: integer("expert_user_id").references(() => systemUsers.id).notNull(),
  serviceType: text("service_type").notNull(), // prosthetic | medical_support
  // Distinguishes a first build from a later maintenance episode on an already
  // delivered device. Each is its own independent order/expert/timeline.
  purpose: text("purpose").notNull().default("initial_build"), // initial_build | maintenance
  // الحالة تصف التوقّف، والمرحلة تصف أين وصل العمل — مستقلّان تماماً:
  // توقّفٌ لا يغيّر المرحلة أبداً (migration 045).
  status: text("status").notNull().default("active"),
  currentStage: text("current_stage").notNull().default("order_received"),
  // سبب التوقّف الحالي — داخلي بحت، لا يصل المريض. يُملأ عند التوقّف
  // ويُفرَغ عند الاستئناف، فيُجاب «لماذا هو متوقّف؟» بقراءة صفّ واحد.
  holdReasonCode: text("hold_reason_code"),
  holdNote: text("hold_note"),
  expectedDeliveryDate: date("expected_delivery_date"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  finalResult: text("final_result"), // fabrication & fit outcome code (on delivery)
  finalNotes: text("final_notes"),
  assignedBy: integer("assigned_by").references(() => systemUsers.id),
  /**
   * حلقة الجهاز التي يخصّها هذا الصفّ (migration 049). فارغة لكل صفٍّ قائم،
   * ولا يكتبها أحد بعد — هذه المرحلة أساسٌ بلا سلوك.
   */
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  /**
   * **الجزءُ المُصان** (ترحيل ٠٦٠) — لأوامر الصيانة وحدها.
   *
   * كانت الصيانة تُفتَح بلا أن يُقال أيُّ جزءٍ يُصان، فيصل الخبيرَ أمرٌ عليه
   * أن يسأل عنه. و`NULL` يبقى مقبولاً في القاعدة لأن أوامر الصيانة القديمة
   * لم تسجّله — «لم يُسجَّل» حقيقةٌ عنها، والإلزامُ في التطبيق للجديد وحده.
   */
  maintenanceComponent: text("maintenance_component"),
  /**
   * **منشأُ الجهاز المُصان** (ترحيل ٠٦٧) — `registered` /
   * `center_unrecorded` / `external`.
   *
   * ومكانُه هنا لا على صفّ المبلغ المعلَّق: صيانةٌ بلا أجرٍ لا تُنشئ ذلك
   * الصفَّ أصلاً، فلو عاش المنشأُ هناك وحده لاختفى كلّما كانت الخدمةُ
   * مجّانية. و«صنعناه ولم نسجّله» **ليس** «صُنع خارج المركز» — وسمُ
   * الأوّل بالثاني يصف عملَنا بأنه عملُ غيرنا.
   *
   * و`NULL` صدقٌ لا نقص: أوامرُ ما قبل الترحيل لم تُسأل، والبناءُ الأوليُّ
   * لا منشأَ له — نحن نصنعه.
   */
  deviceOrigin: text("device_origin"),
  /**
   * **«بلا أجر» واقعةٌ تُحفَظ لا غيابُ صفّ** (ترحيل ٠٦٧).
   *
   * العمليةُ بلا أجر لا تُنشئ صفَّ مبلغٍ معلَّق — وغيابُ الصفّ ليس شهادة:
   * مَن يقرأ الأمرَ بعد شهور لا يفرّق بين «قُرِّر مجّاناً صراحةً» و«لم
   * يُسجَّل مبلغُه بعد».
   *
   * `NULL` لم يُسأل (قديمٌ أو خارج المسار) · `TRUE` بلا أجرٍ صراحةً ·
   * `FALSE` بأجرٍ يمرّ بالمراجعة. **ولا قيمةَ افتراضية** تكتب معنىً على
   * أمرٍ قديم لم يُسأل.
   */
  noExamNoCharge: boolean("no_exam_no_charge"),
  /**
   * **الشروطُ التجاريةُ المُهيكَلة للصيانة المبسّطة** (ترحيل ٠٦٩، المرحلة
   * الثالثة) — `originalPrice`/`finalPrice`/`kind` بدل مبلغٍ خامٍ لا يقول
   * أعاديٌّ هو أم بخصمٍ أم مجّانيّ صراحةً. نفسُ دلالة `price_kind` على
   * `post_exam_followups` (ترحيل ٠٦٦) — لا مفردات ثانية.
   *
   * **`NULL` على الثلاثة معاً** لأوامر الصيانة قبل هذا الترحيل، ولاعتماد
   * الخصم الموروث (`server/discounts/store.ts` ينادي
   * `createMaintenanceOrderWithVisit` مباشرةً بلا هذه الحقول) — صدقٌ لا نقص:
   * لم تُسجَّل بهذا الشكل يوم وقعت. ولا خصمَ يُخزَّن عموداً ثالثاً: يُشتقّ
   * `original - final` دائماً.
   */
  maintenanceOriginalPrice: integer("maintenance_original_price"),
  maintenanceFinalPrice: integer("maintenance_final_price"),
  maintenancePriceKind: text("maintenance_price_kind"),
  /**
   * **صيانةٌ ضمن الضمان** (ترحيل ٠٨٣) — حالةٌ مهيكلةٌ مستقلّة، **لا
   * `maintenance_price_kind = 'free'` وحدَه**.
   *
   * النوعُ أعلاه يصف العلاقةَ بين الأصليّ والنهائيّ («كم يُدفَع؟»)، وهذا
   * يقول **لماذا** لا يُدفَع: التزامٌ سبق أن قطعه المركز، لا تبرّعٌ جديد.
   * فصيانةٌ مجّانيةٌ عادية تحمل `FALSE` وصيانةُ ضمانٍ تحمل `TRUE`، ويبقى
   * النوعُ `free` في الحالتين — فالتفريقُ في القاعدة لا في تخمين قارئ.
   *
   * `NULL` **غيابُ سؤالٍ لا نفي**: أوامرُ ما قبل الترحيل، واعتمادُ الخصم
   * الموروث. **ولا قيمةَ افتراضية** تكتب معنىً على أمرٍ لم يُسأل.
   *
   * ولا شرطَ أهليّةٍ محسوب: لا مدّةَ ولا تاريخَ شراءٍ ولا عدَّ مرّات —
   * **الموظّفُ هو مَن يقرّر**، وصيانةُ ضمانٍ سابقة لا تمنع لاحقة.
   */
  maintenanceUnderWarranty: boolean("maintenance_under_warranty"),
  /** **«متابعة» لا صيانة** (ترحيل ٠٩٦): عملُ الخبير على جهازٍ قائم بلا أجور — بلا أرقامٍ أصلاً، ويُعدّ وحده. */
  maintenanceIsFollowup: boolean("maintenance_is_followup").notNull().default(false),
  /**
   * **القالبُ الاختباري** (ترحيل ٠٩٧، §4.bz): كم مرّةً سُلِّم، ومتى آخرُها، و**موعدُ القالب النهائي** الذي يصل المريضَ
   * وتتّصل حوله الاستعلامات، وآخرُ اتّصال. «بانتظار النهائي» = `waiting_patient` بسبب `trial_socket` وحدهما.
   */
  trialSocketCount: integer("trial_socket_count").notNull().default(0),
  trialFinalDate: date("trial_final_date"),
  trialDeliveredAt: timestamp("trial_delivered_at", { withTimezone: true }),
  trialLastCallAt: timestamp("trial_last_call_at", { withTimezone: true }),
  trialLastCallNote: text("trial_last_call_note"),
  /**
   * **وسمُ البطلان الإداريّ** (ترحيل ٠٦٤) — كنظيره على الحلقة.
   *
   * أمرٌ اكتمل يبقى `completed` بختمه وسجلِّ مراحله كاملاً، ويخرج من
   * السلطة التجارية بالوسم وحده. وأمرٌ لم ينتهِ يأخذ الوسمَ و`cancelled`.
   */
  adminVoidReversalId: integer("admin_void_reversal_id"),
  /**
   * **طلبُ الإلغاء** (ترحيل ١٩٤، §4.gd) — الخبيرُ يطلب بسببه والأمرُ يبقى قائماً حتى يوافق المديرُ أو المسؤول.
   * الثلاثةُ معاً أو فارغةٌ معاً؛ وتُفرَغ بالموافقة (فيُلغى الأمر) أو بالرفض أو بسحب الطلب.
   */
  cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
  cancelRequestedBy: integer("cancel_requested_by").references(() => systemUsers.id),
  cancelRequestNote: text("cancel_request_note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  //  القيمُ الثمانية محروسةً، و`NULL` مقبولةٌ للقديم (ترحيل ٠٦٠).
  check("prosthetic_work_orders_maint_component_check",
    sql`${t.maintenanceComponent} IS NULL OR ${t.maintenanceComponent} IN ('socket', 'silicone', 'knee', 'tube', 'adapter', 'foot', 'foam_cover', 'foot_shell')`),
  //  **ولا جزءَ صيانةٍ على أمرِ بناء**: البناءُ يصنع ما طُلب شراؤه، وذاك
  //  مسجَّلٌ على الحلقة لا هنا. فعمودٌ مملوءٌ على بناءٍ يعني خلطاً بين بابين.
  check("prosthetic_work_orders_maint_component_purpose_check",
    sql`${t.maintenanceComponent} IS NULL OR ${t.purpose} = 'maintenance'`),
  //  **ومنشأُ الجهاز ثلاثةٌ لا اثنان** (ترحيل ٠٦٧): «صنعناه ولم نسجّله»
  //  ليس «صُنع خارج المركز». و`NULL` للقديم وللبناء الأوليّ.
  check("pwo_device_origin_check", sql`
    ${t.deviceOrigin} IS NULL
    OR ${t.deviceOrigin} IN ('registered', 'center_unrecorded', 'external')`),
  //  ══ الشروطُ التجاريةُ المُهيكَلة للصيانة (ترحيل ٠٦٩) — أربعةُ قيود ═════
  //  الثلاثةُ معاً أو لا شيء.
  check("maintenance_commercial_shape_check", sql`
    (${t.maintenanceOriginalPrice} IS NULL AND ${t.maintenanceFinalPrice} IS NULL
     AND ${t.maintenancePriceKind} IS NULL)
    OR (${t.maintenanceOriginalPrice} IS NOT NULL AND ${t.maintenanceFinalPrice} IS NOT NULL
        AND ${t.maintenancePriceKind} IS NOT NULL)`),
  //  الغرضُ صيانةٌ حين تكون موجودة — لا سعرَ مهيكلاً على بناءٍ أوّل.
  check("maintenance_commercial_purpose_check",
    sql`${t.maintenanceOriginalPrice} IS NULL OR ${t.purpose} = 'maintenance'`),
  //  الحدودُ الآمنة — نفسُ ثوابت computeCommercialOffer بحرفها.
  check("maintenance_commercial_bounds_check", sql`
    ${t.maintenanceOriginalPrice} IS NULL
    OR (${t.maintenanceOriginalPrice} > 0 AND ${t.maintenanceFinalPrice} >= 0
        AND ${t.maintenanceFinalPrice} <= ${t.maintenanceOriginalPrice})`),
  //  النوعُ لا يكذب على العلاقة بين الأصليّ والنهائيّ.
  check("maintenance_commercial_kind_check", sql`
    ${t.maintenancePriceKind} IS NULL
    OR (${t.maintenancePriceKind} = 'normal' AND ${t.maintenanceFinalPrice} = ${t.maintenanceOriginalPrice})
    OR (${t.maintenancePriceKind} = 'discount' AND ${t.maintenanceFinalPrice} > 0
        AND ${t.maintenanceFinalPrice} < ${t.maintenanceOriginalPrice})
    OR (${t.maintenancePriceKind} = 'free' AND ${t.maintenanceFinalPrice} = 0)`),
  //  ══ الضمانُ (ترحيل ٠٨٣) — قيدان يمنعان الحالةَ المستحيلة ═══════════════
  //  **الضمانُ على أمرِ صيانةٍ وحدَه**: البناءُ الأوّليُّ هو الجهازُ الذي
  //  يُصنَع، لا إصلاحُ جهازٍ سابقٍ في ضمانه.
  check("maintenance_warranty_purpose_check",
    sql`${t.maintenanceUnderWarranty} IS NULL OR ${t.purpose} = 'maintenance'`),
  //  **وضمانٌ بأجرٍ تناقضٌ**: النهائيُّ صفرٌ حتماً — أو لا أرقامَ أصلاً (ترحيل ٠٩١: الضمانُ بلا خانات مال)،
  //  أو قيمةٌ اسميةٌ موجبة كما أدخلها الموظّف.
  check("maintenance_warranty_shape_check", sql`
    ${t.maintenanceUnderWarranty} IS NOT TRUE
    OR (${t.maintenanceOriginalPrice} IS NULL AND ${t.maintenanceFinalPrice} IS NULL)
    OR (${t.maintenanceOriginalPrice} IS NOT NULL AND ${t.maintenanceOriginalPrice} > 0
        AND ${t.maintenanceFinalPrice} = 0)`),
  //  فهرسٌ ضيّقٌ لسؤال «كم ركبةً صُلّحت هذا العام» — جزئيٌّ على المسجَّلة
  //  وحدها، فأوامرُ الصيانة القديمة بلا جزءٍ لا تثقله (ترحيل ٠٦٠).
  index("ix_wo_maint_component").on(t.maintenanceComponent)
    .where(sql`maintenance_component IS NOT NULL`),
  /**
   * **لا صفَّ لمريضٍ على حلقة مريضٍ آخر** — سلامةٌ مرجعية مركّبة.
   *
   * المفتاح المفرد يحرس وجودَ الحلقة لا انتماءها: صفٌّ للمريض «أ» يشير إلى
   * حلقة المريض «ب» يمرّ منه، فيذهب ماله وتاريخه إلى ملفٍّ ليس ملفَّه.
   * والمركّب يطابق `(patient_id, id)` معاً فيُغلق الباب.
   *
   * و`MATCH SIMPLE` (السلوك الافتراضي) يجعله آمناً للصفوف القائمة: حين
   * تكون الحلقة فارغة لا يُفحَص القيد إطلاقاً.
   */
  foreignKey({
    name: "prosthetic_work_orders_patient_episode_fk",
    columns: [t.patientId, t.deviceEpisodeId],
    foreignColumns: [patientDeviceEpisodes.patientId, patientDeviceEpisodes.id],
    // يتبع التابعُ حلقتَه حين تنتقل إلى ملفٍّ آخر في الدمج — ولولاه لسقط
    // الدمج في منتصفه على زوجٍ لم يعد موجوداً. والحذف يبقى NO ACTION.
  }).onUpdate("cascade"),
]);

export const prostheticWorkHistory = pgTable("prosthetic_work_history", {
  id: serial("id").primaryKey(),
  workOrderId: integer("work_order_id").references(() => prostheticWorkOrders.id).notNull(),
  actionType: text("action_type").notNull(), // created | stage_change | status_change | reassigned | rework | delivered | date_change | hold_reason
  fromStage: text("from_stage"),
  toStage: text("to_stage"),
  notes: text("notes"),
  performedBy: integer("performed_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  //  §4.ju (ترحيل 247) — لسطر `reassigned` وحده: الخبيرُ الذي سُحب منه الأمرُ والذي استلمه.
  fromExpertUserId: integer("from_expert_user_id"),
  toExpertUserId: integer("to_expert_user_id"),
});

export const prostheticReworkEvents = pgTable("prosthetic_rework_events", {
  id: serial("id").primaryKey(),
  workOrderId: integer("work_order_id").references(() => prostheticWorkOrders.id).notNull(),
  reworkType: text("rework_type").notNull(), // recast | resocket | major_adjustment | full_remake
  reasonCode: text("reason_code"),
  reasonDetails: text("reason_details"),
  stageWhenDetected: text("stage_when_detected"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});

// **طلبُ «إعادة قالب»** (ترحيل ٢٤٤، §4.jq) — الاستعلاماتُ يطلب على أمر طرفٍ لم يُسلَّم، والمسؤولُ وحده يعتمد أو يرفض.
// لا عمودَ مريض: المريضُ من الأمر دائماً (فدمجُ الملفّات لا يُبقي هنا رقماً قديماً). وطلبٌ معلَّقٌ واحد لكلّ أمر.
export const socketRemakeRequests = pgTable("socket_remake_requests", {
  id: serial("id").primaryKey(),
  workOrderId: integer("work_order_id").references(() => prostheticWorkOrders.id).notNull(),
  /** فرعُ الأمر لحظةَ الطلب — للعرض والتدقيق. */
  branchId: integer("branch_id"),
  reason: text("reason").notNull(),
  /** الخبيرُ الذي اختاره الطالب — الحاليُّ أو غيرُه (قولُ المالك: «موشرط نفس الخبير»). */
  expertUserId: integer("expert_user_id").notNull(),
  /** خبيرُ الأمر لحظةَ الطلب. */
  currentExpertUserId: integer("current_expert_user_id"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
}, (t) => [
  uniqueIndex("uq_srr_one_pending").on(t.workOrderId).where(sql`status = 'pending'`),
  index("ix_srr_status").on(t.status),
]);
export type SocketRemakeRequest = typeof socketRemakeRequests.$inferSelect;

/** أوامرُ المشرف العام للعلاج الطبيعي باعتماد المسؤول (ترحيل ٢٥٣، §4.kk) — الأمرُ كما أُرسل، ويُنفَّذ بنقطته نفسِها عند الاعتماد. */
export const supervisorActionRequests = pgTable("supervisor_action_requests", {
  id: serial("id").primaryKey(),
  action: text("action").notNull(),
  targetKey: text("target_key").notNull(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  body: jsonb("body").$type<Record<string, any>>().notNull().default({}),
  patientId: integer("patient_id").references(() => patients.id),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  title: text("title").notNull(),
  lines: jsonb("lines").$type<string[]>().notNull().default([]),
  reason: text("reason"),
  /** بصمةُ ما يمسّه الأمر لحظةَ الطلب — اختلافُها عند الاعتماد ⟵ ٤٠٩ ولا يُنفَّذ شيء. */
  stamp: text("stamp"),
  status: text("status").notNull().default("pending"), // pending | executing | approved | rejected
  executingAt: timestamp("executing_at", { withTimezone: true }),
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  lastError: text("last_error"),
}, (t) => [
  uniqueIndex("uq_sar_one_open").on(t.action, t.targetKey).where(sql`status IN ('pending', 'executing')`),
  index("ix_sar_status").on(t.status, t.requestedAt),
  index("ix_sar_patient").on(t.patientId),
]);

// **سقفُ المتأخّرين لخبراء الأطراف** (§4.jt، ترحيل ٢٤٦) — طلبان يعتمدهما المالك:
//  `assign` إسنادُ أمرٍ لخبيرٍ عنده أكثرُ من خمسة متأخرين (الأمرُ ينتظر والخبيرُ لا يراه)،
//  و`exclude` إخراجُ حالةٍ متأخرة من عدّاد الخبير (تبقى بحالها وتذكيرها وموعدها).
export const expertLateCapRequests = pgTable("expert_late_cap_requests", {
  id: serial("id").primaryKey(),
  kind: text("kind").notNull(), // assign | exclude
  workOrderId: integer("work_order_id").references(() => prostheticWorkOrders.id).notNull(),
  branchId: integer("branch_id"),
  /** الخبيرُ المُسنَد إليه (`assign`) أو صاحبُ الأمر (`exclude`). */
  expertUserId: integer("expert_user_id").notNull(),
  /** خبيرُ الأمر قبل التحويل — `NULL` لأمرٍ جديد. */
  previousExpertUserId: integer("previous_expert_user_id"),
  /** عددُ المتأخرين لحظةَ الطلب. */
  lateCount: integer("late_count").notNull().default(0),
  reason: text("reason"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | lapsed
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  /** الخبيرُ البديل الذي اختاره المالكُ عند رفض الإسناد. */
  replacementExpertUserId: integer("replacement_expert_user_id"),
}, (t) => [
  uniqueIndex("uq_elcr_one_pending").on(t.workOrderId, t.kind).where(sql`status = 'pending'`),
  index("ix_elcr_status").on(t.status, t.kind),
  index("ix_elcr_order").on(t.workOrderId),
]);
export type ExpertLateCapRequest = typeof expertLateCapRequests.$inferSelect;

/** إشارةُ مدير الفرع «سأحلّ الأمر» على حالةٍ مستثناة — صفٌّ لكلّ إشارة. */
export const expertLateExclusionAcks = pgTable("expert_late_exclusion_acks", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").references(() => expertLateCapRequests.id).notNull(),
  userId: integer("user_id").notNull(),
  userName: text("user_name"),
  ackedAt: timestamp("acked_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ix_elea_req_user").on(t.requestId, t.userId, t.ackedAt),
]);

// Custom statistics fields - allows creating custom metrics
export const customStats = pgTable("custom_stats", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(), // اسم الحقل الإحصائي
  description: text("description"), // وصف الحقل
  statType: text("stat_type").notNull(), // count, sum, percentage, average
  category: text("category").notNull(), // patients, visits, payments, custom
  filterField: text("filter_field"), // الحقل المستخدم للتصفية (مثل: medicalCondition, isAmputee)
  filterValue: text("filter_value"), // القيمة المطلوبة للتصفية
  branchId: integer("branch_id").references(() => branches.id), // null = global (admin only)
  isGlobal: boolean("is_global").default(false), // إذا كان عام لجميع الفروع
  createdBy: text("created_by"), // معرف المستخدم الذي أنشأ الحقل
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertBranchSchema = createInsertSchema(branches).omit({ id: true, createdAt: true, temporarilyClosed: true, closedAt: true, closedBy: true });
//  `patientCode` مُسقَطٌ من العقد عمداً (ترحيل ٠٥٢): الهوية العلنية يولّدها
//  الخادم/القاعدة ولا يختارها عميل. وإسقاطُها هنا يجعل قيمةً ملفَّقة في جسم
//  الطلب لا تصل النوعَ أصلاً — قبل أن تصل أي حراسة في التطبيق.
//  وحالةُ الحذف (ترحيل ٠٦٨) مُسقَطةٌ بالمبدأ نفسِه: **يكتبها مسارُ السلّة
//  وحدَه في معاملته**. وقيمةٌ في جسم طلبٍ تدّعي أن هذا الملفَّ محذوفٌ — أو
//  تُمدِّد مهلةَ استعادته — تدّعي قراراً لم يتّخذه أحد، فلا تصل النوعَ أصلاً.
export const insertPatientSchema = createInsertSchema(patients).omit({
  id: true, createdAt: true, patientCode: true,
  deletedAt: true, deletedByUserId: true, deletedByName: true, deletedByRole: true,
  deletedReason: true, restoreUntil: true,
  deletedTotalCost: true, deletedTotalPaid: true, deletedRemaining: true,
  deletedPendingJson: true, deletedNeededAdmin: true,
  //  مفتاحُ بطاقة المريض بابُه الوحيد نقطتُه (§4.bv) — لا يُكتب من التسجيل.
  patientCardEnabled: true, patientCardEnabledAt: true, patientCardEnabledBy: true,
  //  الرقمُ المشترك (§4.ef) يكتبه الخادمُ وحده بعد فحص الرقم — لا من جسم الطلب.
  phoneSharedWithPatientId: true, phoneSharedRelation: true,
}).extend({
  registrationDate: z.string().optional().nullable(), // تاريخ التسجيل (اختياري - للتسجيل بأثر رجعي)
});
export const insertVisitSchema = createInsertSchema(visits).omit({ id: true, visitDate: true }).extend({
  treatmentType: z.string().optional().nullable(),
  sessionCount: z.number().optional().nullable(),
  cost: z.number().optional().nullable(),
  shift: z.string().optional().nullable(),
  customDate: z.string().optional().nullable(),
});
export const insertPaymentSchema = createInsertSchema(payments).omit({ id: true, qiCardId: true, restoresPaymentId: true }).extend({
  date: z.string().optional().nullable(),
  paymentTreatmentType: z.string().optional().nullable(),
});
export const insertDocumentSchema = createInsertSchema(documents).omit({ id: true, uploadedAt: true });
export const insertCustomStatSchema = createInsertSchema(customStats).omit({ id: true, createdAt: true });
// The three expense "sections" (revenue-stream buckets). Shared by client +
// server so the picker, validation and reports never drift. Stored as the
// `expenses.section` text value.
export const EXPENSE_SECTIONS = ["prosthetic", "physio", "shared"] as const;
export type ExpenseSection = (typeof EXPENSE_SECTIONS)[number];
export const insertExpenseSchema = createInsertSchema(expenses).omit({ id: true, createdAt: true });
export const insertInstallmentPlanSchema = createInsertSchema(installmentPlans).omit({ id: true, createdAt: true });
export const insertInvoiceSchema = createInsertSchema(invoices).omit({ id: true, createdAt: true });
export const insertInvoiceItemSchema = createInsertSchema(invoiceItems).omit({ id: true });
export const insertVendorSchema = createInsertSchema(vendors).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPurchaseSchema = createInsertSchema(purchases).omit({ id: true, createdAt: true, purchaseNumber: true, paidAmount: true, status: true });
export const insertAnomalyDecisionSchema = createInsertSchema(anomalyDecisions).omit({ id: true, createdAt: true });
export const insertAiMemoryNoteSchema = createInsertSchema(aiMemoryNotes).omit({ id: true, createdAt: true, updatedAt: true });
export const insertFollowUpCallSchema = createInsertSchema(followUpCalls).omit({ id: true, createdAt: true, updatedAt: true });
export const insertProstheticWorkOrderSchema = createInsertSchema(prostheticWorkOrders).omit({ id: true, createdAt: true, updatedAt: true });
export const insertProstheticWorkHistorySchema = createInsertSchema(prostheticWorkHistory).omit({ id: true, createdAt: true });
export const insertProstheticReworkEventSchema = createInsertSchema(prostheticReworkEvents).omit({ id: true, createdAt: true });

// ============================================================
// نظام المحاسبة الاحترافي - Professional Accounting Tables
// ============================================================

// شجرة الحسابات - Chart of Accounts
export const chartOfAccounts = pgTable("chart_of_accounts", {
  id: serial("id").primaryKey(),
  accountCode: text("account_code").notNull().unique(), // رمز الحساب مثل 1101
  accountNameAr: text("account_name_ar").notNull(), // الاسم بالعربية
  accountNameEn: text("account_name_en"), // الاسم بالإنجليزية
  accountType: text("account_type").notNull(), // asset, liability, equity, revenue, expense
  accountSubtype: text("account_subtype"), // current_asset, fixed_asset, current_liability, etc
  parentId: integer("parent_id"), // self-reference for hierarchy
  branchId: integer("branch_id").references(() => branches.id), // null = مشترك بين كل الفروع
  isActive: boolean("is_active").default(true),
  isSystem: boolean("is_system").default(false), // حسابات النظام لا تُحذف
  normalBalance: text("normal_balance").notNull(), // debit أو credit
  description: text("description"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// الفترات المحاسبية - Accounting Periods (لإغلاق الفترات)
export const accountingPeriods = pgTable("accounting_periods", {
  id: serial("id").primaryKey(),
  periodName: text("period_name").notNull(), // مثل: 2026-04 أو Q1-2026
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  status: text("status").default("open"), // open, closed, locked
  closedAt: timestamp("closed_at"),
  closedBy: integer("closed_by").references(() => systemUsers.id),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

// القيود اليومية (الرؤوس) - Journal Entries
export const journalEntries = pgTable("journal_entries", {
  id: serial("id").primaryKey(),
  entryNumber: text("entry_number").notNull().unique(), // JE-202604-0001
  entryDate: date("entry_date").notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  periodId: integer("period_id").references(() => accountingPeriods.id),
  description: text("description").notNull(), // وصف القيد
  reference: text("reference"), // مرجع خارجي (رقم فاتورة، إلخ)
  // ربط بالمصدر الأصلي للتتبع
  sourceType: text("source_type"), // payment, expense, invoice, manual, adjustment, opening
  sourceId: integer("source_id"), // ID في الجدول المصدر
  // المبلغ الإجمالي (مدين = دائن دائماً في قيد متوازن)
  totalAmount: integer("total_amount").notNull(),
  status: text("status").default("posted"), // draft, posted, reversed
  reversedBy: integer("reversed_by"), // إذا تم عكسه، ID القيد العاكس
  reversalOf: integer("reversal_of"), // إذا كان قيد عكسي، ID القيد الأصلي
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at").defaultNow(),
  postedAt: timestamp("posted_at"),
  /**
   * **حقيقةٌ دائمةٌ لا تُمحى** (ترحيل ٠٦٨، مراجعة ٢٠٢٦-٠٨-٢٤): هذا القيدُ
   * كان **كلُّ** أسطره لمريضٍ واحدٍ حُذف بعدها حذفاً نهائياً.
   *
   * `storage.deletePatient` ينزع `journal_lines.patient_id` (يجعله
   * `NULL`) قبل أن يُمحى صفُّ المريض — فتفقد `getTrialBalance` بعدها كلَّ
   * سبيلٍ لمعرفة أن هذا القيدَ كان مالَ مريضٍ محذوف. **وبلا هذا العمود
   * كان مالُ كلّ مريضٍ يُحذف نهائياً يعود صامتاً إلى القوائم الفعّالة.**
   * فتُكتب الحقيقةُ **قبل** نزع الرابط مباشرةً، لا تُحسَب لاحقاً ولا
   * تُصان بخلفيةٍ دورية. **ولا تُمسَح أبداً**: الحذفُ النهائيّ لا رجعةَ
   * فيه، فالإقصاءُ الذي توثّقه لا رجعةَ فيه كذلك.
   *
   * ══ ومعنى `FALSE` — **تصحيحٌ تاريخيّ (مراجعة ٢٠٢٦-٠٨-٢٤)** ═══════════
   * **ليس ادّعاءَ علمٍ بالماضي**: `storage.deletePatient` كانت المسارَ
   * الوحيد للحذف النهائيّ **قبل** هذا الترحيل أيضاً (تُنادى مباشرةً من
   * `DELETE /api/patients/:id`)، فحذوفٌ نهائيةٌ حقيقية وقعت قبل هذا
   * العمود يقيناً. ونفسُ الكاسكيد نزع `journal_lines.patient_id` حينها
   * أيضاً — فانقطع الرابطُ الوحيدُ الذي كان سيُحدِّد صاحبَ القيد، **ولا
   * استدلالَ رجعيّاً يُخترَع** من مبلغٍ أو تاريخٍ أو أيّ قرينةٍ أخرى.
   *
   * فمعنى `FALSE` دقيقٌ لا فضفاض: «لم يُوسَم بآلية الحذف النهائيّ الجديدة
   * (ما بعد ٠٦٨)» — **لا** «يقيناً لم يكن مالَ مريضٍ محذوفٍ نهائياً
   * يوماً». القيودُ من قبل هذا العمود **مجهولةُ الحال**، لا مُبرَّأة —
   * وهذا الترحيلُ لا يحاول إصلاح التاريخ، بل يحمي كلَّ حذفٍ نهائيّ من
   * الآن فصاعداً فحسب.
   */
  purgedPatientMoney: boolean("purged_patient_money").notNull().default(false),
});

// سطور القيود - Journal Lines (كل قيد له عدة سطور، مدين أو دائن)
export const journalLines = pgTable("journal_lines", {
  id: serial("id").primaryKey(),
  entryId: integer("entry_id").references(() => journalEntries.id, { onDelete: "cascade" }).notNull(),
  accountId: integer("account_id").references(() => chartOfAccounts.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id), // لتقارير حسب الفرع
  debit: integer("debit").default(0), // مدين
  credit: integer("credit").default(0), // دائن
  description: text("description"), // شرح السطر
  lineOrder: integer("line_order").default(0),
  // إشارات إضافية للتتبع والتقارير
  patientId: integer("patient_id").references(() => patients.id),
  vendorId: integer("vendor_id"), // مستقبلاً عند إضافة جدول الموردين
});

// سجل التدقيق - Audit Log (تتبع كل التغييرات المالية)
export const auditLog = pgTable("audit_log", {
  id: serial("id").primaryKey(),
  entityType: text("entity_type").notNull(), // payment, expense, invoice, journal_entry, account
  entityId: integer("entity_id").notNull(),
  action: text("action").notNull(), // create, update, delete, post, reverse, approve
  userId: integer("user_id").references(() => systemUsers.id),
  userName: text("user_name"), // نسخة من اسم المستخدم وقت التسجيل
  branchId: integer("branch_id").references(() => branches.id),
  oldValues: text("old_values"), // JSON - القيم قبل التعديل
  newValues: text("new_values"), // JSON - القيم بعد التعديل
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Schemas & Types
export const insertChartOfAccountSchema = createInsertSchema(chartOfAccounts).omit({ id: true, createdAt: true, updatedAt: true });
export const insertAccountingPeriodSchema = createInsertSchema(accountingPeriods).omit({ id: true, createdAt: true });
export const insertJournalEntrySchema = createInsertSchema(journalEntries).omit({ id: true, createdAt: true, postedAt: true });
export const insertJournalLineSchema = createInsertSchema(journalLines).omit({ id: true });
export const insertAuditLogSchema = createInsertSchema(auditLog).omit({ id: true, createdAt: true });

export type ChartOfAccount = typeof chartOfAccounts.$inferSelect;
export type InsertChartOfAccount = z.infer<typeof insertChartOfAccountSchema>;
export type AccountingPeriod = typeof accountingPeriods.$inferSelect;
export type InsertAccountingPeriod = z.infer<typeof insertAccountingPeriodSchema>;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type InsertJournalEntry = z.infer<typeof insertJournalEntrySchema>;
export type JournalLine = typeof journalLines.$inferSelect;
export type InsertJournalLine = z.infer<typeof insertJournalLineSchema>;
export type AuditLogEntry = typeof auditLog.$inferSelect;
export type InsertAuditLogEntry = z.infer<typeof insertAuditLogSchema>;

export type Branch = typeof branches.$inferSelect;
export type InsertBranch = z.infer<typeof insertBranchSchema>;
export type Patient = typeof patients.$inferSelect;
export type InsertPatient = z.infer<typeof insertPatientSchema>;
export const insertPatientCaseSchema = createInsertSchema(patientCases).omit({ id: true, createdAt: true, updatedAt: true });
export type PatientCase = typeof patientCases.$inferSelect;
export type InsertPatientCase = z.infer<typeof insertPatientCaseSchema>;
export type Visit = typeof visits.$inferSelect;
export type InsertVisit = z.infer<typeof insertVisitSchema>;
export type Payment = typeof payments.$inferSelect;
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Document = typeof documents.$inferSelect;
export type InsertDocument = z.infer<typeof insertDocumentSchema>;
export type CustomStat = typeof customStats.$inferSelect;
export type InsertCustomStat = z.infer<typeof insertCustomStatSchema>;
export type Expense = typeof expenses.$inferSelect;
export type InsertExpense = z.infer<typeof insertExpenseSchema>;
export type InstallmentPlan = typeof installmentPlans.$inferSelect;
export type InsertInstallmentPlan = z.infer<typeof insertInstallmentPlanSchema>;
export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;
export type InvoiceItem = typeof invoiceItems.$inferSelect;
export type InsertInvoiceItem = z.infer<typeof insertInvoiceItemSchema>;
export type Vendor = typeof vendors.$inferSelect;
export type InsertVendor = z.infer<typeof insertVendorSchema>;
export type Purchase = typeof purchases.$inferSelect;
export type InsertPurchase = z.infer<typeof insertPurchaseSchema>;
export type AnomalyDecision = typeof anomalyDecisions.$inferSelect;
export type InsertAnomalyDecision = z.infer<typeof insertAnomalyDecisionSchema>;
export type AiMemoryNote = typeof aiMemoryNotes.$inferSelect;
export type InsertAiMemoryNote = z.infer<typeof insertAiMemoryNoteSchema>;
export type FollowUpCall = typeof followUpCalls.$inferSelect;
export type InsertFollowUpCall = z.infer<typeof insertFollowUpCallSchema>;
export type ProstheticWorkOrder = typeof prostheticWorkOrders.$inferSelect;
export type InsertProstheticWorkOrder = z.infer<typeof insertProstheticWorkOrderSchema>;
export type ProstheticWorkHistory = typeof prostheticWorkHistory.$inferSelect;
export type InsertProstheticWorkHistory = z.infer<typeof insertProstheticWorkHistorySchema>;
export type ProstheticReworkEvent = typeof prostheticReworkEvents.$inferSelect;
export type InsertProstheticReworkEvent = z.infer<typeof insertProstheticReworkEventSchema>;

// System users for internal authentication
export const systemUsers = pgTable("system_users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Plaintext copy of the password, readable ONLY by the admin users screen
  // (bcrypt hashes can't be reversed). NULL until the password is next set.
  passwordPlain: text("password_plain"),
  displayName: text("display_name").notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  // Multi-branch access. When non-empty, this user can act on every
  // branch in the array (and switch between them in the UI). The
  // legacy `branchId` is the default/primary branch for compatibility.
  // For single-branch users this stays empty and the system falls
  // back to `branchId`.
  branchIds: jsonb("branch_ids").$type<number[]>().default([]),
  role: text("role").notNull().default("reception"), // القائمةُ المسموحة: USER_ROLES في shared/user_roles.ts
  /** الأدوارُ الإضافية (ترحيل ١٠٥، §4.ch) — `role` الأعلى، وهذه البقيّة. اقرأها بـ`rolesOf`/`hasRole` لا مباشرة. */
  extraRoles: jsonb("extra_roles").$type<string[]>().notNull().default([]),
  isActive: boolean("is_active").default(true),
  /** ترحيل ١٣٣ (§4.dp) — يومُ بغداد الذي ضغط فيه الموظّفُ «حسناً» على تحيّة اليوم: لا تظهر ثانيةً فيه ولو من جهازٍ آخر. */
  lastGreetedOn: date("last_greeted_on"),
  /** ترحيل ١٤٦ (§4.ed) — ترتيبُ فقرات الشريط الجانبيّ لصاحب الحساب (مسارات)، و`null` = الأصليّ. عرضٌ لا صلاحية (`shared/sidebar_order.ts`). */
  sidebarOrder: jsonb("sidebar_order").$type<string[] | null>(),
  // Patient Permissions
  canViewPatients: boolean("can_view_patients").default(true),
  canAddPatients: boolean("can_add_patients").default(true),
  canEditPatients: boolean("can_edit_patients").default(false),
  canDeletePatients: boolean("can_delete_patients").default(false),
  // Payment Permissions
  canViewPayments: boolean("can_view_payments").default(true),
  canAddPayments: boolean("can_add_payments").default(true),
  canEditPayments: boolean("can_edit_payments").default(false),
  canDeletePayments: boolean("can_delete_payments").default(false),
  // Reports & Accounting Permissions
  canViewReports: boolean("can_view_reports").default(false),
  canManageAccounting: boolean("can_manage_accounting").default(false),
  // Narrow grant: add & view expenses ONLY (the المصروفات tab), without full
  // accounting management. Independent of canManageAccounting.
  canAddExpenses: boolean("can_add_expenses").default(false),
  // System Permissions
  canManageSettings: boolean("can_manage_settings").default(false),
  canManageUsers: boolean("can_manage_users").default(false),
  canManageTreatmentPlans: boolean("can_manage_treatment_plans").default(false),
  canManageSurveys: boolean("can_manage_surveys").default(false),
  // Per-user visit permissions. Admin and branch_manager get these
  // auto-granted at login; everyone else defaults to false until the
  // admin toggles them on individually.
  canEditVisits: boolean("can_edit_visits").default(false),
  canDeleteVisits: boolean("can_delete_visits").default(false),
  // Sessions module (migration 009). Reception auto-grants enter, branch
  // manager auto-grants all three at login.
  canEnterSessions: boolean("can_enter_sessions").default(false),
  canManageSessionTargets: boolean("can_manage_session_targets").default(false),
  canViewSessionsReport: boolean("can_view_sessions_report").default(false),
  // Prosthetics-expert CAPABILITY, independent of the primary `role`. Lets a
  // user whose main job is accountant / branch_manager ALSO be assigned work
  // orders and operate the manufacturing board — while keeping every
  // permission of their primary role (an accountant-expert still sees money).
  // The financial lock-out stays tied to role === 'prosthetics_expert' (a
  // *pure* expert), so this flag never leaks financial data.
  canWorkAsExpert: boolean("can_work_as_expert").default(false),
  // Doctor CAPABILITY (migration 028), same reasoning as canWorkAsExpert: the
  // branch manager may also be the doctor, and keeps every permission of the
  // primary role. Grants the right to SIGN clinical records — nothing else can
  // write them, not even an admin without this flag.
  canWriteMedicalExam: boolean("can_write_medical_exam").default(false),
  /**
   * اعتمادُ الخصم والتبرّع (ترحيل ٠٥٨) — **قرارٌ ماليٌّ لا سريري**.
   *
   * لا يُمنَح لكلّ من دورُه «طبيب»: التنازلُ عن الإيراد ليس قراراً طبّياً.
   * ومَن أراد تخويلَ طبيبٍ بعينه يرفع له هذا العَلَم صراحةً. والمسؤولُ
   * ومديرُ الفرع يحملانه ضمناً بسلطتيهما.
   */
  canApproveDiscount: boolean("can_approve_discount").default(false),
  /** «مشرف عام العلاج الطبيعي» على كلّ الفروع (ترحيل ١٠٤، §4.cg) — عَلَمٌ مخزَّن لا يمنحه دور. */
  canSupervisePhysio: boolean("can_supervise_physio").notNull().default(false),
  /** «الإبر الجافة» — لا يطبّقها إلّا حاملُه (ترحيل ١٠٤، §4.cg). */
  canDryNeedle: boolean("can_dry_needle").notNull().default(false),
  /** «تسجيل وتعديل زيارات أقدم من ٣ أيام» (ترحيل ١٨٧، §4.fr) — يشعله المسؤولُ لموظّفٍ بعينه؛ بلاه المسؤولُ العام وحده. */
  canBackdateVisits: boolean("can_backdate_visits").notNull().default(false),
  //  «ملخص مرضى اليوم» (ترحيل ١٩٧، §4.gy) — المالكُ يشعله لموظّفٍ بعينه، لا يمنحه دور.
  canViewTodaySummary: boolean("can_view_today_summary").notNull().default(false),
  /** «الوارد المباشر للعلاج الطبيعي» على لوحة التحكم (ترحيل ٢١٨، §4.hw) — لغير المسؤول، بمال العلاج الطبيعيّ وحده في فروع صاحبه. */
  canViewLivePhysioIncome: boolean("can_view_live_physio_income").notNull().default(false),
  //  «استخدام Bionic AI بلا اعتماد» (ترحيل ٢٠٤، §4.hf) — يشعله المسؤولُ لموظّفٍ بعينه؛ وبلاه يطلب اعتمادَ المسؤول لكلّ معاينة. لا يمنحه دور.
  canUseBionicAi: boolean("can_use_bionic_ai").notNull().default(false),
  /** «طلب سحب من القاصات» (ترحيل ١٨٩، §4.fy) — يطلب السحبَ من قاصة المواد أو قاصة الرواتب والإيجار، ولا يُنفَّذ حتى يعتمده المسؤول. لا يمنحه دور. */
  canRequestReserveWithdrawal: boolean("can_request_reserve_withdrawal").notNull().default(false),
  canRequestRefund: boolean("can_request_refund").notNull().default(false),
  /** «طلب تصحيح المدفوعات (بموافقة المسؤول)» (ترحيل ٢٠٦، §4.hh) — حاملُه يعدّل الدفعةَ أو يحذفها وكلُّ ما يغيّره طلبٌ يعتمده المسؤول. لا يمنحه دور. */
  canRequestPaymentCorrection: boolean("can_request_payment_correction").notNull().default(false),
  // Which specialties this doctor may sign for: a subset of
  // ["prosthetic","medical_support","physiotherapy"]. Empty = may sign nothing,
  // so granting the flag without a specialty is a no-op by design.
  medicalSpecialties: jsonb("medical_specialties").$type<string[]>().default([]),
  language: text("language").default("ar"), // ar = Arabic, en = English
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// System settings for admin credentials and configuration
export const systemSettings = pgTable("system_settings", {
  id: serial("id").primaryKey(),
  settingKey: text("setting_key").notNull().unique(),
  settingValue: text("setting_value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Branch passwords stored in database for easy management
export const branchPasswords = pgTable("branch_passwords", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull().unique(),
  password: text("password").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Branch settings for visibility control of sections
export const branchSettings = pgTable("branch_settings", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull().unique(),
  showDashboard: boolean("show_dashboard").default(true), // لوحة التحكم
  showPatients: boolean("show_patients").default(true), // سجل المرضى + إضافة مريض
  showPayments: boolean("show_payments").default(true), // التقارير المالية
  showAccounting: boolean("show_accounting").default(true), // النظام المحاسبي
  showStatistics: boolean("show_statistics").default(true), // الإحصاءات
  // Legacy columns - kept for backwards compatibility
  showVisits: boolean("show_visits").default(true),
  showDocuments: boolean("show_documents").default(true),
  showExpenses: boolean("show_expenses").default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertSystemSettingSchema = createInsertSchema(systemSettings).omit({ id: true, updatedAt: true });
export const insertBranchPasswordSchema = createInsertSchema(branchPasswords).omit({ id: true, updatedAt: true });
export const insertBranchSettingsSchema = createInsertSchema(branchSettings).omit({ id: true, updatedAt: true });
export const insertSystemUserSchema = createInsertSchema(systemUsers).omit({ id: true, createdAt: true, updatedAt: true });

export type SystemSetting = typeof systemSettings.$inferSelect;
export type InsertSystemSetting = z.infer<typeof insertSystemSettingSchema>;
export type BranchPassword = typeof branchPasswords.$inferSelect;
export type InsertBranchPassword = z.infer<typeof insertBranchPasswordSchema>;
export type BranchSetting = typeof branchSettings.$inferSelect;
export type InsertBranchSetting = z.infer<typeof insertBranchSettingsSchema>;
export type SystemUser = typeof systemUsers.$inferSelect;
export type InsertSystemUser = z.infer<typeof insertSystemUserSchema>;

// ── Doctor medical examinations (migration 028) ─────────────────────────────
// A SIGNED, IMMUTABLE clinical record. Only a user carrying
// `canWriteMedicalExam` may create one, and only for a specialty listed in
// their `medicalSpecialties`. Everyone else reads it. Nothing edits it: a
// Postgres trigger rejects UPDATE outright, and no delete endpoint exists.
//
// Distinct from `treatmentPlans` above, which is a mutable working document
// that non-doctors maintain. This is the doctor's word, fixed in time.
export const medicalExams = pgTable("medical_exams", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  // The case this exam belongs to. Nullable because a case row may not exist
  // yet for a brand-new patient — `caseType` is the authoritative field.
  caseId: integer("case_id").references(() => patientCases.id),
  caseType: text("case_type").notNull(), // prosthetic | medical_support | physiotherapy
  branchId: integer("branch_id").references(() => branches.id),
  // The signature. `doctorName` is a SNAPSHOT, not a join: the record must
  // still read correctly if the account is later renamed or removed.
  doctorId: integer("doctor_id").references(() => systemUsers.id),
  doctorName: text("doctor_name").notNull(),
  chiefComplaint: text("chief_complaint"),     // الشكوى
  clinicalFindings: text("clinical_findings"), // الفحص السريري
  diagnosis: text("diagnosis"),                // التشخيص
  plan: text("plan"),                          // الخطة والتوصيات
  notes: text("notes"),                        // متن حر
  // The structured clinical DECISION (الوصفة), migration 029: which prosthesis,
  // which support, which physiotherapy course. Same field set the patient form
  // already uses, but filed by the doctor and sealed with the exam — the server
  // then copies it onto the patient's case so the rest of the app reads it
  // exactly as before. Shape is per specialty; see shared/case_fields.ts.
  prescription: jsonb("prescription").$type<Record<string, any>>().default({}),
  // **التقييمُ الأوّليّ للعلاج الطبيعي** (ترحيل ١٢١، §4.da) — استمارةُ المالك الورقية كاملةً، مختومةً مع المعاينة.
  // الشكلُ في `shared/physio_initial_assessment.ts` (رموزٌ لا ألفاظ، ومعها رمزُ الاستمارة وإصدارُها). `NULL` لكلّ معاينةٍ قبلها ولغير العلاج الطبيعي.
  assessment: jsonb("assessment").$type<Record<string, any> | null>(),
  // What the device costs (migration 030). أطراف/مساند ONLY — the doctor
  // specifies the device, so the doctor knows its price, and it lands on the
  // case as a MANUAL cost. Physiotherapy is deliberately excluded: its price is
  // derived per session by reception in «الكلفة والجلسات».
  deviceCost: integer("device_cost"),
  // The doctor's SUGGESTED manufacturing expert (migration 035). أطراف/مساند
  // only. A proposal exactly like the price: it pre-fills reception's «تخصيص»
  // dialog, and reception may keep it, change it, or fill it in when the
  // doctor left it blank. Nothing is assigned until reception saves.
  // A SNAPSHOT of the id, with no foreign key (migration 035 explains why:
  // an ON DELETE action is an UPDATE, and the seal-trigger refuses those).
  proposedExpertUserId: integer("proposed_expert_user_id"),
  /**
   * حلقة الجهاز التي تخصّها هذه المعاينة (migration 049).
   *
   * **بلا مفتاح أجنبي عمداً** — الجدول مختوم بترِكر `BEFORE UPDATE` يرفض أي
   * تعديل لم يفتح الباب المراقَب، و`ON DELETE SET NULL` تعديلٌ فكان المفتاح
   * سيجعل حذف حلقةٍ يفشل. نفس درس `proposedExpertUserId` حرفياً.
   */
  deviceEpisodeId: integer("device_episode_id"),
  // Version stamp. The live row is always the current version; every superseded
  // version is kept in `medicalExamRevisions`.
  version: integer("version").notNull().default(1),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  editedBy: integer("edited_by").references(() => systemUsers.id),
  editedByName: text("edited_by_name"),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * **مفتاحُ تطابقِ الإنشاء** (migration 074) — يولّده العميلُ مرّةً واحدة
   * عند فتح نموذج معاينةٍ جديدة، ويرسله مع كلّ محاولة/إعادة لنفس المحاولة
   * المنطقية. القاعدةُ هي الحَكَمُ الأخير عبر الفهرس الجزئيّ أدناه — لا
   * الخادمُ ولا الشاشة.
   *
   * `NULL` على كلّ صفٍّ وُقِّع قبل هذا الترحيل — صدقٌ لا نقص: لم يُرسَل
   * لهذه الصفوف مفتاحٌ يوم وُقِّعت، فلا يُخترَع لها واحد.
   */
  idempotencyKey: text("idempotency_key"),
}, (t) => [
  //  ══ صفٌّ واحد لكلّ مفتاحِ إنشاء — لا صفَّين مهما تسابقا ═════════════════
  //  جزئيٌّ يتجاهل NULL فلا يمسّ الصفوف التاريخية، ويجعل محاولةَ إدراجٍ
  //  ثانية بنفس المفتاح تُردّ بخطأ تفرّدٍ حقيقيّ (23505) — لا مسحاً صامتاً،
  //  ولا صفّاً ثانياً بمحتوًى مطابق.
  uniqueIndex("uq_medical_exams_idempotency_key")
    .on(t.idempotencyKey)
    .where(sql`idempotency_key IS NOT NULL`),
]);

// Every SUPERSEDED version of an exam (migration 030). An edit never destroys:
// the previous text is snapshotted here first, with who replaced it and when,
// so "what did the doctor say, and when" stays answerable across versions.
export const medicalExamRevisions = pgTable("medical_exam_revisions", {
  id: serial("id").primaryKey(),
  examId: integer("exam_id").references(() => medicalExams.id).notNull(),
  version: integer("version").notNull(),
  caseType: text("case_type"),
  doctorId: integer("doctor_id"),
  doctorName: text("doctor_name"),
  chiefComplaint: text("chief_complaint"),
  clinicalFindings: text("clinical_findings"),
  diagnosis: text("diagnosis"),
  plan: text("plan"),
  notes: text("notes"),
  prescription: jsonb("prescription").$type<Record<string, any>>(),
  // والنسخةُ السابقة تحمل تقييمَها (ترحيل ١٢١) — التنقيحُ لا يمحو.
  assessment: jsonb("assessment").$type<Record<string, any> | null>(),
  deviceCost: integer("device_cost"),
  proposedExpertUserId: integer("proposed_expert_user_id"),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  editedBy: integer("edited_by").references(() => systemUsers.id),
  editedByName: text("edited_by_name"),
  editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MedicalExamRevision = typeof medicalExamRevisions.$inferSelect;

/**
 * **اعتمادُ العلامة الحمراء في معاينة العلاج الطبيعي** (ترحيل ١٩٨، §4.gz — قرارُ المالك ٢٠٢٦-١١-٢٧).
 *
 * المعاينةُ مختومة (ترحيل ٠٢٨) فلا تُكتب حالةُ الاعتماد عليها: هنا صفٌّ لكلّ طلب — يطلبه الفاحصُ بملاحظةٍ إلزامية، ويعتمده المسؤولُ أو
 * المشرفُ العام بملاحظةٍ إلزامية (يقرؤها Opus قيداً) أو يرفضه فيتوقّف كلُّ شيء. ومعتمِدٌ يفحص بنفسه يعتمد في الخطوة نفسِها، ومعتمِدٌ على
 * معاينة غيره يقرّر مباشرةً بملاحظة قراره وحدها.
 * و`flags` لقطةُ ما أُجيب «نعم» يومَ الطلب — فاعتمادٌ قديم لا يغطّي علامةً أُضيفت بتنقيحٍ بعده. **طلبٌ مفتوحٌ واحد لكلّ معاينة**.
 */
export const physioExamRedFlagReviews = pgTable("physio_exam_red_flag_reviews", {
  id: serial("id").primaryKey(),
  examId: integer("exam_id").references(() => medicalExams.id).notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  flags: jsonb("flags").$type<{ key: string; questionAr: string; actionAr: string; urgency: string }[]>().notNull(),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  /** ملاحظةُ مَن أرسلها — فارغةٌ (`null`) في قرار معتمِدٍ مباشرٍ على معاينة غيره، ولا يكون المعلَّقُ بلاها (CHECK). */
  examinerNote: text("examiner_note"),
  decisionNote: text("decision_note"),
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  //  ترحيل ١٩٩ (§4.ha) — أجهزةٌ يمنعها المعتمِدُ باعتماده (اختيارية) فتطبّقها بوّابةُ Opus الحتمية.
  forbiddenDevices: jsonb("forbidden_devices").$type<string[]>().notNull().default([]),
}, (t) => [
  uniqueIndex("uq_pefr_one_open").on(t.examId).where(sql`status = 'pending'`),
  index("ix_pefr_status").on(t.status, t.requestedAt),
  index("ix_pefr_patient").on(t.patientId),
  index("ix_pefr_exam").on(t.examId),
]);
export type PhysioExamRedFlagReview = typeof physioExamRedFlagReviews.$inferSelect;

/**
 * **إلغاءُ معاينةٍ موقّعة — شاهدةُ قبرٍ تُضاف، لا سجلٌّ يُمحى** (ترحيل ٠٦١).
 *
 * زرُّ «حذف» في الشاشة يعني **هذا الصفَّ**: المعاينةُ الأصلية ونسخُها
 * وملاحقُها وتوقيعُ الطبيب وأختامُه الزمنية تبقى كما هي بايتاً بايت،
 * ويتوقّف القارئُ التشغيليّ عن اعتبارها سلطةً سريرية.
 *
 * و`examId` فريدٌ: معاينةٌ لا تُلغى مرّتين، والسباقُ يحسمه صفُّ القاعدة.
 * و`ON DELETE CASCADE` هو الوحيدُ المسموح — حذفُ المريض الكامل يحذف
 * `medical_exams`، فلولاه لانكسر الحذفُ على كلّ مَن له معاينةٌ ملغاة.
 */
export const medicalExamCancellations = pgTable("medical_exam_cancellations", {
  id: serial("id").primaryKey(),
  examId: integer("exam_id").notNull().unique()
    .references(() => medicalExams.id, { onDelete: "cascade" }),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  cancelledBy: integer("cancelled_by").references(() => systemUsers.id),
  /** لقطةُ الاسم — حسابٌ يُحذف يترك رقماً لا يُفسَّر. */
  cancelledByName: text("cancelled_by_name"),
  reason: text("reason").notNull(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("medical_exam_cancellations_reason_check", sql`length(btrim(${t.reason})) > 0`),
  index("ix_mec_patient").on(t.patientId),
]);

export type MedicalExamCancellation = typeof medicalExamCancellations.$inferSelect;

/**
 * **التصحيحُ الإداريّ لعمليةِ جهازٍ خاطئة** (ترحيل ٠٦٤).
 *
 * التصحيحُ الواحد يلمس المتابعةَ والحلقةَ والأمرَ والدفترَ والمعاينة. وبلا
 * هويّةٍ جامعة تصير خمسةَ أحداثٍ متفرّقة لا يعرف قارئُها أنها فعلٌ واحد.
 *
 * **ولا يحلّ محلّ تدقيق النطاقات**: كلُّ جدولٍ يستقبل حدثَه كالمعتاد،
 * وهذا يقول «كلُّها تنتمي إلى تصحيحٍ واحد».
 *
 * والمراجعُ إلى المتابعة والحلقة والأمر **بلا مفتاحٍ أجنبيّ عمداً** — درسُ
 * `proposed_expert_user_id` و`payments.visit_id`: صفٌّ يُحذف بالكاسكيد كان
 * سيكسر الترتيب، والرقمُ لقطةٌ للتاريخ لا علاقةٌ حيّة.
 */
export const administrativeOperationReversals = pgTable("administrative_operation_reversals", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  medicalExamId: integer("medical_exam_id"),
  followupId: integer("followup_id"),
  deviceEpisodeId: integer("device_episode_id"),
  workOrderId: integer("work_order_id"),
  /** `purchase_only` | `full_operation` */
  mode: text("mode").notNull(),
  reasonCode: text("reason_code").notNull(),
  reasonNote: text("reason_note").notNull(),
  /** ما قُيِّد فعلاً في الدفتر — سالبٌ حين يُعكَس بيع. */
  financialDelta: integer("financial_delta").notNull().default(0),
  /** دفعةٌ باقيةٌ صارت رصيداً ⟶ تسويةٌ محاسبية صريحة، ولا ردَّ تلقائيّ. */
  requiresFinancialSettlement: boolean("requires_financial_settlement").notNull().default(false),
  preservedPaidAmount: integer("preserved_paid_amount").notNull().default(0),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("administrative_operation_reversals_mode_check",
    sql`${t.mode} IN ('purchase_only', 'full_operation')`),
  index("ix_aor_patient").on(t.patientId),
]);

export type AdministrativeOperationReversal =
  typeof administrativeOperationReversals.$inferSelect;

// Corrections append, never overwrite. The original exam text stays untouched
// forever; an addendum carries its own signature and timestamp.
export const medicalExamAddenda = pgTable("medical_exam_addenda", {
  id: serial("id").primaryKey(),
  examId: integer("exam_id").references(() => medicalExams.id).notNull(),
  doctorId: integer("doctor_id").references(() => systemUsers.id),
  doctorName: text("doctor_name").notNull(),
  body: text("body").notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// `signedAt` is omitted as well: the server stamps the signature, never the client.
export const insertMedicalExamSchema = createInsertSchema(medicalExams).omit({
  id: true,
  createdAt: true,
  signedAt: true,
});
export const insertMedicalExamAddendumSchema = createInsertSchema(medicalExamAddenda).omit({
  id: true,
  createdAt: true,
  signedAt: true,
});
export type MedicalExam = typeof medicalExams.$inferSelect;
export type InsertMedicalExam = z.infer<typeof insertMedicalExamSchema>;
export type MedicalExamAddendum = typeof medicalExamAddenda.$inferSelect;
export type InsertMedicalExamAddendum = z.infer<typeof insertMedicalExamAddendumSchema>;

export const treatmentPlans = pgTable("treatment_plans", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  therapistId: integer("therapist_id").references(() => systemUsers.id),
  therapistName: text("therapist_name"),
  diagnosis: text("diagnosis"),
  injuryType: text("injury_type"),
  injuryLocation: text("injury_location"),
  diseaseHistory: text("disease_history"),
  mmtAssessment: text("mmt_assessment"),
  spasticity: text("spasticity"),
  sensation: text("sensation"),
  painLevel: text("pain_level"),
  adl: text("adl"),
  sessionCount: integer("session_count"),
  sessionFrequency: text("session_frequency"),
  deviceType: text("device_type"),
  goalType: text("goal_type"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTreatmentPlanSchema = createInsertSchema(treatmentPlans).omit({ id: true, createdAt: true, updatedAt: true });
export type TreatmentPlan = typeof treatmentPlans.$inferSelect;
export type InsertTreatmentPlan = z.infer<typeof insertTreatmentPlanSchema>;

export const surveyTemplates = pgTable("survey_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  targetType: text("target_type").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const surveyQuestions = pgTable("survey_questions", {
  id: serial("id").primaryKey(),
  templateId: integer("template_id").references(() => surveyTemplates.id).notNull(),
  questionText: text("question_text").notNull(),
  questionTextEn: text("question_text_en"),
  questionOrder: integer("question_order").notNull(),
  questionType: text("question_type").notNull(),
  category: text("category"),
});

export const surveyResponses = pgTable("survey_responses", {
  id: serial("id").primaryKey(),
  templateId: integer("template_id").references(() => surveyTemplates.id).notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  surveyorId: integer("surveyor_id").references(() => systemUsers.id),
  surveyorName: text("surveyor_name"),
  totalScore: integer("total_score"),
  maxScore: integer("max_score"),
  percentage: integer("percentage"),
  notes: text("notes"),
  completedAt: timestamp("completed_at").defaultNow(),
});

export const surveyAnswers = pgTable("survey_answers", {
  id: serial("id").primaryKey(),
  responseId: integer("response_id").references(() => surveyResponses.id).notNull(),
  questionId: integer("question_id").references(() => surveyQuestions.id).notNull(),
  ratingValue: integer("rating_value"),
  textValue: text("text_value"),
  boolValue: boolean("bool_value"),
});

export const insertSurveyTemplateSchema = createInsertSchema(surveyTemplates).omit({ id: true, createdAt: true });
export const insertSurveyQuestionSchema = createInsertSchema(surveyQuestions).omit({ id: true });
export const insertSurveyResponseSchema = createInsertSchema(surveyResponses).omit({ id: true, completedAt: true });
export const insertSurveyAnswerSchema = createInsertSchema(surveyAnswers).omit({ id: true });

export type SurveyTemplate = typeof surveyTemplates.$inferSelect;
export type InsertSurveyTemplate = z.infer<typeof insertSurveyTemplateSchema>;
export type SurveyQuestion = typeof surveyQuestions.$inferSelect;
export type InsertSurveyQuestion = z.infer<typeof insertSurveyQuestionSchema>;
export type SurveyResponse = typeof surveyResponses.$inferSelect;
export type InsertSurveyResponse = z.infer<typeof insertSurveyResponseSchema>;
export type SurveyAnswer = typeof surveyAnswers.$inferSelect;
export type InsertSurveyAnswer = z.infer<typeof insertSurveyAnswerSchema>;

// ===========================================================================
// Session tracking module (migration 009)
// Per-branch / per-day / per-shift counts for 15 physiotherapy devices,
// plus monthly targets per branch+device.
// ===========================================================================

export const devices = pgTable("devices", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  displayOrder: integer("display_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const dailySessions = pgTable("daily_sessions", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  sessionDate: date("session_date").notNull(),
  shift: text("shift").notNull(), // 'morning' | 'evening'
  createdBy: integer("created_by").references(() => systemUsers.id).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessionCounts = pgTable("session_counts", {
  id: serial("id").primaryKey(),
  dailySessionId: integer("daily_session_id").references(() => dailySessions.id, { onDelete: "cascade" }).notNull(),
  deviceId: integer("device_id").references(() => devices.id).notNull(),
  count: integer("count").notNull().default(0),
});

export const monthlyTargets = pgTable("monthly_targets", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => branches.id).notNull(),
  deviceId: integer("device_id").references(() => devices.id).notNull(),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  targetCount: integer("target_count").notNull().default(0),
  setBy: integer("set_by").references(() => systemUsers.id).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertDeviceSchema = createInsertSchema(devices).omit({ id: true, createdAt: true });
export const insertDailySessionSchema = createInsertSchema(dailySessions).omit({ id: true, createdAt: true, updatedAt: true });
export const insertSessionCountSchema = createInsertSchema(sessionCounts).omit({ id: true });
export const insertMonthlyTargetSchema = createInsertSchema(monthlyTargets).omit({ id: true, updatedAt: true });

export type Device = typeof devices.$inferSelect;
export type InsertDevice = z.infer<typeof insertDeviceSchema>;
export type DailySession = typeof dailySessions.$inferSelect;
export type InsertDailySession = z.infer<typeof insertDailySessionSchema>;
export type SessionCount = typeof sessionCounts.$inferSelect;
export type InsertSessionCount = z.infer<typeof insertSessionCountSchema>;
export type MonthlyTarget = typeof monthlyTargets.$inferSelect;
export type InsertMonthlyTarget = z.infer<typeof insertMonthlyTargetSchema>;

// ── متابعةُ ما بعد المعاينة (migration 053) ─────────────────────────────────
// ══ طلبُ مراجعة الطبيب — أطراف ومساند فقط (migration 055) ═══════════════
// **بابٌ ثانٍ إلى الطبيب، أخفُّ من المعاينة ولا يحلّ محلّها.** قبله كان
// البابُ واحداً — سجلٌّ سريريٌّ مختوم — فكلُّ ما لا يستحقّه مرّ بلا طبيب:
// الصيانة الروتينية، والتعديل الصغير، والمريض القديم العائد الذي كان النظام
// يُخرجه من الطابور صراحةً.
//
// والاستقبال يصنّف (سريع | كامل)، والطبيب يقرّر (موافقة | معاينة كاملة |
// إعادة). والموافقة السريعة **ليست معاينة**: لا تدخل تسلسل المعاينات ولا
// تُطفئ وسمَ الانتظار ولا تُقرأ بعد سنواتٍ كأنّ طبيباً فحص المريض يومها.
//
// والصفُّ يحمل **مرساةَ الحدث** حين توجد — حلقةَ الجهاز أو أمرَ الصيانة أو
// الزيارة — فطلبان لجهازين مختلفين ليسا طلباً واحداً.
export const medicalReviewRequests = pgTable("medical_review_requests", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  /** prosthetic | medical_support — والعلاج الطبيعي مرفوضٌ بقيد CHECK. */
  serviceType: text("service_type").notNull(),
  caseId: integer("case_id").references(() => patientCases.id),
  branchId: integer("branch_id").references(() => branches.id),
  //  المرساة: واحدةٌ منها على الأكثر في العادة، وقد تخلو جميعاً لطلبٍ عن
  //  الملفّ عامّةً — وذلك مشروع لكنّه ليس الحالة الافتراضية.
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  workOrderId: integer("work_order_id").references(() => prostheticWorkOrders.id),
  visitId: integer("visit_id").references(() => visits.id),
  /** تصنيفُ الاستقبال: quick | full. */
  requestedPath: text("requested_path").notNull(),
  /** سببُ الزيارة: new_device | maintenance | adjustment | follow_up | other. */
  reviewKind: text("review_kind").notNull(),
  receptionNote: text("reception_note"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** pending | approved | escalated | returned. */
  status: text("status").notNull().default("pending"),
  /** approve | require_full_exam | return_to_reception. */
  decision: text("decision"),
  decidedBy: integer("decided_by").references(() => systemUsers.id),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  doctorNote: text("doctor_note"),
  /** المعاينة التي أُنجزت بعد الإحالة، إن أُنجزت — لقطةُ ربطٍ للقراءة. */
  examId: integer("exam_id").references(() => medicalExams.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type MedicalReviewRequest = typeof medicalReviewRequests.$inferSelect;

// **الطبقة بين قرار الطبيب وبدء التصنيع.** المريض يوقّع طبيبُه المعاينة ثم
// يذهب ليفكّر: يستشير أهله، ينتظر راتباً، يساوم، يقارن مركزاً بآخر. وهذا
// الفراغ كان لا يُرى في النظام إطلاقاً — فمريضٌ عاين ولم يشترِ يختفي من كل
// شاشة، ولا أحد يعرف أنه ينتظر ولا لماذا.
//
// والطبقة **فوق** الدورة القائمة لا داخلها: لا تلمس المعاينة ولا الحالة ولا
// الحلقة ولا أوامر التصنيع. والبيع حين يُعتمد يمرّ من بابه الوحيد القائم
// («تخصيص») — فلا منطقَ تصنيعٍ مكرّر هنا.
export const postExamFollowups = pgTable("post_exam_followups", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  caseId: integer("case_id").references(() => patientCases.id),
  /** الحلقة إن وُجدت — وأغلب المرضى بلا حلقة (تُنشأ عند «طلب جهاز جديد» فقط). */
  deviceEpisodeId: integer("device_episode_id").references(() => patientDeviceEpisodes.id),
  /**
   * لقطةُ رقم **بلا مفتاح أجنبي عمداً**: `medical_exams` مختوم بترِكر
   * `BEFORE UPDATE`، و`ON DELETE SET NULL` تعديلٌ كان سيجعل حذف معاينةٍ
   * يفشل. نفس درس `proposedExpertUserId` و`patientEvents.caseId` حرفياً.
   */
  medicalExamId: integer("medical_exam_id"),
  branchId: integer("branch_id").references(() => branches.id),
  serviceType: text("service_type").notNull(), // prosthetic | medical_support
  status: text("status").notNull().default("awaiting_patient_decision"),
  /**
   * السعرُ المعتمد تجارياً الآن.
   *
   * يُبذَر من كلفة المعاينة ولا يتغيّر إلا باعتماد طبيب/مسؤول لطلبِ تعديل.
   * والمعاينة تبقى مختومةً بسعرها الأصلي — فالتاريخ محفوظ بالبناء لا بالنيّة.
   * وهذا هو الرقم الذي يحجزه «تخصيص» عند اعتماد الشراء.
   */
  approvedPrice: integer("approved_price").notNull().default(0),
  /**
   * **مَن قال هذا الرقم** (ترحيل ٠٥٧) — ثلاثةٌ لا اثنان.
   *
   * `exam` سعرُ المعاينة · `manager_set` **حدّده مديرُ الفرع مباشرة** ·
   * `approved_change` اعتمادٌ حُسم بالمسار القديم (توافقٌ رجعي، وقد يكون
   * رفعَ سعرٍ اعتمده طبيب). والأخيرة لا تُعاد كتابتُها: تعني ما كانت تعنيه.
   */
  priceSource: text("price_source").notNull().default("exam"),
  /**
   * إشارةُ الطبيب «المريض يرغب بالشراء الآن» (ترحيل ٠٥٧) — **رايةٌ لا حالة**.
   *
   * تُرفع على ملفٍّ يبقى في حالته، فتركُها **لا يعني رفضاً**: الصمتُ صمت.
   * و`purchaseInterestBy` لقطةُ رقمٍ بلا مفتاح أجنبي ومعها الاسم — حسابٌ
   * يُحذف يترك رقماً لا يُفسَّر، والاسمُ يبقى مقروءاً.
   */
  purchaseInterestAt: timestamp("purchase_interest_at", { withTimezone: true }),
  purchaseInterestBy: integer("purchase_interest_by"),
  purchaseInterestByName: text("purchase_interest_by_name"),
  /**
   * الخبير المختار لهذا الجهاز — **يُبذَر من اقتراح الطبيب ويبقى مرناً**.
   *
   * الطبيب يقترحه في معاينته (ترحيل ٠٣٥)، والاستعلامات تُبقيه أو تغيّره قبل
   * بدء العمل. فسؤالُ الطبيبِ عنه مرّةً ثانية لحظة اعتماد الشراء كان يكسر
   * تقسيمَ العمل القائم: الخبيرُ اختيارُ الاستعلامات لا قرارُ الطبيب.
   *
   * لقطةُ رقم بلا مفتاح أجنبي — نفس درس `proposedExpertUserId`.
   */
  selectedExpertUserId: integer("selected_expert_user_id"),
  // ══ التفاصيلُ التجارية ومالكُ كلٍّ منها (ترحيل ٠٦٦) ═══════════════════
  /**
   * السعرُ **قبل** أيّ تعديل تجاريّ. `null` = لم يُسعَّر بعد.
   *
   * و`approvedPrice` أعلاه يبقى **مصدرَ الحقيقة الوحيد للمال** — هو ما
   * يقيّده `assignManufacturing`. وهذا العمودُ يقول **ممّ تكوّن** ذلك الرقم،
   * فلا سعرَ ثانٍ يُخترَع.
   */
  originalPrice: integer("original_price"),
  /**
   * `normal` / `discount` / `free` — و`null` = **لم يُسعَّر بعد**.
   *
   * **وهو الدليلُ لا الرقم**: صفرٌ مع `free` مجّانيٌّ صريحٌ مكتمل، وصفرٌ مع
   * `null` ملفٌّ لم يُسعَّر. وكان الصفرُ يقول الاثنين معاً.
   */
  priceKind: text("price_kind"),
  /**
   * `doctor` = أدخله الطبيبُ في معاينته ⟶ **لا يكتب فوقه استقبالٌ ولا مديرُ
   * فرع**، بل صاحبُه أو المسؤولُ العام · `staff` = أدخله الموظّفون ·
   * `null` = فارغٌ يُكمله مَن حضر.
   *
   * **ومحفوظةٌ صريحةً لا مُستنتَجة**: «القيمةُ غير فارغة» لا تقول مَن كتبها.
   */
  priceOwner: text("price_owner"),
  priceOwnerUserId: integer("price_owner_user_id"),
  priceOwnerName: text("price_owner_name"),
  expertOwner: text("expert_owner"),
  expertOwnerUserId: integer("expert_owner_user_id"),
  expertOwnerName: text("expert_owner_name"),
  /**
   * `bought` / `not_bought` — واقعةٌ مسجَّلة لا حالةٌ في الآلة.
   *
   * **تُحفَظ ولو نقص السعرُ أو الخبير**، فلا يُسأل المريضُ «أشتريتَ؟»
   * مرّتين: يُكمل الموظّفُ ما ينقص، ويُتمّ الخادمُ البيعَ عند آخرِ ناقص.
   * و`status` لا يكتسب حالةً جديدة — العرضُ يُشتقّ من هذين معاً.
   */
  purchaseDecision: text("purchase_decision"),
  purchaseDecisionAt: timestamp("purchase_decision_at", { withTimezone: true }),
  purchaseDecisionOwner: text("purchase_decision_owner"),
  purchaseDecisionUserId: integer("purchase_decision_user_id"),
  purchaseDecisionName: text("purchase_decision_name"),
  /** السببُ الحرُّ الإلزاميّ عند «لم يشترِ» — والرمزُ الموروث في `closedReason`. */
  notBoughtReasonText: text("not_bought_reason_text"),
  nextFollowUpAt: timestamp("next_follow_up_at", { withTimezone: true }),
  /** استثناءٌ صريح: «لا موعد متابعة» قرارٌ مُتَّخذ لا حقلٌ مُهمَل. */
  noScheduledFollowUp: boolean("no_scheduled_follow_up").notNull().default(false),
  lastReason: text("last_reason"),
  lastNote: text("last_note"),
  lastContactAt: timestamp("last_contact_at", { withTimezone: true }),
  closedReason: text("closed_reason"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  convertedAt: timestamp("converted_at", { withTimezone: true }),
  /** أمرُ التصنيع الذي وُلد عن اعتماد الشراء — إثباتُ أن التحويل تمّ فعلاً. */
  convertedWorkOrderId: integer("converted_work_order_id"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  //  **الطرفيّاتُ الخمس كاملة** — كانت تقف عند `converted` فتتخلّف عن
  //  ترحيلات ٠٦١ و٠٦٤ و٠٧٩ ثلاثَ قيم. وبيئةٌ تُبنى بـ`db:push` قبل تشغيل
  //  الترحيلات كانت تأخذ قيداً وفهرسين خاطئين.
  check("post_exam_followups_status_check", sql`${t.status} IN (
    'awaiting_patient_decision', 'follow_up', 'price_approval_pending',
    'price_approved_waiting_patient', 'purchase_approval_pending',
    'closed_without_purchase', 'converted', 'closed_exam_cancelled',
    'closed_admin_void', 'closed_request_cancelled',
    'closed_decision_cancelled')`),
  check("post_exam_followups_service_check",
    sql`${t.serviceType} IN ('prosthetic', 'medical_support')`),
  //  `reception_set` (ترحيل ٠٥٩): أولُ سعرٍ حين سكتت المعاينة — يُدخله
  //  الاستعلامات وليس خصماً ولا قرارَ مدير، فله اسمُه هو في السجلّ.
  check("post_exam_followups_price_source_check",
    sql`${t.priceSource} IN ('exam', 'manager_set', 'approved_change', 'reception_set')`),
  // **والرايةُ لا تُرفع بلا صاحب**: الزمنُ والفاعل يمتلئان معاً أو يبقيان
  // فارغين معاً. رايةٌ بلا مَن رفعها سطرٌ لا يُسأل عنه أحد.
  check("post_exam_followups_purchase_interest_check", sql`
    (${t.purchaseInterestAt} IS NULL AND ${t.purchaseInterestBy} IS NULL)
    OR (${t.purchaseInterestAt} IS NOT NULL AND ${t.purchaseInterestBy} IS NOT NULL)`),
  // «مؤجَّل» بلا موعدٍ ولا استثناءٍ صريح حالةٌ ميتة: لا تُقال للموظّف ولا
  // تظهر في طابور. فالقاعدة ترفضها بدل أن تُخزَّن ثم تُنسى.
  check("post_exam_followups_followup_date_check", sql`
    ${t.status} <> 'follow_up'
    OR ${t.nextFollowUpAt} IS NOT NULL
    OR ${t.noScheduledFollowUp} = TRUE`),
  //  ══ التفاصيلُ التجارية (ترحيل ٠٦٦) — القيمُ محروسةٌ في القاعدة ═══════
  check("pef_price_kind_check",
    sql`${t.priceKind} IS NULL OR ${t.priceKind} IN ('normal', 'discount', 'free')`),
  check("pef_price_owner_check",
    sql`${t.priceOwner} IS NULL OR ${t.priceOwner} IN ('doctor', 'staff')`),
  check("pef_expert_owner_check",
    sql`${t.expertOwner} IS NULL OR ${t.expertOwner} IN ('doctor', 'staff')`),
  check("pef_decision_owner_check",
    sql`${t.purchaseDecisionOwner} IS NULL OR ${t.purchaseDecisionOwner} IN ('doctor', 'staff')`),
  check("pef_purchase_decision_check",
    sql`${t.purchaseDecision} IS NULL OR ${t.purchaseDecision} IN ('bought', 'not_bought')`),
  //  **مالكٌ بلا صاحبٍ سطرٌ لا يُسأل عنه أحد** — نفسُ قاعدة `purchaseInterest`.
  check("pef_owner_pairs_check", sql`
    (${t.priceOwner} IS NULL) = (${t.priceOwnerUserId} IS NULL)
    AND (${t.expertOwner} IS NULL) = (${t.expertOwnerUserId} IS NULL)
    AND (${t.purchaseDecisionOwner} IS NULL) = (${t.purchaseDecisionUserId} IS NULL)`),
  //  خصمٌ أو تبرّعٌ بلا أصلٍ موجبٍ معلوم رقمٌ لا يفسّره أحد بعد سنة.
  check("pef_price_kind_needs_original_check", sql`
    ${t.priceKind} IS NULL
    OR (${t.originalPrice} IS NOT NULL AND ${t.originalPrice} > 0)`),
  //  والقرارُ لا يُسجَّل بلا ختمِ وقتٍ ولا مالك، و«لم يشترِ» بلا سببٍ مكتوب.
  check("pef_decision_shape_check", sql`
    ${t.purchaseDecision} IS NULL
    OR (${t.purchaseDecisionAt} IS NOT NULL
        AND ${t.purchaseDecisionOwner} IS NOT NULL
        AND (${t.purchaseDecision} <> 'not_bought'
             OR COALESCE(BTRIM(${t.notBoughtReasonText}), '') <> ''))`),
  index("ix_pef_purchase_decision").on(t.purchaseDecision, t.branchId)
    .where(sql`purchase_decision IS NOT NULL`),
  // ══ متابعةٌ حيّةٌ واحدة لكل جهاز — حقيقةٌ في القاعدة لا قاعدةٌ في الشيفرة ══
  // نفس نمط `uq_pde_case_open`، وهو ما يجعل الإنشاء idempotent بنيوياً:
  // ضغطتان متزامنتان تُنتجان صفّاً واحداً لأن الثانية تصطدم بالفهرس.
  uniqueIndex("uq_pef_active_episode").on(t.deviceEpisodeId).where(sql`
    device_episode_id IS NOT NULL
    AND status NOT IN ('closed_without_purchase', 'converted',
                       'closed_exam_cancelled', 'closed_admin_void',
                       'closed_request_cancelled', 'closed_decision_cancelled')`),
  uniqueIndex("uq_pef_active_legacy").on(t.patientId, t.serviceType).where(sql`
    device_episode_id IS NULL
    AND status NOT IN ('closed_without_purchase', 'converted',
                       'closed_exam_cancelled', 'closed_admin_void',
                       'closed_request_cancelled', 'closed_decision_cancelled')`),
  index("ix_pef_patient").on(t.patientId),
  //  طابورُ الاستعلامات يُرتَّب بالرايات أوّلاً — جزئيٌّ على المرفوعة وحدها.
  index("ix_pef_purchase_interest").on(t.purchaseInterestAt)
    .where(sql`purchase_interest_at IS NOT NULL`),
  index("ix_pef_branch_status").on(t.branchId, t.status),
  index("ix_pef_due").on(t.nextFollowUpAt).where(sql`next_follow_up_at IS NOT NULL`),
]);

/**
 * **المبلغُ المعلَّق لعمليةِ «بلا معاينة»** (ترحيل ٠٦٧).
 *
 * **العمليةُ تمضي. والمالُ لا يدخل المحاسبة حتى يعتمده طبيبٌ مخوَّل.**
 *
 * يعيش هذا الصفُّ **خارج المحاسبة تماماً**: لا `costEntries` ولا
 * `patients.totalCost` ولا `patientCases.cost` ولا دفعةَ ولا قيدَ يومية —
 * فكلُّ حاسبٍ يقرأ الدفاترَ القانونية يرى صفراً منه حتى لحظة الاعتماد.
 *
 * **ولا يُحمَّل على جدولٍ قائم**: `medicalReviewRequests` طلبُ مراجعةٍ
 * سريرية، و`serviceDiscountRequests` اعتمادُ استثناءٍ على سعر. وهذه
 * مراجعةُ **المبلغ نفسِه** مهما كان — معنىً ثالثٌ له صفُّه.
 */
export const pendingServiceCharges = pgTable("pending_service_charges", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id").references(() => branches.id),
  caseId: integer("case_id").references(() => patientCases.id),
  /**
   * لقطتا هويّةٍ **بلا مفتاحٍ أجنبيّ عمداً** — نفسُ درس
   * `proposedExpertUserId` (٠٣٥) و`payments.visitId` (٠٣٨): كاسكيدُ حذف
   * المريض يمرّ بترتيبٍ لا يحتمل مفتاحاً هنا، و`SET NULL` على صفٍّ مُدقَّق
   * يمحو الهويّةَ التي وُضعت ليُقرأ بها.
   */
  deviceEpisodeId: integer("device_episode_id"),
  workOrderId: integer("work_order_id"),
  serviceType: text("service_type").notNull(),
  /** `device_sale` بيعُ جزءٍ أو مسند · `maintenance` صيانةٌ أو إصلاح. */
  operationKind: text("operation_kind").notNull(),
  requestedItem: text("requested_item"),
  maintenanceComponent: text("maintenance_component"),
  /**
   * **لقطةُ منشأ الجهاز** — للعرض في طابور المراجعة.
   *
   * ومصدرُ الحقيقة `prostheticWorkOrders.deviceOrigin`: الصيانةُ بلا أجرٍ
   * لا تُنشئ صفّاً هنا أصلاً، فلا يجوز أن تعيش الواقعةُ هنا وحدها.
   */
  deviceOrigin: text("device_origin"),
  /**
   * **خبيرُ البيع** — يختاره الاستقبالُ لحظةَ العمل لا الطبيبُ لحظةَ
   * المراجعة: الطبيبُ يراجع **المبلغ** لا مَن ينفّذ. لقطةُ رقمٍ بلا مفتاح.
   */
  saleExpertUserId: integer("sale_expert_user_id"),
  /** **موجبٌ دائماً**: العمليةُ بلا أجر لا تُنشئ صفّاً أصلاً. */
  amount: integer("amount").notNull(),
  note: text("note"),
  status: text("status").notNull().default("pending_review"),
  createdBy: integer("created_by"),
  createdByName: text("created_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  returnReason: text("return_reason"),
  returnedAt: timestamp("returned_at", { withTimezone: true }),
  returnedBy: integer("returned_by"),
  returnedByName: text("returned_by_name"),
  reviewedBy: integer("reviewed_by"),
  reviewedByName: text("reviewed_by_name"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  /** **حارسُ التطبيق مرّةً واحدة بالضبط.** */
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  appliedWorkOrderId: integer("applied_work_order_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("psc_status_check",
    sql`${t.status} IN ('pending_review', 'returned', 'approved')`),
  check("psc_kind_check", sql`${t.operationKind} IN ('device_sale', 'maintenance')`),
  check("psc_service_check", sql`${t.serviceType} IN ('prosthetic', 'medical_support')`),
  check("psc_amount_check", sql`${t.amount} > 0`),
  check("psc_returned_shape_check", sql`
    ${t.status} <> 'returned'
    OR (COALESCE(BTRIM(${t.returnReason}), '') <> '' AND ${t.returnedAt} IS NOT NULL)`),
  check("psc_approved_shape_check", sql`
    ${t.status} <> 'approved'
    OR (${t.appliedAt} IS NOT NULL AND ${t.reviewedBy} IS NOT NULL
        AND ${t.reviewedAt} IS NOT NULL)`),
  //  **ومنشأُ الجهاز ثلاثةٌ لا اثنان.**
  check("psc_origin_check", sql`
    ${t.deviceOrigin} IS NULL
    OR ${t.deviceOrigin} IN ('registered', 'center_unrecorded', 'external')`),
  //  **وبيعٌ يسمّي خبيرَه دائماً** — والاعتمادُ لا يُسنِد إلى مجهول.
  check("psc_sale_expert_check",
    sql`${t.operationKind} <> 'device_sale' OR ${t.saleExpertUserId} IS NOT NULL`),
  check("psc_applied_only_approved_check",
    sql`${t.appliedAt} IS NULL OR ${t.status} = 'approved'`),
  //  **صفٌّ معلَّقٌ واحد لكلّ عملية** — فضغطتان تُنتجان واحداً.
  uniqueIndex("uq_psc_open_work_order").on(t.workOrderId)
    .where(sql`work_order_id IS NOT NULL AND status <> 'approved'`),
  uniqueIndex("uq_psc_open_episode_sale").on(t.deviceEpisodeId)
    .where(sql`device_episode_id IS NOT NULL AND operation_kind = 'device_sale' AND status <> 'approved'`),
  index("ix_psc_branch_status").on(t.branchId, t.status, t.id.desc()),
  index("ix_psc_patient").on(t.patientId),
]);

/** الرحلةُ كاملةً — فلا يمحو سببُ إعادةٍ سبباً قبله. */
export const pendingServiceChargeEvents = pgTable("pending_service_charge_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  chargeId: integer("charge_id").references(() => pendingServiceCharges.id).notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  eventType: text("event_type").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  reason: text("reason"),
  note: text("note"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  actorUserId: integer("actor_user_id"),
  actorName: text("actor_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ix_psce_charge").on(t.chargeId, t.id.desc()),
  index("ix_psce_patient").on(t.patientId, t.id.desc()),
]);

export const POST_EXAM_FOLLOWUP_STATUSES = [
  "awaiting_patient_decision", "follow_up", "price_approval_pending",
  "price_approved_waiting_patient", "purchase_approval_pending",
  "closed_without_purchase", "converted", "closed_exam_cancelled",
  "closed_admin_void", "closed_request_cancelled", "closed_decision_cancelled",
] as const;
export type PostExamFollowupStatus = (typeof POST_EXAM_FOLLOWUP_STATUSES)[number];

/** التاريخ — يُلحَق به ولا يُعاد كتابته. إعادةُ الفتح حدثٌ جديد لا تصحيحُ قديم. */
export const postExamFollowupEvents = pgTable("post_exam_followup_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  followupId: integer("followup_id").references(() => postExamFollowups.id).notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  eventType: text("event_type").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  reason: text("reason"),
  note: text("note"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  actorUserId: integer("actor_user_id"),
  /** لقطة الاسم — يبقى السطر مقروءاً بعد حذف الحساب. */
  actorName: text("actor_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ix_pefe_followup").on(t.followupId, t.createdAt.desc()),
  index("ix_pefe_patient").on(t.patientId, t.createdAt.desc()),
]);

/**
 * طلبُ تعديل السعر — يقترحه المتابِع، ويعتمده طبيبٌ أو مسؤول.
 *
 * مديرُ الفرع **ليس منهما** عمداً: السعر قرارٌ طبّي-تجاري وقّعه الطبيب،
 * فمن يعتمد تعديله طبيبٌ أو المسؤول العام لا مديرُ الفرع.
 */
export const priceChangeRequests = pgTable("price_change_requests", {
  id: serial("id").primaryKey(),
  followupId: integer("followup_id").references(() => postExamFollowups.id).notNull(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  branchId: integer("branch_id"),
  /** لقطةُ السعر المعتمد لحظةَ الطلب — فلا يُقرأ التاريخ من حاضرٍ تغيّر. */
  currentPrice: integer("current_price").notNull(),
  proposedPrice: integer("proposed_price").notNull(),
  reason: text("reason").notNull(),
  note: text("note"),
  /**
   * `approved`/`rejected` **قرارُ طبيبٍ أو مسؤول حصراً**، و`cancelled` أثرُ
   * إغلاق ملفّ المتابعة. والفصل مقصود: «مرفوض» حكمٌ على السعر لا يملكه من
   * لا يعتمده، فلو وُسم به إغلاقُ الاستعلامات لظهر موظّفٌ رافضاً سعراً
   * ليست له صلاحية ردّه.
   */
  status: text("status").notNull().default("pending"), // pending | approved | rejected | cancelled
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
}, (t) => [
  check("price_change_requests_status_check",
    sql`${t.status} IN ('pending', 'approved', 'rejected', 'cancelled')`),
  check("price_change_requests_price_check",
    sql`${t.proposedPrice} >= 0 AND ${t.currentPrice} >= 0`),
  // **طلبٌ معلَّقٌ واحد لكل متابعة** — فلا يعتمد طبيبان طلبين متناقضين معاً.
  // الحارس البنيوي الذي يسند القفل التصريحي في طبقة التطبيق.
  uniqueIndex("uq_pcr_one_pending").on(t.followupId).where(sql`status = 'pending'`),
  index("ix_pcr_branch_status").on(t.branchId, t.status),
  index("ix_pcr_patient").on(t.patientId),
]);

export type PostExamFollowup = typeof postExamFollowups.$inferSelect;
export type PostExamFollowupEvent = typeof postExamFollowupEvents.$inferSelect;
export type PriceChangeRequest = typeof priceChangeRequests.$inferSelect;

// ══ طلباتُ الخصم والتبرّع — **جدولٌ واحد للأقسام الثلاثة** (ترحيل ٠٥٨) ══
//
// **جدولُ إذنٍ وتدقيق لا جدولُ مال.** لا يحمل رصيداً ولا يُجمَع منه إيراد؛
// وحين يُعتمد الطلب يُنادى المسارُ القائم نفسه (`confirmPurchase` للأجهزة
// و`pricePhysiotherapy` للعلاج الطبيعي) فيكتب المالَ حيث كان يكتبه دائماً.
// والسعرُ المعتمد هنا هو الرقمُ الذي يُمرَّر إلى ذلك المسار، لا أكثر.
export const serviceDiscountRequests = pgTable("service_discount_requests", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").references(() => patients.id).notNull(),
  /** لقطةُ رقمٍ بلا مفتاح أجنبي — الحالة قد تُسحَب أو تُدمَج والطلبُ يبقى. */
  caseId: integer("case_id"),
  branchId: integer("branch_id"),
  department: text("department").notNull(),
  /** مرجعُ السياق — متابعةٌ بعينها أو تسعيرُ علاجٍ طبيعي. يُقرأ عند الاستئناف. */
  contextRef: text("context_ref"),
  originalPrice: integer("original_price").notNull(),
  proposedFinalPrice: integer("proposed_final_price").notNull(),
  discountAmount: integer("discount_amount").notNull(),
  discountPercentage: numeric("discount_percentage", { precision: 5, scale: 2 }).notNull(),
  /** **المجّانيُّ صريحٌ لا مستنتَج** — والقيدُ أدناه يجعله مكافئاً للصفر. */
  isFree: boolean("is_free").notNull().default(false),
  reason: text("reason").notNull(),
  note: text("note"),
  status: text("status").notNull().default("pending"),
  /** أقلُّ ما يلزم لاستئناف العملية القائمة — خبيرٌ وجلساتٌ ونوعُ علاج. */
  payload: jsonb("payload").$type<Record<string, any>>().notNull().default({}),
  requestedBy: integer("requested_by"),
  requestedByName: text("requested_by_name"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  /** ما اعتُمد فعلاً — قد يخالف المقترح في «تعديل واعتماد». */
  approvedFinalPrice: integer("approved_final_price"),
  /** **حارسُ الاعتماد المزدوج**: صفٌّ نُفِّذ لا يُنفَّذ ثانية. */
  appliedAt: timestamp("applied_at", { withTimezone: true }),
}, (t) => [
  check("service_discount_requests_department_check",
    sql`${t.department} IN ('prosthetic', 'medical_support', 'physiotherapy')`),
  check("service_discount_requests_status_check",
    sql`${t.status} IN ('pending', 'approved', 'rejected', 'cancelled')`),
  // **صفٌّ لا يستطيع أن يكذب**: الأصليُّ موجب · والنهائيُّ بينه وبين الصفر ·
  // والخصمُ مطابقٌ للفرق · **والمجّانيُّ صفرٌ والصفرُ مجّانيّ** تكافؤاً تامّاً،
  // فلا صفرٌ يتسلّل بلا علمِ تبرّعٍ صريح ولا مجّانيٌّ بسعرٍ موجب.
  check("service_discount_requests_shape_check", sql`
    ${t.originalPrice} > 0
    AND ${t.proposedFinalPrice} >= 0
    AND ${t.proposedFinalPrice} <= ${t.originalPrice}
    AND ${t.discountAmount} > 0
    AND ${t.discountAmount} = ${t.originalPrice} - ${t.proposedFinalPrice}
    AND (${t.isFree} = (${t.proposedFinalPrice} = 0))`),
  check("service_discount_requests_approved_check", sql`
    ${t.approvedFinalPrice} IS NULL
    OR (${t.approvedFinalPrice} >= 0 AND ${t.approvedFinalPrice} <= ${t.originalPrice})`),
  //  **و«معتمَد» يعني «نُفِّذ»**: الحسمُ والتنفيذُ والختم معاملةٌ واحدة،
  //  فصفٌّ معتمَدٌ بلا لحظةِ تنفيذ حالةٌ مشلولة **لا يمكن أن توجد**.
  check("service_discount_requests_decision_check", sql`
    ${t.status} <> 'approved'
    OR (${t.approvedFinalPrice} IS NOT NULL AND ${t.decidedAt} IS NOT NULL
        AND ${t.appliedAt} IS NOT NULL)`),
  // **طلبٌ معلَّقٌ واحدٌ لكل خدمة** — حارسٌ بنيويّ لا قاعدةٌ في الشيفرة.
  uniqueIndex("uq_sdr_one_pending")
    .on(t.patientId, t.department, sql`COALESCE(context_ref, '')`)
    .where(sql`status = 'pending'`),
  index("ix_sdr_branch_status").on(t.branchId, t.status, sql`requested_at DESC`),
  index("ix_sdr_patient").on(t.patientId),
]);

// ══ تنبيهاتُ الموظّفين عبر بوت تلغرام (ترحيل ٠٩٥، §4.by) — مطابقةٌ للترحيل حرفاً ══════════════════════
export const staffTelegramLinks = pgTable("staff_telegram_links", {
  userId: integer("user_id").primaryKey().references(() => systemUsers.id, { onDelete: "cascade" }),
  chatId: text("chat_id").notNull(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
});

export const staffLinkTokens = pgTable("staff_link_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").notNull().references(() => systemUsers.id, { onDelete: "cascade" }),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [index("idx_staff_link_tokens_user").on(t.userId)]);

export const staffNotificationPrefs = pgTable("staff_notification_prefs", {
  userId: integer("user_id").notNull().references(() => systemUsers.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.eventType] })]);

export const staffNotificationOutbox = pgTable("staff_notification_outbox", {
  id: serial("id").primaryKey(),
  eventType: text("event_type").notNull(),
  branchId: integer("branch_id"),
  targetUserIds: integer("target_user_ids").array(),
  excludeUserId: integer("exclude_user_id"),
  specialty: text("specialty"),
  text: text("text").notNull(),
  linkPath: text("link_path"),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  //  ترحيل ٢١١ — متى سُلِّم للصناديق داخل التطبيق (مستقلٌّ عن تلغرام).
  inboxAt: timestamp("inbox_at", { withTimezone: true }),
}, (t) => [index("idx_staff_outbox_pending").on(t.id).where(sql`status = 'pending'`),
  index("idx_staff_outbox_inbox_pending").on(t.id).where(sql`inbox_at IS NULL`)]);

// **إشعاراتُ الهاتف والتطبيق مغلق** (ترحيل ٢١٢ — Web Push) — جهازٌ لكلّ صفّ.
export const staffPushSubscriptions = pgTable("staff_push_subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => systemUsers.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
}, (t) => [uniqueIndex("uq_staff_push_endpoint").on(t.endpoint), index("idx_staff_push_user").on(t.userId)]);

// **الإشعاراتُ داخل التطبيق** (ترحيل ٢١١) — صفٌّ لكلّ (تنبيه، موظّف)، والمحوُ بعد تسعين يوماً.
export const staffInbox = pgTable("staff_inbox", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => systemUsers.id, { onDelete: "cascade" }),
  outboxId: integer("outbox_id").references(() => staffNotificationOutbox.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  text: text("text").notNull(),
  linkPath: text("link_path"),
  // ترحيل ٢١٥ — اسمُ الفرع يوم التسليم (`''` بلا فرع، و`NULL` لم يُحسم فيُشتقّ).
  branchName: text("branch_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp("read_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("uq_staff_inbox_outbox_user").on(t.outboxId, t.userId).where(sql`outbox_id IS NOT NULL`),
  index("idx_staff_inbox_user").on(t.userId, t.id),
  index("idx_staff_inbox_unread").on(t.userId).where(sql`read_at IS NULL`),
  index("idx_staff_inbox_created").on(t.createdAt),
]);


// ════════════════════════════════════════════════════════════════════════════
// **مكتبةُ بروتوكولات العلاج الطبيعي** (ترحيل ١٠٦، §4.cj) — القواعدُ في `shared/physio_protocols.ts`.
// ════════════════════════════════════════════════════════════════════════════
export const physioProtocols = pgTable("physio_protocols", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  titleAr: text("title_ar").notNull(),
  titleEn: text("title_en").notNull(),
  category: text("category").notNull(),
  ageGroup: text("age_group").notNull(),
  summary: text("summary"),
  goals: text("goals"),
  assessment: text("assessment"),
  exercises: text("exercises"),
  contraindications: text("contraindications"),
  precautions: text("precautions"),
  //  النسخةُ الإنكليزية (ترحيل ١٠٨) — تُعرض حين يختار القارئُ English، والفارغُ يقع على العربية.
  summaryEn: text("summary_en"),
  goalsEn: text("goals_en"),
  assessmentEn: text("assessment_en"),
  exercisesEn: text("exercises_en"),
  contraindicationsEn: text("contraindications_en"),
  precautionsEn: text("precautions_en"),
  sessionsPerWeek: integer("sessions_per_week"),
  durationWeeks: integer("duration_weeks"),
  sessionMinutes: integer("session_minutes"),
  //  ترحيل ١٢٣ (§4.dd) — عددُ الجلسات أساسُ الجرعة، والأسابيعُ تُشتقّ منه (`normalizeDose`).
  totalSessions: integer("total_sessions"),
  references: jsonb("references").$type<{ title: string; org?: string | null; year?: number | null; url?: string | null }[]>().notNull().default([]),
  status: text("status").notNull().default("draft"),
  approvedBy: integer("approved_by").references(() => systemUsers.id),
  approvedByName: text("approved_by_name"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  isArchived: boolean("is_archived").notNull().default(false),
  //  §4.cp — **اعتمادُ المقاييس مستقلٌّ عن اعتماد البروتوكول** (ترحيل ١١٣).
  measuresStatus: text("measures_status").notNull().default("draft"),
  measuresApprovedBy: integer("measures_approved_by").references(() => systemUsers.id),
  measuresApprovedByName: text("measures_approved_by_name"),
  measuresApprovedAt: timestamp("measures_approved_at", { withTimezone: true }),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  updatedBy: integer("updated_by").references(() => systemUsers.id),
  updatedByName: text("updated_by_name"),
  //  ترحيل ١٩٩ (§4.ha) — سقفُ الجلسات مع التمديد المكتوب، ومسوّدةٌ وُلدت من خطّة Opus «خارج المكتبة».
  maxTotalSessions: integer("max_total_sessions"),
  sourcePlanId: integer("source_plan_id").references((): AnyPgColumn => physioPlans.id, { onDelete: "set null" }),
  origin: text("origin").notNull().default("library"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type PhysioProtocol = typeof physioProtocols.$inferSelect;

/** **مقاييسُ البروتوكول الرقمية** (ترحيل ١١٣، §4.cp) — ما يُقاس في كلّ تقييمٍ لخطّةٍ مبنيّةٍ عليه. */
export const physioProtocolMeasures = pgTable("physio_protocol_measures", {
  id: serial("id").primaryKey(),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  unitAr: text("unit_ar"),
  unitEn: text("unit_en"),
  minValue: numeric("min_value").notNull(),
  maxValue: numeric("max_value").notNull(),
  higherIsBetter: boolean("higher_is_better").notNull(),
  displayOrder: integer("display_order").notNull().default(0),
}, (t) => ({ uqProtocolMeasure: unique("physio_protocol_measures_protocol_id_code_key").on(t.protocolId, t.code) }));

//  ترحيل ١٣٩ (§4.dy) — «اضغطه يا سليم»: ما ينتظر قرارَ المشرف العام في البروتوكول، بندٌ بندٌ، ويعلّمه «تمّ» بقراره.
export const physioProtocolChecklist = pgTable("physio_protocol_checklist", {
  id: serial("id").primaryKey(),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id, { onDelete: "cascade" }),
  itemKey: text("item_key").notNull(),
  topic: text("topic").notNull(),
  textAr: text("text_ar").notNull(),
  textEn: text("text_en").notNull(),
  position: integer("position").notNull().default(0),
  doneAt: timestamp("done_at"),
  doneBy: integer("done_by"),
  doneByName: text("done_by_name"),
  note: text("note"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  uqProtocolItem: unique("physio_protocol_checklist_protocol_id_item_key_key").on(t.protocolId, t.itemKey),
  byProtocol: index("idx_physio_protocol_checklist_protocol").on(t.protocolId),
}));

export const physioProtocolDevices = pgTable("physio_protocol_devices", {
  id: serial("id").primaryKey(),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id, { onDelete: "cascade" }),
  deviceId: integer("device_id").notNull().references(() => devices.id),
  evidence: text("evidence").notNull(),
  parameters: text("parameters"),
  minutes: integer("minutes"),
  note: text("note"),
  parametersEn: text("parameters_en"),
  noteEn: text("note_en"),
  //  §4.cx — خاناتُ الجهاز (`DEVICE_PARAM_FIELDS`): قيمٌ بلا لغة، والوصفُ يبقى في `parameters`/`parametersEn`.
  params: jsonb("params").$type<Record<string, string>>().notNull().default({}),
  //  §4.cx (ترحيل ١٢٢) — «استعمالُ المركز»: core · adjunct · not_used؛ و`NULL` يُشتقّ من درجة الدليل (`centreUseOf`).
  centreUse: text("centre_use"),
  //  §4.dn (ترحيل ١٣١) — «الموعدُ الدوريّ»: كلّ كم يوماً وكم مرّة (الموجاتُ الصادمة أسبوعياً) — يُخرج الجهازَ من «كلّ جلسة» ومن التناوب.
  everyDays: integer("every_days"),
  times: integer("times"),
  displayOrder: integer("display_order").notNull().default(0),
  //  ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز: سطرٌ لكلّ استعمال (`''` = السطرُ الوحيد، كلُّ ما قبله)، ووصفُه الظاهر.
  variantKey: text("variant_key").notNull().default(""),
  variantAr: text("variant_ar"),
  variantEn: text("variant_en"),
}, (t) => ({ uqProtocolDevice: unique("physio_protocol_devices_protocol_id_device_id_variant_key_key").on(t.protocolId, t.deviceId, t.variantKey) }));

export const physioProtocolImages = pgTable("physio_protocol_images", {
  id: serial("id").primaryKey(),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id, { onDelete: "cascade" }),
  content: bytea("content").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  caption: text("caption"),
  sourceUrl: text("source_url"),
  credit: text("credit"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byProtocol: index("idx_physio_protocol_images_protocol").on(t.protocolId) }));

export const physioDeviceBranches = pgTable("physio_device_branches", {
  deviceId: integer("device_id").notNull().references(() => devices.id),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  available: boolean("available").notNull().default(true),
  updatedBy: integer("updated_by").references(() => systemUsers.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ pk: primaryKey({ columns: [t.deviceId, t.branchId] }) }));

// ══ مكتبةُ التمارين ومراحلُ البروتوكول (ترحيل ١١٨، §4.cx) — القواعدُ في `shared/physio_exercises.ts` ══════════
export const physioExercises = pgTable("physio_exercises", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  kind: text("kind").notNull(),
  region: text("region").notNull(),
  purpose: text("purpose"), purposeEn: text("purpose_en"),
  startPosition: text("start_position"), startPositionEn: text("start_position_en"),
  steps: text("steps"), stepsEn: text("steps_en"),
  cues: text("cues"), cuesEn: text("cues_en"),
  easier: text("easier"), easierEn: text("easier_en"),
  harder: text("harder"), harderEn: text("harder_en"),
  stopIf: text("stop_if"), stopIfEn: text("stop_if_en"),
  equipment: text("equipment"), equipmentEn: text("equipment_en"),
  doseNote: text("dose_note"), doseNoteEn: text("dose_note_en"),
  sets: integer("sets"),
  reps: integer("reps"),
  holdSeconds: integer("hold_seconds"),
  restSeconds: integer("rest_seconds"),
  perSide: boolean("per_side").notNull().default(false),
  homeSuitable: boolean("home_suitable").notNull().default(true),
  images: jsonb("images").$type<{ key: string; captionAr: string; captionEn: string; search: string }[]>().notNull().default([]),
  //  وسومُ الحركة المنظّمة (ترحيل ٢٣٤ — §4.iq): ما تتطلّبه البطاقةُ بنفسها (الركوعُ والقرفصاءُ والصلاةُ على الأرض وثنيٌ فوق 90°).
  movementTags: text("movement_tags").array().notNull().default(sql`'{}'::text[]`),
  status: text("status").notNull().default("draft"),
  approvedBy: integer("approved_by").references(() => systemUsers.id),
  approvedByName: text("approved_by_name"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  isArchived: boolean("is_archived").notNull().default(false),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  updatedBy: integer("updated_by").references(() => systemUsers.id),
  updatedByName: text("updated_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type PhysioExercise = typeof physioExercises.$inferSelect;

export const physioProtocolPhases = pgTable("physio_protocol_phases", {
  id: serial("id").primaryKey(),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  //  ترحيل ١٢٣ (§4.dd) — نطاقُ جلسات المرحلة (١–٦ …)؛ والانتقالُ بمعياره لا بالعدد وحده.
  sessionFrom: integer("session_from"),
  sessionTo: integer("session_to"),
  timeframe: text("timeframe"), timeframeEn: text("timeframe_en"),
  goals: text("goals"), goalsEn: text("goals_en"),
  education: text("education"), educationEn: text("education_en"),
  progressCriteria: text("progress_criteria"), progressCriteriaEn: text("progress_criteria_en"),
  notes: text("notes"), notesEn: text("notes_en"),
}, (t) => ({ uqPhase: unique("physio_protocol_phases_protocol_id_position_key").on(t.protocolId, t.position) }));

export const physioProtocolPhaseExercises = pgTable("physio_protocol_phase_exercises", {
  id: serial("id").primaryKey(),
  phaseId: integer("phase_id").notNull().references(() => physioProtocolPhases.id, { onDelete: "cascade" }),
  exerciseId: integer("exercise_id").notNull().references(() => physioExercises.id),
  position: integer("position").notNull().default(0),
  sets: integer("sets"),
  reps: integer("reps"),
  holdSeconds: integer("hold_seconds"),
  restSeconds: integer("rest_seconds"),
  doseNote: text("dose_note"), doseNoteEn: text("dose_note_en"),
  note: text("note"), noteEn: text("note_en"),
}, (t) => ({ uqPhaseExercise: unique("physio_protocol_phase_exercises_phase_id_exercise_id_key").on(t.phaseId, t.exerciseId) }));

// ══ خطّةُ العلاج الطبيعي للمريض (ترحيل ١٠٩، §4.cm) ══════════════════════════
export const physioPlans = pgTable("physio_plans", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  protocolId: integer("protocol_id").references(() => physioProtocols.id),
  titleAr: text("title_ar").notNull(),
  titleEn: text("title_en"),
  goals: text("goals"), goalsEn: text("goals_en"),
  exercises: text("exercises"), exercisesEn: text("exercises_en"),
  precautions: text("precautions"), precautionsEn: text("precautions_en"),
  notes: text("notes"), notesEn: text("notes_en"),
  sessionsPerWeek: integer("sessions_per_week"),
  durationWeeks: integer("duration_weeks"),
  sessionMinutes: integer("session_minutes"),
  //  ترحيل ١٢٣ (§4.dd) — عددُ جلسات هذا المريض، والأسابيعُ تُشتقّ منه.
  totalSessions: integer("total_sessions"),
  status: text("status").notNull().default("draft"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  decidedBy: integer("decided_by").references(() => systemUsers.id),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  returnNote: text("return_note"),
  stopReason: text("stop_reason"),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  //  §4.cp — «تخرّج»: أنهى علاجَه بتحقّق أهدافه (من قرار التقييم).
  graduatedAt: timestamp("graduated_at", { withTimezone: true }),
  graduatedBy: integer("graduated_by").references(() => systemUsers.id),
  graduatedByName: text("graduated_by_name"),
  //  §4.cz — مراجعةُ المشرف بعد أن يبدأ الأخصائيُّ الخطّةَ على بروتوكولٍ معتمَد: `awaiting` · `reviewed` · فارغ.
  reviewStatus: text("review_status"),
  reviewedBy: integer("reviewed_by").references(() => systemUsers.id),
  reviewedByName: text("reviewed_by_name"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  //  ترحيل ١٣٢ (§4.do) — **مقاييسُ هذه الخطّة عُدّلت لمريضها** (`physio_plan_measures`)؛ وإلّا تتبع مقاييسَ بروتوكولها كما هي.
  measuresOwn: boolean("measures_own").notNull().default(false),
  //  ترحيل ١٣٢ (§4.do) — متى نُسخت الخطّةُ من بروتوكولها (إنشاءً أو تغييرَ نوع): تعديلُ البروتوكول بعده يُذكر بجانب الفروق.
  protocolCopiedAt: timestamp("protocol_copied_at", { withTimezone: true }),
  //  ترحيل ١٩٩ (§4.ha) — منشأُ الخطّة (manual · suggest · opus) ومعاينتُها ووظيفتُها و«خارج المكتبة» ومصادرُها وسببُ قِدَمها.
  origin: text("origin").notNull().default("manual"),
  sourceExamId: integer("source_exam_id").references(() => medicalExams.id, { onDelete: "set null" }),
  agentJobId: integer("agent_job_id").references((): AnyPgColumn => physioAgentJobs.id, { onDelete: "set null" }),
  outOfLibrary: boolean("out_of_library").notNull().default(false),
  sources: jsonb("sources").$type<{ title: string; url: string; org?: string | null; year?: number | null; usedFor?: string | null }[]>().notNull().default([]),
  opusStaleReason: text("opus_stale_reason"),
  //  ترحيل ٢٠٠ (§4.hb) — رقمُ نسخة خطّة Opus النافذة (`physio_plan_versions`).
  opusVersion: integer("opus_version"),
  //  ترحيل ٢٠١ (§4.hc) — أجزاءُ النسخة النافذة المطلوبة (`devices` · `exercises`) — تُكتب مع كلّ نسخة.
  opusParts: text("opus_parts").array(),
  //  ترحيل ٢٠٩ (§4.hi) — **السماحُ بخطّةٍ يدويةٍ موازية** لخطّة Bionic AI نافذة: مَن ومتى ولماذا، ورقمُ خطّة Bionic AI يومها.
  parallelPermitAt: timestamp("parallel_permit_at", { withTimezone: true }),
  parallelPermitBy: integer("parallel_permit_by").references(() => systemUsers.id),
  parallelPermitByName: text("parallel_permit_by_name"),
  parallelPermitReason: text("parallel_permit_reason"),
  parallelPermitOpusPlanId: integer("parallel_permit_opus_plan_id"),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  updatedBy: integer("updated_by").references(() => systemUsers.id),
  updatedByName: text("updated_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byPatient: index("idx_physio_plans_patient").on(t.patientId),
  byStatus: index("idx_physio_plans_status").on(t.status),
}));
export type PhysioPlan = typeof physioPlans.$inferSelect;

/**
 * **مقاييسُ التقييم لخطّة مريضٍ بعينه** (ترحيل ١٣٢، §4.do — طلبُ المالك: «تغيير المقاييس … مرونة عالية جداً»). تُكتب حين يعدّلها كاتبُ الخطّة
 * لمريضه (`physio_plans.measures_own`)، وتُحذف حين يعيدها إلى مقاييس البروتوكول. والتقييماتُ لقطاتٌ بتعريف يومها فلا تتغيّر.
 */
export const physioPlanMeasures = pgTable("physio_plan_measures", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  unitAr: text("unit_ar"),
  unitEn: text("unit_en"),
  minValue: numeric("min_value").notNull(),
  maxValue: numeric("max_value").notNull(),
  higherIsBetter: boolean("higher_is_better").notNull(),
  displayOrder: integer("display_order").notNull().default(0),
}, (t) => ({ uqPlanMeasure: unique("physio_plan_measures_plan_id_code_key").on(t.planId, t.code) }));

export const physioPlanDevices = pgTable("physio_plan_devices", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  deviceId: integer("device_id").notNull().references(() => devices.id),
  minutes: integer("minutes"),
  parameters: text("parameters"), parametersEn: text("parameters_en"),
  note: text("note"), noteEn: text("note_en"),
  //  ترحيل ١٢٢ — أساسيٌّ في كلّ جلسة أو مساعدٌ بالتناوب؛ `NULL` (خططٌ قبله) = أساسيّ.
  centreUse: text("centre_use"),
  //  §4.dn (ترحيل ١٣١) — الموعدُ الدوريّ منسوخاً من البروتوكول، ويعدّله الأخصائيُّ لمريضه.
  everyDays: integer("every_days"),
  times: integer("times"),
  //  ترحيل ١٩٩ (§4.ha) — موديلُ BTL وبرنامجُه وقيمُه الاحتياطية بمصدرها (`null` لما قبله والخططِ اليدوية).
  btl: jsonb("btl").$type<Record<string, unknown> | null>(),
  displayOrder: integer("display_order").notNull().default(0),
  //  ترحيل ٢٢١ — نطاقُ استعمال الجهاز بالزيارات (التجربة ٣١)؛ `NULL` = من أوّل الخطّة / إلى آخرها.
  visitsFrom: integer("visits_from"),
  visitsTo: integer("visits_to"),
  //  ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز: سطرٌ لكلّ استعمال (`''` = السطرُ الوحيد، كلُّ ما قبله)، ووصفُه الظاهر.
  variantKey: text("variant_key").notNull().default(""),
  variantAr: text("variant_ar"),
  variantEn: text("variant_en"),
}, (t) => ({ uqPlanDevice: unique("physio_plan_devices_plan_id_device_id_variant_key_key").on(t.planId, t.deviceId, t.variantKey) }));

// ══ نسخةُ المريض من مراحل البروتوكول وتمارينها (ترحيل ١٢٣، §4.dd) ══════════════════════════
//  يعدّلها الأخصائيُّ لهذا المريض ولا يمسّ البروتوكول. تتبع الخطّةَ في الحذف، والخطّةُ تتبع المريضَ في `deletePatient`.
export const physioPlanPhases = pgTable("physio_plan_phases", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  sessionFrom: integer("session_from"),
  sessionTo: integer("session_to"),
  timeframe: text("timeframe"), timeframeEn: text("timeframe_en"),
  goals: text("goals"), goalsEn: text("goals_en"),
  education: text("education"), educationEn: text("education_en"),
  progressCriteria: text("progress_criteria"), progressCriteriaEn: text("progress_criteria_en"),
  notes: text("notes"), notesEn: text("notes_en"),
}, (t) => ({ uqPlanPhase: unique("physio_plan_phases_plan_id_position_key").on(t.planId, t.position) }));

export const physioPlanPhaseExercises = pgTable("physio_plan_phase_exercises", {
  id: serial("id").primaryKey(),
  phaseId: integer("phase_id").notNull().references(() => physioPlanPhases.id, { onDelete: "cascade" }),
  exerciseId: integer("exercise_id").notNull().references(() => physioExercises.id),
  position: integer("position").notNull().default(0),
  sets: integer("sets"),
  reps: integer("reps"),
  holdSeconds: integer("hold_seconds"),
  restSeconds: integer("rest_seconds"),
  doseNote: text("dose_note"), doseNoteEn: text("dose_note_en"),
  note: text("note"), noteEn: text("note_en"),
  //  ترحيل ٢١٩ — تعليماتٌ معدَّلة لقيدٍ في المعاينة تحلّ محلَّ تعليمات البطاقة لهذا المريض (وتُطبع بدلها).
  adaptedAr: text("adapted_ar"),
  //  ترحيل ٢٢٢ (§4.ib) — جرعةُ الزيارة وتكرارُ البيت قرارٌ منظّم في الخطط الجديدة؛ `false` = يُقرأ بالنصّ كما كان.
  doseStructured: boolean("dose_structured").notNull().default(false),
  visitNote: text("visit_note"),
  homeTimesPerDay: integer("home_times_per_day"),
  homeDaysPerWeek: integer("home_days_per_week"),
  homeNote: text("home_note"),
}, (t) => ({
  uqPlanPhaseExercise: unique("physio_plan_phase_exercises_phase_id_exercise_id_key").on(t.phaseId, t.exerciseId),
  byExercise: index("idx_physio_plan_phase_exercises_exercise").on(t.exerciseId),
}));

// ══ تنفيذُ الخطّة (ترحيل ١١١، §4.cn) ══════════════════════════════════════
export const physioPlanSessions = pgTable("physio_plan_sessions", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  sessionDate: date("session_date").notNull(),
  shift: text("shift").notNull(),
  executedBy: integer("executed_by").references(() => systemUsers.id),
  executedByName: text("executed_by_name"),
  visitId: integer("visit_id").references(() => visits.id),
  noteToSpecialist: text("note_to_specialist"),
  countsWritten: boolean("counts_written").notNull().default(false),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledBy: integer("cancelled_by").references(() => systemUsers.id),
  cancelledByName: text("cancelled_by_name"),
  cancelReason: text("cancel_reason"),
  //  ترحيل ١٣٤ (§4.dr) — المرحلةُ التي نُفّذت تمارينُها في هذه الجلسة.
  phasePosition: integer("phase_position"),
  //  ترحيل ٢٠٠ (§4.hb) — نسخةُ خطّة Opus التي نُفّذت عليها الجلسة (وللخطّة اليدوية فارغ).
  planVersion: integer("plan_version"),
  //  ترحيل ٢٠١ (§4.hc) — أجزاءُ خطّة Bionic AI المطلوبة في هذه الجلسة (ولليدوية فارغ).
  partsRequired: text("parts_required").array(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byPlan: index("idx_physio_plan_sessions_plan").on(t.planId),
  byBranchDate: index("idx_physio_plan_sessions_branch_date").on(t.branchId, t.sessionDate),
}));
export type PhysioPlanSession = typeof physioPlanSessions.$inferSelect;

export const physioPlanSessionItems = pgTable("physio_plan_session_items", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => physioPlanSessions.id, { onDelete: "cascade" }),
  deviceId: integer("device_id").notNull().references(() => devices.id),
  plannedMinutes: integer("planned_minutes"),
  done: boolean("done").notNull(),
  minutes: integer("minutes"),
  note: text("note"),
  //  ترحيل ١٢٢ — مساعدٌ لم يكن دورَه في الجلسة: ليس «لم يُنفَّذ» ولا انحرافاً.
  offTurn: boolean("off_turn").notNull().default(false),
  //  ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز: سطرٌ لكلّ استعمال (`''` = السطرُ الوحيد، كلُّ ما قبله)، ووصفُه الظاهر.
  variantKey: text("variant_key").notNull().default(""),
  variantAr: text("variant_ar"),
  variantEn: text("variant_en"),
}, (t) => ({ uqSessionDevice: unique("physio_plan_session_items_session_id_device_id_variant_key_key").on(t.sessionId, t.deviceId, t.variantKey) }));

/** **تمارينُ الجلسة** (ترحيل ١٣٤، §4.dr) — تمرينٌ لكلّ سطر: نُفّذ أم لا وسببُه، وجرعتُه في الخطّة يومَها. يُحذف بحذف جلسته. */
export const physioPlanSessionExercises = pgTable("physio_plan_session_exercises", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => physioPlanSessions.id, { onDelete: "cascade" }),
  exerciseId: integer("exercise_id").notNull().references(() => physioExercises.id),
  done: boolean("done").notNull(),
  note: text("note"),
  plannedSets: integer("planned_sets"),
  plannedReps: integer("planned_reps"),
  plannedHoldSeconds: integer("planned_hold_seconds"),
  displayOrder: integer("display_order").notNull().default(0),
}, (t) => ({
  uqSessionExercise: unique("physio_plan_session_exercises_session_id_exercise_id_key").on(t.sessionId, t.exerciseId),
  bySession: index("idx_physio_plan_session_exercises_session").on(t.sessionId),
}));

/**
 * **إعادةُ التقييم** (ترحيل ١١٣، §4.cp) — أوّليٌّ أو دوريٌّ أو ختاميّ؛ والقياساتُ لقطةٌ بتعريفها يومَها، وأهدافُ الخطّة وحالُها، والقرار.
 */
export const physioAssessments = pgTable("physio_assessments", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  kind: text("kind").notNull(),
  assessedOn: date("assessed_on").notNull(),
  pain: smallint("pain"),
  scores: jsonb("scores").$type<any[]>().notNull().default([]),
  goals: jsonb("goals").$type<any[]>().notNull().default([]),
  notes: text("notes"),
  decision: text("decision").notNull(),
  assessedBy: integer("assessed_by").references(() => systemUsers.id),
  assessedByName: text("assessed_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byPlan: index("idx_physio_assessments_plan").on(t.planId, t.assessedOn), byPatient: index("idx_physio_assessments_patient").on(t.patientId) }));
export type PhysioAssessment = typeof physioAssessments.$inferSelect;

/**
 * **«اقترح خطّة» بالمساعد** (ترحيل ١١٢، §4.co) — ما رآه المساعدُ وما اختاره وما اقترحه بعد تحقّق الخادم، والخطّةُ التي فُتحت منه إن قُبل.
 * `input` بلا اسمٍ ولا هاتفٍ ولا رمز — العمرُ ونصُّ المعاينة وسطرُ الأخصائيّ وحدها.
 */
export const physioPlanSuggestions = pgTable("physio_plan_suggestions", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  protocolId: integer("protocol_id").notNull().references(() => physioProtocols.id),
  planId: integer("plan_id").references(() => physioPlans.id, { onDelete: "set null" }),
  input: jsonb("input").$type<Record<string, any>>().notNull(),
  choices: jsonb("choices").$type<any[]>().notNull(),
  result: jsonb("result").$type<Record<string, any>>().notNull(),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
});
export type PhysioPlanSuggestion = typeof physioPlanSuggestions.$inferSelect;

// ══ وكيلُ Opus يكتب الخطّةَ من المعاينة (ترحيل ١٩٩، §4.ha) — القواعدُ في `shared/physio_agent.ts` ══════════
//  القيودُ CHECK والفهارسُ الجزئية في الترحيل وحده (وظيفةٌ نشطةٌ واحدة لكلّ مريض — `uq_paj_one_active_patient`).
/** ما تخطّاه مصالِحُ وكيل Opus الدوريّ (ترحيل ١٩٩، §4.ha) — ذاكرةٌ بلا مفتاحٍ أجنبيّ. */
export const physioAgentReconcileSkips = pgTable("physio_agent_reconcile_skips", {
  examId: integer("exam_id").primaryKey(),
  reason: text("reason").notNull(),
  skippedAt: timestamp("skipped_at", { withTimezone: true }).notNull().defaultNow(),
});

export const physioAgentJobs = pgTable("physio_agent_jobs", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  //  ترحيل ٢٠٢ (§4.he) — الوظيفةُ على معاينةٍ موقّعة **أو** على مسوّدة (`ck_paj_subject`)، ولقطةُ المسوّدة التي تعمل عليها.
  examId: integer("exam_id").references(() => medicalExams.id),
  draftId: integer("draft_id").references((): AnyPgColumn => physioExamDrafts.id),
  subjectSnapshot: jsonb("subject_snapshot").$type<Record<string, any>>(),
  //  ترحيل ٢٠٤ (§4.hf) — مَن أذن لها (مباشرٌ أو طلبٌ معتمَد).
  aiAuthUserId: integer("ai_auth_user_id"),
  aiAuthRequestId: integer("ai_auth_request_id"),
  //  ترحيل ٢٠٢ (C4) — ما استهلكه كلُّ دورٍ بعد كلّ جولة، ومجموعُه بالدولار (`shared/ai_pricing.ts`). فارغٌ لما سبقه.
  costUsage: jsonb("cost_usage").$type<Record<string, any>>(),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
  //  ترحيل ٢٠٣ (مراجعةُ Codex على #782) — ما أُنفق في كلّ شهر بغداد (`{"YYYY-MM": usd}`) يُجمع مع الجولة نفسِها: الحدُّ الشهريّ لا يُنسب بتاريخ الإنشاء.
  costByMonth: jsonb("cost_by_month").$type<Record<string, number>>(),
  //  §4.he التكملة ٢ (ترحيل ٢٠٥) — كلفةُ كلّ يومِ بغداد `{"YYYY-MM-DD": usd}`؛ الدورةُ الشهرية مجموعُ أيّامها.
  costByDay: jsonb("cost_by_day").$type<Record<string, number>>(),
  //  ترحيل ٢٢٣ (§4.ib) — زمنُ مراحل التوليد سطراً سطراً: أرقامٌ ورموزٌ ثابتة وحدها، بلا نصٍّ من المعاينة أو الخطّة.
  timing: jsonb("timing").$type<Record<string, any>[]>(),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  kind: text("kind").notNull().default("write"),
  trigger: text("trigger").notNull(),
  status: text("status").notNull().default("queued"),
  stage: text("stage"),
  stages: jsonb("stages").$type<{ stage: string; at: string; noteAr?: string | null }[]>().notNull().default([]),
  examFingerprint: text("exam_fingerprint").notNull(),
  questions: jsonb("questions").$type<any[]>().notNull().default([]),
  qa: jsonb("qa").$type<any[]>().notNull().default([]),
  questionRounds: integer("question_rounds").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  maxFailures: integer("max_failures").notNull().default(5),
  runs: integer("runs").notNull().default(0),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lockedBy: text("locked_by"),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  cancelReason: text("cancel_reason"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  errorCode: text("error_code"),
  error: text("error"),
  errorDetail: text("error_detail"),
  checkpoint: jsonb("checkpoint").$type<Record<string, any>>().notNull().default({}),
  result: jsonb("result").$type<Record<string, any>>().notNull().default({}),
  requestedBy: integer("requested_by").references(() => systemUsers.id),
  requestedByName: text("requested_by_name"),
  //  ترحيل ٢٠٠ (§4.hb) — وظيفةُ «تعديل»: الخطّةُ والنطاقُ (return · amend) والملاحظةُ والنسخةُ الأساس، واقتراحُ Opus بعد الاعتماد بحاله.
  planId: integer("plan_id").references((): AnyPgColumn => physioPlans.id, { onDelete: "set null" }),
  reviseScope: text("revise_scope"),
  reviseNote: text("revise_note"),
  baseVersion: integer("base_version"),
  baseJobId: integer("base_job_id"),
  proposalStatus: text("proposal_status"),
  proposalReason: text("proposal_reason"),
  proposalDecidedBy: integer("proposal_decided_by").references(() => systemUsers.id),
  proposalDecidedByName: text("proposal_decided_by_name"),
  proposalDecidedAt: timestamp("proposal_decided_at", { withTimezone: true }),
  savedVersion: integer("saved_version"),
  //  ترحيل ٢٢٠ (§4.hz) — المسارُ السريع، للتجربة وحدها (`ck_paj_fast_eval`).
  fastPath: boolean("fast_path").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ix_paj_exam").on(t.examId, t.id),
  index("ix_paj_patient").on(t.patientId),
]);
export type PhysioAgentJob = typeof physioAgentJobs.$inferSelect;

// ══ مسوّدةُ معاينة العلاج الطبيعي قبل التوقيع (ترحيل ٢٠٢، §4.he) — Bionic AI يعمل داخل الاستمارة ══════════
//  مسوّدةٌ مفتوحةٌ واحدة لكلّ مريض (`uq_ped_open_patient`)، والقيودُ CHECK في الترحيل وحده.
export const physioExamDrafts = pgTable("physio_exam_drafts", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  branchId: integer("branch_id").references(() => branches.id),
  examRequestId: integer("exam_request_id").references(() => medicalReviewRequests.id, { onDelete: "set null" }),
  authorId: integer("author_id").references(() => systemUsers.id),
  authorName: text("author_name").notNull(),
  payload: jsonb("payload").$type<Record<string, any>>().notNull().default({}),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("open"),
  signedExamId: integer("signed_exam_id").references(() => medicalExams.id),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: integer("closed_by").references(() => systemUsers.id),
  closedByName: text("closed_by_name"),
  closeReason: text("close_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ix_ped_patient").on(t.patientId, t.id)]);
export type PhysioExamDraft = typeof physioExamDrafts.$inferSelect;

// ══ مرفقاتُ المعاينة لـ Bionic AI (ترحيل ٢٣١، §4.im) — تقريرٌ أو رنينٌ أو أشعّة: المستندُ نفسُه مستندُ المريض، وهذا ربطُه بالمسوّدة ثمّ بالمعاينة. قيدُ `kind` في الترحيل وحده ══
export const physioExamAttachments = pgTable("physio_exam_attachments", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  documentId: integer("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  draftId: integer("draft_id").references(() => physioExamDrafts.id, { onDelete: "set null" }),
  examId: integer("exam_id").references(() => medicalExams.id, { onDelete: "set null" }),
  kind: text("kind").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  pages: integer("pages"),
  sha256: text("sha256").notNull(),
  addedBy: integer("added_by"),
  addedByName: text("added_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: integer("removed_by"),
  //  ترحيل ٢٣٢ — المرفقُ بعد التوقيع: ما أضافه الأخصائيُّ ينتظر اعتمادَ المسؤول أو المشرف العام (القيدُ CHECK في الترحيل وحده).
  status: text("status").notNull().default("approved"),
  afterSign: boolean("after_sign").notNull().default(false),
  decidedBy: integer("decided_by"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
}, (t) => [
  uniqueIndex("uq_pea_document").on(t.documentId),
  index("ix_pea_draft").on(t.draftId).where(sql`removed_at IS NULL`),
  index("ix_pea_exam").on(t.examId).where(sql`removed_at IS NULL`),
  index("ix_pea_patient").on(t.patientId),
  index("ix_pea_pending").on(t.createdAt).where(sql`status = 'pending' AND removed_at IS NULL`),
]);

// ══ طلبُ استعمال Bionic AI من المسؤول (ترحيل ٢٠٤، §4.hf) — لمسوّدةٍ أو لمعاينةٍ (لا الاثنين)، وطلبٌ معلَّقٌ واحد لكلّ هدف، والقيودُ CHECK في الترحيل وحده ══
export const physioAiAccessRequests = pgTable("physio_ai_access_requests", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  draftId: integer("draft_id").references(() => physioExamDrafts.id),
  examId: integer("exam_id").references(() => medicalExams.id),
  branchId: integer("branch_id").references(() => branches.id),
  requestedBy: integer("requested_by").notNull().references(() => systemUsers.id),
  requestedByName: text("requested_by_name").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  note: text("note"),
  status: text("status").notNull().default("pending"),
  decidedBy: integer("decided_by").references(() => systemUsers.id),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  lapseReason: text("lapse_reason"),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("uq_paar_pending_draft").on(t.draftId).where(sql`status = 'pending' AND draft_id IS NOT NULL`),
  uniqueIndex("uq_paar_pending_exam").on(t.examId).where(sql`status = 'pending' AND exam_id IS NOT NULL`),
  index("ix_paar_status").on(t.status, t.requestedAt),
  index("ix_paar_patient").on(t.patientId, t.id),
]);
export type PhysioAiAccessRequest = typeof physioAiAccessRequests.$inferSelect;

/**
 * **نسخُ خطّة Opus المرقّمة** (ترحيل ٢٠٠، §4.hb — قرارُ المالك ٦): لقطةٌ كاملة لا تتغيّر لكلّ حفظ (الاعتمادُ ثمّ كلُّ تعديلٍ مباشر أو تعديلٍ من Opus)،
 * بمَن ومتى ولماذا وكيف. الأولى = الاعتماد. والصفوفُ الحيّة تُكتب من اللقطة دائماً (`server/physio_agent/versions.ts`).
 */
export const physioPlanVersions = pgTable("physio_plan_versions", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  version: integer("version").notNull(),
  how: text("how").notNull(),
  reason: text("reason"),
  approvalNote: text("approval_note"),
  snapshot: jsonb("snapshot").$type<Record<string, any>>().notNull(),
  snapshotHash: text("snapshot_hash").notNull(),
  gateLog: jsonb("gate_log").$type<any[]>().notNull().default([]),
  diffSummaryAr: text("diff_summary_ar"),
  jobId: integer("job_id").references(() => physioAgentJobs.id, { onDelete: "set null" }),
  acknowledgedIssueIds: jsonb("acknowledged_issue_ids").$type<string[]>().notNull().default([]),
  backfilled: boolean("backfilled").notNull().default(false),
  createdBy: integer("created_by").references(() => systemUsers.id),
  createdByName: text("created_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("uq_ppv_plan_version").on(t.planId, t.version),
  index("ix_ppv_patient").on(t.patientId),
]);
export type PhysioPlanVersion = typeof physioPlanVersions.$inferSelect;

export const physioPlanAssignees = pgTable("physio_plan_assignees", {
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => systemUsers.id),
  assignedBy: integer("assigned_by").references(() => systemUsers.id),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.planId, t.userId] }),
  byUser: index("idx_physio_plan_assignees_user").on(t.userId),
}));

/** **إسنادُ جزءٍ من خطّة Bionic AI** (ترحيل ٢٠١، §4.hc) — المُسنَدُ الحاليّ لكلّ جزء (الأجهزة · التمارين)، والتاريخُ في `audit_log`. */
export const physioPlanPartAssignments = pgTable("physio_plan_part_assignments", {
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  part: text("part").notNull(),
  userId: integer("user_id").notNull().references(() => systemUsers.id),
  assignedBy: integer("assigned_by").references(() => systemUsers.id),
  assignedByName: text("assigned_by_name"),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  assignedVersion: integer("assigned_version"),
  reason: text("reason"),
  seenAt: timestamp("seen_at", { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ columns: [t.planId, t.part] }),
  byUser: index("idx_pppa_user").on(t.userId),
}));

/** **البديلُ لغياب المُسنَد** (ترحيل ٢٠١، §4.hc) — `plan_id` فارغ = كلُّ خطط المُسنَد، و`part` فارغ = الجزآن؛ ولا ينفّذ قبل اعتماد المعتمِد. */
export const physioPlanSubstitutions = pgTable("physio_plan_substitutions", {
  id: serial("id").primaryKey(),
  assigneeId: integer("assignee_id").notNull().references(() => systemUsers.id),
  assigneeName: text("assignee_name"),
  substituteId: integer("substitute_id").notNull().references(() => systemUsers.id),
  substituteName: text("substitute_name"),
  requestedBy: integer("requested_by").notNull().references(() => systemUsers.id),
  requestedByName: text("requested_by_name"),
  planId: integer("plan_id").references(() => physioPlans.id, { onDelete: "cascade" }),
  part: text("part"),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  effectiveFrom: date("effective_from"),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  decidedBy: integer("decided_by").references(() => systemUsers.id),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  lapsedAt: timestamp("lapsed_at", { withTimezone: true }),
  lapseReason: text("lapse_reason"),
  lapsedBy: integer("lapsed_by").references(() => systemUsers.id),
  substituteSeenAt: timestamp("substitute_seen_at", { withTimezone: true }),
  requesterSeenAt: timestamp("requester_seen_at", { withTimezone: true }),
}, (t) => ({
  byAssignee: index("idx_psub_assignee").on(t.assigneeId, t.status),
  bySubstitute: index("idx_psub_substitute").on(t.substituteId, t.status),
}));

/** **جزءُ الجلسة** (ترحيل ٢٠١، §4.hc) — مَن سجّل الأجهزةَ ومَن سجّل التمارينَ في الجلسة الواحدة، وبأيّ صفة. */
export const physioPlanSessionParts = pgTable("physio_plan_session_parts", {
  sessionId: integer("session_id").notNull().references(() => physioPlanSessions.id, { onDelete: "cascade" }),
  part: text("part").notNull(),
  recordedBy: integer("recorded_by").references(() => systemUsers.id),
  recordedByName: text("recorded_by_name"),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  planVersion: integer("plan_version"),
  via: text("via").notNull(),
  substitutionId: integer("substitution_id").references(() => physioPlanSubstitutions.id),
  noteToSpecialist: text("note_to_specialist"),
}, (t) => ({
  pk: primaryKey({ columns: [t.sessionId, t.part] }),
  byRecorder: index("idx_ppsp_recorder").on(t.recordedBy, t.recordedAt),
}));

/** **سجلُّ الأوراق المطبوعة لخطّة Bionic AI** (ترحيل ٢١٠، §4.hj) — كلُّ ورقةٍ بنسختها وبصمتها ومَن طبعها. */
export const physioPlanSheetPrints = pgTable("physio_plan_sheet_prints", {
  id: serial("id").primaryKey(),
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  versionId: integer("version_id").notNull().references(() => physioPlanVersions.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  snapshotHash: text("snapshot_hash").notNull(),
  sheet: text("sheet").notNull(),
  printedBy: integer("printed_by").references(() => systemUsers.id),
  printedByName: text("printed_by_name"),
  printedAt: timestamp("printed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byPlan: index("idx_ppsh_plan").on(t.planId, t.printedAt),
}));

/** **إقرارُ حامل الجزء بنسخة** (ترحيل ٢١٠، §4.hj) — «قرأتُها» أو طبع ورقةَ جزئه منها. */
export const physioPlanPartAcks = pgTable("physio_plan_part_acks", {
  planId: integer("plan_id").notNull().references(() => physioPlans.id, { onDelete: "cascade" }),
  part: text("part").notNull(),
  userId: integer("user_id").notNull().references(() => systemUsers.id),
  version: integer("version").notNull(),
  versionId: integer("version_id").notNull().references(() => physioPlanVersions.id, { onDelete: "cascade" }),
  how: text("how").notNull(),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.planId, t.part, t.userId, t.version] }),
  byUser: index("idx_ppack_user").on(t.userId),
}));

// ══ «بوابة المريض» (ترحيل ٢٢٤ — قراراتُ المالك ٢٠٢٦-١٢-٠٣) ══════════════════════════════════════════════════
/** كودُ دخول التطبيق الحاليّ — خمسةُ أرقام يقرؤها الاستقبال، ويتبدّل بعد كلّ دخولٍ ناجح. */
export const patientPortalAccess = pgTable("patient_portal_access", {
  patientId: integer("patient_id").primaryKey().references(() => patients.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  codeIssuedAt: timestamp("code_issued_at", { withTimezone: true }).notNull().defaultNow(),
  codeIssuedBy: integer("code_issued_by"),
}, (t) => [check("ck_ppa_code", sql`${t.code} ~ '^[0-9]{5}$'`)]);

/** هاتفٌ دخل التطبيق — بصمةُ الرمز وحدها (sha256)، وانتهاءٌ متجدّد، وإخراجٌ بسببه. */
export const patientPortalDevices = pgTable("patient_portal_devices", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  label: text("label"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: integer("revoked_by"),
  revokeReason: text("revoke_reason"),
}, (t) => [uniqueIndex("uq_ppd_token_hash").on(t.tokenHash), index("idx_ppd_patient").on(t.patientId)]);

/** عدّادُ المحاولات الخاطئة — `phone:+964…` و`ip:…`. */
export const patientPortalAttempts = pgTable("patient_portal_attempts", {
  key: text("key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
});

/** عدّادُ محاولات دخول الموظّفين الخاطئة — `user:…|ip:…` و`ip:…` (ترحيل ٢٢٧). */
export const staffLoginAttempts = pgTable("staff_login_attempts", {
  key: text("key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastFailedAt: timestamp("last_failed_at", { withTimezone: true }),
});

/** موعدٌ يحدّده الاستقبالُ أو مديرُ الفرع، بقسمه ونوعه. */
export const patientAppointments = pgTable("patient_appointments", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id, { onDelete: "cascade" }),
  caseId: integer("case_id").references(() => patientCases.id, { onDelete: "set null" }),
  branchId: integer("branch_id").notNull().references(() => branches.id),
  department: text("department").notNull().default("general"),
  kind: text("kind").notNull(),
  kindNote: text("kind_note"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  patientNote: text("patient_note"),
  status: text("status").notNull().default("scheduled"),
  statusReason: text("status_reason"),
  createdBy: integer("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  remindedDayBeforeAt: timestamp("reminded_day_before_at", { withTimezone: true }),
  remindedSameDayAt: timestamp("reminded_same_day_at", { withTimezone: true }),
  /** جلسةُ البكج مدفوعةٌ أم مهداة (ترحيل ٢٢٦ — مواعيدُ البكج تلقائياً، §4.id التكملة ٥) — `null` لما سواها. */
  sessionPay: text("session_pay"),
  /** مواعيدُ رُتّبت معاً بنافذة البكج — رقمٌ يجمعها (إشعارٌ واحد). */
  seriesKey: text("series_key"),
  /** تذكيراتُ هذا الموعد (ترحيل ٢٣٧، §4.iu): `NULL` يرث إعدادَ المريض، و`[]` بلا تذكير. */
  reminderRules: jsonb("reminder_rules"),
  /** آخرُ تغييرٍ لوقت الموعد أو لتذكيراته — ما فاتت لحظتُه قبله لا يُطلَق. */
  remindersArmedAt: timestamp("reminders_armed_at", { withTimezone: true }),
  /** تسليحُ كلّ قاعدةٍ وحدها (مفتاحُ القاعدة ⟵ وقتُه) بعد تغيير التذكيرات أو الدمج — `NULL` ⟵ `reminders_armed_at`. */
  reminderArms: jsonb("reminder_arms"),
}, (t) => [
  check("ck_pappt_reminder_rules_array", sql`${t.reminderRules} IS NULL OR jsonb_typeof(${t.reminderRules}) = 'array'`),
  check("ck_pappt_session_pay", sql`${t.sessionPay} IS NULL OR ${t.sessionPay} IN ('paid','gift')`),
  index("idx_pappt_branch_time").on(t.branchId, t.scheduledAt),
  index("idx_pappt_patient_time").on(t.patientId, t.scheduledAt),
  check("ck_pappt_department", sql`${t.department} IN ('prosthetic','medical_support','physiotherapy','general')`),
  check("ck_pappt_kind", sql`${t.kind} IN ('doctor_review','cast','fitting','delivery','maintenance','training','physio_session','reassessment','other')`),
  check("ck_pappt_status", sql`${t.status} IN ('scheduled','attended','missed','cancelled')`),
  check("ck_pappt_note_len", sql`${t.patientNote} IS NULL OR char_length(${t.patientNote}) <= 300`),
  check("ck_pappt_other_note", sql`${t.kind} <> 'other' OR (${t.kindNote} IS NOT NULL AND btrim(${t.kindNote}) <> '')`),
]);

/** إعدادُ تذكير مواعيد المريض كلِّها (ترحيل ٢٣٧، §4.iu) — `rules = NULL` الافتراضيّ. */
export const patientReminderSettings = pgTable("patient_reminder_settings", {
  patientId: integer("patient_id").primaryKey().references(() => patients.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  rules: jsonb("rules"),
  updatedBy: integer("updated_by"),
  updatedByName: text("updated_by_name"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("ck_prs_rules_array", sql`${t.rules} IS NULL OR jsonb_typeof(${t.rules}) = 'array'`),
]);

/** «أُرسل» لكلّ (موعد، قاعدة، وقت الموعد) مرّةً واحدة (ترحيل ٢٣٧). */
export const patientAppointmentReminderSends = pgTable("patient_appointment_reminder_sends", {
  id: serial("id").primaryKey(),
  appointmentId: integer("appointment_id").notNull().references(() => patientAppointments.id, { onDelete: "cascade" }),
  ruleKey: text("rule_key").notNull(),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  skipped: boolean("skipped").notNull().default(false),
}, (t) => [
  uniqueIndex("uq_pars_appt_rule_time").on(t.appointmentId, t.ruleKey, t.scheduledAt),
]);

/** صندوقُ المريض داخل التطبيق. */
export const patientInbox = pgTable("patient_inbox", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patients.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  text: text("text").notNull(),
  appointmentId: integer("appointment_id"),
  dedupeKey: text("dedupe_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp("read_at", { withTimezone: true }),
}, (t) => [uniqueIndex("uq_pinbox_dedupe").on(t.dedupeKey), index("idx_pinbox_patient").on(t.patientId, t.id)]);

/** إشعاراتُ هاتف المريض — اشتراكٌ لكلّ جهازٍ مسجَّل. */
export const patientPushSubscriptions = pgTable("patient_push_subscriptions", {
  id: serial("id").primaryKey(),
  deviceId: integer("device_id").notNull().references(() => patientPortalDevices.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  failures: integer("failures").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("uq_ppush_endpoint").on(t.endpoint), index("idx_ppush_device").on(t.deviceId)]);
