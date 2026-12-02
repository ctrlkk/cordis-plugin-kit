import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import type { Logger } from "@deepseek-ai/cordis";
import type { AgentTools, Workspace } from "message-contract";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { Type } from "typebox";
import { z } from "zod";
import sharp from "sharp";
import {
  DEFAULT_API_DOMAINS,
  DEFAULT_IMAGE_DOMAINS,
  decodeImage,
  JmClient,
  JmError,
  MAX_IMAGE_BYTES,
  PAGE_SIZE,
  scrambleSegmentCount,
  HTML_ORIGIN,
  type JmAlbum,
} from "./jm.ts";
import { configDefaults, configInputSchema, configSchema } from "./config.ts";
import type { JmSnapshot } from "../../shared/config.ts";

function requestSignal(abortSignal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "请求超时或已取消";
  if (error instanceof z.ZodError) return "JM 响应格式不符合预期";
  return error instanceof Error ? error.message : "未知错误";
}

// ---------------------------------------------------------------- 工具结果结构

const toolAlbumSchema = z.looseObject({
  album_id: z.string(),
  name: z.string(),
  authors: z.array(z.string()),
  tags: z.array(z.string()),
  works: z.array(z.string()).optional(),
  actors: z.array(z.string()).optional(),
  description: z.string().nullable().optional(),
  views: z.string().optional(),
  likes: z.string().optional(),
  comment_count: z.string().optional(),
  series_id: z.string().optional(),
  page_count: z.number().optional(),
  pub_date: z.string().nullable().optional(),
  url: z.url(),
  chapters: z.array(z.looseObject({ photo_id: z.string(), sort: z.number(), name: z.string() })).optional(),
});

const toolSearchItemSchema = z.looseObject({
  album_id: z.string(),
  name: z.string(),
  author: z.string().optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  category_sub: z.string().optional(),
  url: z.url(),
});

const toolSearchResultSchema = z.looseObject({
  query: z.string(),
  /** 列表标题（推荐榜等非搜索列表使用），默认「JM 搜索结果」。 */
  title: z.string().optional(),
  page: z.number(),
  total: z.number(),
  redirect_aid: z.string().optional(),
  results: z.array(toolSearchItemSchema),
});

const toolDownloadResultSchema = z.looseObject({
  album_id: z.string(),
  album_name: z.string(),
  photo_id: z.string(),
  photo_name: z.string(),
  chapter_sort: z.number(),
  total_images: z.number(),
  album_page_count: z.number().optional(),
  url: z.url(),
  images: z.array(z.looseObject({ page_index: z.number(), path: z.string(), width: z.number(), height: z.number() })),
  errors: z.array(z.looseObject({ page_index: z.number(), error: z.string() })).optional(),
});

const toolResultSchema = z.union([
  z.looseObject({ error: z.string() }),
  toolAlbumSchema,
  toolSearchResultSchema,
  toolDownloadResultSchema,
]);

// ---------------------------------------------------------------- Markdown 渲染

function markdownText(value: unknown): string {
  return typeof value === "string" ? value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ") : "";
}

function markdownLink(label: unknown, url: unknown): string {
  const text = markdownText(label);
  const href = markdownText(url);
  return href ? `[${text || href}](${href})` : text;
}

function albumUrl(albumId: string): string {
  return `${HTML_ORIGIN}/album/${albumId}/`;
}

function renderAlbum(result: Record<string, unknown>): string {
  const lines = [
    `## ${markdownText(result.name)}`,
    "",
    `- 专辑 ID：${markdownText(result.album_id)}`,
    `- 作者：${Array.isArray(result.authors) && result.authors.length ? result.authors.map(markdownText).join("、") : "未知"}`,
    `- 来源：${markdownLink(result.url, result.url)}`,
    `- 总页数：${result.page_count ?? "未知"}`,
    `- 观看 / 点赞 / 评论：${result.views ?? "-"} / ${result.likes ?? "-"} / ${result.comment_count ?? "-"}`,
  ];
  if (result.pub_date) lines.push(`- 发布日期：${markdownText(result.pub_date)}`);
  if (Array.isArray(result.tags) && result.tags.length)
    lines.push(`- 标签：${result.tags.map(markdownText).join("、")}`);
  if (Array.isArray(result.works) && result.works.length)
    lines.push(`- 作品：${result.works.map(markdownText).join("、")}`);
  if (Array.isArray(result.actors) && result.actors.length)
    lines.push(`- 演员：${result.actors.map(markdownText).join("、")}`);
  if (result.description) lines.push(`- 简介：${markdownText(result.description)}`);

  const chapters = Array.isArray(result.chapters) ? (result.chapters as Record<string, unknown>[]) : [];
  if (chapters.length > 1) {
    lines.push("", "### 章节", "");
    lines.push(
      ...chapters
        .sort((a, b) => Number(a.sort) - Number(b.sort))
        .map(
          (chapter) => `${chapter.sort}. ${markdownText(chapter.name)}（章节 ID：${markdownText(chapter.photo_id)}）`,
        ),
    );
  }
  return lines.join("\n");
}

