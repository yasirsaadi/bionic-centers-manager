// **«إعادة قالب» في «سبب الحضور»** (§4.jq — طلبُ موظّفي الاستعلامات عبر المالك، ٢٠٢٦-١٢-١٠).
// الموظّفُ يختار الطرف (أمرَ التصنيع الذي لم يُسلَّم) ويكتب سبباً واحداً ويختار الخبير ⟵ طلبٌ ينتظر المسؤول. **لا يصل الخبيرَ شيءٌ قبل
// الاعتماد**، وعند الاعتماد يُلغى القالبُ الحاليّ داخل الأمر ويصل الخبيرَ التنبيه. بلا مالٍ إطلاقاً.
// ملفٌّ مستقلٌّ كي يبقى `PatientServiceLauncher` بلا شبكةٍ ولا `useMutation` — كـ`MoldReturnPieces`.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, invalidatePatientData } from "@/lib/queryClient";
import { STAGE_LABELS } from "@shared/manufacturing";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import {
  SOCKET_REMAKE_HINT, SOCKET_REMAKE_LABEL, SOCKET_REMAKE_REASON_MIN, socketRemakeOrders,
} from "@shared/socket_remake";

export interface RemakeOrder {
  id: number; serviceType: string; purpose: string; status: string; currentStage: string; branchId?: number | null;
  expertUserId: number; expertName: string | null; adminVoidReversalId?: number | null;
  requestedItem?: string | null; extraComponents?: unknown; deviceSequence?: number | null;
}

const ordersKey = (patientId: number) => [`/api/manufacturing/patient/${patientId}/orders`];
const pendingKey = (patientId: number) => [`/api/socket-remakes/patient/${patientId}/pending`];

/** أوامرُ المريض التي يُطلب عليها «إعادة قالب» — المفتاحُ نفسُه الذي تقرؤه بطاقةُ التصنيع، فلا طلبَ ثانٍ. */
export function useSocketRemakeOrders(patientId: number, enabled = true): RemakeOrder[] {
  const q = useQuery<RemakeOrder[]>({ queryKey: ordersKey(patientId), enabled });
  return socketRemakeOrders(q.data);
}

export function remakeOrderLabel(o: RemakeOrder): string {
  const item = requestedItemLabel(o.requestedItem ?? null, "prosthetic", o.extraComponents);
  const seq = o.deviceSequence && o.deviceSequence > 1 ? ` — الجهاز ${o.deviceSequence}` : "";
  return `${item}${seq} · أمر رقم ${o.id} · ${STAGE_LABELS[o.currentStage] ?? o.currentStage}`;
}

/** **الخيارُ في «سبب الحضور»** — زرٌّ واحد لقسم الأطراف ما دام فيه طرفٌ لم يُسلَّم. */
export function SocketRemakeRoutingChoice({ onChoose }: { onChoose: () => void }) {
  return (
    <button type="button" onClick={onChoose} data-testid="reception-routing-prosthetic-socket_remake"
      className="w-full text-right rounded-lg border-2 border-violet-400 bg-violet-50 px-3 py-2.5 transition-colors hover:bg-violet-100">
      <div className="text-sm font-semibold text-violet-900">{SOCKET_REMAKE_LABEL}</div>
      <div className="text-[11px] text-violet-800/80 mt-0.5">{SOCKET_REMAKE_HINT}</div>
    </button>
  );
}

