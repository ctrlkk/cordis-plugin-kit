import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { AgentTools, Workspace } from "message-contract";
import { Type } from "typebox";
import { z } from "zod";
import type { PixivSnapshot } from "../../shared/config.ts";
import { applyConfigInput, configDefaults, configInputSchema, configSchema, snapshotOf } from "./config.ts";
import { MAX_UGOIRA_ZIP_BYTES, PIXIV_ORIGIN, PixivClient, PixivError, RANKING_MODES } from "./pixiv.ts";
import type { RankingMode } from "./pixiv.ts";

function requestSignal(abortSignal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "请求超时或已取消";
  if (error instanceof z.ZodError) return "Pixiv 响应格式不符合预期";
  return error instanceof Error ? error.message : "未知错误";
}

// ---------------------------------------------------------------- 工具结果结构

const toolArtworkResultSchema = z.looseObject({
  illust_id: z.string(),
  title: z.string(),
  author_id: z.string().optional(),
  author: z.string().optional(),
  tags: z.array(z.string()).optional(),
  illust_type: z.number().optional(),
  x_restrict: z.number().optional(),
  page_count: z.number().optional(),
  create_date: z.string().optional(),
  url: z.url(),
});

const toolAuthorResultSchema = z.looseObject({
  author_id: z.string(),
  author: z.string(),
  image_url: z.string().nullable().optional(),
  url: z.url(),
});

const toolSearchResultSchema = z.looseObject({
  query: z.string(),
  page: z.number(),
  total: z.number(),
  results: z.array(z.union([toolArtworkResultSchema, toolAuthorResultSchema])),
});

const toolRecommendResultSchema = z.looseObject({
  seed_illust_id: z.string(),
  total: z.number(),
  results: z.array(toolArtworkResultSchema),
});

const toolRankingResultSchema = z.looseObject({
  mode: z.string(),
  content: z.string(),
  date: z.string(),
  page: z.number(),
  total: z.number(),
  has_more: z.boolean(),
  results: z.array(toolArtworkResultSchema),
});

const toolUserResultSchema = z.looseObject({
  author_id: z.string(),
  author: z.string(),
  bio: z.string().nullable().optional(),
  image_url: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  social: z.record(z.string(), z.unknown()).nullable().optional(),
  following_count: z.number().optional(),
  is_followed: z.boolean().optional(),
  url: z.url(),
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  has_more: z.boolean(),
  works: z.array(toolArtworkResultSchema),
});

const toolDownloadResultSchema = z.looseObject({
  illust_id: z.string(),
  title: z.string(),
  author_id: z.string(),
  author: z.string(),
  tags: z.array(z.string()),
  page_count: z.number(),
  x_restrict: z.number(),
  url: z.url(),
  archive_path: z.string().optional(),
  archive_format: z.string().optional(),
  frame_count: z.number().optional(),
  frames: z.array(z.object({ file: z.string(), delay: z.number() })).optional(),
  images: z
    .array(z.object({ page_index: z.number(), path: z.string(), width: z.number(), height: z.number() }))
    .optional(),
  errors: z.array(z.object({ page_index: z.number(), error: z.string() })).optional(),
});

