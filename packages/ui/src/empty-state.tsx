import type { ReactNode } from "react";

/** 空状态：列表无数据、插件未加载等场景，可携带一个动作按钮。 */
export function EmptyState({ title, children }: { title?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty-state">
      {title !== undefined && <h3>{title}</h3>}
      {children}
    </div>
  );
}
