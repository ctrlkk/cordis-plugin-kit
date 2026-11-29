import { join, resolve } from "node:path";
import type { CacheDownloadOptions, CacheDownloadResult, Workspace } from "message-contract";
import { downloadToCache as download } from "utils/blob";
import { resolveSticker } from "./stickers.ts";

export interface WorkspaceOptions {
  /** 替换下载实现，主要用于测试。 */
  download?: (url: string, options: CacheDownloadOptions & { cacheDir: string }) => Promise<CacheDownloadResult>;
}

/** 与 Agent 工作目录约定一致：路径统一使用正斜杠。 */
const toPosix = (path: string) => path.replaceAll("\\", "/");

/**
 * 创建渠道、调度器与 Agent 共用的工作区。
 * 媒体缓存位于 root/cache，贴纸库位于 root/stickers；两者都在首次使用时创建。
 */
export function createWorkspace(root: string, options: WorkspaceOptions = {}): Workspace {
  const workspaceRoot = toPosix(resolve(root));
  const cacheDir = toPosix(join(workspaceRoot, "cache"));
  const stickersDir = toPosix(join(workspaceRoot, "stickers"));
  const downloadToCache = options.download ?? download;
  const pending = new Map<string, Promise<CacheDownloadResult>>();

  // 并发下载同一资源时共享结果；失败后移除，允许下次重试。
  async function singleFlight(key: string | undefined, start: () => Promise<CacheDownloadResult>) {
    const existing = key ? pending.get(key) : undefined;
    if (existing) return existing;
    const promise = start().finally(() => {
      if (key) pending.delete(key);
    });
    if (key) pending.set(key, promise);
    return promise;
  }

  return {
    root: workspaceRoot,
    cacheDir,
    stickersDir,
    downloadToCache(url, { headers, ...rest } = {}) {
      // 请求头可能影响响应内容，带请求头的下载不参与共享。
      const key =
        headers === undefined ? JSON.stringify([url, rest.limit ?? null, rest.fallbackExt ?? null]) : undefined;
      return singleFlight(key, async () => {
        const result = await downloadToCache(url, { cacheDir, ...rest, ...(headers !== undefined ? { headers } : {}) });
        return { ...result, realPath: toPosix(result.realPath) };
      });
    },
    resolveStickerPath(name) {
      return resolveSticker(stickersDir, name);
    },
  };
}
