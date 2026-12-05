// **البروتوكولاتُ المفصَّلة — المحتوى كلُّه بقواعد الشاشة، والقالبُ نفسُه لكلّ بروتوكول** (ترحيلات ١١٩ و١٢٤ و١٢٥ و١٢٦ و١٢٨ و١٢٩ و١٣٠ … ١٣٨، §4.cx · §4.dd · §4.dg · §4.dh).
// `npm run test:physio-protocol-content` — حيٌّ على النقاط الحقيقية (منفذ ٧٠٠٦، فرع ٨٩٥٥، مستخدمون ٨٩٥٦–٨٩٥٩). يحرس:
//   ق — المحتوى قبل أن يصل القاعدة، **لكلّ ترحيل محتوى في `CONTENT`** (البروتوكولُ القادم يُضاف سطراً هنا فتحرسه القواعدُ نفسُها):
//       كلُّ بطاقةٍ ومرحلةٍ يحفظها المحرّرُ كما هي بلا قصّ، كاملةً بالنسختين؛ رموزُ الصور فريدةٌ في المكتبة كلّها؛ كلُّ تمرينٍ في المراحل بطاقةٌ موجودة؛
//       وللقالب الجديد (من ١٢٤): عددُ الجلسات والأسابيعُ مشتقّةٌ منه، والمراحلُ تغطّي الجلساتِ متّصلةً، ولكلّ جهازٍ استعمالُه وإعداداتٌ تقبلها خاناتُه؛
//       والمراجعُ بعنوانٍ وجهةٍ وسنة وروابطُ آمنة؛ ونصوصُ البروتوكول في حدّ المحرّر ولا «**» فيها (الشاشةُ لا تنسّق)؛ **وترحيلُ ١١٩ لم يتغيّر حرفٌ منه** بتوسيع أداة البناء.
//   أ — الترحيلُ ١٢٤ على القاعدة: الجرعةُ والنطاقاتُ والروابطُ والأجهزةُ واستعمالُها والمراجع، ولا تكرار، وتعديلُ الإنسان باقٍ، والمعتمَدُ بلا مراحل يعود
//       مسوّدة، والخططُ المفتوحة تأخذ نسختَها والموقوفةُ لا، وألمُ الظهر المزمن لا يُمَسّ.
//   ج — **كلُّ بروتوكولٍ بعد الثاني على القاعدة بالقواعد نفسِها** (سطرُه في `CONTENT` يكفي): الجرعةُ والنطاقاتُ والروابطُ والأجهزةُ والمراجع، والبطاقاتُ
//       مسوّدات، ولا تكرار، والخطّةُ المفتوحة تأخذ نسختَها، وكلُّ بروتوكولٍ مفصَّلٍ غيره لا يُمَسّ.
//   ظ — وصفُ صور الصلاة الثلاث كما وصلت (ترحيل ١٦٠) بالقاعدة نفسِها، لبطاقاتٍ من ثلاثة بروتوكولات.
//   ص — وصفُ صور الورك كما وصلت (ترحيل ١٤١): يقبله المحرّر، ولا يُكتب فوق وصفٍ عدّله المشرف، والإعادةُ لا تفعل شيئاً.
//   ب — من الأبواب الحقيقية: صفحةُ البروتوكول وموجزُ المساعد يحملانه، والخطّةُ الجديدة تنسخ مراحلَه وعددَه وتأخذ الأساسيَّ وحده، وكلُّ صورةٍ
//       في مكانها: ما وصل معروضٌ وما لم يصل في «الصور المطلوبة» (وصورُ الثاني وصلت ٢٠٢٦-١٠-١٠)؛ وكلُّ بروتوكولٍ بعده بصفحته وخطّته (ب.٥).

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
process.env.SESSION_SECRET ||= "physio-protocol-content-test-secret";

import express from "express";
import { createHash } from "crypto";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { BODY_REGIONS, DEVICE_PARAM_FIELDS, EXERCISE_KINDS, normalizeDeviceParams, parseExerciseBody, parsePhasesBody } from "@shared/physio_exercises";
import { DEVICE_TEXT_MAX, normalizeDose, PROTOCOL_TEXT_MAX, REFERENCES_MAX } from "@shared/physio_protocols";
import { parseProtocolBody } from "./physio_protocols/routes";
import { installJsonParsers, PROTOCOL_JSON_LIMIT } from "./json_body";
import { EXERCISE_IMAGE_FILES } from "@shared/physio_exercise_media";
import type { ExerciseSeed, ProtocolContentSeed } from "./migrations/physio_content";
import * as m118 from "./migrations/118_physio_exercise_library";
import * as m119 from "./migrations/119_physio_lbp_chronic_detail";
import * as m181 from "./migrations/181_physio_exercise_region_face";
import * as m124 from "./migrations/124_physio_lbp_acute_detail";
import * as m125 from "./migrations/125_physio_neck_pain_detail";
import * as m126 from "./migrations/126_physio_knee_oa_detail";
import * as m128 from "./migrations/128_physio_subacromial_detail";
import * as m129 from "./migrations/129_physio_stroke_subacute_detail";
import * as m130 from "./migrations/130_physio_ankle_sprain_detail";
import * as m135 from "./migrations/135_physio_prosthetic_gait_detail";
import * as m136 from "./migrations/136_physio_preprosthetic_detail";
import * as m137 from "./migrations/137_physio_upper_limb_amputation_detail";
import * as m138 from "./migrations/138_physio_tka_detail";
import * as m140 from "./migrations/140_physio_tha_detail";
import * as m141 from "./migrations/141_physio_tha_image_captions";
import * as m144 from "./migrations/144_physio_heel_image_captions";
import * as m143 from "./migrations/143_physio_plantar_heel_detail";
import * as m145 from "./migrations/145_physio_sciatica_detail";
import * as m149 from "./migrations/149_physio_frozen_shoulder_detail";
import * as m151 from "./migrations/151_physio_cervical_radiculopathy_detail";
import * as m152 from "./migrations/152_physio_lateral_elbow_detail";
import * as m153 from "./migrations/153_physio_lumbar_stenosis_detail";
import * as m155 from "./migrations/155_physio_patellofemoral_detail";
import * as m156 from "./migrations/156_physio_hip_oa_detail";
import * as m157 from "./migrations/157_physio_stroke_chronic_detail";
import * as m158 from "./migrations/158_physio_meniscal_detail";
import * as m159 from "./migrations/159_physio_acl_reconstruction_detail";
import * as m150 from "./migrations/150_physio_frozen_shoulder_hbb_direction";
import * as m160 from "./migrations/160_physio_prayer_image_captions";
import * as m161 from "./migrations/161_physio_carpal_tunnel_detail";
import * as m162 from "./migrations/162_physio_distal_radius_detail";
import * as m163 from "./migrations/163_physio_bells_palsy_detail";
import * as m164 from "./migrations/164_physio_ouh_images_replaced";
import * as m165 from "./migrations/165_physio_images_restored";
import * as m166 from "./migrations/166_physio_cerebral_palsy_detail";
import * as m167 from "./migrations/167_physio_sci_incomplete_detail";
import * as m168 from "./migrations/168_physio_osteoporosis_falls_detail";
import * as m169 from "./migrations/169_physio_rheumatoid_arthritis_detail";
import * as m170 from "./migrations/170_physio_scoliosis_ais_detail";
import * as m171 from "./migrations/171_physio_lymphedema_detail";
import * as m172 from "./migrations/172_physio_fibromyalgia_detail";
import * as m173 from "./migrations/173_physio_axial_spa_detail";
import * as m174 from "./migrations/174_physio_parkinsons_detail";
import * as m175 from "./migrations/175_physio_torticollis_cmt_detail";
import * as m176 from "./migrations/176_physio_brachial_plexus_birth_detail";
import * as m177 from "./migrations/177_physio_jia_detail";
import * as m178 from "./migrations/178_physio_rotator_cuff_repair_detail";
import * as m179 from "./migrations/179_physio_calcific_shoulder_detail";
import * as m180 from "./migrations/180_physio_achilles_tendinopathy_detail";
import * as m182 from "./migrations/182_physio_hand_oa_detail";
import * as m183 from "./migrations/183_physio_whiplash_detail";
import * as m184 from "./migrations/184_physio_multiple_sclerosis_detail";
import * as m185 from "./migrations/185_physio_last_three_image_captions";
import * as m186 from "./migrations/186_physio_protocol_references_restore";
import { readFileSync } from "fs";
import * as m233 from "./migrations/233_physio_device_modes_split";
import * as m235 from "./migrations/235_physio_device_modes_borderline";
import * as m236 from "./migrations/236_physio_device_settings_text";
import { executionItemsError, sessionAdjunctLines } from "@shared/physio_plans";
import { planSchedule } from "@shared/physio_plan_schedule";
import { deviceLineKey } from "@shared/physio_device_variant";

let failures = 0;
function check(cond: boolean, msg: string, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "✅" : "❌ FAIL"}  ${msg}${cond ? "" : `\n      ${detail}`}`);
}
function same(msg: string, got: unknown, expected: unknown) {
  check(JSON.stringify(got) === JSON.stringify(expected), msg,
    `expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`);
}

/** **ترحيلاتُ المحتوى بترتيبها** — `template: true` للقالب الكامل بعد ١٢٢ و١٢٣ (العدد والنطاقات والاستعمال). */
const CONTENT: { name: string; sql: string; EXERCISES: ExerciseSeed[]; PROTOCOL: ProtocolContentSeed; template: boolean }[] = [
  { name: m119.name, sql: m119.sql, EXERCISES: m119.EXERCISES, PROTOCOL: m119.PROTOCOL, template: false },
  { name: m124.name, sql: m124.sql, EXERCISES: m124.EXERCISES, PROTOCOL: m124.PROTOCOL, template: true },
  { name: m125.name, sql: m125.sql, EXERCISES: m125.EXERCISES, PROTOCOL: m125.PROTOCOL, template: true },
  { name: m126.name, sql: m126.sql, EXERCISES: m126.EXERCISES, PROTOCOL: m126.PROTOCOL, template: true },
  { name: m128.name, sql: m128.sql, EXERCISES: m128.EXERCISES, PROTOCOL: m128.PROTOCOL, template: true },
  { name: m129.name, sql: m129.sql, EXERCISES: m129.EXERCISES, PROTOCOL: m129.PROTOCOL, template: true },
  { name: m130.name, sql: m130.sql, EXERCISES: m130.EXERCISES, PROTOCOL: m130.PROTOCOL, template: true },
  { name: m135.name, sql: m135.sql, EXERCISES: m135.EXERCISES, PROTOCOL: m135.PROTOCOL, template: true },
  { name: m136.name, sql: m136.sql, EXERCISES: m136.EXERCISES, PROTOCOL: m136.PROTOCOL, template: true },
  { name: m137.name, sql: m137.sql, EXERCISES: m137.EXERCISES, PROTOCOL: m137.PROTOCOL, template: true },
  { name: m138.name, sql: m138.sql, EXERCISES: m138.EXERCISES, PROTOCOL: m138.PROTOCOL, template: true },
  { name: m140.name, sql: m140.sql, EXERCISES: m140.EXERCISES, PROTOCOL: m140.PROTOCOL, template: true },
  { name: m143.name, sql: m143.sql, EXERCISES: m143.EXERCISES, PROTOCOL: m143.PROTOCOL, template: true },
  { name: m145.name, sql: m145.sql, EXERCISES: m145.EXERCISES, PROTOCOL: m145.PROTOCOL, template: true },
  { name: m149.name, sql: m149.sql, EXERCISES: m149.EXERCISES, PROTOCOL: m149.PROTOCOL, template: true },
  { name: m151.name, sql: m151.sql, EXERCISES: m151.EXERCISES, PROTOCOL: m151.PROTOCOL, template: true },
  { name: m152.name, sql: m152.sql, EXERCISES: m152.EXERCISES, PROTOCOL: m152.PROTOCOL, template: true },
  { name: m153.name, sql: m153.sql, EXERCISES: m153.EXERCISES, PROTOCOL: m153.PROTOCOL, template: true },
  { name: m155.name, sql: m155.sql, EXERCISES: m155.EXERCISES, PROTOCOL: m155.PROTOCOL, template: true },
  { name: m156.name, sql: m156.sql, EXERCISES: m156.EXERCISES, PROTOCOL: m156.PROTOCOL, template: true },
  { name: m157.name, sql: m157.sql, EXERCISES: m157.EXERCISES, PROTOCOL: m157.PROTOCOL, template: true },
  { name: m158.name, sql: m158.sql, EXERCISES: m158.EXERCISES, PROTOCOL: m158.PROTOCOL, template: true },
  { name: m159.name, sql: m159.sql, EXERCISES: m159.EXERCISES, PROTOCOL: m159.PROTOCOL, template: true },
  { name: m161.name, sql: m161.sql, EXERCISES: m161.EXERCISES, PROTOCOL: m161.PROTOCOL, template: true },
  { name: m162.name, sql: m162.sql, EXERCISES: m162.EXERCISES, PROTOCOL: m162.PROTOCOL, template: true },
  { name: m163.name, sql: m163.sql, EXERCISES: m163.EXERCISES, PROTOCOL: m163.PROTOCOL, template: true },
  { name: m166.name, sql: m166.sql, EXERCISES: m166.EXERCISES, PROTOCOL: m166.PROTOCOL, template: true },
  { name: m167.name, sql: m167.sql, EXERCISES: m167.EXERCISES, PROTOCOL: m167.PROTOCOL, template: true },
  { name: m168.name, sql: m168.sql, EXERCISES: m168.EXERCISES, PROTOCOL: m168.PROTOCOL, template: true },
  { name: m169.name, sql: m169.sql, EXERCISES: m169.EXERCISES, PROTOCOL: m169.PROTOCOL, template: true },
  { name: m170.name, sql: m170.sql, EXERCISES: m170.EXERCISES, PROTOCOL: m170.PROTOCOL, template: true },
  { name: m171.name, sql: m171.sql, EXERCISES: m171.EXERCISES, PROTOCOL: m171.PROTOCOL, template: true },
  { name: m172.name, sql: m172.sql, EXERCISES: m172.EXERCISES, PROTOCOL: m172.PROTOCOL, template: true },
  { name: m173.name, sql: m173.sql, EXERCISES: m173.EXERCISES, PROTOCOL: m173.PROTOCOL, template: true },
  { name: m174.name, sql: m174.sql, EXERCISES: m174.EXERCISES, PROTOCOL: m174.PROTOCOL, template: true },
  { name: m175.name, sql: m175.sql, EXERCISES: m175.EXERCISES, PROTOCOL: m175.PROTOCOL, template: true },
  { name: m176.name, sql: m176.sql, EXERCISES: m176.EXERCISES, PROTOCOL: m176.PROTOCOL, template: true },
  { name: m177.name, sql: m177.sql, EXERCISES: m177.EXERCISES, PROTOCOL: m177.PROTOCOL, template: true },
  { name: m178.name, sql: m178.sql, EXERCISES: m178.EXERCISES, PROTOCOL: m178.PROTOCOL, template: true },
  { name: m179.name, sql: m179.sql, EXERCISES: m179.EXERCISES, PROTOCOL: m179.PROTOCOL, template: true },
  { name: m180.name, sql: m180.sql, EXERCISES: m180.EXERCISES, PROTOCOL: m180.PROTOCOL, template: true },
  { name: m182.name, sql: m182.sql, EXERCISES: m182.EXERCISES, PROTOCOL: m182.PROTOCOL, template: true },
  { name: m183.name, sql: m183.sql, EXERCISES: m183.EXERCISES, PROTOCOL: m183.PROTOCOL, template: true },
  { name: m184.name, sql: m184.sql, EXERCISES: m184.EXERCISES, PROTOCOL: m184.PROTOCOL, template: true },
];
//  بصمةُ ما يُنتجه ترحيلُ ١١٩ — مُشغَّلٌ على الإنتاج؛ وأداةُ البناء المشتركة تتوسّع لكلّ بروتوكول، فلا يتغيّر ما أنتجته له.
const SQL119_SHA256 = "1a34f512f4e765e3f20b28364853eb31ebdf21625f81f52de564f6fa77dc24eb";

const PORT = 7006;
const BASE = `http://127.0.0.1:${PORT}`;
const B1 = 8955;
const ADMIN = 8956, SUP = 8957, SPEC = 8958, TECH = 8959;
const IDS = [ADMIN, SUP, SPEC, TECH];
const MARK = "اختبار-محتوى-البروتوكول";
const ACUTE = "lbp-acute-adult";
const CHRONIC = "lbp-chronic-adult";

const q = (t: string, p: any[] = []) => pool.query(t, p);
const hdr = (s: Record<string, unknown>) => Buffer.from(JSON.stringify(s)).toString("base64");

