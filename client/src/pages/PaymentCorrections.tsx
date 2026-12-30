import { useOldCaseCost, errorFromBody } from "@/components/OldCaseCostDialog";
import type { OldCaseCostInput } from "@shared/old_case_cost";
// طلباتُ التصحيح — قائمةٌ واعتماد (2026-08-30). **وصارت تجمع قسمين** (قرارُ المالك ٢٠٢٦-١٠-١٣، §4.ce التكملة): تصحيحُ الدفعات
// كما كان، و«تصحيح المصاريف وسطور دفتر القاصة» (`MoneyCorrectionsSection`) — الطلبُ نفسُه الظاهرُ في الدفتر، لا نسخةٌ منه.
//
// ══ المسؤولُ العامّ وحده ═════════════════════════════════════════════════
// نفسُ حارس `isGlobalAdmin` في `server/payments/correction_routes.ts` —
// الصفحةُ تفحص `session.isAdmin` محلياً قبل الجلب أصلاً (نمطُ
// `DiscountApprovals`/`ReturnedCharges` القائم)، والخادمُ هو الحارسُ
// الحقيقيّ الذي لا يتغيّر بتغيّر هذه الشاشة.
//
// ══ القرارُ — البابان القائمان وحدهما ═══════════════════════════════════
// «اعتماد» و«رفض» ينادِيان `POST /api/admin/payment-corrections/:id/
// approve|reject` القائمتين حرفياً (`server/payments/correction_routes.ts`)
// — لا منطقَ قرارٍ جديد هنا، ولا نسخةَ ثانية من `applyCorrectionWriteTx`.
// هذه الصفحةُ عميلٌ رقيقٌ فوق نقطتين موجودتين منذ الجولة السابقة.
//
// ══ بلا إزالةٍ تفاؤلية ═══════════════════════════════════════════════════
// الصفُّ لا يُحذَف محلياً عند الحفظ أبداً — نجاحٌ أو فشلٌ كلاهما يُبطلان
// استعلامَي القائمة والعدّاد فيُعاد الجلبُ من القاعدة، فتُعرَض الحقيقةُ لا
// تخمينٌ متفائل. تعارضٌ (٤٠٩ — تغيّرت بياناتُ الدفعة أو حالةُ الطلب منذ
// الفتح) يترك الصفَّ ظاهراً برسالة الخادم نفسِها، لا صمتاً ولا اختفاءً.
//
// ══ لماذا لا `apiRequest` ═══════════════════════════════════════════════
// `throwIfResNotOk` في `client/src/lib/queryClient.ts` تبني رسالةَ الخطأ من
// `res.text()` لا `res.json()`، فتصل رسالةُ الخادم كنصٍّ خامٍّ مسبوقٍ برمز
// الحالة (`'409: {"message":...}'`) لا جملةً عربية مقروءة. فهذا الملفّ
// ينادي `fetch` مباشرةً ويقرأ `body.message` صراحةً — نفسُ نمط
// `useDeletePayment`/`updatePaymentFull` في هذا الملفّ من الجولة السابقة.

import { SupervisorRequestsSection } from "@/components/SupervisorRequests";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { invalidatePatientData } from "@/lib/queryClient";
import { useBranchSession } from "@/components/BranchGate";
import { isManagerApprovalTarget, managerApprovalLines, MANAGER_APPROVAL_TITLES } from "@shared/manager_approval";
import { MoneyCorrectionsSection } from "@/components/MoneyCorrection";
import { OwnerEscalationsSection } from "@/pages/ApprovalEscalations";
import { ReserveWithdrawalsSection } from "@/components/ReserveWithdrawal";
import { SocketRemakesSection } from "@/components/SocketRemakeRequests";
import { LateCapSection } from "@/components/LateCapRequests";
import { OrderCancelRequestsSection } from "@/components/OrderCancelRequests";
import { RefundsSection } from "@/components/PatientRefund";
import { HospitalDeliveriesSection } from "@/components/HospitalRatio";
import {
  Banknote, Loader2, ShieldAlert, AlertTriangle, AlertCircle, Trash2, Pencil, Check, X,
} from "lucide-react";
import {
  PAYMENT_CORRECTION_FIELD_LABELS, PAYMENT_CORRECTION_FIELD_ORDER, paymentCorrectionValueText, caseCostCaseLabel,
} from "@shared/payment_correction_access";
import { deleteSessionsWarning } from "@shared/payment_delete_sessions";
import { BranchChip } from "@/components/BranchChip";

