import type { SlotProps } from "cordis-plugin-sdk/client";
import { useState } from "react";
import { usePluginPolling as usePolling } from "cordis-plugin-sdk/react";
import type { OneBotPublicConfig, OneBotRuntimeStatus, OneBotSnapshot } from "../../shared/status.ts";
import { TagInput } from "./tag-input.tsx";

type Scope = { mode: "whitelist" | "blacklist"; ids: string[] };

/** 页面上的编辑草稿；token 留空表示沿用已保存的值。 */
interface Draft {
  enabled: boolean;
  mode: "builtin" | "external";
  snowluma_repo: string;
  accept_agreement: boolean;
  ws_url: string;
  token: string;
  qq_mode: "launch" | "account" | null;
  qq_id: string;
  wake_keywords: string[];
  groups: Scope;
  private_chats: Scope;
  group_members: Scope;
  admins: string[];
  receive_image: boolean;
  receive_video: boolean;
  receive_audio: boolean;
}

const statusLabels: Record<OneBotRuntimeStatus, string> = {
  idle: "等待启动",
  starting: "正在准备",
  connecting: "正在连接",
  external: "已连接（外置 OneBot）",
  ready: "已连接（内置 SnowLuma）",
  offline: "QQ 账号离线",
  failed: "连接失败",
};

function baselineOf(snapshot: OneBotPublicConfig) {
  return JSON.stringify([
    snapshot.enabled,
    snapshot.mode,
    snapshot.snowluma_repo,
    snapshot.accept_agreement,
    snapshot.ws_url,
    snapshot.has_token,
    snapshot.qq_mode,
    snapshot.qq_id,
    snapshot.wake_keywords,
    snapshot.groups,
    snapshot.private_chats,
    snapshot.group_members,
    snapshot.admins,
    snapshot.receive_image,
    snapshot.receive_video,
    snapshot.receive_audio,
  ]);
}

function draftOf(snapshot: OneBotPublicConfig): Draft {
  return {
    enabled: snapshot.enabled,
    mode: snapshot.mode,
    snowluma_repo: snapshot.snowluma_repo,
    accept_agreement: snapshot.accept_agreement,
    ws_url: snapshot.ws_url,
    token: "",
    qq_mode: snapshot.qq_mode,
    qq_id: snapshot.qq_id ?? "",
    wake_keywords: snapshot.wake_keywords,
    groups: snapshot.groups,
    private_chats: snapshot.private_chats,
    group_members: snapshot.group_members,
    admins: snapshot.admins,
    receive_image: snapshot.receive_image,
    receive_video: snapshot.receive_video,
    receive_audio: snapshot.receive_audio,
  };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify({ ...a, token: "" }) === JSON.stringify({ ...b, token: "" });
}

function StatusBadge({ status, enabled }: { status: OneBotRuntimeStatus; enabled: boolean }) {
  const tone =
    status === "ready" || status === "external"
      ? "ready"
      : status === "starting" || status === "connecting"
        ? "pending"
        : status === "failed" || status === "offline"
          ? "failed"
          : "";
  return (
    <span className={`onebot-badge ${tone}`}>{status === "idle" && !enabled ? "未启用" : statusLabels[status]}</span>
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
      className="onebot-switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>{checked ? "已启用" : "未启用"}</span>
      <span className="onebot-switch-track">
        <span className="onebot-switch-thumb" />
      </span>
    </button>
  );
}

function ScopeEditor({
  title,
  hint,
  scope,
  disabled,
  onChange,
}: {
  title: string;
  hint: string;
  scope: Scope;
  disabled?: boolean;
  onChange(scope: Scope): void;
}) {
  return (
    <section className="onebot-scope" aria-label={title}>
      <div className="onebot-scope-head">
        <h3>{title}</h3>
        <select
          className="onebot-select"
          aria-label={`${title}模式`}
          value={scope.mode}
          disabled={disabled}
          onChange={(event) => onChange({ ...scope, mode: event.target.value as Scope["mode"] })}
        >
          <option value="whitelist">白名单</option>
          <option value="blacklist">黑名单</option>
        </select>
      </div>
      <p className="muted">{hint}</p>
      <TagInput
        value={scope.ids}
        placeholder={scope.mode === "whitelist" ? "输入 ID 后按回车" : "输入要排除的 ID 后按回车"}
        ariaLabel={`添加${title} ID`}
        disabled={disabled}
        onChange={(update) => onChange({ ...scope, ids: update(scope.ids) })}
      />
    </section>
  );
}

