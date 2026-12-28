import {
  ALREADY_PENDING_MESSAGE, APPROVAL_REASON_MESSAGE, APPROVAL_REASON_REQUIRED_CODE, SENT_FOR_APPROVAL_CODE, SENT_FOR_APPROVAL_MESSAGE,
} from "@shared/supervisor_approval"
import * as React from "react"

import type {
  ToastActionElement,
  ToastProps,
} from "@/components/ui/toast"
import { TOAST_REMOVE_DELAY_MS } from "@/components/ui/toast_timing"

//  إشعارٌ واحد في كلّ لحظة — قاعدةُ Material نفسُها: الجديدُ يحلّ محلّ
//  القديم ولا يتراكم شريطان فوق بعضهما على شاشة هاتف.
const TOAST_LIMIT = 1

//  **كان `1000000` هنا حرفياً** — ستَّ عشرةَ دقيقة، افتراضُ `shadcn/ui`
//  المنقول كما هو. القيمةُ وشرحُها في `toast_timing.ts`.
const TOAST_REMOVE_DELAY = TOAST_REMOVE_DELAY_MS

type ToasterToast = ToastProps & {
  id: string
  title?: React.ReactNode
  description?: React.ReactNode
  action?: ToastActionElement
}

const actionTypes = {
  ADD_TOAST: "ADD_TOAST",
  UPDATE_TOAST: "UPDATE_TOAST",
  DISMISS_TOAST: "DISMISS_TOAST",
  REMOVE_TOAST: "REMOVE_TOAST",
} as const

let count = 0

function genId() {
  count = (count + 1) % Number.MAX_SAFE_INTEGER
  return count.toString()
}

type ActionType = typeof actionTypes

type Action =
  | {
      type: ActionType["ADD_TOAST"]
      toast: ToasterToast
    }
  | {
      type: ActionType["UPDATE_TOAST"]
      toast: Partial<ToasterToast>
    }
  | {
      type: ActionType["DISMISS_TOAST"]
      toastId?: ToasterToast["id"]
    }
  | {
      type: ActionType["REMOVE_TOAST"]
      toastId?: ToasterToast["id"]
    }

interface State {
  toasts: ToasterToast[]
}

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>()

const addToRemoveQueue = (toastId: string) => {
  if (toastTimeouts.has(toastId)) {
    return
  }

  const timeout = setTimeout(() => {
    toastTimeouts.delete(toastId)
    dispatch({
      type: "REMOVE_TOAST",
      toastId: toastId,
    })
  }, TOAST_REMOVE_DELAY)

  toastTimeouts.set(toastId, timeout)
}

export const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "ADD_TOAST":
      return {
        ...state,
        toasts: [action.toast, ...state.toasts].slice(0, TOAST_LIMIT),
      }

    case "UPDATE_TOAST":
      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === action.toast.id ? { ...t, ...action.toast } : t
        ),
      }

    case "DISMISS_TOAST": {
      const { toastId } = action

      // ! Side effects ! - This could be extracted into a dismissToast() action,
      // but I'll keep it here for simplicity
      if (toastId) {
        addToRemoveQueue(toastId)
      } else {
        state.toasts.forEach((toast) => {
          addToRemoveQueue(toast.id)
        })
      }

      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === toastId || toastId === undefined
            ? {
                ...t,
                open: false,
              }
            : t
        ),
      }
    }
    case "REMOVE_TOAST":
      if (action.toastId === undefined) {
        return {
          ...state,
          toasts: [],
        }
      }
      return {
        ...state,
        toasts: state.toasts.filter((t) => t.id !== action.toastId),
      }
  }
}

const listeners: Array<(state: State) => void> = []

let memoryState: State = { toasts: [] }

function dispatch(action: Action) {
  memoryState = reducer(memoryState, action)
  listeners.forEach((listener) => {
    listener(memoryState)
  })
}

type Toast = Omit<ToasterToast, "id">

//  «أُرسل للمسؤول» و«اكتب السبب» تقولهما نافذتُهما (§4.kk) — فلا يظهر معها «تعذّر…» أحمرُ من شاشة الزرّ.
const saysApproval = (v: unknown): boolean => typeof v === "string"
  && [SENT_FOR_APPROVAL_CODE, APPROVAL_REASON_REQUIRED_CODE, SENT_FOR_APPROVAL_MESSAGE, ALREADY_PENDING_MESSAGE, APPROVAL_REASON_MESSAGE].some((t) => v.includes(t))

let errorsMutedUntil = 0
/** بعد نافذة الاعتماد: خطأُ شاشة الزرّ العامّ («تعذّر الحذف» بلا سبب) لا يُعرض ثانيتين. */
function muteErrorToasts() { errorsMutedUntil = Date.now() + 2000 }

function toast({ ...props }: Toast) {
  const id = genId()
  if (saysApproval(props.description) || saysApproval(props.title) || (props.variant === "destructive" && Date.now() < errorsMutedUntil)) {
    return { id, dismiss: () => {}, update: (_p: ToasterToast) => {} }
  }

  const update = (props: ToasterToast) =>
    dispatch({
      type: "UPDATE_TOAST",
      toast: { ...props, id },
    })
  const dismiss = () => dispatch({ type: "DISMISS_TOAST", toastId: id })

  dispatch({
    type: "ADD_TOAST",
    toast: {
      ...props,
      id,
      open: true,
      onOpenChange: (open) => {
        if (!open) dismiss()
      },
    },
  })

  return {
    id: id,
    dismiss,
    update,
  }
}

function useToast() {
  const [state, setState] = React.useState<State>(memoryState)

  React.useEffect(() => {
    listeners.push(setState)
    return () => {
      const index = listeners.indexOf(setState)
      if (index > -1) {
        listeners.splice(index, 1)
      }
    }
  }, [state])

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => dispatch({ type: "DISMISS_TOAST", toastId }),
  }
}

export { useToast, toast, muteErrorToasts }
