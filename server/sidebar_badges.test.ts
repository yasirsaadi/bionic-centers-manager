// أرقامُ الشريط في طلبٍ واحد (§4.ii) — حيّاً على النقاط نفسِها وعلى Postgres.
// قاعدة محلّية (نسخةٌ من القالب لكلّ تشغيل): `npm run test:sidebar-badges`.
//
// ══ ما يحرسه ═══════════════════════════════════════════════════════════
// (١) **كلُّ رقمٍ في `/api/sidebar/badges` يساوي رقمَ بابه القديم** للجلسة نفسِها — مسؤولٌ واستقبالٌ ومديرُ فرعٍ وخبيرٌ ومشرفُ علاجٍ
//     طبيعيّ وطبيبٌ وموظّفٌ بلا صلاحيات — **والمفتاحُ يغيب لمن يردّه بابُه ٤٠٣ أو صفراً لغير الأهل**.
// (٢) **عدُّ «التنبيهات» في القاعدة = عدُّ القائمة** (`countRedDeliveryAlerts` ⟷ `countsAsRedAlert` على `buildDeliveryAlertItems`):
//     الموعدُ اليومَ وأمسِ وغداً بتقويم بغداد، والعذرُ فارغٌ وبياضٌ (ومنه غيرُ القاطع والسطرُ الجديد) ومكتوب، والملغى والمكتمل،
//     والفرعُ الآخر والملفُّ المُتاح له، والمريضُ في السلّة، ونطاقُ الخبير.
// (٣) **و`?since=` للسلّة** كما كان العدّادُ القديم يقرؤه.

import { hasRole } from "@shared/user_roles";
import express from "express";
import { createServer } from "http";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import * as mstore from "./manufacturing/store";
import { buildDeliveryAlertItems, deliveryAlertFilters, deliveryAlertToday } from "./manufacturing/routes";
import { countsAsRedAlert } from "@shared/manufacturing";
import { canOperateNoExam } from "@shared/pending_charge";
import { canTrashPatients } from "@shared/patient_trash";
import { canCompleteReceptionSale } from "@shared/commercial";
import { canApproveServiceDiscount } from "@shared/discount";
import { canCreateReview, canDecideReview } from "@shared/medical_review";
import { doctorSpecialties } from "./medical/store";
import { invalidatesSidebarBadges } from "../client/src/lib/queryClient";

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

const PORT = 6863;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-شارات-الشريط";
const ADMIN = 9701, RECV = 9702, MGR = 9703, EXPERT = 9704, PHYSIO = 9705, NOBODY = 9706, DOCTOR = 9707, EXPERT2 = 9708, RECV2 = 9709;

