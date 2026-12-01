"use client"

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = DialogPrimitive.Portal

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

/** الحدثُ وقع داخل منطقة الإشعارات (`data-app-toast-viewport` في `toast.tsx`)؟ */
function isToastTarget(e: { target: EventTarget | null }): boolean {
  const t = e.target
  return typeof Element !== "undefined" && t instanceof Element && !!t.closest("[data-app-toast-viewport]")
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /** **على الهاتف تملأ الشاشة** — للنوافذ الطويلة كالاستمارة؛ وتحمل زرَّ رجوعها في رأسها. */
    mobileFullScreen?: boolean
    /** لا زرّ «X» — حين تحمل النافذةُ زرَّ رجوعٍ أو إغلاقٍ ظاهراً خاصّاً بها. */
    hideClose?: boolean
  }
>(({ className, children, mobileFullScreen, hideClose, onPointerDownOutside, onInteractOutside, onFocusOutside, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      //  **على الهاتف لا تدخل النافذةُ تحت جزيرته ولا شريطِ الإشارة** (ملاحظةُ المالك ٢٠٢٦-١٠-٠٨) — القاعدةُ في `index.css`.
      data-app-dialog=""
      data-mobile-full={mobileFullScreen ? "" : undefined}
      //  **لمسُ الإشعار (✕ أو جسمُه) لا يغلق النافذة** (تقرير وكيل المتصفّح ٢٠٢٦-١٢-٠١ — أُغلقت نافذةُ المعاينة وحُفظت مسوّدتُها).
      onPointerDownOutside={(e) => { if (isToastTarget(e)) e.preventDefault(); onPointerDownOutside?.(e) }}
      onInteractOutside={(e) => { if (isToastTarget(e)) e.preventDefault(); onInteractOutside?.(e) }}
      onFocusOutside={(e) => { if (isToastTarget(e)) e.preventDefault(); onFocusOutside?.(e) }}
      className={cn(
        // max-h + overflow so a tall dialog never pushes its footer (حفظ/تم)
        // off-screen: the whole dialog caps at 90% of the viewport height and
        // scrolls inside instead. 90dvh tracks the *dynamic* viewport so mobile
        // browser chrome doesn't hide the bottom either.
        "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg max-h-[90dvh] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] sm:rounded-lg",
        className
      )}
      {...props}
    >
      {children}
      {!hideClose && (
        //  على الهاتف هدفُ لمسٍ حقيقيّ (٣٦ نقطة بخلفية) لا أيقونةٌ صغيرة في الزاوية.
        <DialogPrimitive.Close className="absolute right-4 top-4 max-sm:right-2.5 max-sm:top-2.5 max-sm:flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center max-sm:rounded-full max-sm:bg-slate-100 max-sm:opacity-100 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground" data-testid="dialog-close-x">
          <X className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
          <span className="sr-only">إغلاق</span>
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPortal>
))
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2",
      className
    )}
    {...props}
  />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "text-lg font-semibold leading-none tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
