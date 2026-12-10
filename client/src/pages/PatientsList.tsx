import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { scrollPageToTop } from "@/lib/scroll_top";
import { Link, useSearch, useLocation } from "wouter";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Search, Eye, Building2, ChevronRight, ChevronLeft, CalendarDays, Users, Calendar, FileSpreadsheet, FileText, Download } from "lucide-react";
import {
  assignmentBadgeLabel, visibleDecided,
  type ActiveAssignment,
} from "./patient_registry_assignment";
import { registryExportMoney } from "./patients_registry_export";
import {
  EXPORT_SERVICES, ALL_EXPORT_SERVICES, exportServicesParam, exportServicesLabel, exportServicesFileTag,
  type ExportService,
} from "./registry_export_services";
import {
  EXPORT_PERIODS, exportPeriodRange, exportPeriodLabel, exportPeriodFileTag, baghdadToday,
  type ExportPeriod,
} from "./registry_export_period";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { PhysioPricingDialog } from "@/components/PhysioPricingDialog";
import { Activity } from "lucide-react";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { Skeleton } from "@/components/ui/skeleton";
import { useState, useMemo, useEffect, lazy, Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBranchSession } from "@/components/BranchGate";
import { usePermissions } from "@/hooks/usePermissions";
import type { Branch } from "@shared/schema";
import { specialtyShortLabel } from "@shared/medical";
import { useDoctorGrant } from "@/components/medical/useDoctorGrant";
//  تحميلٌ عند الحاجة (فحصُ البطء، §4.if): نافذةُ المعاينة وحدها نحو ثلث حجم التطبيق، ولا تُفتح إلّا بضغطة.
const NewExamDialog = lazy(() => import("@/components/medical/NewExamDialog").then((m) => ({ default: m.NewExamDialog })));
import { Stethoscope, Smartphone } from "lucide-react";

/** **«لديه تطبيق المريض»** (طلبُ المالك ٢٠٢٦-١٢-٠٥ — §4.id التكملة ٩): شارةٌ صغيرة بجانب الاسم لمن نزّل التطبيقَ ودخل به
 *  (بتعريف مستلمي الرسالة الجماعية — `hasPatientApp` من الخادم). مضمّنةٌ في السطر لا تكسره على الهاتف. */
const PATIENT_APP_LABEL = "لديه تطبيق المريض";
function PatientAppBadge({ patientId }: { patientId: number }) {
  return (
    <span
      className="inline-flex items-center justify-center align-middle ms-1.5 w-5 h-5 rounded-full bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 shrink-0"
      title={PATIENT_APP_LABEL} aria-label={PATIENT_APP_LABEL} role="img"
      data-testid={`patient-app-badge-${patientId}`}
    >
      <Smartphone className="w-3 h-3" aria-hidden="true" />
    </span>
  );
}
import { formatDateIraq, formatDateTimeIraq, formatTimeIraq, getTodayIraq } from "@/lib/utils";
import { useTranslation, useLanguage } from "@/i18n/LanguageContext";
import { onlyRoles } from "@shared/user_roles";
import { patientHeaderBranches } from "./patient_header_branches";
import { amputationSiteWithEnglish, problemTextWithEnglish } from "@shared/medical_terms_en";
import { BranchChip } from "@/components/BranchChip";

function isSameDay(date1: Date, date2: Date): boolean {
  return date1.getFullYear() === date2.getFullYear() &&
         date1.getMonth() === date2.getMonth() &&
         date1.getDate() === date2.getDate();
}

