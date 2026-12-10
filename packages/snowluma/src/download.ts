import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { unzipSync } from "fflate";
import { x as extractTar } from "tar";
import { z } from "zod";
import { noopLogger, type SnowLumaLogger } from "./logger.ts";
import { DEFAULT_SNOWLUMA_REPO, DEFAULT_SNOWLUMA_VERSION } from "./release.ts";

export { DEFAULT_SNOWLUMA_REPO, DEFAULT_SNOWLUMA_VERSION } from "./release.ts";

const REPO_SLUG = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;
const GITHUB_REPO_URL =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;

/** 只解析 GitHub 仓库，避免把任意主机地址带入发行信息请求。 */
function parseSnowLumaRepo(value: string | undefined): { owner: string; name: string } {
  const input = value?.trim() || DEFAULT_SNOWLUMA_REPO;
  const slug = REPO_SLUG.exec(input);
  if (slug) return { owner: slug[1]!, name: slug[2]!.replace(/\.git$/, "") };
  const match = GITHUB_REPO_URL.exec(input);
  if (!match) throw new Error("SnowLuma 仓库必须是 GitHub 完整链接 https://github.com/owner/repo");
  return { owner: match[1]!, name: match[2]! };
}

/** 统一为完整 GitHub 链接；兼容旧配置中的 `owner/repo` 写法。 */
export function normalizeSnowLumaRepo(value: string | undefined): string {
  const { owner, name } = parseSnowLumaRepo(value);
  return `https://github.com/${owner}/${name}`;
}

export interface SnowLumaPlatformOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  bundleNode?: boolean;
}

function platformId(options: SnowLumaPlatformOptions) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (!((platform === "win32" && arch === "x64") || (platform === "linux" && ["x64", "arm64"].includes(arch)))) {
    throw new Error(`不支持的 SnowLuma 平台: ${platform}-${arch}`);
  }
  return { platform, arch, id: `${platform === "win32" ? "win" : "linux"}-${arch}` };
}

export function getSnowLumaAssetName(version: string, options: SnowLumaPlatformOptions = {}) {
  const { platform, id } = platformId(options);
  const tag = version.startsWith("v") ? version : `v${version}`;
  if (!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag)) throw new Error("无效的 SnowLuma 版本号");
  return `SnowLuma-${tag}-${id}${options.bundleNode ? "" : "-lite"}.${platform === "win32" ? "zip" : "tar.gz"}`;
}

/** 检查关键运行文件；其余原生依赖由完整发行包提供。 */
export function assertSnowLumaInstallation(directory: string, options: SnowLumaPlatformOptions = {}) {
  const { platform, arch } = platformId(options);
  const files = [
    "index.mjs",
    `native/snowluma-${platform}-${arch}.node`,
    `native/snowluma-${platform}-${arch}.${platform === "win32" ? "dll" : "so"}`,
  ];
  const missing = files.filter((file) => {
    try {
      return !statSync(resolve(directory, file)).isFile();
    } catch {
      return true;
    }
  });
  if (missing.length) throw new Error(`SnowLuma 发行目录不完整，缺少: ${missing.join(", ")}`);
}

export interface DownloadSnowLumaOptions extends SnowLumaPlatformOptions {
  version?: string;
  /** Optional local pin for the selected archive, independent of release metadata. */
  expectedSha256?: string;
  /** 发行包来源仓库；默认 DEFAULT_SNOWLUMA_REPO。 */
  repo?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
  logger?: SnowLumaLogger;
  onProgress?: (received: number, total: number) => void;
  maxArchiveBytes?: number;
  maxExtractedBytes?: number;
}

const ReleaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(
    z.object({
      name: z.string(),
      size: z.number().int().positive(),
      browser_download_url: z.url(),
      digest: z.string().nullish(),
    }),
  ),
});

function safeArchivePath(root: string, name: string) {
  const normalized = name.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").includes("..")) {
    throw new Error("发行包包含不安全的文件路径");
  }
  const target = resolve(root, normalized);
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("发行包文件越过了解压目录");
  return target;
}

async function extractArchive(archive: string, directory: string, zip: boolean, limit: number) {
  await mkdir(directory);
  let extracted = 0;
  const count = (size: number) => {
    extracted += size;
    if (!Number.isSafeInteger(size) || size < 0 || extracted > limit) throw new Error("发行包解压大小超过限制");
  };
  if (zip) {
    const files = unzipSync(await readFile(archive), {
      filter(file) {
        safeArchivePath(directory, file.name);
        count(file.originalSize);
        return !file.name.endsWith("/");
      },
    });
    for (const [name, data] of Object.entries(files)) {
      const target = safeArchivePath(directory, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data, { flag: "wx" });
    }
  } else {
    let invalidEntry: unknown;
    const unpack = extractTar({
      cwd: directory,
      strict: true,
      preservePaths: false,
      filter(path, entry) {
        if (invalidEntry) return false;
        try {
          safeArchivePath(directory, path);
          if (!("type" in entry)) throw new Error("无效的 tar 解压条目");
          if (entry.type === "SymbolicLink" || entry.type === "Link") throw new Error("发行包不允许包含链接");
          if (entry.type !== "File" && entry.type !== "Directory") return false;
          count(entry.size);
          entry.mode = (entry.mode ?? 0o644) & 0o777;
          return true;
        } catch (error) {
          // tar 在异步事件中调用 filter，不能让异常逃出回调。
          invalidEntry = error;
          return false;
        }
      },
    });
    let inflated = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        inflated += chunk.byteLength;
        // 另外允许有限的 tar 头和块填充，防止被过滤的条目绕过总解压限制。
        if (inflated > limit + 16 * 1024 * 1024) callback(new Error("发行包解压大小超过限制"));
        else callback(null, chunk);
      },
    });
    await pipeline(createReadStream(archive), createGunzip(), limiter, unpack);
    if (invalidEntry) throw invalidEntry;
  }
}

