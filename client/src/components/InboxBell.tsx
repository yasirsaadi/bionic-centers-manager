// **الإشعاراتُ داخل التطبيق** (ترحيل ٢١١ — قرارُ المالك ٢٠٢٦-١١-٣٠، «ذاكرتك» البند ١: تلغرام متوقّفٌ في العراق).
//  • `InboxBell` — الجرسُ برقم غير المقروء، والضغطُ يفتح القائمة (الأحدثُ أوّلاً، و«فتح» ينقل إلى صفحة التنبيه، و«قراءة الكلّ»).
//  • `InboxWatcher` — يُركَّب مرّةً: إشعارٌ وصل بعد فتح الصفحة ⟵ نافذةٌ دقيقةً بعلامة ✕ وصوت.
//  والمصدرُ واحد: `GET /api/inbox` (مفتاحُه `INBOX_KEY`)، تُعيده إشارةُ `inbox` من الخادم فور التسليم.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Bell, BellRing, CheckCheck, ExternalLink } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { armInboxChime, playInboxChime } from "@/lib/inbox_chime";
import { claimAnnouncement } from "@/lib/inbox_announce";
import { disablePush, enablePush, pushState, syncPushOnLoad, type PushState, type PushSyncResult } from "@/lib/web_push";
import { formatDateTime, formatNumber } from "@shared/digits";
import { freshInboxItems, type StaffInboxItem, type StaffInboxPage } from "@shared/staff_inbox";

export const INBOX_KEY = ["/api/inbox"] as const;

function useInbox() {
  return useQuery<StaffInboxPage>({ queryKey: INBOX_KEY, staleTime: 15_000 });
}

function useMarkRead(onDone?: (id: number | "all") => void) {
  const qc = useQueryClient();
  return async (id: number | "all") => {
    try {
      await apiRequest("POST", id === "all" ? "/api/inbox/read-all" : `/api/inbox/${id}/read`);
      onDone?.(id);
    } catch { /* يبقى غيرَ مقروء ويُعاد الجلب */ } finally {
      void qc.invalidateQueries({ queryKey: INBOX_KEY });
    }
  };
}

const when = (iso: string) => formatDateTime(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Baghdad" });

/**
 * **إشعاراتُ الهاتف على هذا الجهاز** (ترحيل ٢١٢، §4.hl) — سطرٌ أعلى القائمة: «فعّلها» بضغطة (شرطُ المتصفّح)، أو «مفعّلة» و«إيقاف»،
 * أو ما يمنعها بكلامٍ يفهمه الموظّف (الآيفون من الشاشة الرئيسية · الإذنُ مرفوض · المتصفّحُ لا يدعمها).
 */
function PushStrip() {
  const [st, setSt] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => { void pushState().then(setSt).catch(() => setSt(null)); };
  useEffect(refresh, []);
  if (!st) return null;
  const box = "px-3 py-2 border-b text-xs flex items-center gap-2 bg-slate-50";
  if (st.support === "ios-home-screen") {
    return <div className={box} data-testid="push-ios-hint"><BellRing className="w-4 h-4 shrink-0 text-muted-foreground" />
      لتصلك الإشعاراتُ والتطبيقُ مغلق: افتح التطبيق من أيقونته على الشاشة الرئيسية ثمّ فعّلها من هنا.</div>;
  }
  if (st.support === "unsupported") {
    return <div className={box} data-testid="push-unsupported"><BellRing className="w-4 h-4 shrink-0 text-muted-foreground" />
      هذا المتصفّح لا يدعم الإشعاراتِ والتطبيقُ مغلق.</div>;
  }
  if (st.permission === "denied") {
    return <div className={box} data-testid="push-denied"><BellRing className="w-4 h-4 shrink-0 text-amber-600" />
      رُفض إذنُ الإشعارات على هذا الجهاز — اسمح به من إعدادات المتصفّح أو الهاتف ثمّ عُد إلى هنا.</div>;
  }
  if (st.subscribed) {
    return (
      <div className={box} data-testid="push-on">
        <BellRing className="w-4 h-4 shrink-0 text-emerald-600" />
        <span className="flex-1">إشعاراتُ الهاتف مفعّلةٌ على هذا الجهاز — تصلك والتطبيقُ مغلق.</span>
        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} data-testid="button-push-off"
          onClick={async () => { setBusy(true); await disablePush(); setBusy(false); refresh(); }}>إيقاف</Button>
      </div>
    );
  }
  return (
    <div className={cn(box, "flex-wrap")} data-testid="push-off">
      <BellRing className="w-4 h-4 shrink-0 text-sky-700" />
      <span className="flex-1 min-w-[160px]">{msg ?? "فعّل إشعاراتِ الهاتف لتصلك والتطبيقُ مغلق."}</span>
      <Button size="sm" className="h-7 text-xs" disabled={busy} data-testid="button-push-on"
        onClick={async () => {
          setBusy(true); setMsg(null);
          const r = await enablePush();
          setBusy(false);
          if (!r.ok) setMsg(r.reason === "denied" ? "لم يُسمح بالإشعارات — اسمح بها من إعدادات المتصفّح." : "تعذّر التفعيل — حاول ثانيةً.");
          refresh();
        }}>{busy ? "جارٍ التفعيل…" : "فعّل على هذا الجهاز"}</Button>
    </div>
  );
}

