import { createDecipheriv, createHash } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { waitWithSignal } from "utils/abort";
import { z } from "zod";
import type { JmLoginStatus } from "../../shared/config.ts";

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
const CONTENT_PATHS = new Set([API_SEARCH, API_CATEGORIES_FILTER, API_ALBUM, API_CHAPTER]);
const LOGIN_REQUIRED =
  /(?:請|请|需要|必須|必须|尚未|未)(?:先)?(?:登[錄录]|登入)|(?:登[錄录]|登入)(?:後|后|才能|失效|過期|过期)|login required|not logged in|please (?:log|sign) in/i;
const LOGIN_REQUIRED_MESSAGE = "JM 要求登录后才能访问此内容。请在 JM 工具配置页登录或重新登录后重试。";
const DETAIL_FALLBACK_TIMEOUT = 8_000;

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

function isEmptyData(data: unknown): boolean {
  if (data == null || data === "") return true;
  return typeof data === "object" && Object.keys(data).length === 0;
}

function isMissingDetail(data: unknown): boolean {
  if (data == null) return true;
  if (typeof data !== "object" || Array.isArray(data)) return false;
  return !("name" in data) || data.name == null || (typeof data.name === "string" && data.name.trim() === "");
}

type DetailGap = "missing" | "no_images";

function detailGap(path: string, data: unknown): DetailGap | undefined {
  if (path !== API_ALBUM && path !== API_CHAPTER) return;
  if (isMissingDetail(data)) return "missing";
  if (path === API_CHAPTER && data !== null && typeof data === "object") {
    const images = "images" in data ? data.images : undefined;
    if (images == null || (Array.isArray(images) && images.length === 0)) return "no_images";
  }
}

function readCookies(response: Response): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";", 1)[0] ?? "";
    const equals = pair.indexOf("=");
    if (equals > 0) cookies.set(pair.slice(0, equals), pair.slice(equals + 1));
  }
  return cookies;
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
  images: z.array(z.string()).nullish(),
  series: z.array(chapterItemSchema).nullish(),
  series_id: z.union([z.string(), z.number()]).nullish(),
});

// /login 成功响应（解密后）：s 为会话令牌（AVS cookie），uid 为用户 ID。
const loginResultSchema = z.object({
  s: z.string().min(1),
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
    images: data.images ?? [],
  };
}

// ---------------------------------------------------------------- 客户端

interface ApiRequestOptions {
  /** 计算请求头 token 使用的密钥。 */
  secret?: string;
  /** 是否解密响应（/chapter_view_template 返回 HTML，不解密）。 */
  decode?: boolean;
  /** 提供时以 POST 表单提交（如 /login）。 */
  form?: Record<string, string>;
  timeout?: number;
}

interface ApiResponse {
  data: unknown;
  response: Response;
  domain: string;
}

export class JmClient {
  private readonly ts = String(Math.floor(Date.now() / 1000));
  private customApiDomains: string[] = [];
  private customImageDomains: string[] = [];
  private apiDomains = [...DEFAULT_API_DOMAINS];
  private settingImageDomain: string | undefined;
  private version = APP_VERSION;
  private guestCookies = new Map<string, string>();
  private session: { domain: string; cookies: Map<string, string> } | null = null;
  private detailDomains = new Map<string, string>();
  private loginUsername = "";
  private loginPassword = "";
  private login: { state: JmLoginStatus; error: string | null } = { state: "logged_out", error: null };
  private loginAttempt: { controller: AbortController; promise: Promise<void> } | null = null;
  private scrambleCache = new Map<string, string>();
  private initPromise: Promise<void> | null = null;
  private apiLifetime = new AbortController();

  private readonly log: Logger;

  constructor(log: Logger) {
    this.log = log;
  }

