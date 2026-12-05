// **مكتبةُ بروتوكولات العلاج الطبيعي** (ترحيل ١٠٦، §4.cj — المرحلةُ الثانية من خطّة العلاج الطبيعي).
//   /physio/protocols       — المكتبة (بحثٌ وفئةٌ وعمرٌ وحالة) + «توفّر الأجهزة بالفروع».
//   /physio/protocols/:id   — البروتوكولُ كاملاً: الأجهزةُ بدرجة دليلها وتوفّرِها، والتمارين، والموانع، والمراجع، والصور.
// العربيةُ للنصّ، والمصطلحُ الطبيّ بالإنكليزية بجانبه (قرارُ المالك). وكلُّ قرار صلاحيةٍ من الخادم (`canEdit`/`canApprove`).
import { toEnglishDigits } from "@shared/digits";
import { deviceLineKey } from "@shared/physio_device_variant";
import { useMemo, useState } from "react";
import { Link, useLocation, useRoute } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowRight, ArrowUp, BookMarked, CheckCircle2, ExternalLink, ImagePlus, Pencil, Plus, Search, Trash2, Archive, RotateCcw, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { moveItem } from "@/lib/utils";
import { ProtocolMeasuresSection } from "@/components/physio/ProtocolMeasures";
import { ExerciseLibraryTab, MissingImagesTab } from "@/components/physio/ExerciseLibrary";
import { ProtocolPhasesSection, type Phase } from "@/components/physio/ProtocolPhases";
import { SupervisorChecklistButton } from "@/components/physio/SupervisorChecklist";
import { isDetailedProtocol, type ChecklistItem } from "@shared/physio_supervisor_checklist";
import { DEVICE_PARAM_FIELDS, DEVICE_PARAM_LABELS, deviceParamsLine } from "@shared/physio_exercises";
import { isScheduled, missingDeviceSettings, requiredSettingKeys, scheduleLabel, type SettingsBlocker } from "@shared/physio_device_settings";
import type { MeasureDef } from "@shared/physio_assessments";
import { useBranchSession } from "@/components/BranchGate";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import type { ProtocolMatch, Range } from "@shared/protocol_search";
import { usePermissions } from "@/hooks/usePermissions";
import {
  AGE_GROUPS, AGE_GROUP_LABELS, AGE_GROUP_LABELS_EN, DRY_NEEDLING_DEVICE_CODE, EVIDENCE_LABELS, EVIDENCE_LABELS_EN, EVIDENCE_LEVELS,
  CENTRE_USES, CENTRE_USE_LABELS, CENTRE_USE_LABELS_EN, CENTRE_USE_HINTS, CENTRE_USE_HINTS_EN, type CentreUse,
  PROTOCOL_CATEGORIES, PROTOCOL_CATEGORY_LABELS, PROTOCOL_CATEGORY_LABELS_EN, PROTOCOL_STATUS_LABELS, PROTOCOL_STATUS_LABELS_EN,
  canEditProtocols, canReadProtocols, isProtocolLang, localizedText,
  type AgeGroup, type EvidenceLevel, type ProtocolCategory, type ProtocolLang, type ProtocolReference,
} from "@shared/physio_protocols";

interface ListRow {
  id: number; code: string; titleAr: string; titleEn: string; category: ProtocolCategory; ageGroup: AgeGroup;
  status: "draft" | "approved"; isArchived: boolean; deviceCount: number; recommendedCount: number;
  /** §4.dn — أجهزةٌ مستعمَلةٌ ناقصةُ الإعدادات (لا يُعتمد قبلها). */
  settingsMissing?: number;
  /** §4.dy — مراحلُه (مكتملُ التفصيل إن كانت له)، وبنودُ سليم المفتوحة. */
  phaseCount?: number; openItems?: number;
  /** مع البحث (§4.dc): أين وُجدت الكلمات ومقتطفٌ حولها. */
  match?: ProtocolMatch;
}

