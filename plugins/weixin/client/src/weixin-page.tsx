import type { SlotProps } from "cordis-plugin-sdk/client";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { usePluginPolling as usePolling } from "cordis-plugin-sdk/react";
import type { WeixinPublicConfig, WeixinRuntimeStatus, WeixinSnapshot } from "../../shared/status.ts";
import { TagInput } from "./tag-input.tsx";

/** 页面上的编辑草稿；token 留空表示沿用已保存的值。 */
interface Draft {
  enabled: boolean;
  account_id: string;
  token: string;
  admins: string[];
}

const statusLabels: Record<WeixinRuntimeStatus, string> = {
  idle: "等待启动",
  waiting_qr: "等待扫码",
  scanned: "已扫码",
  waiting_verify_code: "等待验证码",
  ready: "已连接",
  failed: "连接失败",
};

function baselineOf(snapshot: WeixinPublicConfig) {
  return JSON.stringify([snapshot.enabled, snapshot.account_id, snapshot.has_token, snapshot.admins]);
}

function draftOf(snapshot: WeixinPublicConfig): Draft {
  return { enabled: snapshot.enabled, account_id: snapshot.account_id, token: "", admins: snapshot.admins };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function StatusBadge({ status, enabled }: { status: WeixinRuntimeStatus; enabled: boolean }) {
  const tone =
    status === "ready"
      ? "ready"
      : status === "waiting_qr" || status === "scanned" || status === "waiting_verify_code"
        ? "pending"
        : status === "failed"
          ? "failed"
          : "";
  return (
    <span className={`weixin-badge ${tone}`}>{status === "idle" && !enabled ? "未启用" : statusLabels[status]}</span>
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
      className="weixin-switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>{checked ? "已启用" : "未启用"}</span>
      <span className="weixin-switch-track">
        <span className="weixin-switch-thumb" />
      </span>
    </button>
  );
}

function AuthorizationPanel({
  snapshot,
  busy,
  verifyCode,
  isSubmittingCode,
  onVerifyCodeChange,
  onSubmitCode,
  onRelogin,
}: {
  snapshot: WeixinSnapshot;
  busy: boolean;
  verifyCode: string;
  isSubmittingCode: boolean;
  onVerifyCodeChange(value: string): void;
  onSubmitCode(): void;
  onRelogin(): void;
}) {
  const { runtime, enabled, account_id, has_token } = snapshot;

  if (!enabled && runtime.status === "idle") {
    return <p className="weixin-notice">启用渠道并保存配置后，可在此处使用微信扫码授权。</p>;
  }

  if (runtime.status === "waiting_qr" && runtime.qrcode_content) {
    return (
      <section className="weixin-qr-panel" aria-labelledby="weixin-authorization-title">
        <div>
          <h3 id="weixin-authorization-title">使用微信扫码授权</h3>
          <p className="muted">扫描后请在手机上确认授权；如需验证码，页面会提示输入。</p>
          <div className="inline-actions">
            <a className="text-button" href={runtime.qrcode_content} target="_blank" rel="noopener noreferrer">
              在新窗口打开授权页
            </a>
            <button className="text-button" type="button" disabled={busy} onClick={onRelogin}>
              重新生成二维码
            </button>
          </div>
        </div>
        <div className="weixin-qr">
          <QRCodeSVG value={runtime.qrcode_content} size={164} level="M" />
        </div>
      </section>
    );
  }

  if (runtime.status === "scanned") {
    return <p className="weixin-notice pending">二维码已扫描，正在等待手机确认。</p>;
  }

  if (runtime.status === "waiting_verify_code") {
    return (
      <section className="weixin-verify-panel" aria-labelledby="weixin-verify-code-title">
        <div>
          <h3 id="weixin-verify-code-title">输入微信验证码</h3>
          <p className="muted">请输入微信客户端显示的数字验证码。</p>
        </div>
        <div className="weixin-verify-actions">
          <input
            className="weixin-verify-input"
            inputMode="numeric"
            placeholder="输入验证码"
            value={verifyCode}
            disabled={busy || isSubmittingCode}
            onChange={(event) => onVerifyCodeChange(event.target.value.replaceAll(/\D/g, ""))}
            onKeyDown={(event) => {
              if (event.key === "Enter") onSubmitCode();
            }}
          />
          <button
            className="button"
            type="button"
            disabled={!verifyCode.trim() || isSubmittingCode}
            onClick={onSubmitCode}
          >
            {isSubmittingCode ? "提交中…" : "提交验证码"}
          </button>
        </div>
      </section>
    );
  }

  // 已有完整凭证时服务端拒绝再次扫码，不提供重新扫码入口。
  const canRelogin = !(account_id && has_token);
  if (runtime.status === "ready") {
    return <p className="weixin-notice ready">微信渠道已连接，正在接收私聊消息。</p>;
  }
  if (runtime.status === "failed") {
    return (
      <div className="weixin-failure">
        <p className="weixin-notice failed" role="alert">
          {runtime.error ?? "微信渠道连接失败"}
        </p>
        {canRelogin && (
          <button className="button secondary" type="button" disabled={busy} onClick={onRelogin}>
            重新扫码
          </button>
        )}
      </div>
    );
  }
  return <p className="weixin-notice">微信渠道正在等待启动。</p>;
}

function DispatchNotice({ connected, agent }: { connected: boolean; agent: string | null }) {
  if (!connected) {
    return (
      <p className="weixin-notice failed" role="status">
        未接入消息调度：收到的消息会被丢弃。请先在插件列表中启用「消息调度」插件。
      </p>
    );
  }
  return (
    <p className="weixin-notice ready" role="status">
      {agent
        ? `消息将交给「消息调度」处理，当前接入的 Agent：${agent}。`
        : "已接入「消息调度」，当前尚无 Agent 注册，消息会留在队列中等待。"}
    </p>
  );
}

export function WeixinPage({ apiBase }: SlotProps) {
  const { data, error, busy, request } = usePolling<WeixinSnapshot>(apiBase);
  // 草稿基于某一份服务端快照；快照变化（例如扫码后写入凭证）时丢弃未保存的修改。
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [submittingCode, setSubmittingCode] = useState(false);
  const base = data ? baselineOf(data) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    const result = await request("/config", "PUT", current, "保存 Weixin 配置失败。");
    if (result) setDraft(null);
  }

  async function relogin() {
    await request("/login", "POST", undefined, "发起扫码授权失败。");
    setVerifyCode("");
  }

  async function submitCode() {
    if (!verifyCode.trim()) return;
    setSubmittingCode(true);
    try {
      const result = await request("/verify-code", "POST", { code: verifyCode.trim() }, "提交验证码失败。");
      if (result) setVerifyCode("");
    } finally {
      setSubmittingCode(false);
    }
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));

  return (
    <section className="plugin-page" aria-label="Weixin">
      <div className="page-heading">
        <div>
          <h2>Weixin</h2>
          <p className="muted">通过微信 iLink Bot API 接收私聊消息，交给消息调度处理。</p>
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
      {!data && !error && <p className="muted">正在读取 Weixin 状态…</p>}
      {data && current && (
        <div className="weixin-card">
          <div className="weixin-card-head">
            <div>
              <div className="weixin-title">
                <span>微信机器人</span>
                <StatusBadge status={data.runtime.status} enabled={data.enabled} />
              </div>
              <p className="muted">{data.account_id ? `账号 ${data.account_id}` : "未配置授权凭证"}</p>
            </div>
            <Switch
              checked={current.enabled}
              label="启用微信渠道"
              disabled={busy}
              onChange={(enabled) => edit((value) => ({ ...value, enabled }))}
            />
          </div>
          <div className="weixin-card-body">
            <AuthorizationPanel
              snapshot={data}
              busy={busy}
              verifyCode={verifyCode}
              isSubmittingCode={submittingCode}
              onVerifyCodeChange={setVerifyCode}
              onSubmitCode={() => void submitCode()}
              onRelogin={() => void relogin()}
            />
            <DispatchNotice connected={data.dispatch.connected} agent={data.dispatch.agent} />

            <details className="weixin-details" open={!!(data.account_id || data.has_token)}>
              <summary>手动填写凭证</summary>
              <div className="weixin-field-grid">
                <label className="field">
                  <span>账号 ID</span>
                  <input
                    placeholder="输入 iLink Bot 账号 ID"
                    value={current.account_id}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, account_id: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>Token</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={data.has_token ? "已保存，留空则沿用" : "输入 iLink Bot Token"}
                    value={current.token}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, token: event.target.value }))}
                  />
                </label>
              </div>
            </details>

            <section className="weixin-admins" aria-labelledby="weixin-admins-title">
              <h3 id="weixin-admins-title">管理员用户 ID</h3>
              <p className="muted">只有列表中的用户可以使用 /help、/ping 等管理指令。</p>
              <TagInput
                value={current.admins}
                placeholder="输入用户 ID 后按回车"
                ariaLabel="添加管理员用户 ID"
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
