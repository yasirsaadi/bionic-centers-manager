import { Fragment, useMemo, useState } from "react";
import { scrollPageToTop } from "@/lib/scroll_top";
import { useIsMobile } from "@/hooks/use-mobile";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useBranchSession } from "@/components/BranchGate";
import { usePermissions } from "@/hooks/usePermissions";
import { resolveManufacturingView } from "./manufacturing_view_mode";
import {
  bucketCounts, ordersInBucket, nextBucket, bucketDef, type BucketTone,
} from "./manufacturing_buckets";
import { rowToneOf } from "./manufacturing_row_tone";
import {
  MANUFACTURING_SORTS, MANUFACTURING_SORT_LABELS, manufacturingSortKey, nameInitialOf, readManufacturingSort, sortManufacturingOrders,
  type ManufacturingSort,
} from "./manufacturing_sort";
import { TRIAL_CALL_STATE_EXPERT_LABELS, type TrialCallState } from "@shared/trial_socket";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Wrench, Search, AlertTriangle, ArrowDownUp, Printer, SlidersHorizontal } from "lucide-react";
import { STALE_NO_DATE_DAYS } from "@shared/expert_open_orders";
import {
  STAGE_LABELS, STATUS_LABELS, STATUSES, SERVICE_TYPE_LABELS, REASON_CODE_LABELS, BUILD_STAGES,
} from "@shared/manufacturing";
import { BranchChip } from "@/components/BranchChip";
import { LateCapHeldBadge, LateExclusionBadge } from "@/components/manufacturing/LateCapPieces";
import { TransfersOutPanel, fmtTransferDate } from "@/components/manufacturing/TransfersOutPanel";

interface OrderCard {
  id: number; patientId: number; patientName: string; branchId: number; branchName: string | null;
  serviceType: string; itemType: string | null; currentStage: string; status: string;
  expertUserId: number; expertName: string | null; assignedAt: string | null; startedAt: string | null;
  //  آخرُ تحويلٍ من خبيرٍ إلى خبير (§4.ee) — «الأحدث أولاً» يرتّب بوصول الأمر إلى خبيره الحاليّ.
  reassignedAt?: string | null;
  //  §4.ju — متى استلم الخبيرُ الحاليّ الأمرَ بالتحويل ومِمَّن.
  transferReceived?: { at: string; fromName: string | null } | null;
  expectedDeliveryDate: string | null; completedAt: string | null; finalResult: string | null;
  reworkCount: number; daysInStage: number; isOverdue: boolean;
  //  سببُ التوقّف الحاليّ — يرسله `listOrders` منذ ٢٠٢٦-٠٨-٣١،
  //  وكانت الشاشةُ تُسقطه فلا تعرف متأخّراً بعذرٍ من متأخّرٍ بلا عذر.
  holdReasonCode: string | null; holdNote: string | null;
  //  القالبُ الاختباري (§4.bz).
  trialAwaiting?: boolean; trialFinalDate?: string | null; trialSocketCount?: number; trialCallState?: TrialCallState;
  //  طلبُ إلغاءٍ معلَّق ينتظر المديرَ أو المسؤول (§4.gd).
  cancelRequestedAt?: string | null;
  //  §4.jt — إسنادٌ فوق حدّ المتأخرين ينتظر اعتماد المالك، وحالُ طلب الإخراج من العدّاد.
  lateCapHeld?: boolean;
  lateExclusion?: "pending" | "approved" | null;
}

interface Branch { id: number; name: string; }

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" });
}

function statusTone(status: string): string {
  if (status === "completed") return "bg-green-100 text-green-800 border-green-200";
  if (status === "cancelled") return "bg-slate-100 text-slate-600 border-slate-200";
  if (status === "technical_rework") return "bg-red-100 text-red-800 border-red-200";
  if (status.startsWith("waiting") || status === "medical_hold") return "bg-amber-100 text-amber-800 border-amber-200";
  return "bg-blue-100 text-blue-800 border-blue-200";
}