const toolResultSchema = z.union([
  z.looseObject({ error: z.string() }),
  toolSearchResultSchema,
  toolUserResultSchema,
  toolDownloadResultSchema,
  toolRecommendResultSchema,
  toolRankingResultSchema,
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

function artworkItemLines(item: Record<string, unknown>, label: string, extra: string[] = []): string {
  const title = markdownLink(item.title, item.url);
  const details = [
    ...extra,
    item.author ? `作者：${markdownLink(item.author, `${PIXIV_ORIGIN}/users/${item.author_id}`)}` : undefined,
    item.author_id ? `作者 ID：${item.author_id}` : undefined,
    item.page_count !== undefined ? `页数：${item.page_count}` : undefined,
    item.x_restrict !== undefined ? `分级：${item.x_restrict}` : undefined,
    Array.isArray(item.tags) && item.tags.length ? `标签：${item.tags.map(markdownText).join("、")}` : undefined,
  ].filter(Boolean);
  return [`${label} ${title}`, ...details.map((detail) => `   - ${detail}`)].join("\n");
}

function renderSearch(result: Record<string, unknown>): string {
  const items = result.results as Record<string, unknown>[];
  const heading = items[0] && "author_id" in items[0] && !("illust_id" in items[0]) ? "作者搜索结果" : "作品搜索结果";
  const lines = [
    `## ${heading}`,
    "",
    `- 关键词：${markdownText(result.query)}`,
    `- 页码：${result.page ?? 1}`,
    `- 总数：${result.total ?? 0}`,
  ];
  if (items.length === 0) return [...lines, "", "没有找到结果。"].join("\n");
  lines.push(
    "",
    ...items.map((item, index) => {
      if ("illust_id" in item) {
        return artworkItemLines(item, `${index + 1}.`);
      }
      return `${index + 1}. ${markdownLink(item.author, item.url)}（作者 ID：${markdownText(item.author_id)}）`;
    }),
  );
  return lines.join("\n");
}

function renderRecommend(result: Record<string, unknown>): string {
  const items = (result.results ?? []) as Record<string, unknown>[];
  const lines = [
    "## 相关作品推荐",
    "",
    `- 种子作品 ID：${markdownText(result.seed_illust_id)}`,
    `- 数量：${result.total ?? 0}`,
  ];
  if (items.length === 0) {
    return [...lines, "", "没有返回相关作品；未配置登录 Cookie 时，受限内容可能不可见。"].join("\n");
  }
  lines.push("", ...items.map((item, index) => artworkItemLines(item, `${index + 1}.`)));
  return lines.join("\n");
}

function renderRanking(result: Record<string, unknown>): string {
  const items = (result.results ?? []) as Record<string, unknown>[];
  const contentLabel = result.content === "manga" ? "漫画" : "插画";
  const lines = [
    "## Pixiv 排行榜",
    "",
    `- 榜单：${markdownText(result.mode)}（${contentLabel}）`,
    `- 榜单日期：${markdownText(result.date)}`,
    `- 当前页：第 ${result.page ?? 1} 页（每页 50 名）`,
    `- 总榜作品数：${result.total ?? 0}`,
    `- 还有更多：${result.has_more ? "是" : "否"}`,
  ];
  if (items.length === 0) {
    return [...lines, "", "本页没有作品；未配置登录 Cookie 时 R18 榜单不可用。"].join("\n");
  }
  lines.push(
    "",
    ...items.map((item, index) => {
      const extra: string[] = [];
      if (item.rank !== undefined) extra.push(`名次：第 ${item.rank} 名`);
      if (item.view_count !== undefined || item.rating_count !== undefined) {
        extra.push(`浏览 / 收藏：${item.view_count ?? "-"} / ${item.rating_count ?? "-"}`);
      }
      return artworkItemLines(item, `${index + 1}.`, extra);
    }),
  );
  return lines.join("\n");
}

function renderUser(result: Record<string, unknown>): string {
  const lines = [
    `## 作者：${markdownLink(result.author, result.url)}`,
    "",
    `- 作者 ID：${markdownText(result.author_id)}`,
    `- 作品总数：${result.total ?? 0}`,
    `- 当前页：${result.page ?? 1}（每页 ${result.limit ?? 10} 件）`,
    `- 还有更多：${result.has_more ? "是" : "否"}`,
  ];
  if (result.bio) lines.push(`- 简介：${markdownText(result.bio)}`);
  if (result.website) lines.push(`- 主页：${markdownLink(result.website, result.website)}`);
  if (Array.isArray(result.social) && result.social.length) {
    lines.push(`- 社交信息：${result.social.map(markdownText).join("、")}`);
  } else if (result.social && typeof result.social === "object") {
    const social = Object.entries(result.social as Record<string, unknown>)
      .filter(([, value]) => typeof value === "string" && value)
      .map(([name, value]) => `${markdownText(name)}：${markdownText(value)}`);
    if (social.length) lines.push(`- 社交信息：${social.join("；")}`);
  }
  const works = result.works as Record<string, unknown>[];
  lines.push("", "### 作品", "");
  if (works.length === 0) lines.push("本页没有可显示的作品。");
  else
    lines.push(
      ...works.map((work, index) => {
        const details = [
          work.create_date ? `发布时间：${markdownText(work.create_date)}` : undefined,
          work.page_count !== undefined ? `页数：${work.page_count}` : undefined,
          work.x_restrict !== undefined ? `分级：${work.x_restrict}` : undefined,
          Array.isArray(work.tags) && work.tags.length ? `标签：${work.tags.map(markdownText).join("、")}` : undefined,
        ].filter(Boolean);
        return [
          `${index + 1}. ${markdownLink(work.title, work.url)}`,
          ...details.map((detail) => `   - ${detail}`),
        ].join("\n");
      }),
    );
  return lines.join("\n");
}

function renderDownload(result: Record<string, unknown>): string {
  const lines = [
    `## ${markdownText(result.title)}`,
    "",
    `- 作者：${markdownLink(result.author, `${PIXIV_ORIGIN}/users/${result.author_id}`)}`,
    `- 作品 ID：${markdownText(result.illust_id)}`,
    `- 来源：${markdownLink(result.url, result.url)}`,
    `- 页数：${result.page_count ?? "未知"}`,
    `- 分级：${result.x_restrict ?? "未知"}`,
  ];
  if (Array.isArray(result.tags) && result.tags.length) {
    lines.push(`- 标签：${result.tags.map(markdownText).join("、")}`);
  }
  if (typeof result.archive_path === "string") {
    lines.push(
      "",
      "### 动图文件",
      "",
      `- 格式：${markdownText(result.archive_format)}`,
      `- 帧数：${result.frame_count ?? 0}`,
      `- 本地路径：\`${markdownText(result.archive_path)}\``,
    );
    if (Array.isArray(result.frames) && result.frames.length) {
      lines.push("", "#### 帧信息", "", "| 文件 | 延迟（毫秒） |", "| --- | ---: |");
      for (const frame of result.frames as Record<string, unknown>[]) {
        lines.push(`| ${markdownText(frame.file)} | ${frame.delay ?? ""} |`);
      }
    }
  }
  if (Array.isArray(result.images)) {
    lines.push("", "### 已下载图片", "");
    const images = result.images as Record<string, unknown>[];
    if (images.length === 0) lines.push("没有成功下载图片。");
    else
      lines.push(
        ...images.map(
          (image) =>
            `- 第 ${Number(image.page_index) + 1} 页（${image.width} × ${image.height}）：\`${markdownText(image.path)}\``,
        ),
      );
  }
  if (Array.isArray(result.errors) && result.errors.length) {
    lines.push(
      "",
      "### 下载失败",
      "",
      ...(result.errors as Record<string, unknown>[]).map(
        (item) => `- 第 ${Number(item.page_index) + 1} 页：${markdownText(item.error)}`,
      ),
    );
  }
  return lines.join("\n");
}

function renderPixivResult(result: Record<string, unknown>): string {
  if (typeof result.error === "string") return `## Pixiv 操作失败\n\n${result.error}`;
  if (Array.isArray(result.results) && typeof result.seed_illust_id === "string") return renderRecommend(result);
  if (Array.isArray(result.results) && typeof result.mode === "string") return renderRanking(result);
  if (Array.isArray(result.results)) return renderSearch(result);
  if (Array.isArray(result.works)) return renderUser(result);
  if ("illust_id" in result) return renderDownload(result);
  return Object.entries(result)
    .map(([key, value]) => `- **${markdownText(key)}**：${markdownText(value)}`)
    .join("\n");
}

function toolResult(result: Record<string, unknown>) {
  const validatedResult = toolResultSchema.parse(result);
  return { content: [{ type: "text" as const, text: renderPixivResult(validatedResult) }], details: validatedResult };
}

// ---------------------------------------------------------------- 工具定义

const RANKING_MODE_LABELS: Record<(typeof RANKING_MODES)[number], string> = {
  daily: "日榜",
  weekly: "周榜",
  monthly: "月榜",
  rookie: "新人榜",
  original: "原创榜",
  male: "男性向榜",
  female: "女性向榜",
  daily_r18: "R18 日榜",
  weekly_r18: "R18 周榜",
  male_r18: "R18 男性向榜",
  female_r18: "R18 女性向榜",
};

const SESSION_NOTE =
  "未在 WebUI 的 Pixiv 工具页面配置登录 Cookie（PHPSESSID）时以匿名身份访问公开内容，配置后使用登录态，可见范围受账号权限影响。";

function pixivSearch(log: Logger, client: PixivClient) {
  return defineTool({
    name: "pixiv_search",
    label: "pixiv_search",
    description: [
      "搜索 Pixiv 插画、漫画或作者。可用空格组合多个关键词，优先使用日文标签或作品常用标签。",
      "",
      "搜索方式（search_type）：",
      "- tag：标签部分匹配（默认）",
      "- tag_exact：标签精确匹配",
      "- title：按标题/说明文字搜索",
      "- author：按作者昵称搜索",
      "",
      "作品搜索返回作品 ID（illust_id）、标题、作者（含 author_id）、标签、页数与分级；",
      "作者搜索返回作者名与 author_id，可传给 pixiv_user 查看作者主页。",
      "选中作品后用 pixiv_download 下载图片，本工具只搜索、不下载图片。",
      "",
      `mode 分级筛选仅对作品搜索生效。${SESSION_NOTE}`,
    ].join("\n"),
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        maxLength: 200,
        pattern: "\\S",
        description: "作品标签、标题/说明关键词或作者昵称",
      }),
      search_type: Type.Optional(
        Type.Union([Type.Literal("tag"), Type.Literal("tag_exact"), Type.Literal("title"), Type.Literal("author")], {
          description:
            "搜索类型：tag 标签部分匹配（默认），tag_exact 标签精确匹配，title 按标题/说明搜索，author 按作者昵称搜索",
        }),
      ),
      page: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 1000, description: "Pixiv 搜索页码，从 1 开始，默认 1" }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "本页最多返回多少个作品，默认 10" })),
      mode: Type.Optional(
        Type.Union([Type.Literal("all"), Type.Literal("safe"), Type.Literal("r18")], {
          description: "分级筛选，默认 all；可见范围受账号权限影响",
        }),
      ),
    }),
    async execute(
      _toolCallId,
      { query: rawQuery, search_type = "tag", page = 1, limit = 10, mode = "all" },
      abortSignal,
    ) {
      const query = rawQuery.trim();
      const signal = requestSignal(abortSignal, 30_000);
      try {
        if (search_type === "author") {
          const body = await client.searchUsers(query, page, signal);
          return toolResult({
            query,
            page,
            total: body.page.total,
            results: body.users.slice(0, limit).map((user) => ({
              author_id: user.userId,
              author: user.name,
              image_url: user.imageBig ?? user.image,
              url: `${PIXIV_ORIGIN}/users/${user.userId}`,
            })),
          });
        }

        const sMode = search_type === "tag" ? "s_tag" : search_type === "tag_exact" ? "s_tag_full" : "s_tc";
        const body = await client.searchArtworks(query, { page, mode, sMode }, signal);
        return toolResult({
          query,
          page,
          total: body.illustManga.total,
          results: body.illustManga.data
            .filter((item) => !item.isMasked && item.title !== undefined)
            .slice(0, limit)
            .map((item) => ({
              illust_id: item.id,
              title: item.title,
              author_id: item.userId,
              author: item.userName,
              tags: item.tags,
              illust_type: item.illustType,
              x_restrict: item.xRestrict,
              page_count: item.pageCount,
              url: `${PIXIV_ORIGIN}/artworks/${item.id}`,
            })),
        });
      } catch (error) {
        log.error("Pixiv 搜索失败", {
          event: "pixiv_search.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `Pixiv 搜索失败：${failure(error, signal)}` });
      }
    },
  });
}

