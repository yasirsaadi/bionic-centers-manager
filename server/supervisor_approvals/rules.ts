// **الأوامرُ التي تنتظر اعتمادَ المسؤول من المشرف العام للعلاج الطبيعي** (§4.kk) — القائمةُ كلُّها هنا.
//
// كلُّ قاعدةٍ تقول: أيُّ نقطة، وأيُّ هدفٍ يخصّ العلاجَ الطبيعي (`scope` ⟵ `null` يمرّ الأمرُ كما كان بلا أيّ تغيير)، وكيف يُوصَف للمسؤول،
// وبصمةُ ما يمسّه. **ولا قاعدةَ لما يبقى للمسؤول وحده بقراره**: المستخدمون والصلاحيات، وإعداداتُ النظام، وقاصةُ الدكتور، والحذفُ النهائي.
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { formatMoney } from "@shared/digits";
import { DISCOUNT_REASON_LABELS, isDiscountReason } from "@shared/discount";
import { PHYSIO_TREATMENT_TYPES, physioEntryCost } from "@shared/pricing";
import { baghdadTodayYmd } from "@shared/visit_date";
import { installmentCount, parseInstallmentInput } from "@shared/installments";
import { insertPaymentSchema } from "@shared/schema";
import { paymentRowBody } from "../payments/request_body";
import { deviceServiceOfPaymentType } from "@shared/device_attribution";
import { isPhysioCenterName, isYmd, reserveOfWithdrawKind, RESERVE_LABELS, type ReserveKey } from "@shared/cash_book";
import { planHasSessions } from "../physio_plans/execution";
import { planHasAssessments } from "../physio_plans/assessments";
import { hasPrintedSheetTx } from "../physio_plans/sheets";
import { scopeReachesPatient } from "../patients/branch_access";

export interface GateContext {
  /** مجموعاتُ المسار. */
  m: RegExpExecArray;
  body: any;
  /** الفرعُ النشط في جلسة الطالب — فرعُ علاجٍ طبيعيّ دائماً حين تُسأل القاعدة. */
  branchId: number;
}
export interface GateScope {
  patientId: number | null;
  /** مفتاحُ الهدف — طلبٌ مفتوحٌ واحد لكلّ (أمر، هدف). */
  target: string;
  lines: string[];
  /** سببٌ في الجسم نفسِه — فلا يُسأل عنه ثانيةً. */
  reason?: string | null;
}
export interface GateRule {
  key: string;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  re: RegExp;
  title: string;
  /** `admin` بسلطة المسؤول في فرع الطلب · `requester` بصلاحيات الطالب واسمه (الخصمُ وما يشترط اختصاصَه). */
  replay: "admin" | "requester";
  /** يُسأل عن سببٍ مكتوب إن لم يكن في الجسم. */
  needsReason: boolean;
  scope: (c: GateContext) => Promise<GateScope | null>;
  /**
   * فرعُ الصفّ — لما تصله نقطتُه في كلّ الفروع بعلَم المشرف (الخططُ والجلسات): يُحكم بفرع الصفّ لا بالفرع النشط، وإلّا نُفّذ مباشرةً من
   * فرعٍ آخر. وغيابُه = الفرعُ النشط، فنقاطُ ما عداه لا تكتب خارجَه.
   */
  branchOf?: (c: Pick<GateContext, "m">) => Promise<number | null>;
  /** بصمةُ ما يمسّه الأمر — `null` حين يتحقّق الكاتبُ نفسُه أو لا شيءَ قائماً يتغيّر. */
  stamp?: (c: GateContext) => SQL;
}

const one = async (q: SQL): Promise<any | null> => ((await db.execute(q)).rows as any[])[0] ?? null;
const int = (v: unknown): number => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 2_147_483_647 ? n : 0; };
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const ymd = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? "")).slice(0, 10);
const line = (label: string, v: unknown): string | null => (v === null || v === undefined || v === "" ? null : `${label}: ${v}`);
const lines = (...xs: (string | null | undefined | false)[]): string[] => xs.filter((x): x is string => Boolean(x));

interface Pat { id: number; branchId: number | null; name: string; code: string | null; physio: boolean; onlyPhysio: boolean }
/**
 * مريضٌ قائمٌ يصله الفرع — وإلّا `null` (فيمرّ الأمرُ إلى بابه يردّه بنصّه).
 * **و`null` بدل الفرع بلا هذين الشرطين**: لصفٍّ تحكم نقطتُه بفرعه وحده — ولو سُحبت إتاحةُ ملفّه، وإلّا مرّ بلا اعتماد.
 */
async function patientOf(id: number, branchId: number | null): Promise<Pat | null> {
  if (!id) return null;
  const r = await one(sql`SELECT id, branch_id, name, patient_code, is_physiotherapy, is_amputee, is_medical_support, deleted_at FROM patients WHERE id = ${id}`);
  if (!r) return null;
  if (branchId !== null && r.deleted_at) return null;
  if (branchId !== null && !(await scopeReachesPatient([branchId], { id: Number(r.id), branchId: r.branch_id == null ? null : Number(r.branch_id) } as any))) return null;
  const physio = r.is_physiotherapy === true;
  return { id: Number(r.id), branchId: r.branch_id, name: String(r.name ?? ""), code: r.patient_code ?? null, physio,
    onlyPhysio: physio && r.is_amputee !== true && r.is_medical_support !== true };
}
const physioPatient = async (id: number, branchId: number | null): Promise<Pat | null> => {
  const p = await patientOf(id, branchId);
  return p?.physio ? p : null;
};
const paidOf = async (patientId: number): Promise<number> =>
  Number((await one(sql`SELECT COALESCE(SUM(amount), 0)::bigint AS s FROM payments WHERE patient_id = ${patientId}`))?.s ?? 0);

