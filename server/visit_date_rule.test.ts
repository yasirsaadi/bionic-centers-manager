// §4.ar البند ٢٦ — إضافةُ الزيارة بصلاحية زرّها، وتاريخُها بالقاعدة (قرارُ المالك ٢٠٢٦-٠٩-٢٩).
// قاعدة محلّية: `npm run test:visit-date-rule`.
//
// ══ ما يحرسه ═══════════════════════════════════════════════════════════
// (أ) القاعدةُ الخالصة: اليومُ وحتى ٣ أيامٍ قبله للموظّف · أقدمُ للمسؤول العام وحده · المستقبلُ مرفوضٌ للجميع.
// (ب) `POST /api/visits`: بلا `canAddPatients` ⟵ ٤٠٣ · اليومَ و٣ أيام ⟵ تُسجَّل · ٤ أيام ⟵ ٤٠٣ برسالة المسؤول · والمسؤولُ يسجّلها ·
//     والمستقبلُ ⟵ ٤٠٠ حتى للمسؤول. (ج) تعديلُ التاريخ (`PATCH`) بالقاعدة نفسِها.
// (د) **مفتاحُ «تسجيل وتعديل زيارات أقدم من ٣ أيام»** (`canBackdateVisits`، ترحيل ١٨٧، §4.fr): حاملُه يسجّل ويعدّل أقدمَ من ٣ أيام،
//     والمستقبلُ مرفوضٌ له، ومديرُ الفرع بلاه لا · والمسؤولُ يشعله ويطفئه من نافذة المستخدم فيحكم من الطلب التالي بلا دخولٍ جديد، وبسطر تدقيق.
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { checkVisitDate, mayBackdateVisits, VISIT_BACKDATE_MESSAGE, VISIT_FUTURE_MESSAGE, baghdadTodayYmd } from "@shared/visit_date";

const DBURL = process.env.DATABASE_URL || "";
if (!/test|localhost|127\.0\.0\.1/.test(DBURL)) {
  console.error("Refusing to run: point DATABASE_URL at a LOCAL TEST database.");
  process.exit(1);
}
let failures = 0;
function same(msg: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "✅" : "❌ FAIL"}  ${msg}${ok ? "" : `\n      expected: ${JSON.stringify(expected)}\n      got:      ${JSON.stringify(got)}`}`);
}
const PORT = 6883;
const MARK = "اختبار-تاريخ-الزيارة";
const q = async (t: string, p: any[] = []) => (await pool.query(t, p)).rows as any[];
const RECV = 9951, VIEWER = 9952, EDITOR = 9953, ADMIN = 9954, BACK = 9955, MGR = 9956;
const USERS = [RECV, VIEWER, EDITOR, ADMIN, BACK, MGR];
const sess = (userId: number, role: string, isAdmin = false) => ({ userId, role, isAdmin, branchId: 1, accessibleBranches: [1],
  displayName: `موظف ${userId}`, permissions: {} });
async function http(method: string, path: string, s: any, body?: any) {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { "content-type": "application/json",
      "x-test-session": Buffer.from(JSON.stringify(s), "utf8").toString("base64") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let j: any = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j };
}
const ago = (n: number) => {
  const t = baghdadTodayYmd();
  const d = new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10)) - n * 86_400_000);
  return d.toISOString().slice(0, 10);
};

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source='${MARK}'`;
  for (const t of ["visits", "patient_events", "patient_contacts", "patient_notification_deliveries", "patient_cases"]) {
    await q(`DELETE FROM ${t} WHERE patient_id IN (${ids})`).catch(() => {});
  }
  await q(`DELETE FROM patients WHERE referral_source='${MARK}'`);
  await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [USERS]);
}

