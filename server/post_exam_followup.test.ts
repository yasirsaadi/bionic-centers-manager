// متابعةُ ما بعد المعاينة واعتمادُ البيع — حيّاً على Postgres وعلى النقاط نفسها.
// قاعدة محلّية: `npm run test:followup`.
//
// ══ لماذا على النقاط لا على المخزن ══════════════════════════════════════
// المُختبَر هنا **ما يفعله الخادم بطلبٍ يصله**: مَن يُقبل، وبأي صلاحية، وفي
// أي فرع، وماذا يحدث حين يضغط اثنان معاً. فالواجهة قد تخفي زرّاً، والاختبار
// يسأل ماذا لو لم تخفِه.
//
// ══ ما يحرسه ═══════════════════════════════════════════════════════════
// (١) **توقيعُ المعاينة يفتح متابعةً واحدة** — والتكرار لا يضاعفها.
// (٢) **ولا يبدأ تصنيعاً**: الحلقة تبقى `examined` ولا أمرَ يُولد.
// (٣) **المال بابٌ واحد**: مديرُ الفرع يتابع ولا يعتمد سعراً ولا شراءً.
// (٤) **ولا التفافَ من نقطةٍ قديمة**: `PUT /patients/:id` و`PATCH /cases`
//     و«تخصيص» كلّها تحترم السعر المعتمد بعد التوقيع.
// (٥) **اعتمادُ السعر ليس شراءً**، وموافقةُ المريض ليست اعتماداً.
// (٦) **والضغطة المزدوجة لا تُنتج أمرين** — لا حالةً قديمة تُكتب فوق جديدة.
// (٧) **ولا إغلاقَ تلقائي**، ولا حذفَ تاريخ، ولا حلقةَ تُعاد.

import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { withCompleteExamV2, v2FromV1 } from "./test_fixtures/physio_exam_v2";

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

