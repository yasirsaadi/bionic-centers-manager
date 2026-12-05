// **بوابةُ المريض** — قواعدُ خالصة يقرؤها الخادمُ والواجهة (قراراتُ المالك ٢٠٢٦-١٢-٠٣).
import { isSessionPay, SESSION_PAY_LABELS } from "./appointment_series";
import { normalizeSearchText } from "./patient_search";
import { toEnglishDigits } from "./digits";

export const PORTAL_PATH = "/p";
export const PORTAL_COOKIE = "bc_portal";
/** «يبقى داخلاً سنة»، ويتجدّد بفتح التطبيق (مرّةً في اليوم على الأكثر). */
export const PORTAL_DEVICE_DAYS = 365;
export const PORTAL_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
/** عشرُ محاولاتٍ خاطئة ⟵ إيقافٌ ربعَ ساعة (لكلّ رقم هاتف)، وحدٌّ أوسع لكلّ عنوان. */
export const PORTAL_MAX_FAILURES = 10;
export const PORTAL_IP_MAX_FAILURES = 50;
export const PORTAL_LOCK_MINUTES = 15;
/** نافذةُ العدّ: المحاولاتُ الخاطئة تُعدّ خلال يومٍ ما لم ينجح الدخول. */
export const PORTAL_WINDOW_HOURS = 24;

/**
 * **بياناتُ الدخول نصّاً واحداً** (طلبُ المالك ٢٠٢٦-١٢-٠٣: للكبير بالسنّ ومَن يصعب عليه الهاتف): الرابطُ ثمّ الاسمُ ثمّ الرقمُ تحته ثمّ الكود —
 * بترتيب خانات صفحة الدخول، فينسخها الاستقبالُ أو يرسلها بواتساب إلى رقمه المسجّل. والكودُ يتبدّل بعد كلّ دخول فلا يعمل بعدها.
 */
export function portalLoginDetailsText(a: { url: string; name: string; phone: string; code: string }): string {
  return [
    "تطبيق المريض — مراكز د. ياسر الساعدي",
    `الرابط: ${a.url}`,
    `الاسم: ${a.name.trim()}`,
    `رقم الهاتف: ${a.phone.trim()}`,
    `الكود: ${a.code}`,
    "افتح الرابط واكتب الاسم ثمّ رقم الهاتف ثمّ الكود كما هي هنا. الكودُ لمرّةٍ واحدة.",
  ].join("\n");
}

export const PORTAL_LOGIN_FAILED_MESSAGE = "المعلومات غير صحيحة — تأكّد من الاسم الكامل ورقم الهاتف المسجّل وكود الدخول";
export const PORTAL_LOGIN_LOCKED_MESSAGE = "تمّ إيقاف الدخول مؤقّتاً بسبب كثرة المحاولات — حاول بعد ربع ساعة";
export const PORTAL_NO_CODE_HINT = "ليس لديك كود؟ اتّصل بفرعك المعنيّ ليعطيك كود الدخول الخاصّ بك";
export const PORTAL_INVITE_TEXT = "نزّل التطبيق للمريض وأعطه الاسم ورقم الهاتف المسجّل والكود ليفعّل التطبيق ويدخل";
export const PORTAL_INVITE_HEADER = "X-Portal-Invite";
export const PORTAL_NOT_ELIGIBLE_TEXT = "يُفعَّل بعد الشراء";

/** **الاسمُ للمطابقة**: تطبيعُ البحث نفسُه (الهمزات والتاء المربوطة والياء والتشكيل) ثمّ بلا أيّ فراغ — «عبد الله» = «عبدالله». */
export function portalNameKey(name: string | null | undefined): string {
  return normalizeSearchText(name ?? "").replace(/\s+/g, "");
}

/** الكودُ بأرقامه الإنكليزية وحدها — `null` إن لم يكن خمسةَ أرقام. */
export function normalizePortalCode(code: unknown): string | null {
  const s = toEnglishDigits(String(code ?? "")).replace(/\D+/g, "");
  return /^\d{5}$/.test(s) ? s : null;
}

