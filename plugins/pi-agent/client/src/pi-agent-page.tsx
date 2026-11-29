import type { SlotProps } from "cordis-plugin-sdk/client";
import { Alert, Badge, Button, Field, Input, PageHeader, Select, Status } from "cordis-plugin-sdk/ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { thinkingLevels, type ModelCheck, type PiAgentStatus, type RunOutcome } from "../../shared/status.ts";
import { MarkdownEditor } from "./markdown-editor.tsx";

const outcomeLabels: Record<RunOutcome, string> = { completed: "已完成", failed: "失败", aborted: "已中止" };
const thinkingOptions = thinkingLevels.map((level) => ({ value: level, label: level }));

function ModelBadge({ model }: { model: ModelCheck }) {
  const label =
    model.status === "ok"
      ? "模型可用"
      : model.status === "error"
        ? "模型配置有误"
        : model.status === "checking"
          ? "检查中…"
          : "未检查";
  const tone =
    model.status === "ok" ? "ok" : model.status === "error" ? "fail" : model.status === "checking" ? "warn" : "neutral";
  return <Badge tone={tone}>{label}</Badge>;
}

function FileState({ state }: { state: { path: string; exists: boolean } }) {
  return (
    <li>
      <code>{state.path}</code> <Status tone={state.exists ? "ok" : "fail"}>{state.exists ? "已就位" : "缺失"}</Status>
    </li>
  );
}

function Toggle({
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
      className="pi-switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="pi-switch-track">
        <span className="pi-switch-thumb" />
      </span>
    </button>
  );
}

function ThinkingLevelField({ defaultValue, disabled }: { defaultValue: string; disabled: boolean }) {
  const [value, setValue] = useState(defaultValue);
  return (
    <Field label="思考强度" htmlFor="pi-thinking-level">
      <Select
        id="pi-thinking-level"
        value={value}
        onValueChange={setValue}
        options={thinkingOptions}
        disabled={disabled}
      />
      <input type="hidden" name="thinking_level" value={value} disabled={disabled} />
    </Field>
  );
}

