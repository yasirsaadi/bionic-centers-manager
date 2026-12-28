import { Switch, Route, Redirect, useLocation } from "wouter";
import { queryClient, invalidatePermissionShapedQueries } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Sidebar } from "@/components/Sidebar";
import { DailyGreeting } from "@/components/DailyGreeting";
import { SupervisorApprovalNotice } from "@/components/SupervisorApprovalNotice";
import { ExamQueuedNotice } from "@/components/ExamQueuedNotice";
import { LateExclusionWeeklyNotice } from "@/components/manufacturing/LateExclusionWeeklyNotice";
import { PortalInviteNotice } from "@/components/PortalInviteNotice";
import { SessionSeriesNotice } from "@/components/appointments/SessionSeriesDialog";
import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";
import { BranchGate, getBranchSession, setBranchSession, useBranchSession } from "@/components/BranchGate";
import { landingPathOf } from "@shared/user_roles";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import { LiveUpdates } from "@/components/LiveUpdates";
import { AiChatDrawer } from "@/components/AiChatDrawer";
import { LanguageProvider, useLanguage } from "@/i18n/LanguageContext";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/Dashboard";
import PatientsList from "@/pages/PatientsList";
import { useState, useEffect, useRef, lazy, Suspense } from "react";

// Heavy pages — code-split so the main bundle stays small. Each
// chunk only loads when the user navigates to that route, which
// noticeably speeds up the initial paint of Dashboard and Patients
// (the screens most users open first). Only those two entry screens
// (plus NotFound) stay eager — everything else, including the very
// large patient file/registration/edit pages, is fetched on demand.
const CreatePatient = lazy(() => import("@/pages/CreatePatient"));
const PatientDetails = lazy(() => import("@/pages/PatientDetails"));
const EditPatient = lazy(() => import("@/pages/EditPatient"));
const NewExamRequest = lazy(() => import("@/pages/NewExamRequest"));
const Reports = lazy(() => import("@/pages/Reports"));
const DailyPatientReport = lazy(() => import("@/pages/DailyPatientReport"));
const TodaySummary = lazy(() => import("@/pages/TodaySummary"));
const RefundsReport = lazy(() => import("@/pages/RefundsReport"));
const Branches = lazy(() => import("@/pages/Branches"));
const BranchDetails = lazy(() => import("@/pages/BranchDetails"));
const BranchRevenues = lazy(() => import("@/pages/BranchRevenues"));
const Accounting = lazy(() => import("@/pages/Accounting"));
const CashBook = lazy(() => import("@/pages/CashBook"));
const DrBox = lazy(() => import("@/pages/DrBox"));
const CashBookPrint = lazy(() => import("@/pages/CashBookPrint"));
const IntakeSheetPrint = lazy(() => import("@/pages/IntakeSheetPrint"));
const PhysioSheetPrint = lazy(() => import("@/pages/PhysioSheetPrint"));
const PhysioHomeSheetPrint = lazy(() => import("@/pages/PhysioHomeSheetPrint"));
const PhysioPlanSheetPrint = lazy(() => import("@/pages/PhysioPlanSheetPrint"));
const PhysioPlanViewPrint = lazy(() => import("@/pages/PhysioPlanViewPrint"));
const PatientRecordPrint = lazy(() => import("@/pages/PatientRecordPrint"));
const RefundVoucherPrint = lazy(() => import("@/pages/RefundVoucherPrint"));
const InvoicePrint = lazy(() => import("@/pages/InvoicePrint"));
const DebtsPrint = lazy(() => import("@/pages/DebtsPrint"));
const NewPatientsPrint = lazy(() => import("@/pages/NewPatientsPrint"));
const NewPatientsReport = lazy(() => import("@/pages/NewPatientsReport"));
const PhysioAttendancePrint = lazy(() => import("@/pages/PhysioAttendancePrint"));
const PhysioAttendanceReport = lazy(() => import("@/pages/PhysioAttendanceReport"));
const ExpertOpenOrdersPrint = lazy(() => import("@/pages/ExpertOpenOrdersPrint"));
const Statistics = lazy(() => import("@/pages/Statistics"));
const Surveys = lazy(() => import("@/pages/Surveys"));
const AdminSettings = lazy(() => import("@/pages/AdminSettings"));
const SessionEntry = lazy(() => import("@/pages/SessionEntry"));
const SessionTargets = lazy(() => import("@/pages/SessionTargets"));
const SessionsList = lazy(() => import("@/pages/SessionsList"));
const SessionAnalytics = lazy(() => import("@/pages/SessionAnalytics"));
const FollowUps = lazy(() => import("@/pages/FollowUps"));
const Manufacturing = lazy(() => import("@/pages/Manufacturing"));
const MyExams = lazy(() => import("@/pages/MyExams"));
const MedicalReview = lazy(() => import("@/pages/MedicalReview"));
const PostExamFollowups = lazy(() => import("@/pages/PostExamFollowups"));
const DiscountApprovals = lazy(() => import("@/pages/DiscountApprovals"));
const NoExamReview = lazy(() => import("@/pages/NoExamReview"));
const ReturnedCharges = lazy(() => import("@/pages/ReturnedCharges"));
const ReturnedFromDoctor = lazy(() => import("@/pages/ReturnedFromDoctor"));
const PaymentCorrections = lazy(() => import("@/pages/PaymentCorrections"));
//  «طلباتي لتصحيح الدفعات» (§4.hh) — لحامل «طلب تصحيح المدفوعات»: طلباتُه وحدها قراءةً.
const MyPaymentCorrections = lazy(() => import("@/pages/MyPaymentCorrections"));
const ApprovalEscalations = lazy(() => import("@/pages/ApprovalEscalations"));
const Installments = lazy(() => import("@/pages/Installments"));
//  «المواعيد» (بوابةُ المريض) — مواعيدُ الفرع في يوم.
const Appointments = lazy(() => import("@/pages/Appointments"));
const DailyReview = lazy(() => import("@/pages/DailyReview"));
const PatientTrash = lazy(() => import("@/pages/PatientTrash"));
const ManufacturingOrder = lazy(() => import("@/pages/ManufacturingOrder"));
const Notifications = lazy(() => import("@/pages/Notifications"));
const PhysioProtocols = lazy(() => import("@/pages/PhysioProtocols"));
const PhysioPlan = lazy(() => import("@/pages/PhysioPlan"));
const PhysioPlansPage = lazy(() => import("@/pages/PhysioPlan").then((m) => ({ default: m.PhysioPlansPage })));
const PhysioToday = lazy(() => import("@/pages/PhysioToday"));
const PhysioOutcomes = lazy(() => import("@/pages/PhysioOutcomes"));
const PhysioApprovals = lazy(() => import("@/pages/PhysioApprovals"));
//  «تكلفة Bionic AI» (§4.he) — للمسؤول وحده.
const PhysioAiCost = lazy(() => import("@/pages/PhysioAiCost"));
const PatientBroadcasts = lazy(() => import("@/pages/PatientBroadcasts"));
const PhysioProtocolDetail = lazy(() => import("@/pages/PhysioProtocols").then((m) => ({ default: m.PhysioProtocolDetail })));