function pixivUser(log: Logger, client: PixivClient) {
  return defineTool({
    name: "pixiv_user",
    label: "pixiv_user",
    description: [
      "按作者 ID 查看 Pixiv 作者主页，返回简介、头像、主页链接、社交信息，以及插画/漫画作品列表。",
      "",
      "作品列表按作品 ID 从新到旧排列，支持分页读取；每页作品含标题、标签、分级、页数、发布时间与链接，has_more 表示是否还有下一页。",
      "作者 ID 可从 pixiv_search 结果的 author_id 或作者主页链接获取。",
      "",
      SESSION_NOTE,
    ].join("\n"),
    parameters: Type.Object({
      user_id: Type.String({
        pattern: "^\\d+$",
        description: "Pixiv 作者 ID，来自作品搜索结果中的 author_id 或作者主页链接",
      }),
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, description: "作品页码，从 1 开始，默认 1" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "每页最多返回多少个作品，默认 10" })),
    }),
    async execute(_toolCallId, { user_id, page = 1, limit = 10 }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const [profile, profileWorks] = await Promise.all([
          client.getProfile(user_id, signal),
          client.getProfileWorkIds(user_id, signal),
        ]);
        const workIds = [...new Set([...(profileWorks.illusts ?? []), ...(profileWorks.manga ?? [])])].sort((a, b) =>
          b.localeCompare(a, undefined, { numeric: true }),
        );
        const total = workIds.length;
        const pageIds = workIds.slice((page - 1) * limit, page * limit);
        // Pixiv 返回完整 ID 列表；只为当前页的 ID 请求元数据。
        const works = await client.getProfileWorks(user_id, pageIds, page === 1, signal);
        const pageWorks = pageIds.flatMap((id) => {
          const work = works.works[id];
          if (!work || work.isMasked || work.title === undefined) return [];
          return [
            {
              illust_id: work.id ?? id,
              title: work.title,
              illust_type: work.illustType,
              x_restrict: work.xRestrict,
              page_count: work.pageCount,
              tags: work.tags,
              create_date: work.createDate,
              url: `${PIXIV_ORIGIN}/artworks/${work.id ?? id}`,
            },
          ];
        });

        return toolResult({
          author_id: profile.userId,
          author: profile.name,
          bio: profile.comment,
          image_url: profile.imageBig ?? profile.image,
          website: profile.webpage,
          social: profile.social,
          following_count: profile.following,
          is_followed: profile.isFollowed,
          url: `${PIXIV_ORIGIN}/users/${profile.userId}`,
          page,
          limit,
          total,
          has_more: page * limit < total,
          works: pageWorks,
        });
      } catch (error) {
        log.error("Pixiv 作者主页获取失败", {
          event: "pixiv_user.failed",
          userId: user_id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `Pixiv 作者主页获取失败：${failure(error, signal)}` });
      }
    },
  });
}

