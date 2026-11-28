import type { Context, SlotProps } from "cordis-plugin-sdk/client";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import type { DispatchStatus } from "../../shared/status.ts";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "main", id: "message-dispatch.page" }, DispatchPage);
}

function DispatchPage({ apiBase }: SlotProps) {
  const [status, setStatus] = useState<DispatchStatus>();
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const poll = useRef<AbortController | null>(null);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    poll.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(`${apiBase}/`, { signal: controller.signal });
        if (!response.ok) throw new Error("无法读取调度状态，正在重试。");
        const next: DispatchStatus = await response.json();
        if (controller.signal.aborted) return;
        setStatus(next);
        setReadError("");
      } catch {
        if (!controller.signal.aborted) setReadError("无法读取调度状态，正在重试。");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, busy]);

  async function update(path: string, method: string, body?: unknown) {
    poll.current?.abort();
    setBusy(true);
    setActionError("");
    try {
      const response = await fetch(`${apiBase}${path}`, {
        method,
        ...(body === undefined ? {} : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(typeof result?.error === "string" ? result.error : "调度操作失败。");
      }
      const result: DispatchStatus = await response.json();
      setStatus(result);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "调度操作失败。");
    } finally {
      setBusy(false);
    }
  }

  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void update("/settings", "PUT", {
      debounceMs: Number(data.get("debounceMs")),
      maxQueue: Number(data.get("maxQueue")),
    });
  }

  return (
    <section className="plugin-page" aria-label="消息调度">
      {(readError || actionError) && <p className="error" role="alert">{actionError || readError}</p>}
      {!status && !readError && <p className="muted">正在读取调度状态…</p>}
      {status && (
        <>
          <dl className="metric-grid">
            <div className="metric-card">
              <dt>已接入 Runner</dt>
              <dd>{status.runnerName ?? "无"}</dd>
            </div>
            <div className="metric-card">
              <dt>待处理消息</dt>
              <dd>{status.pendingMessages}</dd>
            </div>
            <div className="metric-card">
              <dt>执行中会话</dt>
              <dd>{status.activeTurns}</dd>
            </div>
            <div className="metric-card">
              <dt>已完成批次</dt>
              <dd>{status.completedTurns}</dd>
            </div>
            <div className="metric-card">
              <dt>执行失败批次</dt>
              <dd>{status.failedTurns}</dd>
            </div>
            <div className="metric-card">
              <dt>队满丢弃消息</dt>
              <dd>{status.overflowMessages}</dd>
            </div>
          </dl>
          <form key={`${status.settings.debounceMs}:${status.settings.maxQueue}`} onSubmit={save}>
            <label className="field">
              防抖时间（毫秒）
              <input type="number" name="debounceMs" defaultValue={status.settings.debounceMs}
                min={100} max={10000} required disabled={busy} />
            </label>
            <label className="field">
              每个会话的队列容量
              <input type="number" name="maxQueue" defaultValue={status.settings.maxQueue}
                min={1} max={100} required disabled={busy} />
            </label>
            <button className="button" type="submit" disabled={busy}>保存设置</button>
          </form>
          <section>
            <h2>测试 Runner</h2>
            <p className="muted">开启后，每个触发回复的批次会向原会话回报消息条数。重启或重载插件后需重新开启。</p>
            <button className="button secondary" type="button"
              disabled={busy || (!status.testRunnerEnabled && status.runnerName !== null)}
              onClick={() => void update("/test-runner", status.testRunnerEnabled ? "DELETE" : "POST")}>
              {status.testRunnerEnabled ? "关闭测试 Runner" : "启用测试 Runner"}
            </button>
          </section>
        </>
      )}
    </section>
  );
}
