// **إشعاراتُ صفحة المريض** (قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ٧): بعد الدخول مباشرةً يُطلب تفعيلُها (زرٌّ ⟵ إذنُ المتصفّح ⟵ اشتراكُ Web Push
// بجهاز البوابة)، وفي الآيفون خارجَ التطبيق المثبَّت تُشرح أوّلاً «إضافة إلى الشاشة الرئيسية» (الإشعاراتُ لا تعمل إلّا هناك).
// ومَن رفض أو أجّل يرى شريطاً دائماً أعلى الرئيسية بزرّ «فعّل».
import { useState } from "react";
import { Bell, BellOff, Share, SquarePlus, Smartphone, Loader2, X } from "lucide-react";
import { enablePush, pushSupport, PORTAL_PUSH_BASE } from "@/lib/web_push";

/** خطواتُ «إضافة إلى الشاشة الرئيسية» — `beforeLogin`: الخطوةُ الثالثة «سجّل الدخول هناك» (الدخولُ من Safari لا ينتقل إلى الأيقونة). */
export function IosSteps({ beforeLogin = false }: { beforeLogin?: boolean } = {}) {
  const step = "flex items-start gap-3 rounded-2xl bg-slate-50 border border-slate-100 p-3 text-sm leading-6 text-slate-700";
  const num = "w-7 h-7 shrink-0 rounded-full bg-teal-700 text-white grid place-items-center text-sm font-bold";
  return (
    <ol className="space-y-2 text-start" data-testid="portal-ios-steps">
      <li className={step}><span className={num}>1</span>
        <span>اضغط زرّ المشاركة <Share className="inline w-4 h-4 mx-0.5 text-sky-600 align-[-2px]" /> أسفل متصفّح Safari.</span></li>
      <li className={step}><span className={num}>2</span>
        <span>اختر «إضافة إلى الشاشة الرئيسية» <SquarePlus className="inline w-4 h-4 mx-0.5 text-slate-600 align-[-2px]" /> ثمّ «إضافة».</span></li>
      <li className={step}><span className={num}>3</span>
        <span>افتح «صفحة المريض» من أيقونتها على الشاشة الرئيسية <Smartphone className="inline w-4 h-4 mx-0.5 text-slate-600 align-[-2px]" /> — {beforeLogin
          ? "وسجّل الدخول هناك بالكود."
          : "وفعّل الإشعارات من هناك."}</span></li>
    </ol>
  );
}

/** النافذةُ الكاملة بعد الدخول — أو من زرّ «فعّل». */
export function NotificationsPrompt({ onDone }: { onDone: (enabled: boolean) => void }) {
  const support = pushSupport();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const enable = async () => {
    setBusy(true); setMsg(null);
    const r = await enablePush(PORTAL_PUSH_BASE);
    setBusy(false);
    if (r.ok) { onDone(true); return; }
    setMsg(r.reason === "denied"
      ? "الإشعارات محجوبة في إعدادات الهاتف لهذا الموقع — اسمح بها من الإعدادات ثمّ أعِد المحاولة."
      : "تعذّر تفعيل الإشعارات على هذا الهاتف الآن — حاول لاحقاً.");
  };
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center" dir="rtl" data-testid="portal-notify-prompt">
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl px-5 pt-6 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] text-center max-h-[92dvh] overflow-y-auto">
        <div className="mx-auto w-16 h-16 rounded-full bg-teal-50 text-teal-700 grid place-items-center"><Bell className="w-8 h-8" /></div>
        <h2 className="mt-3 text-xl font-extrabold text-slate-900">فعّل الإشعارات</h2>
        <p className="mt-1.5 text-sm leading-6 text-slate-600">ليصلك موعدك وتذكيرٌ قبله، وكلّ تغييرٍ عليه — حتى والتطبيق مغلق.</p>
        <div className="mt-4">
          {support === "ios-home-screen" ? (
            <>
              <p className="mb-3 text-sm font-semibold text-slate-800">في الآيفون تعمل الإشعارات من التطبيق المثبَّت على الشاشة الرئيسية:</p>
              <IosSteps />
              <p className="mt-3 text-xs leading-5 text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2" data-testid="portal-ios-new-code">
                التطبيقُ المثبَّت يطلب الدخولَ من جديد، والكودُ يُستعمل مرّةً واحدة — اطلب من فرعك كوداً جديداً لتدخل منه.
              </p>
            </>
          ) : support === "unsupported" ? (
            <p className="text-sm text-slate-600">هذا المتصفّح لا يدعم الإشعارات — ستجد كلّ جديد في صفحة الإشعارات داخل التطبيق.</p>
          ) : (
            <button onClick={enable} disabled={busy}
              className="w-full h-12 rounded-xl bg-teal-700 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60"
              data-testid="portal-notify-enable">
              {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Bell className="w-5 h-5" />} فعّل الإشعارات
            </button>
          )}
          {msg && <p className="mt-3 text-sm text-red-700 leading-6" role="alert">{msg}</p>}
        </div>
        <button onClick={() => onDone(false)} className="mt-3 w-full h-11 rounded-xl text-slate-600 font-semibold hover:bg-slate-50" data-testid="portal-notify-later">
          {support === "ios-home-screen" || support === "unsupported" ? "حسناً" : "لاحقاً"}
        </button>
      </div>
    </div>
  );
}

/** الشريطُ الدائم أعلى الرئيسية حين لا إشعارات على هذا الجهاز. */
export function NotificationsOffBanner({ onEnable, onHide }: { onEnable: () => void; onHide?: () => void }) {
  if (pushSupport() === "unsupported") return null;
  return (
    <div className="flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-amber-900" data-testid="portal-notify-banner">
      <BellOff className="w-5 h-5 shrink-0" />
      <span className="flex-1 text-sm leading-5">الإشعارات غير مفعّلة — لن يصلك تذكيرُ مواعيدك.</span>
      <button onClick={onEnable} className="shrink-0 h-9 px-4 rounded-xl bg-amber-600 text-white text-sm font-bold" data-testid="portal-notify-banner-enable">فعّل</button>
      {onHide && <button onClick={onHide} aria-label="إخفاء" className="shrink-0 p-1 text-amber-700"><X className="w-4 h-4" /></button>}
    </div>
  );
}
