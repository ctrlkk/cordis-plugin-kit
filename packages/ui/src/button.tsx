import type { ButtonHTMLAttributes, MouseEventHandler, ReactNode } from "react";

type Variant = "primary" | "secondary";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary 为反色主按钮，secondary 为描边次按钮。 */
  variant?: Variant;
  children?: ReactNode;
}

/** 基础按钮；类名沿用既有契约样式，旧插件样式无缝兼容。 */
export function Button({ variant = "primary", className, type, ...rest }: ButtonProps) {
  const classes = ["button", variant === "secondary" ? "secondary" : "", className ?? ""].filter(Boolean).join(" ");
  return <button {...rest} className={classes} type={type ?? "button"} />;
}

interface TextButtonProps {
  className?: string;
  children?: ReactNode;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit" | "reset";
  onClick?: MouseEventHandler<HTMLButtonElement>;
  /** 传入时渲染为链接形态（a.text-button），用于"在新窗口打开"等导航场景。 */
  href?: string;
  target?: string;
  rel?: string;
}

/** 弱化文字按钮：返回链接、行内重试等场景。 */
export function TextButton({ className, type, href, target, rel, ...rest }: TextButtonProps) {
  const classes = ["text-button", className ?? ""].filter(Boolean).join(" ");
  if (href !== undefined) {
    return (
      <a href={href} target={target} rel={rel} className={classes}>
        {rest.children}
      </a>
    );
  }
  return <button {...rest} className={classes} type={type ?? "button"} />;
}