function pixivRecommend(log: Logger, client: PixivClient) {
  return defineTool({
    name: "pixiv_recommend",
    label: "pixiv_recommend",
    description: [
      "获取某作品的相关作品推荐（Pixiv artwork 页的“相关作品”），返回与种子作品相似的作品列表。",
      "",
      "返回作品 ID（illust_id）、标题、作者、标签、页数与分级，选中后用 pixiv_download 下载，本工具只推荐、不下载图片。",
      "适合从 pixiv_search / pixiv_user 的结果出发继续找同类作品；也可直接传任意作品 ID。",
      "",
      "未配置登录 Cookie（WebUI 的 Pixiv 工具页面）时匿名访问公开内容，R18 种子的推荐结果会明显受限。",
    ].join("\n"),
    parameters: Type.Object({
      illust_id: Type.String({ pattern: "^\\d+$", description: "种子作品 ID，来自搜索结果、作者作品列表或作品链接" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30, description: "最多返回多少个相关作品，默认 10" })),
    }),
    async execute(_toolCallId, { illust_id, limit = 10 }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        const body = await client.getRecommend(illust_id, limit, signal);
        const results = body.illusts
          .filter((item) => !item.isMasked)
          .slice(0, limit)
          .map((item) => ({
            illust_id: item.id,
            title: item.title,
            author_id: item.userId,
            author: item.userName,
            tags: item.tags,
            illust_type: item.illustType,
            x_restrict: item.xRestrict,
            page_count: item.pageCount,
            create_date: item.createDate,
            url: `${PIXIV_ORIGIN}/artworks/${item.id}`,
          }));
        return toolResult({ seed_illust_id: illust_id, total: results.length, results });
      } catch (error) {
        log.error("Pixiv 相关作品获取失败", {
          event: "pixiv_recommend.failed",
          illustId: illust_id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `Pixiv 相关作品获取失败：${failure(error, signal)}` });
      }
    },
  });
}

