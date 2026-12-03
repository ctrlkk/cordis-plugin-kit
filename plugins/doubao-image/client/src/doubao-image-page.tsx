import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Button, Field, Input, NativeSelect, PageHeader, TextButton } from "cordis-plugin-sdk/ui";
import { useState } from "react";
import type { DoubaoConfigInput, DoubaoMemoryType, DoubaoSnapshot } from "../../shared/config.ts";

interface Draft {
  /** 明文只在编辑框里短暂存在；页面读取快照时不包含凭证。 */
  sessionid: string;
  ttwid: string;
  memory_type: DoubaoMemoryType;
  model: string | null;
}

function draftOf(snapshot: DoubaoSnapshot): Draft {
  return { sessionid: "", ttwid: "", memory_type: snapshot.memory_type, model: snapshot.model };
}

function sameDraft(a: Draft, b: Draft) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const MEMORY_TYPE_OPTIONS = [
  { value: "0", label: "普通会话" },
  { value: "2", label: "单次工具消息" },
];

export function DoubaoImagePage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<DoubaoSnapshot>(apiBase);
  const [draft, setDraft] = useState<{ base: string; value: Draft } | null>(null);
  const base = data ? JSON.stringify(draftOf(data)) : "";
  const current = draft && draft.base === base ? draft.value : data ? draftOf(data) : null;

  function edit(update: (value: Draft) => Draft) {
    if (!current) return;
    setDraft({ base, value: update(current) });
  }

  async function save() {
    if (!current) return;
    // 留空表示保持原值；已保存的凭证不会回传到页面。
    const payload: DoubaoConfigInput = {
      sessionid: current.sessionid || undefined,
      ttwid: current.ttwid || undefined,
      memory_type: current.memory_type,
      model: current.model,
    };
    const result = await request("/config", "PUT", payload, "保存豆包画图配置失败。");
    if (result) setDraft(null);
  }

  async function clear() {
    const result = await request("/config", "PUT", { sessionid: null, ttwid: null }, "清除豆包登录凭证失败。");
    if (result) setDraft(null);
  }

  const dirty = !!data && !!current && !sameDraft(current, draftOf(data));
  const defaultModel = data?.models.find((model) => !model.requires_upgrade);
  const missingModel = current?.model && !data?.models.some((model) => model.key === current.model);

  return (
    <section className="plugin-page" aria-label="豆包画图">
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
      {!data && !error && <p className="muted">正在读取豆包画图配置…</p>}
      {data && current && (
        <div className="channel-card">
          <div className="channel-card-head">
            <div>
              <div className="channel-title">
                <span>豆包网页版登录凭证</span>
              </div>
              <p className="muted">
                登录豆包网页版，打开浏览器开发者工具 → Application（应用）→ Cookies → www.doubao.com，复制
                sessionid（以及可选的 ttwid）的值，填入下方并保存。
              </p>
            </div>
            <span className={data.session_configured ? "jm-login-ok" : "muted"}>
              {data.session_configured ? "已配置登录凭证" : "未配置登录凭证"}
            </span>
          </div>
          <div className="channel-card-body">
            <Field label="sessionid（必需）" hint="只粘贴 sessionid 的值，不要粘贴整个 Cookie 请求头。">
              <Input
                id="doubao-sessionid"
                type="password"
                value={current.sessionid}
                autoComplete="new-password"
                placeholder={data.session_configured ? "已保存（留空保持不变）" : "粘贴 sessionid 的值"}
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, sessionid: event.target.value }))}
              />
            </Field>
            <Field label="ttwid（可选）" hint="同一 Cookie 里的 ttwid 值。">
              <Input
                id="doubao-ttwid"
                type="password"
                value={current.ttwid}
                autoComplete="new-password"
                placeholder={data.ttwid_configured ? "已保存（留空保持不变）" : "粘贴 ttwid 的值（可留空）"}
                disabled={busy}
                onChange={(event) => edit((value) => ({ ...value, ttwid: event.target.value }))}
              />
            </Field>
            {(data.session_configured || data.ttwid_configured) && (
              <div className="inline-actions">
                <TextButton type="button" disabled={busy} onClick={() => void clear()}>
                  清除登录凭证
                </TextButton>
              </div>
            )}
            <Field
              label="生图模型"
              hint={
                data.session_configured
                  ? (data.models_error ?? "默认使用豆包列表中的首个可用模型。")
                  : "保存登录凭证后加载豆包模型列表。"
              }
            >
              <NativeSelect
                id="doubao-image-model"
                aria-label="生图模型"
                options={[
                  { value: "", label: defaultModel ? `默认（${defaultModel.label}）` : "默认（首个可用模型）" },
                ]}
                value={current.model ?? ""}
                disabled={busy || (!data.models.length && current.model === null)}
                onChange={(event) => edit((value) => ({ ...value, model: event.target.value || null }))}
              >
                {data.models.map((model) => (
                  <option key={model.key} value={model.key} disabled={model.requires_upgrade}>
                    {model.label}
                    {model.requires_upgrade ? "（需升级）" : ""}
                  </option>
                ))}
                {missingModel && (
                  <option value={current.model ?? ""} disabled>
                    {current.model}
                    {data.models.length > 0 ? "（当前不可用）" : "（已保存）"}
                  </option>
                )}
              </NativeSelect>
            </Field>
            <Field label="会话模式" hint="选择发送普通会话消息或单次工具消息。">
              <NativeSelect
                id="doubao-memory-type"
                aria-label="会话模式"
                options={MEMORY_TYPE_OPTIONS}
                value={String(current.memory_type)}
                disabled={busy}
                onChange={(event) =>
                  edit((value) => ({ ...value, memory_type: Number(event.target.value) as DoubaoMemoryType }))
                }
              />
            </Field>
            <Alert tone="info">
              图片下载遵循所配置豆包账号的水印设置。可在豆包网页版的「设置 → 通用 → 内容生成与产物设置 → AI
              生成水印管理」中调整「生成的图片、视频」。
            </Alert>
          </div>
        </div>
      )}
    </section>
  );
}
