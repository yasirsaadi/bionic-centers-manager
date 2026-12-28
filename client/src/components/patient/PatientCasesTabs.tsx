import { useSupervisorRequests } from "@/hooks/use-supervisor-requests";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Activity, Wrench, HeartPulse, Pencil, Check, X, Trash2, Ban } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { formatDateIraq } from "@/lib/utils";
import { useBranchSession } from "@/components/BranchGate";
import { MoneyInput } from "@/components/ui/money-input";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { invalidatePatientData } from "@/lib/queryClient";
import { soldDevicesTotal, needsBelowSoldConfirm, type EpisodeLike } from "./case_cost_guard";
import { PROSTHETIC_DEVICE_SPECS, SUPPORT_SPECS } from "@shared/case_fields";
import { DeviceSheetsBox, useIntakeSheets } from "@/components/intake/DeviceSheetsBox";
import { PhysioSheetBox } from "@/components/physio/PhysioSheetBox";
import { specKeysCoveredBySheets } from "@shared/intake_sheet_view";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SalePriceCorrection, type SaleCostDrift } from "@/components/SalePriceCorrection";
import { Textarea } from "@/components/ui/textarea";
import { caseCostEditMode } from "@shared/payment_correction_access";

// Phase 2 (relocated): the case selector lives as clickable CHIPS in the
// patient header (next to the branch), and clicking a chip shows that case's
// fully independent view — its own details, cost, paid/remaining, visits and
// payments (case_id-attributed). One patient, a separate page per specialty.

export interface CaseRow {
  id: number;
  caseType: "physiotherapy" | "prosthetic" | "medical_support" | string;
  status: string;
  cost: number;
  /**
   * غائبةٌ (لا صفر) حين لا يملك المستخدمُ `canViewPayments` — الخادم
   * (`GET /api/patients/:id/cases`) يحذف الحقلَ لا يُصفّره (إصلاحٌ
   * 2026-09-03). الكلفةُ نفسُها ليست دفعةً فتبقى ظاهرة دوماً.
   */
  paid?: number;
  remaining?: number;
  visitCount: number;
  details: Record<string, any> | null;
  /**
   * **أجهزةُ الخيط المبيعة بمواصفات كلٍّ منها** — يرسلها الخادمُ حين للخيط جهازان فأكثر (المالك ٢٠٢٦-١٠-٠٥).
   * `details` صفٌّ واحد يحمل آخرَ بيع، فمواصفاتُ الجهاز تُعرض من هنا لكلّ جهاز، ووقائعُ المريض (السبب والتاريخ) تبقى من `details`.
   * و`specs = null`: لا معاينةَ تقول شيئاً عن هذا الجهاز وحده.
   */
  devices?: { episodeId: number; sequenceNumber: number; status: string; requestedItem: string; specs: Record<string, string> | null }[];
  /** آخرُ قرار شراءٍ على قسم الجهاز «لم يشترِ» ولا جهازَ حيٌّ بعده (§4.bm) — غائبةٌ في غير ذلك. */
  notBought?: { at: string | null; reason: string | null; note: string | null };
  /**
   * **جهازٌ ينتظر قرار البيع على هذا القسم** — ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الشرطُ نفسُه الذي يردّ به
   * الخادمُ قلمَ التكلفة بـ٤٠٩ (`caseCostEditBlockTx`)، فلا قلمَ يُعرض ليُرفض. غائبةٌ في غير ذلك.
   */
  pendingSale?: boolean;
  /**
   * **بيوعُ هذا القسم التي يُصحَّح سعرُها** (§4.gh — قرارُ المالك ٢٠٢٦-١١-١٠): متى وُجدت فقلمُ «التكلفة» يفتح «تصحيح سعر البيع»
   * نفسَه (فيتحرّك السعرُ والجهازُ والكلفةُ وحسابُ المريض معاً) لا الكتابةَ الحرّة — والخادمُ يردّ تلك على هذا القسم.
   * و`mayCorrect` قاعدةُ زرّ البطاقة نفسُها لهذا المستخدم.
   */
  saleCorrections?: {
    followupId: number; deviceEpisodeId: number; sequenceNumber: number | null; approvedPrice: number; originalPrice: number | null;
    label: string; mayCorrect: boolean; costDrift?: SaleCostDrift | null;
  }[];
  /**
   * **طلبُ تعديل التكلفة المعلَّق** (§4.hh التكملة ٣) — قدّمه حاملُ «طلب تصحيح المدفوعات وتكلفة الأقسام» وينتظر اعتمادَ المسؤول؛ التكلفةُ لم تتغيّر بعد.
   * غائبٌ حين لا طلبَ معلَّق (ولمن لا يرى الكلفة).
   */
  pendingCostRequest?: { requestId: number; requestedCost: number; requestedBy: number | null; requestedByName: string | null; requestedAt: string | null };
}

const CASE_META: Record<string, { label: string; icon: any }> = {
  physiotherapy: { label: "علاج طبيعي", icon: Activity },
  prosthetic: { label: "أطراف صناعية", icon: Wrench },
  medical_support: { label: "مساند طبية", icon: HeartPulse },
};
const meta = (t: string) => CASE_META[t] ?? { label: t, icon: Activity };

