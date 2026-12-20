import { useCallback, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

//  ══ تأكيدُ الحذف — قاعدةٌ دائمة من المالك (٢٠٢٦-١٢-٢٠، §4.kc) ═════════════
//  «أيّ حذفٍ يتعلّق بالمبالغ أو مريضٍ أو أمورٍ حسّاسة يجب أن يكون له تأكيد
//  كما في الأنظمة العالمية» — ومعه طلبُ الحذف الذي يذهب لاعتماد المالك،
//  واعتمادُ طلب حذف. فكلُّ زرّ حذفٍ من هذا النوع يمرّ بهذه النافذة:
//  ما سيُحذف بكلماته، و«رجوع» لا يكتب شيئاً، و«نعم، احذف» وحده يمضي.

export type ConfirmDeleteOptions = {
  /** العنوان — سؤالٌ بما سيحدث: «حذف سحب ١٬٦٠٠٬٠٠٠ من قاصة الرواتب؟» */
  title: string;
  /** ما سيُحذف بالتفصيل (مبلغ · تاريخ · مريض) — اختياريّ. */
  details?: ReactNode;
  /** سطرٌ عمّا بعد الحذف — مثلاً «يُستعاد من السلّة» أو «لا رجعة فيه». */
  note?: string;
  /** نصُّ زرّ المضيّ — الافتراض «نعم، احذف». */
  confirmLabel?: string;
  onConfirm: () => void;
};

export function ConfirmDeleteDialog({ options, onClose }: { options: ConfirmDeleteOptions | null; onClose: () => void }) {
  return (
    <AlertDialog open={!!options} onOpenChange={(o) => { if (!o) onClose(); }}>
      <AlertDialogContent dir="rtl" className="border-2 border-red-400" data-testid="confirm-delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-lg text-red-700 text-right">
            <AlertTriangle className="w-6 h-6 shrink-0" /> <span data-testid="confirm-delete-title">{options?.title}</span>
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="text-base leading-7 text-slate-800 text-right space-y-1">
              {options?.details}
              <p className="text-sm text-muted-foreground">{options?.note ?? "تأكّد قبل أن تكمل."}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 sm:gap-2 sm:justify-start sm:flex-wrap">
          <Button variant="outline" className="h-auto min-h-11" data-testid="confirm-delete-back" onClick={onClose}>رجوع</Button>
          <Button variant="destructive" className="h-auto min-h-11" data-testid="confirm-delete-ok"
            onClick={() => { const go = options?.onConfirm; onClose(); go?.(); }}>
            {options?.confirmLabel ?? "نعم، احذف"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** `const { askDelete, confirmDeleteDialog } = useConfirmDelete();` — ثمّ
 *  `onClick={() => askDelete({ title, onConfirm: () => del.mutate(…) })}`
 *  و`{confirmDeleteDialog}` في الشجرة. */
export function useConfirmDelete() {
  const [options, setOptions] = useState<ConfirmDeleteOptions | null>(null);
  const askDelete = useCallback((o: ConfirmDeleteOptions) => setOptions(o), []);
  const confirmDeleteDialog = <ConfirmDeleteDialog options={options} onClose={() => setOptions(null)} />;
  return { askDelete, confirmDeleteDialog };
}
