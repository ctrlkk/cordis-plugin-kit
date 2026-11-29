import { isAbsolute } from "node:path";

/** 仅接受真实绝对路径，不提供虚拟路径映射。 */
export function resolveFilePath(raw: string): string | undefined {
  const path = raw.replaceAll("\\", "/");
  return isAbsolute(path) ? path : undefined;
}