export interface CorrectionRow {
  id: number;
  targetType: string;
  targetId: number;
  patientId: number;
  branchId: number;
  action: "update" | "delete";
  beforeSnapshot: Record<string, unknown> | null;
  requestedPatch: Record<string, unknown> | null;
  reason: string;
  status: string;
  requestedBy: number | null;
  requestedByName: string | null;
  requestedRole: string | null;
  requestedAt: string | null;
  decidedBy: number | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  appliedAt: string | null;
  patientName: string | null;
  patientCode: string | null;
  branchName: string | null;
  currentPaymentExists: boolean;
  currentAmount: number | null;
  currentDate: string | null;
  currentPaymentTreatmentType: string | null;
  currentIsFreeSessions: boolean | null;
  currentSessionCount: number | null;
  currentNotes: string | null;
  /** **طلبُ تعديل تكلفة القسم** (`targetType: "case_cost"` — §4.hh التكملة ٣): القسمُ كما هو الآن وإجماليُّ المريض. */
  currentCaseExists?: boolean;
  currentCaseType?: string | null;
  currentCaseCost?: number | null;
  currentPatientTotalCost?: number | null;
}

/** هل الطلبُ طلبُ تعديل تكلفة قسم؟ */
export const isCaseCostRequest = (r: Pick<CorrectionRow, "targetType">) => r.targetType === "case_cost";
/** **أمرُ مدير الفرع باعتماد المسؤول** (§4.jh): «تصحيح سعر البيع» أو «تصحيح / إلغاء العملية». */
export const isManagerRequest = (r: Pick<CorrectionRow, "targetType">) => isManagerApprovalTarget(r.targetType);

/** ما يطلبه مديرُ الفرع — سطورٌ من المصدر الواحد (`managerApprovalLines`) للصفحة و«طلباتي» وتلغرام. */
function ManagerRequestPatch({ r, readOnly = false }: { r: CorrectionRow; readOnly?: boolean }) {
  if (!isManagerApprovalTarget(r.targetType)) return null;
  const lines = managerApprovalLines(r.targetType, r.beforeSnapshot as any, r.requestedPatch as any);
  return (
    <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50/50 px-3 py-2" data-testid={`correction-${r.id}-manager-lines`}>
      <p className="font-medium text-muted-foreground text-xs">{readOnly ? "ما يُنفَّذ عند اعتماد المسؤول" : "ما يُنفَّذ عند اعتمادك"}</p>
      {lines.map((l, i) => <p key={i} dir="auto" style={{ unicodeBidi: "plaintext" }}>{l}</p>)}
    </div>
  );
}


// ══ تسمياتٌ عربيّة صديقة وترتيبٌ ثابت — من مصدرٍ واحد مع رسالة تلغرام (`shared/payment_correction_access.ts`، §4.hh) ══
const FIELD_LABELS: Record<string, string> = PAYMENT_CORRECTION_FIELD_LABELS;
const FIELD_ORDER: readonly string[] = PAYMENT_CORRECTION_FIELD_ORDER;

const REQUESTER_ROLE_LABELS: Record<string, string> = {
  reception: "الاستعلامات",
  accountant: "المحاسب",
  branch_manager: "مدير الفرع",
  admin: "المسؤول العام",
};

const money = (n: unknown) => `${Number(n || 0).toLocaleString("en-US")} د.ع`;

const fmt = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—"
    : d.toLocaleString("ar-IQ-u-nu-latn", { dateStyle: "medium", timeStyle: "short" });
};

//  القيمةُ نصّاً بقاعدة تلغرام نفسِها (§4.hh): المبلغُ بفواصله الإنكليزية و«د.ع»، والتاريخُ يومُ بغداد، والعَلَمُ نعم/لا.
function formatFieldValue(field: string, value: unknown): string {
  return paymentCorrectionValueText(field, value);
}

/**
 * قيمةٌ سابقة ⟵ قيمةٌ مطلوبة — وحدةٌ معزولةٌ عن اتجاه الصفحة (نفسُ تقنية
 * `PriceTransition` المستعملة في `DiscountApprovals`، معمَّمةً لقيمٍ
 * نصّية لا رقمية فقط): بلا هذا العزل يقلب محرّكُ الاتجاه العربيّ سهماً
 * محايداً بين قيمتين فيُقرأ معكوساً.
 */
export function ValueTransition({ from, to, testId }: { from: string; to: string; testId?: string }) {
  //  **وكلُّ قيمةٍ معزولةٌ وحدها** (§4.hh): «100,000 د.ع» أو ملاحظةٌ عربية بين طرفين عربيّين كانت تذوب في جريٍ واحدٍ من اليمين
  //  فتنقلب القيمتان حول السهم («→» يشير إلى القديم). والسطرُ يلتفّ على الهاتف فلا تفيض ملاحظةٌ طويلة.
  return (
    <span dir="ltr" style={{ unicodeBidi: "isolate" }}
      className="inline-flex max-w-full flex-wrap items-baseline gap-x-1" data-testid={testId}>
      <span dir="auto" style={{ unicodeBidi: "isolate" }} className="text-muted-foreground line-through decoration-muted-foreground/60">{from}</span>
      <span aria-hidden="true">→</span>
      <b dir="auto" style={{ unicodeBidi: "isolate" }}>{to}</b>
    </span>
  );
}

