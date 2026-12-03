// **صفحةُ المريض** على `/p` (قراراتُ المالك ٢٠٢٦-١٢-٠٣) — خارجَ دخول الموظّفين كلّياً، كـ`/card`:
// الهويّةُ ملفُّ الجهاز (`bc_portal`) الذي يكتبه الخادمُ عند الدخول، ويبقى سنةً تتجدّد بفتح التطبيق.
// والملفُّ المعروض واحدٌ من ملفّات العائلة على الرقم نفسِه (شرائحُ أعلى الصفحة، وملفُّه أوّلاً)، والخادمُ يردّ ما ليس منها.
// **ودليلُ التطبيق خاصٌّ بها** (`patient-manifest.json` — يبدأ من `/p`) يُبدَّل عند فتحها، وعاملُ الخلفية هو نفسُه (الإشعاراتُ عامّة).
import { SeasonalLogo } from "@/components/SeasonalDecor";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Home, CalendarDays, History, Dumbbell, LogOut, Loader2, RefreshCw, MessageSquareWarning } from "lucide-react";
import { complaintWhatsappUrl, COMPLAINTS_PHONE_LOCAL } from "@shared/complaints";
import logoImage from "@/assets/logo.png";
import { pushSupport, syncPushOnLoad, PORTAL_PUSH_BASE } from "@/lib/web_push";
import { clearPatientDevice, markPatientDevice } from "@/lib/patient_device";
import { portalApi, PortalHttpError, type PortalInboxItem, type PortalMe } from "./portal_api";
import { PortalLogin } from "./PortalLogin";
import { NotificationsOffBanner, NotificationsPrompt } from "./PortalNotifications";
import { AppointmentsScreen, ExercisesScreen, HistoryScreen, HomeScreen, InboxScreen } from "./PortalScreens";

type Tab = "home" | "appointments" | "history" | "exercises" | "inbox";
const SELECTED_KEY = "portal_selected_patient";

function usePatientManifest() {
  useEffect(() => {
    document.title = "صفحة المريض — مراكز د. ياسر";
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const prev = link?.getAttribute("href") ?? null;
    link?.setAttribute("href", "/patient-manifest.json");
    const apple = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    const prevApple = apple?.getAttribute("content") ?? null;
    apple?.setAttribute("content", "صفحة المريض");
    return () => { if (link && prev) link.setAttribute("href", prev); if (apple && prevApple) apple.setAttribute("content", prevApple); };
  }, []);
}

const readSelected = (): number | null => {
  try { const v = Number(localStorage.getItem(SELECTED_KEY)); return Number.isInteger(v) && v > 0 ? v : null; } catch { return null; }
};
const writeSelected = (id: number | null) => { try { if (id) localStorage.setItem(SELECTED_KEY, String(id)); else localStorage.removeItem(SELECTED_KEY); } catch { /* */ } };

