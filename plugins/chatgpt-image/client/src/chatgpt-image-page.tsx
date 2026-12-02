import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, PageHeader, TextButton } from "cordis-plugin-sdk/ui";
import { useState } from "react";
import type { ChatGPTConfigInput, ChatGPTSnapshot, CodexLoginMethod } from "../../shared/config.ts";

export function ChatGPTImagePage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<ChatGPTSnapshot>(apiBase);
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [authorization, setAuthorization] = useState<ChatGPTSnapshot["authorization"]>();
  const [callback, setCallback] = useState("");
  const base = data ? JSON.stringify({ token_configured: data.token_configured }) : "";
  const current = draft && draft.base === base ? draft.value : "";
  const loginId = data?.oauth.login_id;
  const activeAuthorization = authorization?.id === loginId ? authorization : undefined;

  async function startLogin(method: CodexLoginMethod) {
    const result = await request(`/oauth/login?method=${method}`, "PUT", undefined, "发起 Codex 登录失败。");
    setAuthorization(result?.authorization);
    setCallback("");
  }

  async function submitCallback() {
    if (!loginId || activeAuthorization?.method !== "browser" || !callback.trim()) return;
    const result = await request(`/oauth/login/${loginId}/callback`, "PUT", { url: callback }, "提交回调 URL 失败。");
    if (result) setCallback("");
  }

  async function cancelLogin() {
    if (!loginId) return;
    const result = await request(`/oauth/login/${loginId}`, "DELETE", undefined, "取消登录失败。");
    if (result) {
      setAuthorization(undefined);
      setCallback("");
    }
  }

  async function save() {
    // 留空表示保持原值；已保存的凭证不会回传到页面。
    const payload: ChatGPTConfigInput = { token: current || undefined };
    const result = await request("/config", "PUT", payload, "保存 ChatGPT 画图配置失败。");
    if (result) setDraft(null);
  }

  async function clear() {
    const result = await request("/config", "PUT", { token: null }, "清除 ChatGPT 凭证失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current;

  return (
    <section className="plugin-page" aria-label="ChatGPT 画图">
      <PageHeader
        title={meta.name}
        description={meta.description}
        onBack={() => navigate(null)}
        actions={
          <Button disabled={busy || !dirty} onClick={() => void save()}>
            {busy ? "处理中…" : "保存配置"}
          </Button>
        }
      />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && <p className="muted">正在读取 ChatGPT 画图配置…</p>}
      {data && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">ChatGPT Codex 授权</div>
              <p className="muted">
                {data.oauth.external
                  ? "此插件使用服务端指定的 Pi 授权文件。请在 Pi 中登录或更换账号。"
                  : "使用 ChatGPT 账号登录。插件会优先用 OAuth 授权生图，并在凭证临近过期时自动刷新。"}
              </p>
            </div>
            <span className={data.oauth.configured ? "jm-login-ok" : "muted"}>
              {loginId ? "等待授权" : data.oauth.configured ? "已授权" : "未授权"}
            </span>
          </div>
          {!data.oauth.external && (
            <div className="channel-card-body">
              <div className="inline-actions">
                {loginId ? (
                  <TextButton type="button" disabled={busy} onClick={() => void cancelLogin()}>
                    取消登录
                  </TextButton>
                ) : (
                  <>
                    <Button type="button" disabled={busy} onClick={() => void startLogin("browser")}>
                      浏览器登录
                    </Button>
                    <TextButton type="button" disabled={busy} onClick={() => void startLogin("device_code")}>
                      设备码登录（远程服务器）
                    </TextButton>
                    {data.oauth.configured && (
                      <TextButton
                        type="button"
                        disabled={busy}
                        onClick={() => void request("/oauth", "DELETE", undefined, "清除 Codex 授权失败。")}
                      >
                        清除授权
                      </TextButton>
                    )}
                  </>
                )}
              </div>
              {activeAuthorization && (
                <p>
                  <TextButton href={activeAuthorization.url} target="_blank" rel="noopener noreferrer">
                    打开 OpenAI 授权页面
                  </TextButton>
                </p>
              )}
              {activeAuthorization?.method === "device_code" && (
                <p>
                  在 OpenAI 授权页面输入设备码 <code>{activeAuthorization.user_code}</code>，完成后此处会自动更新。
                </p>
              )}
              {activeAuthorization?.method === "browser" && (
                <>
                  <Field
                    label="回调 URL（仅在登录未自动完成时填写）"
                    hint="远程部署或浏览器无法连接本机 1455 端口时，请从地址栏复制完整的回调 URL。"
                  >
                    <Input
                      type="password"
                      value={callback}
                      autoComplete="off"
                      disabled={busy}
                      onChange={(event) => setCallback(event.target.value)}
                    />
                  </Field>
                  <TextButton type="button" disabled={busy || !callback.trim()} onClick={() => void submitCallback()}>
                    提交回调 URL
                  </TextButton>
                </>
              )}
              {loginId && !activeAuthorization && <p className="muted">请在发起登录的页面继续，或取消后重新登录。</p>}
            </div>
          )}
          {data.oauth.error && <Alert tone="fail">{data.oauth.error}</Alert>}
        </div>
      )}
      {data && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>手动配置 access token</span>
              </div>
              <p className="muted">
                未配置 OAuth 时，可使用已有的 Codex access token（JWT）。生图额度与公开的 Images API 不同。
              </p>
            </div>
            <span className={data.token_configured ? "jm-login-ok" : "muted"}>
              {data.token_configured ? "已配置凭证" : "未配置凭证"}
            </span>
          </div>
          <div className="channel-card-body">
            <Field label="Codex access token" hint="只粘贴 token 本身，不要包含 Bearer 前缀。">
              <Input
                id="chatgpt-image-token"
                type="password"
                value={current}
                autoComplete="new-password"
                placeholder={data.token_configured ? "已保存（留空保持不变）" : "粘贴 Codex access token"}
                disabled={busy}
                onChange={(event) => setDraft({ base, value: event.target.value })}
              />
            </Field>
            {data.token_configured && (
              <div className="inline-actions">
                <TextButton type="button" disabled={busy} onClick={() => void clear()}>
                  清除凭证
                </TextButton>
              </div>
            )}
            <Alert tone="info">
              Token 需要包含 chatgpt_account_id 声明，否则无法确定请求的账号。凭证失效时请回到本页面更新。
            </Alert>
          </div>
        </div>
      )}
    </section>
  );
}