/** بصمةُ صفٍّ كامل بلا طابع التحديث. */
const rowStamp = (table: string, id: number): SQL =>
  sql`SELECT md5((to_jsonb(t) - 'updated_at')::text) AS stamp FROM ${sql.raw(table)} t WHERE t.id = ${id}`;
const patientMoneyStamp = (id: number): SQL => sql`
  SELECT md5(concat_ws('|', p.deleted_at, p.total_cost, p.branch_id, p.is_physiotherapy, p.is_amputee, p.is_medical_support,
    (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE patient_id = p.id),
    (SELECT COUNT(*) FROM payments WHERE patient_id = p.id),
    (SELECT COUNT(*) FROM visits WHERE patient_id = p.id AND deleted_at IS NULL))) AS stamp
  FROM patients p WHERE p.id = ${id}`;
const caseStamp = (patientId: number): SQL => sql`
  SELECT md5(concat_ws('|', c.id, c.status, c.cost,
    (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE case_id = c.id),
    (SELECT COUNT(*) FROM payments WHERE case_id = c.id),
    (SELECT COUNT(*) FROM visits WHERE case_id = c.id AND deleted_at IS NULL))) AS stamp
  FROM patient_cases c WHERE c.patient_id = ${patientId} AND c.case_type = 'physiotherapy' ORDER BY c.id DESC LIMIT 1`;

/** أيُّ حقلٍ يقرؤه كاتبُ كلّ نقطة — لا يُنظر في الآخر: جسمٌ يحمل الاثنين لا يُري البوّابةَ أسطراً غيرَ ما يُباع. */
type SaleField = "treatmentEntries" | "entries";
interface SaleLine { treatmentType: string; sessionCount: number; isFree: boolean }
/** أسطرُ البيع كما يحسبها كاتبُ النقطة نفسُه: `new-service` بـ`normalizeEntries`، و`price-physio` بتطبيعه (الهديةُ أيُّ قيمةٍ صادقة). */
const saleEntries = (body: any, field: SaleField): SaleLine[] =>
  (Array.isArray(body?.[field]) ? body[field] as any[] : []).map((e: any) => ({
    treatmentType: field === "entries" ? String(e?.treatmentType || "") : typeof e?.treatmentType === "string" ? e.treatmentType : "",
    sessionCount: Math.max(0, Math.floor(Number(e?.sessionCount) || 0)),
    isFree: field === "entries" ? Boolean(e?.isFree) : e?.isFree === true,
  })).filter((e) => PHYSIO_TREATMENT_TYPES.includes(e.treatmentType));
/** الخصمُ المطلوب في جسم الحفظ — `null` حين يُباع بالسعر الكامل (فيمرّ بلا اعتماد كما كان). */
function wantedDiscount(body: any, field: SaleField): { original: number; final: number; free: boolean; reason: string; note: string } | null {
  const d = body?.discount;
  if (!d || typeof d !== "object") return null;
  const original = saleEntries(body, field).reduce((s, e) => s + physioEntryCost(e), 0);
  const free = d.isFree === true;
  const hasFinal = d.finalPrice !== undefined && d.finalPrice !== null && d.finalPrice !== "";
  if (!free && (!hasFinal || Number(d.finalPrice) === original)) return null;
  return { original, final: free ? 0 : Number(d.finalPrice), free, reason: str(d.reason), note: str(d.note) };
}
const discountLines = (d: NonNullable<ReturnType<typeof wantedDiscount>>, body: any, field: SaleField): string[] => [
  ...saleEntries(body, field).filter((e) => e.sessionCount > 0)
    .map((e) => `${e.treatmentType}: ${e.sessionCount} جلسة${e.isFree ? " (مهداة)" : ""}`),
  `السعر: ${formatMoney(d.original)} ← ${d.free ? "مجّاناً" : formatMoney(d.final)}`,
  ...(!d.free && d.original > d.final ? [`الخصم: ${formatMoney(d.original - d.final)}`] : []),
  ...(body?.initialPayment !== undefined && body?.initialPayment !== null && body?.initialPayment !== ""
    ? [`المدفوع الآن: ${formatMoney(Number(body.initialPayment) || 0)} — يُقيَّد يوم الاعتماد`] : []),
];
const discountReason = (d: { reason: string; note: string; free: boolean }): string =>
  [isDiscountReason(d.reason) ? DISCOUNT_REASON_LABELS[d.reason] : d.free ? "خدمة مجّانية" : d.reason, d.note].filter(Boolean).join(" — ");

async function centerOnly(branchId: number): Promise<boolean> {
  return isPhysioCenterName((await one(sql`SELECT name FROM branches WHERE id = ${branchId}`))?.name ?? "");
}
const isPhysioBook = (c: GateContext): boolean => c.body?.book === "physio"
  && (c.body?.branchId === undefined || c.body?.branchId === null || c.body?.branchId === "" || Number(c.body.branchId) === c.branchId);

