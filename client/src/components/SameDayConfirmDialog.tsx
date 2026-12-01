// §4.hr — **«جلسةٌ من النوع نفسِه اليوم — متأكّد؟»** (قرارُ سليم): الخادمُ ردّ ٤٠٩ `same_day_same_type` بالجلسة الموجودة، فيُسأل الموظّف؛
// «نعم، سجّلها» يعيد الإرسالَ نفسَه بـ`confirmSameDay: true`، و«إلغاء» لا يكتب شيئاً. تنبيهٌ لا منع.
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { SameDayExisting } from "@shared/same_day_session";

export interface SameDayPrompt { message: string; existing?: SameDayExisting | null }

export function SameDayConfirmDialog({ prompt, onConfirm, onCancel, pending }: {
  prompt: SameDayPrompt | null; onConfirm: () => void; onCancel: () => void; pending?: boolean;
}) {
  const ex = prompt?.existing;
  return (
    <AlertDialog open={prompt !== null} onOpenChange={(v) => { if (!v) onCancel(); }}>
      <AlertDialogContent dir="rtl" data-testid="dialog-same-day">
        <AlertDialogHeader>
          <AlertDialogTitle>جلسةٌ ثانية من النوع نفسِه</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-1.5 text-sm text-foreground">
              <p className="m-0" data-testid="text-same-day-message">{prompt?.message}</p>
              {ex && (
                <p className="m-0 text-xs text-muted-foreground" data-testid="text-same-day-existing">
                  الجلسةُ الموجودة: {ex.fromPlan ? "من خطّة العلاج" : "زيارةٌ مسجَّلة"}
                  {ex.time ? <> · الساعة <bdi>{ex.time}</bdi></> : null}
                  {ex.byName ? <> · سجّلها {ex.byName}</> : null}
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 sm:gap-2">
          <AlertDialogCancel data-testid="button-same-day-cancel">إلغاء</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={(e) => { e.preventDefault(); onConfirm(); }} data-testid="button-same-day-confirm">
            نعم، سجّلها
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