function renderSearch(result: Record<string, unknown>): string {
  const lines = [
    `## ${typeof result.title === "string" && result.title ? result.title : "JM 搜索结果"}`,
    "",
    `- 关键词：${markdownText(result.query)}`,
    `- 页码：${result.page ?? 1}`,
    `- 总数：${result.total ?? 0}`,
  ];
  if (typeof result.redirect_aid === "string") {
    const items = (result.results ?? []) as Record<string, unknown>[];
    lines.push(
      "",
      `搜索词直接命中专辑（车号直达）：${markdownText(items[0]?.name)}（专辑 ID：${markdownText(result.redirect_aid)}）`,
    );
    return lines.join("\n");
  }
  const items = result.results as Record<string, unknown>[];
  if (items.length === 0) return [...lines, "", "没有找到结果。"].join("\n");
  lines.push(
    "",
    ...items.map((item, index) => {
      const details = [
        item.rank ? `排名：第 ${item.rank} 名` : undefined,
        item.author ? `作者：${markdownText(item.author)}` : undefined,
        Array.isArray(item.tags) && item.tags.length ? `标签：${item.tags.map(markdownText).join("、")}` : undefined,
        item.category ? `分类：${markdownText(item.category)}` : undefined,
        item.category_sub ? `副分类：${markdownText(item.category_sub)}` : undefined,
        `专辑 ID：${markdownText(item.album_id)}`,
      ].filter(Boolean);
      return [`${index + 1}. ${markdownLink(item.name, item.url)}`, ...details.map((detail) => `   - ${detail}`)].join(
        "\n",
      );
    }),
  );
  return lines.join("\n");
}

function renderDownload(result: Record<string, unknown>): string {
  const lines = [
    `## ${markdownText(result.album_name)}`,
    "",
    `- 专辑 ID：${markdownText(result.album_id)}`,
    `- 章节：${markdownText(result.photo_name)}（第 ${result.chapter_sort} 话，章节 ID：${markdownText(result.photo_id)}）`,
    `- 来源：${markdownLink(result.url, result.url)}`,
    `- 本章节图片数：${result.total_images ?? 0}`,
  ];
  if (result.album_page_count !== undefined) lines.push(`- 专辑总页数：${result.album_page_count}`);
  const images = (result.images ?? []) as Record<string, unknown>[];
  lines.push("", "### 已下载图片", "");
  if (images.length === 0) lines.push("没有成功下载图片。");
  else
    lines.push(
      ...images.map(
        (image) =>
          `- 第 ${Number(image.page_index) + 1} 页（${image.width} × ${image.height}）：\`${markdownText(image.path)}\``,
      ),
    );
  const errors = (result.errors ?? []) as Record<string, unknown>[];
  if (errors.length) {
    lines.push(
      "",
      "### 下载失败",
      "",
      ...errors.map((item) => `- 第 ${Number(item.page_index) + 1} 页：${markdownText(item.error)}`),
    );
  }
  return lines.join("\n");
}

function renderResult(result: Record<string, unknown>): string {
  if (typeof result.error === "string") return `## JM 操作失败\n\n${result.error}`;
  if (Array.isArray(result.results)) return renderSearch(result);
  if (Array.isArray(result.images)) return renderDownload(result);
  if ("album_id" in result) return renderAlbum(result);
  return Object.entries(result)
    .map(([key, value]) => `- **${markdownText(key)}**：${markdownText(value)}`)
    .join("\n");
}

