import { z } from "zod";
import type { ChatGPTConfigInput, ChatGPTSnapshot } from "../../shared/config.ts";

// Codex 凭证是较长的 JWT，允许更大的长度上限。
const tokenSchema = z
  .string()
  .trim()
  .max(8000)
  .refine((value) => !/[\s;]/.test(value), "凭证不能包含空白或分号");

/** 持久化在插件数据目录中的配置：登录凭证不会回传给页面。 */
export const configSchema = z.object({
  token: tokenSchema.default(""),
});

export type ChatGPTConfig = z.infer<typeof configSchema>;

/** 保存请求体：token 留空或不传表示保持原值，传 null 表示清除。 */
export const configInputSchema = z.object({
  token: tokenSchema.nullable().optional(),
});

export const configDefaults: ChatGPTConfig = { token: "" };

export function applyConfigInput(previous: ChatGPTConfig, input: ChatGPTConfigInput): ChatGPTConfig {
  return {
    token: input.token === null ? "" : input.token?.trim() ? input.token.trim() : previous.token,
  };
}

export function snapshotOf(config: ChatGPTConfig): Pick<ChatGPTSnapshot, "token_configured"> {
  return { token_configured: Boolean(config.token) };
}
