import { Alert, Button, Dialog, Field, Input, NativeSelect, Spinner } from "cordis-plugin-sdk/ui";
import { type FormEvent, type InputHTMLAttributes, useState } from "react";
import {
  modelTextMaxLength,
  type PiAgentSettings,
  splitterMax,
  splitterMin,
  type ThinkingLevel,
  thinkingLevels,
} from "../../shared/status.ts";
import css from "./style.module.css?plugin";

const thinkingLabels: Record<ThinkingLevel, string> = {
  off: "关闭（off）",
  minimal: "极低（minimal）",
  low: "低（low）",
  medium: "中（medium）",
  high: "高（high）",
  xhigh: "极高（xhigh）",
  max: "最高（max）",
};
const thinkingOptions = thinkingLevels.map((value) => ({ value, label: thinkingLabels[value] }));
const splitterFields = [
  { name: "max_length", label: "单条消息最大长度" },
  { name: "max_sentence_num", label: "每条消息最多句数" },
  { name: "max_split_num", label: "最多拆分条数" },
] as const;

type LimitField = keyof typeof splitterMax;

function initialLimits(splitter: PiAgentSettings["splitter"]): Record<LimitField, string> {
  return {
    max_length: String(splitter.max_length),
    max_sentence_num: String(splitter.max_sentence_num),
    max_split_num: String(splitter.max_split_num),
  };
}

function modelTextError(value: string) {
  if (value.length === 0) return "此项为必填，不能只输入空格。";
  if (value.length > modelTextMaxLength) return `不能超过 ${modelTextMaxLength} 个字符。`;
  return "";
}

function limitError(value: string, max: number) {
  const number = Number(value);
  if (!value.trim() || !Number.isInteger(number)) return "请输入整数。";
  if (number < splitterMin || number > max) return `请输入 ${splitterMin}–${max} 之间的整数。`;
  return "";
}

function SettingsInput({
  id,
  label,
  hint,
  error,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; hint: string; error: string }) {
  return (
    <Field label={<span id={`${id}-label`}>{label}</span>} htmlFor={id}>
      <Input
        {...input}
        id={id}
        required
        aria-labelledby={`${id}-label`}
        aria-invalid={Boolean(error)}
        aria-describedby={`${id}-message`}
      />
      <small id={`${id}-message`} className={error ? "error" : "muted"} aria-live="polite">
        {error || hint}
      </small>
    </Field>
  );
}

function changesBetween(before: PiAgentSettings, after: PiAgentSettings) {
  const changes = [
    ["接入消息调度", before.enabled, after.enabled],
    ["供应商", before.model.provider, after.model.provider],
    ["模型 ID", before.model.id, after.model.id],
    ["思考强度", thinkingLabels[before.model.thinking_level], thinkingLabels[after.model.thinking_level]],
    ["拆分长回复", before.splitter.enable, after.splitter.enable],
    ...splitterFields.map(({ name, label }) => [label, before.splitter[name], after.splitter[name]] as const),
    ["移除括号旁白", before.splitter.remove_bracketed_narration, after.splitter.remove_bracketed_narration],
  ] as const;
  return changes.filter(([, current, next]) => current !== next);
}

function displayValue(value: string | boolean | number) {
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  return value;
}