function pixivRanking(log: Logger, client: PixivClient) {
  return defineTool({
    name: "pixiv_ranking",
    label: "pixiv_ranking",
    description: [
      "获取 Pixiv 排行榜（日榜/周榜/月榜等），返回名次、标题、作者、标签与浏览/收藏数。",
      "",
      "mode 榜单类型：daily 日榜（默认）、weekly 周榜、monthly 月榜、rookie 新人榜、original 原创、male 男性向、female 女性向；",
      "daily_r18 / weekly_r18 / male_r18 / female_r18 为 R18 榜单，需在 WebUI 的 Pixiv 工具页面配置登录 Cookie。",
      "content：illust 插画（默认）、manga 漫画。",
      "date 为榜单日期（YYYYMMDD，默认最新一天）；每页 50 名，用 page 翻页。",
      "结果里的 illust_id 可传给 pixiv_download 下载。",
    ].join("\n"),
    parameters: Type.Object({
      mode: Type.Optional(
        Type.Union(
          RANKING_MODES.map((item) => Type.Literal(item)),
          {
            description: `榜单类型，默认 daily 日榜：${Object.entries(RANKING_MODE_LABELS)
              .map(([k, v]) => `${k} ${v}`)
              .join("、")}`,
          },
        ),
      ),
      content: Type.Optional(
        Type.Union([Type.Literal("illust"), Type.Literal("manga")], {
          description: "作品类型：illust 插画（默认）、manga 漫画",
        }),
      ),
      date: Type.Optional(Type.String({ pattern: "^\\d{8}$", description: "榜单日期 YYYYMMDD，不传默认最新一天" })),
      page: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, description: "榜单页码，每页 50 名，默认 1" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "本页最多返回多少个作品，默认 10" })),
    }),
    async execute(_toolCallId, { mode = "daily", content = "illust", date, page = 1, limit = 10 }, abortSignal) {
      const signal = requestSignal(abortSignal, 30_000);
      try {
        // Type.Union 由映射数组生成，Static 推断退化成了 string，这里收窄回榜单字面量。
        const body = await client.getRanking({ mode: mode as RankingMode, content, date, page }, signal);
        const results = body.contents.slice(0, limit).map((item) => ({
          illust_id: item.illust_id,
          title: item.title,
          author_id: item.user_id,
          author: item.user_name,
          tags: item.tags,
          illust_type: item.illust_type,
          page_count: item.illust_page_count,
          rank: item.rank,
          view_count: item.view_count,
          rating_count: item.rating_count,
          url: `${PIXIV_ORIGIN}/artworks/${item.illust_id}`,
        }));
        return toolResult({
          mode,
          content,
          date: body.date,
          page,
          total: body.rank_total ?? 0,
          has_more: body.next != null,
          results,
        });
      } catch (error) {
        log.error("Pixiv 排行榜获取失败", {
          event: "pixiv_ranking.failed",
          mode,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `Pixiv 排行榜获取失败：${failure(error, signal)}` });
      }
    },
  });
}

