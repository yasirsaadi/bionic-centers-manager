import { useToast } from "@/hooks/use-toast"
import { toastDuration } from "@/components/ui/toast_timing"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"

export function Toaster() {
  const { toasts, dismiss } = useToast()

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        return (
          //  **والمهلةُ صريحةٌ من الثابت القانونيّ** لا من افتراض Radix
          //  الصامت (٥٠٠٠ms): الخطأُ يُمهَل أطولَ لأنه يُقرأ ويُتصرَّف به.
          //  وتُكتب **بعد** النشر فلا يطمسها `duration` قديمٌ في الحمولة —
          //  والدالّةُ نفسُها تُعيد الصريحَ متى وصل صالحاً.
          <Toast key={id} {...props} duration={toastDuration(props.variant, props.duration)}>
            <div className="grid gap-1">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            {/*  **✕ يغلق باللمس الحقيقيّ** (المالك ٢٠٢٦-١١-٣٠: «على هاتف أندرويد الاكس لا تغلقه»): لمسةُ الإصبع تهتزّ قليلاً فيعدّها Radix
                 بدايةَ سحبٍ ويبتلع النقرة — فيُغلَق عند رفع الإصبع مباشرةً، والضغطةُ لا تصل جسمَ الإشعار (لا سحبَ يبدأ من ✕). */}
            <ToastClose
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => { if (e.pointerType !== "mouse") { e.preventDefault(); dismiss(id) } }}
              data-testid="button-toast-close"
            />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}
