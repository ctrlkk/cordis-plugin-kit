import { createHash } from "node:crypto";
import { z } from "zod";

const API_ORIGIN = "https://api.bilibili.com";
const WEB_ORIGIN = "https://www.bilibili.com";
const VIDEO_HOSTS = new Set(["bilibili.com", "www.bilibili.com", "m.bilibili.com"]);
const SHORT_HOST = "b23.tv";
const BVID = /^[bB][vV]([a-zA-Z0-9]{10})$/;
const AVID = /^[aA][vV]([1-9]\d{0,15})$/;
const WBI_KEY_ORDER = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41,
  13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34,
  44, 52,
];

export const SITE_HEADERS = {
  Referer: `${WEB_ORIGIN}/`,
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
};

export class BilibiliError extends Error {}

const envelopeSchema = z.object({ code: z.number(), data: z.unknown() });
const navSchema = z.object({ wbi_img: z.object({ img_url: z.string(), sub_url: z.string() }) });
const bvidSchema = z.string().regex(/^BV[a-zA-Z0-9]{10}$/);

const videoCardSchema = z.object({
  bvid: bvidSchema,
  title: z.string(),
  owner: z.object({ mid: z.number(), name: z.string() }),
  pic: z.string().optional(),
  duration: z.number().optional(),
  pubdate: z.number().optional(),
  stat: z
    .object({
      view: z.number().optional(),
      like: z.number().optional(),
      coin: z.number().optional(),
      favorite: z.number().optional(),
      reply: z.number().optional(),
      danmaku: z.number().optional(),
    })
    .optional(),
});
const videoSchema = videoCardSchema.extend({
  aid: z.number(),
  desc: z.string().optional(),
  pages: z.array(z.object({ cid: z.number(), page: z.number(), part: z.string(), duration: z.number() })).min(1),
});
const searchItemSchema = z.object({
  bvid: bvidSchema,
  title: z.string(),
  author: z.string().optional(),
  play: z.number().optional(),
  duration: z.string().optional(),
});
const searchSchema = z.object({
  numResults: z.number().optional(),
  numPages: z.number().optional(),
  result: z.array(z.unknown()).nullish(),
});
const popularSchema = z.object({ list: z.array(z.unknown()), no_more: z.boolean().optional() });

const subtitleSchema = z.object({
  need_login_subtitle: z.boolean().optional(),
  subtitle: z
    .object({
      subtitles: z
        .array(z.object({ lan: z.string(), lan_doc: z.string(), subtitle_url: z.string().nullish() }))
        .nullish(),
    })
    .nullish(),
});
const cuesSchema = z.object({
  body: z.array(z.object({ from: z.number().nonnegative(), to: z.number().nonnegative(), content: z.string() })),
});

const dashTrackSchema = z.object({
  id: z.number(),
  baseUrl: z.string(),
  backupUrl: z.array(z.string()).nullish(),
  codecs: z.string(),
  bandwidth: z.number(),
});

const playbackSchema = z.object({
  quality: z.number(),
  format: z.string().optional(),
  is_preview: z.union([z.boolean(), z.number()]).optional(),
  durl: z
    .array(z.object({ url: z.string(), backup_url: z.array(z.string()).nullish(), size: z.number().optional() }))
    .nullish(),
  dash: z.object({ video: z.array(dashTrackSchema).nullish(), audio: z.array(dashTrackSchema).nullish() }).nullish(),
});

type VideoReference = { query: { bvid: string } | { aid: string }; part?: number };

function referenceOf(id: string, part?: number): VideoReference | undefined {
  const bv = BVID.exec(id)?.[1];
  if (bv) return { query: { bvid: `BV${bv}` }, part };
  const aid = AVID.exec(id)?.[1];
  if (aid) return { query: { aid }, part };
}

function httpsUrl(value: string): URL | undefined {
  const url = URL.parse(value.startsWith("//") ? `https:${value}` : value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return;
  url.protocol = "https:";
  return url;
}

function videoPart(url: URL): number | undefined {
  const value = url.searchParams.get("p");
  if (value === null) return;
  const part = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(part)) {
    throw new BilibiliError("链接中的分 P 编号无效。");
  }
  return part;
}

export function videoUrl(bvid: string, part?: number): string {
  return `${WEB_ORIGIN}/video/${bvid}/${part === undefined ? "" : `?p=${part}`}`;
}

export function coverUrl(value: string | undefined): string | undefined {
  const url = value && httpsUrl(value);
  if (url && /^i\d\.hdslb\.com$/.test(url.hostname) && url.pathname.startsWith("/bfs/")) return url.href;
}

