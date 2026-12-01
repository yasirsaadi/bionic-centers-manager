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

/**
 * **النقرةُ الشبحية بعد ✕ باللمس** (تقرير وكيل المتصفّح ٢٠٢٦-١٢-٠١): الإشعارُ يُزال عند رفع الإصبع، والمتصفّحُ يطلق بعدها نقرةَ اللمس
 * على ما صار تحت الإصبع — فإن كان زرَّ «خروج — تُحفظ مسوّدةً» في نافذة المعاينة أُغلقت النافذة. فنبتلع النقرةَ الواحدة التالية في الموضع نفسِه.
 */
function swallowGhostClick(x: number, y: number) {
  if (typeof window === "undefined") return
  const near = (e: MouseEvent) => Math.abs(e.clientX - x) < 40 && Math.abs(e.clientY - y) < 40
  const kill = (e: MouseEvent) => { if (!near(e)) return; e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); if (e.type === "click") done() }
  const done = () => { window.removeEventListener("click", kill, true); window.removeEventListener("mousedown", kill, true); window.removeEventListener("mouseup", kill, true) }
  window.addEventListener("click", kill, true)
  window.addEventListener("mousedown", kill, true)
  window.addEventListener("mouseup", kill, true)
  window.setTimeout(done, 600)
}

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
              onPointerUp={(e) => { if (e.pointerType !== "mouse") { e.preventDefault(); swallowGhostClick(e.clientX, e.clientY); dismiss(id) } }}
              data-testid="button-toast-close"
            />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}
