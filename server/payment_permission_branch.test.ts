// **إصلاحٌ إنتاجيّ ضيّق** — الخادمُ يفرض صلاحيةَ إضافة الدفعات ونطاقَ
// الفرع على `POST /api/payments`، بدل الاكتفاء بإخفاء الزرّ في الواجهة.
// حيّاً على Postgres وعلى النقطة الحقيقية. `npm run test:payment-guard`.
//
// ══ العطبُ الذي يغلقه ═══════════════════════════════════════════════════
// النقطةُ كانت محميّةً بـ`isAuthenticated` فقط — أيّ حسابٍ داخلَ جلسةٍ صحيحة
// كان يستطيع فتحها مباشرةً (تجاوز زرّ الواجهة المخفيّ) ولو كان `canAddPayments`
// مُطفَأً صراحةً على صفّه، أو كان `branchId` المُرسَل في الجسم فرعاً لا يصل
// إليه صاحبُ الجلسة أصلاً.
//
// وما يُثبته هنا:
//   • مسؤولٌ يمرّ دائماً، وحتى عبر فروعٍ متعدّدة.
//   • مديرُ الفرع يمرّ في فرعه، ويُردّ خارجه.
//   • استقبالٌ يحمل `canAddPayments=true` يمرّ (المسارُ الافتراضيّ المألوف).
//   • استقبالٌ أُطفئ له العَلَم صراحةً ⟶ ٤٠٣ **ولا صفَّ دفعةٍ يُكتب**.
//   • حسابٌ بلا `canAddPayments` إطلاقاً (مجرّد جلسةٍ صحيحة) ⟶ ٤٠٣ كذلك —
//     الدخولُ وحده لا يكفي.
//   • استقبالُ فرعٍ آخر يحاول دفعةً لمريض فرعٍ غير فرعه ⟶ ٤٠٣ **ولا كتابة**.
//   • و`branchId` المُرسَل من العميل **لا سلطة له وحده**: طلبٌ صالحٌ يحمل
//     فرعاً مزوَّراً في جسمه يُكتب بفرع المريض الحقيقيّ، لا بالمُرسَل.
//   • وحارسُ سلّة المرضى (٠٦٨) باقٍ كما هو: دفعةٌ لمريضٍ في السلّة تُرَدّ.

import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { pool } from "./db";
import { registerRoutes } from "./routes";
//  **قسم ض** ينادي منطق الدمج مباشرةً — نفسُ اتفاقية `medical/merge_exams.test.ts`
//  — لا عبر `POST /api/admin/patients/merge`، فيبقى الفحصُ عند منطق
//  `mergePatients` وحده بلا حاجةٍ لجلسة مسؤول.
import { storage } from "./storage";
import { seedChartOfAccounts } from "./migrations/seed_chart_of_accounts";
//  **قسم ظ** (§4.hh): التبنّي عند فتح القسم يُنادى بالباب الواحد نفسِه (`ensureCaseTx`)، والجلساتُ والمالُ في الاسترجاع بدالّتيهما.
import { db } from "./db";
import { ensureCaseTx } from "./patient_cases/reopen";
import { diffPaymentPatch } from "./payments/correction_store";
import { caseMoneyTx, physioSessionStateTx } from "./patient_refunds/store";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ══ تحكّمُ تصحيح الدفعات — احمِ المال، لا الجلسات التشغيلية (2026-08-29) ═
// ملحقٌ إلى ملفّ صلاحية الدفعات القائم (نفسُ الجدول والمستخدمون
// والمساعدات، بلا تكرار): يثبت أنّ حقول الدفعة المحمية (المبلغ · التاريخ
// الماليّ · نوع العلاج المدفوع · علم الجلسات المجانية · الحذف) تمرّ الآن
// عبر تصحيحٍ موثَّق — مباشرٌ للمسؤول العام، معلَّقٌ لغيره — بينما الملاحظات
// وعددُ الجلسات يبقيان فوريَّين بلا أثرٍ على القيد. ويثبت أنّ محرّر/حذف
// الزيارة صار عملياً صرفاً: لا يمسّ الكلفة ولا الدفعة ولا القيد أبداً.

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

const PORT = 6864;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-صلاحية-الدفعات";
const ADMIN = 9991, MGR = 9992, RECV_OK = 9993, RECV_DENIED = 9994,
  RECV_B2 = 9995, NOPERM = 9996, LEGACY = 9997;
const USERS = [ADMIN, MGR, RECV_OK, RECV_DENIED, RECV_B2, NOPERM, LEGACY];

const S: Record<string, any> = {
  admin: {
    userId: ADMIN, role: "admin", isAdmin: true, branchId: 1, accessibleBranches: [1, 2],
    displayName: "المسؤول",
    //  صلاحياتُ تصحيح الدفعة مضافةٌ لهذا الملحق (منذ §4.hh التكملة ٤: «طلب تصحيح المدفوعات» وحده) — جلسةُ
    //  دخولٍ حقيقية للمسؤول تحمل adminPermissions الكاملة (getPermissions
    //  تُرجع session.permissions حرفياً إن وُجدت، بصرف النظر عن isAdmin)،
    //  وهذا الكائنُ لقطةٌ عن تلك الجلسة لا اختصاراً لها.
    permissions: { canViewPatients: true, canViewPayments: true, canAddPayments: true, canRequestPaymentCorrection: true },
  },
  mgr: {
    userId: MGR, role: "branch_manager", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "مدير بغداد",
    //  «طلب تصحيح المدفوعات» مضافٌ لهذا الملحق (كان canEditPayments/canDeletePayments حتى ترحيل ٢٠٨) — مديرُ الفرع
    //  طالبُ تصحيحٍ لا معتمِداً (القسم د وما بعده). لا تُغيِّران شيئاً في
    //  فحوص القسمين أ/ب أعلاه (لا تلمسان POST /api/payments إطلاقاً).
    permissions: { canViewPatients: true, canViewPayments: true, canAddPayments: true, canRequestPaymentCorrection: true },
  },
  recvOk: {
    userId: RECV_OK, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "ريام",
    permissions: { canViewPatients: true, canViewPayments: true, canAddPayments: true, canRequestPaymentCorrection: true },
  },
  //  **العَلَمُ مُطفَأٌ صراحةً** — لا مجرّد غياب. هذا هو الحسابُ الذي كان
  //  يمرّ من النقطة قبل هذا الإصلاح.
  recvDenied: {
    userId: RECV_DENIED, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "استقبالٌ محظور",
    permissions: { canViewPatients: true, canAddPayments: false },
  },
  //  استقبالُ الفرع الثاني — الدورُ يصحّ، النطاقُ لا.
  recvB2: {
    userId: RECV_B2, role: "reception", isAdmin: false, branchId: 2, accessibleBranches: [2],
    displayName: "استقبالُ الفرع الثاني",
    permissions: { canViewPatients: true, canViewPayments: true, canAddPayments: true, canRequestPaymentCorrection: true },
  },
  //  **جلسةٌ صحيحةٌ بلا `canAddPayments` إطلاقاً** — لا دورَ إداريّاً ولا
  //  علماً صريحاً. يثبت أن الدخول وحده لا يمنح شيئاً.
  //  **«تعديل المدفوعات» و«حذف المدفوعات» وحدهما** (§4.hh التكملة ٤ — ترحيل ٢٠٨): تقاعدا فلا يمنحان شيئاً — لا تعديلاً ولا حذفاً ولا جلسات.
  legacy: {
    userId: LEGACY, role: "branch_manager", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "مديرٌ بالمفتاحين القديمين",
    permissions: { canViewPatients: true, canViewPayments: true, canAddPayments: true, canEditPayments: true, canDeletePayments: true },
  },
  noPerm: {
    userId: NOPERM, role: "surveyor", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "مسّاحٌ بلا صلاحية",
    permissions: { canViewPatients: true },
  },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const { rows } = await pool.query(text, params);
  return rows as T[];
}
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64"),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const createdPatientIds: number[] = [];

async function mkPatient(label: string, branch: number, cost = 1_000_000): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO patients (name, phone, referral_source, age, height, weight,
       medical_condition, branch_id, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','172','78','ألم',$3,$4,'new')
     RETURNING id`,
    [`${MARK} ${label}`, MARK, branch, cost]);
  createdPatientIds.push(r[0].id);
  return r[0].id;
}

const pay = (patientId: number, branchId: number, session: any, amount = 10000) =>
  http("POST", "/api/payments", session, { patientId, branchId, amount });

const del = (id: number, session: any, reason: any = "طلب المالك") =>
  http("DELETE", `/api/patients/${id}`, session, { reason });

const paymentCount = async (patientId: number) => (await q<{ n: number }>(
  `SELECT count(*)::int n FROM payments WHERE patient_id=$1`, [patientId]))[0].n;

// ══ مساعداتُ الملحق — تصحيح الدفعات ═════════════════════════════════════

const patchPayment = (id: number, session: any, body: any) =>
  http("PATCH", `/api/payments/${id}`, session, body);
const patchSessionInfo = (id: number, session: any, body: any) =>
  http("PATCH", `/api/payments/${id}/session-info`, session, body);
const deletePaymentHttp = (id: number, session: any, reason: string) =>
  http("DELETE", `/api/payments/${id}`, session, { reason });
const approveCorrectionHttp = (id: number, session: any) =>
  http("POST", `/api/admin/payment-corrections/${id}/approve`, session, {});
const rejectCorrectionHttp = (id: number, session: any) =>
  http("POST", `/api/admin/payment-corrections/${id}/reject`, session, {});

/**
 * قيدٌ محاسبيٌّ صالحٌ (رأسٌ + سطران متوازنان) لدفعةٍ خام — يُستدعى من
 * `mkPaymentRaw` كي تبدأ الدفعةُ بنفس الحقيقة التي كانت ستحملها لو مرّت
 * بـ `POST /api/payments` الحقيقية (`createJournalForPayment`).
 */
async function mkJournalForPayment(paymentId: number, branchId: number, amount: number): Promise<void> {
  if (!(amount > 0)) return;
  const [cash] = await q<{ id: number }>(
    `SELECT id FROM chart_of_accounts WHERE branch_id=$1 AND account_type='asset' AND account_code LIKE '1111%' LIMIT 1`,
    [branchId]);
  const [rev] = await q<{ id: number }>(`SELECT id FROM chart_of_accounts WHERE account_code='4900' LIMIT 1`);
  const [entry] = await q<{ id: number }>(
    `INSERT INTO journal_entries (entry_number, entry_date, branch_id, description, source_type, source_id, total_amount, status)
     VALUES ($1, CURRENT_DATE, $2, 'قيدُ اختبار', 'payment', $3, $4, 'posted') RETURNING id`,
    [`JE-TEST-${paymentId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, branchId, paymentId, amount]);
  await q(
    `INSERT INTO journal_lines (entry_id, account_id, branch_id, debit, credit, line_order)
     VALUES ($1,$2,$3,$4,0,1)`, [entry.id, cash.id, branchId, amount]);
  await q(
    `INSERT INTO journal_lines (entry_id, account_id, branch_id, debit, credit, line_order)
     VALUES ($1,$2,$3,0,$4,2)`, [entry.id, rev.id, branchId, amount]);
}

/**
 * دفعةٌ خام تحت السيطرة الكاملة — لا عبر POST /api/payments. تحمل قيدها
 * المحاسبيّ الصحيح تلقائياً (`amount > 0`) تماماً كما لو مرّت بالنقطة
 * الحقيقية — فحوصُ عكس/إعادة بناء القيد تبدأ من حالةٍ واقعية.
 */
async function mkPaymentRaw(opts: {
  patientId: number; branchId: number; amount: number;
  paymentTreatmentType?: string | null; sessionCount?: number | null;
  notes?: string | null; isFreeSessions?: boolean; deviceEpisodeId?: number | null;
  caseId?: number | null; visitId?: number | null;
}): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type,
       session_count, notes, is_free_sessions, device_episode_id, case_id, visit_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [opts.patientId, opts.branchId, opts.amount, opts.paymentTreatmentType ?? null,
      opts.sessionCount ?? null, opts.notes ?? "دفعة اختبار", opts.isFreeSessions ?? false,
      opts.deviceEpisodeId ?? null, opts.caseId ?? null, opts.visitId ?? null]);
  await mkJournalForPayment(r[0].id, opts.branchId, opts.amount);
  return r[0].id;
}

/** حالةٌ + حلقةُ جهازٍ مسلَّمة، ودفعةٌ تخصّها — لاختبار حارس إسناد الجهاز. */
async function mkDeviceLinkedPayment(patientId: number, branchId: number, tag: string, amount = 50000) {
  const [c] = await q<{ id: number }>(
    `INSERT INTO patient_cases (patient_id, case_type) VALUES ($1,'prosthetic') RETURNING id`, [patientId]);
  const [ep] = await q<{ id: number }>(
    `INSERT INTO patient_device_episodes
       (patient_id, case_id, branch_id, sequence_number, status, agreed_cost, requested_item)
     VALUES ($1,$2,$3,1,'delivered',100000,'full_device') RETURNING id`,
    [patientId, c.id, branchId]);
  const paymentId = await mkPaymentRaw({
    patientId, branchId, amount, paymentTreatmentType: tag, deviceEpisodeId: ep.id, caseId: c.id,
  });
  return { paymentId, episodeId: ep.id, caseId: c.id };
}

async function getPayment(id: number) {
  const r = await q<any>(`SELECT * FROM payments WHERE id=$1`, [id]);
  return r[0] ?? null;
}
async function pendingFcrFor(paymentId: number) {
  const r = await q<any>(
    `SELECT * FROM financial_correction_requests WHERE target_type='payment' AND target_id=$1 AND status='pending'`,
    [paymentId]);
  return r[0] ?? null;
}
async function fcrCountFor(paymentId: number, status?: string) {
  const r = status
    ? await q<{ n: number }>(`SELECT count(*)::int n FROM financial_correction_requests WHERE target_type='payment' AND target_id=$1 AND status=$2`, [paymentId, status])
    : await q<{ n: number }>(`SELECT count(*)::int n FROM financial_correction_requests WHERE target_type='payment' AND target_id=$1`, [paymentId]);
  return r[0].n;
}
/** الصفُّ الكامل لطلب تصحيحٍ بمعرّفه — لقسم ض (الدمج). */
async function getFcr(id: number) {
  const r = await q<any>(`SELECT * FROM financial_correction_requests WHERE id=$1`, [id]);
  return r[0] ?? null;
}
/**
 * كلُّ قيود الدفعة — الأصليّ **وأيُّ عاكسٍ ولده**. العاكسُ يحمل
 * `source_type='reversal'` و`source_id = <رقم القيد الأصليّ>` — لا رقم
 * الدفعة (نفسُ عقد `reverseJournalEntryTx`/`reverseJournalEntry`
 * التاريخيّة) — فالبحث بخطوتين لا بشرطٍ واحد.
 */
async function journalFor(paymentId: number) {
  const direct = await q<any>(
    `SELECT * FROM journal_entries WHERE source_type='payment' AND source_id=$1`, [paymentId]);
  const ids = direct.map((d: any) => d.id);
  const reversals = ids.length > 0
    ? await q<any>(`SELECT * FROM journal_entries WHERE source_type='reversal' AND source_id = ANY($1::int[])`, [ids])
    : [];
  return [...direct, ...reversals].sort((a: any, b: any) => a.id - b.id);
}