function CurrentPaymentSummary({ r }: { r: CorrectionRow }) {
  if (!r.currentPaymentExists) {
    return (
      <div className="flex items-center gap-2 text-red-800 bg-red-50 border border-red-300 rounded-md px-3 py-2 text-sm"
        data-testid={`correction-${r.id}-missing-payment`}>
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>
          <b>الدفعةُ المستهدَفة لم تعد موجودة</b> — لا يمكن معرفة حالتها الحالية، ولا يمكن
          اعتمادُ هذا الطلب. يبقى بإمكانك رفضُه.
        </span>
      </div>
    );
  }
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-1"
      data-testid={`correction-${r.id}-current-payment`}>
      <p className="font-medium text-muted-foreground text-xs">الدفعةُ الحالية (كما هي الآن)</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
        <span>{FIELD_LABELS.amount}: <b className="font-mono">{money(r.currentAmount)}</b></span>
        <span>{FIELD_LABELS.date}: {fmt(r.currentDate)}</span>
        <span>{FIELD_LABELS.paymentTreatmentType}: {r.currentPaymentTreatmentType || "—"}</span>
        <span>{FIELD_LABELS.isFreeSessions}: {r.currentIsFreeSessions ? "نعم" : "لا"}</span>
        <span>{FIELD_LABELS.sessionCount}: {r.currentSessionCount ?? "—"}</span>
      </div>
      {r.currentNotes && (
        <p className="text-muted-foreground" dir="auto" style={{ unicodeBidi: "plaintext" }}>
          {FIELD_LABELS.notes}: {r.currentNotes}
        </p>
      )}
    </div>
  );
}

/**
 * **تكلفةُ القسم قبل → بعد** (§4.hh التكملة ٣) — من لقطة الطلب: تكلفةُ القسم، وإجماليُّ حساب المريض بعدها (يتحرّك بالفرق نفسِه كالقلم).
 */
function CaseCostPatch({ r }: { r: CorrectionRow }) {
  const b = (r.beforeSnapshot ?? {}) as Record<string, unknown>;
  const from = Number(b.cost ?? 0) || 0;
  const to = Number((r.requestedPatch as any)?.cost ?? from) || 0;
  const total = b.totalCost === undefined || b.totalCost === null ? null : Number(b.totalCost) || 0;
  return (
    <div className="space-y-1.5" data-testid={`correction-${r.id}-patch`}>
      <p className="font-medium text-muted-foreground text-xs">التغييرُ المطلوب</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">تكلفة قسم {caseCostCaseLabel(b.caseType)}:</span>
        <ValueTransition testId={`correction-${r.id}-field-cost`} from={money(from)} to={money(to)} />
      </div>
      {total !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">إجمالي حساب المريض:</span>
          <ValueTransition testId={`correction-${r.id}-field-total`} from={money(total)} to={money(total + (to - from))} />
        </div>
      )}
    </div>
  );
}

/** **القسمُ كما هو الآن** — للمعلَّق: إن تغيّرت تكلفتُه أو إجماليُّ المريض منذ الطلب يقولها، فالاعتمادُ سيُردّ (التقادم). */
function CurrentCaseSummary({ r }: { r: CorrectionRow }) {
  if (!r.currentCaseExists) {
    return (
      <div className="flex items-center gap-2 text-red-800 bg-red-50 border border-red-300 rounded-md px-3 py-2 text-sm"
        data-testid={`correction-${r.id}-missing-case`}>
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span><b>القسمُ المستهدَف لم يعد موجوداً</b> — لا يمكن اعتمادُ هذا الطلب. يبقى بإمكانك رفضُه.</span>
      </div>
    );
  }
  const b = (r.beforeSnapshot ?? {}) as Record<string, unknown>;
  const changed = Number(b.cost) !== Number(r.currentCaseCost) || Number(b.totalCost) !== Number(r.currentPatientTotalCost);
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-1" data-testid={`correction-${r.id}-current-case`}>
      <p className="font-medium text-muted-foreground text-xs">القسمُ الآن (كما هو)</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>تكلفة القسم: <b className="font-mono">{money(r.currentCaseCost)}</b></span>
        <span>إجمالي حساب المريض: <b className="font-mono">{money(r.currentPatientTotalCost)}</b></span>
      </div>
      {changed && (
        <p className="text-amber-800" data-testid={`correction-${r.id}-case-changed`}>
          تغيّرت التكلفة أو الإجمالي منذ الطلب — الاعتمادُ يُردّ، فارفضه ويقدّم الموظّفُ طلباً جديداً.
        </p>
      )}
    </div>
  );
}

