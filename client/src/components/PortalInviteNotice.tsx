// **«نزّل التطبيق للمريض…»** (بوابةُ المريض — قرارُ المالك ٢٠٢٦-١٢-٠٣، البند ٢): بعد كلّ شراءٍ يُحفظ (بيعُ جهاز، أمرُ صيانة،
// جلساتُ علاجٍ طبيعيّ مدفوعة) يرى مَن حفظه نافذةً باسم المريض ورقمه المسجّل وكوده الحاليّ ورابطِ التطبيق ورمزِ QR له —
// **حين يكون المريضُ مؤهَّلاً ولا هاتفَ له داخلاً بعد**، ولا تُغلق إلّا بـ«حسناً». الخادمُ وحده يقرّر متى (ترويسةُ `X-Portal-Invite`
// برقم المريض على الردّ الناجح، يقرؤها غلافُ `fetch` في `main.tsx`)، **والكودُ لا يكون في الترويسة** — يُجلب عند الفتح بحارس الملفّ.
import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Smartphone, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PORTAL_INVITE_TEXT } from "@shared/patient_portal";
import { PortalCodeDigits, type PortalInfo, portalInfoKey } from "@/components/patient/PatientPortalPanel";

/** الرابطُ كاملاً للرمز — وبلا عنوانٍ عامّ مضبوط في الخادم يُكمل بأصل الصفحة نفسِها. */
export const absoluteUrl = (u: string) => (/^https?:\/\//.test(u) ? u : `${window.location.origin}${u.startsWith("/") ? "" : "/"}${u}`);

let queue: number[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** من غلاف `fetch`: رقمُ المريض من الترويسة. */
export function pushPortalInvite(raw: string | null): void {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || queue.includes(id)) return;
  queue = [...queue, id];
  emit();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => queue;
/** لا نافذةَ «نزّل التطبيق» تنتظر — فتُفتح بعدها نافذةُ «ترتيب مواعيد الجلسات» (نافذةٌ واحدة في كلّ مرّة). */
export function useInviteQueueEmpty(): boolean {
  return useSyncExternalStore(subscribe, () => queue.length === 0);
}

export function PortalInviteNotice() {
  const list = useSyncExternalStore(subscribe, snapshot);
  const patientId = list[0] ?? null;
  const info = useQuery<PortalInfo | null>({
    queryKey: [...portalInfoKey(patientId ?? 0), "invite"],
    enabled: patientId != null,
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/portal`, { credentials: "include" });
      return r.ok ? r.json() : null;
    },
  });
  const done = () => { queue = queue.filter((x) => x !== patientId); emit(); };
  //  ما لم يعد يستحقّ (دخل من هاتفه، أو ليس مؤهَّلاً، أو لا يصله الموظّف) لا يُعرض.
  const stale = info.isError || (info.isSuccess && (!info.data || !info.data.eligible || !info.data.portalCode || info.data.activeDevices > 0));
  useEffect(() => { if (stale) done(); }); // eslint-disable-line react-hooks/exhaustive-deps
  if (patientId == null || stale) return null;
  const d = info.data;
  const url = d ? absoluteUrl(d.url) : "";
  const block = (e: Event) => e.preventDefault();
  return (
    <Dialog open onOpenChange={() => { /* لا تُغلق إلّا بالزرّ */ }}>
      <DialogContent dir="rtl" hideClose onPointerDownOutside={block} onInteractOutside={block} onEscapeKeyDown={block}
        className="max-w-md text-center bg-gradient-to-b from-teal-50 to-white max-h-[92dvh] overflow-y-auto" data-testid="portal-invite-notice">
        <div className="mx-auto grid place-items-center w-14 h-14 rounded-full bg-teal-100 text-teal-700"><Smartphone className="w-7 h-7" /></div>
        <DialogTitle className="text-lg leading-8">{PORTAL_INVITE_TEXT}</DialogTitle>
        <DialogDescription className="sr-only">بيانات دخول المريض إلى تطبيقه</DialogDescription>
        {!d ? <div className="py-8 grid place-items-center"><Loader2 className="w-7 h-7 animate-spin text-teal-700" /></div> : (
          <div className="space-y-3 text-start">
            <dl className="rounded-xl border bg-white divide-y text-sm">
              <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">الاسم</dt><dd className="font-bold text-slate-900 text-end" data-testid="invite-name">{d.name}</dd></div>
              <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">الهاتف المسجّل</dt><dd className="font-bold text-slate-900" dir="ltr" data-testid="invite-phone">{d.phone ?? "—"}</dd></div>
              <div className="flex items-center justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">كود الدخول</dt><dd><PortalCodeDigits code={d.portalCode!} size="lg" /></dd></div>
            </dl>
            <div className="flex items-center gap-3 rounded-xl border bg-white p-3">
              <div className="shrink-0 rounded-lg bg-white p-1.5 border"><QRCodeSVG value={url} size={112} /></div>
              <div className="min-w-0 text-sm">
                <div className="text-muted-foreground">يمسح المريضُ الرمزَ بكاميرا هاتفه، أو يفتح:</div>
                <div className="mt-1 font-semibold text-teal-800 break-all" dir="ltr" data-testid="invite-url">{url}</div>
                <div className="mt-1 text-xs text-muted-foreground">ثمّ «إضافة إلى الشاشة الرئيسية» ليصبح تطبيقاً.</div>
                <div className="mt-1 text-xs font-semibold text-amber-800" data-testid="invite-ios-note">في الآيفون: يضيفها إلى الشاشة الرئيسية أوّلاً ويُدخل الكودَ من أيقونتها.</div>
              </div>
            </div>
          </div>
        )}
        <Button className="w-full mt-1" onClick={done} data-testid="portal-invite-ok">حسناً</Button>
      </DialogContent>
    </Dialog>
  );
}