// ══ المواعيد ══════════════════════════════════════════════════════════════════════════════════════════
export const APPOINTMENT_KINDS = [
  "doctor_review", "cast", "fitting", "delivery", "maintenance", "training", "physio_session", "reassessment", "other",
] as const;
export type AppointmentKind = (typeof APPOINTMENT_KINDS)[number];
export const APPOINTMENT_KIND_LABELS: Record<AppointmentKind, string> = {
  doctor_review: "مراجعة الطبيب",
  cast: "أخذ القياس والقالب",
  fitting: "تجربة الطرف أو المسند",
  delivery: "تسليم الجهاز",
  maintenance: "صيانة",
  training: "تدريب على الجهاز",
  physio_session: "جلسة علاج طبيعي",
  reassessment: "إعادة تقييم",
  other: "أخرى",
};
export const isAppointmentKind = (v: unknown): v is AppointmentKind => (APPOINTMENT_KINDS as readonly unknown[]).includes(v);

export const APPOINTMENT_DEPARTMENTS = ["prosthetic", "medical_support", "physiotherapy", "general"] as const;
export type AppointmentDepartment = (typeof APPOINTMENT_DEPARTMENTS)[number];
export const APPOINTMENT_DEPARTMENT_LABELS: Record<AppointmentDepartment, string> = {
  prosthetic: "الأطراف الصناعية",
  medical_support: "المساند الطبية",
  physiotherapy: "العلاج الطبيعي",
  general: "عام",
};
export const isAppointmentDepartment = (v: unknown): v is AppointmentDepartment => (APPOINTMENT_DEPARTMENTS as readonly unknown[]).includes(v);

/** **نوعُ الموعد بقسمه** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: «المريض علاج طبيعي فلماذا يفتح له مواعيد أطراف»): لكلّ قسمٍ أنواعُه وحدها،
 *  و«عام» مراجعةُ الطبيب و«أخرى». الخادمُ يردّ غيرَها في التحديد، وفي التعديل ما لم يُغيَّر النوعُ (الموعدُ القديم يبقى كما هو). */
export const APPOINTMENT_KINDS_BY_DEPARTMENT: Record<AppointmentDepartment, readonly AppointmentKind[]> = {
  physiotherapy: ["doctor_review", "physio_session", "reassessment", "other"],
  prosthetic: ["doctor_review", "cast", "fitting", "delivery", "maintenance", "training", "other"],
  medical_support: ["doctor_review", "cast", "fitting", "delivery", "maintenance", "training", "other"],
  general: ["doctor_review", "other"],
};
export function appointmentKindsFor(department: string | null | undefined): readonly AppointmentKind[] {
  return isAppointmentDepartment(department) ? APPOINTMENT_KINDS_BY_DEPARTMENT[department] : APPOINTMENT_KINDS_BY_DEPARTMENT.general;
}
export const APPOINTMENT_KIND_NOT_FOR_DEPARTMENT = "نوع الموعد لا يخصّ هذا القسم";
export const APPOINTMENT_BRANCH_NOT_PATIENTS = "هذا الفرع ليس فرعَ المريض — الموعد في فرع قسمه";

export const APPOINTMENT_STATUSES = ["scheduled", "attended", "missed", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "محدَّد", attended: "حضر", missed: "لم يحضر", cancelled: "أُلغي",
};
export const isAppointmentStatus = (v: unknown): v is AppointmentStatus => (APPOINTMENT_STATUSES as readonly unknown[]).includes(v);

export const APPOINTMENT_KIND_NOTE_MAX = 100;
export const APPOINTMENT_PATIENT_NOTE_MAX = 300;
export const APPOINTMENT_REASON_MAX = 300;

/** عنوانُ الموعد: النوعُ، و«أخرى» بنصّها — وجلسةُ العلاج الطبيعيّ مفروزةً «مدفوعة» أو «مهداة من الدكتور ياسر» حين تُعرف (مواعيدُ البكج). */
export function appointmentKindText(kind: string, kindNote: string | null | undefined, sessionPay?: string | null): string {
  if (kind === "other") return (kindNote ?? "").trim() || APPOINTMENT_KIND_LABELS.other;
  const base = isAppointmentKind(kind) ? APPOINTMENT_KIND_LABELS[kind] : kind;
  if (kind === "physio_session" && isSessionPay(sessionPay)) return `${base} ${SESSION_PAY_LABELS[sessionPay]}`;
  return base;
}

const WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const pad2 = (n: number) => String(n).padStart(2, "0");