/**
 * **الدفعةُ التي يُطلب حذفُها** (§4.hh) — كما كانت لحظةَ الطلب (اللقطة)، حقلاً حقلاً، فيرى المسؤولُ ما يذهب قبل أن يعتمد.
 */
function DeletedPaymentSnapshot({ r }: { r: CorrectionRow }) {
  const b = r.beforeSnapshot ?? {};
  return (
    <div className="space-y-1.5 rounded-md border border-red-200 bg-red-50/50 px-3 py-2" data-testid={`correction-${r.id}-delete`}>
      <p className="font-medium text-red-800 text-xs">الدفعةُ التي تُحذف (كما كانت لحظةَ الطلب)</p>
      {deleteSessionsWarning(b as any) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 leading-6" data-testid={`correction-${r.id}-delete-sessions-warning`}>
          {deleteSessionsWarning(b as any)}
        </div>
      )}
      {FIELD_ORDER.filter((k) => k !== "isFreeSessions" || Boolean((b as any).isFreeSessions)).map((key) => (
        <div key={key} className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{FIELD_LABELS[key] ?? key}:</span>
          <ValueTransition testId={`correction-${r.id}-delete-${key}`}
            from={formatFieldValue(key, (b as any)[key])} to="تُحذف" />
        </div>
      ))}
    </div>
  );
}