function pixivDownload(workspace: Workspace, log: Logger, client: PixivClient) {
  return defineTool({
    name: "pixiv_download",
    label: "pixiv_download",
    description: [
      "按作品 ID 下载 Pixiv 插画/漫画图片或动图 ZIP 到本地缓存。",
      "",
      "普通插画/漫画：默认下载原图第 1 页（页码从 0 开始），单张上限 20 MiB；",
      "可用 page_indexes 指定最多 10 页，quality 选择 regular 尺寸。",
      "返回每页图片的本地绝对路径，用 ![说明](图片绝对路径) 发送，并附上作品来源链接；",
      "不要直接发送 pximg URL——它需要防盗链请求头，无法直接访问。",
      "",
      "动图（illustType 为 2）：页码和尺寸选项不适用。",
      "返回 archive_path（ZIP，上限 100 MiB）与逐帧 file/delay 毫秒信息，",
      "可解压 ZIP 后交给本机 ffmpeg 将帧序列转码为动画（需已安装 ffmpeg）。",
      "",
      "需要登录权限的作品须在 WebUI 的 Pixiv 工具页面配置登录 Cookie（PHPSESSID），公开作品可匿名下载。",
    ].join("\n"),
    parameters: Type.Object({
      illust_id: Type.String({ pattern: "^\\d+$", description: "Pixiv 作品 ID，来自搜索结果或作品链接中的数字" }),
      page_indexes: Type.Optional(
        Type.Array(Type.Integer({ minimum: 0 }), {
          minItems: 1,
          maxItems: 10,
          description: "要下载的页码，从 0 开始，默认 [0]；每次最多 10 页",
        }),
      ),
      quality: Type.Optional(
        Type.Union([Type.Literal("original"), Type.Literal("regular")], {
          description: "图片尺寸，默认 original 原图",
        }),
      ),
    }),
    async execute(_toolCallId, { illust_id, page_indexes = [0], quality = "original" }, abortSignal) {
      const signal = requestSignal(abortSignal, 120_000);
      try {
        const artwork = await client.getIllust(illust_id, signal);
        if (artwork.illustType === 2) {
          const metadata = await client.getUgoiraMeta(illust_id, signal);
          const archiveUrl = metadata.originalSrc ?? metadata.src;
          if (!archiveUrl) throw new PixivError("Pixiv 未返回动图 ZIP 地址");
          const zipUrl = client.assertPximgUrl(archiveUrl);
          const cached = await workspace.downloadToCache(zipUrl.href, {
            limit: MAX_UGOIRA_ZIP_BYTES,
            fallbackExt: "zip",
            headers: client.imageHeaders(),
            signal,
          });
          return toolResult({
            illust_id: artwork.id,
            title: artwork.title,
            author_id: artwork.userId,
            author: artwork.userName,
            tags: artwork.tags.tags.map((tag) => tag.tag),
            page_count: artwork.pageCount,
            x_restrict: artwork.xRestrict,
            url: `${PIXIV_ORIGIN}/artworks/${artwork.id}`,
            archive_path: cached.realPath,
            archive_format: "zip",
            frame_count: metadata.frames.length,
            frames: metadata.frames,
          });
        }
        const pages = await client.getIllustPages(illust_id, signal);
        const indexes = [...new Set(page_indexes)];
        if (indexes.some((index) => index >= pages.length)) {
          throw new PixivError(`作品共 ${pages.length} 页，请使用 0 到 ${pages.length - 1} 的页码`);
        }

        const images: { page_index: number; path: string; width: number; height: number }[] = [];
        const errors: { page_index: number; error: string }[] = [];
        for (const index of indexes) {
          const page = pages[index];
          if (!page) throw new PixivError(`作品共 ${pages.length} 页，请使用 0 到 ${pages.length - 1} 的页码`);
          try {
            const url = client.assertPximgUrl(page.urls[quality]);
            const cached = await workspace.downloadToCache(url.href, {
              limit: 20 * 1024 * 1024,
              headers: client.imageHeaders(),
              signal,
            });
            images.push({ page_index: index, path: cached.realPath, width: page.width, height: page.height });
          } catch (error) {
            log.error("Pixiv 图片下载失败", {
              event: "pixiv_download.page_failed",
              illustId: illust_id,
              pageIndex: index,
              reason: error instanceof Error ? error.message : String(error),
            });
            errors.push({ page_index: index, error: failure(error, signal) });
            if (signal.aborted) break;
          }
        }
        return toolResult({
          illust_id: artwork.id,
          title: artwork.title,
          author_id: artwork.userId,
          author: artwork.userName,
          tags: artwork.tags.tags.map((tag) => tag.tag),
          page_count: artwork.pageCount,
          x_restrict: artwork.xRestrict,
          url: `${PIXIV_ORIGIN}/artworks/${artwork.id}`,
          images,
          errors,
        });
      } catch (error) {
        log.error("Pixiv 作品获取失败", {
          event: "pixiv_download.failed",
          illustId: illust_id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `Pixiv 下载失败：${failure(error, signal)}` });
      }
    },
  });
}

