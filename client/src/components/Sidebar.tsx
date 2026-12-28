import { isSupervisorManager } from "@shared/supervisor_approval";
import { Link, useLocation } from "wouter";
import { SeasonalLogo } from "@/components/SeasonalDecor";
import { LayoutDashboard, Users, UserPlus, LogOut, FileBarChart, Building2, ShieldCheck, Menu, X, BarChart3, Calculator, Settings, User, Globe, ClipboardCheck, CalendarDays, Activity, Target, ClipboardList, TrendingUp, PhoneCall, Wrench, Bell, Stethoscope, KeyRound, BadgePercent, Wallet, Undo2, Trash2, Banknote, Eye, BookOpen, Dumbbell, CalendarCheck, CalendarClock, ScrollText, ArrowUpDown, ArrowUpToLine, ChevronUp, ChevronDown, ShieldAlert, Coins, Hourglass, Megaphone, Forward, UserRoundCheck } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import { useBranchSession } from "@/components/BranchGate";
import { BranchSwitcher, branchSwitcherVisible } from "@/components/BranchSwitcher";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { usePermissions } from "@/hooks/usePermissions";
import { canRequestPaymentCorrection } from "@shared/payment_correction_access";
import { canTrashPatients, TRASH_TITLE, trashBadgeSeenKey } from "@shared/patient_trash";
import { LEGACY_QUEUE_TITLE } from "@shared/pending_charge";
import { DECISION_QUEUE_SIDEBAR_LABEL } from "@shared/decision_queue";
//  ══ **الأهليّةُ من الدالّة القانونية نفسِها — لا قائمةُ أدوارٍ ثانية**
//  (تصحيحٌ لاحق) ═══════════════════════════════════════════════════════
//  كانت الشارةُ والصفُّ يُعيدان كتابةَ شرط `canCompleteReceptionSale`
//  يدوياً (`isAdmin || role في reception/accountant/branch_manager`) —
//  متطابقٌ اليوم، لكنّه ينحرف صامتاً إن تغيّرت القاعدةُ القانونية في
//  `shared/commercial.ts` ولم يتذكّر أحدٌ هذا الملفّ.
import { canCompleteReceptionSale } from "@shared/commercial";
import { canCreateReview, canDecideReview, canSuperviseReview, RETURNED_FROM_DOCTOR_TITLE } from "@shared/medical_review";
//  ══ **«خصومات سابقة»** (تصحيحٌ تشغيليّ ٢٠٢٦-٠٨-٢٨) ═══════════════════
//  نفسُ المبدأ أعلاه بالضبط: `canApproveServiceDiscount` هي الدالّةُ
//  القانونية التي تحرس `/api/discounts/:id/decide` فعلياً
//  (`shared/discount.ts`)، فالأهليّةُ هنا منها لا من قائمة أدوارٍ يدوية.
import { canApproveServiceDiscount, DISCOUNT_HISTORY_TITLE } from "@shared/discount";
import { useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, SIDEBAR_BADGES_KEY, type SidebarBadgesResponse } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { applySidebarOrder, moveSidebarItem, type SidebarMove } from "@shared/sidebar_order";
import logoImage from "@/assets/logo.png";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n/LanguageContext";
import { useLanguage } from "@/i18n/LanguageContext";
import { hasAnyRole, hidesDashboard, onlyRoles, rolesOf } from "@shared/user_roles";
import { mayManageAppointmentsClient } from "@/components/appointments/AppointmentDialog";
import { canWriteCashBook } from "@shared/cash_book";
import { canExecutePlans, canReadPlans } from "@shared/physio_plans";
import { canViewOutcomes } from "@shared/physio_assessments";
import { canApproveProtocols, canReadProtocols } from "@shared/physio_protocols";
import { canOperateNoExam } from "@shared/pending_charge";
import { sidebarToneOf } from "@/components/sidebar_tones";
import { SidebarClockWeather, TopBarClockWeather } from "@/components/ClockWeather";
import { InboxBell, InboxWatcher } from "@/components/InboxBell";
import { NEW_PATIENTS_TITLE } from "@shared/new_patients";
import { REFUNDS_REPORT_TITLE, canViewRefundsReport } from "@shared/refunds_report";


interface BranchSettings {
  branchId: number;
  showDashboard: boolean;
  showPatients: boolean;
  showPayments: boolean;
  showAccounting: boolean;
  showStatistics: boolean;
}

