import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { SAME_DAY_SAME_TYPE } from "@shared/same_day_session";
import { api, buildUrl } from "@shared/routes";
import { useToast } from "@/hooks/use-toast";
import { invalidatePatientData } from "@/lib/queryClient";
import { phoneConflictOf } from "@/lib/phone_conflict";
import { InsertPatient, InsertPayment, InsertVisit } from "@shared/schema";

function getBranchSession() {
  const stored = localStorage.getItem("branch_session");
  if (stored) {
    try {
      return JSON.parse(stored) as { branchId: number; branchName: string; isAdmin: boolean };
    } catch {
      return null;
    }
  }
  return null;
}

// Helper to calculate financials client-side for lists if needed, 
// though typically backend would aggregate this.
export type PatientWithDetails = {
  id: number;
  name: string;
  age: string;
  medicalCondition: string;
  totalCost: number;
  payments?: { amount: number }[];
  documents?: any[];
  // ... other fields
};

// GET /api/patients
export function usePatients() {
  return useQuery({
    queryKey: [api.patients.list.path],
    queryFn: async () => {
      const branchSession = getBranchSession();
      const res = await fetch(api.patients.list.path, { 
        credentials: "include",
        headers: branchSession ? { "X-Branch-Id": String(branchSession.branchId) } : {},
      });
      if (!res.ok) throw new Error("فشل في جلب بيانات المرضى");
      const patients = api.patients.list.responses[200].parse(await res.json());
      
      // Filter by branch on client side if not admin
      if (branchSession && !branchSession.isAdmin && branchSession.branchId > 0) {
        return patients.filter(p => p.branchId === branchSession.branchId);
      }
      return patients;
    },
  });
}

// GET /api/patients/:id
export function usePatient(id: number) {
  return useQuery({
    queryKey: [api.patients.get.path, id],
    queryFn: async () => {
      const url = buildUrl(api.patients.get.path, { id });
      const res = await fetch(url, { credentials: "include" });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("فشل في جلب تفاصيل المريض");
      return api.patients.get.responses[200].parse(await res.json());
    },
    enabled: !!id,
  });
}

// POST /api/patients
export function useCreatePatient() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (data: InsertPatient) => {
      const res = await fetch(api.patients.create.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      
      if (!res.ok) {
        const error = await res.json();
        //  **والجسمُ مع الخطأ** (§4.ef): ردُّ «الرقم مسجَّل لغيره» يحمل أسماءَ حامليه، فتسأل الصفحةُ لا تكتفي بالرسالة.
        throw Object.assign(new Error(error.message || "فشل في إضافة المريض"), { status: res.status, body: error });
      }
      return api.patients.create.responses[201].parse(await res.json());
    },
    //  ══ **السجلّ (`/api/patients/registry`) لم يكن يُبطَل** (تحكّمُ
    //  الذاكرة، 2026-08-30) ═════════════════════════════════════════════
    //  كان الإبطالُ يقتصر على `[api.patients.list.path]` — قائمةٌ قديمة
    //  لا تقرؤها شاشةُ السجلّ الفعلية. `invalidatePatientData` تغطّي
    //  المفتاحين معاً (والمريضَ الجديد لا صفحةَ له مفتوحةً بعد فلا حاجةَ
    //  لمعرّفه).
    onSuccess: (data) => {
      invalidatePatientData(queryClient, data?.id ?? null);
      toast({
        title: "تمت العملية بنجاح",
        description: "تم إضافة ملف المريض الجديد",
      });
    },
    onError: (error) => {
      //  الرقمُ المسجَّل لغيره تسأل عنه الصفحةُ بنافذتها (§4.ef) — لا توستَ خطأٍ فوقها.
      if (phoneConflictOf(error)) return;
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// POST /api/payments
export function useAddPayment() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (data: InsertPayment) => {
      const res = await fetch(api.payments.create.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => null);
        throw new Error(errorData?.message || "فشل في تسجيل الدفعة");
      }
      return api.payments.create.responses[201].parse(await res.json());
    },
    //  ══ **السجلّ لم يكن يُبطَل هنا أيضاً** — نفسُ عطب `useCreatePatient`
    //  أعلاه، على أهمّ نقطةٍ ماليّة في التطبيق. `/api/reports/daily`
    //  و`/api/reports/overall` مفتاحان مختلفان لا تعرفهما الدالّةُ
    //  المشتركة فيبقيان صريحين.
    onSuccess: (_, variables) => {
      invalidatePatientData(queryClient, variables.patientId);
      queryClient.invalidateQueries({ queryKey: ["/api/reports/daily"] });
      queryClient.invalidateQueries({ queryKey: ["/api/reports/overall"] });
      toast({
        title: "تم تسجيل الدفعة",
        description: "تم تحديث الرصيد المالي للمريض",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "تعذر تسجيل الدفعة",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// POST /api/documents (Upload)
export function useUploadDocument() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ patientId, formData }: { patientId: number, formData: FormData }) => {
      formData.append("patientId", patientId.toString());

      const res = await fetch(api.documents.create.path, {
        method: "POST",
        body: formData,
        credentials: "include",
      });

      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message || "فشل في رفع المستند");
      }
      return api.documents.create.responses[201].parse(await res.json());
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [api.patients.get.path, variables.patientId] });
      toast({
        title: "تم رفع المستند",
        description: "تمت إضافة الملف إلى سجل المريض",
      });
    },
    onError: (e: any) => {
      toast({ title: "تعذّر رفع المستند", description: String(e?.message ?? ""), variant: "destructive" });
    },
  });
}

