// **مَن تصله إشارةُ الكتابة** (§4.ij — ٢٠٢٦-١٢-٠٣). نصفُ الإشارة الآخر: `shared/live_topics.ts` يقول «أيَّ مواضيع»، وهذا يقول «أيَّ فروع».
//
// القاعدةُ — وكلُّ شكٍّ يسقط إلى **الجميع** (`null`)، لا إلى فرعٍ واحد:
//   • **مسؤولٌ كتب**، أو بلا جلسة (ويب هوك)، أو مواضيعُ `"*"` ⟵ الجميع.
//   • **كتابةٌ لمريض** (رقمُه في المسار أو الجسم، أو صفٌّ يُقرأ مريضُه من رقمه في المسار) ⟵ **أثرُ المريض في الفروع**: فرعُ تسجيله
//     والفروعُ المُتاحُ لها ملفُّه وفروعُ أقسامه وأجهزتِه وطلباتِه ومعايناتِه وأوامرِ تصنيعه وخططِه ومواعيدِه ومتابعاتِه ودفعاتِه وزياراتِه
//     — مع الفرع الذي كتب منه الموظّف — **ومعها حساباتٌ بعينها** (خبيرُ أمر التصنيع ومُسنَدو أجزاء خطّة العلاج الطبيعي وبدلاؤها)
//     تصلها أينما كان فرعُها. ومريضٌ لا أثرَ له (حُذف نهائياً) ⟵ الجميع.
//   • **موضوعٌ مربوطٌ بمريض ولم يُعرف المريض** ⟵ الجميع.
//   • وما سوى ذلك (المالُ والتقاريرُ والجلساتُ…) ⟵ فروعُ الكاتب كلُّها (المُسنَدةُ والنشطة) وفرعُ الجسم إن ذُكر.
//   • والنقطةُ التي تعرف أكثرَ تضيف (`res.locals.liveBranchIds` — مصفوفةٌ تُضمّ، و`null` ⟵ الجميع).
//
// **والمستلم** (`liveClientScope`): المسؤولُ والمشرفُ العامّ على العلاج الطبيعي (يرى خططَ الفروع كلِّها) وحسابٌ بلا فرع ⟵ يستلم كلَّ شيء؛
// وغيرُهم فروعُ حسابه كلُّها (لا النشطُ وحده: «معايناتي» و«الوارد المباشر للعلاج الطبيعي» تقرأ فروعَ الحساب).
import { pool } from "../db";
import { PATIENT_SCOPED_TOPICS, LIVE_ALL } from "@shared/live_topics";

export interface LiveTarget { branchIds: number[] | null; userIds: number[] }

const posInt = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isInteger(n) && n > 0 && n < 2_147_483_648 ? n : null;
};

/** أرقامُ المرضى في المسار مباشرةً. */
const PATIENT_PATH: RegExp[] = [
  /^\/api\/patients\/(\d+)(\/|$)/,
  /^\/api\/patient-trash\/(\d+)(\/|$)/,
  /^\/api\/medical\/patients\/(\d+)(\/|$)/,
  /^\/api\/physio\/patients\/(\d+)(\/|$)/,
  /^\/api\/medical-review\/patients\/(\d+)(\/|$)/,
];