/** **نافذةُ الطلب** — الطرف، والسببُ الواحد الإلزاميّ، والخبير (الحاليُّ أو غيرُه)، ثمّ «إرسال للاعتماد». */
export function SocketRemakeDialog({ open, orders, patientId, onClose }: {
  open: boolean; orders: RemakeOrder[]; patientId: number; onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [orderId, setOrderId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [expertId, setExpertId] = useState<number | null>(null);
  useEffect(() => {
    if (open) { setOrderId(orders.length === 1 ? orders[0].id : null); setReason(""); setExpertId(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const order = orders.find((o) => o.id === orderId) ?? null;
  //  يتبع الأمرَ المختار وكلَّ فتحٍ للنافذة — فإعادةُ فتحها على الأمر نفسِه لا تترك الخبيرَ فارغاً والزرَّ معطّلاً.
  useEffect(() => { if (open) setExpertId(order ? order.expertUserId : null); }, [open, order?.id]);

  const pending = useQuery<{ workOrderId: number; requestedByName: string | null }[]>({ queryKey: pendingKey(patientId), enabled: open });
  const pendingOnOrder = order ? (pending.data ?? []).find((p) => p.workOrderId === order.id) : undefined;

  const experts = useQuery<{ id: number; displayName: string }[]>({
    queryKey: ["/api/manufacturing/experts", "socket-remake", order?.id ?? 0, order?.branchId ?? 0],
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/experts?orderId=${order!.id}&branchId=${order!.branchId ?? ""}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open && order !== null,
  });
  const expertOptions = (() => {
    const list = experts.data ?? [];
    //  الخبيرُ الحاليّ يبقى خياراً ولو لم يعد في قائمة الفرع — الخادمُ يقرّر عند الحفظ.
    if (order && !list.some((e) => e.id === order.expertUserId)) {
      return [{ id: order.expertUserId, displayName: order.expertName ?? `#${order.expertUserId}` }, ...list];
    }
    return list;
  })();

  const m = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", `/api/manufacturing/orders/${order!.id}/socket-remake`, { reason: reason.trim(), expertUserId: expertId })).json(),
    onSuccess: () => {
      toast({ title: "أُرسل الطلب", description: "ينتظر اعتماد المسؤول — ولا يصل الخبيرَ شيءٌ قبله" });
      qc.invalidateQueries({ queryKey: ordersKey(patientId) });
      qc.invalidateQueries({ queryKey: pendingKey(patientId) });
      qc.invalidateQueries({ queryKey: ["/api/socket-remakes"] });
      invalidatePatientData(qc, patientId);
      onClose();
    },
    onError: (e: any) => toast({ title: "خطأ", description: e?.message ?? "تعذّر الإرسال", variant: "destructive" }),
  });
  const reasonOk = reason.trim().length >= SOCKET_REMAKE_REASON_MIN;
  const canSend = !!order && reasonOk && expertId !== null && !pendingOnOrder && !m.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>طلب {SOCKET_REMAKE_LABEL}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium">أيّ قالب؟</label>
            <div className="mt-1 space-y-1.5">
              {orders.map((o) => (
                <button key={o.id} type="button" onClick={() => setOrderId(o.id)}
                  data-testid={`socket-remake-order-${o.id}`}
                  className={`w-full text-right rounded-lg border-2 px-3 py-2 text-sm ${orderId === o.id ? "border-violet-500 bg-violet-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
                  {orderId === o.id ? "◉" : "○"} {remakeOrderLabel(o)}
                  <div className="text-[11px] text-muted-foreground">الخبير الحالي: {o.expertName ?? "—"}</div>
                </button>
              ))}
            </div>
          </div>
          {order && pendingOnOrder && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="socket-remake-already-pending">
              على هذا الأمر طلبُ إعادة قالب ينتظر اعتماد المسؤول{pendingOnOrder.requestedByName ? ` (طلبه ${pendingOnOrder.requestedByName})` : ""}.
            </div>
          )}
          {order && !pendingOnOrder && (
            <div className="rounded-lg border-[1.5px] border-red-400 bg-red-50 px-3 py-2 text-sm text-red-800" data-testid="socket-remake-cancel-warning">
              ⚠ القالب الحالي (أمر رقم {order.id}) سيُلغى بعد أن يعتمد المسؤول إعادة القالب، ويُعاد مجّاناً بلا أيّ مبلغ.
            </div>
          )}
          <div>
            <label className="text-sm font-medium">السبب (إلزامي)</label>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 bg-white"
              placeholder="مثال: القالب لا يناسب — ألم وضغط بعد نقصان حجم الجذع" data-testid="input-socket-remake-reason" />
          </div>
          <div>
            <label className="text-sm font-medium">الخبير</label>
            <select className="mt-1 w-full rounded-md border border-input bg-white px-3 py-2 text-sm" disabled={!order}
              value={expertId ?? ""} onChange={(e) => setExpertId(e.target.value ? Number(e.target.value) : null)}
              data-testid="select-socket-remake-expert">
              {!order && <option value="">اختر القالب أوّلاً</option>}
              {expertOptions.map((e) => (
                <option key={e.id} value={e.id}>{e.displayName}{order && e.id === order.expertUserId ? " (الخبير الحالي)" : ""}</option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground mt-1">يمكن اختيار خبيرٍ آخر غير الحالي.</p>
          </div>
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            لا يصل شيءٌ للخبير الآن — الطلب ينتظر اعتماد المسؤول.
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button data-testid="button-send-socket-remake" disabled={!canSend} onClick={() => m.mutate()}>
            {m.isPending ? "جارٍ الإرسال…" : "إرسال للاعتماد"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
