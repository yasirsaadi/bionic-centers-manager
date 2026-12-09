// «واتساب المرضى» في الإعدادات (§4.jm) — القناةُ الوحيدة لإشعارات المرضى بعد تقاعد تلغرامهم.
// يقول ما ينقص قبل التفعيل بترتيبه، ويرسل **تجربةً واحدة إلى رقم المالك** (من Render — لا يُكتب هنا) بعد موافقة ميتا.
// لا توكنَ ولا رقمَ كاملاً هنا: الإعدادُ كلُّه في Render، والشاشةُ تقرأ الحالة وحدها.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Loader2, MessageCircle, Send, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

interface GateState {
  live: boolean;
  configured: boolean;
  templates: Record<"welcome" | "update", { configured: boolean; matchesExpected: boolean }>;
  expectedTemplates: Record<"welcome" | "update", string>;
  testRecipient: string | null;
  testOkAt: string | null;
  switchOn: boolean;
  missingAr: string[];
}

function Row({ ok, label, testId }: { ok: boolean; label: string; testId: string }) {
  return (
    <li className="flex items-center gap-2 text-sm" data-testid={testId}>
      {ok ? <Check className="w-4 h-4 text-emerald-600 shrink-0" /> : <X className="w-4 h-4 text-slate-400 shrink-0" />}
      <span className={ok ? "" : "text-muted-foreground"}>{label}</span>
    </li>
  );
}

export function PatientWhatsappSettingsCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = ["/api/admin/patient-whatsapp/status"];
  const { data } = useQuery<GateState>({ queryKey: key, retry: false });

  const test = useMutation({
    mutationFn: async (kind: "welcome" | "update") => {
      const res = await fetch("/api/admin/patient-whatsapp/test-send", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || "تعذّرت التجربة");
      return body;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key });
      toast({ title: "أُرسلت التجربة", description: "تأكّد أنها وصلت هاتفك قبل تشغيل المفتاح في Render." });
    },
    onError: (e: Error) => toast({ title: "لم تُرسل التجربة", description: e.message, variant: "destructive" }),
  });

  const canTest = Boolean(data?.configured && data.testRecipient);
  const fmt = (iso: string) => new Date(iso).toLocaleString("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", dateStyle: "medium", timeStyle: "short" });

  return (
    <Card className="p-6" data-testid="card-patient-whatsapp">
      <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
        <div className="flex items-center gap-2">
          <MessageCircle className="w-5 h-5 text-emerald-600" />
          <h3 className="font-semibold">واتساب المرضى — إشعارات المرضى</h3>
        </div>
        {data?.live ? (
          <span className="text-xs font-semibold rounded-full px-2.5 py-1 bg-emerald-100 text-emerald-800" data-testid="text-wa-live">مفعّل</span>
        ) : (
          <span className="text-xs font-semibold rounded-full px-2.5 py-1 bg-amber-100 text-amber-800 flex items-center gap-1" data-testid="text-wa-not-live">
            <Clock className="w-3.5 h-3.5" /> لم يُفعّل بعد
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground mb-3">
        القناة الوحيدة لإشعارات المرضى (الترحيب وتحديثات التصنيع). تلغرام المرضى أُوقف نهائياً. لا تصل أيَّ مريضٍ رسالةٌ قبل موافقة ميتا
        وتجربةٍ واحدة ناجحة إلى رقمك ثمّ تشغيل المفتاح في Render.
      </p>
      {data && (
        <>
          <ul className="space-y-1.5 mb-3">
            <Row ok={data.configured} label="موافقة ميتا وإعداد الحساب في Render" testId="wa-step-configured" />
            <Row ok={data.templates.welcome.configured && data.templates.update.configured}
              label={`اسما القالبين (${data.expectedTemplates.welcome} و ${data.expectedTemplates.update})`} testId="wa-step-templates" />
            <Row ok={Boolean(data.testRecipient)} label={data.testRecipient ? `رقم التجربة: ${data.testRecipient}` : "رقم التجربة الذي توافق عليه"} testId="wa-step-recipient" />
            <Row ok={Boolean(data.testOkAt)} label={data.testOkAt ? `تجربة ناجحة: ${fmt(data.testOkAt)}` : "تجربة واحدة ناجحة"} testId="wa-step-test" />
            <Row ok={data.switchOn} label="مفتاح التشغيل في Render (بعد نجاح التجربة)" testId="wa-step-switch" />
          </ul>
          {(data.templates.welcome.configured && !data.templates.welcome.matchesExpected) || (data.templates.update.configured && !data.templates.update.matchesExpected) ? (
            <p className="text-xs text-amber-800 mb-3" data-testid="wa-template-mismatch">تنبيه: اسم قالبٍ في Render يختلف عن الاسم المرسَل للمراجعة.</p>
          ) : null}
          <div className="flex gap-2 flex-wrap">
            {(["welcome", "update"] as const).map((kind) => (
              <Button key={kind} variant="outline" size="sm" className="gap-1.5" disabled={!canTest || test.isPending}
                onClick={() => { if (window.confirm(`إرسال تجربة واحدة (${kind === "welcome" ? "الترحيب" : "التحديث"}) إلى رقم التجربة ${data.testRecipient ?? ""}؟`)) test.mutate(kind); }}
                data-testid={`button-wa-test-${kind}`}>
                {test.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                تجربة {kind === "welcome" ? "الترحيب" : "التحديث"}
              </Button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
