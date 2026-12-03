import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** 读取工作区内的参考图并转换为 data URL，供 ChatGPT 的 input_image 使用。 */
export async function loadReferenceImages(
  root: string,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  if (paths.length === 0) return [];
  const workspace = await realpath(resolve(root));
  return Promise.all(
    paths.map(async (file, index) => {
      const label = `第 ${index + 1} 张参考图`;
      signal.throwIfAborted();
      const target = await realpath(isAbsolute(file) ? file : resolve(workspace, file)).catch(() => {
        throw new Error(`${label}不存在或无法访问`);
      });
      if (!isInside(workspace, target)) throw new Error(`${label}须位于 Agent 工作区内`);
      if (!(await stat(target)).isFile()) throw new Error(`${label}不是普通文件`);
      const mimeType = MIME_TYPES[extname(target).toLowerCase()];
      if (!mimeType) throw new Error(`${label}格式不受支持，请使用 PNG、JPEG、WebP 或 GIF`);
      const data = await readFile(target, { signal });
      return `data:${mimeType};base64,${data.toString("base64")}`;
    }),
  );
}
