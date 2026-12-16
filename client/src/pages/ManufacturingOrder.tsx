import { useState, useEffect } from "react";
import { LATE_CAP_HISTORY_LABELS } from "@shared/late_cap";
import { PatientVisibleBadge } from "@/components/patient/PatientVisibleBadge";
import { useParams, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useBranchSession } from "@/components/BranchGate";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { ArrowRight, Wrench, History, PauseCircle, PlayCircle, UserCog, CalendarDays, Settings2, Ban, RotateCcw } from "lucide-react";
import { sheetSpecView } from "@shared/intake_sheet_view";
import { NOT_APPLICABLE_SPEC, slotTitle, splitSpecKey } from "@shared/limb_specs";
import { requestedItemLabel } from "@shared/prosthetic_parts";
import { TRIAL_SOCKET_LABEL, canDeliverTrialSocket, isTrialAwaiting } from "@shared/trial_socket";
import { baghdadTodayYmd } from "@shared/visit_date";
import { orderLatenessNotice, heldExcuseOf, holdButtonShown, holdDialogKind } from "./manufacturing_row_tone";
import {
  STAGE_LABELS, STATUS_LABELS, SERVICE_TYPE_LABELS,
  REWORK_TYPE_LABELS, REASON_CODE_LABELS,
  FINAL_RESULTS, FINAL_RESULT_LABELS, stagesForOrder, DELIVERED_STAGE,
  isAtOrBeyondMoldStage, defaultNextStage, nextStages, reworkReturnStages,
  HOLD_STATUSES, HOLD_REASONS, isHoldStatus, toPatientStageView, baghdadDay,
} from "@shared/manufacturing";
import { hasRole } from "@shared/user_roles";
import { BranchChip } from "@/components/BranchChip";
import { ExpertOptionLabel, ExpertCapNotice } from "@/components/manufacturing/ExpertCapNotice";

function fmt(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { dateStyle: "medium", timeStyle: "short" });
}
function fmtD(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" });
}

