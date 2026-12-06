import * as React from "react"
import * as ToastPrimitives from "@radix-ui/react-toast"
import { cva, type VariantProps } from "class-variance-authority"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

const ToastProvider = ToastPrimitives.Provider

const ToastViewport = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Viewport>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Viewport>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Viewport
    ref={ref}
    //  علامةٌ تقرؤها النوافذ (`dialog.tsx`): لمسُ الإشعار ليس «خارج النافذة» فلا يغلقها.
    data-app-toast-viewport=""
    className={cn(
      //  ══ **أسفلَ الشاشة في الهاتف، لا فوق رأسها** (٢٠٢٦-٠٩-٢١) ═══════
      //  كان `top-0` على الهاتف، ورأسُ الهاتف (`Sidebar.tsx`) ثابتٌ في
      //  `top-0` بـ`z-30` — والإشعارُ `z-[100]` فوقه. فمُقيسٌ حيّاً: الإشعارُ
      //  يشغل `16..110px` وزرُّ القائمة `12..48px`، **فيُغطّيه كاملاً**
      //  ولا تصل ضغطةٌ إليه ما دام ظاهراً.
      //
      //  و`bottom-[5.5rem]` لا `bottom-0`: زرُّ المساعد العائم
      //  (`AiChatDrawer.tsx`) في `bottom-5 left-5` بحجم `h-14` — أي يشغل
      //  `20..76px` من الأسفل. فإشعارٌ ملتصقٌ بالحافّة كان **ينقل المشكلة
      //  إلى زرٍّ آخر** لا يحلّها. ٨٨px + حشوةُ ١٦px ⟶ حافّةُ الإشعار عند
      //  ١٠٤px، فوق الزرّ بفارقٍ واضح.
      //
      //  **وسطحُ المكتب كما كان**: `sm:bottom-0 sm:right-0` — والزرُّ العائم
      //  في اليسار، فلا تلاقيَ بينهما أصلاً.
      //
      //  **وتقريرُ وكيل المتصفّح (المسار الإداريّ)**: كان الإشعارُ (يبقى دقيقةً — §4.af) فوق تذييل الشريط الجانبيّ
      //  فيحجب «تسجيل الخروج» — فمن `md` يبدأ بعد عرض الشريط (`md:right-72` = `w-72`).
      //
      //  **وعلى الآيفون لا يُلمَس الإشعارُ فوق نافذةٍ مفتوحة** (صورةُ المالك ٢٠٢٦-١٢-٠١: «لا يضغط ✕ ولا فتح»): النافذةُ تجعل `body`
      //  بلا ضغط (`pointer-events: none`)، وكان العارضُ كذلك والإشعارُ وحده `auto` — ومحرّكُ سفاري لا يوصل اللمسَ إلى عنصرٍ كلُّ آبائه
      //  بلا ضغط، فيذهب إلى النافذة تحته. فالعارضُ نفسُه `pointer-events-auto` صراحةً، **ويختفي فارغاً** (`empty:hidden`) فلا تحجب
      //  حشوتُه زرّاً وهو بلا إشعار.
      //  **ولا حشوةَ تلتقط** (مراجعةُ Codex على #826): العارضُ بحجم الإشعار تماماً — المسافةُ هامشٌ خارجيّ (`m-4`) لا حشوة،
      //  فما حول الإشعار يصل ما تحته طوالَ دقيقته.
      "pointer-events-auto empty:hidden fixed inset-x-0 bottom-[5.5rem] z-[100] m-4 flex max-h-screen flex-col-reverse gap-2 sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-auto sm:flex-col sm:w-[388px] md:right-72",
      className
    )}
    {...props}
  />
))
ToastViewport.displayName = ToastPrimitives.Viewport.displayName

