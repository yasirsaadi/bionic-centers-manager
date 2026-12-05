// **مَن له بوابةُ المريض** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ١): مَن اشترى وحده — **تعريفٌ واحد** يقرؤه الدخولُ وكلُّ طلبٍ والموظّف.
//
//   أ. جهازٌ بِيع: حلقةٌ دخلت التصنيع أو سُلّمت (والجاهزُ يُسلَّم ببيعه)، غيرُ مُبطَلةٍ بتصحيحٍ إداريّ.
//   ب. أمرُ عملٍ قائم (بناءٌ أو صيانة) غيرُ ملغى ولا مُبطَل — والصيانةُ وحدها شراء.
//   ج. جلساتُ علاجٍ طبيعيّ اشتُريت: خطّةٌ محفوظة بجلسات وقسمُها بكلفة (لا الهديةُ وحدها ولا التبرّعُ كلُّه)، أو دفعةٌ موجبة بجلساتٍ غيرِ مُهداة.
// **والمريضُ في السلّة خارجها** دائماً. (الدفعةُ الموجبة وحدها بلا شيءٍ ممّا سبق — ملفّاتٌ قديمة — ليست شراءً بهذا التعريف.)
//
// والعائلةُ (البند ٦): مَن يحمل الرقمَ نفسَه (`phone_e164`) ومَن ربطه الاستقبالُ بهذا الملفّ «قريبٌ يستعمل الرقم نفسه» (§4.ef) في الاتّجاهين —
// المؤهَّلون غيرُ المحذوفين، وصاحبُ الملفّ أوّلاً ثمّ بالاسم.
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db";

type Ex = { execute: (q: any) => Promise<any> };
const rowsOf = async <T = any>(ex: Ex, q: any): Promise<T[]> => ((await ex.execute(q)).rows ?? []) as T[];

/** شرطُ الأهلية على صفّ `patients` باسمه (`alias`). */
export function eligiblePatientSql(alias = "p"): SQL {
  const p = sql.raw(alias);
  return sql`(${p}.deleted_at IS NULL AND (
    EXISTS (SELECT 1 FROM patient_device_episodes de
             WHERE de.patient_id = ${p}.id AND de.admin_void_reversal_id IS NULL
               AND de.status IN ('in_manufacturing', 'delivered'))
    OR EXISTS (SELECT 1 FROM prosthetic_work_orders wo
                WHERE wo.patient_id = ${p}.id AND wo.status <> 'cancelled' AND wo.admin_void_reversal_id IS NULL)
    OR (EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${p}.physio_plan) = 'array' THEN ${p}.physio_plan ELSE '[]'::jsonb END) e
                 WHERE COALESCE(NULLIF(e->>'sessionCount', '')::numeric, 0) > 0)
        --  الخطّةُ تجمع المدفوعَ والمهدى بلا علَم: جلساتٌ كلُّها هديةٌ أو تبرّعٌ «مجاني» لا تُكلّف القسمَ شيئاً — فالشراءُ كلفةٌ عليه.
        AND EXISTS (SELECT 1 FROM patient_cases pc WHERE pc.patient_id = ${p}.id AND pc.case_type = 'physiotherapy' AND pc.cost > 0))
    OR EXISTS (SELECT 1 FROM payments pay
                WHERE pay.patient_id = ${p}.id AND COALESCE(pay.session_count, 0) > 0
                  AND COALESCE(pay.is_free_sessions, false) = false AND pay.amount > 0)
  ))`;
}

/**
 * **«نزّل التطبيق»** — تعريفٌ واحد لمستلمي الرسالة الجماعية (`broadcastAudienceTx`) وإشارة «لديه تطبيق المريض» في سجلّ المرضى (§4.id التكملة ٩):
 * مؤهَّلٌ (`eligiblePatientSql`) **وجهازٌ داخلٌ نشِط على ملفّه هو** (`patient_portal_devices.patient_id` — غيرُ مُخرَج ولا منتهٍ).
 * والجهازُ على ملفّ مَن دخل به: قريبُ العائلة الذي يراه من صندوق قريبه لا يُعدّ حاملاً للتطبيق — كما لا تصله الرسالةُ الجماعية باسمه.
 * (الفهرسُ `idx_ppd_patient` — ترحيل ٢٢٤ — يكفي الـ`EXISTS`.)
 */
export function portalAppInstalledSql(alias = "p"): SQL {
  const p = sql.raw(alias);
  return sql`(${eligiblePatientSql(alias)}
    AND EXISTS (SELECT 1 FROM patient_portal_devices d WHERE d.patient_id = ${p}.id AND d.revoked_at IS NULL AND d.expires_at > now()))`;
}