/** صفٌّ رقمُه في المسار ⟵ مريضُه. (`$1` رقمُ الصفّ.) */
export const ENTITY_PATIENT_RESOLVERS: ReadonlyArray<{ re: RegExp; sql: string }> = [
  { re: /^\/api\/visits\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM visits WHERE id = $1` },
  { re: /^\/api\/payments\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM payments WHERE id = $1` },
  { re: /^\/api\/followups\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM post_exam_followups WHERE id = $1` },
  { re: /^\/api\/follow-ups\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM follow_up_calls WHERE id = $1` },
  { re: /^\/api\/(installment-plans|installments)\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM installment_plans WHERE id = $1` },
  { re: /^\/api\/patient-refunds\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM patient_refund_requests WHERE id = $1` },
  { re: /^\/api\/discounts\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM service_discount_requests WHERE id = $1` },
  { re: /^\/api\/price-requests\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM price_change_requests WHERE id = $1` },
  { re: /^\/api\/manufacturing\/orders\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM prosthetic_work_orders WHERE id = $1` },
  { re: /^\/api\/medical\/exams\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM medical_exams WHERE id = $1` },
  { re: /^\/api\/physio\/exams\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM medical_exams WHERE id = $1` },
  { re: /^\/api\/medical-review\/requests\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM medical_review_requests WHERE id = $1` },
  { re: /^\/api\/no-exam\/charges\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM pending_service_charges WHERE id = $1` },
  { re: /^\/api\/appointments\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM patient_appointments WHERE id = $1` },
  { re: /^\/api\/treatment-plans\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM treatment_plans WHERE id = $1` },
  { re: /^\/api\/invoices\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM invoices WHERE id = $1` },
  { re: /^\/api\/documents\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM documents WHERE id = $1` },
  { re: /^\/api\/admin\/payment-corrections\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM financial_correction_requests WHERE id = $1` },
  { re: /^\/api\/physio\/plans\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_plans WHERE id = $1` },
  { re: /^\/api\/physio\/sessions\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_plan_sessions WHERE id = $1` },
  { re: /^\/api\/physio\/exam-drafts\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_exam_drafts WHERE id = $1` },
  { re: /^\/api\/physio\/exam-attachments\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_exam_attachments WHERE id = $1` },
  { re: /^\/api\/physio\/opus-jobs\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_agent_jobs WHERE id = $1` },
  { re: /^\/api\/physio\/red-flag-reviews\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_exam_red_flag_reviews WHERE id = $1` },
  { re: /^\/api\/physio\/suggestions\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_plan_suggestions WHERE id = $1` },
  { re: /^\/api\/physio\/ai-access\/requests\/(\d+)(\/|$)/, sql: `SELECT patient_id FROM physio_ai_access_requests WHERE id = $1` },
  { re: /^\/api\/physio\/substitutes\/(\d+)(\/|$)/,
    sql: `SELECT p.patient_id FROM physio_plan_substitutions s JOIN physio_plans p ON p.id = s.plan_id WHERE s.id = $1` },
];

/** حقولُ الجسم التي تحمل رقمَ مريض. */
const BODY_PATIENT_FIELDS = ["patientId", "patient_id"];

/** **كتاباتٌ تُنشئ مريضاً** — رقمُه في الردّ (`id`). */
export const RESPONSE_PATIENT_ID: RegExp[] = [/^\/api\/patients$/];

const clean = (p: string) => String(p ?? "").split("?")[0].split("#")[0];

/** أرقامُ المرضى الظاهرةُ بلا قاعدة: من المسار والجسم. */
export function directPatientIds(rawPath: string, body: unknown): number[] {
  const p = clean(rawPath);
  const out = new Set<number>();
  for (const re of PATIENT_PATH) {
    const m = re.exec(p);
    const id = m ? posInt(m[1]) : null;
    if (id) out.add(id);
  }
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const f of BODY_PATIENT_FIELDS) {
      const id = posInt((body as any)[f]);
      if (id) out.add(id);
    }
  }
  return Array.from(out);
}

/** أيُقرأ مريضُ هذه الكتابة من صفٍّ في المسار؟ (رقمُ الصفّ والاستعلام.) */
export function entityResolverFor(rawPath: string): { id: number; sql: string } | null {
  const p = clean(rawPath);
  for (const r of ENTITY_PATIENT_RESOLVERS) {
    const m = r.re.exec(p);
    if (!m) continue;
    const id = posInt(m[m.length - 2]);
    if (id) return { id, sql: r.sql };
  }
  return null;
}

export async function resolveEntityPatients(r: { id: number; sql: string } | null): Promise<number[]> {
  if (!r) return [];
  const { rows } = await pool.query(r.sql, [r.id]);
  return rows.map((x: any) => posInt(x.patient_id)).filter((x): x is number => x !== null);
}

/** **أثرُ المرضى**: الفروعُ التي تعرض شيئاً منهم، والحساباتُ المُسنَدةُ إليهم بعينها. */
export async function patientFootprint(patientIds: number[]): Promise<LiveTarget> {
  if (!patientIds.length) return { branchIds: [], userIds: [] };
  const { rows } = await pool.query(
    `SELECT DISTINCT k, v FROM (
       SELECT 'b' k, branch_id v FROM patients WHERE id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM patient_branch_access WHERE patient_id = ANY($1::int[])
       -- والمرضى الذين يشاركونه رقمَ الهاتف في الاتّجاهين (§4.ef — «يستعمله أيضاً» في ملفّهم) — من المراجعة المستقلّة.
       UNION ALL SELECT 'b', q.branch_id FROM patients q
                  WHERE q.phone_shared_with_patient_id = ANY($1::int[])
                     OR q.id IN (SELECT phone_shared_with_patient_id FROM patients WHERE id = ANY($1::int[]))
       UNION ALL SELECT 'b', pba.branch_id FROM patient_branch_access pba JOIN patients q ON q.id = pba.patient_id
                  WHERE q.phone_shared_with_patient_id = ANY($1::int[])
                     OR q.id IN (SELECT phone_shared_with_patient_id FROM patients WHERE id = ANY($1::int[]))
       UNION ALL SELECT 'b', branch_id FROM patient_cases WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM patient_device_episodes WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM medical_review_requests WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM medical_exams WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM prosthetic_work_orders WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM physio_plans WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM patient_appointments WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM post_exam_followups WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM payments WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'b', branch_id FROM visits WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'u', expert_user_id FROM prosthetic_work_orders WHERE patient_id = ANY($1::int[])
       UNION ALL SELECT 'u', a.user_id FROM physio_plan_part_assignments a JOIN physio_plans p ON p.id = a.plan_id WHERE p.patient_id = ANY($1::int[])
       UNION ALL SELECT 'u', s.assignee_id FROM physio_plan_substitutions s JOIN physio_plans p ON p.id = s.plan_id WHERE p.patient_id = ANY($1::int[])
     ) x WHERE v IS NOT NULL`,
    [patientIds],
  );
  const branchIds = new Set<number>(), userIds = new Set<number>();
  for (const r of rows as any[]) {
    const n = posInt(r.v);
    if (n) (r.k === "b" ? branchIds : userIds).add(n);
  }
  return { branchIds: Array.from(branchIds), userIds: Array.from(userIds) };
}

/** فروعُ الحساب الذي كتب: المُسنَدةُ كلُّها والنطاقُ والفرعُ النشط. */
export function writerBranches(s: any): number[] {
  const out = new Set<number>();
  for (const list of [s?.assignedBranches, s?.accessibleBranches]) {
    if (Array.isArray(list)) for (const b of list) { const n = posInt(b); if (n) out.add(n); }
  }
  const active = posInt(s?.branchId);
  if (active) out.add(active);
  return Array.from(out);
}

/** **نطاقُ المستلم** — `null` يستلم كلَّ شيء. */
export function liveClientScope(s: any): number[] | null {
  if (!s || s.isAdmin) return null;
  //  المشرفُ العامّ على العلاج الطبيعي يرى خططَ كلّ الفروع (`scopeOf` في `physio_plans/routes.ts`).
  if (s.permissions?.canSupervisePhysio) return null;
  //  حسابٌ بلا فرعٍ نشط: حرّاسُ النطاق يقرؤون `0` «بلا تصفية».
  if (!posInt(s.branchId)) return null;
  const b = writerBranches(s);
  return b.length ? b : null;
}

/** أيستلم هذا المستلمُ هذه الكتابة؟ */
export function reaches(scope: number[] | null, userId: number | null, t: LiveTarget): boolean {
  if (scope === null || t.branchIds === null) return true;
  if (userId !== null && t.userIds.includes(userId)) return true;
  return t.branchIds.some((b) => scope.includes(b));
}

export interface PreCapture { patients: number[]; footprint: LiveTarget }

/** أتحتاج هذه الكتابةُ قراءةً **قبلها**؟ — كاتبٌ غيرُ مسؤول، ومواضيعُ ليست `"*"`. */
export function needsPreCapture(topics: string[], s: any): boolean {
  return !topics.includes(LIVE_ALL) && !!s && !s.isAdmin && posInt(s.userId) !== null;
}

/**
 * **أثرُ المريض قبل الكتابة** — فالكتابةُ التي تُخرج فرعاً من أثره (نقلُ المريض، سحبُ إتاحة الملفّ، حذفُ قسمٍ أو طلبٍ أو صفّ) تصل ذلك الفرعَ أيضاً،
 * والحذفُ يُقرأ مريضُه من صفّه وهو ما زال قائماً. يُنتظر قبل النقطة (استعلامٌ مفهرسٌ واحد) فلا يسبقه ما يكتبه.
 */
export async function captureBefore(rawPath: string, body: unknown): Promise<PreCapture | null> {
  try {
    const patients = new Set<number>(directPatientIds(rawPath, body));
    for (const id of await resolveEntityPatients(entityResolverFor(rawPath))) patients.add(id);
    if (!patients.size) return { patients: [], footprint: { branchIds: [], userIds: [] } };
    return { patients: Array.from(patients), footprint: await patientFootprint(Array.from(patients)) };
  } catch (e) {
    console.error("[live] pre-write scope lookup failed — signal goes to everyone:", e);
    return null;
  }
}

export interface WriteContext {
  path: string;
  topics: string[];
  session: any;
  body: unknown;
  /** ما قُرئ قبل الكتابة — `undefined` لم يُقرأ (لا يحتاج)، و`null` فشلت قراءتُه ⟵ الجميع. */
  pre?: PreCapture | null;
  /** رقمُ مريضٍ من الردّ (الإنشاء). */
  responsePatientId?: number | null;
  locals?: { liveBranchIds?: unknown };
}

/** **مَن تصله الكتابة** — بعد أن تنجح. أيُّ عطلٍ ⟵ الجميع. */
export async function resolveWriteTarget(c: WriteContext): Promise<LiveTarget> {
  const all: LiveTarget = { branchIds: null, userIds: [] };
  try {
    const s = c.session;
    if (c.topics.includes(LIVE_ALL) || !s || s.isAdmin || !posInt(s.userId)) return all;
    if (c.pre === null) return all;
    let extra: number[] = [];
    if (c.locals && "liveBranchIds" in c.locals) {
      const v = c.locals.liveBranchIds;
      if (v === null || !Array.isArray(v)) return all;
      extra = v.map(posInt).filter((x): x is number => x !== null);
    }
    const patients = new Set<number>([...directPatientIds(c.path, c.body), ...(c.pre?.patients ?? [])]);
    if (c.responsePatientId) patients.add(c.responsePatientId);
    const resolver = entityResolverFor(c.path);
    if (resolver) for (const id of await resolveEntityPatients(resolver)) patients.add(id);
    const active = posInt(s.branchId);
    if (patients.size) {
      const fp = await patientFootprint(Array.from(patients));
      const b = new Set<number>([...(fp.branchIds ?? []), ...(c.pre?.footprint.branchIds ?? [])]);
      //  مريضٌ لا أثرَ له قبلُ ولا بعدُ (حُذف نهائياً أو رقمٌ لا وجودَ له) ⟵ الجميع.
      if (b.size === 0) return all;
      for (const x of extra) b.add(x);
      if (active) b.add(active);
      return { branchIds: Array.from(b), userIds: Array.from(new Set([...fp.userIds, ...(c.pre?.footprint.userIds ?? [])])) };
    }
    //  صفٌّ في المسار لم يُعرف مريضُه، أو موضوعٌ مربوطٌ بمريضٍ لا نعرفه ⟵ الجميع.
    if (resolver || c.topics.some((t) => PATIENT_SCOPED_TOPICS.has(t))) return all;
    const b = new Set<number>([...writerBranches(s), ...extra]);
    const bodyBranch = c.body && typeof c.body === "object" ? posInt((c.body as any).branchId ?? (c.body as any).branch_id) : null;
    if (bodyBranch) b.add(bodyBranch);
    return b.size ? { branchIds: Array.from(b), userIds: [] } : all;
  } catch (e) {
    console.error("[live] scope lookup failed — signal goes to everyone:", e);
    return all;
  }
}
