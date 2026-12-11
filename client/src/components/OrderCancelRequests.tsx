// **طلباتُ إلغاء أوامر التصنيع في «طلبات التصحيح»** (§4.gd التكملة — طلبُ المالك ٢٠٢٦-١٢-١١): الخبيرُ يطلب إلغاءَ أمرٍ بسببه والأمرُ قائم،
// فتظهر هنا للمسؤول بشارتها؛ والقرارُ (موافقة وإلغاء الأمر · رفض الطلب) في صفحة الأمر كما كان.
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { formatDate } from "@shared/digits";

interface OrderCancelRequestRow {
  workOrderId: number; patientId: number; patientName: string; patientCode: string | null; branchName: string | null;
  deviceLabel: string; stageLabel: string; expertName: string | null; requestedByName: string | null; requestedAt: string; note: string;
}

function Line({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="text-sm"><span className="text-muted-foreground">{k}: </span><span>{v}</span></div>;
}

export function OrderCancelRequestsSection() {
  const q = useQuery<OrderCancelRequestRow[]>({
    queryKey: ["/api/manufacturing/cancel-requests"],
    queryFn: async () => (await apiRequest("GET", "/api/manufacturing/cancel-requests")).json(),
  });
  const rows = q.data ?? [];
  return (
    <section id="order-cancel-requests" className="space-y-2 scroll-mt-20" data-testid="order-cancel-requests-section">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">طلبات إلغاء أوامر التصنيع</h2>
        {rows.length > 0 && <Badge className="bg-red-100 text-red-700 hover:bg-red-100" data-testid="order-cancel-requests-count">{rows.length}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        خبيرٌ طلب إلغاء أمر تصنيع، والأمر مستمرّ حتى تقرّر. افتح الأمر ثمّ «موافقة وإلغاء الأمر» أو «رفض الطلب».
      </p>
      {q.isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : q.isError ? (
        <p className="text-sm text-destructive">تعذّر تحميل طلبات الإلغاء</p>
      ) : rows.length === 0 ? (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="order-cancel-requests-empty">
          لا توجد طلباتُ إلغاءٍ معلَّقة.
        </p>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          {rows.map((r) => (
            <div key={r.workOrderId} className="rounded-lg border bg-white p-3 space-y-1" data-testid={`order-cancel-request-card-${r.workOrderId}`}>
              <div className="font-semibold text-red-700">طلب إلغاء أمر التصنيع رقم {r.workOrderId}</div>
              <Line k="المريض" v={<Link href={`/patients/${r.patientId}`} className="text-primary underline">{r.patientName}{r.patientCode ? ` — ${r.patientCode}` : ""}</Link>} />
              <Line k="الطرف" v={`${r.deviceLabel} · ${r.stageLabel}`} />
              <Line k="السبب" v={r.note} />
              <Line k="الخبير" v={r.expertName ?? "—"} />
              <Line k="طلبه" v={`${r.requestedByName ?? "—"}${r.branchName ? ` — ${r.branchName}` : ""} · ${formatDate(r.requestedAt)}`} />
              <div className="pt-1">
                <Link href={`/manufacturing/orders/${r.workOrderId}`}>
                  <Button size="sm" data-testid={`button-open-cancel-request-${r.workOrderId}`}>فتح الأمر للموافقة أو الرفض</Button>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