  /** 应用插件配置：自定义域名与账号（均为可选，留空时使用内置域名 / 不登录）。 */
  applyConfig(apiDomains: string[], imageDomains: string[], account?: { username: string; password: string }): void {
    const domains = [...new Set(apiDomains.map(normalizeDomain).filter(Boolean))];
    const domainsChanged = JSON.stringify(domains) !== JSON.stringify(this.customApiDomains);
    this.customImageDomains = [...new Set(imageDomains.map(normalizeDomain).filter(Boolean))];
    if (domainsChanged) {
      this.apiLifetime.abort();
      this.apiLifetime = new AbortController();
      this.initPromise = null;
      this.customApiDomains = domains;
      this.apiDomains = domains.length > 0 ? domains : [...DEFAULT_API_DOMAINS];
      this.guestCookies.clear();
      this.settingImageDomain = undefined;
      this.version = APP_VERSION;
      this.scrambleCache.clear();
    }
    const accountChanged =
      account && (account.username !== this.loginUsername || account.password !== this.loginPassword);
    if (account) {
      this.loginUsername = account.username;
      this.loginPassword = account.password;
    }
    if (domainsChanged || accountChanged) {
      this.loginAttempt?.controller.abort();
      this.loginAttempt = null;
      this.session = null;
      this.detailDomains = new Map();
      this.login = { state: "logged_out", error: null };
    }
    if (this.login.state !== "logged_in") this.startLogin();
  }

  /** 当前登录状态（供配置页展示）。 */
  loginStatus() {
    return this.login;
  }

  startLogin(): void {
    if (!this.loginUsername || !this.loginPassword || this.loginAttempt) return;
    this.session = null;
    this.detailDomains = new Map();
    this.login = { state: "logging_in", error: null };
    const controller = new AbortController();
    const promise = this.doLogin(controller.signal).finally(() => {
      if (this.loginAttempt?.controller === controller) this.loginAttempt = null;
    });
    this.loginAttempt = { controller, promise };
  }

