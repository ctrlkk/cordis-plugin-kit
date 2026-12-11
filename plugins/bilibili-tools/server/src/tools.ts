import type { Logger } from "@deepseek-ai/cordis";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { Workspace } from "message-contract";
import { type Static, type TSchema, Type } from "typebox";
import { z } from "zod";
import { type BilibiliClient, BilibiliError, coverUrl, SITE_HEADERS, videoUrl } from "./bilibili.ts";
import { DOWNLOAD_QUALITIES, downloadVideo } from "./download.ts";

const VIDEO_INPUT = Type.String({
  minLength: 1,
  maxLength: 2048,
  description: "BV 号、av 号、哔哩哔哩普通视频链接或 b23.tv 短链接",
});
const VIDEO_PART = Type.Optional(
  Type.Integer({ minimum: 1, description: "分 P 编号，默认使用链接指定的分 P 或第 1 P" }),
);
const PARTS_PAGE_SIZE = 25;

function makeTool<S extends TSchema>(
  logger: Logger,
  definition: {
    name: string;
    description: string;
    parameters: S;
    timeout?: number;
    run: (params: Static<S>, signal: AbortSignal) => Promise<{ text: string; details: object }>;
  },
) {
  const { name, description, parameters, timeout = 30_000, run } = definition;
  return defineTool<S, object>({
    name,
    label: name,
    description,
    parameters,
    async execute(_toolCallId, params, abortSignal) {
      const deadline = AbortSignal.timeout(timeout);
      const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
      try {
        signal.throwIfAborted();
        const { text, details } = await run(params, signal);
        return { content: [{ type: "text", text }], details };
      } catch (error) {
        let message = "请求哔哩哔哩失败。";
        if (signal.aborted) message = abortSignal?.aborted ? "请求已取消。" : "请求超时。";
        else if (error instanceof BilibiliError) message = error.message;
        else if (error instanceof z.ZodError) message = "哔哩哔哩响应格式不符合预期。";
        logger.warn("哔哩哔哩工具调用失败", { event: `${name}.failed`, reason: message });
        return { content: [{ type: "text", text: message }], details: { error: message } };
      }
    },
  });
}

function markdown(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>#|~]/g, "\\$&");
}

function timestamp(seconds: number, includeMilliseconds = false): string {
  const milliseconds = Math.round(seconds * 1000);
  const whole = Math.floor(milliseconds / 1000);
  const clock = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
  return includeMilliseconds ? `${clock}.${String(milliseconds % 1000).padStart(3, "0")}` : clock;
}

function videoList(videos: { title: string; url: string; author?: string; play?: number }[]) {
  if (!videos.length) return ["这一页没有视频。"];
  return videos.map(({ title, url, author, play }, index) => {
    const info = [author && `UP 主：${markdown(author)}`, play === undefined ? null : `播放：${play}`].filter(Boolean);
    return `${index + 1}. [${markdown(title)}](${url})${info.length ? `（${info.join("；")}）` : ""}`;
  });
}

function searchTool(logger: Logger, client: BilibiliClient) {
  return makeTool(logger, {
    name: "bilibili_search",
    description: "按关键词搜索哔哩哔哩视频，返回 BV 号、标题、UP 主、播放量和链接。用 bilibili_video 查看详情。",
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: 100, pattern: "\\S", description: "搜索关键词" }),
      order: Type.Optional(
        Type.Union([Type.Literal("totalrank"), Type.Literal("click"), Type.Literal("pubdate")], {
          description: "totalrank 综合排序（默认），click 播放量，pubdate 最新发布",
        }),
      ),
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "搜索页码，默认 1" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "本页最多返回多少条，默认 10" })),
    }),
    async run({ query, order = "totalrank", page = 1, limit = 10 }, signal) {
      const keyword = query.trim();
      const details = { query: keyword, page, ...(await client.search(keyword, order, page, limit, signal)) };
      const pages = details.total_pages === undefined ? "" : ` / ${details.total_pages}`;
      const text = [
        `## 哔哩哔哩搜索：${markdown(keyword)}`,
        "",
        `第 ${page}${pages} 页`,
        "",
        ...videoList(details.videos),
      ].join("\n");
      return { details, text };
    },
  });
}

function popularTool(logger: Logger, client: BilibiliClient) {
  return makeTool(logger, {
    name: "bilibili_popular",
    description: "获取哔哩哔哩全站热门视频推荐，返回 BV 号、标题、UP 主、播放量和链接。",
    parameters: Type.Object({
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "热门推荐页码，默认 1" })),
      page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "每页条数，默认 10" })),
    }),
    async run({ page = 1, page_size = 10 }, signal) {
      const details = { page, page_size, ...(await client.popular(page, page_size, signal)) };
      const text = [
        "## 哔哩哔哩热门视频",
        "",
        `第 ${page} 页${details.no_more ? "（最后一页）" : ""}`,
        "",
        ...videoList(details.videos),
      ].join("\n");
      return { details, text };
    },
  });
}

