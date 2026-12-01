/** A tiny global toast store — any module can `pushToast(...)`; <Toaster/> renders them bottom-right. */
export type ToastKind = 'error' | 'info' | 'success'
export type Toast = { id: number; message: string; kind: ToastKind }

let nextId = 1
let toasts: Toast[] = []
const listeners = new Set<(t: Toast[]) => void>()

function emit() {
  for (const l of listeners) l(toasts)
}

export function pushToast(message: string, kind: ToastKind = 'info'): number {
  const id = nextId++
  // De-dupe an identical message that's already showing (avoid spam on repeated events).
  if (toasts.some((t) => t.message === message && t.kind === kind)) return id
  toasts = [...toasts, { id, message, kind }]
  emit()
  return id
}

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

export function subscribeToasts(fn: (t: Toast[]) => void): () => void {
  listeners.add(fn)
  fn(toasts)
  return () => {
    listeners.delete(fn)
  }
}
