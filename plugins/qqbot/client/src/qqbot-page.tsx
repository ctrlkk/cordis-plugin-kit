import type { SlotProps } from "cordis-plugin-sdk/client";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import type { QQBotPublicConfig, QQBotRuntimeStatus, QQBotSnapshot } from "../../shared/status.ts";
import { TagInput } from "./tag-input.tsx";
import { usePluginPolling as usePolling } from "cordis-plugin-sdk/react";

/** 页面上的编辑草稿；密钥留空表示沿用已保存的值。 */
interface Draft {
  enabled: boolean;
  app_id: string;
  app_secret: string;
  admins: string[];
}

const statusLabels: Record<QQBotRuntimeStatus, string> = {
  idle: "等待启动",
  waiting_qr: "等待扫码",
  connecting: "正在连接",
  ready: "已连接",
  failed: "连接失败",
};

function baselineOf(snapshot: QQBotPublicConfig) {
  return JSON.stringify([snapshot.enabled, snapshot.app_id, snapshot.has_secret, snapshot.admins]);
}

function draftOf(snapshot: QQBotPublicConfig): Draft {
  return { enabled: snapshot.enabled, app_id: snapshot.app_id, app_secret: "", admins: snapshot.admins };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function StatusBadge({ status, enabled }: { status: QQBotRuntimeStatus; enabled: boolean }) {
  const tone =
    status === "ready"
      ? "ready"
      : status === "waiting_qr" || status === "connecting"
        ? "pending"
        : status === "failed"
          ? "failed"
          : "";
  return (
    <span className={`qqbot-badge ${tone}`}>{status === "idle" && !enabled ? "未启用" : statusLabels[status]}</span>
  );
}

function Switch({
  checked,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="qqbot-switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>{checked ? "已启用" : "未启用"}</span>
      <span className="qqbot-switch-track">
        <span className="qqbot-switch-thumb" />
      </span>
    </button>
  );
}

function AuthorizationPanel({
  snapshot,
  busy,
  onRelogin,
}: {
  snapshot: QQBotSnapshot;
  busy: boolean;
  onRelogin(): void;
}) {
  const { runtime, enabled, app_id, has_secret } = snapshot;

  if (!enabled && runtime.status === "idle") {
    return <p className="qqbot-notice">启用渠道并保存配置后，可在此处使用 QQ 扫码授权。</p>;
  }

  if (runtime.status === "waiting_qr" && runtime.qrcode_content) {
    return (
      <section className="qqbot-qr-panel" aria-labelledby="qqbot-authorization-title">
        <div>
          <h3 id="qqbot-authorization-title">使用 QQ 扫码授权</h3>
          <p className="muted">扫码成功后，凭证会自动保存到插件配置。</p>
          <div className="inline-actions">
            <a className="text-button" href={runtime.qrcode_content} target="_blank" rel="noopener noreferrer">
              在新窗口打开授权页
            </a>
            <button className="text-button" type="button" disabled={busy} onClick={onRelogin}>
              重新生成二维码
            </button>
          </div>
        </div>
        <div className="qqbot-qr">
          <QRCodeSVG value={runtime.qrcode_content} size={164} level="M" />
        </div>
      </section>
    );
  }

  // 已有完整凭证时服务端拒绝再次扫码，不提供重新扫码入口。
  const canRelogin = !(app_id && has_secret);
  if (runtime.status === "connecting") {
    return <p className="qqbot-notice pending">QQ Bot 正在连接 Gateway…</p>;
  }
  if (runtime.status === "ready") {
    return <p className="qqbot-notice ready">QQ Bot 已连接，正在接收群聊与私聊消息。</p>;
  }
  if (runtime.status === "failed") {
    return (
      <div className="qqbot-failure">
        <p className="qqbot-notice failed" role="alert">
          {runtime.error ?? "QQ Bot 连接失败"}
        </p>
        {canRelogin && (
          <button className="button secondary" type="button" disabled={busy} onClick={onRelogin}>
            重新扫码
          </button>
        )}
      </div>
    );
  }
  return <p className="qqbot-notice">QQ Bot 正在等待启动。</p>;
}

function DispatchNotice({ connected, agent }: { connected: boolean; agent: string | null }) {
  if (!connected) {
    return (
      <p className="qqbot-notice failed" role="status">
        未接入消息调度：收到的消息会被丢弃。请先在插件列表中启用「消息调度」插件。
      </p>
    );
  }
  return (
    <p className="qqbot-notice ready" role="status">
      {agent
        ? `消息将交给「消息调度」处理，当前接入的 Agent：${agent}。`
        : "已接入「消息调度」，当前尚无 Agent 注册，消息会留在队列中等待。"}
    </p>
  );
}

export function QQBotPage({ apiBase }: SlotProps) {
  const { data, error, busy, request } = usePolling<QQBotSnapshot>(apiBase);
  // 草稿基于某一份服务端快照；快照变化（例如扫码后写入凭证）时丢弃未保存的修改。
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? baselineOf(data) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    const result = await request("/config", "PUT", current, "保存 QQ Bot 配置失败。");
    if (result) setDraft(null);
  }

  async function relogin() {
    await request("/login", "POST", undefined, "发起扫码授权失败。");
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));

  return (
    <section className="plugin-page" aria-label="QQ Bot">
      <div className="page-heading">
        <div>
          <h2>QQ Bot</h2>
          <p className="muted">通过 QQ 官方机器人 API 接收群聊和私聊消息，交给消息调度处理。</p>
        </div>
        <button className="button" type="button" disabled={busy || !current || !dirty} onClick={() => void save()}>
          {busy ? "处理中…" : "保存配置"}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p className="muted">正在读取 QQ Bot 状态…</p>}
      {data && current && (
        <div className="qqbot-card">
          <div className="qqbot-card-head">
            <div>
              <div className="qqbot-title">
                <span>QQ 官方机器人</span>
                <StatusBadge status={data.runtime.status} enabled={data.enabled} />
              </div>
              <p className="muted">{data.app_id ? `AppID ${data.app_id}` : "未配置授权凭证"}</p>
            </div>
            <Switch
              checked={current.enabled}
              label="启用 QQ Bot 渠道"
              disabled={busy}
              onChange={(enabled) => edit((value) => ({ ...value, enabled }))}
            />
          </div>
          <div className="qqbot-card-body">
            <AuthorizationPanel snapshot={data} busy={busy} onRelogin={() => void relogin()} />
            <DispatchNotice connected={data.dispatch.connected} agent={data.dispatch.agent} />

            <details className="qqbot-details" open={!!(data.app_id || data.has_secret)}>
              <summary>手动填写凭证</summary>
              <div className="qqbot-field-grid">
                <label className="field">
                  <span>AppID</span>
                  <input
                    placeholder="输入 QQ Bot AppID"
                    value={current.app_id}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, app_id: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>AppSecret</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={data.has_secret ? "已保存，留空则沿用" : "输入 QQ Bot AppSecret"}
                    value={current.app_secret}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, app_secret: event.target.value }))}
                  />
                </label>
              </div>
            </details>

            <section className="qqbot-admins" aria-labelledby="qqbot-admins-title">
              <h3 id="qqbot-admins-title">管理员 OpenID</h3>
              <p className="muted">只有列表中的用户可以使用 /help、/ping 等管理指令。</p>
              <TagInput
                value={current.admins}
                placeholder="输入 OpenID 后按回车"
                ariaLabel="添加管理员 OpenID"
                disabled={busy}
                onChange={(update) => edit((value) => ({ ...value, admins: update(value.admins) }))}
              />
            </section>
          </div>
        </div>
      )}
    </section>
  );
}
