import { z } from "zod";

// Pixiv 网页端访问地址（也是 /ajax 接口的 base），同时用于给 Agent 返回可点击链接。
export const PIXIV_ORIGIN = "https://www.pixiv.net";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

const MAX_JSON_BYTES = 5 * 1024 * 1024;

// 动图 ZIP 下载上限。
export const MAX_UGOIRA_ZIP_BYTES = 100 * 1024 * 1024;

export const RANKING_MODES = [
  "daily",
  "weekly",
  "monthly",
  "rookie",
  "original",
  "male",
  "female",
  "daily_r18",
  "weekly_r18",
  "male_r18",
  "female_r18",
] as const;

export type RankingMode = (typeof RANKING_MODES)[number];

// ---------------------------------------------------------------- 响应结构

const searchResultSchema = z.object({
  illustManga: z.object({
    total: z.number(),
    data: z.array(
      z.object({
        id: z.string(),
        isMasked: z.boolean().optional(),
        title: z.string().optional(),
        userId: z.string().optional(),
        userName: z.string().optional(),
        tags: z.array(z.string()).optional(),
        illustType: z.number().optional(),
        xRestrict: z.number().optional(),
        pageCount: z.number().optional(),
      }),
    ),
  }),
});

const userSearchResultSchema = z.object({
  page: z.object({ total: z.number() }),
  users: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      image: z.string().nullable().optional(),
      imageBig: z.string().nullable().optional(),
    }),
  ),
});

const artworkSchema = z.object({
  id: z.string(),
  title: z.string(),
  userId: z.string(),
  userName: z.string(),
  illustType: z.number(),
  xRestrict: z.number(),
  pageCount: z.number(),
  tags: z.object({ tags: z.array(z.object({ tag: z.string() })) }),
});

const pagesSchema = z.array(
  z.object({
    urls: z.object({ original: z.url(), regular: z.url() }),
    width: z.number(),
    height: z.number(),
  }),
);

const ugoiraMetadataSchema = z.object({
  src: z.url().nullable().optional(),
  originalSrc: z.url().nullable().optional(),
  frames: z.array(
    z.object({
      file: z
        .string()
        .min(1)
        .refine((file) => !file.includes("/") && !file.includes("\\")),
      delay: z.number().int().positive(),
    }),
  ),
});

const userProfileSchema = z.object({
  userId: z.string(),
  name: z.string(),
  image: z.string().nullable().optional(),
  imageBig: z.string().nullable().optional(),
  comment: z.string().nullable().optional(),
  webpage: z.string().nullable().optional(),
  social: z.record(z.string(), z.unknown()).nullable().optional(),
  following: z.number().optional(),
  isFollowed: z.boolean().optional(),
});

const userWorkSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  illustType: z.number().optional(),
  xRestrict: z.number().optional(),
  pageCount: z.number().optional(),
  tags: z.array(z.string()).optional(),
  createDate: z.string().optional(),
  isMasked: z.boolean().optional(),
});

const userWorkIdsSchema = z.union([
  z.record(z.string(), z.unknown()).transform((workIds) => Object.keys(workIds)),
  z.array(z.union([z.string(), z.number()])).transform((workIds) => workIds.map(String)),
]);

const userProfileWorksSchema = z.object({
  illusts: userWorkIdsSchema.nullable().optional(),
  manga: userWorkIdsSchema.nullable().optional(),
});

const userWorksSchema = z.object({
  works: z.record(z.string(), userWorkSchema.nullable()),
});

const recommendResultSchema = z.object({
  illusts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      userId: z.string(),
      userName: z.string().optional(),
      tags: z.array(z.string()).optional(),
      illustType: z.number().optional(),
      xRestrict: z.number().optional(),
      pageCount: z.number().optional(),
      createDate: z.string().optional(),
      isMasked: z.boolean().optional(),
    }),
  ),
});

const rankingItemSchema = z.object({
  title: z.string(),
  illust_id: z.union([z.string(), z.number()]).transform(String),
  user_id: z.union([z.string(), z.number()]).transform(String).optional(),
  user_name: z.string().optional(),
  tags: z.array(z.string()).optional(),
  // ranking.php 的数值字段多为字符串，统一转成数字。
  illust_type: z.union([z.string(), z.number()]).transform(Number).optional(),
  illust_page_count: z.union([z.string(), z.number()]).transform(Number).optional(),
  rank: z.number(),
  view_count: z.number().nullable().optional(),
  rating_count: z.number().nullable().optional(),
});

const rankingResultSchema = z.object({
  contents: z.array(rankingItemSchema),
  next: z.number().nullable().optional(),
  date: z.string(),
  rank_total: z.number().optional(),
});

// ---------------------------------------------------------------- 请求

async function readJsonResponse(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Pixiv 返回空响应");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        await reader.cancel();
        throw new Error("Pixiv 响应超过 5 MiB 限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function requestPixiv(path: string, signal: AbortSignal, session: string | undefined): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetch(new URL(path, PIXIV_ORIGIN), {
    headers: {
      Referer: `${PIXIV_ORIGIN}/`,
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      ...(session ? { Cookie: `PHPSESSID=${session}` } : {}),
    },
    signal,
    // 登录重定向不是有效的 API 响应，也不应继续携带 Cookie 请求其他站点。
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Pixiv 返回 HTTP ${response.status}；请检查网络连接与访问权限`);
  }
  const envelope = z
    .object({ error: z.boolean(), message: z.string().optional(), body: z.unknown() })
    .parse(await readJsonResponse(response));
  if (envelope.error) throw new Error(envelope.message || "Pixiv 请求失败");
  return envelope.body;
}

// ranking.php 直接返回 JSON 对象，不走 /ajax 的 {error, body} 信封。
async function requestRanking(path: string, signal: AbortSignal, session: string | undefined): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetch(new URL(path, PIXIV_ORIGIN), {
    headers: {
      Referer: `${PIXIV_ORIGIN}/`,
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      ...(session ? { Cookie: `PHPSESSID=${session}` } : {}),
    },
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Pixiv 返回 HTTP ${response.status}；请检查网络连接与访问权限`);
  }
  return readJsonResponse(response);
}

