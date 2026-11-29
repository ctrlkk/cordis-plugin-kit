import type { ReactNode } from "react";

export type StatusTone = "idle" | "ok" | "fail";

/** 状态点 + 文本：后端/前端运行状态等场景，样式沿用既有 .status 契约。 */
export function Status({ tone = "idle", children }: { tone?: StatusTone; children: ReactNode }) {
  const classes = ["status", tone === "ok" ? "is-enabled" : "", tone === "fail" ? "is-failed" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={classes}>
      <i />
      {children}
    </span>
  );
}

export type BadgeTone = "neutral" | "ok" | "fail" | "warn";

const badgeTones: Record<BadgeTone, string> = {
  neutral: "",
  ok: "is-ok",
  fail: "is-fail",
  warn: "is-warn",
};

/** 徽标：日志等级、计数、标签等短文本标记。 */
export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`badge ${badgeTones[tone]}`}>{children}</span>;
}
