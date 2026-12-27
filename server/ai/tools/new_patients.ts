//  ══ أداةُ «المرضى الجدد بشروط» (§4.ki) ══ «كم مريض جديد؟ — كم واحد منهم دفع لأكثر من 3 جلسات؟ دفع أكثر من 100 ألف؟ قُدّم له أكثر من 3
//  زيارات؟» (سؤالُ سليم ٢٠٢٦-١٢-٢٧). المجموعةُ بتعريف `operational_summary.newPatients` بحرفه فلا يختلف مجموعُها عن الجواب السابق.
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { storage } from "../../storage";
import { matchBranchesByName, type AiReportCard } from "@shared/physio_attendance";
import { NEW_PATIENTS_PATH, NEW_PATIENTS_PRINT_PATH, NEW_PATIENTS_RULE, NEW_PATIENTS_TITLE, PAID_OVER_DEFAULT, newPatientsSearch, type NewPatientsReport } from "@shared/new_patients";
import { newPatientsReport } from "../../reports/new_patients";
import { physioSessionsOf } from "../../reports/paid_sessions";
import { countBySource, patientSourceOf, sourceText } from "@shared/patient_source";
import type { AiAccessContext } from "../access";
import { attendanceOnlySql, baghdadRangeBounds, branchScopeSql, resolveDateRange } from "./reports";

export const NEW_PATIENTS_ROWS = 25;
/** ثلاثُ سنوات — العدُّ على فهرس التسجيل. */ const MAX_DAYS = 1100;
const DEPARTMENTS = { physiotherapy: "علاج طبيعي", prosthetic: "أطراف صناعية", medical_support: "مساند طبية" } as const;
type Department = keyof typeof DEPARTMENTS;

export const NEW_PATIENTS_DEFINITIONS = {
  newPatient: "مريضٌ سُجّل ملفّه في الفترة بفرع التسجيل، وليس في المحذوفات.",
  paidSessions: "جلساتُ علاجٍ طبيعي غطّاها ما دفعه فعلاً حتى الآن — بلا المهداة ولا المُرجَعة، ومَن سُجّلت له 10 ودفع ثمن 2 يُحسب 2.",
  paidAmount: "صافي ما دفعه في كلّ الأقسام منذ تسجيله حتى الآن بالدينار، بعد طرح المسترجع.",
  source: "«الجهة المحوِّل منها» المكتوبة في استمارة تسجيل المريض؛ «الأطباء» = طبيبنا وطبيب خارجي وأطباء مستشفى العين ودكتور بيرم، ومَن لا جهةَ له «غير محدد».",
  visits: "حضورُه المسجَّل في كلّ الأقسام منذ تسجيله حتى الآن — كلُّ زيارةٍ أو جلسةٍ مسجَّلة واحدة، بلا صفوف الشراء والإدارة ولا المحذوف.",
} as const;

/** بطاقةُ الجدول كاملاً تحت الجواب (§4.kj) — بفترة السؤال وفرعه وقسمه. لا تُرسَل إلى النموذج. */
export function newPatientsCard(r: NewPatientsReport): AiReportCard {
  const search = newPatientsSearch(r.query), s = r.counts.byShift;
  return {
    title: NEW_PATIENTS_TITLE, subtitle: r.title,
    lines: [
      { label: "المرضى الجدد", value: String(r.counts.total) }, { label: "باشروا", value: String(r.counts.started) },
      { label: "باشروا صباحاً", value: `${s.morning.started}/${s.morning.total}` }, { label: "باشروا مساءً", value: `${s.evening.started}/${s.evening.total}` },
    ],
    path: `${NEW_PATIENTS_PATH}${search}`, printPath: `${NEW_PATIENTS_PRINT_PATH}${search}`,
  };
}

type Out = { ok: boolean; data: Record<string, unknown>; report?: AiReportCard };
const fail = (error: string): Out => ({ ok: false, data: { error } });
const rows = async (q: any): Promise<any[]> => ((await db.execute(q)) as any).rows ?? [];