// ---------------------------------------------------------------- 插件入口

export default {
  name: "pixiv-tools",
  // 工具本身不强依赖 webui，但登录 Cookie 配置页面需要 webui 服务。
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger: Logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: configDefaults,
    });
    // 客户端每次请求即时读取配置中的登录 Cookie，保存配置后立即生效。
    const client = new PixivClient(() => config.get().php_sessid || undefined);

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    // 快照不返回 Cookie 明文；前端密码框留空即表示保持原值。
    app.get("/", (c) => c.json(snapshotOf(config.get())));
    app.put("/config", async (c) => {
      const parsed = configInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ error: "配置无效：PHPSESSID 不能超过 200 字符，且不能包含空白、分号或逗号。" }, 400);
      }
      const next = config.update((previous) => applyConfigInput(previous, parsed.data));
      logger.info("Pixiv 配置已更新", {
        event: "config.updated",
        session_configured: snapshotOf(next).session_configured,
      });
      return c.json(snapshotOf(next));
    });

    ctx.inject(["agentTools", "workspace"], (scope) => {
      const tools = scope.agentTools as AgentTools;
      const unregister = [
        pixivSearch(logger, client),
        pixivUser(logger, client),
        pixivRecommend(logger, client),
        pixivRanking(logger, client),
        // 下载走工作区统一的缓存下载服务（按 URL 去重并限量）。
        pixivDownload(scope.workspace, logger, client),
      ].map((tool) => tools.register(tool));
      logger.info("Pixiv 工具已注册", {
        event: "tools.registered",
        tools: ["pixiv_search", "pixiv_user", "pixiv_recommend", "pixiv_ranking", "pixiv_download"],
      });
      scope.effect(() => () => {
        for (const dispose of unregister) dispose();
        logger.info("Pixiv 工具已注销", { event: "tools.unregistered" });
      });
    });

    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