function toolResult(result: Record<string, unknown>) {
  const validatedResult = toolResultSchema.parse(result);
  return { content: [{ type: "text" as const, text: renderResult(validatedResult) }], details: validatedResult };
}

// ---------------------------------------------------------------- 工具定义

const ADULT_NOTE = "JM 为成人向漫画站点，返回内容为 R18 作品，仅在用户明确要求时使用。";

function toAlbumResult(album: JmAlbum): Record<string, unknown> {
  return {
    album_id: album.album_id,
    name: album.name,
    authors: album.authors,
    tags: album.tags,
    works: album.works,
    actors: album.actors,
    description: album.description,
    views: album.views,
    likes: album.likes,
    comment_count: album.comment_count,
    series_id: album.series_id,
    page_count: album.page_count,
    pub_date: album.pub_date,
    url: albumUrl(album.album_id),
    chapters: album.chapters,
  };
}

function jmSearch(log: Logger, client: JmClient) {
  return defineTool({
    name: "jm_search",
    label: "jm_search",
    description: [
      "在 JM（禁漫）搜索漫画专辑，返回专辑 ID（album_id）、标题、作者与分类。",
      ADULT_NOTE,
      "",
      "搜索方式（main_tag）：0 全部（默认）、1 标签、2 作者、3 演员。",
      "排序（order）：mr 最新（默认）、mv 最多观看、mp 最多图片、tf 最多收藏。",
      "时间段（time）：t 今天、w 本周、m 本月、a 全部（默认）。",
      "",
      "直接搜索纯数字车号会自动命中专辑（redirect_aid）。",
      "搜索词也可以直接是 album_id，此时用 jm_album 更快；",
      "选中专辑后用 jm_album 查看详情，用 jm_download 下载图片。",
    ].join("\n"),
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        maxLength: 200,
        pattern: "\\S",
        description: "关键词、标签、作者名或纯数字车号",
      }),
      main_tag: Type.Optional(
        Type.Integer({ minimum: 0, maximum: 3, description: "搜索方式：0 全部（默认）、1 标签、2 作者、3 演员" }),
      ),
      order: Type.Optional(
        Type.Union([Type.Literal("mr"), Type.Literal("mv"), Type.Literal("mp"), Type.Literal("tf")], {
          description: "排序：mr 最新（默认）、mv 最多观看、mp 最多图片、tf 最多收藏",
        }),
      ),
      time: Type.Optional(
        Type.Union([Type.Literal("t"), Type.Literal("w"), Type.Literal("m"), Type.Literal("a")], {
          description: "时间段：t 今天、w 本周、m 本月、a 全部（默认）",
        }),
      ),
      page: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 1000, description: `搜索页码，从 1 开始，默认 1（每页 ${PAGE_SIZE} 条）` }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "本页最多返回多少个专辑，默认 10" })),
    }),
    async execute(_toolCallId, { query, main_tag = 0, order = "mr", time = "a", page = 1, limit = 10 }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const keyword = query.trim();
        const { total, content, redirectAid } = await client.search(
          keyword,
          { mainTag: main_tag, order, time, page },
          signal,
        );
        if (redirectAid) {
          const album = await client.getAlbum(redirectAid, signal);
          return toolResult({
            query: keyword,
            page,
            total: 1,
            redirect_aid: redirectAid,
            results: [
              {
                album_id: album.album_id,
                name: album.name,
                author: album.authors.join("、"),
                description: album.description ?? undefined,
                url: albumUrl(album.album_id),
              },
            ],
          });
        }
        return toolResult({
          query: keyword,
          page,
          total,
          results: content.slice(0, limit).map((item) => ({
            album_id: item.id,
            name: item.name,
            author: item.author,
            description: item.description ?? undefined,
            category: item.category?.title,
            category_sub: item.category_sub?.title,
            url: albumUrl(item.id),
          })),
        });
      } catch (error) {
        log.error("JM 搜索失败", {
          event: "jm_search.failed",
          query,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `JM 搜索失败：${failure(error, signal)}` });
      }
    },
  });
}

