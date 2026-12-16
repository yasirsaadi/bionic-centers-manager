import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useBranchSession } from "@/components/BranchGate";
import { Wrench, Loader2 } from "lucide-react";
import { STAGE_LABELS, STATUS_LABELS, SERVICE_TYPE_LABELS } from "@shared/manufacturing";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { onlyRoles } from "@shared/user_roles";
import { ExpertOptionLabel, ExpertCapNotice } from "@/components/manufacturing/ExpertCapNotice";

/** أمرٌ كما تُعيده `/api/manufacturing/patient/:id/orders` — الحقولُ التي تحتاجها البطاقة وحدها. */
interface OpenOrder {
  id: number;
  expertUserId: number;
  expertName: string | null;
  serviceType: string;
  purpose: string;
  status: string;
  currentStage: string;
  expectedDeliveryDate: string | null;
  active: boolean;
  adminVoidReversalId?: number | null;
  requestedItem?: string | null;
  /** أجزاءُ الطلب الإضافيّة (§4.ct). */
  extraComponents?: string[] | null;
  maintenanceComponent?: string | null;
  deviceSequence?: number | null;
}

/** ما يُصنَع — «صيانة الركبة» · «قالب» · «أطراف صناعية». */
function orderLabel(o: OpenOrder): string {
  if (o.purpose === "maintenance") {
    const word = (o as any).isFollowup === true ? "متابعة" : "صيانة";
    return o.maintenanceComponent
      ? `${word} ${requestedItemLabel(o.maintenanceComponent, o.serviceType as any)}` : word;
  }
  if (o.requestedItem) return requestedItemLabel(o.requestedItem, o.serviceType as any, o.extraComponents);
  return SERVICE_TYPE_LABELS[o.serviceType as keyof typeof SERVICE_TYPE_LABELS] ?? o.serviceType;
}

