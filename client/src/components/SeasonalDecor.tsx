// **زينةُ المواسم** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il): ندفُ ثلجٍ وغصنُ «هولي» حول شعار بايونك (لا عليه)، وثلجٌ خفيف في صفحتَي الدخول —
// للموظّفين وفي دخول المريض وصفحته. الموسمُ ومفتاحُ المسؤول من الخادم (`GET /api/portal/seasonal` بلا جلسة). زينةٌ لا تستقبل لمسة،
// والثلجُ يختفي لمن طلب «تقليل الحركة»، ولا شيءَ يُرسم خارج الموسم.
import { useEffect, useState, type ReactNode } from "react";
import type { SeasonalTheme } from "@shared/seasonal_decor";

//  طلبٌ واحد للصفحة كلِّها — صفحةُ المريض بلا مزوّد بيانات (`QueryClientProvider`)، فالذاكرةُ هنا لا في react-query.
let cached: Promise<SeasonalTheme | null> | null = null;
let known: SeasonalTheme | null | undefined;
function loadSeasonal(): Promise<SeasonalTheme | null> {
  if (!cached) {
    cached = fetch("/api/portal/seasonal", { credentials: "include", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { theme: null }))
      .then((j: { theme?: SeasonalTheme | null }) => (known = j?.theme ?? null))
      .catch(() => (known = null));
  }
  return cached;
}
export function useSeasonalTheme(): SeasonalTheme | null {
  const [theme, setTheme] = useState<SeasonalTheme | null>(known ?? null);
  useEffect(() => {
    let alive = true;
    void loadSeasonal().then((t) => { if (alive) setTheme(t); });
    return () => { alive = false; };
  }, []);
  return theme;
}

/** ندفةُ ثلج — خطوطٌ رفيعة بلونٍ سماويّ، رسمٌ مستقلّ بلا صورةٍ خارجية. */
export function Snowflake({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false" fill="none" stroke="#38bdf8" strokeWidth="1.8" strokeLinecap="round">
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" />
      <path d="M12 5l-2-2M12 5l2-2M12 19l-2 2M12 19l2 2" />
    </svg>
  );
}
/** غصنُ «الهولي»: ورقتان وثلاثُ حبّاتٍ حمراء. */
export function HollySprig({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 48" className={className} aria-hidden="true" focusable="false">
      <path d="M30 30 C18 30 10 22 4 26 C8 20 6 14 10 10 C14 16 22 12 26 18 C24 22 28 26 30 30Z" fill="#15803d" />
      <path d="M34 30 C46 30 54 22 60 26 C56 20 58 14 54 10 C50 16 42 12 38 18 C40 22 36 26 34 30Z" fill="#16a34a" />
      <circle cx="27" cy="33" r="5" fill="#dc2626" /><circle cx="37" cy="33" r="5" fill="#b91c1c" /><circle cx="32" cy="26" r="5" fill="#ef4444" />
      <circle cx="30.5" cy="31.5" r="1.4" fill="#fff" opacity=".7" />
    </svg>
  );
}

//  مواضعُ الندف حول الشعار الكبير — في الهوامش البيضاء للصورة لا على الشخص ولا على الكلمة (`logo.png` — الرسمُ بين ٢٠٪ و٨٠٪).
const AROUND = [
  { left: "4%", top: "8%", width: "13%" }, { left: "82%", top: "6%", width: "11%" }, { left: "90%", top: "42%", width: "8%" },
  { left: "0%", top: "44%", width: "8%" }, { left: "8%", top: "88%", width: "7%" },
];
/**
 * زينةُ الشعار — **فوقه لا عليه** (قرارُ المالك ٢٠٢٦-١٢-٠٣: القبّعةُ «تغطّي الشكل ولا تبدو احترافية»):
 * الكبيرُ (صفحاتُ الدخول) ندفٌ في هوامشه البيضاء وغصنُ هولي في زاويته السفلى، والصغيرُ (القائمةُ ورأسُ صفحة المريض) شارةُ ندفةٍ على زاويته العليا.
 */
export function SeasonalOrnaments({ size }: { size: "large" | "small" }) {
  if (size === "small") {
    return (
      <span className="pointer-events-none absolute -top-[22%] -end-[22%] w-[48%] rounded-full bg-white shadow-sm p-[4%]" data-testid="seasonal-ornament" aria-hidden="true">
        <Snowflake className="w-full h-auto block" />
      </span>
    );
  }
  return (
    <span className="pointer-events-none absolute inset-0" data-testid="seasonal-ornament" aria-hidden="true">
      {AROUND.map((p, i) => <span key={i} className="absolute" style={p}><Snowflake className="w-full h-auto block" /></span>)}
      <span className="absolute w-[30%] right-[-4%] bottom-[2%] drop-shadow-sm"><HollySprig className="w-full h-auto block" /></span>
    </span>
  );
}

/** الشعارُ بزينة الموسم — الشعارُ نفسُه كما هو، والزينةُ حوله. */
export function SeasonalLogo({ children, size = "small" }: { children: ReactNode; size?: "large" | "small" }) {
  const theme = useSeasonalTheme();
  return (
    <span className="relative inline-block shrink-0" data-testid={theme ? "seasonal-logo" : undefined}>
      {children}
      {theme === "christmas" && <SeasonalOrnaments size={size} />}
    </span>
  );
}

const FLAKES = Array.from({ length: 28 }, (_, i) => ({
  left: (i * 37) % 100, size: 4 + ((i * 7) % 6), delay: -((i * 13) % 20), duration: 10 + ((i * 11) % 9), drift: ((i % 5) - 2) * 12,
}));
/** ثلجٌ خفيف خلف صفحة الدخول — لا يستقبل لمسة، ويختفي مع «تقليل الحركة». */
export function SeasonalSnow() {
  const theme = useSeasonalTheme();
  if (theme !== "christmas") return null;
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden z-0 motion-reduce:hidden" aria-hidden="true" data-testid="seasonal-snow">
      <style>{`@keyframes bc-snow { from { transform: translate3d(0,-10vh,0); } to { transform: translate3d(var(--bc-drift),110vh,0); } }`}</style>
      {FLAKES.map((f, i) => (
        <span key={i} className="absolute top-0 rounded-full bg-white/90 shadow-[0_0_4px_rgba(148,163,184,.8)]"
          style={{ left: `${f.left}%`, width: f.size, height: f.size, animation: `bc-snow ${f.duration}s linear ${f.delay}s infinite`, ["--bc-drift" as any]: `${f.drift}px` }} />
      ))}
    </div>
  );
}
