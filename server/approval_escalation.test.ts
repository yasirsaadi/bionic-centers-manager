// **تحويلُ الاعتماد المتأخّر إلى مدير الفرع** (قرارُ المالك ٢٠٢٦-١٢-١٨، ترحيل ٢٤٩، §4.jy) — حيّاً على Postgres وعلى النقاط الحقيقية.
// قاعدة محلّية: `npm run test:approval-escalation`.
//
//   • **أ**: قبل المهلة لا تحويل، ومديرُ الفرع يُردّ ٤٠٣ كما كان.
//   • **ب**: بعد المهلة يتحوّل الطلب ويصل مديرَ فرعه تنبيهٌ فوريّ — لا مَن قدّمه، ولا حذفُ دفعةٍ تحمل جلسات، ولا ما قُدِّم قبل التشغيل،
//            ولا فرعٌ أطفأه المالك، ولا مديرُ فرعٍ آخر.
//   • **ج**: المديرُ يعتمد ويرفض بالأبواب القائمة نفسِها — بالتفويض وسطرِ تدقيقٍ باسمه، وأوّلُ قرارٍ يُغلق الطلب.
//   • **د**: المالكُ يقرّر بعد التحويل فيُغلق، والمديرُ يُردّ برسالةٍ تقول ذلك.
//   • **هـ**: التذكيرُ بعد ساعة مرّةً واحدة للاثنين، ولا اعتمادَ تلقائيّ.
//   • **و**: ملخّصُ المالك اليوميّ بعد الثامنة صباحاً بتوقيت بغداد، مرّةً واحدة.
//   • **ز**: الإعدادُ للمالك وحده — المهلةُ بحدودها والفروع، وسطرُ تدقيق؛ والقائمةُ والشارةُ لمن تحوّل إليه.

import express from "express";
import { createServer } from "http";
import { readFileSync } from "fs";
import { pool } from "./db";
import { registerRoutes } from "./routes";
import { runApprovalEscalationOnce } from "./approval_escalation/store";
import { approvalEscalationsBadge } from "./approval_escalation/routes";
import { baghdadTodayYmd } from "@shared/visit_date";
import { eligibleStaffEvents } from "@shared/staff_notifications";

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

const PORT = 6911;
const BASE = `http://127.0.0.1:${PORT}`;
const MARK = "اختبار-تحويل-الاعتماد";
const BG = 9751, DQ = 9752;
const ADMIN = 9971, ACC = 9972, MGR = 9973, MGR2 = 9974, MGR_DQ = 9975, ACC_DQ = 9976;
const USERS = [ADMIN, ACC, MGR, MGR2, MGR_DQ, ACC_DQ];
const BRANCHES = [BG, DQ];
const TODAY = baghdadTodayYmd();

const S = {
  admin: { userId: ADMIN, role: "admin", isAdmin: true, branchId: BG, accessibleBranches: BRANCHES, displayName: "المالك", permissions: {} },
  acc: { userId: ACC, role: "accountant", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "محاسب", permissions: {} },
  mgr: { userId: MGR, role: "branch_manager", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "مدير بغداد", permissions: { canViewPayments: true } },
  mgr2: { userId: MGR2, role: "branch_manager", isAdmin: false, branchId: BG, accessibleBranches: [BG], displayName: "مدير بغداد الثاني", permissions: { canViewPayments: true } },
  mgrDq: { userId: MGR_DQ, role: "branch_manager", isAdmin: false, branchId: DQ, accessibleBranches: [DQ], displayName: "مدير ذي قار", permissions: { canViewPayments: true } },
};

async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return (await pool.query(text, params)).rows as T[];
}
async function http(method: string, path: string, session: any, body?: any) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", "x-test-session": Buffer.from(JSON.stringify(session), "utf8").toString("base64") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const EVENTS = ["approval_escalated", "approval_escalation_reminder", "approval_delegated_digest"];
async function cleanup() {
  await q(`DELETE FROM approval_escalations WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM staff_notification_outbox WHERE event_type = ANY($1::text[]) OR target_user_ids && $2::int[]`, [EVENTS, USERS]);
  await q(`DELETE FROM staff_notification_prefs WHERE user_id = ANY($1::int[])`, [USERS]);
  await q(`DELETE FROM financial_correction_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM money_correction_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM reserve_withdrawal_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM patient_refund_requests WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM hospital_ratio_deliveries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM expenses WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM cash_book_entries WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM cash_book_reserves WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM cash_book_openings WHERE branch_id = ANY($1::int[])`, [BRANCHES]);
  await q(`DELETE FROM audit_log WHERE branch_id = ANY($1::int[]) OR entity_type = 'approval_escalation'`, [BRANCHES]);
  await q(`DELETE FROM post_exam_followups WHERE patient_id IN (SELECT id FROM patients WHERE referral_source = $1)`, [MARK]);
  await q(`DELETE FROM payments WHERE patient_id IN (SELECT id FROM patients WHERE referral_source = $1)`, [MARK]);
  await q(`DELETE FROM patient_cases WHERE patient_id IN (SELECT id FROM patients WHERE referral_source = $1)`, [MARK]);
  await q(`DELETE FROM patients WHERE referral_source = $1`, [MARK]);
}

