import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

/**
 * 在系统 PATH 中查找可执行文件（Windows 额外尝试当前工作目录）。
 * .cmd/.bat 需要 shell 才能执行，而调用方统一使用 shell: false，因此不参与查找。
 */
export function findExecutable(name: string): string | null {
  const extensions = process.platform === "win32" ? [".exe", ".com"] : [""];

  return (
    [...(process.platform === "win32" ? [process.cwd()] : []), ...(process.env.PATH || "").split(delimiter)]
      .flatMap((rawPath) => {
        const path = /^".*"$/.test(rawPath) ? rawPath.slice(1, -1) : rawPath;
        return extensions.map((ext) => resolve(path, `${name}${ext}`));
      })
      .find((candidate) => {
        try {
          accessSync(candidate, constants.X_OK);
          return statSync(candidate).isFile();
        } catch {
          return false;
        }
      }) ?? null
  );
}
