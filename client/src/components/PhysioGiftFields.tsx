import { Input } from "@/components/ui/input";
import { toEnglishDigits } from "@shared/digits";
import {
  physioGiftAllowed, physioGiftError, physioGiftSummary, type PhysioGiftRow,
} from "@shared/physio_gift_entry";

/**
 * **«منها مهداة»** (طلبُ المالك ٢٠٢٦-١٢-٠٢، §4.ht) — خانةٌ بجانب «عدد الجلسات الكلّي» في سطر النوع، والسطرُ تحتهما يقول كم مدفوعاً
 * وكم هدية، أو الخطأ بالأحمر حين تزيد الهديةُ على الكلّيّ. القاعدةُ في `@shared/physio_gift_entry` للأبواب الثلاثة والخادم.
 */
export function PhysioGiftInput({ row, onChange, testId, disabled }: {
  row: PhysioGiftRow;
  onChange: (gift: number) => void;
  testId: string;
  disabled?: boolean;
}) {
  if (!physioGiftAllowed(row.treatmentType)) return null;
  const bad = physioGiftError(row) != null;
  return (
    <label className="flex flex-col gap-0.5 w-[96px]">
      <span className="text-[11px] text-green-800">منها مهداة</span>
      <Input
        type="text" inputMode="numeric" disabled={disabled}
        value={row.giftCount ? String(row.giftCount) : ""}
        placeholder="0"
        onChange={(e) => onChange(Math.max(0, Math.floor(Number(toEnglishDigits(e.target.value)) || 0)))}
        className={`text-left font-mono ${bad ? "border-red-500 bg-red-50" : "border-green-300 bg-green-50/60"}`}
        data-testid={testId}
        aria-invalid={bad}
      />
    </label>
  );
}

/** السطرُ تحت الخانتين: المدفوعُ والهدية، أو الخطأ. لا شيءَ بلا هدية. */
export function PhysioGiftSummary({ row, price, amount, testId }: { row: PhysioGiftRow; price?: number; amount?: number; testId: string }) {
  const err = physioGiftError(row);
  if (err) {
    return (
      <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2 py-1.5" data-testid={`${testId}-error`}>{err}</p>
    );
  }
  const s = physioGiftSummary(row, price, amount);
  if (!s) return null;
  return (
    <div className="text-xs leading-6 bg-blue-50 border border-blue-200 rounded-md px-2 py-1.5" data-testid={testId}>
      <div className="text-blue-800 font-medium">{s.paid}</div>
      <div className="text-green-800 font-medium">{s.gift}</div>
    </div>
  );
}
