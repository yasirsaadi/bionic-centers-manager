// **دخولُ المريض** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البندان ٣ و٥): الاسمُ الكامل ورقمُ الهاتف المسجّل والكودُ ذو الأرقام الخمسة — بلا اختيار فرع.
// والخطأُ رسالةٌ واحدة لا تقول أيَّ خانةٍ أخطأت، ومعها عددُ المحاولات الباقية؛ والإيقافُ بعد عشر محاولاتٍ ربعَ ساعة.
// وتحت الكود: «ليس لديك كود؟ اتّصل بفرعك المعنيّ…» وأرقامُ الفروع كما في بطاقة المريض (`CENTER_CONTACTS` — بلا كركوك).
import { SeasonalLogo, SeasonalSnow } from "@/components/SeasonalDecor";
import { useRef, useState } from "react";
import { Loader2, Phone, ChevronDown, ChevronUp, LockKeyhole } from "lucide-react";
import logoImage from "@/assets/logo.png";
import { CENTER_CONTACTS } from "@shared/patient_card";
import { PORTAL_NO_CODE_HINT } from "@shared/patient_portal";
import { toEnglishDigits } from "@shared/digits";
import { portalApi, PortalHttpError } from "./portal_api";
import { pushSupport } from "@/lib/web_push";
import { IosSteps } from "./PortalNotifications";

const CODE_LEN = 5;