function jmAlbum(log: Logger, client: JmClient) {
  return defineTool({
    name: "jm_album",
    label: "jm_album",
    description: [
      "按专辑 ID 查看 JM（禁漫）漫画专辑详情：标题、作者、标签、简介、发布日期、总页数与章节列表。",
      ADULT_NOTE,
      "",
      "专辑 ID 可从 jm_search 结果或专辑链接（18comic.vip/album/<id>/）获取；",
      "传入章节 ID 会自动重定向到所属专辑。",
      "多章节专辑下载时，从章节列表取章节 ID 传给 jm_download。",
    ].join("\n"),
    parameters: Type.Object({
      album_id: Type.String({ pattern: "^\\d+$", description: "JM 专辑 ID（纯数字），来自搜索结果或专辑链接" }),
    }),
    async execute(_toolCallId, { album_id }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const album = await client.getAlbum(album_id, signal);
        return toolResult(toAlbumResult(album));
      } catch (error) {
        log.error("JM 专辑详情获取失败", {
          event: "jm_album.failed",
          albumId: album_id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `JM 专辑详情获取失败：${failure(error, signal)}` });
      }
    },
  });
}

// 随机抽取的分类池
const RANDOM_CATEGORIES = ["doujin", "single", "short", "another", "hanman", "meiman"] as const;

function jmRandom(log: Logger, client: JmClient) {
  return defineTool({
    name: "jm_random",
    label: "jm_random",
    description: [
      "随机抽取一个 JM（禁漫）漫画专辑，返回专辑详情（同 jm_album）。",
      ADULT_NOTE,
      "",
      "实现方式：随机选一个分类与随机页码再随机取一本；",
      "可用 category 指定分类：doujin 同人、single 单本、short 短篇、another 其他、hanman 韩漫、meiman 美漫。",
    ].join("\n"),
    parameters: Type.Object({
      category: Type.Optional(
        Type.Union(
          RANDOM_CATEGORIES.map((item) => Type.Literal(item)),
          {
            description: "指定分类，默认从全部分类中随机",
          },
        ),
      ),
    }),
    async execute(_toolCallId, { category }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const categories = category ? [category] : [...RANDOM_CATEGORIES];
        const picked = categories[Math.floor(Math.random() * categories.length)] ?? "doujin";
        // 先取第一页拿总数，再随机跳一页，最后随机取一本。
        const first = await client.categoriesFilter(picked, 1, signal);
        if (first.total <= 0 || first.content.length === 0) throw new JmError("随机抽取失败：分类下没有作品");
        const maxPage = Math.min(Math.ceil(first.total / PAGE_SIZE), 100);
        const page = 1 + Math.floor(Math.random() * maxPage);
        const target = page === 1 ? first : await client.categoriesFilter(picked, page, signal);
        if (target.content.length === 0) throw new JmError("随机抽取失败：目标页为空，请重试");
        const item = target.content[Math.floor(Math.random() * target.content.length)];
        if (!item) throw new JmError("随机抽取失败：目标页为空，请重试");
        const album = await client.getAlbum(item.id, signal);
        return toolResult(toAlbumResult(album));
      } catch (error) {
        log.error("JM 随机抽取失败", {
          event: "jm_random.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `JM 随机抽取失败：${failure(error, signal)}` });
      }
    },
  });
}

// 排行榜周期：日/周/月对应移动端 API 的 o=mv_t / mv_w / mv_m。
const RANK_PERIODS = {
  day: { time: "t", label: "日榜" },
  week: { time: "w", label: "周榜" },
  month: { time: "m", label: "月榜" },
} as const;

function jmRecommend(log: Logger, client: JmClient) {
  return defineTool({
    name: "jm_recommend",
    label: "jm_recommend",
    description: [
      "获取 JM（禁漫）热门排行（推荐）：按日 / 周 / 月的观看数排名，可选限定分类。",
      ADULT_NOTE,
      "",
      "period：day 日榜、week 周榜（默认）、month 月榜。",
      "category 不传时为全部分类，可选 doujin 同人、single 单本、short 短篇、another 其他、hanman 韩漫、meiman 美漫。",
      "返回专辑列表（含专辑 ID 与排名），选中后用 jm_album 查看详情或 jm_download 下载。",
    ].join("\n"),
    parameters: Type.Object({
      period: Type.Optional(
        Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month")], {
          description: "榜单周期：day 日榜、week 周榜（默认）、month 月榜",
        }),
      ),
      category: Type.Optional(
        Type.Union(
          RANDOM_CATEGORIES.map((item) => Type.Literal(item)),
          { description: "限定分类，默认全部分类" },
        ),
      ),
      page: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 1000, description: `榜单页码，从 1 开始，默认 1（每页 ${PAGE_SIZE} 条）` }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "本页最多返回多少个专辑，默认 10" })),
    }),
    async execute(_toolCallId, { period = "week", category, page = 1, limit = 10 }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const rank = RANK_PERIODS[period];
        const { total, content } = await client.categoriesFilter(category ?? "0", page, signal, rank.time);
        return toolResult({
          query: `${rank.label}・${category ?? "全部分类"}`,
          title: "JM 热门排行",
          page,
          total,
          results: content.slice(0, limit).map((item, index) => ({
            album_id: item.id,
            name: item.name,
            author: item.author,
            description: item.description ?? undefined,
            category: item.category?.title,
            category_sub: item.category_sub?.title,
            url: albumUrl(item.id),
            rank: (page - 1) * PAGE_SIZE + index + 1,
          })),
        });
      } catch (error) {
        log.error("JM 热门排行获取失败", {
          event: "jm_recommend.failed",
          period,
          category: category ?? "all",
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `JM 热门排行获取失败：${failure(error, signal)}` });
      }
    },
  });
}