function RuntimePanel({ runtime, enabled }: { runtime: OneBotSnapshot["runtime"]; enabled: boolean }) {
  if (runtime.status === "idle" && !enabled) {
    return <p className="onebot-notice">启用渠道并保存配置后，服务会自动建立连接。</p>;
  }
  if (runtime.status === "starting") return <p className="onebot-notice pending">正在准备 SnowLuma 运行环境…</p>;
  if (runtime.status === "connecting") return <p className="onebot-notice pending">正在连接 OneBot 服务…</p>;
  if (runtime.status === "ready" || runtime.status === "external") {
    return <p className="onebot-notice ready">OneBot 已连接，正在接收群聊与私聊消息。</p>;
  }
  if (runtime.status === "offline") return <p className="onebot-notice pending">QQ 账号已下线，等待重新上线…</p>;
  if (runtime.status === "failed") {
    return (
      <p className="onebot-notice failed" role="alert">
        {runtime.error ?? "OneBot 连接失败"}
      </p>
    );
  }
  return <p className="onebot-notice">OneBot 正在等待启动。</p>;
}

function DispatchNotice({ connected, agent }: { connected: boolean; agent: string | null }) {
  if (!connected) {
    return (
      <p className="onebot-notice failed" role="status">
        未接入消息调度：收到的消息会被丢弃。请先在插件列表中启用「消息调度」插件。
      </p>
    );
  }
  return (
    <p className="onebot-notice ready" role="status">
      {agent
        ? `消息将交给「消息调度」处理，当前接入的 Agent：${agent}。`
        : "已接入「消息调度」，当前尚无 Agent 注册，消息会留在队列中等待。"}
    </p>
  );
}

