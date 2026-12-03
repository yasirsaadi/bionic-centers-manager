// **زينةُ المواسم** (طلبُ المالك ٢٠٢٦-١٢-٠٣ — §4.il): قبّعةُ «بابا نويل» فوق شعار بايونك، وثلجٌ خفيف في صفحتَي الدخول —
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

/** قبّعةُ «بابا نويل» — رسمٌ مستقلّ بلا صورةٍ خارجية. */
export function SantaHat({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 100" className={className} aria-hidden="true" focusable="false">
      <path d="M14 78 C 30 40, 60 10, 96 18 C 104 20, 110 30, 108 44 C 100 40, 92 42, 88 50 L 84 78 Z" fill="#d62828" />
      <path d="M40 46 C 55 30, 74 22, 92 24" stroke="#ef5350" strokeWidth="5" fill="none" strokeLinecap="round" opacity=".55" />
      <circle cx="106" cy="50" r="11" fill="#ffffff" stroke="#e5e7eb" strokeWidth="1.5" />
      <rect x="6" y="72" width="88" height="20" rx="10" fill="#ffffff" stroke="#e5e7eb" strokeWidth="1.5" />
    </svg>
  );
}

/** موضعُ القبّعة على رأس الشخص في الشعار (`logo.png` — الرأسُ نحو ٤٧٪ أفقياً و٢٢٪ عمودياً)، بنسبةٍ إلى الصورة نفسِها فتصحّ في كلّ حجم. */
export const SEASONAL_HAT_ON_LOGO = "w-[40%] -top-[3%] left-[27%] -rotate-[14deg]";
/** الشعارُ بزينة الموسم: القبّعةُ فوقه مائلةً على زاويته — والشعارُ نفسُه كما هو. */
export function SeasonalLogo({ children, hatClassName = SEASONAL_HAT_ON_LOGO }: { children: ReactNode; hatClassName?: string }) {
  const theme = useSeasonalTheme();
  return (
    <span className="relative inline-block shrink-0" data-testid={theme ? "seasonal-logo" : undefined}>
      {children}
      {theme === "christmas" && (
        <span className={`pointer-events-none absolute drop-shadow-sm ${hatClassName}`} data-testid="seasonal-hat">
          <SantaHat className="w-full h-auto" />
        </span>
      )}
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
