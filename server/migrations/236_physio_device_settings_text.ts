// Migration 236: **نصُّ البروتوكول المزروع لا يقول بعد اليوم إنّ إعداداتِ الجهاز تُملأ قبل الاعتماد** (جوابُ سليم Q5 — ٢٠٢٦-١٢-٠٥، §4.dn التكملة · §4.is).
//
// رفع ترحيلُ ٢٣٥ وشيفرةُ `shared/physio_device_settings.ts` شرطَ الإعدادات: لا يمنع شيءٌ الاعتماد، والخانةُ الفارغة يعمل فيها الجهازُ ببرنامجه الداخليّ.
// لكنّ نصوصَ أسطر الموجات الصادمة المزروعة ما زالت تقول «يملؤها المشرفُ قبل الاعتماد» (ترحيل ١٣١ وتفاصيلُ ١٤٣ · ١٤٩ · ١٥٢ · ١٥٧ · ١٦١ · ١٦٦)،
// و«فتُطلب إعداداتُه قبل الاعتماد» في أسطر «لا يُستخدم» من ١٣١ — فيقرأ المشرفُ في البروتوكول خلافَ ما يفعله التطبيق.
//
// **الجملةُ وحدها تُعاد كتابتُها، وما دامت الخانةُ (بالعربية والإنكليزية معاً) كما زرعها ترحيلُها** — بمعنى الأرقام (`translate`، كـ٢٣٣):
// ما عدّله المشرفُ لا يُمسّ. وسطرُ تدقيقٍ `ترحيل ٢٣٦` بالقديم والجديد لكلّ سطر. ولا يتقدّم `updated_at` (نصُّ إرشادٍ لا تغييرٌ في البروتوكول).
// يُعاد بلا أثر: السطرُ المكتوب لم يعد مطابقاً لبذرته.
import { lit, type Bi } from "./physio_content";
import { LINES as L131 } from "./131_physio_shockwave_settings";
import { PROTOCOL as P143 } from "./143_physio_plantar_heel_detail";
import { PROTOCOL as P149 } from "./149_physio_frozen_shoulder_detail";
import { PROTOCOL as P152 } from "./152_physio_lateral_elbow_detail";
import { PROTOCOL as P157 } from "./157_physio_stroke_chronic_detail";
import { PROTOCOL as P161 } from "./161_physio_carpal_tunnel_detail";
import { PROTOCOL as P166 } from "./166_physio_cerebral_palsy_detail";

export const name = "236_physio_device_settings_text";
export const AUDIT_USER = "ترحيل ٢٣٦";

/** الجملُ القديمة وما يحلّ محلَّها — بالعربية والإنكليزية. */
export const REWRITES: { old: Bi; new: Bi }[] = [
  {
    old: ["والإعداداتُ (النوعُ والشدّةُ والتردّدُ والنبضات) من جهاز المركز في خاناتها — يملؤها المشرفُ قبل الاعتماد؛ فقيمُ الأدبيات لا تنتقل بين جهازٍ وآخر.",
      "The settings (type, intensity, frequency, impulses) come from the centre's own device, in their fields — the supervisor fills them before approval, since published values do not transfer between devices."],
    new: ["والإعداداتُ (النوعُ والشدّةُ والتردّدُ والنبضات) اختيارية: ما يُكتب في خاناتها من جهاز المركز يُتّبع، والفارغُ يعمل فيه الجهازُ ببرنامجه الداخليّ — ولا تمنع الاعتماد؛ فقيمُ الأدبيات لا تنتقل بين جهازٍ وآخر.",
      "The settings (type, intensity, frequency, impulses) are optional: what is written in their fields from the centre's own device is followed, and an empty field runs the device's internal programme — they do not block approval; published values do not transfer between devices."],
  },
  {
    old: [" — فتُطلب إعداداتُه قبل الاعتماد", " — its settings are then required before approval"],
    new: ["", ""],
  },
];

/** يعيد كتابةَ الجمل في نصٍّ مزروع (`null` إن لم يكن فيه شيءٌ منها). */
export function rewriteText(s: string | null | undefined): string | null {
  if (!s) return null;
  let out = s;
  for (const r of REWRITES) for (const k of [0, 1] as const) out = out.split(r.old[k]).join(r.new[k]);
  return out === s ? null : out;
}

export interface Target { protocol: string; device: string; column: "parameters" | "note"; seed: Bi; next: Bi }

/** **ما يُعاد كتابتُه** — كلُّ سطر موجاتٍ في البذور فيه إحدى الجمل، بخانته (الإعدادات أو الملاحظة). */
export const TARGETS: Target[] = (() => {
  const out: Target[] = [];
  const add = (protocol: string, device: string, column: Target["column"], seed: Bi | null | undefined) => {
    if (!seed) return;
    const ar = rewriteText(seed[0]); const en = rewriteText(seed[1]);
    if (ar === null && en === null) return;
    out.push({ protocol, device, column, seed, next: [ar ?? seed[0], en ?? seed[1]] });
  };
  for (const l of L131) { add(l.code, "shockwaves", "parameters", l.parameters); add(l.code, "shockwaves", "note", l.note); }
  for (const p of [P143, P149, P152, P157, P161, P166]) {
    for (const d of p.devices) { add(p.code, d.code, "parameters", d.parameters); add(p.code, d.code, "note", d.note); }
  }
  return out;
})();

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫٬٪";
const EN_DIGITS = "01234567890123456789.,%";
const norm = (e: string) => `translate(${e}, ${lit(AR_DIGITS)}, ${lit(EN_DIGITS)})`;
const same = (col: string, val: string) => `${norm(col)} IS NOT DISTINCT FROM ${norm(lit(val))}`;

function targetSql(t: Target): string {
  const c = t.column, ce = `${t.column}_en`;
  return `-- ${t.protocol}: ${t.device} (${c})
WITH target AS MATERIALIZED (
  SELECT pd.id, pd.protocol_id AS pid, pd.${c} AS old_ar, pd.${ce} AS old_en
    FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id JOIN physio_protocols p ON p.id = pd.protocol_id
   WHERE p.code = ${lit(t.protocol)} AND d.code = ${lit(t.device)} AND pd.variant_key = ''
     AND ${same(`pd.${c}`, t.seed[0])} AND ${same(`pd.${ce}`, t.seed[1])}
), upd AS (
  UPDATE physio_protocol_devices pd SET ${c} = ${lit(t.next[0])}, ${ce} = ${lit(t.next[1])} FROM target t WHERE pd.id = t.id RETURNING pd.id
)
INSERT INTO audit_log (entity_type, entity_id, action, user_name, old_values, new_values, notes)
SELECT 'physio_protocol', t.pid, 'update', ${lit(AUDIT_USER)},
       jsonb_build_object('device', ${lit(t.device)}, ${lit(c)}, t.old_ar, ${lit(ce)}, t.old_en)::text,
       jsonb_build_object('device', ${lit(t.device)}, ${lit(c)}, ${lit(t.next[0])}::text, ${lit(ce)}, ${lit(t.next[1])}::text)::text,
       ${lit("نصُّ الجهاز: الإعداداتُ لا تُملأ قبل الاعتماد بعد اليوم — اختياريةٌ والفارغُ ببرنامج الجهاز الداخليّ (جوابُ سليم Q5، ترحيل ٢٣٦)")}
  FROM target t JOIN upd u ON u.id = t.id;`;
}

export const sql = TARGETS.map(targetSql).join("\n\n");
