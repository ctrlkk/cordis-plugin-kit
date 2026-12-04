import { Toast as ToastPrimitive } from "radix-ui";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { Button } from "./button.js";

export type ToastTone = "ok" | "fail" | "warn";

export interface ToastInput {
  title: ReactNode;
  description?: ReactNode;
  tone?: ToastTone;
  /** 自动关闭毫秒数；默认 4000，设为 Infinity 则需手动关闭。 */
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
  open: boolean;
}

type PushToast = (toast: ToastInput) => void;

const ToastContext = createContext<PushToast>(() => {});

/** 在组件树任意位置推 toast；必须在 ToastProvider 内使用。 */
export function useToast(): PushToast {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const sequence = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const push = useCallback<PushToast>((toast) => {
    const id = ++sequence.current;
    setItems((current) => [...current.slice(-4), { ...toast, id, open: true }]);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      <ToastPrimitive.Provider swipeDirection="right" label="通知">
        {children}
        {items.map((item) => (
          <ToastPrimitive.Root
            key={item.id}
            className={`toast ${item.tone === "ok" ? "is-ok" : ""} ${item.tone === "fail" ? "is-fail" : ""} ${item.tone === "warn" ? "is-warn" : ""}`}
            duration={item.duration ?? 4000}
            open={item.open}
            onOpenChange={(open) => {
              if (!open) dismiss(item.id);
            }}
          >
            <ToastPrimitive.Title className="toast-title">{item.title}</ToastPrimitive.Title>
            {item.description !== undefined && (
              <ToastPrimitive.Description className="muted toast-description">
                {item.description}
              </ToastPrimitive.Description>
            )}
            <ToastPrimitive.Close asChild>
              <Button variant="secondary" className="toast-close" aria-label="关闭通知">
                关闭
              </Button>
            </ToastPrimitive.Close>
          </ToastPrimitive.Root>
        ))}
        <ToastPrimitive.Viewport className="toast-viewport" />
      </ToastPrimitive.Provider>
    </ToastContext.Provider>
  );
}