export default function ManufacturingOrder() {
  const { id } = useParams();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const session = useBranchSession();
  const isAdmin = !!session?.isAdmin;
  const isManager = hasRole(session, "branch_manager");
  const canReassign = isAdmin || isManager;

  const orderKey = [`/api/manufacturing/orders/${id}`];
  const { data, isLoading, error } = useQuery<any>({
    queryKey: orderKey,
    queryFn: async () => {
      const res = await fetch(`/api/manufacturing/orders/${id}`, { credentials: "include" });
      if (res.status === 403) throw new Error("forbidden");
      if (!res.ok) throw new Error("failed");
      return res.json();
    },
  });

  const [advanceOpen, setAdvanceOpen] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);
  // نوعُ التوقّف القائم الذي تُكتب له نافذةُ «سبب التوقّف» — يُلتقَط لحظةَ الضغط،
  // فلا تتبدّل النافذةُ تحت يد الخبير إن حُدِّث الأمرُ وهي مفتوحة.
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [adminStageOpen, setAdminStageOpen] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const [assignDateOpen, setAssignDateOpen] = useState(false);
  //  طلبُ الإلغاء وقرارُه وإعادةُ الفتح (§4.gd) — نافذةٌ واحدة بنوعها.
  const [cancelKind, setCancelKind] = useState<null | "request" | "cancel" | "approve" | "reject" | "reopen">(null);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: orderKey });
    queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/my-orders"] });
    queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/orders"] });
    // تنبيهات التسليم تُحسب من الموعد الحالي، فتغييره يجعل ما في الذاكرة
    // كذباً: «تسليم غداً» يبقى معلّقاً بعد تأجيل الموعد أسبوعاً — والشارة
    // في القائمة الجانبية تقرأ المفتاح نفسه. والملخّص كذلك يعدّ المتأخّرين.
    queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/notifications"] });
    queryClient.invalidateQueries({ queryKey: ["/api/manufacturing/overview"] });
  };

  if (isLoading) return <div className="p-8 text-center text-muted-foreground text-sm">جارٍ التحميل…</div>;
  if (error) return (
    <div className="p-8 text-center text-sm">
      <p className="text-red-600 font-medium">غير مصرح لك بعرض هذا الأمر.</p>
      <Link href="/manufacturing"><Button variant="ghost" className="mt-3">رجوع</Button></Link>
    </div>
  );
  if (!data) return <div className="p-8 text-center text-muted-foreground text-sm">الأمر غير موجود.</div>;

  const { order, patient, deviceSpecs, timeline, rework, dateChanges = [] } = data;
  const stages = stagesForOrder(order.serviceType, order.purpose);
  const isCompleted = order.status === "completed" || order.status === "cancelled";
  const onHold = isHoldStatus(order.status);
  //  متأخّرٌ بعذر أم بدونه — القرارُ الخالصُ نفسُه الذي يلوّن صفَّ اللوحة.
  const lateness = orderLatenessNotice({
    status: order.status, isOverdue: order.isOverdue === true,
    holdReasonCode: order.holdReasonCode ?? null, holdNote: order.holdNote ?? null,
  });
  //  سببُ التوقّف المكتوب — **الشرطُ نفسُه** الذي يُسقَط به التنبيهُ المكرِّر،
  //  فلا تجتمع البطاقةُ والتنبيهُ ولا يغيبان معاً عن متوقّفٍ متأخّر.
  const holdShape = { status: order.status, holdReasonCode: order.holdReasonCode ?? null };
  const heldExcuse = heldExcuseOf(holdShape);
  //  القالبُ الاختباري (§4.bz): بانتظار النهائي ⟵ بطاقتُه بدل بطاقة السبب العامّة؛ وزرُّه في «جاهز للتجربة والتسليم».
  const trialAwaiting = isTrialAwaiting(holdShape);
  const trialAllowed = canDeliverTrialSocket(order);
  // شريط التقدّم من المرحلة الحالية وحدها — يرجع للخلف حين يرجع العمل.
  const progress = toPatientStageView(order);
  const forward = nextStages(order.serviceType, order.currentStage, order.purpose);
  const nextLabel = STAGE_LABELS[defaultNextStage(order.serviceType, order.currentStage, order.purpose) ?? ""] ?? "";
  // مَن يفتح هذه الصفحة أصلاً هم الثلاثة أنفسهم الذين تقبلهم نقطة الموعد
  // (`loadWritable`): الخبير المسنَد، ومدير الفرع ضمن فروعه، والإدارة —
  // فنقطة القراءة ونقطة الكتابة تتشاركان الشرط نفسه حرفياً. ولذلك الزرّ
  // ظاهر لكل مَن وصل إلى هنا، والخادم يبقى هو الحارس لا الواجهة.
  const canSetDeliveryDate = true;
  //  **الخبيرُ يطلب الإلغاء والمديرُ أو المسؤولُ يقرّر** (§4.gd — قولُ المالك: «ممكن أن يلغي لكن بمصادقة المدير»).
  const pendingCancel = !isCompleted && !!order.cancelRequestedAt;
  const isRequester = pendingCancel && session?.userId != null && Number(order.cancelRequestedBy) === Number(session.userId);

  return (
    <div className="max-w-4xl mx-auto" dir="rtl">
      <Link href="/manufacturing">
        <Button variant="ghost" size="sm" className="mb-3 gap-1"><ArrowRight className="w-4 h-4" /> رجوع لوحدة التصنيع</Button>
      </Link>

      <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Wrench className="w-5 h-5 text-primary" />
            {patient?.name ?? "—"}
          </h1>
          <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1">
            <span>{SERVICE_TYPE_LABELS[order.serviceType as "prosthetic"] ?? order.serviceType}</span>
            {(order as any).isFollowup === true && (
              <span className="font-medium text-blue-700" data-testid="order-followup-badge">متابعة — بلا أجور</span>
            )}
            {patient?.branchName ? <BranchChip name={patient.branchName} size="xs" /> : <span>الفرع: —</span>}
            <span>الخبير: {order.expertName ?? "—"}</span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge variant="outline" className="text-sm">{STAGE_LABELS[order.currentStage] ?? order.currentStage}</Badge>
          <Badge variant="outline" className={`text-xs ${onHold ? "border-amber-400 bg-amber-50 text-amber-800" : ""}`}>
            {STATUS_LABELS[order.status] ?? order.status}
          </Badge>
        </div>
      </div>

      {/* ══ مواصفاتُ هذا الجهاز — من معاينته هو (MULTI-2) ══════════════════
          أعمدةُ المريض تكتبها آخرُ معاينةٍ لأيّ جهازٍ من أجهزته، فبطاقةُ
          أمر A كانت تعرض مواصفاتِ B. الخادمُ يرسل `deviceSpecs` من وصفة حلقة
          الأمر بعينها ويُعلن مصدرَها؛ والأمرُ الموروث بلا هويّة يُقال ذلك
          عنه صراحةً ويبقى على ملفّ المريض كما كان. */}
      {deviceSpecs?.source === "exam" ? (
        <Card className="mb-4 border-primary/30" data-testid="card-device-specs">
          <CardContent className="p-4 text-sm">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
              <span className="font-semibold">
                مواصفات هذا الجهاز — من معاينته
                {(deviceSpecs.filledAtSale ?? []).length > 0 && <span className="font-normal text-xs text-muted-foreground"> (و* ما ملأه الاستعلاماتُ عند البيع)</span>}
              </span>
              <span className="text-xs text-muted-foreground">
                {order.sequenceNumber != null && <>جهاز #{order.sequenceNumber} · </>}
                {requestedItemLabel(order.requestedItem ?? null, order.serviceType, order.extraComponents)}
                {deviceSpecs.doctorName && <> · {deviceSpecs.doctorName}</>}
                {deviceSpecs.signedAt && <> · {fmtD(deviceSpecs.signedAt)}</>}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              {order.serviceType === "prosthetic" && (
                <Info label="موقع البتر" value={deviceSpecs.specs.amputationSite} />
              )}
              {/*  **خاناتُ الاستمارة نفسُها بحسب البتر** (§4.de — `sheetSpecView`): تحت الركبة بلا ركبة، والسليكونيُّ نوعُه وسيليكونُه،
                  ولمبتور الطرفين سطرٌ يسمّيهما ثمّ كلُّ خانةٍ «للطرفين» أو لكلّ جهةٍ قيمتُها. والقديمُ (حجمُ السليكون…) حين يُكتب. */}
              {(() => {
                const view = sheetSpecView({ serviceType: order.serviceType === "medical_support" ? "medical_support" : "prosthetic", specs: deviceSpecs.specs });
                const atSale = (key: string) => (deviceSpecs.filledAtSale ?? []).some((k: string) => splitSpecKey(k).base === key);
                return (
                  <>
                    {view.mode !== "single" && (
                      <Info label={view.allSlots.length > 2 ? "الأطراف" : "الطرفان"} value={<>
                        {view.mode === "identical"
                          ? `متماثلة — مواصفاتٌ واحدة ${view.slots.length > 2 ? "للأطراف كلّها" : "للطرفين"} (${view.slots.map(slotTitle).join(" · ")})`
                          : view.slots.map(slotTitle).join(" · ")}
                        {view.notMadeSlots.length > 0 && (
                          <div className="text-xs text-muted-foreground" data-testid="order-limbs-not-made">لا يُصنع في هذا الطلب: {view.notMadeSlots.map(slotTitle).join(" · ")}</div>
                        )}
                      </>} />
                    )}
                    {view.rows.map((r) => (
                      <Info key={r.key} label={atSale(r.key) ? `${r.label} *` : r.label} value={r.sides ? (
                        <div className="space-y-0.5" data-testid={`order-spec-${r.key}`}>
                          {r.sides.map((x) => (
                            <div key={x.side}><span className="text-muted-foreground">{x.label}: </span>
                              {x.applicable ? (x.value ?? "—") : <span className="text-muted-foreground">{NOT_APPLICABLE_SPEC}</span>}</div>
                          ))}
                        </div>
                      ) : r.value} />
                    ))}
                  </>
                );
              })()}
              <Info label="جهة الإصابة" value={deviceSpecs.specs.injurySide} />
            </div>
          </CardContent>
        </Card>
      ) : (
        <p className="text-xs text-muted-foreground mb-2" data-testid="note-device-specs-patient-file">
          أمرٌ بلا معاينة جهازٍ مرتبطة — المواصفات أدناه من ملف المريض كما كان.
        </p>
      )}

      {/* Patient (allowed fields only — NO financial data) */}
      <Card className="mb-4">
        <CardContent className="p-4 grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
          <Info label="العمر" value={patient?.age} />
          <Info label="الوزن" value={patient?.weight} />
          <Info label="الطول" value={patient?.height} />
          <Info label="تاريخ الإصابة" value={patient?.injuryDate} />
          <Info label="سبب الإصابة" value={patient?.injuryCause} />
          {/* ══ ولا يُخفى عن الخبير ما كان يقرؤه ═════════════════════════════
              أوّلُ تنفيذٍ كان يُخفي هذه الأربعةَ متى عُرفت معاينةُ الجهاز.
              لكنّ **موقعَ البتر وجهةَ الإصابة ليسا من مفاتيح الوصفة**، والبانيَ
              اختياريٌّ في نافذة التوقيع: فطبيبٌ يكتب نوعَ الطرف ولا يلمس
              البانيَ كان يترك الشاشةَ بلا موقعِ بترٍ إطلاقاً — وهو أحملُ
              حقيقةٍ في بناء طرف. فتبقى معروضةً دائماً، **ويُقال من أين هي**:
              المعتمَدُ لهذا الجهاز بطاقتُه أعلاه، وهذه من الملفّ. */}
          {deviceSpecs?.source === "exam" && (
            <p className="col-span-2 md:col-span-3 text-xs text-muted-foreground"
               data-testid="note-patient-file-specs">
              الحقول السريرية أدناه من ملف المريض — قد تخصّ جهازاً آخر إن كان له
              أكثر من جهاز. المعتمَد لهذا الجهاز ما في بطاقة معاينته أعلاه.
            </p>
          )}
          <Info label="موقع البتر" value={patient?.amputationSite} />
          {/*  **ونوعُ الطرف في بطاقة الجهاز وحدها حين تُعرف** (§4.dw التكملة ٢) — اسمٌ واحد مبنيّ، لا ثانٍ من ملفّ المريض بجانبه. */}
          {deviceSpecs?.source !== "exam" && <Info label="نوع الطرف" value={patient?.prostheticType} />}
          <Info label="نوع المسند" value={patient?.supportType} />
          <Info label="جهة الإصابة" value={patient?.injurySide} />
          <Info label="تصنيف المريض" value={patient?.patientClassification} />
        </CardContent>
      </Card>

      {/* Key facts */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-4 text-sm">
        <Fact label="الخبير المسؤول" value={order.expertName ?? "—"} />
        <Fact label="تاريخ الإسناد" value={fmtD(order.createdAt)} />
        <Fact label="بدء العمل" value={fmtD(order.startedAt)} />
        <Fact label="التسليم المتوقّع" value={fmtD(order.expectedDeliveryDate)} />
        <Fact label="مرات إعادة العمل" value={String(order.reworkCount ?? 0)} />
      </div>

      {order.status === "completed" && order.finalResult && (
        <Card className="mb-4 border-green-300 bg-green-50/40">
          <CardContent className="p-4 text-sm">
            <span className="font-semibold">نتيجة التصنيع والملاءمة: </span>
            {FINAL_RESULT_LABELS[order.finalResult] ?? order.finalResult}
            {order.finalNotes && <p className="text-xs text-muted-foreground mt-1">{order.finalNotes}</p>}
          </CardContent>
        </Card>
      )}

      {/* مسار المراحل + التقدّم */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-bold text-sm">مسار العمل</h3>
            <span className="text-xs text-muted-foreground">{progress.stepNumber} / {progress.totalSteps}</span>
          </div>
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden mb-3">
            <div className="h-full bg-primary transition-all" style={{ width: `${progress.percent}%` }} data-testid="bar-progress" />
          </div>
          <ol className="flex flex-wrap gap-x-2 gap-y-1 text-xs">
            {stages.map((st: string, i: number) => {
              const idx = stages.indexOf(order.currentStage);
              const done = i < idx, here = i === idx;
              return (
                <li key={st} className={here ? "font-bold text-primary" : done ? "text-slate-500" : "text-slate-300"}>
                  {STAGE_LABELS[st] ?? st}{i < stages.length - 1 && <span className="mx-1 text-slate-300">‹</span>}
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      {/* سبب التوقّف — داخلي، لا يصل المريض */}
      {trialAwaiting && (
        <Card className="mb-4 border-sky-300 bg-sky-50/60" data-testid="card-trial-awaiting">
          <CardContent className="p-4 text-sm space-y-1">
            <p className="font-semibold text-sky-900">
              سُلِّم قالب اختباري{order.trialSocketCount > 1 ? ` (المرّة ${order.trialSocketCount})` : ""} — بانتظار عودة المريض للقالب النهائي
            </p>
            <p>موعد القالب النهائي: <span className="font-semibold">{fmtD(order.trialFinalDate)}</span></p>
            {order.holdNote && <p className="text-xs text-muted-foreground">{order.holdNote}</p>}
            {order.trialLastCallAt && (
              <p className="text-xs text-muted-foreground" data-testid="text-trial-last-call">
                آخر اتصال من الاستعلامات ({fmt(order.trialLastCallAt)}): {order.trialLastCallNote}
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              الاستعلامات تتّصل بالمريض وتسجّل عودته، فيعود هذا الأمر إليك نشطاً. وإن حضر إليك مباشرةً: «إلغاء التوقّف ومتابعة العمل».
            </p>
          </CardContent>
        </Card>
      )}

      {heldExcuse && !trialAwaiting && (
        <Card className="mb-4 border-amber-300 bg-amber-50/50" data-testid="card-hold-reason">
          <CardContent className="p-4 text-sm">
            <span className="font-semibold">{STATUS_LABELS[order.status]} — </span>
            {REASON_CODE_LABELS[heldExcuse] ?? heldExcuse}
            {order.holdNote && <p className="text-xs text-muted-foreground mt-1">{order.holdNote}</p>}
            <p className="text-[11px] text-muted-foreground mt-2">داخلي — لا يظهر للمريض. والمرحلة لم تتغيّر.</p>
          </CardContent>
        </Card>
      )}

      {/* متأخّرٌ بعذر أم بدونه — ويدلّ على المكان الواحد لكتابة العذر */}
      {lateness && (
        <Card className={`mb-4 ${lateness.cardClass}`} data-testid={`notice-lateness-${lateness.tone}`}>
          <CardContent className="p-4 text-sm">
            <span className={`font-semibold ${lateness.tone === "red" ? "text-red-700" : "text-amber-800"}`}>
              {lateness.title}
            </span>
            {lateness.reason && (
              <span> — {lateness.reason.prefix}: {lateness.reason.label}
                {lateness.reason.note && <span className="text-muted-foreground"> — {lateness.reason.note}</span>}
              </span>
            )}
            <p className="text-xs text-muted-foreground mt-1">{lateness.hint}</p>
          </CardContent>
        </Card>
      )}

      {/* طلبُ إلغاءٍ معلَّق — الأمرُ قائمٌ حتى يقرّر المديرُ أو المسؤول (§4.gd) */}
      {pendingCancel && (
        <Card className="mb-4 border-rose-300 bg-rose-50/60" data-testid="card-cancel-request">
          <CardContent className="p-4 text-sm space-y-2">
            <p className="font-semibold text-rose-800">طلب إلغاء هذا الأمر — بانتظار موافقة المدير أو المسؤول</p>
            <p>السبب: {order.cancelRequestNote}</p>
            <p className="text-[11px] text-muted-foreground">طلبه {order.cancelRequestedByName ?? "—"} • {fmt(order.cancelRequestedAt)} — والأمرُ مستمرّ حتى القرار.</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {canReassign && (
                <>
                  <Button size="sm" variant="destructive" className="gap-1" data-testid="button-approve-cancel" onClick={() => setCancelKind("approve")}>
                    <Ban className="w-4 h-4" /> موافقة وإلغاء الأمر
                  </Button>
                  <Button size="sm" variant="outline" data-testid="button-reject-cancel" onClick={() => setCancelKind("reject")}>رفض الطلب — يستمرّ الأمر</Button>
                </>
              )}
              {isRequester && !canReassign && (
                <Button size="sm" variant="outline" data-testid="button-withdraw-cancel" onClick={() => setCancelKind("reject")}>سحب طلبي</Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* أمرٌ ملغى — والمسؤولُ وحده يعيد فتحه (§4.gd، واقعةُ قحطان ياسين علوان) */}
      {order.status === "cancelled" && isAdmin && !order.adminVoided && (
        <Card className="mb-4 border-slate-300 bg-slate-50" data-testid="card-reopen">
          <CardContent className="p-4 text-sm flex flex-wrap items-center justify-between gap-2">
            <span>هذا الأمر ملغى. إن أُلغي خطأً أعِد فتحه — يعود في مرحلته نفسِها وبخبيره نفسِه، والدفعاتُ كما هي.</span>
            <Button size="sm" className="gap-1" data-testid="button-reopen" onClick={() => setCancelKind("reopen")}>
              <RotateCcw className="w-4 h-4" /> إعادة فتح الأمر
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Actions — زرّان لا أكثر */}
      {!isCompleted && (
        <div className="flex flex-wrap gap-2 mb-6">
          {onHold ? (
            <ResumeButton orderId={order.id} onDone={invalidate} />
          ) : forward.length > 0 ? (
            <Button size="lg" onClick={() => setAdvanceOpen(true)} className="gap-2" data-testid="button-advance">
              <ArrowRight className="w-5 h-5" /> الانتقال للمرحلة التالية{nextLabel ? `: ${nextLabel}` : ""}
            </Button>
          ) : null}
          {/* القالبُ الاختباري — لا تسليمَ ولا إغلاق: الأمرُ ينتظر عودة المريض للنهائي (§4.bz). */}
          {trialAllowed && (
            <Button size="lg" variant="outline" className="gap-2 border-sky-400 text-sky-800" data-testid="button-trial-socket"
              onClick={() => setTrialOpen(true)}>
              <CalendarDays className="w-5 h-5" /> {TRIAL_SOCKET_LABEL}
            </Button>
          )}
          {/* المكانُ الوحيد للعذر — ويظهر للمتوقّف بلا سببٍ مكتوب أيضاً، وإلّا
              حُبس خلف «إلغاء التوقّف» وحدَه ولا بابَ لعذره (مراجعة Codex على ٤٠٣). */}
          {holdButtonShown(holdShape) && (
            <Button size="lg" variant="outline" className="gap-2" data-testid="button-hold"
              // متوقّفٌ أصلاً بلا سببٍ مكتوب ⟶ يُكتب سببُ توقّفه القائم وحدَه (مراجعة
              // Codex على ٤٠٤) — لا نافذةَ توقّفٍ جديد تُلزم إعادةَ العمل برجوعٍ بمرحلة.
              onClick={() => holdDialogKind(holdShape) === "document_existing"
                ? setReasonFor(order.status) : setHoldOpen(true)}>
              <PauseCircle className="w-5 h-5" /> توقّف / مشكلة
            </Button>
          )}
          {canSetDeliveryDate && (
            <Button size="sm" variant="outline" onClick={() => setDateOpen(true)} className="gap-1" data-testid="button-set-delivery-date">
              <CalendarDays className="w-4 h-4" />
              {order.expectedDeliveryDate ? "تعديل تاريخ التسليم" : "تحديد تاريخ التسليم"}
            </Button>
          )}
          {canReassign && <Button size="sm" variant="outline" onClick={() => setReassignOpen(true)} className="gap-1"><UserCog className="w-4 h-4" /> تحويل لخبير</Button>}
          {/* مخرج إداري — ليس واجهة الخبير، وسببه إلزامي ومُدقَّق. */}
          {canReassign && (
            <Button size="sm" variant="ghost" onClick={() => setAdminStageOpen(true)} className="gap-1 text-muted-foreground" data-testid="button-admin-stage">
              <Settings2 className="w-4 h-4" /> تعديل إداري للمرحلة
            </Button>
          )}
          {/* الإلغاء: المديرُ والمسؤولُ مباشرةً، والخبيرُ طلباً بسببه ينتظر موافقتهما (§4.gd). */}
          {!pendingCancel && (canReassign ? (
            <Button size="sm" variant="ghost" onClick={() => setCancelKind("cancel")} className="gap-1 text-red-700" data-testid="button-cancel-order">
              <Ban className="w-4 h-4" /> إلغاء الأمر
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setCancelKind("request")} className="gap-1 text-red-700" data-testid="button-request-cancel">
              <Ban className="w-4 h-4" /> طلب إلغاء الأمر
            </Button>
          ))}
          {/* تصحيحُ تاريخ الإسناد — للمسؤول وحده، ما دام الأمرُ قيد العمل (§4.ck). */}
          {isAdmin && (
            <Button size="sm" variant="ghost" onClick={() => setAssignDateOpen(true)} className="gap-1 text-muted-foreground" data-testid="button-assignment-date">
              <CalendarDays className="w-4 h-4" /> تعديل تاريخ الإسناد
            </Button>
          )}
        </div>
      )}

      {/* سجلّ مواعيد التسليم — الوعد وتاريخ تحرّكه، لا الوعد الحالي وحده */}
      {dateChanges.length > 0 && (
        <Card className="mb-4">
          <CardContent className="p-4">
            <h3 className="font-bold text-sm mb-3 flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-primary" /> سجلّ موعد التسليم
            </h3>
            <ul className="space-y-2 text-sm">
              {dateChanges.map((d: any) => (
                <li key={d.id} className="border-b last:border-0 pb-2" data-testid="row-date-change">
                  {d.previousDate ? (
                    <div>
                      <span className="text-muted-foreground">من: </span>
                      <span className="font-medium line-through decoration-slate-400">{fmtD(d.previousDate)}</span>
                      <span className="mx-2 text-slate-400">←</span>
                      <span className="text-muted-foreground">إلى: </span>
                      <span className="font-semibold">{fmtD(d.newDate)}</span>
                    </div>
                  ) : (
                    <div>
                      <span className="text-muted-foreground">تم تحديد الموعد: </span>
                      <span className="font-semibold">{fmtD(d.newDate)}</span>
                    </div>
                  )}
                  {d.reason && (
                    <p className="text-xs text-muted-foreground mt-0.5">السبب: {d.reason}</p>
                  )}
                  <div className="text-[11px] text-muted-foreground">{d.byName ?? "—"} • {fmt(d.at)}</div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Timeline */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <h3 className="font-bold text-sm mb-3 flex items-center gap-2"><History className="w-4 h-4 text-primary" /> الخطّ الزمني</h3>
          <ol className="space-y-3 border-r-2 border-slate-100 pr-4">
            {timeline.map((h: any) => (
              <li key={h.id} className="relative">
                <span className="absolute -right-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-primary" />
                <div className="text-sm">
                  {h.actionType === "reassigned" ? "تحويل خبير"
                    : h.actionType === "rework" ? "إعادة عمل"
                    : h.actionType === "date_change" ? "تغيير موعد التسليم"
                    : h.actionType === "status_change" ? "تغيير حالة"
                    : h.actionType === "hold_reason" ? "كتابة سبب التوقّف"
                    : h.actionType === "delivered" ? "تسليم"
                    : h.actionType === "created" ? "إنشاء الأمر"
                    : h.actionType === "assignment_date_change" ? "تعديل تاريخ الإسناد"
                    : h.actionType === "mold_return" ? "حضر لأخذ القالب"
                    : h.actionType === "socket_remake_request" ? "طلب إعادة قالب"
                    : h.actionType === "socket_remake" ? "إعادة قالب باعتماد المسؤول"
                    : h.actionType === "socket_remake_rejected" ? "رفض طلب إعادة القالب"
                    : h.actionType === "cancel_request" ? "طلب إلغاء"
                    : h.actionType === "cancel_request_rejected" ? "رفض طلب الإلغاء"
                    : h.actionType === "cancel_request_withdrawn" ? "سحب طلب الإلغاء"
                    : h.actionType === "cancel_request_lapsed" ? "سقوط طلب الإلغاء"
                    : h.actionType === "reopened" ? "إعادة فتح الأمر"
                    : LATE_CAP_HISTORY_LABELS[h.actionType] ? LATE_CAP_HISTORY_LABELS[h.actionType]
                    : `${STAGE_LABELS[h.fromStage] ?? h.fromStage ?? ""} ← ${STAGE_LABELS[h.toStage] ?? h.toStage ?? ""}`}
                </div>
                {h.notes && <div className="text-xs text-muted-foreground">{timelineNote(h.notes)}</div>}
                <div className="text-[11px] text-muted-foreground">{h.performedByName ?? "—"} • {fmt(h.createdAt)}</div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* Rework log */}
      {rework.length > 0 && (
        <Card className="mb-4">
          <CardContent className="p-4">
            <h3 className="font-bold text-sm mb-3">سجل إعادة العمل</h3>
            <ul className="space-y-2 text-sm">
              {rework.map((r: any) => (
                <li key={r.id} className="border-b last:border-0 pb-2">
                  <span className="font-medium">{REWORK_TYPE_LABELS[r.reworkType] ?? r.reworkType}</span>
                  {r.reasonCode && <span className="text-muted-foreground"> — {REASON_CODE_LABELS[r.reasonCode] ?? r.reasonCode}</span>}
                  {r.stageWhenDetected && <span className="text-xs text-muted-foreground"> (اكتُشف في: {STAGE_LABELS[r.stageWhenDetected] ?? r.stageWhenDetected})</span>}
                  {r.reasonDetails && <p className="text-xs text-muted-foreground mt-0.5">{r.reasonDetails}</p>}
                  <div className="text-[11px] text-muted-foreground">{r.createdByName ?? "—"} • {fmt(r.createdAt)}</div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <AdvanceDialog open={advanceOpen} onOpenChange={setAdvanceOpen} order={order} onDone={invalidate} />
      <HoldDialog open={holdOpen} onOpenChange={setHoldOpen} order={order} onDone={invalidate} />
      <HoldReasonDialog status={reasonFor} onClose={() => setReasonFor(null)} order={order} onDone={invalidate} />
      <TrialSocketDialog open={trialOpen} onOpenChange={setTrialOpen} order={order} onDone={invalidate} />
      {canReassign && <AdminStageDialog open={adminStageOpen} onOpenChange={setAdminStageOpen} order={order} stages={stages} onDone={invalidate} />}
      {isAdmin && <AssignmentDateDialog open={assignDateOpen} onOpenChange={setAssignDateOpen} order={order} onDone={invalidate} />}
      <CancelDialog kind={cancelKind} withdraw={isRequester && !canReassign} onClose={() => setCancelKind(null)} order={order} onDone={invalidate} />
      <DeliveryDateDialog open={dateOpen} onOpenChange={setDateOpen} orderId={order.id} current={order.expectedDeliveryDate} onDone={invalidate} />
      {canReassign && <ReassignDialog open={reassignOpen} onOpenChange={setReassignOpen} orderId={order.id} branchId={order.branchId} currentExpert={order.expertUserId} onDone={invalidate} />}
    </div>
  );
}

function Info({ label, value }: { label: string; value: any }) {
  return <div><div className="text-xs text-muted-foreground">{label}</div><div>{value || "—"}</div></div>;
}
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Card><CardContent className="p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium text-sm mt-0.5">{value}</div>
    </CardContent></Card>
  );
}

/** سطرُ الباب القديم «الحالة: cancelled» (قبل #205) يُقرأ بالعربية — كما في أمر قحطان ياسين علوان. */
export function timelineNote(notes: string): string {
  const m = /^الحالة: ([a-z_]+)([\s\S]*)$/.exec(notes);
  return m ? `الحالة: ${STATUS_LABELS[m[1]] ?? m[1]}${m[2]}` : notes;
}

// ---- dialogs ----------------------------------------------------------------

/** طلبُ الإلغاء · الإلغاءُ المباشر · الموافقةُ · الرفضُ أو السحب · إعادةُ الفتح (§4.gd) — والسببُ إلزاميٌّ إلّا للرفض والسحب. */
function CancelDialog({ kind, withdraw, onClose, order, onDone }: any) {
  const [note, setNote] = useState("");
  //  **إعادةُ الفتح تسأل عن تاريخ الإسناد** (طلبُ المالك ٢٠٢٦-١١-٠٨): بتاريخه الأصليّ أم بيومٍ يُختار — واليومُ افتراضاً.
  const originalDay = order.createdAt ? baghdadDay(order.createdAt) : "";
  const todayDay = baghdadDay(new Date());
  const [dateMode, setDateMode] = useState<"new" | "original">("new");
  const [newDay, setNewDay] = useState(todayDay);
  useEffect(() => {
    setNote(kind === "approve" ? (order.cancelRequestNote ?? "") : "");
    setDateMode("new"); setNewDay(baghdadDay(new Date()));
  }, [kind, order.cancelRequestNote]);
  const base = `/api/manufacturing/orders/${order.id}`;
  const url = kind === "request" ? `${base}/cancel-request`
    : kind === "reject" ? `${base}/cancel-request/${withdraw ? "withdraw" : "reject"}`
    : kind === "reopen" ? `${base}/reopen` : `${base}/cancel`;
  const m = useAction(url, "POST", () => { onClose(); onDone(); }, onDone);
  const t = {
    request: { title: "طلب إلغاء الأمر", hint: "لا يُلغى الأمرُ الآن: يصل الطلبُ مديرَ الفرع والمسؤول، ويبقى الأمرُ قائماً حتى يوافق أحدُهما أو يرفض.", btn: "إرسال الطلب", need: true },
    cancel: { title: "إلغاء الأمر", hint: "يُلغى الأمرُ وجهازُه. الدفعاتُ لا تُمسّ — واسترجاعُ المال بابُه «طلب استرجاع». ويستطيع المسؤولُ إعادةَ فتحه لاحقاً.", btn: "إلغاء الأمر", need: true },
    approve: { title: "موافقة وإلغاء الأمر", hint: "يُلغى الأمرُ بسبب الخبير (ويمكنك تعديله). الدفعاتُ لا تُمسّ، ويستطيع المسؤولُ إعادةَ فتحه لاحقاً.", btn: "موافقة وإلغاء", need: true },
    reject: withdraw
      ? { title: "سحب طلب الإلغاء", hint: "يُمحى طلبُك ويستمرّ الأمرُ كما هو.", btn: "سحب الطلب", need: false }
      : { title: "رفض طلب الإلغاء", hint: "يُمحى الطلبُ ويستمرّ الأمرُ كما هو، ويُكتب الرفضُ في الخطّ الزمني.", btn: "رفض الطلب", need: false },
    reopen: { title: "إعادة فتح الأمر", hint: "يعود الأمرُ نشطاً في مرحلته نفسِها وبخبيره نفسِه، ويعود جهازُه «قيد التصنيع». الدفعاتُ كما هي ولا يُطلب سعرٌ جديد.", btn: "إعادة فتح الأمر", need: true },
  } as const;
  const cfg = kind ? (t as any)[kind] : null;
  if (!cfg) return null;
  const body = kind === "reopen"
    ? { reason: note.trim(), ...(dateMode === "new" && newDay !== originalDay ? { assignmentDay: newDay } : {}) }
    : { note: note.trim() || undefined };
  const dayInvalid = kind === "reopen" && dateMode === "new" && (!newDay || newDay > todayDay);
  return (
    <Dialog open={!!kind} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>{cfg.title}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground" data-testid="hint-cancel-dialog">{cfg.hint}</p>
        {kind === "reopen" && (
          <div className="space-y-2 rounded-md border p-3 text-sm" data-testid="reopen-date-choice">
            <div className="font-medium">تاريخ الإسناد بعد الفتح</div>
            <label className="flex items-center gap-2">
              <input type="radio" name="reopen-date" checked={dateMode === "original"} onChange={() => setDateMode("original")}
                data-testid="radio-reopen-original" />
              بتاريخه الأصليّ ({fmtD(order.createdAt)})
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="reopen-date" checked={dateMode === "new"} onChange={() => setDateMode("new")}
                data-testid="radio-reopen-new" />
              بتاريخٍ أحدّده
            </label>
            {dateMode === "new" && (
              <Input type="date" value={newDay} max={todayDay} onChange={(e) => setNewDay(e.target.value)}
                className="w-auto" data-testid="input-reopen-day" />
            )}
            <p className="text-xs text-muted-foreground">
              يتغيّر تاريخُ الإسناد وحده (ما تُقاس به المدّة والتأخّر)، ويبقى «إنشاء الأمر» في الخطّ الزمنيّ بيومه الحقيقيّ.
            </p>
          </div>
        )}
        {!(kind === "reject" && withdraw) && (
          <div>
            <label className="text-sm font-medium">{kind === "reject" ? "ملاحظة (اختياري)" : "السبب"}{cfg.need && <span className="text-red-500"> *</span>}</label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="mt-1" data-testid="input-cancel-note" />
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>رجوع</Button>
          <Button variant={kind === "reopen" || kind === "reject" ? "default" : "destructive"} data-testid="button-confirm-cancel-dialog"
            disabled={m.isPending || (cfg.need && !note.trim()) || dayInvalid} onClick={() => m.mutate(body)}>
            {cfg.btn}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// `onFail` لحالة ٤٠٩: الأمر تحرّك تحت أيدي المستخدم، فيُعاد الجلب ليرى
// حاله الحقيقي بدل أن يعيد المحاولة على صورة زالت.
function useAction(url: string, method: string, onDone: () => void, onFail?: () => void) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (body: any) => {
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body) });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "فشلت العملية"); }
      return res.json();
    },
    onSuccess: () => { toast({ title: "تم" }); onDone(); },
    onError: (err: any) => {
      toast({ title: "خطأ", description: err.message, variant: "destructive" });
      onFail?.();
    },
  });
}

// **تسليم قالب اختباري** (§4.bz) — موعدُ القالب النهائي إلزاميّ: يصل المريضَ، وتتّصل حوله الاستعلامات.
function TrialSocketDialog({ open, onOpenChange, order, onDone }: any) {
  const today = baghdadTodayYmd();
  const [finalDate, setFinalDate] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => { if (open) { setFinalDate(""); setNote(""); } }, [open]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/trial-socket`, "POST", () => { onOpenChange(false); onDone(); }, onDone);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>{TRIAL_SOCKET_LABEL}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground" data-testid="hint-trial-socket">
            لا يُغلَق الأمر: يبقى عندك بانتظار عودة المريض للقالب النهائي، والاستعلامات تتّصل به قبل الموعد. والتسليمُ النهائي من «الانتقال للمرحلة التالية».
          </p>
          <div>
            <label className="text-sm font-medium">موعد القالب النهائي <span className="text-red-500">*</span></label>
            <Input type="date" min={today} value={finalDate} onChange={(e) => setFinalDate(e.target.value)}
              className="mt-1" data-testid="input-trial-final-date" />
            <p className="text-[11px] text-muted-foreground mt-1">يصل المريضَ مع رسالة استلام القالب الاختباري.</p>
          </div>
          <div>
            <label className="text-sm font-medium">ملاحظة داخلية (اختياري)</label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="mt-1"
              placeholder="مثلاً: المريض غير جاهز بعد — يحتاج تعوّداً على القالب" data-testid="input-trial-note" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button data-testid="button-confirm-trial-socket" disabled={!finalDate || finalDate < today || m.isPending}
            onClick={() => m.mutate({ finalDate, note: note.trim() || undefined })}>
            تسليم القالب الاختباري
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Standalone delivery-date entry, reachable from the order page the expert
// actually works in. Kept separate from the stage dialog so committing a date
// never requires also moving the order to a new stage.
function DeliveryDateDialog({ open, onOpenChange, orderId, current, onDone }: any) {
  // Pre-filled with the current value: an empty controlled <input type="date">
  // misbehaves on iOS Safari (the pick often doesn't stick), which is exactly
  // the device the experts use on the floor.
  const [date, setDate] = useState(current ?? "");
  const [reason, setReason] = useState("");
  useEffect(() => { setDate(current ?? ""); setReason(""); }, [current, open]);
  // عند التعارض تبقى النافذة مفتوحة ويُعاد جلب الأمر: يتبدّل `current`
  // أمام المستخدم فيقرّر على الموعد الذي صار قائماً فعلاً، لا على قديمه.
  const m = useAction(
    `/api/manufacturing/orders/${orderId}/delivery-date`, "PATCH",
    () => { onOpenChange(false); onDone(); },
    () => onDone(),
  );
  const isFirstCommit = !current;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isFirstCommit ? "تحديد تاريخ التسليم" : "تعديل تاريخ التسليم"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {!isFirstCommit && (
            <div className="text-sm">
              <span className="text-muted-foreground">الموعد الحالي: </span>
              <span className="font-semibold">{fmtD(current)}</span>
            </div>
          )}
          <div>
            <label className="text-sm font-medium">تاريخ التسليم للمريض <span className="text-red-500">*</span> <PatientVisibleBadge className="ms-2" /></label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 bg-white" data-testid="input-delivery-date" />
            <p className="text-xs text-muted-foreground mt-1">
              {isFirstCommit
                ? "عليه تُقاس دقّة التسليم. وبعد تحديده يمكنك أنت أو مدير الفرع أو الإدارة تغييره، وكلّ تغيير يتطلّب سبباً ويُسجَّل في السجلّ."
                : "يُسجَّل التغيير وسببه في سجلّ موعد التسليم وملف المريض، ولا يُمحى الموعد السابق."}
            </p>
          </div>
          {!isFirstCommit && (
            <div>
              <label className="text-sm font-semibold">سبب التغيير <span className="text-red-500">*</span></label>
              <Textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="مثال: تأخّر وصول مفصل الركبة من المورّد"
                className="mt-1 bg-white"
                data-testid="input-delivery-date-reason"
              />
              <p className="text-xs text-muted-foreground mt-1" data-testid="hint-date-reason-not-excuse">
                سببُ تغيير الموعد لا يُحسب عذراً للتأخير — العذرُ يُكتب من «توقّف / مشكلة».
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button
            disabled={!date || date === (current ?? "") || (!isFirstCommit && !reason.trim()) || m.isPending}
            onClick={() => m.mutate({
              expectedDeliveryDate: date,
              reason: reason.trim() || undefined,
              // ما كان معروضاً حين قرّر المستخدم — يردّه الخادم بتعارض إن
              // كان قد تحرّك، فلا تُمحى نيّة زميلٍ سبقه بضغطة غير مطّلعة.
              ifCurrentDate: current ?? null,
            })}
            data-testid="button-save-delivery-date"
          >
            {m.isPending ? "جارٍ الحفظ…" : "حفظ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// **تعديل تاريخ الإسناد** (§4.ck) — للمسؤول وحده: أمرٌ أُسند يومَ الدفع خطأً والقالبُ أُخذ بعده.
// الخادمُ يحكم الحدود (لا مستقبل، ولا قبل تسجيل المريض، ولا بعد أوّل حدثٍ للأمر)، وهذه تعرض خطأه كما هو.
function AssignmentDateDialog({ open, onOpenChange, order, onDone }: any) {
  const today = baghdadTodayYmd();
  const current = order.createdAt ? baghdadDay(order.createdAt) : "";
  const [date, setDate] = useState(current);
  const [reason, setReason] = useState("");
  useEffect(() => { if (open) { setDate(current); setReason(""); } }, [open, current]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/assignment-date`, "PATCH",
    () => { onOpenChange(false); onDone(); }, onDone);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>تعديل تاريخ الإسناد</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="text-sm">
            <span className="text-muted-foreground">تاريخ الإسناد الحالي: </span>
            <span className="font-semibold">{fmtD(order.createdAt)}</span>
          </div>
          <div>
            <label className="text-sm font-medium">التاريخ الصحيح <span className="text-red-500">*</span></label>
            <Input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)}
              className="mt-1 bg-white" data-testid="input-assignment-date" />
          </div>
          <div>
            <label className="text-sm font-semibold">السبب <span className="text-red-500">*</span></label>
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 bg-white"
              placeholder="مثال: أُسند يومَ دفع العربون خطأً — القالبُ أُخذ في هذا التاريخ" data-testid="input-assignment-date-reason" />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="hint-assignment-date">
            ينتقل الأمرُ إلى هذا التاريخ في سجلّه وفي عدّ المبيعات والتقارير والمراجعة اليومية. والدفعاتُ تبقى بتواريخها، والتعديلُ وسببُه يُكتبان في الخطّ الزمني وسجلّ التدقيق.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button data-testid="button-save-assignment-date"
            disabled={!date || date === current || date > today || !reason.trim() || m.isPending}
            onClick={() => m.mutate({ date, reason: reason.trim() })}>
            {m.isPending ? "جارٍ الحفظ…" : "حفظ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResumeButton({ orderId, onDone }: any) {
  const m = useAction(`/api/manufacturing/orders/${orderId}/resume`, "POST", onDone, onDone);
  return (
    <Button size="lg" onClick={() => m.mutate({})} disabled={m.isPending} className="gap-2" data-testid="button-resume">
      <PlayCircle className="w-5 h-5" /> إلغاء التوقّف ومتابعة العمل
    </Button>
  );
}

// الانتقال للمرحلة التالية — وجهة واحدة محدَّدة سلفاً، بلا قائمة مراحل.
// (والاستثناء الوحيد: مسند لا يحتاج قالباً يجوز له تخطّيه.)
function AdvanceDialog({ open, onOpenChange, order, onDone }: any) {
  const options = nextStages(order.serviceType, order.currentStage, order.purpose);
  const [toStage, setToStage] = useState(options[0] ?? "");
  const [notes, setNotes] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [finalResult, setFinalResult] = useState("");
  useEffect(() => { setToStage(options[0] ?? ""); setNotes(""); setDeliveryDate(""); setFinalResult(""); }, [open, order.currentStage]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/advance`, "PATCH", () => { onOpenChange(false); onDone(); }, onDone);
  const isMaintenance = order.purpose === "maintenance";
  const needsResult = toStage === DELIVERED_STAGE;
  const needsDelivery = !!toStage && !order.expectedDeliveryDate
    && isAtOrBeyondMoldStage(order.serviceType, toStage, order.purpose);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>الانتقال للمرحلة التالية <PatientVisibleBadge className="ms-2" /></DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="rounded-md bg-slate-50 p-3 text-sm">
            <span className="text-muted-foreground">من: </span>{STAGE_LABELS[order.currentStage] ?? order.currentStage}
            <span className="mx-2 text-slate-400">←</span>
            <span className="font-semibold">{STAGE_LABELS[toStage] ?? toStage}</span>
          </div>
          {options.length > 1 && (
            <div>
              <label className="text-sm font-medium">
                {isMaintenance ? "ما الذي أُنجِز؟" : "هذا المسند لا يحتاج قالباً؟"}
              </label>
              <Select value={toStage} onValueChange={setToStage}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {options.map((st: string) => <SelectItem key={st} value={st}>{STAGE_LABELS[st] ?? st}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                {isMaintenance
                  ? "اختر ما جرت صيانته فعلاً — الاختيار يُنهي أمر الصيانة."
                  : "اختر «التصنيع والتجهيز» لتخطّي مرحلة القالب."}
              </p>
            </div>
          )}
          {needsResult && (
            <div>
              <label className="text-sm font-medium">نتيجة التصنيع والملاءمة <span className="text-red-500">*</span></label>
              <Select value={finalResult} onValueChange={setFinalResult}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="اختر النتيجة" /></SelectTrigger>
                <SelectContent>
                  {FINAL_RESULTS.map((r) => <SelectItem key={r} value={r}>{FINAL_RESULT_LABELS[r]}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">داخلية — لا تُعرض للمريض.</p>
            </div>
          )}
          {needsDelivery && (
            <div className="border border-amber-300 bg-amber-50 rounded-md p-3">
              <label className="text-sm font-semibold">تاريخ التسليم للمريض <span className="text-red-500">*</span> <PatientVisibleBadge className="ms-2" /></label>
              <Input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className="mt-1 bg-white" data-testid="input-mold-delivery-date" />
              <p className="text-xs text-muted-foreground mt-1">إلزامي عند بلوغ القالب — وعليه تُقاس دقّة التسليم. وبعد تحديده يمكنك أنت أو مدير الفرع أو الإدارة تغييره، وكلّ تغيير يتطلّب سبباً ويُسجَّل في السجلّ.</p>
            </div>
          )}
          <div>
            <label className="text-sm font-medium">ملاحظات فنّية (اختياري)</label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="mt-1" />
            <p className="text-xs text-muted-foreground mt-1" data-testid="hint-notes-not-excuse">
              ملاحظةٌ فنّية لا عذرُ تأخير — سببُ التأخير يُكتب من «توقّف / مشكلة».
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button disabled={!toStage || (needsResult && !finalResult) || (needsDelivery && !deliveryDate) || m.isPending}
            data-testid="button-confirm-advance"
            onClick={() => m.mutate({ toStage, notes: notes || undefined, expectedDeliveryDate: needsDelivery ? deliveryDate : undefined, finalResult: finalResult || undefined })}>
            تأكيد
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// توقّف / مشكلة — أربعة أنواع، وأسبابها داخلية بحتة.
// وإعادة العمل الفني وحدها تسأل عن المرحلة التي يُرجَع إليها.
function HoldDialog({ open, onOpenChange, order, onDone }: any) {
  const [status, setStatus] = useState<string>("");
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  const [returnToStage, setReturnToStage] = useState("");
  useEffect(() => { setStatus(""); setReasonCode(""); setNote(""); setReturnToStage(""); }, [open]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/hold`, "POST", () => { onOpenChange(false); onDone(); }, onDone);
  const reasons = status && isHoldStatus(status) ? HOLD_REASONS[status] : [];
  const isRework = status === "technical_rework";
  const returnOptions = reworkReturnStages(order.serviceType, order.currentStage, order.purpose);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>توقّف / مشكلة</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium">نوع التوقّف</label>
            <Select value={status} onValueChange={(v) => { setStatus(v); setReasonCode(""); setReturnToStage(""); }}>
              <SelectTrigger className="mt-1" data-testid="select-hold-type"><SelectValue placeholder="اختر" /></SelectTrigger>
              <SelectContent>
                {HOLD_STATUSES.map((st) => <SelectItem key={st} value={st}>{STATUS_LABELS[st]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {reasons.length > 0 && (
            <div>
              <label className="text-sm font-medium">السبب <span className="text-red-500">*</span></label>
              <Select value={reasonCode} onValueChange={setReasonCode}>
                <SelectTrigger className="mt-1" data-testid="select-hold-reason"><SelectValue placeholder="اختر السبب" /></SelectTrigger>
                <SelectContent>
                  {reasons.map((r) => <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {isRework && (
            <div className="border border-amber-300 bg-amber-50 rounded-md p-3">
              <label className="text-sm font-semibold">الرجوع إلى مرحلة <span className="text-red-500">*</span></label>
              {returnOptions.length === 0 ? (
                <p className="text-xs text-red-600 mt-1">لا توجد مرحلة سابقة يمكن الرجوع إليها.</p>
              ) : (
                <>
                  <Select value={returnToStage} onValueChange={setReturnToStage}>
                    <SelectTrigger className="mt-1 bg-white" data-testid="select-return-stage"><SelectValue placeholder="اختر المرحلة" /></SelectTrigger>
                    <SelectContent>
                      {returnOptions.map((st: string) => <SelectItem key={st} value={st}>{STAGE_LABELS[st] ?? st}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">يُسجَّل الرجوع وسببه في الخطّ الزمني. والمريض يرى المرحلة الجديدة فقط.</p>
                </>
              )}
            </div>
          )}
          <div>
            <label className="text-sm font-medium">ملاحظة داخلية (اختياري)</label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="mt-1" />
          </div>
          <p className="text-xs text-muted-foreground">
            {isRework ? "إعادة العمل الفني هي المسار الوحيد للرجوع بمرحلة." : "التوقّف لا يغيّر المرحلة الحالية."}
          </p>
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5" data-testid="hint-single-excuse-place">
            هنا وحدَه يُكتب سببُ التأخير. ويبقى السببُ عذراً للأمر بعد «إلغاء التوقّف ومتابعة العمل» حتى التسليم.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button
            data-testid="button-confirm-hold"
            disabled={!status || !reasonCode || (isRework && !returnToStage) || m.isPending}
            onClick={() => m.mutate({ status, reasonCode, note: note || undefined, returnToStage: isRework ? returnToStage : undefined })}>
            تأكيد
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// كتابةُ سببِ توقّفٍ قائم — للأمر المتوقّف أصلاً بلا سببٍ مكتوب (مراجعة Codex
// على ٤٠٤). **النوعُ نوعُه والمرحلةُ مرحلتُه**: لا سؤالَ عن نوعٍ ولا عن مرحلة
// رجوع، ولا `/hold` — فإعادةُ العمل الفنّي هناك توقّفٌ جديد يرجع بمرحلة، وكانت
// تُرجِع إعادةَ عملٍ موروثةً مرّةً ثانية لمجرّد كتابة سببها.
function HoldReasonDialog({ status, onClose, order, onDone }: any) {
  const open = status !== null;
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => { setReasonCode(""); setNote(""); }, [status]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/hold-reason`, "POST", () => { onClose(); onDone(); }, onDone);
  const reasons = status && isHoldStatus(status) ? HOLD_REASONS[status] : [];
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>توقّف / مشكلة</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm" data-testid="text-existing-hold-type">
            هذا الأمر متوقّفٌ أصلاً: <span className="font-semibold">{STATUS_LABELS[status] ?? status}</span> — اكتب سبب توقّفه.
          </p>
          <div>
            <label className="text-sm font-medium">السبب <span className="text-red-500">*</span></label>
            <Select value={reasonCode} onValueChange={setReasonCode}>
              <SelectTrigger className="mt-1" data-testid="select-existing-hold-reason"><SelectValue placeholder="اختر السبب" /></SelectTrigger>
              <SelectContent>
                {reasons.map((r) => <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-sm font-medium">ملاحظة داخلية (اختياري)</label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="mt-1" />
          </div>
          <p className="text-xs text-muted-foreground" data-testid="hint-existing-hold">
            لا تتغيّر المرحلة ولا نوع التوقّف — يُكتب السبب وحده. ولتغيير نوع التوقّف: «إلغاء التوقّف ومتابعة العمل» ثمّ «توقّف / مشكلة».
          </p>
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5" data-testid="hint-single-excuse-place-existing">
            هنا وحدَه يُكتب سببُ التأخير. ويبقى السببُ عذراً للأمر بعد «إلغاء التوقّف ومتابعة العمل» حتى التسليم.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button
            data-testid="button-confirm-hold-reason"
            disabled={!reasonCode || m.isPending}
            onClick={() => m.mutate({ status, reasonCode, note: note || undefined })}>
            حفظ السبب
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// مخرج إداري — للمدير والمسؤول وحدهما، بسبب إلزامي ومُدقَّق.
function AdminStageDialog({ open, onOpenChange, order, stages, onDone }: any) {
  const [toStage, setToStage] = useState("");
  const [reason, setReason] = useState("");
  const [finalResult, setFinalResult] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  useEffect(() => { setToStage(""); setReason(""); setFinalResult(""); setDeliveryDate(""); }, [open]);
  const m = useAction(`/api/manufacturing/orders/${order.id}/stage`, "PATCH", () => { onOpenChange(false); onDone(); }, onDone);
  const needsResult = toStage === DELIVERED_STAGE;
  //  البند ٢٢: التصحيحُ يطلب الموعدَ بقاعدة «الانتقال للمرحلة التالية» نفسِها — لا يقفز فوقها.
  const needsDelivery = !!toStage && !order.expectedDeliveryDate
    && isAtOrBeyondMoldStage(order.serviceType, toStage, order.purpose);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>تعديل إداري للمرحلة</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            ليس مسار العمل العادي. يُستعمل لتصحيح بيانات فقط، ويُسجَّل في سجلّ التدقيق.
          </p>
          <Select value={toStage} onValueChange={setToStage}>
            <SelectTrigger><SelectValue placeholder="اختر المرحلة" /></SelectTrigger>
            <SelectContent>
              {stages.filter((st: string) => st !== order.currentStage).map((st: string) => (
                <SelectItem key={st} value={st}>{STAGE_LABELS[st] ?? st}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {needsResult && (
            <Select value={finalResult} onValueChange={setFinalResult}>
              <SelectTrigger><SelectValue placeholder="نتيجة التصنيع والملاءمة" /></SelectTrigger>
              <SelectContent>{FINAL_RESULTS.map((r) => <SelectItem key={r} value={r}>{FINAL_RESULT_LABELS[r]}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {needsDelivery && (
            <div className="border border-amber-300 bg-amber-50 rounded-md p-3">
              <label className="text-sm font-semibold">تاريخ التسليم للمريض <span className="text-red-500">*</span> <PatientVisibleBadge className="ms-2" /></label>
              <Input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className="mt-1 bg-white" data-testid="input-admin-stage-delivery-date" />
              <p className="text-xs text-muted-foreground mt-1">الأمر بلا موعد تسليم — وهو إلزامي من مرحلة القالب فما بعدها.</p>
            </div>
          )}
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="سبب التعديل الإداري (إلزامي)" />
          <p className="text-xs text-muted-foreground" data-testid="hint-admin-stage-effects">
            لا تُرسَل للمريض رسالةٌ عن هذا التصحيح، وإن كان الأمر متوقّفاً عاد إلى العمل (ويبقى سببُ التوقّف المكتوب).
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button disabled={!toStage || !reason.trim() || (needsResult && !finalResult) || (needsDelivery && !deliveryDate) || m.isPending}
            data-testid="button-confirm-admin-stage"
            onClick={() => m.mutate({ toStage, reason: reason.trim(), finalResult: finalResult || undefined, expectedDeliveryDate: needsDelivery ? deliveryDate : undefined })}>
            تأكيد
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReassignDialog({ open, onOpenChange, orderId, branchId, currentExpert, onDone }: any) {
  const [newExpertUserId, setNewExpertUserId] = useState("");
  const [reason, setReason] = useState("");
  const { data: experts = [] } = useQuery<{ id: number; displayName: string }[]>({
    queryKey: ["/api/manufacturing/experts", branchId, open],
    enabled: open,
    queryFn: async () => {
      //  `orderId` — قائمةُ فرع الأمر نفسِه، فيقبلها التحويل (§4.bt).
      const res = await fetch(`/api/manufacturing/experts?branchId=${branchId}&orderId=${orderId}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });
  const m = useAction(`/api/manufacturing/orders/${orderId}/reassign`, "PATCH", () => { onOpenChange(false); setNewExpertUserId(""); setReason(""); onDone(); }, onDone);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir="rtl" className="max-w-md">
        <DialogHeader><DialogTitle>تحويل الأمر إلى خبير آخر</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Select value={newExpertUserId} onValueChange={setNewExpertUserId}>
            <SelectTrigger><SelectValue placeholder="اختر الخبير الجديد" /></SelectTrigger>
            <SelectContent>
              {experts.filter((e) => e.id !== currentExpert).map((e) => <SelectItem key={e.id} value={String(e.id)}><ExpertOptionLabel expert={e} /></SelectItem>)}
            </SelectContent>
          </Select>
          <ExpertCapNotice experts={experts as any} selectedId={newExpertUserId} />
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="سبب التحويل (إلزامي)" />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>إلغاء</Button>
          <Button disabled={!newExpertUserId || !reason.trim() || m.isPending}
            onClick={() => m.mutate({ newExpertUserId: Number(newExpertUserId), reason })}>
            تحويل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
