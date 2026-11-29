import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** 只加载工作区内显式放置的扩展，避免继承其他 Pi 配置。 */
export async function getWorkspaceExtensionPaths(cwd: string): Promise<string[]> {
  const directory = join(cwd, ".pi", "extensions");
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const paths: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    const info = entry.isSymbolicLink() ? await stat(path).catch(() => undefined) : entry;
    if (info?.isFile() && /\.(ts|js)$/.test(entry.name)) paths.push(path);
    if (info?.isDirectory()) {
      for (const filename of ["package.json", "index.ts", "index.js"]) {
        if (
          await stat(join(path, filename))
            .then((item) => item.isFile())
            .catch(() => false)
        ) {
          paths.push(path);
          break;
        }
      }
    }
  }
  return paths.sort();
}
