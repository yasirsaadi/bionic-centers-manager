// طابورُ «بانتظار الحسم / تم الحسم» — شاشةُ عملٍ يومية، لا لوحةَ متابعةٍ
// شاملة. (المرحلة الخامسة، ٢٠٢٦-٠٨-٢٨)
//
// ══ الهدف: لا مريضَ يُفقَد بين المعاينة والحسم ══════════════════════════
// الطبيبُ يوقّع ⟶ المريضُ يظهر هنا تلقائياً ⟶ الاستعلامات/المحاسب/مديرُ
// الفرع/المسؤول يحسم **من هذه الصفحة مباشرةً** بضغطة «إتمام البيع» أو
// «لم يشترِ» — بلا بحثٍ عن المريض ولا فتح ملفّه. وبمجرّد الحسم ينتقل
// الصفُّ إلى «تم الحسم» من تلقاء نفسه: **لا زرَّ «تحديد كمحسوم»** — عضويةُ
// التبويب مُشتقَّةٌ بالكامل من حالة المتابعة القائمة، لا حالةً تُخترَع هنا.
//
// **والحسمُ من نفس مكوّني بطاقة المريض حرفياً**: `ExamPathDecisionActions`
// لمسار المعاينة (`/complete-sale`/`/not-bought`)، و`LegacyDecisionActions`
// للمسار الموروث (`/confirm-purchase`/`/close`، تصحيحٌ حيّ) — نفسُ التحقّق
// ونفسُ `allowedActions` الحارسة لكلٍّ منهما. **بلا حقيقةٍ ماليةٍ جديدة هنا.**
//
// **والنطاقُ يفرضه الخادم**: هذه الشاشة تعرض ما يصلها ضمن فروع الجلسة،
// ومسؤولٌ متعدّدَ الفروع يستطيع تضييقها بفرعٍ واحد — والشارةُ في الشريط
// الجانبيّ تبقى **كلَّ الفروع** بصرف النظر عن هذا الفلتر المحليّ.
//
// **والترتيبُ في الجانب** (تصحيحٌ حيّ): الصفحةُ تحمّل النتيجةَ الكاملة
// أصلاً، فتبديلُ «الأقدم/الأحدث أولاً» فوريٌّ بلا نداءٍ ثانٍ. ضابطٌ واحدٌ
// مرئيّ، **وكلُّ تبويبٍ على افتراضه القديم بحرفه**: «بانتظار الحسم» الأقدمُ
// أولاً، و«تم الحسم» الأحدثُ حسماً أولاً — راجع `post_exam_followups_presentation.ts`.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Loader2, ChevronLeft, ArrowUpDown, AlertTriangle } from "lucide-react";
import { laterPartSaleLine } from "@shared/pending_decision_sale";
import { useBranchSession } from "@/components/BranchGate";
import { ExamPathDecisionActions } from "@/components/ExamPathDecisionActions";
import { LegacyDecisionActions } from "@/components/LegacyDecisionActions";
import {
  DECISION_QUEUE_PAGE_TITLE, DECISION_QUEUE_PAGE_SUBTITLE,
  DECISION_QUEUE_TAB_WAITING, DECISION_QUEUE_TAB_RESOLVED,
  DECISION_QUEUE_SERVICE_FILTERS, DECISION_QUEUE_SERVICE_LABELS,
  DECISION_QUEUE_RESULT_LABELS, actorRoleLabel,
  type DecisionQueueState,
} from "@shared/decision_queue";
import { PRICE_KIND_LABELS } from "@shared/commercial";
import {
  resolvedSaleDiscount, sortWaitingRows, sortResolvedRows, defaultSortDirectionFor,
  type SortDirection,
} from "./post_exam_followups_presentation";
import { BranchChip } from "@/components/BranchChip";

interface Branch { id: number; name: string; }