export function InboxBell({ className }: { className?: string }) {
  const { data } = useInbox();
  const [open, setOpen] = useState(false);
  const [older, setOlder] = useState<StaffInboxItem[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [, navigate] = useLocation();
  //  ما حُمّل بـ«عرض الأقدم» يتبع «قرأتُه» و«قراءة الكلّ» في مكانه.
  const markRead = useMarkRead((id) => {
    const at = new Date().toISOString();
    setOlder((prev) => prev.map((o) => (id === "all" || o.id === id) && !o.readAt ? { ...o, readAt: at } : o));
  });
  const unread = data?.unread ?? 0;
  //  اتّحادٌ بالرقم مرتّباً — إشعارٌ يصل والأقدمُ محمَّل لا يُسقط عنصراً من الحافّة بين الصفحتين.
  const byId = new Map<number, StaffInboxItem>();
  for (const o of older) byId.set(o.id, o);
  for (const i of data?.items ?? []) byId.set(i.id, i);
  const items = Array.from(byId.values()).sort((a, b) => b.id - a.id);
  const hasMore = olderMore ?? data?.hasMore ?? false;

  useEffect(() => { if (!open) { setOlder([]); setOlderMore(null); } }, [open]);

  const loadOlder = async () => {
    const last = items[items.length - 1];
    if (!last) return;
    setLoadingOlder(true);
    try {
      const res = await apiRequest("GET", `/api/inbox?before=${last.id}`);
      const page = (await res.json()) as StaffInboxPage;
      setOlder((prev) => [...prev, ...page.items]);
      setOlderMore(page.hasMore);
    } catch { /* يبقى الزرّ */ } finally { setLoadingOlder(false); }
  };

  const openItem = (it: StaffInboxItem) => {
    if (!it.readAt) void markRead(it.id);
    if (it.linkPath) { setOpen(false); navigate(it.linkPath); }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className={cn("relative shrink-0", className)}
          aria-label={unread ? `الإشعارات — ${unread} غير مقروءة` : "الإشعارات"} data-testid="button-inbox">
          <Bell className="w-5 h-5" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -left-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[11px] font-bold leading-[18px] text-center"
              data-testid="inbox-unread-badge">{unread > 99 ? "99+" : formatNumber(unread)}</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} collisionPadding={12} dir="rtl"
        className="w-[min(92vw,380px)] p-0 max-h-[min(70vh,560px)] flex flex-col" data-testid="inbox-panel">
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b">
          <span className="font-semibold text-sm">الإشعارات{unread ? ` (${formatNumber(unread)} جديدة)` : ""}</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs gap-1" disabled={!unread}
            onClick={() => void markRead("all")} data-testid="button-inbox-read-all">
            <CheckCheck className="w-3.5 h-3.5" /> قراءة الكلّ
          </Button>
        </div>
        {open && <PushStrip />}
        <div className="overflow-y-auto overscroll-contain flex-1">
          {!items.length && (
            <p className="text-sm text-muted-foreground text-center py-8 px-4" data-testid="inbox-empty">
              لا إشعاراتٍ بعد. ستصلك هنا التنبيهاتُ التي اختارها لك المسؤول.
            </p>
          )}
          {items.map((it) => (
            <div key={it.id} className={cn("px-3 py-2.5 border-b last:border-b-0 text-sm", !it.readAt && "bg-sky-50")}
              data-testid={`inbox-item-${it.id}`}>
              <div className="flex items-start gap-2">
                {!it.readAt && <span className="mt-1.5 w-2 h-2 rounded-full bg-sky-600 shrink-0" aria-label="غير مقروء" />}
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-muted-foreground flex justify-between gap-2">
                    <span className="truncate font-medium text-slate-700" data-testid={`inbox-item-title-${it.id}`}>{it.title ?? it.label}</span>
                    <span className="shrink-0" dir="ltr">{when(it.createdAt)}</span>
                  </div>
                  <div className="whitespace-pre-line break-words mt-0.5 line-clamp-6">{it.body ?? it.text}</div>
                  <div className="flex gap-2 mt-1.5">
                    {it.linkPath && (
                      <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => openItem(it)}
                        data-testid={`button-inbox-open-${it.id}`}>
                        <ExternalLink className="w-3.5 h-3.5" /> فتح
                      </Button>
                    )}
                    {!it.readAt && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void markRead(it.id)}
                        data-testid={`button-inbox-read-${it.id}`}>
                        قرأتُه
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
          {hasMore && (
            <div className="p-2 text-center">
              <Button size="sm" variant="ghost" className="text-xs" disabled={loadingOlder} onClick={() => void loadOlder()}
                data-testid="button-inbox-older">
                {loadingOlder ? "جارٍ التحميل…" : "عرض الأقدم"}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** يُركَّب مرّةً: ما وصل بعد فتح الصفحة ⟵ نافذةٌ (دقيقة، ✕) وصوت. وأوّلُ تحميلٍ لا يُعلن شيئاً — غيرُ المقروء القديم يراه في الجرس. */
export function InboxWatcher() {
  const { data } = useInbox();
  const seenMax = useRef<number | null>(null);
  const { toast, toasts } = useToast();
  const [, navigate] = useLocation();
  const markRead = useMarkRead();
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;

  useEffect(() => armInboxChime(), []);
  //  التكملة ٢ (٢٠٢٦-١٢-٣٠): الاشتراكُ زال على هذا الجهاز ولم يُعَد بلا ضغطة ⟵ شريطٌ أحمر ظاهر.
  const [pushLost, setPushLost] = useState(false);
  const onSync = (r: PushSyncResult) => { setPushLost(r === "needs-tap"); };
  //  ترحيل ٢١٢ — جهازٌ مفعَّلٌ يُربط بصاحب الجلسة الحاليّة، والضغطُ على إشعار الهاتف والتطبيقُ مفتوح ينقل إلى صفحته.
  useEffect(() => {
    void syncPushOnLoad().then(onSync);
    //  **وعند العودة إلى التطبيق أيضاً** (طلبُ المالك ٢٠٢٦-١٢-١٩): الآيفونُ يعيد التطبيقَ من الخلفية بلا تحميلٍ جديد، فإن محت خدمةُ الدفع
    //  جهازَه (٤١٠) بقي بلا إشعاراتٍ حتى يُغلَق التطبيقُ ويُفتح. فكلُّ عودةٍ تربطه ثانيةً — مرّةً في عشر دقائق على الأكثر.
    let lastSync = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastSync < 10 * 60_000) return;
      lastSync = Date.now();
      void syncPushOnLoad().then(onSync);
    };
    document.addEventListener("visibilitychange", onVisible);
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => document.removeEventListener("visibilitychange", onVisible);
    const onMsg = (e: MessageEvent) => {
      const url = e.data?.type === "OPEN_URL" ? String(e.data.url ?? "") : "";
      if (!url.startsWith("/") || url.startsWith("//")) return;
      //  صفحةُ المريض (`/p`) تطبيقٌ آخر خارجَ موجّه الموظّفين — تُفتح بالعنوان لا بالموجّه (كانت تُظهر «غير موجودة»).
      if (/^\/p(?:[/?#]|$)/.test(url)) { try { e.ports?.[0]?.postMessage("ok"); } catch { /* */ } window.location.assign(url); return; }
      navigate(url);
      try { e.ports?.[0]?.postMessage("ok"); } catch { /* */ }
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => { navigator.serviceWorker.removeEventListener("message", onMsg); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  //  الفحصُ الشامل (٢٠٢٦-١٢-٠١) — **التبويبُ المخفيّ لا يأخذ الإعلان**: كان أسرعُ التبويبات جلباً يأخذه ولو كان خلفياً فلا يرى الموظّفُ نافذةً
  //  في التبويب الذي أمامه. فالمخفيُّ يُبقي الجديدَ معلَّقاً، ويُعلنه حين يظهر إن لم يُعلَن في غيره.
  const pending = useRef<StaffInboxItem[]>([]);
  const [visibleTick, setVisibleTick] = useState(0);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible" && pending.current.length) setVisibleTick((n) => n + 1); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  useEffect(() => {
    if (!data) return;
    const top = data.items.reduce((m, i) => Math.max(m, i.id), 0);
    const fresh = [...pending.current, ...freshInboxItems(data.items, seenMax.current)];
    seenMax.current = Math.max(seenMax.current ?? 0, top);
    if (!fresh.length) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") { pending.current = fresh; return; }
    pending.current = [];
    const last = fresh[fresh.length - 1];
    if (!claimAnnouncement(last.id)) return;
    playInboxChime();
    //  **ولا يمحو رسالةَ خطأٍ ظاهرة** (`TOAST_LIMIT = 1` — مراجعةُ التحقّق): خطأُ عمله أولى بالشاشة، والصوتُ والرقمُ يكفيان.
    if (toastsRef.current.some((t) => t.open !== false && t.variant === "destructive")) return;
    toast({
      title: fresh.length > 1 ? `${formatNumber(fresh.length)} إشعاراتٍ جديدة` : (last.title ?? last.label),
      description: <span className="whitespace-pre-line line-clamp-4" data-testid="inbox-toast-text">{fresh.length > 1 ? last.text : (last.body ?? last.text)}</span>,
      action: last.linkPath ? (
        <ToastAction altText="فتح" onClick={() => { void markRead(last.id); navigate(last.linkPath!); }} data-testid="button-inbox-toast-open">
          فتح
        </ToastAction>
      ) : undefined,
    });
  }, [data, visibleTick]);

  return pushLost ? <PushLostBanner onDone={() => setPushLost(false)} /> : null;
}

/**
 * **«إشعاراتُ الهاتف توقّفت على هذا الجهاز»** (التكملة ٢ — ٢٠٢٦-١٢-٣٠): صاحبُ الجهاز فعّلها ولم يوقفها، والاشتراكُ زال (الآيفونُ يُسقطه
 * أحياناً والتطبيقُ مغلق) ولم يقبل المتصفّحُ إعادتَه بلا ضغطة — فلا يبقى بلا إشعاراتٍ وهو لا يعلم. ضغطةٌ واحدة تعيده.
 */
export function PushLostBanner({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div dir="rtl" role="alert" data-testid="push-lost-banner"
      className="fixed inset-x-2 z-[60] mx-auto max-w-md rounded-lg border border-red-300 bg-red-50 text-red-900 shadow-lg px-3 py-2 text-sm flex flex-wrap items-center gap-2"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 8px)" }}>
      <BellRing className="w-4 h-4 shrink-0 text-red-600" />
      <span className="flex-1 min-w-[180px]">{msg ?? "إشعاراتُ الهاتف توقّفت على هذا الجهاز دون أن توقفها — اضغط لإعادة تفعيلها."}</span>
      <Button size="sm" className="h-7 text-xs bg-red-600 hover:bg-red-700" disabled={busy} data-testid="button-push-restore"
        onClick={async () => {
          setBusy(true); setMsg(null);
          const r = await enablePush();
          setBusy(false);
          if (r.ok) onDone();
          else setMsg(r.reason === "denied" ? "إذنُ الإشعارات مرفوض — اسمح به من إعدادات الهاتف لتطبيق بايونك ثمّ عُد." : "تعذّرت إعادةُ التفعيل — حاول ثانيةً.");
        }}>{busy ? "جارٍ التفعيل…" : "أعِد التفعيل"}</Button>
      <button type="button" aria-label="إغلاق" className="text-red-700 px-1" onClick={onDone} data-testid="button-push-lost-close">✕</button>
    </div>
  );
}
