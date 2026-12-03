import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Wrench, CheckCircle2, Clock } from "lucide-react";
import { useBranchSession } from "@/components/BranchGate";
import { AdministrativeReversalDialog } from "@/components/AdministrativeReversalDialog";
import { ADMIN_VOID_BADGE } from "@shared/administrative_reversal";
import { STAGE_LABELS, STATUS_LABELS, SERVICE_TYPE_LABELS, FINAL_RESULT_LABELS } from "@shared/manufacturing";
import { deviceOrdinalLabel } from "@shared/device_label";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { formatDateTimeIraq } from "@/lib/utils";
import { hasRole, onlyRoles } from "@shared/user_roles";

interface OrderRow {
  id: number;
  expertName: string | null;
  serviceType: string;
  purpose?: string;
  status: string;
  currentStage: string;
  startedAt: string | null;
  expectedDeliveryDate: string | null;
  completedAt: string | null;
  createdAt: string | null;
  createdByName?: string | null;
  finalResult: string | null;
  active: boolean;
  adminVoidReversalId?: number | null;
  dateChanges?: { note: string; byName: string | null; at: string | null }[];
  //  هويّةُ الجهاز — للجميع.
  deviceEpisodeId?: number | null;
  deviceSequence?: number | null;
  requestedItem?: string | null;
  /** أجزاءُ الطلب الإضافيّة (§4.ct). */
  extraComponents?: string[] | null;
  //  والمالُ — **يصل فقط لمن يملك عرضَ الدفعات**، والخادمُ يحذف الحقول
  //  حذفاً لا يصفّرها. فـ`undefined` هنا تعني «محجوب»، لا «صفر».
  agreedCost?: number | null;
  paidOnDevice?: number | null;
  maintenanceFinalPrice?: number | null;
  maintenanceOriginalPrice?: number | null;
  maintenanceUnderWarranty?: boolean | null;
}

const iqd = (n: number) => `${n.toLocaleString("en-US")} د.ع`;