export function PiSettingsForm({
  settings,
  busy,
  onSave,
}: {
  settings: PiAgentSettings;
  busy: boolean;
  onSave(settings: PiAgentSettings): Promise<boolean>;
}) {
  const version = JSON.stringify(settings);
  const [edit, setEdit] = useState<{
    version: string;
    values: PiAgentSettings;
    limits: Record<LimitField, string>;
  } | null>(null);
  const [pending, setPending] = useState<PiAgentSettings | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const values = edit?.values ?? settings;
  const limits = edit?.limits ?? initialLimits(settings.splitter);
  const stale = edit !== null && edit.version !== version;
  const saving = saveState === "saving";
  const provider = values.model.provider.trim();
  const modelId = values.model.id.trim();
  const providerError = modelTextError(provider);
  const modelIdError = modelTextError(modelId);
  const numericFields = splitterFields.map((field) => ({
    ...field,
    error: limitError(limits[field.name], splitterMax[field.name]),
  }));
  const invalid = Boolean(providerError || modelIdError || numericFields.some(({ error }) => error));
  const nextSettings: PiAgentSettings = {
    ...values,
    model: { ...values.model, provider, id: modelId },
    splitter: {
      ...values.splitter,
      max_length: Number(limits.max_length),
      max_sentence_num: Number(limits.max_sentence_num),
      max_split_num: Number(limits.max_split_num),
    },
  };
  const canReview = !busy && !saving && !stale && !invalid && changesBetween(settings, nextSettings).length > 0;

  function update(next: PiAgentSettings, nextLimits = limits) {
    setEdit({ version: edit?.version ?? version, values: next, limits: nextLimits });
    setSaveState("idle");
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canReview && !pending) setPending(nextSettings);
  }

  async function confirmSave() {
    if (!pending || busy || saving || stale) return;
    setSaveState("saving");
    const saved = await onSave(pending);
    if (saved) setEdit(null);
    setPending(null);
    setSaveState(saved ? "saved" : "failed");
  }

  return (
    <section className={css.card} aria-labelledby="pi-settings-title">
      <div className={css.cardHead}>
        <h2 id="pi-settings-title" className={css.title}>
          Pi 模型配置
        </h2>
      </div>
      <form className={`${css.cardBody} ${css.settingsForm}`} noValidate onSubmit={review}>
        <fieldset className={css.settingsGroup} disabled={busy || saving}>
          <legend>模型与推理</legend>
          <p className="muted">选择 Pi 已配置的供应商和模型，并设置请求使用的思考强度。</p>
          <div className={css.fieldGrid}>
            <SettingsInput
              id="pi-provider"
              label="供应商（provider）"
              hint="与 Pi 中的供应商名称一致，例如 openai。"
              error={providerError}
              value={values.model.provider}
              onChange={(event) =>
                update({ ...values, model: { ...values.model, provider: event.currentTarget.value } })
              }
            />
            <SettingsInput
              id="pi-model-id"
              label="模型 ID"
              hint="填写供应商配置中的完整模型 ID。"
              error={modelIdError}
              value={values.model.id}
              onChange={(event) => update({ ...values, model: { ...values.model, id: event.currentTarget.value } })}
            />
            <Field
              label={<span id="pi-thinking-label">思考强度</span>}
              htmlFor="pi-thinking-level"
              hint={<span id="pi-thinking-hint">可用强度取决于所选模型。</span>}
            >
              <NativeSelect
                id="pi-thinking-level"
                aria-labelledby="pi-thinking-label"
                aria-describedby="pi-thinking-hint"
                value={values.model.thinking_level}
                options={thinkingOptions}
                onChange={(event) =>
                  update({
                    ...values,
                    model: { ...values.model, thinking_level: event.currentTarget.value as ThinkingLevel },
                  })
                }
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className={css.settingsGroup} disabled={busy || saving}>
          <legend>回复处理</legend>
          <p className="muted">设置长回复的拆分规则和旁白处理方式。数值设置仅在开启拆分时使用。</p>
          <label className={css.check}>
            <input
              type="checkbox"
              checked={values.splitter.enable}
              onChange={(event) =>
                update({ ...values, splitter: { ...values.splitter, enable: event.currentTarget.checked } })
              }
            />
            拆分长回复
          </label>
          <div className={css.fieldGrid}>
            {numericFields.map(({ name, label, error }) => (
              <SettingsInput
                key={name}
                id={`pi-${name}`}
                label={label}
                hint={`整数，范围 ${splitterMin}–${splitterMax[name]}。`}
                error={error}
                type="number"
                min={splitterMin}
                max={splitterMax[name]}
                step={1}
                value={limits[name]}
                onChange={(event) => update(values, { ...limits, [name]: event.currentTarget.value })}
              />
            ))}
          </div>
          <label className={css.check}>
            <input
              type="checkbox"
              checked={values.splitter.remove_bracketed_narration}
              onChange={(event) =>
                update({
                  ...values,
                  splitter: { ...values.splitter, remove_bracketed_narration: event.currentTarget.checked },
                })
              }
            />
            移除括号旁白，例如（轻声）
          </label>
        </fieldset>

        <fieldset className={css.settingsGroup} disabled={busy || saving}>
          <legend>消息调度</legend>
          <p className="muted">建议先检查模型和凭据是否可用，再接入消息调度。</p>
          <label className={css.check}>
            <input
              type="checkbox"
              checked={values.enabled}
              onChange={(event) => update({ ...values, enabled: event.currentTarget.checked })}
            />
            允许 Pi Agent 处理渠道消息
          </label>
        </fieldset>

        {stale && <Alert tone="warn">服务器上的设置已更新。请载入最新设置后重新编辑，以免覆盖其他更改。</Alert>}
        {saveState === "saved" && <Alert tone="ok">Pi Agent 设置已保存。模型可用性请查看运行状态。</Alert>}
        {saveState === "failed" && <Alert tone="fail">保存 Pi Agent 设置失败。草稿已保留，可以重试。</Alert>}
        <div className={css.formActions}>
          {invalid && <span className="error">请修正标注的字段后再保存。</span>}
          {stale && (
            <Button
              variant="secondary"
              disabled={busy || saving}
              onClick={() => {
                setEdit(null);
                setSaveState("idle");
              }}
            >
              载入最新设置
            </Button>
          )}
          <Dialog
            title="确认保存 Pi Agent 设置？"
            description="请核对以下变更。确认保存后，新设置将应用到后续消息。"
            open={pending !== null}
            onOpenChange={(open) => {
              if (!open && !saving) setPending(null);
            }}
            trigger={
              <Button type="submit" disabled={!canReview}>
                {saving ? "正在保存…" : "保存设置"}
              </Button>
            }
            footer={
              <>
                <Button variant="secondary" disabled={saving} onClick={() => setPending(null)}>
                  取消
                </Button>
                <Button disabled={busy || saving || stale} onClick={() => void confirmSave()}>
                  {saving ? "正在保存…" : "确认保存"}
                </Button>
              </>
            }
          >
            {pending && (
              <dl className={css.changeList}>
                {changesBetween(settings, pending).map(([label, current, next]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {displayValue(current)} → {displayValue(next)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {stale && <Alert tone="warn">服务器上的设置已更新，请取消并重新载入。</Alert>}
            {saving && <Spinner label="正在保存 Pi Agent 设置" />}
          </Dialog>
        </div>
      </form>
    </section>
  );
}
