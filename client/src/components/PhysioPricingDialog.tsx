import { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Plus, X, Stethoscope } from "lucide-react";
import { PHYSIO_RETIRED_TREATMENT_TYPES, PHYSIO_TREATMENT_PRICES, PHYSIO_TREATMENT_TYPES, physioEntryCost, physioPriceListText, type PhysioEntry } from "@shared/pricing";
import { expandPhysioGiftRows, physioGiftRowsBlocked, physioPaidCount } from "@shared/physio_gift_entry";
import { PhysioGiftInput, PhysioGiftSummary } from "./PhysioGiftFields";
import { api } from "@shared/routes";
import { invalidatePatientData } from "@/lib/queryClient";
import {
  ServiceDiscountFields, EMPTY_DISCOUNT, hasDiscount, discountPayload,
  discountBlocked, type DiscountDraft,
} from "@/components/ServiceDiscountFields";

// Post-exam physiotherapy pricing («الكلفة والجلسات») — the physio mirror of
// the أطراف/مساند تخصيص step: the patient was registered without a cost; after
// the doctor's exam reception picks the treatment types + session counts here,
// the cost auto-computes per session (روبوت 50k، أجهزة/تمارين/أبر 25k) and the
// SERVER recomputes it authoritatively on save.
//  **«منها مهداة»** (§4.ht): السطرُ عددٌ كلّيّ وكم منه هدية، ويُحفظ سطرين (مدفوعٌ ومهدى).
type Row = PhysioEntry & { giftCount?: number };

