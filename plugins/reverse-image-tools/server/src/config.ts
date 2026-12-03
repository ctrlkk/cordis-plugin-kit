import { z } from "zod";
import type { ReverseImageSnapshot } from "../../shared/config.ts";

const apiKeySchema = z
  .string()
  .trim()
  .max(256)
  .refine((value) => !/[\s;]/.test(value), "API Key 不能包含空白或分号");

/** 持久化在插件数据目录中的豆包搜索 API Key；不会回传给页面。 */
export const configSchema = z.object({
  api_key: apiKeySchema.default(""),
});

export type ReverseImageConfig = z.infer<typeof configSchema>;

/** 保存请求体：留空或不传表示保持原值，传 null 表示清除。 */
export const configInputSchema = z.object({
  api_key: apiKeySchema.nullable().optional(),
});

export type ReverseImageConfigInput = z.infer<typeof configInputSchema>;

export const configDefaults: ReverseImageConfig = { api_key: "" };

export function applyConfigInput(previous: ReverseImageConfig, input: ReverseImageConfigInput): ReverseImageConfig {
  if (input.api_key === null) return { api_key: "" };
  if (input.api_key === undefined || input.api_key.trim() === "") {
    return { api_key: previous.api_key };
  }
  return { api_key: input.api_key.trim() };
}

export function snapshotOf(config: ReverseImageConfig): ReverseImageSnapshot {
  return { key_configured: Boolean(config.api_key) };
}
