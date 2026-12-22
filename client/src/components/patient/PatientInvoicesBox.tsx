// **فواتيرُ المريض في ملفّه** (طلبُ المالك ٢٠٢٦-١٢-٢٢، §4.ke التكملة ٣): كلُّ فاتورةٍ أُصدرت له، تُعرض وتُطبع من جديد متى شاء الموظّف.
//
// لا نسخةَ محفوظةً ثانية: الورقةُ تُبنى من الفاتورة نفسِها، فـ«المدفوع» فيها كما في الملفّ لحظةَ الطباعة. والقراءةُ بصلاحية «إدارة المحاسبة»
// وبفرع الجلسة كتبويب «الفواتير» — يفرضهما الخادم — ولا تظهر البطاقةُ لمريضٍ بلا فاتورة.
import { useQuery } from "@tanstack/react-query";
import { FileText, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDate, formatMoney } from "@shared/digits";
import { openPrintPage } from "@/components/intake/DeviceSheetsBox";

type Row = { id: number; invoiceNumber: string; invoiceDate: string; total: number; paidAmount: number | null; status: string | null };

export function PatientInvoicesBox({ patientId }: { patientId: number }) {
  const { data = [], isError } = useQuery<Row[]>({
    queryKey: ["/api/invoices", "patient", patientId],
    queryFn: async () => {
      const res = await fetch(`/api/invoices?patientId=${patientId}`, { credentials: "include" });
      if (!res.ok) throw new Error("failed");
      return res.json();
    },
  });
  if (isError) return <p className="text-xs text-red-600" data-testid="patient-invoices-error">تعذّر عرض فواتير المريض. حدّث الصفحة.</p>;
  if (data.length === 0) return null;
  return (
    <Card className="p-6 rounded-2xl shadow-sm border-border/60 space-y-3" data-testid="patient-invoices">
      <h3 className="font-bold text-lg flex items-center gap-2 text-primary"><FileText className="w-5 h-5" /> الفواتير</h3>
      {data.map((i) => {
        const rest = i.total - (i.paidAmount ?? 0);
        return (
          <div key={i.id} className="rounded-xl border p-3 space-y-2" data-testid={`patient-invoice-${i.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
              <span className="font-mono font-bold whitespace-nowrap" dir="ltr">{i.invoiceNumber}</span>
              <span className="text-muted-foreground whitespace-nowrap">{formatDate(i.invoiceDate)}</span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm">
              <span>المجموع: <b className="tabular-nums">{formatMoney(i.total)}</b></span>
              {i.status === "cancelled" ? <b className="text-muted-foreground">ملغاة</b>
                : rest > 0 ? <span className="text-red-600">المتبقي: <b className="tabular-nums">{formatMoney(rest)}</b></span>
                : <b className="text-emerald-600">مسدّدة</b>}
            </div>
            <Button variant="outline" size="sm" className="w-full gap-2" onClick={() => openPrintPage(`/invoice/print?id=${i.id}`)}
              data-testid={`button-open-patient-invoice-${i.id}`}>
              <Printer className="h-4 w-4" /> عرض وطباعة
            </Button>
          </div>
        );
      })}
    </Card>
  );
}