// DELETE /api/documents/:id
export function useDeleteDocument() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ documentId, patientId }: { documentId: number; patientId: number }) => {
      const res = await fetch(`/api/documents/${documentId}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (!res.ok) throw new Error("فشل في حذف المستند");
      return { patientId };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: [api.patients.get.path, result.patientId] });
      toast({
        title: "تم حذف المستند",
        description: "تم حذف الملف من سجل المريض",
      });
    },
    onError: (error) => {
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// PUT /api/patients/:id
export function useUpdatePatient() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ id, data }: { id: number; data: Partial<InsertPatient> }) => {
      const res = await fetch(`/api/patients/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });

      if (!res.ok) {
        const error = await res.json();
        throw Object.assign(new Error(error.message || "فشل في تحديث بيانات المريض"), { status: res.status, body: error });
      }
      return res.json();
    },
    //  السجلّ (تحكّمُ الذاكرة، 2026-08-30): تعديلُ بياناتٍ ظاهرة في صفوف
    //  السجلّ (الاسمُ، الفرعُ، التصنيفُ) كان لا يُحدِّثه إلّا تحديثُ المتصفّح.
    onSuccess: (_, variables) => {
      invalidatePatientData(queryClient, variables.id);
      toast({
        title: "تم التحديث",
        description: "تم تحديث بيانات المريض بنجاح",
      });
    },
    onError: (error) => {
      //  الرقمُ المسجَّل لغيره تسأل عنه الصفحةُ بنافذتها (§4.ef) — لا توستَ خطأٍ فوقها.
      if (phoneConflictOf(error)) return;
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// POST /api/visits
export function useAddVisit() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (data: InsertVisit) => {
      const res = await fetch(api.visits.create.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });

      //  **والسببُ يُقال** — قاعدةُ التاريخ أو الصلاحية تُردّ برسالتها، لا «فشل» عامّاً.
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const err: any = new Error(body?.message || body?.error || "فشل في تسجيل الزيارة");
        //  §4.hr — «جلسةٌ من النوع نفسِه اليوم»: الشاشةُ تسأل «متأكّد؟» بنفسها (`SameDayConfirmDialog`) — فالرمزُ والجسمُ يُحملان.
        err.code = body?.code ?? null; err.body = body;
        throw err;
      }
      return api.visits.create.responses[201].parse(await res.json());
    },
    onError: (err: any) => {
      if (err?.code === SAME_DAY_SAME_TYPE) return;
      toast({ title: "لم تُسجَّل الزيارة", description: err?.message, variant: "destructive" });
    },
    //  السجلّ (تحكّمُ الذاكرة، 2026-08-30): تبويبُ التاريخ في سجلّ المرضى
    //  يقرأ زياراتِ اليوم — زيارةٌ جديدة لم تكن تُظهر مريضَها فيه حتى تحديثٍ يدويّ.
    onSuccess: (_, variables) => {
      invalidatePatientData(queryClient, variables.patientId);
      toast({
        title: "تم تسجيل الزيارة",
        description: "تمت إضافة الزيارة إلى سجل المريض",
      });
    },
  });
}