function getTodayDateString(): string {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

// A patient can carry more than one case type at once (e.g. أطراف + مساند +
// علاج طبيعي). The list used to show a single badge via an if/else chain, so a
// second type stayed hidden. This renders ONE badge per active type so the
// full picture is visible straight from the search results.
// `pending` lists the specialties whose case is active but has no signed exam
// yet, so the doctor can spot who is waiting on THEM without opening a file.
function CaseTypeBadges({ patient, labels, pending = [], decided = [], assignments = [], unrouted = [] }: {
  patient: { isAmputee: boolean | null; isPhysiotherapy: boolean | null; isMedicalSupport: boolean | null };
  labels: { amputee: string; physiotherapy: string; medicalSupport: string };
  pending?: string[];
  decided?: string[];
  assignments?: ActiveAssignment[];
  /** أقسامُ جهازٍ لم يُحدَّد سببُ حضورها — لا طلبَ عليها، فلا تصل الطبيب. */
  unrouted?: string[];
}) {
  const types: { label: string; variant: "default" | "secondary" | "outline" }[] = [];
  if (patient.isAmputee) types.push({ label: labels.amputee, variant: "default" });
  if (patient.isPhysiotherapy) types.push({ label: labels.physiotherapy, variant: "secondary" });
  if (patient.isMedicalSupport) types.push({ label: labels.medicalSupport, variant: "outline" });
  if (types.length === 0 && pending.length === 0 && decided.length === 0 && assignments.length === 0 && unrouted.length === 0) {
    return <span className="text-slate-400">-</span>;
  }
  return (
    <div className="flex flex-wrap gap-1 justify-end">
      {types.map((tp) => (
        <Badge key={tp.label} variant={tp.variant} className="font-normal text-xs shrink-0">{tp.label}</Badge>
      ))}
      {assignments.map((a) => (
        <Badge
          key={`assigned-${a.serviceType}`}
          variant="outline"
          className="font-normal text-xs shrink-0 bg-indigo-100 text-indigo-800 border-indigo-200"
          title="أُسنِد الجهاز إلى خبير وبدأ التصنيع"
          data-testid={`badge-assigned-${a.serviceType}`}
        >
          {assignmentBadgeLabel(a)}
        </Badge>
      ))}
      {decided.map((c) => (
        <Badge
          key={`decided-${c}`}
          variant="outline"
          className="font-normal text-xs shrink-0 bg-green-100 text-green-800 border-green-200"
          title="عاينها الطبيب وحدّد نوعها — يمكن إسناد الخبير والقبض"
          data-testid={`badge-decided-${c}`}
        >
          تم تحديد {specialtyShortLabel(c)}
        </Badge>
      ))}
      {/*  **لم يُحدَّد سببُ الحضور** (واقعةُ سامان): أُغلقت «ما سبب حضور المريض اليوم؟» بلا اختيار، فلا طلبَ ولا طبيب. */}
      {unrouted.map((u) => (
        <Badge
          key={`unrouted-${u}`}
          variant="outline"
          className="font-normal text-xs shrink-0 bg-red-100 text-red-800 border-red-300"
          title="لم يُختَر سببُ حضور المريض — افتح ملفّه واختر «ما سبب حضور المريض اليوم؟»، وإلّا لا يصل الطبيب"
          data-testid={`badge-unrouted-${u}`}
        >
          لم يُحدَّد سبب الحضور ({specialtyShortLabel(u)})
        </Badge>
      ))}
      {pending.map((p) => (
        <Badge
          key={`pending-${p}`}
          variant="outline"
          className="font-normal text-xs shrink-0 bg-amber-100 text-amber-800 border-amber-200"
          title="حالة نشطة لم يعاينها الطبيب بعد"
          data-testid={`badge-pending-exam-${p}`}
        >
          بانتظار معاينة {specialtyShortLabel(p)}
        </Badge>
      ))}
    </div>
  );
}

export default function PatientsList() {
  const branchSession = useBranchSession();
  const { t, dir } = useTranslation();
  const { language } = useLanguage();
  const permissions = usePermissions();
  const isAdmin = branchSession?.isAdmin || false;
  const userBranchId = branchSession?.branchId;
  const [, setLocation] = useLocation();
  const searchString = useSearch();

  // "تحديد خبير" — reception / branch manager / admin may assign a manufacturing
  // expert to any أطراف/مساند patient from the registry. A pure expert does not
  // assign experts. This replaces assigning the expert at patient creation.
  const isExpert = onlyRoles(branchSession, ["prosthetics_expert"]); // حصر (§4.ch)
  // Mirrors the server gate: assigning creates a work order (a WRITE), so it
  // needs canAddPatients — view-only users don't get the button.
  //  المفتاحُ يحكم لا الدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠) — كالخادم.
  const canAssignExpert = !isExpert && (isAdmin || !!permissions.canAddPatients);
  // «الكلفة والجلسات» — post-exam physiotherapy pricing (same gate: it writes).
  const [physioPricingPatient, setPhysioPricingPatient] = useState<{ id: number; name: string } | null>(null);
  // «كتابة معاينة» straight from the registry row. The doctor searching a name
  // is one click from documenting, instead of opening the file to find the
  // button. Live grant, not the cached session — see useDoctorGrant.
  const { specialties: mySpecialties } = useDoctorGrant();
  const [examPatient, setExamPatient] = useState<{ id: number; name: string; specialty: string } | null>(null);
  

  const { data: branches } = useQuery<Branch[]>({
    queryKey: ["/api/branches"],
    queryFn: async () => {
      const res = await fetch("/api/branches", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch branches");
      return res.json();
    },
  });
  const [searchTerm, setSearchTerm] = useState("");
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = sessionStorage.getItem("patients_pageSize");
    return saved ? Number(saved) : 10;
  });
  //  ══ **تُفتَح الصفحةُ دائماً على «جميع المرضى» والصفحة الأولى** ══════════
  //  لا استعادةَ من `sessionStorage` لهذين عمداً: سجلّ المرضى يجب أن يُظهر
  //  أحدثَ المرضى تسجيلاً فور فتح الصفحة — والخادمُ يرتّبها فعلاً
  //  `createdAt DESC NULLS LAST` — فاستعادةُ صفحةٍ متأخّرة أو تبويب التاريخ
  //  من جلسةٍ سابقة كانت تُخفيهم خلف صفحاتٍ أو يوم واحد. التبديلُ اليدويّ
  //  للتبويب والترقيمُ يبقيان يعملان عادياً أثناء بقاء الصفحة مفتوحة —
  //  فقط لا يُستعادان ولا يُحفَظان عبر فتحاتٍ جديدة (انظر تأثير الحفظ أدناه).
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [viewMode, setViewMode] = useState<"date" | "all">("all");
  
  // Get branch from URL query parameter for admin users
  const urlParams = new URLSearchParams(searchString);
  const branchFromUrl = urlParams.get("branch");
  
  const [selectedBranch, setSelectedBranch] = useState<string>(() => {
    if (!isAdmin && userBranchId) return String(userBranchId);
    if (branchFromUrl) return branchFromUrl;
    const saved = sessionStorage.getItem("patients_selectedBranch");
    if (saved) return saved;
    return "all";
  });
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const saved = sessionStorage.getItem("patients_selectedDate");
    return saved || getTodayDateString();
  });

  //  `currentPage`/`viewMode` عمداً خارج هذا الحفظ — يُفتَحان دائماً بلا
  //  استعادة (أعلاه)، فحفظُهما هنا كان سيُبطل ذلك عند أوّل تنقّل.
  useEffect(() => {
    sessionStorage.setItem("patients_pageSize", String(pageSize));
    sessionStorage.setItem("patients_selectedBranch", selectedBranch);
    sessionStorage.setItem("patients_selectedDate", selectedDate);
  }, [pageSize, selectedBranch, selectedDate]);
  
  // Sync branch from URL for admin users
  useEffect(() => {
    if (isAdmin && branchFromUrl && branchFromUrl !== selectedBranch) {
      setSelectedBranch(branchFromUrl);
    }
  }, [branchFromUrl, isAdmin]);
  
  // Lock branch filter for non-admin users
  useEffect(() => {
    if (!isAdmin && userBranchId) {
      setSelectedBranch(String(userBranchId));
    }
  }, [isAdmin, userBranchId]);
  
  // Update URL when branch changes (for admin users only)
  const handleBranchChange = (value: string) => {
    setSelectedBranch(value);
    setCurrentPage(1);
    if (isAdmin) {
      const newUrl = value === "all" ? "/patients" : `/patients?branch=${value}`;
      setLocation(newUrl, { replace: true });
    }
  };

  const getBranchName = (branchId: number) => {
    return branches?.find(b => b.id === branchId)?.name || "-";
  };

  // Server-side registry: search, filters, pagination and payment totals all
  // run in SQL — the browser receives ONE small page instead of every patient
  // with all their visits and payments. This is what makes the registry fast.
  //  التهدئة من `use-debounced-search` — نفس المهلة في كل شاشةٍ تسأل الخادم.
  const debouncedSearch = useDebouncedSearch(searchTerm);

  const buildRegistryParams = (page: number, size: number) => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(size) });
    if (debouncedSearch) p.set("search", debouncedSearch);
    if (selectedBranch !== "all") p.set("branchId", selectedBranch);
    if (viewMode === "date" && !debouncedSearch) p.set("visitDate", selectedDate);
    return p;
  };

  interface RegistryRow {
    id: number;
    /** الهوية العلنية الدائمة (ترحيل ٠٥٢) — WB-01629. */
    patientCode: string; name: string; phone: string | null; age: string; branchId: number;
    medicalCondition: string; isAmputee: boolean | null; isPhysiotherapy: boolean | null;
    isMedicalSupport: boolean | null; amputationSite: string | null; supportType: string | null;
    diseaseType: string | null; patientClassification: string | null; totalCost: number | null;
    createdAt: string | null;
    /** **آخرُ سبب حضور** وتاريخُه (§4.fq) — للتصدير وحده (`lastVisit=1`)، بالأقسام والفترة المختارة؛ `null` بلا زيارةٍ فيها. */
    lastVisitReason?: string | null; lastVisitAt?: string | null;
    /**
     * غائبٌ (لا صفر) حين لا يملك المستخدمُ `canViewPayments` — الخادم
     * يحذف الحقلَ لا يُصفّره (إصلاحٌ 2026-09-02). المستهلكون هنا يتحقّقون
     * من `permissions.canViewPayments` قبل قراءته، لا من قيمته.
     */
    totalPaid?: number;
    /** مالُ الأقسام المختارة للتصدير وحدها — حاضرٌ حين يختلف عن الكامل (مريضٌ له قسمٌ خارج الاختيار). */
    scopedCost?: number; scopedPaid?: number;
    /** أوامر البناء الأولي الفعّالة — واحدٌ لكل خدمة على الأكثر. */
    activeDeviceAssignments?: ActiveAssignment[];
    /** الفروعُ المُتاحُ لها الملفّ غيرَ فرع التسجيل، بترتيب المنح (§4.gr). */
    sharedBranchIds?: number[];
    /** «لديه تطبيق المريض» — مؤهَّلٌ وله جهازٌ داخلٌ نشِط على ملفّه (`portalAppInstalledSql`، §4.id التكملة ٩). */
    hasPatientApp?: boolean;
  }
  interface RegistryResponse {
    total: number; page: number; pageSize: number;
    counts: { branch: number; date: number };
    rows: RegistryRow[];
  }

  const { data: registry, isLoading } = useQuery<RegistryResponse>({
    queryKey: ["/api/patients/registry", currentPage, pageSize, debouncedSearch, selectedBranch, viewMode, selectedDate],
    queryFn: async () => {
      const res = await fetch(`/api/patients/registry?${buildRegistryParams(currentPage, pageSize)}`, { credentials: "include" });
      if (!res.ok) throw new Error("failed");
      return res.json();
    },
    placeholderData: keepPreviousData,
  });

  const paginatedPatients = registry?.rows ?? [];

  // Pending-exam signal, fetched independently of the (heavy, paginated)
  // registry query so it stays cheap and refreshes on its own when a doctor
  // signs an exam elsewhere in the app.
  const { data: pendingExams } = useQuery<{
    pending: Record<number, string[]>;
    decided: Record<number, string[]>;
    optional?: Record<number, string[]>;
    unrouted?: Record<number, string[]>;
    activatedAt?: string | null;
  }>({
    queryKey: ["/api/medical/pending"],
    queryFn: async () => {
      const res = await fetch("/api/medical/pending", { credentials: "include" });
      if (!res.ok) return { pending: {}, decided: {} };
      return res.json();
    },
  });
  const pendingByPatient = pendingExams?.pending ?? {};
  const decidedByPatient = pendingExams?.decided ?? {};
  const unroutedByPatient = pendingExams?.unrouted ?? {};
  // Legacy patients: no amber badge (no obligation) but the doctor may still
  // examine them voluntarily, so their un-examined specialties feed the button.
  const optionalByPatient = pendingExams?.optional ?? {};

  // Show the button only where the doctor can actually act: this patient has a
  // pending case AND it falls in one of their own specialties. Returns the
  // specialty so the dialog opens pre-set to it — no second choice to make.
  const examableSpecialty = (patientId: number): string | null =>
    [...(pendingByPatient[patientId] ?? []), ...(optionalByPatient[patientId] ?? [])]
      .find((c) => mySpecialties.includes(c as any)) ?? null;

  //  ══ **«تخصيص وإسناد خبير» أُزيل من السجلّ** (قرارُ المالك ٢٠٢٦-١٠-٠٣، §4.bp) ══
  //  كان يظهر على ٨٦ مريضاً قديماً سُلّم جهازُه فيردّه الخادم دائماً، وعلى ٦٧٠ مريضاً قديماً بلا أمرِ تصنيعٍ مسجَّل —
  //  ومنهم مَن اشترى جهازَه قبل نظام التصنيع (مالاً فقط)، فكان يُنشئ له جهازاً ثانياً بلا معاينة. فكلُّ جهازٍ جديد
  //  بابُه واحد: «إضافة خدمة جديدة» ⟵ معاينة الطبيب ⟵ «إتمام البيع».

  const openExamFor = (patient: { id: number; name: string }) => {
    const specialty = examableSpecialty(patient.id);
    if (specialty) setExamPatient({ id: patient.id, name: patient.name, specialty });
  };
  const totalPatients = registry?.total ?? 0;
  const branchCount = registry?.counts?.branch ?? 0;
  const dateCount = registry?.counts?.date ?? 0;
  const totalPages = Math.ceil(totalPatients / pageSize);

  useEffect(() => {
    if (totalPages > 0 && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [totalPages, currentPage]);

  const startIndex = (currentPage - 1) * pageSize;

  // Exports need the full filtered list (not just the visible page) — fetch
  // it on demand with the same filters.
  //  **وأقسامُ التصدير** يختارها الموظّفُ في النافذة قبل Excel أو PDF — الثلاثةُ افتراضاً (= الكلّ).
  //  **وفترتُه** (طلبُ المالك ٢٠٢٦-٠٩-٢٨): الفترةُ في النافذة هي الحَكَم — تحلّ محلّ يوم التبويب، و«الكل» بلا تاريخ.
  const fetchAllForExport = async (
    services: readonly string[] = ALL_EXPORT_SERVICES,
    period: ExportPeriod = { kind: "all" },
  ): Promise<RegistryRow[]> => {
    const params = buildRegistryParams(1, 10000);
    const svc = exportServicesParam(services);
    if (svc) params.set("services", svc);
    params.delete("visitDate");
    const range = exportPeriodRange(period, baghdadToday());
    if (range) { params.set("activeFrom", range.from); params.set("activeTo", range.to); }
    params.set("lastVisit", "1");
    const res = await fetch(`/api/patients/registry?${params}`, { credentials: "include" });
    if (!res.ok) return [];
    return (await res.json()).rows;
  };

  const handlePageSizeChange = (value: string) => {
    setPageSize(Number(value));
    setCurrentPage(1);
  };

  const handleSearchChange = (value: string) => {
    setSearchTerm(value);
    setCurrentPage(1);
  };

  const handleViewModeChange = (value: string) => {
    setViewMode(value as "date" | "all");
    setCurrentPage(1);
  };

  const handleDateChange = (value: string) => {
    setSelectedDate(value);
    setCurrentPage(1);
  };

  //  **نافذةُ اختيار الأقسام** قبل التصدير (طلبُ المالك ٢٠٢٦-٠٩-٢٧): قسمٌ أو قسمان أو الكلّ.
  const [exportKind, setExportKind] = useState<"excel" | "pdf" | null>(null);
  const [exportServices, setExportServices] = useState<ExportService[]>(ALL_EXPORT_SERVICES);
  const [exportPeriod, setExportPeriod] = useState<ExportPeriod>({ kind: "all" });
  const toggleExportService = (key: ExportService, on: boolean) =>
    setExportServices((prev) => (on ? Array.from(new Set([...prev, key])) : prev.filter((k) => k !== key)));
  //  تُفتَح النافذةُ على فترة التبويب: «حسب التاريخ» ⟵ ذلك اليوم، و«جميع المرضى» ⟵ الكل.
  const openExport = (kind: "excel" | "pdf") => {
    setExportPeriod(viewMode === "date" ? { kind: "day", anchor: selectedDate } : { kind: "all" });
    setExportKind(kind);
  };
  const runExport = () => {
    const kind = exportKind;
    setExportKind(null);
    if (kind === "excel") void exportToExcel(exportServices, exportPeriod);
    if (kind === "pdf") void exportToPDF(exportServices, exportPeriod);
  };
  //  **كلُّ فرعٍ بفرعه**: الموظّفُ مقيَّدٌ بفرعه في الخادم (ومعه ما أُتيح له)، والمسؤولُ بالفرع المختار في الشاشة.
  //  واسمُ الفرع يُكتب في عنوان PDF واسم الملفّ، فلا يُخلَط ملفُّ فرعٍ بآخر.
  const exportBranchLabel = isAdmin
    ? (selectedBranch === "all" ? "كل الفروع" : getBranchName(Number(selectedBranch)))
    : (branchSession?.branchName || getBranchName(userBranchId || 0));
  const exportBranchTag = isAdmin && selectedBranch === "all" ? "all-branches" : `branch-${isAdmin ? selectedBranch : (userBranchId ?? "")}`;
  const EMPTY_EXPORT = "لا يوجد مرضى بهذه الأقسام في هذه الفترة. جرّب فترةً أوسع أو أقساماً أخرى.";

  const exportToExcel = async (
    services: readonly string[] = ALL_EXPORT_SERVICES,
    period: ExportPeriod = { kind: "all" },
  ) => {
    const XLSX = await import("xlsx");
    const dataToExport = await fetchAllForExport(services, period);

    if (dataToExport.length === 0) {
      alert(EMPTY_EXPORT);
      return;
    }

    //  ══ `canViewPayments` — لا مبلغَ مدفوعٍ ولا متبقٍّ في التصدير لمن لا
    //  يملك عرضَ الدفعات (إصلاحٌ 2026-09-02، مُصحَّحٌ 2026-09-03) ═══════════
    //  الخادمُ يحذف `totalPaid` من صفّ السجلّ أصلاً لهذا المستخدم، فصار
    //  نوعُه في `RegistryRow` اختيارياً (`number | undefined`) — وهذا لا
    //  يطابق ما تتوقّعه الدالّةُ النقيّة `registryExportMoney`
    //  (`totalPaid: number | null`، بلا `undefined` عمداً: **الغيابُ
    //  المفروضُ بصلاحية** حالةٌ مختلفة عن «لم يُحسَب بعد»، ولا يجوز أن
    //  يهرب صراحةَ نوعِها). فـ`totalCost` يُحسَب هنا مباشرةً (لا عبر
    //  الدالّة — التكلفةُ ظاهرةٌ للجميع، وحسابُها لا يحتاج تطبيعاً)،
    //  وتُنادى الدالّةُ **فقط** حين `canViewPayments` صحيحة — حيث
    //  `totalPaid` مضمونٌ حاضراً فعلياً من الخادم — مع تطبيعٍ صريح لنوعه
    //  (`?? null`) بدل توسيع عقد الدالّة نفسِها. **ولا تُنادى إطلاقاً**
    //  حين تُحجَب الدفعات، فلا صفرَ زائف ولا التفافَ حول نوعها.
    const excelData = dataToExport.map((patient, index) => {
      const totalCost = patient.scopedCost ?? patient.totalCost ?? 0; //  بالأقسام المختارة (طلبُ المالك ٢٠٢٦-٠٩-٢٩)
      const paymentFields = permissions.canViewPayments
        ? (() => {
            const money = registryExportMoney({ totalCost: patient.scopedCost ?? patient.totalCost, totalPaid: patient.scopedPaid ?? patient.totalPaid ?? null });
            return { "المبلغ المدفوع": money.totalPaid, "المبلغ المتبقي": money.remaining };
          })()
        : null;
      return {
        "#": index + 1,
        "كود المريض": patient.patientCode ?? "",
        "الاسم": patient.name,
        "الهاتف": patient.phone || "",
        "العمر": patient.age,
        "الحالة": [patient.isAmputee ? "بتر" : null, patient.isPhysiotherapy ? "علاج طبيعي" : null, patient.isMedicalSupport ? "مساند طبية" : null].filter(Boolean).join(" + ") || "-",
        "تصنيف المريض": patient.patientClassification === "new" ? "مريض جديد" : patient.patientClassification === "past" ? "مريض قديم" : "",
        "الفرع": getBranchName(patient.branchId),
        "آخر سبب حضور": patient.lastVisitReason ?? "",
        "تاريخ آخر حضور": patient.lastVisitAt ? formatDateIraq(new Date(patient.lastVisitAt)) : "",
        "التكلفة الكلية": totalCost,
        ...(paymentFields ?? {}),
        "تاريخ التسجيل": patient.createdAt ? formatDateTimeIraq(new Date(patient.createdAt)) : "",
      };
    });

    const ws = XLSX.utils.json_to_sheet(excelData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "المرضى");
    
    const today = baghdadToday();
    XLSX.writeFile(wb,
      `patients_${exportBranchTag}_${exportPeriodFileTag(period, today)}_${exportServicesFileTag(services)}.xlsx`);
  };

  const exportToPDF = async (
    services: readonly string[] = ALL_EXPORT_SERVICES,
    period: ExportPeriod = { kind: "all" },
  ) => {
    const dataToExport = await fetchAllForExport(services, period);

    if (dataToExport.length === 0) {
      alert(EMPTY_EXPORT);
      return;
    }

    //  سببُ الحضور نصٌّ يكتبه الموظّف — يُهرَّب قبل أن يدخل الورقة (كـ`esc` في التقرير اليوميّ).
    const esc = (v: string) => v.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));
    const dateLabel = `${exportBranchLabel} — ${exportPeriodLabel(period, baghdadToday())} — ${exportServicesLabel(services)}`
      + ` — ${dataToExport.length} مريض`;
    
    const printContent = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ar">
      <head>
        <meta charset="UTF-8">
        <title>سجل المرضى</title>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700&display=swap');
          * { font-family: 'Tajawal', Arial, sans-serif; }
          body { padding: 20px; direction: rtl; }
          h1 { text-align: center; color: #1e40af; margin-bottom: 5px; }
          h3 { text-align: center; color: #6b7280; margin-top: 0; }
          table { width: 100%; border-collapse: collapse; margin-top: 20px; }
          th { background: #3b82f6; color: white; padding: 10px; border: 1px solid #ddd; }
          td { padding: 8px; border: 1px solid #ddd; text-align: center; }
          tr:nth-child(even) { background: #f5f7fa; }
          @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
        </style>
      </head>
      <body>
        <h1>سجل المرضى - مراكز الدكتور ياسر الساعدي</h1>
        <h3>${dateLabel}</h3>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>كود المريض</th>
              <th>الاسم</th>
              <th>الهاتف</th>
              <th>العمر</th>
              <th>الحالة</th>
              <th>التصنيف</th>
              <th>الفرع</th>
              <th>آخر سبب حضور</th>
              <th>التكلفة</th>
              ${permissions.canViewPayments ? "<th>المدفوع</th><th>المتبقي</th>" : ""}
              <th>التاريخ</th>
            </tr>
          </thead>
          <tbody>
            ${dataToExport.map((patient, index) => {
              const totalCost = patient.scopedCost ?? patient.totalCost ?? 0; //  بالأقسام المختارة (طلبُ المالك ٢٠٢٦-٠٩-٢٩)
              //  ══ `canViewPayments` — نفسُ تصحيح تصدير Excel أعلاه: الدالّةُ
              //  تُنادى فقط حين الدفعاتُ ظاهرة فعلياً، مع تطبيعٍ صريح لنوع
              //  `totalPaid` (إصلاحٌ 2026-09-02، مُصحَّحٌ 2026-09-03).
              const paymentCells = permissions.canViewPayments
                ? (() => {
                    const money = registryExportMoney({ totalCost: patient.scopedCost ?? patient.totalCost, totalPaid: patient.scopedPaid ?? patient.totalPaid ?? null });
                    return `<td>${money.totalPaid.toLocaleString("en-US")}</td>
                <td style="color: ${money.remaining > 0 ? '#dc2626' : '#16a34a'}; font-weight: bold;">${money.remaining.toLocaleString("en-US")}</td>`;
                  })()
                : "";
              return `
              <tr>
                <td>${index + 1}</td>
                <td>${patient.patientCode ?? "-"}</td>
                <td>${patient.name}</td>
                <td>${patient.phone || "-"}</td>
                <td>${patient.age}</td>
                <td>${[patient.isAmputee ? "بتر" : null, patient.isPhysiotherapy ? "علاج طبيعي" : null, patient.isMedicalSupport ? "مساند" : null].filter(Boolean).join(" + ") || "-"}</td>
                <td>${patient.patientClassification === "new" ? "جديد" : patient.patientClassification === "past" ? "قديم" : "-"}</td>
                <td>${getBranchName(patient.branchId)}</td>
                <td>${patient.lastVisitReason ? `${esc(patient.lastVisitReason)}${patient.lastVisitAt ? `<br><small>${formatDateIraq(new Date(patient.lastVisitAt))}</small>` : ""}` : "-"}</td>
                <td>${totalCost.toLocaleString("en-US")}</td>
                ${paymentCells}
                <td>${patient.createdAt ? formatDateTimeIraq(new Date(patient.createdAt)) : ""}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </body>
      </html>
    `;
    
    const printWindow = window.open("", "_blank");
    if (printWindow) {
      printWindow.document.write(printContent);
      printWindow.document.close();
      printWindow.onload = () => {
        printWindow.print();
      };
    }
  };

  return (
    //  ══ **رأسٌ مضغوط** (طلبُ المالك ٢٠٢٦-١١-٠٩ بعد رأس التصنيع — §4.gg): العنوانُ بلا سطرٍ تحته، والفرعُ والتبويبان في سطرٍ واحد
    //  على الحاسوب، والصفُّ لا يكسر الاسمَ كلمةً كلمة. ══
    <div className="space-y-3 page-transition" dir={dir}>
      <div className="flex flex-col gap-2 md:flex-row md:justify-between md:items-center md:gap-4">
        <div>
          <h2 className="text-xl md:text-2xl font-display font-bold text-slate-800">{t.patients.title}</h2>
        </div>
        {permissions.canAddPatients && (
          <Link href="/patients/new">
            <Button className="gap-2 bg-primary hover:bg-primary/90 text-white shadow-sm h-10 px-4 md:px-5 rounded-xl w-full md:w-auto">
              <Plus className="w-5 h-5" />
              {t.patients.addNewPatient}
            </Button>
          </Link>
        )}
      </div>

      {/* Branch Filter + View Mode Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white p-3 rounded-xl border border-border shadow-sm">
        {/* Branch Filter - Admin sees selector, Staff sees their branch badge */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
          <div className="flex items-center gap-2 text-sm text-slate-700 font-medium">
            <Building2 className="w-4 h-4 text-primary" />
            <span>{isAdmin ? t.patients.selectBranchLabel : t.patients.branchLabel}</span>
          </div>
          {isAdmin ? (
            <Select value={selectedBranch} onValueChange={handleBranchChange}>
              <SelectTrigger className="w-full sm:w-[200px] h-10" data-testid="select-branch-filter">
                <SelectValue placeholder={t.dashboard.allBranches} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t.dashboard.allBranches}</SelectItem>
                {branches?.map(branch => (
                  <SelectItem key={branch.id} value={String(branch.id)}>
                    {t.branches[branch.name as keyof typeof t.branches] || branch.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Badge variant="outline" className="text-sm px-3 py-1.5 bg-primary/5 border-primary/20">
              {(() => { const name = branchSession?.branchName || getBranchName(userBranchId || 0); return t.branches[name as keyof typeof t.branches] || name; })()}
            </Badge>
          )}
          {selectedBranch !== "all" && (
            <Badge variant="secondary" className="text-xs">
              {branchCount} {t.patients.patientsInBranch}
            </Badge>
          )}
        </div>

        {/* View Mode Tabs */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 pt-2 border-t border-slate-100 lg:pt-0 lg:border-t-0">
          <Tabs value={viewMode} onValueChange={handleViewModeChange} className="w-full sm:w-auto">
            <TabsList className="grid grid-cols-2 w-full sm:w-auto">
              <TabsTrigger value="date" className="gap-2 data-[state=active]:bg-primary data-[state=active]:text-white" data-testid="tab-date-patients">
                <Calendar className="w-4 h-4" />
                <span>{t.patients.datePatients}</span>
                <Badge variant="secondary" className="mr-1 text-xs">{dateCount}</Badge>
              </TabsTrigger>
              <TabsTrigger value="all" className="gap-2 data-[state=active]:bg-blue-600 data-[state=active]:text-white" data-testid="tab-all-patients">
                <Users className="w-4 h-4" />
                <span>{t.patients.allPatients}</span>
                <Badge variant="secondary" className="mr-1 text-xs">{branchCount}</Badge>
              </TabsTrigger>
            </TabsList>
          </Tabs>
          
          {viewMode === "date" && (
            <div className="flex items-center gap-2">
              <DatePickerIraq
                value={selectedDate}
                onChange={handleDateChange}
                className="h-9"
                data-testid="input-date-filter"
              />
              {selectedDate === getTodayDateString() && (
                <Badge variant="outline" className="text-xs text-primary border-primary">{t.patients.today}</Badge>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
        <div className="p-3 border-b border-border">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className={`absolute ${dir === "rtl" ? "right-3" : "left-3"} top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground`} />
              <Input 
                placeholder={t.patients.searchByNameOrCondition}
                className={`${dir === "rtl" ? "pr-10" : "pl-10"} h-10 bg-slate-50 border-slate-200 focus:bg-white transition-colors text-sm md:text-base`}
                value={searchTerm}
                onChange={(e) => handleSearchChange(e.target.value)}
                data-testid="input-search-patients"
              />
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => openExport("excel")}
                className="gap-2 h-10 text-green-700 border-green-200 hover:bg-green-50"
                data-testid="button-export-excel"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span className="hidden sm:inline">Excel</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openExport("pdf")}
                className="gap-2 h-10 text-red-700 border-red-200 hover:bg-red-50"
                data-testid="button-export-pdf"
              >
                <FileText className="w-4 h-4" />
                <span className="hidden sm:inline">PDF</span>
              </Button>
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="p-4 md:p-6 space-y-4">
            {[1, 2, 3].map(i => <Skeleton key={i} className="h-24 md:h-16 w-full rounded-xl" />)}
          </div>
        ) : (
          <>
            {/* Mobile Card View */}
            <div className="md:hidden p-3 space-y-3">
              {paginatedPatients?.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  {viewMode === "date" ? `${t.patients.noVisitsOnDate} ${formatDateIraq(selectedDate)}` : t.patients.noPatientsFound}
                </div>
              ) : (
                paginatedPatients?.map((patient, index) => (
                  <Card key={patient.id} className="overflow-hidden">
                    <CardContent className="p-3">
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-slate-400 bg-slate-100 rounded px-1.5 py-0.5 shrink-0">
                            {startIndex + index + 1}
                          </span>
                          <div className="min-w-0">
                            {/*  **الاسمُ نفسُه يفتح الملفّ** (طلبُ المالك ٢٠٢٦-١٠-٠٤): زرُّ «فتح الملف» قد يقع خارج
                                الشاشة الضيّقة، والاسمُ دائماً تحت الإصبع. الرابطُ نفسُه بحرفه، بلا شرطٍ زائد. */}
                            <Link href={`/patients/${patient.id}${selectedBranch !== "all" ? `?branch=${selectedBranch}` : ""}`} data-testid={`patient-name-link-${patient.id}`}
                              className="font-bold text-slate-900 text-base hover:text-primary hover:underline underline-offset-4">
                              <h3 className="inline">{patient.name}</h3>
                            </Link>
                            {patient.hasPatientApp && <PatientAppBadge patientId={patient.id} />}
                            <div
                              className="text-xs font-mono text-slate-500"
                              data-testid={`patient-code-${patient.id}`}
                            >
                              {patient.patientCode}
                            </div>
                          </div>
                        </div>
                        <CaseTypeBadges patient={patient} labels={{ amputee: t.patients.amputee, physiotherapy: t.patients.physiotherapy, medicalSupport: t.patients.medicalSupportLabel }} pending={pendingByPatient[patient.id] ?? []} decided={visibleDecided(patient, decidedByPatient[patient.id] ?? [])} assignments={patient.activeDeviceAssignments ?? []} unrouted={unroutedByPatient[patient.id] ?? []} />
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-1 mb-2">
                        {patient.isAmputee ? `${t.patients.amputeePrefix} ${amputationSiteWithEnglish(patient.amputationSite)}` : patient.isMedicalSupport ? patient.supportType : problemTextWithEnglish(patient.diseaseType) || '-'}
                      </p>
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100">
                        <span className="text-xs text-slate-400 font-mono">
                          {formatDateTimeIraq(patient.createdAt)}
                        </span>
                        <div className="flex items-center gap-1">
                          {canAssignExpert && patient.isPhysiotherapy && (
                            <Button variant="ghost" size="sm" onClick={() => setPhysioPricingPatient({ id: patient.id, name: patient.name })} className="text-teal-700 hover:text-teal-800 hover:bg-teal-50 gap-1 h-8 text-xs" data-testid={`price-physio-${patient.id}`}>
                              <Activity className="w-3.5 h-3.5" />
                              الكلفة والجلسات
                            </Button>
                          )}
                          {examableSpecialty(patient.id) && (
                            <Button variant="ghost" size="sm" onClick={() => openExamFor(patient)} className="text-teal-700 hover:text-teal-800 hover:bg-teal-50 gap-1 h-8 text-xs" data-testid={`write-exam-${patient.id}`}>
                              <Stethoscope className="w-3.5 h-3.5" />
                              معاينة
                            </Button>
                          )}
                          <Link href={`/patients/${patient.id}${selectedBranch !== "all" ? `?branch=${selectedBranch}` : ""}`}>
                            <Button variant="ghost" size="sm" className="text-primary hover:text-primary hover:bg-primary/10 gap-1 h-8 text-xs">
                              <Eye className="w-3.5 h-3.5" />
                              {t.patients.viewFile}
                            </Button>
                          </Link>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>

            {/*  ══ Desktop Table View ══════════════════════════════════════
                **التمريرُ الأفقي بدل سحقِ الأعمدة.** كان عمودُ التفاصيل
                يُضغَط على الشاشات المتوسّطة حتى يُرسَم الحرفُ تحت الحرف —
                نصٌّ عموديٌّ لا يُقرأ. والجدولُ الآن يمرّر أفقياً حين يضيق،
                فيبقى كلُّ عمودٍ بعرضٍ مقروء ولا يُحذَف من التفاصيل شيء. */}
            <div className="hidden md:block overflow-x-auto">
              <Table className="min-w-[1080px]">
                <TableHeader className="bg-slate-50/50">
                  <TableRow>
                    <TableHead className="text-center font-bold text-slate-700 py-3 w-12 first:pr-4">#</TableHead>
                    <TableHead className="text-right font-bold text-slate-700 min-w-[140px]">{t.patients.name}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700">{t.patientDetails.age}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700">{t.patients.branch}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700 min-w-[180px]">{t.patientDetails.condition}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700 min-w-[190px]">{t.patients.diseaseType}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700 whitespace-nowrap">{t.patientForm.patientClassification}</TableHead>
                    <TableHead className="text-right font-bold text-slate-700 whitespace-nowrap">{t.patients.registrationDate}</TableHead>
                    <TableHead className="text-left font-bold text-slate-700 last:pl-6 whitespace-nowrap">{t.patients.actions}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedPatients?.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">
                        {viewMode === "date" ? `${t.patients.noVisitsOnDate} ${formatDateIraq(selectedDate)}` : t.patients.noPatientsFound}
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedPatients?.map((patient, index) => (
                      <TableRow key={patient.id} className="hover:bg-slate-50/80 transition-colors">
                        <TableCell className="text-center font-mono text-sm text-slate-500 pr-4 py-2.5">
                          {startIndex + index + 1}
                        </TableCell>
                        <TableCell className="font-medium text-slate-900 py-2.5">
                          <Link href={`/patients/${patient.id}${selectedBranch !== "all" ? `?branch=${selectedBranch}` : ""}`} data-testid={`patient-name-link-${patient.id}`}
                            className="hover:text-primary hover:underline underline-offset-4">
                            {patient.name}
                          </Link>
                          {patient.hasPatientApp && <PatientAppBadge patientId={patient.id} />}
                          {/*  الهوية العلنية: صغيرةٌ لكنها ظاهرة، وبخطٍّ ثابت
                              العرض كي تُقرأ رقماً رقماً على الهاتف. */}
                          <div
                            className="text-xs font-mono text-slate-500 mt-0.5"
                            data-testid={`patient-code-${patient.id}`}
                          >
                            {patient.patientCode}
                          </div>
                        </TableCell>
                        <TableCell className="text-slate-600">{patient.age}</TableCell>
                        <TableCell>
                          {(() => {
                            //  فرعُ التسجيل ثمّ كلُّ فرعٍ أُتيح له الملفّ (§4.gr) — بقاعدة رأس الملفّ نفسِها.
                            const { home, shared } = patientHeaderBranches({
                              homeBranchId: patient.branchId,
                              access: (patient.sharedBranchIds ?? []).map((branchId) => ({ branchId })),
                              branches,
                              translate: (n) => t.branches[n as keyof typeof t.branches] || n,
                            });
                            return (
                              <div className="text-slate-600" data-testid={`patient-branches-${patient.id}`}>
                                <div className="flex items-center gap-1 whitespace-nowrap">
                                  {home ? <BranchChip name={branches?.find((b) => b.id === home.id)?.name ?? home.label}>{home.label}</BranchChip> : <span className="text-sm">-</span>}
                                </div>
                                {shared.map((b) => (
                                  <div key={b.id} className="mt-1 text-xs leading-snug"
                                    title="الملفُّ متاحٌ لهذا الفرع أيضاً" data-testid={`patient-shared-branch-${patient.id}-${b.id}`}>
                                    <BranchChip name={branches?.find((x) => x.id === b.id)?.name ?? b.label} size="xs">+ {b.label}</BranchChip>
                                  </div>
                                ))}
                              </div>
                            );
                          })()}
                        </TableCell>
                        <TableCell>
                          <CaseTypeBadges patient={patient} labels={{ amputee: t.patients.amputee, physiotherapy: t.patients.physiotherapy, medicalSupport: t.patients.medicalSupportLabel }} pending={pendingByPatient[patient.id] ?? []} decided={visibleDecided(patient, decidedByPatient[patient.id] ?? [])} assignments={patient.activeDeviceAssignments ?? []} unrouted={unroutedByPatient[patient.id] ?? []} />
                        </TableCell>
                        {/*  التفاصيلُ الطويلة تُقصّ عند ثلاثة أسطرٍ مقروءة
                            ويبقى النصُّ كاملاً في `title` — لا يُحذَف منه
                            شيء، ولا يُكسَر كلُّ كلمةٍ على سطر. */}
                        <TableCell className="text-slate-600 min-w-[190px] max-w-[340px]">
                          <div
                            className="line-clamp-3 break-words leading-relaxed"
                            title={patient.isAmputee ? `${t.patients.amputeePrefix} ${amputationSiteWithEnglish(patient.amputationSite)}` : patient.isMedicalSupport ? (patient.supportType ?? "") : (problemTextWithEnglish(patient.diseaseType) || "-")}
                            data-testid={`text-patient-details-${patient.id}`}
                          >
                            {patient.isAmputee ? `${t.patients.amputeePrefix} ${amputationSiteWithEnglish(patient.amputationSite)}` : patient.isMedicalSupport ? patient.supportType : problemTextWithEnglish(patient.diseaseType) || '-'}
                          </div>
                        </TableCell>
                        <TableCell className="text-slate-600 text-sm whitespace-nowrap">
                          {patient.patientClassification === "new" ? t.patientForm.newPatient : patient.patientClassification === "past" ? t.patientForm.pastPatient : "-"}
                        </TableCell>
                        {/*  اليومُ ثمّ الساعة — كان السطرُ الأوّل «اليوم - الساعة» ويُكرَّر الساعةُ تحته فينكسر في ثلاثة أسطر (٢٠٢٦-١١-٠٩). */}
                        <TableCell className="text-slate-500 font-mono text-sm whitespace-nowrap">
                          <div>{formatDateIraq(patient.createdAt)}</div>
                          <div className="text-xs text-slate-400">{formatTimeIraq(patient.createdAt)}</div>
                        </TableCell>
                        <TableCell className="pl-6">
                          <div className="flex items-center gap-1 justify-end">
                            {examableSpecialty(patient.id) && (
                              <Button variant="ghost" size="sm" onClick={() => openExamFor(patient)} className="text-teal-700 hover:text-teal-800 hover:bg-teal-50 gap-1.5" data-testid={`write-exam-${patient.id}`}>
                                <Stethoscope className="w-4 h-4" />
                                كتابة معاينة
                              </Button>
                            )}
                            {canAssignExpert && patient.isPhysiotherapy && (
                              <Button variant="ghost" size="sm" onClick={() => setPhysioPricingPatient({ id: patient.id, name: patient.name })} className="text-teal-700 hover:text-teal-800 hover:bg-teal-50 gap-1.5" data-testid={`price-physio-${patient.id}`}>
                                <Activity className="w-4 h-4" />
                                الكلفة والجلسات
                              </Button>
                            )}
                            <Link href={`/patients/${patient.id}${selectedBranch !== "all" ? `?branch=${selectedBranch}` : ""}`}>
                              <Button variant="ghost" size="sm" className="text-primary hover:text-primary hover:bg-primary/10 gap-2">
                                <Eye className="w-4 h-4" />
                                {t.patients.viewFile}
                              </Button>
                            </Link>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}

        {/* Pagination Controls */}
        <div className="p-3 md:p-4 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 md:gap-4">
          <div className="flex items-center gap-2 text-xs md:text-sm text-slate-600">
            <span>{t.patients.show}</span>
            <Select value={String(pageSize)} onValueChange={handlePageSizeChange}>
              <SelectTrigger className="w-16 md:w-20 h-8 md:h-9 text-xs md:text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10</SelectItem>
                <SelectItem value="50">50</SelectItem>
                <SelectItem value="100">100</SelectItem>
              </SelectContent>
            </Select>
            <span>{t.patients.ofTotalRecords} {totalPatients} {t.patients.record}</span>
          </div>

          <div className="flex items-center gap-1 md:gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCurrentPage(p => Math.max(1, p - 1));
                scrollPageToTop();
              }}
              disabled={currentPage === 1}
              className="gap-1 h-8 md:h-9 text-xs md:text-sm px-2 md:px-3"
            >
              <ChevronRight className="w-4 h-4" />
              <span className="hidden sm:inline">{t.patients.previous}</span>
            </Button>
            <span className="text-xs md:text-sm text-slate-600 px-1 md:px-2">
              {currentPage} / {totalPages || 1}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCurrentPage(p => Math.min(totalPages, p + 1));
                scrollPageToTop();
              }}
              disabled={currentPage >= totalPages}
              className="gap-1 h-8 md:h-9 text-xs md:text-sm px-2 md:px-3"
            >
              <span className="hidden sm:inline">{t.patients.next}</span>
              <ChevronLeft className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      <PhysioPricingDialog
        patient={physioPricingPatient}
        open={!!physioPricingPatient}
        onOpenChange={(o) => { if (!o) setPhysioPricingPatient(null); }}
      />

      {examPatient && (
        <Suspense fallback={null}>
        <NewExamDialog
          patientId={examPatient.id}
          patientName={examPatient.name}
          preferSpecialty={examPatient.specialty}
          open={!!examPatient}
          onOpenChange={(o) => { if (!o) setExamPatient(null); }}
          onDone={() => setExamPatient(null)}
        />
        </Suspense>
      )}
      {/* ══ اختيارُ الأقسام قبل التصدير (طلبُ المالك ٢٠٢٦-٠٩-٢٧) ══ */}
      <Dialog open={exportKind !== null} onOpenChange={(o) => { if (!o) setExportKind(null); }}>
        <DialogContent dir="rtl" className="max-w-sm" data-testid="dialog-export-services">
          <DialogHeader>
            <DialogTitle>تصدير {exportKind === "pdf" ? "PDF" : "Excel"} — الأقسام والفترة</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {EXPORT_SERVICES.map((s) => (
              <label key={s.key} className="flex items-center gap-3 cursor-pointer select-none">
                <Checkbox
                  checked={exportServices.includes(s.key)}
                  onCheckedChange={(v) => toggleExportService(s.key, v === true)}
                  data-testid={`checkbox-export-${s.key}`}
                />
                <span className="text-sm">{s.label}</span>
              </label>
            ))}
            {/*  ══ **الفترة** (طلبُ المالك ٢٠٢٦-٠٩-٢٨) — الفتراتُ المتعارفُ عليها في التقارير ══ */}
            <div className="border-t pt-3 space-y-2">
              <div className="text-sm font-semibold">الفترة</div>
              <div className="grid grid-cols-3 gap-1.5" data-testid="group-export-period">
                {EXPORT_PERIODS.map((p) => (
                  <Button
                    key={p.key}
                    type="button"
                    size="sm"
                    variant={exportPeriod.kind === p.key ? "default" : "outline"}
                    className="h-8 text-xs px-1"
                    onClick={() => setExportPeriod((prev) => ({
                      kind: p.key,
                      anchor: p.key === "month"
                        ? (prev.kind === "month" && prev.anchor ? prev.anchor : baghdadToday().slice(0, 7))
                        : (p.key === "day" || p.key === "week")
                          ? (prev.anchor && prev.anchor.length === 10 ? prev.anchor : baghdadToday())
                          : undefined,
                    }))}
                    data-testid={`button-export-period-${p.key}`}
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              {(exportPeriod.kind === "day" || exportPeriod.kind === "week") && (
                <Input
                  type="date"
                  value={exportPeriod.anchor ?? ""}
                  max={baghdadToday()}
                  onChange={(e) => setExportPeriod({ kind: exportPeriod.kind, anchor: e.target.value })}
                  className="h-9"
                  data-testid="input-export-period-date"
                />
              )}
              {exportPeriod.kind === "month" && (
                <Input
                  type="month"
                  value={exportPeriod.anchor ?? ""}
                  max={baghdadToday().slice(0, 7)}
                  onChange={(e) => setExportPeriod({ kind: "month", anchor: e.target.value })}
                  className="h-9"
                  data-testid="input-export-period-month"
                />
              )}
              <p className="text-xs font-medium text-primary" data-testid="text-export-period">
                {exportPeriodLabel(exportPeriod, baghdadToday())} · {exportBranchLabel}
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              {exportPeriod.kind === "all"
                ? "يُصدَّر مَن في ملفّه القسمُ المختار. والأقسامُ الثلاثة مع «الكل» = كلّ المرضى."
                : "يُصدَّر مَن كان له في الفترة نشاطٌ من القسم المختار: تسجيل أو زيارة أو دفعة أو معاينة أو طلب جهاز أو أمر تصنيع."}
            </p>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setExportKind(null)}>إلغاء</Button>
            <Button onClick={runExport} disabled={exportServices.length === 0} data-testid="button-export-run">
              تصدير
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
