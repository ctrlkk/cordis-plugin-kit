import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { zipSync } from "fflate";
import {
  DEFAULT_SNOWLUMA_REPO,
  downloadSnowLuma,
  ensureSnowLuma,
  getSnowLumaAssetName,
  normalizeSnowLumaRepo,
} from "snowluma";
import { c as createTar, Header } from "tar";
import { expect, test, vi } from "vitest";
import { temporaryDirectory } from "./helpers.ts";

const windows = { platform: "win32", arch: "x64" } as const;
const zipFiles = () => ({
  "index.mjs": Buffer.from("export {};"),
  "native/snowluma-win32-x64.node": Buffer.from("addon"),
  "native/snowluma-win32-x64.dll": Buffer.from("hook"),
});

function releaseFetch(
  archive: Uint8Array,
  platform: NodeJS.Platform = "win32",
  overrides: Record<string, unknown> = {},
) {
  return vi.fn<typeof globalThis.fetch>(async (input) => {
    if (String(input).startsWith("https://api.github.com/")) {
      return Response.json({
        tag_name: "v2.4.2",
        assets: [
          {
            name: getSnowLumaAssetName("v2.4.2", { platform, arch: "x64" }),
            size: archive.byteLength,
            browser_download_url: "https://example.invalid/release",
            digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`,
            ...overrides,
          },
        ],
      });
    }
    return new Response(Buffer.from(archive));
  });
}

test.each([
  ["win32", "x64", false, "SnowLuma-v2.4.2-win-x64-lite.zip"],
  ["win32", "x64", true, "SnowLuma-v2.4.2-win-x64.zip"],
  ["linux", "x64", false, "SnowLuma-v2.4.2-linux-x64-lite.tar.gz"],
  ["linux", "arm64", true, "SnowLuma-v2.4.2-linux-arm64.tar.gz"],
] as const)("选择 %s %s 发行包", (platform, arch, bundleNode, name) => {
  expect(getSnowLumaAssetName("2.4.2", { platform, arch, bundleNode })).toBe(name);
});

test("拒绝不支持的平台和危险版本号", () => {
  expect(() => getSnowLumaAssetName("v2.4.2", { platform: "darwin", arch: "arm64" })).toThrow(/不支持/);
  expect(() => getSnowLumaAssetName("../../main", windows)).toThrow(/版本/);
});

test("ZIP 下载经过校验后安装，并清理临时目录", async () => {
  const parent = temporaryDirectory();
  const directory = join(parent, "runtime");
  const archive = zipSync(zipFiles());
  const progress = vi.fn();
  const result = await downloadSnowLuma(directory, { ...windows, fetch: releaseFetch(archive), onProgress: progress });
  expect(result.version).toBe("v2.4.2");
  expect(await readFile(join(directory, "index.mjs"), "utf8")).toBe("export {};");
  expect(progress).toHaveBeenLastCalledWith(archive.byteLength, archive.byteLength);
  expect(await readdir(parent)).toEqual(["runtime"]);
});

test("兼容包内单层版本目录", async () => {
  const directory = join(temporaryDirectory(), "runtime");
  const archive = zipSync(
    Object.fromEntries(Object.entries(zipFiles()).map(([name, data]) => [`SnowLuma/${name}`, data])),
  );
  await downloadSnowLuma(directory, { ...windows, fetch: releaseFetch(archive) });
  expect(existsSync(join(directory, "index.mjs"))).toBe(true);
});

test("Linux tar.gz 完整提取原生文件", async () => {
  const parent = temporaryDirectory();
  const fixture = join(parent, "fixture");
  await mkdir(join(fixture, "native"), { recursive: true });
  await writeFile(join(fixture, "index.mjs"), "export {};");
  await writeFile(join(fixture, "native", "snowluma-linux-x64.node"), "addon");
  await writeFile(join(fixture, "native", "snowluma-linux-x64.so"), "hook");
  const chunks: Buffer[] = [];
  for await (const chunk of createTar({ cwd: fixture, gzip: true }, ["index.mjs", "native"])) {
    chunks.push(Buffer.from(chunk));
  }
  const archive = Buffer.concat(chunks);
  const directory = join(parent, "runtime");
  await downloadSnowLuma(directory, { platform: "linux", arch: "x64", fetch: releaseFetch(archive, "linux") });
  expect(await readFile(join(directory, "native", "snowluma-linux-x64.so"), "utf8")).toBe("hook");
});

test.each([
  ["../outside.txt", "路径"],
  ["C:/outside.txt", "路径"],
])("拒绝 ZIP 路径越界：%s", async (name, error) => {
  const parent = temporaryDirectory();
  const archive = zipSync({ ...zipFiles(), [name]: Buffer.from("unsafe") });
  await expect(downloadSnowLuma(join(parent, "runtime"), { ...windows, fetch: releaseFetch(archive) })).rejects.toThrow(
    error,
  );
  expect(await readdir(parent)).toEqual([]);
});

test("校验和不匹配不会留下半安装目录", async () => {
  const parent = temporaryDirectory();
  const archive = zipSync(zipFiles());
  await expect(
    downloadSnowLuma(join(parent, "runtime"), {
      ...windows,
      fetch: releaseFetch(archive, "win32", { digest: `sha256:${"0".repeat(64)}` }),
    }),
  ).rejects.toThrow(/SHA-256/);
  expect(await readdir(parent)).toEqual([]);
});

test("即使发行元数据未提供校验和，也必须匹配本地固定值", async () => {
  const parent = temporaryDirectory();
  const archive = zipSync(zipFiles());
  const expectedSha256 = createHash("sha256").update(archive).digest("hex");
  const withoutDigest = releaseFetch(archive, "win32", { digest: null });
  await downloadSnowLuma(join(parent, "verified"), { ...windows, expectedSha256, fetch: withoutDigest });
  await expect(
    downloadSnowLuma(join(parent, "invalid"), {
      ...windows,
      expectedSha256: "0".repeat(64),
      fetch: withoutDigest,
    }),
  ).rejects.toThrow(/SHA-256/);
  expect(await readdir(parent)).toEqual(["verified"]);
});

test.each([
  ["SymbolicLink", "link", "链接"],
  ["Link", "link", "链接"],
  ["File", "../outside", "路径"],
] as const)("拒绝 tar 的 %s 不安全条目", async (type, path, message) => {
  const parent = temporaryDirectory();
  const block = Buffer.alloc(512);
  new Header({ path, type, size: 0, mode: 0o644, ...(type !== "File" ? { linkpath: "../outside" } : {}) }).encode(
    block,
  );
  const archive = gzipSync(Buffer.concat([block, Buffer.alloc(1024)]));
  await expect(
    downloadSnowLuma(join(parent, "runtime"), {
      platform: "linux",
      arch: "x64",
      fetch: releaseFetch(archive, "linux"),
    }),
  ).rejects.toThrow(message);
  expect(await readdir(parent)).toEqual([]);
});

test("缺少原生资源、下载或解压超限时不安装", async () => {
  const parent = temporaryDirectory();
  const directory = join(parent, "runtime");
  const archive = zipSync({ "index.mjs": Buffer.from("export {};") });
  await expect(downloadSnowLuma(directory, { ...windows, fetch: releaseFetch(archive) })).rejects.toThrow(/不完整/);
  const valid = zipSync(zipFiles());
  await expect(
    downloadSnowLuma(directory, { ...windows, fetch: releaseFetch(valid), maxArchiveBytes: 1 }),
  ).rejects.toThrow(/大小/);
  await expect(
    downloadSnowLuma(directory, { ...windows, fetch: releaseFetch(valid), maxExtractedBytes: 1 }),
  ).rejects.toThrow(/大小/);
  expect(await readdir(parent)).toEqual([]);
});

test("不覆盖现有目录，也不隐式联网", async () => {
  const directory = temporaryDirectory();
  const fetch = vi.fn<typeof globalThis.fetch>();
  await writeFile(join(directory, "user-file"), "keep");
  await expect(downloadSnowLuma(directory, { ...windows, fetch })).rejects.toThrow(/已存在/);
  await expect(ensureSnowLuma(join(directory, "missing"), { ...windows, fetch })).rejects.toThrow(/尚未安装/);
  expect(fetch).not.toHaveBeenCalled();
  expect(await readFile(join(directory, "user-file"), "utf8")).toBe("keep");
});

test("下载支持提前取消", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(
    downloadSnowLuma(join(temporaryDirectory(), "runtime"), {
      ...windows,
      fetch,
      signal: AbortSignal.abort(new Error("cancelled")),
    }),
  ).rejects.toThrow("cancelled");
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  [undefined, "https://github.com/TomyJan/SnowLuma"],
  ["", "https://github.com/TomyJan/SnowLuma"],
  ["  ctrlkk/SnowLumav2  ", "https://github.com/ctrlkk/SnowLumav2"],
  ["https://github.com/foo/bar", "https://github.com/foo/bar"],
  ["https://github.com/foo/bar.git/", "https://github.com/foo/bar"],
  ["http://www.github.com/foo/bar", "https://github.com/foo/bar"],
] as const)("规范化仓库地址 %s", (input, expected) => {
  expect(normalizeSnowLumaRepo(input)).toBe(expected);
  expect(normalizeSnowLumaRepo(DEFAULT_SNOWLUMA_REPO)).toBe("https://github.com/TomyJan/SnowLuma");
});

test.each(["evil.example/foo/bar", "https://evil.example/foo/bar", "foo/bar?x=1", "foo/../../bar"])(
  "拒绝不安全的仓库地址 %s",
  (input) => {
    expect(() => normalizeSnowLumaRepo(input)).toThrow(/GitHub/);
  },
);

test("从自定义仓库查询发行包", async () => {
  const fetch = releaseFetch(zipSync(zipFiles()));
  await downloadSnowLuma(join(temporaryDirectory(), "runtime"), {
    ...windows,
    fetch,
    repo: "https://github.com/foo/bar.git",
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/foo/bar/releases/tags/v2.4.2",
    expect.objectContaining({ headers: expect.objectContaining({ Accept: "application/vnd.github+json" }) }),
  );
});
