import type { SlotProps } from "cordis-plugin-sdk/client";
import { type FormEvent, useState } from "react";
import { thinkingLevels, type ModelCheck, type PiAgentStatus, type RunOutcome } from "../../shared/status.ts";
import { usePluginPolling } from "cordis-plugin-sdk/react";

const outcomeLabels: Record<RunOutcome, string> = { completed: "已完成", failed: "失败", aborted: "已中止" };

function ModelBadge({ model }: { model: ModelCheck }) {
  const label =
    model.status === "ok"
      ? "模型可用"
      : model.status === "error"
        ? "模型配置有误"
        : model.status === "checking"
          ? "检查中…"
          : "未检查";
  return (
    <span
      className={`pi-badge ${model.status === "ok" ? "ready" : model.status === "error" ? "failed" : model.status === "checking" ? "pending" : ""}`}
    >
      {label}
    </span>
  );
}

function FileState({ state }: { state: { path: string; exists: boolean } }) {
  return (
    <li>
      <code>{state.path}</code>{" "}
      <span className={state.exists ? "pi-ok" : "pi-missing"}>{state.exists ? "已就位" : "缺失"}</span>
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

export function PiAgentPage({ apiBase }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<PiAgentStatus>(apiBase);
  const [enabled, setEnabled] = useState<{ base: string; value: boolean } | null>(null);
  const base = data ? JSON.stringify(data.settings) : "";
  // 草稿基于某一份服务端快照；快照变化时丢弃未保存的开关修改。
  const enabledDraft = enabled && enabled.base === base ? enabled.value : (data?.settings.enabled ?? false);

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

  async function saveRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await request("/role", "PUT", { role: String(form.get("role") ?? "") }, "保存角色提示词失败。");
  }

  async function checkModel() {
    await request("/model/check", "POST", undefined, "检查模型配置失败。");
  }

  return (
    <section className="plugin-page" aria-label="Pi Agent">
      <div className="page-heading">
        <div>
          <h2>Pi Agent</h2>
          <p className="muted">基于 pi coding agent 的对话 Agent：在共享工作区里读写文件、调用工具，接入消息调度。</p>
        </div>
        <div className="inline-actions">
          <button className="button secondary" type="button" disabled={busy || !data} onClick={() => void checkModel()}>
            检查模型配置
          </button>
          <button className="button" type="submit" form="pi-settings" disabled={busy || !data}>
            {busy ? "处理中…" : "保存设置"}
          </button>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p className="muted">正在读取 Pi Agent 状态…</p>}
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
              <p className="pi-notice">
                {data.registered
                  ? data.agent === "Pi Agent"
                    ? "已接入消息调度，渠道消息会交给 Pi Agent 处理。"
                    : `已注册，但调度器当前接入的是「${data.agent ?? "未知"}」。`
                  : data.settings.enabled
                    ? "已启用，但尚未接入消息调度。请确认「消息调度」插件已启用。"
                    : "未启用：不接入消息调度，可以使用调度器的测试 Agent。改动在保存后生效。"}
              </p>
              {data.model.status === "error" && (
                <p className="pi-notice failed" role="alert">
                  {data.model.error}
                </p>
              )}
              {data.model.status === "ok" && data.model.model && (
                <p className="pi-notice ready">
                  模型 {data.model.model.provider}/{data.model.model.id} 可用，上下文窗口{" "}
                  {data.model.model.contextWindow}，输入：{data.model.model.input.join("、")}
                  {data.model.model.auth ? `，凭据：${data.model.model.auth}` : ""}。
                </p>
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
                <label className="field">
                  <span>供应商（provider）</span>
                  <input name="provider" defaultValue={data.settings.model.provider} required disabled={busy} />
                </label>
                <label className="field">
                  <span>模型 ID</span>
                  <input name="id" defaultValue={data.settings.model.id} required disabled={busy} />
                </label>
                <label className="field">
                  <span>思考强度</span>
                  <select name="thinking_level" defaultValue={data.settings.model.thinking_level} disabled={busy}>
                    {thinkingLevels.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="pi-field-grid">
                <label className="field">
                  <span>单条消息最大长度</span>
                  <input
                    name="splitter.max_length"
                    type="number"
                    defaultValue={data.settings.splitter.max_length}
                    min={1}
                    required
                    disabled={busy}
                  />
                </label>
                <label className="field">
                  <span>最多句数</span>
                  <input
                    name="splitter.max_sentence_num"
                    type="number"
                    defaultValue={data.settings.splitter.max_sentence_num}
                    min={1}
                    required
                    disabled={busy}
                  />
                </label>
                <label className="field">
                  <span>最多拆分条数</span>
                  <input
                    name="splitter.max_split_num"
                    type="number"
                    defaultValue={data.settings.splitter.max_split_num}
                    min={1}
                    max={100}
                    required
                    disabled={busy}
                  />
                </label>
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
              <button className="button" type="submit" form="pi-role" disabled={busy}>
                保存提示词
              </button>
            </div>
            <form id="pi-role" key={data.role} onSubmit={(event) => void saveRole(event)}>
              <textarea
                className="pi-role"
                name="role"
                defaultValue={data.role}
                rows={12}
                spellCheck={false}
                disabled={busy}
              />
            </form>
          </section>
        </>
      )}
    </section>
  );
}