export function Sidebar() {
  const [location] = useLocation();
  const { logout } = useAuth();
  const permissions = usePermissions();
  const { t, language } = useTranslation();
  const { setLanguage } = useLanguage();
  //  ══ **الجلسةُ الحيّة** (§4.ch) ══ كانت نسخةً تُقرأ من التخزين مرّةً عند التركيب ولا تتحدّث — فما يغيّره المسؤولُ
  //  في حساب موظّفٍ (دورٌ أو صلاحية) لا يبلغ شريطَه حتى يُعيد التحميل، وقد تُقرأ عند التحميل لقطةٌ أقدم. فصار الشريطُ
  //  يقرأ المخزنَ المشترك الذي يحدّثه `/api/auth/user` (`App.tsx`) — نفسَ ما يقرؤه `usePermissions`.
  const branchSession = useBranchSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);

  // Fetch branch settings
  //  ══ تصل بلا خروجٍ وعودة (٢٠٢٦-٠٩-١٩) ═══════════════════════════════
  //  الافتراضاتُ العامّة في `queryClient.ts` تُطفئ الاثنين
  //  (`refetchInterval: false` · `refetchOnWindowFocus: false`) وتضع
  //  `staleTime: 60_000` — فتبديلُ المسؤولِ لخيارِ إظهارٍ كان لا يبلغ موظّفَ
  //  الفرع حتى يخرج ويعود. و`"always"` لا `true`: الثانيةُ تُقاس بالبيات،
  //  فالستّون ثانية كانت ستبتلع أغلبَ العودات.
  const { data: branchSettings } = useQuery<BranchSettings>({
    queryKey: ["/api/branch-settings"],
    enabled: !!branchSession,
    refetchInterval: 30_000,
    refetchOnWindowFocus: "always",
  });

  //  ══ **أرقامُ الشريط كلُّها في طلبٍ واحد** (§4.ii) ═══════════════════════════════════════════════════════════════════
  //  كانت ستّةَ عشرَ طلبَ عدٍّ مستقلّاً عند كلّ تحميلٍ وبعد كلّ إشارة تحديث، وكلٌّ يمرّ بالجلسة والصلاحيات في الخادم من أوّله.
  //  فصار `GET /api/sidebar/badges` واحداً، **وكلُّ رقمٍ فيه من دالّة بابه القديم نفسِه** (حارسُه ونطاقُه وعدُّه — `server/sidebar/badges.ts`)،
  //  والمفتاحُ يحضر لمن هو أهلُه وحده. **والأهليّةُ هنا كما كانت** تحكم العرض: رقمٌ لا يُقرأ إلّا حيث كان الشريطُ يطلبه.
  //  والمفتاحُ يحمل بصمةَ الجلسة (الأدوار والصلاحيات والفرع) — فما يمنحه المسؤولُ يُطلب في الحال كما كانت `enabled` تفعل لكلّ عدّاد.
  //  وكلُّ إبطالٍ لمفتاح عدّادٍ قديم يُبطل هذا معه (`invalidatesSidebarBadges` في `queryClient.ts`) — فالسلّةُ تصفر لحظةَ فتحها كما كانت.
  const badgeSessionPrint = branchSession ? JSON.stringify([
    branchSession.isAdmin, branchSession.branchId, rolesOf(branchSession), (branchSession as any).accessibleBranches ?? null, permissions,
  ]) : null;
  const { data: badges } = useQuery<SidebarBadgesResponse>({
    queryKey: [SIDEBAR_BADGES_KEY, branchSession?.userId ?? null, badgeSessionPrint],
    enabled: !!branchSession,
    refetchInterval: 5 * 60_000,
    queryFn: async () => {
      //  `since` للسلّة كما كان: آخرُ زيارةٍ لصفحتها على هذا الجهاز لهذا المستخدم (`trashBadgeSeenKey`).
      let since: string | null = null;
      try { since = localStorage.getItem(trashBadgeSeenKey(branchSession?.userId)); } catch { since = null; }
      const url = since ? `${SIDEBAR_BADGES_KEY}?since=${encodeURIComponent(since)}` : SIDEBAR_BADGES_KEY;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) return {};
      return res.json();
    },
  });
  const badgeOf = (eligible: boolean, key: keyof SidebarBadgesResponse): number => (eligible ? badges?.[key] ?? 0 : 0);

  // Delivery-alert count for the التنبيهات badge.
  //  **قاعدةُ الخادم نفسُها** (`/api/manufacturing/notifications`): الخبيرُ والمديرُ والمسؤول، وإلّا فموظّفُ فرعٍ يرى
  //  المرضى أو المحاسبة — لا قائمةُ أدوارٍ كانت تُظهر الصفحةَ لاستقبالٍ بلا صلاحيةٍ فيصله ٤٠٣.
  const alertEligible = !!branchSession && (
    branchSession.isAdmin ||
    hasAnyRole(branchSession, ["prosthetics_expert", "branch_manager"]) ||
    (Boolean(branchSession.branchId) && (permissions.canViewPatients || permissions.canManageAccounting))
  );
  const alertCount = badgeOf(alertEligible, "alertCount");

  //  ══ **شارةُ «مُعادة للتصحيح»** (ترحيل ٠٦٧) — **عددُ الفرع** هو الحاكم (المهمّةُ للفرع لا للموظّف).
  //  البوّابةُ في الخادم `canOperateNoExam` (المسؤول أو «إضافة مرضى») — لا الدور (قرارُ المالك ٢٠٢٦-٠٩-٣٠).
  const returnedEligible = canOperateNoExam(branchSession as any);
  const returnedCount = badgeOf(returnedEligible, "returned");

  //  ══ **شارةُ المحذوفات — إشعارٌ معلوماتيّ يُطفَأ بالمشاهدة** (2026-08-31): `?since=` آخرُ زيارةٍ لصفحة `/patient-trash`
  //  لكلّ مستخدمٍ لا لكلّ متصفّح (`trashBadgeSeenKey(userId)` — الدالّةُ نفسُها التي تكتب بها `PatientTrash.tsx`)، والصفحةُ تُبطل
  //  مفتاحَ عدّادها فيُبطَل هذا معه — فالشارةُ تصفر لحظةَ المشاهدة.
  const trashEligible = canTrashPatients(branchSession as any);
  const trashCount = badgeOf(trashEligible, "trash");

  //  ══ **شارةُ «معايناتي»** — طابورُ عملٍ لا إشعار: يبقى حتى يوقّع الطبيبُ معاينةَ كلّ صفّ. والأهليّةُ نفسُ ما يُظهر الفقرة.
  const worklistCount = badgeOf(!!permissions.canWriteMedicalExam, "worklist");

  //  ══ **«المُرجَعون من الطبيب»** (§4.ar، تكملةُ البند ١٨) — للاستعلامات وللطبيب، بالدالّتين اللتين تحرسان النقطةَ نفسَها.
  const returnedFromDoctorEligible = canCreateReview(branchSession as any) || canDecideReview(branchSession as any);
  const returnedFromDoctorCount = badgeOf(returnedFromDoctorEligible, "returnedFromDoctor");

  //  ══ **شارةُ «بانتظار الحسم»** — `canCompleteReceptionSale` بعينها (`shared/commercial.ts`)، والعدّادُ كلُّ فروع النطاق بلا فلتر.
  const decisionQueueEligible = canCompleteReceptionSale(branchSession as any);
  const decisionQueueCount = badgeOf(decisionQueueEligible, "decisionQueue");

  //  ══ **شارةُ الطابور الموروث** — نفسُ أهليّة «مُعادة للتصحيح» (`canOperateNoExam`).
  const legacyReviewCount = badgeOf(returnedEligible, "legacyReview");

  //  ══ **شارةُ «خصومات سابقة»** (٢٠٢٦-٠٨-٢٨) — بقيّةُ طابورٍ متقاعد، والعنصرُ يختفي عند الصفر (`hideWhenZero`).
  const discountHistoryEligible = canApproveServiceDiscount(branchSession as any);
  const discountHistoryCount = badgeOf(discountHistoryEligible, "discountHistory");

  //  ══ **«طلبات التصحيح»** — للمسؤول العام وحده: الدفعاتُ والصرفُ وسطورُ الدفتر (§4.ce) والسحبُ من القاصتين (§4.fy)
  //  والاسترجاعُ وتسليمُ مستشفى العين (§4.fz) — رقمٌ واحد يجمعها.
  const adminBadges = !!branchSession?.isAdmin;
  const paymentCorrectionsCount = badgeOf(adminBadges, "paymentCorrections") + badgeOf(adminBadges, "moneyCorrections")
    + badgeOf(adminBadges, "reserveWithdrawals") + badgeOf(adminBadges, "refunds") + badgeOf(adminBadges, "hospitalDeliveries") + badgeOf(adminBadges, "socketRemakes") + badgeOf(adminBadges, "lateCap")
    + badgeOf(adminBadges, "orderCancelRequests") + badgeOf(adminBadges, "supervisorRequests");

  //  ══ **«طلبات محوّلة إليك»** (§4.jy) — مديرُ الفرع وحده: طلبٌ ماليّ لم يقرّره المسؤولُ خلال المهلة. والخادمُ يحضر المفتاحَ له وحده.
  const escalationsEligible = !branchSession?.isAdmin && hasAnyRole(branchSession, ["branch_manager"]);
  const escalationsCount = badgeOf(escalationsEligible, "approvalEscalations");

  //  ══ **«اعتمادات العلاج الطبيعي»** (ترحيل ١٩٨، §4.gz) — للمسؤول والمشرف العام كبوّابة الخادم.
  const physioApprover = canApproveProtocols(branchSession ? { ...branchSession, permissions } : null);
  const redFlagPending = badgeOf(physioApprover, "redFlags");

  //  ══ **«الأقساط»** (§4.ea) — لمن يرى المرضى ودفعاتِهم، كحارس الخادم؛ والرقمُ المتأخّرةُ في فرع الجلسة (والمسؤولُ كلُّ الفروع).
  const installmentsEligible = Boolean(branchSession?.isAdmin) || (permissions.canViewPatients && permissions.canViewPayments);
  const installmentsOverdue = badgeOf(installmentsEligible, "installmentsOverdue");

  //  ══ **شارةُ «القالب الاختباري»** (§4.bz) — مرضى يُطلَب الاتصالُ بهم اليوم بشأن قالبهم النهائي؛ للاستعلامات والإدارة لا للخبير.
  const trialEligible = Boolean(branchSession) && !onlyRoles(branchSession, ["prosthetics_expert"])
    && Boolean(branchSession?.isAdmin || permissions.canViewPatients);
  const trialCallCount = badgeOf(trialEligible, "trialCalls");

  //  ══ **ترتيبُ الشريط لكلّ حساب** (ترحيل ١٤٦، §4.ed) ══ صاحبُ الحساب يرتّب فقراتِه («أصعد ما أريد وأُنزل ما أستعمله قليلاً»)،
  //  ويُحفظ على حسابه فيتبعه على كلّ جهاز. الترتيبُ عرضٌ لا صلاحية: يُطبَّق قبل التصفية، فلا يُظهر فقرةً لا يملكها صاحبُها.
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const sidebarUserId = branchSession?.userId ?? null;
  const canReorder = Boolean(sidebarUserId);
  const { data: sidebarOrderData } = useQuery<{ order: string[] | null }>({
    queryKey: ["/api/sidebar-order", sidebarUserId],
    enabled: canReorder,
    queryFn: async () => {
      const res = await fetch("/api/sidebar-order", { credentials: "include" });
      //  تعذّر التحميل ⟵ الترتيبُ الأصليّ، لا شريطٌ فارغ.
      if (!res.ok) return { order: null };
      return res.json();
    },
  });
  const [reorderOpen, setReorderOpen] = useState(false);
  //  ما رتّبه الآن ولم يصل الخادمَ بعد — `undefined` = لا مسوّدة (المحفوظ)، و`null` = الأصليّ.
  const [orderDraft, setOrderDraft] = useState<string[] | null | undefined>(undefined);
  const [lastMoved, setLastMoved] = useState<string | null>(null);
  const pendingOrder = useRef<string[] | null | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  //  الحفظُ متسلسلٌ: نقرتان سريعتان لا يسبق حفظُ الأولى حفظَ الثانية فيكتب فوقها.
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const flushOrderSave = (): Promise<void> => {
    if (saveTimer.current !== null) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const order = pendingOrder.current;
    if (order === undefined) return saveChain.current;
    pendingOrder.current = undefined;
    saveChain.current = saveChain.current.then(async () => {
      try {
        const res = await apiRequest("PUT", "/api/sidebar-order", { order });
        const body = await res.json();
        queryClient.setQueryData(["/api/sidebar-order", sidebarUserId], { order: body?.order ?? null });
      } catch {
        toast({ title: "تعذّر حفظ ترتيب القائمة", description: "أُعيد الترتيبُ المحفوظ — حاول ثانيةً.", variant: "destructive" });
        pendingOrder.current = undefined;
        setOrderDraft(undefined);
        void queryClient.invalidateQueries({ queryKey: ["/api/sidebar-order"] });
      }
    });
    return saveChain.current;
  };
  //  صفحةٌ تُغلق قبل مهلة الحفظ لا تُضيع آخرَ نقرة.
  useEffect(() => () => { void flushOrderSave(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const finishReorder = () => {
    setReorderOpen(false);
    setLastMoved(null);
    void flushOrderSave().then(() => setOrderDraft(undefined));
  };
  //  إغلاقُ قائمة الهاتف وهي في الترتيب = «تمّ»: فلا تُفتح بعدها بصفوفٍ لا تُضغط.
  const prevMobileOpen = useRef(mobileOpen);
  useEffect(() => {
    if (prevMobileOpen.current && !mobileOpen && reorderOpen) finishReorder();
    prevMobileOpen.current = mobileOpen;
  }, [mobileOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  //  الفقرةُ التي تحرّكت تبقى أمام العين — ولو قفزت إلى أعلى القائمة.
  useEffect(() => {
    if (!lastMoved) return;
    for (const el of Array.from(document.querySelectorAll(`[data-reorder-href="${CSS.escape(lastMoved)}"]`))) {
      try { (el as HTMLElement).scrollIntoView({ block: "nearest" }); } catch { /* زينة */ }
    }
  }, [lastMoved, orderDraft]);

  // Close mobile menu when route changes
  useEffect(() => {
    setMobileOpen(false);
  }, [location]);

  const baseMenuItems = [
    { label: t.sidebar.dashboard, icon: LayoutDashboard, href: "/", adminOnly: false, settingKey: "showDashboard" as const, permission: null },
    { label: t.sidebar.patientRegistry, icon: Users, href: "/patients", adminOnly: false, settingKey: "showPatients" as const, permission: "canViewPatients" as const },
    { label: t.sidebar.addPatient, icon: UserPlus, href: "/patients/new", adminOnly: false, settingKey: "showPatients" as const, permission: "canAddPatients" as const },
    { label: t.sidebar.followUps, icon: PhoneCall, href: "/follow-ups", adminOnly: false, settingKey: "showPatients" as const, permission: "canViewPatients" as const, badge: trialCallCount },
    //  «المواعيد» (بوابةُ المريض): مواعيدُ الفرع في يومٍ بأزرار حالتها — للاستقبال ومدير الفرع والمسؤول، كحارس الخادم.
    { label: "المواعيد", icon: CalendarCheck, href: "/appointments", adminOnly: false, settingKey: null, permission: null, eligible: mayManageAppointmentsClient(branchSession) },
    { label: t.sidebar.financialReports, icon: FileBarChart, href: "/reports", adminOnly: false, settingKey: "showPayments" as const, permission: "canViewReports" as const },
    { label: language === "ar" ? "التقرير اليومي للمرضى" : "Daily Patient Report", icon: CalendarDays, href: "/reports/daily-patients", adminOnly: false, settingKey: "showPayments" as const, permission: "canViewReports" as const },
    //  «ملخص مرضى اليوم» (§4.gy) — بمفتاحٍ يشعله المالكُ لكلّ موظّف (`canViewTodaySummary`)، كبوّابة الخادم؛ والمسؤولُ بسلطته.
    { label: language === "ar" ? "ملخص مرضى اليوم" : "Today's Patients", icon: ScrollText, href: "/reports/today-summary", adminOnly: false, settingKey: null, permission: "canViewTodaySummary" as const },
    //  «المرضى الجدد» (§4.kj) — هل باشر كلٌّ منهم وكم دفع ومتى سُجّل؛ بـ«عرض التقارير» كبوّابة الخادم، والمبلغُ لمن يرى المدفوعات.
    { label: NEW_PATIENTS_TITLE, icon: UserRoundCheck, href: "/reports/new-patients", adminOnly: false, settingKey: null, permission: "canViewReports" as const },
    //  «المسترجع للمرضى» (§4.kd) — المسؤولُ ومديرُ الفرع بـ«عرض المدفوعات»، بقاعدة الخادم نفسِها.
    { label: REFUNDS_REPORT_TITLE, icon: Undo2, href: "/reports/refunds", adminOnly: false, settingKey: null, permission: null, eligible: canViewRefundsReport(branchSession ? { ...branchSession, permissions } : null) },
    { label: t.sidebar.accountingSystem, icon: Calculator, href: "/accounting", adminOnly: false, settingKey: "showAccounting" as const, permission: "canManageAccounting" as const },
    //  دفترُ القاصة اليوميّ (§4.ca) — للمحاسب ومدير الفرع والمسؤول وحدهم، كبوّابة الخادم.
    { label: "دفتر القاصة", icon: BookOpen, href: "/cash-book", adminOnly: false, settingKey: null, permission: null, eligible: canWriteCashBook(branchSession) },
    //  قاصةُ الدكتور (§4.cb) — للمسؤول وحده بقرار المالك.
    { label: "قاصة الدكتور", icon: Wallet, href: "/dr-box", adminOnly: true, settingKey: null, permission: null },
    { label: t.sidebar.branches, icon: Building2, href: "/branches", adminOnly: true, settingKey: null, permission: null },
    //  الإحصائياتُ تقرأ `/api/patients` (تحتاج «عرض المرضى») مع تقاريرها — فبلا الاثنين تُفتح فارغة (§4.ch).
    { label: t.sidebar.statistics, icon: BarChart3, href: "/statistics", adminOnly: false, settingKey: "showStatistics" as const, permission: null, eligible: Boolean(branchSession?.isAdmin) || (permissions.canViewReports && permissions.canViewPatients) },
    //  والاستبيانُ يُختار له مريضٌ من السجلّ — فبلا «عرض المرضى» لا يُملأ.
    { label: t.sidebar.surveys, icon: ClipboardCheck, href: "/surveys", adminOnly: false, settingKey: null, permission: null, eligible: Boolean(branchSession?.isAdmin) || (permissions.canManageSurveys && permissions.canViewPatients) },
    { label: t.sidebar.sessionEntry, icon: Activity, href: "/session-tracking/entry", adminOnly: false, settingKey: null, permission: "canEnterSessions" as const },
    { label: t.sidebar.sessionTargets, icon: Target, href: "/session-tracking/targets", adminOnly: false, settingKey: null, permission: "canManageSessionTargets" as const },
    { label: t.sidebar.sessionsList, icon: ClipboardList, href: "/session-tracking/list", adminOnly: false, settingKey: null, permission: "canViewSessionsReport" as const },
    { label: t.sidebar.sessionAnalytics, icon: TrendingUp, href: "/session-tracking/analytics", adminOnly: false, settingKey: null, permission: "canViewSessionsReport" as const },
    //  مكتبةُ بروتوكولات العلاج الطبيعي (§4.cj) — بالقاعدة نفسِها التي تحرس قراءتَها في الخادم.
    { label: "بروتوكولات العلاج الطبيعي", icon: Dumbbell, href: "/physio/protocols", adminOnly: false, settingKey: null, permission: null, eligible: canReadProtocols(branchSession ? { ...branchSession, permissions } : null) },
    //  خططُ العلاج الطبيعي (§4.cm) — الاعتماداتُ والمسندةُ إليّ، لمن يقرأ الخطط كبوّابة الخادم.
    { label: "خطط العلاج الطبيعي", icon: ClipboardList, href: "/physio/plans", adminOnly: false, settingKey: null, permission: null, eligible: canReadPlans(branchSession ? { ...branchSession, permissions } : null) },
    //  جلساتُ اليوم (§4.cn) — لمنفّذي القسم، بالقاعدة نفسِها التي تحرس التنفيذَ في الخادم.
    { label: "جلسات اليوم", icon: CalendarCheck, href: "/physio/today", adminOnly: false, settingKey: null, permission: null, eligible: canExecutePlans(branchSession ? { ...branchSession, permissions } : null) },
    //  نتائجُ العلاج الطبيعي (§4.cp) — للأخصائيّ ومدير الفرع والمشرف والمسؤول، بقاعدة الخادم نفسِها.
    { label: "نتائج العلاج الطبيعي", icon: TrendingUp, href: "/physio/outcomes", adminOnly: false, settingKey: null, permission: null, eligible: canViewOutcomes(branchSession ? { ...branchSession, permissions } : null) },
    //  اعتماداتُ العلاج الطبيعي (§4.gz) — العلاماتُ الحمراء في المعاينات، للمسؤول والمشرف العام وحدهما.
    { label: "اعتمادات العلاج الطبيعي", icon: ShieldAlert, href: "/physio/approvals", adminOnly: false, settingKey: null, permission: null, eligible: physioApprover, badge: redFlagPending },
    //  «تكلفة Bionic AI» (§4.he — C5) — مجموعُ الشهر والحدُّ الشهريّ وتجربةُ الإعدادات، للمسؤول وحده كبوّابة الخادم.
    { label: "تكلفة Bionic AI", icon: Coins, href: "/physio/ai-cost", adminOnly: true, settingKey: null, permission: null },
    //  «رسائل للمرضى» (§4.il) — رسالةٌ جماعية لكلّ مريضٍ اشترى ونزّل التطبيق، للمسؤول وحده كبوّابة الخادم.
    { label: "رسائل للمرضى", icon: Megaphone, href: "/patient-broadcasts", adminOnly: true, settingKey: null, permission: null },
    //  ══ **«بانتظار الحسم»** (المرحلة الخامسة — كانت «متابعة ما بعد
    //  المعاينة») ══════════════════════════════════════════════════════
    //  **ولا الطبيبُ بعد اليوم**: الحسمُ صار حصراً لمن يحمل
    //  `canCompleteReceptionSale` — الطبيبُ يكتب معاينته ويخرج، ولا زرَّ
    //  بيعٍ له في هذه الصفحة أصلاً. **`eligible` لا `roles`**: القاعدةُ
    //  التي تفتح البابين نفسِهما (`shared/commercial.ts`) — لا قائمةَ
    //  أدوارٍ ثانية تنحرف عنها صامتة لو تغيّرت القاعدةُ لاحقاً.
    { label: DECISION_QUEUE_SIDEBAR_LABEL, icon: ClipboardCheck, href: "/post-exam-followups", adminOnly: false, settingKey: null, permission: null, eligible: decisionQueueEligible, badge: decisionQueueCount },
    //  ══ **«خصومات سابقة»** (تصحيحٌ تشغيليّ ٢٠٢٦-٠٨-٢٨ — كانت «اعتماد
    //  الخصومات») ══════════════════════════════════════════════════════
    //  طابورُ اعتمادٍ حيّ لم يعد له وجود: الخصمُ يُطبَّق فوراً عند الحفظ،
    //  ولا صفَّ جديداً يراه أحدٌ هنا. `eligible` من الدالّة القانونية نفسِها
    //  لا قائمةَ أدوارٍ يدوية، و`hideWhenZero` يُسقط العنصرَ كلَّه حين يفرغ
    //  الطابورُ الموروث — نفسُ نمط «بانتظار الحسم» و«مبالغ سابقة بانتظار
    //  الإكمال» معاً.
    //  **يبقى ظاهراً ولو فرغ المعلَّق** (قرارُ المالك ٢٠٢٦-١٠-٠٧: «يبقوا وبها تاريخُ ما حدث كي أفحص إن احتجت»):
    //  الصفحةُ تعرض المكتمل والمرفوض والملغى، والشارةُ وحدها تعدّ المعلَّق.
    { label: DISCOUNT_HISTORY_TITLE, icon: BadgePercent, href: "/discount-approvals", adminOnly: false, settingKey: null, permission: null, eligible: discountHistoryEligible, badge: discountHistoryCount },
    //  ══ **شارةُ العدد** (تحكّمُ شاراتِ الشريط الجانبي، 2026-08-31) ═══════
    //  طابورُ عمل — لا تُخفيها المشاهدة، وحدها القائمةُ تفرغ.
    //  «معايناتي» لمن يكتب المعاينة وحده — ولا للمسؤول بسلطته: لا قائمةَ عملٍ له بلا العلَم (§4.ch).
    { label: "معايناتي", icon: Stethoscope, href: "/my-exams", adminOnly: false, settingKey: null, permission: "canWriteMedicalExam" as const, noAdminBypass: true, badge: worklistCount },
    //  «مراجعة الطبيب» بقاعدة الخادم `canSuperviseReview`: المسؤولُ ومديرُ الفرع يشرفان، والطبيبُ يقرّر (§4.ch).
    { label: "مراجعة الطبيب", icon: ClipboardCheck, href: "/medical-review", adminOnly: false, settingKey: null, permission: null, eligible: canSuperviseReview(branchSession as any) },
    { label: RETURNED_FROM_DOCTOR_TITLE, icon: Undo2, href: "/returned-from-doctor", adminOnly: false, settingKey: null, permission: null, eligible: returnedFromDoctorEligible, badge: returnedFromDoctorCount },
    //  **المراجعةُ المالية لعمليات «بلا معاينة»** — طابورٌ مستقلٌّ عن
    //  «معايناتي» و«مراجعة الطبيب»: سؤالٌ واحد له شاشتُه.
    //
    //  **والقائمةُ تطابق الخادمَ ولا تضيق عنه**: شرطُ الخادم شكلاً هو
    //  «مسؤولٌ أو دورُه طبيب أو يحمل `canWriteMedicalExam`»، ثمّ يصفّي
    //  ══ **طابورُ الإكمال الموروث — خرج من عمل الطبيب** ══════════════════
    //  كان «مراجعة مبيعات بلا معاينة» ويقف عليه طبيبٌ ليجعل المالَ حقيقياً.
    //  وقد أُلغيت تلك السلطة (قرارُ المالك): المبلغُ يُقيَّد لحظةَ إدخاله من
    //  الاستعلامات، ولا صفَّ جديد يدخل هذا الطابور.
    //
    //  فما بقي فيه **مبالغُ عملياتٍ وقعت قبل التغيير** تنتظر إنساناً يُنهيها
    //  — والإنسانُ هو الاستقبالُ ومديرُ الفرع والمسؤول، بالبوّابة نفسِها
    //  التي يقبلها الخادم (`canAddPatients`). **ولا يراه الطبيبُ بدوره.**
    //  ══ **شارةٌ بلا صفّ عند الصفر** (المرحلة الخامسة) ══════════════════
    //  طابورٌ فارغٌ لا يستحقّ سطراً في الشريط الجانبيّ — `hideWhenZero`
    //  تُخفي الصفَّ كلَّه لا الشارةَ وحدها (كانت الشارةُ تختفي والصفُّ يبقى).
    { label: LEGACY_QUEUE_TITLE, icon: Wallet, href: "/no-exam-review", adminOnly: false, settingKey: null, permission: null, eligible: returnedEligible, badge: legacyReviewCount, hideWhenZero: true },
    { label: "مُعادة للتصحيح", icon: Undo2, href: "/returned-charges", adminOnly: false, settingKey: null, permission: null, eligible: returnedEligible, badge: returnedCount, hideWhenZero: true },
    //  ══ **«طلبات تصحيح الدفعات»** (إكمالُ واجهة تحكّم تصحيح الدفعات،
    //  2026-08-30) ══════════════════════════════════════════════════════
    //  `adminOnly: true` وحدها تحجب مديرَ الفرع وكلَّ دورٍ آخر — لا قائمةَ
    //  أدوارٍ ولا صلاحيةَ دقيقة: هذه سلطةٌ للمسؤول العام حصراً في الخادم
    //  نفسِه (`server/payments/correction_routes.ts: isGlobalAdmin`).
    //  و`hideWhenZero` تُخفي الصفَّ كلَّه حين لا يوجد طلبٌ معلَّق — نفسُ نمط
    //  «خصومات سابقة» و«الطابور الموروث» أعلاه بالضبط.
    //  **ويبقى ظاهراً ولو فرغ المعلَّق** (قرارُ المالك ٢٠٢٦-١٠-٠٧) — والصفحةُ صارت تعرض المعتمَد والمرفوض بقرارهما.
    //  **وصارت «طلبات التصحيح»** تجمع الدفعات والمصاريف وسطورَ الدفتر (قرارُ المالك ٢٠٢٦-١٠-١٣، §4.ce التكملة).
    { label: "طلبات التصحيح", icon: Banknote, href: "/payment-corrections", adminOnly: true, settingKey: null, permission: null, badge: paymentCorrectionsCount },
    //  §4.jy — يظهر حين يتحوّل إليه طلب، والتنبيهُ يفتح الصفحةَ ولو أُغلق الطلب (فيرى مَن قرّره).
    { label: "طلبات محوّلة إليك", icon: Forward, href: "/approval-escalations", adminOnly: false, settingKey: null, permission: null, eligible: escalationsEligible, badge: escalationsCount, hideWhenZero: true },
    //  «طلباتي لتصحيح الدفعات والتكلفة» (§4.hh) — لحامل «طلب تصحيح المدفوعات وتكلفة الأقسام» ومعه «عرض المدفوعات» (القاعدةُ المشتركة؛ والمسؤولُ لا يحمله):
    //  طلباتُه وحالُها قراءةً — الدفعاتُ وتكلفةُ الأقسام (التكملة ٣).
    { label: "طلباتي لتصحيح الدفعات والتكلفة", icon: Hourglass, href: "/payment-corrections/mine", adminOnly: false, settingKey: null, permission: null, eligible: canRequestPaymentCorrection({ isAdmin: Boolean(branchSession?.isAdmin), permissions }) || isSupervisorManager(branchSession) },
    //  الأقساطُ (§4.ea): ظاهرةٌ ولو صفرَ المتأخّر — ففيها المستحقُّ قريباً وكلُّ الخطط.
    { label: "الأقساط", icon: CalendarClock, href: "/installments", adminOnly: false, settingKey: null, permission: null, eligible: installmentsEligible, badge: installmentsOverdue },
    //  سردٌ إشرافيٌّ للقراءة فقط — بلا شارةٍ (ليست طابورَ انتظار).
    { label: "المراجعة اليومية", icon: Eye, href: "/daily-review", adminOnly: true, settingKey: null, permission: null },
    //  لوحةُ التصنيع: المسؤولُ والمديرُ (اللوحة) والخبيرُ بدوره أو بقدرته (أوامرُه) — كبوّابتَي الخادم.
    { label: "تصنيع الأطراف والمساند", icon: Wrench, href: "/manufacturing", adminOnly: false, settingKey: null, permission: null, eligible: Boolean(branchSession?.isAdmin) || hasAnyRole(branchSession, ["prosthetics_expert", "branch_manager"]) || permissions.canWorkAsExpert },
    { label: "التنبيهات", icon: Bell, href: "/notifications", adminOnly: false, settingKey: null, permission: null, eligible: alertEligible, badge: alertCount },
    //  **والمحذوفاتُ لمن يحذف ويستعيد** — مسؤولٌ أو مديرُ فرعٍ أو طبيب.
    //  بقاعدة الخادم `canTrashPatients` (المسؤول أو «حذف المرضى») — كانت قائمةَ أدوارٍ تُظهرها لكلّ طبيبٍ فيصله «غير مصرّح» (§4.ch).
    { label: TRASH_TITLE, icon: Trash2, href: "/patient-trash", adminOnly: false, settingKey: null, permission: null, eligible: trashEligible, badge: trashCount },
    //  للمسؤول بسلطته وحدها كالخادم — كان يُشترط معه علَمُ `canManageSettings` المخزَّن فيختفي عن مسؤولٍ أُنشئ بعد إزالته من النافذة.
    { label: t.sidebar.systemSettings, icon: Settings, href: "/admin", adminOnly: true, settingKey: null, permission: null },
  ];

  const effectiveSidebarOrder = orderDraft !== undefined ? orderDraft : (sidebarOrderData?.order ?? null);
  const orderedMenuItems = applySidebarOrder(baseMenuItems, effectiveSidebarOrder);

  // Filter menu items based on admin status, branch settings, and permissions
  const menuItems = orderedMenuItems.filter(item => {
    // Admin-only items are only shown to admin users
    if (item.adminOnly && !branchSession?.isAdmin) {
      return false;
    }
    
    //  لوحةُ التحكّم تُخفى عمّن **أدوارُه كلُّها** لها شاشةُ عملٍ أخرى (§4.ch) — القاعدةُ نفسُها التي تحوّله عنها (`App.tsx`).
    if (item.href === "/" && hidesDashboard(branchSession)) {
      return false;
    }

    //  **لا قوائمَ أدوارٍ في الشريط بعد اليوم** (§4.ch): كلُّ عنصرٍ يُحسم بالدالّة التي تحرس صفحتَه في الخادم (`eligible`)
    //  أو بعلَم صلاحيته — فلا يظهر عنصرٌ يفتح صفحةً تقول «غير مصرّح»، ولا يختفي عمّن يفتحها الخادمُ له.

    //  ══ **أهليّةٌ من دالّةٍ قانونية — لا قائمةَ أدوار** (تصحيحٌ لاحق) ═════
    //  عكسُ `roles` أعلاه تماماً: هذا العنصرُ (الآن «بانتظار الحسم» وحدها)
    //  لا يحمل قائمةَ أدوارٍ مكتوبةً هنا أصلاً — القرارُ بالكامل من محمولٍ
    //  جاهزٍ (`eligible`) حسبته الدالّةُ القانونية نفسُها التي تحرس النقطة.
    if (typeof (item as any).eligible === "boolean" && !(item as any).eligible) {
      return false;
    }

    // Check branch settings for non-admin users
    if (!branchSession?.isAdmin && item.settingKey && branchSettings) {
      const settingValue = branchSettings[item.settingKey];
      if (settingValue === false) {
        return false;
      }
    }
    
    // Check permissions — والمسؤولُ يمرّ بسلطته كالخادم (`isAdmin || العلَم`) إلّا ما لا معنى له بلا العلَم.
    if (item.permission && !permissions[item.permission]
      && !(branchSession?.isAdmin && !(item as any).noAdminBypass)) {
      // The accounting section is also reachable with the narrow
      // "add expenses" grant (expenses tab only) — not just full management.
      if (!(item.href === "/accounting" && permissions.canAddExpenses)) {
        return false;
      }
    }

    //  ══ **صفٌّ يختفي عند الصفر** (المرحلة الخامسة) ══════════════════════
    //  طابورٌ فارغ لا يستحقّ سطراً — لا الشارةَ وحدها. القيمةُ نفسُها التي
    //  يعرضها البادج (`badge`)، فلا مصدرَ عدٍّ ثانٍ يختلف عنه.
    if ((item as any).hideWhenZero && ((item as any).badge ?? 0) <= 0) {
      return false;
    }

    return true;
  });

  //  التحريكُ بين الظاهر وحده، والترتيبُ المحفوظ كاملٌ (ومنه المخفيّ الآن) — فلا تقفز فقرةٌ مخفيّة حين تعود.
  const moveItem = (href: string, dir: SidebarMove) => {
    const next = moveSidebarItem(orderedMenuItems.map((i) => i.href), menuItems.map((i) => i.href), href, dir);
    if (!next) return;
    setOrderDraft(next);
    setLastMoved(href);
    pendingOrder.current = next;
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void flushOrderSave(); }, 700);
  };
  const resetOrder = () => {
    if (!window.confirm("إعادةُ القائمة إلى ترتيبها الأصليّ؟")) return;
    setOrderDraft(null);
    setLastMoved(null);
    pendingOrder.current = null;
    void flushOrderSave();
  };

  // NOTE: this is a plain JSX element, NOT a nested component. Defining it as
  // a component (`const SidebarContent = () => ...`) made React see a brand
  // new component type on every render, remounting the whole sidebar — which
  // reset the nav's scroll position to the top after every navigation.
  const sidebarContent = (
    <>
      <div className="p-4 border-b border-border/50">
        <div className="flex items-center gap-3">
          <SeasonalLogo><img src={logoImage} alt="Logo" className="w-10 h-10 md:w-12 md:h-12 object-contain" /></SeasonalLogo>
          <div>
            {t.sidebar.centerName.split('\n').map((line, i) => (
              i === 0 
                ? <h1 key={i} className="font-display font-bold text-xs md:text-sm text-primary leading-tight">{line}</h1>
                : <p key={i} className="text-xs md:text-sm font-bold text-slate-700">{line}</p>
            ))}
          </div>
          {/*  ترحيل ٢١١ — جرسُ الإشعارات على الحاسوب (وعلى الهاتف في الشريط العلويّ). */}
          <InboxBell className="hidden md:inline-flex mr-auto" />
          {/* Close button for mobile */}
          <Button 
            variant="ghost" 
            size="icon" 
            className="md:hidden mr-auto"
            onClick={() => setMobileOpen(false)}
            data-testid="button-close-mobile-menu"
          >
            <X className="w-5 h-5" />
          </Button>
        </div>
        {/*  **الساعةُ والطقسُ** تحت الاسم (§4.es — البديلُ «ج» باختيار المالك): شريحتان، والطقسُ لمدينة الفرع النشط. */}
        <SidebarClockWeather />
      </div>

      <nav className={cn("flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-1 md:space-y-2",
        //  في الترتيب حاشيةٌ أضيق: الأسهمُ الثلاثة تأخذ مكاناً، فلا تلتفّ الأسماءُ سطوراً.
        reorderOpen ? "px-2 py-4 md:py-6" : "p-4 md:p-6")}>
        {/*  **وضعُ الترتيب** (§4.ed): لافتةٌ ثابتةٌ أعلى القائمة بـ«تمّ» و«الترتيب الأصلي»، والفقراتُ صفوفٌ بأسهمٍ لا روابط.
            والالتصاقُ يقف تحت حاشية القائمة — فإزاحتُه السالبةُ بقدرها تلصقه بحافّتها ولا يُطلّ صفٌّ فوقه. */}
        {reorderOpen && (
          <div className="sticky -top-4 md:-top-6 z-10 -mx-2 -mt-4 md:-mt-6 mb-2 px-3 py-2.5 bg-amber-50 border-b border-amber-200 shadow-sm"
            data-testid="sidebar-reorder-bar">
            <p className="text-xs text-amber-900 leading-relaxed">
              {language === "ar"
                ? "رتّب فقراتك بالأسهم: ما تستعمله كثيراً للأعلى. يُحفظ على حسابك ويتبعك على كلّ جهاز."
                : "Use the arrows to order your menu. Saved to your account on every device."}
            </p>
            <div className="flex items-center gap-2 mt-2">
              <Button size="sm" className="h-8" onClick={finishReorder} data-testid="button-sidebar-reorder-done">
                {language === "ar" ? "تمّ" : "Done"}
              </Button>
              <Button size="sm" variant="outline" className="h-8 bg-white" onClick={resetOrder}
                disabled={effectiveSidebarOrder === null} data-testid="button-sidebar-reorder-reset">
                {language === "ar" ? "الترتيب الأصلي" : "Default order"}
              </Button>
            </div>
          </div>
        )}
        {reorderOpen ? menuItems.map((item, index) => {
          const moved = lastMoved === item.href;
          const arrow = "inline-flex h-8 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-25 disabled:pointer-events-none";
          return (
            <div key={item.href} data-reorder-href={item.href} data-testid={`sidebar-reorder-row-${item.href}`} className={cn(
              "flex items-center gap-2 pr-2 pl-1 py-1 rounded-xl ring-1 transition-colors",
              moved ? "bg-amber-50 ring-amber-300" : "bg-white ring-slate-200"
            )}>
              <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1", sidebarToneOf(item.href).tile)}>
                <item.icon className={cn("w-4 h-4", sidebarToneOf(item.href).icon)} />
              </span>
              <span className="flex-1 min-w-0 text-sm font-medium text-slate-700 leading-tight">{item.label}</span>
              <span className="flex shrink-0 items-center">
                <button type="button" className={arrow} disabled={index === 0} onClick={() => moveItem(item.href, "top")}
                  title={language === "ar" ? "أعلى القائمة" : "Move to top"} aria-label={language === "ar" ? "أعلى القائمة" : "Move to top"}
                  data-testid={`button-sidebar-top-${item.href}`}>
                  <ArrowUpToLine className="w-4 h-4" />
                </button>
                <button type="button" className={arrow} disabled={index === 0} onClick={() => moveItem(item.href, "up")}
                  title={language === "ar" ? "لأعلى" : "Move up"} aria-label={language === "ar" ? "لأعلى" : "Move up"}
                  data-testid={`button-sidebar-up-${item.href}`}>
                  <ChevronUp className="w-4 h-4" />
                </button>
                <button type="button" className={arrow} disabled={index === menuItems.length - 1} onClick={() => moveItem(item.href, "down")}
                  title={language === "ar" ? "لأسفل" : "Move down"} aria-label={language === "ar" ? "لأسفل" : "Move down"}
                  data-testid={`button-sidebar-down-${item.href}`}>
                  <ChevronDown className="w-4 h-4" />
                </button>
              </span>
            </div>
          );
        }) : menuItems.map((item) => {
          const isActive = location === item.href;
          return (
            <Link key={item.href} href={item.href} className={cn(
              "flex items-center gap-3 px-2.5 md:px-3 py-2 md:py-2.5 rounded-xl transition-all duration-200 font-medium text-sm md:text-base group",
              isActive 
                ? cn("shadow-sm", sidebarToneOf(item.href).row)
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            )}>
              {/*  **أيقونةٌ ملوّنة في مربّعها** — لونُ مجالها (`sidebar_tones.ts`)، وممتلئةٌ للفقرة المفتوحة. */}
              <span className={cn(
                "flex h-7 w-7 md:h-8 md:w-8 shrink-0 items-center justify-center rounded-lg ring-1 transition-colors",
                isActive ? sidebarToneOf(item.href).active : sidebarToneOf(item.href).tile
              )} data-testid={`sidebar-icon-${item.href}`}>
                <item.icon className={cn(
                  "w-4 h-4 md:w-[18px] md:h-[18px] transition-transform group-hover:scale-110",
                  isActive ? "text-white" : sidebarToneOf(item.href).icon
                )} />
              </span>
              {item.label}
              {((item as any).badge ?? 0) > 0 && (
                <span className="mr-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold">
                  {(item as any).badge}
                </span>
              )}
            </Link>
          );
        })}
        {/*  **«ترتيب القائمة»** آخرَ القائمة — لكلّ مَن دخل بحسابه (§4.ed). */}
        {canReorder && !reorderOpen && (
          <button type="button" onClick={() => setReorderOpen(true)} data-testid="button-sidebar-reorder"
            className="mt-2 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-dashed border-slate-300 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-800 transition-colors">
            <ArrowUpDown className="w-4 h-4" />
            {language === "ar" ? "ترتيب القائمة" : "Reorder menu"}
          </button>
        )}
      </nav>

      {/*  **أسفلُ الشريط نحيف** (قرارُ المالك ٢٠٢٦-١٠-٠٦): كان أربعَ طبقاتٍ تغطّي جزءاً من القائمة المتحرّكة على الشاشات القصيرة.
          صار سطرين: مبدِّلُ الفرع (سطرٌ واحد، ظاهرٌ كما قرّر — §4.ay)، ثمّ المستخدمُ وأزرارُه الصغيرة والخروج. */}
      <div className="shrink-0 px-3 md:px-4 py-2 border-t border-border/50 bg-slate-50/50 space-y-1.5">
        {branchSession && <BranchSwitcher />}
        <div className="flex items-center gap-1.5 text-xs">
          {branchSession?.displayName && (
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {branchSession.isAdmin
                ? <ShieldCheck className="w-4 h-4 text-primary shrink-0" />
                : <User className="w-4 h-4 text-primary shrink-0" />}
              <div className="min-w-0 leading-tight">
                <div className="font-medium text-slate-700 truncate">{branchSession.displayName}</div>
                <div className="text-[10px] text-muted-foreground truncate"
                  title={rolesOf(branchSession).map((r) => t.roles[r as keyof typeof t.roles] || r).join(" + ")}>
                  {rolesOf(branchSession).map((r) => t.roles[r as keyof typeof t.roles] || r).join(" + ")}
                  {/*  اسمُ الفرع هنا لمن لا مبدِّلَ له وحده — فلا يتكرّر. */}
                  {!branchSwitcherVisible(branchSession) && branchSession.branchName
                    ? ` · ${t.branches[branchSession.branchName as keyof typeof t.branches] || branchSession.branchName}` : ""}
                </div>
              </div>
            </div>
          )}
          {/* Only a real staff account has a personal password to change;
              the legacy admin key changes its own from admin settings. */}
          {(branchSession as any)?.userId && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={() => setPasswordOpen(true)}
              title="تغيير كلمة السر"
              data-testid="button-change-password"
            >
              <KeyRound className="w-4 h-4 text-muted-foreground" />
            </Button>
          )}
          {branchSession && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                const newLang = language === "ar" ? "en" : "ar";
                setLanguage(newLang);
                const stored = localStorage.getItem("branch_session");
                if (stored) {
                  try {
                    const session = JSON.parse(stored);
                    session.language = newLang;
                    localStorage.setItem("branch_session", JSON.stringify(session));
                  } catch {}
                }
              }}
              className="h-7 w-7 shrink-0"
              data-testid="button-toggle-language"
              title={language === "ar" ? "Switch to English" : "التبديل إلى العربية"}
            >
              <Globe className="w-4 h-4" />
            </Button>
          )}
          <button
            onClick={() => {
              //  الخروجُ كلُّه في `logout()` (فكُّ الجهاز ثمّ مسحُ الجلسة المحلّية ثمّ `/api/logout`) — لا مسحَ للجلسة ولا إعادةَ تحميلٍ قبله:
              //  إعادةُ التحميل كانت تسبق الطلبَ فلا يقع الخروج (§4.hq).
              logout();
            }}
            className="shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-lg text-destructive hover:bg-destructive/10 transition-colors duration-200"
            title={t.sidebar.logout}
            data-testid="button-logout"
          >
            <LogOut className="w-4 h-4" />
            <span className="font-medium">{language === "ar" ? "خروج" : t.sidebar.logout}</span>
          </button>
        </div>
      </div>
    </>
  );

  return (
    <>
      {/* Mobile Header — fixed to viewport top. We pad-top via the
          inline style so the iOS notch / status bar doesn't sit on
          the hamburger and logo. body padding wouldn't help here
          because position: fixed is relative to the viewport. */}
      <div
        className="md:hidden fixed top-0 left-0 right-0 z-30 bg-white border-b border-border shadow-sm"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <div className="flex items-center justify-between p-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileOpen(true)}
            data-testid="button-open-mobile-menu"
          >
            <Menu className="w-6 h-6" />
          </Button>
          <div className="flex items-center gap-2">
            <SeasonalLogo><img src={logoImage} alt="Logo" className="w-8 h-8 object-contain" /></SeasonalLogo>
            {/*  والساعةُ والحرارةُ سطرٌ صغير تحت الاسم (§4.es) — لا يزيد ارتفاعَ الشريط. */}
            <div className="leading-tight">
              <span className="block font-display font-bold text-sm text-primary">مراكز د. ياسر الساعدي</span>
              <TopBarClockWeather />
            </div>
          </div>
          {/*  الفرعُ النشط ظاهرٌ في شريط الهاتف أيضاً — ويُبدَّل منه (§4.ay)، وبجانبه جرسُ الإشعارات (ترحيل ٢١١). */}
          <div className="flex items-center gap-1">
            <InboxBell />
            <BranchSwitcher compact />
          </div>
        </div>
      </div>

      {/* Mobile Sidebar Overlay */}
      {mobileOpen && (
        <div 
          className="md:hidden fixed inset-0 bg-black/50 z-40"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Mobile Sidebar — **يُرسم حين يُفتح وحده** (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨: «صفحةُ المريض على الهاتف تتحرّك يميناً ويساراً»).
          كان مرسوماً دائماً ومُزاحاً خارج حافّة الشاشة (`translate-x-full`) — عنصرٌ ثابتٌ بعرض ٢٨٨ نقطة وراء الحافّة اليمنى،
          ومتصفّحُ آيفون يجعل الصفحةَ كلَّها تنزلق إليه. فلا شيءَ خارج الشاشة وهو مغلق، ويدخل منزلقاً من اليمين حين يُفتح. */}
      {mobileOpen && (
        <aside
          className="md:hidden fixed top-0 right-0 h-full w-72 max-w-[85vw] bg-white z-50 shadow-xl animate-in slide-in-from-right duration-300"
          style={{
            paddingTop: "env(safe-area-inset-top)",
            paddingBottom: "env(safe-area-inset-bottom)",
          }}
          data-testid="mobile-sidebar"
        >
          <div className="flex flex-col h-full">
            {sidebarContent}
          </div>
        </aside>
      )}

      {/* Desktop Sidebar */}
      <aside className="app-sidebar-desktop hidden md:flex flex-col w-72 bg-white border-l border-border h-screen sticky top-0 shadow-lg z-20">
        {sidebarContent}
      </aside>

      {/* Mounted once, outside both sidebars: `sidebarContent` is rendered
          twice (mobile + desktop) and a dialog must not be. */}
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
      {/*  ترحيل ٢١١ — نافذةُ الإشعار الجديد وصوتُه، مرّةً لا لكلّ جرس. */}
      <InboxWatcher />
    </>
  );
}
