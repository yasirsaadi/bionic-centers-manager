//  ══ أداةُ «جلسات مرضى العلاج الطبيعي» (§4.kh) ══ الأرقامُ من `physioAttendance` كما في الشاشة، ومعها بطاقةٌ تُفتح منها النتيجةُ
//  كاملةً مفروزةً وتُحفظ وتُطبع. **النموذجُ لا يرى البطاقة** — الخادمُ يبنيها، فلا رابطَ يُخترع.
import { storage } from "../../storage";
import { attendanceScope, physioAttendance } from "../../reports/physio_attendance";
import {
  ATTENDANCE_PATH, ATTENDANCE_PRINT_PATH, ATTENDANCE_STATUS_LABELS, ATTENDANCE_TITLE, attendanceSearch, matchBranchesByName, parseAttendanceQuery,
  patientsPhrase, retentionAt, type AiReportCard, type AttendanceReport,
} from "@shared/physio_attendance";
import type { AiAccessContext } from "../access";

export const ATTENDANCE_TOOL_ROWS = 25;
const RETENTION_ROWS = 30;

export function attendanceCard(r: AttendanceReport): AiReportCard {
  const search = attendanceSearch(r.query);
  return {
    title: ATTENDANCE_TITLE,
    subtitle: r.title,
    lines: [
      { label: "المرضى", value: String(r.counts.total) },
      { label: "مستمرّون", value: String(r.counts.continuing) },
      { label: "منقطعون", value: String(r.counts.stopped) },
      { label: "أنهوا العلاج", value: String(r.counts.finished) },
    ],
    path: `${ATTENDANCE_PATH}${search}`,
    printPath: `${ATTENDANCE_PRINT_PATH}${search}`,
  };
}

type Out = { ok: boolean; data: Record<string, unknown>; report?: AiReportCard };
const fail = (error: string): Out => ({ ok: false, data: { error } });

export async function physioAttendanceTool(access: AiAccessContext, input: any): Promise<Out> {
  const scope = attendanceScope(access);
  if (!scope.ok) return fail(scope.message);
  const q = parseAttendanceQuery({
    from: input?.from, to: input?.to, basis: input?.basis, status: input?.status, inactiveDays: input?.inactiveDays,
    minSessions: input?.minSessions, maxSessions: input?.maxSessions, sort: input?.sort, dir: input?.dir,
  });
  if ("error" in q) return fail(q.error);
  const askedAfter = input?.afterSessions ?? null;
  if (askedAfter !== null && (!Number.isInteger(askedAfter) || askedAfter < 1)) return fail("afterSessions عددٌ صحيح من 1 فأكثر.");

  const name = typeof input?.branchName === "string" ? input.branchName.trim() : "";
  const allBranches = await storage.getBranches();
  if (scope.branchId !== null) {
    //  غيرُ المسؤول فرعُه وحده: فرعٌ آخر يُردّ صراحةً ولا يُجاب عنه بأرقام فرعه.
    if (name && !matchBranchesByName(allBranches, name).some((b) => b.id === scope.branchId)) return fail("هذا الفرع خارج نطاقك — التقرير لفرعك وحده.");
    q.branchIds = [scope.branchId];
  } else if (name && !/^(كل|جميع)/.test(name)) {
    const hit = matchBranchesByName(allBranches, name);
    if (hit.length === 0) return fail(`لا يوجد فرعٌ بالاسم «${name}». الفروع: ${allBranches.map((b) => b.name).join("، ")}.`);
    q.branchIds = hit.map((b) => b.id).sort((a, b) => a - b);
  }

  const r = await physioAttendance(q);
  const after: number | null = askedAfter ?? (q.basis === "start" ? q.maxSessions : null);
  return {
    ok: true,
    report: attendanceCard(r),
    data: {
      asOf: r.asOf, title: r.title, definition: r.rule,
      counts: r.counts, countsText: patientsPhrase(r.counts.total),
      allPatientsOfPeriodBeforeSessionFilter: r.cohort,
      //  «كم انقطعوا بعد كذا جلسة وكم أكملوا بعدها» — صفُّ العدد المسؤول عنه بعينه، ولو كان خارجَ القائمة المقصوصة.
      ...(after !== null ? { afterSessions: retentionAt(r.retention, after) } : {}),
      sessionsTakenSum: r.sessionsSum,
      stoppedWhoAttendedAllPurchased: r.stoppedCompletedPurchased,
      stoppedWithUnusedPurchasedSessions: r.stoppedWithRemaining,
      byBranch: r.byBranch.map(({ branchId: _id, ...b }) => b),
      bySessionCount: r.retention.slice(0, RETENTION_ROWS),
      bySessionCountTruncated: r.retention.length > RETENTION_ROWS,
      patients: r.rows.slice(0, ATTENDANCE_TOOL_ROWS).map((x) => ({
        name: x.name, code: x.patientCode, branch: x.branchName, started: x.firstDay, sessions: x.sessions, lastSession: x.lastDay,
        status: ATTENDANCE_STATUS_LABELS[x.status],
      })),
      patientsShown: Math.min(r.rows.length, ATTENDANCE_TOOL_ROWS), patientsTotal: r.rows.length,
      fullTable: "تظهر للمستخدم تحت جوابك بطاقةٌ فيها زرّا «عرض الجدول كاملاً» و«طباعة / حفظ PDF» بكلّ المرضى.",
    },
  };
}
