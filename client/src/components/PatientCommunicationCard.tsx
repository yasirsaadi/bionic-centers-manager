// «تواصل المريض» — **واتساب وحده** (§4.jm).
//
// ══ تلغرامُ المرضى تقاعد نهائياً (قرارُ المالك ٢٠٢٦-١٢-٠٩) ══════════════════════
// لا قسمَ تلغرام ولا رمزَ QR ولا «فك الربط» ولا «بطاقة المريض» بعد اليوم: الخادمُ لا يُصدر رابطاً ولا يرسل شيئاً (§4.jm)،
// فإظهارُها كان سيعد المريضَ بما لا يقع. **والسجلُّ باقٍ**: جهاتُ تلغرام القديمة في القاعدة كما هي، لا تُحذف ولا تُمسّ.
//
// ══ واتساب ═══════════════════════════════════════════════════════════════
// سطرُ حالةٍ يُقرأ لا يُدار: الموافقةُ رايةٌ في الملفّ (`whatsapp_notifications_enabled`) والرقمُ الرقمُ المسجَّل — كما كانا.
// **وما لم يُفعَّل واتساب** (موافقةُ Meta وتجربةٌ ناجحة ومفتاحُ المالك — `/api/patient-whatsapp/live`) يقول السطرُ ذلك صراحةً:
// «لم يُفعّل بعد»، فلا يظنّ الموظّفُ أنّ المريضَ تصله رسائل.

import { useQuery } from "@tanstack/react-query";
import { BellOff, Check, Clock, MessageCircle } from "lucide-react";
import { Card } from "@/components/ui/card";

export interface PatientCommunicationCardProps {
  patientId: number;
  /** `patients.whatsapp_notifications_enabled` كما يصل مع صفّ المريض. */
  enabled?: boolean | null;
  /** هل للملفّ رقمٌ مطبَّع صالح؟ بدونه لا وجهةَ مهما رُفعت الراية. */
  hasPhone?: boolean;
  /** كان لمفتاح «بطاقة المريض» في تلغرام — باقٍ في الواجهة كي لا يتغيّر المستدعي، ولا يُستعمل. */
  isAdmin?: boolean;
}

export default function PatientCommunicationCard({ enabled, hasPhone = true }: PatientCommunicationCardProps) {
  const consent = enabled === true && hasPhone;
  //  **الافتراضُ «لم يُفعّل»** — قبل الجواب وعند الخطأ: لا نَعِد بما لم يثبت.
  const live = useQuery<{ live: boolean }>({ queryKey: ["/api/patient-whatsapp/live"], staleTime: 5 * 60_000, retry: false });
  const isLive = live.data?.live === true;

  return (
    <Card className="p-4 rounded-2xl shadow-sm border-border/60 bg-slate-50/50 space-y-2" data-testid="card-communication">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h3 className="font-bold text-base flex items-center gap-2 text-sky-700">
          <MessageCircle className="w-4 h-4" />
          إشعارات المريض — واتساب
        </h3>
        {!isLive && (
          <span className="text-xs font-semibold rounded-full px-2.5 py-1 bg-amber-100 text-amber-800 flex items-center gap-1"
            data-testid="text-whatsapp-not-activated">
            <Clock className="w-3.5 h-3.5" />
            لم يُفعّل بعد
          </span>
        )}
      </div>
      {consent ? (
        <p className="text-sm text-emerald-700 flex items-center gap-1.5" data-testid="text-whatsapp-enabled">
          <Check className="w-4 h-4 shrink-0" />
          {isLive ? "الإشعارات مفعلة على الرقم المسجل" : "المريض موافق على الرقم المسجل — تبدأ الرسائل حين يُفعَّل واتساب"}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground flex items-center gap-1.5" data-testid="text-whatsapp-disabled">
          <BellOff className="w-4 h-4 shrink-0" />
          {hasPhone ? "الإشعارات متوقفة" : "لا يوجد رقم صالح"}
        </p>
      )}
      {!isLive && (
        <p className="text-xs text-muted-foreground" data-testid="text-whatsapp-pending-note">
          بانتظار موافقة ميتا على حساب المركز والقالبين — لا تصل المريضَ رسالةٌ حتى ذلك الحين.
        </p>
      )}
    </Card>
  );
}