function jmDownload(workspace: Workspace, log: Logger, client: JmClient) {
  return defineTool({
    name: "jm_download",
    label: "jm_download",
    description: [
      "下载 JM（禁漫）漫画专辑的章节图片到本地缓存，自动还原打乱的图片（scramble）。",
      ADULT_NOTE,
      "",
      "传入 album_id：单章专辑直接下载；多章节专辑默认下载第 1 章，",
      "可用 photo_id（章节 ID，来自 jm_album 的章节列表）指定章节。",
      "默认下载第 1 页（页码从 0 开始），可用 page_indexes 指定最多 10 页。",
      "",
      "返回每页图片的本地绝对路径，用 ![说明](图片绝对路径) 发送，并附上专辑来源链接。",
    ].join("\n"),
    parameters: Type.Object({
      album_id: Type.String({ pattern: "^\\d+$", description: "JM 专辑 ID（纯数字）" }),
      photo_id: Type.Optional(Type.String({ pattern: "^\\d+$", description: "章节 ID；多章节专辑不传时默认第 1 章" })),
      page_indexes: Type.Optional(
        Type.Array(Type.Integer({ minimum: 0 }), {
          minItems: 1,
          maxItems: 10,
          description: "要下载的页码，从 0 开始，默认 [0]；每次最多 10 页",
        }),
      ),
    }),
    async execute(_toolCallId, { album_id, photo_id, page_indexes = [0] }, abortSignal) {
      const signal = requestSignal(abortSignal, 180_000);
      try {
        const album = await client.getAlbum(album_id, signal);
        const photoId = photo_id ?? album.chapters[0]?.photo_id ?? album.album_id;
        const photo = await client.getPhoto(photoId, album, signal);
        const scrambleId = Number(await client.getScrambleId(photo.photo_id, album.album_id, signal));

        const indexes = [...new Set(page_indexes)].sort((a, b) => a - b);
        if (indexes.some((index) => index >= photo.images.length)) {
          throw new JmError(`本章节共 ${photo.images.length} 页，请使用 0 到 ${photo.images.length - 1} 的页码`);
        }

        const images: { page_index: number; path: string; width: number; height: number }[] = [];
        const errors: { page_index: number; error: string }[] = [];
        for (const index of indexes) {
          const fileName = photo.images[index];
          if (!fileName)
            throw new JmError(`本章节共 ${photo.images.length} 页，请使用 0 到 ${photo.images.length - 1} 的页码`);
          try {
            // 图片 CDN 有多个域名，按顺序轮换重试。
            const candidates = client.imageCandidates(photo.photo_id, fileName);
            let cached: { realPath: string; fileName: string } | null = null;
            let lastError: unknown = new JmError("没有可用的图片域名");
            for (const url of candidates) {
              try {
                cached = await workspace.downloadToCache(url, {
                  limit: MAX_IMAGE_BYTES,
                  fallbackExt: "jpg",
                  headers: client.imageHeaders(),
                  signal,
                });
                break;
              } catch (error) {
                if (signal.aborted) throw error;
                lastError = error;
              }
            }
            if (!cached) throw lastError;

            // GIF 无法安全还原（会丢失动画帧），保持原样。
            const isGif = fileName.toLowerCase().endsWith(".gif");
            const segmentCount = isGif
              ? 0
              : scrambleSegmentCount(scrambleId, Number(photo.photo_id), fileName.replace(/\.[^.]+$/, ""));
            const decodedPath = join(
              workspace.cacheDir,
              `jm-${photo.photo_id}-${String(index + 1).padStart(3, "0")}.png`,
            );
            const { width, height } = await decodeImage(cached.realPath, decodedPath, segmentCount, { sharp });
            images.push({ page_index: index, path: decodedPath, width, height });
          } catch (error) {
            if (signal.aborted) break;
            log.error("JM 图片下载失败", {
              event: "jm_download.page_failed",
              photoId: photo.photo_id,
              pageIndex: index,
              reason: error instanceof Error ? error.message : String(error),
            });
            errors.push({ page_index: index, error: failure(error, signal) });
          }
        }
        return toolResult({
          album_id: album.album_id,
          album_name: album.name,
          photo_id: photo.photo_id,
          photo_name: photo.name,
          chapter_sort: photo.sort,
          total_images: photo.images.length,
          album_page_count: album.page_count,
          url: albumUrl(album.album_id),
          images,
          errors,
        });
      } catch (error) {
        log.error("JM 下载失败", {
          event: "jm_download.failed",
          albumId: album_id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `JM 下载失败：${failure(error, signal)}` });
      }
    },
  });
}

