// **تطبيقُ المريض في ملفّه عند الموظّف** (بوابةُ المريض — قراراتُ المالك ٢٠٢٦-١٢-٠٣، البنود ٢ و٣ و٩):
//   • «كود دخول التطبيق» — خمسةُ أرقام يقرؤها الاستقبالُ للمريض، و«كود جديد»؛ للمريض المؤهَّل (اشترى) وحده، وغيرُه «يُفعَّل بعد الشراء».
//   • أجهزةُ المريض الداخلةُ الآن، و«إخراج» جهازٍ ضاع أو بِيع.
//   • المواعيد: «تحديد موعد» وقائمتُها بأزرار الحالة — للاستقبال ومدير الفرع والمسؤول وحدهم.
// الحارسُ في الخادم (حارسُ بطاقة المريض للقسمين الأوّلين، وحارسُ المواعيد للثالث) — وما يُردّ هنا لا يُعرض.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Pencil, KeyRound, Loader2, LogOut, RefreshCw, Smartphone, BellRing, CalendarClock, CalendarRange, Link2, Copy, QrCode, Send } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { normalizePhone } from "@shared/phone";
import { absoluteUrl } from "@/components/PortalInviteNotice";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { PORTAL_NOT_ELIGIBLE_TEXT, portalLoginDetailsText } from "@shared/patient_portal";
import { SessionSeriesDialog, useSeriesOptions, canRescheduleSeries } from "@/components/appointments/SessionSeriesDialog";
import {
  AppointmentActions, AppointmentDialog, AppointmentStatusBadge, mayManageAppointmentsClient, type StaffAppointment,
} from "@/components/appointments/AppointmentDialog";
import { AppointmentReminderBadge, AppointmentReminderButton, PatientReminderSettingsDialog } from "@/components/appointments/ReminderSettingsDialog";

export interface PortalInfo {
  eligible: boolean; portalCode: string | null; url: string; name: string | null; phone: string | null;
  devices: { id: number; label: string | null; createdAt: string; lastUsedAt: string; push: boolean }[];
  activeDevices: number;
}

export const portalInfoKey = (patientId: number) => ["/api/patients", patientId, "portal"];