const PORT = 6841;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-متابعة-ما-بعد-المعاينة";
const ADMIN = 9861, RECV = 9862, MGR = 9863, DOC = 9864, DOC2 = 9865;
const EXPERT = 9866, RECV_B2 = 9867, DOC_B2 = 9868;
const EXPERT2 = 9869, ACCT = 9870, PHYSIO = 9871, MGR_B2 = 9872, ADMIN_DOC = 9873;
const ALL_USERS = [ADMIN, RECV, MGR, DOC, DOC2, EXPERT, RECV_B2, DOC_B2,
  EXPERT2, ACCT, PHYSIO, MGR_B2, ADMIN_DOC];

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: 1, accessibleBranches: [1, 2],
    displayName: "المسؤول",
    permissions: { canViewPatients: true, canAddPatients: true, canDeletePatients: true } },
  recv: { userId: RECV, role: "reception", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "استعلامات", permissions: { canViewPatients: true, canAddPatients: true } },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "مدير الفرع", permissions: { canViewPatients: true, canAddPatients: true } },
  doc: { userId: DOC, role: "doctor", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "د. المعاين", permissions: { canViewPatients: true, canWriteMedicalExam: true } },
  //  طبيبٌ آخر بنفس الاختصاص — ليُثبَت أن الاعتماد ليس حكراً على المعاين.
  doc2: { userId: DOC2, role: "doctor", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "د. الزميل", permissions: { canViewPatients: true, canWriteMedicalExam: true } },
  expert: { userId: EXPERT, role: "prosthetics_expert", isAdmin: false, branchId: 1,
    accessibleBranches: [1], displayName: "الخبير", permissions: {} },
  recvB2: { userId: RECV_B2, role: "reception", isAdmin: false, branchId: 2, accessibleBranches: [2],
    displayName: "استعلامات ٢", permissions: { canViewPatients: true, canAddPatients: true } },
  docB2: { userId: DOC_B2, role: "doctor", isAdmin: false, branchId: 2, accessibleBranches: [2],
    displayName: "د. الفرع ٢", permissions: { canViewPatients: true, canWriteMedicalExam: true } },
  //  مديرُ فرعٍ آخر — ليُثبَت أن السلطة التجارية محدودةٌ بفرعها.
  mgrB2: { userId: MGR_B2, role: "branch_manager", isAdmin: false, branchId: 2,
    accessibleBranches: [2], displayName: "مدير الفرع ٢",
    permissions: { canViewPatients: true, canAddPatients: true } },
  //  **دورُه «طبيب» و`isAdmin` صحيح**: سلطةُ المسؤول تسبق الدور في كلّ
  //  بوّابة — وهذا ما يُثبَت لا ما يُفترَض.
  adminDoc: { userId: ADMIN_DOC, role: "doctor", isAdmin: true, branchId: 1,
    accessibleBranches: [1, 2], displayName: "المسؤول الطبيب",
    permissions: { canViewPatients: true, canAddPatients: true,
      canWriteMedicalExam: true, canDeletePatients: true } },
  expert2: { userId: EXPERT2, role: "prosthetics_expert", isAdmin: false, branchId: 1,
    accessibleBranches: [1], displayName: "الخبير الثاني", permissions: {} },
  //  **يحملان `canAddPatients`** عمداً: البوّابة بالدور لا بالقدرة، وهذان
  //  هما مَن كانت القدرةُ وحدها تفتح لهما ملفّ المتابعة.
  acct: { userId: ACCT, role: "accountant", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "المحاسب",
    permissions: { canViewPatients: true, canAddPatients: true, canManageAccounting: true } },
  physio: { userId: PHYSIO, role: "therapist", isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "مُدخِل الجلسات",
    permissions: { canViewPatients: true, canEditPatients: true, canEnterSessions: true } },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const { rows } = await pool.query(text, params);
  return rows as T[];
}
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    //  الترويسات Latin-1، وأسماءُ المستخدمين عربية — فتُرمَّز base64.
    headers: {
      "content-type": "application/json",
      "x-test-session-b64": Buffer.from(JSON.stringify(session), "utf8").toString("base64"),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

async function mkPatient(label: string, branchId = 1) {
  const r = await q<{ id: number }>(
    //  **بيانات المريض الإلزامية كاملة** (العمر والطول والوزن وتعريف البتر):
    //  «تعديل مريض» يفرض إكمالها، وملفٌّ ناقصٌ هنا كان سيُردّ ٤٠٠ فتفشل
    //  اختباراتٌ تسأل عن جواب النقطة لا عن اكتمال الملفّ.
    `INSERT INTO patients (name, phone, referral_source, age, height, weight,
       medical_condition, amputation_site, branch_id,
       is_amputee, is_medical_support, total_cost, patient_classification)
     VALUES ($1,'07701234567',$2,'40','172','78','بتر',
             'احادي - طرف سفلي - يمين - تحت الركبة',$3,true,false,0,'new') RETURNING id`,
    [`${MARK} ${label}`, MARK, branchId]);
  return r[0].id;
}
async function mkCase(patientId: number, branchId = 1, caseType = "prosthetic") {
  const r = await q<{ id: number }>(
    `INSERT INTO patient_cases (patient_id, branch_id, case_type, cost, cost_source, status)
     VALUES ($1,$2,$3,0,'manual','active') RETURNING id`, [patientId, branchId, caseType]);
  return r[0].id;
}

/**
 * يوقّع معاينةً **عبر نقطتها الحقيقية** — فالمتابعة تُفتح كما تُفتح إنتاجاً.
 *
 * ══ **والسعرُ صار خطوةً منفصلة عن التوقيع** ═══════════════════════════════
 * الشاشةُ الطبّية لا ترسل `deviceCost` عند التوقيع بعد اليوم (القسمُ
 * 4.b/4.f في CLAUDE.md)، والنقطةُ تتجاهله لو وصل. فيُثبَّت هنا **بعد**
 * التوقيع على الصفَّين معاً — `medical_exams.device_cost` بالباب المراقَب،
 * و`post_exam_followups.approved_price` (`price_source='exam'` الذي لم
 * يتغيّر) — تماماً كما كانت `ensureFollowupForSignedExam` تكتبهما معاً
 * وقت التوقيع بالضبط. فيبقى هذا الملفُّ يختبر **طبقةَ المتابعة نفسَها**
 * (المالكية، الاعتماد، التزامن) بلا لمس ٤٠+ موضع استدعاء.
 */
async function signExam(patientId: number, session: any, opts: {
  caseType?: string; deviceCost?: number;
} = {}) {
  //  (§4.gz) معاينةُ العلاج الطبيعي الجديدة إلزاميةٌ على `BC-PT-02` — فتوقيعُها هنا يحمل الاستمارةَ كاملةً (`withCompleteExamV2`).
  const body = { idempotencyKey: crypto.randomUUID(), caseType: opts.caseType ?? "prosthetic", diagnosis: "بتر تحت الركبة", prescription: {} };
  const res = await http("POST", `/api/medical/patients/${patientId}/exams`, session, body.caseType === "physiotherapy" ? withCompleteExamV2(body) : body);
  const price = opts.deviceCost ?? 1_500_000;
  if (res.status < 300 && res.body?.id) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL app.allow_exam_edit = 'on'`);
      await client.query(`UPDATE medical_exams SET device_cost=$2 WHERE id=$1`,
        [res.body.id, price]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    await q(`UPDATE post_exam_followups SET approved_price=$2 WHERE medical_exam_id=$1`,
      [res.body.id, price]);
  }
  return res;
}

/** متابعةُ مريضٍ الحيّة كما تصل الواجهة. */
async function followupOf(patientId: number, session: any = S.admin) {
  const r = await http("GET", `/api/followups/patient/${patientId}`, session);
  const list = Array.isArray(r.body) ? r.body : [];
  return list[0] ?? null;
}

const eventTypes = (f: any) => (f?.events ?? []).map((e: any) => e.eventType);

async function cleanup() {
  const ids = `SELECT id FROM patients WHERE referral_source = '${MARK}'`;
  //  طلباتُ مراجعة الطبيب (٠٥٥) تشير إلى الأمر والحلقة والزيارة — تُمسح أوّلاً.
  await q(`DELETE FROM medical_review_requests WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM post_exam_followup_events WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM price_change_requests WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM post_exam_followups WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM service_discount_requests WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_code_aliases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_notification_deliveries WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_events WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM prosthetic_work_history WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM prosthetic_rework_events WHERE work_order_id IN (SELECT id FROM prosthetic_work_orders WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM prosthetic_work_orders WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM medical_exam_addenda WHERE exam_id IN (SELECT id FROM medical_exams WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM medical_exam_revisions WHERE exam_id IN (SELECT id FROM medical_exams WHERE patient_id IN (${ids}))`);
  await q(`DELETE FROM medical_exams WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM journal_lines WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM payments WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM cost_entries WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM visits WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_device_episodes WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (${ids})`);
  await q(`DELETE FROM patients WHERE referral_source = '${MARK}'`);
  await q(`DELETE FROM patient_code_aliases a
            WHERE NOT EXISTS (SELECT 1 FROM patients p WHERE p.id = a.patient_id)`);
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد'),(2,'ذي قار') ON CONFLICT DO NOTHING`);
  for (const [id, role, name, branch, spec] of [
    [ADMIN, "admin", "المسؤول", 1, "[]"],
    [RECV, "reception", "استعلامات", 1, "[]"],
    [MGR, "branch_manager", "مدير الفرع", 1, "[]"],
    [DOC, "doctor", "د. المعاين", 1, '["prosthetic","medical_support"]'],
    [DOC2, "doctor", "د. الزميل", 1, '["prosthetic","medical_support"]'],
    [EXPERT, "prosthetics_expert", "الخبير", 1, "[]"],
    [RECV_B2, "reception", "استعلامات ٢", 2, "[]"],
    [DOC_B2, "doctor", "د. الفرع ٢", 2, '["prosthetic"]'],
    [EXPERT2, "prosthetics_expert", "الخبير الثاني", 1, "[]"],
    [ACCT, "accountant", "المحاسب", 1, "[]"],
    [PHYSIO, "therapist", "مُدخِل الجلسات", 1, "[]"],
    [MGR_B2, "branch_manager", "مدير الفرع ٢", 2, "[]"],
    [ADMIN_DOC, "doctor", "المسؤول الطبيب", 1, '["prosthetic","medical_support"]'],
  ] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,medical_specialties)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,$7::jsonb)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, display_name=EXCLUDED.display_name,
               branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               medical_specialties=EXCLUDED.medical_specialties, is_active=true`,
      [id, `fu_u${id}`, name, role, branch, JSON.stringify([branch]), spec]);
  }
  //  **«المسؤولُ الطبيب» كما يوجد فعلاً** (§4.ar البند ٧): المسؤوليّةُ من الدور `admin` نفسِه (`isAdmin = role === "admin"`
  //  عند الدخول وفي كلّ طلب)، والمعاينةُ من عَلَمها — لا دورُ «طبيب» يحمل `isAdmin`، فتلك جلسةٌ لا يُنتجها الدخول،
  //  والدورُ والمسؤوليّةُ يُعادان من الصفّ مع كلّ طلب. وفروعُه كجلسته.
  await q(`UPDATE system_users SET role='admin', can_write_medical_exam=true, branch_ids='[1,2]'::jsonb WHERE id=$1`, [ADMIN_DOC]);
  //  **المفتاحُ يحكم لا الدور** (قرارُ المالك ٢٠٢٦-٠٩-٣٠): الحساباتُ كما هي بعد النشر — المديرُ بما شغّله الترحيلُ ٠٩٠،
  //  والطبيبُ والخبيرُ بـ«إضافة مدفوعات» مطفأً كقالبَي دورَيهما (عمودُ القاعدة افتراضُه مفعّل).
  await q(`UPDATE system_users SET can_add_patients=true, can_add_payments=true, can_edit_patients=true,
             can_approve_discount=true, can_edit_payments=true WHERE role='branch_manager'`);
  await q(`UPDATE system_users SET can_add_payments=false WHERE role IN ('doctor','prosthetics_expert')`);
  await cleanup();

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session-b64"];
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

    // ══ ١. التوقيع يفتح متابعةً واحدة — ولا يبدأ تصنيعاً ═══════════════
    console.log("\n── التوقيع يفتح المتابعة ──");
    const p1 = await mkPatient("الأول");
    await mkCase(p1);
    const ex1 = await signExam(p1, S.doc, { deviceCost: 1_500_000 });
    same("١. توقيع المعاينة نجح", ex1.status, 200);
    const f1 = await followupOf(p1);
    same("   وفُتحت متابعةٌ بحالة «بانتظار قرار المريض»",
      [f1?.status, f1?.approvedPrice, f1?.priceSource],
      ["awaiting_patient_decision", 1_500_000, "exam"]);
    same("   وسعرُها من كلفة المعاينة", f1?.approvedPrice, 1_500_000);
    same("   وحدثُ الإنشاء مسجَّل", eventTypes(f1), ["followup_created"]);

    //  التكرار: معاينةٌ ثانية لنفس المريض والخدمة **لا تضاعف المتابعة**.
    await signExam(p1, S.doc, { deviceCost: 1_500_000 });
    const dup = await q<{ n: number }>(
      `SELECT count(*)::int n FROM post_exam_followups WHERE patient_id = $1`, [p1]);
    same("   **ومعاينةٌ ثانية لا تُنشئ متابعةً ثانية** (idempotent)", dup[0].n, 1);

    same("٢. **ولا أمرَ تصنيعٍ وُلد**",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id = $1`, [p1])).length, 0);
    same("   ولا كلفةَ تحرّكت على المريض",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p1]))[0].total_cost), 0);

    // ══ ٣. صلاحيةُ تسجيل القرار ═══════════════════════════════════════
    console.log("\n── مَن يسجّل القرار ──");
    const defer = await http("POST", `/api/followups/${f1.id}/defer`, S.recv, {
      reason: "waiting_salary_or_finance", note: "ينتظر راتبه",
      nextFollowUpAt: "2026-09-01T09:00:00Z",
    });
    same("٣. **الاستعلامات يسجّل قرار المريض في فرعه**", defer.status, 200);
    same("   والحالة صارت «مؤجَّل»", defer.body?.status, "follow_up");
    same("   والسببُ والموعدُ محفوظان",
      [defer.body?.lastReason, String(defer.body?.nextFollowUpAt).slice(0, 10)],
      ["waiting_salary_or_finance", "2026-09-01"]);

    same("١٦. **و«مؤجَّل» بلا موعدٍ ولا استثناءٍ صريح يُردّ**",
      (await http("POST", `/api/followups/${f1.id}/defer`, S.recv,
        { reason: "needs_time" })).status, 400);
    const noSched = await http("POST", `/api/followups/${f1.id}/defer`, S.recv,
      { reason: "needs_time", noScheduledFollowUp: true });
    same("   والاستثناءُ الصريح يُقبل",
      [noSched.status, noSched.body?.noScheduledFollowUp], [200, true]);

    // ══ ٤. السعر التجاري: **قرارُ مديرِ الفرع لا طلبٌ يُعتمَد** ════════
    console.log("\n── السعر التجاري ──");
    //  لقطةُ المال **قبل** أي تسعير — فيُقارَن بها بعده.
    const moneyOf = async (pid: number) => ({
      totalCost: Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pid]))[0].total_cost),
      caseCost: Number((await q(`SELECT COALESCE(SUM(cost),0) c FROM patient_cases WHERE patient_id=$1`, [pid]))[0].c),
      entries: (await q(`SELECT 1 FROM cost_entries WHERE patient_id=$1`, [pid])).length,
      payments: (await q(`SELECT 1 FROM payments WHERE patient_id=$1`, [pid])).length,
      orders: (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pid])).length,
    });
    const beforePrice = await moneyOf(p1);
    const statusBeforePrice = (await followupOf(p1))?.status;

    // ── مَن لا يسعّر ──
    same("٤. **الاستعلامات لا يحدّد السعر** — ينفّذ البيع ولا يضع سعره",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.recv,
        { finalPrice: 1_200_000, reason: "ساوم" })).status, 403);
    same("   **ولا الطبيب** — قرارُه سريريّ لا تجاري",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.doc,
        { finalPrice: 1_200_000, reason: "ساوم" })).status, 403);
    same("   ولا الخبير ولا المحاسب",
      [(await http("POST", `/api/followups/${f1.id}/commercial-price`, S.expert,
        { finalPrice: 1_200_000, reason: "ساوم" })).status,
        (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.acct,
          { finalPrice: 1_200_000, reason: "ساوم" })).status], [403, 403]);
    same("٥. **ومديرُ فرعٍ آخر لا يحدّده** — السلطةُ محدودةٌ بفرعها",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgrB2,
        { finalPrice: 1_200_000, reason: "ساوم" })).status, 403);
    same("   **ولا شيءَ تحرّك بكلّ تلك المحاولات**",
      [(await followupOf(p1))?.approvedPrice, (await followupOf(p1))?.priceSource],
      [1_500_000, "exam"]);

    // ── حدودُ القيمة ──
    same("٦. **والسببُ إلزاميٌّ عند التغيير**",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
        { finalPrice: 1_200_000 })).status, 400);
    same("   والصفرُ والسالبُ يُردّان",
      [(await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
        { finalPrice: 0, reason: "x" })).status,
        (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
          { finalPrice: -5, reason: "x" })).status], [400, 400]);
    same("   وكسرُ الدينار يُردّ",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
        { finalPrice: 1_200_000.5, reason: "x" })).status, 400);
    same("   **ولا صفَّ طلبٍ كُتب بأيٍّ من ذلك** — لم يعد الطريقُ طلباً",
      (await q(`SELECT 1 FROM price_change_requests WHERE followup_id=$1`, [f1.id])).length, 0);

    // ── والقرار يُحفظ في اللحظة ──
    const setPrice = await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
      { finalPrice: 1_200_000, reason: "ساوم المريض على السعر", note: "دفعة أولى نقداً" });
    same("٧. **مديرُ الفرع يحدّده — ويُحفظ فوراً بلا اعتمادِ أحد**", setPrice.status, 200);
    same("   والسعرُ صار الجديد ومصدرُه «حدّده مدير الفرع»",
      [setPrice.body?.followup?.approvedPrice, setPrice.body?.followup?.priceSource],
      [1_200_000, "manager_set"]);
    //  **والحالةُ لا تتغيّر**: لا انتظارَ اعتمادٍ ولا طابور.
    same("٨. **والحالةُ كما كانت** — لا حالةَ انتظارِ اعتمادٍ تُخلَق",
      setPrice.body?.followup?.status, statusBeforePrice);
    same("   **ولا صفَّ طلبِ سعرٍ وُلد إطلاقاً**",
      (await q(`SELECT 1 FROM price_change_requests WHERE followup_id=$1`, [f1.id])).length, 0);
    //  **ولا دينارَ تحرّك**: التسعير قرارٌ لا قيدٌ مالي.
    same("٩. **ولا دينارَ تحرّك بالتسعير** — لا كلفةَ ولا قيدَ ولا دفعةَ ولا أمر",
      await moneyOf(p1), beforePrice);

    const f1b = await followupOf(p1);
    const priceEvent = (f1b?.events ?? []).find((e: any) => e.eventType === "commercial_price_set");
    same("١٠. **والحدثُ يحمل كلَّ ما يحتاجه المراجع**",
      [priceEvent?.payload?.previousPrice, priceEvent?.payload?.finalPrice,
        priceEvent?.payload?.difference, priceEvent?.payload?.percentageDifference,
        priceEvent?.payload?.changed],
      [1_500_000, 1_200_000, -300_000, -20, true]);
    same("    ومعه مَن قرّره ولماذا",
      [priceEvent?.payload?.setByUserId, priceEvent?.actorName, priceEvent?.reason],
      [MGR, "مدير الفرع", "ساوم المريض على السعر"]);
    same("    ومعاينةُ الطبيب **بقيت بسعرها الأصلي مختومة**",
      Number((await q(`SELECT device_cost FROM medical_exams WHERE patient_id = $1 ORDER BY id LIMIT 1`, [p1]))[0].device_cost),
      1_500_000);
    //  **والزيادةُ مسموحة**: مريضٌ عاد والأسعار تغيّرت — ثم يُعاد إلى ما نريد.
    same("١١. **والزيادةُ مسموحة** — قرارٌ تجاريّ لا حدَّ أعلى له",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
        { finalPrice: 1_900_000, reason: "تغيّرت الأسعار" })).status, 200);
    same("    والمسؤولُ العام يحدّده كذلك",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.admin,
        { finalPrice: 1_200_000, reason: "إعادة إلى المتّفق" })).body?.followup?.approvedPrice,
      1_200_000);
    same("    **وتثبيتُ السعر كما هو يُقبل بلا سبب** — ليس قراراً يُبرَّر",
      (await http("POST", `/api/followups/${f1.id}/commercial-price`, S.mgr,
        { finalPrice: 1_200_000 })).status, 200);

    // ══ ١٢. **وبابُ الطلب القديم مغلق** ═══════════════════════════════
    const oldPath = await http("POST", `/api/followups/${f1.id}/price-request`, S.recv,
      { proposedPrice: 900_000, reason: "price" });
    same("١٢. **نقطةُ الطلب القديمة تُردّ** — لا يُنشأ طلبٌ جديد بعد اليوم",
      oldPath.status, 400);
    check(String(oldPath.body?.error ?? "").includes("مدير"),
      "    برسالةٍ تقول مَن يفعلها الآن", String(oldPath.body?.error));
    same("    ولا صفَّ كُتب ولا سعرَ تحرّك",
      [(await q(`SELECT 1 FROM price_change_requests WHERE followup_id=$1`, [f1.id])).length,
        (await followupOf(p1))?.approvedPrice], [0, 1_200_000]);
    //  ويُردّ لمديرِ الفرع كذلك: البابُ مغلقٌ على الجميع لا على دورٍ بعينه.
    same("    **ويُردّ لمديرِ الفرع والمسؤول كذلك** — الباب مغلقٌ لا مقيَّد",
      [(await http("POST", `/api/followups/${f1.id}/price-request`, S.mgr,
        { proposedPrice: 900_000, reason: "price" })).status,
        (await http("POST", `/api/followups/${f1.id}/price-request`, S.admin,
          { proposedPrice: 900_000, reason: "price" })).status], [400, 400]);

    // ══ ١٣. إشارةُ الطبيب — **تسليمٌ لا بيع** ══════════════════════════
    console.log("\n── إشارة رغبة الشراء ──");
    const beforeSignal = await moneyOf(p1);
    //  **قرارُ المريض يسجّله مَن سمعه**: الطبيبُ وهو يخرج من غرفته، أو
    //  الاستعلامات وقد وقف المريضُ أمامه بعدها — ولا يُشترط أحدٌ بعينه.
    same("١٣. **والخبيرُ لا يسجّله** — ليس من مسؤولي المتابعة",
      (await http("POST", `/api/followups/${f1.id}/purchase-interest`, S.expert, {})).status, 403);
    same("    ولا المحاسب",
      (await http("POST", `/api/followups/${f1.id}/purchase-interest`, S.acct, {})).status, 403);
    const signal = await http("POST", `/api/followups/${f1.id}/purchase-interest`, S.doc, {});
    same("١٤. **والطبيبُ يسجّله**", signal.status, 200);
    same("    والرايةُ محفوظةٌ بصاحبها",
      [Boolean(signal.body?.followup?.purchaseInterestAt),
        signal.body?.followup?.purchaseInterestByName], [true, "د. المعاين"]);
    //  **ولا شيءَ آخر تغيّر إطلاقاً**.
    same("١٥. **ولا حالةَ تغيّرت ولا سعرَ تحرّك ولا ديناراً تقيّد**",
      [signal.body?.followup?.status, signal.body?.followup?.approvedPrice,
        signal.body?.followup?.priceSource],
      [statusBeforePrice, 1_200_000, "manager_set"]);
    same("    والمالُ ساكنٌ تماماً", await moneyOf(p1), beforeSignal);
    //  والضغطةُ المكرّرة لا تُنتج حدثاً ثانياً ولا تنسبها إلى آخر مَن مرّ.
    //  **والاستقبالُ يسجّله أيضاً** — لكنّ الرايةَ مرفوعةٌ فلا تُنسَب إليه.
    const signalAgain = await http("POST", `/api/followups/${f1.id}/purchase-interest`, S.recv, {});
    same("١٦. **والضغطةُ المكرّرة لا تُنشئ حدثاً ثانياً**",
      [signalAgain.status, signalAgain.body?.alreadySignaled,
        signalAgain.body?.followup?.purchaseInterestByName],
      [200, true, "د. المعاين"]);
    same("    وحدثُ الإشارة واحدٌ في التاريخ",
      eventTypes(await followupOf(p1))
        .filter((t: string) => t === "purchase_interest_signaled").length, 1);

    // ══ ١٠. الخبيرُ شرطٌ، ثم يؤكّد الموظّف فيقع البيع ═════════════════
    console.log("\n── تأكيد الشراء من الاستقبال مباشرةً ──");
    //  بلا خبير **وبلا اختيارٍ في الجسم**: يُردّ برسالةٍ تقول ما يُفعَل،
    //  ولا تصنيعَ يبدأ. والنافذةُ اليوم تسأل عن الخبير في مكانه — لكنّ
    //  الخادم يبقى الحارس: طلبٌ ناقصٌ يُردّ ولو أرسلته واجهةٌ قديمة.
    const noExpertYet = await http("POST", `/api/followups/${f1.id}/confirm-purchase`, S.recv, {});
    same("١٠. **بلا خبيرٍ لا يُؤكَّد الشراء**", noExpertYet.status, 400);
    check(String(noExpertYet.body?.error ?? "").includes("الخبير"),
      "    ورسالتُه تقول ما يُفعَل لا «طلب غير صالح»", String(noExpertYet.body?.error));
    same("    ولا أمرَ وُلد",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id = $1`, [p1])).length, 0);

    //  والنقطةُ المستقلّة تبقى — «تغيير الخبير» متاحٌ ولا يُشترَط.
    same("١١. (الاستعلامات تختار الخبير)",
      (await http("POST", `/api/followups/${f1.id}/expert`, S.recv,
        { expertUserId: EXPERT })).status, 200);

    // ══ ١٢. السعرُ لا يُهرَّب من جسم الطلب ═════════════════════════════
    //  الخادم يقرأ `approved_price` من الصفّ تحت القفل، فرقمٌ في الجسم
    //  يُتجاهَل كأنه لم يُرسَل.
    const smuggledPrice = await http("POST", `/api/followups/${f1.id}/confirm-purchase`, S.recv,
      { approvedPrice: 1, cost: 1, price: 1, expertUserId: EXPERT2 });
    same("١٢. تأكيدُ الاستعلامات ينجح **بلا اعتمادِ أحد**", smuggledPrice.status, 200);

    // ══ ١٣. الضغطة المزدوجة ═══════════════════════════════════════════
    //  تأكيدان **متزامنان** — وأحدهما فقط يجوز أن يُنشئ أمراً. والأوّل وقع
    //  أعلاه، فهذان يصطدمان بـ`converted` ويُردّان.
    const [a1, a2] = await Promise.all([
      http("POST", `/api/followups/${f1.id}/confirm-purchase`, S.recv, {}),
      http("POST", `/api/followups/${f1.id}/confirm-purchase`, S.mgr, {}),
    ]);
    const okCount = [smuggledPrice, a1, a2].filter((r) => r.status === 200).length;
    same("١٣. **الاستقبال يؤكّد الشراء** — واحدٌ فقط نجح", okCount, 1);
    check([a1, a2].some((r) => r.status === 409),
      "١٥. **والثاني رُدّ بتعارضٍ صريح لا بصمت**",
      JSON.stringify([a1.status, a2.status]));
    const orders = await q(
      `SELECT id, purpose, status, expert_user_id FROM prosthetic_work_orders WHERE patient_id = $1`, [p1]);
    same("   **ولا أمرَي بناءٍ وُلدا**", orders.length, 1);

    const f1c = await followupOf(p1);
    same("١٤. والمتابعة صارت `converted` مربوطةً بأمرها",
      [f1c?.status, f1c?.convertedWorkOrderId === Number(orders[0].id)],
      ["converted", true]);
    same("   **والسعرُ المحجوز هو المعتمد لا سعر المعاينة**",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p1]))[0].total_cost),
      1_200_000);
    same("   وقيدُ الكلفة كُتب بالسعر المعتمد",
      Number((await q(`SELECT COALESCE(SUM(amount),0)::int s FROM cost_entries WHERE patient_id = $1`, [p1]))[0].s),
      1_200_000);
    check(eventTypes(f1c).includes("purchase_confirmed") && eventTypes(f1c).includes("converted"),
      "   وسجلُّ التأكيد والتحويل موجودان معاً", JSON.stringify(eventTypes(f1c)));
    same("   **والخبيرُ هو المحفوظ لا ما هُرِّب في الجسم**",
      Number(orders[0].expert_user_id), EXPERT);

    // ══ ٢٢. النقطة القديمة لا تلتفّ على الاعتماد ══════════════════════
    console.log("\n── لا التفاف على الاعتماد ──");
    const p2 = await mkPatient("الالتفاف");
    const c2 = await mkCase(p2);
    await signExam(p2, S.doc, { deviceCost: 900_000 });
    const f2 = await followupOf(p2);
    same("(متابعةٌ حيّة بسعر ٩٠٠ ألف)", f2?.approvedPrice, 900_000);

    //  §4.jh: المديرُ يطلب بسبب — والحارسُ يردّه قبل أن يصير طلباً.
    const mgrCase = await http("PATCH", `/api/patients/${p2}/cases/${c2}`, S.mgr, { cost: 300_000, reason: "تعديل" });
    same("٢٢. **مديرُ الفرع لا يعدّل كلفة الحالة بعد التوقيع**", mgrCase.status, 409);
    same("   والكلفة لم تتغيّر",
      Number((await q(`SELECT cost FROM patient_cases WHERE id = $1`, [c2]))[0].cost), 0);

    const mgrTotal = await http("PUT", `/api/patients/${p2}`, S.mgr,
      { name: `${MARK} الالتفاف`, totalCost: 250_000, branchId: 1 });
    same("   **ولا يعدّل `total_cost` من «تعديل مريض»**",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p2]))[0].total_cost), 0);
    //  §4.jh: الكلفةُ في «تعديل مريض» للمسؤول وحده — وغيرُه يُردّ صراحةً (٤٠٣ برمزه) لا يُسقَط صامتاً.
    check(mgrTotal.status === 403 && mgrTotal.body?.code === "cost_requires_approval",
      "   ويُبلَّغ بأن الكلفة لم تُعدَّل — لا إسقاطٌ صامت", JSON.stringify(mgrTotal.body));

    //  والمسؤولُ العام **ليس مستثنى**: صلاحيةُ الاعتماد لا تعني تخطّي التاريخ.
    const admCase = await http("PATCH", `/api/patients/${p2}/cases/${c2}`, S.admin, { cost: 400_000 });
    same("ب٤. **والمسؤول العام كذلك لا يعدّل كلفة الحالة مباشرةً**", admCase.status, 409);
    const admTotal = await http("PUT", `/api/patients/${p2}`, S.admin,
      { name: `${MARK} الالتفاف`, totalCost: 400_000, branchId: 1 });
    same("   **ولا `total_cost` من «تعديل مريض»**",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p2]))[0].total_cost), 0);
    check(typeof admTotal.body?.costNote === "string",
      "   ويُبلَّغ صراحةً — لا إسقاطٌ صامت", JSON.stringify(admTotal.body?.costNote));

    //  …لكنه يستطيع بالطريق الرسمي — **خطوةً واحدة الآن لا خطوتين**.
    const admSet = await http("POST", `/api/followups/${f2.id}/commercial-price`, S.admin,
      { finalPrice: 400_000, reason: "تسعير المسؤول" });
    same("   والمسؤول **يستطيع** بالطريق الرسمي — بخطوةٍ واحدة",
      [admSet.status, admSet.body?.followup?.approvedPrice], [200, 400_000]);
    const f2hist = await followupOf(p2);
    const admEv = (f2hist?.events ?? []).find((e: any) => e.eventType === "commercial_price_set");
    same("   **والتاريخ يحفظ القديم والجديد**",
      [admEv?.payload?.previousPrice, admEv?.payload?.finalPrice], [900_000, 400_000]);

    // ══ ب١. لا تجاوز لاعتماد الشراء من النقاط القديمة ══════════════════
    console.log("\n── لا تجاوز من النقاط القديمة ──");
    const bypassBody = { expertUserId: EXPERT, serviceType: "prosthetic", cost: 111_111 };
    //  الثلاثةُ الأُوَل تصل النقطتين فعلاً، فيوقفها حارسُ المتابعة بـ409.
    //  والطبيبُ لا يصلهما أصلاً (403 من التخويل القائم) — والنتيجة واحدة:
    //  لا بناءَ يبدأ من خارج المسار، والاختبار يفرّق بين الطبقتين لا يخلطهما.
    for (const [who, sess] of [["الاستقبال", S.recv], ["مدير الفرع", S.mgr],
      ["المسؤول العام", S.admin]] as any[]) {
      same(`ب١. **${who} لا يبدأ تصنيعاً من «تخصيص» ومتابعةٌ حيّة**`,
        (await http("POST", `/api/patients/${p2}/assign-manufacturing`, sess, bypassBody)).status,
        409);
      same(`     ولا من /api/manufacturing/orders`,
        (await http("POST", "/api/manufacturing/orders", sess,
          { patientId: p2, ...bypassBody })).status, 409);
    }
    const docBypass = [
      (await http("POST", `/api/patients/${p2}/assign-manufacturing`, S.doc, bypassBody)).status,
      (await http("POST", "/api/manufacturing/orders", S.doc, { patientId: p2, ...bypassBody })).status,
    ];
    check(docBypass.every((st) => st === 403 || st === 409),
      "ب١. **والطبيبُ كذلك لا يبدأ منهما** (يُردّ بالتخويل القائم أصلاً)",
      JSON.stringify(docBypass));
    same("     **ولا أمرَ تصنيعٍ وُلد من أيٍّ منها**",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id = $1`, [p2])).length, 0);
    same("     ولا كلفةَ تحرّكت",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p2]))[0].total_cost), 0);

    //  والمسارُ الوحيد يعمل: خبير ⟶ تأكيدُ الاستقبال. **بلا طبيبٍ ولا مسؤول.**
    await http("POST", `/api/followups/${f2.id}/expert`, S.recv, { expertUserId: EXPERT });
    const onlyPath = await http("POST", `/api/followups/${f2.id}/confirm-purchase`, S.recv, {});
    same("     **والمسار الرسمي وحده يُنشئ البناء** — بضغطة الاستقبال", onlyPath.status, 200);
    same("     ولم يمرّ بحالة اعتمادٍ إطلاقاً",
      (await q(`SELECT 1 FROM post_exam_followup_events
                 WHERE followup_id = $1 AND to_status = 'purchase_approval_pending'`,
      [f2.id])).length, 0);
    const p2orders = await q(
      `SELECT id, expert_user_id FROM prosthetic_work_orders WHERE patient_id = $1`, [p2]);
    same("     أمرٌ واحد بالسعر المعتمد",
      [p2orders.length,
        Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [p2]))[0].total_cost)],
      [1, 400_000]);

    //  ومريضٌ **بلا متابعة حيّة** يبقى على سلوكه القديم حرفاً بحرف.
    const pLegacy = await mkPatient("بلا متابعة");
    await mkCase(pLegacy);
    await q(`INSERT INTO medical_exams (patient_id, case_type, branch_id, doctor_id,
               doctor_name, diagnosis, prescription, device_cost, version, signed_at)
             VALUES ($1,'prosthetic',1,$2,'د. قديم','تشخيص','{}'::jsonb,250000,1,NOW())`,
      [pLegacy, DOC]);
    same("     (ولا متابعةَ لهذا — كُتبت المعاينة مباشرةً)",
      (await q(`SELECT 1 FROM post_exam_followups WHERE patient_id=$1`, [pLegacy])).length, 0);
    same("ب١. **ومريضٌ بلا متابعة حيّة يبقى على المسار القديم**",
      (await http("POST", `/api/patients/${pLegacy}/assign-manufacturing`, S.recv,
        { expertUserId: EXPERT, serviceType: "prosthetic", cost: 0 })).status, 201);

    // ══ ١٧–١٩. الإغلاق وإعادة الفتح ═══════════════════════════════════
    console.log("\n── الإغلاق وإعادة الفتح ──");
    const p3 = await mkPatient("المغلق");
    await mkCase(p3);
    await signExam(p3, S.doc, { deviceCost: 800_000 });
    const f3 = await followupOf(p3);

    same("١٨. الإغلاق بلا سبب يُردّ",
      (await http("POST", `/api/followups/${f3.id}/close`, S.recv, {})).status, 400);
    const closed = await http("POST", `/api/followups/${f3.id}/close`, S.recv,
      { reason: "chose_other_center", note: "ذهب لمركز آخر" });
    same("   والإغلاق بسببٍ منظَّم يُقبل",
      [closed.status, closed.body?.status, closed.body?.closedReason],
      [200, "closed_without_purchase", "chose_other_center"]);

    const f3closed = await followupOf(p3);
    same("١٨. **والتاريخ كلّه محفوظ بعد الإغلاق**",
      eventTypes(f3closed).includes("followup_created"), true);
    same("   والمعاينةُ والحالةُ باقيتان",
      [(await q(`SELECT 1 FROM medical_exams WHERE patient_id=$1`, [p3])).length,
        (await q(`SELECT 1 FROM patient_cases WHERE patient_id=$1`, [p3])).length], [1, 1]);
    const codeBefore = (await q(`SELECT patient_code FROM patients WHERE id=$1`, [p3]))[0].patient_code;

    const eventsBeforeReopen = (f3closed?.events ?? []).length;
    const reopened = await http("POST", `/api/followups/${f3.id}/reopen`, S.recv,
      { toStatus: "awaiting_patient_decision", note: "عاد المريض" });
    same("١٩. إعادةُ الفتح ⟶ «بانتظار قرار المريض»",
      [reopened.status, reopened.body?.status], [200, "awaiting_patient_decision"]);
    const f3re = await followupOf(p3);
    check((f3re?.events ?? []).length === eventsBeforeReopen + 1,
      "   **وحدثٌ جديد يُضاف — لا القديم يُعدَّل**",
      `${eventsBeforeReopen} ⟶ ${(f3re?.events ?? []).length}`);
    check(eventTypes(f3re).includes("reopened") && eventTypes(f3re).includes("closed_without_purchase"),
      "   والإغلاقُ السابق باقٍ في السرد", JSON.stringify(eventTypes(f3re)));
    same("   ورمزُ المريض لم يتغيّر",
      (await q(`SELECT patient_code FROM patients WHERE id=$1`, [p3]))[0].patient_code, codeBefore);
    //  ══ **إعادةُ الفتح لا تخترع موعداً** ══════════════════════════════
    //  النافذةُ كانت تُفتح وحقلُ الموعد مملوءاً بأسبوعٍ من اليوم، فمَن أراد
    //  إعادةَ الفتح وحدها يضغط «حفظ» فيصير الملفّ **«مؤجَّل — متابعة»**
    //  بموعدٍ لم يقرّره أحد ويخرج من الطابور. الجسمُ الآن يخلو من الموعد،
    //  والخادمُ يجب أن يعيده حيّاً بانتظار القرار **بلا `next_follow_up_at`**.
    same("١٩ب. **بلا موعد ⟶ بانتظار قرار المريض، ولا موعدَ يُكتب**",
      [(await followupOf(p3))?.status, (await followupOf(p3))?.nextFollowUpAt,
        (await followupOf(p3))?.noScheduledFollowUp],
      ["awaiting_patient_decision", null, false]);
    same("   والعمودُ في القاعدة فارغٌ فعلاً — لا في الردّ وحده",
      (await q(`SELECT next_follow_up_at FROM post_exam_followups WHERE id=$1`,
        [f3.id]))[0].next_follow_up_at, null);

    //  **وبتاريخٍ صريح: تأجيلٌ مقصود** — القرارُ الآخر يعمل كما هو.
    await http("POST", `/api/followups/${f3.id}/close`, S.recv, { reason: "price" });
    const reDated = await http("POST", `/api/followups/${f3.id}/reopen`, S.recv,
      { toStatus: "follow_up", nextFollowUpAt: "2026-09-01T09:00:00Z" });
    same("١٩ج. **وبتاريخٍ صريح ⟶ مؤجَّل بذلك الموعد**",
      [reDated.status, reDated.body?.status,
        String(reDated.body?.nextFollowUpAt).slice(0, 10)],
      [200, "follow_up", "2026-09-01"]);
    //  وتُعاد إلى حالٍ حيّة كي لا تتأثّر بقيةُ السيناريوهات على هذا الصفّ.
    await http("POST", `/api/followups/${f3.id}/close`, S.recv, { reason: "price" });
    await http("POST", `/api/followups/${f3.id}/reopen`, S.recv,
      { toStatus: "awaiting_patient_decision" });

    // ══ الحالةُ القديمة لا تُكتب فوق الجديدة ══════════════════════════
    //  هذا ما يعزل حارسَ المتابعة نفسه: حارسُ «تخصيص» القائم يمنع أمرين،
    //  لكنه لا يعرف شيئاً عن انتقالٍ من حالةٍ بائتة. فمَن فتح الصفحة قبل
    //  الإغلاق ثم ضغط «تأجيل» يجب أن يُردّ — لا أن يُحيي متابعةً مغلقة.
    console.log("\n── لا كتابةَ فوق حالةٍ تغيّرت ──");
    const pStale = await mkPatient("البائت");
    await mkCase(pStale);
    await signExam(pStale, S.doc, { deviceCost: 650_000 });
    const fStale = await followupOf(pStale);
    await http("POST", `/api/followups/${fStale.id}/close`, S.recv, { reason: "not_convinced" });
    const staleDefer = await http("POST", `/api/followups/${fStale.id}/defer`, S.recv,
      { reason: "needs_time", noScheduledFollowUp: true });
    same("**تأجيلٌ على متابعةٍ أُغلقت للتوّ ⟶ تعارضٌ صريح**", staleDefer.status, 409);
    same("   ولم تُحيَ المتابعة المغلقة",
      (await followupOf(pStale))?.status, "closed_without_purchase");
    check(String(staleDefer.body?.error ?? "").includes("حدّث الصفحة"),
      "   والرسالة تطلب تحديث الصفحة لا تصمت", JSON.stringify(staleDefer.body));

    //  وضغطتان **متزامنتان** على انتقالين متنافيين: واحدةٌ تفوز لا كلتاهما.
    const pRace = await mkPatient("السباق");
    await mkCase(pRace);
    await signExam(pRace, S.doc, { deviceCost: 550_000 });
    const fRace = await followupOf(pRace);
    const [r1, r2] = await Promise.all([
      http("POST", `/api/followups/${fRace.id}/accept-price`, S.recv, {}),
      http("POST", `/api/followups/${fRace.id}/accept-price`, S.recv, {}),
    ]);
    same("**وقبولان متزامنان ⟶ واحدٌ فقط ينجح**",
      [r1, r2].filter((r) => r.status === 200).length, 1);
    check([r1, r2].some((r) => r.status === 409),
      "   والثاني تعارضٌ صريح لا صمت", JSON.stringify([r1.status, r2.status]));
    const fRaceEnd = await followupOf(pRace);
    same("   والحالة انتقلت مرّةً واحدة", fRaceEnd?.status, "purchase_approval_pending");
    same("   **وحدثُ القبول كُتب مرّةً واحدة لا مرّتين**",
      eventTypes(fRaceEnd).filter((t: string) => t === "patient_accepted_price").length, 1);

    // ══ ٢٠. لا حلقةَ تُعاد للتأجيل أو الرفض أو إعادة الفتح ═════════════
    same("٢٠. **ولا حلقةُ جهازٍ أُنشئت خلال ذلك كلّه**",
      (await q(`SELECT 1 FROM patient_device_episodes WHERE patient_id = $1`, [p3])).length, 0);

    // ══ ١٧. لا إغلاق تلقائي ═══════════════════════════════════════════
    const p4 = await mkPatient("المتروك");
    await mkCase(p4);
    await signExam(p4, S.doc, { deviceCost: 700_000 });
    const f4 = await followupOf(p4);
    await http("POST", `/api/followups/${f4.id}/defer`, S.recv,
      { reason: "needs_time", nextFollowUpAt: "2020-01-01T09:00:00Z" });
    const f4after = await followupOf(p4);
    same("١٧. **موعدٌ فات بسنوات ولا إغلاقَ تلقائي**", f4after?.status, "follow_up");
    check((await http("GET", "/api/followups?filter=overdue", S.admin)).body
      ?.some((r: any) => r.id === f4.id),
      "   ويظهر في «متأخّر عن المتابعة» بدل أن يُغلق", "");

    // ══ ٢١. عزل الفروع ════════════════════════════════════════════════
    console.log("\n── عزل الفروع ──");
    const pB2 = await mkPatient("مريض ذي قار", 2);
    await mkCase(pB2, 2);
    await signExam(pB2, S.docB2, { deviceCost: 600_000 });
    const fB2 = await followupOf(pB2, S.admin);
    check(fB2 !== null, "(متابعةُ الفرع ٢ فُتحت)", JSON.stringify(fB2));

    same("٢١. **موظّف بغداد لا يقرأ متابعة ذي قار**",
      (await http("GET", `/api/followups/patient/${pB2}`, S.recv)).status, 403);
    same("   ولا يسجّل عليها قراراً",
      (await http("POST", `/api/followups/${fB2.id}/defer`, S.recv,
        { reason: "needs_time", noScheduledFollowUp: true })).status, 403);
    same("   **واستعلاماتُ بغداد لا تؤكّد شراء ذي قار**",
      (await http("POST", `/api/followups/${fB2.id}/confirm-purchase`, S.recv, {})).status, 403);
    same("   ولا مديرُ فرعها",
      (await http("POST", `/api/followups/${fB2.id}/confirm-purchase`, S.mgr, {})).status, 403);
    const listRecv = (await http("GET", "/api/followups", S.recv)).body ?? [];
    check(!listRecv.some((r: any) => r.patientId === pB2),
      "   **وشاشةُ المتابعة لا تعبر الفرع**", JSON.stringify(listRecv.map((r: any) => r.patientId)));
    check((await http("GET", "/api/followups", S.admin)).body?.some((r: any) => r.patientId === pB2),
      "   والمسؤول يرى الفروع كلّها", "");

    // ══ طابور «بانتظار موافقتي» ═══════════════════════════════════════
    console.log("\n── طابور الاعتماد ──");
    const qDoc = (await http("GET", "/api/followups/approvals", S.doc)).body;
    same("طابورُ الطبيب مفتوح", qDoc?.mayApprove, true);
    const qMgr = (await http("GET", "/api/followups/approvals", S.mgr)).body;
    same("**وطابورُ مديرِ الفرع فارغٌ — لا يعتمد سعراً**",
      [qMgr?.mayApprove, qMgr?.priceApprovals?.length], [false, 0]);
    //  **والشراءُ لم يعد فيه إطلاقاً**: خرج من طابور الاعتماد، فلا مهامَّ
    //  روتينية تُغرق شاشة الطبيب. والحقلُ نفسه لم يعد يُرجَع.
    same("**ولا حقلَ «اعتماد شراء» في الطابور أصلاً**",
      Object.prototype.hasOwnProperty.call(qDoc ?? {}, "purchaseApprovals"), false);

    // ══ الطلبُ القديم المعلَّق — **يُحسَم ولا يُنشَأ** ═══════════════════
    //  توافقٌ رجعي: صفوفٌ كانت معلَّقةً لحظةَ النشر لا يجوز أن تتجمّد. تُصنَع
    //  هنا **في القاعدة مباشرةً** لأن نقطة إنشائها أُغلقت — وهذا هو الحال
    //  الذي يجده النظامُ على الإنتاج بالضبط.
    console.log("\n── طلبٌ قديمٌ معلَّق ──");
    const mkLegacyPending = async (label: string, price: number, proposed: number) => {
      const pG = await mkPatient(`قديمٌ معلَّق ${label}`);
      await mkCase(pG);
      await signExam(pG, S.doc, { deviceCost: price });
      const fG = await followupOf(pG);
      const id = Number((await q<{ id: number }>(
        `INSERT INTO price_change_requests
           (followup_id, patient_id, branch_id, current_price, proposed_price, reason,
            status, requested_by, requested_by_name)
         VALUES ($1,$2,1,$3,$4,'price','pending',$5,'موظّف قديم') RETURNING id`,
        [fG.id, pG, price, proposed, RECV]))[0].id);
      await q(`UPDATE post_exam_followups SET status='price_approval_pending' WHERE id=$1`, [fG.id]);
      return { patientId: pG, followupId: fG.id, requestId: id };
    };
    const leg = await mkLegacyPending("للرفض", 500_000, 100_000);
    same("**والاستقبالُ لا يحسمه**",
      (await http("POST", `/api/price-requests/${leg.requestId}/decide`, S.recv,
        { decision: "approve" })).status, 403);
    //  **ومديرُ الفرع كذلك**: قد يكون رفعَ سعرٍ وقّع الطبيبُ على أصله، فيُحكَم
    //  بقانون يومه لا بسلطته التجارية الجديدة.
    same("**ومديرُ الفرع لا يحسمه** — يُحكَم بقانون يومه",
      (await http("POST", `/api/price-requests/${leg.requestId}/decide`, S.mgr,
        { decision: "approve" })).status, 403);
    const rej = await http("POST", `/api/price-requests/${leg.requestId}/decide`, S.doc,
      { decision: "reject", note: "تخفيضٌ كبير" });
    same("الرفضُ يُقبل من الطبيب", rej.status, 200);
    same("   **والسعر المعتمد لم يتغيّر**", rej.body?.followup?.approvedPrice, 500_000);
    same("   **والحالة حيّةٌ لا ميتة**", rej.body?.followup?.status, "awaiting_patient_decision");
    const f5ev = await followupOf(leg.patientId);
    check(eventTypes(f5ev).includes("price_rejected"),
      "   والرفضُ مسجَّل في التاريخ", JSON.stringify(eventTypes(f5ev)));
    //  **والسجلُّ التاريخي يبقى مقروءاً** — لا يُمحى ولا يُعاد كتابتُه.
    same("   **وصفُّ الطلب باقٍ مقروءاً بحالته**",
      (await q<{ status: string }>(`SELECT status FROM price_change_requests WHERE id=$1`,
        [leg.requestId]))[0].status, "rejected");
    check(((await followupOf(leg.patientId))?.priceRequests ?? []).length === 1,
      "   ويصل الواجهةَ مع الملفّ كما كان");

    same("**واعتمادُ طلبٍ حُسم يُردّ بتعارض**",
      (await http("POST", `/api/price-requests/${leg.requestId}/decide`, S.doc,
        { decision: "approve" })).status, 409);

    //  والاعتمادُ نفسُه يبقى عاملاً — والصفُّ يمضي إلى «بانتظار تأكيد المريض».
    const legOk = await mkLegacyPending("للاعتماد", 800_000, 600_000);
    const legApprove = await http("POST", `/api/price-requests/${legOk.requestId}/decide`,
      S.doc, { decision: "approve" });
    same("**واعتمادُ القديم يبقى عاملاً**",
      [legApprove.status, legApprove.body?.followup?.approvedPrice,
        legApprove.body?.followup?.priceSource, legApprove.body?.followup?.status],
      [200, 600_000, "approved_change", "price_approved_waiting_patient"]);
    //  **ومديرُ الفرع يسعّر فوقه**: الملفُّ لا يبقى أسيرَ مسارٍ انقرض.
    same("   **ومديرُ الفرع يسعّره بعدها مباشرة**",
      (await http("POST", `/api/followups/${legOk.followupId}/commercial-price`, S.mgr,
        { finalPrice: 650_000, reason: "اتّفاق نهائي" })).body?.followup?.priceSource,
      "manager_set");

    // ══ ٢٥. لا backfill تاريخي ════════════════════════════════════════
    console.log("\n── لا backfill ──");
    const pOld = await mkPatient("قديمٌ بمعاينة");
    const cOld = await mkCase(pOld);
    await q(`INSERT INTO medical_exams (patient_id, case_id, case_type, branch_id, doctor_id,
               doctor_name, diagnosis, prescription, device_cost, version, signed_at)
             VALUES ($1,$2,'prosthetic',1,$3,'د. قديم','تشخيص','{}'::jsonb,400000,1,NOW() - interval '2 years')`,
      [pOld, cOld, DOC]);
    same("٢٥. **معاينةٌ كُتبت مباشرةً في القاعدة لا تُولّد متابعة**",
      (await q(`SELECT 1 FROM post_exam_followups WHERE patient_id = $1`, [pOld])).length, 0);
    same("   والمريض القديم لا يظهر في الطوابير",
      ((await http("GET", "/api/followups", S.admin)).body ?? [])
        .filter((r: any) => r.patientId === pOld).length, 0);

    // ══ ٢٣–٢٤. الخبير: قبل بدء العمل وبعده ════════════════════════════
    console.log("\n── تغيير الخبير ──");
    const woId = Number(orders[0].id);
    const before = await http("PATCH", `/api/manufacturing/orders/${woId}/reassign`, S.recv,
      { newExpertUserId: EXPERT, reason: "تبديل" });
    same("٢٣. **الاستعلامات يغيّر الخبير قبل بدء العمل**", before.status, 200);
    await q(`UPDATE prosthetic_work_orders SET started_at = NOW() WHERE id = $1`, [woId]);
    const after = await http("PATCH", `/api/manufacturing/orders/${woId}/reassign`, S.recv,
      { newExpertUserId: EXPERT, reason: "تبديل بعد البدء" });
    same("٢٤. **وبعد بدء العمل يُردّ** — بدلالة النظام لا بمرحلةٍ مخترَعة",
      after.status, 409);
    same("   والمدير يبقى قادراً (مخرج الإدارة)",
      (await http("PATCH", `/api/manufacturing/orders/${woId}/reassign`, S.mgr,
        { newExpertUserId: EXPERT, reason: "قرار إداري" })).status, 200);

    // ══ ب٢. الخبير: اقتراحُ الطبيب يُبذَر، والاستعلامات تقرّر ═════════
    console.log("\n── الخبير ──");
    const pExp = await mkPatient("الخبير");
    await mkCase(pExp);
    const expSigned = await http("POST", `/api/medical/patients/${pExp}/exams`, S.doc, {
      idempotencyKey: crypto.randomUUID(),
      caseType: "prosthetic", diagnosis: "بتر", prescription: {},
    });
    //  ══ **اقتراحُ السعر والخبير صارا خطوةً منفصلة عن التوقيع** ═══════════
    //  الشاشةُ الطبّية لا ترسل `deviceCost`/`proposedExpertUserId` عند
    //  التوقيع بعد اليوم (القسمُ 4.b/4.f) — فيُثبَّتان هنا بعده مباشرةً،
    //  على الصفَّين معاً تماماً كما كانت `ensureFollowupForSignedExam`
    //  تكتبهما وقت التوقيع.
    {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL app.allow_exam_edit = 'on'`);
        await client.query(
          `UPDATE medical_exams SET device_cost=$2, proposed_expert_user_id=$3 WHERE id=$1`,
          [expSigned.body.id, 700_000, EXPERT]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      await q(`UPDATE post_exam_followups
                 SET approved_price=700000, selected_expert_user_id=$2
                 WHERE medical_exam_id=$1`, [expSigned.body.id, EXPERT]);
    }
    const fExp = await followupOf(pExp);
    same("ب٢. **خبيرُ الطبيب المقترَح يُبذَر في المتابعة**",
      fExp?.selectedExpertUserId, EXPERT);
    check(typeof fExp?.selectedExpertName === "string",
      "     ويصل الواجهة باسمه لا برقمه", JSON.stringify(fExp?.selectedExpertName));

    const chg = await http("POST", `/api/followups/${fExp.id}/expert`, S.recv,
      { expertUserId: EXPERT2 });
    same("     **والاستعلامات تغيّره**",
      [chg.status, chg.body?.selectedExpertUserId], [200, EXPERT2]);
    same("     **ولا تصنيعَ بدأ بالتغيير**",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pExp])).length, 0);
    const fExpEv = await followupOf(pExp);
    const expEv = (fExpEv?.events ?? []).find((e: any) => e.eventType === "expert_selected");
    same("     والحدث يحفظ القديم والجديد",
      [expEv?.payload?.oldExpertUserId, expEv?.payload?.newExpertUserId], [EXPERT, EXPERT2]);
    same("     وخبيرٌ من فرعٍ آخر يُردّ",
      (await http("POST", `/api/followups/${fExp.id}/expert`, S.recv,
        { expertUserId: DOC_B2 })).status, 400);

    await http("POST", `/api/followups/${fExp.id}/accept-price`, S.recv, {});
    //  **الاعتماد لا يقبل خبيراً من الجسم**: يُهرَّب EXPERT فيُتجاهَل.
    //  والطبيبُ المخوَّل يُقبل هنا كما يُقبل الاستقبال — مرونةٌ لا تبعيّة.
    const smuggle = await http("POST", `/api/followups/${fExp.id}/approve-purchase`, S.doc,
      { expertUserId: EXPERT });
    same("ب٢. اعتماد الشراء نجح", smuggle.status, 200);
    const expOrder = await q(
      `SELECT expert_user_id FROM prosthetic_work_orders WHERE patient_id=$1`, [pExp]);
    same("     **والمُسنَد هو المحفوظ لا المهرَّب في الطلب**",
      Number(expOrder[0].expert_user_id), EXPERT2);
    //  **وبعد التحويل يُردّ بتعارضٍ لا بمنع**: الاستقبالُ يملك الصلاحية،
    //  والملفُّ هو مَن تحوّل — فرمزُ الردّ يقول حالة الصفّ لا صفةَ الطالب.
    const afterConv = await http("POST", `/api/followups/${fExp.id}/expert`, S.recv,
      { expertUserId: EXPERT });
    same("     وبعد التحويل لا يُغيَّر الخبير من المتابعة", afterConv.status, 409);

    //  ومتابعةٌ بلا خبير: الاعتماد يُردّ ويطلب اختياره.
    const pNoExp = await mkPatient("بلا خبير");
    await mkCase(pNoExp);
    await signExam(pNoExp, S.doc, { deviceCost: 300_000 });
    const fNoExp = await followupOf(pNoExp);
    same("     (بلا خبيرٍ مقترَح)", fNoExp?.selectedExpertUserId, null);
    await http("POST", `/api/followups/${fNoExp.id}/accept-price`, S.recv, {});
    const noExpApprove = await http("POST", `/api/followups/${fNoExp.id}/approve-purchase`,
      S.recv, {});
    same("ب٢. **ولا اعتمادَ بلا خبيرٍ مختار**", noExpApprove.status, 400);
    same("     ولا أمرَ وُلد",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pNoExp])).length, 0);
    //  **ويُتمّ في النداء نفسه حين يُرسَل الخبير** — لا خروجَ ولا عودة.
    const noExpWithExpert = await http("POST", `/api/followups/${fNoExp.id}/approve-purchase`,
      S.recv, { expertUserId: EXPERT });
    same("     **ويُتمّ حين يُرسَل الخبير في النداء نفسه**",
      [noExpWithExpert.status,
        (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pNoExp])).length],
      [200, 1]);

    // ══ ب٣. قراءةُ المتابعة لمسؤوليها وحدهم ═══════════════════════════
    console.log("\n── مَن يقرأ المتابعة ──");
    for (const [who, sess] of [["خبير الأطراف", S.expert],
      ["مُدخِل الجلسات", S.physio]] as any[]) {
      same(`ب٣. **${who} لا يقرأ لوحة المتابعة**`,
        (await http("GET", "/api/followups", sess)).status, 403);
      same(`     ولا ملفَّ متابعةِ مريض`,
        (await http("GET", `/api/followups/patient/${pExp}`, sess)).status, 403);
    }
    //  **والمحاسبُ يقرأ** — المريضُ يقف عنده بالمال، فبطاقةٌ محجوبةٌ عنه
    //  كانت تعني أن يقبض ثمن بيعٍ لا يراه. **ولا يفتح له ذلك إدارةَ الملفّ.**
    same("ب٣ب. **والمحاسبُ يقرأ اللوحة والملفَّ معاً**",
      [(await http("GET", "/api/followups", S.acct)).status,
        (await http("GET", `/api/followups/patient/${pExp}`, S.acct)).status],
      [200, 200]);
    for (const [who, sess] of [["الاستقبال", S.recv], ["مدير الفرع", S.mgr],
      ["الطبيب", S.doc], ["المسؤول", S.admin]] as any[]) {
      same(`     و${who} يقرأ ضمن نطاقه`,
        (await http("GET", "/api/followups", sess)).status, 200);
    }

    // ══ ب٥. ليست كلُّ معاينةٍ نيّةَ شراء ══════════════════════════════
    console.log("\n── المعاينة الروتينية ──");
    const pRoutine = await mkPatient("الروتيني");
    const cRoutine = await mkCase(pRoutine);
    //  جهازٌ سُلّم له سابقاً — أمرُ بناءٍ مكتمل في تاريخه.
    await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id,
               service_type, purpose, status, current_stage)
             VALUES ($1,1,$2,'prosthetic','initial_build','completed','delivered')`,
      [pRoutine, EXPERT]);
    await signExam(pRoutine, S.doc, { deviceCost: 800_000 });
    same("ب٥. **معاينةٌ روتينية لمريضٍ له جهازٌ سابق ⟶ لا متابعةَ بيع**",
      (await q(`SELECT 1 FROM post_exam_followups WHERE patient_id=$1`, [pRoutine])).length, 0);

    //  …حتى يفتح الاستعلامات حلقةً صراحةً، فتُفتح متابعةٌ لها.
    const ep = await http("POST", `/api/patients/${pRoutine}/device-episodes`, S.recv,
      { servicePath: "exam", serviceType: "prosthetic" });
    check(ep.status === 200 || ep.status === 201,
      "     (وفُتحت حلقةُ جهازٍ جديد صراحةً)", JSON.stringify({ s: ep.status, b: ep.body }));
    await signExam(pRoutine, S.doc, { deviceCost: 950_000 });
    const fRoutine = await followupOf(pRoutine);
    same("ب٥. **وبعد فتح الحلقة، معاينتُها تفتح متابعة**",
      [fRoutine?.status, fRoutine?.approvedPrice],
      ["awaiting_patient_decision", 950_000]);
    same("     ومربوطةٌ بالحلقة نفسها",
      Number(fRoutine?.deviceEpisodeId) > 0, true);

    // ══ ج١. الملفُّ المغلق لا يفتح النقاط القديمة ══════════════════════
    console.log("\n── المغلق لا يتجاوز الاعتماد ──");
    const pShut = await mkPatient("المغلق ثم العائد");
    await mkCase(pShut);
    await signExam(pShut, S.doc, { deviceCost: 600_000 });
    const fShut = await followupOf(pShut);
    await http("POST", `/api/followups/${fShut.id}/close`, S.recv,
      { reason: "not_interested_now" });
    same("(أُغلق بلا شراء)", (await followupOf(pShut))?.status, "closed_without_purchase");

    const shutBody = { expertUserId: EXPERT, serviceType: "prosthetic", cost: 500_000 };
    for (const [who, sess] of [["الاستقبال", S.recv], ["مدير الفرع", S.mgr],
      ["المسؤول العام", S.admin]] as any[]) {
      same(`ج١. **${who}: «تخصيص» على ملفٍّ مغلق ⟶ يُردّ**`,
        (await http("POST", `/api/patients/${pShut}/assign-manufacturing`, sess, shutBody)).status,
        409);
      same(`     ولا من /api/manufacturing/orders`,
        (await http("POST", "/api/manufacturing/orders", sess,
          { patientId: pShut, ...shutBody })).status, 409);
    }
    const shutRes = await http("POST", `/api/patients/${pShut}/assign-manufacturing`,
      S.recv, shutBody);
    check(String(shutRes.body?.error ?? "").includes("أعِد فتحه"),
      "     والرسالة تدلّ على إعادة الفتح لا «ممنوع» عامّة",
      JSON.stringify(shutRes.body?.error));
    same("     **ولا أمرَ تصنيعٍ وُلد**",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pShut])).length, 0);
    same("     ولا كلفةَ تحرّكت",
      [Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pShut]))[0].total_cost),
        (await q(`SELECT 1 FROM cost_entries WHERE patient_id=$1`, [pShut])).length], [0, 0]);

    //  والعودة الصحيحة: إعادة فتح ⟶ خبير ⟶ تأكيد.
    await http("POST", `/api/followups/${fShut.id}/reopen`, S.recv,
      { toStatus: "awaiting_patient_decision" });
    await http("POST", `/api/followups/${fShut.id}/expert`, S.recv, { expertUserId: EXPERT });
    const shutApprove = await http("POST", `/api/followups/${fShut.id}/confirm-purchase`,
      S.recv, {});
    same("ج١. **والمسار الرسمي بعد إعادة الفتح ينجح**", shutApprove.status, 200);
    same("     بأمرٍ واحد وبالسعر المعتمد",
      [(await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pShut])).length,
        Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pShut]))[0].total_cost)],
      [1, 600_000]);
    //  وبعد التحويل لا يحكم الحارسُ شيئاً — الجهاز مرّ رسمياً وانتهى.
    same("     **و`converted` لا تحكم بعدها**",
      (await http("POST", `/api/patients/${pShut}/assign-manufacturing`, S.recv, shutBody)).status,
      409);
    check(!String((await http("POST", `/api/patients/${pShut}/assign-manufacturing`,
      S.recv, shutBody)).body?.error ?? "").includes("متابعة"),
      "     (والردّ من حارس «أمرٌ نشط» القائم لا من حارس المتابعة)", "");

    // ══ ج٢. إغلاق الملفّ **إلغاءٌ لا رفضُ سعر** ════════════════════════
    console.log("\n── الإلغاء ليس رفضاً ──");
    //  والطلبُ المعلَّق هنا **قديمٌ من القاعدة**: لم يعد يُنشأ من نقطة، لكن
    //  إغلاقَ ملفٍّ يحمله يجب أن يبقى إلغاءً لا رفضاً.
    for (const [who, sess] of [["الاستقبال", S.recv], ["مدير الفرع", S.mgr]] as any[]) {
      const rq = await mkLegacyPending(`إلغاء ${who}`, 450_000, 300_000);
      const pC = rq.patientId;
      const fC = { id: rq.followupId };
      same(`   (طلبٌ قديمٌ معلَّق على ملفّ ${who})`,
        (await q(`SELECT 1 FROM price_change_requests WHERE id=$1`, [rq.requestId])).length, 1);
      await http("POST", `/api/followups/${fC.id}/close`, sess, { reason: "chose_other_center" });
      const row = (await q(`SELECT status, decided_by, decision_note
                              FROM price_change_requests WHERE id=$1`, [rq.requestId]))[0];
      same(`ج٢. **${who} يُغلق ⟶ الطلب \`cancelled\` لا \`rejected\`**`, row.status, "cancelled");
      same(`     والمُلغي مسجَّل`, Number(row.decided_by), sess.userId);
      check(String(row.decision_note ?? "").includes("إغلاق"),
        "     ومعه سببُ الإلغاء", String(row.decision_note));
      const fCev = await followupOf(pC);
      check(eventTypes(fCev).includes("price_request_cancelled"),
        "     وحدثُ الإلغاء مسجَّل", JSON.stringify(eventTypes(fCev)));
      check(!eventTypes(fCev).includes("price_rejected"),
        "     **ولا حدثَ رفضٍ إطلاقاً**", JSON.stringify(eventTypes(fCev)));
    }
    //  و`rejected` لا يخرج إلّا من نقطة القرار بيد طبيبٍ أو مسؤول.
    const rejRows = await q(`SELECT r.decided_by FROM price_change_requests r
      JOIN patients p ON p.id = r.patient_id
      WHERE p.referral_source = $1 AND r.status = 'rejected'`, [MARK]);
    same("ج٢. **وكلُّ `rejected` قرارُ معتمِد** — لا استقبالٍ ولا مدير",
      rejRows.filter((r: any) => ![DOC, DOC2, ADMIN].includes(Number(r.decided_by))), []);
    check(rejRows.length > 0, "     (ووُجد رفضٌ حقيقي في المجموعة)", String(rejRows.length));

    // ══ ٢٧. مديرُ الفرع يؤكّد الشراء مباشرةً ══════════════════════════
    //  كان مستثنى صراحةً من `canApprove`، فكان أعجزَ من أن يبيع في فرعه.
    console.log("\n── تبسيطُ ما بعد المعاينة ──");
    const pMgr = await mkPatient("بيعُ المدير");
    await mkCase(pMgr);
    await signExam(pMgr, S.doc, { deviceCost: 700_000 });
    const fMgr = await followupOf(pMgr);
    same("٢٧. الحالةُ الأولى «بانتظار قرار المريض»", fMgr?.status, "awaiting_patient_decision");
    await http("POST", `/api/followups/${fMgr.id}/expert`, S.mgr, { expertUserId: EXPERT });
    const mgrBuy = await http("POST", `/api/followups/${fMgr.id}/confirm-purchase`, S.mgr, {});
    same("   **ومديرُ الفرع يؤكّد الشراء ويبدأ التصنيع**", mgrBuy.status, 200);
    same("   والمتابعة `converted` بأمرها", 
      [mgrBuy.body?.followup?.status, typeof mgrBuy.body?.workOrderId], ["converted", "number"]);
    //  **والمالُ قُيِّد في اللحظة نفسها** — لا يوم الاعتماد.
    same("   **والكلفةُ قُيِّدت فوراً على المريض**",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pMgr]))[0].total_cost),
      700_000);
    same("   وقيدُ الكلفة كُتب بمصدره القائم",
      (await q(`SELECT amount::int a, source FROM cost_entries WHERE patient_id = $1`, [pMgr]))
        .map((r: any) => [Number(r.a), r.source]),
      [[700_000, "assign_manufacturing"]]);
    same("   **ولا حالةَ اعتمادٍ مرّ بها الملفّ**",
      (await q(`SELECT 1 FROM post_exam_followup_events
                 WHERE followup_id = $1 AND to_status = 'purchase_approval_pending'`,
      [fMgr.id])).length, 0);

    // ══ ٢٨. البابُ الوحيد إلى الحالة الملغاة هو النقطةُ المتروكة ══════
    //  لا يُثبَت هذا بعدّ الصفوف — النقطةُ المتروكة `/accept-price` باقيةٌ
    //  للتوافق وتُنادى في أقسامٍ أخرى. فيُثبَت **بالباب**: كلُّ حدثٍ **ينقل**
    //  إلى تلك الحالة نوعُه `patient_accepted_price` وحده، أي أنه جاء من
    //  النقطة القديمة صراحةً. فلا مسارٌ حيٌّ يقود إليها بعد اليوم.
    //
    //  **والنقلُ وحده يُعَدّ باباً**: أحداثٌ كثيرة تقع **داخل** الحالة بلا
    //  انتقال (`from = to`) — اختيارُ خبيرٍ، إشارةُ رغبة، تسعير. وعدُّها
    //  أبواباً كان سيجعل كلَّ فعلٍ يقع في صفٍّ محتجزٍ يبدو مساراً يقود إليه.
    const gates = await q(`SELECT DISTINCT e.event_type FROM post_exam_followup_events e
      JOIN patients p ON p.id = e.patient_id
      WHERE p.referral_source = $1 AND e.to_status = 'purchase_approval_pending'
        AND e.from_status IS DISTINCT FROM e.to_status`, [MARK]);
    same("٢٨. **ولا بابَ إلى حالة الاعتماد الملغاة سوى النقطة المتروكة**",
      gates.map((r: any) => r.event_type).sort(), ["patient_accepted_price"]);

    // ══ ٢٩. الخبيرُ المعطَّل أو من فرعٍ آخر يمنع التأكيد ═══════════════
    const pBadExp = await mkPatient("خبيرٌ غير صالح");
    await mkCase(pBadExp);
    await signExam(pBadExp, S.doc, { deviceCost: 400_000 });
    const fBad = await followupOf(pBadExp);
    same("٢٩. مَن ليس خبيراً يُردّ عند الاختيار",
      (await http("POST", `/api/followups/${fBad.id}/expert`, S.recv,
        { expertUserId: ACCT })).status, 400);
    //  والخبيرُ الصحيح يُختار، ثم يُعطَّل حسابُه **بعد** الاختيار.
    same("   والخبيرُ الصحيح يُختار", 
      (await http("POST", `/api/followups/${fBad.id}/expert`, S.recv,
        { expertUserId: EXPERT })).status, 200);
    await q(`UPDATE system_users SET is_active = false WHERE id = $1`, [EXPERT]);
    const staleExp = await http("POST", `/api/followups/${fBad.id}/confirm-purchase`, S.recv, {});
    same("   **وخبيرٌ عُطّل بعد اختياره يمنع التأكيد**", staleExp.status, 400);
    same("   ولا أمرَ وُلد ولا كلفةَ قُيِّدت",
      [(await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id = $1`, [pBadExp])).length,
        Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pBadExp]))[0].total_cost)],
      [0, 0]);
    await q(`UPDATE system_users SET is_active = true WHERE id = $1`, [EXPERT]);

    // ══ ٣٠. الصفُّ المحتجز قبل التبسيط يصير قابلاً للعمل ══════════════
    //  يُصنَع بالمسار القديم نفسه (`/accept-price` الباقية للتوافق) — فهو
    //  بالضبط ما تحمله القاعدة اليوم من ملفّاتٍ حبستها البوّابة الملغاة.
    const pStuck = await mkPatient("محتجزٌ قبل التبسيط");
    await mkCase(pStuck);
    await signExam(pStuck, S.doc, { deviceCost: 850_000 });
    const fStuck = await followupOf(pStuck);
    await http("POST", `/api/followups/${fStuck.id}/expert`, S.recv, { expertUserId: EXPERT });
    const legacyAccept = await http("POST", `/api/followups/${fStuck.id}/accept-price`, S.recv, {});
    same("٣٠. (صفٌّ محتجزٌ بالحالة الملغاة)", legacyAccept.body?.status, "purchase_approval_pending");
    const stuckBuy = await http("POST", `/api/followups/${fStuck.id}/confirm-purchase`, S.recv, {});
    same("   **والاستقبال يستأنفه بضغطةٍ واحدة بلا ترحيلِ بيانات**", stuckBuy.status, 200);
    same("   فيتحوّل كغيره ومالُه يُقيَّد",
      [stuckBuy.body?.followup?.status,
        Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pStuck]))[0].total_cost)],
      ["converted", 850_000]);
    //  **وتاريخُه محفوظٌ كاملاً** — بحدث الحالة القديمة وحدثِ التأكيد الجديد.
    const fStuckEnd = await followupOf(pStuck);
    check(eventTypes(fStuckEnd).includes("patient_accepted_price")
      && eventTypes(fStuckEnd).includes("purchase_confirmed"),
    "   وتاريخُه كاملٌ: الحدثُ القديم والجديد معاً", JSON.stringify(eventTypes(fStuckEnd)));

    // ══ ٣١. **المسارُ اليومي كاملاً في خطوتين** ═══════════════════════
    //  مديرُ الفرع يسعّر ⟶ الاستقبال يبيع. لا ثالثَ بينهما.
    console.log("\n── المسار اليومي كاملاً ──");
    const pDisc = await mkPatient("بعد التخفيض");
    await mkCase(pDisc);
    await signExam(pDisc, S.doc, { deviceCost: 1_000_000 });
    const fDisc = await followupOf(pDisc);
    await http("POST", `/api/followups/${fDisc.id}/expert`, S.recv, { expertUserId: EXPERT });
    const discSet = await http("POST", `/api/followups/${fDisc.id}/commercial-price`, S.mgr,
      { finalPrice: 750_000, reason: "مفاوضة المريض" });
    same("٣١. **مديرُ الفرع يسعّر — والحالةُ لا تنتقل إلى انتظار**",
      [discSet.status, discSet.body?.followup?.approvedPrice,
        discSet.body?.followup?.status],
      [200, 750_000, "awaiting_patient_decision"]);
    same("   **ولا كلفةَ قُيّدت بالتسعير**",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pDisc]))[0].total_cost), 0);
    //  ثم يشتري الاستقبالُ **في الحال** — بلا اعتمادٍ من أحد.
    const discBuy = await http("POST", `/api/followups/${fDisc.id}/confirm-purchase`, S.recv, {});
    same("   **ثم يشتري الاستقبالُ مباشرةً بالسعر المحفوظ**",
      [discBuy.status, discBuy.body?.followup?.status], [200, "converted"]);
    same("   والمقيَّد هو السعرُ النهائي لا سعرُ المعاينة",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pDisc]))[0].total_cost),
      750_000);
    //  **والمالُ كلُّه بالسعر النهائي**: كلفةُ الحالة والقيدُ وأمرُ التصنيع.
    same("   **وكلفةُ الحالة والقيدُ بالسعر نفسه، وأمرُ التصنيع واحد**",
      [Number((await q(`SELECT COALESCE(SUM(cost),0) c FROM patient_cases WHERE patient_id=$1`,
        [pDisc]))[0].c),
        Number((await q(`SELECT COALESCE(SUM(amount),0) a FROM cost_entries WHERE patient_id=$1`,
          [pDisc]))[0].a),
        (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pDisc])).length],
      [750_000, 750_000, 1]);
    //  **ولا اعتمادَ بعد أن قال المريضُ نعم**: لا صفَّ طلبٍ ولا حالةَ انتظار.
    same("   **ولا صفَّ طلبِ سعرٍ في المسار كلِّه**",
      (await q(`SELECT 1 FROM price_change_requests WHERE patient_id=$1`, [pDisc])).length, 0);
    check(!eventTypes(await followupOf(pDisc)).some((t: string) =>
      ["price_change_requested", "price_approved", "purchase_approved"].includes(t)),
      "   **ولا حدثَ اعتمادٍ واحدٍ في تاريخه**",
      JSON.stringify(eventTypes(await followupOf(pDisc))));

    // ══ ٣٢. أمرُ بناءٍ مستقلٌّ لا يمنع التحويل — عملياتٌ متوازية (ترحيل ٠٧٣) ══
    //  كان أمرُ بناءٍ فعّالٌ لنفس (المريض، الخدمة) يمنع التأكيد بـ409
    //  (`uq_pwo_one_open_build_per_service`). رفعه ٠٧٣ (#274، قرارُ المالك):
    //  **أيّ عددٍ من عمليات الأجهزة المستقلّة لمريضٍ واحد** — والممنوعُ وحده
    //  أمرا بناءٍ مفتوحان **لنفس الحلقة**. فأمرٌ قائمٌ بلا هويّة حلقة (بيعٌ سابق)
    //  لا يزاحم بيعَ هذه المتابعة: يُنشأ لها أمرُها هي، والقائمُ لا يُمَسّ.
    const pConf = await mkPatient("تعارضُ التصنيع");
    await mkCase(pConf);
    await signExam(pConf, S.doc, { deviceCost: 600_000 });
    const fConf = await followupOf(pConf);
    await http("POST", `/api/followups/${fConf.id}/expert`, S.recv, { expertUserId: EXPERT });
    //  أمرُ بناءٍ فعّالٌ يُزرَع من خارج المسار — كما لو سبق بيعٌ آخر.
    const [prior] = await q<{ id: number }>(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id,
               service_type, purpose, status, current_stage)
             VALUES ($1,1,$2,'prosthetic','initial_build','active','order_received') RETURNING id`,
    [pConf, EXPERT]);
    const conflict = await http("POST", `/api/followups/${fConf.id}/confirm-purchase`, S.recv, {});
    same("٣٢. **أمرُ بناءٍ مستقلٌّ (بلا حلقة) لا يمنع التأكيد** — ترحيل ٠٧٣",
      [conflict.status, conflict.body?.followup?.status], [200, "converted"]);
    same("   والكلفةُ قُيّدت بسعر المعاينة",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pConf]))[0].total_cost), 600_000);
    const confOrders = await q<{ id: number; device_episode_id: number | null; status: string; current_stage: string }>(
      `SELECT id, device_episode_id, status, current_stage FROM prosthetic_work_orders
        WHERE patient_id=$1 ORDER BY id`, [pConf]);
    const fConfAfter = await followupOf(pConf);
    same("   **وأمرُ هذا البيع صفٌّ مستقلٌّ على حلقته، والقائمُ لم يُمَسّ**",
      [confOrders.length, confOrders[0]?.id === prior.id, confOrders[0]?.device_episode_id,
       confOrders[0]?.status, confOrders[0]?.current_stage,
       Number(confOrders[1]?.device_episode_id) > 0,
       Number(confOrders[1]?.device_episode_id) === Number(fConfAfter?.deviceEpisodeId)],
      [2, true, null, "active", "order_received", true, true]);

    // ══ ٣٣. العلاجُ الطبيعي لم يتغيّر بحرف ═══════════════════════════
    const pPhy = await mkPatient("العلاج الطبيعي");
    await q(`UPDATE patients SET is_amputee=false, is_physiotherapy=true WHERE id=$1`, [pPhy]);
    await mkCase(pPhy, 1, "physiotherapy");
    //  اختصاصُ الطبيب يُوسَّع مؤقّتاً ليوقّع معاينةَ علاجٍ طبيعي — الحارس
    //  القائم يمنع التوقيع خارج الاختصاص، وليس هو محلَّ الاختبار هنا.
    await q(`UPDATE system_users SET medical_specialties =
               '["prosthetic","medical_support","physiotherapy"]'::jsonb WHERE id = $1`, [DOC]);
    const phyExam = await signExam(pPhy, S.doc, { caseType: "physiotherapy", deviceCost: 0 });
    await q(`UPDATE system_users SET medical_specialties =
               '["prosthetic","medical_support"]'::jsonb WHERE id = $1`, [DOC]);
    check(phyExam.status === 200 || phyExam.status === 201,
      "٣٣. معاينةُ العلاج الطبيعي تُوقَّع كما كانت", String(phyExam.status));
    same("   **ولا متابعةَ قرارِ شراءٍ تُفتح لها إطلاقاً**",
      (await q(`SELECT 1 FROM post_exam_followups WHERE patient_id = $1`, [pPhy])).length, 0);
    same("   ولا كلفةَ تحرّكت",
      Number((await q(`SELECT total_cost FROM patients WHERE id = $1`, [pPhy]))[0].total_cost), 0);

    // ══ ٣٤. **البيعُ بلا تدخّلٍ أصلاً** — أبسطُ حالةٍ وأكثرُها وقوعاً ═══
    console.log("\n── البيع بالسعر كما هو ──");
    const pPlain = await mkPatient("بلا تفاوض");
    await mkCase(pPlain);
    await signExam(pPlain, S.doc, { deviceCost: 640_000 });
    const fPlain = await followupOf(pPlain);
    same("٣٤. المعاينةُ الموقَّعة تفتح «بانتظار قرار المريض»",
      [fPlain?.status, fPlain?.approvedPrice, fPlain?.priceSource],
      ["awaiting_patient_decision", 640_000, "exam"]);
    await http("POST", `/api/followups/${fPlain.id}/expert`, S.recv, { expertUserId: EXPERT });
    const plainBuy = await http("POST", `/api/followups/${fPlain.id}/confirm-purchase`, S.recv, {});
    same("   **والاستقبالُ يبيع في الحال بالسعر كما هو** — بلا تسعيرٍ ولا اعتماد",
      [plainBuy.status, plainBuy.body?.followup?.status], [200, "converted"]);
    same("   والمقيَّد سعرُ المعاينة بعينه",
      Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pPlain]))[0].total_cost),
      640_000);

    // ══ ٣٥. **صمتُ الطبيب ليس رفضاً** ═════════════════════════════════
    const pSilent = await mkPatient("لم يشر الطبيب");
    await mkCase(pSilent);
    await signExam(pSilent, S.doc, { deviceCost: 300_000 });
    const fSilent = await followupOf(pSilent);
    same("٣٥. **طبيبٌ لم يرفع إشارةً: الملفُّ حيٌّ لا مرفوض**",
      [fSilent?.status, fSilent?.purchaseInterestAt, fSilent?.closedReason],
      ["awaiting_patient_decision", null, null]);
    check(!eventTypes(fSilent).includes("closed_without_purchase"),
      "   **ولا حدثَ إغلاقٍ اختُرع من صمته**", JSON.stringify(eventTypes(fSilent)));
    same("   وأزرارُ الاستقبال كاملةٌ عليه",
      (await http("POST", `/api/followups/${fSilent.id}/expert`, S.recv,
        { expertUserId: EXPERT })).status, 200);

    // ══ ٣٦. **المريضُ العائد — بلا معاينةٍ جديدة** ════════════════════
    console.log("\n── المريض العائد ──");
    const pBack = await mkPatient("عاد بعد شهرين");
    await mkCase(pBack);
    await signExam(pBack, S.doc, { deviceCost: 900_000 });
    const fBack = await followupOf(pBack);
    await http("POST", `/api/followups/${fBack.id}/purchase-interest`, S.doc, {});
    //  أُغلق: «اختار مركزاً آخر».
    same("٣٦. أُغلق بلا شراء",
      (await http("POST", `/api/followups/${fBack.id}/close`, S.recv,
        { reason: "chose_other_center" })).body?.status, "closed_without_purchase");
    //  ثم عاد — **والاستقبالُ يفتحه، لا الطبيب**.
    const backReopen = await http("POST", `/api/followups/${fBack.id}/reopen`, S.recv,
      { toStatus: "awaiting_patient_decision", note: "عاد المريض" });
    same("   **والاستقبالُ يعيد فتحه** — لا بوّابةَ طبيبٍ لمرور الوقت",
      [backReopen.status, backReopen.body?.status], [200, "awaiting_patient_decision"]);
    //  **والرايةُ القديمة تُنزَع**: رغبةٌ قالها قبل شهرين لا ترفعه إلى الرأس.
    same("   **ورايةُ الرغبة القديمة تُنزَع** — دورةٌ جديدة تبدأ نظيفة",
      [backReopen.body?.purchaseInterestAt, backReopen.body?.purchaseInterestByName], [null, null]);
    //  ثم يسعّره المدير بسعر اليوم ويبيعه الاستقبال — **ولا معاينةَ ثانية**.
    const examsBefore = (await q(`SELECT 1 FROM medical_exams WHERE patient_id=$1`, [pBack])).length;
    same("   ومديرُ الفرع يسعّره بسعر اليوم",
      (await http("POST", `/api/followups/${fBack.id}/commercial-price`, S.mgr,
        { finalPrice: 1_050_000, reason: "تغيّرت الأسعار منذ معاينته" }))
        .body?.followup?.approvedPrice, 1_050_000);
    await http("POST", `/api/followups/${fBack.id}/expert`, S.recv, { expertUserId: EXPERT });
    const backBuy = await http("POST", `/api/followups/${fBack.id}/confirm-purchase`, S.recv, {});
    same("   **ويشتري بلا معاينةٍ جديدة**",
      [backBuy.status, backBuy.body?.followup?.status], [200, "converted"]);
    same("   **ولا معاينةَ ثانيةً وُلدت** — المعاينةُ في تاريخه وكفى",
      (await q(`SELECT 1 FROM medical_exams WHERE patient_id=$1`, [pBack])).length, examsBefore);
    same("   والمقيَّد سعرُ اليوم",
      Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pBack]))[0].total_cost),
      1_050_000);

    // ══ ٣٧. **والطبيبُ يُطلَب حين يبدأ مسارٌ سريريٌّ صراحةً** ═══════════
    //  جهازٌ آخر = خيطٌ سريريٌّ آخر: حالةٌ جديدة بلا معاينة **تُقفَل** حتى
    //  يفحصها الطبيب. فالبوّابة سريريةٌ حين تكون سريريةً حقّاً — لا زمنية.
    //  والمقابلُ: مريضٌ **بلا معاينةٍ أصلاً** يُقفَل عليه الطريق حتى يفحصه
    //  الطبيب. فالبوّابةُ قائمةٌ حيث يجب — عند بدء خيطٍ سريريٍّ جديد.
    const pFresh = await mkPatient("خيطٌ سريريٌّ جديد");
    await mkCase(pFresh);
    const freshTry = await http("POST", `/api/patients/${pFresh}/assign-manufacturing`, S.recv,
      { expertUserId: EXPERT, serviceType: "prosthetic", cost: 100_000 });
    check(freshTry.status >= 400,
      "٣٧. **مريضٌ بلا معاينة: التخصيصُ مقفل** — البوّابةُ سريريةٌ لا زمنية",
      JSON.stringify({ status: freshTry.status, body: freshTry.body }));
    check(String(freshTry.body?.error ?? "").includes("معاين"),
      "   **والسببُ يُقال صراحةً: لا معاينة**", String(freshTry.body?.error));
    same("   ولا أمرَ وُلد",
      (await q(`SELECT 1 FROM prosthetic_work_orders WHERE patient_id=$1`, [pFresh])).length, 0);

    // ══ ٣٨. **معلومةُ الطبيب بعد البيع — قراءةٌ بلا فعل** ══════════════
    console.log("\n── ما يصل الطبيب بعد البيع ──");
    const mine = await http("GET", "/api/medical/recent-purchases", S.doc);
    const mineRows: any[] = mine.body?.rows ?? [];
    const backRow = mineRows.find((r: any) => r.patientId === pBack);
    same("٣٨. **الطبيبُ يرى مريضَه الذي اشترى**", mine.status, 200);
    check(Boolean(backRow), "   والصفُّ موجود", JSON.stringify(mineRows.map((r) => r.patientId)));
    same("   ومعه السعرُ النهائي ومَن حدّده ومَن أكّد الشراء",
      [backRow?.finalPrice, backRow?.priceSetByName, backRow?.confirmedByName],
      [1_050_000, "مدير الفرع", "استعلامات"]);
    same("   **وسعرُ معاينته هو** — فيرى الفرقَ بلا حساب", backRow?.examDeviceCost, 900_000);
    //  **وطبيبٌ آخر لا يرى مرضى زميله**: الفلترةُ على `doctor_id` في الخادم.
    const notMine: any[] = (await http("GET", "/api/medical/recent-purchases", S.doc2)).body?.rows ?? [];
    same("   **وطبيبٌ آخر لا يرى مرضى زميله**",
      notMine.filter((r: any) => r.patientId === pBack).length, 0);
    //  **ومَن ليس طبيباً لا يرى شيئاً** — والقائمةُ فارغةٌ لا 403.
    same("   ومَن ليس طبيباً يرى قائمةً فارغة",
      [((await http("GET", "/api/medical/recent-purchases", S.recv)).body?.rows ?? []).length,
        ((await http("GET", "/api/medical/recent-purchases", S.expert)).body?.rows ?? []).length],
      [0, 0]);
    //  **ولا فعلَ مطلوب**: النقطةُ قراءةٌ محضة، والكتابةُ عليها غيرُ موجودة.
    same("   **ولا كتابةَ على هذه النقطة إطلاقاً**",
      (await http("POST", "/api/medical/recent-purchases", S.doc, {})).status, 404);

    // ══ ٣٩. **ولا اعتمادَ جديدٍ في المجموعة كلِّها** ═══════════════════
    //  لا نقطةَ خصمٍ ولا طابورَ اعتمادِ خصم — والنقاطُ المخترَعة تُردّ ٤٠٤.
    for (const path of ["discount-request", "request-discount", "approve-purchase-request"]) {
      same(`٣٩. **لا نقطةَ «${path}»**`,
        (await http("POST", `/api/followups/${fPlain.id}/${path}`, S.admin, {})).status, 404);
    }
    same("   **ولا طابورَ اعتمادِ خصم**",
      (await http("GET", "/api/discount-requests", S.admin)).status, 404);
    //  **ولا صفَّ طلبِ سعرٍ وُلد في المجموعة كلِّها من نقطةٍ** — كلُّ ما فيها
    //  زُرع في القاعدة عمداً لاختبار التوافق الرجعي.
    const newRequests = await q(`SELECT r.id FROM price_change_requests r
      JOIN patients p ON p.id = r.patient_id
      WHERE p.referral_source = $1 AND r.requested_by_name <> 'موظّف قديم'`, [MARK]);
    same("   **ولا طلبَ سعرٍ أنشأته نقطةٌ في المجموعة كلِّها**", newRequests.length, 0);
    //  ولا حالةَ `price_approval_pending` دخلها ملفٌّ من مسارٍ حيّ.
    const liveLegacyStatus = await q(`SELECT f.id FROM post_exam_followups f
      JOIN patients p ON p.id = f.patient_id
      WHERE p.referral_source = $1 AND f.status = 'price_approval_pending'`, [MARK]);
    same("   **ولا ملفَّ عالقٍ في «بانتظار اعتماد السعر»**", liveLegacyStatus.length, 0);

    // ══ ٤٠. **الطبيبُ يستطيع ولا يُطلَب منه** ═════════════════════════
    console.log("\n── مشاركةُ الطبيب: اختياريةٌ لا إلزامية ──");
    const pDocLimit = await mkPatient("مشاركةُ الطبيب");
    await mkCase(pDocLimit);
    await signExam(pDocLimit, S.doc, { deviceCost: 800_000 });
    const fDL = await followupOf(pDocLimit);

    //  ── القراءةُ مفتوحةٌ له كاملةً ──
    const docRead = await http("GET", `/api/followups/patient/${pDocLimit}`, S.doc);
    same("٤٠. **الطبيبُ يقرأ ملفَّ المتابعة** — بالسعر والتاريخ",
      [docRead.status, (docRead.body ?? [])[0]?.approvedPrice], [200, 800_000]);
    same("    ويقرأ الطابور كذلك",
      (await http("GET", "/api/followups", S.doc)).status, 200);

    //  ── وإشارتُه ──
    same("٤١. **وإشارةُ الرغبة مفتوحةٌ له**",
      (await http("POST", `/api/followups/${fDL.id}/purchase-interest`, S.doc, {})).status, 200);

    //  ── وكلُّ الأفعال التشغيلية مفتوحةٌ له **إن حضر** ──
    same("٤٢. **والطبيبُ يسجّل تواصلاً**",
      (await http("POST", `/api/followups/${fDL.id}/contact`, S.doc,
        { note: "كلّمتُه بنفسي" })).status, 200);
    same("    **ويؤجّل**",
      (await http("POST", `/api/followups/${fDL.id}/defer`, S.doc,
        { reason: "needs_time", noScheduledFollowUp: true })).status, 200);
    same("    **ويسنِد خبيراً**",
      (await http("POST", `/api/followups/${fDL.id}/expert`, S.doc,
        { expertUserId: EXPERT })).status, 200);
    same("    **ويغلق «لم يشترِ»**",
      (await http("POST", `/api/followups/${fDL.id}/close`, S.doc,
        { reason: "chose_other_center" })).status, 200);
    same("    **ويعيد الفتح**",
      (await http("POST", `/api/followups/${fDL.id}/reopen`, S.doc,
        { toStatus: "awaiting_patient_decision" })).status, 200);

    //  ── **والسعرُ وحده خارجَه**: قرارُ «بكم نبيع» لمن يدير الفرع ──
    const beforeDocPrice = await moneyOf(pDocLimit);
    same("٤٣. **ولا يحدّد السعر التجاري** — ولو كان مخوَّلاً سريرياً",
      (await http("POST", `/api/followups/${fDL.id}/commercial-price`, S.doc,
        { finalPrice: 500_000, reason: "أراه مناسباً" })).status, 403);
    same("    ولا شيءَ تحرّك بمحاولته",
      [(await followupOf(pDocLimit))?.approvedPrice,
        (await followupOf(pDocLimit))?.priceSource], [800_000, "exam"]);
    same("    ولا ديناراً", await moneyOf(pDocLimit), beforeDocPrice);
    const denyMsg = String((await http("POST", `/api/followups/${fDL.id}/commercial-price`,
      S.doc, { finalPrice: 500_000, reason: "x" })).body?.error ?? "");
    check(denyMsg.includes("مدير") && denyMsg.includes("مسؤول"),
      "    ورسالتُه تقول مَن يملكه", denyMsg);

    //  ── ويؤكّد الشراء ويبدأ التصنيع ──
    same("٤٤. **ويؤكّد الشراء فيبدأ التصنيع**",
      (await http("POST", `/api/followups/${fDL.id}/confirm-purchase`, S.doc, {})).status, 200);
    same("    والمقيَّد سعرُ المعاينة كما هو",
      Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pDocLimit]))[0].total_cost),
      800_000);

    // ══ ٤٥. **ولا حالةَ تنتظر طبيباً — المسارُ كاملاً بلا طبيب** ═══════
    //  البرهانُ العملي: مريضٌ يمرّ من التوقيع إلى التصنيع ولا يلمس ملفَّه
    //  طبيبٌ **بعد المعاينة إطلاقاً**. فمشاركتُه أعلاه مرونةٌ لا تبعيّة.
    console.log("\n── المسار كاملاً بلا طبيب ──");
    const pNoDoc = await mkPatient("بلا طبيبٍ بعد المعاينة");
    await mkCase(pNoDoc);
    await signExam(pNoDoc, S.doc, { deviceCost: 900_000 });
    const fND = await followupOf(pNoDoc);
    const noDocSteps: Array<[string, any, string, any]> = [
      ["تسجيل تواصل", S.recv, `/api/followups/${fND.id}/contact`, { note: "اتصال" }],
      ["تأجيل", S.recv, `/api/followups/${fND.id}/defer`,
        { reason: "needs_time", noScheduledFollowUp: true }],
      ["إغلاق", S.recv, `/api/followups/${fND.id}/close`, { reason: "needs_time" }],
      ["إعادة فتح", S.recv, `/api/followups/${fND.id}/reopen`,
        { toStatus: "awaiting_patient_decision" }],
      ["إسناد خبير", S.recv, `/api/followups/${fND.id}/expert`, { expertUserId: EXPERT }],
      ["تحديد السعر", S.mgr, `/api/followups/${fND.id}/commercial-price`,
        { finalPrice: 820_000, reason: "مفاوضة" }],
      ["تأكيد الشراء", S.recv, `/api/followups/${fND.id}/confirm-purchase`, {}],
    ];
    for (const [label, sess, path, body] of noDocSteps) {
      same(`٤٥. **${label} — بيد الفرع وحده**`,
        (await http("POST", path, sess, body)).status, 200);
    }
    same("    **والملفُّ وصل التصنيع ولم يلمسه طبيبٌ بعد المعاينة**",
      (await followupOf(pNoDoc))?.status, "converted");
    //  **ولا حدثَ واحدٍ فاعلُه طبيبٌ بعد فتح المتابعة** — الدليلُ في الدفتر.
    //  و`followup_created` مستثنىً: هو أثرُ توقيع المعاينة نفسِها، والتوقيعُ
    //  عملٌ سريريٌّ لا تجاريّ — وهو المكانُ الوحيد الذي يلزم فيه الطبيب.
    const noDocActors = (await q(
      `SELECT DISTINCT actor_user_id FROM post_exam_followup_events
        WHERE patient_id = $1 AND actor_user_id IS NOT NULL
          AND event_type <> 'followup_created'`, [pNoDoc]))
      .map((r: any) => Number(r.actor_user_id));
    same("    **ولا فاعلَ طبيبٍ في أيّ حدثٍ تجاريّ**",
      noDocActors.filter((id: number) => [DOC, DOC2, ADMIN_DOC].includes(id)), []);
    check(noDocActors.length > 0, "    (والأحداثُ التجارية وقعت فعلاً)",
      JSON.stringify(noDocActors));
    same("    والمقيَّد سعرُ المدير",
      Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pNoDoc]))[0].total_cost),
      820_000);

    // ══ ٤٦. **سلطةُ المسؤول تسبق الدور** ══════════════════════════════
    //  حسابٌ دورُه «طبيب» و`isAdmin` صحيح: يمرّ من كلّ باب — ومنها التسعير
    //  الذي يُردّ عنه الطبيبُ العاديّ. فالفرقُ `isAdmin` وحده لا اسمُ الدور.
    console.log("\n── سلطةُ المسؤول تسبق الدور ──");
    const pAdmDoc = await mkPatient("المسؤول الطبيب");
    await mkCase(pAdmDoc);
    await signExam(pAdmDoc, S.doc, { deviceCost: 600_000 });
    const fAD = await followupOf(pAdmDoc);
    same("٤٦. **يقرأ**",
      (await http("GET", `/api/followups/patient/${pAdmDoc}`, S.adminDoc)).status, 200);
    const admDocSteps: Array<[string, string, any]> = [
      ["يرفع الإشارة", `/api/followups/${fAD.id}/purchase-interest`, {}],
      ["يسجّل تواصلاً", `/api/followups/${fAD.id}/contact`, { note: "اتصال" }],
      ["يؤجّل", `/api/followups/${fAD.id}/defer`,
        { reason: "needs_time", noScheduledFollowUp: true }],
      ["يغلق", `/api/followups/${fAD.id}/close`, { reason: "needs_time" }],
      ["يعيد الفتح", `/api/followups/${fAD.id}/reopen`,
        { toStatus: "awaiting_patient_decision" }],
      ["يسنِد خبيراً", `/api/followups/${fAD.id}/expert`, { expertUserId: EXPERT }],
      //  **وهذا هو الفرقُ**: الطبيبُ العاديّ يُردّ عنه، وهذا يمرّ بسلطته.
      ["**يحدّد السعر**", `/api/followups/${fAD.id}/commercial-price`,
        { finalPrice: 550_000, reason: "قرار المسؤول" }],
      ["يؤكّد الشراء", `/api/followups/${fAD.id}/confirm-purchase`, {}],
    ];
    for (const [label, path, body] of admDocSteps) {
      same(`    ${label}`, (await http("POST", path, S.adminDoc, body)).status, 200);
    }
    same("    والمقيَّد سعرُه هو",
      Number((await q(`SELECT total_cost FROM patients WHERE id=$1`, [pAdmDoc]))[0].total_cost),
      550_000);
    //  ويحسم الطلبَ القديم كذلك — فلا بابَ في هذا المسار يُغلق دونه.
    const legAdmDoc = await mkLegacyPending("سلطةُ المسؤول الطبيب", 400_000, 350_000);
    same("    **ويحسم الطلبَ القديم**",
      (await http("POST", `/api/price-requests/${legAdmDoc.requestId}/decide`, S.adminDoc,
        { decision: "approve" })).status, 200);

    // ══ ٤٧. والاستقبالُ ومديرُ الفرع كما هما ══════════════════════════
    const pRoles = await mkPatient("أدوارُ الفرع");
    await mkCase(pRoles);
    await signExam(pRoles, S.doc, { deviceCost: 700_000 });
    const fR = await followupOf(pRoles);
    same("٤٧. **والاستقبالُ لا يحدّد السعر**",
      (await http("POST", `/api/followups/${fR.id}/commercial-price`, S.recv,
        { finalPrice: 600_000, reason: "x" })).status, 403);
    same("    **ومديرُ الفرع يحدّده في فرعه**",
      (await http("POST", `/api/followups/${fR.id}/commercial-price`, S.mgr,
        { finalPrice: 600_000, reason: "مفاوضة" })).body?.followup?.approvedPrice, 600_000);
    same("    **ومديرُ فرعٍ آخر يُردّ**",
      (await http("POST", `/api/followups/${fR.id}/commercial-price`, S.mgrB2,
        { finalPrice: 500_000, reason: "x" })).status, 403);
    await http("POST", `/api/followups/${fR.id}/expert`, S.recv, { expertUserId: EXPERT });
    same("    **والاستقبالُ يؤكّد الشراء**",
      (await http("POST", `/api/followups/${fR.id}/confirm-purchase`, S.recv, {})).status, 200);

    // ══ ٤٨. **قرارُ المريض: مَن سجّله يبقى مقروءاً** ══════════════════
    console.log("\n── قرارُ المريض وأثرُه المقروء ──");
    //  ── «اشترى» من الاستقبال: قرارٌ بلا مال ──
    const pRecvBuy = await mkPatient("اشترى بالاستقبال");
    await mkCase(pRecvBuy);
    await signExam(pRecvBuy, S.doc, { deviceCost: 500_000 });
    const fRB = await followupOf(pRecvBuy);
    const beforeRB = await moneyOf(pRecvBuy);
    const rbSignal = await http("POST", `/api/followups/${fRB.id}/purchase-interest`, S.recv, {});
    same("٤٨. **الاستقبالُ يسجّل «اشترى»**",
      [rbSignal.status, rbSignal.body?.followup?.purchaseInterestByName], [200, "استعلامات"]);
    same("    **ولا مالَ ولا تصنيعَ ولا خبيرَ تحرّك**",
      [await moneyOf(pRecvBuy), rbSignal.body?.followup?.selectedExpertUserId],
      [beforeRB, null]);
    same("    والحالةُ كما هي — قرارٌ لا بيع",
      rbSignal.body?.followup?.status, "awaiting_patient_decision");

    //  ── «لم يشترِ»: السببُ إلزاميٌّ والملاحظةُ اختيارية ──
    const pNoBuy = await mkPatient("لم يشترِ بالاستقبال");
    await mkCase(pNoBuy);
    await signExam(pNoBuy, S.doc, { deviceCost: 700_000 });
    const fNB = await followupOf(pNoBuy);
    same("٤٩. **وبلا سببٍ يُردّ**",
      (await http("POST", `/api/followups/${fNB.id}/close`, S.recv, {})).status, 400);
    same("    وسببٌ مخترَعٌ يُردّ",
      (await http("POST", `/api/followups/${fNB.id}/close`, S.recv,
        { reason: "لأني أريد" })).status, 400);
    const nbClosed = await http("POST", `/api/followups/${fNB.id}/close`, S.recv,
      { reason: "price", note: "سيستشير عائلته" });
    same("    **والسببُ من القائمة يُقبل ومعه ملاحظة**",
      [nbClosed.status, nbClosed.body?.status, nbClosed.body?.closedReason],
      [200, "closed_without_purchase", "price"]);

    //  ── **ويبقى مقروءاً في ملفّ المريض**: السبب والملاحظة ومَن ومتى ──
    const nbRow = (await http("GET", `/api/followups/patient/${pNoBuy}`, S.recv)).body?.[0];
    same("٥٠. **النتيجةُ والسببُ والملاحظةُ ومَن سجّلها — كلُّها في الملفّ**",
      [nbRow?.status, nbRow?.closedReason, nbRow?.closedNote ?? nbRow?.lastNote,
        nbRow?.closedByName],
      ["closed_without_purchase", "price", "سيستشير عائلته", "استعلامات"]);
    check(Boolean(nbRow?.closedEventAt), "    ومعها وقتُها", String(nbRow?.closedEventAt));
    //  **والملاحظةُ لا تختفي بعد الإغلاق** — الحدثُ يحملها والصفُّ كذلك.
    check(String(nbRow?.lastNote ?? "") === "سيستشير عائلته",
      "    **والملاحظةُ باقيةٌ على الصفّ أيضاً**", String(nbRow?.lastNote));
    //  والطبيبُ يسجّلها كذلك — اختياراً لا واجباً.
    const pDocNo = await mkPatient("لم يشترِ بالطبيب");
    await mkCase(pDocNo);
    await signExam(pDocNo, S.doc, { deviceCost: 400_000 });
    const fDN = await followupOf(pDocNo);
    same("٥١. **والطبيبُ يسجّل «لم يشترِ» كذلك**",
      (await http("POST", `/api/followups/${fDN.id}/close`, S.doc,
        { reason: "not_convinced", note: "غيّر رأيه" })).status, 200);
    same("    وتُنسَب إليه هو",
      (await http("GET", `/api/followups/patient/${pDocNo}`, S.recv)).body?.[0]?.closedByName,
      "د. المعاين");

    // ══ ٥٢. **البابُ المكرَّر مُخفى** — خريطةُ الخدمات المحكومة ═══════════
    const governed = (await http("GET", "/api/followups/governed", S.recv)).body?.governed ?? {};
    check(Array.isArray(governed[pRecvBuy]) && governed[pRecvBuy].includes("prosthetic"),
      "٥٢. **الخدمةُ الحيّة تظهر محكومةً** — فيُخفى «تخصيص» عنها",
      JSON.stringify(governed[pRecvBuy]));
    //  **والمغلقُ لا يحكم شيئاً**: بابُ التخصيص القديم يعود مشروعاً له.
    same("    **والمغلقُ يخرج من الخريطة** — بابُه القديم يعود مشروعاً",
      governed[pNoBuy] ?? [], []);
    same("    والخبيرُ لا يقرأ الخريطة إطلاقاً",
      (await http("GET", "/api/followups/governed", S.expert)).body?.governed, {});

    // ══ ٥٣. **ومرشِّحاتُ الشاشة الحيّة تعمل** ═════════════════════════
    const wants = (await http("GET", "/api/followups?filter=wants_purchase", S.recv)).body ?? [];
    check(wants.some((r: any) => r.patientId === pRecvBuy),
      "٥٣. **مرشِّح «يرغب بالشراء» يحمل مَن سجّل قراره**",
      JSON.stringify(wants.map((r: any) => r.patientId)));
    check(!wants.some((r: any) => r.patientId === pNoBuy),
      "    ولا يحمل مَن أُغلق ملفُّه", "");
    const legacyRows = (await http("GET", "/api/followups?filter=legacy", S.admin)).body ?? [];
    same("    **ومرشِّحُ «حالات قديمة» يحمل الموروثةَ وحدها**",
      legacyRows.filter((r: any) => !["price_approval_pending",
        "price_approved_waiting_patient", "purchase_approval_pending"].includes(r.status)), []);

    // ══════════════════════════════════════════════════════════════════
    //  ٥٤–٦٧. **تصحيحُ سعر المعاينة الأصليّ — بالمدير المسؤول**
    //
    //  الواقعة: كتب الطبيبُ ٦,٠٠٠,٠٠٠ ثم صحّحها إلى ٦,٥٠٠,٠٠٠ — ولم يتغيّر
    //  سعرُ المتابعة، فاضطرّ المالك إلى «تحديد السعر النهائي» ليُصلح رقماً.
    //  وذاك قرارٌ تجاريٌّ لمدير الفرع، وتصحيحُ الرقم نفسِه صار له وحده أيضاً.
    //
    //  ⚠ **(٢٠٢٦-٠٨-٢٨، القسم 4.h تنقيحٌ ثانٍ)**: كان صاحبُ المعاينة نفسُه
    //  يصحّح رقمَه فيتزامن فوراً — وهو العطبُ الأصليّ الذي بُني له هذا
    //  الباب. **صار طرفُ هذا التزامن الآن المديرَ المسؤول وحده**: محاولةُ
    //  الطبيب العاديّ تنجح سريرياً (٢٠٠) ولا تُزامَن — والقسمُ ① أدناه
    //  يثبت الفارق مباشرةً قبل أن يمضي الباقي بحساب المدير.
    //
    //  **وخمسةُ أحكامٍ لا أربعة**: الطبيبُ العاديّ لا يُزامِن · المديرُ
    //  يُزامَن قبل البيع · يبقى القرارُ التجاري إن وُجد · يُردّ بعد البيع ·
    //  ويُردّ ما دام طلبُ خصمٍ معلَّقاً محسوباً على الرقم القديم.
    // ══════════════════════════════════════════════════════════════════
    console.log("\n── تصحيح سعر المعاينة (بالمدير المسؤول) ──");
    const examIdOf = async (patientId: number) =>
      (await q<{ id: number }>(
        `SELECT id FROM medical_exams WHERE patient_id=$1 ORDER BY id DESC LIMIT 1`,
        [patientId]))[0].id;
    const editExam = (examId: number, session: any, body: any) =>
      http("PATCH", `/api/medical/exams/${examId}`, session,
        { caseType: "prosthetic", diagnosis: "بتر تحت الركبة", prescription: {}, ...body });

    //  ① **قبل أيّ بيع: الطبيبُ العاديّ لا يُزامِن، والمديرُ يُزامَن**.
    let correctedExam = 0;
    {
      const p = await mkPatient("تصحيح قبل البيع");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 6_000_000 });
      const before = await followupOf(p);
      correctedExam = await examIdOf(p);

      //  **الطبيبُ نفسُه أوّلاً** — مخوَّلٌ بتعديل معاينته، لا بتسعيرها.
      const ownAttempt = await editExam(correctedExam, S.doc, { deviceCost: 6_500_000 });
      same("٥٤. **وطلبُ الطبيب نفسِه ينجح (٢٠٠) لا ٤٠٣**", ownAttempt.status, 200);
      same("٥٥. **لكنّ شيئاً لا يتزامن** — لا سعرَ معاينةٍ ولا سعرَ متابعة",
        [(await q(`SELECT device_cost::int AS c FROM medical_exams WHERE id=$1`,
          [correctedExam]))[0].c, (await followupOf(p))?.approvedPrice],
        [6_000_000, 6_000_000]);
      check(ownAttempt.body?.priceNote == null,
        "٥٦. **ولا `priceNote` يعود** — لا شيءَ ماليّ وقع ليُقال عنه",
        String(ownAttempt.body?.priceNote));

      //  **والمديرُ ثانياً بالرقم نفسه** — يتزامن فعلاً هذه المرّة.
      const r = await editExam(correctedExam, S.mgr, { deviceCost: 6_500_000 });
      same("٥٧. **تصحيحُ المدير يُقبل**", r.status, 200);
      same("٥٨. **ونسخةُ المعاينة تتقدّم** — ولا يُمحى الأصل",
        [before?.approvedPrice, r.body?.version], [6_000_000, 3]);
      same("   (ومحاولتا الطبيب والأصلُ محفوظتان بنصّيهما)",
        (await q(`SELECT count(*)::int AS n FROM medical_exam_revisions WHERE exam_id=$1`,
          [correctedExam]))[0].n, 2);
      const after = await followupOf(p);
      same("٥٩. **والسعرُ التجاري يتبعه** — بلا «تحديد سعر نهائي» من المالك",
        [after?.approvedPrice, after?.priceSource], [6_500_000, "exam"]);
      check(eventTypes(after).includes("exam_price_corrected"),
        "٦٠. **وحدثٌ منظَّمٌ يقرأه الجميع** — لا قرارٌ تجاريٌّ يُنتحَل",
        JSON.stringify(eventTypes(after)));
      const ev = (after?.events ?? []).find((e: any) => e.eventType === "exam_price_corrected");
      same("٦١. **والحدثُ يحمل الرقمين ومَن صحّح**",
        [ev?.payload?.previousPrice, ev?.payload?.finalPrice, ev?.payload?.setByName],
        [6_000_000, 6_500_000, "مدير الفرع"]);
      //  **ولا مالَ تحرّك**: التصحيحُ قبل البيع رقمٌ مقترَح لا قيد.
      same("٦٢. **ولا دينارَ قُيِّد** — البيعُ لم يقع بعد",
        [(await q(`SELECT total_cost::int AS c FROM patients WHERE id=$1`, [p]))[0].c,
          (await q(`SELECT count(*)::int AS n FROM cost_entries WHERE patient_id=$1`, [p]))[0].n],
        [0, 0]);
    }

    //  ② **قرارٌ تجاريٌّ صريح يبقى** — تصحيحُ المعاينة لا يرفعه.
    {
      const p = await mkPatient("تصحيح بعد قرار تجاري");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 5_000_000 });
      const f = await followupOf(p);
      await http("POST", `/api/followups/${f.id}/commercial-price`, S.mgr,
        { finalPrice: 4_000_000, reason: "مفاوضة" });
      const r = await editExam(await examIdOf(p), S.mgr, { deviceCost: 5_500_000 });
      same("٦٣. **والمعاينةُ تُحفَظ** — التصحيحُ السريريّ لا يُمنَع", r.status, 200);
      check(String(r.body?.priceNote ?? "").length > 0,
        "٦٤. **ويُقال للمصحِّح إن الرقم التجاري لم يتحرّك**", JSON.stringify(r.body?.priceNote));
      const after = await followupOf(p);
      same("٦٥. **والقرارُ التجاري باقٍ كما هو**",
        [after?.approvedPrice, after?.priceSource], [4_000_000, "manager_set"]);
    }

    //  ③ **طلبُ خصمٍ معلَّقٌ يمنع** — محسوبٌ على الرقم القديم، فيُحسَم أولاً.
    //
    //  ══ تصحيحٌ تشغيليّ ٢٠٢٦-٠٨-٢٨ — تقاعدُ الاعتماد المؤجَّل ═══════════════
    //  كانت هذه الحالةُ تُنتج صفَّها المعلَّق عبر `/confirm-purchase` بخصم.
    //  اليوم كلُّ خصمٍ يُطبَّق فوراً ولا يترك صفّاً معلَّقاً خارج معاملته
    //  (`applyDiscountImmediately`، `npm run test:discount`) — فهذا البابُ
    //  الحيّ لم يعد يستطيع بناء الحالة. **والحارسُ نفسُه يبقى صحيحاً** لبقيّةٍ
    //  تاريخية حقيقية (صفٌّ من قبل هذا التغيير)، فتُبنى هنا بإدراجٍ مباشر —
    //  تماماً كما تبقى فعلياً بعد اليوم.
    {
      const p = await mkPatient("تصحيح وطلبٌ معلَّق");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 3_000_000 });
      const f = await followupOf(p);
      await q(`INSERT INTO service_discount_requests
          (patient_id, branch_id, department, context_ref, original_price,
           proposed_final_price, discount_amount, discount_percentage, is_free,
           reason, status, payload, requested_by, requested_by_name)
         VALUES ($1, 1, 'prosthetic', $2, 3000000, 2500000, 500000, 16.67, false,
           'humanitarian', 'pending', '{}'::jsonb, $3, 'استعلامات')`,
        [p, `followup:${f.id}`, RECV]);
      same("٦٦. (طلبُ خصمٍ سابقٌ محاكًى بإدراجٍ مباشر — بقيّةٌ تاريخية)",
        (await q<{ status: string }>(
          `SELECT status FROM service_discount_requests WHERE patient_id=$1`, [p]))[0]?.status,
        "pending");
      const examId = await examIdOf(p);
      const blocked = await editExam(examId, S.mgr, { deviceCost: 3_200_000 });
      same("٦٧. **وتصحيحُ السعر يُردّ ٤٠٩ ما دام معلَّقاً**", blocked.status, 409);
      check(String(blocked.body?.error ?? "").includes("طلب خصم"),
        "   (برسالةٍ تقول ما يجب فعله)", JSON.stringify(blocked.body));
      same("   **ولا نسخةَ أُنشئت** — الردُّ قبل الكتابة لا بعدها",
        (await q(`SELECT version FROM medical_exams WHERE id=$1`, [examId]))[0].version, 1);
      //  **والتصحيحُ السريريّ وحده يمرّ** — الرقمُ كما هو فلا شيء يُمنَع.
      //  **وبحساب الطبيب نفسِه عمداً هنا**: لا يملك الحقلَ التجاريّ أصلاً
      //  (أعلاه)، فإرسالُه الرقمَ القائم بلا تغييرٍ حقيقيّ لا يُفشل شيئاً —
      //  ويثبت أن قفلَ الخصم المعلَّق لا يمسّ الكتابةَ السريرية العادية.
      const clinical = await editExam(examId, S.doc,
        { deviceCost: 3_000_000, diagnosis: "بتر تحت الركبة — الجهة اليمنى" });
      same("٦٨. **وتعديلُ النصّ بلا مسّ الرقم يمرّ**", clinical.status, 200);
    }

    //  ④ **وبيعُ الجهاز الأول يخرج بهويّةٍ دقيقة — فيُصحَّح سعرُه.**
    //
    //  **الحكايةُ في ثلاث محطّات:**
    //  (١) كان البيعُ وحدَه يجمّد السعرَ إطلاقاً.
    //  (٢) ثمّ تضيّق (٢٣٩): المجمَّدُ هو ما لا هويّةَ جهازٍ له وحده، لأنه لا
    //      يملك أين يُنزل الفرق.
    //  (٣) ثمّ زال ذلك أيضاً في مصدره: `confirmPurchase` صار **يُمادي حلقةَ
    //      الجهاز الأول داخل معاملة البيع** حين لا يفتحها الاستعلاماتُ
    //      صراحةً. فالمسارُ الحيُّ لا يُنتج بيعاً بلا هويّة بعد اليوم — وهو
    //      ما كان يُنتجه هنا بالضبط قبل الإصلاح (واقعة WB-02243).
    //
    //  فما كان يُختبَر «تجميداً» صار يُختبَر **ثابتاً**. والصفُّ الملتبسُ
    //  حقاً (بيعٌ قديمٌ بلا رابطٍ حتميّ) ما زال يُردّ ٤٠٩ — واختبارُه في
    //  `npm run test:first-device-identity` حيث يُصنَع بنزع الهويّة عمداً.
    {
      const p = await mkPatient("بيعُ الجهاز الأول يخرج بهويّته");
      const caseId = await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 2_000_000 });
      const f = await followupOf(p);
      same("   (المتابعةُ بلا حلقة قبل البيع)", f?.deviceEpisodeId, null);
      const buy = await http("POST", `/api/followups/${f.id}/confirm-purchase`, S.recv,
        { expertUserId: EXPERT });
      same("٦٩. (البيعُ اعتُمد)", buy.status, 200);

      const eps = await q(`SELECT id, case_id, status, agreed_cost::int AS cost
                             FROM patient_device_episodes WHERE patient_id=$1`, [p]);
      same("٧٠. **وحلقةُ الجهاز الأول تُماديَ في معاملة البيع نفسها**",
        [eps.length, Number(eps[0]?.case_id), eps[0]?.status, eps[0]?.cost],
        [1, caseId, "in_manufacturing", 2_000_000]);
      same("   **والمتابعةُ وأمرُ التصنيع كلاهما عليها**",
        [Number((await followupOf(p))?.deviceEpisodeId),
          Number((await q(`SELECT device_episode_id FROM prosthetic_work_orders
                            WHERE patient_id=$1`, [p]))[0]?.device_episode_id)],
        [Number(eps[0].id), Number(eps[0].id)]);

      const examId = await examIdOf(p);
      const fixed = await editExam(examId, S.mgr, {
        deviceCost: 2_900_000, priceCorrectionReason: "تصحيح سعر المعاينة",
      });
      same("٧١. **فيمضي تصحيحُ السعر بعد البيع** — لا «مسارٌ قديم» بعد اليوم",
        fixed.status, 200);
      same("   **والمالُ كلُّه تبعه**",
        [(await q(`SELECT total_cost::int AS c FROM patients WHERE id=$1`, [p]))[0].c,
          (await followupOf(p))?.approvedPrice,
          Number((await q(`SELECT agreed_cost::int AS c FROM patient_device_episodes
                            WHERE id=$1`, [eps[0].id]))[0].c)],
        [2_900_000, 2_900_000, 2_900_000]);
    }

    // ══════════════════════════════════════════════════════════════════
    //  ٧٢–٧٩. **الذرّية والسباق** — تصحيحُ السعر معاملةٌ واحدة
    //
    //  كان التنقيحُ يُحفَظ أوّلاً ثم يُحاوَل التزامن. وسقوطُ الثانية يترك
    //  حالاً لا يجوز أن توجد: معاينةٌ تقول ٦,٥٠٠,٠٠٠ ومتابعةٌ تقول
    //  ٦,٠٠٠,٠٠٠ — والاستعلاماتُ تقبض على الثانية.
    //
    //  ══ وكيف يُختبَر سباقٌ حقيقيّ ═══════════════════════════════════
    //  بعميلٍ ثانٍ يمسك **قفلَ صفّ المتابعة** ثم يُطلَق الطلبُ فيتوقّف
    //  عنده. فالتصنيفُ (بلا قفل) يقرأ الحالةَ القديمة، ثم يُحرَّر القفلُ
    //  بحالةٍ جديدة، فيقرؤها القفلُ داخل المعاملة. وهذا هو التداخلُ
    //  بعينه، لا محاكاةٌ له.
    // ══════════════════════════════════════════════════════════════════
    console.log("\n── ذرّية تصحيح السعر وسباقه ──");
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    //  ① **انحرافُ الملفّ التجاري تحت القفل ⟶ لا شيء يُحفَظ**.
    {
      const p = await mkPatient("ذرّية التصحيح");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 6_000_000 });
      const f = await followupOf(p);
      const examId = await examIdOf(p);

      const holder = await pool.connect();
      let patch: Promise<any>;
      try {
        await holder.query("BEGIN");
        await holder.query(
          `SELECT id FROM post_exam_followups WHERE id = $1 FOR UPDATE`, [f.id]);
        await holder.query(
          `UPDATE post_exam_followups SET price_source = 'manager_set' WHERE id = $1`, [f.id]);
        //  يُطلَق الطلبُ الآن: يصنّف على الحالة القديمة ثم يتوقّف عند القفل.
        //  **بحساب المدير** — نفسُ الفارق أعلاه: الطبيبُ العاديّ لم يعد
        //  يبلغ هذا المنطقَ أصلاً فيصير السباقُ عليه سباقاً على لا شيء.
        patch = editExam(examId, S.mgr, { deviceCost: 6_500_000 });
        await sleep(400);
        await holder.query("COMMIT");
      } finally {
        holder.release();
      }
      const res = await patch;
      same("٧٢. **الانحرافُ تحت القفل يُردّ ٤٠٩**", res.status, 409);
      const after = (await q(
        `SELECT version, device_cost::int AS cost FROM medical_exams WHERE id=$1`,
        [examId]))[0];
      same("٧٣. **ولا نسخةَ حُفظت ولا سعرٌ تغيّر على المعاينة**",
        [after.version, after.cost], [1, 6_000_000]);
      same("٧٤. **ولا صفَّ نسخةٍ في الأرشيف** — المعاملةُ رجعت كلُّها",
        (await q(`SELECT count(*)::int AS n FROM medical_exam_revisions WHERE exam_id=$1`,
          [examId]))[0].n, 0);
      const fAfter = await followupOf(p);
      same("٧٥. **والسعرُ التجاري كما كان**", fAfter?.approvedPrice, 6_000_000);
      check(!eventTypes(fAfter).includes("exam_price_corrected"),
        "٧٦. **ولا حدثَ تصحيحٍ كُتب** — لا سجلَّ لِما لم يقع",
        JSON.stringify(eventTypes(fAfter)));
      same("   **ولا سطرَ تدقيقِ تعديلٍ كذلك** — لا سجلَّ لِما لم يقع",
        (await q(`SELECT count(*)::int AS n FROM audit_log
                   WHERE entity_type='medical_exam' AND entity_id=$1
                     AND action='update'`, [examId]))[0].n, 0);
    }

    //  ② **طلبُ خصمٍ يُولَد أثناء التصحيح ⟶ التصحيحُ يُردّ**.
    {
      const p = await mkPatient("سباق الخصم");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 4_000_000 });
      const f = await followupOf(p);
      const examId = await examIdOf(p);

      const holder = await pool.connect();
      let patch: Promise<any>;
      try {
        await holder.query("BEGIN");
        await holder.query(
          `SELECT id FROM post_exam_followups WHERE id = $1 FOR UPDATE`, [f.id]);
        patch = editExam(examId, S.mgr, { deviceCost: 4_400_000 });
        await sleep(400);
        //  الموظّفُ يفتح طلبَ خصمٍ محسوباً على ٤,٠٠٠,٠٠٠ — تحت القفل نفسه.
        await holder.query(
          `INSERT INTO service_discount_requests
             (patient_id, branch_id, department, context_ref, original_price,
              proposed_final_price, discount_amount, discount_percentage,
              is_free, reason, status, payload, requested_by)
           VALUES ($1,1,'prosthetic',$2,4000000,3500000,500000,12.50,false,
                   'humanitarian','pending','{}'::jsonb,$3)`,
          [p, `followup:${f.id}`, RECV]);
        await holder.query("COMMIT");
      } finally {
        holder.release();
      }
      const res = await patch;
      same("٧٧. **وطلبُ خصمٍ وُلد تحت القفل يردّ التصحيح**", res.status, 409);
      const after = (await q(
        `SELECT version, device_cost::int AS cost FROM medical_exams WHERE id=$1`,
        [examId]))[0];
      same("٧٨. **ولا نسخةَ حُفظت** — المعاملةُ رجعت كلُّها",
        [after.version, after.cost], [1, 4_000_000]);
      const [dsc] = await q(
        `SELECT original_price::int AS orig, status FROM service_discount_requests
          WHERE patient_id=$1`, [p]);
      same("٧٩. **وأساسُ الخصم بقي هو الرقمَ القائم** — لا خصمَ على سعرٍ بائت",
        [dsc.orig, dsc.status, (await followupOf(p))?.approvedPrice],
        [4_000_000, "pending", 4_000_000]);
    }

    //  ③ **والعكس: التصحيحُ يسبق، فالطلبُ يُردّ** — لا أساسٌ بائت يمرّ.
    {
      const p = await mkPatient("سباق معكوس");
      await mkCase(p);
      await signExam(p, S.doc, { deviceCost: 3_000_000 });
      const f = await followupOf(p);
      //  **الخبيرُ يُختار أوّلاً** كي يبقى السباقُ على ما نقيسه: اختيارُه
      //  داخل نافذة البيع يقفل الصفَّ بنفسه فيقرأ السعرَ بعد التحرير —
      //  وهو مخرجٌ آمنٌ آخر، لكنه ليس البابَ الذي نختبره هنا.
      same("(اختير الخبير قبل السباق)",
        (await http("POST", `/api/followups/${f.id}/expert`, S.recv,
          { expertUserId: EXPERT })).status, 200);

      const holder = await pool.connect();
      let buy: Promise<any>;
      try {
        await holder.query("BEGIN");
        await holder.query(
          `SELECT id FROM post_exam_followups WHERE id = $1 FOR UPDATE`, [f.id]);
        await holder.query(
          `UPDATE post_exam_followups SET approved_price = 3300000 WHERE id = $1`, [f.id]);
        //  الموظّفُ يطلب خصماً محسوباً على ٣,٠٠٠,٠٠٠ (ما يراه على شاشته).
        buy = http("POST", `/api/followups/${f.id}/confirm-purchase`, S.recv,
          { discount: { finalPrice: 2_500_000, reason: "humanitarian" } });
        await sleep(400);
        await holder.query("COMMIT");
      } finally {
        holder.release();
      }
      const res = await buy;
      same("٨٠. **والطلبُ المحسوب على سعرٍ تغيّر تحته يُردّ ٤٠٩**", res.status, 409);
      check(String(res.body?.error ?? "").includes("تغيّر السعر الأصلي"),
        "   (برسالةٍ تقول الرقمَ الجديد)", JSON.stringify(res.body));
      same("٨١. **ولا طلبَ معلَّقٌ كُتب على أساسٍ بائت**",
        (await q(`SELECT count(*)::int AS n FROM service_discount_requests
                   WHERE patient_id=$1`, [p]))[0].n, 0);
      same("   **ولا بيعَ وقع**", (await followupOf(p))?.convertedWorkOrderId ?? null, null);
    }

    // ══════════════════════════════════════════════════════════════════
    //  ٨٢–٩١. **المريضُ متعدّدُ الأجهزة** — القفلُ على جهازه لا على ملفّه
    //
    //  العائدُ يملك أكثر من طرف: واحدٌ بِيع وسُلِّم، وطلبٌ ثانٍ اليوم. وكان
    //  فحصُ «هل عليه طلبُ خصمٍ معلَّق؟» و«هل بِيع؟» يُقاس بـ(مريض + قسم)
    //  فيخلط الجهازين: **بيعُ الأول يجمّد سعرَ الثاني**، وخصمُ الأول يمنع
    //  تصحيحَه — ولا علاقةَ لأحدهما بالآخر.
    // ══════════════════════════════════════════════════════════════════
    console.log("\n── جهازان لمريضٍ واحد ──");
    {
      const p = await mkPatient("جهازان");
      const c = await mkCase(p);
      //  الجهازُ الأول: حلقةٌ ⟵ معاينةٌ ⟵ متابعةٌ ⟵ **بيعٌ معتمَد** ⟵ تسليم.
      await q(`INSERT INTO patient_device_episodes
                 (patient_id, case_id, branch_id, sequence_number, status, agreed_cost)
               VALUES ($1,$2,1,1,'awaiting_exam',0)`, [p, c]);
      await signExam(p, S.doc, { deviceCost: 5_000_000 });
      const f1 = await followupOf(p);
      const ex1 = await examIdOf(p);
      same("٨٢. (متابعةُ الجهاز الأول بسعر معاينته)", f1?.approvedPrice, 5_000_000);
      same("   (وبيعُه اعتُمد)",
        (await http("POST", `/api/followups/${f1.id}/confirm-purchase`, S.recv,
          { expertUserId: EXPERT })).status, 200);
      //  وسُلِّم — فينفتح البابُ لجهازٍ ثانٍ على الخيط نفسه.
      await q(`UPDATE patient_device_episodes SET status='delivered', delivered_at=NOW()
                WHERE patient_id=$1`, [p]);

      //  الجهازُ الثاني: من بابه الحقيقيّ.
      const ep2 = await http("POST", `/api/patients/${p}/device-episodes`, S.recv,
        { servicePath: "exam", serviceType: "prosthetic", requestedItem: "knee" });
      same("٨٣. **والجهازُ الثاني يُفتَح على الخيط نفسه**", ep2.status, 201);
      await signExam(p, S.doc, { deviceCost: 900_000 });
      const rows = (await http("GET", `/api/followups/patient/${p}`, S.admin)).body ?? [];
      const f2 = rows.find((r: any) => Number(r.deviceEpisodeId) === Number(ep2.body?.id));
      const ex2 = await examIdOf(p);
      check(Boolean(f2) && f2.id !== f1.id,
        "٨٤. **ولكلٍّ متابعتُه** — لا متابعةٌ واحدة تُقرأ للاثنين",
        JSON.stringify(rows.map((r: any) => [r.id, r.deviceEpisodeId, r.status])));
      same("   (ومتابعةُ الثاني بسعر معاينته هو)", f2?.approvedPrice, 900_000);

      // ── (أ) **الأولُ بِيع، والثاني يُصحَّح — بحساب المدير** ──────────
      const fixA = await editExam(ex2, S.mgr, { deviceCost: 950_000 });
      same("٨٥. **(أ) وبيعُ الأول لا يجمّد سعرَ الثاني**", fixA.status, 200);
      const afterA = (await http("GET", `/api/followups/patient/${p}`, S.admin)).body ?? [];
      same("٨٦. **والتزامنُ يقع على الثاني وحده**",
        [afterA.find((r: any) => r.id === f2.id)?.approvedPrice,
          afterA.find((r: any) => r.id === f1.id)?.approvedPrice],
        [950_000, 5_000_000]);
      const ev1 = (await q(
        `SELECT count(*)::int AS n FROM post_exam_followup_events
          WHERE followup_id=$1 AND event_type='exam_price_corrected'`, [f1.id]))[0].n;
      same("٨٧. **ولا حدثَ على الأول إطلاقاً**", ev1, 0);
      same("   (ومعاينةُ الأول لم تُمَسّ)",
        (await q(`SELECT version, device_cost::int AS cost FROM medical_exams WHERE id=$1`,
          [ex1]))[0], { version: 1, cost: 5_000_000 });

      // ── (ب) **خصمٌ معلَّقٌ على الأول لا يمنع الثاني** ─────────────────
      await q(`INSERT INTO service_discount_requests
                 (patient_id, branch_id, department, context_ref, original_price,
                  proposed_final_price, discount_amount, discount_percentage,
                  is_free, reason, status, payload, requested_by)
               VALUES ($1,1,'prosthetic',$2,5000000,4000000,1000000,20.00,false,
                       'humanitarian','pending','{}'::jsonb,$3)`,
        [p, `followup:${f1.id}`, RECV]);
      const fixB = await editExam(ex2, S.mgr, { deviceCost: 970_000 });
      same("٨٨. **(ب) وخصمٌ معلَّقٌ على الأول لا يمنع تصحيحَ الثاني**", fixB.status, 200);
      same("   والتزامنُ وقع على الثاني",
        ((await http("GET", `/api/followups/patient/${p}`, S.admin)).body ?? [])
          .find((r: any) => r.id === f2.id)?.approvedPrice, 970_000);

      // ── (ج) **وخصمٌ على الثاني نفسِه يمنعه** ─────────────────────────
      await q(`INSERT INTO service_discount_requests
                 (patient_id, branch_id, department, context_ref, original_price,
                  proposed_final_price, discount_amount, discount_percentage,
                  is_free, reason, status, payload, requested_by)
               VALUES ($1,1,'prosthetic',$2,970000,800000,170000,17.53,false,
                       'humanitarian','pending','{}'::jsonb,$3)`,
        [p, `followup:${f2.id}`, RECV]);
      const fixC = await editExam(ex2, S.mgr, { deviceCost: 999_000 });
      same("٨٩. **(ج) وخصمٌ على الثاني نفسِه يمنع تصحيحَه**", fixC.status, 409);
      same("٩٠. **ولا سعرٌ تحرّك**",
        ((await http("GET", `/api/followups/patient/${p}`, S.admin)).body ?? [])
          .find((r: any) => r.id === f2.id)?.approvedPrice, 970_000);
      same("   (ولا نسخةَ معاينةٍ زائدة)",
        (await q(`SELECT device_cost::int AS cost FROM medical_exams WHERE id=$1`,
          [ex2]))[0].cost, 970_000);
      //  **والأولُ لم يتغيّر في أيٍّ من الثلاثة**.
      same("٩١. **والجهازُ الأول كما هو في المسارات الثلاثة**",
        ((await http("GET", `/api/followups/patient/${p}`, S.admin)).body ?? [])
          .find((r: any) => r.id === f1.id)?.approvedPrice, 5_000_000);
    }

    // ══ ٢٦. حذفُ المريض يبقى ممكناً — القاعدة الملزمة ═════════════════
    console.log("\n── الكاسكيد ──");
    const pDel = await mkPatient("للحذف");
    await mkCase(pDel);
    await signExam(pDel, S.doc, { deviceCost: 300_000 });
    const fDel = await followupOf(pDel);
    await http("POST", `/api/followups/${fDel.id}/commercial-price`, S.mgr,
      { finalPrice: 200_000, reason: "خصم" });
    await http("POST", `/api/followups/${fDel.id}/purchase-interest`, S.doc, {});
    check(fDel !== null, "(مريضٌ بمتابعةٍ وتسعيرٍ وإشارةٍ وأحداث)", "");
    //  **الحذفُ العاديُّ صار سلّةً** (ترحيل ٠٦٨): والكاسكيدُ الهادمُ
    //  بابُه الوحيد «حذف نهائي» من داخل السلّة. فتُنفَّذ الخطوتان معاً
    //  كي تبقى **تغطيةُ الكاسكيد كما كانت** بحرفها.
    await http("DELETE", `/api/patients/${pDel}`, S.admin,
      { reason: "اختبار الكاسكيد" });
    //  **والحذفُ النهائيُّ مقفلٌ حتى تنقضي مهلةُ الاستعادة** (المراجعة
    //  الأخيرة، القسم أ): فتُدفَع المهلةُ إلى الماضي كي يختبر هذا القسمُ
    //  الكاسكيدَ نفسَه لا بوّابةَ الانتظار.
    await q(`UPDATE patients SET deleted_at = NOW() - interval '40 days',
               restore_until = NOW() - interval '10 days' WHERE id=$1`, [pDel]);
    const del = await http("POST", `/api/patient-trash/${pDel}/purge`,
      S.admin, { reason: "اختبار الكاسكيد" });
    check(del.status === 200 || del.status === 204,
      "٢٦. **حذفُ مريضٍ بمتابعةٍ كاملة ينجح** — الكاسكيد يشملها",
      JSON.stringify({ status: del.status, body: del.body }));
    same("   ولا صفَّ متابعةٍ يتيماً بقي",
      (await q(`SELECT 1 FROM post_exam_followups WHERE patient_id = $1`, [pDel])).length, 0);
    same("   ولا حدثاً ولا طلبَ سعر",
      [(await q(`SELECT 1 FROM post_exam_followup_events WHERE patient_id=$1`, [pDel])).length,
        (await q(`SELECT 1 FROM price_change_requests WHERE patient_id=$1`, [pDel])).length],
      [0, 0]);
  } finally {
    httpServer.close();
    await cleanup();
    await q(`DELETE FROM audit_log WHERE user_id = ANY($1::int[])`, [ALL_USERS]);
    await q(`DELETE FROM system_users WHERE id = ANY($1::int[])`, [ALL_USERS]);
  }

  console.log(`\n${failures === 0 ? "✅ كل الاختبارات نجحت" : `❌ ${failures} فشل`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try { await cleanup(); await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