// ---------------------------------------------------------------- 插件入口

export default {
  name: "jm-tools",
  // 页面只做域名配置，工具本身不强依赖 webui；但配置界面需要 webui 服务。
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: configDefaults,
    });
    // 客户端在首次工具调用时才初始化网络（域名更新 + cookies + 登录）。
    const client = new JmClient(logger);
    const accountOf = (value: { username: string; password: string }) => ({
      username: value.username,
      password: value.password,
    });
    client.applyConfig(config.get().api_domains, config.get().image_domains, accountOf(config.get()));

    const snapshot = (): JmSnapshot => ({
      api_domains: config.get().api_domains,
      image_domains: config.get().image_domains,
      builtin_api_domains: [...DEFAULT_API_DOMAINS],
      builtin_image_domains: [...DEFAULT_IMAGE_DOMAINS],
      username: config.get().username,
      has_password: config.get().password.length > 0,
      logged_in: client.loginStatus().loggedIn,
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(snapshot()));
    app.put("/config", async (c) => {
      const result = configInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) {
        return c.json({ error: "配置无效：域名列表每项应为不超过 20 个的主机名，账号不超过 100 字符。" }, 400);
      }
      const input = result.data;
      const prev = config.get();
      const next = config.update(() => ({
        api_domains: input.api_domains,
        image_domains: input.image_domains,
        username: input.username ?? prev.username,
        // 密码留空表示保持已保存的密码不变。
        password: input.password ? input.password : prev.password,
      }));
      client.applyConfig(next.api_domains, next.image_domains, accountOf(next));
      logger.info("JM 配置已更新", {
        event: "config.updated",
        apiDomains: next.api_domains.length,
        imageDomains: next.image_domains.length,
        account: next.username || "(未配置)",
      });
      return c.json(snapshot());
    });

    ctx.inject(["agentTools", "workspace"], (scope) => {
      const unregister = [
        jmSearch(logger, client),
        jmAlbum(logger, client),
        jmRandom(logger, client),
        jmRecommend(logger, client),
        jmDownload(scope.workspace, logger, client),
      ].map((tool) => (scope.agentTools as AgentTools).register(tool));
      logger.info("JM 工具已注册", {
        event: "tools.registered",
        tools: ["jm_search", "jm_album", "jm_random", "jm_recommend", "jm_download"],
      });
      scope.effect(() => () => {
        for (const dispose of unregister) dispose();
        logger.info("JM 工具已注销", { event: "tools.unregistered" });
      });
    });

    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
