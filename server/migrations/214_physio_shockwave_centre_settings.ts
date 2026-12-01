// Migration 214: إعداداتُ الموجات الصادمة من المشرف (سليم) — قرارُه ٢٠٢٦-١٢-٠١ (§4.hr).
//
// «نستطيع العمل بالشوك ويف الشعاعي والمركّز. الشعاعيّ الشدّةُ دائماً أعلى شدّةٍ يتحمّلها المريض لكلّ البروتوكولات، أمّا المركّز أعلى شدّة 0.35 بحال
// خشونة الركبة. التردّدُ الأعلى للجهازين. عددُ النبضات لكلّ ركبة 2500 ضربة. ما بين الجلسة والأخرى من 5 لـ10 أيّام حسب زوال أعراض الجلسة السابقة
// من ألمٍ وحرارةٍ وتورّم. عددُ الجلسات للشعاعيّ 10 وللمركّز 6، يزداد العددُ حسب شدّة الحالة».
//
// (١) **سطرُ الموجات الصادمة في خشونة الركبة** (`knee-oa-geriatric`): خاناتُ الإعدادات كلُّها (فلا يمنع الاعتمادَ نقصٌ — `DEVICE_REQUIRED_SETTINGS`)،
//     والموعدُ كلَّ 5 أيّامٍ على الأقلّ (`every_days = 5` — أقلُّ الفاصل؛ والجلسةُ التي حان موعدُها ولم تزُل أعراضُ السابقة تُترك بسببها، وهي القاعدةُ القائمة)،
//     و10 مرّات (`times` — الشعاعيّ؛ والمركّزُ 6 يُعدَّل في خطّة المريض). ونصُّ الإعدادات: يُستبدل إن بقي نصَّ ترحيل ١٣١، وإلّا تُضاف فقرةُ المشرف فوقه مرّةً.
// (٢) **الشعاعيُّ في كلّ بروتوكول**: كلُّ سطرٍ مستعمَلٍ نوعُه شعاعيّ تصير خانةُ ضغطه «أعلى ما يتحمّله المريض» — فلا رقمَ ضغطٍ يُنسب إلى البروتوكول بعد اليوم.
//
// **يكتب فوق ما كتبه المشرف بيده** (البروتوكولاتُ معتمَدةٌ بخاناته — §4.hn): المشرفُ نفسُه أملى هذه القيم. والسطرُ القديم كاملاً في `audit_log`
// (`ترحيل ٢١٤`) قبل كلّ تغيير، و`updated_at` يتقدّم فتُظهر خططُ المرضى «عُدّل بعد النسخ» — وخططُهم لا تُمسّ (نسخةُ المريض).
// يُعاد بلا أثر: لا تغييرَ ولا سطرَ تدقيقٍ ثانٍ.
import { lit } from "./physio_content";
import { LINES as LINES_131 } from "./131_physio_shockwave_settings";

export const KNEE_CODE = "knee-oa-geriatric";
export const MARK_AR = "إعداداتُ المشرف (2026-12-01)";
export const MARK_EN = "Supervisor's settings (2026-12-01)";
/** خانةُ ضغط الشعاعيّ في كلّ بروتوكول — نصٌّ لا رقم (`protocolNumberRange` لا يقرؤه رقماً، فلا قيمةَ احتياطيةَ تُنسب إليه). */
export const RADIAL_PRESSURE = "أعلى ما يتحمّله المريض (الشعاعي)";

export const KNEE_PARAMS: Record<string, string> = {
  mode: "شعاعي أو مركّز",
  pressureBar: RADIAL_PRESSURE,
  energyMj: "0.35",
  frequencyHz: "أعلى تردّد يسمح به الجهاز عند الشدّة المختارة",
  impulses: "2500",
  sessions: "الشعاعي 10 · المركّز 6 · تزيد بشدّة الحالة",
};

