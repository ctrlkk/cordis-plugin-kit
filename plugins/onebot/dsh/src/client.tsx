import type { Context } from "@deepseek-ai/cordis";
import type { CredentialInfo, RemoteResult } from "@deepseek-ai/dsh-api-remotes/client";
import type {} from "@deepseek-ai/dsh-client-ui-plugin-manager/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { ConfigForm, ConfigFormSnapshot } from "@deepseek-ai/dsh-client-ui-settings/client";
import {
  Check,
  ChevronDown,
  KeyRound,
  Link2,
  type LucideIcon,
  Monitor,
  Network,
  Plug,
  ShieldCheck,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useState, useSyncExternalStore } from "react";
import { DEFAULT_SNOWLUMA_REPO, DEFAULT_SNOWLUMA_VERSION } from "../../../../packages/snowluma/src/release.ts";
import { styles } from "./client-styles.ts";
import { QQ_ID, TOKEN_REF } from "./settings.ts";

export const inject = ["slots", "configForms", "remote", "remote.credentials"];

type Credentials = {
  describe(refs: string[]): Promise<RemoteResult<Record<string, CredentialInfo>>>;
  set(ref: string, value: string): Promise<RemoteResult<void>>;
};
const release = DEFAULT_SNOWLUMA_VERSION;
const terms = `${DEFAULT_SNOWLUMA_REPO}/blob/${release}`;
const modes = [
  { value: "builtin", title: "内置 SnowLuma", description: "启动本机 QQ NT", icon: Monitor },
  { value: "external", title: "外置 OneBot", description: "连接已有 WebSocket", icon: Network },
] as const;
const allowlists = [
  { name: "private_chats", label: "私聊白名单", placeholder: "每行一个 QQ 号" },
  { name: "groups", label: "群聊白名单", placeholder: "每行一个群号" },
] as const;

function PanelHeading({ id, title, icon: Icon }: { id: string; title: string; icon: LucideIcon }) {
  return (
    <h4 className="panel-heading" id={id}>
      <Icon size={17} aria-hidden="true" />
      {title}
    </h4>
  );
}

export function apply(ctx: Context) {
  const credentials: Credentials = ctx.remote.credentials;
  const form = ctx.configForms.get<Record<string, unknown>>("cordis-onebot");
  ctx.effect(() =>
    ctx.slots.inject("plugins.bundle.config", () =>
      ctx.slots.register({ name: "plugins.bundle.config", key: "dsh-cordis-onebot" }, () => (
        <Configuration form={form} credentials={credentials} />
      )),
    ),
  );
}

function asDraft(values: Record<string, unknown> | undefined) {
  return {
    enabled: values?.enabled === true,
    mode: values?.mode === "external" ? "external" : "builtin",
    accept_agreement: values?.accept_agreement === true,
    download_snowluma: values?.download_snowluma === true,
    qq_id: typeof values?.qq_id === "string" ? values.qq_id : "",
    ws_url: typeof values?.ws_url === "string" ? values.ws_url : "",
    private_chats: Array.isArray(values?.private_chats) ? values.private_chats.join("\n") : "",
    groups: Array.isArray(values?.groups) ? values.groups.join("\n") : "",
  } as const;
}

type Draft = ReturnType<typeof asDraft>;
type Setting = keyof Draft;
type OneBotForm = ConfigForm<Record<string, unknown>>;
type SettingsSnapshot = ConfigFormSnapshot<Record<string, unknown>>;

function normalize(draft: Draft) {
  const ids = (value: string) => [...new Set(value.split(/[\s,，]+/).filter(Boolean))];
  return {
    ...draft,
    qq_id: draft.qq_id.trim(),
    ws_url: draft.ws_url.trim(),
    private_chats: ids(draft.private_chats),
    groups: ids(draft.groups),
  };
}

