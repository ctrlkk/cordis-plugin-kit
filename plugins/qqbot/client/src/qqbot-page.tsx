import type { SlotProps } from "cordis-plugin-sdk/client";
import { useEffect, useState, type SubmitEvent } from "react";
import type { QQBotConfigInput, QQBotSnapshot } from "../../shared/types.ts";
import { QQBotBinding } from "./qqbot-binding.tsx";

const statusLabels: Record<QQBotSnapshot["status"], string> = {
  disabled: "未启用",
  connecting: "正在连接",
  connected: "已连接",
  reconnecting: "正在重连",
  error: "连接失败",
};

const dispatchLabels: Record<QQBotSnapshot["dispatchStatus"], string> = {
  detached: "未接入主消息调度",
  "waiting-agent": "等待 Agent 执行器",
  ready: "已接入主消息调度",
};

async function readSnapshot(response: Response): Promise<QQBotSnapshot> {
  if (response.ok) return response.json();
  const problem = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(problem?.error ?? "QQ Bot 请求失败，请稍后重试。");
}

export function QQBotPage({ apiBase }: SlotProps) {
  const [snapshot, setSnapshot] = useState<QQBotSnapshot>();
  const [draft, setDraft] = useState<QQBotConfigInput>();
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [bindingError, setBindingError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const response = await fetch(`${apiBase}/`, { signal: controller.signal });
        const next = await readSnapshot(response);
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error instanceof Error ? error.message : "读取 QQ Bot 状态失败。");
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, busy]);

  const form = draft ?? {
    enabled: snapshot?.config.enabled ?? false,
    appId: snapshot?.config.appId ?? "",
    clientSecret: "",
  };
  const hasMatchingSecret = snapshot?.config.hasClientSecret && form.appId.trim() === snapshot.config.appId;

  function edit(fields: Partial<QQBotConfigInput>) {
    setDraft({ ...form, ...fields });
    setSaved(false);
    setSaveError("");
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || busy) return;
    setBusy(true);
    setSaveError("");
    try {
      const response = await fetch(`${apiBase}/config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      setSnapshot(await readSnapshot(response));
      setDraft(undefined);
      setBindingError("");
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存 QQ Bot 配置失败。");
    } finally {
      setBusy(false);
    }
  }

  async function changeBinding(method: "POST" | "DELETE") {
    if (!snapshot || busy) return;
    setBusy(true);
    setBindingError("");
    setSaved(false);
    try {
      const response = await fetch(`${apiBase}/binding`, { method });
      setSnapshot(await readSnapshot(response));
    } catch (error) {
      setBindingError(error instanceof Error ? error.message : "无法操作 QQ Bot 扫码绑定。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="QQ Bot 渠道设置">
      <div className="section-heading">
        <h2>连接设置</h2>
        <output className="status">{snapshot ? statusLabels[snapshot.status] : "读取中"}</output>
      </div>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {snapshot?.error && <p className="error" role="alert">{snapshot.error}</p>}
      <QQBotBinding
        binding={snapshot?.binding}
        hasCredentials={snapshot?.config.hasClientSecret ?? false}
        busy={busy}
        actionError={bindingError}
        onStart={() => void changeBinding("POST")}
        onCancel={() => void changeBinding("DELETE")}
      />
      <form onSubmit={save} autoComplete="off">
        <div className="section-heading"><h2>手动填写凭证</h2></div>
        <label className="field">
          <span>App ID</span>
          <input
            value={form.appId}
            disabled={!snapshot || busy}
            required={form.enabled}
            onChange={(event) => edit({ appId: event.target.value })}
          />
        </label>
        <label className="field">
          <span>Client Secret</span>
          <input
            type="password"
            autoComplete="new-password"
            value={form.clientSecret}
            disabled={!snapshot || busy}
            required={form.enabled && !hasMatchingSecret}
            placeholder={hasMatchingSecret ? "已保存，留空保留" : "输入 QQ 开放平台的 Client Secret"}
            onChange={(event) => edit({ clientSecret: event.target.value })}
          />
        </label>
        <div className="inline-actions">
          <label>
            <input
              type="checkbox"
              checked={form.enabled}
              disabled={!snapshot || busy}
              onChange={(event) => edit({ enabled: event.target.checked })}
            />{" "}
            启用 QQ Bot 连接
          </label>
          <button type="submit" className="button" disabled={!snapshot || busy || (!draft && snapshot.status !== "error")}>
            {busy ? "处理中…" : !draft && snapshot?.status === "error" ? "重试连接" : "保存配置"}
          </button>
          {saved && <output className="muted">配置已保存</output>}
        </div>
        {saveError && <p className="error" role="alert">{saveError}</p>}
      </form>
      <section className="activity-section" aria-label="最近收到的消息">
        <div className="section-heading"><h2>最近收到的消息</h2></div>
        <p className="muted">
          {snapshot ? `${dispatchLabels[snapshot.dispatchStatus]}。消息仅在当前插件实例中预览。` : "正在读取消息预览。"}
        </p>
        {snapshot && snapshot.messages.length === 0 && <p className="empty-state">还没有收到消息。</p>}
        <ul className="qqbot-messages">
          {snapshot?.messages.map((message) => (
            <li key={JSON.stringify([message.sessionId, message.id])}>
              <p>{message.content || "（无文本）"}</p>
              <div className="qqbot-message-meta muted">
                <span>
                  {message.sessionId}
                  {message.attachments > 0 && ` · ${message.attachments} 个附件`}
                </span>
                <time dateTime={message.receivedAt}>{new Date(message.receivedAt).toLocaleString("zh-CN")}</time>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