// Full manufacturing HISTORY on the patient page for authorized NON-expert
// users (reception / branch manager / admin). Each work order is its own
// episode — a returning patient can have several over time, each with its own
// expert and service type (e.g. عناد built the limb, أيوب did a maintenance
// mold a month later). Experts never open the general patient page — they use
// the order page — and the server blocks this endpoint for them.
export function PatientWorkOrderCard({ patientId }: { patientId: number }) {
  const session = useBranchSession();
  const isExpert = onlyRoles(session, ["prosthetics_expert"]); // حصر: خبيرٌ لا دورَ له غيره (§4.ch)
  //  ══ **مخرجُ الخطأ حيث يُرى الخطأ** (ترحيل ٠٦٤) ═══════════════════════
  //  «بدأتُ التصنيع بالخطأ» يقولها الموظّفُ لمديره، والمديرُ يقرأ الأمرَ
  //  هنا — فالزرُّ هنا، بهويّةِ الأمر بعينه لا بتخمينِ «آخر عملية».
  //  **والحجبُ عرضٌ لا إذن**: الخادمُ يفحص الدورَ والفرعَ في كلّ نداء.
  const mayReverse = Boolean(session?.isAdmin) || hasRole(session, "branch_manager");
  const [reverseOrderId, setReverseOrderId] = useState<number | null>(null);

  const { data: orders } = useQuery<OrderRow[]>({
    queryKey: [`/api/manufacturing/patient/${patientId}/orders`],
    enabled: !isExpert && !!patientId,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/patient/${patientId}/orders`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  if (isExpert || !orders || orders.length === 0) return null;

  const fmtD = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" }) : "—";

  return (
    //  مرساةُ «فتح العملية الحالية» حين يوجد أمرُ تصنيع — وصفحةُ الأمر
    //  نفسُها هي الوجهةُ الأولى، وهذه للحالات التي تبقى في صفحة المريض.
    <Card id="patient-manufacturing-card" className="p-4 rounded-2xl border-primary/30 bg-primary/5">
      <h3 className="font-bold text-sm flex items-center gap-2 text-primary mb-3">
        <Wrench className="w-4 h-4" /> سجلّ التصنيع
        <span className="text-xs font-normal text-muted-foreground">({orders.length} أمر)</span>
      </h3>

      {/*  نافذةٌ واحدة للجميع — تُفتَح على الأمر المضغوط بعينه. */}
      <AdministrativeReversalDialog
        open={reverseOrderId !== null}
        onOpenChange={(v) => { if (!v) setReverseOrderId(null); }}
        patientId={patientId}
        target={{ workOrderId: reverseOrderId }}
      />

      <div className="space-y-3">
        {orders.map((o) => (
          <div
            key={o.id}
            id={`work-order-${o.id}`}
            className={`rounded-xl border p-3 ${o.active ? "bg-white border-primary/40" : "bg-slate-50 border-slate-200"}`}
          >
            <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
              <div className="flex items-center gap-2">
                {o.active ? (
                  <Clock className="w-4 h-4 text-amber-600" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-green-600" />
                )}
                <span className="font-semibold text-sm">
                  {SERVICE_TYPE_LABELS[o.serviceType as "prosthetic"] ?? o.serviceType}
                </span>
                {o.purpose === "maintenance" && (
                  <Badge variant="outline" className="bg-blue-100 text-blue-800 border-blue-200 text-[11px] px-1.5 py-0">{(o as any).isFollowup === true ? "متابعة" : "صيانة"}</Badge>
                )}
                <span className="text-xs text-muted-foreground">— الخبير: {o.expertName ?? "—"}</span>
                {/*  ══ **هويّةُ البطاقة** (٢٠٢٦-٠٩-٢٣) ═══════════════════════
                    بطاقتان بنفس النوع والخبير كانتا لا تُميَّزان إلّا
                    بالمرحلة والتاريخ — فلا يعرف القارئ أيُّهما «أمر ٣٦٢».
                    والترتيبُ يربطها بصفّ الدفعة في الجدول أدناه. */}
                {deviceOrdinalLabel(o.deviceSequence) && (
                  <Badge variant="outline"
                    className="bg-indigo-50 text-indigo-800 border-indigo-200 text-[11px] px-1.5 py-0"
                    data-testid={`badge-order-device-${o.id}`}>
                    {deviceOrdinalLabel(o.deviceSequence)}
                    {o.requestedItem
                      ? ` · ${requestedItemLabel(o.requestedItem, o.serviceType as any, o.extraComponents)}` : ""}
                  </Badge>
                )}
                <span className="text-xs font-mono text-muted-foreground"
                  data-testid={`text-order-number-${o.id}`}>أمر #{o.id}</span>
              </div>
              <div className="flex items-center gap-2">
                {/*  الأمرُ المُبطَل يُقال مُبطَلاً — ولا يُفتَح عليه تصحيحٌ ثانٍ. */}
                {o.adminVoidReversalId ? (
                  <Badge variant="outline"
                    className="bg-slate-200 text-slate-700 border-slate-300"
                    data-testid={`badge-order-admin-void-${o.id}`}>
                    {ADMIN_VOID_BADGE}
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className={o.active
                      ? "bg-amber-100 text-amber-800 border-amber-200"
                      : "bg-green-100 text-green-800 border-green-200"}
                  >
                    {STATUS_LABELS[o.status] ?? o.status}
                  </Badge>
                )}
                {mayReverse && !o.adminVoidReversalId && (
                  <button
                    type="button"
                    onClick={() => setReverseOrderId(o.id)}
                    className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                    data-testid={`button-open-reversal-order-${o.id}`}
                  >
                    تصحيح / إلغاء العملية
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
              <Item label="المرحلة" value={STAGE_LABELS[o.currentStage] ?? o.currentStage} />
              <Item label="بدء العمل" value={fmtD(o.startedAt)} />
              {/*  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الأمرُ الملغى لا تسليمَ له. */}
              <Item label="التسليم المتوقّع"
                value={o.status === "cancelled" || o.adminVoidReversalId ? "—" : fmtD(o.expectedDeliveryDate)} />
              <Item label={o.completedAt ? "تاريخ التسليم" : "الإنشاء"} value={fmtD(o.completedAt ?? o.createdAt)} />
            </div>
            {/*  **مَن أعطى الأمر ومتى** (طلبُ المالك ٢٠٢٦-٠٩-٣٠) — في الأوامر المكرّرة يُعرَف مَن كرّرها وفي أيّ ساعة. */}
            <p className="mt-1.5 text-xs text-muted-foreground" data-testid={`text-order-created-by-${o.id}`}>
              أُنشئ الأمر: {o.createdAt ? formatDateTimeIraq(o.createdAt) : "—"}
              {" "}— بواسطة {o.createdByName ?? "غير معروف"}
            </p>
            {/*  ══ **مالُ هذه العملية على بطاقتها** ═══════════════════════
                المستخدمُ كان يفتح نافذةَ التصحيح ليعرف كم عليها — وهي
                تعرض الكلفة لا المدفوع. وهنا يُقرأ الاثنان بنظرة.
                **والحجبُ بغياب الحقل لا بصفرٍ**: الخادمُ لا يرسلها أصلاً
                لمن لا يملك عرضَ الدفعات. */}
            {/*  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الأمرُ المُبطَل إدارياً
                لا مالَ عليه — المربّعُ كان يُظهر ديناً باقياً كاذباً. */}
            {o.purpose !== "maintenance" && o.deviceEpisodeId != null && !o.adminVoidReversalId
              && typeof o.agreedCost === "number" && typeof o.paidOnDevice === "number" && (
              <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-2 text-sm"
                data-testid={`box-order-money-${o.id}`}>
                <Item label="كلفة هذا الجهاز" value={iqd(o.agreedCost)} />
                <Item label="المدفوع عليه" value={iqd(o.paidOnDevice)} />
                <Item label="المتبقّي" value={iqd(o.agreedCost - o.paidOnDevice)} />
              </div>
            )}
            {/*  وضمانٌ بلا أرقام (٠٩١) يُقال كذلك — أجورُه صفرٌ لا «غير مسجَّلة». */}
            {o.purpose === "maintenance" && (typeof o.maintenanceFinalPrice === "number" || o.maintenanceUnderWarranty === true) && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-2 text-sm"
                data-testid={`box-order-maintenance-money-${o.id}`}>
                <span className="text-xs text-muted-foreground">أجور الصيانة:</span>
                <span className="font-medium">{iqd(o.maintenanceFinalPrice ?? 0)}</span>
                {o.maintenanceUnderWarranty && (
                  <Badge variant="outline" className="bg-sky-100 text-sky-800 border-sky-200 text-[11px] px-1.5 py-0">
                    ضمن الضمان
                  </Badge>
                )}
              </div>
            )}
            {(o.dateChanges?.length ?? 0) > 0 && (
              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/60 p-2 space-y-1">
                <div className="text-[11px] font-bold text-amber-900">تغييرات موعد التسليم</div>
                {o.dateChanges!.map((c, i) => (
                  <div key={i} className="text-xs text-amber-900" dir="auto">
                    {c.note}
                    <span className="text-muted-foreground"> — {c.byName ?? "غير معروف"}{c.at ? `، ${fmtD(c.at)}` : ""}</span>
                  </div>
                ))}
              </div>
            )}
            {o.finalResult && (
              <div className="mt-2">
                <Badge variant="outline" className="bg-green-100 text-green-800 border-green-200">
                  النتيجة: {FINAL_RESULT_LABELS[o.finalResult] ?? o.finalResult}
                </Badge>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Item({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "—"}</div>
    </div>
  );
}
