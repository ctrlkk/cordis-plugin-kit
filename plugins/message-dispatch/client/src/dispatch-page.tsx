import type { SlotProps } from "cordis-plugin-sdk/client";
import type { SubmitEvent } from "react";
import type { DispatchStatus } from "../../shared/status.ts";
import { usePluginPolling as usePolling } from "cordis-plugin-sdk/react";

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="metric-card">
      <dt className="metric-label">{label}</dt>
      <dd className="metric-value">{value}</dd>
    </div>
  );
}

export function DispatchPage({ apiBase }: SlotProps) {
  const { data: status, error, busy, request } = usePolling<DispatchStatus>(apiBase);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await request(
      "/settings",
      "PUT",
      {
        debounce_ms: Number(form.get("debounce_ms")),
        max_queue: Number(form.get("max_queue")),
        preprocess_group_media: form.get("preprocess_group_media") === "on",
      },
      "保存调度设置失败。",
    );
  }

  async function toggleTestAgent() {
    if (!status) return;
    await request("/test-agent", status.testAgentEnabled ? "DELETE" : "POST", undefined, "切换测试 Agent 失败。");
  }

  return (
    <section className="plugin-page" aria-label="消息调度">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!status && !error && <p className="muted">正在读取调度状态…</p>}
      {status && (
        <>
          <dl className="metric-grid" aria-label="调度状态">
            <Metric label="接入的 Agent" value={status.agent ?? "未接入"} />
            <Metric label="会话数" value={status.sessions} />
            <Metric label="待处理消息" value={status.pendingMessages} />
            <Metric label="执行中批次" value={status.activeTurns} />
            <Metric label="已完成批次" value={status.completedTurns} />
            <Metric label="失败批次" value={status.failedTurns} />
            <Metric label="队满丢弃" value={status.droppedMessages} />
          </dl>

          <section aria-labelledby="dispatch-settings-title">
            <div className="section-heading">
              <h2 id="dispatch-settings-title">调度设置</h2>
            </div>
            {/* 服务端设置变化时重建表单，未保存的本地修改随之丢弃。 */}
            <form key={JSON.stringify(status.settings)} onSubmit={(event) => void save(event)}>
              <label className="field">
                <span>防抖时间（毫秒）</span>
                <input
                  name="debounce_ms"
                  type="number"
                  defaultValue={status.settings.debounce_ms}
                  min={1000}
                  max={10000}
                  step={100}
                  required
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>每个会话的队列容量</span>
                <input
                  name="max_queue"
                  type="number"
                  defaultValue={status.settings.max_queue}
                  min={1}
                  max={1000}
                  required
                  disabled={busy}
                />
              </label>
              <label className="field">
                <span>群聊媒体预处理</span>
                <span className="inline-actions">
                  <input
                    name="preprocess_group_media"
                    type="checkbox"
                    defaultChecked={status.settings.preprocess_group_media}
                    disabled={busy}
                  />
                  <span className="muted">开启后普通群聊消息的图片在入队时就下载；关闭则等到触发回复时再下载。</span>
                </span>
              </label>
              <div className="inline-actions">
                <button className="button" type="submit" disabled={busy}>
                  {busy ? "处理中…" : "保存设置"}
                </button>
              </div>
            </form>
          </section>

          <section aria-labelledby="dispatch-test-agent-title">
            <div className="section-heading">
              <h2 id="dispatch-test-agent-title">测试 Agent</h2>
            </div>
            <p className="muted">
              接入真实 Agent 之前，用它验证“渠道 → 调度 → 回复”整条链路：每个触发回复的批次都会向原会话回报消息条数。
            </p>
            <div className="inline-actions">
              <button
                className="button secondary"
                type="button"
                disabled={busy || (!status.testAgentEnabled && status.agent !== null)}
                onClick={() => void toggleTestAgent()}
              >
                {status.testAgentEnabled ? "关闭测试 Agent" : "启用测试 Agent"}
              </button>
              {status.agent !== null && !status.testAgentEnabled && (
                <span className="muted">已有 Agent（{status.agent}）接入，不能再启用测试 Agent。</span>
              )}
            </div>
          </section>
        </>
      )}
    </section>
  );
}