const S: Record<string, any> = {
  admin: { userId: ADMIN, role: "admin", roles: ["admin"], isAdmin: true, branchId: 0, accessibleBranches: [1, 2],
    displayName: "adm", permissions: { canViewPatients: true, canAddPatients: true, canViewPayments: true } },
  reception: { userId: RECV, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "rec", permissions: { canViewPatients: true, canAddPatients: true, canAddPayments: true,
      canViewPayments: true, canDeletePatients: true } },
  reception2: { userId: RECV2, role: "reception", roles: ["reception"], isAdmin: false, branchId: 2, accessibleBranches: [2],
    displayName: "rec2", permissions: { canViewPatients: true, canAddPatients: true, canViewPayments: true } },
  manager: { userId: MGR, role: "branch_manager", roles: ["branch_manager"], isAdmin: false, branchId: 1, accessibleBranches: [1, 2],
    displayName: "mgr", permissions: { canViewPatients: true, canViewPayments: true, canApproveDiscount: true, canAddPayments: true } },
  expert: { userId: EXPERT, role: "prosthetics_expert", roles: ["prosthetics_expert"], isAdmin: false, branchId: 1,
    accessibleBranches: [1], displayName: "exp", permissions: {} },
  physio: { userId: PHYSIO, role: "physio_specialist", roles: ["physio_specialist"], isAdmin: false, branchId: 1,
    accessibleBranches: [1], displayName: "phy", permissions: { canSupervisePhysio: true, canViewPatients: true } },
  doctor: { userId: DOCTOR, role: "doctor", roles: ["doctor"], isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "doc", permissions: { canWriteMedicalExam: true, canViewPatients: true } },
  nobody: { userId: NOBODY, role: "reception", roles: ["reception"], isAdmin: false, branchId: 1, accessibleBranches: [1],
    displayName: "nob", permissions: {} },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const { rows } = await pool.query(text, params);
  return rows as T[];
}
async function http(path: string, session: any) {
  const res = await fetch(BASE + path, {
    headers: { "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") },
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}
const fakeReq = (session: any) => ({ session: { branchSession: session } });

async function mkPatient(name: string, branchId: number, deleted: string | null = null): Promise<number> {
  const r = await q<{ id: number }>(
    `INSERT INTO patients (name, referral_source, age, medical_condition, branch_id, is_amputee, total_cost,
       patient_classification)
     VALUES ($1,$2,'40','x',$3,true,0,'new') RETURNING id`, [name, MARK, branchId]);
  if (deleted) {
    //  الحذفُ الناعم بلقطته المالية كما يكتبها `softDeletePatient` (قيودُ ترحيل ٠٦٨).
    await q(`UPDATE patients SET deleted_at = $2::timestamptz, restore_until = $2::timestamptz + INTERVAL '30 days',
               deleted_reason = 'اختبار', deleted_total_cost = 0, deleted_total_paid = 0, deleted_remaining = 0,
               deleted_needed_admin = false,
               deleted_pending_json = '{"pendingCharges":0,"pendingDiscounts":0,"pendingPriceRequests":0,"openFollowups":0,"openSettlements":0}'::jsonb
             WHERE id = $1`, [r[0].id, deleted]);
  }
  return r[0].id;
}
function addDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
async function mkOrder(o: {
  patientId: number; branchId: number; expert?: number; status?: string; due: string | null; hold?: string | null;
  trialFinal?: string | null;
}) {
  await q(`INSERT INTO prosthetic_work_orders (patient_id, branch_id, expert_user_id, service_type, purpose, status,
             current_stage, expected_delivery_date, hold_reason_code, trial_final_date, assigned_by)
           VALUES ($1,$2,$3,'prosthetic','initial_build',$4,'order_received',$5::date,$6,$7::date,$8)`,
    [o.patientId, o.branchId, o.expert ?? EXPERT, o.status ?? "active", o.due, o.hold ?? null, o.trialFinal ?? null, ADMIN]);
}

/** القراءةُ القديمة: كلُّ بابٍ كما كان الشريطُ يطلبه، ومفتاحُه حاضرٌ لمن هو أهلُه وحده. */
async function legacyBadges(rawSession: any, since: string | null): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  //  الحرّاسُ على الجلسة الفعّالة (بعد القراءة الحيّة)، والطلباتُ بالجلسة الخام كما يرسلها المتصفّح.
  const session = (await http("/api/__test/session", rawSession)).body;
  const viaStatus = async (key: string, path: string, pick: (b: any) => number) => {
    const r = await http(path, rawSession);
    if (r.status === 200) out[key] = pick(r.body);
    else if (r.status !== 403) throw new Error(`${path} → ${r.status}`);
  };
  const viaGuard = async (key: string, eligible: boolean, path: string, pick: (b: any) => number) => {
    const r = await http(path, rawSession);
    if (r.status !== 200) throw new Error(`${path} → ${r.status}`);
    if (eligible) out[key] = pick(r.body);
    else if (pick(r.body) !== 0) throw new Error(`${path} gave non-zero to ineligible`);
  };
  await viaStatus("alertCount", "/api/manufacturing/notifications", (b) => b.alertCount);
  await viaGuard("returned", canOperateNoExam(session), "/api/no-exam/returned/count", (b) => b.branch);
  await viaGuard("trash", canTrashPatients(session),
    since ? `/api/patient-trash/count?since=${encodeURIComponent(since)}` : "/api/patient-trash/count", (b) => b.count);
  await viaGuard("worklist", (await doctorSpecialties(session.userId)).length > 0, "/api/medical/worklist/count", (b) => b.count);
  const physioExaminer = (await doctorSpecialties(session.userId)).includes("physiotherapy" as any);
  await viaGuard("returnedFromDoctor", canCreateReview(session) || canDecideReview(session) || physioExaminer,
    "/api/medical-review/returned/count", (b) => b.count);
  await viaGuard("decisionQueue", canCompleteReceptionSale(session), "/api/followups/decision-queue/count", (b) => b.count);
  await viaGuard("legacyReview", canOperateNoExam(session), "/api/no-exam/review/count", (b) => b.count);
  await viaGuard("discountHistory", canApproveServiceDiscount(session), "/api/discounts/pending/count", (b) => b.count);
  await viaStatus("paymentCorrections", "/api/admin/payment-corrections/pending-count", (b) => b.count);
  await viaStatus("moneyCorrections", "/api/money-corrections/pending-count", (b) => b.count);
  await viaStatus("reserveWithdrawals", "/api/reserve-withdrawals/pending-count", (b) => b.count);
  await viaStatus("refunds", "/api/patient-refunds/pending-count", (b) => b.count);
  await viaStatus("hospitalDeliveries", "/api/hospital-ratio/deliveries/pending-count", (b) => b.count);
  await viaStatus("redFlags", "/api/physio/red-flag-reviews/pending-count", (b) => b.count);
  await viaStatus("installmentsOverdue", "/api/installments/overdue-count", (b) => b.count);
  await viaStatus("trialCalls", "/api/manufacturing/trial-awaiting",
    (b) => (b as any[]).filter((r) => r.callState !== null).length);
  await viaStatus("socketRemakes", "/api/socket-remakes/pending-count", (b) => b.count);
  await viaStatus("lateCap", "/api/late-cap/pending-count", (b) => b.count);
  await viaStatus("supervisorRequests", "/api/supervisor-requests", (b) => (b as any[]).length);
  await viaStatus("orderCancelRequests", "/api/manufacturing/cancel-requests/pending-count", (b) => b.count);
  //  §4.jy — «طلبات محوّلة إليك»: لمدير الفرع وحده (المسؤولُ يرى القائمةَ قسماً في «طلبات التصحيح» بلا رقمٍ في الشريط).
  if (!session.isAdmin && hasRole(session, "branch_manager")) {
    const r = await http("/api/approval-escalations", rawSession);
    if (r.status !== 200) throw new Error(`/api/approval-escalations → ${r.status}`);
    out.approvalEscalations = (r.body.items as any[]).filter((i) => i.open).length;
  }
  return out;
}