interface WaitingRow {
  followupId: number;
  patientId: number;
  patientCode: string | null;
  patientName: string;
  branchId: number | null;
  branchName: string | null;
  serviceType: "prosthetic" | "medical_support";
  examDoctorName: string | null;
  examSignedAt: string | null;
  examNotes: string | null;
  originalPrice: number | null;
  approvedPrice: number;
  priceKind: string | null;
  selectedExpertUserId: number | null;
  selectedExpertName: string | null;
  actions: string[];
  /**
   * هل هذه المتابعةُ على مسار المعاينة فعلياً (حلقتُها `service_path='exam'`)؟
   * `false` لصفٍّ يتيم (معاينةٌ موقّعة بلا حلقة) — يبقى ظاهراً هنا بـ«فتح
   * الملف» وحدها، بلا كتلة «إتمام البيع» الحديثة (تصحيحٌ حيّ — راجع
   * `decision_queue_store.ts`).
   */
  examPath: boolean;
  /**
   * **«إلغاء الحسم» — سلطةٌ إدارية يقولها الخادم** (ترحيل ٠٨١).
   *
   * `canCancelDecision && !isTerminal` مقروءةً من الجلسة ونطاقِ الفرع في
   * `server/followup/routes.ts` — **لكلّ صفٍّ حيّ بصرف النظر عن `examPath`**.
   * كانت تُقرأ هنا بـ`(row as any)` وتمرَّر لمسار المعاينة وحده؛ فصارت
   * حقلاً مطبوعاً يمرّ إلى المكوّنين معاً.
   */
  mayCancelDecision: boolean;
  /** أوّلُ بيعِ جزءٍ من «شراء جزء» بعد هذه المعاينة — سطرٌ أصفر (§4.jz). */
  laterPartSaleAt?: string | null;
}

interface ResolvedRow {
  followupId: number;
  patientId: number;
  patientCode: string | null;
  patientName: string;
  branchId: number | null;
  branchName: string | null;
  serviceType: "prosthetic" | "medical_support";
  result: "bought" | "not_bought";
  resolvedByName: string | null;
  resolvedByRole: string | null;
  resolvedAt: string | null;
  originalPrice: number | null;
  approvedPrice: number;
  priceKind: string | null;
  selectedExpertUserId: number | null;
  selectedExpertName: string | null;
  notBoughtReasonText: string | null;
  /** بيعٌ جاهزٌ بلا أمر تصنيع (§4.cu). */
  soldReady?: boolean;
}

const fmtDateTime = (v: string | null) =>
  v ? new Date(v).toLocaleString("ar-IQ-u-nu-latn", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }) : "—";

function ClassificationBadge({ serviceType }: { serviceType: string }) {
  return (
    <Badge variant="outline" className="text-xs" data-testid="badge-service-type">
      {DECISION_QUEUE_SERVICE_LABELS[serviceType] ?? serviceType}
    </Badge>
  );
}

function BranchName({ patientId, patientCode, patientName, branchName }: {
  patientId: number; patientCode: string | null; patientName: string; branchName: string | null;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Link href={`/patients/${patientId}`} className="font-medium hover:underline"
        data-testid={`link-patient-${patientId}`}>
        {patientName}
      </Link>
      <span className="font-mono text-xs text-muted-foreground">{patientCode ?? "—"}</span>
      {branchName ? <span><BranchChip name={branchName} size="xs" /></span> : <span className="text-xs text-muted-foreground">—</span>}
    </div>
  );
}