const DETAIL_LABELS: Record<string, string> = {
  amputationSite: "موقع البتر", prostheticType: "نوع الطرف",
  siliconType: "نوع السيليكون", siliconSize: "قياس السيليكون",
  suspensionSystem: "نظام التعليق", footType: "نوع القدم",
  footSize: "قياس الحذاء", kneeJointType: "نوع مفصل الركبة", socketType: "نوع السوكيت",
  injurySide: "الجهة", injuryCause: "سبب الإصابة", injuryDate: "تاريخ الإصابة",
  injuryType: "نوع الإصابة", diseaseType: "التشخيص", injuryArea: "منطقة الإصابة",
  treatmentType: "نوع العلاج", supportType: "نوع المسند",
};

/** مفاتيحُ مواصفات الجهاز — تخصّ جهازاً بعينه لا المريضَ كلَّه (`deviceSpecsFromPrescription` في الخادم). */
const DEVICE_SPEC_KEYS = new Set<string>([
  ...PROSTHETIC_DEVICE_SPECS.map((f) => f.key), ...SUPPORT_SPECS.map((f) => f.key), "injurySide", "amputationSite",
]);

const fmtIQD = (n: number | undefined) => `${(n || 0).toLocaleString("en-US")} د.ع`;

// Clickable chips for the header — one per case, plus «الكل» (id -1) which
// clears the case filter so every visit/payment shows regardless of case.
export function PatientCaseChips({ cases, selectedId, onSelect }: {
  cases: CaseRow[];
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  return (
    <>
      {cases.length > 1 && (
        <button
          key="all"
          type="button"
          onClick={() => onSelect(-1)}
          data-testid="case-chip-all"
          className={`inline-flex items-center gap-1 rounded-full px-3 md:px-4 py-1 md:py-1.5 text-xs md:text-base font-medium transition-colors border ${
            selectedId === -1
              ? "bg-primary text-primary-foreground border-primary shadow-sm"
              : "bg-white text-primary border-primary/30 hover:bg-primary/5"
          }`}
        >
          الكل
        </button>
      )}
      {cases.map((c) => {
        const m = meta(c.caseType);
        const Icon = m.icon;
        const active = c.id === selectedId;
        return (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelect(c.id)}
            data-testid={`case-chip-${c.id}`}
            className={`inline-flex items-center gap-1 rounded-full px-3 md:px-4 py-1 md:py-1.5 text-xs md:text-base font-medium transition-colors border ${
              active
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "bg-white text-primary border-primary/30 hover:bg-primary/5"
            }`}
          >
            <Icon className="w-3.5 h-3.5" /> {m.label}
            {/*  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الحالةُ المغلقة تُقال على شريحتها أيضاً.  */}
            {c.status === "closed" && <span className="opacity-70 text-[0.85em]">· مغلق</span>}
          </button>
        );
      })}
    </>
  );
}