/** نصٌّ بمواضع مظلَّلة — المواضعُ من الخادم بالمحارف. */
function Highlighted({ text, ranges }: { text: string; ranges?: Range[] }) {
  if (!ranges?.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(<mark key={i} className="rounded bg-amber-200/80 px-0.5 text-inherit">{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
interface DeviceLine {
  id?: number; deviceId: number; evidence: EvidenceLevel; parameters: string | null; minutes: number | null; note: string | null;
  parametersEn: string | null; noteEn: string | null;
  //  §4.cx — خاناتُ الجهاز بقيمٍ بلا لغة.
  params?: Record<string, string>;
  //  ترحيل ١٢٢ — «استعمالُ المركز» فعّالاً (المكتوبُ أو المشتقّ)، وهل كُتب.
  centreUse?: CentreUse; centreUseSet?: boolean;
  //  §4.dn — الموعدُ الدوريّ: كلّ كم يوماً وكم مرّة.
  everyDays?: number | null; times?: number | null;
  //  ترحيل ٢٣٣ (§4.is) — استعمالُ الجهاز: سطرٌ لكلّ استعمال؛ `''` السطرُ الوحيد.
  variantKey?: string; variantAr?: string | null; variantEn?: string | null;
  code?: string; nameAr?: string; nameEn?: string; availableBranchIds?: number[];
}
interface Protocol {
  id: number; code: string; titleAr: string; titleEn: string; category: ProtocolCategory; ageGroup: AgeGroup;
  summary: string | null; goals: string | null; assessment: string | null; exercises: string | null;
  contraindications: string | null; precautions: string | null;
  summaryEn: string | null; goalsEn: string | null; assessmentEn: string | null; exercisesEn: string | null;
  contraindicationsEn: string | null; precautionsEn: string | null;
  sessionsPerWeek: number | null; durationWeeks: number | null; sessionMinutes: number | null;
  /** ترحيل ١٢٣ (§4.dd) — عددُ الجلسات أساسُ الجرعة، والأسابيعُ مشتقّة. */
  totalSessions?: number | null;
  /** §4.ha/§4.hb C1 — أقصى عدد الجلسات مع التمديد المكتوب (سقفُ خطّة Opus) — `null` بلا تمديد. */
  maxTotalSessions?: number | null;
  references: ProtocolReference[]; status: "draft" | "approved"; isArchived: boolean;
  approvedByName: string | null; approvedAt: string | null; updatedByName: string | null; updatedAt: string;
  devices: DeviceLine[]; images: { id: number; caption: string | null; sourceUrl: string | null; credit: string | null }[];
  canEdit: boolean; canApprove: boolean;
  //  §4.cp — مقاييسُ التقييم واعتمادُها المستقلّ.
  measures?: MeasureDef[]; measuresStatus?: "draft" | "approved"; measuresApprovedByName?: string | null;
  /** §4.dn — موانعُ الاعتماد: كلُّ جهازٍ مستعمَلٍ ناقصِ الإعدادات بخاناته. */
  settingsBlockers?: SettingsBlocker[];
  /** §4.dq — تذكيراتُ «ذكّر المشرف» من الخطط بهذه الإعدادات. */
  settingsReminder?: { count: number; lastByName: string | null; lastAt: string | null } | null;
  canEditMeasures?: boolean; canApproveMeasures?: boolean;
  //  §4.cx — البرنامجُ على مراحل بتمارينه وبطاقاتها.
  phases?: Phase[];
  /** §4.dy — «اضغطه يا سليم»: البنودُ المكتوبة وما علّمه منها. */
  checklist?: ChecklistItem[];
}
interface Matrix { devices: { id: number; code: string; nameAr: string; nameEn: string }[]; branches: { id: number; name: string }[]; available: string[]; canManage: boolean }

const USE_TONE: Record<CentreUse, string> = {
  core: "bg-sky-100 text-sky-900 border-sky-300",
  adjunct: "bg-violet-100 text-violet-900 border-violet-300",
  not_used: "bg-slate-100 text-slate-600 border-slate-300",
};
const EVIDENCE_TONE: Record<EvidenceLevel, string> = {
  recommended: "bg-emerald-100 text-emerald-800 border-emerald-300",
  optional: "bg-amber-100 text-amber-800 border-amber-300",
  not_recommended: "bg-red-100 text-red-800 border-red-300",
};
const errText = (e: any): string => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try { return JSON.parse(raw)?.error ?? raw; } catch { return raw; }
};

import { LangToggle, useProtocolLang } from "@/components/physio/PhysioLang";

const T = {
  ar: {
    library: "المكتبة", overview: "نظرة عامة", goals: "الأهداف", assessment: "التقييم والقياسات", devices: "الأجهزة: استعمالُ المركز ودرجةُ الدليل",
    device: "الجهاز", grade: "استعمالُ المركز · الدليل", params: "المعاملات", minutes: "الدقائق", availableIn: "متوفّر في", noDevices: "لا أجهزة في هذا البروتوكول.",
    nowhere: "غير متوفّر في أيّ فرع", notHere: "غير متوفّر في فرعك", needle: "يطبّقها حاملُ «الإبر الجافة» وحده",
    exercises: "التمارين والبرنامج المنزلي", exercisesSummary: "ملخّصُ البرنامج", contra: "موانع الاستعمال", precautions: "احتياطات", images: "صورٌ توضيحية", source: "المصدر",
    link: "الرابط", refs: "المراجع", noRefs: "لا مراجع بعد — البروتوكولُ بلا مرجعٍ عالميّ لا يُعتمَد.", lastEdit: "آخرُ تعديل",
    draft: "مسوّدةٌ لم يعتمدها المشرفُ العام بعد — تُقرأ مرجعاً لا تعليمات.", approvedBy: "اعتمده", archived: "مؤرشف",
    perWeek: (n: number) => <><b>{n}</b> جلسات/أسبوع</>, weeks: (n: number) => <>لمدة <b>{n}</b> أسابيع</>, session: (n: number) => <>الجلسة <b>{n}</b> دقيقة</>,
    total: (n: number) => <><b>{n}</b> جلسة</>,
    fallback: "لم تُكتب العربيةُ بعد — المعروضُ الإنكليزية", deviceCount: (n: number, r: number) => `${n} جهاز · ${r} بدليلٍ قويّ`,
  },
  en: {
    library: "Library", overview: "Overview", goals: "Goals", assessment: "Assessment & outcome measures", devices: "Devices: centre use & evidence grade",
    device: "Device", grade: "Centre use · evidence", params: "Parameters", minutes: "Minutes", availableIn: "Available in", noDevices: "No devices in this protocol.",
    nowhere: "Not available in any branch", notHere: "Not available in your branch", needle: "Dry-needling certified staff only",
    exercises: "Exercises & home programme", exercisesSummary: "Programme summary", contra: "Contraindications", precautions: "Precautions", images: "Illustrations", source: "Source",
    link: "Link", refs: "References", noRefs: "No references yet — a protocol without a global reference is not approved.", lastEdit: "Last edited",
    draft: "Draft not yet approved by the physiotherapy supervisor — read it as reference, not as instructions.", approvedBy: "Approved by", archived: "Archived",
    perWeek: (n: number) => <><b>{n}</b> sessions/week</>, weeks: (n: number) => <>for <b>{n}</b> weeks</>, session: (n: number) => <><b>{n}</b> min/session</>,
    total: (n: number) => <><b>{n}</b> sessions</>,
    fallback: "English not written yet — Arabic shown", deviceCount: (n: number, r: number) => `${n} devices · ${r} strong evidence`,
  },
} as const;
const labelsOf = (lang: ProtocolLang) => lang === "en"
  ? { evidence: EVIDENCE_LABELS_EN, age: AGE_GROUP_LABELS_EN, category: PROTOCOL_CATEGORY_LABELS_EN, status: PROTOCOL_STATUS_LABELS_EN }
  : { evidence: EVIDENCE_LABELS, age: AGE_GROUP_LABELS, category: PROTOCOL_CATEGORY_LABELS, status: PROTOCOL_STATUS_LABELS };

function useSessionLike() {
  const session = useBranchSession();
  const permissions = usePermissions();
  return { ...(session ?? {}), permissions } as any;
}

// ══ المكتبة ═══════════════════════════════════════════════════════════════════
export default function PhysioProtocols() {
  const s = useSessionLike();
  const [lang, setLang] = useProtocolLang();
  if (!canReadProtocols(s)) {
    return <div className="p-6 text-center text-muted-foreground" dir="rtl">مكتبةُ البروتوكولات لقسم العلاج الطبيعي.</div>;
  }
  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center gap-2">
        <BookMarked className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold text-primary">بروتوكولات العلاج الطبيعي</h1>
        <div className="mr-auto"><LangToggle lang={lang} onChange={setLang} /></div>
      </div>
      <Tabs defaultValue="library" dir="rtl">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="library" data-testid="tab-protocols">المكتبة</TabsTrigger>
          <TabsTrigger value="exercises" data-testid="tab-exercises">مكتبة التمارين</TabsTrigger>
          <TabsTrigger value="devices" data-testid="tab-devices">توفّر الأجهزة بالفروع</TabsTrigger>
          {canEditProtocols(s) && <TabsTrigger value="images" data-testid="tab-missing-images">الصور المطلوبة</TabsTrigger>}
        </TabsList>
        <TabsContent value="library"><Library canEdit={canEditProtocols(s)} lang={lang} /></TabsContent>
        <TabsContent value="exercises"><ExerciseLibraryTab canEdit={canEditProtocols(s)} lang={lang} /></TabsContent>
        <TabsContent value="devices"><DeviceAvailability /></TabsContent>
        {canEditProtocols(s) && <TabsContent value="images"><MissingImagesTab /></TabsContent>}
      </Tabs>
    </div>
  );
}

function Library({ canEdit, lang }: { canEdit: boolean; lang: ProtocolLang }) {
  const L = labelsOf(lang);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [age, setAge] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  //  **البحثُ في كلّ ما داخل البروتوكول بتطبيعٍ عربيّ** (§4.dc): «الم» = «ألم»، و«ركبه» = «ركبة» — والخادمُ يرتّب ويقول أين وُجدت.
  const term = useDebouncedSearch(q);
  const params = new URLSearchParams();
  if (term) { params.set("q", term); params.set("lang", lang); }
  if (category !== "all") params.set("category", category);
  if (age !== "all") params.set("ageGroup", age);
  if (status === "detailed") params.set("detailed", "1");
  else if (status !== "all") params.set("status", status);
  if (archived) params.set("archived", "1");
  const url = `/api/physio/protocols${params.toString() ? `?${params}` : ""}`;
  const list = useQuery<ListRow[]>({ queryKey: ["/api/physio/protocols", url], queryFn: async () => (await apiRequest("GET", url)).json() });
  const rows = list.data ?? [];
  //  §4.dy — **كم اكتمل**: المكتبةُ كلُّها (بلا مرشّح) — المفصَّلُ منها والمعتمَدُ من المفصَّل؛ والطلبُ نفسُه المخزَّن حين لا مرشّح.
  const all = useQuery<ListRow[]>({ queryKey: ["/api/physio/protocols", "/api/physio/protocols"], queryFn: async () => (await apiRequest("GET", "/api/physio/protocols")).json() });
  const detailedAll = (all.data ?? []).filter((r) => isDetailedProtocol(r.phaseCount));

  return (
    <div className="space-y-3 pt-3">
      {all.data && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm" data-testid="protocols-detailed-count">
          <span className="inline-block h-3 w-3 rounded-sm bg-indigo-600" />
          <b className="text-indigo-900">{lang === "en" ? `Fully detailed: ${detailedAll.length} of ${all.data.length}` : `المفصَّلة بالكامل: ${detailedAll.length.toLocaleString("ar-IQ-u-nu-latn")} من ${all.data.length.toLocaleString("ar-IQ-u-nu-latn")}`}</b>
          <span className="text-indigo-900/80">{lang === "en" ? `· approved: ${detailedAll.filter((r) => r.status === "approved").length}` : `· المعتمَدُ منها: ${detailedAll.filter((r) => r.status === "approved").length.toLocaleString("ar-IQ-u-nu-latn")}`}</span>
          <span className="text-xs text-indigo-900/70">{lang === "en" ? "— framed in blue below, ready for the supervisor's approval" : "— مؤطَّرةٌ بالأزرق أدناه، وجاهزةٌ لاعتماد المشرف العام"}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute right-2 top-2.5 w-4 h-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث باسم الحالة أو بأيّ كلمةٍ فيها — جهاز، تمرين، مقياس، مانع (عربي أو English)"
            className="pr-8" data-testid="protocol-search" />
        </div>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الفئات</SelectItem>
            {PROTOCOL_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{PROTOCOL_CATEGORY_LABELS[c]}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={age} onValueChange={setAge}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الأعمار</SelectItem>
            {AGE_GROUPS.filter((a) => a !== "all").map((a) => <SelectItem key={a} value={a}>{AGE_GROUP_LABELS[a]}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الحالات</SelectItem>
            <SelectItem value="approved">معتمَدة</SelectItem>
            <SelectItem value="draft">مسوّدات</SelectItem>
            <SelectItem value="detailed">المفصَّلة بالكامل</SelectItem>
          </SelectContent>
        </Select>
        {canEdit && (
          <>
            <label className="flex items-center gap-2 text-sm"><Switch checked={archived} onCheckedChange={setArchived} /> المؤرشفة</label>
            <Button onClick={() => setCreating(true)} className="gap-1" data-testid="protocol-new"><Plus className="w-4 h-4" /> بروتوكول جديد</Button>
          </>
        )}
      </div>

      {term && !list.isLoading && (
        <p className="text-sm text-muted-foreground" data-testid="protocol-search-count">
          {rows.length === 0
            ? (lang === "en" ? `No protocol contains “${term}”.` : `لا بروتوكولَ يحوي «${term}».`)
            : (lang === "en" ? `${rows.length} protocol(s) contain “${term}” — best match first.` : `${rows.length} بروتوكول يحوي «${term}» — الأدقُّ أوّلاً.`)}
        </p>
      )}
      {list.isLoading ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
        : rows.length === 0 ? (
          <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="protocols-empty">
            {term ? (lang === "en" ? "Try another word, or fewer words." : "جرّب كلمةً أخرى أو كلماتٍ أقلّ.")
              : <>لا بروتوكولات بهذه الشروط{canEdit ? " — أضف أوّلها من «بروتوكول جديد»." : "."}</>}
          </CardContent></Card>
        ) : (
          <div className={`grid gap-2 ${term ? "" : "md:grid-cols-2"}`}>
            {rows.map((r) => (
              <Link key={r.id} href={`/physio/protocols/${r.id}`}>
                <a className={`block rounded-lg border p-3 space-y-1 ${isDetailedProtocol(r.phaseCount) ? "border-2 border-indigo-500 bg-indigo-50/70 hover:border-indigo-700" : "bg-white hover:border-primary"}`}
                  data-testid={`protocol-row-${r.id}`} data-detailed={isDetailedProtocol(r.phaseCount) ? "1" : "0"} dir={lang === "en" ? "ltr" : "rtl"}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold"><Highlighted text={lang === "en" ? r.titleEn : r.titleAr} ranges={lang === "en" ? r.match?.titleRanges.en : r.match?.titleRanges.ar} /></span>
                    <span className="text-xs text-muted-foreground" dir={lang === "en" ? "rtl" : "ltr"}>
                      <Highlighted text={lang === "en" ? r.titleAr : r.titleEn} ranges={lang === "en" ? r.match?.titleRanges.ar : r.match?.titleRanges.en} /></span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    <Badge variant="secondary">{L.category[r.category]}</Badge>
                    <Badge variant="outline">{L.age[r.ageGroup]}</Badge>
                    <Badge className={r.status === "approved" ? "bg-emerald-600" : "bg-amber-500"}>{lang === "en" ? (r.status === "approved" ? "Approved" : "Draft") : (r.status === "approved" ? "معتمَد" : "مسوّدة")}</Badge>
                    {isDetailedProtocol(r.phaseCount) && (
                      <Badge className="bg-indigo-600" data-testid={`protocol-detailed-${r.id}`}>
                        {r.status === "approved" ? (lang === "en" ? "Fully detailed" : "مفصَّلٌ بالكامل") : (lang === "en" ? "Fully detailed — ready for your approval" : "مفصَّلٌ بالكامل — جاهزٌ لاعتمادك")}</Badge>
                    )}
                    {(r.openItems ?? 0) > 0 && (
                      <Badge variant="outline" className="border-indigo-400 text-indigo-900" data-testid={`protocol-open-items-${r.id}`}>
                        {lang === "en" ? `Questions for Saleem: ${r.openItems}` : `أسئلةٌ لسليم: ${(r.openItems ?? 0).toLocaleString("ar-IQ-u-nu-latn")}`}</Badge>
                    )}
                    <span className="text-muted-foreground">{T[lang].deviceCount(r.deviceCount, r.recommendedCount)}</span>
                    {(r.settingsMissing ?? 0) > 0 && (
                      <Badge className="bg-red-600" data-testid={`protocol-settings-missing-${r.id}`}>
                        {lang === "en" ? "Device settings needed before approval" : "إعداداتُ جهازٍ قبل الاعتماد"}</Badge>
                    )}
                  </div>
                  {/*  **«وُجدت في»** — مكانُ الكلمة ومقتطفٌ حولها، فيُعرف لماذا ظهر البروتوكول قبل فتحه. */}
                  {r.match && r.match.hits.length > 0 && (
                    <div className="mt-1 space-y-1 border-t pt-1.5" data-testid={`protocol-hits-${r.id}`}>
                      {r.match.inTitle && <p className="text-[11px] text-muted-foreground">{lang === "en" ? "Also in:" : "وأيضاً في:"}</p>}
                      {r.match.hits.map((h) => (
                        <div key={h.key} className="text-xs leading-relaxed" data-testid={`protocol-hit-${r.id}-${h.key}`}>
                          <span className="font-medium text-violet-800">{lang === "en" ? h.labelEn : h.label}</span>
                          <span className="text-muted-foreground"> — </span>
                          <span dir="auto" className="text-slate-700"><Highlighted text={h.snippet} ranges={h.ranges} /></span>
                        </div>
                      ))}
                    </div>
                  )}
                </a>
              </Link>
            ))}
          </div>
        )}
      {creating && <ProtocolEditor initial={null} onClose={() => setCreating(false)} />}
    </div>
  );
}

// ══ البروتوكولُ كاملاً ════════════════════════════════════════════════════════
export function PhysioProtocolDetail() {
  const [, params] = useRoute("/physio/protocols/:id");
  const id = Number(params?.id);
  const s = useSessionLike();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [lang, setLang] = useProtocolLang();
  const [editing, setEditing] = useState(false);
  const [addingImage, setAddingImage] = useState(false);
  const q = useQuery<Protocol>({ queryKey: ["/api/physio/protocols", id], enabled: Number.isInteger(id) && id > 0,
    queryFn: async () => (await apiRequest("GET", `/api/physio/protocols/${id}`)).json() });
  const matrix = useQuery<Matrix>({ queryKey: ["/api/physio/devices"] });
  const branchName = (bid: number) => matrix.data?.branches.find((b) => b.id === bid)?.name ?? `#${bid}`;
  const act = useMutation({
    mutationFn: async (path: string) => (await apiRequest(path.startsWith("DELETE ") ? "DELETE" : "POST", path.replace(/^DELETE /, ""), {})).json(),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["/api/physio/protocols"] }); toast({ title: "تمّ" }); },
    onError: (e) => toast({ title: "تعذّر", description: errText(e), variant: "destructive" }),
  });

  if (!canReadProtocols(s)) return <div className="p-6 text-center text-muted-foreground" dir="rtl">مكتبةُ البروتوكولات لقسم العلاج الطبيعي.</div>;
  if (q.isLoading) return <div className="p-6" dir="rtl">جارٍ التحميل…</div>;
  if (!q.data) return <div className="p-6" dir="rtl">البروتوكول غير موجود.</div>;
  const p = q.data;
  const activeBranch = Number(s.branchId) || null;
  const t = T[lang];
  const L = labelsOf(lang);
  const dir = lang === "en" ? "ltr" : "rtl";
  const start = lang === "en" ? "text-left" : "text-right";
  //  نصٌّ باللغة المختارة، وإلّا الأخرى باتّجاهها — مع تنبيهٍ صغير أنه لم يُترجَم بعد.
  const txt = (row: Record<string, any>, field: string) => localizedText(row, field, lang);
  const section = (field: string, title: string, tone?: "danger" | "warn") => {
    const v = txt(p, field);
    if (!v.text) return null;
    return <Section title={title} tone={tone} fallback={v.fallback ? t.fallback : null} textDir={v.fallback ? (lang === "en" ? "rtl" : "ltr") : dir}>{v.text}</Section>;
  };

  return (
    <div className="space-y-4 max-w-5xl" dir={dir} data-testid="protocol-detail">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <Link href="/physio/protocols"><a className="inline-flex items-center gap-1 text-sm text-primary">{lang === "en" ? <ArrowRight className="w-4 h-4 rotate-180" /> : <ArrowRight className="w-4 h-4" />} {t.library}</a></Link>
        <LangToggle lang={lang} onChange={setLang} />
      </div>
      <div className="flex flex-wrap items-start gap-3 justify-between">
        <div>
          <h1 className="text-xl font-bold">{lang === "en" ? p.titleEn : p.titleAr}</h1>
          <p className={`text-muted-foreground ${start}`} dir={lang === "en" ? "rtl" : "ltr"}>{lang === "en" ? p.titleAr : p.titleEn}</p>
          <div className="flex flex-wrap gap-1.5 mt-2 text-xs">
            <Badge variant="secondary">{L.category[p.category]}</Badge>
            <Badge variant="outline">{L.age[p.ageGroup]}</Badge>
            <Badge className={p.status === "approved" ? "bg-emerald-600" : "bg-amber-500"} data-testid="protocol-status">{L.status[p.status]}</Badge>
            {p.isArchived && <Badge variant="destructive">{t.archived}</Badge>}
          </div>
          {p.status === "approved" && p.approvedByName && (
            <p className="text-xs text-muted-foreground mt-1">{t.approvedBy} {p.approvedByName}{p.approvedAt ? ` · ${new Date(p.approvedAt).toLocaleDateString("en-GB")}` : ""}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2" dir="rtl">
          {/*  §4.dy — «اضغطه يا سليم»: لمَن يعتمد (المشرفُ العام والمسؤول)، وفيه كلُّ ما ينتظر قرارَه في هذا البروتوكول. */}
          {p.canApprove && !p.isArchived && <SupervisorChecklistButton protocol={p} lang={lang} />}
          {p.canApprove && p.status === "draft" && !p.isArchived && (
            <Button className="gap-1 bg-emerald-600 hover:bg-emerald-700" disabled={act.isPending || (p.settingsBlockers?.length ?? 0) > 0}
              title={(p.settingsBlockers?.length ?? 0) > 0 ? "املأ إعداداتِ الجهاز أوّلاً" : undefined}
              onClick={() => act.mutate(`/api/physio/protocols/${p.id}/approve`)} data-testid="protocol-approve">
              <CheckCircle2 className="w-4 h-4" /> اعتماد
            </Button>
          )}
          {p.canEdit && !p.isArchived && <Button variant="outline" className="gap-1" onClick={() => setEditing(true)} data-testid="protocol-edit"><Pencil className="w-4 h-4" /> تعديل</Button>}
          {p.canEdit && !p.isArchived && <Button variant="outline" className="gap-1" onClick={() => setAddingImage(true)}><ImagePlus className="w-4 h-4" /> صورة</Button>}
          {p.canEdit && (p.isArchived
            ? <Button variant="outline" className="gap-1" onClick={() => act.mutate(`/api/physio/protocols/${p.id}/restore`)}><RotateCcw className="w-4 h-4" /> استعادة</Button>
            : <Button variant="ghost" className="gap-1 text-red-700" onClick={() => { if (confirm("أرشفة هذا البروتوكول؟ لا يُمحى، ويُستعاد متى شئت.")) act.mutate(`/api/physio/protocols/${p.id}/archive`); }}><Archive className="w-4 h-4" /> أرشفة</Button>)}
        </div>
      </div>

      {p.status === "draft" && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm flex gap-2" data-testid="protocol-draft-note">
          <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <span>{t.draft}</span>
        </div>
      )}

      {/*  §4.dn — **تنبيهُ المشرف قبل الاعتماد**: إعداداتُ الجهاز من جهاز المركز (الموجاتُ الصادمة: النوعُ والشدّةُ والتردّدُ والنبضات). */}
      {(p.settingsBlockers?.length ?? 0) > 0 && !p.isArchived && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm space-y-1" dir="rtl" data-testid="protocol-settings-blockers">
          <div className="flex gap-2 font-semibold text-red-800"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            لا يُعتمد هذا البروتوكول قبل إعدادات الجهاز من جهاز المركز</div>
          {p.settingsBlockers!.map((b) => (
            <p key={b.code} data-testid={`protocol-settings-blocker-${b.code}`}><b>{b.nameAr}</b>: {b.missing.map((m) => m.ar).join("، ")}</p>
          ))}
          <p className="text-xs text-red-900/80">{p.canEdit
            ? "املأها من «تعديل» في خانات الجهاز المعلَّمة بنجمة، ثمّ اعتمد — والمكتوبُ في البروتوكول (الموضعُ والجرعةُ في التجارب والموانع) دليلٌ لك."
            : "يملؤها المشرفُ العام من جهاز المركز قبل الاعتماد."}</p>
          {(p.settingsReminder?.count ?? 0) > 0 && p.settingsReminder?.lastAt && (
            <p className="text-xs font-semibold text-red-900" data-testid="protocol-settings-reminded">
              🔔 ذُكِّر المشرفُ بها من الخطط {p.settingsReminder.count === 1 ? "مرّةً" : `${p.settingsReminder.count} مرّات`} — آخرُها من {p.settingsReminder.lastByName ?? "—"}
              {" · "}{new Date(p.settingsReminder.lastAt).toLocaleString("ar-IQ-u-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </p>
          )}
        </div>
      )}

      {section("summary", t.overview)}
      <div className="flex flex-wrap gap-4 text-sm" data-testid="protocol-dose">
        {p.totalSessions ? <span>{t.total(p.totalSessions)}</span> : null}
        {p.sessionsPerWeek && <span>{t.perWeek(p.sessionsPerWeek)}</span>}
        {p.durationWeeks && <span>{t.weeks(p.durationWeeks)}</span>}
        {p.sessionMinutes && <span>{t.session(p.sessionMinutes)}</span>}
      </div>
      {section("goals", t.goals)}
      {section("assessment", t.assessment)}

      <ProtocolPhasesSection protocolId={p.id} phases={p.phases ?? []} canEdit={p.canEdit} isArchived={p.isArchived} lang={lang} />

      <div className="space-y-2">
        <h2 className="font-semibold">{t.devices}</h2>
        {p.devices.length === 0 ? <p className="text-sm text-muted-foreground">{t.noDevices}</p> : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr>
                <th className={`${start} p-2`}>{t.device}</th><th className={`${start} p-2`}>{t.grade}</th><th className={`${start} p-2`}>{t.params}</th>
                <th className={`${start} p-2`}>{t.minutes}</th><th className={`${start} p-2`}>{t.availableIn}</th>
              </tr></thead>
              <tbody>
                {p.devices.map((d) => {
                  const here = activeBranch ? (d.availableBranchIds ?? []).includes(activeBranch) : true;
                  const params = txt(d, "parameters");
                  const note = txt(d, "note");
                  return (
                    <tr key={deviceLineKey(d.deviceId, d.variantKey)} className="border-t align-top" data-testid={`protocol-device-${deviceLineKey(d.code ?? d.deviceId, d.variantKey)}`}>
                      <td className="p-2"><div className="font-medium">{lang === "en" ? d.nameEn : d.nameAr}</div>
                        {d.variantKey && <div className="text-xs font-semibold text-sky-800" data-testid={`protocol-device-variant-${d.variantKey}`}>{lang === "en" ? (d.variantEn ?? d.variantAr) : d.variantAr}</div>}
                        <div className={`text-xs text-muted-foreground ${start}`} dir={lang === "en" ? "rtl" : "ltr"}>{lang === "en" ? d.nameAr : d.nameEn}</div>
                        {d.code === DRY_NEEDLING_DEVICE_CODE && <div className="text-[11px] text-red-700 mt-0.5">{t.needle}</div>}</td>
                      <td className="p-2 space-y-1">
                        {d.centreUse && (
                          <div>
                            <span className={`inline-block rounded border px-2 py-0.5 text-xs font-semibold ${USE_TONE[d.centreUse]}`} data-testid={`protocol-device-use-${d.code}`}
                              title={(lang === "en" ? CENTRE_USE_HINTS_EN : CENTRE_USE_HINTS)[d.centreUse]}>
                              {(lang === "en" ? CENTRE_USE_LABELS_EN : CENTRE_USE_LABELS)[d.centreUse]}
                            </span>
                            {/*  تقريرُ وكيل المتصفّح — الأساسيُّ بموعدٍ دوريّ ليس «في كلّ جلسة»: يُقال موعدُه. */}
                            <div className="text-[10px] text-muted-foreground mt-0.5">{d.centreUse !== "not_used" && isScheduled(d)
                              ? (lang === "en" ? `On its schedule (${scheduleLabel(d, "en")})` : `بموعده الدوريّ (${scheduleLabel(d, "ar")})`)
                              : (lang === "en" ? CENTRE_USE_HINTS_EN : CENTRE_USE_HINTS)[d.centreUse]}</div>
                          </div>
                        )}
                        <span className={`inline-block rounded border px-2 py-0.5 text-[11px] ${EVIDENCE_TONE[d.evidence]}`} data-testid={`protocol-device-evidence-${d.code}`}>{L.evidence[d.evidence]}</span>
                      </td>
                      <td className="p-2 whitespace-pre-wrap">
                        {d.code && deviceParamsLine(d.code, d.params, lang) && (
                          <div className="font-medium text-xs mb-1" dir={lang === "en" ? "ltr" : "rtl"} data-testid={`protocol-device-params-${d.code}`}>{deviceParamsLine(d.code, d.params, lang)}</div>
                        )}
                        <span dir={params.fallback ? (lang === "en" ? "rtl" : "ltr") : undefined}>{params.text ?? (d.code && deviceParamsLine(d.code, d.params, lang) ? "" : "—")}</span>
                        {note.text && <div className="text-xs text-muted-foreground mt-1" dir={note.fallback ? (lang === "en" ? "rtl" : "ltr") : undefined}>{note.text}</div>}
                        {/*  تقريرُ وكيل المتصفّح — «لا يُستخدم» لا موعدَ له يُعرض (الأسبوعيُّ المحفوظ يبقى جاهزاً إن فعّله سليم — §4.dn). */}
                        {d.centreUse !== "not_used" && scheduleLabel(d, lang) && (
                          <div className="text-xs font-medium text-sky-800 mt-1" data-testid={`protocol-device-schedule-${d.code}`}>
                            {lang === "en" ? "Scheduled: " : "موعدٌ دوريّ: "}{scheduleLabel(d, lang)}</div>
                        )}
                        {missingDeviceSettings({ code: d.code, params: d.params, centreUse: d.centreUse }).length > 0 && (
                          <div className="text-xs font-semibold text-red-700 mt-1" data-testid={`protocol-device-missing-${d.code}`}>
                            {lang === "en" ? "Needed before approval: " : "مطلوبٌ قبل الاعتماد: "}
                            {missingDeviceSettings({ code: d.code, params: d.params, centreUse: d.centreUse }).map((m) => (lang === "en" ? m.en : m.ar)).join(lang === "en" ? ", " : "، ")}</div>
                        )}
                      </td>
                      <td className="p-2">{d.minutes ?? "—"}</td>
                      <td className="p-2 text-xs">
                        {(d.availableBranchIds ?? []).length === 0 ? <span className="text-red-700">{t.nowhere}</span>
                          : (d.availableBranchIds ?? []).map(branchName).join("، ")}
                        {!here && <div className="text-red-700">{t.notHere}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ProtocolMeasuresSection protocolId={p.id} measures={p.measures ?? []} status={p.measuresStatus ?? "draft"}
        approvedByName={p.measuresApprovedByName ?? null} canEdit={Boolean(p.canEditMeasures)} canApprove={Boolean(p.canApproveMeasures)}
        isArchived={p.isArchived} lang={lang} />

      {section("exercises", (p.phases ?? []).length ? t.exercisesSummary : t.exercises)}
      {section("contraindications", t.contra, "danger")}
      {section("precautions", t.precautions, "warn")}

      {p.images.length > 0 && (
        <div className="space-y-2">
          <h2 className="font-semibold">{t.images}</h2>
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
            {p.images.map((img) => (
              <figure key={img.id} className="rounded-md border p-2 space-y-1">
                <img src={`/api/physio/protocol-images/${img.id}`} alt={img.caption ?? ""} className="w-full max-h-56 object-contain bg-muted/30" />
                {img.caption && <figcaption className="text-sm">{img.caption}</figcaption>}
                <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                  {img.credit && <span>{t.source}: {img.credit}</span>}
                  {img.sourceUrl && <a href={img.sourceUrl} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-0.5"><ExternalLink className="w-3 h-3" /> {t.link}</a>}
                  {p.canEdit && <button className="ms-auto text-red-700" onClick={() => act.mutate(`DELETE /api/physio/protocols/${p.id}/images/${img.id}`)} aria-label="حذف الصورة"><Trash2 className="w-3.5 h-3.5" /></button>}
                </div>
              </figure>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-1">
        <h2 className="font-semibold">{t.refs}</h2>
        {p.references.length === 0 ? <p className="text-sm text-amber-800">{t.noRefs}</p> : (
          <ol className="list-decimal pl-5 text-sm space-y-1" dir="ltr" style={{ textAlign: "left" }}>
            {p.references.map((r, i) => (
              <li key={i}>{r.title}{r.org ? ` — ${r.org}` : ""}{r.year ? ` (${r.year})` : ""}
                {r.url && <a href={r.url} target="_blank" rel="noreferrer" className="text-primary mx-1 inline-flex items-center"><ExternalLink className="w-3 h-3" /></a>}</li>
            ))}
          </ol>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t.lastEdit}: {p.updatedByName ?? "—"} · {new Date(p.updatedAt).toLocaleString("en-GB")}</p>

      {editing && <ProtocolEditor initial={p} onClose={() => setEditing(false)} />}
      {addingImage && <ImageDialog protocolId={p.id} onClose={() => setAddingImage(false)} />}
    </div>
  );
}

function Section({ title, children, tone, fallback, textDir }: {
  title: string; children: React.ReactNode; tone?: "danger" | "warn"; fallback?: string | null; textDir?: "rtl" | "ltr";
}) {
  const cls = tone === "danger" ? "border-red-300 bg-red-50" : tone === "warn" ? "border-amber-300 bg-amber-50" : "bg-white";
  return (
    <div className={`rounded-md border p-3 ${cls}`}>
      <h2 className="font-semibold mb-1">{title}{fallback && <span className="ms-2 text-[11px] font-normal text-muted-foreground" data-testid="protocol-fallback">({fallback})</span>}</h2>
      <div className="text-sm whitespace-pre-wrap leading-7" dir={textDir}>{children}</div>
    </div>
  );
}

// ══ المحرّر ═══════════════════════════════════════════════════════════════════
function ProtocolEditor({ initial, onClose }: { initial: Protocol | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const matrix = useQuery<Matrix>({ queryKey: ["/api/physio/devices"] });
  const [f, setF] = useState(() => ({
    code: initial?.code ?? "", titleAr: initial?.titleAr ?? "", titleEn: initial?.titleEn ?? "",
    category: (initial?.category ?? "spine") as ProtocolCategory, ageGroup: (initial?.ageGroup ?? "adult") as AgeGroup,
    summary: initial?.summary ?? "", goals: initial?.goals ?? "", assessment: initial?.assessment ?? "", exercises: initial?.exercises ?? "",
    contraindications: initial?.contraindications ?? "", precautions: initial?.precautions ?? "",
    summaryEn: initial?.summaryEn ?? "", goalsEn: initial?.goalsEn ?? "", assessmentEn: initial?.assessmentEn ?? "",
    exercisesEn: initial?.exercisesEn ?? "", contraindicationsEn: initial?.contraindicationsEn ?? "", precautionsEn: initial?.precautionsEn ?? "",
    sessionsPerWeek: initial?.sessionsPerWeek ? String(initial.sessionsPerWeek) : "", durationWeeks: initial?.durationWeeks ? String(initial.durationWeeks) : "",
    sessionMinutes: initial?.sessionMinutes ? String(initial.sessionMinutes) : "",
    totalSessions: initial?.totalSessions ? String(initial.totalSessions) : "",
  }));
  //  §4.hb C1 — «أقصى عدد جلسات (مع التمديد المكتوب)»: للمعتمِد وحده، ويُرسَل حين يتغيّر وحده (والخادمُ يفحصه ويكتب سطرَ تدقيق).
  const maxInitial = initial?.maxTotalSessions ? String(initial.maxTotalSessions) : "";
  const [maxTotal, setMaxTotal] = useState(maxInitial);
  const canMax = Boolean(initial?.canApprove);
  const maxDigits = maxTotal.trim().replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c));
  const maxParsed: number | null = maxDigits === "" ? null : /^\d+$/.test(maxDigits) ? Number(maxDigits) : NaN;
  const totalNow = Number(String(f.totalSessions).trim().replace(/[\u0660-\u066C\u06F0-\u06F9]/g, (c) => toEnglishDigits(c))) || 0;
  const maxInvalid: string | null = maxParsed === null ? null : !Number.isInteger(maxParsed) ? "أقصى عدد الجلسات رقمٌ صحيح بلا كلمات ولا فواصل — أو اتركه فارغاً"
    : maxParsed > 300 || (totalNow > 0 && maxParsed < totalNow) ? "أقصى عدد الجلسات بين عدد الجلسات و300" : null;
  const [lines, setLines] = useState<DeviceLine[]>(() => (initial?.devices ?? []).map((d) => ({
    deviceId: d.deviceId, evidence: d.evidence, parameters: d.parameters, minutes: d.minutes, note: d.note,
    parametersEn: d.parametersEn ?? null, noteEn: d.noteEn ?? null, params: d.params ?? {},
    //  الفعّالُ يُحفَظ مكتوباً: ما يراه سليم في الصفحة هو ما يُكتب.
    centreUse: d.centreUse, everyDays: d.everyDays ?? null, times: d.times ?? null,
    variantKey: d.variantKey ?? "", variantAr: d.variantAr ?? null, variantEn: d.variantEn ?? null })));
  const [refs, setRefs] = useState<ProtocolReference[]>(() => initial?.references ?? []);
  const set = (k: keyof typeof f) => (e: any) => setF((p) => ({ ...p, [k]: typeof e === "string" ? e : e.target.value }));
  const unused = useMemo(() => (matrix.data?.devices ?? []).filter((d) => !lines.some((l) => l.deviceId === d.id)), [matrix.data, lines]);
  const nameOf = (id: number) => matrix.data?.devices.find((d) => d.id === id);
  //  كلُّ نصٍّ بنسختيه جنباً إلى جنب — العربيةُ بمصطلحها الإنكليزيّ، والإنكليزيةُ للطبيب (قرارُ المالك).
  const bi = (k: "summary" | "goals" | "assessment" | "exercises" | "contraindications" | "precautions", label: string, labelEn: string, rows: number) => (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid gap-1">{label}<Textarea rows={rows} value={f[k]} onChange={set(k)} data-testid={`pf-${k}`} /></label>
      <label className="grid gap-1" dir="ltr">{labelEn}<Textarea rows={rows} dir="ltr" value={f[`${k}En`]} onChange={set(`${k}En`)} data-testid={`pf-${k}En`} /></label>
    </div>
  );
  const setLine = (i: number, patch: Partial<DeviceLine>) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { ...f, references: refs, devices: lines };
      //  رقمٌ صحيح أو فارغٌ مقصود — وما سواهما يُردّ هنا: `Number("٣٠ جلسة")` = NaN ويُرسَل `null` فيمحو التمديدَ صامتاً.
      if (canMax && maxTotal.trim() !== maxInitial) {
        if (maxInvalid) throw new Error(maxInvalid);
        body.maxTotalSessions = maxParsed;
      }
      const r = initial ? await apiRequest("PUT", `/api/physio/protocols/${initial.id}`, body) : await apiRequest("POST", "/api/physio/protocols", body);
      return r.json();
    },
    onSuccess: (row: any) => {
      qc.invalidateQueries({ queryKey: ["/api/physio/protocols"] });
      const blockers: SettingsBlocker[] = row?.settingsBlockers ?? [];
      const missingText = blockers.map((b) => `${b.nameAr}: ${b.missing.map((m) => m.ar).join("، ")}`).join(" · ");
      const warnings: string[] = row?.warnings ?? [];
      //  رسالةٌ واحدة (`TOAST_LIMIT = 1` — الثانيةُ تمحو الأولى): «حُفظ» وتحتها الخططُ فوق الأقصى الجديد.
      const main = row?.demoted
        ? (blockers.length ? `عاد مسوّدةً — لا يبقى معتمَداً قبل إعدادات الجهاز (${missingText}).` : "عُدّل بروتوكولٌ معتمَد فعاد مسوّدةً بانتظار اعتماد المشرف العام.")
        : blockers.length ? `لا يُعتمد قبل إعدادات الجهاز: ${missingText}` : "";
      const desc = [main, warnings.length ? `خططٌ فوق الأقصى الجديد: ${warnings.join(" · ")}` : ""].filter(Boolean).join(" — ");
      toast({ title: "حُفظ", description: desc || undefined });
      onClose();
      if (!initial && row?.id) navigate(`/physio/protocols/${row.id}`);
    },
    onError: (e) => toast({ title: "تعذّر الحفظ", description: errText(e), variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{initial ? "تعديل البروتوكول" : "بروتوكول جديد"}</DialogTitle></DialogHeader>
        <div className="grid gap-3 text-sm">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="grid gap-1">اسم الحالة بالعربية<Input value={f.titleAr} onChange={set("titleAr")} data-testid="pf-titleAr" /></label>
            <label className="grid gap-1">المصطلح الطبي بالإنكليزية<Input dir="ltr" value={f.titleEn} onChange={set("titleEn")} data-testid="pf-titleEn" /></label>
            <label className="grid gap-1">الرمز (إنكليزي صغير)<Input dir="ltr" value={f.code} onChange={set("code")} placeholder="low-back-pain-adult" data-testid="pf-code" /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1">الفئة
                <Select value={f.category} onValueChange={set("category")}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{PROTOCOL_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{PROTOCOL_CATEGORY_LABELS[c]}</SelectItem>)}</SelectContent></Select>
              </label>
              <label className="grid gap-1">الفئة العمرية
                <Select value={f.ageGroup} onValueChange={set("ageGroup")}><SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{AGE_GROUPS.map((a) => <SelectItem key={a} value={a}>{AGE_GROUP_LABELS[a]}</SelectItem>)}</SelectContent></Select>
              </label>
            </div>
          </div>
          {bi("summary", "نظرة عامة", "Overview", 2)}
          {/*  ترحيل ١٢٣ (§4.dd) — عددُ الجلسات أساسُ الجرعة، والأسابيعُ تُشتقّ منه في الخادم (`normalizeDose`). */}
          <div className="grid grid-cols-3 gap-2">
            <label className="grid gap-1">عدد الجلسات<Input inputMode="numeric" value={f.totalSessions} onChange={set("totalSessions")} data-testid="input-protocol-totalSessions" /></label>
            <label className="grid gap-1">جلسات/أسبوع<Input inputMode="numeric" value={f.sessionsPerWeek} onChange={set("sessionsPerWeek")} /></label>
            <label className="grid gap-1">دقائق الجلسة<Input inputMode="numeric" value={f.sessionMinutes} onChange={set("sessionMinutes")} /></label>
          </div>
          {initial && (
            <div className="grid sm:grid-cols-[14rem_1fr] gap-2 items-start" data-testid="protocol-max-total">
              <label className="grid gap-1">أقصى عدد جلسات (مع التمديد المكتوب)
                <Input inputMode="numeric" value={maxTotal} onChange={(e) => setMaxTotal(e.target.value)} disabled={!canMax}
                  placeholder="بلا تمديد" aria-invalid={Boolean(maxInvalid)} className={maxInvalid ? "border-red-500" : undefined} data-testid="input-protocol-maxTotalSessions" />
                {maxInvalid && <span className="text-[11px] text-red-700" data-testid="protocol-max-invalid">{maxInvalid}</span>}</label>
              <p className="text-[11px] text-muted-foreground m-0 sm:pt-6">
                {canMax
                  ? "السقفُ الذي لا تتجاوزه خطّةُ Bionic AI لهذا البروتوكول — بين عدد الجلسات و300. اتركه فارغاً إن لم يُكتب تمديد، فيكون السقفُ عددَ الجلسات."
                  : "يغيّره المسؤولُ أو المشرفُ العام."}
              </p>
            </div>
          )}
          <p className="text-xs text-muted-foreground -mt-1" data-testid="protocol-weeks-derived">
            {Number(f.totalSessions) > 0 && Number(f.sessionsPerWeek) > 0
              ? `المدّة نحو ${Math.ceil(Number(f.totalSessions) / Number(f.sessionsPerWeek))} أسابيع — تُحسب من العدد والتواتر. والأخصائيُّ يعدّلهما لمريضه في خطّته.`
              : "اكتب عددَ الجلسات وجلساتِ الأسبوع — تُحسب المدّةُ منهما."}
          </p>
          {bi("goals", "الأهداف", "Goals", 3)}
          {bi("assessment", "التقييم والقياسات", "Assessment & outcome measures", 3)}

          <div className="space-y-2 rounded-md border p-2">
            <p className="font-semibold">الأجهزة: استعمالُ المركز ودرجةُ الدليل</p>
            <p className="text-[11px] text-muted-foreground">«استعمالُ المركز» وحده يحكم خطّةَ المريض: الأساسيُّ في كلّ جلسة، والمساعدُ يتناوب (جهازٌ مساعدٌ واحد في كلّ جلسة)، و«لا يُستخدم» لا يدخل الخطّة. ودرجةُ الدليل للمعرفة ولا تمنع شيئاً.
              و«الموعدُ الدوريّ» (كلّ كم يوماً وكم مرّة) يُخرج الجهازَ من «كلّ جلسة» ومن التناوب فيُطلب حين يحين موعدُه — كالموجات الصادمة أسبوعياً.
              والخاناتُ بنجمةٍ حمراء إعداداتٌ من جهاز المركز لا يُعتمد البروتوكولُ قبلها.</p>
            {lines.map((l, i) => (
              <div key={`${deviceLineKey(l.deviceId, l.variantKey)}-${i}`} className="grid gap-2 sm:grid-cols-[1fr_9rem_9rem_5rem_auto] items-start border-b pb-2" data-testid={`pf-device-${i}`}>
                <div><div className="font-medium">{nameOf(l.deviceId)?.nameAr} <span className="text-xs text-muted-foreground" dir="ltr">{nameOf(l.deviceId)?.nameEn}</span></div>
                  {/*  ترحيل ٢٣٣ — وصفُ الاستعمال لسطرٍ له مفتاح (إلزاميٌّ بالعربية). */}
                  {l.variantKey ? (
                    <div className="grid gap-1 sm:grid-cols-2 mt-1">
                      <Input placeholder="الاستعمال (مثلاً: هبوط القدم — FES)" value={l.variantAr ?? ""} onChange={(e) => setLine(i, { variantAr: e.target.value || null })} data-testid={`pf-device-${i}-variantAr`} />
                      <Input dir="ltr" placeholder="Use (e.g. Drop foot — FES)" value={l.variantEn ?? ""} onChange={(e) => setLine(i, { variantEn: e.target.value || null })} data-testid={`pf-device-${i}-variantEn`} />
                    </div>
                  ) : null}
                  <div className="grid gap-1 sm:grid-cols-2 mt-1">
                    <Input placeholder="المعاملات (الشدّة، التردّد، الموضع…)" value={l.parameters ?? ""} onChange={(e) => setLine(i, { parameters: e.target.value || null })} />
                    <Input dir="ltr" placeholder="Parameters (intensity, frequency, site…)" value={l.parametersEn ?? ""} onChange={(e) => setLine(i, { parametersEn: e.target.value || null })} data-testid={`pf-device-${i}-paramsEn`} />
                    <Input placeholder="ملاحظة" value={l.note ?? ""} onChange={(e) => setLine(i, { note: e.target.value || null })} />
                    <Input dir="ltr" placeholder="Note" value={l.noteEn ?? ""} onChange={(e) => setLine(i, { noteEn: e.target.value || null })} />
                  </div>
                  {(DEVICE_PARAM_FIELDS[nameOf(l.deviceId)?.code ?? ""] ?? []).length > 0 && (() => {
                    const code = nameOf(l.deviceId)?.code ?? "";
                    const required = l.centreUse === "not_used" ? new Set<string>() : requiredSettingKeys(code);
                    const missing = new Set(missingDeviceSettings({ code, params: l.params, centreUse: l.centreUse ?? "core" }).flatMap((m) => m.keys));
                    return (
                      <div className="grid gap-1 grid-cols-2 sm:grid-cols-3 mt-1" data-testid={`pf-device-${i}-params`}>
                        {(DEVICE_PARAM_FIELDS[code] ?? []).map((k) => (
                          <label key={k} className="grid gap-0.5 text-xs">
                            <span>{DEVICE_PARAM_LABELS[k].ar}{DEVICE_PARAM_LABELS[k].unit ? ` (${DEVICE_PARAM_LABELS[k].unit})` : ""}
                              {required.has(k) && <span className="text-red-600 font-bold" title="من جهاز المركز — لا يُعتمد البروتوكولُ قبلها"> *</span>}</span>
                            <Input dir="ltr" value={l.params?.[k] ?? ""} className={missing.has(k) ? "border-red-400 bg-red-50/60" : undefined}
                              data-testid={`pf-device-${i}-param-${k}`}
                              onChange={(e) => setLine(i, { params: { ...(l.params ?? {}), [k]: e.target.value } })} />
                          </label>
                        ))}
                      </div>
                    );
                  })()}
                  <div className="flex flex-wrap items-center gap-1 mt-1 text-xs" data-testid={`pf-device-${i}-schedule`}>
                    <span className="text-muted-foreground">موعدٌ دوريّ (اختياري): كلّ</span>
                    <Input inputMode="numeric" className="w-14 h-8" value={l.everyDays ?? ""} data-testid={`pf-device-${i}-everyDays`}
                      onChange={(e) => setLine(i, { everyDays: e.target.value ? Number(e.target.value) : null })} />
                    <span className="text-muted-foreground">يوماً، عددُ المرّات</span>
                    <Input inputMode="numeric" className="w-14 h-8" value={l.times ?? ""} data-testid={`pf-device-${i}-times`}
                      onChange={(e) => setLine(i, { times: e.target.value ? Number(e.target.value) : null })} />
                    <span className="text-muted-foreground">(فارغٌ = بلا حدّ)</span>
                  </div></div>
                <Select value={l.centreUse ?? "core"} onValueChange={(v) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, centreUse: v as CentreUse } : x)))}>
                  <SelectTrigger data-testid={`pf-device-${i}-use`}><SelectValue /></SelectTrigger>
                  <SelectContent>{CENTRE_USES.map((u) => <SelectItem key={u} value={u}>{CENTRE_USE_LABELS[u]} — {CENTRE_USE_HINTS[u]}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={l.evidence} onValueChange={(v) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, evidence: v as EvidenceLevel } : x)))}>
                  <SelectTrigger data-testid={`pf-device-${i}-evidence`}><SelectValue /></SelectTrigger>
                  <SelectContent>{EVIDENCE_LEVELS.map((e) => <SelectItem key={e} value={e}>{EVIDENCE_LABELS[e]}</SelectItem>)}</SelectContent>
                </Select>
                <Input inputMode="numeric" placeholder="دقائق" value={l.minutes ?? ""}
                  onChange={(e) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, minutes: e.target.value ? Number(e.target.value) : null } : x)))} />
                <div className="flex sm:flex-col items-center gap-0.5">
                  {/*  §4.do — الترتيبُ كما يريده المشرف: الخطّةُ الجديدة تنسخ الأجهزةَ بترتيبها. */}
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === 0} aria-label="أعلى" data-testid={`pf-device-${i}-up`}
                    onClick={() => setLines((xs) => moveItem(xs, i, -1))}><ArrowUp className="w-4 h-4" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={i === lines.length - 1} aria-label="أسفل" data-testid={`pf-device-${i}-down`}
                    onClick={() => setLines((xs) => moveItem(xs, i, 1))}><ArrowDown className="w-4 h-4" /></Button>
                  {/*  ترحيل ٢٣٣ — استعمالٌ آخر للجهاز نفسِه: سطرٌ بإعداداته (بمفتاحٍ جديد). */}
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="استعمالٌ آخر لهذا الجهاز" title="استعمالٌ آخر لهذا الجهاز" data-testid={`pf-device-${i}-add-variant`}
                    onClick={() => setLines((xs) => {
                      const used = new Set(xs.filter((x) => x.deviceId === l.deviceId).map((x) => x.variantKey ?? ""));
                      let n = 2; while (used.has(`use-${n}`)) n++;
                      const next: DeviceLine = { ...l, variantKey: `use-${n}`, variantAr: null, variantEn: null, params: {}, parameters: null, parametersEn: null, note: null, noteEn: null };
                      return [...xs.slice(0, i + 1), next, ...xs.slice(i + 1)];
                    })}><Plus className="w-4 h-4" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setLines((xs) => xs.filter((_, j) => j !== i))} aria-label="إزالة الجهاز"
                    data-testid={`pf-device-${i}-remove`}><Trash2 className="w-4 h-4" /></Button>
                </div>
              </div>
            ))}
            {unused.length > 0 && (
              <Select value="" onValueChange={(v) => setLines((xs) => [...xs, { deviceId: Number(v), evidence: "recommended", centreUse: "core", parameters: null, minutes: null, note: null, parametersEn: null, noteEn: null, params: {}, everyDays: null, times: null }])}>
                <SelectTrigger className="w-60" data-testid="pf-add-device"><SelectValue placeholder="+ أضف جهازاً" /></SelectTrigger>
                <SelectContent>{unused.map((d) => <SelectItem key={d.id} value={String(d.id)}>{d.nameAr} — {d.nameEn}</SelectItem>)}</SelectContent>
              </Select>
            )}
          </div>

          {bi("exercises", "التمارين والبرنامج المنزلي", "Exercises & home programme", 4)}
          {bi("contraindications", "موانع الاستعمال", "Contraindications", 3)}
          {bi("precautions", "احتياطات", "Precautions", 2)}

          <div className="space-y-2 rounded-md border p-2">
            <p className="font-semibold">المراجع العالمية</p>
            {refs.map((r, i) => (
              <div key={i} className="grid gap-1 sm:grid-cols-[1fr_8rem_5rem_1fr_auto] items-center" dir="ltr">
                <Input placeholder="Title" value={r.title} onChange={(e) => setRefs((xs) => xs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                <Input placeholder="Org" value={r.org ?? ""} onChange={(e) => setRefs((xs) => xs.map((x, j) => (j === i ? { ...x, org: e.target.value } : x)))} />
                <Input placeholder="Year" value={r.year ?? ""} onChange={(e) => setRefs((xs) => xs.map((x, j) => (j === i ? { ...x, year: e.target.value ? Number(e.target.value) : null } : x)))} />
                <Input placeholder="https://…" value={r.url ?? ""} onChange={(e) => setRefs((xs) => xs.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
                <Button variant="ghost" size="icon" onClick={() => setRefs((xs) => xs.filter((_, j) => j !== i))} aria-label="حذف المرجع"><Trash2 className="w-4 h-4" /></Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setRefs((xs) => [...xs, { title: "", org: null, year: null, url: null }])}>+ مرجع</Button>
          </div>
          {initial?.status === "approved" && (
            <p className="text-xs text-amber-800">تعديلُ بروتوكولٍ معتمَد يعيده مسوّدةً ما لم تكن المشرفَ العام أو المسؤول.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={save.isPending || (canMax && maxTotal.trim() !== maxInitial && Boolean(maxInvalid))} onClick={() => save.mutate()} data-testid="pf-save">حفظ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImageDialog({ protocolId, onClose }: { protocolId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState("");
  const [credit, setCredit] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const send = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append("file", file!); fd.append("caption", caption); fd.append("credit", credit); fd.append("sourceUrl", sourceUrl);
      const r = await fetch(`/api/physio/protocols/${protocolId}/images`, { method: "POST", body: fd, credentials: "include" });
      if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`);
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["/api/physio/protocols", protocolId] }); toast({ title: "أُضيفت الصورة" }); onClose(); },
    onError: (e) => toast({ title: "تعذّر الرفع", description: errText(e), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>صورة توضيحية</DialogTitle></DialogHeader>
        <div className="grid gap-2 text-sm">
          <Input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <label className="grid gap-1">الوصف<Input value={caption} onChange={(e) => setCaption(e.target.value)} /></label>
          <label className="grid gap-1">المصدر (مثل BTL أو Physiopedia)<Input value={credit} onChange={(e) => setCredit(e.target.value)} /></label>
          <label className="grid gap-1">رابط المصدر<Input dir="ltr" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" /></label>
          <p className="text-xs text-muted-foreground">صورٌ من مصادر عالمية بنسبتها — للاستعمال الداخليّ.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={!file || send.isPending} onClick={() => send.mutate()}>رفع</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ══ توفّرُ الأجهزة بالفروع ═════════════════════════════════════════════════════
function DeviceAvailability() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const m = useQuery<Matrix>({ queryKey: ["/api/physio/devices"] });
  const toggle = useMutation({
    mutationFn: async (v: { deviceId: number; branchId: number; available: boolean }) =>
      (await apiRequest("PUT", `/api/physio/devices/${v.deviceId}/branches/${v.branchId}`, { available: v.available })).json(),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["/api/physio/devices"] }); qc.invalidateQueries({ queryKey: ["/api/physio/protocols"] }); },
    onError: (e) => toast({ title: "تعذّر", description: errText(e), variant: "destructive" }),
  });
  if (!m.data) return <p className="text-sm text-muted-foreground pt-3">جارٍ التحميل…</p>;
  const has = (d: number, b: number) => m.data!.available.includes(`${d}:${b}`);
  return (
    <div className="pt-3 space-y-2">
      <p className="text-sm text-muted-foreground">أيُّ جهازٍ موجودٌ في أيّ فرع — يظهر في كلّ بروتوكول، وتُبنى عليه خطّةُ المريض في فرعه.{m.data.canManage ? "" : " (للعرض — يضبطه المشرفُ العام والمسؤول.)"}</p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid="device-matrix">
          <thead className="bg-muted/50"><tr><th className="text-right p-2">الجهاز</th>{m.data.branches.map((b) => <th key={b.id} className="p-2 text-center whitespace-nowrap">{b.name}</th>)}</tr></thead>
          <tbody>
            {m.data.devices.map((d) => (
              <tr key={d.id} className="border-t">
                <td className="p-2"><div>{d.nameAr}</div><div className="text-xs text-muted-foreground text-right" dir="ltr">{d.nameEn}</div></td>
                {m.data!.branches.map((b) => (
                  <td key={b.id} className="p-2 text-center">
                    {m.data!.canManage
                      ? <Switch checked={has(d.id, b.id)} disabled={toggle.isPending} onCheckedChange={(v) => toggle.mutate({ deviceId: d.id, branchId: b.id, available: v })} data-testid={`avail-${d.code}-${b.id}`} />
                      : (has(d.id, b.id) ? "✓" : "—")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
