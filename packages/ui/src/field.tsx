import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

interface FieldProps {
  label: ReactNode;
  /** 传入 id 时渲染 html 而非隐式关联，便于自定义控件接入。 */
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}

/** 表单字段容器：标签 + 控件 + 可选提示，样式沿用既有 .field 契约。 */
export function Field({ label, htmlFor, hint, children }: FieldProps) {
  return (
    <label className="field" htmlFor={htmlFor}>
      <span>{label}</span>
      {children}
      {hint !== undefined && <small className="muted">{hint}</small>}
    </label>
  );
}

/** 文本输入；默认继承 .field 内的输入样式，脱离 Field 时请加 `field` 类。 */
export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={className} />;
}

/** 多行文本输入。 */
export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={className} />;
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  options: readonly { label: ReactNode; value: string }[];
  /** 占位选项；不传则不渲染空值项。 */
  placeholder?: string;
}

/** 原生 select 的轻封装：选项少、无搜索需求时优先用它，交互复杂再换 ui.Select。 */
export function NativeSelect({ options, placeholder, className, children, ...rest }: SelectProps) {
  return (
    <select {...rest} className={className}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
      {children}
    </select>
  );
}