const sortKeys = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** عدُّ القائمة: ما تعدّه شارةُ «التنبيهات» قبل §4.ii — كلُّ الأوامر ثمّ `countsAsRedAlert` على البنود. */
async function listBasedAlertCount(filters: mstore.OrderFilters, today: string): Promise<number> {
  const items = buildDeliveryAlertItems(await mstore.listOrders(filters), today);
  return items.filter((i) => countsAsRedAlert(i.kind, i.holdReasonCode)).length;
}

async function main() {
  await q(`INSERT INTO branches (id,name) VALUES (1,'بغداد أطراف'),(2,'ذي قار') ON CONFLICT DO NOTHING`);
  //  الصلاحياتُ تُقرأ حيّاً من صفّ الحساب في كلّ طلب (`applyFreshUser` · `buildStoredPermissions`) — فالصفُّ يحمل أعلامَ جلسته بعينها،
  //  والخبيرُ الآخر بلا جلسة. والمفاتيحُ المتوقَّعة تُقرأ من الجلسة الفعّالة نفسِها (`/api/__test/session` أدناه).
  const userRows: [number, string, number, any][] = [
    [ADMIN, "admin", 1, S.admin.permissions], [RECV, "reception", 1, S.reception.permissions],
    [RECV2, "reception", 2, S.reception2.permissions], [MGR, "branch_manager", 1, S.manager.permissions],
    [EXPERT, "prosthetics_expert", 1, S.expert.permissions], [EXPERT2, "prosthetics_expert", 2, {}],
    [PHYSIO, "physio_specialist", 1, S.physio.permissions], [DOCTOR, "doctor", 1, S.doctor.permissions],
    [NOBODY, "reception", 1, S.nobody.permissions],
  ];
  for (const [id, role, b, p] of userRows) {
    const branchIds = id === MGR ? [1, 2] : [b];
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,
               can_view_patients, can_add_patients, can_add_payments, can_view_payments, can_delete_patients,
               can_approve_discount, can_manage_accounting, can_write_medical_exam, can_supervise_physio)
             VALUES ($1,$2,'x','موظّف',$3,$4,$5::jsonb,true,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             ON CONFLICT (id) DO NOTHING`,
      [id, `sb_u${id}`, role, b, JSON.stringify(branchIds), Boolean(p.canViewPatients), Boolean(p.canAddPatients),
        Boolean(p.canAddPayments), Boolean(p.canViewPayments), Boolean(p.canDeletePatients), Boolean(p.canApproveDiscount),
        Boolean(p.canManageAccounting), Boolean(p.canWriteMedicalExam), Boolean(p.canSupervisePhysio)]);
  }

  const T = deliveryAlertToday();
  //  مريضٌ جديد لكلّ أمر — أمرُ بناءٍ مفتوحٌ واحد لكلّ مريضٍ وقسم (`uq_pwo_one_open_legacy_build`).
  const A = () => mkPatient("مريض أ", 1);
  const B = () => mkPatient("مريض ب", 2);
  const PC = await mkPatient("مريض ج محذوف", 1, new Date(Date.now() - 2 * 86_400_000).toISOString());
  const PD = await mkPatient("مريض د محذوف", 1, new Date(Date.now() - 3_600_000).toISOString());
  const PE = await mkPatient("مريض هـ مُتاح", 2);
  await q(`INSERT INTO patient_branch_access (patient_id, branch_id, granted_at) VALUES ($1, 1, NOW())`, [PE]);
  void PD;

  //  الحدود كلُّها على أوامر المريض أ (فرع ١) ثمّ الفرعُ الآخر والمُتاحُ والسلّةُ والخبيرُ الآخر.
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1) });                       // أحمر
  await mkOrder({ patientId: await A(), branchId: 1, due: T });                                     // اليوم — ليس متأخّراً
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, 1) });                         // غداً
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), hold: "" });              // بياضٌ ⟵ أحمر
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), hold: "   " });           // مسافات ⟵ أحمر
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), hold: " \n\t　" }); // بياضُ JS ⟵ أحمر
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), hold: "material_delay" }); // عذرٌ مكتوب
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), hold: " patient_absent " }); // عذرٌ بمسافات
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -5), status: "cancelled" });
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -5), status: "completed" });
  await mkOrder({ patientId: await A(), branchId: 1, due: T, status: "completed" });
  await mkOrder({ patientId: await A(), branchId: 1, due: null });
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), status: "waiting_patient", hold: "trial_socket",
    trialFinal: T });                                                                       // القالبُ الاختباري — يُتّصل به
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -2), status: "on_hold" });     // متوقّفٌ بلا عذر ⟵ أحمر
  await mkOrder({ patientId: await A(), branchId: 1, due: addDays(T, -1), expert: EXPERT2 });       // خبيرٌ آخر
  await mkOrder({ patientId: await B(), branchId: 2, due: addDays(T, -3), expert: EXPERT2 });       // فرعٌ آخر
  await mkOrder({ patientId: await B(), branchId: 2, due: addDays(T, -3), status: "waiting_patient", hold: "trial_socket",
    trialFinal: addDays(T, -2), expert: EXPERT2 });                                         // فاته موعده — فرع ٢
  await mkOrder({ patientId: PC, branchId: 1, due: addDays(T, -3) });                        // في السلّة
  await mkOrder({ patientId: PE, branchId: 2, due: addDays(T, -2), expert: EXPERT2 });       // فرع ٢ مُتاحٌ لفرع ١

  //  طلباتٌ معلَّقة تُعدّ — فالمساواةُ على أرقامٍ لا على أصفارٍ وحدها.
  const PF = await A();
  await q(`INSERT INTO financial_correction_requests (target_type, target_id, patient_id, branch_id, action, before_snapshot, reason)
           VALUES ('payment', 1, $1, 1, 'update', '{}'::jsonb, 'اختبار')`, [PF]);
  await q(`INSERT INTO money_correction_requests (target_type, target_id, branch_id, action, before_snapshot, reason)
           VALUES ('expense', 1, 1, 'update', '{}'::jsonb, 'اختبار')`);
  await q(`INSERT INTO reserve_withdrawal_requests (branch_id, book, reserve, amount, purpose)
           VALUES (1, 'main', 'materials', 1000, 'اختبار'), (2, 'main', 'materials', 2000, 'اختبار')`);
  await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount) VALUES (2, 5000)`);
  for (const [pid, b] of [[PF, 1], [await B(), 2]] as [number, number][]) {
    await q(`INSERT INTO service_discount_requests (patient_id, branch_id, department, original_price, proposed_final_price,
               discount_amount, discount_percentage, reason, is_free)
             VALUES ($1, $2, 'prosthetic', 1000, 800, 200, 20, 'اختبار', false)`, [pid, b]);
  }

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(h, "base64").toString("utf8")) } : {};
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
  //  الجلسةُ كما تراها النقاطُ بعد القراءة الحيّة — مسجَّلةٌ بعد `registerRoutes` فتمرّ بالوسيط نفسِه.
  app.get("/api/__test/session", (req: any, res) => res.json(req.session?.branchSession ?? null));
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    check(skipped === 1, "جدول النقاط الحقيقي مُركَّب", String(skipped));

    // ══ ١. العدُّ في القاعدة = عدُّ القائمة ══════════════════════════════
    console.log("\n── ١. «التنبيهات»: القاعدة = القائمة ──");
    const scopes: [string, mstore.OrderFilters][] = [
      ["المسؤول (الكلّ)", {}],
      ["استقبال فرع ١", { branchId: 1 }],
      ["استقبال فرع ٢", { branchId: 2 }],
      ["مدير فرعين", { branchIds: [1, 2] }],
      ["مدير بلا فرع [-1]", { branchIds: [-1] }],
      ["الخبير", { expertUserId: EXPERT }],
      ["الخبير الآخر", { expertUserId: EXPERT2 }],
    ];
    for (const [label, f] of scopes) {
      for (const day of [addDays(T, -1), T, addDays(T, 1), addDays(T, 4)]) {
        const sqlCount = await mstore.countRedDeliveryAlerts(f, day);
        const listCount = await listBasedAlertCount(f, day);
        same(`${label} · اليوم ${day === T ? "الآن" : day}: ${listCount}`, sqlCount, listCount);
      }
    }
    //  أرقامٌ معروفة لا تساوٍ أعمى: فرعُ ١ اليوم = أمسِ بلا عذر (١ + بياض ×٣) + المتوقّفُ + الخبيرُ الآخر + المُتاحُ (فرع ٢) = ٧.
    same("فرع ١ اليوم: سبعةٌ بالضبط", await mstore.countRedDeliveryAlerts({ branchId: 1 }, T), 7);
    same("فرع ٢ اليوم: الفرعُ الآخر والمُتاح = ٢", await mstore.countRedDeliveryAlerts({ branchId: 2 }, T), 2);
    same("الخبير اليوم: خمسةٌ بلا الخبير الآخر", await mstore.countRedDeliveryAlerts({ expertUserId: EXPERT }, T), 5);
    same("غداً يدخل موعدُ اليوم: فرع ١ = ٨", await mstore.countRedDeliveryAlerts({ branchId: 1 }, addDays(T, 1)), 8);
    //  وحدُّ يوم بغداد: ٢١:٣٠ بتوقيت غرينتش هي منتصفُ الليل ونصفٌ في بغداد — اليومُ التالي.
    same("بغداد +٣: ٢١:٣٠Z يومُ الغد", deliveryAlertToday(new Date("2026-12-03T21:30:00Z")), "2026-12-04");
    same("بغداد +٣: ٢٠:٥٩Z اليومُ نفسُه", deliveryAlertToday(new Date("2026-12-03T20:59:00Z")), "2026-12-03");
    //  والحارسُ نفسُه: نطاقُ النقطة من الدالّة المصدَّرة.
    same("نطاق الاستقبال", deliveryAlertFilters(fakeReq(S.reception)), { branchId: 1 });
    same("نطاق المدير", deliveryAlertFilters(fakeReq(S.manager)), { branchIds: [1, 2] });
    same("نطاق الخبير", deliveryAlertFilters(fakeReq(S.expert)), { expertUserId: EXPERT, hideLateCapHeld: true });
    same("بلا صلاحية ⟵ ٤٠٣", deliveryAlertFilters(fakeReq(S.nobody)), null);

    // ══ ٢. الجامعُ = الأبوابُ القديمة لكلّ جلسة ════════════════════════
    console.log("\n── ٢. `/api/sidebar/badges` = الأبواب القديمة ──");
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const expectedKeys: Record<string, string[]> = {
      admin: ["alertCount", "returned", "trash", "worklist", "returnedFromDoctor", "decisionQueue", "legacyReview",
        "discountHistory", "paymentCorrections", "moneyCorrections", "reserveWithdrawals", "refunds", "hospitalDeliveries",
        "redFlags", "installmentsOverdue", "trialCalls", "socketRemakes", "orderCancelRequests", "lateCap", "supervisorRequests"],
      reception: ["alertCount", "returned", "trash", "returnedFromDoctor", "decisionQueue", "legacyReview",
        "installmentsOverdue", "trialCalls"],
      reception2: ["alertCount", "returned", "returnedFromDoctor", "legacyReview", "installmentsOverdue", "trialCalls"],
      manager: ["alertCount", "approvalEscalations", "decisionQueue", "discountHistory", "installmentsOverdue", "trialCalls"],
      expert: ["alertCount"],
      physio: ["alertCount", "worklist", "returnedFromDoctor", "redFlags", "trialCalls"],
      doctor: ["alertCount", "worklist", "returnedFromDoctor", "trialCalls"],
      nobody: [],
    };
    for (const [name, session] of Object.entries(S)) {
      for (const sinceArg of [null, since]) {
        const agg = await http(sinceArg ? `/api/sidebar/badges?since=${encodeURIComponent(sinceArg)}` : "/api/sidebar/badges", session);
        check(agg.status === 200, `${name}: ٢٠٠`, String(agg.status));
        const legacy = await legacyBadges(session, sinceArg);
        same(`${name}${sinceArg ? " (since)" : ""}: كلُّ مفتاحٍ = بابُه`, sortKeys(agg.body ?? {}), sortKeys(legacy));
        same(`${name}${sinceArg ? " (since)" : ""}: المفاتيحُ لمن هو أهلُها وحده`,
          Object.keys(agg.body ?? {}).sort(), [...expectedKeys[name]].sort());
      }
    }
    //  أرقامٌ معروفة على الجامع نفسِه.
    const a = (await http("/api/sidebar/badges", S.admin)).body;
    same("المسؤول: التنبيهات ٨ (ستّةٌ على المريض أ + فرع ٢ ×٢)", a.alertCount, 8);
    same("المسؤول: السلّة ٢ بلا since", a.trash, 2);
    same("المسؤول: السلّة ١ منذ أمس", (await http(`/api/sidebar/badges?since=${encodeURIComponent(since)}`, S.admin)).body.trash, 1);
    same("المسؤول: القالب الاختباري ٢ (اليوم وفاته)", a.trialCalls, 2);
    same("الاستقبال: القالب الاختباري ١ (فرعُه)", (await http("/api/sidebar/badges", S.reception)).body.trialCalls, 1);
    same("الاستقبال: التنبيهات ٧ (منها المُتاحُ من فرع ٢)", (await http("/api/sidebar/badges", S.reception)).body.alertCount, 7);
    same("الخبير: التنبيهات ٥", (await http("/api/sidebar/badges", S.expert)).body.alertCount, 5);
    same("المسؤول: تصحيحُ الدفعات ١ · الصرف ١ · السحب ٢ · المستشفى ١", [a.paymentCorrections, a.moneyCorrections,
      a.reserveWithdrawals, a.hospitalDeliveries], [1, 1, 2, 1]);
    same("المسؤول: خصومات سابقة ٢", a.discountHistory, 2);
    //  والمديرُ بفرعه النشط وحده (§4.ay — `applyFreshUser`) ولو حمل حسابُه فرعين.
    same("المدير: خصومات سابقة ١ (فرعُه النشط)", (await http("/api/sidebar/badges", S.manager)).body.discountHistory, 1);
    same("بلا صلاحيات: ردٌّ فارغ", (await http("/api/sidebar/badges", S.nobody)).body, {});

    // ══ ٣. إبطالُ العدّادات القديمة يُبطل الجامع ═══════════════════════
    console.log("\n── ٣. الواجهة: إبطالُ مفتاحٍ قديم يصيب الجامع ──");
    const yes: unknown[][] = [
      ["/api/patient-trash/count"], ["/api/medical/worklist"], ["/api/followups/decision-queue"],
      ["/api/physio/red-flag-reviews"], ["/api/physio/red-flag-reviews", "pending-count"], ["/api/installments"],
      ["/api/manufacturing/trial-awaiting"], ["/api/manufacturing/notifications"], ["/api/no-exam/review"],
      ["/api/no-exam/returned/count"], ["/api/admin/payment-corrections", "pending-count"], ["/api/money-corrections"],
      ["/api/reserve-withdrawals"], ["/api/patient-refunds"], ["/api/hospital-ratio"], ["/api/medical-review/returned"],
      ["/api/discounts/pending"],
    ];
    for (const k of yes) check(invalidatesSidebarBadges({ queryKey: k }), `يُبطل: ${JSON.stringify(k)}`);
    const no: unknown[][] = [
      ["/api/patients"], ["/api/patient-trash"], ["/api/admin/payment-corrections", "pending"],
      ["/api/medical/worklist", "list"], ["/api/followups"], ["/api/medical-review/returned/count"], ["/api/discounts"],
    ];
    for (const k of no) check(!invalidatesSidebarBadges({ queryKey: k }), `لا يُبطل (كما كان): ${JSON.stringify(k)}`);
    check(!invalidatesSidebarBadges(undefined), "بلا مفتاح ⟵ الإبطالُ العامّ يصيبه وحده");
  } finally {
    httpServer.close();
    await pool.end();
  }
  console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
