import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelSelection } from "../../shared/status.ts";

/** 加载 Pi 的模型配置和凭据；任何配置错误都不能回退到内置模型。 */
export async function createConfiguredModelRuntime(
  selection: Pick<ModelSelection, "provider" | "id">,
  files: { models: string; auth: string },
) {
  const modelRuntime = await ModelRuntime.create({
    authPath: files.auth,
    modelsPath: files.models,
    allowModelNetwork: true,
  });
  const error = modelRuntime.getError();
  if (error) throw new Error(`Pi 模型配置加载失败：${error}`);
  const model = modelRuntime.getModel(selection.provider, selection.id);
  if (!model) throw new Error(`Pi 未找到模型 "${selection.provider}/${selection.id}"，请检查模型配置`);
  // getAvailable 使用认证检查而非凭据解析，不会执行 models.json 中的 !command。
  const available = await modelRuntime.getAvailable(selection.provider);
  if (!available.some((entry) => entry.id === model.id)) {
    throw new Error(`模型 "${selection.provider}/${selection.id}" 不可用：请检查该供应商的凭据及模型认证方式`);
  }
  return { modelRuntime, model };
}