export function PiAgentPage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<PiAgentStatus>(apiBase);
  const [enabled, setEnabled] = useState<{ base: string; value: boolean } | null>(null);
  const base = data ? JSON.stringify(data.settings) : "";
  // 草稿基于某一份服务端快照；快照变化时丢弃未保存的开关修改。
  const enabledDraft = enabled && enabled.base === base ? enabled.value : (data?.settings.enabled ?? false);
  // 编辑器内容不走 FormData；保存时读取最新全文，服务端角色变化时同步。
  const roleRef = useRef("");
  const role = data?.role;
  useEffect(() => {
    if (role !== undefined) roleRef.current = role;
  }, [role]);

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await request(
      "/settings",
      "PUT",
      {
        enabled: enabledDraft,
        model: {
          provider: String(form.get("provider") ?? "").trim(),
          id: String(form.get("id") ?? "").trim(),
          thinking_level: String(form.get("thinking_level") ?? ""),
        },
        splitter: {
          enable: form.get("splitter.enable") === "on",
          max_length: Number(form.get("splitter.max_length")),
          max_sentence_num: Number(form.get("splitter.max_sentence_num")),
          max_split_num: Number(form.get("splitter.max_split_num")),
          remove_bracketed_narration: form.get("splitter.remove_bracketed_narration") === "on",
        },
      },
      "保存 Agent 设置失败。",
    );
    setEnabled(null);
  }

  async function saveRole() {
    await request("/role", "PUT", { role: roleRef.current }, "保存角色提示词失败。");
  }

  async function checkModel() {
    await request("/model/check", "POST", undefined, "检查模型配置失败。");
  }

  const registered = data?.registered && data.agent === "Pi Agent";

  return (
    <section className="plugin-page" aria-label="Pi Agent">
      <PageHeader
        title={meta.name}
        description={meta.description}
        onBack={() => navigate(null)}
        actions={
          <>
            <Button variant="secondary" disabled={busy || !data} onClick={() => void checkModel()}>
              检查模型配置
            </Button>
            <Button type="submit" form="pi-settings" disabled={busy || !data}>
              {busy ? "处理中…" : "保存设置"}
            </Button>
          </>
        }
      />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && (
        <p className="muted" role="status">
          正在读取 Pi Agent 状态…
        </p>
      )}
      {data && (
        <>
          <section className="pi-card" aria-labelledby="pi-status-title">
            <div className="pi-card-head">
              <h2 id="pi-status-title" className="pi-title">
                运行状态 <ModelBadge model={data.model} />
              </h2>
              <Toggle
                checked={enabledDraft}
                label="接入消息调度"
                disabled={busy}
                onChange={(value) => setEnabled({ base, value })}
              />
            </div>
            <div className="pi-card-body">
              <Alert tone={registered ? "ok" : data.registered || data.settings.enabled ? "warn" : "info"}>
                {registered
                  ? "已接入消息调度，渠道消息会交给 Pi Agent 处理。"
                  : data.registered
                    ? `已注册，但调度器当前接入的是「${data.agent ?? "未知"}」。`
                    : data.settings.enabled
                      ? "已启用，但尚未接入消息调度。请确认「消息调度」插件已启用。"
                      : "未启用：不接入消息调度，可以使用调度器的测试 Agent。改动在保存后生效。"}
              </Alert>
              {data.model.status === "error" && <Alert tone="fail">{data.model.error}</Alert>}
              {data.model.status === "ok" && data.model.model && (
                <Alert tone="ok">
                  模型 {data.model.model.provider}/{data.model.model.id} 可用，上下文窗口{" "}
                  {data.model.model.contextWindow}，输入：{data.model.model.input.join("、")}
                  {data.model.model.auth ? `，凭据：${data.model.model.auth}` : ""}。
                </Alert>
              )}
              {data.lastRun && (
                <p className="muted">
                  最近一轮：{outcomeLabels[data.lastRun.outcome]}，{new Date(data.lastRun.at).toLocaleTimeString()}
                  ，耗时 {Math.round(data.lastRun.durationMs / 1000)} 秒
                </p>
              )}
              <div>
                <h3 className="pi-subhead">Pi 配置文件</h3>
                <p className="muted">从 fatfish 的 data/pi 目录复制 models.json 和 auth.json 到插件数据目录后生效。</p>
                <ul className="pi-files">
                  <FileState state={data.files.models} />
                  <FileState state={data.files.auth} />
                </ul>
              </div>
              <details className="pi-details">
                <summary>工作区与工具</summary>
                <div className="pi-details-body">
                  <p className="muted">
                    工作区：<code>{data.workspace.root}</code>
                  </p>
                  <p className="muted">
                    扩展（放在工作区的 .pi/extensions）：
                    {data.workspace.extensions.length ? data.workspace.extensions.join("、") : "无"}
                  </p>
                  <p className="muted">工具：{data.tools.join("、")}</p>
                </div>
              </details>
            </div>
          </section>

          <section className="pi-card" aria-labelledby="pi-settings-title">
            <div className="pi-card-head">
              <h2 id="pi-settings-title" className="pi-title">
                模型与回复
              </h2>
            </div>
            {/* 服务端设置变化时重建表单，未保存的本地修改随之丢弃。 */}
            <form id="pi-settings" className="pi-card-body" key={base} onSubmit={(event) => void saveSettings(event)}>
              <div className="pi-field-grid">
                <Field label="供应商（provider）">
                  <Input name="provider" defaultValue={data.settings.model.provider} required disabled={busy} />
                </Field>
                <Field label="模型 ID">
                  <Input name="id" defaultValue={data.settings.model.id} required disabled={busy} />
                </Field>
                <ThinkingLevelField defaultValue={data.settings.model.thinking_level} disabled={busy} />
              </div>
              <div className="pi-field-grid">
                <Field label="单条消息最大长度">
                  <Input
                    name="splitter.max_length"
                    type="number"
                    defaultValue={data.settings.splitter.max_length}
                    min={1}
                    required
                    disabled={busy}
                  />
                </Field>
                <Field label="最多句数">
                  <Input
                    name="splitter.max_sentence_num"
                    type="number"
                    defaultValue={data.settings.splitter.max_sentence_num}
                    min={1}
                    required
                    disabled={busy}
                  />
                </Field>
                <Field label="最多拆分条数">
                  <Input
                    name="splitter.max_split_num"
                    type="number"
                    defaultValue={data.settings.splitter.max_split_num}
                    min={1}
                    max={100}
                    required
                    disabled={busy}
                  />
                </Field>
              </div>
              <label className="pi-check">
                <input
                  name="splitter.enable"
                  type="checkbox"
                  defaultChecked={data.settings.splitter.enable}
                  disabled={busy}
                />
                <span>把长回复拆成多条消息</span>
              </label>
              <label className="pi-check">
                <input
                  name="splitter.remove_bracketed_narration"
                  type="checkbox"
                  defaultChecked={data.settings.splitter.remove_bracketed_narration}
                  disabled={busy}
                />
                <span>移除括号旁白，例如（轻声）</span>
              </label>
            </form>
          </section>

          <section className="pi-card" aria-labelledby="pi-role-title">
            <div className="pi-card-head">
              <h2 id="pi-role-title" className="pi-title">
                角色提示词
              </h2>
              <Button disabled={busy} onClick={() => void saveRole()}>
                保存提示词
              </Button>
            </div>
            {/* 服务端角色变化时重建编辑器，未保存的本地修改随之丢弃。 */}
            <div className="pi-role-body" key={data.role}>
              <MarkdownEditor
                defaultValue={data.role}
                placeholder="用 Markdown 描述这个 Agent 的性格、语气与行为边界…"
                disabled={busy}
                onChange={(value) => {
                  roleRef.current = value;
                }}
              />
            </div>
          </section>
        </>
      )}
    </section>
  );
}
