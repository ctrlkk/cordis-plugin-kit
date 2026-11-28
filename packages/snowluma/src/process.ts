import type { SnowLumaProcess } from "./schemas.ts";

export function isSnowLumaUin(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{4,9}$/.test(value);
}

/** 用于选择目标账号；本地身份识别不是会话在线的证明。未登录时上游 uin 为 "0"。 */
export function getSnowLumaProcessUin(process: SnowLumaProcess): string | undefined {
  if (isSnowLumaUin(process.uin)) return process.uin;
  if (isSnowLumaUin(process.account?.uin)) return process.account.uin;
  return undefined;
}