export function CorrectionCard({
  r, approveDisabled, rejectDisabled, onApprove, onReject, readOnly = false,
}: {
  r: CorrectionRow;
  approveDisabled: boolean;
  rejectDisabled: boolean;
  onApprove: () => void;
  onReject: () => void;
  /** «طلباتي» (§4.hh): الطالبُ يقرأ طلبه وحالَه بلا أزرار قرار. */
  readOnly?: boolean;
}) {
  const caseCost = isCaseCostRequest(r);
  const manager = isManagerRequest(r);
  const patchKeys = r.requestedPatch && !caseCost && !manager
    ? FIELD_ORDER.filter((k) => Object.prototype.hasOwnProperty.call(r.requestedPatch as object, k))
    : [];

  return (
    <Card data-testid={`correction-row-${r.id}`}>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex flex-wrap items-center gap-2">
          <span data-testid={`correction-${r.id}-patient-name`}>{r.patientName ?? "—"}</span>
          {r.patientCode && (
            <span className="text-xs font-mono text-muted-foreground"
              data-testid={`correction-${r.id}-patient-code`}>{r.patientCode}</span>
          )}
          {r.branchName && (
            <BranchChip name={r.branchName} testId={`correction-${r.id}-branch`} />
          )}
          <span className="text-xs font-mono text-muted-foreground" data-testid={`correction-${r.id}-number`}>#{r.id}</span>
          {manager ? (
            <Badge className="bg-amber-100 text-amber-900 hover:bg-amber-100 gap-1" data-testid={`correction-${r.id}-kind-${r.targetType}`}>
              <Pencil className="w-3 h-3" /> {MANAGER_APPROVAL_TITLES[r.targetType as keyof typeof MANAGER_APPROVAL_TITLES]}
            </Badge>
          ) : caseCost ? (
            <Badge className="bg-violet-100 text-violet-800 hover:bg-violet-100 gap-1" data-testid={`correction-${r.id}-kind-case-cost`}>
              <Pencil className="w-3 h-3" /> طلبُ تعديل تكلفة قسم
            </Badge>
          ) : r.action === "delete" ? (
            <Badge className="bg-red-100 text-red-800 hover:bg-red-100 gap-1">
              <Trash2 className="w-3 h-3" /> طلبُ حذف دفعة
            </Badge>
          ) : (
            <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100 gap-1">
              <Pencil className="w-3 h-3" /> طلبُ تعديل دفعة
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
          <span>طلبها: <b className="text-foreground">{r.requestedByName ?? "—"}</b>
            {r.requestedRole && (
              <span> ({REQUESTER_ROLE_LABELS[r.requestedRole] ?? r.requestedRole})</span>
            )}
          </span>
          <span data-testid={`correction-${r.id}-requested-at`}>{fmt(r.requestedAt)}</span>
        </div>

        <p className="bg-muted/40 rounded-md px-3 py-2" dir="auto" style={{ unicodeBidi: "plaintext" }}
          data-testid={`correction-${r.id}-reason`}>
          <span className="text-muted-foreground">السبب: </span>{r.reason}
        </p>

        {r.action === "delete" && !caseCost && !manager && <DeletedPaymentSnapshot r={r} />}

        {manager && <ManagerRequestPatch r={r} readOnly={readOnly} />}

        {caseCost && <CaseCostPatch r={r} />}

        {r.action === "update" && patchKeys.length > 0 && (
          <div className="space-y-1.5" data-testid={`correction-${r.id}-patch`}>
            <p className="font-medium text-muted-foreground text-xs">التغييرُ المطلوب</p>
            {patchKeys.map((key) => (
              <div key={key} className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{FIELD_LABELS[key] ?? key}:</span>
                <ValueTransition
                  testId={`correction-${r.id}-field-${key}`}
                  from={formatFieldValue(key, r.beforeSnapshot?.[key])}
                  to={formatFieldValue(key, (r.requestedPatch as any)?.[key])}
                />
              </div>
            ))}
          </div>
        )}

        {r.status === "pending" && !readOnly && !manager && (caseCost ? <CurrentCaseSummary r={r} /> : <CurrentPaymentSummary r={r} />)}

        {readOnly && r.status === "pending" ? (
          <div className="rounded-md border border-amber-300 bg-amber-50/70 px-3 py-2 text-sm text-amber-900"
            data-testid={`correction-${r.id}-awaiting`}>
            {manager ? "بانتظار اعتماد المسؤول — لم يُنفَّذ شيءٌ بعد."
              : caseCost ? "بانتظار اعتماد المسؤول — لم تتغيّر التكلفة بعد." : "بانتظار اعتماد المسؤول — لم تتغيّر الدفعة بعد."}
          </div>
        ) : r.status !== "pending" ? (
          <div className={`rounded-md border px-3 py-2 text-sm space-y-0.5 ${r.status === "approved" ? "border-emerald-300 bg-emerald-50/60" : "border-red-300 bg-red-50/60"}`}
            data-testid={`correction-${r.id}-decision`}>
            <p className="font-medium">
              {manager
                ? (r.status === "approved" ? "اعتُمد ونُفِّذ" : "رُفض — لم يتغيّر شيء")
                : caseCost
                ? (r.status === "approved" ? "اعتُمد وطُبِّق على تكلفة القسم" : "رُفض — لم تتغيّر التكلفة")
                : (r.status === "approved" ? "اعتُمد وطُبِّق على الدفعة" : "رُفض — لم تتغيّر الدفعة")}
            </p>
            <p className="text-muted-foreground">
              بقرار <b className="text-foreground">{r.decidedByName ?? "—"}</b> · {fmt(r.decidedAt)}
            </p>
            {r.decisionNote && (
              <p dir="auto" style={{ unicodeBidi: "plaintext" }}>
                <span className="text-muted-foreground">الملاحظة: </span>{r.decisionNote}
              </p>
            )}
          </div>
        ) : (
        <div className="flex items-center gap-2 pt-1">
          <Button
            size="sm"
            className="gap-1 bg-emerald-600 hover:bg-emerald-700"
            disabled={approveDisabled}
            onClick={onApprove}
            data-testid={`correction-${r.id}-approve`}
          >
            <Check className="w-4 h-4" /> اعتماد
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="gap-1 text-red-700 border-red-300 hover:bg-red-50"
            disabled={rejectDisabled}
            onClick={onReject}
            data-testid={`correction-${r.id}-reject`}
          >
            <X className="w-4 h-4" /> رفض
          </Button>
        </div>
        )}
      </CardContent>
    </Card>
  );
}

//  ══ **تاريخُ ما حدث** (قرارُ المالك ٢٠٢٦-١٠-٠٧، §4.ci) ══ الصفحةُ كانت المعلَّقَ وحده — والخادمُ يقبل الثلاثة منذ البداية.
//  فصار المعتمَدُ والمرفوضُ يُقرآن بقرارهما (مَن ومتى ولماذا)، بلا أزرار.
type CorrectionStatus = "pending" | "approved" | "rejected";
const STATUS_FILTERS: Array<{ key: CorrectionStatus; label: string }> = [
  { key: "pending", label: "بانتظار قرارك" },
  { key: "approved", label: "معتمَدة" },
  { key: "rejected", label: "مرفوضة" },
];

/** أيّ قرارٍ يُطلَب تأكيدُه الآن — الصفُّ ونوعُ القرار معاً. */
type PendingDecision = { row: CorrectionRow; kind: "approve" | "reject" };

export default function PaymentCorrections() {
  const session = useBranchSession();
  const isAdmin = Boolean((session as any)?.isAdmin);
  const { toast } = useToast();
  const qc = useQueryClient();

  const [confirm, setConfirm] = useState<PendingDecision | null>(null);
  const [status, setStatus] = useState<CorrectionStatus>("pending");
  const [note, setNote] = useState("");

  const { data, isLoading, isError, error } = useQuery<CorrectionRow[]>({
    queryKey: ["/api/admin/payment-corrections", status],
    enabled: isAdmin,
    queryFn: async () => {
      const res = await fetch(`/api/admin/payment-corrections?status=${status}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as any));
        throw new Error(body?.message || "تعذّر جلب طلبات تصحيح الدفعات");
      }
      return res.json();
    },
  });
  const rows = data ?? [];

  // ══ الاعتماد/الرفض — عميلٌ رقيقٌ فوق البابين القائمين ═══════════════════
  // نداءٌ واحدٌ يخدم الاثنين معاً (`kind` يختار المسار)، فلا منطقَ مكرَّراً.
  const decide = useMutation({
    mutationFn: async (
      v: { id: number; kind: "approve" | "reject"; decisionNote: string; patientId: number; caseCost?: boolean; manager?: boolean; oldCaseCost?: OldCaseCostInput },
    ) => {
      const res = await fetch(`/api/admin/payment-corrections/${v.id}/${v.kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          decisionNote: v.decisionNote.trim() || null,
          ...(v.kind === "approve" ? { oldCaseCost: v.oldCaseCost ?? "ask" } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({} as any));
        throw errorFromBody(body, v.kind === "approve" ? "تعذّر اعتماد الطلب" : "تعذّر رفض الطلب");
      }
      return res.json();
    },
    // بلا إزالةٍ تفاؤلية للصفّ: النجاحُ يُبطل القائمةَ والعدّادَ معاً فيُعاد
    // الجلبُ من القاعدة — لا حذفَ محلياً يفترض ما سيرجعه الخادم.
    onSuccess: (_data, v) => {
      oldCost.clear();
      qc.invalidateQueries({ queryKey: ["/api/admin/payment-corrections", "pending"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/payment-corrections", "pending-count"] });
      //  والقرارُ يدخل التاريخ — فيُحدَّث تبويبه.
      qc.invalidateQueries({ queryKey: ["/api/admin/payment-corrections", v.kind === "approve" ? "approved" : "rejected"] });
      //  ══ **الاعتمادُ يُطبِّق التصحيحَ فعلاً على الدفعة — الرفضُ لا يمسّها**
      //  (تحكّمُ الذاكرة، 2026-08-30) ═══════════════════════════════════════
      //  الرفضُ لا يُدَّعى أنه غيّر مالاً: لا إبطالَ لصفحة المريض أو السجلّ
      //  إلّا حين وقع تغييرٌ حقيقيّ — وهو الاعتمادُ وحده.
      if (v.kind === "approve") {
        invalidatePatientData(qc, v.patientId);
      }
      toast({
        title: v.kind === "approve" ? "تمّ اعتماد الطلب" : "تمّ رفض الطلب",
        description: v.manager
          ? (v.kind === "approve" ? "نُفِّذ ما طلبه مديرُ الفرع." : "لم يتغيّر شيء — أُغلق الطلبُ دون تنفيذه.")
          : v.caseCost
          ? (v.kind === "approve"
            ? "طُبِّقت التكلفةُ الجديدة على القسم، وتحرّك إجماليُّ حساب المريض بالفرق."
            : "لم تتغيّر تكلفةُ القسم — أُغلق الطلبُ دون تنفيذه.")
          : (v.kind === "approve"
            ? "طُبِّق التصحيحُ على الدفعة، وقُيِّد أثرُها المحاسبيّ."
            : "لم يتغيّر شيءٌ في الدفعة — أُغلق الطلبُ دون تنفيذه."),
      });
    },
    // تعارضٌ (٤٠٩ — تغيّرت بياناتُ الدفعة أو حالةُ الطلب منذ الفتح) أو أيُّ
    // فشلٍ آخر: الصفُّ يبقى ظاهراً (بلا حذفٍ تفاؤليّ أصلاً)، والقائمةُ
    // تُحدَّث من القاعدة فوراً كي لا يبقى معروضاً بحالةٍ تجاوزها الواقع.
    onError: (err: any, v) => {
      //  سؤالُ «كلفة القسم القديم» (§4.kl) ليس فشلاً — لم يُعتمد شيءٌ بعد، والجوابُ يعيد الاعتماد.
      if (oldCost.caught(err, v)) return;
      qc.invalidateQueries({ queryKey: ["/api/admin/payment-corrections", "pending"] });
      toast({
        title: v.kind === "approve" ? "تعذّر اعتماد الطلب" : "تعذّر رفض الطلب",
        description: err?.message || "حاول مرة أخرى",
        variant: "destructive",
      });
    },
    onSettled: () => {
      setConfirm(null);
      setNote("");
    },
  });

  const oldCost = useOldCaseCost<Parameters<typeof decide.mutate>[0]>(
    (v, oldCaseCost) => decide.mutate({ ...v, oldCaseCost }), decide.isPending);

  if (!isAdmin) {
    return (
      <div className="" dir="rtl">
        <Card><CardContent className="py-10 text-center space-y-2">
          <ShieldAlert className="w-8 h-8 mx-auto text-muted-foreground" />
          <p className="text-sm text-muted-foreground" data-testid="text-corrections-forbidden">
            طلباتُ التصحيح للمسؤول العام فقط.
          </p>
        </CardContent></Card>
      </div>
    );
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex items-center gap-2">
        <Banknote className="w-6 h-6 text-primary" />
        <h1 className="text-xl font-bold text-primary">طلباتُ التصحيح</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        ما طلب موظّفٌ غيرُ المسؤول العام تصحيحَه، وينتظر قرارك: الدفعات أوّلاً، ثمّ المصاريف وسطور دفتر القاصة.
      </p>

      <div className="flex flex-wrap gap-2">
        {STATUS_FILTERS.map((f) => (
          <Button key={f.key} size="sm" variant={status === f.key ? "default" : "outline"}
            onClick={() => setStatus(f.key)} data-testid={`corrections-filter-${f.key}`}>
            {f.label}
          </Button>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <h2 className="text-lg font-bold">تصحيح الدفعات وتكلفة الأقسام</h2>
        {status === "pending" && rows.length > 0 && (
          <Badge className="bg-primary/10 text-primary hover:bg-primary/10" data-testid="corrections-count">
            {rows.length}
          </Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        تعديلٌ أو حذفٌ لدفعة قدّمه موظّفٌ غيرُ المسؤول العام، وينتظر قرارك:
        المبلغ · التاريخ الماليّ · نوع العلاج · الجلسات المجانية — ومن أشعلتَ له
        «طلب تصحيح المدفوعات وتكلفة الأقسام» الملاحظةُ وعددُ الجلسات أيضاً، وتكلفةُ القسم
        من قلم «التكلفة». لكلّ طلبٍ قيمتُه قبل وبعد. الاعتمادُ يُطبِّق التغييرَ فوراً
        (على الدفعة بقيدها، أو على تكلفة القسم وإجماليّ المريض)؛ والرفضُ يُغلق الطلبَ بلا أثرٍ مالي. وفيه طلباتُ مدير الفرع: «تصحيح سعر البيع» و«تصحيح / إلغاء العملية» — تُنفَّذ عند اعتمادك كما لو نفّذتَها أنت.
      </p>

      {isLoading ? (
        <Card><CardContent className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-primary" data-testid="corrections-loading" />
        </CardContent></Card>
      ) : isError ? (
        <Card><CardContent className="py-10 text-center space-y-2">
          <AlertCircle className="w-8 h-8 mx-auto text-destructive" />
          <p className="text-sm text-destructive" data-testid="text-corrections-error">
            {(error as Error)?.message || "تعذّر جلب طلبات تصحيح الدفعات"}
          </p>
        </CardContent></Card>
      ) : rows.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground"
          data-testid="text-corrections-empty">
          {status === "pending" ? "لا توجد طلباتُ تصحيحٍ معلَّقة حالياً." : "لا توجد طلباتٌ بهذه الحالة."}
        </CardContent></Card>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <CorrectionCard
              key={r.id}
              r={r}
              approveDisabled={!(isManagerRequest(r) || (isCaseCostRequest(r) ? r.currentCaseExists : r.currentPaymentExists)) || (decide.isPending && decide.variables?.id === r.id)}
              rejectDisabled={decide.isPending && decide.variables?.id === r.id}
              onApprove={() => { setNote(""); setConfirm({ row: r, kind: "approve" }); }}
              onReject={() => { setNote(""); setConfirm({ row: r, kind: "reject" }); }}
            />
          ))}
        </div>
      )}

      {/*  أوامرُ المشرف العام للعلاج الطبيعي (§4.kk) — بالفلتر نفسِه، وقرارُها للمسؤول وحده. */}
      <SupervisorRequestsSection status={status} />

      {/*  طلباتُ «إعادة قالب» (§4.jq) — بالفلتر نفسِه. */}
      <SocketRemakesSection status={status} />

      {/*  طلباتُ سقف المتأخرين: إسنادُ خبيرٍ فوق الخمسة واستثناءُ حالةٍ من العدّاد (§4.jt). */}
      <LateCapSection status={status} />

      {/*  طلباتُ الخبراء لإلغاء أوامر التصنيع (§4.gd التكملة) — المعلَّقةُ وحدها؛ والقرارُ في صفحة الأمر. */}
      {status === "pending" && isAdmin && <OrderCancelRequestsSection />}

      {/*  القسمُ الثاني: المصاريف وسطورُ الدفتر — بالفلتر نفسِه (§4.ce التكملة). */}
      <MoneyCorrectionsSection status={status} />

      {/*  القسمُ الثالث: طلباتُ السحب من القاصتين — بالفلتر نفسِه (§4.fy). */}
      <ReserveWithdrawalsSection status={status} />
      <RefundsSection status={status} />
      <HospitalDeliveriesSection status={status} />

      {/*  ما تحوّل إلى مدراء الفروع بعد المهلة ومَن قرّره، وإعداداتُ المهلة لكلّ فرع (§4.jy). */}
      <OwnerEscalationsSection />

      {/* ══ حوارُ التأكيد — مشتركٌ للاعتماد والرفض معاً ═══════════════════
          مغلَقٌ افتراضاً (`open={!!confirm}`)، فتحُه من زرّ الصفّ لا من
          `AlertDialogTrigger` — الحوارُ واحدٌ لكلّ الصفوف لا نسخةً بكلّ
          بطاقة. */}
      <AlertDialog open={!!confirm} onOpenChange={(open) => { if (!open) { setConfirm(null); setNote(""); } }}>
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle data-testid="text-decision-dialog-title">
              {confirm?.kind === "approve"
                ? (isManagerRequest(confirm.row) ? `اعتماد ${MANAGER_APPROVAL_TITLES[confirm.row.targetType as keyof typeof MANAGER_APPROVAL_TITLES].replace("طلبُ ", "")}؟`
                  : isCaseCostRequest(confirm.row) ? "اعتماد تعديل تكلفة القسم؟"
                  : confirm.row.action === "delete" ? "اعتماد حذف الدفعة؟" : "اعتماد تعديل الدفعة؟")
                : "رفض طلب التصحيح؟"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "approve"
                ? (isManagerRequest(confirm.row)
                  ? "سيُنفَّذ ما طلبه مديرُ الفرع الآن كما لو نفّذتَه أنت من نافذته، بقيوده المالية. وإن تغيّر شيءٌ في العملية بعد الطلب يُردّ الاعتماد ولا يُنفَّذ شيء."
                  : isCaseCostRequest(confirm.row)
                  ? "ستُكتب التكلفةُ الجديدة على القسم فوراً كما يكتبها قلمُك، ويتحرّك إجماليُّ حساب المريض بالفرق ويُقيَّد."
                  : confirm.row.action === "delete"
                  ? "سيُحذَف صفّ الدفعة نهائياً ويُعكَس قيدُها المحاسبي فوراً — هذا الإجراء لا رجعة فيه."
                  : "سيُطبَّق التغييرُ المطلوب على الدفعة فوراً، ويُعاد بناء قيدها المحاسبي إن لزم.")
                : (confirm && isManagerRequest(confirm.row)
                  ? "لن يتغيّر شيء — يُغلَق الطلبُ دون تنفيذه، ويبقى بإمكان مقدّمه إرسالَ طلبٍ آخر."
                  : confirm && isCaseCostRequest(confirm.row)
                  ? "لن تتغيّر تكلفةُ القسم — يُغلَق الطلبُ دون تنفيذه، ويبقى بإمكان مقدّمه إرسالَ طلبٍ آخر."
                  : "لن يتغيّر شيءٌ في الدفعة — يُغلَق الطلبُ دون تنفيذه، ويبقى بإمكان مقدّمه إرسالَ طلبٍ آخر.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirm?.kind === "approve" && confirm.row.action === "delete" && !isManagerRequest(confirm.row) && !isCaseCostRequest(confirm.row)
            && deleteSessionsWarning(confirm.row.beforeSnapshot as any) && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 leading-6" data-testid="decision-delete-sessions-warning">
              {deleteSessionsWarning(confirm.row.beforeSnapshot as any)}
            </div>
          )}
          <div className="space-y-2 py-2">
            <label className="text-sm font-medium">ملاحظة (اختياري)</label>
            <Textarea
              className="text-right"
              placeholder="اكتب ملاحظةً عن القرار إن أردت"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-testid="input-decision-note"
            />
          </div>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirm) return;
                decide.mutate({
                  id: confirm.row.id, kind: confirm.kind, decisionNote: note,
                  patientId: confirm.row.patientId, caseCost: isCaseCostRequest(confirm.row), manager: isManagerRequest(confirm.row),
                });
              }}
              className={confirm?.kind === "approve" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}
              disabled={decide.isPending}
              data-testid="confirm-decision"
            >
              {decide.isPending
                ? "جارٍ الحفظ..."
                : (confirm?.kind === "approve" ? "نعم، اعتمد" : "نعم، ارفض")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {oldCost.dialog}
    </div>
  );
}
