import { createHash, createDecipheriv } from "node:crypto";
import { mkdir, copyFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { z } from "zod";

// 以下常量与协议细节整理自开源库 JMComic-Crawler-Python（jm_config.py / jm_toolkit.py / jm_client_impl.py）。
const APP_VERSION = "2.1.13";
const APP_TOKEN_SECRET = "185Hcomic3PAPP7R";
const APP_TOKEN_SECRET_2 = "18comicAPPContent";
const API_DOMAIN_SERVER_SECRET = "diosfjckwpqpdfjkvnqQjsik";
const SCRAMBLE_268850 = 268850;
const SCRAMBLE_421926 = 421926;
const SCRAMBLE_FALLBACK = 220980;

// 网页端的专辑访问地址（用于给 Agent 返回可点击链接）
const HTML_ORIGIN = "https://18comic.vip";

const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 9; V1938CT Build/PQ3A.190705.11211812; wv) AppleWebKit/537.36 (KHTML, " +
  "like Gecko) Version/4.0 Chrome/91.0.4472.114 Safari/537.36";

// 内置移动端 API 域名；可用插件配置中的 api_domains 覆盖。
// API 域名列表留空时，会尝试从域名服务器自动获取最新列表。
export const DEFAULT_API_DOMAINS = ["www.cdnhjk.net", "www.cdngwc.cc", "www.cdngwc.net", "www.cdngwc.club"];

// 内置图片 CDN 域名；可用插件配置中的 image_domains 覆盖。
export const DEFAULT_IMAGE_DOMAINS = [
  "cdn-msp.jmapiproxy1.cc",
  "cdn-msp.jmapiproxy2.cc",
  "cdn-msp2.jmapiproxy2.cc",
  "cdn-msp3.jmapiproxy2.cc",
  "cdn-msp.jmapinodeudzn.net",
  "cdn-msp3.jmapinodeudzn.net",
];

// 提供最新 API 域名列表的服务器（返回 AES 加密的 base64 文本）。
const DOMAIN_SERVER_LIST = [
  "https://rup4a04-c01.tos-ap-southeast-1.bytepluses.com/newsvr-2025.txt",
  "https://rup4a04-c02.tos-cn-hongkong.bytepluses.com/newsvr-2025.txt",
  "https://rup4a04-c03.tos-cn-beijing.bytepluses.com.cn/newsvr-2025.txt",
];

const API_SEARCH = "/search";
const API_LOGIN = "/login";
const API_CATEGORIES_FILTER = "/categories/filter";
const API_ALBUM = "/album";
const API_CHAPTER = "/chapter";
const API_SCRAMBLE = "/chapter_view_template";
const API_SETTING = "/setting";

const PAGE_SIZE = 80;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

function md5hex(text: string): string {
  return createHash("md5").update(text, "utf8").digest("hex");
}

/** 去掉可选的协议前缀与结尾斜杠，只保留主机名。 */
function normalizeDomain(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

/** AES-256-ECB 解密并手动移除 PKCS7 padding，对齐 jmcomic 库的 decode_resp_data。 */
function aesEcbDecrypt(base64Text: string, ts: string, secret: string): string {
  const key = Buffer.from(md5hex(`${ts}${secret}`), "utf8");
  const decipher = createDecipheriv("aes-256-ecb", key, null);
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(Buffer.from(base64Text, "base64")), decipher.final()]);
  if (decrypted.length === 0) return "";
  const padding = decrypted[decrypted.length - 1] ?? 0;
  const end = padding > 0 && padding <= 16 ? decrypted.length - padding : decrypted.length;
  return decrypted.subarray(0, end).toString("utf8");
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// ---------------------------------------------------------------- 响应结构

// data 在正常响应中是加密字符串，在错误响应（如登录失败 401）中可能是空数组。
const envelopeSchema = z.object({ code: z.number(), data: z.unknown().optional(), errorMsg: z.string().optional() });

const settingSchema = z.looseObject({
  img_host: z.string().optional(),
  jm3_version: z.string().optional(),
});

const searchContentItemSchema = z.looseObject({
  id: z.coerce.string(),
  name: z.string(),
  author: z.string().optional(),
  description: z.string().nullish(),
  category: z.looseObject({ id: z.union([z.string(), z.number()]).nullish(), title: z.string().nullish() }).nullish(),
  category_sub: z
    .looseObject({ id: z.union([z.string(), z.number()]).nullish(), title: z.string().nullish() })
    .nullish(),
});

const searchResultSchema = z.looseObject({
  search_query: z.string().optional(),
  total: z.union([z.string(), z.number()]).nullish(),
  content: z.array(searchContentItemSchema).nullish(),
  redirect_aid: z.string().nullish(),
});

const chapterItemSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  name: z.string().optional(),
  sort: z.union([z.string(), z.number()]).optional(),
});

const albumDataSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  author: z.array(z.string()).nullish(),
  authors: z.array(z.string()).nullish(),
  description: z.string().nullish(),
  total_views: z.union([z.string(), z.number()]).nullish(),
  likes: z.union([z.string(), z.number()]).nullish(),
  comment_total: z.union([z.string(), z.number()]).nullish(),
  tags: z.array(z.string()).nullish(),
  works: z.array(z.string()).nullish(),
  actors: z.array(z.string()).nullish(),
  series: z.array(chapterItemSchema).nullish(),
  series_id: z.union([z.string(), z.number()]).nullish(),
  total_photos: z.union([z.string(), z.number()]).nullish(),
  addtime: z.union([z.string(), z.number()]).nullish(),
});

const photoDataSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  tags: z.string().nullish(),
  images: z.array(z.string()),
  series: z.array(chapterItemSchema).nullish(),
  series_id: z.union([z.string(), z.number()]).nullish(),
});

// /login 成功响应（解密后）：s 为会话令牌（AVS cookie），uid 为用户 ID。
const loginResultSchema = z.looseObject({
  s: z.string(),
  uid: z.union([z.string(), z.number()]).optional(),
  username: z.string().optional(),
});

export interface JmChapter {
  photo_id: string;
  sort: number;
  name: string;
}

export interface JmAlbum {
  album_id: string;
  name: string;
  authors: string[];
  tags: string[];
  works: string[];
  actors: string[];
  description: string | null;
  views: string;
  likes: string;
  comment_count: string;
  series_id: string;
  /** 专辑总页数（所有章节合计）。 */
  page_count: number;
  pub_date: string | null;
  chapters: JmChapter[];
}

export interface JmPhoto {
  photo_id: string;
  album_id: string;
  name: string;
  sort: number;
  tags: string[];
  /** 本章节全部图片文件名，如 00001.webp。 */
  images: string[];
}

function toInt(value: string | number | null | undefined): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function parseAlbum(data: z.infer<typeof albumDataSchema>): JmAlbum {
  const chapters = (data.series ?? []).map((chapter) => ({
    photo_id: String(chapter.id),
    sort: toInt(chapter.sort) || 1,
    name: (chapter.name ?? "").trim(),
  }));
  return {
    album_id: String(data.id),
    name: data.name.trim(),
    authors: data.author ?? data.authors ?? [],
    tags: data.tags ?? [],
    works: data.works ?? [],
    actors: data.actors ?? [],
    description: data.description || null,
    views: String(data.total_views ?? "0"),
    likes: String(data.likes ?? "0"),
    comment_count: String(data.comment_total ?? "0"),
    series_id: String(data.series_id ?? "0"),
    page_count: toInt(data.total_photos),
    pub_date: data.addtime ? new Date(toInt(data.addtime) * 1000).toISOString().slice(0, 10) : null,
    chapters,
  };
}

function parsePhoto(data: z.infer<typeof photoDataSchema>, fromAlbum: JmAlbum | null): JmPhoto {
  const photoId = String(data.id);
  const series = data.series ?? [];
  const chapter = series.find((item) => String(item.id) === photoId);
  const isSingle = String(data.series_id ?? "0") === "0";
  return {
    photo_id: photoId,
    album_id: isSingle ? photoId : String(data.series_id ?? fromAlbum?.album_id ?? photoId),
    name: data.name.trim(),
    sort: chapter ? toInt(chapter.sort) || 1 : 1,
    tags: (data.tags ?? "").trim() ? (data.tags ?? "").trim().split(/\s+/) : (fromAlbum?.tags ?? []),
    images: data.images,
  };
}