export default function PortalApp() {
  usePatientManifest();
  const [state, setState] = useState<{ s: "loading" } | { s: "login" } | { s: "error" } | { s: "ok"; me: PortalMe }>({ s: "loading" });
  const [tab, setTab] = useState<Tab>("home");
  const [prompt, setPrompt] = useState(false);
  const [switching, setSwitching] = useState<number | null>(null);
  const [inbox, setInbox] = useState<{ items: PortalInboxItem[]; loading: boolean }>({ items: [], loading: false });
  const openInboxRef = useRef<() => Promise<void>>(async () => undefined);

  const load = useCallback(async (patientId?: number | null, opts?: { afterLogin?: boolean }) => {
    try {
      const me = await portalApi.me(patientId ?? readSelected());
      writeSelected(me.selectedId === me.self.id ? null : me.selectedId);
      markPatientDevice();
      setState({ s: "ok", me });
      if (opts?.afterLogin && !me.push.subscribed && pushSupport() !== "unsupported") setPrompt(true);
      else if (!opts?.afterLogin && me.push.subscribed) void syncPushOnLoad(PORTAL_PUSH_BASE);
    } catch (e) {
      if (e instanceof PortalHttpError && e.status === 403 && (patientId ?? readSelected())) {
        //  ملفٌّ محفوظ لم يعد من العائلة — يعود إلى ملفّه.
        writeSelected(null);
        return load(null, opts);
      }
      setState(e instanceof PortalHttpError && e.status === 401 ? { s: "login" } : { s: "error" });
    } finally { setSwitching(null); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  //  الضغطُ على إشعارٍ والتطبيقُ مفتوح (عاملُ الخلفية يرسل `OPEN_URL`) ⟵ تحديثُ الصفحة والإشعارات.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type !== "OPEN_URL") return;
      try { e.ports?.[0]?.postMessage({ ok: true }); } catch { /* */ }
      const url = String(e.data?.url ?? "");
      //  إشعارُ موظّفٍ على متصفّحٍ تحمل صفحتُه المفتوحةُ البوابةَ ⟵ صفحتُه هو.
      if (url.startsWith("/") && !url.startsWith("//") && !/^\/p(?:[/?#]|$)/.test(url)) { window.location.assign(url); return; }
      //  **الصندوقُ يُجلب** (لا الرأسُ وحده) — وإلّا عرض «لا إشعارات بعد» والإشعارُ المضغوطُ فيه.
      void openInboxRef.current();
      void load();
    };
    const onVis = () => { if (document.visibilityState === "visible") void load(); };
    navigator.serviceWorker?.addEventListener?.("message", onMsg);
    document.addEventListener("visibilitychange", onVis);
    return () => { navigator.serviceWorker?.removeEventListener?.("message", onMsg); document.removeEventListener("visibilitychange", onVis); };
  }, [load]);

  const openInbox = useCallback(async () => {
    setTab("inbox");
    setInbox((x) => ({ ...x, loading: x.items.length === 0 }));
    try {
      const r = await portalApi.inbox();
      setInbox({ items: r.items, loading: false });
      if (r.unread > 0) {
        await portalApi.readAll().catch(() => undefined);
        setState((st) => (st.s === "ok" ? { s: "ok", me: { ...st.me, unread: 0 } } : st));
      }
    } catch (e) {
      if (e instanceof PortalHttpError && e.status === 401) setState({ s: "login" });
      else setInbox((x) => ({ ...x, loading: false }));
    }
  }, []);

  openInboxRef.current = openInbox;

  const logout = async () => {
    if (!window.confirm("تسجيل الخروج من هذا الهاتف؟ ستحتاج كوداً جديداً من الفرع للدخول ثانيةً.")) return;
    await portalApi.logout().catch(() => undefined);
    clearPatientDevice();
    writeSelected(null);
    setState({ s: "login" });
  };

  if (state.s === "loading") {
    return <div className="min-h-[100dvh] grid place-items-center bg-teal-50"><Loader2 className="w-9 h-9 text-teal-700 animate-spin" /></div>;
  }
  if (state.s === "login") return <PortalLogin onLoggedIn={() => { setTab("home"); void load(null, { afterLogin: true }); }} />;
  if (state.s === "error") {
    return (
      <div className="min-h-[100dvh] grid place-items-center bg-teal-50 px-6 text-center" dir="rtl">
        <div>
          <p className="text-slate-700">تعذّر تحميل صفحتك الآن — تأكّد من الإنترنت.</p>
          <button onClick={() => { setState({ s: "loading" }); void load(); }} className="mt-4 inline-flex items-center gap-2 h-11 px-5 rounded-xl bg-teal-700 text-white font-bold">
            <RefreshCw className="w-4 h-4" /> أعِد المحاولة
          </button>
        </div>
      </div>
    );
  }

  const me = state.me;
  const card = me.selected.card;
  const tabs: { key: Tab; label: string; icon: any }[] = [
    { key: "home", label: "الرئيسية", icon: Home },
    { key: "appointments", label: "المواعيد", icon: CalendarDays },
    { key: "history", label: "السجلّ", icon: History },
    { key: "exercises", label: "التمارين", icon: Dumbbell },
  ];

  return (
    <div className="min-h-[100dvh] bg-slate-50" dir="rtl" data-testid="portal-app">
      {/* ── الرأس ── */}
      <header className="sticky top-0 z-30 bg-teal-700 text-white pt-[env(safe-area-inset-top)] shadow-md">
        <div className="mx-auto max-w-xl px-4 h-14 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-white grid place-items-center shrink-0"><SeasonalLogo><img src={logoImage} alt="" className="w-7 h-7 object-contain" /></SeasonalLogo></div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] text-teal-100 leading-4">صفحة المريض</div>
            <div className="font-bold truncate leading-5">{card.name}</div>
          </div>
          <button onClick={openInbox} className="relative w-10 h-10 grid place-items-center rounded-xl hover:bg-white/10" aria-label="الإشعارات" data-testid="portal-bell">
            <Bell className="w-5 h-5" />
            {me.unread > 0 && (
              <span className="absolute -top-0.5 -left-0.5 min-w-5 h-5 px-1 rounded-full bg-rose-500 text-[11px] font-bold grid place-items-center ring-2 ring-teal-700"
                data-testid="portal-bell-count">{me.unread > 99 ? "99+" : me.unread}</span>
            )}
          </button>
          <button onClick={logout} className="w-10 h-10 grid place-items-center rounded-xl hover:bg-white/10" aria-label="تسجيل الخروج" data-testid="portal-logout">
            <LogOut className="w-5 h-5" />
          </button>
        </div>
        {/* ── شرائحُ العائلة: ملفُّه أوّلاً ── */}
        {me.family.length > 1 && (
          <div className="mx-auto max-w-xl px-4 pb-2.5 flex gap-2 overflow-x-auto [scrollbar-width:none]" data-testid="portal-family">
            {me.family.map((f) => {
              const on = f.id === me.selectedId;
              return (
                <button key={f.id} onClick={() => { if (!on) { setSwitching(f.id); void load(f.id); } }}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold border flex items-center gap-1.5 ${on ? "bg-white text-teal-800 border-white" : "bg-white/10 text-white border-white/30"}`}
                  data-testid={`portal-family-${f.id}`}>
                  {switching === f.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {f.name.split(/\s+/).slice(0, 2).join(" ")}
                  {f.id === me.self.id ? <span className={`text-[10px] ${on ? "text-teal-600" : "text-teal-100"}`}>(أنت)</span>
                    : f.relation ? <span className={`text-[10px] ${on ? "text-teal-600" : "text-teal-100"}`}>({f.relation})</span> : null}
                </button>
              );
            })}
          </div>
        )}
      </header>

      <main className="mx-auto max-w-xl px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+5.5rem)] space-y-3">
        {!me.push.subscribed && tab !== "inbox" && <NotificationsOffBanner onEnable={() => setPrompt(true)} />}
        {tab === "home" && (
          <>
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <div className="text-lg font-extrabold text-slate-900 truncate">أهلاً {card.name.split(/\s+/)[0]}</div>
                {card.branches.length > 0 && <div className="text-xs text-slate-500 truncate">{card.branches.join(" · ")}</div>}
              </div>
              <span className="shrink-0 rounded-lg bg-white border border-slate-200 px-2 py-1 text-xs font-bold text-slate-700" dir="ltr" data-testid="portal-file-code">{card.code}</span>
            </div>
            <HomeScreen me={me} onGo={setTab} />
          </>
        )}
        {tab === "appointments" && <AppointmentsScreen me={me} />}
        {tab === "history" && <HistoryScreen card={card} />}
        {tab === "exercises" && <ExercisesScreen me={me} />}
        {tab === "inbox" && <InboxScreen items={inbox.items} loading={inbox.loading} />}

        {/* ── الشكاوى آخرَ كلّ صفحة (§4.il التكملة ٢) ── */}
        <a href={complaintWhatsappUrl({ name: card.name, code: card.code })} target="_blank" rel="noopener noreferrer"
          className="mt-4 flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-slate-700 hover:bg-slate-50"
          data-testid="portal-complaint">
          <span className="w-10 h-10 shrink-0 rounded-xl bg-emerald-50 text-emerald-700 grid place-items-center"><MessageSquareWarning className="w-5 h-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-slate-900">لديك شكوى؟</span>
            <span className="block text-xs text-slate-500">راسل مجموعة مراكز الدكتور ياسر الساعدي عبر واتساب</span>
          </span>
          <span className="shrink-0 text-xs font-bold text-emerald-700" dir="ltr">{COMPLAINTS_PHONE_LOCAL}</span>
        </a>
      </main>

      {/* ── التبويباتُ أسفل الشاشة ── */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 pb-[env(safe-area-inset-bottom)]" data-testid="portal-tabs">
        <div className="mx-auto max-w-xl grid grid-cols-4">
          {tabs.map((t) => {
            const on = tab === t.key;
            const Icon = t.icon;
            return (
              <button key={t.key} onClick={() => { setTab(t.key); window.scrollTo({ top: 0 }); }}
                className={`h-16 flex flex-col items-center justify-center gap-1 text-[11px] font-semibold ${on ? "text-teal-700" : "text-slate-500"}`}
                data-testid={`portal-tab-${t.key}`}>
                <span className={`w-12 h-7 rounded-full grid place-items-center ${on ? "bg-teal-100" : ""}`}><Icon className="w-5 h-5" /></span>
                {t.label}
              </button>
            );
          })}
        </div>
      </nav>

      {prompt && <NotificationsPrompt onDone={(ok) => {
        setPrompt(false);
        if (ok) setState((st) => (st.s === "ok" ? { s: "ok", me: { ...st.me, push: { subscribed: true } } } : st));
      }} />}
    </div>
  );
}