/** لحظةٌ ⟵ يومُ بغداد ووقتُه (+٣ ثابتة، بلا `Intl`). */
export function baghdadParts(at: Date): { ymd: string; weekday: string; dm: string; time12: string; hhmm: string } {
  const b = new Date(at.getTime() + 3 * 3600_000);
  const y = b.getUTCFullYear(), m = b.getUTCMonth() + 1, d = b.getUTCDate(), h = b.getUTCHours(), mi = b.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return {
    ymd: `${y}-${pad2(m)}-${pad2(d)}`,
    weekday: WEEKDAYS[b.getUTCDay()],
    dm: `${pad2(d)}/${pad2(m)}`,
    time12: `${h12}:${pad2(mi)} ${h < 12 ? "ص" : "م"}`,
    hhmm: `${pad2(h)}:${pad2(mi)}`,
  };
}

/** «YYYY-MM-DD» و«HH:MM» بتوقيت بغداد ⟵ لحظة — أو `null`. */
export function baghdadMoment(ymd: unknown, hhmm: unknown): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toEnglishDigits(String(ymd ?? "")).trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(toEnglishDigits(String(hhmm ?? "")).trim());
  if (!d || !t) return null;
  const [y, m, da, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  if (m < 1 || m > 12 || da < 1 || da > 31 || h > 23 || mi > 59) return null;
  const at = new Date(Date.UTC(y, m - 1, da, h - 3, mi));
  //  يومٌ لا وجودَ له (٣١ شباط) يُردّ.
  if (baghdadParts(at).ymd !== `${d[1]}-${d[2]}-${d[3]}`) return null;
  return at;
}

export const firstName = (name: string | null | undefined): string => String(name ?? "").trim().split(/\s+/)[0] ?? "";

/** «فرع كربلاء» — والمركزُ باسمه. */
export function branchPhrase(branchName: string | null | undefined): string {
  const n = String(branchName ?? "").trim();
  if (!n) return "";
  return /^(فرع|مركز)\s/.test(n) ? n : `فرع ${n}`;
}

export type AppointmentNoticeKind = "created" | "rescheduled" | "cancelled" | "day_before" | "same_day" | "reminder";

/**
 * **نصُّ الإشعار يذكر القسم** (البند ٨): «تمّ تحديد موعد {النوع} لـ{الاسم الأوّل} يوم {اليوم} {dd/mm} الساعة {h:mm ص/م} في {الفرع} — قسم {القسم}».
 * والقسمُ «عام» لا يُقال.
 */
export function appointmentNoticeText(kind: AppointmentNoticeKind, a: {
  patientName: string; kind: string; kindNote?: string | null; scheduledAt: Date; branchName: string | null; department: string; sessionPay?: string | null;
  /** «reminder» (تذكيرٌ قبل الموعد بيومين فأكثر — §4.iu): كم يوماً بقي. */
  daysLeft?: number;
}): string {
  const p = baghdadParts(a.scheduledAt);
  const what = `موعد ${appointmentKindText(a.kind, a.kindNote, a.sessionPay)}`;
  const who = `لـ${firstName(a.patientName)}`;
  const when = `يوم ${p.weekday} ${p.dm} الساعة ${p.time12}`;
  const where = a.branchName ? ` في ${branchPhrase(a.branchName)}` : "";
  const dept = isAppointmentDepartment(a.department) && a.department !== "general" ? ` — قسم ${APPOINTMENT_DEPARTMENT_LABELS[a.department]}` : "";
  const tail = `${where}${dept}`;
  switch (kind) {
    case "created": return `تمّ تحديد ${what} ${who} ${when}${tail}`;
    case "rescheduled": return `تمّ تغيير ${what} ${who} إلى ${when}${tail}`;
    case "cancelled": return `تمّ إلغاء ${what} ${who} ${when}${tail}`;
    case "day_before": return `تذكير: غداً ${what} ${who} ${when}${tail}`;
    case "same_day": return `تذكير: اليوم ${what} ${who} الساعة ${p.time12}${tail}`;
    case "reminder": {
      const n = Math.max(2, Math.round(a.daysLeft ?? 2));
      const left = n === 2 ? "بعد يومين" : n <= 10 ? `بعد ${n} أيام` : `بعد ${n} يوماً`;
      return `تذكير: ${left} ${what} ${who} ${when}${tail}`;
    }
  }
}
