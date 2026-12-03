import { z } from "zod";
import type { DoubaoConfigInput, DoubaoImageModel, DoubaoSnapshot } from "../../shared/config.ts";

const credentialSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => !/[\s;,]/.test(value), "凭证不能包含空白、分号或逗号");
const modelSchema = z.string().trim().min(1).max(200).nullable();

/** 持久化在插件数据目录中的配置：登录凭证不会回传给页面。 */
export const configSchema = z.object({
  sessionid: credentialSchema.default(""),
  ttwid: credentialSchema.default(""),
  memory_type: z.union([z.literal(0), z.literal(2)]).default(0),
  model: modelSchema.default(null),
});

export type DoubaoConfig = z.infer<typeof configSchema>;

/** 保存请求体：凭证留空或不传表示保持原值，传 null 表示清除。 */
export const configInputSchema = z.object({
  sessionid: credentialSchema.nullable().optional(),
  ttwid: credentialSchema.nullable().optional(),
  memory_type: z.union([z.literal(0), z.literal(2)]).optional(),
  model: modelSchema.optional(),
});

export const configDefaults: DoubaoConfig = { sessionid: "", ttwid: "", memory_type: 0, model: null };

export function applyConfigInput(previous: DoubaoConfig, input: DoubaoConfigInput): DoubaoConfig {
  return {
    sessionid: input.sessionid === null ? "" : input.sessionid?.trim() ? input.sessionid.trim() : previous.sessionid,
    ttwid: input.ttwid === null ? "" : input.ttwid?.trim() ? input.ttwid.trim() : previous.ttwid,
    memory_type: input.memory_type ?? previous.memory_type,
    model: input.model === undefined ? previous.model : input.model,
  };
}

export function snapshotOf(
  config: DoubaoConfig,
  models: DoubaoImageModel[] = [],
  modelsError?: string,
): DoubaoSnapshot {
  return {
    session_configured: Boolean(config.sessionid),
    ttwid_configured: Boolean(config.ttwid),
    memory_type: config.memory_type,
    model: config.model,
    models,
    models_error: modelsError,
  };
}