const caseRule = (key: string, method: "POST" | "DELETE", re: RegExp, title: string): GateRule => ({
  key, method, re, title, replay: "admin", needsReason: true,
  scope: async ({ m, body, branchId }) => {
    const p = await physioPatient(int(m[1]), branchId);
    if (!p) return null;
    const c = await one(sql`SELECT cost FROM patient_cases WHERE patient_id = ${p.id} AND case_type = 'physiotherapy' ORDER BY id DESC LIMIT 1`);
    return {
      patientId: p.id, target: `${p.id}`, reason: str(body?.reason) || null,
      lines: lines("القسم: العلاج الطبيعي", c && `كلفة القسم: ${formatMoney(Number(c.cost))}`, `المدفوع في الملفّ: ${formatMoney(await paidOf(p.id))}`,
        Number(body?.refundAmount) > 0 && `يُسترجَع للمريض: ${formatMoney(Number(body.refundAmount))}`, line("سبب الاسترجاع", str(body?.refundReason)),
        line("سبب ما يبقى للمركز", str(body?.retainedReason))),
    };
  },
  stamp: ({ m }) => caseStamp(int(m[1])),
});

/**
 * **الجلساتُ المهداة في البيع بلا خصم** (قرارُ المالك ٢٠٢٦-١٢-٢٨) — الأسطرُ كما يحسبها كاتبُ النقطة، و`null` حين لا هديةَ فيمرّ البيع كما كان.
 */
const giftSaleLines = (body: any, field: SaleField): string[] | null => {
  const sold = saleEntries(body, field).filter((e) => e.sessionCount > 0);
  if (!sold.some((e) => e.isFree)) return null;
  return lines(
    ...sold.map((e) => `${e.treatmentType}: ${e.sessionCount} جلسة${e.isFree ? " (مهداة)" : ""}`),
    `الكلفة: ${formatMoney(sold.reduce((n, e) => n + physioEntryCost(e), 0))}`,
    Number(body?.initialPayment) > 0 && `المدفوع الآن: ${formatMoney(Number(body.initialPayment))} — يُقيَّد يوم الاعتماد`,
  );
};
/**
 * الهديةُ في «تسجيل دفعة» بقواعد نقطتها: بندٌ `isFree === true`، أو العلَمُ العلويّ، أو جلساتٌ تُسجَّل بلا بنودٍ وبمبلغٍ صفر.
 * والسدادُ من المتبقي (`settleCaseId`) لا يكتب هديةً أبداً. و`null` = دفعةٌ بلا هدية.
 */
function giftInPayment(body: any): { types: string[]; lines: string[] } | null {
  const settle = body?.settleCaseId;
  if (settle !== undefined && settle !== null && settle !== "") return null;
  const entries: any[] = Array.isArray(body?.treatmentEntries) ? body.treatmentEntries : [];
  const allFree = body?.isFreeSessions === true;
  const amount = Number(body?.amount) || 0;
  const rows = (entries.length ? entries : [{ treatmentType: body?.paymentTreatmentType, sessionCount: body?.sessionCount, cost: amount }])
    .map((e) => ({ type: str(e?.treatmentType), count: Math.floor(Number(e?.sessionCount) || 0), cost: Number(e?.cost) || 0, free: allFree || e?.isFree === true }));
  if (!entries.length && !allFree) rows[0].free = amount <= 0 && rows[0].count > 0;
  if (!rows.some((e) => e.free)) return null;
  const paid = rows.filter((e) => !e.free).reduce((n, e) => n + e.cost, 0);
  return {
    types: rows.filter((e) => e.free).map((e) => e.type),
    lines: lines(...rows.filter((e) => e.count > 0 || e.free).map((e) => `${e.type || "بلا نوع"}: ${e.count} جلسة${e.free ? " (مهداة)" : ""}`),
      `المدفوع معها: ${formatMoney(paid)}`, paid > 0 && line("تاريخ الدفعة", ymd(body?.date) || "يوم الاعتماد"), line("ملاحظة", str(body?.notes))),
  };
}
/** مفتاحُ طلبِ بيعٍ أو دفعة: الجسمُ كلُّه — طلبان مختلفان للمريض نفسِه لا يحجب أحدُهما الآخر. */
const bodyTarget = async (patientId: number, body: any): Promise<string> =>
  `${patientId}:${(await one(sql`SELECT md5(${JSON.stringify(body ?? {})}) AS h`))?.h}`;

const discountRule = (key: string, re: RegExp, title: string, field: SaleField): GateRule => ({
  key, method: "POST", re, title, replay: "requester", needsReason: false,
  scope: async ({ m, body, branchId }) => {
    if (field === "treatmentEntries" && body?.serviceType !== "additional_therapy") return null;
    const d = wantedDiscount(body, field);
    const gift = d ? null : giftSaleLines(body, field);
    if (!d && !gift) return null;
    const p = await patientOf(int(m[1]), branchId);
    if (!p) return null;
    return { patientId: p.id, target: await bodyTarget(p.id, body), lines: d ? discountLines(d, body, field) : gift!, reason: d ? discountReason(d) || null : null };
  },
});