function validate(values: ReturnType<typeof normalize>, changes: Setting[]) {
  const errors: Partial<Record<Setting, string>> = {};
  if (values.qq_id && !QQ_ID.test(values.qq_id)) errors.qq_id = "请输入 5～10 位数字，首位不能为 0；也可留空。";
  if (values.mode === "builtin") {
    if (values.enabled && !values.accept_agreement) errors.accept_agreement = "启用内置模式前，请先同意这两份协议。";
  } else if (values.enabled || changes.includes("ws_url")) {
    const url = URL.parse(values.ws_url);
    if (values.enabled && !values.ws_url) {
      errors.ws_url = "启用外置模式前，请填写 WebSocket 地址。";
    } else if (
      values.ws_url &&
      (!url || !/^wss?:\/\//i.test(values.ws_url) || url.username || url.password || /[?#]/.test(values.ws_url))
    ) {
      errors.ws_url = "请输入有效的 ws:// 或 wss:// 地址，不能包含凭据、查询参数或片段。";
    }
  }
  if (values.private_chats.some((id) => !QQ_ID.test(id))) errors.private_chats = "QQ 号须为 5～10 位，首位不能为 0。";
  if (values.groups.some((id) => !QQ_ID.test(id))) errors.groups = "群号须为 5～10 位，首位不能为 0。";
  return errors;
}

function Configuration({ form, credentials }: { form: OneBotForm; credentials: Credentials }) {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form]);
  const getSnapshot = useCallback(() => form.getSnapshot(), [form]);
  const state = useSyncExternalStore(subscribe, getSnapshot);
  if (state.status === "loading") return <output>正在读取 OneBot 配置…</output>;
  if (state.status !== "ready") return <output>当前无法读取配置，请在下方启用 cordis-onebot 组件。</output>;
  return <ConfigPanel form={form} state={state} credentials={credentials} />;
}