async function cleanup() {
  const pts = (await q(`SELECT id FROM patients WHERE referral_source = $1`, [MARK])).rows.map((r) => r.id);
  await q(`DELETE FROM staff_notification_outbox WHERE text LIKE '%${MARK}%'`);
  await q(`DELETE FROM physio_plans WHERE patient_id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM patients WHERE id = ANY($1::int[])`, [pts]);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM physio_device_branches WHERE branch_id = $1`, [B1]);
  for (const t of ["physio_protocols", "physio_exercises"]) {
    await q(`UPDATE ${t} SET updated_by = NULL WHERE updated_by = ANY($1::int[])`, [IDS]);
    await q(`UPDATE ${t} SET approved_by = NULL WHERE approved_by = ANY($1::int[])`, [IDS]);
  }
  await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [IDS]);
  await q(`DELETE FROM branches WHERE id = $1`, [B1]);
}

/** البطاقةُ كما يرسلها المحرّر — فما يكتبه الترحيلُ يحفظه المحرّرُ لاحقاً بلا قصّ. */
const exerciseBody = (e: ExerciseSeed) => ({
  code: e.code, nameAr: e.nameAr, nameEn: e.nameEn, kind: e.kind, region: e.region, perSide: e.perSide, homeSuitable: e.homeSuitable,
  sets: e.sets, reps: e.reps, holdSeconds: e.hold, restSeconds: e.rest,
  purpose: e.purpose[0], purposeEn: e.purpose[1], startPosition: e.start[0], startPositionEn: e.start[1],
  steps: e.steps[0].join("\n"), stepsEn: e.steps[1].join("\n"), cues: e.cues[0].join("\n"), cuesEn: e.cues[1].join("\n"),
  easier: e.easier[0], easierEn: e.easier[1], harder: e.harder[0], harderEn: e.harder[1], stopIf: e.stopIf[0], stopIfEn: e.stopIf[1],
  equipment: e.equipment[0], equipmentEn: e.equipment[1], doseNote: e.doseNote?.[0], doseNoteEn: e.doseNote?.[1],
  images: e.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search })),
});
const phasesBody = (p: ProtocolContentSeed, idOf: (code: string) => number) => p.phases.map((ph) => ({
  nameAr: ph.name[0], nameEn: ph.name[1], sessionFrom: ph.sessionFrom, sessionTo: ph.sessionTo,
  timeframe: ph.timeframe[0], timeframeEn: ph.timeframe[1], goals: ph.goals[0], goalsEn: ph.goals[1],
  education: ph.education[0], educationEn: ph.education[1], progressCriteria: ph.criteria[0], progressCriteriaEn: ph.criteria[1],
  notes: ph.notes[0], notesEn: ph.notes[1],
  exercises: ph.exercises.map((x) => ({ exerciseId: idOf(x.code), sets: x.sets, reps: x.reps, holdSeconds: x.hold, restSeconds: x.rest,
    doseNote: x.doseNote?.[0], doseNoteEn: x.doseNote?.[1], note: x.note?.[0], noteEn: x.note?.[1] })),
}));

const TEXT6 = ["summary", "goals", "assessment", "exercises", "contraindications", "precautions"] as const;

async function main() {
  // ══ ق. المحتوى قبل القاعدة ══
  console.log("\n── ق. المحتوى بقواعد الشاشة — لكلّ ترحيل محتوى ──");
  const allCards = CONTENT.flatMap((c) => c.EXERCISES);
  const allKeys = allCards.flatMap((e) => e.images.map((i) => i.key));
  same("ق.١ **رموزُ البطاقات ورموزُ الصور فريدةٌ في المكتبة كلّها** (بطاقةٌ تُزرع مرّةً في أوّل بروتوكولٍ يحتاجها، ويستعملها التالي برمزها)",
    [allCards.length - new Set(allCards.map((e) => e.code)).size, allKeys.length - new Set(allKeys).size], [0, 0]);
  const fakeId = new Map(allCards.map((e, i) => [e.code, i + 1]));
  for (const c of CONTENT) {
    const tag = c.name.slice(0, 3);
    //  البطاقة: ما يكتبه الترحيلُ هو ما يقبله المحرّرُ ويحفظه — لا قصَّ ولا رفض.
    const cardIssues = c.EXERCISES.flatMap((e) => {
      const body = exerciseBody(e);
      const r = parseExerciseBody(body);
      if (typeof r === "string") return [`${e.code}: ${r}`];
      const cut = Object.keys(body).filter((k) => typeof (body as any)[k] === "string" && k !== "code" && (r as any)[k] !== (body as any)[k]);
      const capCut = r.images.some((im, i) => im.captionAr !== e.images[i].ar || im.captionEn !== e.images[i].en || im.search !== e.images[i].search);
      return [...cut.map((k) => `${e.code}.${k} قُصّ`), ...(capCut ? [`${e.code}.images قُصّت`] : [])];
    });
    same(`ق.٢/${tag} **كلُّ بطاقةٍ يقبلها المحرّرُ ويحفظها كما هي** — لا قصَّ في نصٍّ ولا في صورة`, cardIssues, []);
    const incomplete = c.EXERCISES.filter((e) => !(e.purpose[0] && e.purpose[1] && e.start[0] && e.start[1] && e.steps[0].length >= 3
      && e.steps[0].length === e.steps[1].length && e.cues[0].length >= 3 && e.cues[0].length === e.cues[1].length && e.easier[0] && e.easier[1]
      && e.harder[0] && e.harder[1] && e.stopIf[0] && e.stopIf[1] && e.equipment[0] && e.equipment[1] && e.images.length >= 1
      && e.images.every((i) => i.ar && i.en && i.search.trim().split(/\s+/).length >= 2))).map((e) => e.code);
    same(`ق.٣/${tag} وكلُّ بطاقةٍ كاملةٌ بالنسختين: هدف، بداية، ٣ خطواتٍ فأكثر بعددٍ واحد، ٣ أخطاءٍ فأكثر، أسهل وأصعب، متى يتوقّف، أدوات، وصورٌ بكلمات بحث`, incomplete, []);
    //  المراحل: تمارينُها من بطاقات هذا الترحيل أو ما قبله، وكلُّ بطاقةٍ جديدةٍ في مرحلة، ويحفظها المحرّرُ كما هي.
    const known = new Set(CONTENT.slice(0, CONTENT.indexOf(c) + 1).flatMap((x) => x.EXERCISES.map((e) => e.code)));
    const used = c.PROTOCOL.phases.flatMap((p) => p.exercises.map((x) => x.code));
    same(`ق.٤/${tag} **كلُّ تمرينٍ في المراحل بطاقةٌ زُرعت قبله أو معه، وكلُّ بطاقةٍ جديدةٍ في مرحلة**`,
      [used.filter((x) => !known.has(x)), c.EXERCISES.filter((e) => !used.includes(e.code)).map((e) => e.code)], [[], []]);
    const body = phasesBody(c.PROTOCOL, (code) => fakeId.get(code) ?? 0);
    const parsed = parsePhasesBody(body);
    const phaseCut = typeof parsed === "string" ? [parsed] : parsed.flatMap((ph, i) => Object.keys(body[i])
      .filter((k) => typeof (body[i] as any)[k] === "string" && (ph as any)[k] !== (body[i] as any)[k]).map((k) => `مرحلة ${i + 1}.${k} قُصّ`)
      .concat(ph.exercises.flatMap((x, j) => (["doseNote", "doseNoteEn", "note", "noteEn"] as const)
        .filter((k) => (body[i].exercises[j] as any)[k] !== undefined && x[k] !== (body[i].exercises[j] as any)[k]).map((k) => `مرحلة ${i + 1} تمرين ${j + 1}.${k} قُصّ`))));
    same(`ق.٥/${tag} **والمراحلُ يقبلها المحرّرُ ويحفظها كما هي**، وكلٌّ بأهدافها وتثقيفها ومعيارها وملاحظاتها بالنسختين`,
      [phaseCut, c.PROTOCOL.phases.filter((p) => ![p.name, p.timeframe, p.goals, p.education, p.criteria, p.notes].every((b) => b[0] && b[1])).length], [[], 0]);
    const p = c.PROTOCOL;
    const longText = (["summary", "goals", "assessment", "exercises", "contraindications", "precautions"] as const)
      .flatMap((f) => p[f].map((v, i) => (v.length > PROTOCOL_TEXT_MAX ? `${f}${i ? "En" : ""}=${v.length}` : null))).filter(Boolean);
    same(`ق.٦/${tag} ونصوصُ البروتوكول الستّة بالنسختين، وفي حدّ المحرّر (${PROTOCOL_TEXT_MAX})`,
      [longText, (["summary", "goals", "assessment", "exercises", "contraindications", "precautions"] as const).filter((f) => !(p[f][0] && p[f][1]))], [[], []]);
    const refIssues = p.refs.filter((r) => !(r.title && r.org && r.year >= 1990 && r.year <= 2026) || (r.url !== undefined && !/^https:\/\/\S+$/.test(r.url))).map((r) => r.title);
    same(`ق.٧/${tag} والمراجعُ بعنوانٍ وجهةٍ وسنة، والرابطُ — حين يُتيقَّن منه — https`, refIssues, []);
    const deviceIssues = p.devices.flatMap((d) => {
      if (!(d.code in DEVICE_PARAM_FIELDS)) return [`${d.code}: جهازٌ مجهول`];
      const n = normalizeDeviceParams(d.code, d.params ?? {});
      if (typeof n === "string") return [`${d.code}: ${n}`];
      return JSON.stringify(n) === JSON.stringify(d.params ?? {}) ? [] : [`${d.code}: خاناتٌ قُصّت`];
    });
    same(`ق.٨/${tag} **إعداداتُ كلّ جهازٍ تقبلها خاناتُه** (لا خانةَ لا تخصّه)، ولا جهازَ مكرّر`,
      [deviceIssues, p.devices.length - new Set(p.devices.map((d) => d.code)).size], [[], 0]);
    //  الشاشةُ تعرض النصَّ كما هو — لا تنسيق؛ فـ«**» تظهر نجمتين حرفاً بحرف (وقعت في مسوّدة ١٢٥ وأُصلحت قبل الدمج).
    const stars = [c.PROTOCOL, ...c.EXERCISES].map((x) => JSON.stringify(x)).filter((j) => j.includes("**")).map((j) => JSON.parse(j).code);
    same(`ق.١٢/${tag} **ولا علامةَ تنسيقٍ «**» في نصٍّ يُعرض** — البطاقاتُ والبروتوكولُ بنصٍّ خام`, stars, []);
    //  §4.fo — نافذتا تعديل البروتوكول وخطّة المريض تحفظان نصَّ الجهاز حتى `DEVICE_TEXT_MAX`؛ فنصٌّ أطولُ يُقصّ بصمت عند أوّل حفظ (كان الحدُّ ١٠٠٠ فقصّ ثلاثة مفصَّلات).
    const longDeviceTexts = p.devices.flatMap((d) => (["parameters", "note"] as const).flatMap((k) =>
      (d[k] ?? []).map((s, i) => (s.length > DEVICE_TEXT_MAX ? `${d.code}.${k}[${i}]=${s.length}` : null)))).filter(Boolean);
    same(`ق.١٤/${tag} **ونصُّ كلّ جهازٍ في حدّ ما تحفظه نافذةُ التعديل** (${DEVICE_TEXT_MAX} حرفٍ لكلّ لغة)`, longDeviceTexts, []);
    //  §4.fp — **البروتوكولُ كما ترسله نافذةُ التعديل يحفظه الخادمُ كما هو**: كانت المراجعُ تُقصّ إلى ثلاثين بصمت (والمفصَّلةُ حتى ٢٠٢)
    //  وعنوانُ المرجع إلى ٤٠٠، والجسمُ فوق ١٠٠ كيلوبايت يُردّ — فكلُّ مرجعٍ ونصٍّ يعود من `parseProtocolBody` بحرفه، والجسمُ تحت حدّ المكتبة.
    const editorBody = { code: p.code, titleAr: "بروتوكول", titleEn: "Protocol", category: "spine", ageGroup: "adult",
      ...Object.fromEntries(TEXT6.flatMap((k) => [[k, p[k][0]], [`${k}En`, p[k][1]]])),
      sessionsPerWeek: p.spw, durationWeeks: p.weeks, sessionMinutes: p.minutes, totalSessions: p.totalSessions ?? null,
      references: p.refs.map((r) => ({ title: r.title, org: r.org, year: r.year, url: r.url ?? null })),
      devices: p.devices.map((d, i) => ({ deviceId: i + 1, evidence: d.evidence, centreUse: d.centreUse ?? null, minutes: d.minutes ?? null,
        parameters: d.parameters?.[0] ?? null, parametersEn: d.parameters?.[1] ?? null, note: d.note?.[0] ?? null, noteEn: d.note?.[1] ?? null,
        params: d.params ?? {}, everyDays: d.everyDays ?? null, times: d.times ?? null })) };
    const saved = parseProtocolBody(editorBody);
    const saveIssues = typeof saved === "string" ? [saved] : [
      ...(JSON.stringify(saved.references) === JSON.stringify(editorBody.references) ? [] : [`المراجع ${saved.references.length} من ${editorBody.references.length}`]),
      ...TEXT6.flatMap((k) => [[k, 0], [`${k}En`, 1]] as const).filter(([k, i]) => (saved as any)[k] !== p[k.replace(/En$/, "") as typeof TEXT6[number]][i].trim()).map(([k]) => `${k} قُصّ`),
    ];
    same(`ق.١٥/${tag} **وتحفظه نافذةُ التعديل كما هو**: ${p.refs.length} مرجعاً بلا قصّ (الحدُّ ${REFERENCES_MAX})، والنصوصُ بحرفها، والجسمُ تحت ${PROTOCOL_JSON_LIMIT}`,
      [saveIssues, Buffer.byteLength(JSON.stringify(editorBody)) < 4 * 1024 * 1024], [[], true]);
    if (!c.template) continue;
    //  القالبُ الكامل (§4.dd): العددُ أساسُ الجرعة، والمراحلُ تغطّي الجلساتِ متّصلة، ولكلّ جهازٍ استعمالُه.
    const ranges = p.phases.map((ph) => [ph.sessionFrom, ph.sessionTo]);
    const contiguous = ranges.every(([a, b], i) => typeof a === "number" && typeof b === "number" && a <= b && a === (i === 0 ? 1 : (ranges[i - 1][1] as number) + 1));
    same(`ق.٩/${tag} **عددُ الجلسات أساسُ الجرعة**: الأسابيعُ مشتقّةٌ منه، والمراحلُ متّصلةٌ من الجلسة ١ إلى الأخيرة`,
      [normalizeDose({ totalSessions: p.totalSessions ?? null, sessionsPerWeek: p.spw, durationWeeks: null }).durationWeeks, contiguous, ranges[ranges.length - 1]?.[1]],
      [p.weeks, true, p.totalSessions]);
    const uses = p.devices.map((d) => d.centreUse);
    same(`ق.١٠/${tag} **ولكلّ جهازٍ «استعمالُ المركز»** صريحاً: التمارين أساسيّ، وما «لا يُستخدم» بلا دقائق ولا إعدادات`,
      [uses.filter((u) => u === undefined).length, p.devices.find((d) => d.code === "exercise")?.centreUse,
        p.devices.filter((d) => d.centreUse === "not_used" && (d.minutes !== undefined || Object.keys(d.params ?? {}).length)).map((d) => d.code)],
      [0, "core", []]);
  }
  same("ق.١١ **وترحيلُ ١١٩ لم يتغيّر حرفٌ منه** — أداةُ البناء توسّعت للقالب الكامل والحقولُ الجديدة اختيارية",
    createHash("sha256").update(m119.sql).digest("hex"), SQL119_SHA256);
  //  §4.fl — **قيدُ القاعدة على الإنتاج هو قائمةُ الشيفرة**: قاعدةُ الاختبار تُبنى بـ`db:push` بلا قيود CHECK المكتوبة في نصّ الترحيلات، فبطاقةٌ بمنطقةٍ
  //  جديدة («الوجه»، ١٦٣) مرّت هنا ورُفضت على الإنتاج فوقف كلُّ ترحيلٍ بعدها؛ فالمناطقُ في الشيفرة هي قيدُ ١٨١، والأنواعُ هي قيدُ ١١٨ — ومَن زاد واحدةً زاد قيدَها.
  const kinds118 = (m118.sql.match(/kind TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/)?.[1] ?? "").split(",").map((s) => s.trim().replace(/'/g, ""));
  same("ق.١٣ **المناطقُ والأنواعُ في الشيفرة هي قيدا القاعدة على الإنتاج** — «الوجه» في قيد ١٨١، والأنواعُ العشرة في قيد ١١٨",
    [[...BODY_REGIONS], [...EXERCISE_KINDS]], [[...m181.REGIONS], kinds118]);
  //  §4.is — **لا سطرَ جهازٍ مستعمَلٍ بأوضاعٍ مختلطة** (« · » بين وضعين، أو «if …; if …»): ما فصله ترحيلُ ٢٣٣ يُقرأ من سطوره،
  //  وما ينتظر سليم (`PENDING`) مسمّىً — فبروتوكولٌ قادم بسطرٍ مختلط يُسقط هذا التأكيد.
  const mixed = (v: string) => v.includes(" · ") || /\bif\b[^;]*;\s*if\b/i.test(v);
  //  §4.is التكملة — جوابُ سليم Q4: **ترحيلُ ٢٣٥ فصل الأسطرَ الحدّية أيضاً**، فلا ينتظر سليمَ منها شيء (كان `waiting` = بروتوكولاتِ `PENDING` كلَّها).
  const splitOf = (code: string, d: unknown) => [...m233.SPLITS, ...m235.SPLITS].find((s) => s.protocol === code && s.seed === d);
  const waiting = new Set(m233.PENDING.map((p) => p.protocol).filter((code) => !(code in m235.PENDING_DONE_WHEN)));
  const mixedLines = CONTENT.flatMap((c) => c.PROTOCOL.devices.flatMap((d) => {
    const lines = splitOf(c.PROTOCOL.code, d)?.lines ?? [d];
    return lines.filter((l) => (l.centreUse ?? "core") !== "not_used" && Object.values(l.params ?? {}).some((v) => mixed(String(v))))
      .map((l) => `${c.PROTOCOL.code}:${l.code}`);
  })).filter((k) => !waiting.has(k.split(":")[0]));
  same("ق.١٦ **لا سطرَ جهازٍ مستعمَلٍ بأوضاعٍ مختلطة** في البروتوكولات الأربعة والأربعين بعد ترحيلَي ٢٣٣ و٢٣٥ — ولا حدّيَّ ينتظر سليم", [mixedLines, [...waiting]], [[], []]);
  //  ترحيلُ ٢٣٥ — أسطرُه كأسطر ٢٣٣، والاستعمالُ الرابع للجلطة المزمنة معها.
  const ALL_SPLITS: m233.Split[] = [...m233.SPLITS, ...m235.SPLITS,
    { protocol: "stroke-chronic-adult", seed: m233.SPLITS.find((x) => x.protocol === "stroke-chronic-adult")!.seed,
      lines: [...m233.SPLITS.find((x) => x.protocol === "stroke-chronic-adult")!.lines, m235.APPEND157] }];
  const splitIssues = ALL_SPLITS.flatMap((s) => s.lines.flatMap((l) => {
    const n = normalizeDeviceParams(l.code, l.params ?? {});
    return [
      ...(typeof n === "string" || JSON.stringify(n) !== JSON.stringify(l.params ?? {}) ? [`${s.protocol}:${l.variantKey} خانات`] : []),
      ...(/^[a-z0-9][a-z0-9-]*$/.test(l.variantKey) ? [] : [`${s.protocol}:${l.variantKey} مفتاح`]),
      ...(l.variant[0].trim() && l.variant[1].trim() ? [] : [`${s.protocol}:${l.variantKey} وصف`]),
    ];
  }));
  same("ق.١٧ **وكلُّ استعمالٍ في ترحيلَي ٢٣٣ و٢٣٥ بخاناتٍ تقبلها الشاشة ومفتاحٍ صالح ووصفٍ باللغتين**، ولا مفتاحَ مكرّر في السطر",
    [splitIssues, ALL_SPLITS.map((s) => s.lines.length - new Set(s.lines.map((l) => l.variantKey)).size)], [[], ALL_SPLITS.map(() => 0)]);
  //  §4.is — **الاستعمالان سطران في الجلسة والتناوب والجدول** (القواعدُ الصرفة نفسُها التي يحكم بها التنفيذُ والورقة).
  const twoLines = [{ deviceId: 7, variantKey: "a", centreUse: "adjunct", displayOrder: 1 }, { deviceId: 7, variantKey: "b", centreUse: "adjunct", displayOrder: 2 },
    { deviceId: 1, centreUse: "core", displayOrder: 0 }];
  const turns = [0, 1, 2].map((n) => sessionAdjunctLines(twoLines, n).turnKey);
  same("ق.١٨ **التناوبُ بين استعمالَي الجهاز** سطراً سطراً", turns, [deviceLineKey(7, "a"), deviceLineKey(7, "b"), deviceLineKey(7, "a")]);
  const keys = twoLines.map((l) => deviceLineKey(l.deviceId, l.variantKey));
  same("ق.١٩ **والجلسةُ تقبل الاستعمالين بندين**، والاستعمالُ نفسُه مرّتين مكرّر",
    [executionItemsError({ planDeviceIds: [7, 7, 1], planLineKeys: keys, needleDeviceId: null, canDryNeedle: false,
      items: twoLines.map((l) => ({ deviceId: l.deviceId, variantKey: l.variantKey, done: true, minutes: null, note: null })) }),
      executionItemsError({ planDeviceIds: [7, 7, 1], planLineKeys: keys, needleDeviceId: null, canDryNeedle: false,
        items: [...twoLines.slice(0, 1), ...twoLines.slice(0, 1), twoLines[2]].map((l) => ({ deviceId: l.deviceId, variantKey: l.variantKey, done: true, minutes: null, note: null })) })],
    [null, "بندٌ مكرّر"]);
  const sch = planSchedule({ totalSessions: 4, sessionsPerWeek: 2, sessionMinutes: 50, devices: [
    { deviceCode: "exercise", use: "core", minutes: 20, everyDays: null, times: null },
    { deviceCode: "electro", variantKey: "a", variantAr: "أ", use: "adjunct", minutes: 15, everyDays: null, times: null },
    { deviceCode: "electro", variantKey: "b", variantAr: "ب", use: "adjunct", minutes: 15, everyDays: null, times: null }] });
  same("ق.٢٠ **والجدولُ يناوب الاستعمالين** ولا يدمجهما",
    sch.rotation.map((r) => [r.key, r.sessions]), [[deviceLineKey("electro", "a"), [1, 3]], [deviceLineKey("electro", "b"), [2, 4]]]);

  // ══ أ. الترحيل على القاعدة ══
  console.log("\n── أ. ترحيل ١٢٤ على القاعدة ──");
  await cleanup();
  //  §4.fl — **وقاعدةُ الاختبار صارت كالإنتاج في هذا العمود**: ١٨١ كتب القيدَ هنا أيضاً، فبطاقةٌ بمنطقةٍ خارجَه تسقط في الاختبار قبل الإنتاج.
  const regionCheck = (await q(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'physio_exercises'::regclass AND conname = 'physio_exercises_region_check'`)).rows[0]?.d ?? "";
  same("أ.٠ **قيدُ المنطقة على القاعدة بالمناطق كلِّها** — ومعها «الوجه»",
    BODY_REGIONS.map((r) => regionCheck.includes(`'${r}'`)), BODY_REGIONS.map(() => true));
  const proto = async (code: string) => (await q(`SELECT p.id, p.status, p.summary, p.total_sessions, p.sessions_per_week, p.duration_weeks, p.session_minutes,
      jsonb_array_length(p."references") AS refs,
      (SELECT json_agg(json_build_array(ph.position, ph.session_from, ph.session_to) ORDER BY ph.position) FROM physio_protocol_phases ph WHERE ph.protocol_id = p.id) AS ranges,
      (SELECT count(*)::int FROM physio_protocol_phase_exercises pe JOIN physio_protocol_phases ph ON ph.id = pe.phase_id WHERE ph.protocol_id = p.id) AS links,
      (SELECT json_agg(json_build_array(d.code, pd.centre_use, pd.evidence) ORDER BY pd.display_order) FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id WHERE pd.protocol_id = p.id) AS devices
      FROM physio_protocols p WHERE p.code = $1`, [code])).rows[0];
  const snapshot = async (code: string) => JSON.stringify((await q(`SELECT to_jsonb(p) - 'updated_at' AS p,
      (SELECT json_agg(to_jsonb(ph) - 'id' ORDER BY ph.position) FROM physio_protocol_phases ph WHERE ph.protocol_id = p.id) AS phases,
      (SELECT json_agg(to_jsonb(pd) - 'id' ORDER BY pd.display_order) FROM physio_protocol_devices pd WHERE pd.protocol_id = p.id) AS devices
      FROM physio_protocols p WHERE p.code = $1`, [code])).rows[0]);
  const chronicBefore = await snapshot(CHRONIC);
  await q(m124.sql);
  const a0 = await proto(ACUTE);
  const P = m124.PROTOCOL;
  same("أ.١ **ألمُ الظهر الحادّ ١٢ جلسة × ستّ في الأسبوع × ٥٠ دقيقة (أسبوعان)**، والمراحلُ ١–٤ · ٥–٩ · ١٠–١٢، والروابطُ والمراجعُ كما في الترحيل، ومسوّدة",
    [a0.total_sessions, a0.sessions_per_week, a0.duration_weeks, a0.session_minutes, a0.ranges, a0.links, a0.refs, a0.status],
    [12, 6, 2, 50, [[1, 1, 4], [2, 5, 9], [3, 10, 12]], P.phases.reduce((n, ph) => n + ph.exercises.length, 0), P.refs.length, "draft"]);
  same("أ.٢ **والأجهزةُ العشرة باستعمالها ودليلها**: التمارين أساسيّ، والحرارةُ أوّلُ المساعدين بدليلٍ قويّ، والليزرُ والأمواجُ فوق الصوتية لا يُستخدمان",
    a0.devices, P.devices.map((d) => [d.code, d.centreUse, d.evidence]));
  const newCodes = m124.EXERCISES.map((e) => e.code);
  const cards = async () => (await q(`SELECT code, status FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [newCodes])).rows;
  same("أ.٣ **والبطاقاتُ الأربع الجديدة مسوّدات**", (await cards()).map((r) => r.status), ["draft", "draft", "draft", "draft"]);
  await q(m124.sql);
  const a1 = await proto(ACUTE);
  same("أ.٤ **والإعادةُ لا تكرّر شيئاً**", [a1.ranges, a1.links, a1.devices.length, (await cards()).length], [a0.ranges, a0.links, 10, 4]);
  same("أ.٥ **وألمُ الظهر المزمن لم يُمَسّ** — بروتوكولُه ومراحلُه وأجهزتُه كما كانت قبل الترحيل", (await snapshot(CHRONIC)) === chronicBefore, true);
  //  سليمٌ عدّل الملخّص واعتمد، ثمّ حُذفت المراحل، وعدّل بطاقةً جديدة — الترحيلُ يعيد المراحلَ ولا يكتب فوق ما كتبه، ويعيده مسوّدةً لأنّ محتوىً جديداً دخل.
  await q(`INSERT INTO branches (id, name) VALUES ($1, 'فرع محتوى البروتوكول')`, [B1]);
  await q(`INSERT INTO system_users (id, username, password_hash, display_name, role, branch_id, branch_ids, is_active, can_supervise_physio)
           VALUES ($1, 'ppc-admin', 'x', 'المسؤول', 'admin', NULL, '[]', true, false),
                  ($2, 'ppc-sup', 'x', 'سليم', 'branch_manager', $5, $6::jsonb, true, true),
                  ($3, 'ppc-spec', 'x', 'مصطفى', 'physio_specialist', $5, $6::jsonb, true, false),
                  ($4, 'ppc-tech', 'x', 'علي', 'physio_technician', $5, $6::jsonb, true, false)`,
    [ADMIN, SUP, SPEC, TECH, B1, JSON.stringify([B1])]);
  await q(`UPDATE physio_protocols SET summary = 'ملخّصُ سليم', updated_by = $1, total_sessions = 8, sessions_per_week = 4, duration_weeks = 2,
             status = 'approved', approved_by_name = 'سليم' WHERE id = $2`, [SUP, a0.id]);
  await q(`UPDATE physio_protocol_devices SET centre_use = 'core', minutes = 20 WHERE protocol_id = $1
             AND device_id = (SELECT id FROM devices WHERE code = 'hot_pack')`, [a0.id]);
  await q(`DELETE FROM physio_protocol_phases WHERE protocol_id = $1`, [a0.id]);
  await q(`UPDATE physio_exercises SET purpose = 'هدفُ سليم' WHERE code = 'log-roll'`);
  await q(m124.sql);
  const a2 = await proto(ACUTE);
  same("أ.٦ **تعديلُ الإنسان باقٍ** (الملخّصُ والعددُ واستعمالُ الحرارة والبطاقة)، **والمراحلُ تعود، والمعتمَدُ بلا مراحل يعود مسوّدة**",
    [a2.summary, a2.total_sessions, a2.sessions_per_week, a2.devices.find((d: any[]) => d[0] === "hot_pack")?.[1],
      (await q(`SELECT purpose FROM physio_exercises WHERE code = 'log-roll'`)).rows[0].purpose, a2.ranges, a2.status],
    ["ملخّصُ سليم", 8, 4, "core", "هدفُ سليم", [[1, 1, 4], [2, 5, 9], [3, 10, 12]], "draft"]);
  await q(`UPDATE physio_protocols SET updated_by = NULL WHERE id = $1`, [a0.id]);
  await q(m124.sql);
  //  ثمّ يُعاد كما يكتبه الترحيل — لباقي الحزمة، ولأنّ البطاقةَ المعدَّلة لا تعود (ON CONFLICT DO NOTHING) تُعاد يدوياً.
  await q(`UPDATE physio_exercises SET purpose = $1 WHERE code = 'log-roll'`, [m124.EXERCISES[0].purpose[0]]);
  same("أ.٧ **وحين يُرفع أثرُ الإنسان يكتب الترحيلُ محتواه كاملاً من جديد** (الجرعةُ والأجهزة)",
    [(await proto(ACUTE)).total_sessions, (await proto(ACUTE)).devices.find((d: any[]) => d[0] === "hot_pack")?.[1]], [12, "adjunct"]);
  //  الخططُ المفتوحة تأخذ نسختَها، والموقوفةُ تبقى تاريخاً.
  const mkPatient = async (label: string) => Number((await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id, is_physiotherapy)
      VALUES ($1, '07709991002', $2, '38', 'physiotherapy', $3, true) RETURNING id`, [`${label} ${MARK}`, MARK, B1])).rows[0].id);
  const pt0 = await mkPatient("قديم");
  await q(`DELETE FROM physio_protocol_phases WHERE protocol_id = $1`, [a0.id]);
  const openPlan = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status, sessions_per_week, duration_weeks)
      VALUES ($1, $2, $3, 'خطّةٌ قبل التفصيل', 'pending', 2, 4) RETURNING id`, [pt0, B1, a0.id])).rows[0].id);
  const stoppedPlan = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status)
      VALUES ($1, $2, $3, 'خطّةٌ موقوفة', 'stopped') RETURNING id`, [pt0, B1, a0.id])).rows[0].id);
  await q(m124.sql);
  const planPhases = async (id: number) => (await q(`SELECT count(DISTINCT ph.id)::int AS phases, count(pe.id)::int AS links,
      (SELECT json_agg(json_build_array(x.session_from, x.session_to) ORDER BY x.position) FROM physio_plan_phases x WHERE x.plan_id = $1) AS ranges
      FROM physio_plan_phases ph LEFT JOIN physio_plan_phase_exercises pe ON pe.phase_id = ph.id WHERE ph.plan_id = $1`, [id])).rows[0];
  same("أ.٨ **الخطّةُ المفتوحة قبل التفصيل تأخذ نسختَها من المراحل بنطاقاتها، والموقوفةُ تبقى تاريخاً**",
    [await planPhases(openPlan), (await planPhases(stoppedPlan)).phases], [{ phases: 3, links: a0.links, ranges: [[1, 4], [5, 9], [10, 12]] }, 0]);
  await q(m124.sql);
  same("أ.٩ **ولا تتضاعف بالتكرار**", (await planPhases(openPlan)).links, a0.links);
  //  وترحيلُ بروتوكولٍ لا يمسّ خططَ غيره: خطّةُ ألمٍ مزمن مفتوحة بلا مراحل (أزالها الأخصائيُّ لمريضه عمداً) تبقى بلا مراحل.
  const chronicId = Number((await proto(CHRONIC)).id);
  const otherPlan = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status)
      VALUES ($1, $2, $3, 'خطّةُ ألمٍ مزمن بلا مراحل', 'approved') RETURNING id`, [pt0, B1, chronicId])).rows[0].id);
  await q(m124.sql);
  same("أ.١٠ **وخطّةٌ على بروتوكولٍ آخر لا يمسّها** — نسخُ المراحل لخطط هذا البروتوكول وحده", (await planPhases(otherPlan)).phases, 0);

  // ══ ج. كلُّ بروتوكولٍ بعد الثاني على القاعدة ══
  //  القواعدُ نفسُها لكلّ بروتوكولٍ قادم — سطرُه في `CONTENT` يكفي، ولا يُكتب له قسمٌ هنا.
  console.log("\n── ج. كلُّ بروتوكولٍ مفصَّلٍ بعد الثاني على القاعدة ──");
  for (const c of CONTENT.slice(CONTENT.findIndex((x) => x.name === m124.name) + 1)) {
    const tag = c.name.slice(0, 3);
    const P = c.PROTOCOL;
    const others = CONTENT.filter((x) => x !== c).map((x) => x.PROTOCOL.code);
    const othersBefore = await Promise.all(others.map(snapshot));
    const pid = Number((await proto(P.code)).id);
    const pt = await mkPatient(`قبل ${tag}`);
    const open = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status)
        VALUES ($1, $2, $3, 'خطّةٌ قبل التفصيل', 'pending') RETURNING id`, [pt, B1, pid])).rows[0].id);
    await q(c.sql);
    const r0 = await proto(P.code);
    const links = P.phases.reduce((n, ph) => n + ph.exercises.length, 0);
    const ranges = P.phases.map((ph, i) => [i + 1, ph.sessionFrom, ph.sessionTo]);
    same(`ج.١/${tag} **الجرعةُ كما كُتبت** (${P.totalSessions} × ${P.spw} × ${P.minutes} — ${P.weeks} أسابيع)، والمراحلُ بنطاقاتها، والروابطُ والمراجعُ، ومسوّدة`,
      [r0.total_sessions, r0.sessions_per_week, r0.duration_weeks, r0.session_minutes, r0.ranges, r0.links, r0.refs, r0.status],
      [P.totalSessions, P.spw, P.weeks, P.minutes, ranges, links, P.refs.length, "draft"]);
    same(`ج.٢/${tag} **والأجهزةُ بترتيبها واستعمالها ودليلها** — ولا جهازَ من الزرع القديم يبقى خارجها`,
      r0.devices, P.devices.map((d) => [d.code, d.centreUse, d.evidence]));
    //  والموعدُ الدوريّ يُكتب مع سطره (§4.eb): السطرُ يُحذف ويُعاد، فبلا الحقلين ضاع الأسبوعيُّ الذي كتبه ١٣١ للموجات الصادمة.
    const sched = (await q(`SELECT json_agg(json_build_array(d.code, pd.every_days, pd.times) ORDER BY pd.display_order) AS s
        FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id WHERE pd.protocol_id = $1`, [pid])).rows[0].s;
    same(`ج.٢ب/${tag} **والموعدُ الدوريّ لكلّ جهازٍ كما كُتب** (كلَّ كم يوماً وكم مرّة)`,
      sched, P.devices.map((d) => [d.code, d.everyDays ?? null, d.times ?? null]));
    const codes = c.EXERCISES.map((e) => e.code);
    const cardRows = async () => (await q(`SELECT status FROM physio_exercises WHERE code = ANY($1::text[])`, [codes])).rows.map((r) => r.status);
    same(`ج.٣/${tag} **والبطاقاتُ الجديدة (${codes.length}) مسوّدات**`, await cardRows(), codes.map(() => "draft"));
    same(`ج.٤/${tag} **والخطّةُ المفتوحة قبله تأخذ نسختَها** من المراحل بنطاقاتها`,
      await planPhases(open), { phases: P.phases.length, links, ranges: ranges.map(([, a, b]) => [a, b]) });
    await q(c.sql);
    const r1 = await proto(P.code);
    same(`ج.٥/${tag} **والإعادةُ لا تكرّر شيئاً** (المراحلُ والروابطُ والأجهزةُ والبطاقاتُ ونسخةُ الخطّة)`,
      [r1.ranges, r1.links, r1.devices.length, (await cardRows()).length, (await planPhases(open)).links], [r0.ranges, r0.links, P.devices.length, codes.length, links]);
    same(`ج.٦/${tag} **وكلُّ بروتوكولٍ مفصَّلٍ غيره لم يُمَسّ** (${others.length})`,
      (await Promise.all(others.map(snapshot))).map((x, i) => x === othersBefore[i]), others.map(() => true));
  }

  // ══ ص. وصفُ صور الورك كما وصلت (ترحيل ١٤١، §4.dz التكملة) ══
  //  الوصفُ يُعرض تحت الصورة، وكُتب في ١٤٠ قبل وصولها — فيُصحَّح ما خالفها، ولا يُكتب فوق وصفٍ عدّله المشرف.
  console.log("\n── ص. وصفُ صور ما بعد استبدال الورك كما وصلت ──");
  const capKeys = Object.keys(m141.CAPTIONS);
  const thaCards = m140.EXERCISES.map((e) => e.code);
  const imagesOf = async () => Object.fromEntries((await q(`SELECT code, images FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [thaCards])).rows
    .map((r) => [r.code, r.images]));
  const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  const capOf = (imgs: Record<string, any[]>) => sorted(Object.fromEntries(Object.values(imgs).flat().filter((i) => capKeys.includes(i.key)).map((i) => [i.key, [i.captionAr, i.captionEn]])));
  const capIssues = m140.EXERCISES.filter((e) => e.images.some((i) => m141.CAPTIONS[i.key])).flatMap((e) => {
    const body = exerciseBody({ ...e, images: e.images.map((i) => (m141.CAPTIONS[i.key] ? { ...i, ...m141.CAPTIONS[i.key] } : i)) });
    const r = parseExerciseBody(body);
    if (typeof r === "string") return [`${e.code}: ${r}`];
    return r.images.some((im, i) => im.captionAr !== body.images[i].captionAr || im.captionEn !== body.images[i].captionEn) ? [`${e.code}.images قُصّت`] : [];
  });
  same("ص.١ **الوصفُ الجديد لكلّ صورةٍ يقبله المحرّرُ كما هو** — ولأربع صورٍ من صور الورك", [capKeys.length, capIssues], [4, []]);
  //  من الوصف كما زرعه ١٤٠ — والقالبُ قد يحمل ١٤١ مطبَّقاً (قاعدةٌ بُنيت بعده)، فلا يُبنى التأكيدُ على حاله.
  for (const e of m140.EXERCISES.filter((x) => x.images.some((i) => m141.CAPTIONS[i.key]))) {
    await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
      [JSON.stringify(e.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search }))), e.code]);
  }
  const capBefore = await imagesOf();
  //  سليمٌ عدّل وصفَ «مُلبِس الجوارب» قبل الترحيل — يبقى وصفُه.
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', '"وصفُ سليم"') WHERE code = 'dressing-aids-hip'`);
  await q(m141.sql);
  const capAfter = await imagesOf();
  same("ص.٢ **يتغيّر وصفُ الصور الثلاث كما وصلت، ووصفٌ عدّله المشرفُ يبقى**، ورموزُها وكلماتُ بحثها كما هي",
    [capOf(capAfter), Object.values(capAfter).flat().map((i: any) => [i.key, i.search])],
    [sorted({ ...Object.fromEntries(capKeys.map((k) => [k, [m141.CAPTIONS[k].ar, m141.CAPTIONS[k].en]])),
      "dressing-aids-hip-1": ["وصفُ سليم", capBefore["dressing-aids-hip"][0].captionEn] }),
      Object.values(capBefore).flat().map((i: any) => [i.key, i.search])]);
  same("ص.٣ **وبطاقاتُ الورك الأخرى لم تُمَسّ**",
    thaCards.filter((c) => !["raised-seat-transfer-hip", "hip-safe-movement", "bed-mobility-hip", "dressing-aids-hip"].includes(c))
      .filter((c) => JSON.stringify(capAfter[c]) !== JSON.stringify(capBefore[c])), []);
  //  بالنصّ من القاعدة (جزءُ المليون من الثانية) — `Date` في جافاسكربت يقف عند الجزء من الألف فتتساوى كتابتان متقاربتان.
  const stamp = async () => (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [thaCards])).rows
    .map((r) => [r.code, r.t]);
  const stamps = await stamp();
  await q(m141.sql);
  same("ص.٤ **والإعادةُ لا تفعل شيئاً** — لا وصفَ ولا وقتَ تعديل", [await imagesOf(), await stamp()], [capAfter, stamps]);
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', to_jsonb($1::text)) WHERE code = 'dressing-aids-hip'`,
    [m140.EXERCISES.find((e) => e.code === "dressing-aids-hip")!.images[0].ar]);
  await q(m141.sql);
  same("ص.٥ **وحين يعود الوصفُ كما زرعه ١٤٠ يكتب الترحيلُ الجديدَ** (لباقي الحزمة)",
    capOf(await imagesOf())["dressing-aids-hip-1"], [m141.CAPTIONS["dressing-aids-hip-1"].ar, m141.CAPTIONS["dressing-aids-hip-1"].en]);

  // ══ ض. وصفُ صور ألم الكعب كما وصلت (ترحيل ١٤٤، §4.eb التكملة) — بقاعدة ١٤١ نفسِها ══
  console.log("\n── ض. وصفُ صور ألم الكعب كما وصلت ──");
  const hCapKeys = Object.keys(m144.CAPTIONS);
  const heelCards = m143.EXERCISES.map((e) => e.code);
  const hImagesOf = async () => Object.fromEntries((await q(`SELECT code, images FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [heelCards])).rows
    .map((r) => [r.code, r.images]));
  const hCapOf = (imgs: Record<string, any[]>) => sorted(Object.fromEntries(Object.values(imgs).flat().filter((i) => hCapKeys.includes(i.key)).map((i) => [i.key, [i.captionAr, i.captionEn]])));
  const hCapIssues = m143.EXERCISES.filter((e) => e.images.some((i) => m144.CAPTIONS[i.key])).flatMap((e) => {
    const body = exerciseBody({ ...e, images: e.images.map((i) => (m144.CAPTIONS[i.key] ? { ...i, ...m144.CAPTIONS[i.key] } : i)) });
    const r = parseExerciseBody(body);
    if (typeof r === "string") return [`${e.code}: ${r}`];
    return r.images.some((im, i) => im.captionAr !== body.images[i].captionAr || im.captionEn !== body.images[i].captionEn) ? [`${e.code}.images قُصّت`] : [];
  });
  same("ض.١ **الوصفُ الجديد يقبله المحرّرُ كما هو** — لصورتين: «التشريط» و«القدم القصيرة»", [hCapKeys.sort(), hCapIssues], [["low-dye-taping-1", "short-foot-1"], []]);
  //  من الوصف كما زرعه ١٤٣ — والقالبُ قد يحمل ١٤٤ مطبَّقاً.
  for (const e of m143.EXERCISES.filter((x) => x.images.some((i) => m144.CAPTIONS[i.key]))) {
    await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
      [JSON.stringify(e.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search }))), e.code]);
  }
  const hBefore = await hImagesOf();
  //  سليمٌ عدّل وصفَ «القدم القصيرة» قبل الترحيل — يبقى وصفُه.
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', '"وصفُ سليم"') WHERE code = 'short-foot'`);
  await q(m144.sql);
  const hAfter = await hImagesOf();
  same("ض.٢ **يتغيّر وصفُ «التشريط» كما وصل، ووصفٌ عدّله المشرفُ يبقى**، ورموزُها وكلماتُ بحثها كما هي",
    [hCapOf(hAfter), Object.values(hAfter).flat().map((i: any) => [i.key, i.search])],
    [sorted({ "low-dye-taping-1": [m144.CAPTIONS["low-dye-taping-1"]?.ar, m144.CAPTIONS["low-dye-taping-1"]?.en],
      "short-foot-1": ["وصفُ سليم", hBefore["short-foot"][0].captionEn] }),
      Object.values(hBefore).flat().map((i: any) => [i.key, i.search])]);
  same("ض.٣ **وبطاقاتُ الكعب الأخرى لم تُمَسّ**",
    heelCards.filter((c) => !["low-dye-taping", "short-foot"].includes(c)).filter((c) => JSON.stringify(hAfter[c]) !== JSON.stringify(hBefore[c])), []);
  const hStamp = async () => (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [heelCards])).rows
    .map((r) => [r.code, r.t]);
  const hStamps = await hStamp();
  await q(m144.sql);
  same("ض.٤ **والإعادةُ لا تفعل شيئاً** — لا وصفَ ولا وقتَ تعديل", [await hImagesOf(), await hStamp()], [hAfter, hStamps]);
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', to_jsonb($1::text)) WHERE code = 'short-foot'`,
    [m143.EXERCISES.find((e) => e.code === "short-foot")!.images[0].ar]);
  await q(m144.sql);
  same("ض.٥ **وحين يعود الوصفُ كما زرعه ١٤٣ يكتب الترحيلُ الجديدَ** (لباقي الحزمة)",
    hCapOf(await hImagesOf())["short-foot-1"], [m144.CAPTIONS["short-foot-1"].ar, m144.CAPTIONS["short-foot-1"].en]);

  // ══ ط. مسافةُ اليد خلف الظهر في الكتف المتجمّد بإشارة، والأكثرُ أفضل (ترحيل ١٥٠، §4.eg التكملة — مراجعةُ Codex) ══
  console.log("\n── ط. مسافةُ اليد خلف الظهر بإشارة ──");
  const T = m150.TEXTS;
  const occ = (s: string, x: string) => s.split(x).length - 1;
  same("ط.١ **كلُّ تصحيحٍ يجد نصَّه مرّةً واحدة** فيما كتبه ١٤٩ فيتغيّر، والقديمُ («الأقلّ أفضل») خرج، والجديدُ في حدّ المحرّر بلا «**»",
    [(Object.keys(T) as (keyof typeof T)[]).map((k) => [occ(T[k][0], m150.FIXES[k][0]), T[k][0] !== T[k][1], occ(T[k][1], m150.FIXES[k][0]), occ(T[k][1], m150.FIXES[k][1])]),
      T.assessmentAr[1].length <= PROTOCOL_TEXT_MAX && T.assessmentEn[1].length <= PROTOCOL_TEXT_MAX, Object.values(T).some(([, b]) => b.includes("**")),
      [T.assessmentAr[0], T.assessmentEn[0], T.checklistAr[0], T.checklistEn[0]]],
    [[[1, true, 0, 1], [1, true, 0, 1], [1, true, 0, 1], [1, true, 0, 1]], true, false,
      [m149.PROTOCOL.assessment[0], m149.PROTOCOL.assessment[1], m149.CHECKLIST.find((i) => i.key === "measures-add")!.ar, m149.CHECKLIST.find((i) => i.key === "measures-add")!.en]]);
  const fsId = Number((await q(`SELECT id FROM physio_protocols WHERE code = $1`, [m149.PROTOCOL.code])).rows[0]?.id);
  await q(m149.sql); //  البندُ والنصوصُ كما زرعها ١٤٩ — والقالبُ قد يحمل ١٥٠ مطبَّقاً.
  await q(`UPDATE physio_protocols SET assessment = $2, assessment_en = $3 WHERE id = $1`, [fsId, T.assessmentAr[0], T.assessmentEn[0]]);
  await q(`UPDATE physio_protocol_checklist SET text_ar = $2, text_en = $3, done_at = now(), done_by_name = 'سليم' WHERE protocol_id = $1 AND item_key = 'measures-add'`,
    [fsId, T.checklistAr[0], T.checklistEn[0]]);
  //  سليمٌ عدّل «التقييم» بالإنكليزية قبل الترحيل — يبقى نصُّه.
  await q(`UPDATE physio_protocols SET assessment_en = 'Saleem''s text' WHERE id = $1`, [fsId]);
  const fsState = async () => {
    const p = (await q(`SELECT assessment, assessment_en, updated_at::text AS t FROM physio_protocols WHERE id = $1`, [fsId])).rows[0];
    const c = (await q(`SELECT text_ar, text_en, done_at IS NOT NULL AS done FROM physio_protocol_checklist WHERE protocol_id = $1 AND item_key = 'measures-add'`, [fsId])).rows[0];
    return { ar: p?.assessment, en: p?.assessment_en, t: p?.t, cAr: c?.text_ar, cEn: c?.text_en, done: c?.done };
  };
  await q(m150.sql);
  const fs1 = await fsState();
  same("ط.٢ **يتصحّح «التقييم» العربيّ وبندُ المقاييس باللغتين، والإنكليزيُّ الذي عدّله المشرفُ يبقى، والبندُ المعلَّم «تمّ» يبقى معلَّماً**",
    [fs1.ar, fs1.en, fs1.cAr, fs1.cEn, fs1.done], [T.assessmentAr[1], "Saleem's text", T.checklistAr[1], T.checklistEn[1], true]);
  await q(m150.sql);
  same("ط.٣ **والإعادةُ لا تفعل شيئاً** — لا نصَّ ولا وقتَ تعديل", await fsState(), fs1);
  await q(`UPDATE physio_protocols SET assessment_en = $2 WHERE id = $1`, [fsId, T.assessmentEn[0]]);
  await q(m150.sql);
  same("ط.٤ **وحين يعود النصُّ كما زرعه ١٤٩ يكتب الترحيلُ الجديدَ**", (await fsState()).en, T.assessmentEn[1]);

  // ══ ظ. وصفُ صور الصلاة الثلاث كما وصلت (ترحيل ١٦٠ — أرسلها المالكُ ٢٠٢٦-١٠-١٩) — بقاعدة ١٤١ و١٤٤ نفسِها ══
  console.log("\n── ظ. وصفُ صور الصلاة الثلاث كما وصلت ──");
  const pCapKeys = Object.keys(m160.CAPTIONS);
  const pSrc = m160.SOURCES.filter((e) => e.images.some((i) => m160.CAPTIONS[i.key]));
  const pCards = pSrc.map((e) => e.code);
  const pImagesOf = async () => Object.fromEntries((await q(`SELECT code, images FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [pCards])).rows
    .map((r) => [r.code, r.images]));
  const pCapOf = (imgs: Record<string, any[]>) => sorted(Object.fromEntries(Object.values(imgs).flat().filter((i) => pCapKeys.includes(i.key)).map((i) => [i.key, [i.captionAr, i.captionEn]])));
  const pCapIssues = pSrc.flatMap((e) => {
    const body = exerciseBody({ ...e, images: e.images.map((i) => (m160.CAPTIONS[i.key] ? { ...i, ...m160.CAPTIONS[i.key] } : i)) });
    const r = parseExerciseBody(body);
    if (typeof r === "string") return [`${e.code}: ${r}`];
    return r.images.some((im, i) => im.captionAr !== body.images[i].captionAr || im.captionEn !== body.images[i].captionEn) ? [`${e.code}.images قُصّت`] : [];
  });
  same("ظ.١ **الوصفُ الجديد يقبله المحرّرُ كما هو** — لثلاث بطاقاتٍ من ثلاثة بروتوكولات (عِرقُ النسا والغضروفُ والرباط)",
    [[...pCapKeys].sort(), [...pCards].sort(), pCapIssues],
    [["prayer-bent-knee-ruku-1", "prayer-deep-flexion-meniscus-1", "prayer-kneeling-after-acl-1"],
      ["prayer-bent-knee-ruku", "prayer-deep-flexion-meniscus", "prayer-kneeling-after-acl"], []]);
  //  من الوصف كما زرعته ترحيلاتُها — والقالبُ قد يحمل ١٦٠ مطبَّقاً.
  for (const e of pSrc) {
    await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
      [JSON.stringify(e.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search }))), e.code]);
  }
  const pBefore = await pImagesOf();
  //  سليمٌ عدّل وصفَ «الصلاة مع الغضروف» قبل الترحيل — يبقى وصفُه.
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', '"وصفُ سليم"') WHERE code = 'prayer-deep-flexion-meniscus'`);
  await q(m160.sql);
  const pAfter = await pImagesOf();
  same("ظ.٢ **يتغيّر وصفُ «الركوع» و«الصلاة بعد الرباط» كما وصلتا، ووصفٌ عدّله المشرفُ يبقى**، ورموزُها وكلماتُ بحثها كما هي",
    [pCapOf(pAfter), Object.values(pAfter).flat().map((i: any) => [i.key, i.search])],
    [sorted({ "prayer-bent-knee-ruku-1": [m160.CAPTIONS["prayer-bent-knee-ruku-1"].ar, m160.CAPTIONS["prayer-bent-knee-ruku-1"].en],
      "prayer-deep-flexion-meniscus-1": ["وصفُ سليم", pBefore["prayer-deep-flexion-meniscus"][0].captionEn],
      "prayer-kneeling-after-acl-1": [m160.CAPTIONS["prayer-kneeling-after-acl-1"].ar, m160.CAPTIONS["prayer-kneeling-after-acl-1"].en] }),
      Object.values(pBefore).flat().map((i: any) => [i.key, i.search])]);
  const pStamp = async () => (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [pCards])).rows
    .map((r) => [r.code, r.t]);
  const pStamps = await pStamp();
  await q(m160.sql);
  same("ظ.٣ **والإعادةُ لا تفعل شيئاً** — لا وصفَ ولا وقتَ تعديل", [await pImagesOf(), await pStamp()], [pAfter, pStamps]);
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', to_jsonb($1::text)) WHERE code = 'prayer-deep-flexion-meniscus'`,
    [m158.EXERCISES.find((e) => e.code === "prayer-deep-flexion-meniscus")!.images[0].ar]);
  await q(m160.sql);
  same("ظ.٤ **وحين يعود الوصفُ كما زرعه ١٥٨ يكتب الترحيلُ الجديدَ**",
    pCapOf(await pImagesOf())["prayer-deep-flexion-meniscus-1"],
    [m160.CAPTIONS["prayer-deep-flexion-meniscus-1"].ar, m160.CAPTIONS["prayer-deep-flexion-meniscus-1"].en]);

  // ══ ع. وصفُ صورة «الاستناد» بعد تبديلها — مصدرُها الأوّل (أكسفورد) يمنع إعادةَ النشر (ترحيل ١٦٤، §4.ev) — بقاعدة ١٦٠ نفسِها ══
  console.log("\n── ع. وصفُ صورةٍ بُدّلت لأنّ مصدرَها يمنع النشر ──");
  const wCode = "wrist-weight-bearing-progression";
  const wSeed = m162.EXERCISES.find((e) => e.code === wCode)!;
  const wCap = m164.CAPTIONS["wrist-weight-bearing-progression-1"];
  const wBody = exerciseBody({ ...wSeed, images: wSeed.images.map((i) => ({ ...i, ...wCap })) });
  const wParsed = parseExerciseBody(wBody);
  const hSeed = m152.EXERCISES.find((e) => e.code === "forearm-rotation-hammer")!;
  const hCap = m164.CAPTIONS["forearm-rotation-hammer-1"];
  const hParsed = parseExerciseBody(exerciseBody({ ...hSeed, images: hSeed.images.map((i) => ({ ...i, ...hCap })) }));
  same("ع.١ **الوصفُ الجديد يقبله المحرّرُ كما هو**، والترحيلُ يمسّ البطاقتين وحدهما (المطرقةُ من ١٥٢ والاستنادُ من ١٦٢)",
    [Object.keys(m164.CAPTIONS).sort(), m164.SOURCES.filter((e) => e.images.some((i) => m164.CAPTIONS[i.key])).map((e) => e.code).sort(),
      typeof wParsed === "string" ? wParsed : [wParsed.images[0].captionAr, wParsed.images[0].captionEn],
      typeof hParsed === "string" ? hParsed : [hParsed.images[0].captionAr, hParsed.images[0].captionEn]],
    [["forearm-rotation-hammer-1", "wrist-weight-bearing-progression-1"], ["forearm-rotation-hammer", wCode], [wCap.ar, wCap.en], [hCap.ar, hCap.en]]);
  const wImages = async () => (await q(`SELECT images FROM physio_exercises WHERE code = $1`, [wCode])).rows[0]?.images;
  const wStamp = async () => (await q(`SELECT updated_at::text AS t FROM physio_exercises WHERE code = $1`, [wCode])).rows[0]?.t;
  await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
    [JSON.stringify(wSeed.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search }))), wCode]);
  await q(m164.sql);
  const wAfter = await wImages();
  same("ع.٢ **يتغيّر الوصفُ كما صارت الصورة**، ورمزُها وكلماتُ بحثها كما هي",
    [wAfter?.[0]?.captionAr, wAfter?.[0]?.captionEn, wAfter?.[0]?.key, wAfter?.[0]?.search], [wCap.ar, wCap.en, "wrist-weight-bearing-progression-1", wSeed.images[0].search]);
  const wT = await wStamp();
  await q(m164.sql);
  same("ع.٣ **والإعادةُ لا تفعل شيئاً** — لا وصفَ ولا وقتَ تعديل", [await wImages(), await wStamp()], [wAfter, wT]);
  await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
    [JSON.stringify(wSeed.images.map((i) => ({ key: i.key, captionAr: "وصفُ سليم", captionEn: i.en, search: i.search }))), wCode]);
  await q(m164.sql);
  same("ع.٤ **ووصفٌ عدّله المشرفُ يبقى**", (await wImages())?.[0]?.captionAr, "وصفُ سليم");

  // ══ غ. الصورتان تعودان كما كانتا بقرار المالك — ووصفُهما معهما (ترحيل ١٦٥، §4.ew) — بقاعدة ١٦٠ نفسِها ══
  console.log("\n── غ. الصورتان تعودان ووصفُهما ──");
  const gCards = m165.SOURCES.filter((e) => e.images.some((i) => m165.KEYS.includes(i.key)));
  const gSet = async (withCaps: boolean, overrideAr?: string) => {
    for (const e of gCards) {
      await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`, [JSON.stringify(e.images.map((i) => {
        const c = withCaps && m164.CAPTIONS[i.key] ? m164.CAPTIONS[i.key] : { ar: i.ar, en: i.en };
        return { key: i.key, captionAr: overrideAr ?? c.ar, captionEn: c.en, search: i.search };
      })), e.code]);
    }
  };
  const gCaps = async () => Object.fromEntries((await q(`SELECT code, images->0->>'captionAr' AS ar, images->0->>'search' AS s FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`,
    [gCards.map((e) => e.code)])).rows.map((r) => [r.code, [r.ar, r.s]]));
  const gOriginal = Object.fromEntries([...gCards].sort((a, b) => a.code.localeCompare(b.code)).map((e) => [e.code, [e.images[0].ar, e.images[0].search]]));
  await gSet(true);
  await q(m165.sql);
  same("غ.١ **ما كتبه ١٦٤ يعود كما زرعه ترحيلا البطاقتين** (المطرقةُ من ١٥٢ والاستنادُ من ١٦٢)، وكلماتُ البحث كما هي",
    [[...m165.KEYS].sort(), gCards.map((e) => e.code).sort(), await gCaps()], [["forearm-rotation-hammer-1", "wrist-weight-bearing-progression-1"], ["forearm-rotation-hammer", wCode], gOriginal]);
  const gT = (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [gCards.map((e) => e.code)])).rows;
  await q(m165.sql);
  same("غ.٢ **والإعادةُ لا تفعل شيئاً**", [await gCaps(), (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [gCards.map((e) => e.code)])).rows], [gOriginal, gT]);
  await gSet(true, "وصفُ سليم");
  await q(m165.sql);
  same("غ.٣ **ووصفٌ عدّله المشرفُ بعد ١٦٤ يبقى**", Object.values(await gCaps()).map((v: any) => v[0]), ["وصفُ سليم", "وصفُ سليم"]);

  // ══ ف. وصفُ الصور الثلاث الأخيرة كما وصلت (ترحيل ١٨٥ — اثنتان من Drive المالك والثالثةُ كوّنها المساعد) — بقاعدة ١٦٠ نفسِها ══
  console.log("\n── ف. وصفُ الصور الثلاث الأخيرة كما وصلت ──");
  const fCapKeys = Object.keys(m185.CAPTIONS);
  const fSrc = m185.SOURCES.filter((e) => e.images.some((i) => m185.CAPTIONS[i.key]));
  const fCards = fSrc.map((e) => e.code);
  const fImagesOf = async () => Object.fromEntries((await q(`SELECT code, images FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [fCards])).rows
    .map((r) => [r.code, r.images]));
  const fCapOf = (imgs: Record<string, any[]>) => sorted(Object.fromEntries(Object.values(imgs).flat().filter((i) => fCapKeys.includes(i.key)).map((i) => [i.key, [i.captionAr, i.captionEn]])));
  const fCapIssues = fSrc.flatMap((e) => {
    const body = exerciseBody({ ...e, images: e.images.map((i) => (m185.CAPTIONS[i.key] ? { ...i, ...m185.CAPTIONS[i.key] } : i)) });
    const r = parseExerciseBody(body);
    if (typeof r === "string") return [`${e.code}: ${r}`];
    return r.images.some((im, i) => im.captionAr !== body.images[i].captionAr || im.captionEn !== body.images[i].captionEn) ? [`${e.code}.images قُصّت`] : [];
  });
  same("ف.١ **الوصفُ الجديد يقبله المحرّرُ كما هو** — لثلاث بطاقاتٍ من ثلاثة بروتوكولات (النفقُ الرسغي وكسرُ الكعبرة والكفّة)، وصورُها الثلاث مسجَّلة",
    [[...fCapKeys].sort(), [...fCards].sort(), fCapIssues, fCapKeys.filter((k) => !EXERCISE_IMAGE_FILES[k])],
    [["neutral-wrist-tasks-1", "rcr-wudu-with-sling-1", "towel-wring-1"], ["neutral-wrist-tasks", "rcr-wudu-with-sling", "towel-wring"], [], []]);
  //  من الوصف كما زرعته ترحيلاتُها — والقالبُ قد يحمل ١٨٥ مطبَّقاً.
  for (const e of fSrc) {
    await q(`UPDATE physio_exercises SET images = $1::jsonb WHERE code = $2`,
      [JSON.stringify(e.images.map((i) => ({ key: i.key, captionAr: i.ar, captionEn: i.en, search: i.search }))), e.code]);
  }
  const fBefore = await fImagesOf();
  //  سليمٌ عدّل وصفَ «عصر المنشفة» قبل الترحيل — يبقى وصفُه.
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', '"وصفُ سليم"') WHERE code = 'towel-wring'`);
  await q(m185.sql);
  const fAfter = await fImagesOf();
  same("ف.٢ **يتغيّر وصفُ «الرسغ المستقيم» و«الوضوء مع المعلاق» كما وصلتا، ووصفٌ عدّله المشرفُ يبقى**، ورموزُها وكلماتُ بحثها كما هي",
    [fCapOf(fAfter), Object.values(fAfter).flat().map((i: any) => [i.key, i.search])],
    [sorted({ "neutral-wrist-tasks-1": [m185.CAPTIONS["neutral-wrist-tasks-1"].ar, m185.CAPTIONS["neutral-wrist-tasks-1"].en],
      "rcr-wudu-with-sling-1": [m185.CAPTIONS["rcr-wudu-with-sling-1"].ar, m185.CAPTIONS["rcr-wudu-with-sling-1"].en],
      "towel-wring-1": ["وصفُ سليم", fBefore["towel-wring"][0].captionEn] }),
      Object.values(fBefore).flat().map((i: any) => [i.key, i.search])]);
  const fStamp = async () => (await q(`SELECT code, updated_at::text AS t FROM physio_exercises WHERE code = ANY($1::text[]) ORDER BY code`, [fCards])).rows
    .map((r) => [r.code, r.t]);
  const fStamps = await fStamp();
  await q(m185.sql);
  same("ف.٣ **والإعادةُ لا تفعل شيئاً** — لا وصفَ ولا وقتَ تعديل", [await fImagesOf(), await fStamp()], [fAfter, fStamps]);
  await q(`UPDATE physio_exercises SET images = jsonb_set(images, '{0,captionAr}', to_jsonb($1::text)) WHERE code = 'towel-wring'`,
    [m162.EXERCISES.find((e) => e.code === "towel-wring")!.images[0].ar]);
  await q(m185.sql);
  same("ف.٤ **وحين يعود الوصفُ كما زرعه ١٦٢ يكتب الترحيلُ الجديدَ**",
    fCapOf(await fImagesOf())["towel-wring-1"],
    [m185.CAPTIONS["towel-wring-1"].ar, m185.CAPTIONS["towel-wring-1"].en]);

  // ══ ك. المراجعُ التي قصّها حفظٌ سابق عند ثلاثين تعود من سجلّ التدقيق (ترحيل ١٨٦، §4.fp) ══
  console.log("\n── ك. المراجعُ المقصوصة تعود ──");
  const kRefs = async (code: string) => (await q(`SELECT "references" AS r FROM physio_protocols WHERE code = $1`, [code])).rows[0].r as any[];
  const kRow = async (code: string) => (await q(`SELECT to_jsonb(p) AS j, p.id FROM physio_protocols p WHERE code = $1`, [code])).rows[0];
  const K_CUT = "whiplash-adult", K_WHOLE = "multiple-sclerosis-adult", K_CHOSEN = "rotator-cuff-repair-adult";
  const kPristine: Record<string, any[]> = {};
  for (const c of [K_CUT, K_WHOLE, K_CHOSEN]) kPristine[c] = await kRefs(c);
  const kAudit = async (code: string, oldRefs: any[], newRefs: any[], at: string) => {
    const r = await kRow(code);
    await q(`INSERT INTO audit_log (entity_type, entity_id, action, user_id, user_name, old_values, new_values, created_at)
             VALUES ('physio_protocol', $1, 'update', $2, 'سليم', $3, $4, $5::timestamp)`,
      [r.id, SUP, JSON.stringify({ ...r.j, references: oldRefs }), JSON.stringify({ ...r.j, references: newRefs }), at]);
  };
  const kSet = async (code: string, refs: any[]) =>
    q(`UPDATE physio_protocols SET "references" = $1::jsonb, updated_by = $2, updated_by_name = 'سليم' WHERE code = $3`, [JSON.stringify(refs), SUP, code]);
  //  (١) الرقبةُ الارتجاجية: حفظٌ قديمٌ قصّ ١٨٠ إلى ثلاثين — وسليم عدّل الأوّلَ ونقل الحادي والثلاثين مكانَ الثاني — ثمّ حفظٌ ثانٍ بثلاثين.
  const cutFull = kPristine[K_CUT];
  const cut30 = [{ ...cutFull[0], title: "مرجعٌ عدّله سليم" }, cutFull[30], ...cutFull.slice(2, 30)];
  await kAudit(K_CUT, cutFull, cut30, "2026-10-24 10:00:00");
  await kAudit(K_CUT, cut30, cut30, "2026-10-24 11:00:00");
  await kSet(K_CUT, cut30);
  //  (٢) التصلّبُ اللويحيّ: حُفظ بعد الإصلاح بمراجعه كلّها — لا قصّ.
  await kAudit(K_WHOLE, kPristine[K_WHOLE], kPristine[K_WHOLE], "2026-10-24 12:00:00");
  await kSet(K_WHOLE, kPristine[K_WHOLE]);
  //  (٣) الكفّة: سليم أبقى خمسةً وعشرين مرجعاً بقراره — ليس قصّاً.
  const chosen = kPristine[K_CHOSEN].slice(0, 25);
  await kAudit(K_CHOSEN, kPristine[K_CHOSEN], chosen, "2026-10-24 13:00:00");
  await kSet(K_CHOSEN, chosen);
  const kAudits = async () => Number((await q(`SELECT count(*)::int AS n FROM audit_log WHERE user_name = 'ترحيل ١٨٦'`)).rows[0].n);
  const kA0 = await kAudits();
  await q(m186.sql);
  const restored = await kRefs(K_CUT);
  const expected = [...cut30, ...cutFull.slice(31)];
  //  الثاني استبدله سليم بالحادي والثلاثين — فيعود ١٧٩: ثلاثونه ثمّ ما بعد الحادي والثلاثين، ولا يتكرّر المنقول.
  same("ك.١ **مراجعُ الحفظ القاصّ تعود خلف ما حفظه المشرف**: ١٧٩ مرجعاً من ١٨٠، وتعديلُه في الثلاثين الأولى باقٍ، ولا مرجعَ مكرّر، وسطرُ تدقيقٍ واحد",
    [restored.length, restored[0].title, JSON.stringify(restored) === JSON.stringify(expected),
      new Set(restored.map((r) => r.title.toLowerCase())).size, (await kAudits()) - kA0],
    [cutFull.length - 1, "مرجعٌ عدّله سليم", true, cutFull.length - 1, 1]);
  same("ك.٢ **وما لم يُقصّ لا يُمسّ**: المحفوظُ كاملاً كما هو، والخمسةُ والعشرون التي اختارها المشرفُ كما هي",
    [JSON.stringify(await kRefs(K_WHOLE)) === JSON.stringify(kPristine[K_WHOLE]), (await kRefs(K_CHOSEN)).length], [true, 25]);
  await q(m186.sql);
  same("ك.٣ **والإعادةُ لا تفعل شيئاً** — لا مرجعَ ولا سطرَ تدقيق", [JSON.stringify(await kRefs(K_CUT)) === JSON.stringify(expected), (await kAudits()) - kA0], [true, 1]);
  for (const c of [K_CUT, K_WHOLE, K_CHOSEN]) {
    await q(`UPDATE physio_protocols SET "references" = $1::jsonb, updated_by = NULL WHERE code = $2`, [JSON.stringify(kPristine[c]), c]);
  }
  await q(`DELETE FROM audit_log WHERE user_name IN ('سليم', 'ترحيل ١٨٦') AND entity_type = 'physio_protocol' AND created_at >= '2026-10-24' AND (user_id = $1 OR user_id IS NULL)`, [SUP]);

  // ══ ب. من الأبواب الحقيقية ══
  const S = {
    sup: hdr({ userId: SUP, displayName: "سليم", role: "branch_manager", branchId: B1, isAdmin: false, permissions: { canSupervisePhysio: true } }),
    spec: hdr({ userId: SPEC, displayName: "مصطفى", role: "physio_specialist", branchId: B1, isAdmin: false, permissions: {} }),
  };
  const app = express();
  //  §4.fp — **حدُّ الإنتاج نفسُه** (`installJsonParsers`)، لا حدٌّ يكتبه الاختبار: كان هنا ٥ ميغابايت فلم يُرَ أنّ الإنتاجَ يردّ ما فوق ١٠٠ كيلوبايت.
  installJsonParsers(app);
  app.use((req: any, _res, next) => {
    const h = req.get("x-test-session");
    if (h) {
      try { req.session = { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")), destroy: (cb: () => void) => cb() }; }
      catch { /* ignore */ }
    }
    next();
  });
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise<void>((r) => httpServer.once("listening", () => r()));
  const call = async (method: string, path: string, session: string, body?: unknown) => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { "content-type": "application/json", "x-test-session": session },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: any = null;
    try { json = await r.json(); } catch { /* */ }
    return { status: r.status, json };
  };
  await q(`INSERT INTO physio_device_branches (device_id, branch_id, available) SELECT id, $1, true FROM devices`, [B1]);

  try {
    console.log("\n── ب. من الأبواب الحقيقية ──");
    const page = await call("GET", `/api/physio/protocols/${a0.id}`, S.spec);
    const ph1 = page.json?.phases?.[0];
    same("ب.١ **صفحةُ البروتوكول**: ١٢ جلسة، والمراحلُ بنطاقاتها، وأوّلُها يبدأ بالتنفّس ثمّ «النهوض من السرير بالتدحرج»، والحرارةُ «مساعد» مكتوباً",
      [page.status, page.json?.totalSessions, (page.json?.phases ?? []).map((p: any) => [p.sessionFrom, p.sessionTo]),
        (ph1?.exercises ?? []).slice(0, 2).map((x: any) => x.exercise?.code),
        (page.json?.devices ?? []).filter((d: any) => d.code === "hot_pack").map((d: any) => [d.centreUse, d.centreUseSet])],
      [200, 12, [[1, 4], [5, 9], [10, 12]], ["diaphragmatic-breathing", "log-roll"], [["adjunct", true]]]);
    const brief = await call("GET", `/api/physio/protocols/${a0.id}/brief?lang=ar`, S.spec);
    const bp = brief.json?.protocol;
    same("ب.٢ **وموجزُ المساعد** يحمل العددَ والمراحلَ الثلاث بتمارينها وجرعتها، والمراجعَ الاثنتي عشرة",
      [brief.status, bp?.dose?.totalSessions, (bp?.phases ?? []).map((p: any) => p.exercises.length), bp?.references?.length,
        (bp?.phases?.[1]?.exercises ?? []).some((x: any) => x.exercise === "رفع القدم بالتناوب مع شدّ البطن في الاستلقاء" && /تكرار/.test(x.dose))],
      [200, 12, P.phases.map((ph) => ph.exercises.length), 12, true]);
    const pt = await mkPatient("سعد");
    const created = await call("POST", `/api/patients/${pt}/physio-plans`, S.spec, { protocolId: a0.id });
    const plan = (await call("GET", `/api/physio/plans/${created.json?.id}`, S.spec)).json;
    same("ب.٣ **والخطّةُ الجديدة عليه تنسخ مراحلَه بنطاقاتها وعددَه، وتأخذ الأساسيَّ وحده** — والمساعدُ يؤشّره الأخصائيُّ لمريضه",
      [created.status, plan?.totalSessions, plan?.sessionsPerWeek, (plan?.phases ?? []).map((p: any) => [p.sessionFrom, p.sessionTo, p.exercises.length]),
        (plan?.devices ?? []).map((d: any) => d.code), (plan?.protocolAdjuncts ?? []).length],
      [200, 12, 6, P.phases.map((ph) => [ph.sessionFrom, ph.sessionTo, ph.exercises.length]), ["exercise"], P.devices.filter((d) => d.centreUse === "adjunct").length]);
    const missing = await call("GET", "/api/physio/exercises/missing-images", S.sup);
    const keys = (Array.isArray(missing.json) ? missing.json : []).map((m: any) => m.key);
    //  ما وصل ملفُّه (`shared/physio_exercise_media.ts`) يُعرض ويخرج من القائمة، وما لم يصل فيها بكلمات بحثه — منها يبحث المالك.
    const misplaced = CONTENT.flatMap((c) => c.EXERCISES.flatMap((e) => e.images.map((i) => i.key)))
      .filter((k) => Boolean(EXERCISE_IMAGE_FILES[k]) === keys.includes(k));
    const acuteKeys = m124.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والدفعةُ الخامسة (٢٠٢٦-١٠-١٢) أكملت كلَّ المطلوب حتى العاشر إلّا اثنتين لا تُظهران بطاقتَيهما (§4.dv التكملة)، ثمّ وصلت «نقلُ الوزن واقفاً»
    //  ثانيةً أمام طاولة (التكملة ٢)، ثمّ «الدرجُ جلوساً» جلوساً على الدرجة (التكملة ٣) — **فلا صورةَ مطلوبة**.
    //  ووصلت «Y منبطحاً» للثالث، و«القرفصاءُ الجزئية» و«الدرّاجة» للرابع بعد ردّ نسخها الأولى (§4.dh · §4.di).
    const neckKeys = m125.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const kneeKeys = m126.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والخامسُ (الكتف): اثنتا عشرةَ بطاقةً جديدة بصورةٍ لكلٍّ منها — وبطاقاتُ الرقبة الأربع التي يستعملها بصورها هي، فلا تُطلب ثانيةً (§4.dk).
    const shoulderKeys = m128.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسادسُ (الجلطة تحت الحادّة): أربعَ عشرةَ بطاقةً جديدة بصورةٍ لكلٍّ منها — والخمسُ المعادة (الجلوسُ والقيام، الجسر، صعودُ الدرجة،
    //  رفعُ الكعبين، الدرّاجة) بصورها هي (§4.dl).
    const strokeKeys = m129.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسابعُ (التواءُ الكاحل): تسعُ خاناتٍ، و«توازنُ الكاحل» بصورة «الوقوف على ساقٍ واحدة» منسوخةً باسم رمزها (§4.dm).
    const ankleKeys = m130.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثامنُ (المشيُ بالطرف الصناعيّ): إحدى عشرةَ بطاقةً جديدة بخمسَ عشرةَ صورة — والستُّ المعادة بصورها هي (§4.dt).
    const gaitKeys = m135.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والتاسعُ (ما قبل الطرف السفليّ): إحدى عشرةَ بطاقةً جديدة باثنتي عشرةَ صورة — والإحدى عشرةَ المعادة بصورها هي (§4.du).
    const preKeys = m136.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والعاشرُ (بترُ الطرف العلويّ): ثماني عشرةَ بطاقةً جديدة بصورةٍ لكلٍّ منها — والثماني المعادة بصورها هي (§4.dv).
    const ulKeys = m137.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والحادي عشرَ (ما بعد استبدال الركبة): اثنتا عشرةَ بطاقةً جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها** (٢٠٢٦-١٠-١٣، §4.dx التكملة)؛
    //  والعشرون المعادة بصورها هي.
    const tkaKeys = m138.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثاني عشرَ (ما بعد استبدال الورك): ثلاثَ عشرةَ بطاقةً جديدة بصورةٍ لكلٍّ منها — الدرجُ والسيارة بصورتَي بطاقتَي الركبة منسوختين، **والإحدى عشرةَ
    //  الباقية وصلت** (٢٠٢٦-١٠-١٣، §4.dz التكملة)؛ والثماني عشرةَ المعادة بصورها هي.
    const thaKeys = m140.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثالثَ عشرَ (ألمُ الكعب): ستُّ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها** (٢٠٢٦-١٠-١٤، §4.eb التكملة)؛ والسبعُ المعادة بصورها هي.
    const heelKeys = m143.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والرابعَ عشرَ (عِرقُ النسا): خمسُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت أربعٌ** (٢٠٢٦-١٠-١٤، §4.ec التكملة: «الانبطاح على المرفقين» من صورةٍ
    //  مسجَّلة، وثلاثٌ بحث عنها المساعد)، **و«الركوع بثني الركبتين» أرسلها المالكُ** (٢٠٢٦-١٠-١٩، ترحيل ١٦٠)؛ والأربعَ عشرةَ المعادة بصورها هي.
    const sciaticaKeys = m145.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والخامسَ عشرَ (الكتفُ المتجمّد): ستُّ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٤، بحث عنها المساعد على الويب، §4.eg)؛
    //  والأربعَ عشرةَ المعادة بصورها هي.
    const frozenKeys = m149.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسادسَ عشرَ (الاعتلالُ الجذريّ العنقيّ): ستُّ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٧، بحث عنها المساعد على الويب، §4.ei)؛
    //  والمعادةُ بصورها هي.
    const cervKeys = m151.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسابعَ عشرَ (مرفقُ التنس): خمسُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٧، بحث عنها المساعد على الويب، §4.ej)؛
    //  والمعادةُ بصورها هي.
    //  وصورتا المطرقة بُدّلت إحداهما وأُزيلت الأخرى ٢٠٢٦-١٠-٢٠ لشروط مصدرَيهما (§4.ev)، **ثمّ عادتا كما كانتا بقرار المالك في اليوم نفسه** (§4.ew).
    const elbowKeys = m152.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثامنَ عشرَ (تضيّقُ القناة القطنية): أربعُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٧، بحث عنها المساعد على الويب، §4.ek)؛
    //  والمعادةُ بصورها هي.
    const lssKeys = m153.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والتاسعَ عشرَ (ألمُ الرضفة الفخذيّ): خمسُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٧، بحث عنها المساعد على الويب، §4.en)؛
    //  والمعادةُ بصورها هي.
    //  وصورةُ «القرفصاء على ساقٍ إلى الكرسيّ» أُزيلت ٢٠٢٦-١٠-٢٠ لشروط منشورها (§4.ev)، **ثمّ عادت بقرار المالك في اليوم نفسه** (§4.ew).
    const pfpKeys = m155.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والعشرون (خشونةُ الورك): خمسُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٨، بحث عنها المساعد على الويب، §4.eo)؛
    //  والمعادةُ بصورها هي.
    const hoaKeys = m156.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والحادي والعشرون (الجلطةُ المزمنة): ستُّ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت كلُّها مع ترحيلها** (٢٠٢٦-١٠-١٨، بحث عنها المساعد، §4.ep)؛
    //  والمعادةُ بصورها هي.
    const chronicStrokeKeys = m157.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثاني والعشرون (إصاباتُ الغضروف الهلاليّ): ستُّ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت خمسٌ مع ترحيلها** (٢٠٢٦-١٠-١٨، بحث عنها المساعد، §4.eq)،
    //  **و«الصلاة مع الغضروف» أرسلها المالكُ** (٢٠٢٦-١٠-١٩، ترحيل ١٦٠)؛ والمعادةُ بصورها هي. والمفصَّلُ القادم يُضيف خاناته هنا.
    const meniscalKeys = m158.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثالثُ والعشرون (ما بعد إعادة بناء الرباط الصليبيّ): ثماني بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت سبعٌ مع ترحيلها** (٢٠٢٦-١٠-١٩، بحث عنها المساعد، §4.er)،
    //  **و«الصلاة والركوع بعد الرباط» أرسلها المالكُ** (٢٠٢٦-١٠-١٩، ترحيل ١٦٠)؛ والمعادةُ بصورها هي.
    const aclKeys = m159.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والرابعُ والعشرون (متلازمةُ النفق الرسغي): خمسُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت أربعٌ مع ترحيلها** (بحث عنها المساعد ورآها)، **و«الرسغ المستقيم في العمل والبيت والصلاة» في «الصور المطلوبة»** (لا صورةَ بترخيصٍ مقبول تُظهر الرسغَ مستقيماً) (٢٠٢٦-١٠-١٩، §4.et)؛ والمعادةُ بصورها هي.
    const ctsKeys = m161.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والخامسُ والعشرون (ما بعد كسر الكعبرة البعيد): ثماني بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت سبعٌ مع ترحيلها** (ستٌّ من منشورات مستشفياتٍ بريطانية، وصندوقُ المرآة بملفّه المسجَّل — §4.eu)،
    //  **و«عصر المنشفة» في «الصور المطلوبة»** (لا صورةَ بترخيصٍ مقبول)؛ والمعادةُ بصورها هي.
    const drfKeys = m162.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسادسُ والعشرون (شللُ العصب الوجهيّ): سبعُ بطاقاتٍ جديدة في منطقة «الوجه» بصورةٍ لكلٍّ منها — **وصلت السبعُ مع ترحيلها** (بحث عنها المساعد ورآها)؛ والمعادةُ بصورتها هي (§4.ev).
    const bellKeys = m163.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسابعُ والعشرون (الشللُ الدماغيّ عند الأطفال): تسعُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت التسعُ مع ترحيلها** (بحث عنها المساعد ورآها — §4.ew)؛ والمعادةُ بصورها هي.
    const cpKeys = m166.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثامنُ والعشرون (إصابةُ الحبل الشوكي): عشرُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت العشرُ مع ترحيلها** (بحث عنها المساعد ورآها — §4.ex)؛ والمعادةُ بصورها هي.
    const sciKeys = m167.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والتاسعُ والعشرون (هشاشةُ العظام والوقايةُ من السقوط): تسعُ بطاقاتٍ جديدة بصورةٍ لكلٍّ منها — **وصلت التسعُ مع ترحيلها** (بحث عنها المساعد ورآها — §4.ey)؛ والمعادةُ بصورها هي.
    const osteoKeys = m168.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثلاثون (التهابُ المفاصل الروماتويدي) والحادي والثلاثون (الجنفُ عند المراهقين) والثاني والثلاثون (الوذمةُ اللمفية): عشرُ بطاقاتٍ جديدة لكلٍّ منها بصورةٍ لكلّ بطاقة —
    //  بحث عنها المساعد ورآها (§4.ez · §4.fa · §4.fb)؛ والمعادةُ بصورها هي.
    const raKeys = m169.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const scolKeys = m170.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const lymphKeys = m171.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثالثُ والثلاثون (الألمُ العضليّ الليفيّ) والرابعُ والثلاثون (التهابُ الفقار المحوريّ) والخامسُ والثلاثون (باركنسون): تسعُ بطاقاتٍ جديدة للأوّل وعشرٌ لكلٍّ من الآخرَين بصورةٍ لكلّ بطاقة —
    //  بحث عنها المساعد ورآها (§4.fc · §4.fd · §4.fe)؛ والمعادةُ بصورها هي.
    const fmKeys = m172.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const axspaKeys = m173.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const pdKeys = m174.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والسادسُ والثلاثون (الصعرُ الخلقيّ) والسابعُ والثلاثون (شللُ الضفيرة العضدية الولاديّ) والثامنُ والثلاثون (التهابُ المفاصل اليفعيّ): تسعُ بطاقاتٍ للأوّل وعشرٌ لكلٍّ من الآخرَين بصورةٍ لكلّ بطاقة —
    //  بحث عنها المساعد ورآها (§4.ff · §4.fg · §4.fh)؛ والمعادةُ بصورها هي.
    const cmtKeys = m175.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const bpbiKeys = m176.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const jiaKeys = m177.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والتاسعُ والثلاثون (ما بعد إصلاح الكفّة المدوّرة) والأربعون (الكتفُ التكلّسيّ) والحادي والأربعون (وترُ العرقوب): ثماني بطاقاتٍ وسبعٌ وتسعٌ بصورةٍ لكلّ بطاقة —
    //  بحث عنها المساعد ورآها (§4.fi · §4.fj · §4.fk)؛ والمعادةُ بصورها هي.
    const rcrKeys = m178.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const calcKeys = m179.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const achKeys = m180.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    //  والثاني والأربعون (خشونةُ مفاصل اليد) والثالثُ والأربعون (الرقبةُ الارتجاجية) والرابعُ والأربعون (التصلّبُ اللويحيّ المتعدّد): عشرُ بطاقاتٍ وعشرٌ وتسعٌ —
    //  بحث عنها المساعد ورآها (§4.fm · §4.fn · §4.fo)؛ والمعادةُ بصورها هي.
    const handoaKeys = m182.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const wadKeys = m183.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const msKeys = m184.EXERCISES.flatMap((e) => e.images.map((i) => i.key));
    const notYet = (ks: string[]) => ks.filter((k) => !EXERCISE_IMAGE_FILES[k]);
    same("ب.٤ **وصورُ كلّ بروتوكولٍ مفصَّل في مكانها**: ما وصل ملفُّه خارجَ «الصور المطلوبة» وما لم يصل فيها — **وصلت كلُّها من الثاني إلى الثالثَ عشرَ، والخمسُ للرابعَ عشرَ، والستُّ للخامسَ عشرَ وللسادسَ عشرَ، والخمسُ للسابعَ عشرَ، والأربعُ للثامنَ عشرَ، والخمسُ للتاسعَ عشرَ وللعشرين، والستُّ للحادي والعشرين وللثاني والعشرين، والثماني للثالث والعشرين** (صورُ الصلاة الثلاث أرسلها المالكُ، ترحيل ١٦٠)، **والخمسُ للرابع والعشرين، والثماني للخامس والعشرين، والسبعُ للسادس والعشرين، والتسعُ للسابع والعشرين، والعشرُ للثامن والعشرين، والتسعُ للتاسع والعشرين، والعشرُ للثلاثين وللحادي والثلاثين وللثاني والثلاثين، والتسعُ للثالث والثلاثين، والعشرُ للرابع والثلاثين وللخامس والثلاثين، والتسعُ للسادس والثلاثين، والعشرُ للسابع والثلاثين وللثامن والثلاثين، والثماني للتاسع والثلاثين، والسبعُ للأربعين، والتسعُ للحادي والأربعين، والعشرُ للثاني والأربعين وللثالث والأربعين، والتسعُ للرابع والأربعين — و«الصور المطلوبة» فارغةٌ للبروتوكولات كلّها** (اثنتان من Drive المالك والثالثةُ كوّنها المساعد، ترحيل ١٨٥)",
      [missing.status, misplaced, acuteKeys.length, notYet(acuteKeys), neckKeys.length, notYet(neckKeys), kneeKeys.length, notYet(kneeKeys),
        shoulderKeys.length, notYet(shoulderKeys), strokeKeys.length, notYet(strokeKeys), ankleKeys.length, notYet(ankleKeys),
        gaitKeys.length, notYet(gaitKeys), preKeys.length, notYet(preKeys), ulKeys.length, notYet(ulKeys), tkaKeys.length, notYet(tkaKeys), thaKeys.length, notYet(thaKeys), heelKeys.length, notYet(heelKeys),
        sciaticaKeys.length, notYet(sciaticaKeys), frozenKeys.length, notYet(frozenKeys), cervKeys.length, notYet(cervKeys), elbowKeys.length, notYet(elbowKeys), lssKeys.length, notYet(lssKeys), pfpKeys.length, notYet(pfpKeys), hoaKeys.length, notYet(hoaKeys), chronicStrokeKeys.length, notYet(chronicStrokeKeys), meniscalKeys.length, notYet(meniscalKeys), aclKeys.length, notYet(aclKeys), ctsKeys.length, notYet(ctsKeys), drfKeys.length, notYet(drfKeys), bellKeys.length, notYet(bellKeys), cpKeys.length, notYet(cpKeys), sciKeys.length, notYet(sciKeys), osteoKeys.length, notYet(osteoKeys), raKeys.length, notYet(raKeys), scolKeys.length, notYet(scolKeys), lymphKeys.length, notYet(lymphKeys), fmKeys.length, notYet(fmKeys), axspaKeys.length, notYet(axspaKeys), pdKeys.length, notYet(pdKeys), cmtKeys.length, notYet(cmtKeys), bpbiKeys.length, notYet(bpbiKeys), jiaKeys.length, notYet(jiaKeys), rcrKeys.length, notYet(rcrKeys), calcKeys.length, notYet(calcKeys), achKeys.length, notYet(achKeys), handoaKeys.length, notYet(handoaKeys), wadKeys.length, notYet(wadKeys), msKeys.length, notYet(msKeys), [...keys].sort()],
      [200, [], 6, [], 17, [], 14, [], 12, [], 14, [], 9, [], 15, [], 12, [], 18, [], 12, [], 13, [], 6, [], 5, [], 6, [], 6, [], 5, [], 4, [], 5, [], 5, [], 6, [], 6, [], 8, [], 5, [], 8, [], 7, [], 9, [], 10, [], 9, [], 10, [], 10, [], 10, [], 9, [], 10, [], 10, [], 9, [], 10, [], 10, [], 8, [], 7, [], 9, [], 10, [], 10, [], 9, [], []]);
    for (const c of CONTENT.slice(CONTENT.findIndex((x) => x.name === m124.name) + 1)) {
      const tag = c.name.slice(0, 3);
      const P = c.PROTOCOL;
      const id = Number((await proto(P.code)).id);
      const pg = await call("GET", `/api/physio/protocols/${id}`, S.spec);
      const made = await call("POST", `/api/patients/${await mkPatient(`باب ${tag}`)}/physio-plans`, S.spec, { protocolId: id });
      const pl = (await call("GET", `/api/physio/plans/${made.json?.id}`, S.spec)).json;
      const shape = P.phases.map((ph) => [ph.sessionFrom, ph.sessionTo, ph.exercises.length]);
      same(`ب.٥/${tag} **ومن الأبواب**: صفحتُه بعدده ومراحله، والخطّةُ الجديدة عليه تنسخها وتأخذ الأساسيَّ وحده، والمساعدُ للاختيار`,
        [pg.status, pg.json?.totalSessions, (pg.json?.phases ?? []).map((x: any) => [x.sessionFrom, x.sessionTo, x.exercises?.length]),
          made.status, pl?.totalSessions, (pl?.phases ?? []).map((x: any) => [x.sessionFrom, x.sessionTo, x.exercises.length]),
          (pl?.devices ?? []).map((d: any) => d.code), (pl?.protocolAdjuncts ?? []).length],
        [200, P.totalSessions, shape, 200, P.totalSessions, shape,
          P.devices.filter((d) => d.centreUse === "core").map((d) => d.code), P.devices.filter((d) => d.centreUse === "adjunct").length]);
    }
    //  §4.fp — **من الباب الحقيقيّ بحدّ الإنتاج**: أكبرُ بروتوكولٍ كما ترسله نافذةُ التعديل (فوق ١٠٠ كيلوبايت) يُحفظ، ومراجعُه كلُّها تعود بحرفها؛
    //  وأكثرُ من الحدّ يُردّ برسالةٍ لا يُقصّ.
    const sizes: [number, number][] = [];
    const bodyOf = (d: any) => {
      const keys = ["code", "titleAr", "titleEn", "category", "ageGroup", ...TEXT6.flatMap((k) => [k, `${k}En`]), "sessionsPerWeek", "durationWeeks", "sessionMinutes", "totalSessions"];
      return { ...Object.fromEntries(keys.map((k) => [k, d[k] == null ? "" : String(d[k])])), references: d.references ?? [],
        devices: (d.devices ?? []).map((x: any) => ({ deviceId: x.deviceId, evidence: x.evidence, parameters: x.parameters, minutes: x.minutes, note: x.note,
          parametersEn: x.parametersEn ?? null, noteEn: x.noteEn ?? null, params: x.params ?? {}, centreUse: x.centreUse, everyDays: x.everyDays ?? null, times: x.times ?? null,
          //  §4.is — نافذةُ التعديل تعيد استعمالَ كلّ سطرٍ كما قرأته (`PhysioProtocols.tsx`).
          ...(x.variantKey ? { variantKey: x.variantKey, variantAr: x.variantAr ?? null, variantEn: x.variantEn ?? null } : {}) })) };
    };
    for (const r of (await q(`SELECT id FROM physio_protocols WHERE NOT is_archived`)).rows) {
      const d = (await call("GET", `/api/physio/protocols/${r.id}`, S.sup)).json;
      sizes.push([Buffer.byteLength(JSON.stringify(bodyOf(d))), Number(r.id)]);
    }
    sizes.sort((a, b) => b[0] - a[0]);
    const bigId = sizes[0][1];
    const before = (await call("GET", `/api/physio/protocols/${bigId}`, S.sup)).json;
    const put = await call("PUT", `/api/physio/protocols/${bigId}`, S.sup, bodyOf(before));
    const after = (await call("GET", `/api/physio/protocols/${bigId}`, S.sup)).json;
    same(`ب.٦ **أكبرُ بروتوكولٍ يُحفظ من نافذة التعديل بحدّ الإنتاج** (${before.code} — ${Math.round(sizes[0][0] / 1024)} كيلوبايت)، ومراجعُه الـ${before.references.length} تعود كلُّها بحرفها، والنصوصُ كما هي`,
      [sizes[0][0] > 100 * 1024, sizes.filter(([n]) => n > 100 * 1024).length > 1, put.status, after.references.length,
        JSON.stringify(after.references) === JSON.stringify(before.references), TEXT6.every((k) => after[k] === before[k] && after[`${k}En`] === before[`${k}En`])],
      [true, true, 200, before.references.length, true, true]);
    const tooMany = await call("PUT", `/api/physio/protocols/${bigId}`, S.sup,
      { ...bodyOf(after), references: Array.from({ length: REFERENCES_MAX + 1 }, (_, i) => ({ title: `مرجع ${i}`, org: null, year: null, url: null })) });
    same(`ب.٧ **وأكثرُ من ${REFERENCES_MAX} مرجعٍ يُردّ برسالة لا يُقصّ**، والمحفوظُ باقٍ`,
      [tooMany.status, tooMany.json?.error, (await call("GET", `/api/physio/protocols/${bigId}`, S.sup)).json?.references?.length],
      [400, `المراجعُ ${REFERENCES_MAX} على الأكثر`, before.references.length]);
    //  والنصُّ الطويلُ بعد ٨٠٠٠ حرف (الحدُّ القديم، وأطولُ المكتوب ٧٣٦٨) يُحفظ كاملاً — ثمّ يعود كما كان.
    const longSummary = `${before.summaryEn}\n${"More detail for the supervisor. ".repeat(250)}`.slice(0, 15000);
    const longPut = await call("PUT", `/api/physio/protocols/${bigId}`, S.sup, { ...bodyOf(after), summaryEn: longSummary });
    const longBack = (await call("GET", `/api/physio/protocols/${bigId}`, S.sup)).json?.summaryEn ?? "";
    await call("PUT", `/api/physio/protocols/${bigId}`, S.sup, bodyOf(after));
    same(`ب.٨ **ونصٌّ أطولُ من ٨٠٠٠ حرف يُحفظ كاملاً** (${longSummary.length} حرفاً — الحدُّ ${PROTOCOL_TEXT_MAX})`,
      [longPut.status, longBack.length, longBack === longSummary.trim()], [200, longSummary.trim().length, true]);

    // ══ ن. فصلُ أوضاع الجهاز — ترحيل ٢٣٣ (§4.is، جوابُ سليم ٣ «أ») ══
    console.log("\n── ن. سطرٌ لكلّ استعمال — ترحيل ٢٣٣ ──");
    //  القيدُ الفريد بالاستعمال (لا بالجهاز وحده) — بالاسم نفسِه على قاعدة `db:push` وقاعدة الترحيلات.
    const uqs = (await q(`SELECT conrelid::regclass::text AS t, pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE contype = 'u' AND conrelid::regclass::text IN ('physio_protocol_devices', 'physio_plan_devices', 'physio_plan_session_items') ORDER BY 1`)).rows;
    same("ن.٠ **القيودُ الثلاثة الفريدة بالجهاز واستعماله**",
      uqs.map((r) => [r.t, r.d]), [["physio_plan_devices", "UNIQUE (plan_id, device_id, variant_key)"],
        ["physio_plan_session_items", "UNIQUE (session_id, device_id, variant_key)"], ["physio_protocol_devices", "UNIQUE (protocol_id, device_id, variant_key)"]]);
    //  البروتوكولاتُ الستّة كما زرعها ترحيلُها (المحتوى يُعاد ما دام لم يعدّله إنسان).
    for (const sp of m233.SPLITS) await q(CONTENT.find((c) => c.PROTOCOL.code === sp.protocol)!.sql);
    const EDITED = "patellofemoral-pain-adult";
    const pidOf = async (code: string) => Number((await proto(code)).id);
    const lineRows = async (code: string) => (await q(`SELECT d.code, pd.variant_key AS v, pd.variant_ar AS ar, pd.params, pd.parameters_en AS pe, pd.display_order AS o,
        pd.every_days AS e, pd.times AS t FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id WHERE pd.protocol_id = $1 ORDER BY pd.display_order, pd.id`,
      [await pidOf(code)])).rows;
    await q(`UPDATE physio_protocol_devices pd SET parameters_en = 'Edited by the supervisor' FROM devices d
        WHERE d.id = pd.device_id AND d.code = 'electro' AND pd.protocol_id = $1`, [await pidOf(EDITED)]);
    await q(`DELETE FROM physio_protocol_checklist WHERE item_key LIKE 'devices-modes-%'`);
    //  خطّةٌ نُسخت قبل الفصل: سطرُ التحفيز الواحد فيها يبقى كما هو.
    const scPid = await pidOf("stroke-chronic-adult");
    const ptOld = await mkPatient("قبل الفصل");
    const oldPlan = Number((await q(`INSERT INTO physio_plans (patient_id, branch_id, protocol_id, title_ar, status, protocol_copied_at)
        VALUES ($1, $2, $3, 'خطّةٌ قبل الفصل', 'pending', now() - interval '1 hour') RETURNING id`, [ptOld, B1, scPid])).rows[0].id);
    await q(`INSERT INTO physio_plan_devices (plan_id, device_id, minutes, centre_use, display_order) SELECT $1, id, 30, 'adjunct', 0 FROM devices WHERE code = 'electro'`, [oldPlan]);
    const sortKeys = (o: Record<string, string>) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
    const audits233 = async () => Number((await q(`SELECT count(*)::int AS n FROM audit_log WHERE user_name = $1`, [m233.AUDIT_USER])).rows[0].n);
    const n0 = await audits233();
    await q(m233.DATA_SQL);
    for (const sp of m233.SPLITS.filter((x) => x.protocol !== EDITED)) {
      const rows = await lineRows(sp.protocol);
      const seed = CONTENT.find((c) => c.PROTOCOL.code === sp.protocol)!.PROTOCOL.devices;
      const at = seed.findIndex((d) => d === sp.seed);
      const expectCodes = seed.flatMap((d) => (d === sp.seed ? sp.lines.map(() => d.code) : [d.code]));
      same(`ن.١/${sp.protocol} **فُصل التحفيز إلى ${sp.lines.length} أسطرٍ بمفاتيحها في مكانه** والترتيبُ متّصل والباقي كما هو`,
        [rows.map((r) => r.code), rows.map((r) => Number(r.o)), rows.filter((r) => r.code === "electro").map((r) => [r.v, Number(r.o), r.ar])],
        [expectCodes, expectCodes.map((_, i) => i), sp.lines.map((l, i) => [l.variantKey, at + i, l.variant[0]])]);
      same(`ن.٢/${sp.protocol} **ولكلّ استعمالٍ إعداداتُه وحده** كما كُتبت، تقبلها خاناتُ الجهاز`,
        rows.filter((r) => r.code === "electro").map((r) => [sortKeys(r.params), r.e, r.t]),
        sp.lines.map((l) => [sortKeys(normalizeDeviceParams("electro", l.params ?? {}) as Record<string, string>), l.everyDays ?? null, l.times ?? null]));
    }
    const edited = (await lineRows(EDITED)).filter((r) => r.code === "electro");
    const editedItem = (await q(`SELECT count(*)::int AS n FROM physio_protocol_checklist WHERE protocol_id = $1 AND item_key = 'devices-modes-electro' AND topic = 'devices'`,
      [await pidOf(EDITED)])).rows[0].n;
    same("ن.٣ **وما عدّله المشرفُ لا يُفصل** — سطرُه كما كتبه، وبندٌ لسليم بدله",
      [edited.map((r) => [r.v, r.pe]), editedItem], [[["", "Edited by the supervisor"]], 1]);
    const auditRows = (await q(`SELECT a.entity_id, a.old_values, a.new_values FROM audit_log a WHERE a.user_name = $1 ORDER BY a.id DESC LIMIT $2`,
      [m233.AUDIT_USER, m233.SPLITS.length - 1])).rows;
    const pids = await Promise.all(m233.SPLITS.filter((x) => x.protocol !== EDITED).map((x) => pidOf(x.protocol)));
    same("ن.٤ **سطرُ تدقيقٍ واحد لكلّ فصل** بالسطر القديم كاملاً والجديدةِ كلِّها",
      [(await audits233()) - n0, auditRows.map((r) => Number(r.entity_id)).sort(), auditRows.every((r) => JSON.parse(r.old_values).variant_key === ""),
        auditRows.map((r) => JSON.parse(r.new_values).length).sort()],
      [m233.SPLITS.length - 1, [...pids].sort(), true, m233.SPLITS.filter((x) => x.protocol !== EDITED).map((x) => x.lines.length).sort()]);
    const snapSplit = await Promise.all(m233.SPLITS.map((x) => snapshot(x.protocol)));
    const items0 = (await q(`SELECT count(*)::int AS n FROM physio_protocol_checklist WHERE item_key LIKE 'devices-modes-%'`)).rows[0].n;
    await q(m233.DATA_SQL);
    same("ن.٥ **والإعادةُ لا تفعل شيئاً** — لا سطرَ ولا تدقيقَ ولا بندَ ثانٍ",
      [(await Promise.all(m233.SPLITS.map((x) => snapshot(x.protocol)))).map((s, i) => s === snapSplit[i]), (await audits233()) - n0,
        (await q(`SELECT count(*)::int AS n FROM physio_protocol_checklist WHERE item_key LIKE 'devices-modes-%'`)).rows[0].n],
      [m233.SPLITS.map(() => true), m233.SPLITS.length - 1, items0]);
    const oldView = (await call("GET", `/api/physio/plans/${oldPlan}`, S.spec)).json;
    const oldItem = (oldView?.protocolDiff?.diff?.items ?? []).find((i: any) => i.area === "device" && i.kind === "added");
    same("ن.٦ **والخطّةُ المنسوخة قبله تبقى بسطرها الواحد**، وتقول «عُدّل بعد النسخ» و«فُصل في البروتوكول»",
      [(oldView?.devices ?? []).map((d: any) => [d.code, d.variantKey]), oldView?.protocolDiff?.changedSinceCopy, /فُصل في البروتوكول/.test(oldItem?.noteAr ?? "")],
      [[["electro", ""]], true, true]);
    //  خطّةٌ جديدة عليه: الاستعمالاتُ مساعدةٌ للاختيار، واثنان منها في الخطّة سطران، وجلسةٌ تعلّمهما معاً.
    const ptNew = await mkPatient("بعد الفصل");
    const made = await call("POST", `/api/patients/${ptNew}/physio-plans`, S.spec, { protocolId: scPid });
    const fresh = (await call("GET", `/api/physio/plans/${made.json?.id}`, S.spec)).json;
    const electroAdj = (fresh?.protocolAdjuncts ?? []).filter((d: any) => d.code === "electro");
    const sc = m233.SPLITS.find((x) => x.protocol === "stroke-chronic-adult")!;
    same("ن.٧ **والخطّةُ الجديدة تعرض الاستعمالاتِ الثلاثة للاختيار** بمفاتيحها",
      electroAdj.map((d: any) => d.variantKey), sc.lines.map((l) => l.variantKey));
    const two = electroAdj.slice(0, 2);
    const body = {
      ...Object.fromEntries(["titleAr", "titleEn", "goals", "goalsEn", "exercises", "exercisesEn", "precautions", "precautionsEn", "notes", "notesEn",
        "sessionsPerWeek", "durationWeeks", "sessionMinutes", "totalSessions"].map((k) => [k, fresh[k] ?? null])),
      devices: [...fresh.devices, ...two.map((d: any) => ({ ...d, centreUse: "adjunct" }))].map((d: any) => ({ deviceId: d.deviceId, minutes: d.minutes ?? null,
        parameters: d.parameters ?? null, parametersEn: d.parametersEn ?? null, note: d.note ?? null, noteEn: d.noteEn ?? null, centreUse: d.centreUse,
        everyDays: d.everyDays ?? null, times: d.times ?? null, ...(d.variantKey ? { variantKey: d.variantKey, variantAr: d.variantAr, variantEn: d.variantEn } : {}) })),
    };
    const put2 = await call("PUT", `/api/physio/plans/${fresh.id}`, S.spec, body);
    const dup = await call("PUT", `/api/physio/plans/${fresh.id}`, S.spec, { ...body, devices: [...body.devices, body.devices[body.devices.length - 1]] });
    const after2 = (await call("GET", `/api/physio/plans/${fresh.id}`, S.spec)).json;
    same("ن.٨ **واستعمالان للجهاز نفسِه سطران في الخطّة** — والاستعمالُ نفسُه مرّتين مكرّرٌ يُردّ",
      [put2.status, (after2?.devices ?? []).filter((d: any) => d.code === "electro").map((d: any) => d.variantKey), dup.status],
      [200, two.map((d: any) => d.variantKey), 400]);
    await q(`INSERT INTO physio_plan_assignees (plan_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [fresh.id, SPEC]);
    await q(`UPDATE physio_plans SET status = 'approved' WHERE id = $1`, [fresh.id]);
    const items = (after2.devices as any[]).map((d) => ({ deviceId: d.deviceId, ...(d.variantKey ? { variantKey: d.variantKey } : {}), done: true, minutes: null, note: null }));
    const ran = await call("POST", `/api/physio/plans/${fresh.id}/sessions`, S.spec, { items, confirmSameDay: true });
    const sItems = ran.status === 200 ? (await q(`SELECT d.code, i.variant_key AS v, i.done FROM physio_plan_session_items i JOIN devices d ON d.id = i.device_id
        WHERE i.session_id = $1 AND d.code = 'electro' ORDER BY i.variant_key`, [ran.json.id])).rows.map((r) => [r.v, r.done]) : [`HTTP ${ran.status} ${ran.json?.error ?? ""}`];
    same("ن.٩ **وجلسةٌ تعلّم الاستعمالين «نُفّذ» معاً** — بندان في الجلسة",
      sItems, two.map((d: any) => [d.variantKey, true]).sort((a: any, b: any) => String(a[0]).localeCompare(String(b[0]))));
    //  الجلسةُ وزيارتُها لا تبقيان بعد الاختبار (التنظيفُ يحذف الخطط والمرضى).
    await q(`DELETE FROM physio_plan_sessions WHERE plan_id = $1`, [fresh.id]);
    await q(`DELETE FROM visits WHERE patient_id = $1`, [ptNew]);

    // ══ ن. الأسطرُ الحدّية — ترحيل ٢٣٥ (جوابُ سليم Q4) وبنودُ إعدادات الموجات (Q5) ══
    console.log("\n── ن. ترحيل ٢٣٥ — الأسطرُ الحدّية وإعداداتُ الأجهزة ──");
    const B_CODES = Object.keys(m235.PENDING_DONE_WHEN);
    const EDITED5 = "brachial-plexus-birth-pediatric";
    //  البروتوكولاتُ الخمسة كما زرعها ترحيلُها، ثمّ ٢٣٣ (الجلطةُ المزمنة ثلاثةُ أسطر)، وبندُ ١٧٦ عدّله المشرف.
    for (const code of B_CODES) await q(CONTENT.find((c) => c.PROTOCOL.code === code)!.sql);
    await q(`DELETE FROM physio_protocol_checklist WHERE item_key LIKE 'devices-modes-%' OR item_key = 'shockwaves-age'`);
    await q(m233.DATA_SQL);
    await q(`UPDATE physio_protocol_devices pd SET note_en = 'Edited by the supervisor' FROM devices d
        WHERE d.id = pd.device_id AND d.code = 'electro' AND pd.protocol_id = $1`, [await pidOf(EDITED5)]);
    await q(`UPDATE physio_protocol_checklist c SET done_at = NULL, done_by = NULL, done_by_name = NULL, note = NULL FROM physio_protocols p
        WHERE p.id = c.protocol_id AND (p.code, c.item_key) IN (${m235.SETTINGS_ITEMS.map((x) => `('${x.code}', '${x.key}')`).join(", ")})`);
    const audits235 = async () => Number((await q(`SELECT count(*)::int AS n FROM audit_log WHERE user_name = $1`, [m235.AUDIT_USER])).rows[0].n);
    const aud0 = await audits235();
    await q(m235.sql);
    for (const sp of m235.SPLITS.filter((x) => x.protocol !== EDITED5)) {
      const rows = await lineRows(sp.protocol);
      const seed = CONTENT.find((c) => c.PROTOCOL.code === sp.protocol)!.PROTOCOL.devices;
      const base = sp.protocol === "stroke-chronic-adult"
        ? seed.flatMap((d) => (d.code === "electro" ? [...m233.SPLITS.find((x) => x.protocol === sp.protocol)!.lines, m235.APPEND157].map(() => d.code) : [d.code])) : null;
      const expectCodes = (base ?? seed.map((d) => d.code)).flatMap((c, i, arr) => {
        const isSeed = c === sp.seed.code && arr.indexOf(c) === i;
        return isSeed ? sp.lines.map(() => c) : [c];
      });
      same(`ن.١٠/${sp.protocol} **فُصل «${sp.seed.code}» إلى ${sp.lines.length} أسطرٍ في مكانه** والترتيبُ متّصل والباقي كما هو`,
        [rows.map((r) => r.code), rows.map((r) => Number(r.o)), rows.filter((r) => r.code === sp.seed.code).map((r) => r.v)],
        [expectCodes, expectCodes.map((_, i) => i), sp.lines.map((l) => l.variantKey)]);
      same(`ن.١١/${sp.protocol} **ولكلّ استعمالٍ إعداداتُه** كما كُتبت — ولا رقمَ خارجَ نصّ السطر المزروع`,
        rows.filter((r) => r.code === sp.seed.code).map((r) => sortKeys(r.params)),
        sp.lines.map((l) => sortKeys(normalizeDeviceParams(sp.seed.code, l.params ?? {}) as Record<string, string>)));
    }
    const sc5 = (await lineRows("stroke-chronic-adult")).filter((r) => r.code === "electro");
    same("ن.١٢ **والجلطةُ المزمنة: الاستعمالُ الرابع بعد أسطر ٢٣٣ الثلاثة** بإعدادات «برنامج الجهاز»",
      [sc5.map((r) => r.v), sc5.map((r) => Number(r.o)).every((o, i, a) => i === 0 || o === a[i - 1] + 1), sc5[3]?.params?.frequencyHz],
      [[...m233.SPLITS.find((x) => x.protocol === "stroke-chronic-adult")!.lines.map((l) => l.variantKey), m235.APPEND157.variantKey], true, "Device programme"]);
    const ed5 = (await lineRows(EDITED5)).filter((r) => r.code === "electro");
    const itemsOf = async (code: string) => Object.fromEntries((await q(`SELECT c.item_key, c.done_at IS NOT NULL AS done, c.note FROM physio_protocol_checklist c
        JOIN physio_protocols p ON p.id = c.protocol_id WHERE p.code = $1`, [code])).rows.map((r) => [r.item_key, [r.done, r.note]]));
    const it5 = await itemsOf(EDITED5);
    same("ن.١٣ **وما عدّله المشرفُ لا يُفصل** — سطرُه كما هو، وبندٌ «افصله من المحرّر»، وبندُه الحدّيّ يبقى مفتوحاً",
      [ed5.map((r) => r.v), it5["devices-modes-electro"]?.[0], it5["devices-modes-pending"]?.[0]], [[""], false, false]);
    const pend = await Promise.all(B_CODES.filter((c) => c !== EDITED5).map(async (c) => (await itemsOf(c))["devices-modes-pending"]));
    same("ن.١٤ **والبندُ الحدّيّ «تمّ» حيث فُصلت أسطرُه** بملاحظة Q4",
      pend, B_CODES.filter((c) => c !== EDITED5).map(() => [true, m235.Q4_NOTE]));
    const sets = await Promise.all(m235.SETTINGS_ITEMS.map(async (x) => (await itemsOf(x.code))[x.key]));
    same("ن.١٥ **وبنودُ ملء إعدادات الموجات الصادمة «تمّ» بملاحظة Q5** — وسؤالُ العمر في الشلل الدماغيّ يبقى بنداً مفتوحاً",
      [sets, (await itemsOf("cerebral-palsy-pediatric"))["shockwaves-age"]], [m235.SETTINGS_ITEMS.map(() => [true, m235.Q5_NOTE]), [false, null]]);
    const aud1 = await audits235();
    //  ٤ فصول (١٧٦ عُدّل) + الرابعُ للجلطة + ٤ بنودٍ حدّية + ٤ بنودِ إعدادات.
    same("ن.١٦ **سطرُ تدقيقٍ لكلّ فصلٍ وإضافةٍ وبند**", aud1 - aud0, 4 + 1 + 4 + 4);
    const snap5 = await Promise.all(B_CODES.map((c) => snapshot(c)));
    const ck0 = (await q(`SELECT count(*)::int AS n, count(done_at)::int AS d FROM physio_protocol_checklist`)).rows[0];
    await q(m235.sql);
    same("ن.١٧ **والإعادةُ لا تفعل شيئاً** — لا سطرَ ولا تدقيقَ ولا بندَ ثانٍ",
      [(await Promise.all(B_CODES.map((c) => snapshot(c)))).map((x, i) => x === snap5[i]), (await audits235()) - aud1,
        (await q(`SELECT count(*)::int AS n, count(done_at)::int AS d FROM physio_protocol_checklist`)).rows[0]],
      [B_CODES.map(() => true), 0, ck0]);
    //  ما عدّله المشرفُ في أسطر ٢٣٣ لا يُلحق به الرابع (بندٌ بدله)، وما علّمه سليم بقراره لا يُكتب فوقه.
    await q(CONTENT.find((c) => c.PROTOCOL.code === "stroke-chronic-adult")!.sql);
    await q(`DELETE FROM physio_protocol_checklist WHERE item_key LIKE 'devices-modes-%'`);
    await q(m233.DATA_SQL);
    await q(`UPDATE physio_protocol_devices pd SET note = 'عدّله سليم' FROM devices d
        WHERE d.id = pd.device_id AND d.code = 'electro' AND pd.variant_key = 'ces-weakness' AND pd.protocol_id = $1`, [scPid]);
    await q(`UPDATE physio_protocol_checklist c SET done_at = now(), done_by_name = 'سليم', note = 'قراري' FROM physio_protocols p
        WHERE p.id = c.protocol_id AND p.code = 'frozen-shoulder-adult' AND c.item_key = 'device-shockwaves'`);
    await q(m235.sql);
    const sc6 = (await lineRows("stroke-chronic-adult")).filter((r) => r.code === "electro").map((r) => r.v);
    const it6 = await itemsOf("stroke-chronic-adult");
    same("ن.١٨ **وأسطرُ ٢٣٣ التي عدّلها المشرفُ لا يُلحق بها الرابع** — بندٌ «أضِفه من المحرّر» والبندُ الحدّيّ مفتوح",
      [sc6.includes(m235.APPEND157.variantKey), it6["devices-modes-electro-shoulder"]?.[0], it6["devices-modes-pending"]?.[0]], [false, false, false]);
    same("ن.١٩ **وما علّمه سليم بقراره لا يُكتب فوقه**", (await itemsOf("frozen-shoulder-adult"))["device-shockwaves"], [true, "قراري"]);

    // ══ س. نصُّ إعدادات الجهاز — ترحيل ٢٣٦ (جوابُ سليم Q5): «يملؤها المشرفُ قبل الاعتماد» تُعاد كتابتُها حيث النصُّ كما زُرع ══
    console.log("\n── س. ترحيل ٢٣٦ — نصُّ إعدادات الجهاز ──");
    for (const code of ["plantar-heel-pain-adult", "lateral-elbow-adult"]) await q(CONTENT.find((c) => c.PROTOCOL.code === code)!.sql);
    //  المشرفُ عدّل نصَّ الموجات بالإنكليزية في مرفق التنس — فلا يُمسّ.
    await q(`UPDATE physio_protocol_devices pd SET parameters_en = parameters_en || ' (edited)' FROM devices d
        WHERE d.id = pd.device_id AND d.code = 'shockwaves' AND pd.protocol_id = $1`, [await pidOf("lateral-elbow-adult")]);
    const OLD_AR = "يملؤها المشرفُ قبل الاعتماد", OLD_NOTE = "فتُطلب إعداداتُه قبل الاعتماد";
    const shockText = async (code: string) => (await q(`SELECT pd.parameters AS a, pd.parameters_en AS e FROM physio_protocol_devices pd JOIN devices d ON d.id = pd.device_id
        WHERE d.code = 'shockwaves' AND pd.protocol_id = $1`, [await pidOf(code)])).rows[0];
    const audits236 = async () => Number((await q(`SELECT count(*)::int AS n FROM audit_log WHERE user_name = $1 AND entity_id = $2`, [m236.AUDIT_USER, await pidOf("plantar-heel-pain-adult")])).rows[0].n);
    const latBefore = await shockText("lateral-elbow-adult");
    const a36 = await audits236();
    await q(m236.sql);
    const heel = await shockText("plantar-heel-pain-adult");
    const a36b = await audits236();
    await q(m236.sql);
    const left36 = (await q(`SELECT p.code FROM physio_protocol_devices pd JOIN physio_protocols p ON p.id = pd.protocol_id
        WHERE pd.parameters LIKE $1 OR pd.note LIKE $2 ORDER BY 1`, [`%${OLD_AR}%`, `%${OLD_NOTE}%`])).rows.map((r) => r.code);
    same("س.١ **نصُّ الموجات المزروع يقول «اختيارية … ولا تمنع الاعتماد» بالعربية والإنكليزية وباقيه كما هو**، وسطرُ تدقيقٍ واحد، والإعادةُ بلا أثر، "
      + "**وما عدّله المشرفُ لا يُمسّ** (والجملةُ القديمة لم تبقَ إلّا فيه)",
      [heel.a.includes(OLD_AR), heel.a.includes("اختيارية") && heel.a.includes("ولا تمنع الاعتماد"), /before approval/.test(heel.e), /do not block approval/.test(heel.e),
        heel.a.replace(m236.REWRITES[0].new[0], m236.REWRITES[0].old[0]) === m143.PROTOCOL.devices.find((d) => d.code === "shockwaves")!.parameters![0],
        a36b - a36, (await audits236()) - a36b, JSON.stringify(await shockText("lateral-elbow-adult")) === JSON.stringify(latBefore), left36],
      [false, true, false, true, true, 1, 0, true, ["lateral-elbow-adult"]]);
    same("س.٢ **ترحيلُ ٢٣٦ مسجَّلٌ في المشغّل بعد ٢٣٥**، وأهدافُه أسطرُ الموجات في البذور السبع (ومنها «لا يُستخدم» في ١٣١)",
      [(() => { const src = readFileSync(new URL("./migrations/runner.ts", import.meta.url), "utf8"); return /migration235, migration236[,\]]/.test(src) && /from "\.\/236_physio_device_settings_text"/.test(src); })(),
        m236.TARGETS.every((t) => t.device === "shockwaves"), m236.TARGETS.some((t) => t.column === "note"), m236.TARGETS.length >= 12], [true, true, true, true]);
    {
      const ui = readFileSync(new URL("../client/src/pages/PhysioProtocols.tsx", import.meta.url), "utf8");
      same("س.٣ **وشرحُ المحرّر لا يقول «لا يُعتمد البروتوكولُ قبلها»** — الإعداداتُ اختيارية والفارغُ ببرنامج الجهاز الداخليّ",
        [/لا يُعتمد البروتوكولُ قبلها/.test(ui), /الإعداداتُ اختيارية[^<]*برنامجه الداخليّ[^<]*ولا تمنع الاعتماد/.test(ui)], [false, true]);
    }
  } finally {
    await cleanup();
    httpServer.close();
    await pool.end();
  }
  console.log(failures === 0 ? "\nكلُّ التأكيدات نجحت." : `\n${failures} تأكيداً سقط.`);
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error(e); try { await cleanup(); } catch { /* */ } process.exit(1); });