const TITLE_ENTITIES = new Map([
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
  ["#39", "'"],
  ["lt", "<"],
  ["gt", ">"],
  ["nbsp", " "],
]);

function searchTitle(title: string): string {
  return title
    .replace(/<\/?em(?:\s[^>]*)?>/gi, "")
    .replace(/&([\w#]+);/g, (match, entity: string) => TITLE_ENTITIES.get(entity) ?? match);
}

function apiError(code: number): BilibiliError {
  switch (code) {
    case -101:
      return new BilibiliError("哔哩哔哩要求登录；请在工具配置页保存或更新 SESSDATA。");
    case -352:
    case -412:
      return new BilibiliError("哔哩哔哩暂时限制了此请求，请稍后重试。");
    case -403:
    case 62012:
      return new BilibiliError(`当前会话无权访问该内容（${code}）。`);
    case -404:
    case 62002:
    case 62004:
      return new BilibiliError(`视频不存在或暂不可见（${code}）。`);
    default:
      return new BilibiliError(`哔哩哔哩接口返回错误（${code}）。`);
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    if ([412, 429].includes(response.status)) throw apiError(-412);
    throw new BilibiliError(`哔哩哔哩请求失败（HTTP ${response.status}）。`);
  }
  return response.json().catch(() => {
    throw new BilibiliError("哔哩哔哩返回了无法读取的响应。");
  });
}

export class BilibiliClient {
  private wbiKey?: { value: string; expires: number };
  private readonly getSessdata: () => string;

  constructor(getSessdata: () => string) {
    this.getSessdata = getSessdata;
  }

  private async request(path: string, query: string, signal: AbortSignal) {
    const url = new URL(path, API_ORIGIN);
    url.search = query;
    const sessdata = this.getSessdata();
    const headers = sessdata ? { ...SITE_HEADERS, Cookie: `SESSDATA=${sessdata}` } : SITE_HEADERS;
    const response = await fetch(url, { headers, signal, redirect: "error" });
    return envelopeSchema.parse(await readJson(response));
  }

  private async sign(query: Record<string, string>, signal: AbortSignal) {
    if (!this.wbiKey || this.wbiKey.expires <= Date.now()) {
      const { code, data } = await this.request("/x/web-interface/nav", "", signal);
      // 未登录的导航接口仍会返回 WBI 公共签名参数。
      if (code !== 0 && code !== -101) throw apiError(code);
      const { img_url, sub_url } = navSchema.parse(data).wbi_img;
      const keys = [img_url, sub_url].map((url) => /\/([a-f0-9]{32})\.[a-z]+$/i.exec(url)?.[1]);
      if (!keys[0] || !keys[1]) throw new BilibiliError("无法读取哔哩哔哩的 WBI 签名参数。");
      const source = keys.join("");
      this.wbiKey = {
        value: WBI_KEY_ORDER.slice(0, 32)
          .map((index) => source[index])
          .join(""),
        expires: Date.now() + 30_000,
      };
    }

    const params = { ...query, wts: String(Math.floor(Date.now() / 1000)) };
    const signedQuery = Object.entries(params)
      .sort(([left], [right]) => (left < right ? -1 : left === right ? 0 : 1))
      .map(([key, value]) => `${key}=${encodeURIComponent(value.replace(/[!'()*]/g, ""))}`)
      .join("&");
    const hash = createHash("md5").update(`${signedQuery}${this.wbiKey.value}`).digest("hex");
    return `${signedQuery}&w_rid=${hash}`;
  }

  private async data(path: string, query: Record<string, string>, signal: AbortSignal, signed = false) {
    const encoded = signed ? await this.sign(query, signal) : new URLSearchParams(query).toString();
    const { code, data } = await this.request(path, encoded, signal);
    if (code !== 0) throw apiError(code);
    if (data && typeof data === "object" && "v_voucher" in data) throw apiError(-352);
    return data;
  }

  private async resolve(input: string, signal: AbortSignal): Promise<VideoReference> {
    const value = input.trim();
    const reference = referenceOf(value);
    if (reference) return reference;

    let url = httpsUrl(/^(?:(?:www\.|m\.)?bilibili\.com|b23\.tv)\//i.test(value) ? `https://${value}` : value);
    let shortPart: number | undefined;
    for (let redirects = 0; url && redirects <= 4; redirects++) {
      if (VIDEO_HOSTS.has(url.hostname)) {
        const id = /^\/video\/([^/]+)\/?$/.exec(url.pathname)?.[1];
        const resolved = id && referenceOf(id);
        if (resolved) return { ...resolved, part: videoPart(url) ?? shortPart };
        break;
      }
      if (url.hostname !== SHORT_HOST || !/^\/[a-zA-Z0-9]+\/?$/.test(url.pathname)) break;
      if (redirects === 4) break;
      shortPart ??= videoPart(url);
      const response = await fetch(url, { headers: SITE_HEADERS, redirect: "manual", signal });
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
        if ([412, 429].includes(response.status)) throw apiError(-412);
        throw new BilibiliError(`哔哩哔哩短链接未返回跳转地址（HTTP ${response.status}）。`);
      }
      const target = URL.parse(location, url.href);
      url = target ? httpsUrl(target.href) : undefined;
    }
    throw new BilibiliError("请输入 BV 号、av 号、哔哩哔哩普通视频链接或指向普通视频的 b23.tv 短链接。");
  }

  async search(keyword: string, order: string, page: number, limit: number, signal: AbortSignal) {
    const data = await this.data(
      "/x/web-interface/wbi/search/type",
      { search_type: "video", keyword, order, page: String(page) },
      signal,
      true,
    );
    const result = searchSchema.parse(data);
    const videos = (result.result ?? []).flatMap((item) => {
      const parsed = searchItemSchema.safeParse(item);
      if (!parsed.success) return [];
      const video = parsed.data;
      return [{ ...video, title: searchTitle(video.title), url: videoUrl(video.bvid) }];
    });
    return { videos: videos.slice(0, limit), total: result.numResults, total_pages: result.numPages };
  }

  async popular(page: number, pageSize: number, signal: AbortSignal) {
    const data = await this.data("/x/web-interface/popular", { pn: String(page), ps: String(pageSize) }, signal);
    const result = popularSchema.parse(data);
    const videos = result.list.flatMap((item) => {
      const parsed = videoCardSchema.safeParse(item);
      if (!parsed.success) return [];
      const { bvid, title, owner, stat } = parsed.data;
      return [{ bvid, title, author: owner.name, play: stat?.view, url: videoUrl(bvid) }];
    });
    return { videos: videos.slice(0, pageSize), no_more: result.no_more };
  }

  async video(input: string, signal: AbortSignal) {
    const { query, part } = await this.resolve(input, signal);
    const data = await this.data("/x/web-interface/view", query, signal);
    return { video: videoSchema.parse(data), linkedPart: part };
  }

  async playback(bvid: string, cid: number, quality: number, format: "mp4" | "dash", signal: AbortSignal) {
    const data = await this.data(
      "/x/player/playurl",
      { bvid, cid: String(cid), qn: String(quality), fnval: format === "mp4" ? "1" : "16", fnver: "0" },
      signal,
    );
    const playback = playbackSchema.parse(data);
    if (playback.is_preview) throw new BilibiliError("当前会话只能试看，无法下载完整视频。");
    return playback;
  }

  async subtitle(aid: number, cid: number, language: string | undefined, signal: AbortSignal) {
    const data = await this.data("/x/player/wbi/v2", { aid: String(aid), cid: String(cid) }, signal);
    const result = subtitleSchema.parse(data);
    const tracks = (result.subtitle?.subtitles ?? []).filter((track) => track.subtitle_url);
    const selected = language
      ? tracks.find((track) => track.lan.toLowerCase() === language.toLowerCase())
      : (tracks.find((track) => /^zh(?:-|$)/i.test(track.lan)) ??
        tracks.find((track) => /^ai-zh(?:-|$)/i.test(track.lan)) ??
        tracks[0]);
    const languages = tracks.map(({ lan, lan_doc }) => ({ code: lan, name: lan_doc }));
    if (!selected?.subtitle_url) {
      return { languages, need_login: Boolean(result.need_login_subtitle) };
    }

    const url = httpsUrl(selected.subtitle_url);
    if (!url || !/^(?:(?:i\d|aisubtitle|subtitle)\.hdslb\.com|subtitle\.bilibili\.com)$/.test(url.hostname)) {
      throw new BilibiliError("哔哩哔哩返回了无法识别的字幕地址。");
    }
    const response = await fetch(url, { headers: SITE_HEADERS, redirect: "error", signal });
    return {
      languages,
      need_login: false,
      language: selected.lan,
      lines: cuesSchema.parse(await readJson(response)).body,
    };
  }
}