const PARA_AR = `${MARK_AR}: في المركز جهازان. الشعاعيّ بأعلى شدّةٍ يتحمّلها المريض (القاعدةُ في كلّ البروتوكولات)، والمركّزُ بأعلى شدّة 0.35 مللي جول/مم² لخشونة الركبة. `
  + "والتردّدُ أعلى ما يسمح به الجهاز عند تلك الشدّة (فوق 5 بار لا يتجاوز الشعاعيُّ 10 هرتز، وفوق 10 هرتز تنزل شدّةُ المركّز القصوى). و2500 نبضة لكلّ ركبة. "
  + "وبين الجلسة والأخرى 5–10 أيّام بحسب زوال أعراض الجلسة السابقة (الألم والحرارة والتورّم) — فإن بقيت تؤجَّل ويُكتب السبب. "
  + "وعددُ الجلسات: الشعاعيّ 10 والمركّزُ 6، ويزيد بشدّة الحالة (يُعدَّل في خطّة المريض). ويومَ الموجات الصادمة لا يُعطى أيُّ جهازٍ حراريّ.";
const PARA_EN = `${MARK_EN}: the centre has two devices. Radial at the highest intensity the patient tolerates (the rule in every protocol); focused at a maximum of 0.35 mJ/mm² for knee osteoarthritis. `
  + "Frequency: the highest the device allows at that intensity (above 5 bar the radial is limited to 10 Hz; above 10 Hz the focused maximum intensity drops). 2500 impulses per knee. "
  + "5–10 days between sessions, depending on how the previous session's pain, heat and swelling have settled — if they persist, postpone and write the reason. "
  + "Sessions: radial 10, focused 6, more with severity (set in the patient's plan). No heat device on a shockwave day.";
const PLACE_AR = "ودائماً مع التمرين: نصفُ النبضات على النقاط المؤلمة في الحافّة الداخلية للمفصل وهضبة الظنبوب الداخلية، والنصفُ على حوافّ المفصل الرضفيّ الفخذيّ والظنبوبيّ الفخذيّ؛ ثمّ التمرينُ مباشرةً.";
const PLACE_EN = "Always with exercise: half the impulses on the tender points of the medial joint line and medial tibial plateau, half along the patellofemoral and tibiofemoral borders; then exercise straight away.";
export const KNEE_TEXT_AR = `${PARA_AR} ${PLACE_AR}`;
export const KNEE_TEXT_EN = `${PARA_EN} ${PLACE_EN}`;

const knee131 = LINES_131.find((l) => l.code === KNEE_CODE)!;
const ORIG_AR = knee131.parameters![0];
const ORIG_EN = knee131.parameters![1];
const ORIG_NOTE_AR = knee131.note[0];
const ORIG_NOTE_EN = knee131.note[1];
const WEEKLY_AR = "بموعدٍ أسبوعيّ — لا في كلّ جلسة";
const WEEKLY_EN = "on a weekly schedule — not every session";

const json = (o: Record<string, string>) => `${lit(JSON.stringify(o))}::jsonb`;
const USE = `COALESCE(pd.centre_use, CASE pd.evidence WHEN 'recommended' THEN 'core' WHEN 'optional' THEN 'adjunct' ELSE 'not_used' END)`;
const merged = `(COALESCE(pd.params, '{}'::jsonb) || ${json(KNEE_PARAMS)})`;
/** النصُّ: فارغٌ أو نصُّ ١٣١ كما هو ⟵ الجديدُ كاملاً؛ وفيه الفقرةُ ⟵ كما هو؛ وغيرُه (كتبه المشرف) ⟵ الفقرةُ فوقه. */
const text = (col: string, orig: string, full: string, para: string, mark: string) =>
  `CASE WHEN COALESCE(btrim(pd.${col}), '') = '' OR pd.${col} = ${lit(orig)} THEN ${lit(full)}
        WHEN position(${lit(mark)} IN pd.${col}) > 0 THEN pd.${col}
        ELSE ${lit(para)} || E'\\n\\n' || pd.${col} END`;