// PATCH /api/visits/:id (all users can edit)
export function useUpdateVisit() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ visitId, patientId, details, notes, treatmentType, cost, customDate }: { visitId: number; patientId: number; details: string; notes: string; treatmentType: string | null; cost: number | null; customDate?: string }) => {
      const res = await fetch(`/api/visits/${visitId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ details, notes, treatmentType, cost, customDate }),
        credentials: "include",
      });

      //  §4.iv التكملة ٢ — **والسببُ يُقال** كما في التسجيل (العلامةُ الطارئة، قاعدةُ التاريخ…) لا «فشل» عامّاً.
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const err: any = new Error(body?.message || body?.error || "فشل في تحديث الزيارة");
        err.code = body?.code ?? null;
        throw err;
      }
      return { patientId, visit: await res.json() };
    },
    //  السجلّ (تحكّمُ الذاكرة، 2026-08-30): نفسُ اعتماد تبويب التاريخ على
    //  الزيارات — تعديلُ تاريخ زيارةٍ يغيّر أيّ يومٍ يظهر المريضُ تحته.
    onSuccess: (result) => {
      invalidatePatientData(queryClient, result.patientId);
      toast({
        title: "تم التحديث",
        description: "تم تحديث تفاصيل الزيارة بنجاح",
      });
    },
    onError: (error) => {
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// DELETE /api/visits/:id — حذفٌ عمليّ صرف (تحكّمُ تصحيح الدفعات، القسم أ،
// 2026-08-29): يُخرج الزيارة من السجلّ التشغيلي فقط. الكلفةُ والدفعاتُ
// المرتبطة بها — إن وُجدتا — لا تتغيّران أبداً؛ تصحيحُ مبلغٍ حقيقي له
// بابُه المحميّ الآن: نافذةُ تعديل/حذف الدفعة.
export function useDeleteVisit() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ visitId, patientId }: { visitId: number; patientId: number }) => {
      const res = await fetch(`/api/visits/${visitId}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (res.status === 403) {
        throw new Error("فقط المسؤول يمكنه حذف الزيارات");
      }
      if (!res.ok) throw new Error("فشل في حذف الزيارة");
      return { patientId };
    },
    //  السجلّ (تحكّمُ الذاكرة، 2026-08-30): حذفُ زيارةٍ يخرج بها المريضُ من
    //  تبويب تاريخها في السجلّ — بلا هذا الإبطال يبقى ظاهراً تحته صامتاً.
    onSuccess: ({ patientId }) => {
      invalidatePatientData(queryClient, patientId);
      toast({
        title: "تم حذف الزيارة من السجل",
        description: "اختفت الزيارة من السجل التشغيلي فقط — الكلفة والدفعات المرتبطة بها لم تتغيّر",
      });
    },
    onError: (error) => {
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}

// DELETE /api/payments/:id — دائماً محميّ (تحكّمُ تصحيح الدفعات، القسم ب،
// 2026-08-29): حذفٌ حقيقيّ للمسؤول العامّ فقط؛ وكلُّ مَن سواه يملك صلاحية
// الحذف — مديرُ الفرع بمن فيه — يقدّم طلباً معلَّقاً (202) يعتمده المسؤولُ
// وحده. سببٌ غيرُ فارغ إلزاميّ في الحالتين.
export function useDeletePayment() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ paymentId, patientId, reason }: { paymentId: number; patientId: number; reason: string }) => {
      const res = await fetch(`/api/payments/${paymentId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
        credentials: "include",
      });

      if (res.status === 403) {
        throw new Error("ليس لديك صلاحية لحذف المدفوعات");
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        throw new Error(err?.message || "فشل في حذف الدفعة");
      }
      return { patientId, pending: res.status === 202 };
    },
    //  ══ **٢٠٢ لا يوهم بأنّ المال تغيّر** (تحكّمُ الذاكرة، 2026-08-30) ═════
    //  الفرعُ المعلَّق يبقى بلا أيّ إبطال — كان صحيحاً من قبل ويبقى كما هو:
    //  لا شيءَ تغيّر فعلياً حتى يعتمد المسؤولُ الطلب. أمّا الحذفُ الحقيقيّ
    //  (المسؤولُ مباشرةً) فكان يفوته السجلّ — نفسُ عطب بقيّة هذا الملفّ.
    onSuccess: ({ patientId, pending }) => {
      if (pending) {
        //  لم يُحذف شيء — وتغيّر وسمُ الصفّ («بانتظار اعتماد المسؤول»، §4.hh) وقائمةُ «طلباتي»: هذان وحدهما يُجلبان.
        queryClient.invalidateQueries({ queryKey: ["/api/patients/:id", patientId] });
        queryClient.invalidateQueries({ queryKey: ["/api/payment-corrections/mine"] });
        toast({
          title: "أُرسل طلبُ حذف الدفعة",
          description: "أُرسل الطلبُ إلى المسؤول العام للاعتماد — الدفعةُ لم تُحذف بعد",
        });
        return;
      }
      invalidatePatientData(queryClient, patientId);
      queryClient.invalidateQueries({ queryKey: ["/api/reports/daily"] });
      queryClient.invalidateQueries({ queryKey: ["/api/reports/overall"] });
      toast({
        title: "تم الحذف",
        description: "تم حذف الدفعة بنجاح",
      });
    },
    onError: (error) => {
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    },
  });
}