const toastVariants = cva(
  "group pointer-events-auto relative flex w-full items-center justify-between space-x-4 overflow-hidden rounded-md border p-6 pr-12 shadow-lg sm:pr-8 transition-all data-[swipe=cancel]:translate-x-0 data-[swipe=end]:translate-x-[var(--radix-toast-swipe-end-x)] data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=move]:transition-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[swipe=end]:animate-out data-[state=closed]:fade-out-80 data-[state=closed]:slide-out-to-right-full data-[state=open]:slide-in-from-top-full data-[state=open]:sm:slide-in-from-bottom-full",
  {
    variants: {
      variant: {
        //  ══ **بطاقةٌ زرقاء هادئة بدل الاختفاء على الخلفية البيضاء**
        //  (تصحيحُ تباين، 2026-08-30) ═══════════════════════════════════
        //  كان `bg-background` نفسَه المستعمَل خلف الصفحة كلِّها — فتوستُ
        //  النجاح العاديّ يضيع بلا حدٍّ بصريّ واضح. ثلاثُ متغيّراتٍ خاصّةٌ
        //  بهذا الاستعمال وحده في index.css (`--toast-default-*`)، فلا
        //  تُسجَّل لوناً مشتركاً في tailwind.config.ts يُستعمَل في غير
        //  مكانه. **ولا لمسَ لأيّ موضع استدعاء**: كلُّ نداء `toast({...})`
        //  بلا `variant` صريح يرث هذا التصميم تلقائياً.
        default:
          "border-[hsl(var(--toast-default-border))] bg-[hsl(var(--toast-default-background))] text-[hsl(var(--toast-default-foreground))]",
        destructive:
          "destructive group border-destructive bg-destructive text-destructive-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const Toast = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Root> &
    VariantProps<typeof toastVariants>
>(({ className, variant, style, ...props }, ref) => {
  return (
    <ToastPrimitives.Root
      ref={ref}
      className={cn(toastVariants({ variant }), className)}
      {...props}
      //  **✕ يعمل ولو ظهر الإشعارُ قبل فتح النافذة** (المالك ٢٠٢٦-١٢-٠٦: «كل إشعار على ورقة المعاينة لا أستطيع أن أطفئه»):
      //  الإشعارُ طبقةٌ من طبقات Radix (`DismissableLayer`)، والنافذةُ التي تُفتح بعده تصير فوقه في ترتيب الطبقات، فيكتب Radix
      //  على الإشعار `style="pointer-events: none"` — والأسلوبُ المكتوب يغلب `pointer-events-auto` في الصنف، فلا ✕ ولا «فتح».
      //  وأسلوبُ العنصر نفسِه يُدمج بعد أسلوب الطبقة (`Slot`: الابنُ يغلب) فيعيد الضغطَ للإشعار وحده.
      style={{ ...style, pointerEvents: "auto" }}
    />
  )
})
Toast.displayName = ToastPrimitives.Root.displayName

const ToastAction = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Action>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Action>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Action
    ref={ref}
    className={cn(
      "inline-flex h-8 shrink-0 items-center justify-center rounded-md border bg-transparent px-3 text-sm font-medium ring-offset-background transition-colors hover:bg-secondary focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 group-[.destructive]:border-muted/40 group-[.destructive]:hover:border-destructive/30 group-[.destructive]:hover:bg-destructive group-[.destructive]:hover:text-destructive-foreground group-[.destructive]:focus:ring-destructive",
      className
    )}
    {...props}
  />
))
ToastAction.displayName = ToastPrimitives.Action.displayName

const ToastClose = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Close>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Close>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Close
    ref={ref}
    className={cn(
      //  ══ **يُرى ويُضغَط على الهاتف** (٢٠٢٦-٠٩-٢١) ════════════════════
      //  كان `opacity-0` يكشفه `group-hover` وحدَه — **ولا hover على شاشة
      //  لمس**، فمُقيسٌ حيّاً أن شفافيّته صفرٌ على الهاتف: لا بابَ لإغلاقه
      //  يدوياً. ولمسةٌ على جسم الإشعار تُوقف مؤقّتَ Radix ولا تستأنفه على
      //  اللمس (مُقيسٌ: باقٍ بعد ١٥ ثانية)، فبقاؤه بلا مخرجٍ كان فخّاً.
      //
      //  و`p-3` على الهاتف لهدفِ لمسٍ ٤٠px (١٦px أيقونة + ٢٤px حشوة) بدل
      //  ٢٤px المقيسة، وعلى سطح المكتب الحشوةُ الصغيرة.
      //  **وظاهرٌ على سطح المكتب أيضاً** (قرارُ المالك ٢٠٢٦-١١-٣٠): الإشعارُ يبقى
      //  دقيقة، فعلامةُ ✕ تُرى دائماً لا بالـhover وحده.
      "absolute right-1 top-1 rounded-md p-3 text-foreground/50 opacity-100 transition-opacity hover:text-foreground focus:opacity-100 focus:outline-none focus:ring-2 sm:right-2 sm:top-2 sm:p-1 group-[.destructive]:text-red-300 group-[.destructive]:hover:text-red-50 group-[.destructive]:focus:ring-red-400 group-[.destructive]:focus:ring-offset-red-600",
      className
    )}
    toast-close=""
    {...props}
  >
    <X className="h-4 w-4" />
  </ToastPrimitives.Close>
))
ToastClose.displayName = ToastPrimitives.Close.displayName

const ToastTitle = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Title>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Title>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Title
    ref={ref}
    className={cn("text-sm font-semibold", className)}
    {...props}
  />
))
ToastTitle.displayName = ToastPrimitives.Title.displayName

const ToastDescription = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Description>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Description>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Description
    ref={ref}
    className={cn("text-sm opacity-90", className)}
    {...props}
  />
))
ToastDescription.displayName = ToastPrimitives.Description.displayName

type ToastProps = React.ComponentPropsWithoutRef<typeof Toast>

type ToastActionElement = React.ReactElement<typeof ToastAction>

export {
  type ToastProps,
  type ToastActionElement,
  ToastProvider,
  ToastViewport,
  Toast,
  ToastTitle,
  ToastDescription,
  ToastClose,
  ToastAction,
}
