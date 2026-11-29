import type { ButtonHTMLAttributes, ReactNode } from "react";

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

interface TextButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {}

/** 弱化文字按钮：返回链接、行内重试等场景。 */
export function TextButton({ className, type, ...rest }: TextButtonProps) {
  return (
    <button {...rest} className={["text-button", className ?? ""].filter(Boolean).join(" ")} type={type ?? "button"} />
  );
}