function ConfigPanel({
  form,
  state,
  credentials,
}: {
  form: OneBotForm;
  state: SettingsSnapshot;
  credentials: Credentials;
}) {
  const id = useId();
  const current = asDraft(state.value);
  const [edit, setEdit] = useState<{ draft: Draft; before: Draft; revision: number | undefined }>();
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const draft = edit?.draft ?? current;
  const values = normalize(draft);
  const previous = normalize(edit?.before ?? current);
  const changes = (Object.keys(values) as Setting[]).filter(
    (key) => JSON.stringify(values[key]) !== JSON.stringify(previous[key]),
  );
  const errors = submitted && edit ? validate(values, changes) : {};
  const stale = edit !== undefined && state.revision !== edit.revision;
  const readonly = !state.writable;
  const saveStatus = message || (changes.length ? "有未保存的更改" : "设置保存在当前 DSH 配置中");

  function change(patch: Partial<Draft>) {
    setMessage("");
    setError("");
    setEdit((edit) => {
      const before = edit?.before ?? current;
      const draft = { ...(edit?.draft ?? current), ...patch };
      if ((Object.keys(draft) as Setting[]).every((key) => draft[key] === before[key])) return undefined;
      return { before, draft, revision: edit ? edit.revision : state.revision };
    });
  }

  function reset() {
    setEdit(undefined);
    setSubmitted(false);
    setError("");
    setMessage("");
  }

  function field(name: Setting, hint?: string) {
    return {
      id: `${id}-${name}`,
      name,
      "aria-invalid": Boolean(errors[name]) || undefined,
      "aria-describedby": errors[name] ? `${id}-${name}-error` : hint,
    };
  }

  function fieldError(name: Setting) {
    return (
      errors[name] && (
        <p id={`${id}-${name}-error`} className="error" role="alert">
          {errors[name]}
        </p>
      )
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || stale || saving || readonly || !changes.length) return;
    setSubmitted(true);
    setError("");
    const invalid = Object.keys(validate(values, changes))[0];
    if (invalid) {
      const control = event.currentTarget.elements.namedItem(invalid);
      if (control instanceof HTMLElement) control.focus();
      return;
    }
    setSaving(true);
    try {
      const accepted = await form.mutate(
        changes.map((key) => ({ op: "set", path: [key], value: values[key] })),
        edit.revision,
      );
      if (accepted) {
        reset();
        setMessage(
          values.mode === "external" && values.ws_url && (changes.includes("mode") || changes.includes("ws_url"))
            ? "配置已保存。可在下方设置网关令牌。"
            : "配置已保存。",
        );
      } else {
        setError("DSH 未能保存配置，请重试。");
      }
    } catch {
      setError("无法保存配置，请检查与 DSH 的连接。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="cordis-onebot-settings">
      <style>{styles}</style>
      <form onSubmit={save} aria-label="OneBot 配置" aria-busy={saving}>
        <div className="channel-bar">
          <span className="channel-icon" aria-hidden="true">
            <Plug size={22} />
          </span>
          <div className="channel-copy">
            <h3>QQ 渠道配置</h3>
            <p className="hint">让 DSH 在 QQ 中接收消息并回复。</p>
          </div>
          <div className="channel-controls">
            <span className="badge" data-enabled={current.enabled}>
              {current.enabled ? "配置已启用" : "配置未启用"}
            </span>
            <label className="switch">
              <input
                className="visually-hidden"
                type="checkbox"
                role="switch"
                aria-checked={draft.enabled}
                disabled={saving || readonly}
                checked={draft.enabled}
                onChange={(event) => change({ enabled: event.target.checked })}
              />
              <span className="visually-hidden">启用 OneBot 渠道</span>
              <span className="track" aria-hidden="true" />
            </label>
          </div>
        </div>
        <div className="panels">
          <fieldset className="panel" aria-labelledby={`${id}-connection`} disabled={saving || readonly}>
            <PanelHeading id={`${id}-connection`} title="连接方式" icon={Link2} />
            <fieldset className="modes">
              <legend className="visually-hidden">连接模式</legend>
              {modes.map(({ value, title, description, icon: Icon }) => (
                <label className="mode" data-selected={draft.mode === value} key={value}>
                  <input
                    className="visually-hidden"
                    type="radio"
                    name={`${id}-mode`}
                    value={value}
                    aria-labelledby={`${id}-${value}-title`}
                    aria-describedby={`${id}-${value}-description`}
                    checked={draft.mode === value}
                    onChange={() => change({ mode: value })}
                  />
                  <Icon className="mode-icon" size={18} aria-hidden="true" />
                  <span className="mode-title" id={`${id}-${value}-title`}>
                    {title}
                  </span>
                  <span className="hint" id={`${id}-${value}-description`}>
                    {description}
                  </span>
                  {draft.mode === value && <Check className="mode-check" size={15} aria-hidden="true" />}
                </label>
              ))}
            </fieldset>
            {draft.mode === "external" && (
              <div className="field">
                <label htmlFor={`${id}-ws_url`}>OneBot WebSocket 地址</label>
                <input
                  {...field("ws_url", `${id}-ws-hint`)}
                  value={draft.ws_url}
                  inputMode="url"
                  spellCheck={false}
                  placeholder="ws://127.0.0.1:3001/"
                  onChange={(event) => change({ ws_url: event.target.value })}
                />
                <p className="hint" id={`${id}-ws-hint`}>
                  填写正向 WebSocket 地址，跨主机建议使用 wss://。
                </p>
                {fieldError("ws_url")}
              </div>
            )}
            <div className="field">
              <label htmlFor={`${id}-qq_id`}>
                机器人 QQ 号 <span className="optional">可选</span>
              </label>
              <input
                {...field("qq_id", `${id}-qq-hint`)}
                value={draft.qq_id}
                inputMode="numeric"
                placeholder="留空则使用登录的 QQ 账号"
                onChange={(event) => change({ qq_id: event.target.value })}
              />
              <p className="hint" id={`${id}-qq-hint`}>
                填写后只接受该账号登录。
              </p>
              {fieldError("qq_id")}
            </div>
            {draft.mode === "builtin" && (
              <div className="setup">
                <div className="setup-title">
                  <strong>SnowLuma 准备</strong>
                  <span className="version">{release}</span>
                </div>
                <p className="hint">本机需安装 QQ NT 和 SnowLuma；启用并保存后，在弹出的 QQ 窗口登录。</p>
                <p className="agreement-links">
                  <a href={`${terms}/EULA.md`} target="_blank" rel="noreferrer">
                    用户许可协议
                  </a>
                  <a href={`${terms}/PRIVACY.md`} target="_blank" rel="noreferrer">
                    隐私政策
                  </a>
                </p>
                <label className="check">
                  <input
                    {...field("accept_agreement")}
                    type="checkbox"
                    checked={draft.accept_agreement}
                    onChange={(event) => change({ accept_agreement: event.target.checked, download_snowluma: false })}
                  />
                  我已阅读并同意上述两份协议
                </label>
                {fieldError("accept_agreement")}
                <details className="install">
                  <summary>
                    <span>安装方式</span>
                    <span className="hint">
                      {draft.download_snowluma && draft.accept_agreement ? "自动下载" : "手动安装"}
                    </span>
                    <ChevronDown size={15} aria-hidden="true" />
                  </summary>
                  <div className="install-body">
                    <p className="hint">
                      <a href={`${DEFAULT_SNOWLUMA_REPO}/releases/tag/${release}`} target="_blank" rel="noreferrer">
                        下载发行包
                      </a>
                      ，解压到当前 profile 下的 <code>cordis-onebot/snowluma/{release}/</code>。
                    </p>
                    <label className="check">
                      <input
                        type="checkbox"
                        disabled={!draft.accept_agreement}
                        checked={draft.accept_agreement && draft.download_snowluma}
                        onChange={(event) => change({ download_snowluma: event.target.checked })}
                      />
                      我已取得书面授权，允许自动下载并校验
                    </label>
                  </div>
                </details>
              </div>
            )}
          </fieldset>
          <fieldset className="panel" aria-labelledby={`${id}-access`} disabled={saving || readonly}>
            <PanelHeading id={`${id}-access`} title="消息范围" icon={ShieldCheck} />
            <p className="hint">只回复白名单中的消息。每行一个号码，也可用逗号分隔；留空则不回复。</p>
            {allowlists.map(({ name, label, placeholder }) => (
              <div className="field" key={name}>
                <div className="field-title">
                  <label htmlFor={`${id}-${name}`}>{label}</label>
                  <span className="badge">{values[name].filter((item) => QQ_ID.test(item)).length} 个</span>
                </div>
                <textarea
                  {...field(name, name === "groups" ? `${id}-groups-hint` : undefined)}
                  rows={3}
                  placeholder={placeholder}
                  value={draft[name]}
                  onChange={(event) => change({ [name]: event.target.value })}
                />
                {name === "groups" && (
                  <p className="hint" id={`${id}-groups-hint`}>
                    群内还需要 @ 机器人。
                  </p>
                )}
                {fieldError(name)}
              </div>
            ))}
          </fieldset>
        </div>
        <div className="save-bar">
          <div className="save-status">
            {stale && !saving ? (
              <p className="error" role="alert">
                配置已在别处更新。载入最新配置会丢弃本页未保存的更改。
              </p>
            ) : error && !stale ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : (
              <output className={message ? "success" : "hint"}>
                {readonly ? "当前 DSH 会话只能查看配置。" : saveStatus}
              </output>
            )}
          </div>
          <div className="actions">
            {edit && (
              <button type="button" disabled={saving} onClick={reset}>
                {stale ? "载入最新配置" : "撤销更改"}
              </button>
            )}
            <button className="primary" type="submit" disabled={!changes.length || stale || saving || readonly}>
              {saving ? "保存中…" : "保存配置"}
            </button>
          </div>
        </div>
      </form>
      {draft.mode === "external" && (
        <TokenPanel
          key={current.ws_url}
          credentials={credentials}
          pendingConnection={!values.ws_url || current.mode !== "external" || values.ws_url !== current.ws_url.trim()}
          disabled={readonly || stale || saving}
        />
      )}
    </div>
  );
}

function TokenPanel({
  credentials,
  pendingConnection,
  disabled,
}: {
  credentials: Credentials;
  pendingConnection: boolean;
  disabled: boolean;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [info, setInfo] = useState<CredentialInfo | null>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const locked = pendingConnection || disabled || !info?.writable || saving;

  useEffect(() => {
    if (pendingConnection) return;
    let active = true;
    void credentials
      .describe([TOKEN_REF])
      .then((result) => {
        if (active) setInfo(result.ok ? (result.value[TOKEN_REF] ?? null) : null);
      })
      .catch(() => {
        if (active) setInfo(null);
      });
    return () => {
      active = false;
    };
  }, [credentials, pendingConnection, attempt]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const token = value.trim();
    if (!token || locked) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const result = await credentials.set(TOKEN_REF, token);
      if (!result.ok) {
        setMessage({ text: "DSH 未能保存令牌，请检查凭据服务。", error: true });
        return;
      }
      setValue("");
      setInfo({ configured: true, writable: true });
      setMessage({ text: "令牌已保存。" });
    } catch {
      setMessage({ text: "无法保存令牌，请检查与 DSH 的连接。", error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="panel token-panel" onSubmit={save} aria-labelledby={`${id}-heading`} aria-busy={saving}>
      <PanelHeading id={`${id}-heading`} icon={KeyRound} title="外置 OneBot 令牌" />
      {pendingConnection ? (
        <p className="hint">请先保存外置连接模式和 WebSocket 地址，再配置令牌。</p>
      ) : (
        <>
          <output className="hint">
            {info === undefined && "正在读取凭据状态…"}
            {info === null && "无法读取凭据状态。"}
            {info?.source === "env" && "正在使用 CORDIS_ONEBOT_TOKEN 环境变量。保存新令牌会优先使用已保存的值。"}
            {info && info.source !== "env" && (info.configured ? "已配置令牌，原值不会显示。" : "尚未配置令牌。")}
            {info && !info.writable && " 当前凭据服务为只读。"}
          </output>
          {info === null ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setInfo(undefined);
                setAttempt(attempt + 1);
              }}
            >
              重新读取
            </button>
          ) : (
            <div className="token-controls">
              <label className="field" htmlFor={`${id}-token`}>
                新令牌
                <input
                  id={`${id}-token`}
                  type="password"
                  autoComplete="new-password"
                  disabled={locked}
                  value={value}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setMessage(undefined);
                  }}
                />
              </label>
              <button type="submit" disabled={locked || !value.trim()}>
                {saving ? "保存中…" : "保存令牌"}
              </button>
            </div>
          )}
          {message?.error && (
            <p className="error" role="alert">
              {message.text}
            </p>
          )}
          {message && !message.error && <output className="success">{message.text}</output>}
        </>
      )}
    </form>
  );
}