/** طلبٌ قُدِّم قبل `minutesAgo` دقيقة — بتقديم وقته مباشرةً (الدورةُ تقرأ الوقت لا تنتظره). */
async function age(table: string, id: number, minutesAgo: number) {
  await q(`UPDATE ${table} SET requested_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, minutesAgo]);
}
const escRow = async (kind: string, id: number) =>
  (await q(`SELECT manager_user_ids, closed_at IS NOT NULL AS closed, decision, decided_by_name, delegated, reminded_at IS NOT NULL AS reminded,
                   summarized_at IS NOT NULL AS summarized
              FROM approval_escalations WHERE kind = $1 AND request_id = $2`, [kind, id]))[0] ?? null;
const outbox = (ev: string) => q(`SELECT text, target_user_ids, link_path FROM staff_notification_outbox WHERE event_type = $1 ORDER BY id`, [ev]);

async function main() {
  await q(`INSERT INTO branches (id, name) VALUES ($1,$2),($3,$4) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
    [BG, `${MARK} بغداد`, DQ, `${MARK} ذي قار`]);
  for (const [id, role, br] of [[ADMIN, "admin", BG], [ACC, "accountant", BG], [MGR, "branch_manager", BG], [MGR2, "branch_manager", BG],
    [MGR_DQ, "branch_manager", DQ], [ACC_DQ, "accountant", DQ]] as any[]) {
    await q(`INSERT INTO system_users (id,username,password_hash,display_name,role,branch_id,branch_ids,is_active,can_request_reserve_withdrawal,can_add_expenses)
             VALUES ($1,$2,'x',$3,$4,$5,$6::jsonb,true,true,true)
             ON CONFLICT (id) DO UPDATE SET role=EXCLUDED.role, branch_id=EXCLUDED.branch_id, branch_ids=EXCLUDED.branch_ids,
               display_name=EXCLUDED.display_name, is_active=true, can_request_reserve_withdrawal=true, can_add_expenses=true`,
      [id, `ae_u${id}`, Object.values(S).find((x) => x.userId === id)?.displayName ?? `u${id}`, role, br,
       JSON.stringify(role === "admin" ? BRANCHES : [br])]);
  }
  //  يومَ يُشغَّل يُكتب `since` بوقت الترحيل؛ والاختبارُ يقدّم أوقاتَ الطلبات، فيُرجعه إلى الماضي (ويختبر `since` في ب٦).
  await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
    [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [], since: "2020-01-01T00:00:00Z" })]);
  //  ما يُفعّله ترحيلُ ٢٤٩ للمدراء والمسؤول — لهؤلاء الحساباتِ الجديدة.
  for (const u of [MGR, MGR2, MGR_DQ]) for (const ev of ["approval_escalated", "approval_escalation_reminder"]) {
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [u, ev]);
  }
  await cleanup();
  for (const u of [MGR, MGR2, MGR_DQ]) for (const ev of ["approval_escalated", "approval_escalation_reminder"]) {
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [u, ev]);
  }
  for (const ev of ["approval_escalation_reminder", "approval_delegated_digest"]) {
    await q(`INSERT INTO staff_notification_prefs (user_id, event_type) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [ADMIN, ev]);
  }

  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    const h = r.headers["x-test-session"];
    r.session = h ? { branchSession: JSON.parse(Buffer.from(String(h), "base64").toString("utf8")) } : {};
    next();
  });
  const realUse = app.use.bind(app);
  (app as any).use = (...args: any[]) => {
    if (args.length === 1 && typeof args[0] === "function" && args[0].name === "session") return app;
    return realUse(...(args as [any]));
  };
  const httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  httpServer.listen(PORT);
  await new Promise((r) => httpServer.once("listening", r));

  try {
    //  ── التمهيد: دفترٌ وقاصةٌ ومصروفٌ ومريض.
    same("تمهيد: بدايةُ الدفتر ورصيدُ قاصة المواد",
      [(await http("POST", "/api/cash-book/opening", S.admin, { branchId: BG, book: "devices", openingDate: TODAY, cash: 1_000_000 })).status,
       (await http("POST", "/api/cash-book/reserves", S.admin, { branchId: BG, book: "devices", reserve: "materials", openingBalance: 900_000 })).status],
      [200, 200]);
    const [ex] = await q(`INSERT INTO expenses (branch_id, category, section, amount, expense_date, description, created_by)
       VALUES ($1,'materials','prosthetic',500000,$2,'مواد',$3) RETURNING id`, [BG, TODAY, String(ACC)]);
    const [pt] = await q(`INSERT INTO patients (name, referral_source, age, medical_condition, branch_id, is_amputee, total_cost, patient_classification)
       VALUES ('مريض التحويل', $1, '40', 'x', $2, true, 0, 'new') RETURNING id`, [MARK, BG]);
    const PID = Number(pt.id);

    //  الطلباتُ بالأبواب الحقيقية: سحبان من القاصة وتصحيحُ مصروف.
    const rw1 = await http("POST", "/api/reserve-withdrawals", S.acc, { book: "devices", reserve: "materials", amount: 100_000, purpose: `${MARK} مواد ١` });
    const rw2 = await http("POST", "/api/reserve-withdrawals", S.acc, { book: "devices", reserve: "materials", amount: 50_000, purpose: `${MARK} مواد ٢` });
    const mc = await http("POST", "/api/money-corrections", S.acc, { targetType: "expense", targetId: Number(ex.id), action: "update", amount: 450_000, reason: `${MARK} مبلغٌ خاطئ` });
    same("تمهيد: الطلباتُ الثلاثة قُبلت", [rw1.status, rw2.status, mc.status], [200, 200, 200]);
    const RW1 = Number(rw1.body?.id), RW2 = Number(rw2.body?.id), MC = Number(mc.body?.id);
    //  ومباشرةً (جداولُها كما هي): تصحيحُ دفعةٍ، وحذفُ دفعةٍ تحمل جلسات، وطلبُ المدير نفسِه، واسترجاعٌ، وتسليمٌ للمستشفى، وطلبُ ذي قار.
    let target = 0;
    const fcr = async (action: string, before: object, by: number, branch = BG) => Number((await q(
      `INSERT INTO financial_correction_requests (target_type, target_id, patient_id, branch_id, action, before_snapshot, requested_patch, reason, requested_by, requested_by_name)
       VALUES ('payment', $9, $1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8) RETURNING id`,
      [PID, branch, action, JSON.stringify(before), action === "update" ? JSON.stringify({ amount: 90_000 }) : null, `${MARK} سبب`, by, `u${by}`, 900_000 + ++target]))[0].id);
    const FCR_UPD = await fcr("update", { amount: 100_000, sessionCount: 0 }, ACC);
    const FCR_DEL_SESS = await fcr("delete", { amount: 100_000, sessionCount: 10 }, ACC);
    const FCR_DEL_PLAIN = await fcr("delete", { amount: 20_000, sessionCount: 0 }, ACC);
    const FCR_MGR_OWN = await fcr("update", { amount: 70_000 }, MGR);
    const FCR_DQ = await fcr("update", { amount: 60_000 }, ACC_DQ, DQ);
    const [pc] = await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id) VALUES ($1, 'prosthetic', $2) RETURNING id`, [PID, BG]);
    const [rf] = await q(`INSERT INTO patient_refund_requests (patient_id, case_id, case_type, branch_id, amount, reason, detail, requested_by, requested_by_name)
       VALUES ($1,$4,'prosthetic',$2,25000,'اختبار','تفصيل',$3,'محاسب') RETURNING id`, [PID, BG, ACC, Number(pc.id)]);
    const [hd] = await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount, requested_by, requested_by_name) VALUES ($1, 30000, $2, 'محاسب') RETURNING id`, [BG, ACC]);
    const RF = Number(rf.id), HD = Number(hd.id);

    console.log("\n── أ. قبل المهلة ──");
    await age("reserve_withdrawal_requests", RW1, 29);
    await runApprovalEscalationOnce();
    same("أ١. **٢٩ دقيقة ⟵ لا تحويل**", await escRow("reserve", RW1), null);
    same("أ٢. **ومديرُ الفرع يُردّ ٤٠٣ كما كان** — لا يقرّر قبل التحويل",
      (await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.mgr, { note: "x" })).status, 403);
    same("أ٣. وقائمتُه فارغة وشارتُه صفر",
      [(await http("GET", "/api/approval-escalations", S.mgr)).body?.items?.length, await approvalEscalationsBadge({ session: { branchSession: S.mgr } })], [0, 0]);

    console.log("\n── ب. التحويل ──");
    for (const [t, id] of [["reserve_withdrawal_requests", RW1], ["reserve_withdrawal_requests", RW2], ["money_correction_requests", MC],
      ["financial_correction_requests", FCR_UPD], ["financial_correction_requests", FCR_DEL_SESS], ["financial_correction_requests", FCR_DEL_PLAIN],
      ["financial_correction_requests", FCR_MGR_OWN], ["financial_correction_requests", FCR_DQ], ["patient_refund_requests", RF],
      ["hospital_ratio_deliveries", HD]] as [string, number][]) await age(t, id, 31);
    //  ذي قار مطفأٌ في الإعداد — بنقطة المالك.
    const put = await http("PUT", "/api/admin/settings/approval-escalation", S.admin, { waitMinutes: 30, disabledBranchIds: [DQ] });
    same("ب٠. المالكُ يطفئ ذي قار من الإعداد", [put.status, put.body?.disabledBranchIds], [200, [DQ]]);
    const r1 = await runApprovalEscalationOnce();
    same("ب١. **٣١ دقيقة ⟵ يتحوّل** السحبان والتصحيحُ وتصحيحُ الدفعة وحذفُ الدفعة بلا جلسات والاسترجاعُ والتسليم",
      [!!(await escRow("reserve", RW1)), !!(await escRow("reserve", RW2)), !!(await escRow("mcr", MC)), !!(await escRow("fcr", FCR_UPD)),
       !!(await escRow("fcr", FCR_DEL_PLAIN)), !!(await escRow("refund", RF)), !!(await escRow("hospital", HD))],
      [true, true, true, true, true, true, true]);
    same("ب٢. **وحذفُ صفّ دفعةٍ يحمل جلسات يتحوّل أيضاً** (قرارُ المالك «بلا سقف» ⟵ «نعم»)",
      (await escRow("fcr", FCR_DEL_SESS))?.manager_user_ids, [MGR, MGR2]);
    same("ب٣. **طلبُ المدير نفسِه يتحوّل إلى زميله لا إليه**", (await escRow("fcr", FCR_MGR_OWN))?.manager_user_ids, [MGR2]);
    same("ب٤. **فرعٌ أطفأه المالك لا يتحوّل**", await escRow("fcr", FCR_DQ), null);
    same("ب٥. مدراءُ الفرع وحدهم — لا مديرُ ذي قار", (await escRow("reserve", RW1))?.manager_user_ids, [MGR, MGR2]);
    same("ب٥ب. عدّادُ الدورة", r1.escalated, 9);
    const ev = await outbox("approval_escalated");
    const rwEv = ev.find((e: any) => String(e.text).includes(`سحب من قاصة المواد (#${RW1})`));
    const sessEv = ev.find((e: any) => String(e.text).includes(`حذف دفعة (#${FCR_DEL_SESS})`));
    check(!!sessEv && String(sessEv.text).includes("⚠ هذا الصفّ يحمل 10 جلسات") && String(sessEv.text).includes("تبقى كلفةُ القسم"),
      "ب٥أ. **وتنبيهُه يحمل التنبيهَ الأصفر بعدد الجلسات** (§4.jv)", String(sessEv?.text));
    check(ev.length === 9 && !!rwEv && String(rwEv.text).includes("100,000 دينار") && rwEv.link_path === "/approval-escalations"
      && JSON.stringify(rwEv.target_user_ids) === JSON.stringify([MGR, MGR2]),
      "ب٥ج. **تنبيهٌ فوريّ لكلّ تحويل** بالمبلغ والرابط، لمدراء الفرع", JSON.stringify(ev.map((e: any) => [e.text.split("\n")[1], e.target_user_ids])));
    same("ب٥د. **والنوعُ يصل المديرَ بالقاعدة القائمة** (الجرسُ وإشعارُ الهاتف)",
      [eligibleStaffEvents({ role: "branch_manager" } as any).includes("approval_escalated"),
       eligibleStaffEvents({ role: "reception" } as any).includes("approval_escalated")], [true, false]);
    const r2 = await runApprovalEscalationOnce();
    same("ب٥هـ. **ودورةٌ ثانية لا تكرّر**", [r2.escalated, (await outbox("approval_escalated")).length], [0, 9]);
    //  طلبٌ قُدِّم قبل التشغيل (قبل `since`) لا يتحوّل.
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [DQ], since: new Date(Date.now() - 10 * 60_000).toISOString() })]);
    const rw3 = await http("POST", "/api/reserve-withdrawals", S.acc, { book: "devices", reserve: "materials", amount: 10_000, purpose: `${MARK} قديم` });
    await age("reserve_withdrawal_requests", Number(rw3.body?.id), 40);
    await runApprovalEscalationOnce();
    same("ب٦. **ما قُدِّم قبل التشغيل لا يتحوّل** — المعلَّقُ يومَ النشر يبقى للمالك", await escRow("reserve", Number(rw3.body?.id)), null);
    same("ب٦ب. والمالكُ يرفضه كما كان", (await http("POST", `/api/reserve-withdrawals/${Number(rw3.body?.id)}/reject`, S.admin, { note: "مكرّر" })).status, 200);
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [DQ], since: "2020-01-01T00:00:00Z" })]);

    console.log("\n── ج. المديرُ يقرّر بالتفويض ──");
    const list = await http("GET", "/api/approval-escalations", S.mgr);
    const items: any[] = list.body?.items ?? [];
    same("ج١. **القائمةُ للمدير**: ما تحوّل إليه في فرعه بلا طلباته",
      items.map((i) => `${i.kind}:${i.requestId}`).sort(),
      [`fcr:${FCR_DEL_PLAIN}`, `fcr:${FCR_DEL_SESS}`, `fcr:${FCR_UPD}`, `hospital:${HD}`, `mcr:${MC}`, `refund:${RF}`, `reserve:${RW1}`, `reserve:${RW2}`].sort());
    same("ج١ب. وزميلُه يرى طلبَ المدير الأوّل، ومديرُ ذي قار لا يرى شيئاً",
      [(await http("GET", "/api/approval-escalations", S.mgr2)).body?.items?.some((i: any) => i.requestId === FCR_MGR_OWN && i.kind === "fcr"),
       (await http("GET", "/api/approval-escalations", S.mgrDq)).body?.items?.length], [true, 0]);
    same("ج١ج. **الشارة** للمدير", await approvalEscalationsBadge({ session: { branchSession: S.mgr } }), 8);
    const sessItem = items.find((i) => i.kind === "fcr" && i.requestId === FCR_DEL_SESS);
    const plainItem = items.find((i) => i.kind === "fcr" && i.requestId === FCR_DEL_PLAIN);
    check(String(sessItem?.warning ?? "").startsWith("هذا الصفّ يحمل 10 جلسات") && plainItem?.warning == null,
      "ج١ج٢. **بطاقةُ المدير تحمل التنبيهَ الأصفر** لحذف صفّ الجلسات وحده", JSON.stringify([sessItem?.warning, plainItem?.warning]));
    same("ج١د. **والمحاسبُ لا يقرّر ولو تحوّل** (٤٠٣)", (await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.acc, {})).status, 403);
    same("ج١هـ. **ومديرُ فرعٍ آخر لا يقرّر** (٤٠٣)", (await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.mgrDq, {})).status, 403);
    const own = await http("POST", `/api/admin/payment-corrections/${FCR_MGR_OWN}/approve`, S.mgr, {});
    same("ج١و. **ولا يعتمد طلبَه هو** — ٤٠٣ برسالةٍ تقول ذلك", [own.status, own.body?.message], [403, "هذا طلبُك — لا يعتمده إلّا المسؤول."]);
    const sess = await http("POST", `/api/admin/payment-corrections/${FCR_DEL_SESS}/reject`, S.mgr, { decisionNote: "الصفّ صحيح" });
    same("ج١ز. **وحذفُ صفّ الجلسات يقرّره المدير بالتفويض** (رفضٌ يُبقي الجلسات)",
      [sess.status, (await escRow("fcr", FCR_DEL_SESS))?.decision, (await escRow("fcr", FCR_DEL_SESS))?.delegated], [200, "rejected", true]);

    const before = Number((await q(`SELECT COALESCE(SUM(amount),0) AS s FROM cash_book_entries WHERE branch_id=$1 AND kind='materials_withdrawn' AND deleted_at IS NULL`, [BG]))[0]?.s ?? 0);
    const ap = await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.mgr, { note: "معتمد" });
    const after = Number((await q(`SELECT COALESCE(SUM(amount),0) AS s FROM cash_book_entries WHERE branch_id=$1 AND kind='materials_withdrawn' AND deleted_at IS NULL`, [BG]))[0]?.s ?? 0);
    const [rwRow] = await q(`SELECT status, decided_by, decided_by_name FROM reserve_withdrawal_requests WHERE id=$1`, [RW1]);
    same("ج٢. **المديرُ يعتمد السحب بالباب نفسِه** — يُكتب سطرُ السحب، والطلبُ باسمه",
      [ap.status, after - before, rwRow.status, Number(rwRow.decided_by), rwRow.decided_by_name], [200, 100_000, "approved", MGR, "مدير بغداد"]);
    same("ج٣. **صفُّ التحويل يُغلق بالتفويض**", await escRow("reserve", RW1),
      { manager_user_ids: [MGR, MGR2], closed: true, decision: "approved", decided_by_name: "مدير بغداد", delegated: true, reminded: false, summarized: false });
    const audit = await q(`SELECT action, user_id, notes FROM audit_log WHERE entity_type='approval_escalation' AND action='approve' ORDER BY id`);
    check(audit.length === 1 && audit[0].action === "approve" && Number(audit[0].user_id) === MGR && String(audit[0].notes).includes("بالتفويض"),
      "ج٤. **سطرُ تدقيقٍ «بالتفويض» باسم المدير**", JSON.stringify(audit));
    const twice = await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.mgr2, {});
    same("ج٥. **أوّلُ قرارٍ يُغلق** — زميلُه يُردّ برسالة «قرّره غيرُك»", [twice.status, twice.body?.error], [403, "أُغلق هذا الطلب — قرّره غيرُك. حدّث الصفحة."]);
    const owner2 = await http("POST", `/api/reserve-withdrawals/${RW1}/approve`, S.admin, {});
    check(owner2.status >= 400 && owner2.status < 500, "ج٥ب. والمالكُ بعده يُردّ بباب نوعه (لا يُسحب مرّتين)", String(owner2.status));

    const mcAp = await http("POST", `/api/money-corrections/${MC}/approve`, S.mgr, { note: "صحيح" });
    const [exAfter] = await q(`SELECT amount FROM expenses WHERE id=$1`, [ex.id]);
    same("ج٦. **تصحيحُ المصروف بالتفويض** يطبَّق", [mcAp.status, Number(exAfter.amount), (await escRow("mcr", MC))?.delegated], [200, 450_000, true]);
    const fRj = await http("POST", `/api/admin/payment-corrections/${FCR_UPD}/reject`, S.mgr, { decisionNote: "غير لازم" });
    same("ج٧. **رفضُ تصحيح الدفعة بالتفويض**", [fRj.status, (await escRow("fcr", FCR_UPD))?.decision, (await escRow("fcr", FCR_UPD))?.delegated], [200, "rejected", true]);
    const rfRj = await http("POST", `/api/patient-refunds/${RF}/reject`, S.mgr, { note: "لا استرجاع" });
    same("ج٨. **رفضُ الاسترجاع بالتفويض**", [rfRj.status, (await escRow("refund", RF))?.decision], [200, "rejected"]);
    const hdRj = await http("POST", `/api/hospital-ratio/deliveries/${HD}/reject`, S.mgr, { note: "لم يُسلَّم" });
    same("ج٩. **رفضُ تسليم المستشفى بالتفويض**", [hdRj.status, (await escRow("hospital", HD))?.decision], [200, "rejected"]);

    console.log("\n── د. المالكُ يقرّر بعد التحويل ──");
    const oAp = await http("POST", `/api/reserve-withdrawals/${RW2}/reject`, S.admin, { note: "ليس الآن" });
    same("د١. **المالكُ يقرّر في أيّ وقت** — الصفُّ يُغلق باسمه بلا تفويض",
      [oAp.status, (await escRow("reserve", RW2))?.decision, (await escRow("reserve", RW2))?.decided_by_name, (await escRow("reserve", RW2))?.delegated],
      [200, "rejected", "المالك", false]);
    const late = await http("POST", `/api/reserve-withdrawals/${RW2}/approve`, S.mgr, {});
    same("د٢. **والمديرُ بعده يُردّ** «قرّره غيرُك»", [late.status, late.body?.error], [403, "أُغلق هذا الطلب — قرّره غيرُك. حدّث الصفحة."]);
    const closedItem = (await http("GET", "/api/approval-escalations", S.mgr)).body?.items?.find((i: any) => i.kind === "reserve" && i.requestId === RW2);
    same("د٣. **ويرى المديرُ أنّه أُغلق ومَن أغلقه**", [closedItem?.open, closedItem?.decision, closedItem?.decidedByName], [false, "rejected", "المالك"]);
    //  قرارٌ خارج الأبواب (لا يكتب الصفّ) — الدورةُ تُغلقه من الطلب.
    await q(`UPDATE financial_correction_requests SET status='rejected', decided_by=$2, decided_by_name='المالك', decided_at=now() WHERE id=$1`, [FCR_DEL_PLAIN, ADMIN]);
    await runApprovalEscalationOnce();
    same("د٤. **الدورةُ تُغلق ما قُرِّر بغير بابها** — بالاسم وبلا تفويض",
      [(await escRow("fcr", FCR_DEL_PLAIN))?.closed, (await escRow("fcr", FCR_DEL_PLAIN))?.delegated], [true, false]);
    //  إطفاءُ الفرع بعد التحويل يعيد القرارَ للمالك وحده.
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [BG], since: "2020-01-01T00:00:00Z" })]);
    const off = await http("POST", `/api/admin/payment-corrections/${FCR_MGR_OWN}/reject`, S.mgr2, { decisionNote: "x" });
    same("د٥. **إطفاءُ الفرع يعيد القرارَ للمالك وحده** (٤٠٣ برسالته)", [off.status, off.body?.message],
      [403, "أطفأ المسؤولُ تحويلَ الاعتماد لهذا الفرع — القرارُ له وحده."]);
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [DQ], since: "2020-01-01T00:00:00Z" })]);

    console.log("\n── هـ. التذكيرُ بعد ساعة ──");
    const t59 = new Date(Date.now() + 59 * 60_000);
    same("هـ١. **٥٩ دقيقة بعد التحويل ⟵ لا تذكير**", (await runApprovalEscalationOnce(t59)).reminded, 0);
    const t61 = new Date(Date.now() + 61 * 60_000);
    same("هـ٢. **٦١ دقيقة ⟵ تذكيرٌ للطلب المفتوح الوحيد** (طلبُ المدير الأوّل)", (await runApprovalEscalationOnce(t61)).reminded, 1);
    const rem = await outbox("approval_escalation_reminder");
    same("هـ٣. **للمدير الثاني وللمالك** — لا لمن قدّمه", rem.map((r: any) => r.target_user_ids).sort(), [[ADMIN], [MGR2]].sort());
    same("هـ٤. **مرّةً واحدة**", [(await runApprovalEscalationOnce(new Date(Date.now() + 200 * 60_000))).reminded, (await outbox("approval_escalation_reminder")).length], [0, 2]);
    const [still] = await q(`SELECT status FROM financial_correction_requests WHERE id=$1`, [FCR_MGR_OWN]);
    same("هـ٥. **ولا اعتمادَ تلقائيّ** — الطلبُ معلَّق", still.status, "pending");

    console.log("\n── و. ملخّصُ المالك اليوميّ ──");
    //  ما قُرِّر اليوم لا يدخل حتى الغد: الغدُ ٧:٥٩ ثمّ ٨:٠١ بتوقيت بغداد.
    const shifted = Date.now() + 3 * 3600_000;
    const tomorrowStart = Math.floor(shifted / 86_400_000) * 86_400_000 + 86_400_000 - 3 * 3600_000;
    same("و١. **قبل الثامنة لا ملخّص**", (await runApprovalEscalationOnce(new Date(tomorrowStart + 7 * 3600_000 + 59 * 60_000))).digested, 0);
    same("و٢. **بعد الثامنة ⟵ ملخّصٌ بالقرارات بالتفويض الستّة**",
      (await runApprovalEscalationOnce(new Date(tomorrowStart + 8 * 3600_000 + 60_000))).digested, 6);
    const dg = await outbox("approval_delegated_digest");
    check(dg.length === 1 && JSON.stringify(dg[0].target_user_ids) === JSON.stringify([ADMIN]) && String(dg[0].text).includes("مدير بغداد")
      && String(dg[0].text).includes(`سحب من قاصة المواد (#${RW1})`) && !String(dg[0].text).includes(`سحب من قاصة المواد (#${RW2})`),
      "و٣. **للمالك وحده، باسم المدير، بلا ما قرّره المالكُ نفسُه**", JSON.stringify(dg));
    same("و٤. **مرّةً واحدة**", (await runApprovalEscalationOnce(new Date(tomorrowStart + 9 * 3600_000))).digested, 0);

    console.log("\n── ز. الإعدادُ والقائمة ──");
    same("ز١. **الإعدادُ للمالك وحده**", [(await http("GET", "/api/admin/settings/approval-escalation", S.mgr)).status,
      (await http("PUT", "/api/admin/settings/approval-escalation", S.mgr, { waitMinutes: 10 })).status], [403, 403]);
    same("ز٢. **المهلةُ بحدودها** (٤ و١٤٤١ و٧٫٥ ⟵ ٤٠٠)", [
      (await http("PUT", "/api/admin/settings/approval-escalation", S.admin, { waitMinutes: 4 })).status,
      (await http("PUT", "/api/admin/settings/approval-escalation", S.admin, { waitMinutes: 1441 })).status,
      (await http("PUT", "/api/admin/settings/approval-escalation", S.admin, { waitMinutes: 7.5 })).status], [400, 400, 400]);
    const ok = await http("PUT", "/api/admin/settings/approval-escalation", S.admin, { waitMinutes: 45, disabledBranchIds: [] });
    const g = await http("GET", "/api/admin/settings/approval-escalation", S.admin);
    const bgRow = g.body?.branches?.find((b: any) => b.id === BG);
    same("ز٣. **يُحفظ ويُقرأ** بالفروع ومدرائها، و`since` لا يتغيّر",
      [ok.status, g.body?.waitMinutes, bgRow?.enabled, bgRow?.managerNames, g.body?.since], [200, 45, true, ["مدير بغداد", "مدير بغداد الثاني"], "2020-01-01T00:00:00Z"]);
    const sAudit = await q(`SELECT 1 FROM audit_log WHERE entity_type='system_setting' AND notes LIKE '%تحويل الاعتماد%'`);
    check(sAudit.length >= 1, "ز٤. **سطرُ تدقيقٍ لكلّ حفظ**");
    const ownerList = await http("GET", "/api/approval-escalations", S.admin);
    same("ز٥. **المالكُ يرى كلَّ ما تحوّل** ومَن قرّره", [ownerList.status, ownerList.body?.items?.length], [200, 9]);
    same("ز٦. **والمحاسبُ لا يرى القائمة**", (await http("GET", "/api/approval-escalations", S.acc)).status, 403);

    console.log("\n── ح. الاسترجاعُ بالتفويض يسأل عن تخفيض الكلفة (مراجعةُ Codex على #955) ──");
    //  مريضٌ دفع على قسم الأطراف وله جهازٌ ينتظر قرار البيع، وطلبُ استرجاعٍ «أوقف العلاج» — الافتراضُ «خفّض الكلفة» يردّه الخادم.
    const [pt2] = await q(`INSERT INTO patients (name, referral_source, age, medical_condition, branch_id, is_amputee, total_cost, patient_classification)
       VALUES ('مريض الاسترجاع المحوَّل', $1, '40', 'x', $2, true, 300000, 'new') RETURNING id`, [MARK, BG]);
    const PID2 = Number(pt2.id);
    const [pc2] = await q(`INSERT INTO patient_cases (patient_id, case_type, branch_id, cost) VALUES ($1, 'prosthetic', $2, 300000) RETURNING id`, [PID2, BG]);
    const CASE2 = Number(pc2.id);
    await q(`INSERT INTO payments (patient_id, branch_id, amount, case_id, payment_treatment_type, notes) VALUES ($1,$2,100000,$3,'أطراف',$4)`, [PID2, BG, CASE2, MARK]);
    await q(`INSERT INTO post_exam_followups (patient_id, case_id, branch_id, service_type, status) VALUES ($1,$2,$3,'prosthetic','awaiting_patient_decision')`, [PID2, CASE2, BG]);
    const [rf2] = await q(`INSERT INTO patient_refund_requests (patient_id, case_id, case_type, branch_id, amount, reason, detail, requested_by, requested_by_name)
       VALUES ($1,$2,'prosthetic',$3,40000,'stopped_treatment','أوقف العلاج',$4,'محاسب') RETURNING id`, [PID2, CASE2, BG, ACC]);
    const RF2 = Number(rf2.id);
    await age("patient_refund_requests", RF2, 50);
    await runApprovalEscalationOnce();
    same("ح١. الطلبُ تحوّل لمديرَي بغداد", (await escRow("refund", RF2))?.manager_user_ids, [MGR, MGR2]);
    const rfItem = (await http("GET", "/api/approval-escalations", S.mgr)).body?.items?.find((i: any) => i.kind === "refund" && i.requestId === RF2);
    same("ح٢. **بطاقةُ المدير تحمل قرارَ الكلفة كنافذة المسؤول** — الاقتراحُ من السبب والكلفةُ والمبلغ",
      rfItem?.refund, { amount: 40000, caseCost: 300000, caseType: "prosthetic", hospitalCustody: false, suggestReduceCost: true });
    const blind = await http("POST", `/api/patient-refunds/${RF2}/approve`, S.mgr, { note: "x" });
    same("ح٣. بلا الخيار يقع الخادمُ على الافتراض فيُردّ ٤٠٩ — لذا ترسله النافذةُ دائماً", blind.status, 409);
    const chose = await http("POST", `/api/patient-refunds/${RF2}/approve`, S.mgr, { note: "x", reduceCost: false });
    const [rf2Row] = await q(`SELECT status, reduce_cost FROM patient_refund_requests WHERE id=$1`, [RF2]);
    same("ح٤. **والمديرُ يختار «بلا تخفيض الكلفة» فيُعتمد بالتفويض**",
      [chose.status, rf2Row.status, rf2Row.reduce_cost, (await escRow("refund", RF2))?.delegated], [200, "approved", false, true]);
    const pageSrc = readFileSync("client/src/pages/ApprovalEscalations.tsx", "utf8");
    check(/body\.reduceCost\s*=\s*reduce/.test(pageSrc) && pageSrc.includes("<DecisionChoices"),
      "ح٥. **النافذةُ المحوَّلة ترسل قرارَ الكلفة وتعرض خياراتِ نافذة المسؤول نفسَها**");

    console.log("\n── ط. طلباتٌ قديمة غيرُ مؤهَّلة لا تحجب الأحدث (مراجعةُ Codex على #955) ──");
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [DQ], since: "2020-01-01T00:00:00Z" })]);
    //  ٢٠١ طلبٍ قديم في فرعٍ مطفأ — أقدمُ من الطلب المؤهَّل.
    await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount, requested_by, requested_by_name, requested_at)
             SELECT $1, 1000, $2, 'محاسب', now() - interval '3 days' FROM generate_series(1, 201)`, [DQ, ACC_DQ]);
    const [hdNew] = await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount, requested_by, requested_by_name) VALUES ($1, 5000, $2, 'محاسب') RETURNING id`, [BG, ACC]);
    await age("hospital_ratio_deliveries", Number(hdNew.id), 60);
    await runApprovalEscalationOnce();
    same("ط١. **فرعٌ مطفأ فيه ٢٠١ طلبٍ أقدم لا يحجب طلبَ بغداد الأحدث**", (await escRow("hospital", Number(hdNew.id)))?.manager_user_ids, [MGR, MGR2]);
    //  وفرعٌ مشغَّل مديرُه الوحيدُ هو الطالب: ٢٠١ طلبٍ منه لا تحجب طلبَ موظّفٍ في الفرع نفسِه.
    await q(`UPDATE system_settings SET setting_value = $1 WHERE setting_key = 'approval_escalation'`,
      [JSON.stringify({ waitMinutes: 30, disabledBranchIds: [], since: "2020-01-01T00:00:00Z" })]);
    await q(`DELETE FROM hospital_ratio_deliveries WHERE branch_id = $1`, [DQ]);
    await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount, requested_by, requested_by_name, requested_at)
             SELECT $1, 1000, $2, 'مدير ذي قار', now() - interval '3 days' FROM generate_series(1, 201)`, [DQ, MGR_DQ]);
    const [hdDq] = await q(`INSERT INTO hospital_ratio_deliveries (branch_id, amount, requested_by, requested_by_name) VALUES ($1, 7000, $2, 'محاسب') RETURNING id`, [DQ, ACC_DQ]);
    await age("hospital_ratio_deliveries", Number(hdDq.id), 60);
    await runApprovalEscalationOnce();
    same("ط٢. **طلباتُ المدير الوحيد نفسِه (٢٠١) لا تحجب طلبَ محاسب فرعه**", (await escRow("hospital", Number(hdDq.id)))?.manager_user_ids, [MGR_DQ]);
    same("ط٣. وطلباتُ المدير الوحيد تبقى للمالك",
      Number((await q(`SELECT count(*) AS n FROM approval_escalations e JOIN hospital_ratio_deliveries h ON h.id = e.request_id
                       WHERE e.kind = 'hospital' AND h.requested_by = $1`, [MGR_DQ]))[0].n), 0);
  } finally {
    await cleanup();
    httpServer.close();
  }
  console.log(failures === 0 ? "\n✅ كلُّها نجحت" : `\n❌ ${failures} فشل`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => { console.error(e); await pool.end().catch(() => {}); process.exit(1); });
