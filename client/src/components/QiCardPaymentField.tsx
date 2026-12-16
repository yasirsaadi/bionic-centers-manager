// **الدفعُ بالكي كارت** (طلبُ المالك ٢٠٢٦-١٢-٠٦، §4.je): علامةٌ في كلّ نافذةٍ تقبض مالاً — الافتراضُ نقد، والموظّفُ يعلّمها إن حوّل
// المريضُ على الكي كارت ويختار البطاقة (بطاقةُ الفرع الواحدة تُختار وحدها). يُرسَل `qiCardId` في جسم الطلب نفسِه.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBranchSession } from "@/components/BranchGate";
import { QI_CARD_CHECKBOX_LABEL, QI_CARD_HINT, QI_CARD_DISABLED_HINT, QI_CARD_PICK_ERROR, qiCardsForBranch, type QiCardOption } from "@shared/qi_card";

export type QiChoice = { on: boolean; cardId: number | null };
export const emptyQiChoice = (): QiChoice => ({ on: false, cardId: null });

/** ما يُضاف إلى جسم الطلب: `{}` للنقد، و`{ qiCardId }` للكي كارت — أو خطأٌ حين عُلّمت بلا بطاقة. */
export function qiChoicePayload(c: QiChoice): { ok: true; body: { qiCardId?: number } } | { ok: false; error: string } {
  if (!c.on) return { ok: true, body: {} };
  if (!c.cardId) return { ok: false, error: QI_CARD_PICK_ERROR };
  return { ok: true, body: { qiCardId: c.cardId } };
}

/** الحالةُ والحقلُ معاً — للنوافذ التي لا تحمل حالتَها في نموذج. */
export function useQiChoice() {
  const [choice, setChoice] = useState<QiChoice>(emptyQiChoice);
  return { choice, setChoice, reset: () => setChoice(emptyQiChoice()) };
}

/**
 * `disabled` (طلبُ المالك ٢٠٢٦-١٢-١٦): الخيارُ ظاهرٌ دائماً في النافذة ومطفأٌ رمادياً حتى يُكتب مبلغٌ مدفوع، فلا يفوت الموظّف.
 * الاختيارُ لا يُمحى وهو مطفأ — النوافذُ لا ترسل `qiCardId` بلا مبلغ — فيعود كما كان حين يُكتب المبلغ ثانيةً.
 */
export function QiCardPaymentField({ value, onChange, branchId, testIdPrefix = "qi-card", disabled = false }: {
  value: QiChoice; onChange: (c: QiChoice) => void; branchId?: number | null; testIdPrefix?: string; disabled?: boolean;
}) {
  const session = useBranchSession();
  const { data: allCards = [] } = useQuery<QiCardOption[]>({ queryKey: ["/api/qi-cards"], staleTime: 5 * 60 * 1000 });
  const cards = qiCardsForBranch(allCards, branchId ?? session?.branchId ?? null);
  //  بطاقةُ الفرع الواحدة تُختار وحدها حين تُعلَّم الإشارة.
  useEffect(() => {
    if (value.on && value.cardId == null && cards.length === 1) onChange({ on: true, cardId: cards[0].id });
  }, [value.on, value.cardId, cards.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (allCards.length === 0) return null;
  const on = value.on && !disabled;
  return (
    <div className={`rounded-md border p-3 space-y-2 ${on ? "border-violet-400 bg-violet-50 dark:bg-violet-950/30" : "border-dashed"} ${disabled ? "opacity-60" : ""}`}
      data-testid={`${testIdPrefix}-field`} data-disabled={disabled ? "true" : undefined} aria-disabled={disabled || undefined}>
      <label className={`flex items-center gap-2 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <Checkbox checked={on} disabled={disabled} data-testid={`${testIdPrefix}-toggle`}
          onCheckedChange={(v) => onChange({ on: v === true, cardId: v === true ? value.cardId : null })} />
        <CreditCard className="h-4 w-4 text-violet-600" />
        <span className="font-medium text-sm">{QI_CARD_CHECKBOX_LABEL}</span>
      </label>
      <p className="text-xs text-muted-foreground" data-testid={`${testIdPrefix}-hint`}>{disabled ? QI_CARD_DISABLED_HINT : QI_CARD_HINT}</p>
      {on && (
        <Select value={value.cardId ? String(value.cardId) : ""} onValueChange={(v) => onChange({ on: true, cardId: Number(v) })}>
          <SelectTrigger data-testid={`${testIdPrefix}-select`}><SelectValue placeholder="أيّ بطاقة وصلها المبلغ؟" /></SelectTrigger>
          <SelectContent>
            {cards.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