  /** 初始化：尝试更新 API 域名列表，并请求 /setting 获取 cookies、最新图床域名与版本号。 */
  private ensureInit(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    const lifetime = this.apiLifetime.signal;
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(22_000)]);
    this.initPromise = this.doInit(signal).catch((error) => {
      if (!lifetime.aborted) this.initPromise = null;
      throw error;
    });
    return this.initPromise;
  }

  private async doInit(signal: AbortSignal): Promise<void> {
    if (this.customApiDomains.length === 0) await this.updateApiDomains(signal);
    else
      this.log.info("已配置自定义 JM API 域名，跳过自动获取", {
        event: "jm.domains_custom",
        domains: this.customApiDomains,
      });
    const setting = await this.requestApi(API_SETTING, {}, { timeout: 5_000 }, signal);
    signal.throwIfAborted();
    const data = settingSchema.parse(setting.data);
    this.guestCookies = readCookies(setting.response);

    const version = data.jm3_version;
    if (version && /^\d+(\.\d+){1,2}$/.test(version) && compareVersions(version, this.version) > 0) {
      this.log.info("JM 版本号更新", { event: "jm.version_updated", from: this.version, to: version });
      this.version = version;
    }

    this.settingImageDomain = data.img_host?.replace(/^https?:\/\//, "").split("/")[0] || undefined;
  }

  /** 工具调用可取消等待；后台登录继续，以便配置页和其他调用者共享结果。 */
  private async ensureReady(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const lifetime = this.apiLifetime.signal;
    await waitWithSignal(this.ensureInit(), signal);
    while (this.loginAttempt) await waitWithSignal(this.loginAttempt.promise, signal);
    lifetime.throwIfAborted();
    signal?.throwIfAborted();
  }

  private async doLogin(cancel: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(28_000)]);
    const form = { username: this.loginUsername, password: this.loginPassword };
    try {
      await waitWithSignal(this.ensureInit(), signal);
      signal.throwIfAborted();
      const { data, response, domain } = await this.requestApi(API_LOGIN, {}, { form, timeout: 5_000 }, signal);
      signal.throwIfAborted();
      const cookies = readCookies(response);
      cookies.set("AVS", loginResultSchema.parse(data).s);
      this.session = { domain, cookies };
      this.login = { state: "logged_in", error: null };
      this.log.info("JM 登录成功", { event: "jm.login" });
    } catch (error) {
      if (cancel.aborted) return;
      let message = "无法连接 JM 登录服务，请检查 API 域名或稍后重试。";
      if (signal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
        message = "JM 登录超时，请稍后重试。";
      } else if (error instanceof JmError && error.code === 401) {
        message = "JM 拒绝了登录，请检查用户名和密码后重试。";
      } else if (error instanceof z.ZodError) {
        message = "JM 返回的登录数据格式异常，请稍后重试。";
      }
      this.login = { state: "failed", error: message };
      this.log.warn("JM 登录失败，将以未登录状态访问", {
        event: "jm.login_failed",
        reason: message,
        code: error instanceof JmError ? error.code : undefined,
      });
    }
  }

  private async updateApiDomains(signal: AbortSignal): Promise<void> {
    for (const server of DOMAIN_SERVER_LIST) {
      signal.throwIfAborted();
      try {
        const response = await fetch(server, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        });
        if (!response.ok) continue;
        let text = await response.text();
        while (text.length > 0 && text.charCodeAt(0) > 127) text = text.slice(1);
        const json = JSON.parse(aesEcbDecrypt(text, "", API_DOMAIN_SERVER_SECRET)) as { Server?: unknown };
        const domains = Array.isArray(json.Server)
          ? json.Server.filter((item): item is string => typeof item === "string")
              .map(normalizeDomain)
              .filter((domain) => /^[a-z0-9.-]+$/i.test(domain))
          : [];
        if (domains.length > 0) {
          signal.throwIfAborted();
          this.apiDomains = [...new Set([...domains, ...DEFAULT_API_DOMAINS])];
          this.log.info("已更新 JM API 域名", { event: "jm.domains_updated", domains });
          return;
        }
      } catch {
        // 域名服务器不可达时继续尝试下一个，最终回退到内置域名。
      }
    }
    signal.throwIfAborted();
    this.log.info("未能从域名服务器获取 JM API 域名，使用内置域名", { event: "jm.domains_fallback" });
  }

  private headersFor(ts: string, secret: string): Record<string, string> {
    const cookies = new Map([...this.guestCookies, ...(this.session?.cookies ?? [])]);
    return {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      token: md5hex(`${ts}${secret}`),
      tokenparam: `${ts},${this.version}`,
      ...(cookies.size > 0 ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") } : {}),
    };
  }

  /** 请求移动端 API，自动轮换域名；data 为解密后的 JSON 数据（decode: false 时为原文）。 */
  private async requestApi(
    path: string,
    params: Record<string, string>,
    options: ApiRequestOptions = {},
    signal?: AbortSignal,
  ): Promise<ApiResponse> {
    const detail = path === API_ALBUM || path === API_CHAPTER;
    const { secret = APP_TOKEN_SECRET, timeout = detail ? 5_000 : 30_000 } = options;
    // 普通接口的 token 与响应解密共用客户端固定的 this.ts；
    // /chapter_view_template 历史上要求独立时间戳。
    const ts = options.decode === false ? String(Math.floor(Date.now() / 1000)) : this.ts;
    const method = options.form ? "POST" : "GET";
    const query = new URLSearchParams(options.form ? {} : params);
    const detailDomains = this.detailDomains;
    const preferredDomain = (detail ? detailDomains.get(path) : undefined) ?? this.session?.domain;
    const domains = preferredDomain
      ? [preferredDomain, ...this.apiDomains.filter((domain) => domain !== preferredDomain)]
      : this.apiDomains;
    const headers = this.headersFor(ts, secret);
    const requestSignal = signal ? AbortSignal.any([signal, this.apiLifetime.signal]) : this.apiLifetime.signal;
    const errors: string[] = [];
    let incomplete: { result: ApiResponse; gap: DetailGap; deadline: AbortSignal } | undefined;
    for (const domain of domains) {
      requestSignal.throwIfAborted();
      if (incomplete?.deadline.aborted) break;
      const merged = AbortSignal.any([
        requestSignal,
        AbortSignal.timeout(timeout),
        ...(incomplete ? [incomplete.deadline] : []),
      ]);
      try {
        const response = await fetch(`https://${domain}${path}?${query}`, {
          method,
          headers: {
            ...headers,
            ...(options.form ? { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
          },
          body: options.form ? new URLSearchParams(options.form).toString() : undefined,
          signal: merged,
          redirect: "error",
        });
        // 服务端故障需切换域名，即使 5xx 响应体是有效的 JSON。
        if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        merged.throwIfAborted();
        const data = this.parseApiResponse(text, path, ts, options, response);
        const result = { data, response, domain };
        const gap = detailGap(path, data);
        if (!gap) {
          // 只在备用域名实际提供可用详情时调整优先级。空响应不会覆盖上一次可用的域名。
          if (detail && domain !== domains[0]) {
            const schema = path === API_ALBUM ? albumDataSchema : photoDataSchema;
            if (schema.safeParse(data).success) detailDomains.set(path, domain);
          }
          return result;
        }
        // 不同域名可能对同一个 ID 返回不同数据。短时尝试其他域名，同时保留已有的章节详情。
        if (!incomplete) {
          incomplete = { result, gap, deadline: AbortSignal.timeout(DETAIL_FALLBACK_TIMEOUT) };
        } else if (incomplete.gap === "missing" && gap === "no_images") {
          incomplete = { ...incomplete, result, gap };
        }
      } catch (error) {
        requestSignal.throwIfAborted();
        if (error instanceof JmError) throw error;
        errors.push(`${domain}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (incomplete) return incomplete.result;
    throw new JmError(`JM API 全部域名请求失败（${domains.length} 个）：${errors.join("；")}`);
  }

  private parseApiResponse(
    text: string,
    path: string,
    ts: string,
    options: ApiRequestOptions,
    response: Response,
  ): unknown {
    const isContent = CONTENT_PATHS.has(path);
    if (response.status === 401 && (isContent || path === API_LOGIN)) {
      throw new JmError(isContent ? LOGIN_REQUIRED_MESSAGE : "JM 拒绝了登录", 401);
    }
    if (options.decode === false) {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return text;
    }
    if (isContent && response.ok && text.trim() === "") return null;
    const envelope = envelopeSchema.parse(JSON.parse(text));
    const { code, data, errorMsg } = envelope;
    if (isContent && (code === 401 || LOGIN_REQUIRED.test(errorMsg ?? ""))) {
      throw new JmError(LOGIN_REQUIRED_MESSAGE, code);
    }
    if (isContent && code === 404) return null;
    if (code >= 500) throw new Error(`JM API 返回 code=${code}（${path}）`);
    if (code !== 200) {
      throw new JmError(errorMsg || `JM API 返回 code=${code}（${path}）`, code);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (isContent && isEmptyData(data)) return null;
    if (typeof data !== "string" || data.length === 0) throw new JmError(`JM API 返回数据为空（${path}）`);
    const decoded = aesEcbDecrypt(data, ts, APP_TOKEN_SECRET);
    const payload: unknown = isContent && decoded.trim() === "" ? null : JSON.parse(decoded);
    if (isContent && isEmptyData(payload)) return null;
    return payload;
  }

  emptyContentMessage(message: string): string {
    if (this.session) return message;
    return `${message} 部分内容需要登录后才能访问，可在 JM 工具配置页登录后重试。`;
  }

  // ------------------------------------------------------------ 对外方法

  async getAlbum(albumId: string, signal?: AbortSignal): Promise<JmAlbum> {
    await this.ensureReady(signal);
    const { data } = await this.requestApi(API_ALBUM, { id: albumId }, {}, signal);
    if (isMissingDetail(data)) {
      throw new JmError(this.emptyContentMessage("JM 暂未返回该专辑的详情，请确认专辑 ID 或稍后重试。"));
    }
    const album = parseAlbum(albumDataSchema.parse(data));
    // 传入的可能是章节 ID：series_id 非 0 且不同于本 ID 时，重定向到所属专辑。
    if (album.series_id !== "0" && album.series_id !== album.album_id) {
      return this.getAlbum(album.series_id, signal);
    }
    return album;
  }

  async getPhoto(photoId: string, fromAlbum: JmAlbum | null, signal?: AbortSignal): Promise<JmPhoto> {
    await this.ensureReady(signal);
    const { data } = await this.requestApi(API_CHAPTER, { id: photoId }, {}, signal);
    if (isMissingDetail(data)) {
      throw new JmError(this.emptyContentMessage("JM 暂未返回该章节的详情，请确认章节 ID 或稍后重试。"));
    }
    const photo = parsePhoto(photoDataSchema.parse(data), fromAlbum);
    if (photo.images.length === 0) {
      throw new JmError(this.emptyContentMessage("JM 返回了章节详情，但未提供图片列表，请稍后重试。"));
    }
    return photo;
  }

  /** 获取章节的 scramble_id（同一专辑的章节共享同一个值，按专辑缓存）。 */
  async getScrambleId(photoId: string, albumId: string, signal?: AbortSignal): Promise<string> {
    const cached = this.scrambleCache.get(albumId);
    if (cached) return cached;
    await this.ensureReady(signal);
    try {
      const { data: html } = await this.requestApi(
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
    await this.ensureReady(signal);
    const { data: result } = await this.requestApi(
      API_SEARCH,
      { main_tag: String(mainTag), search_query: query, page: String(page), o: order, t: time },
      {},
      signal,
    );
    const data = searchResultSchema.parse(result ?? {});
    if (data.redirect_aid) return { total: 1, content: [], redirectAid: data.redirect_aid };
    return { total: toInt(data.total), content: data.content ?? [], redirectAid: null };
  }

  async categoriesFilter(
    category: string,
    page: number,
    signal?: AbortSignal,
    time: "a" | "t" | "w" | "m" = "a",
  ): Promise<{ total: number; content: z.infer<typeof searchContentItemSchema>[] }> {
    await this.ensureReady(signal);
    // o 参数：全部时间为 mv；日/周/月榜为 mv_t / mv_w / mv_m。
    const o = time === "a" ? "mv" : `mv_${time}`;
    const { data: result } = await this.requestApi(
      API_CATEGORIES_FILTER,
      { page: String(page), order: "", c: category, o },
      {},
      signal,
    );
    const data = searchResultSchema.parse(result ?? {});
    return { total: toInt(data.total), content: data.content ?? [] };
  }

  private get imageDomains(): string[] {
    const setting = this.settingImageDomain ? [this.settingImageDomain] : [];
    return [...new Set([...this.customImageDomains, ...setting, ...DEFAULT_IMAGE_DOMAINS])];
  }

  imageUrl(photoId: string, fileName: string): string {
    const domain = this.imageDomains[0] ?? DEFAULT_IMAGE_DOMAINS[0];
    return `https://${domain}/media/photos/${photoId}/${fileName}`;
  }

  imageCandidates(photoId: string, fileName: string): string[] {
    return this.imageDomains.map((domain) => `https://${domain}/media/photos/${photoId}/${fileName}`);
  }

  imageHeaders(): Record<string, string> {
    const avs = this.session?.cookies.get("AVS");
    return {
      "User-Agent": USER_AGENT,
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      "X-Requested-With": "com.JMComic3.app",
      Referer: `https://${this.session?.domain ?? this.apiDomains[0]}/`,
      "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      ...(avs ? { Cookie: `AVS=${avs}` } : {}),
    };
  }
}

export class JmError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "JmError";
    this.code = code;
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
    const ySrc = height - move * (i + 1) - over;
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
