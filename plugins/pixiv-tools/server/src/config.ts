import { z } from "zod";
import type { PixivSnapshot } from "../../shared/config.ts";

const sessionSchema = z
  .string()
  .trim()
  .max(200)
  .refine((value) => !/[\s;,]/.test(value), "PHPSESSID 不能包含空白、分号或逗号");

/** 持久化在插件数据目录中的登录 Cookie；不会回传给页面。 */
export const configSchema = z.object({
  php_sessid: sessionSchema.default(""),
});

export type PixivConfig = z.infer<typeof configSchema>;

/** 保存请求体：留空或不传表示保持原值，传 null 表示清除。 */
export const configInputSchema = z.object({
  php_sessid: sessionSchema.nullable().optional(),
});

export type PixivConfigInput = z.infer<typeof configInputSchema>;

export const configDefaults: PixivConfig = { php_sessid: "" };

export function applyConfigInput(previous: PixivConfig, input: PixivConfigInput): PixivConfig {
  if (input.php_sessid === null) return { php_sessid: "" };
  if (input.php_sessid === undefined || input.php_sessid.trim() === "") {
    return { php_sessid: previous.php_sessid };
  }
  return { php_sessid: input.php_sessid.trim() };
}

export function snapshotOf(config: PixivConfig): PixivSnapshot {
  return { session_configured: Boolean(config.php_sessid) };
}
