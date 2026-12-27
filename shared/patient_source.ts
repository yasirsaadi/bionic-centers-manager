// مصدرُ المريض للإحصاء (§4.kj التكملة): من «الجهة المحوِّل منها» في استمارة التسجيل (`patients.referral_source`)، و«من شخص آخر» معه كيف عرف ذلك الشخص.
// **الأطبّاءُ فئةٌ واحدة** كما طلب سليم، وتحتها تفصيلُهم؛ وما عداهم كما كُتب. ومَن لا مصدرَ له «غير محدد» — فيجمع المصدرُ المجموعَ دائماً.
import { REFERRAL_OTHER_PERSON } from "./intake_sheet";

export const SOURCE_UNKNOWN = "غير محدد";
export const SOURCE_DOCTORS = "الأطباء";
const DOCTORS: readonly string[] = ["طبيبنا", "طبيب خارجي", "أطباء مستشفى العين", "دكتور بيرم"];

export interface PatientSource { source: string; detail: string | null }
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

export function patientSourceOf(referralSource: unknown, referralSubSource?: unknown): PatientSource {
  const s = clean(referralSource), sub = clean(referralSubSource);
  if (!s) return { source: SOURCE_UNKNOWN, detail: null };
  if (DOCTORS.includes(s)) return { source: SOURCE_DOCTORS, detail: s };
  if (s === REFERRAL_OTHER_PERSON) return { source: s, detail: sub || null };
  return { source: s, detail: null };
}
export const sourceText = (p: PatientSource) => (p.detail ? (p.source === SOURCE_DOCTORS ? p.detail : `${p.source} (${p.detail})`) : p.source);

/** الأكثرُ أوّلاً، و«غير محدد» آخراً دائماً. */
const inOrder = <T extends { source: string; total: number }>(list: T[]): T[] =>
  list.sort((a, b) => Number(a.source === SOURCE_UNKNOWN) - Number(b.source === SOURCE_UNKNOWN) || b.total - a.total || a.source.localeCompare(b.source, "ar"));

/** {المصدر: العدد} — لأيّ مجموعةٍ من المرضى. */
export function countBySource(list: readonly PatientSource[]): { source: string; total: number }[] {
  const m = new Map<string, number>();
  for (const p of list) m.set(p.source, (m.get(p.source) ?? 0) + 1);
  return inOrder(Array.from(m, ([source, total]) => ({ source, total })));
}

export interface SourceCounts {
  source: string;
  total: number;
  started: number;
  /** دفعوا لأكثر من الحدّ المختار من جلسات العلاج الطبيعي — `null` بلا «عرض المدفوعات». */
  paidMore: number | null;
  /** «طبيبنا 12 · طبيب خارجي 5» — فارغٌ حين لا تفصيل. */
  details: { source: string; total: number }[];
}
export function sourceBreakdown(rows: readonly (PatientSource & { started: boolean; paidSessions: number | null })[], paidOver: number): SourceCounts[] {
  const m = new Map<string, (typeof rows)[number][]>();
  for (const r of rows) { const of = m.get(r.source); if (of) of.push(r); else m.set(r.source, [r]); }
  return inOrder(Array.from(m, ([source, of]) => ({
    source, total: of.length, started: of.filter((r) => r.started).length,
    paidMore: of.some((r) => r.paidSessions === null) ? null : of.filter((r) => r.paidSessions! > paidOver).length,
    details: of.some((r) => r.detail) ? countBySource(of.map((r) => ({ source: r.detail ?? SOURCE_UNKNOWN, detail: null }))) : [],
  })));
}
export const sourceDetailsText = (s: Pick<SourceCounts, "details">) => s.details.map((d) => `${d.source} ${d.total}`).join(" · ");