/** زيارةٌ خام تحت السيطرة الكاملة — لا عبر POST /api/visits. */
async function mkVisitRaw(opts: {
  patientId: number; branchId: number; cost?: number | null; visitId?: number | null;
}): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO visits (patient_id, branch_id, details, notes, treatment_type, session_count, cost)
     VALUES ($1,$2,'تفصيل اختبار','ملاحظة اختبار','روبوت',3,$3) RETURNING id`,
    [opts.patientId, opts.branchId, opts.cost ?? 0]);
  return r[0].id;
}
async function getVisit(id: number) {
  const r = await q<any>(`SELECT * FROM visits WHERE id=$1`, [id]);
  return r[0] ?? null;
}
const patchVisit = (id: number, session: any, body: any) =>
  http("PATCH", `/api/visits/${id}`, session, body);
const deleteVisitHttp = (id: number, session: any) =>
  http("DELETE", `/api/visits/${id}`, session);

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  await q(`DELETE FROM journal_lines WHERE entry_id IN (
             SELECT id FROM journal_entries WHERE created_by = ANY(ARRAY[${USERS.join(",")}]))`);
  await q(`DELETE FROM journal_entries WHERE created_by = ANY(ARRAY[${USERS.join(",")}])`);
  //  **وقيودُ التبنّي** (قسم ظ١٢): يكتبها فتحُ القسم بلا فاعل (`created_by` فارغ) وسطورُها تشير إلى المريض.
  await q(`DELETE FROM journal_entries WHERE id IN (SELECT entry_id FROM journal_lines WHERE patient_id IN (${ids}))`);
  //  **كلُّ سطرِ تدقيقٍ كتبه مستخدمو الاختبار** — لا سطورَ المريض وحدها:
  //  إنشاءُ الدفعة يكتب `audit_log.user_id`، وFK يمنع حذف `system_users`
  //  ما دام سطرٌ يشير إليها.
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [USERS]);
  // طلباتُ التصحيح المالي (ترحيل ٠٧١) — قبل الدفعات (لا مفتاح بينهما، لكن
  // ترتيبٌ آمن)، وبعدها القفلُ الحقيقي: الحلقات قبل الحالات، والدفعات قبل
  // الحلقات (تشير الدفعةُ إلى الحلقة).
  await q(`DELETE FROM financial_correction_requests WHERE patient_id IN (${ids})`);
  //  **قسم ظ**: خططُ الأقساط (وتذكيراتُها تتبعها) قبل الأقسام.
  await q(`DELETE FROM installment_plans WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM visits WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_device_episodes WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM cost_entries WHERE patient_id IN (${ids})`);
  //  **قسم ض (الدمج)** يترك رمزَ المصدر اسماً بديلاً على الهدف
  //  (`aliasCodesOnMerge` داخل `mergePatients`) — فلا بدّ من إفراغه قبل
  //  حذف صفوف `patients`، وإلّا كسر مفتاحه الأجنبي. نفسُ نمط
  //  `component_sale.test.ts`: خطوةٌ مباشرة بالمعرّفات الحيّة، ثمّ كنسُ ما
  //  تبقّى يتيماً (لا داعي له هنا فعلياً، لكنّه شبكةُ أمانٍ رخيصة).
  await q(`DELETE FROM patient_code_aliases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
  await q(`DELETE FROM patient_code_aliases a
            WHERE NOT EXISTS (SELECT 1 FROM patients p WHERE p.id = a.patient_id)`);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO branches (id,name) VALUES (2,'فرعٌ آخر') ON CONFLICT DO NOTHING`);
  //  **صندوقُ الفرع كما يُنشئه الخادمُ الحقيقيّ** (كما في `case_closure.test.ts`): `seedChartOfAccounts`
  //  تُنادى عند كلّ إقلاع وتشتقّ صندوقاً لكلّ فرع، والفرعان هنا يُدرَجان بعد الترحيلات — فيُنادى الآن
  //  كي يجد `mkJournalForPayment` صندوقَ الفرع (`1111…`) على قاعدةٍ مبنيّةٍ من الصفر.
  await seedChartOfAccounts();
  // ══ الأعلامُ المخزَّنة صارت الحُجّةَ الحيّة (إصلاحٌ 2026-09-01) ══════════
  // المِعترِضةُ الجديدة في `routes.ts` تعيد بناء `branchSession.permissions`
  // من صفّ `system_users` الفعليّ على كل طلب — فلم يعد كافياً أن يحمل كائنُ
  // `S.xxx` أعلاه صلاحياتٍ في الهيدر وحده؛ يجب أن يطابقها العمودُ المخزَّن
  // فعلياً، وإلّا استبدلته المِعترِضةُ بالحقيقة المخزَّنة (الافتراضاتُ في
  // المخطّط: `can_add_payments` تُساوي `true` افتراضاً، فبقاؤها بلا تصريحٍ
  // هنا كان سيقلب سيناريو «الرفض» في القسم أ إلى نجاحٍ خاطئ).
  //  **وفروعُ الصفّ = فروعُ الجلسة** (§4.ar البند ٧): الفروعُ تُعاد من الصفّ مع كلّ طلبٍ كالصلاحيات.
  //  **وتصحيحُ الدفعة بـ«طلب تصحيح المدفوعات» وحده** (§4.hh التكملة ٤ — ترحيل ٢٠٨): العمودان القديمان يُكتبان هنا ليُثبت أنّهما لا يمنحان.
  for (const [id, role, name, branch, canAdd, canEdit, canDelete, canReq] of [
    [ADMIN, "admin", "المسؤول", 1, true, true, true, false],
    [MGR, "branch_manager", "مدير بغداد", 1, true, true, true, true],
    [RECV_OK, "reception", "ريام", 1, true, false, false, true],
    //  **العَلَمُ مُطفَأٌ صراحةً في القاعدة** — لا مجرّد غياب في الهيدر.
    [RECV_DENIED, "reception", "استقبالٌ محظور", 1, false, false, false, false],
    [RECV_B2, "reception", "استقبالُ الفرع الثاني", 2, true, false, false, true],
    //  **بلا أيّ عَلَمٍ ماليّ** — الدورُ نفسُه (مسّاح) لا يمنح شيئاً.
    [NOPERM, "surveyor", "مسّاحٌ بلا صلاحية", 1, false, false, false, false],
    //  **المفتاحان القديمان وحدهما** — لا يمنحان شيئاً بعد ترحيل ٢٠٨.
    [LEGACY, "branch_manager", "مديرٌ بالمفتاحين القديمين", 1, true, true, true, false],
  ] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
               can_view_patients, can_view_payments, can_add_payments, can_edit_payments, can_delete_payments, can_request_payment_correction)
             VALUES ($1,$2,'x',$4,$3,$5,jsonb_build_array($5::int),true,true,true,$6,$7,$8,$9)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role,
               display_name=EXCLUDED.display_name, is_active=true,
               branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               can_view_patients=true, can_view_payments=true, can_add_payments=EXCLUDED.can_add_payments,
               can_edit_payments=EXCLUDED.can_edit_payments, can_delete_payments=EXCLUDED.can_delete_payments,
               can_request_payment_correction=EXCLUDED.can_request_payment_correction`,
      [id, `pay_guard_u${id}`, role, name, branch, canAdd, canEdit, canDelete, canReq]);
  }
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h
      ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) }
      : {};
    next();
  });
  const realUse = app.use.bind(app);
  let skipped = 0;
  (app as any).use = (...args: any[]) => {
    if (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") { skipped++; return app; }
    return realUse(...(args as [any]));
  };
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    check(skipped === 1, "جدول النقاط الحقيقي مُركَّب", String(skipped));

    // ══ أ. الصلاحية — مَن يملك إضافة دفعة ═══════════════════════════════
    console.log("\n── أ. صلاحيةُ إضافة الدفعة ──");
    {
      const pid = await mkPatient("مريضُ الصلاحية", 1);

      const r1 = await pay(pid, 1, S.admin);
      same("أ١. المسؤولُ يمرّ دائماً", r1.status, 201);

      const r2 = await pay(pid, 1, S.mgr);
      same("أ٢. مديرُ الفرع يمرّ في فرعه", r2.status, 201);

      const r3 = await pay(pid, 1, S.recvOk);
      same("أ٣. استقبالٌ بـ`canAddPayments=true` يمرّ — المسارُ الافتراضيّ", r3.status, 201);

      const before4 = await paymentCount(pid);
      const r4 = await pay(pid, 1, S.recvDenied);
      same("أ٤. **استقبالٌ أُطفئ له العَلَمُ صراحةً ⟶ ٤٠٣**", r4.status, 403);
      same("أ٥. ورسالةٌ واضحة", r4.body?.message, "ليس لديك صلاحية لإضافة دفعات");
      same("أ٦. **ولا صفَّ دفعةٍ كُتب**", await paymentCount(pid), before4);

      const before7 = await paymentCount(pid);
      const r7 = await pay(pid, 1, S.noPerm);
      same("أ٧. **جلسةٌ صحيحةٌ بلا `canAddPayments` إطلاقاً ⟶ ٤٠٣**", r7.status, 403);
      same("أ٨. **الدخولُ وحده لا يكفي — ولا كتابة**", await paymentCount(pid), before7);
    }

    // ══ ب. نطاقُ الفرع ═══════════════════════════════════════════════════
    console.log("\n── ب. نطاقُ الفرع ──");
    {
      const pidBranch1 = await mkPatient("مريضُ الفرع الأول", 1);
      const pidBranch2 = await mkPatient("مريضُ الفرع الثاني", 2);

      const rCross = await pay(pidBranch2, 2, S.admin);
      same("ب١. **والمسؤولُ يحتفظ بسلطته عبر الفروع**", rCross.status, 201);

      const rMgrOut = await pay(pidBranch2, 2, S.mgr);
      same("ب٢. **ومديرُ الفرع خارج فرعه ⟶ ٤٠٣**", rMgrOut.status, 403);
      same("ب٣. رسالةٌ صريحة", rMgrOut.body?.message, "غير مصرح لك بهذا الفرع");

      const before4 = await paymentCount(pidBranch1);
      const r4 = await pay(pidBranch1, 1, S.recvB2);
      same("ب٤. **واستقبالُ فرعٍ آخر لا يستطيع تصنيع طلبٍ يعبر الفرع ⟶ ٤٠٣**", r4.status, 403);
      same("ب٥. **ولا كتابة**", await paymentCount(pidBranch1), before4);

      //  ══ **والفرعُ المرسَل من العميل لا سلطة له وحده** ══════════════════
      //  استقبالُ الفرع الأول يرسل دفعةً لمريضه هو، لكن بجسمٍ يحمل
      //  `branchId: 2` مزوَّراً — الطلبُ يمرّ (المريضُ والفرعُ الحقيقيّان
      //  ضمن نطاق صاحب الجلسة)، **لكنّ الصفَّ المكتوب يحمل فرع المريض
      //  الحقيقيّ لا الرقمَ المُرسَل**.
      const rSpoof = await pay(pidBranch1, 2 /* مزوَّر */, S.recvOk);
      same("ب٦. **وطلبٌ ببرانش مزوَّر ضمن نطاق المريض الحقيقيّ يمرّ**", rSpoof.status, 201);
      same("ب٧. **لكنّ الصفَّ المكتوب يحمل فرع المريض الحقيقيّ (١) لا المُرسَل (٢)**",
        rSpoof.body?.branchId, 1);
      const [writtenRow] = await q<{ branch_id: number }>(
        `SELECT branch_id FROM payments WHERE id=$1`, [rSpoof.body?.id]);
      same("ب٨. **ومطابَقٌ في القاعدة كذلك**", writtenRow?.branch_id, 1);
    }

    // ══ ج. حارسُ سلّة المرضى (٠٦٨) باقٍ كما هو ═══════════════════════════
    console.log("\n── ج. حارسُ سلّة المرضى ──");
    {
      const pid = await mkPatient("مريضٌ سيُحذف", 1);
      const delRes = await del(pid, S.admin, "اختبار حارس الدفعات");
      same("ج١. الحذفُ الناعم ينجح تمهيداً", delRes.status, 200);

      const before = await paymentCount(pid);
      const r = await pay(pid, 1, S.recvOk);
      same("ج٢. **ودفعةٌ لملفٍّ في السلّة تُرَدّ** — لا «غير موجود»", r.status, 409);
      same("ج٣. **ولا صفَّ دفعةٍ يُكتب على المحذوف**", await paymentCount(pid), before);
    }

    // ══ د. المباشر مقابل المحمي — الملاحظات وعددُ الجلسات فوريّان **للمسؤول وحده** (§4.hh التكملة ٤) ══
    console.log("\n── د. مباشرٌ مقابل محميّ — الملاحظات وعددُ الجلسات ──");
    {
      const pid = await mkPatient("مريضُ التصنيف المباشر", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 20000, notes: "قبل" });
      const journalBefore = await journalFor(paymentId);
      check(journalBefore.length === 1 && journalBefore[0].status === "posted",
        "د٠. تمهيد: القيدُ الأصليّ للدفعة قائم", JSON.stringify(journalBefore));

      const created = await pay(pid, 1, S.recvOk, 15000);
      same("د١. إنشاءُ دفعةٍ جديدة يبقى فورياً (٢٠١)", created.status, 201);

      //  ══ **غيرُ المسؤول: الملاحظةُ وعددُ الجلسات طلبٌ أيضاً** — مديرٌ كان أو استقبالاً (طلبُ المالك «باعتمادي حصرا») ══
      const rNoReason = await patchPayment(paymentId, S.mgr, { notes: "بعد" });
      same("د٢أ. **ملاحظةُ المدير بلا سبب ⟵ ٤٠٠** (طلبٌ يحتاج سبباً — لا تعديلٌ مباشر)", rNoReason.status, 400);
      const rMgrNotes = await patchPayment(paymentId, S.mgr, { notes: "بعد", reason: "تصحيح ملاحظة" });
      same("د٢ب. **ملاحظةُ المدير ⟵ ٢٠٢ طلب**", rMgrNotes.status, 202);
      same("د٢ج. **والملاحظةُ لم تتغيّر قبل الاعتماد**", (await getPayment(paymentId)).notes, "قبل");
      const fcrNotes = await pendingFcrFor(paymentId);
      check(!!fcrNotes && fcrNotes.requested_by === MGR, "د٢د. وطلبٌ معلَّقٌ باسم المدير", JSON.stringify(fcrNotes));
      if (fcrNotes) await rejectCorrectionHttp(fcrNotes.id, S.admin);
      const rRecvSess = await patchPayment(paymentId, S.recvOk, { sessionCount: 7, reason: "تصحيح جلسات" });
      same("د٢هـ. **عددُ جلسات الاستقبال ⟵ ٢٠٢ طلب**", rRecvSess.status, 202);
      same("د٢و. **والعددُ لم يتغيّر قبل الاعتماد**", (await getPayment(paymentId)).session_count, null);
      const fcrSess = await pendingFcrFor(paymentId);
      if (fcrSess) await rejectCorrectionHttp(fcrSess.id, S.admin);
      same("د٢ز. والقيدُ لم يُمَسّ بالطلبين", (await journalFor(paymentId)).length, 1);
      await q(`DELETE FROM financial_correction_requests WHERE target_type='payment' AND target_id = $1`, [paymentId]);

      const r2 = await patchPayment(paymentId, S.admin, { notes: "بعد" });
      same("د٢. تعديلُ المسؤول للملاحظات وحدها فوريّ (٢٠٠ لا ٢٠٢)", r2.status, 200);
      const afterNotes = await getPayment(paymentId);
      same("د٣. والملاحظةُ تغيّرت فعلاً", afterNotes.notes, "بعد");
      same("د٤. **ولا صفَّ تصحيحٍ نشأ**", await fcrCountFor(paymentId), 0);

      const r3 = await patchPayment(paymentId, S.admin, { sessionCount: 7 });
      same("د٥. تعديلُ المسؤول لعدد الجلسات وحده فوريّ", r3.status, 200);
      const afterSession = await getPayment(paymentId);
      same("د٦. والعددُ تغيّر فعلاً", afterSession.session_count, 7);
      same("د٧. **ولا صفَّ تصحيحٍ نشأ**", await fcrCountFor(paymentId), 0);
      const journalAfter = await journalFor(paymentId);
      same("د٨. **ولا إعادةَ بناء قيد** — نفسُ عدد القيود", journalAfter.length, 1);
      same("د٩. ونفسُ رقم القيد بعينه", journalAfter[0].id, journalBefore[0].id);
      same("د١٠. وحالتُه لا تزال posted", journalAfter[0].status, "posted");
    }

    // ══ هـ. تغييراتٌ محمية فردية — غيرُ المسؤول ⟶ ٢٠٢، وبلا تغيير ══════════
    console.log("\n── هـ. تغييراتٌ محمية فردية — ٢٠٢ وبلا تغيير حتى الاعتماد ──");
    {
      const pid = await mkPatient("مريضُ التغييرات المحمية", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 30000, paymentTreatmentType: "علاج طبيعي" });
      const before = await getPayment(paymentId);

      const rAmt = await patchPayment(paymentId, S.recvOk, { amount: 99999, reason: "تصحيح تجريبي" });
      same("هـ١. تغييرُ المبلغ من غير مسؤول ⟶ ٢٠٢", rAmt.status, 202);
      const afterAmt = await getPayment(paymentId);
      same("هـ٢. **والدفعةُ لم تتغيّر**", afterAmt.amount, before.amount);
      const fcrAmt = await pendingFcrFor(paymentId);
      check(!!fcrAmt, "هـ٣. **وطلبُ تصحيحٍ معلَّقٌ نشأ**");
      await rejectCorrectionHttp(fcrAmt.id, S.admin);

      const rDate = await patchPayment(paymentId, S.recvOk, { customDate: "2020-01-01", reason: "تصحيح تاريخ" });
      same("هـ٤. تغييرُ التاريخ الماليّ ⟶ ٢٠٢", rDate.status, 202);
      const afterDate = await getPayment(paymentId);
      same("هـ٥. **ويبقى التاريخُ غير مطبَّق**",
        new Date(afterDate.date).toISOString(), new Date(before.date).toISOString());
      const fcrDate = await pendingFcrFor(paymentId);
      check(!!fcrDate, "هـ٦. وطلبٌ معلَّقٌ للتاريخ نشأ");
      await rejectCorrectionHttp(fcrDate.id, S.admin);

      const rType = await patchPayment(paymentId, S.recvOk, { paymentTreatmentType: "أبر صينية", reason: "تصحيح نوع" });
      same("هـ٧. تغييرُ نوع العلاج المدفوع ⟶ ٢٠٢", rType.status, 202);
      const afterType = await getPayment(paymentId);
      same("هـ٨. **ويبقى النوعُ القديم**", afterType.payment_treatment_type, before.payment_treatment_type);
      const fcrType = await pendingFcrFor(paymentId);
      check(!!fcrType, "هـ٩. وطلبٌ معلَّقٌ للنوع نشأ");
      await rejectCorrectionHttp(fcrType.id, S.admin);

      const rFree = await patchPayment(paymentId, S.recvOk, { isFreeSessions: true, reason: "تصحيح علم" });
      same("هـ١٠. تغييرُ علم الجلسات المجانية ⟶ ٢٠٢", rFree.status, 202);
      const afterFree = await getPayment(paymentId);
      same("هـ١١. **ويبقى العلمُ كما كان**", afterFree.is_free_sessions, before.is_free_sessions);
      const fcrFree = await pendingFcrFor(paymentId);
      check(!!fcrFree, "هـ١٢. وطلبٌ معلَّقٌ للعلم نشأ");
      await rejectCorrectionHttp(fcrFree.id, S.admin);
    }

    // ══ و. الحذفُ من غير مسؤول ⟶ ٢٠٢، والدفعةُ باقية ═══════════════════════
    console.log("\n── و. حذفٌ من غير مسؤول ⟶ ٢٠٢، والدفعةُ باقية ──");
    {
      const pid = await mkPatient("مريضُ حذفٍ معلَّق", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 40000 });
      const rDel = await deletePaymentHttp(paymentId, S.recvOk, "حذفٌ تجريبي");
      same("و١. حذفٌ من غير مسؤول ⟶ ٢٠٢", rDel.status, 202);
      const still = await getPayment(paymentId);
      check(!!still, "و٢. **والدفعةُ ما تزال موجودة**");
      const fcr = await pendingFcrFor(paymentId);
      check(!!fcr && fcr.action === "delete", "و٣. وطلبُ حذفٍ معلَّقٌ نشأ بالفعل الصحيح", JSON.stringify(fcr));
      if (fcr) await rejectCorrectionHttp(fcr.id, S.admin);
    }

    // ══ و٢. «تعديل المدفوعات» و«حذف المدفوعات» تقاعدا — لا يمنحان شيئاً (§4.hh التكملة ٤ — ترحيل ٢٠٨) ══
    console.log("\n── و٢. المفتاحان القديمان وحدهما ⟵ ٤٠٣ في كلّ باب، ولا طلب ──");
    {
      const pid = await mkPatient("مريضُ المفتاحين القديمين", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 41000, notes: "قديم", sessionCount: 2 });
      const rN = await patchPayment(paymentId, S.legacy, { notes: "جديد", reason: "محاولة" });
      const rA = await patchPayment(paymentId, S.legacy, { amount: 42000, reason: "محاولة" });
      const rS = await patchSessionInfo(paymentId, S.legacy, { sessionCount: 4, reason: "محاولة" });
      const rD = await deletePaymentHttp(paymentId, S.legacy, "محاولة حذف");
      same("و٢١. **حاملُ «تعديل المدفوعات» و«حذف المدفوعات» وحدهما**: الملاحظة · المبلغ · الجلسات · الحذف ⟵ ٤٠٣ كلُّها",
        [rN.status, rA.status, rS.status, rD.status], [403, 403, 403, 403]);
      const after = await getPayment(paymentId);
      same("و٢٢. **والدفعةُ كما هي، ولا صفَّ طلب**", [after.notes, Number(after.amount), after.session_count, await fcrCountFor(paymentId)], ["قديم", 41000, 2, 0]);
    }

    // ══ ز. مديرُ الفرع طالبٌ لا معتمِدٌ أبداً ═══════════════════════════════
    console.log("\n── ز. مديرُ الفرع يقدّم طلباً ولا يعتمد ولا يرفض ──");
    {
      const pid = await mkPatient("مريضُ طلبِ المدير", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 25000 });
      const rMgr = await patchPayment(paymentId, S.mgr, { amount: 26000, reason: "طلب مدير" });
      same("ز١. مديرُ الفرع يقدّم طلباً (٢٠٢)", rMgr.status, 202);
      const fcr = await pendingFcrFor(paymentId);
      check(!!fcr, "ز٢. وطلبٌ معلَّقٌ نشأ");

      const rApprove = await approveCorrectionHttp(fcr.id, S.mgr);
      same("ز٣. **ومديرُ الفرع لا يستطيع الاعتماد ⟶ ٤٠٣**", rApprove.status, 403);
      const rReject = await rejectCorrectionHttp(fcr.id, S.mgr);
      same("ز٤. **ولا الرفض ⟶ ٤٠٣**", rReject.status, 403);

      const stillPending = await pendingFcrFor(paymentId);
      check(!!stillPending, "ز٥. والطلبُ يبقى معلَّقاً كما هو");
      await rejectCorrectionHttp(fcr.id, S.admin);
    }

    // ══ ح. عبورُ الفرع يُردّ ٤٠٣ بلا صفّ طلب ════════════════════════════════
    console.log("\n── ح. تعديلٌ/حذفٌ عابرٌ للفرع ⟶ ٤٠٣ بلا صفّ طلب ──");
    {
      const pid = await mkPatient("مريضُ فرعٍ آخر", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 33000 });

      const rEdit = await patchPayment(paymentId, S.recvB2, { amount: 34000, reason: "محاولة عبور" });
      same("ح١. تعديلٌ من استقبال الفرع الثاني على دفعة الفرع الأول ⟶ ٤٠٣", rEdit.status, 403);
      same("ح٢. **ولا صفَّ طلبٍ نشأ**", await fcrCountFor(paymentId), 0);
      const afterEdit = await getPayment(paymentId);
      same("ح٣. **والدفعةُ لم تتغيّر**", afterEdit.amount, 33000);

      const rDel = await deletePaymentHttp(paymentId, S.recvB2, "محاولة عبور حذف");
      same("ح٤. حذفٌ من استقبال الفرع الثاني على دفعة الفرع الأول ⟶ ٤٠٣", rDel.status, 403);
      same("ح٥. **ولا صفَّ طلبٍ نشأ من الحذف أيضاً**", await fcrCountFor(paymentId), 0);
      const stillThere = await getPayment(paymentId);
      check(!!stillThere, "ح٦. والدفعةُ ما تزال موجودة");
    }

    // ══ ط. طلبٌ معلَّقٌ ثانٍ على الدفعة نفسها ⟶ ٤٠٩ ═════════════════════════
    console.log("\n── ط. طلبٌ معلَّقٌ ثانٍ على الدفعة نفسها ⟶ ٤٠٩ ──");
    {
      const pid = await mkPatient("مريضُ الطلب المكرَّر", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 22000 });
      const r1 = await patchPayment(paymentId, S.recvOk, { amount: 23000, reason: "أوّل" });
      same("ط١. الطلبُ الأوّل ⟶ ٢٠٢", r1.status, 202);
      const r2 = await patchPayment(paymentId, S.recvOk, { amount: 24000, reason: "ثانٍ" });
      same("ط٢. **والطلبُ الثاني على نفس الدفعة ⟶ ٤٠٩**", r2.status, 409);
      same("ط٣. **وطلبٌ معلَّقٌ واحدٌ فقط**", await fcrCountFor(paymentId, "pending"), 1);
      const fcr = await pendingFcrFor(paymentId);
      if (fcr) await rejectCorrectionHttp(fcr.id, S.admin);
    }

    // ══ ي. المسؤولُ العامّ يصحّح مباشرةً بلا طلب ════════════════════════════
    console.log("\n── ي. المسؤولُ العامّ يصحّح مباشرةً بلا طلب ──");
    {
      const pid = await mkPatient("مريضُ التصحيح المباشر", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 12000 });
      const rAdmin = await patchPayment(paymentId, S.admin, { amount: 15000, reason: "تصحيح مباشر" });
      same("ي١. تصحيحٌ مباشرٌ من المسؤول ⟶ ٢٠٠ لا ٢٠٢", rAdmin.status, 200);
      const after = await getPayment(paymentId);
      same("ي٢. **والدفعةُ تغيّرت فوراً**", after.amount, 15000);
      same("ي٣. **ولا صفَّ طلبٍ نشأ إطلاقاً**", await fcrCountFor(paymentId), 0);
    }

    // ══ ك. الاعتمادُ يُطبَّق مرّةً واحدة ويعيد بناء القيد ═══════════════════
    console.log("\n── ك. الاعتمادُ يُطبَّق مرّةً واحدة ويعيد بناء القيد ──");
    {
      const pid = await mkPatient("مريضُ الاعتماد", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 10000, paymentTreatmentType: "علاج طبيعي" });
      const before = await getPayment(paymentId);
      const journalBefore = await journalFor(paymentId);
      same("ك٠. تمهيد: قيدٌ أصليٌّ واحد قائم", journalBefore.length, 1);

      const rReq = await patchPayment(paymentId, S.recvOk, {
        amount: 40000, customDate: "2026-02-02", paymentTreatmentType: "روبوت", isFreeSessions: false,
        reason: "تصحيحٌ شامل",
      });
      same("ك١. الطلبُ الشامل ⟶ ٢٠٢", rReq.status, 202);
      const fcr = await pendingFcrFor(paymentId);
      check(!!fcr, "ك٢. وطلبٌ معلَّقٌ نشأ");

      const rApprove = await approveCorrectionHttp(fcr.id, S.admin);
      same("ك٣. اعتمادُ المسؤول ⟶ ٢٠٠", rApprove.status, 200);
      const after = await getPayment(paymentId);
      same("ك٤. **المبلغُ صار النهائي**", after.amount, 40000);
      check(new Date(after.date).getTime() !== new Date(before.date).getTime(),
        "ك٥. **والتاريخُ الماليّ تغيّر فعلاً إلى المطلوب**");
      same("ك٦. **والنوعُ صار النهائي**", after.payment_treatment_type, "روبوت");

      // ثلاثةُ قيودٍ الآن: الأصليُّ (صار reversed) · عاكسُه (source_type=
      // 'reversal') · وقيدٌ جديد بالمبلغ النهائيّ (source_type='payment'
      // كالأصليّ، لكن بمعرّفٍ آخر) — «عكسٌ ثم تطبيقٌ ثم قيدٌ جديد» حرفياً.
      const journalAfter = await journalFor(paymentId);
      same("ك٧. **ثلاثةُ قيودٍ الآن**: الأصليُّ وعاكسُه والجديد", journalAfter.length, 3);
      const original = journalAfter.find((j: any) => j.id === journalBefore[0].id);
      same("ك٨. الأصليُّ صار reversed", original?.status, "reversed");
      const reversal = journalAfter.find((j: any) => j.source_type === "reversal");
      check(!!reversal, "ك٩. وقيدٌ عاكسٌ (source_type=reversal) نشأ");
      const fresh = journalAfter.find((j: any) => j.source_type === "payment" && j.id !== journalBefore[0].id);
      same("ك١٠. **والقيدُ الجديدُ posted**", fresh?.status, "posted");
      same("ك١١. **وبمبلغه النهائيّ**", fresh?.total_amount, 40000);

      const rApproveAgain = await approveCorrectionHttp(fcr.id, S.admin);
      same("ك١٢. **إعادةُ الاعتماد لا تُطبَّق مرّتين ⟶ ٤٠٩**", rApproveAgain.status, 409);
      const journalAfterAgain = await journalFor(paymentId);
      same("ك١٣. **وما تزال ثلاثةُ قيودٍ فقط** — لا كتابةَ رابعة", journalAfterAgain.length, 3);
    }

    // ══ ل. الرفضُ لا يغيّر الدفعة ولا القيد ══════════════════════════════════
    console.log("\n── ل. الرفضُ لا يغيّر الدفعة ولا القيد ──");
    {
      const pid = await mkPatient("مريضُ الرفض", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 18000 });
      const before = await getPayment(paymentId);
      const journalBefore = await journalFor(paymentId);

      const rReq = await patchPayment(paymentId, S.recvOk, { amount: 99000, reason: "طلبٌ سيُرفض" });
      same("ل١. الطلبُ ⟶ ٢٠٢", rReq.status, 202);
      const fcr = await pendingFcrFor(paymentId);

      const rReject = await rejectCorrectionHttp(fcr.id, S.admin);
      same("ل٢. الرفضُ ⟶ ٢٠٠", rReject.status, 200);
      const after = await getPayment(paymentId);
      same("ل٣. **والدفعةُ لم تتغيّر**", after.amount, before.amount);
      const journalAfter = await journalFor(paymentId);
      same("ل٤. **والقيدُ لم يتغيّر**", journalAfter.length, journalBefore.length);
      same("ل٥. وحالتُه كما كانت", journalAfter[0]?.status, journalBefore[0]?.status);

      const [row] = await q<any>(`SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr.id]);
      same("ل٦. وحالةُ الطلب صارت rejected", row.status, "rejected");
    }

    // ══ م. اعتمادٌ بائتٌ ⟶ ٤٠٩ بلا تغيير ═════════════════════════════════════
    console.log("\n── م. اعتمادٌ بائتٌ ⟶ ٤٠٩ بلا تغيير ──");
    {
      const pid = await mkPatient("مريضُ الاعتماد البائت", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 21000 });

      const rReq = await patchPayment(paymentId, S.recvOk, { amount: 21500, reason: "طلبٌ سيبيت" });
      same("م١. الطلبُ ⟶ ٢٠٢", rReq.status, 202);
      const fcr = await pendingFcrFor(paymentId);

      // تحرّكٌ مباشرٌ آخر من المسؤول على الدفعة نفسها بعد تقديم الطلب —
      // يجعل لقطتَه بائتة.
      const rAdminDirect = await patchPayment(paymentId, S.admin, { amount: 77777, reason: "تحرّكٌ آخر قبل الاعتماد" });
      same("م٢. تمهيد: تصحيحٌ مباشرٌ آخر نجح", rAdminDirect.status, 200);

      const rApprove = await approveCorrectionHttp(fcr.id, S.admin);
      same("م٣. **اعتمادُ الطلب البائت ⟶ ٤٠٩**", rApprove.status, 409);
      const after = await getPayment(paymentId);
      same("م٤. **والدفعةُ تبقى على قيمة التصحيح المباشر — لا قيمة الطلب البائت**", after.amount, 77777);
      const [row] = await q<any>(`SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr.id]);
      same("م٥. **وحالةُ الطلب تبقى pending**", row.status, "pending");
      await rejectCorrectionHttp(fcr.id, S.admin);
    }

    // ══ ن. إعادةُ وسمٍ متعارضة على دفعةٍ مرتبطةٍ بجهاز تُرفَض ═══════════════
    console.log("\n── ن. إعادةُ وسمٍ متعارضة على دفعةٍ مرتبطةٍ بجهاز تُرفَض ──");
    {
      const pid = await mkPatient("مريضُ دفعةِ جهاز", 1);
      const { paymentId } = await mkDeviceLinkedPayment(pid, 1, "أطراف صناعية");
      const before = await getPayment(paymentId);

      const rConflict = await patchPayment(paymentId, S.recvOk, {
        paymentTreatmentType: "مساند طبية", reason: "محاولةُ إعادة وسمٍ متعارضة",
      });
      same("ن١. إعادةُ الوسم إلى خدمةٍ أخرى ⟶ ٤٠٩", rConflict.status, 409);
      const after = await getPayment(paymentId);
      same("ن٢. **والوسمُ لم يتغيّر**", after.payment_treatment_type, before.payment_treatment_type);
      same("ن٣. **ولا صفَّ طلبٍ نشأ**", await fcrCountFor(paymentId), 0);
    }

    // ══ س. حذفُ المسؤول العام يعكس القيد ويحذف الدفعة ═══════════════════════
    console.log("\n── س. حذفُ المسؤول العام يعكس القيد ويحذف الدفعة ──");
    {
      const pid = await mkPatient("مريضُ حذفِ المسؤول", 1);
      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 16000 });
      const journalBefore = await journalFor(paymentId);
      same("س٠. تمهيد: قيدٌ أصليّ قائم", journalBefore.length, 1);

      const rDel = await deletePaymentHttp(paymentId, S.admin, "حذفٌ مباشرٌ من المسؤول");
      same("س١. حذفُ المسؤول العام ⟶ ٢٠٠ مباشرةً", rDel.status, 200);
      const gone = await getPayment(paymentId);
      check(!gone, "س٢. **والدفعةُ حُذفت فعلاً**");
      const journalAfter = await journalFor(paymentId);
      const original = journalAfter.find((j: any) => j.id === journalBefore[0].id);
      same("س٣. **والقيدُ الأصليّ عُكس (reversed)**", original?.status, "reversed");
      check(journalAfter.length === 2, "س٤. وقيدٌ عاكسٌ جديد نشأ", String(journalAfter.length));
    }

    // ══ ع. حذفُ الزيارة عمليٌّ صرف — بلا أثرٍ ماليّ إطلاقاً ══════════════════
    console.log("\n── ع. حذفُ الزيارة عمليٌّ صرف — بلا أثرٍ ماليّ إطلاقاً ──");
    {
      const pid1 = await mkPatient("مريضُ زيارةٍ حديثة", 1);
      const visitId1 = await mkVisitRaw({ patientId: pid1, branchId: 1, cost: 0 });
      const patientBefore1 = await q<any>(`SELECT total_cost FROM patients WHERE id=$1`, [pid1]);
      const rDel1 = await deleteVisitHttp(visitId1, S.admin);
      same("ع١. حذفُ زيارةٍ حديثةٍ بكلفة صفر ⟶ ٢٠٠", rDel1.status, 200);
      const visitAfter1 = await getVisit(visitId1);
      check(!!visitAfter1?.deleted_at, "ع٢. **والزيارةُ حُذفت ناعماً (deleted_at)**");
      const patientAfter1 = await q<any>(`SELECT total_cost FROM patients WHERE id=$1`, [pid1]);
      same("ع٣. **وكلفةُ المريض لم تتغيّر**", patientAfter1[0].total_cost, patientBefore1[0].total_cost);

      const pid2 = await mkPatient("مريضُ زيارةٍ تاريخية", 1);
      const visitId2 = await mkVisitRaw({ patientId: pid2, branchId: 1, cost: 50000 });
      const paymentId2 = await mkPaymentRaw({
        patientId: pid2, branchId: 1, amount: 50000, notes: "دفعة زيارة", visitId: visitId2,
      });
      await q(`UPDATE patients SET total_cost = total_cost + 50000 WHERE id = $1`, [pid2]);
      const [costEntry] = await q<{ id: number }>(
        `INSERT INTO cost_entries (patient_id, branch_id, amount, source) VALUES ($1,$2,50000,'visit') RETURNING id`,
        [pid2, 1]);
      // ملحوظة: `mkPaymentRaw` أعلاه أنشأ قيداً محاسبياً واحداً بالفعل
      // لهذه الدفعة (amount=50000>0) — نفسُ الحقيقة التي كان سيحملها لو
      // مرّ بمسار «دفعة زيارة» الحقيقيّ قبل تصحيح ٤.ي.

      const patientBefore2 = await q<any>(`SELECT total_cost FROM patients WHERE id=$1`, [pid2]);
      const paymentBefore2 = await getPayment(paymentId2);
      const costEntryBefore = await q<any>(`SELECT * FROM cost_entries WHERE id=$1`, [costEntry.id]);
      const journalBefore2 = await journalFor(paymentId2);

      const rDel2 = await deleteVisitHttp(visitId2, S.admin);
      same("ع٤. حذفُ زيارةٍ تاريخيةٍ بكلفةٍ موجبة ودفعةٍ مرتبطة ⟶ ٢٠٠", rDel2.status, 200);
      const visitAfter2 = await getVisit(visitId2);
      check(!!visitAfter2?.deleted_at, "ع٥. **والزيارةُ حُذفت ناعماً**");

      const patientAfter2 = await q<any>(`SELECT total_cost FROM patients WHERE id=$1`, [pid2]);
      same("ع٦. **وكلفةُ المريض بايتاً بايت كما كانت**", patientAfter2[0].total_cost, patientBefore2[0].total_cost);
      const paymentAfter2 = await getPayment(paymentId2);
      check(!!paymentAfter2, "ع٧. ولم تُحذف الدفعةُ إطلاقاً");
      same("ع٨. **والدفعةُ بايتاً بايت كما كانت**", paymentAfter2?.amount, paymentBefore2.amount);
      const costEntryAfter = await q<any>(`SELECT * FROM cost_entries WHERE id=$1`, [costEntry.id]);
      check(!!costEntryAfter[0], "ع٩. ولم يُحذف قيدُ الكلفة");
      same("ع١٠. **وقيدُ الكلفة بايتاً بايت كما كان**", costEntryAfter[0]?.amount, costEntryBefore[0]?.amount);
      const journalAfter2 = await journalFor(paymentId2);
      same("ع١١. **والقيدُ المحاسبيّ بايتاً بايت — نفسُ الحالة**", journalAfter2[0]?.status, journalBefore2[0]?.status);
      same("ع١٢. ونفسُ المبلغ", journalAfter2[0]?.total_amount, journalBefore2[0]?.total_amount);
    }

    // ══ ف. الكلفةُ غيرُ قابلةٍ للتغيير من محرّر الزيارة ═════════════════════
    console.log("\n── ف. الكلفةُ غيرُ قابلةٍ للتغيير من محرّر الزيارة ──");
    {
      const pid = await mkPatient("مريضُ كلفةٍ محمية", 1);
      const visitId = await mkVisitRaw({ patientId: pid, branchId: 1, cost: 30000 });
      const before = await getVisit(visitId);

      const rChange = await patchVisit(visitId, S.admin, { cost: 99999, details: "محاولة" });
      same("ف١. **محاولةُ تغيير الكلفة تُرَدّ قبل أيّ كتابة ⟶ ٤٠٠**", rChange.status, 400);
      const after1 = await getVisit(visitId);
      same("ف٢. **والزيارةُ لم تتغيّر إطلاقاً (حتى التفاصيل)**", after1.details, before.details);
      same("ف٣. والكلفةُ بقيت كما هي", after1.cost, before.cost);

      const rSame = await patchVisit(visitId, S.admin, { cost: 30000, details: "تعديلٌ مقبول" });
      same("ف٤. إعادةُ إرسال الكلفة نفسِها تمرّ (٢٠٠)", rSame.status, 200);
      const after2 = await getVisit(visitId);
      same("ف٥. والتفاصيلُ تحدّثت", after2.details, "تعديلٌ مقبول");
      same("ف٦. والكلفةُ ما تزال كما كانت", after2.cost, 30000);
    }

    // ══ ص. عقدُ الشاشة — قراءةٌ نصّية بلا خادم ═══════════════════════════════
    console.log("\n── ص. عقدُ الشاشة (قراءةٌ نصّية) ──");
    {
      const patientDetailsSrc = readFileSync(
        join(__dirname, "..", "client/src/pages/PatientDetails.tsx"), "utf8");
      const usePatientsSrc = readFileSync(
        join(__dirname, "..", "client/src/hooks/use-patients.ts"), "utf8");

      check(/سبب التصحيح/.test(patientDetailsSrc),
        "ص١. نافذةُ تعديل الدفعة تحمل تسمية «سبب التصحيح»");
      check(/paymentEditTouchesProtected/.test(patientDetailsSrc),
        "ص٢. وتشتقّ حقلاً محمياً فعلاً محلياً قبل إظهار/إلزام السبب");
      check(/res\.status === 202/.test(patientDetailsSrc) && /res\.status === 202/.test(usePatientsSrc),
        "ص٣. نافذةُ تعديل الدفعة وخطّافُ حذفها يميّزان استجابة ٢٠٢ عن النجاح المباشر");
      check(/سبب الحذف/.test(patientDetailsSrc),
        "ص٤. نافذةُ تأكيد حذف الدفعة تطلب سبباً");
      check(/إرسال الطلب/.test(patientDetailsSrc) && /أُرسل طلبُ حذف الدفعة/.test(usePatientsSrc),
        "ص٥. تسميةٌ صريحة لإرسال طلب حذفٍ (لا حذفٍ فوري) لغير المسؤول");
      check(!/سيتم حذف هذه الزيارة نهائياً ولا يمكن استرجاعها/.test(patientDetailsSrc),
        "ص٦. **زالت صياغةُ حذف الزيارة القديمة المضلِّلة من الشاشة**");
      check(/لا تُحذفان ولا تُعدَّلان/.test(patientDetailsSrc),
        "ص٧. **ونصُّ تأكيد حذف الزيارة الجديد يقول صراحةً إنّ الكلفة والدفعات لا تتغيّران**");
      check(!/وسُحبت كلفتها ودفعتها إن وُجدتا/.test(usePatientsSrc),
        "ص٨. **وتوستُ نجاح حذف الزيارة القديم (يدّعي سحب المال) اختفى**");
      check(/الكلفة والدفعات المرتبطة بها لم تتغيّر/.test(usePatientsSrc),
        "ص٩. **والتوستُ الجديد يقول صراحةً إنّ المال لم يتغيّر**");
    }

    // ══ ق. session-info — عمليّةٌ صرفة، عددُ الجلسات وحده ═══════════════════
    // متابعةُ تحكّم تصحيح الدفعات، القسم أ: إغلاقُ ثغرة إعادة الوسم القديمة.
    console.log("\n── ق. session-info لا يعيد وسم دفعةٍ بعد اليوم ──");
    {
      const pid = await mkPatient("مريضُ session-info", 1);
      const paymentId = await mkPaymentRaw({
        patientId: pid, branchId: 1, amount: 17000, paymentTreatmentType: "علاج طبيعي", sessionCount: 3,
      });
      const journalBefore = await journalFor(paymentId);
      same("ق٠. تمهيد: قيدٌ أصليّ واحد قائم", journalBefore.length, 1);

      // ١. تعديلُ عددِ الجلسات وحده — لا يمسّ paymentTreatmentType إطلاقاً،
      // حتى وهو غائبٌ تماماً عن الطلب.
      //  **مديرُ الفرع: عددُ الجلسات طلبٌ لا تعديلٌ مباشر** (§4.hh التكملة ٤) — والمسؤولُ وحده مباشرةً.
      const rMgr = await patchSessionInfo(paymentId, S.mgr, { sessionCount: 5, reason: "تصحيح جلسات" });
      same("ق٠أ. **عددُ جلسات المدير من session-info ⟵ ٢٠٢ طلب**", rMgr.status, 202);
      same("ق٠ب. **ولا يتغيّر العددُ قبل الاعتماد**", (await getPayment(paymentId)).session_count, 3);
      const fcrMgr = await pendingFcrFor(paymentId);
      check(!!fcrMgr && fcrMgr.requested_by === MGR, "ق٠ج. وطلبٌ معلَّقٌ باسمه");
      if (fcrMgr) await rejectCorrectionHttp(fcrMgr.id, S.admin);
      await q(`DELETE FROM financial_correction_requests WHERE target_type='payment' AND target_id = $1`, [paymentId]);
      const r1 = await patchSessionInfo(paymentId, S.admin, { sessionCount: 5 });
      same("ق١. sessionCount وحده من المسؤول ⟶ ٢٠٠", r1.status, 200);
      const after1 = await getPayment(paymentId);
      same("ق٢. **ونوعُ العلاج المدفوع بقي كما كان بالضبط**", after1.payment_treatment_type, "علاج طبيعي");
      same("ق٣. وعددُ الجلسات صار الجديد", after1.session_count, 5);

      // ٢. ولا صفَّ تصحيحٍ، ولا إعادةَ بناء قيد.
      same("ق٤. **ولا صفَّ تصحيحٍ نشأ**", await fcrCountFor(paymentId), 0);
      const journalAfter1 = await journalFor(paymentId);
      same("ق٥. **ولا إعادةَ بناء قيد** — نفسُ عدد القيود", journalAfter1.length, 1);
      same("ق٦. ونفسُ رقم القيد بعينه", journalAfter1[0].id, journalBefore[0].id);

      // ٣. قيمةٌ تتطابق مع المخزَّن بعد التطبيع (مسافاتٌ زائدة) — تُتجاهَل
      // بصمتٍ، لا تُرفَض ولا تُكتب.
      const r2 = await patchSessionInfo(paymentId, S.admin, { sessionCount: 6, paymentTreatmentType: "  علاج طبيعي  " });
      same("ق٧. قيمةٌ مطابقةٌ بعد التطبيع تمرّ (٢٠٠ لا ٤٠٠)", r2.status, 200);
      const after2 = await getPayment(paymentId);
      same("ق٨. **والنوعُ يبقى بحرفه المخزَّن — لا النسخة ذات المسافات**", after2.payment_treatment_type, "علاج طبيعي");
      same("ق٩. وعددُ الجلسات تحدّث", after2.session_count, 6);

      // ٤. تغييرٌ فعليّ ⟶ يُرَدّ قبل أيّ كتابة.
      const r3 = await patchSessionInfo(paymentId, S.admin, { sessionCount: 9, paymentTreatmentType: "أبر صينية" });
      same("ق١٠. **تغييرٌ فعليّ في نوع العلاج المدفوع ⟶ ٤٠٠**", r3.status, 400);
      const after3 = await getPayment(paymentId);
      same("ق١١. **ولا كتابةَ إطلاقاً — حتى عددُ الجلسات لم يتغيّر**", after3.session_count, 6);
      same("ق١٢. والنوعُ بقي كما كان", after3.payment_treatment_type, "علاج طبيعي");
      same("ق١٣. **ولا صفَّ تصحيحٍ من هذه المحاولة أيضاً**", await fcrCountFor(paymentId), 0);
    }

    // ══ ر. تصحيحٌ مباشرٌ من المسؤول لنوعٍ محميّ — caseId صحيحٌ ذرّياً ═══════
    console.log("\n── ر. تصحيحٌ مباشرٌ من المسؤول لنوعٍ محميّ — caseId صحيحٌ ذرّياً ──");
    {
      const pid = await mkPatient("مريضُ إعادة الإسناد المباشرة", 1);
      const [physioCase] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type) VALUES ($1,'physiotherapy') RETURNING id`, [pid]);
      const [prostheticCase] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type) VALUES ($1,'prosthetic') RETURNING id`, [pid]);
      const paymentId = await mkPaymentRaw({
        patientId: pid, branchId: 1, amount: 24000, paymentTreatmentType: "علاج طبيعي", caseId: physioCase.id,
      });
      const before = await getPayment(paymentId);
      same("ر٠. تمهيد: الدفعةُ على حالة العلاج الطبيعي", before.case_id, physioCase.id);

      const rAdmin = await patchPayment(paymentId, S.admin, {
        paymentTreatmentType: "أطراف صناعية", reason: "تصحيحُ وسمٍ إداريّ مباشر",
      });
      same("ر١. تصحيحٌ مباشرٌ للنوع ⟶ ٢٠٠", rAdmin.status, 200);
      // **بلا انتظار ولا إعادة محاولة** — إن لم يكن caseId صحيحاً فوراً هنا
      // فإعادةُ الإسناد لم تعد صارمةً/ذرّيةً كما تطلب المهمّة.
      const after = await getPayment(paymentId);
      same("ر٢. **والنوعُ صار النهائي**", after.payment_treatment_type, "أطراف صناعية");
      same("ر٣. **و`caseId` صار حالةَ الأطراف الصناعية فوراً — لا الفيزيو ولا NULL**",
        after.case_id, prostheticCase.id);
    }

    // ══ ش. اعتمادُ تصحيحٍ لنوعٍ محميّ — caseId صحيحٌ ذرّياً كذلك ═══════════
    console.log("\n── ش. اعتمادُ تصحيحٍ لنوعٍ محميّ — caseId صحيحٌ ذرّياً كذلك ──");
    {
      const pid = await mkPatient("مريضُ إعادة الإسناد بالاعتماد", 1);
      const [physioCase] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type) VALUES ($1,'physiotherapy') RETURNING id`, [pid]);
      const [supportCase] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type) VALUES ($1,'medical_support') RETURNING id`, [pid]);
      const paymentId = await mkPaymentRaw({
        patientId: pid, branchId: 1, amount: 19000, paymentTreatmentType: "علاج طبيعي", caseId: physioCase.id,
      });

      const rReq = await patchPayment(paymentId, S.recvOk, {
        paymentTreatmentType: "مساند طبية", reason: "طلبُ تصحيح وسمٍ",
      });
      same("ش١. طلبُ تصحيح النوع ⟶ ٢٠٢", rReq.status, 202);
      const fcr = await pendingFcrFor(paymentId);
      check(!!fcr, "ش٢. وطلبٌ معلَّقٌ نشأ");
      const beforeApprove = await getPayment(paymentId);
      same("ش٣. **وقبل الاعتماد لا شيء تغيّر — لا النوع ولا caseId**",
        JSON.stringify([beforeApprove.payment_treatment_type, beforeApprove.case_id]),
        JSON.stringify(["علاج طبيعي", physioCase.id]));

      const rApprove = await approveCorrectionHttp(fcr.id, S.admin);
      same("ش٤. الاعتمادُ ⟶ ٢٠٠", rApprove.status, 200);
      const after = await getPayment(paymentId);
      same("ش٥. **والنوعُ صار النهائي**", after.payment_treatment_type, "مساند طبية");
      same("ش٦. **و`caseId` صار حالةَ المساند الطبية فوراً بعد الاعتماد ذاتِه**",
        after.case_id, supportCase.id);
    }

    // ══ ت. عقدُ الملفّ — لا إعادةَ إسنادٍ بعديّةٍ، وisFreeSessions صريحٌ دائماً ═
    console.log("\n── ت. عقدُ الملفّ (قراءةٌ نصّية) ──");
    {
      const correctionStoreSrc = readFileSync(
        join(__dirname, "payments", "correction_store.ts"), "utf8");
      check(!/reattachIfTagChanged/.test(correctionStoreSrc),
        "ت١. **زال المسارُ البعديّ `reattachIfTagChanged` من الملفّ كليةً**");
      check(/reattachPaymentCase\(before\.id, before\.patientId, changed\.paymentTreatmentType, tx\)/.test(correctionStoreSrc),
        "ت٢. **وإعادةُ الإسناد تُنادى داخل `applyCorrectionWriteTx` بتمرير `tx` صراحةً**");

      const patientDetailsSrc = readFileSync(
        join(__dirname, "..", "client/src/pages/PatientDetails.tsx"), "utf8");
      check(!/editPaymentFreeSessions \|\| undefined/.test(patientDetailsSrc),
        "ت٣. **زال النمطُ القديم `editPaymentFreeSessions || undefined` الذي كان يُسقط false**");
      check(/isFreeSessions: editPaymentFreeSessions,/.test(patientDetailsSrc),
        "ت٤. **وصار يُرسَل بوليانَ الحالة صراحةً — true أو false على حدٍّ سواء**");
    }

    // ══ ث. إثراءُ نموذج قراءة قائمة التصحيح — GET /api/admin/payment-corrections
    // ═══════════════════════════════════════════════════════════════════════
    // متابعةٌ ثالثة إلى تحكّم تصحيح الدفعات (2026-08-30): قراءةٌ فقط، بلا
    // أثرٍ على الإنشاء أو الاعتماد أو الرفض أو القيد أو الصلاحيات.
    console.log("\n── ث. إثراءُ نموذج قراءة قائمة التصحيح ──");
    {
      const pid = await mkPatient("مريضُ إثراء القائمة", 1);
      const [patientRow] = await q<{ patient_code: string; name: string }>(
        `SELECT patient_code, name FROM patients WHERE id=$1`, [pid]);
      const [branchRow] = await q<{ name: string }>(`SELECT name FROM branches WHERE id=1`);

      const paymentId = await mkPaymentRaw({ patientId: pid, branchId: 1, amount: 30000 });
      const rReq = await patchPayment(paymentId, S.recvOk, {
        amount: 45000, reason: "تصحيحُ مبلغٍ لاختبار إثراء القائمة",
      });
      same("ث١. طلبُ التصحيح ⟶ ٢٠٢", rReq.status, 202);
      const fcr = await pendingFcrFor(paymentId);
      check(!!fcr, "ث٢. وطلبٌ معلَّقٌ نشأ");

      const rList = await http("GET", "/api/admin/payment-corrections?status=pending", S.admin);
      same("ث٣. القائمةُ للمسؤول العام ⟶ ٢٠٠", rList.status, 200);
      const row = Array.isArray(rList.body) ? rList.body.find((r: any) => r.id === fcr.id) : null;
      check(!!row, "ث٤. والصفُّ المعلَّق موجودٌ في القائمة المفلترة بالحالة");

      same("ث٥. **اسمُ المريض من القاعدة (patients عبر patient_id)**", row.patientName, patientRow.name);
      same("ث٦. **ورمزُ المريض من القاعدة**", row.patientCode, patientRow.patient_code);
      same("ث٧. **واسمُ الفرع من القاعدة (branches عبر branch_id)**", row.branchName, branchRow.name);
      same("ث٨. **currentPaymentExists = true**", row.currentPaymentExists, true);
      same("ث٩. **currentAmount لا يزال المبلغَ المخزَّن — الطلبُ لم يُطبَّق بعد**",
        row.currentAmount, 30000);
      check(!!row.beforeSnapshot && row.beforeSnapshot.amount === 30000,
        "ث١٠. **beforeSnapshot لا يزال يحمل القيمةَ الأصلية كما سُجِّلت**",
        JSON.stringify(row.beforeSnapshot));
      check(!!row.requestedPatch && row.requestedPatch.amount === 45000,
        "ث١١. **requestedPatch لا يزال يحمل القيمةَ المطلوبة كما سُجِّلت**",
        JSON.stringify(row.requestedPatch));

      const rNonAdmin = await http("GET", "/api/admin/payment-corrections?status=pending", S.mgr);
      same("ث١٢. **غيرُ المسؤول العام ما يزال يُردّ ٤٠٣ من نقطة القائمة**", rNonAdmin.status, 403);

      // تنظيف — لا يبقى الطلبُ معلَّقاً بعد الاختبار.
      await rejectCorrectionHttp(fcr.id, S.admin);
    }

    // ══ خ. صفحةُ طلبات تصحيح الدفعات — عقدُ نموذج القراءة ═══════════════════
    // متابعةٌ رابعة (2026-08-30): عقدُ شاشةٍ نصّيّ لنموذج القراءة.
    // **تصحيحٌ لاحقٌ في اليوم نفسه (قسم ذ)**: كانت خ١٠/خ١٢ تثبتان عمداً غيابَ
    // POST وuseMutation وعنصر الشريط الجانبيّ — تلك كانت حدودَ تلك الجولة
    // بالضبط، لا خطأً. المتابعةُ الخامسة (قسم ذ) أضافت الاعتمادَ والرفضَ
    // والشارةَ كما طُلب، فصار إبقاءُ الفحصين القديمين كذباً يفشل حتماً —
    // عُدِّلا هنا ليطابقا الواقعَ الجديد، والفحصُ التفصيليّ الكامل في قسم ذ.
    console.log("\n── خ. صفحةُ طلبات تصحيح الدفعات (عقدٌ نصّيّ) ──");
    {
      const pageSrc = readFileSync(
        join(__dirname, "..", "client/src/pages/PaymentCorrections.tsx"), "utf8");
      const appSrc = readFileSync(join(__dirname, "..", "client/src/App.tsx"), "utf8");
      const sidebarSrc = readFileSync(
        join(__dirname, "..", "client/src/components/Sidebar.tsx"), "utf8");

      // ١. الملفُّ موجودٌ ويُقرأ فعلاً — readFileSync أعلاه كانت سترمي لو غاب.
      check(pageSrc.length > 0, "خ١. PaymentCorrections.tsx موجودٌ ويُقرأ");

      // ٢. تجلب نقطة القائمة الحقيقية بعينها — والمعلَّقُ ما تفتح عليه، ومعه تاريخُ المعتمَد والمرفوض (§4.ci).
      check(/\/api\/admin\/payment-corrections\?status=\$\{status\}/.test(pageSrc)
        && /useState<CorrectionStatus>\("pending"\)/.test(pageSrc)
        && /key: "approved"/.test(pageSrc) && /key: "rejected"/.test(pageSrc),
        "خ٢. **تجلب `GET /api/admin/payment-corrections?status=…` بعينها — تفتح على المعلَّق، ومعه المعتمَد والمرفوض**");

      // ٣. تعرض الحقول المُثراة السبعة المطلوبة صراحةً.
      check(/patientName/.test(pageSrc), "خ٣. تعرض patientName");
      check(/patientCode/.test(pageSrc), "خ٤. تعرض patientCode");
      check(/branchName/.test(pageSrc), "خ٥. تعرض branchName");
      check(/\breason\b/.test(pageSrc), "خ٦. تعرض reason");
      check(/beforeSnapshot/.test(pageSrc), "خ٧. تعرض beforeSnapshot");
      check(/requestedPatch/.test(pageSrc), "خ٨. تعرض requestedPatch");
      check(/currentPaymentExists/.test(pageSrc), "خ٩. تعرض currentPaymentExists");

      // ٤. الاعتمادُ والرفضُ صارا حقيقيّين (قسم ذ) — الفحصُ القديم كان يثبت
      // غيابَهما؛ استُبدل بإثبات حضورهما بالشكل الصحيح (تفصيلٌ كاملٌ في ذ).
      check(/useMutation/.test(pageSrc),
        "خ١٠. **صار فيها useMutation للقرار — لم تعد صفحةَ عرضٍ فقط (تفصيلٌ في قسم ذ)**");

      // ٥. App.tsx يسجّل المسار ومكوّنه.
      check(/PaymentCorrections/.test(appSrc) && /\/payment-corrections/.test(appSrc),
        "خ١١. **App.tsx يسجّل `/payment-corrections` ومكوّن `PaymentCorrections`**");

      // ٦. عنصرُ الشريط الجانبيّ صار موجوداً (قسم ذ) — الفحصُ القديم كان
      // يثبت غيابَه؛ استُبدل بإثبات حضوره (تفصيلٌ كاملٌ في قسم ذ).
      check(/payment-corrections/.test(sidebarSrc),
        "خ١٢. **وSidebar.tsx صار يذكر `/payment-corrections` — عنصرٌ أُضيف (تفصيلٌ في قسم ذ)**");
    }

    // ══ ذ. إكمالُ واجهة طابور تصحيح الدفعات — اعتمادٌ ورفضٌ فعليّان ═══════
    // متابعةٌ خامسة (2026-08-30 — «COMPLETE PAYMENT CORRECTION QUEUE UI»):
    // الصفحةُ لم تعد عرضاً فقط، والشريطُ الجانبيّ يحمل عنصراً وشارةً. لا
    // منطقَ قرارٍ جديد على الخادم — البابان القائمان `…/approve` و`…/reject`
    // (`server/payments/correction_routes.ts`) وحدهما، بلا تعديلٍ عليهما.
    console.log("\n── ذ. اعتمادٌ ورفضٌ فعليّان — إكمالُ واجهة الطابور ──");
    {
      // ١) اعتمادٌ حقيقيّ عبر نقطة `POST …/approve` القائمة — يُطبِّق التصحيح.
      const pid1 = await mkPatient("مريضُ اعتمادٍ حقيقي", 1);
      const paymentId1 = await mkPaymentRaw({ patientId: pid1, branchId: 1, amount: 40000 });
      const rReq1 = await patchPayment(paymentId1, S.recvOk, { amount: 55000, reason: "اختبار الاعتماد الحيّ" });
      same("ذ١. طلبُ تصحيحٍ ⟶ ٢٠٢", rReq1.status, 202);
      const fcr1 = await pendingFcrFor(paymentId1);
      check(!!fcr1, "ذ٢. وطلبٌ معلَّقٌ نشأ");

      const rApprove1 = await approveCorrectionHttp(fcr1.id, S.admin);
      same("ذ٣. **نقطةُ الاعتماد الحقيقية `POST …/approve` تُستعمَل وتنجح (٢٠٠)**", rApprove1.status, 200);
      const afterApprove1 = await getPayment(paymentId1);
      same("ذ٤. **والمبلغُ طُبِّق فعلاً على الدفعة**", afterApprove1.amount, 55000);
      const statusAfterApprove1 = (await q<{ status: string }>(
        `SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr1.id]))[0].status;
      same("ذ٥. **وحالةُ الطلب صارت approved**", statusAfterApprove1, "approved");

      // ٢) رفضٌ حقيقيّ عبر نقطة `POST …/reject` القائمة — لا يغيّر الدفعة.
      const pid2 = await mkPatient("مريضُ رفضٍ حقيقي", 1);
      const paymentId2 = await mkPaymentRaw({ patientId: pid2, branchId: 1, amount: 60000 });
      const rReq2 = await patchPayment(paymentId2, S.recvOk, { amount: 70000, reason: "اختبار الرفض الحيّ" });
      const fcr2 = await pendingFcrFor(paymentId2);
      check(!!fcr2, "ذ٦. وطلبٌ معلَّقٌ آخر نشأ");
      const beforeReject2 = await getPayment(paymentId2);

      const rReject2 = await rejectCorrectionHttp(fcr2.id, S.admin);
      same("ذ٧. **نقطةُ الرفض الحقيقية `POST …/reject` تُستعمَل وتنجح (٢٠٠)**", rReject2.status, 200);
      const afterReject2 = await getPayment(paymentId2);
      same("ذ٨. **والدفعةُ لم تتغيّر إطلاقاً**", afterReject2.amount, beforeReject2.amount);
      const statusAfterReject2 = (await q<{ status: string }>(
        `SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr2.id]))[0].status;
      same("ذ٩. **وحالةُ الطلب صارت rejected**", statusAfterReject2, "rejected");

      // ٣) القائمةُ المعلَّقة تعكس الحسمين فعلاً — نفسُ ما يعتمد عليه
      // الإبطالُ (`invalidateQueries`) في الواجهة بعد قرارٍ ناجح.
      const rListAfter = await http("GET", "/api/admin/payment-corrections?status=pending", S.admin);
      const stillPendingIds = (rListAfter.body ?? []).map((r: any) => r.id);
      check(!stillPendingIds.includes(fcr1.id) && !stillPendingIds.includes(fcr2.id),
        "ذ١٠. **وكلا الطلبين خرجا من قائمة المعلَّق — القائمةُ تعكس الحسمَ فعلاً من القاعدة**");

      // ٤) دفعةٌ تختفي من تحت طلبٍ معلَّق: لا يمكن اعتمادُها، ويمكن رفضُها.
      const pid3 = await mkPatient("مريضُ دفعةٍ تختفي", 1);
      const paymentId3 = await mkPaymentRaw({ patientId: pid3, branchId: 1, amount: 25000 });
      const rReq3 = await patchPayment(paymentId3, S.recvOk, { amount: 33000, reason: "طلبٌ ستختفي دفعتُه" });
      const fcr3 = await pendingFcrFor(paymentId3);
      check(!!fcr3, "ذ١١. وطلبُ تصحيحٍ ثالثٌ نشأ");

      // نحذف صفَّ الدفعة مباشرةً من تحت الطلب — نفسُ سيناريو
      // `currentPaymentExists: false` الذي تُثريه `listCorrectionRequests` (قسم ث).
      await q(`DELETE FROM journal_lines WHERE entry_id IN (
                 SELECT id FROM journal_entries WHERE source_type='payment' AND source_id=$1)`, [paymentId3]);
      await q(`DELETE FROM journal_entries WHERE source_type='payment' AND source_id=$1`, [paymentId3]);
      await q(`DELETE FROM payments WHERE id=$1`, [paymentId3]);

      const rListMissing = await http("GET", "/api/admin/payment-corrections?status=pending", S.admin);
      const rowMissing = (rListMissing.body ?? []).find((r: any) => r.id === fcr3.id);
      check(!!rowMissing && rowMissing.currentPaymentExists === false,
        "ذ١٢. **القائمةُ تُظهر currentPaymentExists=false للدفعة المحذوفة — أساسُ تعطيل زرّ الاعتماد**");

      const rApprove3 = await approveCorrectionHttp(fcr3.id, S.admin);
      same("ذ١٣. **الدفعةُ المفقودة لا يمكن اعتمادُها ⟶ ٤٠٩**", rApprove3.status, 409);
      check(typeof rApprove3.body?.message === "string" && rApprove3.body.message.length > 0,
        "ذ١٤. **ورسالةُ خطأٍ عربيةٌ حقيقيةٌ من الخادم — لا نصٌّ فارغ**", JSON.stringify(rApprove3.body));
      const statusAfterFailedApprove3 = (await q<{ status: string }>(
        `SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr3.id]))[0].status;
      same("ذ١٥. **وحالةُ الطلب تبقى pending — لا كتابةَ عند الفشل**", statusAfterFailedApprove3, "pending");

      const rReject3 = await rejectCorrectionHttp(fcr3.id, S.admin);
      same("ذ١٦. **لكنّ رفضَها ينجح رغم غياب الدفعة (٢٠٠)**", rReject3.status, 200);
      const statusAfterReject3 = (await q<{ status: string }>(
        `SELECT status FROM financial_correction_requests WHERE id=$1`, [fcr3.id]))[0].status;
      same("ذ١٧. **وحالتُها صارت rejected**", statusAfterReject3, "rejected");

      // ٥) تعارضٌ حقيقيّ (٤٠٩) على طلبٍ حُسم بالفعل — يثبت أنّ الخادم يرسل
      // رسالةً عربيةً حقيقية تصلح لعرضها في الواجهة عند تعارضٍ حيّ.
      const rApproveAgain = await approveCorrectionHttp(fcr2.id, S.admin);
      same("ذ١٨. **اعتمادُ طلبٍ رُفض بالفعل ⟶ ٤٠٩ (تعارضٌ حقيقيّ)**", rApproveAgain.status, 409);
      check(typeof rApproveAgain.body?.message === "string" && rApproveAgain.body.message.length > 0,
        "ذ١٩. **برسالةٍ عربيةٍ حقيقية — نفسُ ما ستعرضه الواجهةُ حرفياً في التوست**",
        JSON.stringify(rApproveAgain.body));

      // ══ عقدُ مصدر الصفحة — الأزرارُ والحوارُ والإبطالُ ═══════════════════
      const pageSrc = readFileSync(
        join(__dirname, "..", "client/src/pages/PaymentCorrections.tsx"), "utf8");
      const sidebarSrc = readFileSync(
        join(__dirname, "..", "client/src/components/Sidebar.tsx"), "utf8");
      const appSrc = readFileSync(join(__dirname, "..", "client/src/App.tsx"), "utf8");

      // ٦. تبني نداءَ القرار من نقطتين حقيقيّتين بمعرّف ونوعٍ (لا نصّاً ثابتاً
      // لمسارٍ واحد) — والحيّ أعلاه (ذ٣/ذ٧) يثبت أنّ كلا النقطتين تعملان.
      check(
        /\/api\/admin\/payment-corrections\/\$\{[^}]+\}\/\$\{[^}]+\}/.test(pageSrc)
        && /kind:\s*["']approve["']/.test(pageSrc),
        "ذ٢٠. **مصدرُ الصفحة يبني نداءَ الاعتماد على نقطة `…/:id/approve` الحقيقية**",
      );
      check(/kind:\s*["']reject["']/.test(pageSrc),
        "ذ٢١. **ونداءَ الرفض على نقطة `…/:id/reject` الحقيقية بنفس الآلية**");

      // ٧. حوارُ تأكيدٍ عربيّ قبل التنفيذ — يفرّق تعديلاً عن حذفٍ في الاعتماد.
      check(/<AlertDialog\b/.test(pageSrc) && /AlertDialogAction/.test(pageSrc)
        && /confirm-decision/.test(pageSrc),
        "ذ٢٢. **حوارُ تأكيدٍ (AlertDialog) موجودٌ فعلاً قبل أيّ قرار**");
      check(/اعتماد تعديل الدفعة/.test(pageSrc) && /اعتماد حذف الدفعة/.test(pageSrc),
        "ذ٢٣. **ووصفُ الاعتماد يفرّق تعديلاً عن حذفٍ صراحةً (نصّان عربيّان مختلفان)**");
      check(/رفض طلب التصحيح/.test(pageSrc),
        "ذ٢٤. **ووصفُ الرفض موجودٌ أيضاً**");
      check(/decisionNote/.test(pageSrc) && /ملاحظة \(اختياري\)/.test(pageSrc),
        "ذ٢٥. **وحقلُ `decisionNote` اختياريّ في الحوار (بلا نجمة إلزام)**");

      // ٨. بلا إزالةٍ تفاؤلية — لا `setQueryData`، ولا مصفوفةَ صفوفٍ محليّة
      // مستقلّة عن نتيجة `useQuery` تُحذَف منها العناصر يدوياً.
      check(
        !/setQueryData/.test(pageSrc)
        && !/rows\.filter\(/.test(pageSrc)
        && !/useState<CorrectionRow\[\]/.test(pageSrc),
        "ذ٢٦. **بلا إزالةٍ تفاؤلية — لا `setQueryData` ولا حذفَ صفٍّ محليّاً من المصفوفة**",
      );

      // ٩. نجاحٌ يُبطل مفتاحَي القائمة المعلَّقة والعدّاد معاً.
      check(
        /onSuccess/.test(pageSrc) && /invalidateQueries/.test(pageSrc)
        && /"pending"/.test(pageSrc) && /"pending-count"/.test(pageSrc),
        "ذ٢٧. **onSuccess يُبطل مفتاحَي القائمة المعلَّقة والعدّاد معاً**",
      );

      // ١٠. تعارضٌ (٤٠٩) أو أيُّ فشلٍ آخر: تُقرأ رسالةُ الخادم، والقائمةُ تُبطَل
      // كذلك — فلا يبقى الصفُّ معروضاً بحالةٍ تجاوزها الواقع.
      check(/onError:\s*\([^)]*\)\s*=>\s*\{[\s\S]{0,300}invalidateQueries/.test(pageSrc),
        "ذ٢٨. **onError نفسُه يُبطل القائمةَ أيضاً — تعارضٌ ٤٠٩ يُحدِّث العرضَ لا يتركه بائتاً**");
      check(/err\?\.message/.test(pageSrc),
        "ذ٢٩. **ويقرأ `err.message` — رسالةَ الخادم الحقيقية (المُثبَتة حيّاً في ذ١٤/ذ١٩) — لا نصّاً عاماً وحده**");

      // ١١. الدفعةُ المفقودة تعطّل زرّ الاعتماد وحده — الرفضُ يبقى متاحاً.
      const approveDisabledMatch = pageSrc.match(/approveDisabled=\{([^}]+)\}/);
      const rejectDisabledMatch = pageSrc.match(/rejectDisabled=\{([^}]+)\}/);
      check(!!approveDisabledMatch && /currentPaymentExists/.test(approveDisabledMatch[1]),
        "ذ٣٠. **`approveDisabled` مشروطٌ بـ`currentPaymentExists` — الاعتمادُ معطَّلٌ للدفعة المفقودة**",
        approveDisabledMatch?.[1] ?? "غير موجود");
      check(!!rejectDisabledMatch && !/currentPaymentExists/.test(rejectDisabledMatch[1]),
        "ذ٣١. **و`rejectDisabled` غيرُ مشروطٍ بها — الرفضُ يبقى متاحاً دائماً (مطابقٌ لذ١٦ الحيّ)**",
        rejectDisabledMatch?.[1] ?? "غير موجود");

      // ١٢. منعُ التقديم المزدوج أثناء التنفيذ — الأزرارُ وحوارُ التأكيد كلُّها
      // تتعطّل بنفس حالة التحميل.
      const pendingMentions = (pageSrc.match(/decide\.isPending/g) || []).length;
      check(pendingMentions >= 3,
        "ذ٣٢. **أزرارُ الصفّ وزرُّ حوار التأكيد تُعطَّل أثناء تنفيذ قرارٍ (`decide.isPending` مستعملةٌ في مواضعَ متعدّدة)**",
        String(pendingMentions));

      // ١٣. الشريطُ الجانبيّ يستعمل نقطةَ العدّ الحقيقية.
      check(/\/api\/admin\/payment-corrections\/pending-count/.test(sidebarSrc),
        "ذ٣٣. **Sidebar.tsx يجلب `GET /api/admin/payment-corrections/pending-count` بعينها**");

      // ١٤. عنصرُ الشريط الجانبيّ — للمسؤول العام حصراً، يبقى ظاهراً عند الصفر (§4.ci)،
      // ورابطُه لم يتغيّر. **واسمُه «طلبات التصحيح»** منذ جمع المصاريفَ وسطورَ الدفتر (قرارُ المالك ٢٠٢٦-١٠-١٣، §4.ce التكملة).
      const sidebarItemLine = sidebarSrc.split("\n")
        .find((l) => l.includes('"طلبات التصحيح"'));
      check(!!sidebarItemLine, "ذ٣٤. **عنصرُ «طلبات التصحيح» موجودٌ في baseMenuItems**",
        String(sidebarItemLine));
      check(!!sidebarItemLine && /adminOnly:\s*true/.test(sidebarItemLine),
        "ذ٣٥. **وهو `adminOnly: true` — للمسؤول العام حصراً، لا مديرَ فرعٍ ولا دوراً آخر**",
        String(sidebarItemLine));
      check(!!sidebarItemLine && /href:\s*["']\/payment-corrections["']/.test(sidebarItemLine),
        "ذ٣٦. **ورابطُه `/payment-corrections` — المسارُ لم يتغيّر**", String(sidebarItemLine));
      //  قرارُ المالك ٢٠٢٦-١٠-٠٧ (§4.ci): يبقى ظاهراً ولو فرغ المعلَّق — ففيه تاريخُ ما حدث.
      check(!!sidebarItemLine && !/hideWhenZero/.test(sidebarItemLine),
        "ذ٣٧. **ولا `hideWhenZero` — يبقى ظاهراً ولو صفرَ العدّاد، ففيه تاريخُ ما حدث**", String(sidebarItemLine));
      check(!!sidebarItemLine && /badge:\s*paymentCorrectionsCount/.test(sidebarItemLine),
        "ذ٣٨. **وشارتُه من عدّاد المعلَّق الحيّ (`paymentCorrectionsCount`) — نفسُ نمط الشارات الأخرى**",
        String(sidebarItemLine));

      // ١٥. الشارةُ تُجلَب للمسؤول العام فقط، وبنفس نمط التحديث الدوريّ
      // (٥ دقائق) المستعمَل لبقيّة شارات الطوابير.
      const badgeBlock = sidebarSrc.slice(
        sidebarSrc.indexOf("paymentCorrectionsData"),
        sidebarSrc.indexOf("paymentCorrectionsCount") + 40);
      check(/enabled:\s*!!branchSession\?\.isAdmin/.test(badgeBlock),
        "ذ٣٩. **جلبُ العدّاد مشروطٌ بـ`branchSession?.isAdmin` وحده**", badgeBlock);
      check(/refetchInterval:\s*5 \* 60_000/.test(badgeBlock),
        "ذ٤٠. **وبنفس فاصل التحديث الدوريّ (٥ دقائق) المستعمَل لبقيّة شارات الطوابير**", badgeBlock);
      //  والرقمُ واحدٌ للنوعين (§4.ce التكملة): عدّادُ الدفعات وعدّادُ المصاريف وسطور الدفتر معاً، والثاني للمسؤول وحده كالأوّل.
      //  **وشارةُ «اعتمادات العلاج الطبيعي»** (§4.gz) تقع بين العدّادات والمجموع وهي شارةٌ مستقلّة للمشرف لا تدخل الرقم — تُقصّ من المقطع
      //  ويُفحص المجموعُ وحده بسطره (لا تخفيفاً: كلُّ عدّادٍ يُجمع ما زال للمسؤول وحده).
      const sumStart = sidebarSrc.indexOf("paymentCorrectionsData");
      const sumLine = sidebarSrc.slice(sidebarSrc.indexOf("const paymentCorrectionsCount"),
        sidebarSrc.indexOf("\n", sidebarSrc.indexOf("const paymentCorrectionsCount")));
      const redFlagAt = sidebarSrc.indexOf("redFlagCountData", sumStart);
      const sumEnd = sidebarSrc.indexOf("const paymentCorrectionsCount");
      const sumBlock = sidebarSrc.slice(sumStart, redFlagAt > 0 && redFlagAt < sumEnd
        ? sidebarSrc.lastIndexOf("const {", redFlagAt) : sumEnd) + sumLine;
      check(/\/api\/money-corrections\/pending-count/.test(sumBlock) && /paymentCorrectionsCount = \(paymentCorrectionsData\?\.count \?\? 0\) \+ \(moneyCorrectionsData\?\.count \?\? 0\)/.test(sumBlock)
        //  **وكلُّ عدّادٍ يُجمع في الرقم للمسؤول وحده** — مهما زاد عددُها (طلبُ السحب §4.fy، والاسترجاعُ والتسليمُ §4.fz).
        && (sumBlock.match(/useQuery</g) ?? []).length >= 2
        && (sumBlock.match(/enabled:\s*!!branchSession\?\.isAdmin/g) ?? []).length === (sumBlock.match(/useQuery</g) ?? []).length,
        "ذ٤٠ب. **والشارةُ تجمع عدّادَ المصاريف وسطور الدفتر مع الدفعات** — وكلُّ عدّاداتها للمسؤول وحده", sumBlock);

      // ١٦. المسارُ لم يتغيّر في App.tsx (تثبيتٌ إضافيّ إلى جانب خ١١).
      check(/path="\/payment-corrections"/.test(appSrc) && /component=\{PaymentCorrections\}/.test(appSrc),
        "ذ٤١. **والمسارُ في App.tsx ما زال `/payment-corrections` بمكوّنه نفسِه**");

      // تنظيف — لا يبقى شيءٌ معلَّقاً بعد الاختبار (كلُّ الطلبات الثلاثة
      // حُسمت أعلاه بالفعل: fcr1 اعتُمد، fcr2 وfcr3 رُفضا).
    }

    // ══ ض. دمجُ الملفّين — الفجوةُ المفقودة في financial_correction_requests
    // ═══════════════════════════════════════════════════════════════════════
    // كان `mergePatients` لا يعرف هذا الجدول إطلاقاً (`test:merge-fk-coverage`
    // كان فاشلاً له) — فطلبُ تصحيحٍ معلَّق على دفعة مريضٍ صار مصدراً للدمج
    // يبقى معلَّقاً على لقطةٍ تحمل هويّةً لم تعد صحيحة، ويحبس الدفعةَ عن أيّ
    // طلبٍ جديد إلى الأبد (`uq_fcr_one_pending_per_target`). هذا القسمُ يثبت
    // الإصلاحَ حيّاً على `storage.mergePatients` مباشرةً.
    console.log("\n── ض. دمجُ الملفّين — طلبُ تصحيحٍ معلَّق يُغلَق تلقائياً، والتاريخ يتبع صاحبَه ──");
    {
      const src = await mkPatient("مريضٌ مصدرُ دمجٍ-تصحيح", 1);
      const tgt = await mkPatient("مريضٌ هدفُ دمجٍ-تصحيح", 1);
      const paymentId = await mkPaymentRaw({ patientId: src, branchId: 1, amount: 50000 });

      // ١) طلبٌ أوّل يُقرَّر بشرياً (رفضاً) **قبل** الدمج — تاريخٌ مُقرَّرٌ سلفاً.
      const rFirst = await patchPayment(paymentId, S.recvOk, { amount: 51000, reason: "أوّل — قبل الدمج" });
      same("ض١. طلبٌ أوّل ⟶ ٢٠٢", rFirst.status, 202);
      const fcrFirstPending = await pendingFcrFor(paymentId);
      check(!!fcrFirstPending, "ض٢. وطلبٌ معلَّقٌ نشأ");
      await rejectCorrectionHttp(fcrFirstPending.id, S.admin);
      const fcrFirstBeforeMerge = await getFcr(fcrFirstPending.id);
      same("ض٣. تمهيد: الطلبُ الأوّل مرفوضٌ بشرياً قبل الدمج", fcrFirstBeforeMerge.status, "rejected");
      check(fcrFirstBeforeMerge.decided_by === ADMIN,
        "    وحاملٌ فاعلاً بشرياً حقيقياً", JSON.stringify(fcrFirstBeforeMerge.decided_by));

      // ٢) طلبٌ ثانٍ يبقى معلَّقاً وقت الدمج.
      const rSecond = await patchPayment(paymentId, S.recvOk, { amount: 52000, reason: "ثانٍ — سيُغلَق بالدمج" });
      same("ض٤. طلبٌ ثانٍ ⟶ ٢٠٢", rSecond.status, 202);
      const fcrSecondPending = await pendingFcrFor(paymentId);
      check(!!fcrSecondPending, "ض٥. وطلبٌ معلَّقٌ ثانٍ نشأ");
      const fcrSecondBeforeMerge = await getFcr(fcrSecondPending.id);

      // ٣) الدمجُ — نفسُ اتفاقية `medical/merge_exams.test.ts`: منطقُ
      // `mergePatients` مباشرةً، لا نقطة REST.
      const merged = await storage.mergePatients(src, tgt);
      same("ض٦. الدمجُ ينجح", merged.patient.id, tgt);

      // ٤) **الطلبُ الثاني (كان معلَّقاً) صار مرفوضاً تلقائياً، بلا تطبيق**.
      const fcrSecondAfter = await getFcr(fcrSecondPending.id);
      same("ض٧. **الحالةُ صارت rejected**", fcrSecondAfter.status, "rejected");
      same("ض٨. **و`patient_id` صار المريضَ الهدف**", fcrSecondAfter.patient_id, tgt);
      check(fcrSecondAfter.decided_at !== null, "ض٩. و`decided_at` كُتب");
      same("ض١٠. **والنصُّ يقول «تلقائياً» صراحةً**",
        fcrSecondAfter.decision_note, "أُغلق طلب التصحيح تلقائياً بسبب دمج ملف المريض");
      check(fcrSecondAfter.decided_by === null && fcrSecondAfter.decided_by_name === null,
        "ض١١. **`decided_by`/`decided_by_name` فارغتان — إغلاقٌ آليّ لا قرارَ بشريّ**",
        JSON.stringify([fcrSecondAfter.decided_by, fcrSecondAfter.decided_by_name]));
      check(fcrSecondAfter.applied_at === null,
        "ض١٢. **و`applied_at` تبقى فارغة — الطلبُ لم يُطبَّق قط**");
      same("ض١٣. **واللقطةُ (`before_snapshot`) لم تتغيّر حرفاً**",
        JSON.stringify(fcrSecondAfter.before_snapshot), JSON.stringify(fcrSecondBeforeMerge.before_snapshot));
      same("ض١٤. **والحقيبةُ المطلوبة (`requested_patch`) لم تتغيّر حرفاً**",
        JSON.stringify(fcrSecondAfter.requested_patch), JSON.stringify(fcrSecondBeforeMerge.requested_patch));
      same("ض١٥. **و`target_id` لم يتغيّر** — الدفعةُ تحتفظ بمعرّفها",
        fcrSecondAfter.target_id, fcrSecondBeforeMerge.target_id);
      const paymentAfterMerge = await getPayment(paymentId);
      same("ض١٦. **والدفعةُ نفسُها لم تتغيّر — التصحيحُ المعلَّق لم يُطبَّق**",
        paymentAfterMerge.amount, 50000);
      same("ض١٧. **والدفعةُ انتقلت إلى المريض الهدف** (تصديقٌ إضافيّ)",
        paymentAfterMerge.patient_id, tgt);

      // ٥) **الطلبُ الأوّل (مُقرَّرٌ سلفاً) — تاريخٌ محفوظ، لا يُعاد فتحه**.
      const fcrFirstAfter = await getFcr(fcrFirstPending.id);
      same("ض١٨. **و`patient_id` صار الهدف أيضاً — التاريخُ يتبع صاحبَه**",
        fcrFirstAfter.patient_id, tgt);
      same("ض١٩. **والحالةُ بقيت rejected كما قرّرها المسؤولُ بشرياً — لم تُعَد كتابتُها**",
        fcrFirstAfter.status, "rejected");
      same("ض٢٠. **و`decided_by` بقي فاعلاً بشرياً حقيقياً — لم يُمحَ**",
        fcrFirstAfter.decided_by, ADMIN);
      same("ض٢١. **وباقي الصفّ (عدا patient_id) لم يتغيّر حرفاً**",
        JSON.stringify({ ...fcrFirstAfter, patient_id: null }),
        JSON.stringify({ ...fcrFirstBeforeMerge, patient_id: null }));

      // ٦) **وطلبُ تصحيحٍ جديد على الدفعة نفسها يُقبَل الآن بعد الدمج** —
      // الفهرسُ `uq_fcr_one_pending_per_target` لم يعد يرى شيئاً معلَّقاً.
      const rFresh = await patchPayment(paymentId, S.recvOk, { amount: 53000, reason: "بعد الدمج" });
      same("ض٢٢. **طلبُ تصحيحٍ جديد على الدفعة نفسها ⟶ ٢٠٢ — لم يعد محبوساً**", rFresh.status, 202);
      const fcrFresh = await pendingFcrFor(paymentId);
      check(!!fcrFresh, "ض٢٣. وطلبٌ معلَّقٌ جديد نشأ فعلاً");
      same("ض٢٤. **وهو على المريض الهدف**", fcrFresh?.patient_id, tgt);
      await rejectCorrectionHttp(fcrFresh.id, S.admin); // تنظيف — لا يبقى شيءٌ معلَّقاً.
    }


    // ══ ظ. قسمُ الدفعة في كلّ موضع — «حين يتم تصحيح مبلغ مدفوع من أي موضع يجب أن يتصلح ببقية المواضع» (§4.hh) ══
    console.log("\n── ظ. قسمُ الدفعة: إعادةُ النسبة والتبنّي والأقساطُ والأرقامُ والأخطاءُ والقيد ──");
    {
      const cardOf = async (pid: number, caseId: number) => {
        const r = await http("GET", `/api/patients/${pid}/cases`, S.admin);
        return (r.body as any[]).find((c: any) => c.id === caseId);
      };
      const fileOf = async (pid: number) => (await http("GET", `/api/patients/${pid}`, S.admin)).body;
      const mkCase = async (pid: number, type: string, cost: number) => (await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source) VALUES ($1,1,$2,$3,'manual') RETURNING id`,
        [pid, type, cost]))[0].id;
      const caseOfPayment = async (id: number) => (await getPayment(id))?.case_id ?? null;
      const ensureCase = (pid: number, caseType: string) => db.transaction(async (tx) => ensureCaseTx(tx as any, {
        patientId: pid, caseType, branchId: 1, create: { cost: 0 }, reopen: false, notifyExam: false,
      }));
      const auditNotes = async (entityType: string, id: number) => (await q<{ notes: string | null }>(
        `SELECT notes FROM audit_log WHERE entity_type=$1 AND entity_id=$2 ORDER BY id`, [entityType, id])).map((r) => r.notes ?? "");

      // ── ظ١ — دفعةٌ بلا قسم تُصحَّح مباشرةً (المسؤول) ⟵ تعود إلى قسمها فتتحرّك البطاقة ──
      const pA = await mkPatient("ظ١ بلا قسم مباشر", 1, 300000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pA]);
      const cA = await mkCase(pA, "physiotherapy", 300000);
      const payA = await mkPaymentRaw({ patientId: pA, branchId: 1, amount: 100000, paymentTreatmentType: "روبوت", caseId: null });
      same("ظ١أ. قبل التصحيح: البطاقةُ لا تعدّ الدفعةَ بلا قسم (المدفوع ٠)", (await cardOf(pA, cA))?.paid, 0);
      const fA = await fileOf(pA);
      same("ظ١ب. **والملفُّ يقول مجموعَ «بلا قسم» وعددَه** (`unattributedPaid`)", [fA.unattributedPaid, fA.unattributedPaymentsCount], [100000, 1]);
      same("ظ١ج. **والصفُّ نفسُه موسومٌ «بلا قسم»**", fA.payments.find((x: any) => x.id === payA)?.unattributed, true);
      const rA = await patchPayment(payA, S.admin, { amount: 120000, reason: "تصحيح المبلغ" });
      same("ظ١د. التصحيحُ المباشر ٢٠٠", rA.status, 200);
      same("ظ١هـ. **والدفعةُ عادت إلى قسمها**", await caseOfPayment(payA), cA);
      const cardA = await cardOf(pA, cA);
      same("ظ١و. **وبطاقةُ القسم تحرّكت: المدفوع ١٢٠ ألفاً والمتبقّي ١٨٠ ألفاً**", [cardA?.paid, cardA?.remaining], [120000, 180000]);
      const fA2 = await fileOf(pA);
      same("ظ١ز. **و«بلا قسم» صار صفراً**", [fA2.unattributedPaid, fA2.unattributedPaymentsCount], [0, 0]);
      check((await auditNotes("payment", payA)).some((n) => n.includes("نُسبت الدفعة (كانت بلا قسم) إلى القسم")),
        "ظ١ح. **وسطرُ تدقيقٍ يقول النسبة**", JSON.stringify(await auditNotes("payment", payA)));
      const jA = (await journalFor(payA)).filter((e: any) => e.source_type === "payment" && e.status === "posted");
      same("ظ١ط. والقيدُ الجديد بمبلغه المصحَّح", jA.map((e: any) => Number(e.total_amount)), [120000]);

      // ── ظ٢ — بالاعتماد: الطلبُ ثمّ اعتمادُ المسؤول ⟵ تعود إلى قسمها ──
      const pB = await mkPatient("ظ٢ بلا قسم اعتماد", 1, 500000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pB]);
      const cB = await mkCase(pB, "physiotherapy", 500000);
      const payB = await mkPaymentRaw({ patientId: pB, branchId: 1, amount: 50000, paymentTreatmentType: "روبوت", caseId: null });
      const rB = await patchPayment(payB, S.recvOk, { amount: 80000, reason: "طلب تصحيح" });
      same("ظ٢أ. الاستقبال يطلب ⟵ ٢٠٢", rB.status, 202);
      const fcrB = await pendingFcrFor(payB);
      const rBa = await approveCorrectionHttp(fcrB.id, S.admin);
      same("ظ٢ب. اعتمادُ المسؤول ٢٠٠", rBa.status, 200);
      same("ظ٢ج. **والدفعةُ عادت إلى قسمها بالاعتماد**", await caseOfPayment(payB), cB);
      const cardB = await cardOf(pB, cB);
      same("ظ٢د. **وبطاقتُه: المدفوع ٨٠ ألفاً والمتبقّي ٤٢٠ ألفاً**", [cardB?.paid, cardB?.remaining], [80000, 420000]);

      // ── ظ٣ — التبنّي حين يُفتح القسمُ لاحقاً — بالوسم، ولا تخمينَ عبر الأنواع ──
      const pC = await mkPatient("ظ٣ تبنّي", 1, 0);
      const payCPhysio = await mkPaymentRaw({ patientId: pC, branchId: 1, amount: 30000, paymentTreatmentType: "روبوت", caseId: null });
      const payCProst = await mkPaymentRaw({ patientId: pC, branchId: 1, amount: 70000, paymentTreatmentType: "أطراف صناعية", caseId: null });
      const payCNone = await mkPaymentRaw({ patientId: pC, branchId: 1, amount: 5000, paymentTreatmentType: null, caseId: null });
      const visC = (await q<{ id: number }>(`INSERT INTO visits (patient_id, branch_id, treatment_type, session_count)
        VALUES ($1,1,'روبوت',1) RETURNING id`, [pC]))[0].id;
      const ensuredC = await ensureCase(pC, "physiotherapy");
      same("ظ٣أ. القسمُ أُنشئ للتوّ", ensuredC?.created, true);
      same("ظ٣ب. **دفعةُ «روبوت» تبنّاها قسمُ العلاج الطبيعي**", await caseOfPayment(payCPhysio), ensuredC?.id);
      same("ظ٣ج. **ودفعةُ «أطراف صناعية» لا يتبنّاها — لا تخمينَ عبر الأنواع**", await caseOfPayment(payCProst), null);
      same("ظ٣د. والفارغةُ يتبنّاها القسمُ الوحيد", await caseOfPayment(payCNone), ensuredC?.id);
      same("ظ٣هـ. **والزيارةُ بنوع علاجٍ يتبنّاها كذلك**", (await getVisit(visC))?.case_id, ensuredC?.id);
      check((await auditNotes("payment", payCPhysio)).some((n) => n.includes("عند فتحه")), "ظ٣و. وسطرُ تدقيقٍ بالتبنّي");
      const ensuredC2 = await ensureCase(pC, "prosthetic");
      same("ظ٣ز. **وحين يُفتح قسمُ الأطراف يتبنّى دفعتَه**", await caseOfPayment(payCProst), ensuredC2?.id);

      // ── ظ٤ — كلُّ دفعةٍ جديدة لها قسم ──
      const pD = await mkPatient("ظ٤ مريضٌ بعَلَم بلا قسم", 1, 200000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pD]);
      const rD = await pay(pD, 1, S.admin, 40000);
      same("ظ٤أ. الدفعةُ تُسجَّل (٢٠١)", rD.status, 201);
      const physD = (await q<{ id: number }>(`SELECT id FROM patient_cases WHERE patient_id=$1 AND case_type='physiotherapy'`, [pD]))[0]?.id ?? null;
      check(physD != null, "ظ٤ب. **والمزامنةُ فتحت قسمَه من عَلَمه قبل الإدراج**");
      check(rD.body?.caseId != null && rD.body?.caseId === physD, "ظ٤ج. **والدفعةُ عليه — لا «بلا قسم»**", JSON.stringify({ physD, caseId: rD.body?.caseId }));
      const pE = await mkPatient("ظ٤ مريضٌ بلا عَلَم ووسم", 1, 100000);
      const rE = await http("POST", "/api/payments", S.admin, { patientId: pE, branchId: 1, amount: 25000, paymentTreatmentType: "روبوت" });
      same("ظ٤د. دفعةٌ موسومة لمريضٍ بلا قسم ولا عَلَم (٢٠١)", [rE.status, rE.status === 201 ? null : rE.body?.message], [201, null]);
      const physE = (await q<{ id: number }>(`SELECT id FROM patient_cases WHERE patient_id=$1 AND case_type='physiotherapy'`, [pE]))[0]?.id ?? null;
      check(physE != null && rE.body?.caseId === physE, "ظ٤هـ. **ووسمُها نفسُه فتح قسمَه ونُسبت إليه** (المزامنةُ بعد الإدراج)",
        JSON.stringify({ physE, caseId: rE.body?.caseId }));
      const pF = await mkPatient("ظ٤ مريضٌ بلا أيّ إشارة", 1, 100000);
      const rF = await pay(pF, 1, S.admin, 10000);
      same("ظ٤و. **وبلا أيّ إشارة لا تُردّ عن الشبّاك** (٢٠١) — وتبقى «بلا قسم» ظاهرة", [rF.status, rF.body?.caseId ?? null], [201, null]);

      // ── ظ٥ — خطّةُ الأقساط: تصحيحُ دفعة الفتح أو ما قبلها يُعيد حساب المبلغ المجمَّد ──
      const pG = await mkPatient("ظ٥ أقساط", 1, 1000000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pG]);
      const cG = await mkCase(pG, "physiotherapy", 1000000);
      const payGa = await mkPaymentRaw({ patientId: pG, branchId: 1, amount: 100000, paymentTreatmentType: "روبوت", caseId: cG });
      const payGo = await mkPaymentRaw({ patientId: pG, branchId: 1, amount: 400000, paymentTreatmentType: "روبوت", caseId: cG });
      const planG = (await q<{ id: number }>(`INSERT INTO installment_plans (patient_id, branch_id, case_id, opening_payment_id,
          total_amount, installment_amount, number_of_installments, start_date, interval_days, status, reminder_time)
        VALUES ($1,1,$2,$3,500000,100000,5,CURRENT_DATE + 30,30,'active','10:00') RETURNING id`, [pG, cG, payGo]))[0].id;
      const payGc = await mkPaymentRaw({ patientId: pG, branchId: 1, amount: 50000, paymentTreatmentType: "روبوت", caseId: cG });
      const planRow = async () => (await q<any>(`SELECT total_amount, number_of_installments FROM installment_plans WHERE id=$1`, [planG]))[0];
      const rGo = await patchPayment(payGo, S.admin, { amount: 300000, reason: "دفعة الفتح كانت ٣٠٠ ألفاً" });
      same("ظ٥أ. تصحيحُ دفعة الفتح ٢٠٠", rGo.status, 200);
      same("ظ٥ب. **ومبلغُ الخطّة صار ٦٠٠ ألفاً وأقساطُها ستّة** (القسطُ كما هو)",
        [Number((await planRow()).total_amount), Number((await planRow()).number_of_installments)], [600000, 6]);
      await patchPayment(payGc, S.admin, { amount: 70000, reason: "دفعة بعد الفتح" });
      same("ظ٥ج. **وتصحيحُ دفعةٍ بعد الفتح لا يمسّ المبلغ** — تُقرأ حيّاً", Number((await planRow()).total_amount), 600000);
      const rGd = await deletePaymentHttp(payGa, S.recvOk, "دفعة قبل الفتح سُجّلت خطأً");
      same("ظ٥د. طلبُ حذف دفعةٍ قبل الفتح ⟵ ٢٠٢", rGd.status, 202);
      await approveCorrectionHttp((await pendingFcrFor(payGa)).id, S.admin);
      same("ظ٥هـ. **وباعتماد الحذف صار ٧٠٠ ألفاً وسبعة أقساط**",
        [Number((await planRow()).total_amount), Number((await planRow()).number_of_installments)], [700000, 7]);
      same("ظ٥و. **وسطرا تدقيقٍ على الخطّة**", (await auditNotes("installment_plan", planG)).filter((n) => n.includes("أُعيد حساب مبلغ خطّة الأقساط")).length, 2);

      // ── ظ٦ — الأرقامُ بمعناها: وسمٌ وملاحظةٌ تغيّر شكلُ أرقامهما وحده ليسا تغييراً ──
      const dg = diffPaymentPatch({ amount: 1000, paymentTreatmentType: "جلسات ١٠", notes: "سند ٤٥", sessionCount: null, isFreeSessions: false, date: new Date() } as any,
        { paymentTreatmentType: "جلسات 10", notes: "سند 45" });
      same("ظ٦أ. **`diffPaymentPatch`: لا تغييرَ محميّ ولا حقلَ في الحقيبة**", [dg.touchesProtected, Object.keys(dg.changed)], [false, []]);
      const pH = await mkPatient("ظ٦ وسم مركّب", 1, 100000);
      const payH = (await q<{ id: number }>(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type, notes)
        VALUES ($1,1,20000,'روبوت, تمارين تأهيلية','سند ٤٥') RETURNING id`, [pH]))[0].id;
      const rH = await patchPayment(payH, S.recvOk, { amount: 20000, paymentTreatmentType: "روبوت, تمارين تأهيلية", notes: "سند 45" });
      //  حاملُ المفتاح (§4.hh التكملة ٤): ما لم يتغيّر بمعناه لا يصير طلباً — «لم يتغيّر شيء» ٤٠٠ بلا صفّ (كان ٢٠٠ مباشراً لـ«تعديل المدفوعات» المتقاعد).
      same("ظ٦ب. **الوسمُ المركّب كاملاً والملاحظةُ بأرقامٍ لاتينية ⟵ لا طلبَ تصحيح** (٤٠٠ «لم يتغيّر شيء» لا ٢٠٢)", [rH.status, await fcrCountFor(payH)], [400, 0]);
      const rH2 = await patchPayment(payH, S.admin, { amount: 20000, paymentTreatmentType: "روبوت, تمارين تأهيلية", notes: "سند 45" });
      same("ظ٦ب٢. **وللمسؤول: لا تصحيحَ ولا طلب** (٢٠٠ بلا صفّ)", [rH2.status, await fcrCountFor(payH)], [200, 0]);
      same("ظ٦ج. **والوسمُ المخزَّن لم يُقصّ، والملاحظةُ بأرقامها كما خُزّنت** — ما لم يتغيّر معناه لا يُكتب",
        [(await getPayment(payH))?.payment_treatment_type, (await getPayment(payH))?.notes], ["روبوت, تمارين تأهيلية", "سند ٤٥"]);
      const page = readFileSync(join(__dirname, "..", "client/src/pages/PatientDetails.tsx"), "utf8");
      check(!/paymentTreatmentType\?\.split\(","\)\[0\]/.test(page) && /storedPaymentTag\(payment\.paymentTreatmentType\)/.test(page),
        "ظ٦د. **نافذتا التعديل تحملان الوسمَ المخزَّن كاملاً** — لا قصَّ عند الفاصلة اللاتينية");
      check(/paymentCountsOnCase\(p, selectedCaseId\)/.test(page) && /row-unattributed-header/.test(page) && /warning-unattributed-payments/.test(page),
        "ظ٦هـ. **وسجلُّ القسم بقاعدة البطاقة، و«بلا قسم» مجموعةٌ وحدها، والتحذيرُ قرب البطاقات**");

      // ── ظ٧ — الخطأُ غيرُ المتوقَّع يُردّ ٥٠٠ بنصّه، لا رفضٌ عارٍ بلا ردّ ──
      const pI = await mkPatient("ظ٧ خطأ غير متوقع", 1, 100000);
      const payI = await mkPaymentRaw({ patientId: pI, branchId: 1, amount: 30000, paymentTreatmentType: "روبوت" });
      await q(`CREATE OR REPLACE FUNCTION pay_guard_boom() RETURNS trigger AS $$
               BEGIN RAISE EXCEPTION 'عطلٌ مصطنع للاختبار'; END $$ LANGUAGE plpgsql`);
      await q(`CREATE TRIGGER pay_guard_boom_t BEFORE UPDATE OR DELETE ON payments
               FOR EACH ROW WHEN (OLD.id = ${payI}) EXECUTE FUNCTION pay_guard_boom()`);
      try {
        const rI1 = await deletePaymentHttp(payI, S.admin, "حذف");
        check(rI1.status === 500 && /لم يُحذف شيء/.test(rI1.body?.message ?? ""), "ظ٧أ. **حذفُ الدفعة: ٥٠٠ برسالةٍ عربية**", JSON.stringify(rI1));
        const rI2 = await patchPayment(payI, S.recvOk, { amount: 35000, reason: "طلب" });
        same("ظ٧ب. الطلبُ يُقدَّم (لا يكتب الدفعة)", rI2.status, 202);
        const fcrI = await pendingFcrFor(payI);
        const rI3 = await approveCorrectionHttp(fcrI.id, S.admin);
        check(rI3.status === 500 && /ما زال معلَّقاً/.test(rI3.body?.message ?? ""), "ظ٧ج. **الاعتماد: ٥٠٠ برسالةٍ عربية**", JSON.stringify(rI3));
        same("ظ٧د. **والطلبُ ما زال معلَّقاً والدفعةُ كما هي**", [(await getFcr(fcrI.id))?.status, (await getPayment(payI))?.amount], ["pending", 30000]);
        await q(`CREATE TRIGGER pay_guard_boom_fcr BEFORE UPDATE ON financial_correction_requests
                 FOR EACH ROW WHEN (OLD.id = ${fcrI.id}) EXECUTE FUNCTION pay_guard_boom()`);
        const rI4 = await rejectCorrectionHttp(fcrI.id, S.admin);
        check(rI4.status === 500 && /ما زال معلَّقاً/.test(rI4.body?.message ?? ""), "ظ٧هـ. **الرفض: ٥٠٠ برسالةٍ عربية**", JSON.stringify(rI4));
      } finally {
        await q(`DROP TRIGGER IF EXISTS pay_guard_boom_t ON payments`);
        await q(`DROP TRIGGER IF EXISTS pay_guard_boom_fcr ON financial_correction_requests`);
        await q(`DROP FUNCTION IF EXISTS pay_guard_boom()`);
      }
      const fcrILeft = await pendingFcrFor(payI);
      if (fcrILeft) await rejectCorrectionHttp(fcrILeft.id, S.admin);
      same("ظ٧و. **ومعرّفٌ ليس رقماً ⟵ ٤٠٠ في الحذف والتعديل** (كان استعلاماً يرمي خارجَ كلّ `try`)",
        [(await deletePaymentHttp("abc" as any, S.recvOk, "حذف")).status, (await patchPayment("abc" as any, S.recvOk, { amount: 1, reason: "x" })).status], [400, 400]);

      // ── ظ٨ — القيد: فرعٌ بلا حسابات لا يجعل التصحيحَ مستحيلاً، والفترةُ المغلقة ٤٠٩ بنصّها ──
      await q(`INSERT INTO branches (id,name) VALUES (7,'فرعٌ بلا دليل حسابات — اختبار') ON CONFLICT DO NOTHING`);
      await q(`DELETE FROM chart_of_accounts WHERE branch_id = 7`);
      const pJ = await mkPatient("ظ٨ فرع بلا حسابات", 7, 100000);
      const payJ = (await q<{ id: number }>(`INSERT INTO payments (patient_id, branch_id, amount, payment_treatment_type)
        VALUES ($1,7,40000,'روبوت') RETURNING id`, [pJ]))[0].id;
      const rJ = await patchPayment(payJ, S.admin, { amount: 45000, reason: "تصحيح في فرعٍ بلا دليل" });
      same("ظ٨أ. **التصحيحُ في فرعٍ بلا صندوق ينجح (٢٠٠) — كما ينجح الإنشاء**", rJ.status, 200);
      same("ظ٨ب. والمبلغُ صُحّح", (await getPayment(payJ))?.amount, 45000);
      same("ظ٨ج. **ولا قيدَ (كالإنشاء)، والتدقيقُ يقول ذلك**",
        [(await journalFor(payJ)).length, (await auditNotes("payment", payJ)).some((n) => n.includes("بلا قيدٍ محاسبيّ جديد"))], [0, true]);
      const pK = await mkPatient("ظ٨ فترة مغلقة", 1, 100000);
      const payK = await mkPaymentRaw({ patientId: pK, branchId: 1, amount: 60000, paymentTreatmentType: "روبوت" });
      await q(`UPDATE payments SET date = '2025-02-15 10:00:00' WHERE id=$1`, [payK]);
      const per = (await q<{ id: number }>(`INSERT INTO accounting_periods (period_name, start_date, end_date, status)
        VALUES ('اختبار-مغلقة-2025-02','2025-02-01','2025-02-28','closed') RETURNING id`))[0].id;
      try {
        const rK = await patchPayment(payK, S.admin, { amount: 65000, reason: "في فترةٍ مغلقة" });
        check(rK.status === 409 && /الفترةُ المحاسبيةُ لتاريخ 2025-02-15 مغلقة/.test(rK.body?.message ?? ""),
          "ظ٨د. **فترةٌ مغلقة ⟵ ٤٠٩ بنصٍّ عربيّ يقول التاريخ**", JSON.stringify(rK));
        same("ظ٨هـ. ولم يتغيّر شيء", (await getPayment(payK))?.amount, 60000);
      } finally {
        await q(`DELETE FROM accounting_periods WHERE id=$1`, [per]);
      }

      // ── ظ٩ — الاسترجاع: المالُ والجلساتُ بقاعدة البطاقة نفسِها ──
      const pL = await mkPatient("ظ٩ استرجاع", 1, 0);
      await q(`UPDATE patients SET is_physiotherapy = true, physio_plan = NULL, treatment_type = NULL WHERE id=$1`, [pL]);
      const cL = await mkCase(pL, "physiotherapy", 0);
      await mkPaymentRaw({ patientId: pL, branchId: 1, amount: 250000, paymentTreatmentType: "روبوت", sessionCount: 10, caseId: cL });
      await mkPaymentRaw({ patientId: pL, branchId: 1, amount: 150000, paymentTreatmentType: "روبوت", sessionCount: 6, caseId: null });
      const moneyL = await caseMoneyTx(db as any, cL);
      const stateL = await physioSessionStateTx(db as any, pL, cL);
      same("ظ٩أ. صافي مال القسم ٢٥٠ ألفاً (بلا قسم خارجه)", moneyL.net, 250000);
      same("ظ٩ب. **وجلساتُه المشتراة عشرٌ لا ستَّ عشرة** — جلساتُ «بلا قسم» خارجه كمالِها",
        stateL.state.find((r) => r.treatmentType === "روبوت")?.bought, 10);

      // ── ظ١٠ — «انسبها إلى قسمها» للمسؤول وحده، وطلبٌ قُدّم وهي بلا قسم ثمّ تبنّاها قسمُها لا يتقادم ──
      const pM = await mkPatient("ظ١٠ انسبها", 1, 200000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pM]);
      const cM = await mkCase(pM, "physiotherapy", 200000);
      const payM = await mkPaymentRaw({ patientId: pM, branchId: 1, amount: 20000, paymentTreatmentType: "روبوت", caseId: null });
      same("ظ١٠أ. غيرُ المسؤول ⟵ ٤٠٣", (await http("POST", `/api/payments/${payM}/rehome`, S.mgr)).status, 403);
      const rM = await http("POST", `/api/payments/${payM}/rehome`, S.admin);
      same("ظ١٠ب. **المسؤولُ ينسبها (٢٠٠) فتصير على قسمها**", [rM.status, await caseOfPayment(payM)], [200, cM]);
      same("ظ١٠ج. ومرّةً ثانية ⟵ ٤٠٩ (على قسمها)", (await http("POST", `/api/payments/${payM}/rehome`, S.admin)).status, 409);
      const pN = await mkPatient("ظ١٠ طلب ثم تبنّي", 1, 0);
      const payN = await mkPaymentRaw({ patientId: pN, branchId: 1, amount: 15000, paymentTreatmentType: "روبوت", caseId: null });
      same("ظ١٠د. طلبُ تصحيحٍ وهي بلا قسم ⟵ ٢٠٢", (await patchPayment(payN, S.recvOk, { amount: 18000, reason: "طلب" })).status, 202);
      const ensuredN = await ensureCase(pN, "physiotherapy");
      same("ظ١٠هـ. ثمّ فُتح قسمُها فتبنّاها", await caseOfPayment(payN), ensuredN?.id);
      const rN = await approveCorrectionHttp((await pendingFcrFor(payN)).id, S.admin);
      same("ظ١٠و. **والاعتمادُ يمرّ (٢٠٠) — التبنّي ليس تقادماً**", [rN.status, (await getPayment(payN))?.amount], [200, 18000]);

      // ── ظ١١ — إعادةُ النسبة تكتب صفَّ الدفعة وحده: لا مزامنةَ تفتح قسماً أو تحرّك كلفةً أو تنسب غيرَها (تحقّقُ الفرع ٢٠٢٦-١١-٢٩) ──
      //  الأقسامُ هنا **تلقائيةُ الكلفة** (`auto`) — أرضيّةُ المزامنة تتخطّى اليدوية، فبها وحدها يظهر العطب.
      const mkAutoCase = async (pid: number, type: string, cost: number) => (await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source) VALUES ($1,1,$2,$3,'auto') RETURNING id`,
        [pid, type, cost]))[0].id;
      const casesOf = async (pid: number) => (await q<{ case_type: string; cost: number }>(
        `SELECT case_type, cost FROM patient_cases WHERE patient_id=$1 ORDER BY id`, [pid])).map((c) => [c.case_type, Number(c.cost)]);
      const revenueOf = async (payId: number) => (await q<{ code: string; status: string }>(
        `SELECT a.account_code AS code, e.status FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           JOIN chart_of_accounts a ON a.id = l.account_id
          WHERE e.source_type='payment' AND e.source_id=$1 AND l.credit > 0 ORDER BY e.id`, [payId])).map((r) => `${r.code}:${r.status}`);
      const pOther = await mkPatient("ظ١١ مريضٌ آخر", 1, 0);
      const cOther = await mkAutoCase(pOther, "physiotherapy", 0);

      //  ظ١١أ–ج: طرفٌ مدفوعٌ كاملاً وعلاجٌ طبيعيّ، ودفعةُ أطرافٍ على قسم مريضٍ آخر يُصحَّح مبلغُها.
      const pO = await mkPatient("ظ١١ طرفٌ وعلاج", 1, 1500000);
      await q(`UPDATE patients SET is_amputee = true, is_physiotherapy = true WHERE id=$1`, [pO]);
      const cOPros = await mkAutoCase(pO, "prosthetic", 1000000);
      await mkAutoCase(pO, "physiotherapy", 500000);
      await mkPaymentRaw({ patientId: pO, branchId: 1, amount: 1000000, paymentTreatmentType: "أطراف صناعية", caseId: cOPros });
      const payO = await mkPaymentRaw({ patientId: pO, branchId: 1, amount: 200000, paymentTreatmentType: "أطراف صناعية", caseId: cOther });
      const rO = await patchPayment(payO, S.admin, { amount: 210000, reason: "تصحيح مبلغ دفعة الأطراف" });
      same("ظ١١أ. التصحيحُ ٢٠٠ والدفعةُ على قسم أطرافها", [rO.status, await caseOfPayment(payO)], [200, cOPros]);
      same("ظ١١ب. **وكلفةُ القسمين كما كانت** — لا أرضيّةَ ترفع الطرفَ إلى مدفوعه وتسحب الفرقَ من العلاج الطبيعيّ بلا قيد كلفة",
        await casesOf(pO), [["prosthetic", 1000000], ["physiotherapy", 500000]]);
      const cardO = await cardOf(pO, cOPros);
      same("ظ١١ج. **وبطاقةُ الطرف تقول الحقيقة**: المدفوعُ ١٬٢١٠٬٠٠٠ فوق كلفته (رصيدٌ ظاهر لا كلفةٌ تُخترع)",
        [cardO?.paid, cardO?.remaining], [1210000, -210000]);

      //  ظ١١د–ح: علاجٌ طبيعيّ وحده بكلفةٍ تشتقّ جلساتها (روبوت)، ودفعةُ مساند على قسم مريضٍ آخر.
      const pS = await mkPatient("ظ١١ علاجٌ وحده", 1, 600000);
      await q(`UPDATE patients SET is_physiotherapy = true, treatment_type = 'روبوت', physio_plan = NULL WHERE id=$1`, [pS]);
      const cSPhy = await mkAutoCase(pS, "physiotherapy", 600000);
      await mkPaymentRaw({ patientId: pS, branchId: 1, amount: 75000, paymentTreatmentType: "روبوت", sessionCount: 1, caseId: cSPhy });
      const paySup = await mkPaymentRaw({ patientId: pS, branchId: 1, amount: 250000, paymentTreatmentType: "مساند طبية", caseId: cOther });
      const sessionsOf = async () => {
        const st = await physioSessionStateTx(db as any, pS, cSPhy);
        return [st.state.find((r) => r.treatmentType === "روبوت")?.bought ?? null, st.source];
      };
      const sessions0 = await sessionsOf();
      same("ظ١١د٠. تمهيد: ثماني جلسات «روبوت» مشتقّةٌ من كلفة القسم (٦٠٠ ألف ÷ ٧٥ ألفاً)", sessions0, [8, "cost"]);
      const rRehomeS = await http("POST", `/api/payments/${paySup}/rehome`, S.admin);
      check(rRehomeS.status === 409 && /ولا قسمَ المساند الطبية لهذا المريض/.test(rRehomeS.body?.message ?? ""),
        "ظ١١د. **«انسبها» لدفعة مساندٍ ولا قسمَ مساندٍ للمريض ⟵ ٤٠٩ بالسبب** — لا قسمَ يُفتح ولا نسبةَ إلى قسمٍ من نوعٍ آخر", JSON.stringify(rRehomeS));
      same("ظ١١هـ. ولم يتغيّر شيء: الدفعةُ حيث كانت، والأقسامُ كما هي", [await caseOfPayment(paySup), await casesOf(pS)], [cOther, [["physiotherapy", 600000]]]);
      const rS = await patchPayment(paySup, S.admin, { amount: 260000, reason: "تصحيح مبلغ دفعة المساند" });
      same("ظ١١و. **وتصحيحُ مبلغها ٢٠٠: تُفكّ من قسم المريض الآخر وتبقى «بلا قسم»** — لا قسمَ مساندٍ يُنشأ", [rS.status, await caseOfPayment(paySup), await casesOf(pS)],
        [200, null, [["physiotherapy", 600000]]]);
      same("ظ١١ز. **وجلساتُ العلاج الطبيعيّ المشتقّة من الكلفة كما كانت** (كانت تسقط من ٨ إلى ١ بسحب الكلفة)", await sessionsOf(), sessions0);
      check((await auditNotes("payment", paySup)).some((n) => n.includes("فُكّت الدفعة من قسم مريضٍ آخر") && n.includes("بقيت بلا قسم")),
        "ظ١١ح. وسطرُ تدقيقٍ يقول الفكَّ وأنها بقيت بلا قسم", JSON.stringify(await auditNotes("payment", paySup)));

      //  ظ١١ط–ك: دفعتان «روبوت» بلا قسم — تصحيحُ الأولى لا ينسب الثانية.
      const pT = await mkPatient("ظ١١ دفعتان بلا قسم", 1, 300000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pT]);
      const cTPhy = await mkAutoCase(pT, "physiotherapy", 300000);
      const payT1 = await mkPaymentRaw({ patientId: pT, branchId: 1, amount: 50000, paymentTreatmentType: "روبوت", caseId: null });
      const payT2 = await mkPaymentRaw({ patientId: pT, branchId: 1, amount: 60000, paymentTreatmentType: "روبوت", caseId: null });
      same("ظ١١ط. تمهيد: قيدُ الدفعتين على 4900", [await revenueOf(payT1), await revenueOf(payT2)], [["4900:posted"], ["4900:posted"]]);
      await patchPayment(payT1, S.admin, { amount: 55000, reason: "تصحيح الأولى" });
      same("ظ١١ي. **الأولى على قسمها وقيدُها أُعيد بحسابه؛ والثانيةُ كما هي** — بلا قسم ولا قيدٍ جديد",
        [await caseOfPayment(payT1), await revenueOf(payT1), await caseOfPayment(payT2), await revenueOf(payT2)],
        [cTPhy, ["4900:reversed", "4100:posted"], null, ["4900:posted"]]);
      same("ظ١١ك. **ولا سطرَ تدقيقٍ على الثانية** — لم يمسّها شيء", (await auditNotes("payment", payT2)).length, 0);

      // ── ظ١٢ — التبنّي عند فتح القسم يعيد القيدَ بحساب القسم (والفترةُ المغلقة لا تمنع الفتح) ──
      const pU = await mkPatient("ظ١٢ تبنّي بقيد", 1, 0);
      const payU = await mkPaymentRaw({ patientId: pU, branchId: 1, amount: 40000, paymentTreatmentType: null, caseId: null });
      const payUPros = await mkPaymentRaw({ patientId: pU, branchId: 1, amount: 10000, paymentTreatmentType: "روبوت", caseId: null });
      await q(`UPDATE journal_lines SET account_id = (SELECT id FROM chart_of_accounts WHERE account_code='4100')
                WHERE credit > 0 AND entry_id IN (SELECT id FROM journal_entries WHERE source_type='payment' AND source_id=$1)`, [payUPros]);
      const ensuredU = await ensureCase(pU, "physiotherapy");
      same("ظ١٢أ. **دفعةٌ بلا وسم قُيّدت على 4900 تبنّاها القسمُ فأُعيد قيدُها على 4100**",
        [await caseOfPayment(payU), await revenueOf(payU)], [ensuredU?.id, ["4900:reversed", "4100:posted"]]);
      check((await auditNotes("payment", payU)).some((n) => n.includes("عند فتحه") && n.includes("أُعيد قيدُها بحساب إيراد قسمها (4900 ⟵ 4100)")),
        "ظ١٢ب. وسطرُ التبنّي يقول إعادةَ القيد", JSON.stringify(await auditNotes("payment", payU)));
      same("ظ١٢ج. **وقيدٌ على حسابه الصحيح لا يُمسّ** — لا عكسَ بلا داعٍ", [await caseOfPayment(payUPros), await revenueOf(payUPros)], [ensuredU?.id, ["4100:posted"]]);
      const pW = await mkPatient("ظ١٢ تبنّي في فترة مغلقة", 1, 0);
      const payW = await mkPaymentRaw({ patientId: pW, branchId: 1, amount: 30000, paymentTreatmentType: null, caseId: null });
      await q(`UPDATE payments SET date = '2025-03-15 10:00:00' WHERE id=$1`, [payW]);
      const perW = (await q<{ id: number }>(`INSERT INTO accounting_periods (period_name, start_date, end_date, status)
        VALUES ('اختبار-مغلقة-2025-03','2025-03-01','2025-03-31','closed') RETURNING id`))[0].id;
      try {
        //  فشلُ الفتح يصير تأكيداً ساقطاً لا انهياراً للحزمة.
        const ensuredW: any = await ensureCase(pW, "physiotherapy").catch((e: any) => ({ error: String(e?.message ?? e) }));
        same("ظ١٢د. **الفترةُ المغلقة لا تمنع فتحَ القسم ولا التبنّي** — والقيدُ القديم كما هو بلا نصف عكس",
          [ensuredW?.created, await caseOfPayment(payW), await revenueOf(payW)], [true, ensuredW?.id, ["4900:posted"]]);
        check((await auditNotes("payment", payW)).some((n) => n.includes("الفترةُ المحاسبيةُ لتاريخ 2025-03-15 مغلقة")),
          "ظ١٢هـ. وسطرُ التبنّي يقول لماذا بقي القيدُ على 4900", JSON.stringify(await auditNotes("payment", payW)));
      } finally {
        await q(`DELETE FROM accounting_periods WHERE id=$1`, [perW]);
      }
    }

    // ══ قسم ع — «سداد من المتبقي» (طلبُ المالك ٢٠٢٦-١١-٣٠، واقعةُ فوزية فياض جوبان) ═══════════════════════════
    //  مريضُ علاجٍ طبيعيّ عليه ٥٠ ألفاً: الموظّفُ يكتب أيَّ مبلغٍ حتى المتبقي بلا جلسات، والأكثرُ يُردّ بلا كتابة.
    {
      const revenueOf = async (payId: number) => (await q<{ code: string; status: string }>(
        `SELECT a.account_code AS code, e.status FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           JOIN chart_of_accounts a ON a.id = l.account_id
          WHERE e.source_type='payment' AND e.source_id=$1 AND l.credit > 0 ORDER BY e.id`, [payId])).map((r) => `${r.code}:${r.status}`);
      const pS = await mkPatient("ع سداد المتبقي", 1, 300000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pS]);
      const [cS] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type, cost) VALUES ($1,'physiotherapy',300000) RETURNING id`, [pS]);
      await mkPaymentRaw({ patientId: pS, branchId: 1, amount: 250000, paymentTreatmentType: "روبوت", sessionCount: 4, caseId: cS.id });
      const settle = (amount: any, extra: any = {}) =>
        http("POST", "/api/payments", S.recvOk, { patientId: pS, branchId: 1, amount, settleCaseId: cS.id, ...extra });

      const over = await settle(60000);
      same("ع١. **أكثرُ من المتبقي (٦٠ ألفاً على ٥٠) يُردّ ٤٠٠ ولا صفَّ يُكتب**", [over.status, await paymentCount(pS)], [400, 1]);
      check(String(over.body?.message ?? "").includes("أكبر من المتبقي"), "ع١ب. والسببُ يقول المتبقي", JSON.stringify(over.body));

      const ok = await settle(20000);
      check(ok.status === 201, "ع٢. **٢٠ ألفاً تُقبل** بلا نوع جلسة ولا عدد", JSON.stringify(ok.body));
      const row = ok.body?.id ? await getPayment(ok.body.id) : null;
      same("ع٢ب. وصفُّها على قسم العلاج الطبيعيّ بوسم «علاج طبيعي» وبلا جلسات",
        [row?.case_id, row?.payment_treatment_type, row?.session_count, row?.amount], [cS.id, "علاج طبيعي", null, 20000]);
      same("ع٢ج. **وقيدُها على إيراد العلاج الطبيعيّ (4100)**", ok.body?.id ? await revenueOf(ok.body.id) : null, ["4100:posted"]);

      const over2 = await settle(30001);
      same("ع٣. **والمتبقي صار ٣٠ ألفاً: ٣٠٬٠٠١ يُردّ**", [over2.status, await paymentCount(pS)], [400, 2]);
      const exact = await settle(30000);
      same("ع٣ب. **والمتبقي كاملاً يُقبل**", exact.status, 201);
      const zero = await settle(1000);
      same("ع٣ج. **ولا سدادَ بعد أن صار المتبقي صفراً**", [zero.status, await paymentCount(pS)], [400, 3]);

      const pT = await mkPatient("ع قسم ليس له", 1, 300000);
      const [cT] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type, cost) VALUES ($1,'physiotherapy',300000) RETURNING id`, [pT]);
      const foreign = await http("POST", "/api/payments", S.recvOk, { patientId: pS, branchId: 1, amount: 1000, settleCaseId: cT.id });
      same("ع٤. **قسمُ مريضٍ آخر يُردّ**", [foreign.status, await paymentCount(pS)], [400, 3]);
      const [cP] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type, cost) VALUES ($1,'prosthetic',900000) RETURNING id`, [pT]);
      const pros = await http("POST", "/api/payments", S.recvOk, { patientId: pT, branchId: 1, amount: 1000, settleCaseId: cP.id });
      same("ع٥. **والسدادُ هذا لقسم العلاج الطبيعيّ وحده** (قسمُ الأطراف بمساره)", [pros.status, await paymentCount(pT)], [400, 0]);
      const withEntries = await http("POST", "/api/payments", S.recvOk, {
        patientId: pT, branchId: 1, amount: 1000, settleCaseId: cT.id,
        treatmentEntries: [{ treatmentType: "روبوت", sessionCount: 1, cost: 75000 }] });
      same("ع٦. **ولا جلساتَ مع السداد**", [withEntries.status, await paymentCount(pT)], [400, 0]);
      const denied = await http("POST", "/api/payments", S.recvDenied, { patientId: pT, branchId: 1, amount: 1000, settleCaseId: cT.id });
      same("ع٧. **وبوّابةُ «إضافة دفعات» قبله**", [denied.status, await paymentCount(pT)], [403, 0]);
      const b2 = await http("POST", "/api/payments", S.recvB2, { patientId: pT, branchId: 2, amount: 1000, settleCaseId: cT.id });
      same("ع٨. **ونطاقُ الفرع قبله**", [b2.status, await paymentCount(pT)], [403, 0]);
      //  تزامن: دفعتان كلٌّ منهما ٢٠٠ ألف على متبقٍّ ٣٠٠ — واحدةٌ فقط تمرّ.
      const race = await Promise.all([
        http("POST", "/api/payments", S.recvOk, { patientId: pT, branchId: 1, amount: 200000, settleCaseId: cT.id }),
        http("POST", "/api/payments", S.recvOk, { patientId: pT, branchId: 1, amount: 200000, settleCaseId: cT.id }),
      ]);
      same("ع٩. **دفعتان متزامنتان لا تتجاوزان المتبقي معاً** (القفلُ)", [race.map((r) => r.status).sort(), await paymentCount(pT)], [[201, 400], 1]);
    }

    // ══ قسم غ — «إعادة جلسات الدفعة المحذوفة» (§4.jx — طلبُ المالك ٢٠٢٦-١٢-١٧، تتمّةُ واقعة جهاد محمد) ═══════════════
    //  صفُّ ١٠ جلسات بـ٣٥٠ ألفاً يُحذف فيبقى متبقٍّ ٣٥٠ ألفاً؛ إعادةُ المبلغ تعيد الجلسات بنوعها وعددها بلا كلفةٍ جديدة، ومرّةً واحدة.
    {
      const pR = await mkPatient("غ إعادة الجلسات", 1, 350000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pR]);
      const [cR] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type, cost) VALUES ($1,'physiotherapy',350000) RETURNING id`, [pR]);
      const listOf = async (sess: any = S.recvOk, caseId: number = cR.id) =>
        http("GET", `/api/patients/${pR}/restorable-deleted-sessions?caseId=${caseId}`, sess);
      const costOf = async () => Number((await q<{ cost: number }>(`SELECT cost FROM patient_cases WHERE id=$1`, [cR.id]))[0].cost);

      //  (١) طريقُ الطلب والاعتماد — كما وقع: الموظّفُ يطلب الحذف بسببه والمسؤولُ يعتمد.
      const payA = await mkPaymentRaw({ patientId: pR, branchId: 1, amount: 350000, paymentTreatmentType: "تمارين", sessionCount: 10, caseId: cR.id });
      same("غ٠. **قبل الحذف لا شيءَ يُعاد**", (await listOf()).body, []);
      const reqDel = await http("DELETE", `/api/payments/${payA}`, S.recvOk, { reason: "يجب ان يسجل خيار البطاقة" });
      same("غ٠ب. طلبُ الحذف معلَّق", reqDel.status, 202);
      const reqId = reqDel.body?.request?.id;
      const appr = await http("POST", `/api/admin/payment-corrections/${reqId}/approve`, S.admin, {});
      same("غ٠ج. والاعتمادُ يحذف الصفّ والكلفةُ باقية", [appr.status, await paymentCount(pR), await costOf()], [200, 0, 350000]);

      const l1 = await listOf();
      same("غ١. **المحذوفةُ تظهر بنوعها وعددها ومبلغها وسببها وطالبها**",
        [l1.status, l1.body?.length, l1.body?.[0]?.paymentId, l1.body?.[0]?.treatmentType, l1.body?.[0]?.sessionCount,
          l1.body?.[0]?.amount, l1.body?.[0]?.reason, l1.body?.[0]?.deletedBy],
        [200, 1, payA, "تمارين", 10, 350000, "يجب ان يسجل خيار البطاقة", "ريام"]);
      same("غ١ب. **ولا يراها مَن لا يضيف دفعات ولا فرعٌ آخر**",
        [(await listOf(S.recvDenied)).status, (await listOf(S.recvB2)).status], [403, 404]);

      //  العميلُ يرسل نوعاً وعدداً مزوَّرين — الخادمُ يكتب ما في لقطة الحذف.
      const restore = await http("POST", "/api/payments", S.recvOk, {
        patientId: pR, branchId: 1, amount: 350000, settleCaseId: cR.id, restoresPaymentId: payA,
        paymentTreatmentType: "روبوت", sessionCount: 99 });
      check(restore.status === 201, "غ٢. **إعادةُ المبلغ تُقبل**", JSON.stringify(restore.body));
      const row = restore.body?.id ? await getPayment(restore.body.id) : null;
      same("غ٢ب. **والصفُّ بنوع المحذوفة وعددها لا بما أرسله العميل، على القسم نفسِه، مربوطٌ بها**",
        [row?.case_id, row?.payment_treatment_type, row?.session_count, row?.amount, row?.restores_payment_id, row?.is_free_sessions],
        [cR.id, "تمارين", 10, 350000, payA, false]);
      same("غ٢ج. **ولا كلفةَ جديدة — والمتبقي صفر**", [await costOf()], [350000]);
      same("غ٢د. ولا تعود المحذوفةُ تُعرض", (await listOf()).body, []);

      const again = await http("POST", "/api/payments", S.recvOk, {
        patientId: pR, branchId: 1, amount: 1, settleCaseId: cR.id, restoresPaymentId: payA });
      same("غ٣. **ولا تُعاد مرّتين** (والمتبقي صفرٌ أصلاً)", [again.status, await paymentCount(pR)], [400, 1]);

      //  (٢) المسؤولُ يحذف مباشرةً — والسببُ من سطر التدقيق؛ ثمّ إعادةٌ بمبلغٍ أقلّ تمرّ (تنبيهٌ لا منع).
      await q(`UPDATE patient_cases SET cost = cost + 225000 WHERE id=$1`, [cR.id]);
      const payB = await mkPaymentRaw({ patientId: pR, branchId: 1, amount: 225000, paymentTreatmentType: "روبوت", sessionCount: 3, caseId: cR.id });
      const del2 = await http("DELETE", `/api/payments/${payB}`, S.admin, { reason: "صف مكرر" });
      same("غ٤. المسؤولُ يحذف مباشرةً", [del2.status, await paymentCount(pR)], [200, 1]);
      const l2 = await listOf();
      same("غ٤ب. **وتظهر بسبب المسؤول**", [l2.body?.length, l2.body?.[0]?.paymentId, l2.body?.[0]?.sessionCount, l2.body?.[0]?.reason?.startsWith("صف مكرر")],
        [1, payB, 3, true]);
      const wrongCase = await http("POST", "/api/payments", S.recvOk, {
        patientId: pR, branchId: 1, amount: 1000, settleCaseId: cR.id, restoresPaymentId: payA });
      same("غ٥. **محذوفةٌ أُعيدت من قبل تُردّ ٤٠٩ بلا كتابة**", [wrongCase.status, await paymentCount(pR)], [409, 1]);
      const bad = await http("POST", "/api/payments", S.recvOk, {
        patientId: pR, branchId: 1, amount: 1000, settleCaseId: cR.id, restoresPaymentId: "x" });
      same("غ٥ب. ومعرّفٌ غيرُ صالح ٤٠٠", bad.status, 400);
      const less = await http("POST", "/api/payments", S.recvOk, {
        patientId: pR, branchId: 1, amount: 200000, settleCaseId: cR.id, restoresPaymentId: payB });
      const rowB = less.body?.id ? await getPayment(less.body.id) : null;
      same("غ٦. **مبلغٌ أقلّ يمرّ والجلساتُ كاملة**", [less.status, rowB?.session_count, rowB?.payment_treatment_type, rowB?.amount],
        [201, 3, "روبوت", 200000]);

      //  (٣) «سداد من المتبقي» بلا إعادةٍ يبقى كما كان.
      const plain = await http("POST", "/api/payments", S.recvOk, { patientId: pR, branchId: 1, amount: 25000, settleCaseId: cR.id });
      const rowP = plain.body?.id ? await getPayment(plain.body.id) : null;
      same("غ٧. **والسدادُ بلا إعادة كما كان**", [plain.status, rowP?.session_count, rowP?.restores_payment_id], [201, null, null]);

      //  (٤) الحذفُ على قسمٍ آخر أو هديةٌ لا يُعرضان.
      const payG = await mkPaymentRaw({ patientId: pR, branchId: 1, amount: 0, paymentTreatmentType: "تمارين", sessionCount: 2, caseId: cR.id, isFreeSessions: true });
      await http("DELETE", `/api/payments/${payG}`, S.admin, { reason: "هدية خطأ" });
      same("غ٨. **حذفُ الهدية لا يُعرض للإعادة**", (await listOf()).body, []);

      //  (٥) **السلسلة** (مراجعةُ PR 950): أ تُحذف ⟵ ب تعيدها ⟵ ب تُحذف — حقٌّ واحد لا حقّان.
      const pC = await mkPatient("غ سلسلة الإعادة", 1, 175000);
      await q(`UPDATE patients SET is_physiotherapy = true WHERE id=$1`, [pC]);
      const [cC] = await q<{ id: number }>(
        `INSERT INTO patient_cases (patient_id, case_type, cost) VALUES ($1,'physiotherapy',175000) RETURNING id`, [pC]);
      const listC = async () => http("GET", `/api/patients/${pC}/restorable-deleted-sessions?caseId=${cC.id}`, S.recvOk);
      const payCA = await mkPaymentRaw({ patientId: pC, branchId: 1, amount: 175000, paymentTreatmentType: "تمارين", sessionCount: 10, caseId: cC.id });
      await http("DELETE", `/api/payments/${payCA}`, S.admin, { reason: "حذف أ" });
      const rCB = await http("POST", "/api/payments", S.recvOk, {
        patientId: pC, branchId: 1, amount: 175000, settleCaseId: cC.id, restoresPaymentId: payCA });
      same("غ٩. الإعادةُ الأولى تُقبل", rCB.status, 201);
      const payCB = rCB.body?.id;
      const delCB = await http("DELETE", `/api/payments/${payCB}`, S.admin, { reason: "حذف ب" });
      same("غ٩ب. ودفعةُ الإعادة تُحذف", [delCB.status, await paymentCount(pC)], [200, 0]);
      const lC = await listC();
      same("غ١٠. **مرشّحٌ واحد للسلسلة — أحدثُ محذوفاتها**",
        [lC.body?.length, lC.body?.[0]?.paymentId, lC.body?.[0]?.sessionCount], [1, payCB, 10]);
      const viaRoot = await http("POST", "/api/payments", S.recvOk, {
        patientId: pC, branchId: 1, amount: 175000, settleCaseId: cC.id, restoresPaymentId: payCA });
      same("غ١٠ب. **وإعادةُ الأصل بعد حذف إعادته تُردّ ٤٠٩** (لا يُعرض)", [viaRoot.status, await paymentCount(pC)], [409, 0]);
      const rCC = await http("POST", "/api/payments", S.recvOk, {
        patientId: pC, branchId: 1, amount: 87500, settleCaseId: cC.id, restoresPaymentId: payCB });
      same("غ١١. إعادةُ المرشّح تُقبل بعشر جلسات", [rCC.status, (rCC.body?.id ? await getPayment(rCC.body.id) : null)?.session_count], [201, 10]);
      same("غ١١ب. **ولا مرشّحَ بعدها — لا عشرون جلسة**", (await listC()).body, []);
      const twice = await http("POST", "/api/payments", S.recvOk, {
        patientId: pC, branchId: 1, amount: 87500, settleCaseId: cC.id, restoresPaymentId: payCA });
      same("غ١١ج. **وإعادةٌ ثانية من أصل السلسلة ٤٠٩ بلا كتابة**", [twice.status, await paymentCount(pC)], [409, 1]);
      const sessSum = await q<{ n: number }>(`SELECT COALESCE(SUM(session_count),0)::int AS n FROM payments WHERE patient_id=$1`, [pC]);
      same("غ١١د. **ومجموعُ الجلسات الحيّة ١٠ لا ٢٠**", sessSum[0].n, 10);
    }

    console.log(`\n${failures === 0 ? "✅ كل فحوص صلاحية الدفعات ونطاق الفرع نجحت"
      : `❌ ${failures} فشل`}\n`);
  } finally {
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]);
    //  فرعُ قسم ظ٨ (بلا دليل حسابات) — إن بقي ما يشير إليه فلا بأس في نسخة الاختبار.
    await q(`DELETE FROM branches WHERE id = 7`).catch(() => undefined);
    httpServer.close();
    await new Promise((r) => setTimeout(r, 50));
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