//  ألوانُ شرائط التصنيف — **سلاسلُ أصنافٍ كاملة لا مركَّبة**: ماسحُ
//  أدوات التنسيق يقرأ النصَّ الحرفيّ، فاسمٌ يُبنى بالدمج لا يصل الحزمةَ
//  فيخرج الشريطُ بلا لون.
const CHIP_TONE: Record<BucketTone, string> = {
  blue: "bg-blue-100 text-blue-800 border-blue-200 hover:bg-blue-200",
  amber: "bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-200",
  red: "bg-red-100 text-red-800 border-red-200 hover:bg-red-200",
  green: "bg-green-100 text-green-800 border-green-200 hover:bg-green-200",
};
const CHIP_RING: Record<BucketTone, string> = {
  blue: "ring-blue-500",
  amber: "ring-amber-500",
  red: "ring-red-500",
  green: "ring-green-500",
};

//  ══ صفُّ الأمر — اللونُ يقول الحالةَ، والاسمُ يُقرأ أوّلاً ══════════════
//  كان الاسمُ محشوراً في سطرٍ واحد مع الشارات فينضغط على الهاتف، وكان
//  اللونُ حاشيةً حمراء رفيعة للمتأخّر وحده — فلا يفرّق بين متأخّرٍ بعذرٍ
//  ومتأخّرٍ بلا عذر. والقرارُ كلُّه في `manufacturing_row_tone` ليُختبَر
//  دخلاً وخرجاً، فلا قاعدةَ لونٍ ثانيةٌ مكتوبةٌ هنا.
function OrderRow({ o }: { o: OrderCard }) {
  const t = rowToneOf(o);
  return (
    <Link href={`/manufacturing/orders/${o.id}`}>
      <Card className={`hover:shadow-sm transition-shadow cursor-pointer ${t.cardClass}`}>
        <CardContent className="px-4 py-3">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0 flex-1">
              {/* الاسمُ سطرٌ قائمٌ بذاته — لا ينضغط بين الشارات */}
              <div className="text-base font-bold leading-tight break-words">{o.patientName}</div>
              <div className="flex items-center gap-2 flex-wrap mt-1">
                <Badge variant="outline" className="text-xs">{SERVICE_TYPE_LABELS[o.serviceType as "prosthetic"] ?? o.serviceType}</Badge>
                {o.itemType && <span className="text-xs text-muted-foreground">{o.itemType}</span>}
                {o.isOverdue && (
                  <Badge className={`text-xs gap-1 ${t.overdueBadgeClass}`}>
                    <AlertTriangle className="w-3 h-3" /> {t.overdueBadgeLabel}
                  </Badge>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {o.branchName ? <BranchChip name={o.branchName} size="xs" /> : <span>الفرع: —</span>}
                <span>الخبير: {o.expertName ?? "—"}</span>
                <span>الإسناد: {fmtDate(o.assignedAt)}</span>
                {/*  التحويلُ يقول لماذا صعد الأمرُ في «الأحدث أولاً» (§4.ee). */}
                {/*  §4.ju — ومِمَّن ومتى استلمه الخبيرُ الحاليّ: يراه الجديدُ والمسؤولُ والمدير. */}
                {o.transferReceived
                  ? <span data-testid={`row-reassigned-${o.id}`} className="text-violet-800 font-semibold">
                      استُلم{o.transferReceived.fromName ? ` من ${o.transferReceived.fromName}` : " بالتحويل"}: {fmtTransferDate(o.transferReceived.at)}
                    </span>
                  : o.reassignedAt && <span data-testid={`row-reassigned-${o.id}`}>آخر تحويل: {fmtDate(o.reassignedAt)}</span>}
                <span>التسليم المتوقّع: {fmtDate(o.expectedDeliveryDate)}</span>
                <span>في المرحلة منذ {o.daysInStage} يوم</span>
                {o.reworkCount > 0 && <span>إعادة عمل فني: {o.reworkCount}</span>}
              </div>
              {/* السببُ كاملاً — لا يظهر إلّا حين يحمله الأمرُ فعلاً (لا استنتاج) */}
              {/* القالبُ الاختباري — موعدُ النهائي وما تفعله الاستعلاماتُ اليوم (للعلم: الاتصالُ لها وحدها) */}
              {o.trialAwaiting && (
                <div className="text-xs text-sky-900 bg-sky-50 border border-sky-300 rounded px-2 py-1 mt-1.5 inline-block"
                  data-testid={`row-trial-${o.id}`}>
                  🦿 قالب اختباري{(o.trialSocketCount ?? 0) > 1 ? ` (${o.trialSocketCount})` : ""} — موعد القالب النهائي: <b>{fmtDate(o.trialFinalDate ?? null)}</b>
                  <span className="text-sky-800"> · {o.trialCallState ? TRIAL_CALL_STATE_EXPERT_LABELS[o.trialCallState] : "لم يحن موعد الاتصال"}</span>
                </div>
              )}
              {t.reason && !o.trialAwaiting && (
                <div className="text-xs text-amber-800 bg-amber-100 border border-amber-200 rounded px-2 py-1 mt-1.5 inline-block">
                  {t.reason.prefix}: {t.reason.label}
                  {t.reason.note && <span className="text-amber-700"> — {t.reason.note}</span>}
                </div>
              )}
            </div>
            <div className="text-left flex flex-col items-end gap-1 shrink-0">
              <Badge variant="outline" className={`text-xs ${statusTone(o.status)}`}>{STATUS_LABELS[o.status] ?? o.status}</Badge>
              {o.cancelRequestedAt && o.status !== "cancelled" && o.status !== "completed" && (
                <Badge variant="outline" className="text-xs border-rose-300 bg-rose-50 text-rose-800" data-testid={`badge-cancel-request-${o.id}`}>طلب إلغاء — بانتظار المدير</Badge>
              )}
              {o.lateCapHeld && o.status !== "cancelled" && o.status !== "completed" && <LateCapHeldBadge />}
              {o.status !== "cancelled" && o.status !== "completed" && <LateExclusionBadge state={o.lateExclusion} />}
              <span className="text-xs font-medium text-slate-700">{STAGE_LABELS[o.currentStage] ?? o.currentStage}</span>
            </div>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

export default function Manufacturing() {
  const session = useBranchSession();
  const permissions = usePermissions();
  //  **الدورُ وحدَه لا يكفي**: الشريطُ الجانبيُّ و`my-orders` يقبلان
  //  `canWorkAsExpert` كذلك، فكانت الصفحةُ وحدها تقرأ الدورَ فتُرسل
  //  صاحبَ القدرة إلى `/orders` فيرى لوحةً فارغة. والقرارُ صار في
  //  `manufacturing_view_mode` ليُختبَر دخلاً وخرجاً.
  const { isAdmin, isManager, expertOnly, endpoint } = resolveManufacturingView({
    isAdmin: session?.isAdmin,
    role: session?.role,
    roles: session?.roles,
    canWorkAsExpert: permissions.canWorkAsExpert,
  });
  const accessible = session?.accessibleBranches ?? [];

  const [search, setSearch] = useState("");
  //  البحث يقع في الخادم، فيُهدَّأ بنفس مهلة سجلّ المرضى.
  const debouncedSearch = useDebouncedSearch(search);
  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [serviceFilter, setServiceFilter] = useState<string>("all");
  //  **تصنيعٌ كامل أم صيانة** (طلبُ المالك ٢٠٢٦-١٠-٠٣) — يتركّب مع «مكتملون اليوم» وبقيّة المرشِّحات.
  const [purposeFilter, setPurposeFilter] = useState<string>("all");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [expertFilter, setExpertFilter] = useState<string>("all");
  //  **«مرشّحات أخرى»** (طلبُ المالك ٢٠٢٦-١١-٠٨ — رأسُ الصفحة كان يدفع أوّلَ مريضٍ ٨٠٠ نقطة): النوعُ والعمليةُ والمرحلةُ والحالة
  //  تُطوى تحت زرٍّ يحمل عددَ المفعَّل منها — فلا يختفي مرشِّحٌ مفعَّل عن العين. وعلى الهاتف يُطوى معها الفرعُ والخبيرُ والترتيب.
  const [moreOpen, setMoreOpen] = useState(false);
  const isMobile = useIsMobile();
  //  التصنيفُ المختار من الشرائط — `null` يعني «كلَّها». وهو **فوق**
  //  مرشِّحات الخادم لا بدلاً منها، فيتركّب مع الخبير والفرع والبحث.
  const [bucket, setBucket] = useState<string | null>(null);
  //  ══ **الترتيب** (§4.ee) — «الأحدث أولاً» أو «حسب الاسم»، محفوظٌ لكلّ مستخدمٍ على جهازه. ══
  const sortKey = manufacturingSortKey(session?.userId);
  const [sortMode, setSortModeState] = useState<ManufacturingSort>(() => {
    try { return readManufacturingSort(localStorage.getItem(sortKey)); } catch { return "newest"; }
  });
  const setSortMode = (v: string) => {
    const m = readManufacturingSort(v);
    setSortModeState(m);
    try { localStorage.setItem(sortKey, m); } catch { /* الترتيبُ يبقى للصفحة وحدها */ }
  };

  const { data: branches = [] } = useQuery<Branch[]>({
    queryKey: ["/api/branches"],
    enabled: isAdmin || isManager,
  });

  // Build the server query string from active filters.
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (debouncedSearch) p.set("search", debouncedSearch);
    if (serviceFilter !== "all") p.set("serviceType", serviceFilter);
    if (purposeFilter !== "all") p.set("purpose", purposeFilter);
    if (stageFilter !== "all") p.set("stage", stageFilter);
    if (statusFilter !== "all") p.set("status", statusFilter);
    if (branchFilter !== "all") p.set("branchId", branchFilter);
    if (!expertOnly && expertFilter !== "all") p.set("expertUserId", expertFilter);
    return p.toString();
  }, [debouncedSearch, serviceFilter, purposeFilter, stageFilter, statusFilter, branchFilter, expertFilter, expertOnly]);

  const { data: orders = [], isLoading } = useQuery<OrderCard[]>({
    queryKey: [endpoint, qs],
    queryFn: async () => {
      const res = await fetch(`${endpoint}?${qs}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: overview } = useQuery<any>({
    queryKey: ["/api/manufacturing/overview", branchFilter],
    queryFn: async () => {
      const p = branchFilter !== "all" ? `?branchId=${branchFilter}` : "";
      const res = await fetch(`/api/manufacturing/overview${p}`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: isAdmin || isManager,
  });

  // Client-side buckets (from the fetched list) for the summary chips.
  const nowDay = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Baghdad" });
  const nowMonth = nowDay.slice(0, 7);
  //  **العددُ والقائمةُ من مصدرٍ واحد** (`manufacturing_buckets`): الشريطُ
  //  يقول «متأخرون ٢١» وضغطُه يعرض الواحدَ والعشرين بعينهم — لأن كليهما
  //  من `orders` نفسِها بعد مرشِّحات الخادم.
  const chips = useMemo(() => bucketCounts(orders, nowMonth, nowDay), [orders, nowMonth, nowDay]);
  const visibleOrders = useMemo(
    () => sortManufacturingOrders(ordersInBucket(orders, bucket, nowMonth, nowDay), sortMode),
    [orders, bucket, nowMonth, nowDay, sortMode]);
  const activeBucket = bucketDef(bucket);

  const experts: { expertUserId: number; expertName: string }[] = overview?.experts ?? [];

  //  المرشِّحاتُ المطويّة المفعَّلة — رقمُ الزرّ. والفرعُ والخبيرُ يُعدّان على الهاتف وحده حيث يُطويان معها.
  const showBranch = isAdmin || isManager;
  const showExpert = (isAdmin || isManager) && experts.length > 0;
  //  وفرعُ الخبير ذي الفروع المتعدّدة يُطوى على الهاتف كذلك (مراجعة Codex على #726).
  const showExpertBranch = expertOnly && accessible.length > 1;
  const hiddenActive = [serviceFilter, purposeFilter, stageFilter, statusFilter].filter((v) => v !== "all").length
    + (isMobile ? [showBranch || showExpertBranch ? branchFilter : "all", showExpert ? expertFilter : "all"].filter((v) => v !== "all").length : 0);

  const expertBranchSelect = showExpertBranch && (
    <Select value={branchFilter} onValueChange={setBranchFilter}>
      <SelectTrigger className="w-[140px] h-9"><SelectValue placeholder="الفرع" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">كل فروعي</SelectItem>
        {accessible.map((b) => <SelectItem key={b} value={String(b)}>#{b}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  const branchSelect = showBranch && (
    <Select value={branchFilter} onValueChange={setBranchFilter}>
      <SelectTrigger className="w-[140px] h-9"><SelectValue placeholder="الفرع" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">كل الفروع</SelectItem>
        {branches.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
  const expertSelect = showExpert && (
    <Select value={expertFilter} onValueChange={setExpertFilter}>
      <SelectTrigger className="w-[150px] h-9"><SelectValue placeholder="الخبير" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">كل الخبراء</SelectItem>
        {experts.map((e) => <SelectItem key={e.expertUserId} value={String(e.expertUserId)}>{e.expertName}</SelectItem>)}
      </SelectContent>
    </Select>
  );
  const sortSelect = (
    <Select value={sortMode} onValueChange={setSortMode}>
      <SelectTrigger className="w-[160px] h-9" data-testid="select-sort" aria-label="ترتيب القائمة">
        <ArrowDownUp className="w-4 h-4 text-muted-foreground shrink-0" />
        <SelectValue placeholder="الترتيب" />
      </SelectTrigger>
      <SelectContent>
        {MANUFACTURING_SORTS.map((m) => <SelectItem key={m} value={m}>{MANUFACTURING_SORT_LABELS[m]}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <div className="max-w-6xl mx-auto" dir="rtl">
      {/*  ══ **رأسٌ مضغوط** (طلبُ المالك ٢٠٢٦-١١-٠٨، بنموذجٍ وافق عليه قبل التنفيذ): العنوانُ وأرقامُ اللوحة في سطرٍ واحد،
          والمرشِّحاتُ صفٌّ واحد و«مرشّحات أخرى»، والشرائطُ أصغر — فيظهر أوّلُ مريضٍ في ربع المسافة. ══ */}
      <div className="mb-3 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Wrench className="w-5 h-5 text-primary" />
            تصنيع الأطراف والمساند
          </h1>
          {expertOnly && (
            <p className="text-xs text-muted-foreground mt-0.5">الحالات المسندة إليك — تابع مراحل التصنيع وسجّل إعادة العمل والنتائج.</p>
          )}
        </div>
        {/*  «أمر تصنيع لمريض موجود» خرج من هنا (§4.bp): كان يُنشئ أمراً بلا معاينةٍ ولا كلفة.
            الجهازُ الجديد بابُه «إضافة خدمة جديدة» ⟵ معاينة ⟵ «إتمام البيع» في ملفّ المريض. */}
        {/*  **أرقامُ اللوحة شريطٌ واحد** — وما تقوله الشرائطُ تحته لا يتكرّر هنا (قرارُ المالك ٢٠٢٦-١١-٠٨):
            «جاهز للتسليم» و«متأخرة بدون عذر» و«متأخرة بعذر» شرائطُ تُضغَط بأعدادها، فبقي ما لا شريطَ له. */}
        {(isAdmin || isManager) && overview && (
          <div className="flex rounded-lg border bg-white overflow-hidden" data-testid="mfg-summary">
            <StatTile label="الإجمالي" value={overview.totals.total} />
            <StatTile label="لم تتحرّك ≥14 يوم" value={overview.totals.stale} tone="amber" />
            <StatTile label="مكتملة" value={overview.totals.completed} />
          </div>
        )}
      </div>

      {/*  §4.ju — ما حُوِّل من الخبير إلى غيره: متى ولمن (للخبير وحده، ولا يظهر بلا تحويل). */}
      {expertOnly && <TransfersOutPanel />}

      {/* Filters — صفٌّ واحد، والباقي تحت «مرشّحات أخرى» */}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="بحث باسم المريض…" className="pr-9 h-9" />
        </div>
        {!isMobile && expertBranchSelect}
        {!isMobile && branchSelect}
        {!isMobile && expertSelect}
        {!isMobile && sortSelect}
        <Button
          type="button" variant="outline" size="sm"
          className={`h-9 gap-1.5 ${hiddenActive > 0 ? "border-teal-300 bg-teal-50 text-teal-900" : ""}`}
          aria-expanded={moreOpen} aria-controls="mfg-more-filters"
          onClick={() => setMoreOpen((v) => !v)} data-testid="button-more-filters"
        >
          <SlidersHorizontal className="w-4 h-4" />
          {isMobile ? "المرشّحات" : "مرشّحات أخرى"}
          {hiddenActive > 0 && (
            <span className="rounded-full bg-teal-700 text-white text-[11px] leading-[18px] px-1.5" data-testid="badge-more-filters">{hiddenActive}</span>
          )}
        </Button>
      </div>
      {moreOpen && (
        <div id="mfg-more-filters" className="flex flex-wrap items-center gap-2 mb-2 p-2 rounded-lg border bg-slate-50" data-testid="more-filters">
          {isMobile && expertBranchSelect}
          {isMobile && branchSelect}
          {isMobile && expertSelect}
          {isMobile && sortSelect}
          <Select value={serviceFilter} onValueChange={setServiceFilter}>
            <SelectTrigger className="w-[140px] h-9"><SelectValue placeholder="النوع" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الأنواع</SelectItem>
              <SelectItem value="prosthetic">أطراف صناعية</SelectItem>
              <SelectItem value="medical_support">مساند طبية</SelectItem>
            </SelectContent>
          </Select>
          <Select value={purposeFilter} onValueChange={setPurposeFilter}>
            <SelectTrigger className="w-[150px] h-9" data-testid="select-purpose"><SelectValue placeholder="العملية" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">تصنيع وصيانة</SelectItem>
              <SelectItem value="initial_build">تصنيع كامل</SelectItem>
              <SelectItem value="maintenance">صيانة</SelectItem>
              <SelectItem value="followup">متابعة</SelectItem>
            </SelectContent>
          </Select>
          <Select value={stageFilter} onValueChange={setStageFilter}>
            <SelectTrigger className="w-[170px] h-9"><SelectValue placeholder="المرحلة" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل المراحل</SelectItem>
              {BUILD_STAGES.map((st) => <SelectItem key={st} value={st}>{STAGE_LABELS[st]}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[140px] h-9"><SelectValue placeholder="الحالة" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الحالات</SelectItem>
              {STATUSES.map((s) => <SelectItem key={s} value={s}>{STATUS_LABELS[s]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}

      {/*  ══ **شرائطُ التصنيف — تُضغَط فتُرشِّح** (٢٠٢٦-٠٩-٢٤) ══════════════
          كانت تعدّ ولا تُضغَط. وهي الآن أزرارٌ ملوّنةٌ بمعنى حالتها،
          **تتركّب فوق مرشِّحات الخادم**: «عناد» ثمّ «متأخرون» ⟶ متأخرو
          عناد وحدهم. والضغطةُ الثانية على الشريط نفسِه تُلغي اختيارَه.
          وعلى الهاتف سطرٌ واحد يُسحَب أفقياً (٢٠٢٦-١١-٠٨) — حتى ٧٦٨ نقطة، حدِّ `useIsMobile` نفسِه (مراجعة Codex على #726). */}
      <div className="flex flex-nowrap overflow-x-auto md:flex-wrap md:overflow-visible gap-1.5 mb-3 pb-1 md:pb-0" role="group" aria-label="تصنيفات أوامر التصنيع">
        {chips.map(({ def, count }) => {
          const on = bucket === def.key;
          return (
            <button
              key={def.key}
              type="button"
              aria-pressed={on}
              data-testid={`chip-bucket-${def.key}`}
              onClick={() => setBucket((cur) => nextBucket(cur, def.key))}
              className={[
                "text-xs px-2.5 py-2.5 sm:py-1.5 rounded-md border flex items-center gap-1.5 shrink-0 whitespace-nowrap",
                "transition-colors cursor-pointer",
                CHIP_TONE[def.tone],
                on ? `ring-2 ring-offset-1 font-bold ${CHIP_RING[def.tone]}` : "",
              ].join(" ")}
            >
              <span>{def.label}</span>
              <span className="font-bold">{count}</span>
              {on && <span aria-hidden className="opacity-70">✕</span>}
            </button>
          );
        })}
        {activeBucket && (
          <button
            type="button"
            data-testid="chip-bucket-clear"
            onClick={() => setBucket(null)}
            className="text-xs px-2.5 py-2.5 sm:py-1.5 rounded-md border bg-white text-slate-600 hover:bg-slate-50 shrink-0 whitespace-nowrap"
          >
            إظهار الكل
          </button>
        )}
      </div>

      {/* Orders list */}
      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground text-sm">جارٍ التحميل…</div>
      ) : visibleOrders.length === 0 ? (
        //  **ويُقال أيُّ تصنيفٍ أفرغ الشاشة** ومعه بابُ الخروج منه — وإلّا
        //  قرأ الموظّفُ «لا توجد أوامر» وظنّ أن العمل اختفى.
        <div className="text-center py-12 text-muted-foreground text-sm">
          {activeBucket ? (
            <>
              <div>لا توجد أوامر ضمن «{activeBucket.label}» بهذه المرشِّحات.</div>
              <button
                type="button"
                onClick={() => setBucket(null)}
                className="mt-2 text-primary underline underline-offset-4"
              >
                إظهار كل الأوامر
              </button>
            </>
          ) : "لا توجد أوامر مطابقة."}
        </div>
      ) : (
        <div className="space-y-2">
          {/*  «حسب الاسم»: عنوانُ حرفٍ فوق كلّ مجموعة — يُنزَل إلى الحرف بالعين لا بالبحث (§4.ee). */}
          {visibleOrders.map((o, i) => {
            const letter = sortMode === "name" ? nameInitialOf(o.patientName) : null;
            const newGroup = letter !== null && (i === 0 || nameInitialOf(visibleOrders[i - 1].patientName) !== letter);
            return (
              <Fragment key={o.id}>
                {newGroup && (
                  <div className="flex items-center gap-2 pt-2 first:pt-0" data-testid={`letter-${letter}`}>
                    <span className="inline-flex h-7 min-w-7 px-2 items-center justify-center rounded-lg bg-primary/10 text-primary font-bold text-sm">{letter}</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                )}
                <OrderRow o={o} />
              </Fragment>
            );
          })}
        </div>
      )}

      {/* Admin/manager: per-expert comparison + top rework reasons */}
      {(isAdmin || isManager) && overview && overview.experts.length > 0 && (
        <div className="mt-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardContent className="p-4">
              <h3 className="font-bold text-sm mb-3">مقارنة الخبراء</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-muted-foreground border-b">
                      <th className="text-right py-2">الخبير</th>
                      {/*  **غيرُ المكتملة مقسومةً** (§4.gc — «مستقبلاً لا حاجةَ لنيون»): بقاعدة `expert_open_orders` نفسِها التي تطبع بها
                          الورقة. «راكدة» = بلا موعدٍ ولا عذرٍ منذ ثلاثة أسابيع — لا تظهر «متأخّرة» لأنّ التأخّرَ يُقاس من الموعد. */}
                      <th className="py-2">قيد العمل</th>
                      <th className="py-2">منها بعذر</th>
                      <th className="py-2">بلا موعد</th>
                      <th className="py-2" title={`بلا موعدٍ ولا عذرٍ منذ ${STALE_NO_DATE_DAYS} يوماً فأكثر`}>راكدة</th>
                      <th className="py-2">مكتمل</th>
                      <th className="py-2">متأخر بدون عذر</th>
                      <th className="py-2">متأخر بعذر</th>
                      {/* عمودٌ واحد من `reworks` الذي يحسبه `getOverview` — كان هنا عمودا
                          «إعادة قالب» و«إعادة سوكت» يقرآن حقلين لا يحسبهما الخادم
                          فيظهران فارغين دائماً (§4.ao). */}
                      <th className="py-2">إعادات العمل</th>
                      <th className="py-2">نجاح أول تجربة</th>
                      <th className="py-2">متوسط المدة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.experts.map((e: any) => (
                      <tr key={e.expertUserId} className="border-b last:border-0 text-center" data-testid={`expert-row-${e.expertUserId}`}>
                        <td className="text-right py-2 font-medium">
                          <div className="flex items-center gap-1.5">
                            {/*  الاسمُ يرشّح القائمةَ أعلاه بالخبير، والطابعةُ تفتح ورقةَ حالاته غير المكتملة للإدارة. */}
                            <button type="button" className="hover:underline text-right" data-testid={`expert-filter-${e.expertUserId}`}
                              onClick={() => { setExpertFilter(String(e.expertUserId)); scrollPageToTop(); }}>
                              {e.expertName}
                            </button>
                            <a href={`/manufacturing/expert-open/print?${new URLSearchParams({
                                expertUserId: String(e.expertUserId), name: e.expertName ?? "",
                                ...(branchFilter !== "all" ? { branchId: branchFilter } : {}),
                              })}`}
                              className="text-muted-foreground hover:text-primary" title="طباعة حالاته غير المكتملة"
                              data-testid={`expert-print-${e.expertUserId}`}>
                              <Printer className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </td>
                        <td>{e.active}</td>
                        <td className={e.open?.excused > 0 ? "text-emerald-700" : ""}>{e.open?.excused ?? 0}</td>
                        <td className={e.open?.noDate > 0 ? "text-amber-700" : ""}>{e.open?.noDate ?? 0}</td>
                        <td className={e.open?.stale > 0 ? "text-amber-700 font-bold" : ""}>{e.open?.stale ?? 0}</td>
                        <td>{e.completed}</td>
                        <td className={e.overdue > 0 ? "text-red-600 font-bold" : ""}>{e.overdue}</td>
                        <td className={e.overdueExcused > 0 ? "text-amber-700 font-bold" : ""}>{e.overdueExcused}</td>
                        <td>{e.reworks}</td>
                        <td>{e.firstFitRate != null ? `${e.firstFitRate}%` : "—"}</td>
                        <td>{e.avgDurationDays != null ? `${e.avgDurationDays} يوم` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <h3 className="font-bold text-sm mb-3">أكثر أسباب إعادة العمل</h3>
              {overview.topReasons.length === 0 ? (
                <p className="text-xs text-muted-foreground">لا توجد بيانات.</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {overview.topReasons.map((r: any) => (
                    <li key={r.code} className="flex justify-between border-b last:border-0 py-1">
                      <span>{REASON_CODE_LABELS[r.code] ?? r.code}</span>
                      <span className="font-bold">{r.count}</span>
                    </li>
                  ))}
                </ul>
              )}
              {isAdmin && overview.branches?.length > 0 && (
                <>
                  <h3 className="font-bold text-sm mt-4 mb-2">مقارنة الفروع</h3>
                  <ul className="space-y-1 text-xs">
                    {overview.branches.map((b: any) => (
                      <li key={b.branchId} className="flex justify-between border-b last:border-0 py-1">
                        <span><BranchChip name={b.branchName} size="xs" /></span>
                        <span className="text-muted-foreground">إجمالي {b.total} • مكتمل {b.completed} • متأخر بدون عذر {b.overdue} • متأخر بعذر {b.overdueExcused}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

    </div>
  );
}

function StatTile({ label, value, tone }: { label: string; value: number; tone?: "green" | "red" | "amber" }) {
  const color = tone === "green" ? "text-green-700" : tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : "text-slate-800";
  //  خليّةٌ في شريط الأرقام — الرقمُ والعنوانُ متجاوران لا مربّعٌ بطوله (٢٠٢٦-١١-٠٨).
  return (
    <div className="flex items-baseline gap-1.5 px-3 py-1.5 border-s first:border-s-0">
      <span className={`text-base font-bold ${color}`}>{value}</span>
      <span className="text-xs text-muted-foreground whitespace-nowrap">{label}</span>
    </div>
  );
}