function WaitingCard({ row }: { row: WaitingRow }) {
  return (
    <Card data-testid={`row-waiting-${row.followupId}`}>
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <BranchName patientId={row.patientId} patientCode={row.patientCode}
            patientName={row.patientName} branchName={row.branchName} />
          <div className="flex items-center gap-2">
            <ClassificationBadge serviceType={row.serviceType} />
            <Link href={`/patients/${row.patientId}`}>
              <Button variant="ghost" size="sm" data-testid={`button-open-${row.followupId}`}>
                فتح الملف <ChevronLeft className="h-4 w-4" />
              </Button>
            </Link>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-3">
          <div>
            <span className="block text-[11px]">تاريخ المعاينة</span>
            <span className="text-foreground">{fmtDateTime(row.examSignedAt)}</span>
          </div>
          <div>
            <span className="block text-[11px]">طبيب المعاينة</span>
            <span className="text-foreground">{row.examDoctorName ?? "—"}</span>
          </div>
        </div>
        {row.laterPartSaleAt && (
          <div role="alert" data-testid={`later-part-sale-${row.followupId}`}
            className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{laterPartSaleLine(row.laterPartSaleAt, Boolean(row.mayCancelDecision))}</span>
          </div>
        )}
        {/*  ══ مسارُ المعاينة (`examPath=true`) ⟶ «إتمام البيع»/«لم يشترِ»
            الحديثان — بلا تغيير ═══════════════════════════════════════════ */}
        {row.examPath && (
          <ExamPathDecisionActions
            followupId={row.followupId}
            patientId={row.patientId}
            branchId={row.branchId}
            actions={row.actions}
            mayCancelDecision={Boolean(row.mayCancelDecision)}
            examNotes={row.examNotes}
            prefill={{
              originalPrice: row.originalPrice,
              approvedPrice: row.approvedPrice,
              priceKind: row.priceKind,
              selectedExpertUserId: row.selectedExpertUserId,
            }}
          />
        )}
        {/*  ══ صفٌّ يتيم (`examPath=false`) ⟶ «اشترى»/«لم يشترِ» الموروثان
            (تصحيحٌ حيّ) ═══════════════════════════════════════════════════
            معاينةٌ موقّعة بلا حلقةٍ (`device_episode_id IS NULL`) ليست على
            مسار المعاينة — الحسمُ لها كان مقصوراً على «فتح الملف» رغم أن
            ملفّ المريض يعرض له القرارَ مباشرةً. صار الطابورُ يعرضه هنا
            أيضاً بنفس الأفعال المصرَّح بها من الخادم (`allowedActions`) —
            **لا مسارَ بيعٍ ثانياً يُخترَع**، نفسُ البابين القديمين
            `/confirm-purchase`/`/close`. و«فتح الملف» يبقى متاحاً دائماً. */}
        {/*  ══ **والشرطُ «أفعالٌ عادية أو صلاحيةُ إلغاء»** (ترحيل ٠٨١) ═════
            `row.actions.length > 0` وحدها كانت تحجب الصفَّ كلَّه حين تفرغ
            القائمة — ومديرُ فرعٍ أمام صفٍّ موروثٍ في `price_approval_pending`
            يقع في ذلك بالضبط: `allowedActions` تُرجع له `[]`، فلا يجد زرّاً
            ولا حتى «إلغاء الحسم» الذي يملكه فعلاً. */}
        {!row.examPath && (row.actions.length > 0 || row.mayCancelDecision) && (
          <div className="flex flex-wrap gap-2">
            <LegacyDecisionActions
              followupId={row.followupId}
              patientId={row.patientId}
              branchId={row.branchId}
              actions={row.actions}
              mayCancelDecision={Boolean(row.mayCancelDecision)}
              followup={{
                approvedPrice: row.approvedPrice,
                selectedExpertUserId: row.selectedExpertUserId,
                selectedExpertName: row.selectedExpertName,
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ResolvedCard({ row }: { row: ResolvedRow }) {
  const bought = row.result === "bought";
  //  **الخصمُ بدالّةٍ خالصةٍ واحدة، لكلّ الأنواع الثلاثة معاً** (تصحيحٌ
  //  لاحقٌ ثانٍ — كانت مخصَّصةً بـ`priceKind === "discount"` وحدها، فبيعٌ
  //  مجّانيٌّ (خصمُ ١٠٠٪) كان يُعرَض بخصمٍ صفر). التفصيلُ والاختبارُ في
  //  `post_exam_followups_presentation.ts` — منطقٌ خالص، لا يتكرّر هنا.
  const discount = resolvedSaleDiscount(row);
  return (
    <Card data-testid={`row-resolved-${row.followupId}`}>
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <BranchName patientId={row.patientId} patientCode={row.patientCode}
            patientName={row.patientName} branchName={row.branchName} />
          <div className="flex items-center gap-2">
            <ClassificationBadge serviceType={row.serviceType} />
            <Badge className={bought ? "bg-green-600" : "bg-gray-500"}
              data-testid={`badge-result-${row.followupId}`}>
              {DECISION_QUEUE_RESULT_LABELS[row.result]}
            </Badge>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-4">
          <div>
            <span className="block text-[11px]">حُسم بواسطة</span>
            <span className="text-foreground">{row.resolvedByName ?? "—"}</span>
          </div>
          <div>
            <span className="block text-[11px]">الصفة</span>
            <span className="text-foreground" data-testid={`text-resolver-role-${row.followupId}`}>
              {actorRoleLabel(row.resolvedByRole)}
            </span>
          </div>
          <div>
            <span className="block text-[11px]">وقت الحسم</span>
            <span className="text-foreground">{fmtDateTime(row.resolvedAt)}</span>
          </div>
        </div>
        {bought ? (
          <div className="grid grid-cols-2 gap-2 rounded-md bg-green-50 p-2.5 text-xs sm:grid-cols-4"
            data-testid={`grid-sale-${row.followupId}`}>
            <div>
              <span className="block text-muted-foreground">السعر الأصلي</span>
              <span className="font-medium">
                {(row.originalPrice ?? row.approvedPrice).toLocaleString("en-US")} د.ع
              </span>
            </div>
            <div>
              <span className="block text-muted-foreground">الخصم</span>
              <span className="font-medium">{(discount ?? 0).toLocaleString("en-US")} د.ع</span>
            </div>
            <div>
              <span className="block text-muted-foreground">السعر النهائي</span>
              <span className="font-medium">
                {row.priceKind === "free" ? "مجاني (0 د.ع)" : `${row.approvedPrice.toLocaleString("en-US")} د.ع`}
              </span>
              {row.priceKind && (
                <span className="mr-1 text-muted-foreground">
                  ({PRICE_KIND_LABELS[row.priceKind as keyof typeof PRICE_KIND_LABELS] ?? row.priceKind})
                </span>
              )}
            </div>
            <div>
              <span className="block text-muted-foreground">الخبير</span>
              <span className="font-medium">
                {row.selectedExpertName
                  ?? (row.selectedExpertUserId ? `#${row.selectedExpertUserId}` : row.soldReady ? "لا خبير — جاهز" : "—")}
              </span>
            </div>
          </div>
        ) : (
          <div className="rounded-md bg-gray-50 p-2.5 text-xs" data-testid={`text-not-bought-reason-${row.followupId}`}>
            <span className="text-muted-foreground">السبب: </span>
            <span className="text-foreground">{row.notBoughtReasonText ?? "—"}</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function PostExamFollowups() {
  const session = useBranchSession() as any;
  const [tab, setTab] = useState<DecisionQueueState>("waiting");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [branchFilter, setBranchFilter] = useState<string>("all");
  //  ══ افتراضٌ مستقلٌّ لكلّ تبويب — ضابطٌ واحد مرئيّ (تصحيحٌ لاحق) ══════════
  //  «بانتظار الحسم» يبقى الأقدمَ أولاً كما كان دائماً (`examSignedAt ASC`)،
  //  و«تم الحسم» يبقى الأحدثَ حسماً أولاً كما كان دائماً (`resolvedAt
  //  DESC`) — حالتان مستقلّتان بافتراضَيهما الأصليَّين، لا حالةٌ واحدة
  //  مشتركة كانت تفرض قيمةً ابتدائية واحدة على التبويبين معاً (وتقلب بذلك
  //  افتراضَ «تم الحسم» بصمت). **والضابطُ المرئيّ يبقى واحداً**: يعرض
  //  ويُغيِّر اتجاهَ التبويب الحاليّ وحده، وكلا الاتجاهين متاحان في كلا
  //  التبويبين. راجع `post_exam_followups_presentation.ts`.
  const [waitingSortDir, setWaitingSortDir] = useState<SortDirection>(
    () => defaultSortDirectionFor("waiting"));
  const [resolvedSortDir, setResolvedSortDir] = useState<SortDirection>(
    () => defaultSortDirectionFor("resolved"));
  const sortDir = tab === "waiting" ? waitingSortDir : resolvedSortDir;
  const setSortDir = tab === "waiting" ? setWaitingSortDir : setResolvedSortDir;

  //  فلترةُ الفرع تُعرَض فقط لمن يملك أكثر من فرعٍ فعلياً — مسؤولٌ عام أو
  //  مديرُ فرعٍ/موظّفٌ متعدّدُ الفروع. القائمةُ نفسُها المستعملة في شاشة
  //  التصنيع (`/api/branches` للمسؤول، أو فروع الجلسة لغيره).
  const isAdmin = Boolean(session?.isAdmin);
  const accessible: number[] = Array.isArray(session?.accessibleBranches)
    ? session.accessibleBranches : [];
  const showBranchFilter = isAdmin || accessible.length > 1;
  const { data: allBranches = [] } = useQuery<Branch[]>({
    queryKey: ["/api/branches"],
    enabled: isAdmin,
  });
  const { data: myBranches = [] } = useQuery<Branch[]>({
    queryKey: ["/api/branches", "accessible"],
    queryFn: async () => {
      const res = await fetch("/api/branches", { credentials: "include" });
      if (!res.ok) return [];
      const rows: Branch[] = await res.json();
      return rows.filter((b) => accessible.includes(b.id));
    },
    enabled: !isAdmin && accessible.length > 1,
  });
  const branchOptions = isAdmin ? allBranches : myBranches;

  const queryString = () => {
    const p = new URLSearchParams({ state: tab });
    if (serviceFilter !== "all") p.set("serviceType", serviceFilter);
    if (branchFilter !== "all") p.set("branchId", branchFilter);
    return p.toString();
  };

  const { data, isLoading } = useQuery<{ rows: (WaitingRow | ResolvedRow)[]; total: number }>({
    queryKey: ["/api/followups/decision-queue", tab, serviceFilter, branchFilter],
    queryFn: async () => {
      const res = await fetch(`/api/followups/decision-queue?${queryString()}`,
        { credentials: "include" });
      if (!res.ok) throw new Error("تعذّر تحميل الطابور");
      return res.json();
    },
  });

  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  //  ══ ترتيبٌ في الجانب — النتيجةُ كاملةٌ أصلاً (تصحيحٌ حيّ) ═════════════
  //  مفتاحٌ مختلف لكلّ تبويب (`examSignedAt`/`resolvedAt`)، واتجاهٌ مختلفٌ
  //  مستقلّ لكلّ تبويب أيضاً (`sortDir` أعلاه) — لا نداءَ خادمٍ ثانٍ ولا
  //  تغييرَ في ترتيب/تصفّح النقطة نفسها.
  const sortedRows = useMemo(() => (
    tab === "waiting"
      ? sortWaitingRows(rows as WaitingRow[], sortDir)
      : sortResolvedRows(rows as ResolvedRow[], sortDir)
  ), [rows, tab, sortDir]);

  return (
    <div className="space-y-6" dir="rtl">
      <div>
        <h1 className="text-2xl font-bold" data-testid="text-followups-title">
          {DECISION_QUEUE_PAGE_TITLE}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">{DECISION_QUEUE_PAGE_SUBTITLE}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={tab} onValueChange={(v) => setTab(v as DecisionQueueState)}>
          <TabsList>
            <TabsTrigger value="waiting" data-testid="tab-waiting">
              {DECISION_QUEUE_TAB_WAITING}
            </TabsTrigger>
            <TabsTrigger value="resolved" data-testid="tab-resolved">
              {DECISION_QUEUE_TAB_RESOLVED}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          {/*  ══ ضابطُ الترتيب — عنصرٌ واحدٌ مضغوط، يعرض اتجاهَ التبويب
              الحاليّ ويُغيِّره وحده (كلٌّ منهما بافتراضه وحالته
              المستقلّة) ═══════════════════════════════════════════════ */}
          <Select value={sortDir} onValueChange={(v) => setSortDir(v as SortDirection)}>
            <SelectTrigger className="w-[130px] gap-1" data-testid="select-sort-direction">
              <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="asc" data-testid="option-sort-asc">الأقدم أولاً</SelectItem>
              <SelectItem value="desc" data-testid="option-sort-desc">الأحدث أولاً</SelectItem>
            </SelectContent>
          </Select>
          {showBranchFilter && (
            <Select value={branchFilter} onValueChange={setBranchFilter}>
              <SelectTrigger className="w-[140px]" data-testid="select-branch-filter">
                <SelectValue placeholder="الفرع" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الفروع</SelectItem>
                {branchOptions.map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {DECISION_QUEUE_SERVICE_FILTERS.map((f) => (
            <Button key={f.key} type="button" size="sm"
              variant={serviceFilter === f.key ? "default" : "outline"}
              onClick={() => setServiceFilter(f.key)}
              data-testid={`button-filter-${f.key}`}>
              {f.label}
            </Button>
          ))}
        </div>
      </div>

      <p className="text-xs text-muted-foreground" data-testid="text-total-count">
        {total} {tab === "waiting" ? "بانتظار الحسم" : "محسوم"}
      </p>

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : sortedRows.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground py-12" data-testid="text-followups-empty">
          {tab === "waiting" ? "لا يوجد مَن ينتظر الحسم." : "لا شيء محسوم بعد ضمن هذه الفلترة."}
        </p>
      ) : (
        <div className="space-y-3">
          {tab === "waiting"
            ? (sortedRows as WaitingRow[]).map((r) => <WaitingCard key={r.followupId} row={r} />)
            : (sortedRows as ResolvedRow[]).map((r) => <ResolvedCard key={r.followupId} row={r} />)}
        </div>
      )}
    </div>
  );
}