export function usePortalInfo(patientId: number | null, enabled = true) {
  return useQuery<PortalInfo | null>({
    queryKey: portalInfoKey(patientId ?? 0),
    enabled: enabled && !!patientId,
    retry: false,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/portal`, { credentials: "include" });
      if (!r.ok) return null;
      return r.json();
    },
  });
}

const shortDate = (iso: string) => {
  const b = new Date(new Date(iso).getTime() + 3 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(b.getUTCDate())}/${p(b.getUTCMonth() + 1)}/${b.getUTCFullYear()}`;
};

async function post(url: string): Promise<any> {
  const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" });
  let d: any = null;
  try { d = await r.json(); } catch { /* */ }
  if (!r.ok) throw new Error(d?.message || "تعذّر الحفظ");
  return d;
}

/** الكودُ أرقاماً كبيرةً متباعدة — يُقرأ للمريض بصوتٍ عالٍ. */
export function PortalCodeDigits({ code, size = "md" }: { code: string; size?: "md" | "lg" }) {
  return (
    <span className="inline-flex gap-1" dir="ltr" data-testid="portal-code-digits">
      {code.split("").map((d, i) => (
        <span key={i} className={`grid place-items-center rounded-lg bg-white border border-teal-200 font-extrabold text-teal-900 ${size === "lg" ? "w-11 h-12 text-2xl" : "w-8 h-9 text-lg"}`}>{d}</span>
      ))}
    </span>
  );
}

/** **رابطُ التطبيق في الملفّ** (سؤالُ المالك ٢٠٢٦-١٢-٠٣: «إن كنتُ مريضاً بلا باركود فكيف أدخل؟»): الرابطُ مكتوباً يُنسخ أو يُرسَل إلى
 *  هاتف المريض بواتساب، ورمزُه عند الطلب — فيفتحه المريضُ في متصفّحه فتظهر صفحةُ الاسم والهاتف والكود. والكودُ لا يُرسَل معه أبداً. */
/** **نسخُ بيانات الدخول أو إرسالُها بواتساب** — الاسمُ والرقمُ والكود مرتّبةً كصفحة الدخول (طلبُ المالك ٢٠٢٦-١٢-٠٣، §4.id التكملة ٧). */
function PortalLoginDetailsRow({ url, name, phone, code }: { url: string; name: string; phone: string | null; code: string }) {
  const { toast } = useToast();
  const e164 = phone ? normalizePhone(phone).e164 : null;
  const text = portalLoginDetailsText({ url, name, phone: phone ?? "", code });
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast({ title: "نُسخت بيانات الدخول", description: "الاسم ثمّ رقم الهاتف ثمّ الكود." }); }
    catch { toast({ title: "لم تُنسخ — انسخها يدوياً", description: text }); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm w-full" data-testid="portal-login-details">
      <KeyRound className="w-4 h-4 text-teal-700 shrink-0" />
      <span className="font-semibold text-slate-800 whitespace-nowrap">بيانات الدخول (الاسم · الرقم · الكود):</span>
      <Button size="sm" variant="outline" className="h-8 gap-1" onClick={copy} data-testid="portal-details-copy"><Copy className="w-3.5 h-3.5" />نسخ بيانات الدخول</Button>
      {e164 && (
        <Button size="sm" variant="outline" className="h-8 gap-1 text-emerald-700 border-emerald-200" asChild>
          <a href={`https://wa.me/${e164.replace(/\D+/g, "")}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" data-testid="portal-details-whatsapp">
            <Send className="w-3.5 h-3.5" />إرسال بيانات الدخول بواتساب
          </a>
        </Button>
      )}
    </div>
  );
}

function PortalLinkRow({ url, phone }: { url: string; phone: string | null }) {
  const { toast } = useToast();
  const [qr, setQr] = useState(false);
  const e164 = phone ? normalizePhone(phone).e164 : null;
  const text = `تطبيق المريض — مراكز د. ياسر\n${url}\nافتح الرابط وادخل باسمك ورقم هاتفك المسجّل والكود الذي يعطيك إيّاه الاستقبال، ثمّ «إضافة إلى الشاشة الرئيسية».`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toast({ title: "نُسخ الرابط" }); }
    catch { toast({ title: "لم يُنسخ — انسخه يدوياً", description: url }); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm w-full" data-testid="portal-link-row">
      <Link2 className="w-4 h-4 text-teal-700 shrink-0" />
      <span className="font-semibold text-slate-800 whitespace-nowrap">رابط التطبيق:</span>
      <span className="font-semibold text-teal-800 break-all" dir="ltr" data-testid="portal-link-url">{url}</span>
      <Button size="sm" variant="outline" className="h-8 gap-1" onClick={copy} data-testid="portal-link-copy"><Copy className="w-3.5 h-3.5" />نسخ</Button>
      {e164 && (
        <Button size="sm" variant="outline" className="h-8 gap-1 text-emerald-700 border-emerald-200" asChild>
          <a href={`https://wa.me/${e164.replace(/\D+/g, "")}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" data-testid="portal-link-whatsapp">
            <Send className="w-3.5 h-3.5" />إرسال بواتساب
          </a>
        </Button>
      )}
      <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => setQr((v) => !v)} data-testid="portal-link-qr-toggle"><QrCode className="w-3.5 h-3.5" />{qr ? "إخفاء الرمز" : "الرمز"}</Button>
      {qr && <div className="w-full"><div className="inline-block rounded-lg bg-white p-2 border" data-testid="portal-link-qr"><QRCodeSVG value={url} size={128} /></div></div>}
    </div>
  );
}

export function PatientPortalPanel({ patientId, patientName }: { patientId: number; patientName: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const session = useBranchSession();
  const canAppoint = mayManageAppointmentsClient(session);
  const info = usePortalInfo(patientId);
  const appts = useQuery<{ appointments: StaffAppointment[] }>({
    queryKey: ["/api/patients", patientId, "appointments"],
    enabled: canAppoint,
    retry: false,
    queryFn: async () => {
      const r = await fetch(`/api/patients/${patientId}/appointments`, { credentials: "include" });
      if (!r.ok) return { appointments: [] };
      return r.json();
    },
  });
  const [dialog, setDialog] = useState<{ open: boolean; existing: StaffAppointment | null }>({ open: false, existing: null });
  //  «ترتيب مواعيد الجلسات» لمريض العلاج الطبيعيّ (مواعيدُ البكج).
  const series = useSeriesOptions(patientId, canAppoint);
  const [seriesOpen, setSeriesOpen] = useState<false | "new" | "reschedule">(false);
  //  مواعيدُ البكج كثيرة: الخمسةُ القادمة ثمّ «عرض كلّ المواعيد».
  const [showAllAppts, setShowAllAppts] = useState(false);
  //  «إعدادات التذكير» (§4.iu): عددُ تذكيرات مواعيده ووقتُها وتاريخُها، أو لا تذكير.
  const [remindersOpen, setRemindersOpen] = useState(false);

  const rotate = useMutation({
    mutationFn: () => post(`/api/patients/${patientId}/portal/code`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: portalInfoKey(patientId) }); toast({ title: "صدر كودٌ جديد", description: "الكودُ القديم لا يعمل بعد الآن." }); },
    onError: (e: any) => toast({ title: "لم يصدر كودٌ جديد", description: e?.message, variant: "destructive" }),
  });
  const revoke = useMutation({
    mutationFn: (deviceId: number) => post(`/api/patients/${patientId}/portal/devices/${deviceId}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: portalInfoKey(patientId) }); toast({ title: "أُخرج الجهاز", description: "يحتاج كوداً جديداً ليدخل منه ثانيةً." }); },
    onError: (e: any) => toast({ title: "لم يُخرج الجهاز", description: e?.message, variant: "destructive" }),
  });

  const data = info.data;
  if (!data && !canAppoint) return null;
  const now = Date.now();
  const list = appts.data?.appointments ?? [];
  const upcoming = list.filter((a) => a.status === "scheduled" && new Date(a.scheduledAt).getTime() >= now - 3600_000)
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const rest = list.filter((a) => !upcoming.includes(a)).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)).slice(0, 5);

  return (
    <div className="rounded-xl border border-teal-100 bg-teal-50/40 p-3 space-y-3 print:hidden" data-testid="patient-portal-panel">
      {data && (data.eligible && data.portalCode ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-2" data-testid="portal-code-box">
            <KeyRound className="w-4 h-4 text-teal-700" />
            <span className="text-sm font-semibold text-slate-800 whitespace-nowrap">كود دخول التطبيق:</span>
            <PortalCodeDigits code={data.portalCode} />
            <Button size="sm" variant="outline" className="h-8 gap-1" disabled={rotate.isPending} onClick={() => rotate.mutate()} data-testid="portal-code-rotate">
              {rotate.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}كود جديد
            </Button>
          </div>
          <PortalLinkRow url={absoluteUrl(data.url)} phone={data.phone} />
          <PortalLoginDetailsRow url={absoluteUrl(data.url)} name={patientName} phone={data.phone} code={data.portalCode} />
          <div className="flex items-center gap-2 text-sm text-slate-700 min-w-0" data-testid="portal-devices">
            <Smartphone className="w-4 h-4 text-teal-700 shrink-0" />
            {data.devices.length === 0 ? <span className="text-muted-foreground">لم يدخل التطبيقَ من أيّ هاتف بعد</span> : (
              <span className="flex flex-wrap items-center gap-1.5">
                {data.devices.map((d, i) => (
                  <span key={d.id} className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-200 px-2 py-1 text-xs" data-testid={`portal-device-${d.id}`}>
                    <span className="font-semibold">{d.label || `هاتف ${i + 1}`}</span>
                    <span className="text-muted-foreground">آخر استعمال {shortDate(d.lastUsedAt)}</span>
                    {d.push && <BellRing className="w-3 h-3 text-emerald-600" aria-label="الإشعارات مفعّلة" />}
                    <button className="inline-flex items-center gap-0.5 text-red-700 hover:underline disabled:opacity-50" disabled={revoke.isPending}
                      onClick={() => { if (window.confirm("إخراج هذا الهاتف من تطبيق المريض؟ يحتاج كوداً جديداً ليدخل ثانيةً.")) revoke.mutate(d.id); }}
                      data-testid={`portal-device-revoke-${d.id}`}><LogOut className="w-3 h-3" />إخراج</button>
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="portal-not-eligible">
          <KeyRound className="w-4 h-4" /> تطبيق المريض: {PORTAL_NOT_ELIGIBLE_TEXT}
        </div>
      ))}

      {/*  **المواعيدُ لمن اشترى** (ملاحظةُ المالك ٢٠٢٦-١٢-٠٣: «مريضٌ عاين ولم يشترِ — ماذا يفعل زرُّ جدولة المواعيد بصفحته؟»): بأهليّة تطبيق المريض
          نفسِها (`eligible`)، والخادمُ يردّ الإنشاءَ لغيره؛ وما حُجز قبلُ يبقى ظاهراً بأزراره. */}
      {canAppoint && (data?.eligible || list.length > 0) && (
        <div className="space-y-2" data-testid="patient-appointments">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800"><CalendarClock className="w-4 h-4 text-teal-700" />المواعيد</span>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="h-8 gap-1.5 text-violet-800 border-violet-200" onClick={() => setRemindersOpen(true)} data-testid="button-reminder-settings">
                <BellRing className="w-3.5 h-3.5" />إعدادات التذكير
              </Button>
            {data?.eligible && <>
              {series.data && !series.data.caseClosed && (
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-teal-800 border-teal-200" onClick={() => setSeriesOpen("new")} data-testid="button-series-appointments">
                  <CalendarRange className="w-3.5 h-3.5" />ترتيب مواعيد الجلسات
                  {series.data.toSchedule.paid + series.data.toSchedule.gift > 0 && (
                    <span className="rounded-full bg-teal-700 text-white text-[10px] px-1.5">{series.data.toSchedule.paid + series.data.toSchedule.gift}</span>
                  )}
                </Button>
              )}
              <Button size="sm" className="h-8 gap-1.5" onClick={() => setDialog({ open: true, existing: null })} data-testid="button-new-appointment">
                <CalendarPlus className="w-3.5 h-3.5" />تحديد موعد
              </Button>
            </>}
            </div>
          </div>
          {upcoming.length === 0 && rest.length === 0 && <p className="text-xs text-muted-foreground">لا مواعيد.</p>}
          {(showAllAppts ? [...upcoming, ...rest] : [...upcoming.slice(0, 5), ...(upcoming.length > 5 ? [] : rest)]).map((a) => (
            <div key={a.id} className="rounded-lg bg-white border border-slate-200 px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid={`patient-appt-${a.id}`}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-sm">{a.title}</span>
                  <AppointmentStatusBadge a={a} />
                  <AppointmentReminderBadge a={a} />
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {a.weekday} <span dir="ltr">{a.day}</span> — {a.time12} · {a.branchName} · {a.departmentLabel}
                  {a.statusReason ? ` · السبب: ${a.statusReason}` : ""}
                </div>
                {a.patientNote && <div className="text-xs text-slate-600 mt-0.5">ملاحظة للمريض: {a.patientNote}</div>}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <AppointmentActions a={a} onEdit={(x) => setDialog({ open: true, existing: x })} />
                <AppointmentReminderButton a={a} />
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {!showAllAppts && upcoming.length > 5 && (
              <button type="button" className="text-sm font-semibold text-teal-700 hover:underline" onClick={() => setShowAllAppts(true)} data-testid="appts-show-all">
                عرض كلّ المواعيد ({upcoming.length + rest.length})
              </button>
            )}
            {/* «تعديل ترتيب المواعيد» (طلبُ المالك ٢٠٢٦-١٢-٠٣): جلساتُ البكج القادمة يُعاد ترتيبُها كلُّها — بدايةً ونمطاً وساعة. */}
            {data?.eligible && canRescheduleSeries(series.data) && (
              <Button size="sm" variant="outline" className="h-8 gap-1.5 text-teal-800 border-teal-200" onClick={() => setSeriesOpen("reschedule")} data-testid="button-series-reschedule">
                <Pencil className="w-3.5 h-3.5" />تعديل ترتيب المواعيد ({series.data!.queuedItems.length})
              </Button>
            )}
          </div>
          {remindersOpen && <PatientReminderSettingsDialog open onOpenChange={setRemindersOpen} patientId={patientId} patientName={patientName} />}
          {seriesOpen && <SessionSeriesDialog open onOpenChange={(v) => { if (!v) setSeriesOpen(false); }} mode={seriesOpen} patientId={patientId} patientName={patientName} />}
          <AppointmentDialog open={dialog.open} onOpenChange={(v) => setDialog((d) => ({ ...d, open: v }))}
            patientId={patientId} patientName={patientName} existing={dialog.existing} />
        </div>
      )}
    </div>
  );
}