export const name = "214_physio_shockwave_centre_settings";
export const sql = `
-- (١) خشونةُ الركبة: الإعداداتُ والموعدُ والنصّ.
WITH old AS MATERIALIZED (
  SELECT pd.id, pd.protocol_id AS pid, to_jsonb(pd) AS line
    FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
   WHERE d.code = 'shockwaves' AND p.code = ${lit(KNEE_CODE)}
), upd AS (
  UPDATE physio_protocol_devices pd SET
      params = ${merged}, every_days = 5, times = 10,
      parameters = ${text("parameters", ORIG_AR, KNEE_TEXT_AR, PARA_AR, MARK_AR)},
      parameters_en = ${text("parameters_en", ORIG_EN, KNEE_TEXT_EN, PARA_EN, MARK_EN)},
      note = CASE WHEN pd.note = ${lit(ORIG_NOTE_AR)} THEN replace(pd.note, ${lit(WEEKLY_AR)}, 'بموعدٍ كلَّ 5–10 أيّام — لا في كلّ جلسة') ELSE pd.note END,
      note_en = CASE WHEN pd.note_en = ${lit(ORIG_NOTE_EN)} THEN replace(pd.note_en, ${lit(WEEKLY_EN)}, 'every 5–10 days — not every session') ELSE pd.note_en END
    FROM old
   WHERE pd.id = old.id
     AND (pd.params IS DISTINCT FROM ${merged} OR pd.every_days IS DISTINCT FROM 5 OR pd.times IS DISTINCT FROM 10
          OR position(${lit(MARK_AR)} IN COALESCE(pd.parameters, '')) = 0 OR position(${lit(MARK_EN)} IN COALESCE(pd.parameters_en, '')) = 0)
  RETURNING pd.id, pd.protocol_id, to_jsonb(pd) AS line
), bump AS (
  UPDATE physio_protocols SET updated_at = now() WHERE id IN (SELECT protocol_id FROM upd) RETURNING id
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', old.pid, 'update', 'ترحيل ٢١٤', old.line::text, upd.line::text,
       'إعداداتُ الموجات الصادمة في خشونة الركبة من المشرف (2026-12-01): شعاعيّ بأعلى ما يتحمّله المريض أو مركّزٌ حتى 0.35، أعلى تردّد، 2500 نبضة لكلّ ركبة، كلَّ 5–10 أيّام، الشعاعيّ 10 والمركّز 6'
  FROM old JOIN upd ON upd.id = old.id;

-- (٢) الشعاعيُّ في كلّ بروتوكول: أعلى شدّةٍ يتحمّلها المريض.
WITH old AS MATERIALIZED (
  SELECT pd.id, pd.protocol_id AS pid, to_jsonb(pd) AS line
    FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
   WHERE d.code = 'shockwaves' AND p.code <> ${lit(KNEE_CODE)} AND ${USE} <> 'not_used'
     AND COALESCE(pd.params->>'mode', '') ~* '(radial|شعاع)'
     AND COALESCE(pd.params->>'pressureBar', '') <> ${lit(RADIAL_PRESSURE)}
), upd AS (
  UPDATE physio_protocol_devices pd SET params = COALESCE(pd.params, '{}'::jsonb) || jsonb_build_object('pressureBar', ${lit(RADIAL_PRESSURE)})
    FROM old WHERE pd.id = old.id
  RETURNING pd.id, pd.protocol_id, to_jsonb(pd) AS line
), bump AS (
  UPDATE physio_protocols SET updated_at = now() WHERE id IN (SELECT protocol_id FROM upd) RETURNING id
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', old.pid, 'update', 'ترحيل ٢١٤', old.line::text, upd.line::text,
       'الموجاتُ الصادمة الشعاعية: الشدّةُ أعلى ما يتحمّله المريض في كلّ البروتوكولات (قرارُ المشرف 2026-12-01)'
  FROM old JOIN upd ON upd.id = old.id;
`;