function detailTool(logger: Logger, client: BilibiliClient) {
  return makeTool(logger, {
    name: "bilibili_video",
    description:
      "查看哔哩哔哩视频详情，包括简介、UP 主、播放数据、封面和分 P。可用 bilibili_subtitle 读取指定分 P 的字幕。",
    parameters: Type.Object({
      video: VIDEO_INPUT,
      parts_page: Type.Optional(
        Type.Integer({ minimum: 1, description: `分 P 列表页码，每页 ${PARTS_PAGE_SIZE} 个；默认为链接分 P 所在页` }),
      ),
    }),
    async run({ video: input, parts_page }, signal) {
      const { video, linkedPart } = await client.video(input, signal);
      const selectedPart = linkedPart === undefined ? undefined : video.pages.find((part) => part.page === linkedPart);
      if (linkedPart !== undefined && !selectedPart) throw new BilibiliError(`视频没有第 ${linkedPart} P。`);
      const partsPage = parts_page ?? Math.ceil((selectedPart?.page ?? 1) / PARTS_PAGE_SIZE);
      const totalPages = Math.ceil(video.pages.length / PARTS_PAGE_SIZE);
      if (partsPage > totalPages) throw new BilibiliError(`分 P 列表只有 ${totalPages} 页。`);
      const start = (partsPage - 1) * PARTS_PAGE_SIZE;
      const parts = video.pages.slice(start, start + PARTS_PAGE_SIZE).map((part) => ({
        ...part,
        url: videoUrl(video.bvid, part.page),
      }));
      const details = {
        bvid: video.bvid,
        aid: video.aid,
        title: video.title,
        url: videoUrl(video.bvid, selectedPart?.page),
        author: video.owner,
        duration: video.duration,
        description: video.desc,
        published_at: video.pubdate ? new Date(video.pubdate * 1000).toISOString() : undefined,
        stats: video.stat,
        cover_url: coverUrl(video.pic),
        selected_part: selectedPart?.page,
        total_parts: video.pages.length,
        parts_page: partsPage,
        total_parts_pages: totalPages,
        parts,
      };
      const lines = [
        `## ${markdown(details.title)}`,
        "",
        `- 视频：[${details.bvid}](${details.url})（av${details.aid}）`,
        `- UP 主：${markdown(details.author.name)}`,
        `- 时长：${details.duration === undefined ? "未知" : timestamp(details.duration)}`,
        `- 播放 / 点赞 / 投币 / 收藏：${details.stats?.view ?? "-"} / ${details.stats?.like ?? "-"} / ${details.stats?.coin ?? "-"} / ${details.stats?.favorite ?? "-"}`,
      ];
      if (details.published_at) lines.push(`- 发布日期：${details.published_at.slice(0, 10)}（UTC）`);
      if (details.description) lines.push(`- 简介：${markdown(details.description)}`);
      if (details.cover_url) lines.push(`- [封面](<${details.cover_url}>)`);
      lines.push("", `### 分 P（共 ${details.total_parts} 个，第 ${partsPage} / ${totalPages} 页）`, "");
      for (const part of parts) {
        lines.push(`- [P${part.page} ${markdown(part.part)}](${part.url})（${timestamp(part.duration)}）`);
      }
      return { details, text: lines.join("\n") };
    },
  });
}

function subtitleTool(logger: Logger, client: BilibiliClient) {
  return makeTool(logger, {
    name: "bilibili_subtitle",
    description:
      "读取哔哩哔哩视频指定分 P 的字幕，返回可用语言和带时间戳的字幕条目。默认优先中文；可用 next_offset 继续读取。",
    parameters: Type.Object({
      video: VIDEO_INPUT,
      part: VIDEO_PART,
      language: Type.Optional(
        Type.String({ minLength: 1, maxLength: 32, pattern: "^[-a-zA-Z0-9]+$", description: "字幕语言代码，如 zh-CN" }),
      ),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "跳过多少条字幕，默认 0" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 150, description: "本次返回的字幕条数，默认 80" })),
    }),
    async run({ video: input, part, language, offset = 0, limit = 80 }, signal) {
      const { video, linkedPart } = await client.video(input, signal);
      const page = part ?? linkedPart ?? 1;
      const selected = video.pages.find((item) => item.page === page);
      if (!selected) throw new BilibiliError(`视频没有第 ${page} P。`);

      const { lines, ...tracks } = await client.subtitle(video.aid, selected.cid, language, signal);
      const cues = lines?.slice(offset, offset + limit) ?? [];
      const details = {
        bvid: video.bvid,
        url: videoUrl(video.bvid, page),
        part: page,
        ...tracks,
        offset,
        total: lines?.length ?? 0,
        next_offset: lines && offset + cues.length < lines.length ? offset + cues.length : undefined,
        cues,
      };
      const text = [`## [${markdown(video.title)} - P${page}](${details.url})`, ""];
      if (tracks.languages.length) {
        text.push(
          `可用字幕：${tracks.languages.map(({ code, name }) => markdown(`${name} (${code})`)).join("、")}`,
          "",
        );
      }
      if (tracks.need_login) text.push("哔哩哔哩要求登录才能读取字幕。请在配置页保存或更新 SESSDATA。");
      else if (!lines) {
        text.push(tracks.languages.length ? `没有 ${markdown(language ?? "")} 字幕。` : "该分 P 没有可用字幕。");
      } else if (!cues.length) {
        text.push(lines.length ? "已到达字幕末尾。" : "该字幕轨道没有字幕条目。");
      } else {
        text.push(
          `语言：${markdown(tracks.language ?? "")}，第 ${offset + 1}–${offset + cues.length} / ${lines.length} 条`,
          "",
        );
        text.push(
          ...cues.map((cue) => `- ${timestamp(cue.from, true)}–${timestamp(cue.to, true)}：${markdown(cue.content)}`),
        );
        if (details.next_offset !== undefined) text.push("", `继续读取：offset=${details.next_offset}`);
      }
      return { details, text: text.join("\n") };
    },
  });
}

