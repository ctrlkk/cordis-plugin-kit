import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Logger } from "@deepseek-ai/cordis";
import { spawn } from "utils/spawn";
import { findExecutable } from "./find-executable.ts";

/** 提取封面失败时仅记录警告，不影响视频发送。 */
export async function videoThumbnail(video: Blob, logger: Logger): Promise<string | undefined> {
  let directory: string | undefined;
  try {
    const ffmpeg = findExecutable("ffmpeg");
    if (!ffmpeg) {
      logger.warn("未找到 ffmpeg，视频将不带封面发送", { event: "video.thumb.missing" });
      return undefined;
    }
    // 使用临时文件而非管道，使位于文件尾部的 MP4 索引也能被定位。
    directory = await mkdtemp(join(tmpdir(), "cordis-video-thumb-"));
    const input = join(directory, "video");
    await writeFile(input, Readable.fromWeb(video.stream() as never));
    for (const seconds of [1, 0]) {
      const result = await spawn(
        ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-ss",
          String(seconds),
          "-i",
          input,
          "-frames:v",
          "1",
          "-vf",
          "scale='if(gte(iw,ih),min(720,iw),-2)':'if(gte(iw,ih),-2,min(720,ih))'",
          "-f",
          "image2pipe",
          "-vcodec",
          "mjpeg",
          "pipe:1",
        ],
        { signal: AbortSignal.timeout(30_000) },
      );
      if (result.exitCode === 0 && result.stdout.length > 0) {
        return `data:image/jpeg;base64,${result.stdout.toString("base64")}`;
      }
    }
    logger.warn("无法提取视频封面，视频将不带封面发送", { event: "video.thumb.failed" });
  } catch (error) {
    logger.warn("提取视频封面失败，视频将不带封面发送", { event: "video.thumb.failed" });
  } finally {
    if (directory) {
      await rm(directory, { recursive: true, force: true }).catch(() => {
        logger.warn("清理视频封面临时文件失败", { event: "video.thumb.cleanup.failed" });
      });
    }
  }
  return undefined;
}