export class PixivError extends Error {}

// ---------------------------------------------------------------- 客户端

/**
 * Pixiv 网页端 API 客户端：封装请求头、登录 Cookie 与响应校验，
 * 方法返回 zod 解析后的强类型数据。登录 Cookie 来自插件配置（WebUI 维护），
 * 每次请求即时读取，保存配置后无需重启即可生效。
 */
export class PixivClient {
  private readonly getSession: () => string | undefined;

  constructor(getSession: () => string | undefined) {
    this.getSession = getSession;
  }

  private session(): string | undefined {
    const session = this.getSession()?.trim();
    return session ? session : undefined;
  }

  hasSession(): boolean {
    return this.session() !== undefined;
  }

  /** 图片 CDN 只需 Referer 防盗链头，PHPSESSID 仅用于 Pixiv API。 */
  imageHeaders(): Record<string, string> {
    return { Referer: `${PIXIV_ORIGIN}/`, "User-Agent": USER_AGENT };
  }

  /** 校验并解析 pximg 图片地址；防盗链要求 https 与 Referer，非 Pixiv CDN 的地址一律拒绝。 */
  assertPximgUrl(url: string): URL {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".pximg.net")) {
      throw new PixivError("图片地址不是 Pixiv 图片服务器");
    }
    return parsed;
  }

  async searchArtworks(
    query: string,
    options: { page: number; mode: string; sMode: string },
    signal: AbortSignal,
  ): Promise<z.infer<typeof searchResultSchema>> {
    const params = new URLSearchParams({
      word: query,
      p: String(options.page),
      mode: options.mode,
      s_mode: options.sMode,
      type: "all",
    });
    return searchResultSchema.parse(
      await requestPixiv(`/ajax/search/artworks/${encodeURIComponent(query)}?${params}`, signal, this.session()),
    );
  }

  async searchUsers(nick: string, page: number, signal: AbortSignal): Promise<z.infer<typeof userSearchResultSchema>> {
    const params = new URLSearchParams({ nick, s_mode: "s_usr", i: "1", p: String(page), lang: "zh" });
    return userSearchResultSchema.parse(await requestPixiv(`/ajax/search/users?${params}`, signal, this.session()));
  }

  async getProfile(userId: string, signal: AbortSignal): Promise<z.infer<typeof userProfileSchema>> {
    return userProfileSchema.parse(await requestPixiv(`/ajax/user/${userId}?full=1`, signal, this.session()));
  }

  /** 作者的全部作品 ID 列表（插画 + 漫画，不含元数据）。 */
  async getProfileWorkIds(userId: string, signal: AbortSignal): Promise<z.infer<typeof userProfileWorksSchema>> {
    return userProfileWorksSchema.parse(
      await requestPixiv(`/ajax/user/${userId}/profile/all?lang=zh`, signal, this.session()),
    );
  }

  /** 按作品 ID 批量取元数据；ids 为空时返回空结果，不发起请求。 */
  async getProfileWorks(
    userId: string,
    workIds: string[],
    firstPage: boolean,
    signal: AbortSignal,
  ): Promise<z.infer<typeof userWorksSchema>> {
    if (workIds.length === 0) return { works: {} };
    const params = new URLSearchParams({
      work_category: "illustManga",
      is_first_page: firstPage ? "1" : "0",
      lang: "zh",
    });
    for (const id of workIds) params.append("ids[]", id);
    return userWorksSchema.parse(
      await requestPixiv(`/ajax/user/${userId}/profile/illusts?${params}`, signal, this.session()),
    );
  }

  async getIllust(illustId: string, signal: AbortSignal): Promise<z.infer<typeof artworkSchema>> {
    return artworkSchema.parse(await requestPixiv(`/ajax/illust/${illustId}`, signal, this.session()));
  }

  async getUgoiraMeta(illustId: string, signal: AbortSignal): Promise<z.infer<typeof ugoiraMetadataSchema>> {
    return ugoiraMetadataSchema.parse(
      await requestPixiv(`/ajax/illust/${illustId}/ugoira_meta`, signal, this.session()),
    );
  }

  async getIllustPages(illustId: string, signal: AbortSignal): Promise<z.infer<typeof pagesSchema>> {
    return pagesSchema.parse(await requestPixiv(`/ajax/illust/${illustId}/pages`, signal, this.session()));
  }

  async getRecommend(
    illustId: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<z.infer<typeof recommendResultSchema>> {
    const params = new URLSearchParams({ limit: String(limit), lang: "zh" });
    return recommendResultSchema.parse(
      await requestPixiv(`/ajax/illust/${illustId}/recommend/init?${params}`, signal, this.session()),
    );
  }

  async getRanking(
    options: { mode: RankingMode; content: "illust" | "manga"; date?: string; page: number },
    signal: AbortSignal,
  ): Promise<z.infer<typeof rankingResultSchema>> {
    if (options.mode.endsWith("_r18") && !this.session()) {
      throw new PixivError("R18 榜单需要登录 Cookie，请先在 WebUI 的 Pixiv 工具页面配置 PHPSESSID");
    }
    const params = new URLSearchParams({ mode: options.mode, content: options.content, format: "json" });
    if (options.date) params.set("date", options.date);
    if (options.page > 1) params.set("p", String(options.page));
    return rankingResultSchema.parse(await requestRanking(`/ranking.php?${params}`, signal, this.session()));
  }
}
