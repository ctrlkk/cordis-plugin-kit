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
  // getAvailable 只判断“有没有凭据”，并不解析凭据；OAuth token 过期也照样通过。
  const available = await modelRuntime.getAvailable(selection.provider);
  if (!available.some((entry) => entry.id === model.id)) {
    throw new Error(`模型 "${selection.provider}/${selection.id}" 不可用：请检查该供应商的凭据及模型认证方式`);
  }
  // 再真正解析一次凭据：OAuth token 临近或已过期时会在此刷新（结果写回 auth.json），
  // 让“刷新失败”“地区受限”这类问题在检查阶段暴露，而不是等用户发消息时才失败。
  // 密钥类凭据只做解析，不发起模型请求。
  const auth = await modelRuntime.getAuth(selection.provider);
  if (!auth) {
    throw new Error(`模型 "${selection.provider}/${selection.id}" 无法解析出可用凭据：请重新登录或检查 auth.json`);
  }
  return { modelRuntime, model, authSource: auth.source };
}
