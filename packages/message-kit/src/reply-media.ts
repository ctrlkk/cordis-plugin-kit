import { basename, resolve } from "node:path";
import type { ImagePart, StickerPart, VideoPart, Workspace } from "message-contract";
import { blobToDataURL } from "utils/blob";
import { createFsFile } from "utils/fs-file";
import { resolveFilePath } from "utils/path";

export const INLINE_MEDIA_LIMIT = 10 * 1024 * 1024;
const IMAGE_DOWNLOAD_LIMIT = 20 * 1024 * 1024;
const VIDEO_DOWNLOAD_LIMIT = 200 * 1024 * 1024;

export interface OpenedMedia {
  filePath: string;
  fileName: string;
  file: File;
}

export interface ReplyMedia {
  /** 发送时才打开本地媒体或将网络媒体限量下载至缓存，不预读整份内容。 */
  openMedia(part: ImagePart | VideoPart | StickerPart, signal?: AbortSignal): Promise<OpenedMedia | undefined>;
  /** 媒体读取失败时允许渠道回退到 Markdown 原文。 */
  readDataUrl(file: File): Promise<string | undefined>;
}

async function resolveMediaPath(workspace: Workspace, part: ImagePart | VideoPart, signal?: AbortSignal) {
  const { href } = part;
  if (/^https?:\/\//i.test(href)) {
    return (
      await workspace.downloadToCache(href, {
        limit: part.type === "video" ? VIDEO_DOWNLOAD_LIMIT : IMAGE_DOWNLOAD_LIMIT,
        fallbackExt: part.type === "video" ? "mp4" : "jpg",
        ...(signal ? { signal } : {}),
      })
    ).realPath;
  }
  const absolutePath = resolveFilePath(href);
  if (absolutePath) return absolutePath;
  if (!href || URL.canParse(href)) return undefined;
  return resolve(workspace.root, href.replaceAll("\\", "/")).replaceAll("\\", "/");
}

/** 回复媒体出口依赖工作区的缓存与贴纸库，由渠道插件从 workspace 服务构造。 */
export function createReplyMedia(workspace: Workspace): ReplyMedia {
  return {
    async openMedia(part, signal) {
      signal?.throwIfAborted();
      try {
        const filePath =
          part.type === "sticker"
            ? await workspace.resolveStickerPath(part.name)
            : await resolveMediaPath(workspace, part, signal);
        if (filePath) return { filePath, fileName: basename(filePath), file: await createFsFile(filePath) };
      } catch {
        signal?.throwIfAborted();
      }
      return undefined;
    },
    readDataUrl: (file) => blobToDataURL(file).catch(() => undefined),
  };
}