export const GATE_RULES: readonly GateRule[] = [
  // ══ الحذف ═══════════════════════════════════════════════════════════════════════════════════════════════
  {
    key: "patient_trash", method: "DELETE", re: /^\/api\/patients\/(\d+)$/, title: "حذف ملفّ مريض (إلى المحذوفات)", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const p = await physioPatient(int(m[1]), branchId);
      if (!p) return null;
      return { patientId: p.id, target: `${p.id}`, reason: str(body?.reason) || null,
        lines: lines(`المدفوع في الملفّ: ${formatMoney(await paidOf(p.id))}`, "يُستعاد من «المحذوفات» خلال 30 يوماً") };
    },
    stamp: ({ m }) => patientMoneyStamp(int(m[1])),
  },
  {
    key: "visit_delete", method: "DELETE", re: /^\/api\/visits\/(\d+)$/, title: "حذف زيارة", replay: "admin", needsReason: true,
    scope: async ({ m, branchId }) => {
      const v = await one(sql`SELECT v.*, c.case_type FROM visits v LEFT JOIN patient_cases c ON c.id = v.case_id WHERE v.id = ${int(m[1])} AND v.deleted_at IS NULL`);
      if (!v) return null;
      const p = await patientOf(Number(v.patient_id), Number(v.branch_id) === branchId ? null : branchId);
      if (!p || !(v.case_type ? v.case_type === "physiotherapy" : p.onlyPhysio || (p.physio && Boolean(v.treatment_type)))) return null;
      return { patientId: p.id, target: `${v.id}`,
        lines: lines(line("تاريخ الزيارة", ymd(v.visit_date)), line("النوع", v.treatment_type), line("الوصف", str(v.details) || str(v.notes))) };
    },
    stamp: ({ m }) => rowStamp("visits", int(m[1])),
  },
  {
    key: "document_delete", method: "DELETE", re: /^\/api\/documents\/(\d+)$/, title: "حذف مستند", replay: "admin", needsReason: true,
    scope: async ({ m, branchId }) => {
      const d = await one(sql`SELECT d.*, EXISTS (SELECT 1 FROM physio_exam_attachments a WHERE a.document_id = d.id AND a.removed_at IS NULL) AS attached FROM documents d WHERE d.id = ${int(m[1])}`);
      const p = d ? await physioPatient(Number(d.patient_id), branchId) : null;
      if (!p) return null;
      //  المرفقُ بمعاينةٍ لا يحذفه أحد — فيمرّ إلى بابه يردّه بنصّه بدل طلبٍ لا يُنفَّذ. **وما أُزيل منها (`removed_at`) يحذفه البابُ كغيره، فهو طلب**.
      if (d.attached) return null;
      return { patientId: p.id, target: `${d.id}`, lines: lines(line("المستند", d.file_name), line("رُفع بتاريخ", ymd(d.uploaded_at))) };
    },
    stamp: ({ m }) => rowStamp("documents", int(m[1])),
  },
  {
    key: "invoice_delete", method: "DELETE", re: /^\/api\/invoices\/(\d+)$/, title: "حذف فاتورة", replay: "admin", needsReason: true,
    scope: async ({ m, branchId }) => {
      const i = await one(sql`SELECT * FROM invoices WHERE id = ${int(m[1])}`);
      const p = i && Number(i.branch_id) === branchId ? await physioPatient(Number(i.patient_id), null) : null;
      if (!p) return null;
      return { patientId: p.id, target: `${i.id}`,
        lines: lines(line("الفاتورة", i.invoice_number), `المبلغ: ${formatMoney(i.total)}`, `المدفوع عليها: ${formatMoney(i.paid_amount ?? 0)}`) };
    },
    stamp: ({ m }) => rowStamp("invoices", int(m[1])),
  },
  {
    key: "plan_delete", method: "DELETE", re: /^\/api\/physio\/plans\/(\d+)$/, title: "حذف خطّة علاج طبيعي", replay: "admin", needsReason: true,
    branchOf: async ({ m }) => int((await one(sql`SELECT branch_id FROM physio_plans WHERE id = ${int(m[1])}`))?.branch_id) || null,
    scope: async ({ m, branchId }) => {
      const r = await one(sql`SELECT * FROM physio_plans WHERE id = ${int(m[1])}`);
      const p = r && Number(r.branch_id) === branchId ? await patientOf(Number(r.patient_id), null) : null;
      if (!p) return null;
      //  ما نُفّذ أو قيس أو طُبع لا يُمحى لأحد — يمرّ إلى بابه يقول «أوقفها بدل الحذف».
      const id = Number(r.id);
      if (await planHasSessions(id) || await planHasAssessments(id) || (r.origin === "opus" && await hasPrintedSheetTx(db, id))) return null;
      return { patientId: p.id, target: `${r.id}`, lines: lines(line("الخطّة", r.title_ar), line("كتبها", r.created_by_name)) };
    },
    stamp: ({ m }) => rowStamp("physio_plans", int(m[1])),
  },
  caseRule("case_close", "POST", /^\/api\/patients\/(\d+)\/case-type\/physiotherapy\/close$/, "إغلاق قسم العلاج الطبيعي"),
  caseRule("case_delete", "DELETE", /^\/api\/patients\/(\d+)\/case-type\/physiotherapy$/, "حذف قسم العلاج الطبيعي من الملفّ"),

  // ══ الإلغاء ═════════════════════════════════════════════════════════════════════════════════════════════
  {
    key: "exam_cancel", method: "POST", re: /^\/api\/medical\/exams\/(\d+)\/cancel$/, title: "إلغاء معاينة علاج طبيعي", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const e = await one(sql`SELECT * FROM medical_exams WHERE id = ${int(m[1])}`);
      const p = e && e.case_type === "physiotherapy" && Number(e.branch_id) === branchId ? await patientOf(Number(e.patient_id), null) : null;
      if (!p) return null;
      return { patientId: p.id, target: `${e.id}`, reason: str(body?.reason) || null,
        lines: lines(line("كتبها", e.doctor_name), line("بتاريخ", ymd(e.signed_at ?? e.created_at)), line("التشخيص", str(e.diagnosis).slice(0, 200))) };
    },
    stamp: ({ m }) => rowStamp("medical_exams", int(m[1])),
  },
  {
    //  سلطتُه من اختصاص الطالب لا من الإدارة — فيُنفَّذ باسمه وصلاحياته كما كان ينفّذه.
    key: "exam_request_cancel", method: "POST", re: /^\/api\/medical\/worklist\/cancel-request$/, title: "إلغاء طلب معاينة علاج طبيعي",
    replay: "requester", needsReason: true,
    scope: async ({ body, branchId }) => {
      if (String(body?.caseType ?? "") !== "physiotherapy") return null;
      const p = await patientOf(int(body?.patientId), branchId);
      return p ? { patientId: p.id, target: `${p.id}`, reason: str(body?.reason) || null, lines: ["المريض في «معايناتي» ولم يُعاين بعد"] } : null;
    },
  },
  {
    key: "returned_cancel", method: "POST", re: /^\/api\/medical-review\/requests\/(\d+)\/close-returned$/, title: "إلغاء معاينة مُرجَعة للاستعلامات",
    replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const r = await one(sql`SELECT * FROM medical_review_requests WHERE id = ${int(m[1])}`);
      const p = r && r.service_type === "physiotherapy" ? await patientOf(Number(r.patient_id), branchId) : null;
      return p ? { patientId: p.id, target: `${r.id}`, reason: str(body?.reason) || null, lines: [] } : null;
    },
    stamp: ({ m }) => rowStamp("medical_review_requests", int(m[1])),
  },
  {
    key: "session_cancel", method: "POST", re: /^\/api\/physio\/sessions\/(\d+)\/cancel$/, title: "إلغاء جلسة منفَّذة", replay: "admin", needsReason: true,
    branchOf: async ({ m }) => int((await one(sql`SELECT branch_id FROM physio_plan_sessions WHERE id = ${int(m[1])}`))?.branch_id) || null,
    scope: async ({ m, body, branchId }) => {
      const r = await one(sql`SELECT * FROM physio_plan_sessions WHERE id = ${int(m[1])} AND cancelled_at IS NULL`);
      const p = r && Number(r.branch_id) === branchId ? await patientOf(Number(r.patient_id), null) : null;
      return p ? { patientId: p.id, target: `${r.id}`, reason: str(body?.reason) || null,
        lines: lines(line("تاريخ الجلسة", ymd(r.session_date)), line("نفّذها", r.executed_by_name)) } : null;
    },
    stamp: ({ m }) => rowStamp("physio_plan_sessions", int(m[1])),
  },
  {
    key: "installment_cancel", method: "POST", re: /^\/api\/installments\/(\d+)\/cancel$/, title: "إلغاء خطّة أقساط", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const r = await one(sql`SELECT i.*, c.case_type FROM installment_plans i LEFT JOIN patient_cases c ON c.id = i.case_id WHERE i.id = ${int(m[1])}`);
      const p = r && Number(r.branch_id) === branchId ? await patientOf(Number(r.patient_id), null) : null;
      if (!p || !(r.case_type ? r.case_type === "physiotherapy" : p.onlyPhysio)) return null;
      return { patientId: p.id, target: `${r.id}`, reason: str(body?.reason) || null,
        lines: [`المبلغ: ${formatMoney(r.total_amount)}`, `القسط: ${formatMoney(r.installment_amount)} × ${r.number_of_installments}`] };
    },
    stamp: ({ m }) => rowStamp("installment_plans", int(m[1])),
  },
  // ══ المالُ والتاريخ (قرارُ المالك ٢٠٢٦-١٢-٢٨) ═══════════════════════════════════════════════════════════
  {
    key: "installment_edit", method: "PATCH", re: /^\/api\/installments\/(\d+)$/, title: "تعديل خطّة أقساط", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const r = await one(sql`SELECT i.*, i.start_date::text AS start_ymd, c.case_type FROM installment_plans i LEFT JOIN patient_cases c ON c.id = i.case_id WHERE i.id = ${int(m[1])}`);
      const p = r && r.status === "active" && Number(r.branch_id) === branchId ? await patientOf(Number(r.patient_id), null) : null;
      if (!p || !(r.case_type ? r.case_type === "physiotherapy" : p.onlyPhysio)) return null;
      const parsed = parseInstallmentInput(body, baghdadTodayYmd(), { partial: true });
      if (!parsed.ok) return null;
      const v = parsed.value;
      const change = (label: string, was: unknown, now: unknown): string | null =>
        now === undefined || (was ?? "") === (now ?? "") ? null : `${label}: ${was || "—"} ← ${now || "—"}`;
      const changes = lines(
        v.monthlyAmount !== undefined && change("القسط الشهري", formatMoney(r.installment_amount), formatMoney(v.monthlyAmount)),
        v.monthlyAmount !== undefined && change("عدد الأقساط", Number(r.number_of_installments), installmentCount(Number(r.total_amount), v.monthlyAmount)),
        change("تاريخ القسط الأوّل", r.start_ymd, v.firstDueDate), change("ساعة التذكير", r.reminder_time, v.reminderTime),
        change("الكفيل", r.guarantor_name, v.guarantorName), change("هاتف الكفيل", r.guarantor_phone, v.guarantorPhone), change("الملاحظة", r.notes, v.notes));
      //  حفظٌ لم يغيّر شيئاً لا يُسأل عنه أحد.
      if (!changes.length) return null;
      return { patientId: p.id, target: `${r.id}`, lines: [`مبلغ الخطّة: ${formatMoney(r.total_amount)}`, ...changes] };
    },
    stamp: ({ m }) => rowStamp("installment_plans", int(m[1])),
  },
  {
    key: "registration_date", method: "PUT", re: /^\/api\/patients\/(\d+)\/created-at$/, title: "تغيير تاريخ التسجيل", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const wanted = body?.createdAt ? new Date(body.createdAt) : null;
      const p = wanted && Number.isFinite(wanted.getTime()) ? await physioPatient(int(m[1]), branchId) : null;
      if (!p) return null;
      //  القديمُ والجديدُ كما تعرضهما الشاشة (بتوقيت بغداد) — والجديدُ من اللحظة التي سيكتبها الاعتماد نفسِها، لا من نصّ الجسم.
      const was = await one(sql`SELECT to_char(created_at + interval '3 hours', 'YYYY-MM-DD HH24:MI') AS at FROM patients WHERE id = ${p.id}`);
      const now = new Date(wanted!.getTime() + 3 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
      return { patientId: p.id, target: `${p.id}`, lines: [`تاريخ التسجيل: ${was?.at ?? "—"} ← ${now}`] };
    },
    stamp: ({ m }) => sql`SELECT md5(concat_ws('|', created_at, deleted_at)) AS stamp FROM patients WHERE id = ${int(m[1])}`,
  },
  {
    key: "gift_payment", method: "POST", re: /^\/api\/payments$/, title: "جلسات علاج طبيعي مهداة", replay: "requester", needsReason: false,
    scope: async ({ body, branchId }) => {
      const g = giftInPayment(body);
      //  دفعةُ جهازٍ (طرفٌ أو مسند) ليست جلساتٍ — تمرّ كما كانت.
      if (!g || g.types.every((t) => deviceServiceOfPaymentType(t))) return null;
      //  وجسمٌ لا تقبله النقطة (بتحقّقها نفسِه) يصل بابَها فيُردّ الآن — لا يُحفظ طلباً لا يُنفَّذ.
      if (!insertPaymentSchema.safeParse(paymentRowBody(body)).success) return null;
      const p = await physioPatient(int(body?.patientId), branchId);
      return p && { patientId: p.id, target: await bodyTarget(p.id, body), lines: g.lines };
    },
  },

  // ══ الخصم ═══════════════════════════════════════════════════════════════════════════════════════════════
  discountRule("discount_service", /^\/api\/patients\/(\d+)\/new-service$/, "خصم أو جلسات مهداة على العلاج الطبيعي", "treatmentEntries"),
  discountRule("discount_price", /^\/api\/patients\/(\d+)\/price-physio$/, "خصم أو جلسات مهداة على كلفة العلاج الطبيعي", "entries"),
  {
    key: "discount_decide", method: "POST", re: /^\/api\/discounts\/(\d+)\/decide$/, title: "اعتماد خصم سابق", replay: "admin", needsReason: false,
    scope: async ({ m, body, branchId }) => {
      if (body?.decision === "reject") return null;
      const r = await one(sql`SELECT * FROM service_discount_requests WHERE id = ${int(m[1])} AND status = 'pending'`);
      const p = r && r.department === "physiotherapy" && Number(r.branch_id) === branchId ? await patientOf(Number(r.patient_id), null) : null;
      if (!p) return null;
      const final = body?.finalPrice === undefined || body?.finalPrice === null || body?.finalPrice === "" ? r.proposed_final_price : Number(body.finalPrice);
      return { patientId: p.id, target: `${r.id}`, reason: str(body?.note) || null, lines: [`السعر: ${formatMoney(r.original_price)} ← ${formatMoney(final)}`] };
    },
    stamp: ({ m }) => rowStamp("service_discount_requests", int(m[1])),
  },

  // ══ ما كان للمسؤول وحده ════════════════════════════════════════════════════════════════════════════════
  {
    key: "patient_merge", method: "POST", re: /^\/api\/admin\/patients\/merge$/, title: "دمج ملفّين لمريض واحد", replay: "admin", needsReason: true,
    scope: async ({ body, branchId }) => {
      const src = await physioPatient(int(body?.sourceId), branchId);
      const tgt = await physioPatient(int(body?.targetId), branchId);
      if (!src || !tgt || src.id === tgt.id) return null;
      return { patientId: tgt.id, target: `${src.id}>${tgt.id}`, reason: str(body?.reason) || null,
        lines: [`يُدمَج ويزول: ${src.name}${src.code ? ` (${src.code})` : ""}`, `ويبقى: ${tgt.name}${tgt.code ? ` (${tgt.code})` : ""}`, "الدمج لا يُتراجع عنه"] };
    },
    stamp: ({ body }) => sql`SELECT string_agg(s.stamp, '|') AS stamp FROM (
      (${patientMoneyStamp(int(body?.sourceId))}) UNION ALL (${patientMoneyStamp(int(body?.targetId))})) s`,
  },
  {
    key: "branch_access_grant", method: "POST", re: /^\/api\/patients\/(\d+)\/branch-access$/, title: "إتاحة ملفّ مريض لفرع آخر", replay: "admin", needsReason: false,
    scope: async ({ m, body, branchId }) => {
      const p = await physioPatient(int(m[1]), branchId);
      const b = await one(sql`SELECT id, name FROM branches WHERE id = ${int(body?.branchId)}`);
      return p && b ? { patientId: p.id, target: `${p.id}:${b.id}`, reason: str(body?.note) || null, lines: [`الفرع: ${b.name}`] } : null;
    },
  },
  {
    key: "branch_access_revoke", method: "DELETE", re: /^\/api\/patients\/(\d+)\/branch-access\/(\d+)$/, title: "سحب إتاحة ملفّ مريض من فرع", replay: "admin", needsReason: true,
    scope: async ({ m, branchId }) => {
      const p = await physioPatient(int(m[1]), branchId);
      const b = await one(sql`SELECT id, name FROM branches WHERE id = ${int(m[2])}`);
      return p && b ? { patientId: p.id, target: `${p.id}:${b.id}`, lines: [`الفرع: ${b.name}`] } : null;
    },
    stamp: ({ m }) => sql`SELECT COUNT(*)::text AS stamp FROM patient_branch_access WHERE patient_id = ${int(m[1])} AND branch_id = ${int(m[2])}`,
  },
  {
    key: "payment_rehome", method: "POST", re: /^\/api\/payments\/(\d+)\/rehome$/, title: "إعادة دفعة إلى قسمها", replay: "admin", needsReason: false,
    scope: async ({ m, branchId }) => {
      const y = await one(sql`SELECT * FROM payments WHERE id = ${int(m[1])}`);
      const p = y && Number(y.branch_id) === branchId ? await physioPatient(Number(y.patient_id), branchId) : null;
      return p ? { patientId: p.id, target: `${y.id}`, lines: lines(`الدفعة: ${formatMoney(y.amount)}`, line("بتاريخ", ymd(y.date)), line("النوع", y.payment_treatment_type)) } : null;
    },
    stamp: ({ m }) => rowStamp("payments", int(m[1])),
  },
  {
    key: "cash_opening", method: "POST", re: /^\/api\/cash-book\/opening$/, title: "الرصيد الافتتاحيّ لدفتر العلاج الطبيعي", replay: "admin", needsReason: false,
    scope: async (c) => !isPhysioBook(c) ? null : { patientId: null, target: `${c.branchId}`,
      lines: lines(line("بداية الدفتر", c.body?.openingDate), `النقد: ${formatMoney(Number(c.body?.cash) || 0)}`) },
    stamp: ({ branchId }) => sql`SELECT COALESCE(string_agg(md5((to_jsonb(t) - 'updated_at')::text), ''), '') AS stamp FROM cash_book_openings t WHERE branch_id = ${branchId} AND book = 'physio'`,
  },
  {
    key: "cash_reserve_setting", method: "POST", re: /^\/api\/cash-book\/reserves$/, title: "رصيد القاصة وهدفها الشهريّ", replay: "admin", needsReason: false,
    scope: async (c) => {
      const box = RESERVE_LABELS[c.body?.reserve as ReserveKey]?.box;
      if (!isPhysioBook(c) || !box) return null;
      return { patientId: null, target: `${c.branchId}:${c.body.reserve}`, lines: lines(`القاصة: ${box}`,
        c.body?.openingBalance !== undefined && `رصيد البداية: ${formatMoney(Number(c.body.openingBalance) || 0)}`,
        c.body?.monthlyTarget !== undefined && `الهدف الشهريّ: ${c.body.monthlyTarget ? formatMoney(Number(c.body.monthlyTarget)) : "بلا هدف"}`) };
    },
    stamp: ({ branchId, body }) => sql`SELECT COALESCE(string_agg(md5((to_jsonb(t) - 'updated_at')::text), ''), '') AS stamp FROM cash_book_reserves t WHERE branch_id = ${branchId} AND book = 'physio' AND reserve = ${String(body?.reserve ?? "")}`,
  },
  {
    key: "cash_row", method: "POST", re: /^\/api\/cash-book\/rows$/, title: "سطر في دفتر العلاج الطبيعي", replay: "admin", needsReason: false,
    scope: async (c) => {
      const kind = str(c.body?.kind), day = c.body?.date;
      if (!isPhysioBook(c) || !isYmd(day)) return null;
      //  قاصةُ الدكتور والنسبةُ للمسؤول وحده بقراره — تمرّان إلى بابهما كما كانتا.
      if (kind === "dr_box_withdrawal" || kind === "ratio_received") return null;
      const reserve = reserveOfWithdrawKind(kind);
      //  وكتابةُ اليوم نفسِه له كما كانت — والمحتاجُ للاعتماد: يومٌ مضى، والسحبُ من القاصتين.
      if (!reserve && day >= baghdadTodayYmd()) return null;
      const what = reserve ? `سحب من ${RESERVE_LABELS[reserve].box}`
        : ({ income_other: "وارد آخر", dr_transfer: "تحويل للدكتور", expense: "مصروف" } as Record<string, string>)[kind] ?? "سطر في الدفتر";
      return { patientId: null, target: `${c.branchId}:${kind}:${day}:${Number(c.body?.amount) || 0}:${str(c.body?.category)}:${str(c.body?.note).slice(0, 80)}`,
        lines: lines(`السطر: ${what}`, `المبلغ: ${formatMoney(Number(String(c.body?.amount ?? "").replace(/[,\s]/g, "")) || 0)}`, `عن يوم: ${day}`),
        reason: str(c.body?.note) || null };
    },
  },
  ...(["PATCH", "DELETE"] as const).map((method): GateRule => ({
    key: method === "DELETE" ? "purchase_delete" : "purchase_edit", method, re: /^\/api\/purchases\/(\d+)$/,
    title: method === "DELETE" ? "حذف مشترى" : "تعديل مشترى", replay: "admin", needsReason: true,
    scope: async ({ m, body, branchId }) => {
      const r = await one(sql`SELECT * FROM purchases WHERE id = ${int(m[1])}`);
      //  المشترى بلا قسم — فمركزُ العلاج الطبيعي وحده (كلُّ مشترياته علاجٌ طبيعيّ)، لا فرعٌ فيه أطراف.
      if (!r || Number(r.branch_id) !== branchId || !(await centerOnly(branchId))) return null;
      return { patientId: null, target: `${r.id}`, lines: lines(line("المشترى", r.purchase_number), line("الوصف", r.description), `المبلغ: ${formatMoney(r.total_amount)}`,
        body?.totalAmount !== undefined && Number(body.totalAmount) !== Number(r.total_amount) && `المبلغ الجديد: ${formatMoney(Number(body.totalAmount))}`,
        body?.paidAmount !== undefined && Number(body.paidAmount) !== Number(r.paid_amount) && `المدفوع: ${formatMoney(r.paid_amount ?? 0)} ← ${formatMoney(Number(body.paidAmount))}`) };
    },
    stamp: ({ m }) => rowStamp("purchases", int(m[1])),
  })),
  {
    key: "counts_from", method: "PUT", re: /^\/api\/session-tracking\/branches\/(\d+)\/counts-from$/, title: "يوم بدء عدّادات الأجهزة من تنفيذ الخطط", replay: "admin", needsReason: false,
    scope: async ({ m, body, branchId }) => int(m[1]) !== branchId ? null
      : { patientId: null, target: `${branchId}`, lines: [body?.date ? `ابتداءً من: ${body.date}` : "يُرفع القفل"] },
    stamp: ({ branchId }) => sql`SELECT COALESCE(physio_counts_from::text, '') AS stamp FROM branches WHERE id = ${branchId}`,
  },
];