async function main() {
  console.log("── أ. القاعدةُ الخالصة ──");
  const T = "2026-09-29";
  same("أ١. اليومُ و٣ أيام للموظّف", [checkVisitDate(T, false, T).ok, checkVisitDate("2026-09-26", false, T).ok], [true, true]);
  same("أ٢. **٤ أيام ⟵ للمسؤول العام وحده**", [checkVisitDate("2026-09-25", false, T), checkVisitDate("2026-09-25", true, T)],
    [{ ok: false, status: 403, message: VISIT_BACKDATE_MESSAGE }, { ok: true }]);
  same("أ٣. **المستقبلُ مرفوضٌ حتى للمسؤول**", checkVisitDate("2026-09-30", true, T), { ok: false, status: 400, message: VISIT_FUTURE_MESSAGE });
  same("أ٤. وفارغٌ = اليوم", checkVisitDate(null, false, T), { ok: true });
  same("أ٥. **مَن يتجاوز الأيامَ الثلاثة**: المسؤولُ وحاملُ المفتاح وحدهما (والنصُّ «true» ليس مفتاحاً)",
    [mayBackdateVisits({ isAdmin: true }), mayBackdateVisits({ isAdmin: false, permissions: { canBackdateVisits: true } }),
      mayBackdateVisits({ permissions: { canBackdateVisits: "true" } }), mayBackdateVisits({ permissions: {} }), mayBackdateVisits(null)],
    [true, true, false, false, false]);

  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد') ON CONFLICT DO NOTHING`);
  for (const [id, role, add, edit, back] of [[RECV, "reception", true, false, false], [VIEWER, "reception", false, false, false],
    [EDITOR, "reception", true, true, false], [ADMIN, "admin", true, true, false],
    [BACK, "reception", true, true, true], [MGR, "branch_manager", true, true, false]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
               can_view_patients,can_add_patients,can_edit_visits,can_backdate_visits)
             VALUES ($1,$2,'x','موظف',$3,1,'[1]'::jsonb,true,true,$4,$5,$6)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, is_active=true, can_add_patients=EXCLUDED.can_add_patients,
               can_edit_visits=EXCLUDED.can_edit_visits, can_view_patients=true, can_backdate_visits=EXCLUDED.can_backdate_visits`,
      [id, `vd_u${id}`, role, add, edit, back]);
  }
  await cleanup();
  const pid = Number((await q(`INSERT INTO patients (name, phone, referral_source, age, medical_condition, branch_id,
      is_physiotherapy, total_cost, patient_classification)
    VALUES ($1,'07700000000',$2,'40','physiotherapy',1,true,0,'new') RETURNING id`, [`${MARK} مريض`, MARK]))[0].id);

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    r.session.destroy = (cb: () => void) => cb();
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...a: any[]) =>
    (a.length === 1 && typeof a[0] === "function" && a[0].name === "session") ? app : realUse(...(a as [any]));
  const srv = createServer(app);
  await registerRoutes(srv, app);
  srv.listen(PORT);
  await new Promise((r) => srv.once("listening", r));
  const visit = (s: any, customDate: string | null, extra: Record<string, unknown> = {}) =>
    http("POST", "/api/visits", s, { patientId: pid, branchId: 1, notes: "زيارة", treatmentType: "روبوت", customDate, ...extra });
  const visits = async () => (await q(`SELECT count(*)::int n FROM visits WHERE patient_id=$1`, [pid]))[0].n;

  try {
    console.log("\n── ب. إضافةُ الزيارة ──");
    same("ب١. **بلا صلاحية «إضافة مرضى» ⟵ ٤٠٣ ولا زيارة**", [(await visit(sess(VIEWER, "reception"), null)).status, await visits()], [403, 0]);
    same("ب٢. الاستقبالُ يسجّل اليوم", (await visit(sess(RECV, "reception"), ago(0))).status, 201);
    same("ب٣. **وقبل ٣ أيام**", (await visit(sess(RECV, "reception"), ago(3))).status, 201);
    const old = await visit(sess(RECV, "reception"), ago(4));
    same("ب٤. **وقبل ٤ أيام ⟵ ٤٠٣: «من صلاحية المسؤول العام فقط»**", [old.status, old.body?.message], [403, VISIT_BACKDATE_MESSAGE]);
    same("ب٥. **والمسؤولُ العامّ يسجّلها** — ولو قبل عشرة أيام", (await visit(sess(ADMIN, "admin", true), ago(10))).status, 201);
    same("ب٦. **والمستقبلُ مرفوضٌ حتى للمسؤول**", (await visit(sess(ADMIN, "admin", true), ago(-1))).status, 400);
    same("   ولم يُكتب إلّا المقبول (٣)", await visits(), 3);

    console.log("\n── ج. تعديلُ التاريخ ──");
    const vid = Number((await q(`SELECT id FROM visits WHERE patient_id=$1 ORDER BY id LIMIT 1`, [pid]))[0].id);
    same("ج١. **مُعدِّلُ الزيارات يُرجعها ٥ أيام ⟵ ٤٠٣**", (await http("PATCH", `/api/visits/${vid}`, sess(EDITOR, "reception"), { customDate: ago(5) })).status, 403);
    same("ج٢. وإلى أمس يمرّ", (await http("PATCH", `/api/visits/${vid}`, sess(EDITOR, "reception"), { customDate: ago(1) })).status, 200);
    same("ج٣. والمسؤولُ يُرجعها ٥ أيام", (await http("PATCH", `/api/visits/${vid}`, sess(ADMIN, "admin", true), { customDate: ago(5) })).status, 200);
    //  واقعةُ المالك (حيدر حسون): زيارةٌ عمرُها ٥ أيام، والنافذةُ ترسل تاريخَها **نفسَه** مع تغيير النوع وحده.
    const before = (await q(`SELECT visit_date FROM visits WHERE id=$1`, [vid]))[0].visit_date;
    const same5 = await http("PATCH", `/api/visits/${vid}`, sess(EDITOR, "reception"),
      { customDate: ago(5), treatmentType: "استشارة طبية" });
    same("ج٤. **تعديلُ النوع وحده على زيارةٍ قديمة يمرّ** — التاريخُ نفسُه ليس تعديلاً", same5.status, 200);
    const after = (await q(`SELECT visit_date, treatment_type FROM visits WHERE id=$1`, [vid]))[0];
    same("ج٥. **والنوعُ تغيّر، وتاريخُ الزيارة وساعتُها لم يُمَسّا**",
      [after.treatment_type, new Date(after.visit_date).getTime()], ["استشارة طبية", new Date(before).getTime()]);
    same("ج٦. **ونقلُها إلى تاريخٍ قديمٍ آخر يبقى ٤٠٣**",
      (await http("PATCH", `/api/visits/${vid}`, sess(EDITOR, "reception"), { customDate: ago(6) })).status, 403);

    console.log("\n── د. مفتاحُ «تسجيل وتعديل زيارات أقدم من ٣ أيام» (§4.fr) ──");
    same("د١. **حاملُ المفتاح يسجّل قبل ٤ أيام وقبل ثلاثين يوماً**",
      [(await visit(sess(BACK, "reception"), ago(4))).status, (await visit(sess(BACK, "reception"), ago(30))).status], [201, 201]);
    same("د٢. **والمستقبلُ مرفوضٌ له كغيره**", (await visit(sess(BACK, "reception"), ago(-1))).status, 400);
    same("د٣. **ويعدّل تاريخَ زيارةٍ إلى تسعة أيام قبل اليوم**",
      (await http("PATCH", `/api/visits/${vid}`, sess(BACK, "reception"), { customDate: ago(9) })).status, 200);
    const mgrOld = await visit(sess(MGR, "branch_manager"), ago(4));
    same("د٤. **ومديرُ الفرع بلا المفتاح ⟵ ٤٠٣** — الدورُ لا يمنحه", [mgrOld.status, mgrOld.body?.message], [403, VISIT_BACKDATE_MESSAGE]);
    same("د٥. **والموظّفُ لا يشعله لنفسه** (نافذةُ المستخدمين للمسؤول وحده)",
      (await http("PATCH", `/api/admin/users/${RECV}`, sess(RECV, "reception"), { canBackdateVisits: true })).status, 403);

    const off = await http("PATCH", `/api/admin/users/${BACK}`, sess(ADMIN, "admin", true), { canBackdateVisits: false });
    const afterOff = await visit(sess(BACK, "reception"), ago(4));
    same("د٦. **المسؤولُ يطفئه ⟵ الطلبُ التالي ٤٠٣ بلا دخولٍ جديد**", [off.status, afterOff.status, afterOff.body?.message],
      [200, 403, VISIT_BACKDATE_MESSAGE]);
    const auditOff = (await q(`SELECT old_values, new_values FROM audit_log WHERE entity_type='system_user' AND entity_id=$1
                                 ORDER BY id DESC LIMIT 1`, [BACK]))[0];
    same("د٧. **وسطرُ تدقيقٍ بالقديم والجديد**",
      [JSON.parse(auditOff?.old_values ?? "{}").canBackdateVisits, JSON.parse(auditOff?.new_values ?? "{}").canBackdateVisits], [true, false]);
    const on = await http("PATCH", `/api/admin/users/${RECV}`, sess(ADMIN, "admin", true), { canBackdateVisits: "true" });
    same("د٨. **ويشعله لموظّفٍ آخر ⟵ يسجّل قبل ٤ أيام في الحال** (والنصُّ «true» يُطبَّع)",
      [on.status, (await q(`SELECT can_backdate_visits b FROM system_users WHERE id=$1`, [RECV]))[0].b,
        //  §4.hr — قبل ٤ أيام سُجّل روبوتٌ (د١) فهذه ثانيةٌ من النوع نفسِه في يومها: تُؤكَّد.
        (await visit(sess(RECV, "reception"), ago(4), { confirmSameDay: true })).status], [200, true, 201]);
    same("د٩. **وتعديلُ زيارته بلا مفتاح «تعديل الزيارات» يبقى ٤٠٣** — المفتاحُ للتاريخ لا لصلاحية التعديل",
      (await http("PATCH", `/api/visits/${vid}`, sess(RECV, "reception"), { customDate: ago(7) })).status, 403);

    //  §4.hr — قرارُ سليم: جلسةٌ ثانية من النوع نفسِه للمريض في يومها تنبيهٌ يُؤكَّد لا منع؛ ونوعان مختلفان بلا تنبيه.
    console.log("\n── هـ. جلسةٌ ثانية من النوع نفسِه في اليوم نفسِه (§4.hr) ──");
    const R = sess(RECV, "reception");
    //  زيارةُ ب٢ (اليوم) صارت استشارةً قديمة في «ج» — فروبوتُ اليوم الأوّل يُسجَّل هنا بلا سؤال.
    const first = await visit(R, ago(0));
    const todayRobot = Number(first.body?.id);
    same("هـ٠. **الروبوتُ الأوّل اليوم بلا سؤال**", first.status, 201);
    const n0 = await visits();
    const s1 = await visit(R, ago(0));
    same("هـ١. **روبوتٌ ثانٍ اليوم ⟵ ٤٠٩** برمزه والزيارةِ الموجودة ونصٍّ يسأل — ولا زيارةَ تُكتب",
      [s1.status, s1.body?.code, s1.body?.existing?.visitId, /«روبوت»/.test(s1.body?.message ?? "") && /اليوم/.test(s1.body?.message ?? ""), (await visits()) - n0],
      [409, "same_day_same_type", todayRobot, true, 0]);
    same("هـ٢. **وبالتأكيد تُسجَّل**", [(await visit(R, ago(0), { confirmSameDay: true })).status, (await visits()) - n0], [201, 1]);
    same("هـ٣. **ونوعٌ آخر اليوم بلا سؤال** (تمارين تأهيلية بعد الروبوت)", (await visit(R, ago(0), { treatmentType: "تمارين تأهيلية" })).status, 201);
    const s4 = await visit(R, ago(3));
    same("هـ٤. **وبتاريخٍ مضى يُقاس يومُ الزيارة**: قبل ٣ أيام فيه روبوت (ب٣) ⟵ ٤٠٩ بتاريخه، وقبل يومين لا ⟵ ٢٠١",
      [s4.status, (s4.body?.message ?? "").includes(ago(3)), (await visit(R, ago(2))).status], [409, true, 201]);
    await q(`UPDATE visits SET deleted_at = now() WHERE patient_id=$1 AND treatment_type='روبوت'
        AND ((visit_date AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baghdad')::date = $2::date`, [pid, ago(2)]);
    same("هـ٥. **والزيارةُ المحذوفة لا تُعدّ**", (await visit(R, ago(2))).status, 201);
    same("هـ٦. **والاستشارةُ ليست جلسة**: استشارتان في اليوم نفسِه بلا سؤال",
      [(await visit(R, ago(1), { treatmentType: "استشارة طبية" })).status, (await visit(R, ago(1), { treatmentType: "استشارة طبية" })).status], [201, 201]);
    await q(`INSERT INTO visits (patient_id, branch_id, details, treatment_type) VALUES ($1, 1, 'خدمة جديدة', 'أبر صينية')`, [pid]);
    same("هـ٧. **وسجلُّ الشراء («خدمة جديدة») ليس جلسة**: إبرٌ اليوم بعده بلا سؤال", (await visit(R, ago(0), { treatmentType: "أبر صينية" })).status, 201);
    same("هـ٨. **وزيارةُ «تدريب على الجهاز» لا تُسأل** ولو بنوعٍ تكرّر", (await visit(R, ago(0), { visitReason: "training" })).status, 201);
    //  مراجعةُ Codex على #824 — الفحصُ والكتابةُ تحت قفل المريض: يُمسَك القفلُ من الخارج، فينتظر الطلب؛ وتُكتب زيارةٌ من النوع نفسِه
    //  أثناء انتظاره؛ ثمّ يُفلت القفل ⟵ الطلبُ يرى الزيارةَ فيُسأل (٤٠٩). وبلا قفلٍ لا ينتظر فيُكتب (٢٠١) بلا سؤال.
    const holder = await pool.connect();
    let held: { status: number } | null = null;
    try {
      await holder.query(`SELECT pg_advisory_lock(918214, $1)`, [pid]);
      const pending = visit(R, ago(0), { treatmentType: "تمارين CP للأطفال" }).then((r) => { held = r; return r; });
      await new Promise((r) => setTimeout(r, 700));
      const waited = held === null;
      await holder.query(`INSERT INTO visits (patient_id, branch_id, treatment_type, details) VALUES ($1, 1, 'تمارين CP للأطفال', 'زيارة')`, [pid]);
      await holder.query(`SELECT pg_advisory_unlock(918214, $1)`, [pid]);
      const r = await pending;
      same("هـ٩. **الفحصُ والكتابةُ تحت قفل المريض**: طلبٌ يصل والقفلُ ممسوك ينتظر، ويرى ما كُتب أثناء انتظاره فيُسأل (٤٠٩) — فطلبان متزامنان لا يمرّان معاً",
        [waited, r.status], [true, 409]);
    } finally {
      await holder.query(`SELECT pg_advisory_unlock_all()`).catch(() => {});
      holder.release();
    }
  } finally {
    await new Promise((r) => srv.close(() => r(null)));
    await cleanup();
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [USERS]);
    await pool.end();
  }
  console.log(failures === 0 ? "\n✅ كل الاختبارات نجحت" : `\n❌ ${failures} فشل`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
