import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createReplyMedia, INLINE_MEDIA_LIMIT } from "../src/reply-media.ts";
import { createWorkspace } from "../src/workspace.ts";

afterEach(() => vi.unstubAllGlobals());

async function createWorkspaceDir() {
  const directory = await mkdtemp(join(tmpdir(), "message-kit-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test.each([true, false])("打开本地图片，是否使用绝对路径：%s", async (absolute) => {
  const directory = await createWorkspaceDir();
  const workspace = createWorkspace(join(directory, "workspace"));
  await mkdir(workspace.cacheDir, { recursive: true });
  const filePath = join(workspace.cacheDir, "image.png").replaceAll("\\", "/");
  await writeFile(filePath, "image");
  const href = absolute ? filePath : "cache/image.png";
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const media = createReplyMedia(workspace);

  const opened = await media.openMedia({ type: "image", href, alt: "", raw: `![](${href})` });
  expect(opened).toMatchObject({ filePath, fileName: "image.png", file: { size: 5 } });
  expect(await media.readDataUrl(opened!.file)).toBe("data:image/png;base64,aW1hZ2U=");
  expect(fetch).not.toHaveBeenCalled();
  expect(INLINE_MEDIA_LIMIT).toBe(10 * 1024 * 1024);
});

test("发送阶段下载带查询参数的视频，返回缓存路径和文件", async () => {
  const directory = await createWorkspaceDir();
  const workspace = createWorkspace(join(directory, "workspace"));
  const href = "https://example.com/video.mp4?token=1";
  const fetch = vi.fn().mockResolvedValue(new Response("video", { headers: { "content-type": "video/mp4" } }));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  const media = createReplyMedia(workspace);

  const opened = await media.openMedia({ type: "video", href, raw: `![](${href})` }, signal);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(href, { signal });
  expect(opened?.filePath).toContain("/workspace/cache/");
  expect(opened?.fileName).toMatch(/\.mp4$/);
  expect(await opened?.file.text()).toBe("video");
});

test("文件不存在或下载失败时，不返回待发送媒体", async () => {
  const directory = await createWorkspaceDir();
  const media = createReplyMedia(createWorkspace(join(directory, "workspace")));
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    media.openMedia({ type: "video", href: "missing.mp4", raw: "![](missing.mp4)" }),
  ).resolves.toBeUndefined();
  await expect(
    media.openMedia({
      type: "video",
      href: "https://example.com/missing.mp4",
      raw: "![](https://example.com/missing.mp4)",
    }),
  ).resolves.toBeUndefined();
});

test("按已解析路径打开贴纸，文件不存在时不返回待发送媒体", async () => {
  const directory = await createWorkspaceDir();
  const workspace = createWorkspace(join(directory, "workspace"));
  const media = createReplyMedia(workspace);
  await mkdir(workspace.root, { recursive: true });
  const stickerPath = join(workspace.root, "开心.webp").replaceAll("\\", "/");
  await writeFile(stickerPath, "sticker");

  const opened = await media.openMedia({ type: "sticker", href: stickerPath, raw: "[开心]", alt: "开心" });
  expect(opened).toMatchObject({ filePath: stickerPath, fileName: "开心.webp", file: { type: "image/webp" } });
  await expect(
    media.openMedia({ type: "sticker", href: `${workspace.root}/不存在.webp`, raw: "[不存在]", alt: "不存在" }),
  ).resolves.toBeUndefined();
  await expect(media.openMedia({ type: "sticker", href: "", raw: "[x]", alt: "x" })).resolves.toBeUndefined();
});

test("并发下载同一资源共享结果，失败后可以重试", async () => {
  const directory = await createWorkspaceDir();
  const workspace = createWorkspace(join(directory, "workspace"));
  let finish!: (response: Response) => void;
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(async () => new Response("first", { headers: { "content-type": "text/plain" } }));
  vi.stubGlobal("fetch", fetch);

  const first = workspace.downloadToCache("https://example.com/shared", { limit: 1024 });
  const second = workspace.downloadToCache("https://example.com/shared", { limit: 1024 });
  expect(fetch).toHaveBeenCalledTimes(1);
  finish(new Response("first", { headers: { "content-type": "text/plain" } }));
  const [a, b] = await Promise.all([first, second]);
  expect(a).toEqual(b);
  expect(a.realPath.startsWith(workspace.cacheDir)).toBe(true);
  expect(a.realPath).not.toContain("\\");

  // 同一资源的新下载落到同一份缓存文件；不同限制属于不同资源，不共享下载结果。
  await workspace.downloadToCache("https://example.com/shared", { limit: 1024 });
  await workspace.downloadToCache("https://example.com/shared", { limit: 2048 });
  expect(fetch).toHaveBeenCalledTimes(3);

  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(workspace.downloadToCache("https://example.com/failed", { limit: 1024 })).rejects.toThrow("HTTP error");
  await workspace.downloadToCache("https://example.com/failed", { limit: 1024 });
  expect(fetch).toHaveBeenCalledTimes(5);
});