export function videoTools(logger: Logger, client: BilibiliClient) {
  return [
    searchTool(logger, client),
    detailTool(logger, client),
    popularTool(logger, client),
    subtitleTool(logger, client),
  ];
}

export function coverTool(logger: Logger, client: BilibiliClient, workspace: Workspace) {
  return makeTool(logger, {
    name: "bilibili_download_cover",
    description: "下载哔哩哔哩视频封面到工作区缓存并返回本地绝对路径及来源链接。可使用 Markdown 图片语法发送封面。",
    parameters: Type.Object({ video: VIDEO_INPUT }),
    async run({ video: input }, signal) {
      const { video } = await client.video(input, signal);
      const cover = coverUrl(video.pic);
      if (!cover) throw new BilibiliError("没有找到可下载的哔哩哔哩封面。");
      let downloaded: Awaited<ReturnType<Workspace["downloadToCache"]>>;
      try {
        downloaded = await workspace.downloadToCache(cover, {
          limit: 10 * 1024 * 1024,
          headers: SITE_HEADERS,
          signal,
        });
      } catch {
        throw new BilibiliError("封面下载失败，或文件超过 10 MB。");
      }
      const details = { bvid: video.bvid, url: videoUrl(video.bvid), path: downloaded.realPath };
      const text = `已下载 [${markdown(video.title)}](${details.url}) 的封面：\n\n\`${details.path}\``;
      return { details, text };
    },
  });
}

export function downloadTool(logger: Logger, client: BilibiliClient, workspace: Workspace) {
  return makeTool(logger, {
    name: "bilibili_download",
    description:
      "下载哔哩哔哩普通视频的一个分 P 为 MP4，返回本地绝对路径、实际画质和来源链接。未安装 FFmpeg 时使用 B 站可用的整段 MP4；画质受来源和会话权限影响，每次最多 200 MiB。需要发送视频时，可用 ![说明](<视频绝对路径>)。",
    timeout: 300_000,
    parameters: Type.Object({
      video: VIDEO_INPUT,
      part: VIDEO_PART,
      quality: Type.Optional(
        Type.Union([Type.Literal("360p"), Type.Literal("480p"), Type.Literal("720p"), Type.Literal("1080p")], {
          description: "目标画质，默认 480p；最终以实际可用的画质为准",
        }),
      ),
    }),
    async run({ video: input, part, quality = "480p" }, signal) {
      const { video, linkedPart } = await client.video(input, signal);
      const page = part ?? linkedPart ?? 1;
      const selected = video.pages.find((item) => item.page === page);
      if (!selected) throw new BilibiliError(`视频没有第 ${page} P。`);
      const url = videoUrl(video.bvid, page);
      const file = await downloadVideo(
        client,
        workspace.cacheDir,
        { bvid: video.bvid, cid: selected.cid, part: page, quality: DOWNLOAD_QUALITIES[quality], url },
        signal,
      );
      const actualQuality = Object.entries(DOWNLOAD_QUALITIES).find(([, code]) => code === file.quality)?.[0];
      const details = {
        bvid: video.bvid,
        part: page,
        title: selected.part,
        url,
        path: file.path,
        size_bytes: file.size,
        quality: actualQuality ?? `画质代码 ${file.quality}`,
      };
      const size = (file.size / (1024 * 1024)).toFixed(1);
      const text = `已下载 [${markdown(video.title)} - P${page}](${url})：${details.quality}，${size} MiB。\n\n\`${file.path}\``;
      return { details, text };
    },
  });
}
