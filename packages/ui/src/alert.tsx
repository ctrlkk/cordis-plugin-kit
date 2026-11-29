import type { ReactNode } from "react";

export type AlertTone = "fail" | "warn" | "ok";

const alertTones: Record<AlertTone, string> = {
  fail: "",
  warn: "is-warn",
  ok: "is-ok",
};

/**
 * 警告条：操作失败、状态同步异常等需要打断阅读的信息。
 * 样式沿用既有 .alert 契约；warn/ok 为扩展色调。
 */
export function Alert({ tone = "fail", children }: { tone?: AlertTone; children: ReactNode }) {
  return (
    <div className={`alert ${alertTones[tone]}`} role={tone === "fail" ? "alert" : "status"}>
      <span>{children}</span>
    </div>
  );
}
