import type { Context, SlotProps } from "cordis-plugin-sdk/client";
import { QRCodeSVG } from "qrcode.react";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import type { QQBotStatus } from "../../shared/status.ts";

const connectionLabels = {
  disabled: "未启用",
  connecting: "连接中",
  connected: "已连接",
  reconnecting: "重连中",
  error: "连接失败",
};

const outcomes = {
  queued: "已入队",
  "no-dispatch": "未接入调度",
  "no-runner": "等待 Runner",
  cancelled: "入队已取消",
};

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "main", id: "qqbot.page" }, QQBotPage);
}

function QQBotPage({ apiBase }: SlotProps) {
  const [status, setStatus] = useState<QQBotStatus>();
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
        if (!response.ok) throw new Error("无法读取 QQ Bot 状态，正在重试。");
        const next: QQBotStatus = await response.json();
        if (controller.signal.aborted) return;
        setStatus(next);
        setReadError("");
      } catch {
        if (!controller.signal.aborted) setReadError("无法读取 QQ Bot 状态，正在重试。");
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
        throw new Error(typeof result?.error === "string" ? result.error : "QQ Bot 操作失败。");
      }
      const result: QQBotStatus = await response.json();
      setStatus(result);
      return true;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "QQ Bot 操作失败。");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveCredentials(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (await update("/credentials", "PUT", { appId: data.get("appId"), clientSecret: data.get("clientSecret") })) {
      form.reset();
    }
  }

  return (
    <section className="plugin-page" aria-label="QQ Bot">
      {(readError || actionError) && <p className="error" role="alert">{actionError || readError}</p>}
      {!status && !readError && <p className="muted">正在读取 QQ Bot 状态…</p>}
      {status && (
        <>
          <dl className="metric-grid">
            <div className="metric-card">
              <dt>QQ Gateway</dt>
              <dd>{connectionLabels[status.connection.state]}</dd>
            </div>
            <div className="metric-card">
              <dt>消息调度</dt>
              <dd>{status.dispatch ? status.dispatch.runnerName ?? "等待 Runner" : "未接入"}</dd>
            </div>
          </dl>
          {status.connection.state === "error" && <p className="error" role="alert">{status.connection.message}</p>}
          <div className="inline-actions">
            <button className="button secondary" type="button" disabled={busy || !status.hasSecret}
              onClick={() => void update("/connection", "PUT", { enabled: !status.enabled })}>
              {status.enabled ? "断开连接" : "连接"}
            </button>
            {status.connection.state === "error" && (
              <button className="button secondary" type="button" disabled={busy}
                onClick={() => void update("/connection", "PUT", { enabled: true })}>重新连接</button>
            )}
          </div>
          <section>
            <h2>扫码绑定</h2>
            {status.binding.state === "starting" && <p className="muted">正在生成二维码…</p>}
            {status.binding.state === "waiting" && (
              <>
                <p>使用手机 QQ 扫描二维码并确认授权。</p>
                <QRCodeSVG value={status.binding.url} size={216} marginSize={4} title="QQ Bot 绑定二维码" />
              </>
            )}
            {status.binding.state === "bound" && <p>扫码绑定成功，凭证已保存。</p>}
            {status.binding.state === "error" && <p className="error" role="alert">{status.binding.message}</p>}
            {status.binding.state === "starting" || status.binding.state === "waiting" ? (
              <button className="button secondary" type="button" disabled={busy}
                onClick={() => void update("/binding", "DELETE")}>取消绑定</button>
            ) : (
              <button className="button" type="button" disabled={busy}
                onClick={() => void update("/binding", "POST")}>{status.hasSecret ? "重新扫码绑定" : "生成绑定二维码"}</button>
            )}
          </section>
          <details>
            <summary>手动配置凭证</summary>
            <form key={status.appId} onSubmit={(event) => void saveCredentials(event)}>
              <label className="field">
                App ID
                <input name="appId" defaultValue={status.appId} required maxLength={256} disabled={busy} />
              </label>
              <label className="field">
                Client Secret
                <input name="clientSecret" type="password" autoComplete="new-password" maxLength={512} disabled={busy}
                  placeholder={status.hasSecret ? "同一 App ID 留空可保留原密钥" : "请输入 Client Secret"} />
              </label>
              <button className="button secondary" type="submit" disabled={busy}>保存并连接</button>
            </form>
          </details>
          <section>
            <h2>最近消息</h2>
            {!status.messages.length && <p className="muted">还没有收到消息。</p>}
            <ul className="note-list">
              {status.messages.map((message) => (
                <li className="note-card" key={`${message.sessionId}:${message.id}`}>
                  <p className="note-text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {message.text || `附件 × ${message.attachments}`}
                  </p>
                  <div className="note-meta">
                    <time dateTime={message.receivedAt}>{new Date(message.receivedAt).toLocaleString("zh-CN")}</time>
                    <span>{outcomes[message.outcome]}{message.triggersReply ? "" : " · 仅上下文"}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </section>
  );
}