// ---------------------------------------------------------------- 客户端

interface ApiRequestOptions {
  /** 计算请求头 token 使用的密钥。 */
  secret?: string;
  /** 是否解密响应（/chapter_view_template 返回 HTML，不解密）。 */
  decode?: boolean;
  /** 是否从响应头捕获 cookies。 */
  captureCookies?: boolean;
  /** 提供时以 POST 表单提交（如 /login）。 */
  form?: Record<string, string>;
  timeout?: number;
}

export class JmClient {
  private readonly ts = String(Math.floor(Date.now() / 1000));
  private customApiDomains: string[] = [];
  private customImageDomains: string[] = [];
  private autoApiDomains: string[] | null = null;
  private apiDomains = [...DEFAULT_API_DOMAINS];
  private imageDomains = [...DEFAULT_IMAGE_DOMAINS];
  private version = APP_VERSION;
  private cookies: string | undefined;
  private avs: string | undefined;
  private loggedInAs: string | null = null;
  private loginUsername = "";
  private loginPassword = "";
  private loginPromise: Promise<boolean> | null = null;
  private initialized = false;
  private scrambleCache = new Map<string, string>();
  private initPromise: Promise<void> | null = null;

  private readonly log: Logger;

  constructor(log: Logger) {
    this.log = log;
  }

  /** 应用插件配置：自定义域名与账号（均为可选，留空时使用内置域名 / 不登录）。 */
  applyConfig(apiDomains: string[], imageDomains: string[], account?: { username: string; password: string }): void {
    this.customApiDomains = [...new Set(apiDomains.map(normalizeDomain).filter(Boolean))];
    this.customImageDomains = [...new Set(imageDomains.map(normalizeDomain).filter(Boolean))];
    // 自定义图片域名优先，内置域名兜底。
    this.imageDomains = [...new Set([...this.customImageDomains, ...DEFAULT_IMAGE_DOMAINS])];
    if (this.customApiDomains.length > 0) {
      // 配置了自定义 API 域名时不做自动获取，完全以配置为准。
      this.apiDomains = [...this.customApiDomains];
    } else {
      this.apiDomains = this.autoApiDomains ? [...this.autoApiDomains] : [...DEFAULT_API_DOMAINS];
    }
    // 账号变更时丢弃已持有的会话，下次请求重新登录。
    if (account) {
      const changed = account.username !== this.loginUsername || account.password !== this.loginPassword;
      if (changed) {
        this.loginUsername = account.username;
        this.loginPassword = account.password;
        this.avs = undefined;
        this.loggedInAs = null;
        this.loginPromise = null;
        // 初始化已完成时立即用新账号登录；否则留给 doInit 处理。
        if (this.initialized) void this.ensureLogin();
      }
    }
  }

  /** 当前登录状态（供配置页展示）。 */
  loginStatus(): { loggedIn: boolean; username: string | null } {
    return { loggedIn: this.loggedInAs !== null, username: this.loggedInAs };
  }

  /** 初始化：尝试更新 API 域名列表，并请求 /setting 获取 cookies、最新图床域名与版本号。 */
  private ensureInit(signal?: AbortSignal): Promise<void> {
    this.initPromise ??= this.doInit(signal).catch((error) => {
      this.initPromise = null;
      throw error;
    });
    return this.initPromise;
  }

