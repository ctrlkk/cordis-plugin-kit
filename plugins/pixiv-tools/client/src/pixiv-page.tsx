import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, PageHeader, TextButton } from "cordis-plugin-sdk/ui";
import { useState } from "react";
import type { PixivConfigInput, PixivSnapshot } from "../../shared/config.ts";

interface Draft {
  /** 明文只在编辑框里短暂存在；页面读取快照时不包含 Cookie。 */
  php_sessid: string;
}

function draftOf(_snapshot: PixivSnapshot): Draft {
  return { php_sessid: "" };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function PixivPage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<PixivSnapshot>(apiBase);
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? JSON.stringify(draftOf(data)) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    // 留空表示保持原值；已保存的 Cookie 不会回传到页面。
    const payload: PixivConfigInput = { php_sessid: current.php_sessid || undefined };
    const result = await request("/config", "PUT", payload, "保存 Pixiv 配置失败。");
    if (result) setDraft(null);
  }

  async function clear() {
    const result = await request("/config", "PUT", { php_sessid: null }, "清除 Pixiv 登录 Cookie 失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));

  return (
    <section className="plugin-page" aria-label="Pixiv 工具">
      <PageHeader
        title={meta.name}
        description={meta.description}
        onBack={() => navigate(null)}
        actions={
          <Button disabled={busy || !current || !dirty} onClick={() => void save()}>
            {busy ? "处理中…" : "保存配置"}
          </Button>
        }
      />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && <p className="muted">正在读取 Pixiv 配置…</p>}
      {data && current && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>Pixiv 登录 Cookie（PHPSESSID）</span>
              </div>
              <p className="muted">
                配置登录态后可访问受限作品；留空则匿名访问公开内容。Cookie 保存在本地插件数据目录，不会回传到页面。
              </p>
            </div>
            <span className={data.session_configured ? "jm-login-ok" : "muted"}>
              {data.session_configured ? "已配置登录 Cookie" : "未配置（匿名访问）"}
            </span>
          </div>
          <div className="channel-card-body">
            <Field
              label="PHPSESSID"
              hint="粘贴 Cookie 中 PHPSESSID 对应的值（不是完整的 Cookie 头），保存后立即对所有 Pixiv 工具生效。"
            >
              <Input
                id="pixiv-phpsessid"
                type="password"
                value={current.php_sessid}
                autoComplete="new-password"
                placeholder={data.session_configured ? "已保存（留空保持不变）" : "粘贴 PHPSESSID 的值"}
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, php_sessid: event.target.value }))}
              />
            </Field>
            <p className="muted">
              {data.session_configured && (
                <>
                  <TextButton type="button" disabled={busy} onClick={() => void clear()}>
                    清除登录 Cookie
                  </TextButton>
                  {" · "}
                </>
              )}
              获取方式：浏览器登录 Pixiv 后打开开发者工具 → Application（应用）→ Cookies → www.pixiv.net，复制 PHPSESSID
              的值。
            </p>
            <Alert tone="info">
              Cookie 等同于账号登录凭证，请仅在信任的本机环境中配置；分享日志或截图时请勿包含该值。Cookie
              过期后重新获取并保存即可。
            </Alert>
          </div>
        </div>
      )}
    </section>
  );
}