// Manufacturing data inside the patient EDIT page: the expert and expected
// delivery date live on the WORK ORDER (not the patient row), so the edit
// form never showed them. This card exposes both — expert reassignment (with
// a mandatory reason, same server rules: reception only before work starts)
// and delivery-date update (appends a history row).
//
// **كلُّ أمرٍ مفتوح بقسمه — لا «آخرُ أمرٍ أُنشئ»** (§4.ar البند ٢١، ٢٠٢٦-٠٩-٣٠): كانت البطاقةُ تقرأ آخرَ أمرٍ للمريض
// أيّاً كانت حالتُه، فصيانةٌ أُنجزت اليوم أو أمرٌ مكرَّرٌ أُلغي كان يُخفيها عن طرفٍ ما زال يُصنَع — ولا تغييرَ لخبيره
// ولا لموعده من هنا. وأمران مفتوحان معاً كان يظهر أحدثُهما وحده. فصارت تعرض كلَّ أمرٍ مفتوح (غيرِ منتهٍ ولا ملغى
// ولا مُبطَلٍ إدارياً) بقسمه ورقمه وما يُصنَع فيه، والمنتهي والملغى مكانُهما سجلُّ التصنيع في صفحة المريض.
export function ManufacturingEditCard({ patient }: {
  patient: { id: number; branchId: number; isAmputee?: boolean | null; isMedicalSupport?: boolean | null };
}) {
  const session = useBranchSession();
  const isExpertRole = onlyRoles(session, ["prosthetics_expert"]); // حصر (§4.ch)

  const { data: orders = [] } = useQuery<OpenOrder[]>({
    queryKey: [`/api/manufacturing/patient/${patient.id}/orders`],
    // Enabled for every non-expert viewer regardless of the patient's
    // case-type flag: the work order is the source of truth.
    enabled: !isExpertRole && !!patient.id,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/patient/${patient.id}/orders`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });
  const open = orders.filter((o) => o.active && !o.adminVoidReversalId);

  const { data: experts = [] } = useQuery<{ id: number; displayName: string }[]>({
    queryKey: ["/api/manufacturing/experts", patient.branchId],
    enabled: open.length > 0,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/experts?branchId=${patient.branchId}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  if (isExpertRole || open.length === 0) return null;

  return (
    <Card className="p-6 rounded-2xl border-primary/30 bg-primary/5 space-y-4">
      <h3 className="text-lg font-bold text-primary flex items-center gap-2">
        <Wrench className="w-5 h-5" />
        بيانات التصنيع
        {open.length > 1 && (
          <span className="text-xs font-normal text-muted-foreground">— {open.length} أوامر مفتوحة</span>
        )}
      </h3>
      {open.map((o) => (
        <OrderEditBlock key={o.id} order={o} patientId={patient.id} experts={experts} />
      ))}
    </Card>
  );
}

function OrderEditBlock({ order, patientId, experts }: {
  order: OpenOrder; patientId: number; experts: { id: number; displayName: string }[];
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const summary = order;

  const [newExpertId, setNewExpertId] = useState("");
  const [reason, setReason] = useState("");
  const [newDate, setNewDate] = useState("");
  const [dateReason, setDateReason] = useState("");

  // Pre-fill the date field with the current delivery date. An EMPTY controlled
  // <input type="date"> misbehaves on iOS Safari (the pick often doesn't stick),
  // and starting from the real value makes the change obvious and the save
  // button meaningful. Re-syncs whenever the server value changes.
  useEffect(() => {
    if (summary?.expectedDeliveryDate) setNewDate(summary.expectedDeliveryDate);
  }, [summary?.expectedDeliveryDate]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: [`/api/manufacturing/patient/${patientId}/summary`] });
    queryClient.invalidateQueries({ queryKey: [`/api/manufacturing/patient/${patientId}/orders`] });
    queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/notifications"] });
  };

  const reassign = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/manufacturing/orders/${summary!.id}/reassign`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ newExpertUserId: Number(newExpertId), reason }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "تعذّر التحويل"); }
      return res.json();
    },
    onSuccess: () => { invalidate(); setNewExpertId(""); setReason(""); toast({ title: "تم تغيير الخبير" }); },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  const updateDate = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/manufacturing/orders/${summary!.id}/delivery-date`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ expectedDeliveryDate: newDate, reason: dateReason.trim() || undefined }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "تعذّر تعديل الموعد"); }
      return res.json();
    },
    // Do NOT clear the field on success — keep the saved date visible so the
    // change is obvious (clearing it read as "nothing happened").
    onSuccess: () => { invalidate(); setDateReason(""); toast({ title: "تم تغيير موعد التسليم وتسجيل السبب" }); },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  // Only meaningful to save when the picked date differs from the stored one.
  const dateChanged = !!newDate && newDate !== (summary!.expectedDeliveryDate ?? "");

  return (
    <div className="space-y-3 rounded-xl border border-primary/20 bg-white/60 p-3" data-testid={`edit-order-${order.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{orderLabel(order)}</span>
        {order.deviceSequence != null && (
          <span className="text-xs text-muted-foreground">جهاز #{order.deviceSequence}</span>
        )}
        <span className="text-xs font-mono text-muted-foreground">أمر #{order.id}</span>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
        <div><div className="text-xs text-muted-foreground">الخبير الحالي</div><div className="font-semibold">{summary!.expertName ?? "—"}</div></div>
        <div><div className="text-xs text-muted-foreground">المرحلة</div><div>{STAGE_LABELS[summary!.currentStage] ?? summary!.currentStage}</div></div>
        <div><div className="text-xs text-muted-foreground">الحالة</div><div>{STATUS_LABELS[summary!.status] ?? summary!.status}</div></div>
        <div><div className="text-xs text-muted-foreground">موعد التسليم الحالي</div><div className="font-semibold">{summary!.expectedDeliveryDate ?? "—"}</div></div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Change expert */}
        <div className="bg-white border rounded-lg p-3 space-y-2">
          <label className="text-sm font-semibold">تغيير الخبير المسؤول</label>
          <Select value={newExpertId} onValueChange={setNewExpertId}>
            <SelectTrigger data-testid={`select-edit-expert-${order.id}`}><SelectValue placeholder="اختر الخبير الجديد" /></SelectTrigger>
            <SelectContent>
              {experts.filter((e) => e.id !== summary!.expertUserId).map((e) => (
                <SelectItem key={e.id} value={String(e.id)}><ExpertOptionLabel expert={e} /></SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ExpertCapNotice experts={experts as any} selectedId={newExpertId} />
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="سبب التحويل (إلزامي)" />
          <Button type="button" size="sm" className="w-full" disabled={!newExpertId || !reason.trim() || reassign.isPending}
            onClick={() => reassign.mutate()} data-testid={`button-edit-reassign-${order.id}`}>
            {reassign.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "تحويل"}
          </Button>
          <p className="text-[11px] text-muted-foreground">للاستقبال: التحويل متاح قبل بدء الخبير العمل فقط؛ بعده يحوّل المدير أو المسؤول.</p>
        </div>

        {/* Change expected delivery date — reason mandatory when a date exists */}
        <div className="bg-white border rounded-lg p-3 space-y-2">
          <label className="text-sm font-semibold">تغيير موعد التسليم المتوقع</label>
          <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} data-testid={`input-edit-delivery-${order.id}`} />
          {summary!.expectedDeliveryDate && (
            <Input
              value={dateReason}
              onChange={(e) => setDateReason(e.target.value)}
              placeholder="سبب التغيير (إلزامي) — مثال: تأخّر المورّد"
              data-testid={`input-edit-delivery-reason-${order.id}`}
            />
          )}
          <Button type="button" size="sm" className="w-full"
            disabled={!dateChanged || (!!summary!.expectedDeliveryDate && !dateReason.trim()) || updateDate.isPending}
            onClick={() => updateDate.mutate()} data-testid={`button-edit-delivery-${order.id}`}>
            {updateDate.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : dateChanged ? "حفظ الموعد الجديد" : "اختر تاريخاً مختلفاً"}
          </Button>
          <p className="text-[11px] text-muted-foreground">يُسجَّل التغيير وسببه في الخط الزمني وملف المريض، وتُحدَّث التنبيهات عليه.</p>
        </div>
      </div>
    </div>
  );
}