export function PhysioPricingDialog({ patient, open, onOpenChange }: {
  patient: { id: number; name: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<Row[]>([{ treatmentType: "", sessionCount: 0 }]);
  const [discount, setDiscount] = useState<DiscountDraft>(EMPTY_DISCOUNT);

  const total = rows.reduce((s, r) => s + physioEntryCost({ treatmentType: r.treatmentType, sessionCount: physioPaidCount(r) }), 0);
  const validRows = rows.filter((r) => r.treatmentType && (r.sessionCount > 0 || r.treatmentType === "استشارة طبية"));
  const giftBlocked = physioGiftRowsBlocked(rows);

  // The doctor prescribed the course; reception prices it. Seeding the rows
  // from the signed exam means the clerk confirms a clinical decision instead
  // of re-entering it from a paper note — while the money stays entirely theirs.
  const { data: examData } = useQuery<{ exams: any[] }>({
    queryKey: [`/api/medical/patients/${patient?.id}/exams`],
    enabled: open && !!patient,
    queryFn: async () => {
      const res = await fetch(`/api/medical/patients/${patient!.id}/exams`, { credentials: "include" });
      if (!res.ok) return { exams: [] };
      return res.json();
    },
  });
  // Newest first, so the first physiotherapy exam is the current decision.
  const rxExam = (examData?.exams ?? []).find((e: any) => e.caseType === "physiotherapy");
  const prescribed: Row[] = Array.isArray(rxExam?.prescription?.treatments)
    ? rxExam.prescription.treatments
        .filter((t: any) => t?.treatmentType && !PHYSIO_RETIRED_TREATMENT_TYPES.includes(t.treatmentType))
        .map((t: any) => ({ treatmentType: t.treatmentType, sessionCount: Number(t.sessionCount) || 0 }))
    : [];
  //  **وصفةٌ قديمة فيها نوعٌ متقاعد** (§4.fx): لا يُنسخ صامتاً (الخادمُ لا يبيعه فيسقط سطرُه بلا خطأ) — يُقال للموظّف ليختار بدله.
  const retiredInRx: string[] = Array.isArray(rxExam?.prescription?.treatments)
    ? rxExam.prescription.treatments.filter((t: any) => PHYSIO_RETIRED_TREATMENT_TYPES.includes(t?.treatmentType))
        .map((t: any) => `${t.treatmentType} (${Number(t.sessionCount) || 0})`)
    : [];

  useEffect(() => {
    // Only seed while the clerk hasn't started typing, so reopening the dialog
    // never discards their edits. prescribed.length is a dependency so the
    // seed also fires when the exam data arrives AFTER the dialog opened.
    const untouched = rows.length === 1 && !rows[0].treatmentType;
    if (open && prescribed.length > 0 && untouched) setRows(prescribed);
  }, [open, rxExam?.id, prescribed.length]);

  function reset() {
    setRows([{ treatmentType: "", sessionCount: 0 }]);
    setDiscount(EMPTY_DISCOUNT);
  }

  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patient!.id}/price-physio`, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({
          entries: expandPhysioGiftRows(validRows, (r) => ({
            treatmentType: r.treatmentType,
            sessionCount: r.treatmentType === "استشارة طبية" ? 1 : r.sessionCount,
            ...(r.isFree ? { isFree: true } : {}),
          })),
          //  **بلا خصمٍ لا يُرسَل الحقل أصلاً** — فالمسارُ الأغلب يمرّ كما كان
          //  تماماً، بلا صفٍّ ولا طابورٍ ولا انتظار.
          ...(hasDiscount(discount, total) ? { discount: discountPayload(discount) } : {}),
        }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "تعذّر الحفظ"); }
      return res.json();
    },
    onSuccess: (data) => {
      invalidatePatientData(queryClient, patient!.id);
      queryClient.invalidateQueries({ queryKey: ["/api/discounts"] });
      toast({ title: "تم تسعير العلاج", description: `الكلفة المضافة: ${(data.totalCost || 0).toLocaleString("en-US")} د.ع` });
      reset();
      onOpenChange(false);
    },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  function setRow(i: number, patch: Partial<Row>) {
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="sm:max-w-[480px] max-h-[85vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="text-primary">الكلفة والجلسات{patient ? ` — ${patient.name}` : ""}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 mt-2">
          <p className="text-xs text-muted-foreground bg-slate-50 border rounded-md px-3 py-2">
            بعد فحص الطبيب: اختر أنواع العلاج وعدد الجلسات — الكلفة تُحسب تلقائياً ({physioPriceListText()}).
          </p>

          {retiredInRx.length > 0 && (
            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-md px-3 py-2" data-testid="physio-retired-rx">
              في وصفة الطبيب «{retiredInRx.join("، ")}» — هذا النوع لم يعد يُباع (التمرينُ والأجهزةُ منفصلان). أضِف بدله «تمارين تأهيلية» أو «أجهزة علاج طبيعي».
            </p>
          )}
          {rxExam?.doctorName && prescribed.length > 0 && (
            <p className="text-xs text-teal-900 bg-teal-50/60 border border-teal-300 rounded-md px-3 py-2 flex gap-2">
              <Stethoscope className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                العلاج والجلسات أدناه من معاينة <b>{rxExam.doctorName}</b> — أكِّدها واحسب الكلفة.
              </span>
            </p>
          )}

          {rows.map((r, i) => (
            <div key={i} className="border rounded-lg p-3 bg-slate-50/50 space-y-2" data-testid={`physio-row-${i}`}>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex-1 min-w-[160px]">
                  <Select value={r.treatmentType} onValueChange={(v) => setRow(i, { treatmentType: v, sessionCount: v === "استشارة طبية" ? 0 : r.sessionCount, giftCount: 0 })}>
                    <SelectTrigger className="bg-white" data-testid={`physio-type-${i}`}><SelectValue placeholder="اختر نوع العلاج" /></SelectTrigger>
                    <SelectContent>
                      {PHYSIO_TREATMENT_TYPES.map((tOpt) => (<SelectItem key={tOpt} value={tOpt}>{tOpt}</SelectItem>))}
                    </SelectContent>
                  </Select>
                </div>
                {r.treatmentType && r.treatmentType !== "استشارة طبية" && (
                  <label className="flex flex-col gap-0.5 w-[96px]">
                    <span className="text-[11px] text-muted-foreground">عدد الجلسات الكلّي</span>
                    <Input type="number" min={0} value={r.sessionCount || ""} placeholder="الجلسات"
                      onChange={(e) => setRow(i, { sessionCount: Math.max(0, Number(e.target.value) || 0) })}
                      className="bg-white text-left font-mono" data-testid={`physio-sessions-${i}`} />
                  </label>
                )}
                <PhysioGiftInput row={r} testId={`physio-gift-${i}`} onChange={(gift) => setRow(i, { giftCount: gift })} />
                <span className="text-sm font-mono text-muted-foreground">
                  التكلفة: {physioEntryCost({ treatmentType: r.treatmentType, sessionCount: physioPaidCount(r) }).toLocaleString("en-US")}
                </span>
                {rows.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))}>
                    <X className="w-4 h-4 text-destructive" />
                  </Button>
                )}
              </div>
              <PhysioGiftSummary row={r} price={PHYSIO_TREATMENT_PRICES[r.treatmentType]} testId={`physio-gift-summary-${i}`} />
            </div>
          ))}

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="gap-2" onClick={() => setRows((rs) => [...rs, { treatmentType: "", sessionCount: 0 }])} data-testid="physio-add-row">
              <Plus className="w-4 h-4" /> إضافة نوع علاج
            </Button>
          </div>

          <div className="bg-slate-100 p-3 rounded-lg flex justify-between items-center font-semibold text-primary">
            <span>إجمالي الكلفة المضافة</span>
            <span className="font-mono">{total.toLocaleString("en-US")} د.ع</span>
          </div>

          {total > 0 && (
            <ServiceDiscountFields originalPrice={total} value={discount}
              onChange={setDiscount} testIdPrefix="physio-discount" physioPackageHint />
          )}
        </div>
        <DialogFooter className="gap-2 mt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button onClick={() => save.mutate()}
            disabled={validRows.length === 0 || save.isPending || giftBlocked || discountBlocked(discount, total)}
            data-testid="physio-save">
            {save.isPending ? "جارٍ الحفظ…" : "حفظ الكلفة والجلسات"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
