// **زينةُ المواسم** (طلبُ المالك ٢٠٢٦-١٢-٠٣: «مثل الذي تفعله Google — قبّعةُ كريسمس على كلمة بايونك»): زينةٌ تُرسم فوق الشعار للموظّفين
// وفي صفحتَي دخول المريض وصفحته. **قاعدةٌ واحدة** للخادم والواجهة: الموسمُ بيوم بغداد، ومفتاحُ المسؤول ثلاثُ قيم.
export const SEASONAL_SETTING_KEY = "seasonal_decor";
export const SEASONAL_MODES = ["auto", "on", "off"] as const;
export type SeasonalMode = (typeof SEASONAL_MODES)[number];
export const SEASONAL_MODE_LABELS: Record<SeasonalMode, string> = {
  auto: "تلقائياً في موسمها", on: "ظاهرةٌ دائماً", off: "مطفأة",
};
export type SeasonalTheme = "christmas";

/** المخزَّنُ ⟵ القيمة، وما سواه «تلقائياً». */
export const seasonalModeOf = (raw: unknown): SeasonalMode =>
  (SEASONAL_MODES as readonly unknown[]).includes(raw) ? (raw as SeasonalMode) : "auto";

/** موسمُ الكريسمس ورأسِ السنة: من ١ كانون الأول إلى ٧ كانون الثاني (قرارُ المالك ٢٠٢٦-١٢-٠٣ «من الآن لحين ٧ كانون الثاني»؛ يومُ بغداد `YYYY-MM-DD`، والطرفان شاملان). */
export function christmasSeason(ymd: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return false;
  const mo = Number(m[2]), d = Number(m[3]);
  return (mo === 12 && d >= 1) || (mo === 1 && d <= 7);
}

/** زينةُ اليوم: المطفأةُ لا شيء، والدائمةُ الكريسمس، والتلقائيةُ في موسمها وحده. */
export function seasonalThemeFor(mode: SeasonalMode, ymd: string): SeasonalTheme | null {
  if (mode === "off") return null;
  if (mode === "on") return "christmas";
  return christmasSeason(ymd) ? "christmas" : null;
}