export async function newPatientsTool(access: AiAccessContext, input: any): Promise<Out> {
  if (!(access.isAdmin || access.permissions?.canViewReports === true)) return fail("ليس لديك صلاحية عرض التقارير");
  const range = resolveDateRange({ startDate: input?.from, endDate: input?.to }, MAX_DAYS);
  if (!range.ok) return fail(range.error);

  const limits: Record<"sessions" | "amount" | "visits", number | null> = { sessions: null, amount: null, visits: null };
  for (const [k, field] of [["sessions", "paidSessionsMoreThan"], ["amount", "paidAmountMoreThan"], ["visits", "visitsMoreThan"]] as const) {
    const v = input?.[field] ?? null;
    if (v !== null && !(Number.isInteger(v) && v >= 0)) return fail(`${field} عددٌ صحيح من 0 فأكثر.`);
    limits[k] = v;
  }
  const department = (input?.department ?? null) as Department | null;
  if (department !== null && !(Object.keys(DEPARTMENTS) as string[]).includes(department)) return fail("القسم: physiotherapy أو prosthetic أو medical_support.");

  //  الفرعُ بالاسم داخل نطاق السائل وحده — وفرعٌ خارجه يُردّ صراحةً لا بأرقام فرعه.
  let scope = access.operationalBranches;
  const name = typeof input?.branchName === "string" ? input.branchName.trim() : "";
  const all = await storage.getBranches();
  if (name && !/^(كل|جميع)/.test(name)) {
    const hit = matchBranchesByName(all, name).map((b) => b.id);
    if (!hit.length) return fail(`لا يوجد فرعٌ بالاسم «${name}».`);
    scope = scope === null ? hit : hit.filter((id) => scope!.includes(id));
    if (!scope.length) return fail("هذا الفرع خارج نطاقك.");
  }

  //  **المالُ لمن يراه في التطبيق**: ما دفعه وكم جلسةً غطّى بيانٌ ماليّ (قاعدةُ `patient_lookup`) — وعددُ الزيارات ليس منه.
  const seesMoney = access.isAdmin || access.permissions?.canViewPayments === true;
  const asksMoney = limits.sessions !== null || limits.amount !== null;
  const { startTs, endExclusiveTs } = baghdadRangeBounds(range.start, range.end);
  const people = await rows(sql`
    SELECT p.id, p.name, p.patient_code, p.branch_id,
           ((p.created_at + interval '3 hours')::date)::text AS registered,
           p.referral_source, p.referral_sub_source,
           ARRAY(SELECT c.case_type FROM patient_cases c WHERE c.patient_id = p.id) AS departments,
           (SELECT COUNT(*)::int FROM visits v WHERE v.patient_id = p.id AND v.deleted_at IS NULL AND ${attendanceOnlySql("v.details")}) AS visits,
           (SELECT COALESCE(SUM(y.amount), 0)::bigint FROM payments y WHERE y.patient_id = p.id) AS paid
      FROM patients p
     WHERE p.deleted_at IS NULL AND ${branchScopeSql("p.branch_id", scope)}
       AND p.created_at >= ${startTs} AND p.created_at < ${endExclusiveTs}
       ${department ? sql`AND EXISTS (SELECT 1 FROM patient_cases c WHERE c.patient_id = p.id AND c.case_type = ${department})` : sql``}
     ORDER BY p.created_at DESC, p.id DESC`);
  const sessions = seesMoney && limits.sessions !== null && people.length ? await physioSessionsOf(people.map((p) => Number(p.id))) : new Map();
  const branchName = new Map(all.map((b) => [b.id, b.name]));
  const list = people.map((p) => ({ ...p, visits: Number(p.visits), paid: Number(p.paid), src: patientSourceOf(p.referral_source, p.referral_sub_source),
    covered: sessions.get(Number(p.id))?.covered ?? 0, recorded: sessions.get(Number(p.id))?.recorded ?? 0 }));

  const bySource = (test: (p: (typeof list)[number]) => boolean) => countBySource(list.filter(test).map((p) => p.src));
  const tests: Record<string, (p: (typeof list)[number]) => boolean> = {};
  const conditions: Record<string, unknown> = {};
  if (limits.visits !== null) {
    tests.visits = (p) => p.visits > limits.visits!;
    conditions.visits = { moreThan: limits.visits, patients: list.filter(tests.visits).length, bySource: bySource(tests.visits) };
  }
  if (seesMoney && limits.sessions !== null) {
    tests.sessions = (p) => p.covered > limits.sessions!;
    conditions.paidSessions = {
      moreThan: limits.sessions, patients: list.filter(tests.sessions).length, bySource: bySource(tests.sessions),
      recordedMoreButPaidLess: list.filter((p) => p.recorded > limits.sessions! && !tests.sessions(p)).length,
    };
  }
  if (seesMoney && limits.amount !== null) {
    tests.amount = (p) => p.paid > limits.amount!;
    conditions.paidAmount = { moreThan: limits.amount, patients: list.filter(tests.amount).length, bySource: bySource(tests.amount) };
  }
  const checks = Object.values(tests);
  const refusedMoney = asksMoney && !seesMoney
    ? "ما دفعه المرضى وعددُ الجلسات المدفوعة يحتاجان صلاحية «عرض المدفوعات» — لم يُحسبا." : null;
  if (refusedMoney && !checks.length) return { ok: false, data: { error: refusedMoney, newPatients: list.length, from: range.start, to: range.end } };

  const matched = list.filter((p) => checks.every((t) => t(p)));
  //  نطاقٌ فارغ (حسابٌ بلا فرع) لا جدولَ له — والفراغُ في استعلام الجدول معناه «كلُّ الفروع».
  const table = scope?.length === 0 ? null : await newPatientsReport({
    branchIds: [...(scope ?? [])].sort((a, b) => a - b), from: range.start, to: range.end, department: department ?? "all", started: "all", shift: "all", sort: "registered", dir: "asc",
    //  عددُ السؤال نفسُه بلا سقف — فلا يخالف الجدولُ الجواب.
    paidOver: limits.sessions ?? PAID_OVER_DEFAULT,
  }, seesMoney);
  return {
    ok: true,
    ...(table ? { report: newPatientsCard(table) } : {}),
    data: {
      from: range.start, to: range.end,
      branches: scope === null ? "كل الفروع" : scope.map((id) => branchName.get(id) ?? String(id)).join("، "),
      department: department ? DEPARTMENTS[department] : "كل الأقسام",
      newPatients: list.length,
      newPatientsByDepartment: Object.fromEntries((Object.keys(DEPARTMENTS) as Department[]).map((d) =>
        [DEPARTMENTS[d], list.filter((p) => (p.departments as string[]).includes(d)).length])),
      //  «100 مريض: 50 من فيسبوك و50 من الأطباء» — والمصادرُ تجمع المجموعَ دائماً.
      newPatientsBySource: bySource(() => true),
      conditions,
      ...(checks.length > 1 ? { patientsMeetingAllConditions: matched.length } : {}),
      ...(refusedMoney ? { notCalculated: refusedMoney } : {}),
      //  «كم واحد منهم باشر؟» — من الجدول نفسِه، ولا يعتمد على الدفع (§4.kj).
      ...(table ? { started: { patients: table.counts.started, notStarted: table.counts.notStarted, byRegistrationTime: table.counts.byShift,
        byDepartment: table.counts.byDepartment.map((d) => ({ department: DEPARTMENTS[d.department], total: d.total, started: d.started })), bySource: table.bySource.filter((s) => s.started > 0).map((s) => ({ source: s.source, total: s.started })), definition: NEW_PATIENTS_RULE } } : {}),
      ...(table && seesMoney && limits.sessions === null ? { paidForMoreThan3Sessions: { patients: table.counts.paidMore, bySource: table.bySource.filter((s) => s.paidMore).map((s) => ({ source: s.source, total: s.paidMore })) } } : {}),
      fullTable: "تظهر للمستخدم تحت جوابك بطاقةٌ فيها زرّا «عرض الجدول كاملاً» و«طباعة / حفظ PDF»: كلُّ مرضى الفترة بأسمائهم، هل باشر كلٌّ منهم وساعةُ تسجيله (وما دفعه لمن يرى المدفوعات).",
      definitions: NEW_PATIENTS_DEFINITIONS,
      patients: matched.slice(0, NEW_PATIENTS_ROWS).map((p) => ({
        name: p.name, code: p.patient_code, branch: branchName.get(Number(p.branch_id)) ?? null, registered: p.registered, source: sourceText(p.src), visits: p.visits,
        ...(tests.sessions ? { paidSessions: p.covered, recordedSessions: p.recorded } : {}),
        ...(tests.amount ? { paidAmount: p.paid } : {}),
      })),
      patientsShown: Math.min(matched.length, NEW_PATIENTS_ROWS), patientsTotal: matched.length,
    },
  };
}
