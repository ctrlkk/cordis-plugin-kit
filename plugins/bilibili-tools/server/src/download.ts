import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "utils/spawn";
import { type BilibiliClient, BilibiliError, SITE_HEADERS } from "./bilibili.ts";

export const DOWNLOAD_QUALITIES = { "360p": 16, "480p": 32, "720p": 64, "1080p": 80 } as const;
const LIMIT = 200 * 1024 * 1024;

class DownloadLimitError extends BilibiliError {
  constructor() {
    super("视频超过 200 MiB 下载上限，请尝试较低画质。");
  }
}

type MediaTrack = { urls: string[]; size?: number };
type DownloadPlan = { quality: number; video: MediaTrack; audio?: MediaTrack; mux: boolean };
type Playback = Awaited<ReturnType<BilibiliClient["playback"]>>;

function isMediaUrl(value: string): boolean {
  const url = URL.parse(value);
  return Boolean(
    url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (/\.(bilivideo\.com|bilivideo\.cn)$/.test(url.hostname) || url.hostname === "upos-hz-mirrorakam.akamaized.net"),
  );
}

async function saveTrack(track: MediaTrack, path: string, limit: number, referer: string, signal: AbortSignal) {
  if ((track.size ?? 0) > limit) throw new DownloadLimitError();
  for (const url of new Set(track.urls.filter(isMediaUrl))) {
    try {
      const response = await fetch(url, {
        headers: { ...SITE_HEADERS, Referer: referer },
        redirect: "error",
        signal,
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        continue;
      }
      if (Number(response.headers.get("content-length")) > limit) {
        await response.body.cancel();
        throw new DownloadLimitError();
      }
      let bytes = 0;
      const count = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > limit) callback(new DownloadLimitError());
          else callback(null, chunk);
        },
      });
      await pipeline(response.body as import("node:stream/web").ReadableStream, count, createWriteStream(path), {
        signal,
      });

      const file = await open(path, "r");
      try {
        const header = Buffer.alloc(8);
        const { bytesRead } = await file.read(header);
        if (bytesRead === header.length && header.toString("ascii", 4) === "ftyp") return bytes;
      } finally {
        await file.close();
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DownloadLimitError) throw error;
    }
  }
  throw new BilibiliError("未能从 B 站 CDN 下载可用的 MP4 媒体。请稍后重试。");
}

async function hasFfmpeg(signal: AbortSignal) {
  try {
    return (await spawn("ffmpeg", ["-version"], { signal })).exitCode === 0;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

function dashPlan({ dash }: Playback, quality: number): DownloadPlan | undefined {
  const videos = dash?.video?.filter((stream) => stream.id <= quality).sort((a, b) => b.id - a.id) ?? [];
  const video = videos.find((stream) => stream.id === videos[0]?.id && stream.codecs.startsWith("avc1")) ?? videos[0];
  const audio = dash?.audio
    ?.filter((stream) => stream.codecs.startsWith("mp4a"))
    .sort((a, b) => b.bandwidth - a.bandwidth)[0];
  if (!video || (!audio && dash?.audio?.length)) return;
  return {
    quality: video.id,
    video: { urls: [video.baseUrl, ...(video.backupUrl ?? [])] },
    audio: audio ? { urls: [audio.baseUrl, ...(audio.backupUrl ?? [])] } : undefined,
    mux: true,
  };
}

function mp4Plan({ durl, format, quality }: Playback): DownloadPlan | undefined {
  const file = durl?.[0];
  if (format !== "mp4" || durl?.length !== 1 || !file) return;
  return {
    quality,
    video: { urls: [file.url, ...(file.backup_url ?? [])], size: file.size },
    mux: false,
  };
}

async function selectDownload(client: BilibiliClient, bvid: string, cid: number, quality: number, signal: AbortSignal) {
  const ffmpeg = await hasFfmpeg(signal);
  const formats: ("mp4" | "dash")[] = ["mp4"];
  if (ffmpeg) {
    if (quality > DOWNLOAD_QUALITIES["360p"]) formats.unshift("dash");
    else formats.push("dash");
  }
  for (const format of formats) {
    const playback = await client.playback(bvid, cid, quality, format, signal);
    const plan = format === "dash" ? dashPlan(playback, quality) : mp4Plan(playback);
    if (plan) return plan;
  }
  throw new BilibiliError(
    ffmpeg ? "当前分 P 未返回可用的 MP4 视频流。" : "当前分 P 未提供整段 MP4，请安装 FFmpeg 后重试。",
  );
}

async function mergeTracks(video: string, audio: string | undefined, output: string, signal: AbortSignal) {
  const input = (path: string) => ["-protocol_whitelist", "file,pipe", "-f", "mov", "-i", path];
  const result = await spawn(
    "ffmpeg",
    [
      "-nostdin",
      "-loglevel",
      "error",
      ...input(video),
      ...(audio ? input(audio) : []),
      "-map",
      "0:v:0",
      ...(audio ? ["-map", "1:a:0"] : []),
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      output,
    ],
    { signal },
  );
  if (result.exitCode !== 0) throw new BilibiliError("FFmpeg 未能合并 B 站视频和音频。");
}

export async function downloadVideo(
  client: BilibiliClient,
  cacheDir: string,
  { bvid, cid, part, quality, url }: { bvid: string; cid: number; part: number; quality: number; url: string },
  signal: AbortSignal,
) {
  const plan: DownloadPlan = await selectDownload(client, bvid, cid, quality, signal);
  await mkdir(cacheDir, { recursive: true });
  const tempDir = await mkdtemp(join(cacheDir, ".bilibili-"));
  try {
    const videoPath = join(tempDir, "video.mp4");
    const videoBytes = await saveTrack(plan.video, videoPath, LIMIT, url, signal);
    let output = videoPath;
    if (plan.mux) {
      const audioPath = plan.audio ? join(tempDir, "audio.m4a") : undefined;
      if (plan.audio && audioPath) await saveTrack(plan.audio, audioPath, LIMIT - videoBytes, url, signal);
      output = join(tempDir, "output.mp4");
      await mergeTracks(videoPath, audioPath, output, signal);
    }

    const { size } = await stat(output);
    if (size > LIMIT) throw new DownloadLimitError();
    const path = join(cacheDir, `bilibili-${bvid}-p${part}-${randomUUID()}.mp4`);
    signal.throwIfAborted();
    await rename(output, path);
    return { path: path.replaceAll("\\", "/"), quality: plan.quality, size };
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
