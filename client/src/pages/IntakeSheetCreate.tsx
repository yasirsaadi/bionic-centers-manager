// **«استمارة مراجع» — تسجيلُ مريض الأطراف والمساند** (ترحيل ١١٤، §4.cq — المرحلةُ الأولى).
//
// الورقةُ التي تُملأ باليد في الاستعلامات، بهيئتها: الترويسةُ باسم الفرع وشعاره، والجدولُ بأسطره، وقسمُ الطبيب ظاهرٌ **مقفول**.
// وحقولُ الاستعلامات كلُّها إلزامية إلّا الملاحظات (`checkIntakeSheet` — القاعدةُ نفسُها في الخادم)، وتعريفُ البتر هو بانيه
// القائم كما في صفحة التسجيل (احادي/ثنائي/سليكوني ⟵ الطرف ⟵ الجهة ⟵ المستوى).
// **والحفظُ يرسل المريضَ إلى الطبيب**: يُنشئ الملفّ ثمّ طلبَ المعاينة (`device-episodes` بمسار `exam`) — الطلبُ نفسُه الذي يفتحه
// «يحتاج معاينة طبية»، ومعه زيارةُ «طلب معاينة طبية». وإن تعذّر الطلبُ بعد حفظ الملفّ، تُفتح للموظّف نافذةُ «سبب الحضور» في
// الملفّ (الشريطُ الأحمر «لم يُحدَّد سبب الحضور» شبكةُ أمانٍ قائمة) — فلا مريضَ يضيع بصمت.
//
// **ولمريضٍ قائم** (`existing` — «طلب معاينة جديدة»، §4.el): الورقةُ نفسُها مملوءةً بما في ملفّه، وقسمُها ثابت، والفرعُ والتاريخُ
// فرعُ اليوم وتاريخُه؛ يعدّل الموظّفُ ما شاء ثمّ «إرسال للمعاينة» — يُرسَل ما تغيّر وحده مع «المطلوب» في حفظٍ واحد.
import { useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Building2, Loader2, Send } from "lucide-react";
import type { Branch } from "@shared/schema";
import { normalizePhone } from "@shared/phone";
import {
  checkIntakeSheet, INTAKE_DEPARTMENT_LABELS, REFERRAL_OTHER_PERSON, REFERRAL_SOURCES, REFERRAL_SUB_OTHER, REFERRAL_SUB_SOURCES,
  type IntakeDepartment, type InjuryDateStatus,
} from "@shared/intake_sheet";
import { FULL_DEVICE } from "@shared/prosthetic_parts";
import { RequestedPartsPicker } from "@/components/intake/RequestedPartsPicker";
import { INJURY_SIDE_OPTIONS, parseAmputationSite } from "@shared/case_fields";
import { NEW_EXAM_REQUEST_LABEL, changedSheetValues, referralSubSourceChoice } from "@shared/new_exam_request";
import { PRIOR_CENTER_HISTORY_LABEL } from "@shared/service_path";
import { EXAM_SHEET_TEXT_LABEL, SHEET_DEVICE_ROWS } from "@shared/exam_sheet";
import { limbSlots } from "@shared/limb_specs";
import { onlyRoles } from "@shared/user_roles";
import { AmputationBuilder, amputationSiteOf, type AmputationParts } from "@/components/AmputationBuilder";
import { useBranchSession } from "@/components/BranchGate";
import { markReceptionRoutingPending } from "@/components/reception_routing";
import { sessionResumeStore } from "@/components/device_flow_resume";
import { GovernorateSelect, InjuryDateField } from "@/components/intake/IntakeFields";
import {
  IntakeSheetHeader, LockedCell, SheetBand, SheetPair, SheetRow, SheetTable, cellInput,
} from "@/components/intake/IntakeSheetFrame";
import { useNameAvailability, DUPLICATE_NAME_PREFIX_MESSAGE } from "@/hooks/use-name-availability";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { DatePickerIraq } from "@/components/DatePickerIraq";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { transferOutcomeText, withReplaces } from "@shared/returned_transfer";
import { CrossExamBanner, useCrossExamTarget } from "@/components/CrossExamBanner";
import { apiRequest, invalidatePatientData } from "@/lib/queryClient";
import { SharedPhoneDialog } from "@/components/SharedPhoneDialog";
import { phoneConflictOf } from "@/lib/phone_conflict";
import type { PhoneHolder, SharedPhoneConfirm } from "@shared/shared_phone";
import { cn } from "@/lib/utils";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  deviceIntakeInPhysioCenter, physioCenterIntakeText, PHYSIO_CENTER_INTAKE_BACK, PHYSIO_CENTER_INTAKE_CONFIRM, PHYSIO_CENTER_INTAKE_TITLE,
} from "@shared/intake_branch_warning";

