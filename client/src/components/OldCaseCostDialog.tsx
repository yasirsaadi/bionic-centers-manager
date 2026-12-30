import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  OLD_CASE_COST_QUESTION, oldCaseCostOptionText, oldCaseCostQuestionText, oldCaseCostStamp,
  type OldCaseCostInput, type OldCaseCostQuestion,
} from "@shared/old_case_cost";
import { caseCostCaseLabel } from "@shared/payment_correction_access";

//  ══ كلفةُ القسم القديم بعد نقل دفعةٍ منه (§4.kl — طلبُ المالك ٢٠٢٦-١٢-٣٠) ═══
//  الخادمُ يردّ النقلَ بـ٤٠٩ وأرقامِه قبل أن يُحفظ شيء، والجوابُ يعيد الطلبَ نفسَه ومعه القرار. و«رجوع» لا يحفظ شيئاً.

/** خطأُ السؤال — يُرمى من الطلب فلا يُعرض «فشلاً». */
export class OldCaseCostError extends Error {
  constructor(message: string, public question: OldCaseCostQuestion) { super(message); }
}

/** ردُّ فشلٍ يحمل السؤال ⟵ خطأُ السؤال، وغيرُه خطأٌ بنصّه. */
export function errorFromBody(body: any, fallback: string): Error {
  const message = body?.message || fallback;
  return body?.code === OLD_CASE_COST_QUESTION && body?.question ? new OldCaseCostError(message, body.question) : new Error(message);
}

export function OldCaseCostDialog({ question, busy, onAnswer, onClose }: {
  question: OldCaseCostQuestion | null; busy?: boolean; onAnswer: (a: OldCaseCostInput) => void; onClose: () => void;
}) {
  return (
    <AlertDialog open={!!question} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <AlertDialogContent dir="rtl" className="border-2 border-amber-400 max-h-[90dvh] overflow-y-auto" data-testid="old-case-cost-dialog">
        {question && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2 text-lg text-amber-800 text-right">
                <AlertTriangle className="w-6 h-6 shrink-0" /> ماذا أفعل بكلفة قسم {caseCostCaseLabel(question.caseType)}؟
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="text-base leading-7 text-slate-800 text-right space-y-1">
                  <p data-testid="old-case-cost-text">{oldCaseCostQuestionText(question)}</p>
                  {question.visits > 0 && <p className="text-sm text-amber-800">في هذا القسم زياراتٌ مسجّلة: {question.visits} — تأكّد أنّ خدمتَه لم تُؤخذ فعلاً قبل إنقاص كلفته.</p>}
                  {question.blocked && <p className="text-sm text-red-700" data-testid="old-case-cost-blocked">لا تُعدَّل كلفتُه من هنا: {question.blocked}</p>}
                  <p className="text-sm text-muted-foreground">لم يُحفظ شيءٌ بعد.</p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2">
              {question.options.map((o, i) => {
                const text = oldCaseCostOptionText(question, o);
                return (
                  <Button key={o.action} type="button" variant={i === 0 && o.action !== "keep" ? "default" : "outline"} disabled={busy}
                    className="w-full h-auto min-h-11 flex-col items-start whitespace-normal text-right gap-0.5 py-2"
                    data-testid={`old-case-cost-${o.action}`} onClick={() => onAnswer({ action: o.action, cost: o.cost, seen: oldCaseCostStamp(question) })}>
                    <span className="font-bold">{text.title}</span>
                    <span className="text-xs font-normal opacity-90">{text.hint}</span>
                  </Button>
                );
              })}
            </div>
            <AlertDialogFooter className="sm:justify-start">
              <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onClose} data-testid="old-case-cost-back">
                {busy && <Loader2 className="w-4 h-4 animate-spin ml-1" />} رجوع بلا حفظ
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** `const oldCost = useOldCaseCost<Vars>((v, a) => m.mutate({ ...v, oldCaseCost: a }))` — و`if (oldCost.caught(e, v)) return;` في `onError`. */
export function useOldCaseCost<V>(resend: (vars: V, answer: OldCaseCostInput) => void, busy?: boolean) {
  const [asked, setAsked] = useState<{ question: OldCaseCostQuestion; vars: V } | null>(null);
  return {
    caught: (e: unknown, vars: V): boolean => {
      if (!(e instanceof OldCaseCostError)) { setAsked(null); return false; }
      setAsked({ question: e.question, vars });
      return true;
    },
    clear: () => setAsked(null),
    dialog: <OldCaseCostDialog question={asked?.question ?? null} busy={busy}
      onClose={() => setAsked(null)} onAnswer={(a) => { if (asked) resend(asked.vars, a); }} />,
  };
}
