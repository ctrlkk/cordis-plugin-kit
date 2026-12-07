import type { SlotProps } from "cordis-plugin-sdk/client";
import { usePluginPolling } from "cordis-plugin-sdk/react";
import { Alert, Badge, Button, PageHeader, Status } from "cordis-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import type { ModelCheck, PiAgentSettings, PiAgentStatus, RunOutcome } from "../../shared/status.ts";
import { MarkdownEditor } from "./markdown-editor.tsx";
import { PiSettingsForm } from "./pi-settings-form.tsx";
import css from "./style.module.css?plugin";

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

export function PiAgentPage({ apiBase, meta, navigate }: SlotProps) {
  const { data, error, busy, request } = usePluginPolling<PiAgentStatus>(apiBase);
  const [checkingModel, setCheckingModel] = useState(false);
  // 编辑器内容不走 FormData；保存时读取最新全文，服务端角色变化时同步。
  const roleRef = useRef("");
  const role = data?.role;
  useEffect(() => {
    if (role !== undefined) roleRef.current = role;
  }, [role]);

  async function saveSettings(settings: PiAgentSettings) {
    return (await request("/settings", "PUT", settings, "保存 Pi Agent 设置失败。")) !== null;
  }

  async function saveRole() {
    await request("/role", "PUT", { role: roleRef.current }, "保存角色提示词失败。");
  }

  async function checkModel() {
    setCheckingModel(true);
    await request("/model/check", "POST", undefined, "检查模型配置失败。");
    setCheckingModel(false);
  }

  const registered = data?.registered && data.agent === "Pi Agent";

  return (
    <section className="plugin-page" aria-label="Pi Agent">
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      {error && <Alert tone="fail">{error}</Alert>}
      {!data && !error && <output className="muted">正在读取 Pi Agent 状态…</output>}
      {data && (
        <>
          <PiSettingsForm settings={data.settings} busy={busy} onSave={saveSettings} />
          <section className={css.card} aria-labelledby="pi-status-title">
            <div className={css.cardHead}>
              <h2 id="pi-status-title" className={css.title}>
                运行状态 <ModelBadge model={data.model} />
              </h2>
              <Button variant="secondary" disabled={busy} onClick={() => void checkModel()}>
                {checkingModel ? "正在检查…" : "检查已保存的模型"}
              </Button>
            </div>
            <div className={css.cardBody}>
              <Alert tone={registered ? "ok" : data.registered || data.settings.enabled ? "warn" : "info"}>
                {registered
                  ? "已接入消息调度，渠道消息会交给 Pi Agent 处理。"
                  : data.registered
                    ? `已注册，但调度器当前接入的是「${data.agent ?? "未知"}」。`
                    : data.settings.enabled
                      ? "已启用，但尚未接入消息调度。请确认「消息调度」插件已启用。"
                      : "未启用：不接入消息调度。改动在保存后生效。"}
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
                <h3 className={css.subhead}>Pi 配置文件</h3>
                <p className="muted">从 fatfish 的 data/pi 目录复制 models.json 和 auth.json 到插件数据目录后生效。</p>
                <ul className={css.files}>
                  <FileState state={data.files.models} />
                  <FileState state={data.files.auth} />
                </ul>
              </div>
              <details className={css.agentWorkspaceDetails}>
                <summary>工作区与工具</summary>
                <div className={css.agentWorkspaceBody}>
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

          <section className={css.card} aria-labelledby="pi-role-title">
            <div className={css.cardHead}>
              <h2 id="pi-role-title" className={css.title}>
                角色提示词
              </h2>
              <Button disabled={busy} onClick={() => void saveRole()}>
                保存提示词
              </Button>
            </div>
            {/* 服务端角色变化时重建编辑器，未保存的本地修改随之丢弃。 */}
            <div className={css.roleBody} key={data.role}>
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
