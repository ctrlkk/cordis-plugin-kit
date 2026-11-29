import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";

interface DialogProps {
  /** 传入时渲染受控触发器；省略时组件完全受控（配合 open/onOpenChange）。 */
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** 底部操作区，一般放确认/取消按钮。 */
  footer?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * 对话框：Radix Dialog 二次封装，焦点圈定、Esc 关闭、滚动锁定由 Radix 提供，
 * 外观完全由 tokens/components 样式接管。
 */
export function Dialog({ trigger, title, description, children, footer, open, onOpenChange }: DialogProps) {
  const content = (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="dialog-overlay" />
      <DialogPrimitive.Content className="dialog">
        <DialogPrimitive.Title className="dialog-title">{title}</DialogPrimitive.Title>
        {description !== undefined && (
          <DialogPrimitive.Description className="muted dialog-description">{description}</DialogPrimitive.Description>
        )}
        {children}
        {footer !== undefined && <div className="dialog-footer">{footer}</div>}
        <DialogPrimitive.Close className="dialog-close" aria-label="关闭">
          ×
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger !== undefined && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
      {content}
    </DialogPrimitive.Root>
  );
}
