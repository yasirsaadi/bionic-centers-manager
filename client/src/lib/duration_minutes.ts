/**
 * زمنُ وظائف Bionic AI بالدقائق — طلبُ المالك ٢٠٢٦-١٢-٠٣ («اريد الوقت بالدقائق بدل الثواني»).
 * ما دون الدقيقة بخانتين (٤٥ ثانية ⟵ 0.75)، وما فوقها بخانةٍ واحدة (١٢١٦ ثانية ⟵ 20.3).
 */
export const MINUTES_UNIT = "دقيقة";
export function minutesText(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const m = ms / 60_000;
  return m.toFixed(ms < 60_000 ? 2 : 1);
}