// The selected case's fully independent panel.
// The selected case's header: its finances + type-specific details. The
// case's visits and payments render in the tabs below (filtered by case),
// so they are NOT duplicated here.
export function PatientCasePanel({ caseRow, patientId }: { caseRow: CaseRow; patientId: number }) {
  const details = caseRow.details || {};
  //  ══ **مستطيلُ الأجهزة ومواصفاتها** (ملاحظاتُ المالك ٢٠٢٦-١٠-٠٨، §4.cq) — لكلّ جهازٍ سطرُه وخاناتُ ورقته و«عرض الاستمارة»،
  //  من باب الاستمارة نفسِه (الطبيبُ أوّلاً وما ملأه الاستعلاماتُ يسدّ الفراغ). فمتى ظهر المستطيلُ لا تُكرَّر مواصفاتُ الجهاز في
  //  «التفاصيل» (`specKeysCoveredBySheets`) — وما خلا منه سطرُ جهازٍ وحيد يبقى فيها، فلا يضيع. وقسمٌ بلا أجهزةٍ مسجّلة يبقى كما كان.
  const isDeviceCaseType = caseRow.caseType === "prosthetic" || caseRow.caseType === "medical_support";
  const { data: sheetsData } = useIntakeSheets(patientId, isDeviceCaseType);
  const covered = specKeysCoveredBySheets(sheetsData?.sheets ?? [], caseRow.caseType, DEVICE_SPEC_KEYS);
  const detailKeys = Object.keys(DETAIL_LABELS).filter((k) => details[k] && !covered.has(k));
  const m = meta(caseRow.caseType);
  const Icon = m.icon;

  const session = useBranchSession();
  //  المفتاحُ يحكم لا الدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠) — «تعديل مرضى»، كالخادم.
  //  ══ **وحاملُ «طلب تصحيح المدفوعات وتكلفة الأقسام» يطلب** (§4.hh التكملة ٣) — القاعدةُ نفسُها التي يقرؤها الخادم (`caseCostEditMode`):
  //  القلمُ نفسُه والمحرِّرُ نفسُه، والحفظُ يسأل السببَ ويُرسل طلباً يعتمده المسؤول — والمسؤولُ و«تعديل مرضى» كما كانا.
  const costMode = caseCostEditMode({ isAdmin: !!session?.isAdmin, permissions: (session as any)?.permissions ?? null });
  const costRequestsOnly = costMode === "request";
  const pendingCost = caseRow.pendingCostRequest ?? null;
  //  وطلبٌ معلَّق على القسم يمنع الطالبَ من ثانٍ (الخادمُ يردّه ٤٠٩ بنصّه) — فلا قلمَ له حتى يُحسم؛ والمسؤولُ يعدّل مباشرةً كما كان.
  const canEditCost = costMode !== null && !(costRequestsOnly && pendingCost);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<number>(caseRow.cost || 0);
  //  ══ **تأكيدٌ تحت سعر المُباع** (§4.br) — أجهزةُ القسم بالمفتاح نفسِه الذي تقرؤه صفحةُ المريض، فلا طلبَ ثانٍ. ══
  const isDeviceCase = caseRow.caseType === "prosthetic" || caseRow.caseType === "medical_support";
  const { data: episodeData } = useQuery<{ episodes?: EpisodeLike[] }>({
    queryKey: [`/api/patients/${patientId}/device-episodes`],
    enabled: editing && isDeviceCase,
    queryFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/device-episodes`, { credentials: "include" });
      if (!res.ok) return { episodes: [] };
      return res.json();
    },
  });
  const soldTotal = isDeviceCase ? soldDevicesTotal(episodeData?.episodes, caseRow.id) : 0;
  const [confirmBelowSold, setConfirmBelowSold] = useState(false);
  //  ══ **قسمٌ مُباع: القلمُ هو «تصحيح سعر البيع»** (§4.gh) ══
  const saleCorrections = caseRow.saleCorrections ?? [];
  const correctable = saleCorrections.filter((x) => x.mayCorrect);
  const pencilIsSaleCorrection = saleCorrections.length > 0;
  //  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): جهازٌ ينتظر قرار البيع — الخادمُ يردّ القلمَ الحرّ دائماً،
  //  فالكلفةُ تُحدَّد بإتمام البيع، ويُقال ذلك بدل قلمٍ لا يعمل.
  const costWaitsForSale = Boolean(caseRow.pendingSale) && !pencilIsSaleCorrection;
  const [pickDevice, setPickDevice] = useState(false);
  const [correctingId, setCorrectingId] = useState<number | null>(null);
  const correcting = correctable.find((x) => x.followupId === correctingId) ?? null;
  const onPencil = () => {
    if (!pencilIsSaleCorrection) { setDraft(caseRow.cost || 0); setEditing(true); return; }
    if (correctable.length === 1) setCorrectingId(correctable[0].followupId);
    else setPickDevice(true);
  };
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestReason, setRequestReason] = useState("");
  const trySave = () => {
    //  الطالبُ: نافذةُ «طلب تعديل التكلفة» بالسبب (وتنبيهُ «تحت سعر المُباع» داخلها) — لا شيءَ يُحفظ مباشرةً.
    if (costRequestsOnly) {
      if (Math.round(draft) === Math.round(caseRow.cost || 0)) {
        toast({ title: "لم تتغيّر التكلفة", description: "اكتب التكلفةَ الجديدة ثمّ أرسل الطلب." });
        return;
      }
      setRequestReason("");
      setRequestOpen(true);
      return;
    }
    if (needsBelowSoldConfirm(draft, soldTotal)) setConfirmBelowSold(true);
    else save.mutate();
  };
  const requestCost = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/cases/${caseRow.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ cost: draft, reason: requestReason.trim() }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "تعذّر إرسال الطلب"); }
      return res.json();
    },
    onSuccess: () => {
      invalidatePatientData(queryClient, patientId);
      queryClient.invalidateQueries({ queryKey: ["/api/payment-corrections/mine"] });
      setRequestOpen(false);
      setEditing(false);
      toast({ title: "أُرسل طلبُ تعديل التكلفة إلى المسؤول", description: "لا تتغيّر التكلفة حتى يعتمده، ويصلك قرارُه." });
    },
    onError: (err: any) => toast({ title: "لم يُرسَل الطلب", description: err.message, variant: "destructive" }),
  });

  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/cases/${caseRow.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ cost: draft }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.message || "تعذّر الحفظ"); }
      return res.json();
    },
    //  ══ **إبطالٌ كاملٌ لا مفتاحاً واحداً** (تحكّمُ اتّساق الكلفة،
    //  2026-08-30) ═══════════════════════════════════════════════════════
    //  كان الإبطالُ يقتصر على `"cases"` بينما هذا الحفظُ صار يحرّك
    //  `total_cost` أيضاً — فتبقى الشاشةُ (والسجلّ والمحاسبة) على الرقم
    //  القديم حتى تحديثٍ يدويّ. `invalidatePatientData` نفسُها التي تنادِيها
    //  «تعديل مريض» وكلُّ مسارٍ ماليّ آخر — لا حسابَ إبطالٍ ثانٍ يُنسى هنا.
    onSuccess: () => {
      invalidatePatientData(queryClient, patientId);
      setEditing(false);
      toast({ title: "تم تحديث كلفة الحالة" });
    },
    onError: (err: any) => toast({ title: "خطأ", description: err.message, variant: "destructive" }),
  });

  //  ══ `canViewPayments` — لا صفرَ زائفاً لمن لا يرى الدفعات (إصلاحٌ
  //  2026-09-03) ═══════════════════════════════════════════════════════
  //  `caseRow.paid` غائبةٌ (لا `0`) لهذا المستخدم — فحسابُ «متبقٍّ = الكلفة
  //  − صفر» كان سيعرض «المتبقّي = الكلفة الكاملة» كحقيقةٍ مالية لم تُقَل.
  //  `canViewCasePayments` تتحقّق من الحضور الفعليّ لا من صدق القيمة.
  const canViewCasePayments = caseRow.paid !== undefined;
  const remaining = canViewCasePayments ? (caseRow.cost || 0) - (caseRow.paid || 0) : undefined;

  // ADMIN-ONLY «حذف نوع الحالة» — also cleans ghost cases (flag wiped by the
  // old destructive edit while the case row survived showing a stale cost).
  const supervisorRequests = useSupervisorRequests();
  //  والمشرفُ العام يطلبها على قسم العلاج الطبيعي وحده (§4.kk) — والتنفيذُ باعتماد المسؤول.
  const isAdminOnly = !!session?.isAdmin || (supervisorRequests && caseRow.caseType === "physiotherapy");
  //  سببُ السحب — يُكتب مرّةً في النافذة ويُحفَظ في التدقيق وعلى طلبات
  //  المراجعة المسحوبة. اختياريّ عمداً: الخادم يضع نصّاً افتراضياً صادقاً
  //  حين يُترَك فارغاً، فلا يوقف حقلٌ إضافيٌّ تصحيحَ خطأ إدخال.
  const [removeReason, setRemoveReason] = useState("");
  //  ══ **الشاشةُ لا تقرّر البابَ — الخادمُ يقوله** ═══════════════════════════
  //  المعاينةُ تُجلَب عند فتح النافذة: سقالةٌ تُهدَم، أم تاريخٌ يُغلَق وكم
  //  المالُ عليه. والأرقامُ من القاعدة، فلا يُحسَب صافي المقبوض في المتصفّح.
  const [removalOpen, setRemovalOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState(0);
  const [refundReason, setRefundReason] = useState("");
  const [retainedReason, setRetainedReason] = useState("");
  const resetRemoval = () => {
    setRemoveReason(""); setRefundAmount(0); setRefundReason(""); setRetainedReason("");
  };
  const preview = useQuery<any>({
    queryKey: ["/api/patients/:id/case-type/:t/removal-preview", patientId, caseRow.caseType],
    queryFn: async () => {
      const res = await fetch(
        `/api/patients/${patientId}/case-type/${caseRow.caseType}/removal-preview`,
        { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || "تعذّر القراءة");
      return res.json();
    },
    enabled: isAdminOnly && removalOpen,
  });
  const netPaid = Number(preview.data?.money?.netPaid ?? 0);
  const retained = Math.max(0, netPaid - refundAmount);
  const mode: "dispose" | "close" | null = preview.data?.mode ?? null;
  //  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): حالةٌ مغلقةٌ بالفعل لا يُعرض لها نموذجُ إغلاقٍ ثانٍ —
  //  الخادمُ يقولها في المعاينة (`alreadyClosed`)، والسحبُ (`dispose`) يبقى كما هو.
  const alreadyClosed = Boolean(preview.data?.alreadyClosed);

  const closeCase = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/case-type/${caseRow.caseType}/close`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: removeReason,
          refundAmount,
          refundReason: refundReason || undefined,
          retainedReason: retainedReason || undefined,
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.message || "تعذّر إغلاق الحالة");
      }
      return res.json();
    },
    onSuccess: (r: any) => {
      invalidatePatientData(queryClient, patientId);
      queryClient.invalidateQueries({ queryKey: ["/api/followups/decision-queue"] });
      resetRemoval(); setRemovalOpen(false);
      const refunded = Number(r?.money?.refundAmount ?? 0);
      toast({
        title: "أُغلقت الحالة",
        description: "خرجت من طوابير العمل، وكلُّ سجلّها محفوظ."
          + (refunded > 0 ? ` واسترُجع ${refunded.toLocaleString("en-US")} د.ع بحركة مالية مستقلة.` : ""),
      });
    },
    onError: (err: any) => toast({
      title: "تعذّر الإغلاق", description: err.message, variant: "destructive",
    }),
  });

  const removeCase = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/patients/${patientId}/case-type/${caseRow.caseType}`, {
        method: "DELETE", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: removeReason }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        //  ══ **والحاجزُ يُقرأ بابَه** (CASEDEL-02) ════════════════════════
        //  كان التوست يعرض `e.message` وحدها — وأحياناً نصَّ Postgres خاماً
        //  عن مفتاحٍ أجنبي. الخادمُ صار يرسل `remedy` مع السبب، فيُعرَض
        //  معه: ما يمنع، ثمّ الخطوةُ التي تفكّه.
        const err: any = new Error(e.message || "تعذّر الحذف");
        err.remedy = typeof e.remedy === "string" ? e.remedy : null;
        throw err;
      }
      return res.json();
    },
    onSuccess: (r: any) => {
      invalidatePatientData(queryClient, patientId);
      queryClient.invalidateQueries({ queryKey: ["/api/followups/decision-queue"] });
      resetRemoval(); setRemovalOpen(false);
      const eps = Array.isArray(r?.disposed?.episodeIds) ? r.disposed.episodeIds.length : 0;
      const reqs = Array.isArray(r?.disposed?.reviewRequestIds) ? r.disposed.reviewRequestIds.length : 0;
      toast({
        title: "سُحب نوع الحالة",
        description: "نُقلت زياراته ودفعاته إلى الحالة المتبقية."
          + (eps ? ` وأُزيلت ${eps} من طلبات الأجهزة غير المستعملة.` : "")
          + (reqs ? ` وسُحبت ${reqs} من طلبات المراجعة المعلَّقة.` : ""),
      });
    },
    onError: (err: any) => toast({
      title: "تعذّر السحب",
      description: err.remedy ? `${err.message}\n${err.remedy}` : err.message,
      variant: "destructive",
    }),
  });

  return (
    <Card className="p-4 md:p-6 rounded-2xl shadow-sm border-primary/20 mb-6 space-y-4">
      <h3 className="font-bold text-lg text-primary flex items-center gap-2">
        <Icon className="w-5 h-5" /> {m.label}
        {/*  ملاحظةُ المالك ٢٠٢٦-١٢-٠٣ (أزرارٌ لا تناسب حالةَ المريض): الحالةُ المغلقة كانت تبدو نشطة.  */}
        {caseRow.status === "closed" && (
          <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600"
            data-testid={`badge-case-closed-${caseRow.id}`}>مغلق</span>
        )}
        {isAdminOnly && (
          <AlertDialog
            open={removalOpen}
            onOpenChange={(o) => { setRemovalOpen(o); if (!o) resetRemoval(); }}
          >
            <AlertDialogTrigger asChild>
              <button type="button" className="mr-auto text-red-400 hover:text-red-600" title="سحب نوع الحالة (المدير العام)" data-testid={`delete-case-${caseRow.id}`}>
                <Trash2 className="w-4 h-4" />
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent dir="rtl">
              {/*  ══ **زرٌّ واحد، والخادمُ يختار البابَ** ══════════════════════
                  السقالةُ تُهدَم والتاريخُ يُغلَق — والموظّفُ لا يُسأل أيَّهما،
                  فهو لا يعرف ما يشير إلى هذه الحالة في سبعة جداول.  */}
              {preview.isLoading && (
                <AlertDialogHeader>
                  <AlertDialogTitle>قراءة حالة الملف…</AlertDialogTitle>
                  <AlertDialogDescription>جارٍ فحص ما يرتبط بهذه الحالة.</AlertDialogDescription>
                </AlertDialogHeader>
              )}
              {preview.isError && (
                <AlertDialogHeader>
                  <AlertDialogTitle>تعذّرت القراءة</AlertDialogTitle>
                  <AlertDialogDescription data-testid={`removal-preview-error-${caseRow.id}`}>
                    {(preview.error as any)?.message || "أعد المحاولة."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
              )}

              {mode === "dispose" && (
                <>
                  <AlertDialogHeader>
                    <AlertDialogTitle>سحب حالة «{m.label}» من ملف المريض؟</AlertDialogTitle>
                    <AlertDialogDescription>
                      هذه الحالة <span className="font-semibold">لا تحمل أيّ سجلّ</span> — لا معاينة
                      ولا تصنيع ولا مال. تُنقل زياراتها ودفعاتها إلى الحالة المتبقية (لا تُحذف)،
                      وتُزال معها طلباتُ الأجهزة التي فتحها النظام تلقائياً ولم يستعملها أحد،
                      وتُصفَّر حقول النوع من الملف. يُسجَّل في سجل التدقيق.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <div className="space-y-1">
                    <label className="text-sm text-slate-600" htmlFor={`remove-case-reason-${caseRow.id}`}>
                      سبب السحب (اختياري — يُحفظ في سجل التدقيق)
                    </label>
                    <Input
                      id={`remove-case-reason-${caseRow.id}`}
                      data-testid={`remove-case-reason-${caseRow.id}`}
                      value={removeReason}
                      onChange={(e) => setRemoveReason(e.target.value)}
                      placeholder="مثال: أُضيف بالخطأ عند التسجيل"
                    />
                  </div>
                  <AlertDialogFooter className="gap-2">
                    <AlertDialogCancel>إلغاء</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-red-600 hover:bg-red-700"
                      onClick={(e) => { e.preventDefault(); removeCase.mutate(); }}
                    >سحب الحالة</AlertDialogAction>
                  </AlertDialogFooter>
                </>
              )}

              {mode === "close" && alreadyClosed && (
                <>
                  <AlertDialogHeader>
                    <AlertDialogTitle>حالة «{m.label}»</AlertDialogTitle>
                    <AlertDialogDescription data-testid={`case-already-closed-${caseRow.id}`}>
                      هذه الحالة مغلقة بالفعل — لا شيء لإغلاقه
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter className="gap-2">
                    <AlertDialogCancel>إلغاء</AlertDialogCancel>
                  </AlertDialogFooter>
                </>
              )}

              {mode === "close" && !alreadyClosed && (
                <>
                  <AlertDialogHeader>
                    <AlertDialogTitle>إغلاق حالة «{m.label}»؟</AlertDialogTitle>
                    <AlertDialogDescription>
                      <span className="font-semibold">لهذه الحالة سجلٌّ حقيقي فلا تُحذف</span> —
                      {" "}{preview.data?.blocker?.reason}
                      {" "}الإغلاقُ يُخرجها من طوابير العمل والعدّادات،
                      و<span className="font-semibold">يبقى كلُّ شيء كما هو</span>: المعاينات
                      وأوامر التصنيع والتسليم والصيانة والدفعات.
                    </AlertDialogDescription>
                  </AlertDialogHeader>

                  {/*  المالُ من الخادم — لا يُحسَب هنا.  */}
                  <div className="rounded-lg border bg-slate-50 p-3 text-sm space-y-1"
                       data-testid={`closure-money-${caseRow.id}`}>
                    <div className="flex justify-between">
                      <span className="text-slate-600">صافي المقبوض على هذه الحالة</span>
                      <span className="font-semibold tabular-nums">{fmtIQD(netPaid)}</span>
                    </div>
                    {Number(preview.data?.money?.refundedBefore ?? 0) > 0 && (
                      <div className="flex justify-between text-slate-500">
                        <span>استُرجع سابقاً</span>
                        <span className="tabular-nums">{fmtIQD(preview.data.money.refundedBefore)}</span>
                      </div>
                    )}
                  </div>

                  {netPaid > 0 && (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <label className="text-sm text-slate-600" htmlFor={`refund-amount-${caseRow.id}`}>
                          كم استُرجع للمريض؟ (صفر إن لم يُردّ شيء)
                        </label>
                        <MoneyInput
                          value={refundAmount}
                          onValueChange={setRefundAmount}
                          data-testid={`refund-amount-${caseRow.id}`}
                        />
                        <p className="text-xs text-slate-500">
                          يُسجَّل حركةً مالية مستقلّة تُنقص الوارد والإيراد — والدفعة الأصلية لا تُمَسّ.
                        </p>
                      </div>
                      {refundAmount > 0 && (
                        <div className="space-y-1">
                          <label className="text-sm text-slate-600" htmlFor={`refund-reason-${caseRow.id}`}>
                            سبب الاسترجاع (إلزامي)
                          </label>
                          <Input
                            id={`refund-reason-${caseRow.id}`}
                            data-testid={`refund-reason-${caseRow.id}`}
                            value={refundReason}
                            onChange={(e) => setRefundReason(e.target.value)}
                            placeholder="مثال: أعاد الجهاز ولم يكمل العلاج"
                          />
                        </div>
                      )}
                      {retained > 0 && (
                        <div className="space-y-1">
                          <label className="text-sm text-slate-600" htmlFor={`retained-reason-${caseRow.id}`}>
                            سبب الاحتفاظ بـ {fmtIQD(retained)} (إلزامي)
                          </label>
                          <Input
                            id={`retained-reason-${caseRow.id}`}
                            data-testid={`retained-reason-${caseRow.id}`}
                            value={retainedReason}
                            onChange={(e) => setRetainedReason(e.target.value)}
                            placeholder="مثال: أجور عمل وقياسات نُفِّذت فعلاً"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="text-sm text-slate-600" htmlFor={`close-reason-${caseRow.id}`}>
                      سبب الإغلاق (إلزامي)
                    </label>
                    <Input
                      id={`close-reason-${caseRow.id}`}
                      data-testid={`close-reason-${caseRow.id}`}
                      value={removeReason}
                      onChange={(e) => setRemoveReason(e.target.value)}
                      placeholder="مثال: انتهى العلاج وأُغلق الملف"
                    />
                  </div>

                  <AlertDialogFooter className="gap-2">
                    <AlertDialogCancel>إلغاء</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-amber-600 hover:bg-amber-700"
                      data-testid={`close-case-confirm-${caseRow.id}`}
                      onClick={(e) => { e.preventDefault(); closeCase.mutate(); }}
                    >إغلاق الحالة</AlertDialogAction>
                  </AlertDialogFooter>
                </>
              )}
            </AlertDialogContent>
          </AlertDialog>
        )}
      </h3>

      {/*  ══ «لم يشترِ» وسببُه (§4.bm) ═══════════════════════════════════════════
          قسمٌ مفتوحٌ بكلفة صفر كان يُقرأ «مسندٌ دُفع ثمنُه وضاع» (واقعةُ سيناء). والقسمُ يبقى مفتوحاً عمداً
          («عاد للشراء»)، فتقول البطاقةُ لماذا هو بلا مال. */}
      {caseRow.notBought && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 space-y-1" data-testid={`case-not-bought-${caseRow.id}`}>
          <div className="font-semibold flex items-center gap-1.5">
            <Ban className="w-4 h-4" />
            لم يشترِ{caseRow.notBought.at ? ` — ${formatDateIraq(caseRow.notBought.at)}` : ""}
          </div>
          <div data-testid={`case-not-bought-reason-${caseRow.id}`}>
            السبب: {caseRow.notBought.reason ?? "لم يُسجَّل سبب"}
          </div>
          {caseRow.notBought.note && <div className="text-amber-800/80">ملاحظة: {caseRow.notBought.note}</div>}
        </div>
      )}

      {/* Financial summary for THIS case */}
      <div className={`grid gap-3 ${canViewCasePayments ? "grid-cols-3" : "grid-cols-1"}`}>
        {/*  ══ **والتحريرُ يخرج من خليةِ الثلث على الهاتف** ══════════════════
            مقيسٌ بمتصفّحٍ حقيقيّ عند ٣٩٠px قبل الإصلاح: الخليةُ ١٠٦px،
            فمربّعُ الإدخال **٤٧×٣٢** وزرّا الحسم **١٦×١٦** وزرُّ القلم
            **١٢×١٢** — وأدنى هدفِ لمسٍ معتمَد ٤٤ (Apple) / ٤٨ (Material).
            فيأخذ المحرِّرُ عرضَ الصفّ كلَّه على الهاتف وحده، **وسطحُ المكتب
            كما كان بحرفه** (`md:` تُعيد كلَّ مقاسٍ إلى قيمته السابقة). */}
        <div className={`rounded-xl p-3 text-center text-slate-700 bg-slate-50 relative${
          editing && canViewCasePayments ? " col-span-3 md:col-span-1" : ""}`}>
          <div className="text-xs opacity-80 flex items-center justify-center gap-1">
            التكلفة
            {(pencilIsSaleCorrection ? correctable.length > 0 : canEditCost && !costWaitsForSale) && !editing && (
              //  الحشوةُ تكبّر هدفَ اللمس، والهامشُ السالب يمنعها من دفع
              //  سطر العنوان — فالشكلُ كما هو والضغطةُ تصير ممكنة.
              //  وفي قسمٍ مُباع يفتح «تصحيح سعر البيع» لمن يصحّحه وحده (§4.gh) — ولغيره لا قلم، فالخادمُ يردّ الكتابةَ الحرّة.
              <button type="button" onClick={onPencil} data-testid={`edit-case-cost-${caseRow.id}`} className="text-primary hover:opacity-70 inline-flex items-center justify-center p-2 -m-2 md:p-0 md:m-0 relative before:absolute before:-inset-2.5 before:content-[''] md:before:hidden" aria-label="تعديل التكلفة">
                <Pencil className="w-3.5 h-3.5 md:w-3 md:h-3" />
              </button>
            )}
          </div>
          {editing ? (
            <div className="flex items-center gap-2 md:gap-1 mt-1">
              <MoneyInput value={draft} onValueChange={setDraft} className="h-11 md:h-8 text-base md:text-sm text-center" />
              <button type="button" disabled={save.isPending} onClick={trySave} className="text-green-600 shrink-0 inline-flex items-center justify-center h-11 w-11 md:h-auto md:w-auto rounded-lg bg-green-50 md:bg-transparent disabled:opacity-50" data-testid={`save-case-cost-${caseRow.id}`} aria-label="حفظ التكلفة"><Check className="w-5 h-5 md:w-4 md:h-4" /></button>
              <button type="button" onClick={() => setEditing(false)} className="text-red-500 shrink-0 inline-flex items-center justify-center h-11 w-11 md:h-auto md:w-auto rounded-lg bg-red-50 md:bg-transparent" aria-label="إلغاء التعديل"><X className="w-5 h-5 md:w-4 md:h-4" /></button>
            </div>
          ) : (
            <div className="font-bold text-sm md:text-base">{fmtIQD(caseRow.cost)}</div>
          )}
          {costWaitsForSale && canEditCost && !editing && (
            <div className="mt-1 text-[11px] leading-snug text-muted-foreground" data-testid={`case-cost-pending-sale-${caseRow.id}`}>
              التكلفة تُحدَّد عند إتمام البيع من «بانتظار الحسم»
            </div>
          )}
          {/*  ══ «بانتظار اعتماد المسؤول» (§4.hh التكملة ٣) — التكلفةُ أعلاه لم تتغيّر، والمطلوبُ تحتها حتى يُحسم. */}
          {pendingCost && !editing && (
            <div className="mt-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-1 text-[11px] leading-snug text-amber-900"
              data-testid={`badge-pending-cost-${caseRow.id}`}
              title={pendingCost.requestedByName ? `طلبه ${pendingCost.requestedByName}` : undefined}>
              <div className="font-semibold">بانتظار اعتماد المسؤول</div>
              <div>المطلوب: {fmtIQD(pendingCost.requestedCost)}</div>
            </div>
          )}
          {editing && soldTotal > 0 && (
            <div className="text-[11px] text-muted-foreground mt-1" data-testid={`case-cost-sold-hint-${caseRow.id}`}>
              أسعار الأجهزة المُباعة في هذا القسم: {fmtIQD(soldTotal)}
            </div>
          )}
          {pencilIsSaleCorrection && (
            <Dialog open={pickDevice} onOpenChange={setPickDevice}>
              <DialogContent className="max-w-sm" dir="rtl" data-testid={`dialog-pick-sale-device-${caseRow.id}`}>
                <DialogHeader><DialogTitle>أيُّ جهازٍ يُصحَّح سعرُه؟</DialogTitle></DialogHeader>
                <p className="text-xs text-muted-foreground">
                  كلفةُ هذا القسم مجموعُ أسعار أجهزته المُباعة، فتُعدَّل بتصحيح سعر الجهاز نفسِه.
                </p>
                <div className="space-y-2">
                  {correctable.map((x) => (
                    <Button key={x.followupId} type="button" variant="outline" className="w-full justify-between"
                      data-testid={`pick-sale-device-${x.followupId}`}
                      onClick={() => { setPickDevice(false); setCorrectingId(x.followupId); }}>
                      <span>{x.sequenceNumber !== null ? `الجهاز #${x.sequenceNumber}` : "الجهاز"} — {x.label}</span>
                      <span className="text-muted-foreground">{fmtIQD(x.approvedPrice)}</span>
                    </Button>
                  ))}
                </div>
              </DialogContent>
            </Dialog>
          )}
          {correcting && (
            <SalePriceCorrection
              key={correcting.followupId}
              followupId={correcting.followupId} patientId={patientId}
              originalPrice={correcting.originalPrice} approvedPrice={correcting.approvedPrice}
              deviceLabel={correctable.length > 1
                ? `${correcting.sequenceNumber !== null ? `#${correcting.sequenceNumber} ` : ""}${correcting.label}` : null}
              drift={correcting.costDrift ?? null}
              hideTrigger open onOpenChange={(v) => { if (!v) setCorrectingId(null); }} />
          )}
          {costRequestsOnly && (
            <Dialog open={requestOpen} onOpenChange={(v) => { if (!requestCost.isPending) setRequestOpen(v); }}>
              <DialogContent className="max-w-sm" dir="rtl" data-testid={`dialog-cost-request-${caseRow.id}`}>
                <DialogHeader><DialogTitle>طلب تعديل التكلفة</DialogTitle></DialogHeader>
                <p className="text-xs text-muted-foreground" data-testid="text-cost-request-only">
                  لا تتغيّر التكلفة الآن — يُرسَل طلبُك إلى المسؤول العام، ويُطبَّق حين يعتمده.
                </p>
                <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">تكلفة قسم {meta(caseRow.caseType).label}:</span>
                  <span dir="ltr" style={{ unicodeBidi: "isolate" }} className="inline-flex flex-wrap items-baseline gap-x-1"
                    data-testid={`cost-request-transition-${caseRow.id}`}>
                    <span dir="auto" style={{ unicodeBidi: "isolate" }} className="text-muted-foreground line-through">{fmtIQD(caseRow.cost)}</span>
                    <span aria-hidden="true">→</span>
                    <b dir="auto" style={{ unicodeBidi: "isolate" }}>{fmtIQD(draft)}</b>
                  </span>
                </div>
                {needsBelowSoldConfirm(draft, soldTotal) && (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5"
                    data-testid={`cost-request-below-sold-${caseRow.id}`}>
                    سعر الأجهزة المُباعة في هذا القسم {fmtIQD(soldTotal)}، والتكلفة المطلوبة أقلّ منه.
                  </p>
                )}
                <div className="space-y-1">
                  <label className="text-sm font-medium" htmlFor={`cost-request-reason-${caseRow.id}`}>سبب التعديل (إلزامي)</label>
                  <Textarea id={`cost-request-reason-${caseRow.id}`} className="text-right" value={requestReason}
                    onChange={(e) => setRequestReason(e.target.value)} placeholder="لماذا تتغيّر التكلفة؟"
                    data-testid={`input-cost-request-reason-${caseRow.id}`} />
                </div>
                <div className="flex gap-2 justify-end">
                  <Button type="button" variant="outline" disabled={requestCost.isPending} onClick={() => setRequestOpen(false)}>إلغاء</Button>
                  <Button type="button" disabled={!requestReason.trim() || requestCost.isPending} onClick={() => requestCost.mutate()}
                    data-testid={`submit-cost-request-${caseRow.id}`}>
                    {requestCost.isPending ? "جارٍ الإرسال..." : "إرسال الطلب إلى المسؤول"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          )}
          <AlertDialog open={confirmBelowSold} onOpenChange={setConfirmBelowSold}>
            <AlertDialogContent dir="rtl">
              <AlertDialogHeader>
                <AlertDialogTitle>هل أنت متأكّد؟</AlertDialogTitle>
                <AlertDialogDescription>
                  سعر الأجهزة المُباعة في هذا القسم {fmtIQD(soldTotal)}، وأنت كتبت {fmtIQD(draft)}.
                  الفرق يُسجَّل تخفيضاً بتاريخ اليوم، ويبقى سعرُ البيع الأصليّ في السجلّ كما هو.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter className="gap-2">
                <AlertDialogCancel data-testid={`cancel-below-sold-${caseRow.id}`}>إلغاء</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => save.mutate()}
                  data-testid={`confirm-below-sold-${caseRow.id}`}
                >
                  نعم، احفظ
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {/*  `canViewCasePayments` — بلا صندوقَي «المدفوع»/«المتبقّي» إطلاقاً
            حين لا تصل القيمتان من الخادم؛ لا صفرَ زائفاً في مكانهما. */}
        {canViewCasePayments && (
          <>
            <StatBox label="المدفوع" value={fmtIQD(caseRow.paid)} tone="green" />
            <StatBox label="المتبقّي" value={fmtIQD(remaining)} tone={(remaining ?? 0) > 0 ? "red" : "green"} />
          </>
        )}
      </div>

      {detailKeys.length > 0 && (
        <div className="rounded-xl border p-3">
          <p className="text-sm font-semibold text-primary mb-2">التفاصيل</p>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
            {detailKeys.map((k) => (
              <div key={k}>
                <div className="text-xs text-muted-foreground">{DETAIL_LABELS[k]}</div>
                <div className="font-medium">{k === "injuryDate" ? formatDateIraq(details[k]) : String(details[k])}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {isDeviceCaseType && <DeviceSheetsBox patientId={patientId} caseType={caseRow.caseType} />}
      {/*  «استمارة مراجع — علاج طبيعي» مكتملةً (§4.da — المرحلةُ الثالثة) — كمستطيل الأجهزة. */}
      {caseRow.caseType === "physiotherapy" && <PhysioSheetBox patientId={patientId} />}
    </Card>
  );
}

function StatBox({ label, value, tone }: { label: string; value: string; tone: "slate" | "green" | "red" }) {
  const toneCls = tone === "green" ? "text-green-700 bg-green-50" : tone === "red" ? "text-red-700 bg-red-50" : "text-slate-700 bg-slate-50";
  return (
    <div className={`rounded-xl p-3 text-center ${toneCls}`}>
      <div className="text-xs opacity-80">{label}</div>
      <div className="font-bold text-sm md:text-base">{value}</div>
    </div>
  );
}