/** كلُّ المؤهَّلين — للاستعلامات الجامعة. */
export const eligiblePatientIdsSql: SQL = sql`SELECT p.id FROM patients p WHERE ${eligiblePatientSql("p")}`;

export async function isPortalEligibleTx(ex: Ex | null | undefined, patientId: number): Promise<boolean> {
  const r = await rowsOf(ex ?? (db as any), sql`SELECT 1 AS ok FROM patients p WHERE p.id = ${patientId} AND ${eligiblePatientSql("p")}`);
  return r.length > 0;
}

/** **قفلُ أهليّة البوابة لمريض** (مراجعةُ Codex على #875): «أُخرِج لأنه لم يعد مؤهَّلاً» و«نزّل التطبيق للمريض» بعد الشراء
 *  يقرأ كلٌّ منهما الأهليّةَ ثمّ يكتب أو يقرّر بها — وبلا تسلسلٍ يقرأ الطلبُ ما قبل الشراء، ويرى فحصُ الشراء الجهازَ نشطاً فيسكت، ثمّ يُخرَج
 *  الجهاز: مريضٌ اشترى بلا جهازٍ ولا تنبيه. فكلاهما تحت هذا القفل في معاملةٍ واحدة، وكلُّ جملةٍ بعده ترى ما التُزم قبله. */
export async function withPortalEligibilityLock<T>(patientId: number, fn: (tx: Ex) => Promise<T>): Promise<T> {
  return (db as any).transaction(async (tx: Ex) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('portal_eligibility'), ${patientId})`);
    return fn(tx);
  });
}

export interface FamilyMember { id: number; name: string; patientCode: string | null; relation: string | null; self: boolean }

/** العائلةُ على الهاتف نفسِه — المؤهَّلون وحدهم، وصاحبُ الملفّ أوّلاً (إن كان مؤهَّلاً) ثمّ بالاسم. */
export async function familyOfTx(ex: Ex | null | undefined, patientId: number): Promise<FamilyMember[]> {
  const e = ex ?? (db as any);
  const [me] = await rowsOf<{ id: number; phone_e164: string | null; shared_with: number | null }>(e, sql`
    SELECT id, phone_e164, phone_shared_with_patient_id AS shared_with FROM patients WHERE id = ${patientId}`);
  if (!me) return [];
  const rows = await rowsOf<{ id: number; name: string; patient_code: string | null; phone_shared_with_patient_id: number | null; phone_shared_relation: string | null }>(e, sql`
    SELECT p.id, p.name, p.patient_code, p.phone_shared_with_patient_id, p.phone_shared_relation
      FROM patients p
     WHERE (p.id = ${patientId}
            OR (${me.phone_e164}::text IS NOT NULL AND p.phone_e164 = ${me.phone_e164})
            OR p.phone_shared_with_patient_id = ${patientId}
            OR p.id = ${me.shared_with ?? 0})
       AND ${eligiblePatientSql("p")}
     ORDER BY (p.id = ${patientId}) DESC, p.name, p.id`);
  return rows.map((r) => ({
    id: Number(r.id), name: String(r.name), patientCode: r.patient_code ?? null,
    relation: Number(r.phone_shared_with_patient_id) === patientId ? (r.phone_shared_relation ?? null) : null,
    self: Number(r.id) === patientId,
  }));
}

/** مرشَّحو الدخول برقمٍ مطبَّع: حاملو الرقم ومَن رُبط بهم «قريباً يستعمل الرقم نفسه» — المؤهَّلون غيرُ المحذوفين. */
export async function loginCandidatesTx(ex: Ex | null | undefined, phoneE164: string): Promise<{ id: number; name: string }[]> {
  return (await rowsOf<{ id: number; name: string }>(ex ?? (db as any), sql`
    WITH holders AS (SELECT id, phone_shared_with_patient_id FROM patients WHERE phone_e164 = ${phoneE164} AND deleted_at IS NULL)
    SELECT p.id, p.name FROM patients p
     WHERE (p.id IN (SELECT id FROM holders)
            OR p.phone_shared_with_patient_id IN (SELECT id FROM holders)
            OR p.id IN (SELECT phone_shared_with_patient_id FROM holders WHERE phone_shared_with_patient_id IS NOT NULL))
       AND ${eligiblePatientSql("p")}
     ORDER BY p.id`)).map((r) => ({ id: Number(r.id), name: String(r.name) }));
}
