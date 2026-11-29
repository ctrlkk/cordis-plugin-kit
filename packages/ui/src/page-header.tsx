import type { ReactNode } from "react";
import { TextButton } from "./button.js";

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** 传入时渲染返回入口；插件页通常传 `() => navigate(null)`。 */
  onBack?: () => void;
  backLabel?: string;
  /** 右侧操作区：保存、刷新等与当前页面强相关的动作。 */
  actions?: ReactNode;
  className?: string;
}

/** 页面标题区：返回入口、标题、描述与右侧操作。宿主壳与插件页共用，保证排版一致。 */
export function PageHeader({
  title,
  description,
  onBack,
  backLabel = "← 返回插件列表",
  actions,
  className,
}: PageHeaderProps) {
  const classes = ["page-heading", className ?? ""].filter(Boolean).join(" ");
  return (
    <header className={classes}>
      <div className="page-heading-copy">
        {onBack && <TextButton onClick={onBack}>{backLabel}</TextButton>}
        <h1>{title}</h1>
        {description !== undefined && <p className="muted">{description}</p>}
      </div>
      {actions !== undefined && <div className="page-heading-actions">{actions}</div>}
    </header>
  );
}