export function gateRuleFor(method: string, path: string): { rule: GateRule; m: RegExpExecArray } | null {
  for (const rule of GATE_RULES) {
    if (rule.method !== method) continue;
    const m = rule.re.exec(path);
    if (m) return { rule, m };
  }
  return null;
}
/**
 * رقمٌ بصيغةٍ يقبلها كاتبُ النقطة (`Number` أو `parseInt`) ولا تطابقها القواعد — «123.0» و«+123» و«123abc»: يُردّ ولا يمرّ بلا اعتماد.
 * والكلمةُ (`bulk`) ليست رقماً عند أحدٍ فتمرّ كما كانت.
 */
const LOOSE_RULES = GATE_RULES.filter((r) => r.re.source.includes("(\\d+)"))
  .map((r) => ({ method: r.method, re: new RegExp(r.re.source.replaceAll("(\\d+)", "([^/]+)")) }));
export function hasOddRowId(method: string, rawPath: string): boolean {
  const segs = rawPath.toLowerCase().replace(/\/+$/, "").split("/");
  return LOOSE_RULES.some((r) => {
    const m = r.method === method ? r.re.exec(segs.join("/")) : null;
    return Boolean(m && m.slice(1).some((x) => {
      let id = x;
      try { id = decodeURIComponent(x); } catch { /* كما هو */ }
      return !/^\d+$/.test(id) && !(Number.isNaN(Number(id)) && Number.isNaN(parseInt(id, 10)));
    }));
  });
}
export async function stampOf(rule: GateRule, c: GateContext): Promise<string | null> {
  if (!rule.stamp) return null;
  const s = (await one(rule.stamp(c)))?.stamp;
  return s == null ? "missing" : String(s);
}