export function OneBotPage({ apiBase }: SlotProps) {
  const { data, error, busy, request } = usePolling<OneBotSnapshot>(apiBase);
  // 草稿基于某一份服务端快照；快照变化时丢弃未保存的修改。
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? baselineOf(data) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    const result = await request("/config", "PUT", current, "保存 OneBot 配置失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));

  return (
    <section className="plugin-page" aria-label="OneBot">
      <div className="page-heading">
        <div>
          <h2>OneBot</h2>
          <p className="muted">通过 OneBot 协议接收 QQ 群聊与私聊消息，交给消息调度处理。</p>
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
      {!data && !error && <p className="muted">正在读取 OneBot 状态…</p>}
      {data && current && (
        <div className="onebot-card">
          <div className="onebot-card-head">
            <div>
              <div className="onebot-title">
                <span>OneBot 渠道</span>
                <StatusBadge status={data.runtime.status} enabled={data.enabled} />
              </div>
              <p className="muted">
                {data.mode === "external"
                  ? "外置 OneBot 服务"
                  : `内置 SnowLuma${data.qq_id ? ` · 目标账号 ${data.qq_id}` : " · 等待 QQ 登录"}`}
              </p>
            </div>
            <Switch
              checked={current.enabled}
              label="启用 OneBot 渠道"
              disabled={busy}
              onChange={(enabled) => edit((value) => ({ ...value, enabled }))}
            />
          </div>
          <div className="onebot-card-body">
            <RuntimePanel runtime={data.runtime} enabled={data.enabled} />
            {data.runtime.webui_url && (
              <p className="onebot-notice">
                SnowLuma 管理页面：
                <a href={data.runtime.webui_url} target="_blank" rel="noopener noreferrer">
                  {data.runtime.webui_url}
                </a>
              </p>
            )}
            <DispatchNotice connected={data.dispatch.connected} agent={data.dispatch.agent} />

            <section className="onebot-mode" aria-label="连接模式">
              <h3>连接模式</h3>
              <div className="onebot-mode-options">
                <label className="onebot-radio">
                  <input
                    type="radio"
                    name="onebot-mode"
                    checked={current.mode === "builtin"}
                    disabled={busy}
                    onChange={() => edit((value) => ({ ...value, mode: "builtin" }))}
                  />
                  <span>
                    内置 SnowLuma
                    <small>自动下载并启动 SnowLuma，注入本机 QQ 客户端</small>
                  </span>
                </label>
                <label className="onebot-radio">
                  <input
                    type="radio"
                    name="onebot-mode"
                    checked={current.mode === "external"}
                    disabled={busy}
                    onChange={() => edit((value) => ({ ...value, mode: "external" }))}
                  />
                  <span>
                    外置 OneBot
                    <small>连接已运行的 OneBot 实现（NapCat、Lagrange 等）</small>
                  </span>
                </label>
              </div>
            </section>

            {current.mode === "external" && (
              <div className="onebot-field-grid">
                <label className="field">
                  <span>WebSocket 地址</span>
                  <input
                    placeholder="ws://127.0.0.1:3001"
                    value={current.ws_url}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, ws_url: event.target.value }))}
                  />
                </label>
                <label className="field">
                  <span>访问令牌</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={data.has_token ? "已保存，留空则沿用" : "输入 OneBot access token"}
                    value={current.token}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, token: event.target.value }))}
                  />
                </label>
              </div>
            )}

            {current.mode === "builtin" && (
              <>
                <div className="onebot-field-grid">
                  <label className="field">
                    <span>SnowLuma 仓库</span>
                    <input
                      placeholder="https://github.com/owner/repo"
                      value={current.snowluma_repo}
                      autoComplete="off"
                      disabled={busy}
                      onChange={(event) => edit((value) => ({ ...value, snowluma_repo: event.target.value }))}
                    />
                  </label>
                </div>
                <p className="muted">
                  官方仓库已下架；请填写仍提供 {data.snowluma_version} 发行包的 GitHub 完整链接，留空则使用默认镜像
                  https://github.com/TomyJan/SnowLuma。更换仓库不会自动替换已经安装的发行包。
                </p>
                <div className="onebot-consent" role="group" aria-label="协议同意">
                  <p className="muted">
                    内置模式会下载非官方工具 SnowLuma 并注入 QQ 客户端，可能带来账号风险。启用前请阅读并同意：
                    <a
                      href={`${data.snowluma_repo}/blob/${data.snowluma_version}/EULA.md`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      EULA
                    </a>
                    与
                    <a
                      href={`${data.snowluma_repo}/blob/${data.snowluma_version}/PRIVACY.md`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      隐私政策
                    </a>
                    。
                  </p>
                  <label className="onebot-check">
                    <input
                      type="checkbox"
                      checked={current.accept_agreement}
                      disabled={busy}
                      onChange={(event) => edit((value) => ({ ...value, accept_agreement: event.target.checked }))}
                    />
                    <span>我已阅读并同意 EULA 与隐私政策</span>
                  </label>
                </div>
                <div className="onebot-field-grid">
                  <label className="field">
                    <span>QQ 号（可选）</span>
                    <input
                      placeholder="留空则跟随本次启动的 QQ 登录账号"
                      value={current.qq_id}
                      autoComplete="off"
                      disabled={busy}
                      onChange={(event) =>
                        edit((value) => ({
                          ...value,
                          qq_id: event.target.value.replace(/\D/g, ""),
                          qq_mode: event.target.value ? (value.qq_mode ?? "account") : null,
                        }))
                      }
                    />
                  </label>
                  {current.qq_id && (
                    <label className="field">
                      <span>接入方式</span>
                      <select
                        className="onebot-select"
                        value={current.qq_mode ?? "account"}
                        disabled={busy}
                        onChange={(event) =>
                          edit((value) => ({ ...value, qq_mode: event.target.value as "launch" | "account" }))
                        }
                      >
                        <option value="account">复用已登录的 QQ 进程</option>
                        <option value="launch">由服务启动新的 QQ</option>
                      </select>
                    </label>
                  )}
                </div>
              </>
            )}

            <section aria-label="触发与媒体">
              <h3>触发关键词</h3>
              <p className="muted">群聊中包含任一关键词时触发回复（@机器人 之外的补充方式）。</p>
              <TagInput
                value={current.wake_keywords}
                placeholder="输入关键词后按回车"
                ariaLabel="添加触发关键词"
                disabled={busy}
                onChange={(update) => edit((value) => ({ ...value, wake_keywords: update(value.wake_keywords) }))}
              />
              <div className="onebot-toggles">
                <label className="onebot-check">
                  <input
                    type="checkbox"
                    checked={current.receive_image}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, receive_image: event.target.checked }))}
                  />
                  <span>接收图片（≤5MB）</span>
                </label>
                <label className="onebot-check">
                  <input
                    type="checkbox"
                    checked={current.receive_video}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, receive_video: event.target.checked }))}
                  />
                  <span>接收视频（≤20MB，仅触发消息）</span>
                </label>
                <label className="onebot-check">
                  <input
                    type="checkbox"
                    checked={current.receive_audio}
                    disabled={busy}
                    onChange={(event) => edit((value) => ({ ...value, receive_audio: event.target.checked }))}
                  />
                  <span>接收语音（≤5MB）</span>
                </label>
              </div>
            </section>

            <ScopeEditor
              title="群聊作用域"
              hint="只有白名单中的群（或黑名单之外的群）会处理消息。"
              scope={current.groups}
              disabled={busy}
              onChange={(groups) => edit((value) => ({ ...value, groups }))}
            />
            <ScopeEditor
              title="私聊作用域"
              hint="只有白名单中的用户（或黑名单之外的用户）可以私聊机器人。"
              scope={current.private_chats}
              disabled={busy}
              onChange={(private_chats) => edit((value) => ({ ...value, private_chats }))}
            />
            <ScopeEditor
              title="群成员过滤"
              hint="默认黑名单为空，即所有群成员都可以触发；加入黑名单后这些人发言不再触发回复。"
              scope={current.group_members}
              disabled={busy}
              onChange={(group_members) => edit((value) => ({ ...value, group_members }))}
            />

            <section aria-label="管理员">
              <h3>管理员 QQ 号</h3>
              <p className="muted">只有列表中的用户可以使用 /help、/ping 等管理指令。</p>
              <TagInput
                value={current.admins}
                placeholder="输入 QQ 号后按回车"
                ariaLabel="添加管理员 QQ 号"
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