  private async doInit(signal?: AbortSignal): Promise<void> {
    if (this.customApiDomains.length === 0) await this.updateApiDomains(signal);
    else
      this.log.info("已配置自定义 JM API 域名，跳过自动获取", {
        event: "jm.domains_custom",
        domains: this.customApiDomains,
      });
    const setting = await this.requestApi(API_SETTING, {}, { captureCookies: true, timeout: 15_000 }, signal);
    const data = settingSchema.parse(setting);

    const version = data.jm3_version;
    if (version && /^\d+(\.\d+){1,2}$/.test(version) && compareVersions(version, this.version) > 0) {
      this.log.info("JM 版本号更新", { event: "jm.version_updated", from: this.version, to: version });
      this.version = version;
    }

    const imgHost = data.img_host;
    if (imgHost) {
      const domain = imgHost.replace(/^https?:\/\//, "").split("/")[0];
      if (domain && !this.imageDomains.includes(domain)) this.imageDomains.unshift(domain);
    }
    this.initialized = true;
    // 配置了账号时登录；失败仅告警，公开内容仍可访问。
    await this.ensureLogin(signal);
  }

  /** 登录并持有 AVS 会话令牌（每次账号只尝试一次，失败不重试）。 */
  private ensureLogin(signal?: AbortSignal): Promise<boolean> {
    if (!this.loginUsername || !this.loginPassword) return Promise.resolve(false);
    this.loginPromise ??= this.doLogin(signal).catch((error) => {
      this.loginPromise = null;
      throw error;
    });
    return this.loginPromise;
  }

  private async doLogin(signal?: AbortSignal): Promise<boolean> {
    try {
      const data = loginResultSchema.parse(
        await this.requestApi(
          API_LOGIN,
          {},
          { form: { username: this.loginUsername, password: this.loginPassword }, captureCookies: true },
          signal,
        ),
      );
      this.avs = data.s;
      this.loggedInAs = data.username || this.loginUsername;
      this.log.info("JM 登录成功", {
        event: "jm.login",
        username: this.loggedInAs,
        userId: data.uid !== undefined ? String(data.uid) : undefined,
      });
      return true;
    } catch (error) {
      if (signal?.aborted) throw error;
      this.log.warn("JM 登录失败，将以未登录状态访问", {
        event: "jm.login_failed",
        username: this.loginUsername,
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private async updateApiDomains(signal?: AbortSignal): Promise<void> {
    for (const server of DOMAIN_SERVER_LIST) {
      try {
        const response = await fetch(server, {
          headers: { "User-Agent": USER_AGENT },
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
        });
        if (!response.ok) continue;
        let text = await response.text();
        while (text.length > 0 && text.charCodeAt(0) > 127) text = text.slice(1);
        const json = JSON.parse(aesEcbDecrypt(text, "", API_DOMAIN_SERVER_SECRET)) as { Server?: unknown };
        if (Array.isArray(json.Server) && json.Server.every((item) => typeof item === "string" && item.length > 0)) {
          this.log.info("已更新 JM API 域名", { event: "jm.domains_updated", domains: json.Server });
          this.autoApiDomains = json.Server;
          this.apiDomains = json.Server;
          return;
        }
      } catch {
        // 域名服务器不可达时继续尝试下一个，最终回退到内置域名。
      }
    }
    this.log.info("未能从域名服务器获取 JM API 域名，使用内置域名", { event: "jm.domains_fallback" });
  }

  private headersFor(ts: string, secret: string): Record<string, string> {
    const cookieParts = [this.cookies, this.avs ? `AVS=${this.avs}` : null].filter(Boolean);
    return {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      token: md5hex(`${ts}${secret}`),
      tokenparam: `${ts},${this.version}`,
      ...(cookieParts.length > 0 ? { Cookie: cookieParts.join("; ") } : {}),
    };
  }

  /** 请求移动端 API，自动轮换域名；返回解密后的 JSON 数据（decode: false 时返回原文）。 */
  private async requestApi(
    path: string,
    params: Record<string, string>,
    options: ApiRequestOptions = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { secret = APP_TOKEN_SECRET, timeout = 30_000 } = options;
    // 普通接口的 token 与响应解密共用客户端固定的 this.ts；
    // /chapter_view_template 历史上要求独立时间戳。
    const ts = options.decode === false ? String(Math.floor(Date.now() / 1000)) : this.ts;
    const method = options.form ? "POST" : "GET";
    const query = new URLSearchParams(options.form ? {} : params);
    const errors: string[] = [];
    for (const domain of this.apiDomains) {
      const deadline = AbortSignal.timeout(timeout);
      const merged = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        const response = await fetch(`https://${domain}${path}?${query}`, {
          method,
          headers: {
            ...this.headersFor(ts, secret),
            ...(options.form ? { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
          },
          body: options.form ? new URLSearchParams(options.form).toString() : undefined,
          signal: merged,
          redirect: "error",
        });
        if (!response.ok) {
          // 非 2xx 但带 JSON envelope 时是 API 层错误（如登录失败返回 401），
          // 直接以错误信息抛出；否则视为域名不可用，轮换下一个。
          if (options.decode !== false) {
            const text = await response.text();
            try {
              return this.parseApiResponse(text, path, ts, options);
            } catch (error) {
              if (error instanceof JmError) throw error;
            }
          }
          errors.push(`${domain}: HTTP ${response.status}`);
          continue;
        }
        if (options.captureCookies) this.captureCookies(response);
        const text = await response.text();
        return this.parseApiResponse(text, path, ts, options);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof JmError) throw error;
        errors.push(`${domain}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new JmError(`JM API 全部域名请求失败（${this.apiDomains.length} 个）：${errors.join("；")}`);
  }

  private parseApiResponse(text: string, path: string, ts: string, options: ApiRequestOptions): unknown {
    if (options.decode === false) return text;
    const envelope = envelopeSchema.parse(JSON.parse(text));
    if (envelope.code !== 200) {
      throw new JmError(envelope.errorMsg || `JM API 返回 code=${envelope.code}（${path}）`);
    }
    const { data } = envelope;
    if (typeof data !== "string" || data.length === 0) throw new JmError(`JM API 返回数据为空（${path}）`);
    const decoded = aesEcbDecrypt(data, ts, APP_TOKEN_SECRET);
    return JSON.parse(decoded);
  }

  private captureCookies(response: Response): void {
    const setCookies = response.headers.getSetCookie?.() ?? [];
    const pairs = setCookies.map((item) => item.split(";")[0] ?? "").filter((item) => item.includes("="));
    if (pairs.length > 0) this.cookies = pairs.join("; ");
  }

  // ------------------------------------------------------------ 对外方法

  async getAlbum(albumId: string, signal?: AbortSignal): Promise<JmAlbum> {
    await this.ensureInit(signal);
    const album = parseAlbum(albumDataSchema.parse(await this.requestApi(API_ALBUM, { id: albumId }, {}, signal)));
    // 传入的可能是章节 ID：series_id 非 0 且不同于本 ID 时，重定向到所属专辑。
    if (album.series_id !== "0" && album.series_id !== album.album_id) {
      return this.getAlbum(album.series_id, signal);
    }
    return album;
  }

  async getPhoto(photoId: string, fromAlbum: JmAlbum | null, signal?: AbortSignal): Promise<JmPhoto> {
    await this.ensureInit(signal);
    return parsePhoto(
      photoDataSchema.parse(await this.requestApi(API_CHAPTER, { id: photoId }, {}, signal)),
      fromAlbum,
    );
  }

  /** 获取章节的 scramble_id（同一专辑的章节共享同一个值，按专辑缓存）。 */
  async getScrambleId(photoId: string, albumId: string, signal?: AbortSignal): Promise<string> {
    const cached = this.scrambleCache.get(albumId);
    if (cached) return cached;
    await this.ensureInit(signal);
    try {
      const html = await this.requestApi(
        API_SCRAMBLE,
        { id: photoId, mode: "vertical", page: "0", app_img_shunt: "1", express: "off", v: this.ts },
        // 该接口用不同的密钥，且返回 HTML 而非加密 JSON。
        { secret: APP_TOKEN_SECRET_2, decode: false },
        signal,
      );
      const match = /var scramble_id = (\d+);/.exec(String(html));
      const segment = match?.[1];
      if (segment) {
        this.scrambleCache.set(albumId, segment);
        return segment;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      this.log.warn("获取 scramble_id 失败，使用默认值", {
        event: "jm.scramble_fallback",
        photoId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    this.scrambleCache.set(albumId, String(SCRAMBLE_FALLBACK));
    return String(SCRAMBLE_FALLBACK);
  }

  async search(
    query: string,
    {
      mainTag = 0,
      order = "mr",
      time = "a",
      page = 1,
    }: { mainTag?: number; order?: string; time?: string; page?: number },
    signal?: AbortSignal,
  ): Promise<{ total: number; content: z.infer<typeof searchContentItemSchema>[]; redirectAid: string | null }> {
    await this.ensureInit(signal);
    const data = searchResultSchema.parse(
      await this.requestApi(
        API_SEARCH,
        { main_tag: String(mainTag), search_query: query, page: String(page), o: order, t: time },
        {},
        signal,
      ),
    );
    if (data.redirect_aid) return { total: 1, content: [], redirectAid: data.redirect_aid };
    return { total: toInt(data.total), content: data.content ?? [], redirectAid: null };
  }

  async categoriesFilter(
    category: string,
    page: number,
    signal?: AbortSignal,
    time: "a" | "t" | "w" | "m" = "a",
  ): Promise<{ total: number; content: z.infer<typeof searchContentItemSchema>[] }> {
    await this.ensureInit(signal);
    // o 参数：全部时间为 mv；日/周/月榜为 mv_t / mv_w / mv_m。
    const o = time === "a" ? "mv" : `mv_${time}`;
    const data = searchResultSchema.parse(
      await this.requestApi(API_CATEGORIES_FILTER, { page: String(page), order: "", c: category, o }, {}, signal),
    );
    return { total: toInt(data.total), content: data.content ?? [] };
  }

  imageUrl(photoId: string, fileName: string): string {
    const domain = this.imageDomains[0] ?? DEFAULT_IMAGE_DOMAINS[0] ?? "cdn-msp.jmapiproxy1.cc";
    return `https://${domain}/media/photos/${photoId}/${fileName}`;
  }

  imageCandidates(photoId: string, fileName: string): string[] {
    return this.imageDomains.map((domain) => `https://${domain}/media/photos/${photoId}/${fileName}`);
  }

  imageHeaders(): Record<string, string> {
    return {
      "User-Agent": USER_AGENT,
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "X-Requested-With": "com.JMComic3.app",
      Referer: `https://${this.apiDomains[0]}/`,
      "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      ...(this.avs ? { Cookie: `AVS=${this.avs}` } : {}),
    };
  }
}

export class JmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JmError";
  }
}

// ---------------------------------------------------------------- 图片还原

/**
 * 计算图片的分割块数，对齐 jmcomic 的 get_num。
 * @param scrambleId 章节的 scramble_id
 * @param photoId 章节 ID
 * @param fileName 图片文件名（不含扩展名）
 */
export function scrambleSegmentCount(scrambleId: number, photoId: number, fileName: string): number {
  if (photoId < scrambleId) return 0;
  if (photoId < SCRAMBLE_268850) return 10;
  const x = photoId < SCRAMBLE_421926 ? 10 : 8;
  const hex = md5hex(`${photoId}${fileName}`);
  const last = hex.charCodeAt(hex.length - 1);
  return (last % x) * 2 + 2;
}

/**
 * 按 jmcomic 的 decode_and_save 算法还原被打乱的图片：原图被横向切成 num 块，
 * 打乱后的图片自底向上每块依次贴回目标位置。num 为 0 时无需还原。
 */
export async function decodeImage(
  inputPath: string,
  outputPath: string,
  num: number,
  { sharp }: { sharp: typeof import("sharp") },
): Promise<{ width: number; height: number }> {
  if (num <= 0) {
    await mkdir(dirname(outputPath), { recursive: true });
    await copyFile(inputPath, outputPath);
    const meta = await sharp(inputPath).metadata();
    return { width: meta.width ?? 0, height: meta.height ?? 0 };
  }

  const { data, info } = await sharp(inputPath).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const rowBytes = width * channels;
  const out = Buffer.from(data);
  const over = height % num;

  for (let i = 0; i < num; i++) {
    let move = Math.floor(height / num);
    let ySrc = height - move * (i + 1) - over;
    let yDst = move * i;
    if (i === 0) move += over;
    else yDst += over;
    data.copy(out, yDst * rowBytes, ySrc * rowBytes, (ySrc + move) * rowBytes);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await sharp(out, { raw: { width, height, channels } }).png().toFile(outputPath);
  return { width, height };
}

export { MAX_IMAGE_BYTES, HTML_ORIGIN, PAGE_SIZE };
