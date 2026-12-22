// **فاتورةُ المريض المطبوعة** (§4.ke — طلبُ المالك ٢٠٢٦-١٢-٢٢) — `/invoice/print?id=`.
//
// كانت تُرسم بـjsPDF بخطّ «أميري» بلا شعارٍ ولا اسم مركزٍ ولا تفاصيل الجهاز، وحروفُها معكوسة («الإجملاي»). صارت ورقةَ A4 كأوراق المركز
// الأخرى: ترويسةُ المركز بشعار فرعه وهاتفيه، و«فاتورة إلى»، وتفاصيلُ الجهاز كما سُجّلت، وجدولُ البنود، ومربّعُ المجاميع، والمبلغُ بالكلمات.
// **عرضٌ محض**: المبالغُ كما هي في الفاتورة. والفاتورةُ لا تحمل رقمَ جهاز، فإن تعدّدت أجهزةُ المريض اختار الموظّفُ أعلى الصفحة.
import { useEffect, useLayoutEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { navigate } from "wouter/use-browser-location";
import { Button } from "@/components/ui/button";
import { usePrintAction } from "@/hooks/use-print-action";
import { apiRequest } from "@/lib/queryClient";
import { formatDateIraq } from "@/lib/utils";
import { formatNumber } from "@shared/digits";
import { intakeHeader } from "@shared/intake_sheet";
import { branchContactFor } from "@shared/patient_card";
import { patientPrintFileBase } from "@shared/print_file_name";
import { refundPrintFit } from "@shared/patient_refunds";
import { amountInArabicWords } from "@shared/reserve_withdrawals";
import type { InvoiceDevice } from "@shared/invoice_print";
import bionicLogo from "@/assets/intake/bionic.jpg";
import warithLogo from "@/assets/intake/warith.jpg";

interface InvoicePrintData {
  id: number; invoiceNumber: string; patientId: number; invoiceDate: string; dueDate: string | null;
  subtotal: number | null; discount: number | null; total: number; paidAmount: number | null; status: string | null; notes: string | null;
  branchName: string | null;
  items: { id: number; description: string; serviceType: string | null; quantity: number | null; unitPrice: number; total: number }[];
  patient: { name: string; phone: string | null; address: string | null; age: string | null; patientCode: string | null } | null;
  devices: InvoiceDevice[];
  suggestedDeviceIds: number[];
}

const SERVICE_LABELS: Record<string, string> = {
  prosthetic: "طرف صناعي", physiotherapy: "علاج طبيعي", medical_support: "مسند طبي", consultation: "استشارة", other: "أخرى",
};

const Money = ({ n, testid }: { n: number; testid?: string }) => (
  <span className="iv-money"><bdi dir="ltr" data-testid={testid}>{formatNumber(n)}</bdi> <small>د.ع</small></span>
);

/** ورقةٌ واحدة في طباعة المتصفّح — كاستمارة الاسترداد (§4.gi). */
function fitInvoiceForPrint() {
  document.querySelectorAll<HTMLElement>(".iv-page").forEach((el) => {
    el.style.setProperty("--iv-fit", String(refundPrintFit(el.scrollHeight, el.offsetWidth)));
  });
}

export default function InvoicePrint() {
  const id = Number(new URLSearchParams(window.location.search).get("id"));
  const q = useQuery<InvoicePrintData>({
    queryKey: ["/api/invoices", "print", id],
    enabled: Number.isInteger(id) && id > 0,
    queryFn: async () => (await apiRequest("GET", `/api/invoices/${id}`)).json(),
  });
  const inv = q.data;
  //  للموظّف وحده، لا يُطبع: في ملفّ المريض مالٌ لم يُحسب على فاتورة. ومَن لا يرى المدفوعات لا يصله (٤٠٣).
  const file = useQuery<{ availableCredit: number }>({
    queryKey: ["/api/patients", inv?.patientId, "financial-summary"],
    enabled: Boolean(inv?.patientId),
    retry: false,
    queryFn: async () => (await apiRequest("GET", `/api/patients/${inv!.patientId}/financial-summary`)).json(),
  });
  const uncounted = inv && inv.total - (inv.paidAmount ?? 0) > 0 ? file.data?.availableCredit ?? 0 : 0;
  //  ما اختاره الموظّف — و`null` ما لم يلمس شيئاً: المقترحُ من الخادم.
  const [picked, setPicked] = useState<number[] | null>(null);
  const shownIds = picked ?? inv?.suggestedDeviceIds ?? [];
  const devices = (inv?.devices ?? []).filter((d) => shownIds.includes(d.episodeId));
  //  كلُّ ما يُطبع يعيد صنعَ ملفّ الآيفون حين يتغيّر — المختارُ من الأجهزة ومبالغُ الفاتورة التي تُحدَّث والصفحةُ مفتوحة: `ready` يهبط لحظةً فيُهمَل القديم.
  const shownKey = JSON.stringify([shownIds, inv]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => { if (inv) setSettledKey(shownKey); }, [inv, shownKey]);

  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const fit = () => setZoom(Math.min(1, (window.innerWidth - 16) / ((210 * 96) / 25.4)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  useLayoutEffect(() => {
    fitInvoiceForPrint();
    void document.fonts?.ready.then(fitInvoiceForPrint);
    window.addEventListener("beforeprint", fitInvoiceForPrint);
    return () => window.removeEventListener("beforeprint", fitInvoiceForPrint);
  }, [inv, shownKey]);

  const printer = usePrintAction({
    ready: Boolean(inv) && settledKey === shownKey,
    collect: () => Array.from(document.querySelectorAll<HTMLElement>(".iv-page")),
    fileName: `${patientPrintFileBase({ name: inv?.patient?.name, title: "فاتورة", extra: inv?.invoiceNumber, fallback: `#${inv?.patientId ?? id}` })}.pdf`,
    titleFromFileName: true,
    fitOnePage: true,
  });
  const goBack = () => {
    if (window.opener && !window.opener.closed) { window.close(); return; }
    if (window.history.length > 1) window.history.back(); else navigate("/accounting");
  };

  const h = intakeHeader(inv?.branchName ?? null);
  const contact = branchContactFor(inv?.branchName);
  const discount = inv?.discount ?? 0;
  const items = !inv ? [] : inv.items.length ? inv.items
    : [{ id: 0, description: "الخدمة المقدّمة", serviceType: null, quantity: 1, unitPrice: inv.total, total: inv.total }];
  const words = inv ? amountInArabicWords(inv.total) : "";
  const choose = (inv?.devices.length ?? 0) > 0;

  return (
    <div dir="rtl" className="iv-root min-h-screen bg-slate-100">
      <style>{IV_CSS}</style>
      <div className="no-print sticky top-0 z-10 bg-white border-b px-3 pb-2 space-y-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }}>
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" className="h-9 gap-1" onClick={goBack} data-testid="button-invoice-back"><ArrowRight className="w-4 h-4" /> رجوع</Button>
          <Button size="sm" className="h-9 gap-1" onClick={printer.run} disabled={printer.disabled} data-testid="button-invoice-print">
            {printer.preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />} {printer.label}
          </Button>
        </div>
        {uncounted > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm leading-6" data-testid="invoice-uncounted-paid">
            <b>انتبه:</b> في ملفّ المريض <bdi dir="ltr" className="font-bold">{formatNumber(uncounted)}</bdi> د.ع مدفوعة لم تُحسب على أيّ فاتورة، فلا تظهر في «المدفوع» على هذه الورقة.
          </div>
        )}
        {choose && (
          <div className={`rounded-md border px-3 py-2 text-sm ${devices.length ? "bg-slate-50" : "bg-amber-50 border-amber-300"}`} data-testid="invoice-device-picker">
            <div className="font-bold mb-1">
              {devices.length ? "الجهاز الذي تُكتب تفاصيلُه في الفاتورة" : "اختر الجهاز الذي تخصّه هذه الفاتورة لتُكتب تفاصيلُه"}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {inv!.devices.map((d) => (
                <label key={d.episodeId} className="inline-flex items-center gap-2 min-h-8 cursor-pointer">
                  <input type="checkbox" className="w-4 h-4" checked={shownIds.includes(d.episodeId)} data-testid={`invoice-device-${d.episodeId}`}
                    onChange={(e) => setPicked(e.target.checked ? [...shownIds, d.episodeId] : shownIds.filter((x) => x !== d.episodeId))} />
                  <span>{d.title}{d.boughtAt ? <> — <bdi dir="ltr">{formatDateIraq(d.boughtAt)}</bdi></> : null}
                    {d.rows.length > 0 && <small className="block text-slate-500">{d.rows.slice(0, 4).map((r) => r.value).join("، ")}</small>}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
      {q.isLoading ? <p className="p-8 text-center text-muted-foreground">جارٍ التحميل…</p>
        : q.isError || !inv ? <p className="p-8 text-center text-destructive" data-testid="invoice-print-error">تعذّر فتح الفاتورة.</p>
        : (
          <div className="iv-pages" data-print-zoom style={{ zoom }}>
            <section className="iv-page" data-testid="invoice-page">
              <header className="iv-head">
                <img src={h.brand === "warith" ? warithLogo : bionicLogo} alt="" className="iv-logo" />
                <div className="iv-center">
                  <div className="n" data-testid="iv-center">{h.centerName}</div>
                  {h.city && <div className="c">{h.city}</div>}
                  {contact?.address && <div className="c">{contact.address}</div>}
                  {contact && contact.phones.length > 0 && (
                    <div className="c" data-testid="iv-phones">هاتف: {contact.phones.map((p, i) => <span key={p}>{i ? " · " : ""}<bdi dir="ltr">{p}</bdi></span>)}</div>
                  )}
                </div>
                <div className="iv-title"><div className="ar">فاتورة</div><div className="en" dir="ltr">INVOICE</div></div>
              </header>

              <div className="iv-meta">
                <div>
                  <h2>فاتورة إلى</h2>
                  <div className="who" data-testid="iv-patient">{inv.patient?.name || `#${inv.patientId}`}</div>
                  {inv.patient?.patientCode && <p>رقم الملف: <bdi dir="ltr">{inv.patient.patientCode}</bdi></p>}
                  {inv.patient?.phone && <p>الهاتف: <bdi dir="ltr">{inv.patient.phone}</bdi></p>}
                  {inv.patient?.address && <p>العنوان: {inv.patient.address}</p>}
                  {inv.patient?.age && <p>العمر: {inv.patient.age}</p>}
                </div>
                <dl>
                  <dt>رقم الفاتورة</dt><dd><bdi dir="ltr" data-testid="iv-number">{inv.invoiceNumber}</bdi></dd>
                  <dt>تاريخ الفاتورة</dt><dd><bdi dir="ltr">{formatDateIraq(inv.invoiceDate)}</bdi></dd>
                  {inv.dueDate && <><dt>تاريخ الاستحقاق</dt><dd><bdi dir="ltr">{formatDateIraq(inv.dueDate)}</bdi></dd></>}
                </dl>
              </div>

              {devices.map((d) => (
                <div className="iv-device" key={d.episodeId} data-testid={`iv-device-${d.episodeId}`}>
                  <h2>تفاصيل الجهاز: {d.title}</h2>
                  {d.rows.length > 0 && (
                    <table><tbody>
                      {d.rows.map((r) => <tr key={r.label}><th>{r.label}</th><td>{r.value}</td></tr>)}
                    </tbody></table>
                  )}
                </div>
              ))}

              <table className="iv-items" data-testid="iv-items">
                <thead><tr><th className="i">ت</th><th className="d">الوصف</th><th className="q">الكمية</th><th className="m">سعر الوحدة</th><th className="m">المبلغ</th></tr></thead>
                <tbody>
                  {items.map((it, i) => (
                    <tr key={it.id}>
                      <td className="i">{i + 1}</td>
                      <td className="d">{it.description || "—"}{it.serviceType && <small>{SERVICE_LABELS[it.serviceType] ?? it.serviceType}</small>}</td>
                      <td className="q">{it.quantity ?? 1}</td>
                      <td className="m"><bdi dir="ltr">{formatNumber(it.unitPrice)}</bdi></td>
                      <td className="m"><bdi dir="ltr">{formatNumber(it.total)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="iv-sum">
                <div className="iv-words">
                  {words && <><h2>المبلغ بالكلمات</h2><p data-testid="iv-words">{words} عراقي لا غير</p></>}
                </div>
                <div className="iv-totals" data-testid="iv-totals">
                  {discount > 0 && <>
                    <div><span>المجموع</span><Money n={inv.subtotal ?? inv.total} /></div>
                    <div><span>الخصم</span><Money n={-discount} /></div>
                  </>}
                  <div className="grand"><span>الإجمالي</span><Money n={inv.total} testid="iv-total" /></div>
                  <div><span>المدفوع</span><Money n={inv.paidAmount ?? 0} testid="iv-paid" /></div>
                  <div className="rest"><span>المتبقي</span><Money n={inv.total - (inv.paidAmount ?? 0)} testid="iv-remaining" /></div>
                </div>
              </div>

              {inv.notes?.trim() && <div className="iv-notes"><h2>ملاحظات</h2><p>{inv.notes.trim()}</p></div>}

              <div className="iv-sign">
                <div><span className="line" />توقيع المحاسب</div>
                <div><span className="line" />توقيع المريض / الجهة</div>
              </div>
            </section>
          </div>
        )}
    </div>
  );
}

const IV_CSS = `
@page { size: A4 portrait; margin: 0; }
.iv-pages { padding:12px 0 40px; }
.iv-page { width:210mm; min-height:294mm; box-sizing:border-box; padding:14mm 15mm 12mm; margin:0 auto 12px; background:#fff; box-shadow:0 1px 6px rgba(31,42,46,.18);
  display:flex; flex-direction:column; gap:7mm; font-family:'Tajawal',Arial,sans-serif; font-size:14px; line-height:1.6; color:#1f2937; overflow-wrap:anywhere; }
.iv-page h2 { font-family:inherit; font-size:12.5px; font-weight:700; color:#64748b; margin:0 0 1mm; }
.iv-page p { margin:0; }
.iv-head { display:grid; grid-template-columns:auto 1fr auto; align-items:center; gap:5mm; padding-bottom:5mm; border-bottom:2px solid #123a83; }
.iv-logo { height:24mm; width:auto; object-fit:contain; }
.iv-center .n { font-size:17px; font-weight:800; color:#123a83; line-height:1.45; }
.iv-center .c { font-size:12.5px; color:#475569; }
.iv-title { text-align:left; color:#123a83; line-height:1.25; }
.iv-title .ar { font-size:30px; font-weight:800; }
.iv-title .en { font-size:13px; font-weight:700; letter-spacing:2px; color:#64748b; }
.iv-meta { display:grid; grid-template-columns:1fr 78mm; gap:8mm; align-items:start; }
.iv-meta .who { font-size:18px; font-weight:800; color:#0f172a; }
.iv-meta dl { display:grid; grid-template-columns:auto 1fr; margin:0; border:1px solid #d5dde8; }
.iv-meta dt, .iv-meta dd { margin:0; padding:1.6mm 3mm; border-top:1px solid #d5dde8; }
.iv-meta dt:first-of-type, .iv-meta dd:first-of-type { border-top:0; }
.iv-meta dt { color:#475569; background:#f4f7fb; white-space:nowrap; }
.iv-meta dd { font-weight:700; text-align:left; }
.iv-device { border:1px solid #d5dde8; }
.iv-device h2 { margin:0; padding:1.8mm 3mm; font-size:14px; color:#123a83; background:#f4f7fb; }
.iv-device table { width:100%; border-collapse:collapse; }
.iv-device th, .iv-device td { padding:1.4mm 3mm; text-align:right; vertical-align:top; border-top:1px solid #e5eaf1; }
.iv-device th { width:46mm; font-weight:500; color:#475569; }
.iv-device td { font-weight:700; }
.iv-items { width:100%; border-collapse:collapse; table-layout:fixed; }
.iv-items th { padding:2.2mm 3mm; background:#123a83; color:#fff; font-weight:700; font-size:13.5px; text-align:right; }
.iv-items td { padding:2.6mm 3mm; border-bottom:1px solid #d5dde8; vertical-align:top; }
.iv-items .i { width:10mm; text-align:center; }
.iv-items .q { width:18mm; text-align:center; }
.iv-items .m { width:36mm; text-align:left; font-variant-numeric:tabular-nums; }
.iv-items td.d { font-weight:700; }
.iv-items td small { display:block; font-size:12px; font-weight:400; color:#64748b; }
.iv-sum { display:grid; grid-template-columns:1fr 84mm; gap:8mm; align-items:start; }
.iv-words p { font-weight:700; }
.iv-totals > div { display:flex; justify-content:space-between; align-items:baseline; gap:4mm; padding:1.8mm 3mm; border-bottom:1px solid #d5dde8; }
.iv-totals .grand { background:#123a83; color:#fff; border:0; padding:2.6mm 3mm; font-size:17px; font-weight:800; }
.iv-totals .rest { font-weight:800; }
.iv-money { white-space:nowrap; font-variant-numeric:tabular-nums; }
.iv-money small { font-size:.75em; }
.iv-notes p { white-space:pre-wrap; }
.iv-sign { margin-top:auto; padding-top:14mm; display:grid; grid-template-columns:1fr 1fr; gap:30mm; text-align:center; color:#475569; }
.iv-sign .line { display:block; border-top:1px solid #64748b; margin-bottom:1.5mm; }
@media print {
  .no-print { display:none !important; }
  .iv-root { background:#fff !important; }
  .iv-pages { padding:0; zoom:1 !important; }
  .iv-page { box-shadow:none; margin:0 auto; zoom:var(--iv-fit, 1); }
  * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}
`;
