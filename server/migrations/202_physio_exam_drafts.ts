// Migration 202: Bionic AI داخل استمارة المعاينة — مسوّدةُ المعاينة قبل التوقيع، ووظيفةُ الوكيل عليها (§4.he — طلبُ المالك ٢٠٢٦-١١-٢٩).
//
// المعاينةُ الموقّعة مختومةٌ (`medical_exams` لا تُعدَّل إلّا بنسخة)، فما يكتبه الأخصائيُّ قبل «حفظ وتوقيع» مسوّدةٌ في جدولٍ مستقلّ:
//  • `physio_exam_drafts` — **مسوّدةٌ مفتوحةٌ واحدة لكلّ مريض** (`uq_ped_open_patient`): الزميلُ يكمل المسوّدةَ نفسَها، ووظيفةُ الوكيل واحدةٌ للمريض أصلاً.
//    والحالُ: open ⟶ signed (بالمعاينة التي وُقّعت منها) | discarded. (لا عمودَ «وضع»: الاستمارةُ العاديةُ هي الافتراض، وBionic AI بزرٍّ داخلها —
//    تحديثُ المالك ٢٠٢٦-١١-٢٩؛ والمعاينةُ تُختم `assessment.aiAssisted` من وظائف مسوّدتها.)
//  • `physio_agent_jobs.draft_id` و`subject_snapshot` — وظيفةُ الوكيل على المسوّدة تعمل على **لقطةٍ** من محتواها السريريّ لحظةَ الطلب
//    (والحفظُ التلقائيّ بعدها لا يغيّر ما يقرؤه الوكيل)، و`exam_fingerprint` بصمةُ اللقطة نفسِها — فتُتبنّى خطّتُها حين تُوقَّع المعاينةُ بالمحتوى نفسِه.
//    فـ`exam_id` صار يقبل الفراغ: الوظيفةُ على معاينةٍ أو على مسوّدة، **لا الاثنين ولا لا شيء** (`ck_paj_subject`).
//  • المُطلِقان `draft` (وظيفةُ المسوّدة) و`draft_adopted` (تبنّي ما كتبه على المعاينة الموقّعة بلا نداءٍ للنموذج).
//  • **كلفةُ Bionic AI** (C4): `cost_usage` — ما استهلكه كلُّ دورٍ **بعد كلّ جولة** (لا عند نقاط الاستئناف وحدها: ما بعد آخر نقطةٍ كان يضيع مع الإخفاق)،
//    و`cost_usd` مجموعُه بالدولار (`shared/ai_pricing.ts`). وكلاهما فارغٌ لما سبق هذا الترحيل (يُقرأ تقديراً من `result.usage`).
//  • **«أعِد التجربة بالإعدادات الحالية»** (C6): `kind = 'eval'` بالمُطلِق `eval` — وظيفةٌ على معاينةٍ موقّعة لا تكتب خطّةً ولا نسخةً ولا معاينةً ولا تنبيهاً،
//    **وخارج «وظيفةٍ نشطةٍ واحدة لكلّ مريض»** (`uq_paj_one_active_patient_v2`) — فتجربةُ المالك لا تحجز مريضاً عن خطّته؛ وتجربةٌ نشطةٌ واحدة لكلّ معاينة.
// والقيودُ CHECK مكتوبةٌ هنا (قالبُ `db:push` بلاها — §4.fl)، وكلُّ قيدٍ بحارس `pg_constraint` فالإعادةُ لا تفعل شيئاً. والصفوفُ القائمة تحقّقها كلَّها
// (`exam_id` فيها كلِّها، ولا `draft_id`، والمُطلِقُ من القائمة القديمة).
export const name = "202_physio_exam_drafts";

const ck = (table: string, cname: string, expr: string) => `
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${cname}') THEN
    ALTER TABLE ${table} ADD CONSTRAINT ${cname} CHECK (${expr});
  END IF;`;