const baghdadToday = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
/** «2026-10-08» ⟵ «08/10/2026» — كما يكتبه منتقي التاريخ. */
const dmy = (iso: string) => iso.split("-").reverse().join("/");

const errBody = (e: any): { message: string; missing: string[] } => {
  const raw = String(e?.message ?? "").replace(/^\d+:\s*/, "");
  try {
    const j = JSON.parse(raw);
    return { message: j?.message ?? j?.error ?? raw, missing: Array.isArray(j?.missing) ? j.missing : [] };
  } catch { return { message: raw, missing: [] }; }
};

/** حقولُ الاستمارة — بأسماء أعمدة `patients`، إلّا القسمَ و«المطلوب» وتعريفَ البتر بأجزائه. */
interface SheetState {
  branchId: number; registrationDate: string; name: string; phone: string; hadPriorCenterHistory: boolean;
  governorate: string; address: string; referralSource: string; referralSubSource: string; referralSubSourceOther: string;
  department: IntakeDepartment | ""; amp: AmputationParts; requestedItems: string[]; supportType: string; injurySide: string;
  age: string; weight: string; height: string; injuryCause: string; injuryDate: string; injuryDateStatus: InjuryDateStatus | null;
  generalNotes: string;
}

/** **مريضٌ قائم يُرسَل لمعاينةٍ جديدة** — صفُّه كما يقرؤه `GET /api/patients/:id`، والقسمُ الذي يُطلب له. */
export interface ExistingDevicePatient {
  patient: Record<string, any> & { id: number };
  department: "prosthetic" | "medical_support";
  /** **تحويلٌ من «المُرجَعون من الطبيب»** (§4.gu) — الطلبُ المُرجَع في القسم الآخر يُلغى مع هذا الإرسال. */
  replacesRequestId?: number | null;
  /** **فتحُ القسم من «سبب الحضور»** (§4.gv) — مريضُ علاجٍ طبيعيّ وحده؛ يُرسَل إلى فرع الأجهزة بالمدينة («بغداد أطراف» من المركز). */
  openDepartment?: boolean;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** الورقةُ مملوءةً بما في الملفّ — و«المطلوب» فارغٌ: يختاره الموظّفُ لهذا الطلب. */
function stateFromPatient(e: ExistingDevicePatient): SheetState {
  const p = e.patient;
  const ref = referralSubSourceChoice(p.referralSubSource);
  return {
    branchId: Number(p.branchId) || 0, registrationDate: baghdadToday(), name: str(p.name), phone: str(p.phone),
    hadPriorCenterHistory: p.hadPriorCenterHistory === true, governorate: str(p.governorate), address: str(p.address),
    referralSource: str(p.referralSource), referralSubSource: ref.choice, referralSubSourceOther: ref.other,
    department: e.department, amp: parseAmputationSite(p.amputationSite), requestedItems: [],
    supportType: str(p.supportType), injurySide: str(p.injurySide),
    age: str(p.age), weight: str(p.weight), height: str(p.height), injuryCause: str(p.injuryCause),
    injuryDate: p.injuryDateStatus ? "" : str(p.injuryDate), injuryDateStatus: p.injuryDateStatus ?? null, generalNotes: str(p.generalNotes),
  };
}

/** خاناتُ الملفّ كما تكتبها الورقة — بأسماء أعمدة `patients`، لتُقارَن بما فُتحت عليه. */
function patientFieldsOf(s: SheetState) {
  const sub = s.referralSource === REFERRAL_OTHER_PERSON
    ? (s.referralSubSource === REFERRAL_SUB_OTHER ? s.referralSubSourceOther.trim() : s.referralSubSource) : "";
  return {
    name: s.name.trim(), phone: s.phone.trim(), hadPriorCenterHistory: s.hadPriorCenterHistory,
    governorate: s.governorate, address: s.address.trim(), referralSource: s.referralSource, referralSubSource: sub,
    age: s.age.trim(), weight: s.weight.trim(), height: s.height.trim(), injuryCause: s.injuryCause.trim(),
    injuryDate: s.injuryDateStatus ? null : (s.injuryDate || null), injuryDateStatus: s.injuryDateStatus,
    generalNotes: s.generalNotes.trim(),
    ...(s.department === "prosthetic"
      ? { amputationSite: amputationSiteOf(s.amp) }
      : { supportType: s.supportType.trim(), injurySide: s.injurySide.trim() }),
  };
}

export default function IntakeSheetCreate({ onBack, existing }: { onBack: () => void; existing?: ExistingDevicePatient }) {
  const [, setLocation] = useLocation();
  const search = new URLSearchParams(useSearch());
  const session = useBranchSession();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isAdmin = Boolean(session?.isAdmin);
  //  حصر (§4.ch): موظّفُ استقبالٍ لا دورَ له غيره لا يسجّل بتاريخٍ قديم — كصفحة التسجيل. **والمريضُ القائم يُرسَل اليوم.**
  const canBackdate = !existing && !onlyRoles(session, ["reception"]);
  const { data: branches = [] } = useQuery<Branch[]>({ queryKey: ["/api/branches"] });

  const [f, setF] = useState<SheetState>(() => existing ? stateFromPatient(existing) : ({
    branchId: !isAdmin && session?.branchId ? session.branchId : (Number(search.get("branch")) || session?.branchId || 0),
    registrationDate: baghdadToday(), name: "", phone: "", hadPriorCenterHistory: false,
    governorate: "", address: "", referralSource: "", referralSubSource: "", referralSubSourceOther: "",
    department: "", amp: {}, requestedItems: [], supportType: "", injurySide: "",
    age: "", weight: "", height: "", injuryCause: "", injuryDate: "", injuryDateStatus: null, generalNotes: "",
  }));
  //  ما فُتحت عليه الورقة — يُقارَن به عند الإرسال، فلا يُكتب ما لم يُلمَس.
  const [opened] = useState<SheetState>(f);
  const set = <K extends keyof SheetState>(k: K, v: SheetState[K]) => {
    setF((p) => ({ ...p, [k]: v }));
    setMissing((m) => m.filter((x) => x !== k && !(k === "amp" && x === "amputationSite") && !(k === "injuryDateStatus" && x === "injuryDate")
      && !(k === "requestedItems" && x === "requestedItem")));
  };
  const [missing, setMissing] = useState<string[]>([]);
  const miss = (k: string) => missing.includes(k);
  //  تحقّقُ الاسم للتسجيل الجديد وحده — اسمُ المريض القائم اسمُه.
  const nameCheck = useNameAvailability(existing ? null : f.name);

  //  الترويسةُ فرعُ اليوم — والمريضُ القائم يُرسَل من الفرع النشط (§4.ay).
  const branchName = isAdmin && !existing
    ? branches.find((b) => b.id === f.branchId)?.name
    : (session?.branchName || branches.find((b) => b.id === (session?.branchId ?? f.branchId))?.name);

  //  **فتحُ القسم في فرعه** (§4.gv) — يقول الفرعَ قبل الإرسال ويختاره الاستعلامات من قائمة، ويُمنع الإرسالُ حتى يُختار (كربلاء والموصل).
  const openMode = Boolean(existing?.openDepartment);
  const crossTarget = useCrossExamTarget(existing?.department ?? "prosthetic", (existing?.patient ?? {}) as { branchId?: number | null }, openMode);
  const noCrossHome = openMode && crossTarget.ready && (crossTarget.targetBranchId === null || crossTarget.adminMustChoose || Boolean(crossTarget.closedElsewhere));

  const referralSubSource = f.referralSource === REFERRAL_OTHER_PERSON
    ? (f.referralSubSource === REFERRAL_SUB_OTHER ? f.referralSubSourceOther.trim() : f.referralSubSource) : "";
  const amputationSite = f.department === "prosthetic" ? amputationSiteOf(f.amp) : "";
  const values = useMemo(() => ({
    name: f.name.trim(), phone: f.phone.trim(), governorate: f.governorate, address: f.address.trim(),
    referralSource: f.referralSource, referralSubSource, age: f.age.trim(), weight: f.weight.trim(), height: f.height.trim(),
    injuryCause: f.injuryCause.trim(), injuryDate: f.injuryDateStatus ? "" : f.injuryDate, injuryDateStatus: f.injuryDateStatus,
    department: f.department, amputationSite, supportType: f.supportType.trim(), injurySide: f.injurySide.trim(),
    //  **«المطلوب» مربّعاتُ اختيار** (§4.ct): الكاملُ وحده أو جزءٌ فأكثر.
    requestedItems: f.department === "prosthetic" ? f.requestedItems : [FULL_DEVICE],
  }), [f, referralSubSource, amputationSite]);

  //  ══ **الرقمُ المسجَّل لغيره ⟵ سؤالٌ لا رفض** (§4.ef) ══ «قريب يستعمل الرقم نفسه» يعيد الحفظَ بالتأكيد.
  const [phoneHolders, setPhoneHolders] = useState<PhoneHolder[] | null>(null);
  const save = useMutation({
    mutationFn: async (sharedPhone?: SharedPhoneConfirm) => {
      const dep = f.department as IntakeDepartment;
      if (existing) {
        //  **حفظٌ واحد**: ما تغيّر من الملفّ وطلبُ المعاينة معاً (`new-exam-request`) — فلا يُكتب أحدُهما دون الآخر.
        const res = await apiRequest("POST", `/api/patients/${existing.patient.id}/new-exam-request`, withReplaces({
          department: dep, requestedItems: values.requestedItems,
          fields: changedSheetValues(patientFieldsOf(opened), patientFieldsOf(f)),
          ...(sharedPhone ? { sharedPhone } : {}), ...(existing.openDepartment ? { openDepartment: true, ...(crossTarget.targetBranchId !== null ? { targetBranchId: crossTarget.targetBranchId } : {}) } : {}),
        }, existing.replacesRequestId));
        const body = existing.replacesRequestId || existing.openDepartment ? await res.json().catch(() => null) : null;
        return {
          id: existing.patient.id, routed: true as const, routeError: null,
          transfer: existing.replacesRequestId ? body : null,
          //  **فرعُ القسم من ردّ الخادم** لا من حساب الشاشة — هو ما كُتب فعلاً (§4.gv).
          opened: existing.openDepartment && body?.openedDepartment ? { targetBranchId: body.targetBranchId ?? null, targetBranchName: body.targetBranchName ?? null } : null,
        };
      }
      const created = await (await apiRequest("POST", "/api/patients", {
        intakeSheet: true, department: dep, requestedItems: values.requestedItems,
        branchId: f.branchId, registrationDate: canBackdate ? f.registrationDate : undefined,
        name: values.name, phone: values.phone, hadPriorCenterHistory: f.hadPriorCenterHistory,
        governorate: values.governorate, address: values.address,
        referralSource: values.referralSource, referralSubSource: values.referralSubSource || null,
        age: values.age, weight: values.weight, height: values.height,
        injuryCause: values.injuryCause, injuryDate: values.injuryDate || null, injuryDateStatus: values.injuryDateStatus,
        amputationSite: values.amputationSite, supportType: values.supportType, injurySide: values.injurySide,
        generalNotes: f.generalNotes.trim(),
        totalCost: 0, whatsappNotificationsEnabled: false,
        ...(sharedPhone ? { sharedPhone } : {}),
      })).json();
      //  **وطلبُ المعاينة في الحفظ نفسِه** — كما يفتحه «يحتاج معاينة طبية». فشلُه لا يُلغي ملفّاً حُفظ: يُقال ويُكمَل من الملفّ.
      try {
        await apiRequest("POST", `/api/patients/${created.id}/device-episodes`, {
          serviceType: dep, requestedItems: values.requestedItems, servicePath: "exam",
        });
        return { id: created.id as number, routed: true as const, routeError: null, transfer: null, opened: null };
      } catch (e) {
        return { id: created.id as number, routed: false as const, routeError: errBody(e).message, transfer: null, opened: null };
      }
    },
    onSuccess: (r) => {
      setPhoneHolders(null);
      if (existing) {
        invalidatePatientData(queryClient, r.id);
        queryClient.invalidateQueries({ queryKey: [`/api/medical/patients/${r.id}/exams`] });
        queryClient.invalidateQueries({ queryKey: ["/api/medical-review/returned"] });
        queryClient.invalidateQueries({ queryKey: ["/api/medical-review/returned/count"] });
        toast(r.transfer
          ? { title: `حُوِّل المراجعُ إلى ${INTAKE_DEPARTMENT_LABELS[existing.department]}`, description: transferOutcomeText(r.transfer) }
          : { title: "أُرسل المراجعُ إلى الطبيب للمعاينة", description: r.opened && r.opened.targetBranchId !== null && Number(r.opened.targetBranchId) !== Number(session?.branchId ?? 0)
            ? `فُتح له قسمُ ${INTAKE_DEPARTMENT_LABELS[existing.department]} في ${r.opened.targetBranchName ?? "فرعه"} — يظهر في «معايناتي» عند طبيبه`
            : "يظهر في «معايناتي» بطلبه الجديد" });
      } else if (r.routed) {
        toast({ title: "حُفظت الاستمارة", description: "وأُرسل المراجعُ إلى الطبيب للمعاينة" });
      } else {
        markReceptionRoutingPending(sessionResumeStore(), r.id);
        toast({ title: "حُفظ ملفّ المراجع — ولم يُرسَل إلى الطبيب", description: `${r.routeError} — اختر «يحتاج معاينة طبية» من النافذة`, variant: "destructive" });
      }
      setLocation(`/patients/${r.id}`);
    },
    onError: (e) => {
      const holders = phoneConflictOf(e);
      if (holders) { setPhoneHolders(holders); return; }
      const b = errBody(e);
      if (b.missing.length) setMissing(b.missing);
      toast({ title: existing ? "لم يُرسَل الطلب" : "لم تُحفظ الاستمارة", description: b.message, variant: "destructive" });
    },
  });

  const inPhysioCenter = deviceIntakeInPhysioCenter(branchName, Boolean(existing));
  const [physioCenterAsk, setPhysioCenterAsk] = useState(false);

  function submit() {
    if (nameCheck.status === "conflict" || nameCheck.status === "checking") {
      toast({ title: "تحقّق من الاسم", description: nameCheck.status === "conflict" ? (nameCheck.message ?? DUPLICATE_NAME_PREFIX_MESSAGE) : "انتظر حتى ينتهي التحقّق من الاسم", variant: "destructive" });
      return;
    }
    const chk = checkIntakeSheet(values);
    const phone = values.phone ? normalizePhone(values.phone) : null;
    const m = [...chk.missing, ...(phone && !phone.ok && !chk.missing.includes("phone") ? ["phone"] : [])];
    if (!f.branchId) m.push("branchId");
    if (m.length) {
      setMissing(m);
      toast({
        title: "أكمل الاستمارة",
        description: phone && !phone.ok ? `رقم الهاتف: ${phone.reason}` : (chk.message ?? "اختر الفرع"),
        variant: "destructive",
      });
      return;
    }
    //  **مريضُ أجهزةٍ في مركز العلاج الطبيعي** (§4.ka) — نافذةٌ لا تُغلق إلّا بزرّ، ثمّ يمضي الحفظُ إن اختار «فهمت». تنبيهٌ لا منع.
    if (inPhysioCenter) { setPhysioCenterAsk(true); return; }
    save.mutate(undefined);
  }

  const isProsthetic = f.department === "prosthetic";
  return (
    <div className="max-w-4xl mx-auto py-2 md:py-6 space-y-3 overflow-x-clip" dir="rtl">
      <SharedPhoneDialog holders={phoneHolders} mode={existing ? "edit" : "create"} pending={save.isPending}
        onCancel={() => setPhoneHolders(null)} onConfirm={(c) => save.mutate(c)} />
      <AlertDialog open={physioCenterAsk}>
        <AlertDialogContent dir="rtl" className="border-4 border-red-500" data-testid="physio-center-intake-dialog"
          onEscapeKeyDown={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-xl text-red-700 text-right">
              <AlertTriangle className="w-7 h-7 shrink-0" /> {PHYSIO_CENTER_INTAKE_TITLE}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base leading-7 text-slate-800 text-right">
              {physioCenterIntakeText(branchName ?? "")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2 sm:justify-start sm:flex-wrap">
            <Button variant="outline" className="h-auto min-h-11 whitespace-normal" data-testid="physio-center-intake-back"
              onClick={() => setPhysioCenterAsk(false)}>{PHYSIO_CENTER_INTAKE_BACK}</Button>
            <Button className="h-auto min-h-11 whitespace-normal bg-red-600 hover:bg-red-700 text-white" data-testid="physio-center-intake-confirm"
              onClick={() => { setPhysioCenterAsk(false); save.mutate(undefined); }}>{PHYSIO_CENTER_INTAKE_CONFIRM}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div className="flex items-center gap-2">
        <Button variant="ghost" onClick={onBack} className="p-2" aria-label="رجوع"><ArrowRight className="w-5 h-5 text-slate-500" /></Button>
        <div className="text-sm text-muted-foreground" data-testid="intake-title">
          {existing ? `${NEW_EXAM_REQUEST_LABEL} — ${INTAKE_DEPARTMENT_LABELS[existing.department]}` : "إضافة مريض — أطراف صناعية ومساند"}
        </div>
      </div>
      {inPhysioCenter && (
        <div className="flex items-start gap-2 rounded-lg border-2 border-red-500 bg-red-50 p-3 text-red-800" data-testid="physio-center-intake-banner">
          <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold text-base">{PHYSIO_CENTER_INTAKE_TITLE}</div>
            <div className="text-sm leading-6">{physioCenterIntakeText(branchName ?? "")}</div>
          </div>
        </div>
      )}
      {openMode && existing && <CrossExamBanner dept={existing.department} target={crossTarget} />}
      {existing && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900" data-testid="intake-existing-note">
          بياناتُ المراجع من ملفّه — عدّل ما تغيّر منها، واختر المطلوب، ثمّ أرسله للطبيب. وما تغيّر يُكتب في ملفّه بسطر تدقيق.
        </div>
      )}

      {isAdmin && !existing && (
        <div className={cn("flex items-center gap-2 rounded-lg border bg-white p-2", miss("branchId") && "border-red-400")}>
          <Building2 className="w-4 h-4 text-primary" />
          <span className="text-sm font-medium">الفرع</span>
          <Select value={f.branchId ? String(f.branchId) : ""} onValueChange={(v) => set("branchId", Number(v))}>
            <SelectTrigger className="h-9 max-w-xs" data-testid="intake-branch"><SelectValue placeholder="اختر الفرع" /></SelectTrigger>
            <SelectContent>
              {branches.filter((b) => !b.temporarilyClosed).map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="bg-white rounded-xl border shadow-sm p-3 md:p-8" data-testid="intake-sheet">
        {/*  **ورأسُ الورقة فرعُ القسم في وضع الفتح** (§4.gv) — الورقةُ تُرسَل إليه، لا إلى الفرع النشط. */}
        <IntakeSheetHeader branchName={openMode && crossTarget.differs ? (crossTarget.targetName ?? branchName) : branchName} />

        <SheetTable>
          <SheetPair>
            <SheetRow label="اسم المراجع" missing={miss("name")} testId="row-name">
              <Input className={cn(cellInput, nameCheck.status === "conflict" && "text-red-700")} value={f.name}
                onChange={(e) => set("name", e.target.value)} placeholder="الاسم الرباعي" data-testid="intake-name" />
              {nameCheck.status === "conflict" && <p className="text-xs text-red-600 px-1.5" data-testid="intake-name-conflict">{nameCheck.message ?? DUPLICATE_NAME_PREFIX_MESSAGE}</p>}
            </SheetRow>
            <SheetRow label="تاريخ المراجعة">
              {canBackdate
                ? <DatePickerIraq value={f.registrationDate} onChange={(v) => set("registrationDate", v)} data-testid="intake-date" />
                : <div className="h-9 flex items-center px-1.5 text-sm" dir="ltr" data-testid="intake-date-fixed">{dmy(f.registrationDate)}</div>}
            </SheetRow>
          </SheetPair>
          <SheetPair>
            <SheetRow label="رقم الهاتف" missing={miss("phone")} testId="row-phone">
              <Input className={cellInput} value={f.phone} onChange={(e) => set("phone", e.target.value)} dir="ltr" inputMode="tel"
                placeholder="07XXXXXXXXX" data-testid="intake-phone" />
            </SheetRow>
            <SheetRow label="المحافظة" missing={miss("governorate")} testId="row-governorate">
              <GovernorateSelect value={f.governorate} onChange={(v) => set("governorate", v)} className={cellInput} testId="intake-governorate" />
            </SheetRow>
          </SheetPair>
          <SheetRow label="العنوان التفصيلي" missing={miss("address")} testId="row-address">
            <Input className={cellInput} value={f.address} onChange={(e) => set("address", e.target.value)} placeholder="المنطقة / الحي / أقرب نقطة دالّة" data-testid="intake-address" />
          </SheetRow>
          <SheetRow label="الجهة المحوِّل منها" missing={miss("referralSource") || miss("referralSubSource")} testId="row-referral">
            <div className="flex flex-wrap gap-1.5">
              <Select value={f.referralSource} onValueChange={(v) => { set("referralSource", v); if (v !== REFERRAL_OTHER_PERSON) setF((p) => ({ ...p, referralSubSource: "", referralSubSourceOther: "" })); }}>
                <SelectTrigger className={cn(cellInput, "min-w-[11rem] flex-1")} data-testid="intake-referral"><SelectValue placeholder="اختر الجهة" /></SelectTrigger>
                <SelectContent>{REFERRAL_SOURCES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
              </Select>
              {f.referralSource === REFERRAL_OTHER_PERSON && (
                <Select value={f.referralSubSource} onValueChange={(v) => { set("referralSubSource", v); if (v !== REFERRAL_SUB_OTHER) setF((p) => ({ ...p, referralSubSourceOther: "" })); }}>
                  <SelectTrigger className={cn(cellInput, "min-w-[11rem] flex-1")} data-testid="intake-referral-sub"><SelectValue placeholder="كيف عرف الشخص الآخر بالمركز؟" /></SelectTrigger>
                  <SelectContent>{REFERRAL_SUB_SOURCES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                </Select>
              )}
              {f.referralSource === REFERRAL_OTHER_PERSON && f.referralSubSource === REFERRAL_SUB_OTHER && (
                <Input className={cn(cellInput, "min-w-[11rem] flex-1 border")} value={f.referralSubSourceOther}
                  onChange={(e) => setF((p) => ({ ...p, referralSubSourceOther: e.target.value }))} placeholder="اكتب الجهة" data-testid="intake-referral-other" />
              )}
            </div>
          </SheetRow>
          <SheetRow label="سبق التعامل مع المركز">
            <label className="flex items-center gap-2 text-xs py-1.5 px-1 cursor-pointer">
              <input type="checkbox" className="h-4 w-4" checked={f.hadPriorCenterHistory} onChange={(e) => set("hadPriorCenterHistory", e.target.checked)} data-testid="intake-prior" />
              {PRIOR_CENTER_HISTORY_LABEL}
            </label>
          </SheetRow>

          <SheetRow label="نوع الإصابة" missing={miss("department") || miss("amputationSite") || miss("supportType") || miss("injurySide")} testId="row-injury-type">
            <div className="space-y-3 py-1">
              <div className="flex flex-wrap gap-2">
                {/*  والمريضُ القائم قسمُه ثابت — طلبُ قسمٍ آخر من زرّه. */}
                {(existing ? [existing.department] : (Object.keys(INTAKE_DEPARTMENT_LABELS) as IntakeDepartment[])).map((d) => (
                  <button key={d} type="button" onClick={() => { if (!existing) set("department", d); }} aria-pressed={f.department === d}
                    className={cn("rounded-lg border px-4 py-2 text-sm font-medium transition-colors",
                      f.department === d ? "border-primary bg-primary text-primary-foreground" : "bg-white hover:bg-slate-50")}
                    data-testid={`intake-dept-${d}`}>{INTAKE_DEPARTMENT_LABELS[d]}</button>
                ))}
              </div>
              {isProsthetic && <AmputationBuilder value={f.amp} onChange={(v) => set("amp", v)} testIdPrefix="intake-amp" />}
              {f.department === "medical_support" && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className={cn("text-xs font-medium", miss("supportType") && "text-red-700")}>نوع المسند</div>
                    <Input className="h-9" value={f.supportType} onChange={(e) => set("supportType", e.target.value)} placeholder="مثال: مشدّ ظهر، جبيرة قدم" data-testid="intake-support-type" />
                  </div>
                  <div className="space-y-1">
                    <div className={cn("text-xs font-medium", miss("injurySide") && "text-red-700")}>جهة الإصابة</div>
                    <Input className="h-9" value={f.injurySide} onChange={(e) => set("injurySide", e.target.value)} placeholder="يمين، يسار، كلاهما…" data-testid="intake-injury-side" />
                    <div className="flex flex-wrap gap-1">
                      {[...INJURY_SIDE_OPTIONS, "لا ينطبق"].map((s) => (
                        <button key={s} type="button" onClick={() => set("injurySide", s)}
                          className={cn("rounded-full border px-2 py-0.5 text-[11px]", f.injurySide === s ? "border-primary bg-primary/10" : "bg-white")}>{s}</button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </SheetRow>
          {isProsthetic && (
            <SheetRow label="المطلوب" missing={miss("requestedItem")} testId="row-requested">
              <RequestedPartsPicker className="px-1.5" value={f.requestedItems} onChange={(v) => set("requestedItems", v)} testId="intake-requested" />
            </SheetRow>
          )}

          <div className="grid grid-cols-1 md:grid-cols-[1fr_15rem] border-b border-slate-700">
            <div className="md:border-l border-slate-700">
              <SheetRow label="العمر" missing={miss("age")} testId="row-age">
                <Input className={cellInput} value={f.age} onChange={(e) => set("age", e.target.value)} inputMode="numeric" data-testid="intake-age" />
              </SheetRow>
              <SheetRow label="الوزن (كغم)" missing={miss("weight")} testId="row-weight">
                <Input className={cellInput} value={f.weight} onChange={(e) => set("weight", e.target.value)} inputMode="decimal" data-testid="intake-weight" />
              </SheetRow>
              <SheetRow label="الطول (سم)" missing={miss("height")} testId="row-height">
                <Input className={cellInput} value={f.height} onChange={(e) => set("height", e.target.value)} inputMode="decimal" data-testid="intake-height" />
              </SheetRow>
            </div>
            <div className="border-t md:border-t-0 border-slate-700 p-1.5 flex flex-col">
              <div className="text-center text-sm font-semibold py-1">ملاحظات</div>
              <Textarea className="flex-1 min-h-[5rem] border-0 shadow-none resize-none focus-visible:ring-1" value={f.generalNotes}
                onChange={(e) => set("generalNotes", e.target.value)} placeholder="اختيارية" data-testid="intake-notes" />
            </div>
          </div>

          <SheetPair>
            <SheetRow label="سبب الإصابة" missing={miss("injuryCause")} testId="row-cause">
              <Input className={cellInput} value={f.injuryCause} onChange={(e) => set("injuryCause", e.target.value)} placeholder="حادث سير، مرض، ولادة…" data-testid="intake-cause" />
            </SheetRow>
            <SheetRow label="تاريخ الإصابة" missing={miss("injuryDate")} testId="row-injury-date">
              <InjuryDateField date={f.injuryDate} status={f.injuryDateStatus} testIdPrefix="intake-injury-date"
                onChange={(n) => { set("injuryDate", n.injuryDate); set("injuryDateStatus", n.injuryDateStatus); }} />
            </SheetRow>
          </SheetPair>

          <SheetRow label={EXAM_SHEET_TEXT_LABEL}><LockedCell tall text="يُملأ من قبل الطبيب عند المعاينة" testId="locked-exam" /></SheetRow>
          {/*  **خاناتُ الطرف بحسب البتر المختار** (§4.de): تحت الركبة بلا ركبة، والسليكونيُّ نوعُه وسيليكونُه؛ ولمبتور الطرفين سطرٌ يقول إنها لكلّ طرف. */}
          {(isProsthetic || f.department === "") ? (
            <>
              {isProsthetic && limbSlots(f.amp).length >= 2 && (
                <SheetRow label={limbSlots(f.amp).length > 2 ? "الأطراف" : "الطرفان"}>
                  <LockedCell text={limbSlots(f.amp).length > 2
                    ? "لكلّ طرفٍ مواصفاتُه — أو مرّةً للأطراف إن تماثلت — ويحدّد الطبيبُ ما يُصنع منها في هذا الطلب، عند المعاينة"
                    : "لكلّ طرفٍ مواصفاتُه — أو مرّةً للطرفين إن تماثلا — يُملأ عند المعاينة"} testId="locked-limbs" />
                </SheetRow>
              )}
              {SHEET_DEVICE_ROWS.filter((r) => limbSlots(isProsthetic ? f.amp : null).some((sl) => sl.keys.includes(r.key))).map((r) => (
                <SheetRow key={r.key} label={r.label} testId={`locked-spec-${r.key}`}><LockedCell text="يُملأ عند المعاينة أو بعدها" /></SheetRow>
              ))}
            </>
          ) : (
            <SheetRow label="مواصفات المسند"><LockedCell text="يُملأ عند المعاينة أو بعدها" /></SheetRow>
          )}
          <SheetRow label={f.department === "medical_support" ? "المبلغ الكلي للمسند" : "المبلغ الكلي للطرف"}>
            <LockedCell text="يُؤخذ من قرار الحسم: الكلي والمدفوع والمتبقي" testId="locked-cost" />
          </SheetRow>
          <SheetBand>المراجعات</SheetBand>
          <div className="grid grid-cols-[7rem_1fr] sm:grid-cols-[9.5rem_1fr] text-sm">
            <div className="border-b border-l border-slate-700 px-2 py-1.5 font-semibold text-center">التاريخ</div>
            <div className="border-b border-slate-700 px-2 py-1.5 font-semibold text-center">أسباب المراجعة</div>
            <div className="border-l border-slate-700 px-2 py-1.5 text-center text-slate-400" dir="ltr">{dmy(f.registrationDate)}</div>
            <div className="px-2 py-1.5 text-slate-400">
              {existing ? "طلب معاينة طبية — يُسجَّل عند الإرسال، وزياراتُه السابقة في سجلّ الزيارات"
                : "طلب معاينة طبية — يُسجَّل عند الحفظ، وتظهر هنا زياراتُه كلُّها من سجلّ الزيارات"}
            </div>
          </div>
        </SheetTable>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button onClick={submit} disabled={save.isPending || noCrossHome} className="gap-2 min-w-[12rem]" data-testid="intake-submit">
            {save.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} {existing ? "إرسال للطبيب للمعاينة" : "حفظ وإرسال للطبيب"}
          </Button>
          {missing.length > 0 && <span className="text-xs text-red-600" data-testid="intake-missing">الخانات المحدّدة بالأحمر إلزامية</span>}
        </div>
      </div>
    </div>
  );
}