function DashboardRoute() {
  //  **الجلسةُ الحيّة لا لقطةُ التحميل** (§4.ch): كانت تُقرأ من التخزين مرّةً واحدة، فتغييرُ الدور لا يسري حتى يُعاد التحميل.
  //  ومن يبدأ بعيداً عن اللوحة يُحسم بالقاعدة نفسِها التي تُخفيها من الشريط (`landingPathOf`) — بالأدوار كلّها:
  //  الاستقبال ⟵ سجلّ المرضى، والاستبيانات ⟵ الاستبيانات، والخبير ⟵ التصنيع، والطبيب ⟵ معايناته.
  const session = useBranchSession();
  const landing = landingPathOf(session);
  if (landing) return <Redirect to={landing} />;
  return <Dashboard />;
}

// Wrapper for protected routes to ensure clean layout
function Layout({ children }: { children: React.ReactNode }) {
  const { dir } = useLanguage();
  return (
    <div className="app-shell flex min-h-screen bg-slate-50/50" dir={dir}>
      <Sidebar />
      <main
        // Mobile: reserve space for the fixed header AND the iOS notch
        // via env(safe-area-inset-top). Desktop overrides with md:pt-6
        // because the desktop sidebar is sticky, not fixed.
        //  `overflow-y-auto` يجعل `overflow-x` «auto» أيضاً — فعنصرٌ أعرضُ من الشاشة يجعل الصفحةَ كلَّها تنزلق أفقياً على الهاتف
        //  (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨، وكان سببُها صفَّ أزرار المعاينة للمسؤول). **فالعلاجُ في العنصر نفسِه لا قفلُ المحور هنا**:
        //  قفلُه يقصّ ما يتجاوز فيختفي بصمت. ويبقى منعُ الارتداد عند الحافّة.
        //  **والشاشةُ العريضة (الآيباد) تبدأ تحت شريط الحالة** — `app-main` في `index.css` (§4.cw).
        //  **وحشوةُ الحاسوب ٢٠ نقطة، وهي وحدها** (طلبُ المالك ٢٠٢٦-١١-٠٩ — §4.gg): كانت ٢٤ أعلى و٣٢ جانباً وتضيف إليها صفحاتٌ كثيرة
        //  حشوتَها (٢٤–٣٢ أخرى) فيبدأ أوّلُ سطرٍ بعد ٥٦ نقطة؛ فحُذفت حشوةُ الصفحات وبقيت هذه.
        //  **و`relative` حاويةُ كلّ عنصرٍ مطلَق في الصفحة** (ملاحظةُ المالك ٢٠٢٦-١١-٢٩ في دفتر القاصة: «العرضُ غير سلس عند التمرير»، §4.ca التكملة):
        //  Radix يضع بجانب كلّ قائمةٍ منسدلة داخل `<form>` قائمةً أصليّةً خفيّة بـ`position: absolute` — وبلا حاويةٍ موضَّعة تُحسب من
        //  الصفحة لا من منطقة التمرير، فتمدّ المستندَ تحتها (٩٩٣ بدل ٦٦٤ على آيفون ١٣)؛ فصار في الصفحة مُمرِّران: هذا والمستندُ كلُّه،
        //  وبعد آخرها ينزلق الإطارُ كلُّه ويبقى فراغٌ أبيض. وبها يبقى المطلَقُ داخل منطقة التمرير فلا يُمرَّر إلّا هي.
        //  **ومسافةُ شريط الإشارة في حشوة هذه المنطقة لا في `body`** (`app-shell` في `index.css`): حشوةُ `body` السفلى فوق إطارٍ بارتفاع
        //  الشاشة كانت تمدّ المستندَ بقدرها (٣٤ نقطة على آيفون) فيبقى مُمرِّرٌ ثانٍ في كلّ صفحة.
        className="app-main relative flex-1 min-w-0 p-4 pt-[calc(env(safe-area-inset-top)+5rem)] pb-[calc(env(safe-area-inset-bottom)+1rem)] md:p-5 md:pt-5 md:pb-[calc(env(safe-area-inset-bottom)+1.25rem)] overflow-y-auto overscroll-x-none h-screen"
      >
        <div className="max-w-7xl mx-auto">
          {children}
        </div>
      </main>
    </div>
  );
}

