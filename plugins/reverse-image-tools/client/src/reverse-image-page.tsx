import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, PageHeader, TextButton } from "cordis-plugin-sdk/ui";
import { useState } from "react";
import type { ReverseImageConfigInput, ReverseImageSnapshot } from "../../shared/config.ts";

interface Draft {
  /** 明文只在编辑框里短暂存在；页面读取快照时不包含 Key。 */
  api_key: string;
}

function draftOf(_snapshot: ReverseImageSnapshot): Draft {
  return { api_key: "" };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function ReverseImagePage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<ReverseImageSnapshot>(apiBase);
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? JSON.stringify(draftOf(data)) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    // 留空表示保持原值；已保存的 Key 不会回传到页面。
    const payload: ReverseImageConfigInput = { api_key: current.api_key || undefined };
    const result = await request("/config", "PUT", payload, "保存以图搜图配置失败。");
    if (result) setDraft(null);
  }

  async function clear() {
    const result = await request("/config", "PUT", { api_key: null }, "清除豆包搜索 API Key 失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));

  return (
    <section className="plugin-page" aria-label="以图搜图">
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
      {!data && !error && <p className="muted">正在读取以图搜图配置…</p>}
      {data && current && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>豆包搜索 API Key</span>
              </div>
              <p className="muted">
                配置后 Agent 可使用 reverse_image_search 工具以图搜图。Key 保存在本地插件数据目录，不会回传到页面。
              </p>
            </div>
            <span className={data.key_configured ? "jm-login-ok" : "muted"}>
              {data.key_configured ? "已配置 API Key" : "未配置（工具不可用）"}
            </span>
          </div>
          <div className="channel-card-body">
            <Field
              label="API Key"
              hint="粘贴火山引擎联网搜索控制台创建的 API Key，保存后立即对 reverse_image_search 工具生效。"
            >
              <Input
                id="reverse-image-api-key"
                type="password"
                value={current.api_key}
                autoComplete="new-password"
                placeholder={data.key_configured ? "已保存（留空保持不变）" : "粘贴 API Key"}
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, api_key: event.target.value }))}
              />
            </Field>
            <p className="muted">
              {data.key_configured && (
                <>
                  <TextButton type="button" disabled={busy} onClick={() => void clear()}>
                    清除 API Key
                  </TextButton>
                  {" · "}
                </>
              )}
              获取方式：火山引擎控制台 → 联网搜索（豆包搜索）→ 按量后付费 → 创建 API Key。图搜图（SearchType=visual）仅
              Global 版支持；每个账号每月 500 次免费额度（与 Custom 版共用），超出后按量计费。
            </p>
            <Alert tone="info">
              API Key
              等同于计费凭证，请仅在信任的本机环境中配置；分享日志或截图时请勿包含该值。使用以图搜图时，图片内容会被发送到火山引擎豆包搜索服务，请勿对敏感图片使用。
            </Alert>
          </div>
        </div>
      )}
    </section>
  );
}