export const sql = `
CREATE TABLE IF NOT EXISTS physio_exam_drafts (
  id              SERIAL PRIMARY KEY,
  patient_id      INTEGER NOT NULL REFERENCES patients(id),
  branch_id       INTEGER REFERENCES branches(id),
  exam_request_id INTEGER REFERENCES medical_review_requests(id) ON DELETE SET NULL,
  author_id       INTEGER REFERENCES system_users(id),
  author_name     TEXT NOT NULL,
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  version         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'open',
  signed_exam_id  INTEGER REFERENCES medical_exams(id),
  closed_at       TIMESTAMPTZ,
  closed_by       INTEGER REFERENCES system_users(id),
  closed_by_name  TEXT,
  close_reason    TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$ BEGIN
${ck("physio_exam_drafts", "ck_ped_status", "status IN ('open','signed','discarded')")}
${ck("physio_exam_drafts", "ck_ped_version", "version >= 1")}
${ck("physio_exam_drafts", "ck_ped_signed", "(status = 'signed') = (signed_exam_id IS NOT NULL)")}
${ck("physio_exam_drafts", "ck_ped_closed", "(status = 'open') = (closed_at IS NULL)")}
${ck("physio_exam_drafts", "ck_ped_payload", "jsonb_typeof(payload) = 'object'")}
${ck("physio_exam_drafts", "ck_ped_author", "btrim(author_name) <> ''")}
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ped_open_patient ON physio_exam_drafts (patient_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS uq_ped_signed_exam ON physio_exam_drafts (signed_exam_id) WHERE signed_exam_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_ped_patient ON physio_exam_drafts (patient_id, id DESC);

ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS draft_id INTEGER REFERENCES physio_exam_drafts(id);
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS subject_snapshot JSONB;
ALTER TABLE physio_agent_jobs ALTER COLUMN exam_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS ix_paj_draft ON physio_agent_jobs (draft_id, id DESC) WHERE draft_id IS NOT NULL;
--  التجربةُ (eval) خارج «وظيفةٍ نشطةٍ واحدة لكلّ مريض»: الفهرسُ القديم يُسقط ويُبنى بشرطها (إعادةُ ١٩٩ تُعيده، وإعادةُ هذا تُسقطه ثانيةً).
DROP INDEX IF EXISTS uq_paj_one_active_patient;
CREATE UNIQUE INDEX IF NOT EXISTS uq_paj_one_active_patient_v2 ON physio_agent_jobs (patient_id)
  WHERE status IN ('queued','running','needs_answers') AND kind <> 'eval';
CREATE UNIQUE INDEX IF NOT EXISTS uq_paj_one_active_eval ON physio_agent_jobs (exam_id)
  WHERE status IN ('queued','running','needs_answers') AND kind = 'eval';
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS cost_usage JSONB;
ALTER TABLE physio_agent_jobs ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(12,6);
CREATE INDEX IF NOT EXISTS ix_paj_created ON physio_agent_jobs (created_at);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_trigger_v2') THEN ALTER TABLE physio_agent_jobs DROP CONSTRAINT ck_paj_trigger_v2; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_paj_kind') THEN ALTER TABLE physio_agent_jobs DROP CONSTRAINT ck_paj_kind; END IF;
${ck("physio_agent_jobs", "ck_paj_trigger_v3", "trigger IN ('exam_signed','red_flag_approved','exam_revised','manual','reconcile','approver_return','approver_request','draft','draft_adopted','eval')")}
${ck("physio_agent_jobs", "ck_paj_kind_v2", "kind IN ('write','revise','eval')")}
${ck("physio_agent_jobs", "ck_paj_eval", "(kind = 'eval') = (trigger = 'eval') AND (kind <> 'eval' OR exam_id IS NOT NULL)")}
${ck("physio_agent_jobs", "ck_paj_cost", "(cost_usd IS NULL OR cost_usd >= 0) AND (cost_usage IS NULL OR jsonb_typeof(cost_usage) = 'object')")}
${ck("physio_agent_jobs", "ck_paj_subject", "(exam_id IS NULL) <> (draft_id IS NULL)")}
${ck("physio_agent_jobs", "ck_paj_draft_trigger", "(trigger = 'draft') = (draft_id IS NOT NULL)")}
${ck("physio_agent_jobs", "ck_paj_draft_kind", "draft_id IS NULL OR kind = 'write'")}
${ck("physio_agent_jobs", "ck_paj_draft_snapshot", "draft_id IS NULL OR (subject_snapshot IS NOT NULL AND jsonb_typeof(subject_snapshot) = 'object')")}
END $$;
`;