function Router() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();

  //  ══ ربطُ `useAuth()` بمخزن `useBranchSession` المشترك — «بلا خروجٍ
  //  وعودة» تصل الشاشاتِ فعلاً (إصلاحٌ 2026-09-02) ══════════════════════
  //  `useAuth()` تجلب `GET /api/auth/user` عبر react-query (البنيةُ
  //  القائمة التي كانت تُستهلَك هنا أصلاً لبوّابة `isLoading` وحدها) — وهي
  //  تُعيد الجلبَ عند كل تحميلٍ جديد للصفحة (لا كاشَ يعبر إعادة تحميل)
  //  وعند عودة تركيز النافذة (`refetchOnWindowFocus: "always"`، أُضيفت
  //  لهذا الاستعلام بعينه في `hooks/use-auth.ts`). لكنّ نتيجتها لم تكن
  //  تصل الصلاحياتِ الفعليةَ التي تقرؤها الشاشاتُ
  //  (`useBranchSession`/`usePermissions`، `components/BranchGate.tsx`) —
  //  فهذا الأثرُ هو الجسرُ الوحيد بينهما: كلَّ مرّةٍ يتغيّر فيها `user`،
  //  تُكتب صلاحياتُه ودورُه وحالتُه الإداريّة على المخزن المشترك، فيراها
  //  كلُّ مستهلكٍ فوراً بإعادة عرضٍ واحدة — بلا خروجٍ وعودة، وبلا نداءِ
  //  شبكةٍ ثانٍ (`BranchGate.tsx` لا تجلب شيئاً بنفسها بعد اليوم).
  //
  //  **و`user === null` بعد جلسةٍ كانت قائمة تعني جلسةً ميتة**: صفُّ
  //  المستخدم حُذف أو عُطِّل (تحصينُ المِعترِضة الحيّة في `server/routes.ts`)
  //  — فتُمسَح الجلسةُ المحليّة فوراً، وتعرض `BranchGate` شاشةَ الدخول
  //  مباشرةً بلا انتظار طلبٍ آخر يرتطم بالمِعترِضة. ونوعُ `user` هنا
  //  (`@shared/models/auth`) لقطةٌ من مخطّط Replit Auth القديم لا يطابق
  //  الشكلَ الفعليّ الذي تُرجعه هذه النقطةُ اليوم (`role`/`branchId`/
  //  `isAdmin`/`permissions`…) — تناقضٌ سابقٌ لهذا الإصلاح في `use-auth.ts`
  //  نفسِه، فيُقرأ هنا بمرونةٍ (`as any`) بدل توسيع ذلك النوع في مهمّةٍ
  //  مركَّزة على الصلاحيات لا على تصحيح الأنواع.
  //  ══ وتحديثُ الاستعلاماتِ المخبَّأة عند تغيّر لقطة الصلاحيات (إصلاحٌ
  //  2026-09-03) ══════════════════════════════════════════════════════════
  //  سريانُ الصلاحية فوراً على `useBranchSession`/`usePermissions` (أعلاه)
  //  لا يكفي وحده: صفحةٌ مفتوحةٌ بالفعل تحمل نتيجةَ `useQuery` **مخبَّأةً**
  //  من طلبٍ سابق بالشكل القديم — فمنحُ `canViewPayments` حيّاً لا يُظهر
  //  عمودَ المدفوعات في صفٍّ عُرض قبل المنح إلا بإعادة جلبٍ فعلية. فيُقارَن
  //  اللقطُ السابقُ بالجديد في `prevPermSnapshotRef`، وتُبطَل عائلاتُ
  //  الاستعلامات ذاتُ الصلة **فقط** — لا الذاكرةُ كلُّها، ولا آليّةَ شبكةٍ
  //  أو جلسةٍ جديدة (نفسُ `queryClient` المستعمَل في كل مكان).
  const prevPermSnapshotRef = useRef<{
    isAdmin: boolean;
    canViewPatients: boolean;
    canViewPayments: boolean;
    canViewReports: boolean;
    canViewTodaySummary: boolean;
    canViewLivePhysioIncome: boolean;
    canUseBionicAi: boolean;
  } | null>(null);

  useEffect(() => {
    if (isLoading) return;
    const raw = user as any;
    //  **`null` صريحةٌ لا `undefined`**: `fetchUser` (`use-auth.ts`) تُعيد
    //  `null` **فقط** حين يردّ `/api/auth/user` ٤٠١ حقيقياً — أيّ فشلٍ آخر
    //  (شبكةٌ، ٥٠٠، مهلة) يرمي فيبقى `user` بقيمته السابقة أو `undefined`
    //  دون أن يُصبح `null` أبداً. فالمسحُ هنا مشروطٌ بـ`=== null` تحديداً:
    //  عطلٌ عابر في هذا النداء يجب ألّا يُخرج مستخدماً لديه جلسةٌ محليّة
    //  صالحة فعلاً — ذاك تشاؤمٌ لا يوازيه خطر (الخادمُ يبقى الحارسَ الحقيقيّ
    //  لأيّ طلبٍ فعليّ لاحق، عبر مِعترِضة `server/routes.ts`).
    if (raw === null) {
      setBranchSession(null);
      //  خروجٌ فعليّ أو جلسةٌ ماتت — لا لقطةَ سابقةً تُقارَن بها لقطةُ
      //  حسابٍ آخر يدخل لاحقاً على هذا المتصفّح نفسِه.
      prevPermSnapshotRef.current = null;
      return;
    }
    if (!raw) return; // `undefined` — لم يُحسَم بعد أو فشل النداءُ عرَضاً؛ لا تغيير.
    //  **دمجٌ لا كتابةٌ فوق**: `/api/auth/user` لا تُرجع `branchName` ولا
    //  `accessibleBranches` (ليستا من مسؤوليتها) — فتُستبقيان من الجلسة
    //  المحفوظة (تسجيلُ الدخول أو تبديلُ الفرع)، وإلّا محا كلَّ تركيزٍ على
    //  النافذة اسمَ الفرع المعروض في `Sidebar.tsx` وغيره.
    const current = getBranchSession();
    setBranchSession({
      ...current,
      branchId: raw.branchId,
      isAdmin: Boolean(raw.isAdmin),
      userId: raw.id ?? current?.userId,
      role: raw.role ?? current?.role,
      //  الأدوارُ كلُّها (ترحيل ١٠٥، §4.ch).
      roles: raw.roles ?? current?.roles,
      displayName: raw.displayName ?? current?.displayName,
      permissions: raw.permissions ?? current?.permissions,
      shift: raw.shift ?? current?.shift,
      language: raw.language ?? current?.language,
      //  **الفروعُ تتحدّث حيّاً** (§4.ar البند ٧): فرعٌ سُحب يختفي من المبدّل، والفرعُ النشطُ يُسمّى باسمه.
      accessibleBranches: raw.accessibleBranches ?? current?.accessibleBranches,
      assignedBranches: raw.assignedBranches ?? current?.assignedBranches,
      branchName: raw.branchName ?? current?.branchName,
    } as any);

    //  ══ اللقطةُ الحاليّة — نفسُ صيغة `isAdmin || العَلَم` التي يفرضها
    //  الخادمُ على كل نقطةٍ مسَّتها هذه الجولة ═══════════════════════════
    const nextPermSnapshot = {
      isAdmin: Boolean(raw.isAdmin),
      canViewPatients: Boolean(raw.isAdmin) || Boolean(raw.permissions?.canViewPatients),
      canViewPayments: Boolean(raw.isAdmin) || Boolean(raw.permissions?.canViewPayments),
      canViewReports: Boolean(raw.isAdmin) || Boolean(raw.permissions?.canViewReports),
      canViewTodaySummary: Boolean(raw.isAdmin) || Boolean(raw.permissions?.canViewTodaySummary),
      canViewLivePhysioIncome: !raw.isAdmin && Boolean(raw.permissions?.canViewLivePhysioIncome),
      canUseBionicAi: Boolean(raw.isAdmin) || Boolean(raw.permissions?.canUseBionicAi),
    };
    const prevPermSnapshot = prevPermSnapshotRef.current;
    //  لا مقارنةَ عند أوّل تحليلٍ ناجح (لا سابقةَ ذات معنى) — الإبطالُ
    //  عند **تغيّرٍ فعليّ** فقط، لا عند كل تحديثٍ حتى لو بلا تغيير.
    if (prevPermSnapshot) {
      //  ١) مرضى/دفعات: يمسّ شكلَ ردّ `GET /api/patients` و`/registry`
      //  و`/:id` (و`/:id/cases` تحت المفتاح نفسِه) — راجع الأقسام ز/ح أعلاه.
      const patientOrPaymentViewChanged =
        prevPermSnapshot.canViewPatients !== nextPermSnapshot.canViewPatients
        || prevPermSnapshot.canViewPayments !== nextPermSnapshot.canViewPayments
        || prevPermSnapshot.isAdmin !== nextPermSnapshot.isAdmin;
      if (patientOrPaymentViewChanged) {
        queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
        queryClient.invalidateQueries({ queryKey: ["/api/patients/registry"] });
        //  مفتاحٌ منفصل فعلياً (`"/api/patients/:id"` حرفياً، لا بادئةً
        //  نصّية لـ`"/api/patients"`) — يغطّي `GET /api/patients/:id` نفسَها
        //  و`GET /api/patients/:id/cases` معاً (`PatientDetails.tsx` سطر ١٩٢).
        queryClient.invalidateQueries({ queryKey: ["/api/patients/:id"] });
        //  ومفتاحٌ يحمل رقمَ المريض في **جسمه** لا في عنصرٍ تالٍ:
        //  `` [`/api/manufacturing/patient/${id}/orders`] ``. لا بادئةَ تصيبه،
        //  ولا نعرف هنا أرقامَ المرضى المخبَّأة — فيُبطَل بمُسنِدٍ لا بمفتاح
        //  (`invalidatePermissionShapedQueries`). وردُّ تلك النقطة يحذف مالَ
        //  الجهاز عمّن لا يملك `canViewPayments` (الطلب ٣٨٤)، فسحبُ الصلاحية
        //  وصفحةُ المريض مفتوحةٌ كان يُبقي المبلغَ معروضاً من ردٍّ مخبَّأ.
        invalidatePermissionShapedQueries(queryClient);
      }
      //  ٢) تقارير/إحصاءات: نفسُ الأبواب الأربعة المحروسة بـ`canViewReports`
      //  زائداً البابَ الخامسَ المشترك مع المحاسبة (القسم ط أعلاه).
      const reportsViewChanged =
        prevPermSnapshot.canViewReports !== nextPermSnapshot.canViewReports
        || prevPermSnapshot.isAdmin !== nextPermSnapshot.isAdmin;
      //  «ملخص مرضى اليوم» (§4.gy): مفتاحُه يفتحه، و«عرض المدفوعات» يقرّر مالَه — فأيُّهما تغيّر يُعاد جلبُه بشكله الجديد.
      if (prevPermSnapshot.canViewTodaySummary !== nextPermSnapshot.canViewTodaySummary
        || prevPermSnapshot.canViewPayments !== nextPermSnapshot.canViewPayments
        || prevPermSnapshot.isAdmin !== nextPermSnapshot.isAdmin) {
        queryClient.invalidateQueries({ queryKey: ["/api/reports/today-summary"] });
      }
      //  §4.hw — «الوارد المباشر للعلاج الطبيعي» تبدّل ⟵ يظهر أو يختفي في الحال.
      if (prevPermSnapshot.canViewLivePhysioIncome !== nextPermSnapshot.canViewLivePhysioIncome) {
        queryClient.invalidateQueries({ queryKey: ["/api/dashboard/live-physio-revenue"] });
      }
      //  §4.hf — «استخدام Bionic AI بلا اعتماد» تبدّل ⟵ حكمُ الزرّ في المسوّدة وبطاقة المعاينة يُعاد جلبُه.
      if (prevPermSnapshot.canUseBionicAi !== nextPermSnapshot.canUseBionicAi || prevPermSnapshot.isAdmin !== nextPermSnapshot.isAdmin) {
        queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string"
          && (/\/exam-draft$|\/opus-job$|^\/api\/physio\/ai-access/).test(q.queryKey[0] as string) });
      }
      if (reportsViewChanged) {
        queryClient.invalidateQueries({ queryKey: ["/api/reports/detailed"] });
        queryClient.invalidateQueries({ queryKey: ["/api/reports/daily-patient-report"] });
        queryClient.invalidateQueries({ queryKey: ["/api/statistics/visits-by-treatment"] });
        queryClient.invalidateQueries({ queryKey: ["/api/statistics/monthly-new-patients"] });
        queryClient.invalidateQueries({ queryKey: ["/api/statistics/revenue-by-treatment"] });
      }
    }
    prevPermSnapshotRef.current = nextPermSnapshot;
  }, [user, isLoading]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-slate-50">
        <Loader2 className="w-12 h-12 text-primary animate-spin" />
      </div>
    );
  }

  //  ورقةُ الدفتر للطباعة (§4.ca تكملة): صفحةٌ بلا شريطٍ جانبيّ ولا إطار — ما يُطبع هو الورقةُ وحدها.
  //  وورقةُ «استمارة المراجع» للطباعة (§4.cq) — الورقةُ وحدها كذلك.
  //  وسندُ الاسترجاع (§4.fz) — الورقةُ وحدها كذلك.
  //  وورقةُ «الحالات غير المكتملة لدى الخبير» (§4.gc) — الورقةُ وحدها كذلك.
  if (location.startsWith("/manufacturing/expert-open/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <ExpertOpenOrdersPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  وكشفُ المديونيات (§4.kf) — الورقةُ وحدها كذلك.
  if (location.startsWith("/accounting/debts/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <DebtsPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  والمرضى الجدد (§4.kj) — الورقةُ وحدها كذلك.
  if (location.startsWith("/reports/new-patients/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <NewPatientsPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  وجلساتُ مرضى العلاج الطبيعي (§4.kh) — الورقةُ وحدها كذلك.
  if (location.startsWith("/reports/physio-attendance/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PhysioAttendancePrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  وفاتورةُ المريض (§4.ke) — الورقةُ وحدها كذلك.
  if (location.startsWith("/invoice/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <InvoicePrint />
        </Suspense>
      </BranchGate>
    );
  }

  if (location.startsWith("/refund-voucher/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <RefundVoucherPrint />
        </Suspense>
      </BranchGate>
    );
  }

  if (location.startsWith("/intake-sheet/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <IntakeSheetPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  و«استمارة مراجع — علاج طبيعي» للطباعة (§4.da) — الورقةُ وحدها كذلك.
  if (location.startsWith("/physio-sheet/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PhysioSheetPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  و«ورقةُ تمارين البيت» (§4.ds) — الورقةُ وحدها كذلك، ومنها الإرسالُ عبر تلغرام.
  if (location.startsWith("/physio-home-sheet/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PhysioHomeSheetPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  §4.hy — الخطّةُ كاملةً للمعالج (مسوّدةٌ قبل الاعتماد بعلامة «مسودة — لا تُنفّذ»، أو المعتمَدةُ بنسختها) — الورقةُ وحدها كذلك.
  if (location.startsWith("/physio-plan/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PhysioPlanViewPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  و«أوراقُ خطّة Bionic AI» الثلاث (§4.hj) — نسخةُ الملفّ وورقتا الأجهزة والتمارين، الورقةُ وحدها كذلك.
  if (location.startsWith("/physio-plan-sheet/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PhysioPlanSheetPrint />
        </Suspense>
      </BranchGate>
    );
  }

  //  و«السجلُّ الكامل للمريض» للطباعة (§4.cv) — الورقةُ وحدها كذلك.
  if (location.startsWith("/patient-record/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <PatientRecordPrint />
        </Suspense>
      </BranchGate>
    );
  }

  if (location.startsWith("/cash-book/print")) {
    return (
      <BranchGate>
        <Suspense fallback={<div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-primary animate-spin" /></div>}>
          <CashBookPrint />
        </Suspense>
      </BranchGate>
    );
  }

  return (
    <BranchGate>
      <Layout>
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-20">
              <Loader2 className="w-8 h-8 text-primary animate-spin" />
            </div>
          }
        >
          <Switch>
            <Route path="/" component={DashboardRoute} />
            <Route path="/patients" component={PatientsList} />
            <Route path="/patients/new" component={CreatePatient} />
            <Route path="/patients/:id/edit" component={EditPatient} />
            <Route path="/patients/:id/new-exam" component={NewExamRequest} />
            <Route path="/patients/:id" component={PatientDetails} />
            <Route path="/follow-ups" component={FollowUps} />
            <Route path="/post-exam-followups" component={PostExamFollowups} />
            <Route path="/discount-approvals" component={DiscountApprovals} />
            <Route path="/no-exam-review" component={NoExamReview} />
            <Route path="/returned-charges" component={ReturnedCharges} />
            <Route path="/returned-from-doctor" component={ReturnedFromDoctor} />
            {/* اعتمادٌ ورفضٌ للمسؤول العام، مع عنصر شريطٍ جانبيّ وشارة
                عددٍ (`Sidebar.tsx`) — أُكملت الواجهةُ في 2026-08-30. */}
            <Route path="/payment-corrections/mine" component={MyPaymentCorrections} />
            <Route path="/payment-corrections" component={PaymentCorrections} />
            {/* §4.jy — طلبٌ ماليّ تأخّر اعتمادُه فتحوّل إلى مدير الفرع. */}
            <Route path="/approval-escalations" component={ApprovalEscalations} />
            <Route path="/installments" component={Installments} />
            <Route path="/appointments" component={Appointments} />
            {/* سردٌ إشرافيٌّ للقراءة فقط — بلا أفعال. راجع server/daily_review/store.ts. */}
            <Route path="/daily-review" component={DailyReview} />
            <Route path="/patient-trash" component={PatientTrash} />
            <Route path="/my-exams" component={MyExams} />
            <Route path="/medical-review" component={MedicalReview} />
            <Route path="/manufacturing" component={Manufacturing} />
            <Route path="/manufacturing/orders/:id" component={ManufacturingOrder} />
            <Route path="/notifications" component={Notifications} />
            <Route path="/reports" component={Reports} />
            <Route path="/reports/daily-patients" component={DailyPatientReport} />
            <Route path="/reports/today-summary" component={TodaySummary} />
            <Route path="/reports/refunds" component={RefundsReport} />
            <Route path="/reports/new-patients" component={NewPatientsReport} />
            <Route path="/reports/physio-attendance" component={PhysioAttendanceReport} />
            <Route path="/revenues" component={BranchRevenues} />
            <Route path="/branches" component={Branches} />
            <Route path="/branches/:id" component={BranchDetails} />
            <Route path="/statistics" component={Statistics} />
            <Route path="/accounting" component={Accounting} />
            <Route path="/cash-book" component={CashBook} />
            <Route path="/cash-book/print" component={CashBookPrint} />
            <Route path="/dr-box" component={DrBox} />
            <Route path="/physio/protocols" component={PhysioProtocols} />
            <Route path="/physio/protocols/:id" component={PhysioProtocolDetail} />
            <Route path="/physio/plans" component={PhysioPlansPage} />
            <Route path="/physio/plans/:id" component={PhysioPlan} />
            <Route path="/physio/today" component={PhysioToday} />
            <Route path="/physio/outcomes" component={PhysioOutcomes} />
            <Route path="/physio/approvals" component={PhysioApprovals} />
            <Route path="/physio/ai-cost" component={PhysioAiCost} />
            <Route path="/patient-broadcasts" component={PatientBroadcasts} />
            <Route path="/surveys" component={Surveys} />
            <Route path="/session-tracking/entry" component={SessionEntry} />
            <Route path="/session-tracking/targets" component={SessionTargets} />
            <Route path="/session-tracking/list" component={SessionsList} />
            <Route path="/session-tracking/analytics" component={SessionAnalytics} />
            <Route path="/admin" component={AdminSettings} />
            <Route component={NotFound} />
          </Switch>
        </Suspense>
      </Layout>
      <AiChatDrawer />
      {/*  تحيّةُ الموظّف اليومية (§4.dp) — مرّةً كلَّ يوم، لا تُغلق إلّا بـ«حسناً». */}
      <DailyGreeting />
      {/*  «أصبح المريض في «معايناتي»» لمَن أدخله (§4.em) — لا تُغلق إلّا بـ«حسناً». */}
      <SupervisorApprovalNotice />
      <ExamQueuedNotice />
      {/*  الحالاتُ المستثناة من عدّاد المتأخرين — لمدير الفرع كلَّ أسبوع حتى تُسلَّم (§4.jt). */}
      <LateExclusionWeeklyNotice />
      {/*  «نزّل التطبيق للمريض…» بعد الشراء (بوابةُ المريض) — لا تُغلق إلّا بـ«حسناً». */}
      <PortalInviteNotice />
      {/*  «ترتيب مواعيد الجلسات» بعد تسجيلها (مواعيدُ البكج) — جدولٌ مقترح يصادق عليه الموظّف. */}
      <SessionSeriesNotice />
    </BranchGate>
  );
}

//  «بطاقتي» (§4.bv) — صفحةُ المريض داخل تلغرام: خارج دخول الموظّفين كلّياً.
const PatientCardPage = lazy(() => import("@/pages/PatientCardPage"));
//  «صفحة المريض» (بوابةُ المريض — قراراتُ المالك ٢٠٢٦-١٢-٠٣): على `/p`، خارج دخول الموظّفين كلّياً — ملفُّ الجهاز وحده.
const PortalApp = lazy(() => import("@/pages/portal/PortalApp"));

function App() {
  if (typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/card") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-900" />}>
        <PatientCardPage />
      </Suspense>
    );
  }
  if (typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/p") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-teal-50" />}>
        <PortalApp />
      </Suspense>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <TooltipProvider>
          <Toaster />
          <PWAInstallPrompt />
          {/* التحديثُ الحيّ لكلّ مستخدم (§4.cy) — اتصالٌ دائم ما دام داخلاً، في كلّ الصفحات وصفحاتِ الطباعة. */}
          <LiveUpdates />
          <Router />
        </TooltipProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}

export default App;