/** 下载到临时目录，验证与解压完成后才安装；不覆盖已有发行目录。 */
export async function downloadSnowLuma(targetDirectory: string, options: DownloadSnowLumaOptions = {}) {
  const directory = resolve(targetDirectory);
  if (existsSync(directory)) throw new Error("SnowLuma 安装目录已存在，请使用新的目录安装或升级");
  const version = options.version ?? DEFAULT_SNOWLUMA_VERSION;
  const { owner, name: repoName } = parseSnowLumaRepo(options.repo);
  const repo = `https://github.com/${owner}/${repoName}`;
  const name = getSnowLumaAssetName(version, options);
  const tag = version.startsWith("v") ? version : `v${version}`;
  const fetcher = options.fetch ?? globalThis.fetch;
  const logger = options.logger ?? noopLogger;
  const timeoutMs = options.timeoutMs ?? 300_000;
  const archiveLimit = options.maxArchiveBytes ?? 512 * 1024 * 1024;
  const extractedLimit = options.maxExtractedBytes ?? 1024 * 1024 * 1024;
  if (timeoutMs <= 0 || archiveLimit <= 0 || extractedLimit <= 0) throw new Error("下载超时与大小限制必须为正数");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const metadata = await fetcher(`https://api.github.com/repos/${owner}/${repoName}/releases/tags/${tag}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "FatFish-SnowLuma" },
    signal,
  });
  if (!metadata.ok) throw new Error(`获取 SnowLuma 发行信息失败 (HTTP ${metadata.status})`);
  const release = ReleaseSchema.parse(await metadata.json());
  if (release.tag_name !== tag) throw new Error("SnowLuma 发行版本不匹配");
  const asset = release.assets.find((entry) => entry.name === name);
  if (!asset) throw new Error(`发行版缺少资源: ${name}`);
  if (asset.size > archiveLimit) throw new Error("发行包下载大小超过限制");
  const releaseDigest = asset.digest?.startsWith("sha256:") ? asset.digest.slice(7).toLowerCase() : undefined;
  const digest = options.expectedSha256 ?? releaseDigest;
  if (digest !== undefined && !/^[a-f0-9]{64}$/.test(digest)) throw new Error("发行资源的 SHA-256 格式不正确");
  if (options.expectedSha256 && releaseDigest && options.expectedSha256 !== releaseDigest) {
    throw new Error("发行资源的 SHA-256 与本地固定值不符");
  }
  await mkdir(dirname(directory), { recursive: true });
  const temporary = await mkdtemp(join(dirname(directory), ".fatfish-snowluma-"));
  try {
    logger.info({ version: tag, asset: name, repo }, "下载 SnowLuma");
    const response = await fetcher(asset.browser_download_url, { signal });
    if (!response.ok || !response.body) throw new Error(`下载 SnowLuma 失败 (HTTP ${response.status})`);
    const archive = join(temporary, name);
    const file = await open(archive, "wx", 0o600);
    const hash = createHash("sha256");
    let received = 0;
    try {
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > archiveLimit || received > asset.size) throw new Error("发行包下载大小超过限制");
        hash.update(chunk);
        await file.writeFile(chunk);
        options.onProgress?.(received, asset.size);
      }
    } finally {
      await file.close();
    }
    if (received !== asset.size) throw new Error("发行包下载不完整");
    if (digest && hash.digest("hex") !== digest) throw new Error("发行包 SHA-256 校验失败");
    signal.throwIfAborted();
    const unpacked = join(temporary, "unpacked");
    await extractArchive(archive, unpacked, name.endsWith(".zip"), extractedLimit);
    // 兼容根目录文件和单层版本目录两种打包方式。
    let root = unpacked;
    if (!existsSync(join(root, "index.mjs"))) {
      const entries = await readdir(root, { withFileTypes: true });
      if (entries.length === 1 && entries[0]?.isDirectory()) root = join(root, entries[0].name);
    }
    assertSnowLumaInstallation(root, options);
    if (
      options.bundleNode &&
      !existsSync(join(root, (options.platform ?? process.platform) === "win32" ? "node.exe" : "node"))
    ) {
      throw new Error("完整发行包缺少内置 Node.js");
    }
    signal.throwIfAborted();
    if (existsSync(directory)) throw new Error("安装目录已被其他操作创建，取消安装");
    await rename(root, directory);
    logger.info({ version: tag }, "SnowLuma 安装完成");
    return { directory, version: tag, assetName: name };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** 默认不联网；只有显式设置 download: true 才允许补装缺失的发行目录。 */
export async function ensureSnowLuma(
  directory: string,
  options: DownloadSnowLumaOptions & { download?: boolean } = {},
) {
  if (existsSync(directory)) {
    assertSnowLumaInstallation(directory, options);
    return;
  }
  if (!options.download) throw new Error("SnowLuma 尚未安装，请先下载发行包或显式启用 download");
  await downloadSnowLuma(directory, options);
}