export function BranchPhones({ compact = false }: { compact?: boolean }) {
  return (
    <ul className={`grid gap-2 ${compact ? "" : "mt-2"}`} data-testid="portal-branch-phones">
      {CENTER_CONTACTS.map((c) => (
        <li key={c.branch} className="rounded-xl border border-teal-100 bg-white px-3 py-2">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <span className="font-semibold text-slate-800 text-sm">{c.branch}</span>
            <span className="text-[11px] text-slate-500">{c.services}</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {c.phones.map((p) => (
              <a key={p} href={`tel:${p}`} dir="ltr" className="inline-flex items-center gap-1 text-teal-700 font-semibold text-sm underline-offset-2 hover:underline">
                <Phone className="w-3.5 h-3.5" />{p}
              </a>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

function CodeBoxes({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = value.padEnd(CODE_LEN, " ").slice(0, CODE_LEN).split("");
  const setAt = (i: number, raw: string) => {
    let clean = toEnglishDigits(raw).replace(/\D+/g, "");
    const pos = Math.min(i, value.length);
    const old = value[pos] ?? "";
    //  كتابةٌ فوق رقمٍ قائم في الخانة: الجديدُ وحده.
    if (clean.length === 2 && old && clean.includes(old)) clean = clean[0] === old ? clean[1] : clean[0];
    if (!clean) { onChange(value.slice(0, pos) + value.slice(pos + 1)); return; }
    //  لصقُ الكود كلِّه في أيّ خانة، أو رقمٌ واحد مكانَه.
    const next = clean.length > 1 ? clean.slice(0, CODE_LEN) : (value.slice(0, pos) + clean + value.slice(pos + 1)).slice(0, CODE_LEN);
    onChange(next);
    refs.current[Math.min(clean.length > 1 ? next.length : pos + 1, CODE_LEN - 1)]?.focus();
  };
  return (
    //  الكودُ يُقرأ من اليسار كما يُكتب على الورقة — الخاناتُ من اليسار إلى اليمين.
    <div className="flex justify-center gap-2" dir="ltr" data-testid="portal-code-boxes">
      {digits.map((d, i) => (
        <input key={i} ref={(el) => { refs.current[i] = el; }}
          inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} maxLength={CODE_LEN}
          aria-label={`الرقم ${i + 1} من الكود`}
          disabled={disabled}
          value={d.trim()}
          onChange={(e) => setAt(i, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !d.trim() && i > 0) {
              e.preventDefault();
              onChange(value.slice(0, i - 1));
              refs.current[i - 1]?.focus();
            }
          }}
          className="w-12 h-14 sm:w-14 sm:h-16 rounded-2xl border-2 border-slate-200 bg-white text-center text-2xl font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-4 focus:ring-teal-100 disabled:opacity-60"
          data-testid={`portal-code-${i}`} />
      ))}
    </div>
  );
}

type LoginError = { kind: "failed"; message: string; attemptsLeft: number | null } | { kind: "locked"; message: string; minutes: number } | { kind: "other"; message: string };

export function PortalLogin({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<LoginError | null>(null);
  const [showPhones, setShowPhones] = useState(false);
  const ready = name.trim().length > 1 && phone.replace(/\D/g, "").length >= 7 && code.length === CODE_LEN;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setErr(null);
    try {
      await portalApi.login(name.trim(), phone.trim(), code);
      onLoggedIn();
    } catch (x) {
      if (x instanceof PortalHttpError && x.status === 429) {
        const sec = Number(x.body?.retryAfterSec) || 900;
        setErr({ kind: "locked", message: String(x.body?.message ?? ""), minutes: Math.max(1, Math.ceil(sec / 60)) });
      } else if (x instanceof PortalHttpError && x.status === 401) {
        const left = Number.isFinite(Number(x.body?.attemptsLeft)) ? Number(x.body.attemptsLeft) : null;
        setErr({ kind: "failed", message: String(x.body?.message ?? "المعلومات غير صحيحة"), attemptsLeft: left });
      } else {
        setErr({ kind: "other", message: "تعذّر الاتصال — تأكّد من الإنترنت وحاول ثانيةً" });
      }
      setCode("");
    } finally { setBusy(false); }
  };

  return (
    <div className="relative min-h-[100dvh] bg-gradient-to-b from-teal-700 via-teal-600 to-teal-50 px-4 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)]" dir="rtl">
      <SeasonalSnow />
      <div className="relative z-10 mx-auto w-full max-w-md">
        <div className="flex flex-col items-center text-center text-white">
          <div className="w-20 h-20 rounded-3xl bg-white grid place-items-center shadow-xl">
            <SeasonalLogo size="large"><img src={logoImage} alt="شعار المركز" className="w-16 h-16 object-contain" /></SeasonalLogo>
          </div>
          <h1 className="mt-4 text-2xl font-extrabold">صفحة المريض</h1>
          <p className="mt-1 text-sm text-teal-50">مجموعة مراكز د. ياسر الساعدي</p>
        </div>

        {/* **الآيفون في Safari**: التطبيقُ المثبَّت على الشاشة الرئيسية له ملفّاتُه وحده — دخولٌ هنا يستهلك الكودَ ثمّ يفتح المثبَّتُ بلا دخول.
            فالتثبيتُ أوّلاً، والدخولُ من الأيقونة. */}
        {pushSupport() === "ios-home-screen" && (
          <div className="mt-6 rounded-3xl bg-white shadow-2xl p-4 space-y-3 text-start" data-testid="portal-ios-before-login">
            <p className="text-sm font-bold leading-6 text-slate-900">على الآيفون: أضِف «صفحة المريض» إلى الشاشة الرئيسية أوّلاً، وادخل منها.</p>
            <IosSteps beforeLogin />
            <p className="text-xs leading-5 text-slate-500">الكودُ يُستعمل مرّةً واحدة، والدخولُ من Safari لا ينتقل إلى الأيقونة.</p>
          </div>
        )}
        <form onSubmit={submit} className="mt-6 rounded-3xl bg-white shadow-2xl p-5 space-y-4" data-testid="portal-login-form">
          <div>
            <label htmlFor="portal-name" className="block text-sm font-semibold text-slate-700 mb-1.5">الاسم الكامل</label>
            <input id="portal-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name"
              placeholder="كما هو مسجّل في المركز"
              className="w-full h-12 rounded-xl border border-slate-200 px-3 text-base outline-none focus:border-teal-600 focus:ring-4 focus:ring-teal-100"
              data-testid="portal-name" />
          </div>
          <div>
            <label htmlFor="portal-phone" className="block text-sm font-semibold text-slate-700 mb-1.5">رقم الهاتف المسجّل</label>
            <input id="portal-phone" value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel"
              dir="ltr" placeholder="07XXXXXXXXX"
              className="w-full h-12 rounded-xl border border-slate-200 px-3 text-base text-left outline-none focus:border-teal-600 focus:ring-4 focus:ring-teal-100"
              data-testid="portal-phone" />
          </div>
          <div>
            <div className="block text-sm font-semibold text-slate-700 mb-2">كود الدخول</div>
            <CodeBoxes value={code} onChange={setCode} disabled={busy} />
            {/* «ليس لديك كود؟» زرٌّ ظاهر يُرى ويُضغط بسهولة (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: السهمُ الصغير لا ينتبه له المريض). */}
            <p className="mt-3 text-[13px] leading-6 text-slate-600">{PORTAL_NO_CODE_HINT}</p>
            <button type="button" onClick={() => setShowPhones((v) => !v)} aria-expanded={showPhones}
              className={`mt-2 w-full min-h-12 rounded-xl border-2 px-3 py-2 flex items-center gap-2.5 text-start font-bold transition-colors ${showPhones ? "border-teal-700 bg-teal-700 text-white" : "border-teal-600 bg-teal-50 text-teal-800 active:bg-teal-100"}`}
              data-testid="portal-no-code">
              <span className={`w-9 h-9 rounded-full grid place-items-center shrink-0 ${showPhones ? "bg-white/20" : "bg-teal-700 text-white"}`}><Phone className="w-5 h-5" /></span>
              <span className="flex-1 text-base">{showPhones ? "إخفاء أرقام الفروع" : "اضغط هنا لأرقام الفروع"}</span>
              {showPhones ? <ChevronUp className="w-6 h-6 shrink-0" /> : <ChevronDown className="w-6 h-6 shrink-0" />}
            </button>
            {showPhones && <BranchPhones />}
          </div>

          {err && (
            <div role="alert" data-testid="portal-login-error"
              className={`rounded-xl px-3 py-2.5 text-sm leading-6 ${err.kind === "locked" ? "bg-amber-50 text-amber-900 border border-amber-200" : "bg-red-50 text-red-800 border border-red-200"}`}>
              {err.kind === "locked" ? (
                <span className="flex items-start gap-2"><LockKeyhole className="w-4 h-4 mt-1 shrink-0" />
                  <span>{err.message} <b dir="ltr">({err.minutes} د)</b></span></span>
              ) : (
                <>
                  <div>{err.message}</div>
                  {err.kind === "failed" && err.attemptsLeft !== null && (
                    <div className="mt-1 text-xs font-semibold" data-testid="portal-attempts-left">المحاولات الباقية: {err.attemptsLeft}</div>
                  )}
                </>
              )}
            </div>
          )}

          <button type="submit" disabled={!ready || busy}
            className="w-full h-12 rounded-xl bg-teal-700 text-white text-base font-bold shadow-lg shadow-teal-700/20 disabled:opacity-50 flex items-center justify-center gap-2"
            data-testid="portal-login-submit">
            {busy && <Loader2 className="w-5 h-5 animate-spin" />} دخول
          </button>
        </form>
        <p className="mt-4 text-center text-xs text-slate-500 leading-5">تبقى داخلاً على هذا الهاتف سنةً كاملة — كلّ دخولٍ جديد يحتاج كوداً جديداً من الفرع.</p>
      </div>
    </div>
  );
}
