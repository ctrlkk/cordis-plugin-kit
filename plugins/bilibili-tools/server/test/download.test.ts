import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BilibiliClient, videoUrl } from "../src/bilibili.ts";
import { downloadVideo } from "../src/download.ts";

vi.mock("utils/spawn", () => ({ spawn: vi.fn(async () => ({ exitCode: 1 })) }));

const bvid = "BV13x41117TL";
const file = { bvid, cid: 14694589, part: 1, quality: 32, url: videoUrl(bvid, 1) };
const primary = "https://upos-primary.bilivideo.com/video.mp4";
const backup = "https://upos-backup.bilivideo.com/video.mp4";
const untrusted = "https://bilivideo.com.example.com/video.mp4";
const mp4Header = Buffer.from("\0\0\0\u0018ftypisom");

let cacheDir: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "cordis-bilibili-test-"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(cacheDir, { recursive: true, force: true });
});

function download(signal = new AbortController().signal) {
  return downloadVideo(new BilibiliClient(() => "local-session"), cacheDir, file, signal);
}

test("uses the available MP4 quality and retries trusted backups without sending credentials to the CDN", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: { quality: 16, format: "mp4", durl: [{ url: primary, backup_url: [untrusted, backup] }] },
      }),
    )
    .mockResolvedValueOnce(new Response("<html>CDN error</html>"))
    .mockResolvedValueOnce(new Response(mp4Header));
  vi.stubGlobal("fetch", fetch);

  const completed = await download();

  const [apiCall, primaryCall, backupCall] = fetch.mock.calls;
  expect(new URL(String(apiCall?.[0])).searchParams.get("fnval")).toBe("1");
  expect(new Headers(apiCall?.[1]?.headers).get("cookie")).toBe("SESSDATA=local-session");
  expect([primaryCall?.[0], backupCall?.[0]]).toEqual([primary, backup]);
  for (const call of [primaryCall, backupCall]) {
    expect(call?.[1]?.redirect).toBe("error");
    expect(new Headers(call?.[1]?.headers).get("cookie")).toBeNull();
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(completed.quality).toBe(16);
  expect(completed.size).toBe(mp4Header.length);
  expect(await readFile(completed.path)).toEqual(mp4Header);
  expect(await readdir(cacheDir)).toHaveLength(1);
});

test("rejects files above the download limit and removes their temporary directory", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { quality: 16, format: "mp4", durl: [{ url: primary }] } }))
    .mockResolvedValueOnce(new Response(mp4Header, { headers: { "Content-Length": String(200 * 1024 * 1024 + 1) } }));
  vi.stubGlobal("fetch", fetch);

  await expect(download()).rejects.toThrow("200 MiB");
  expect(await readdir(cacheDir)).toEqual([]);
});

test("does not attempt media downloads when the account can only play a preview", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 0, data: { quality: 16, is_preview: 1 } }));
  vi.stubGlobal("fetch", fetch);

  await expect(download()).rejects.toThrow("试看");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await readdir(cacheDir)).toEqual([]);
});
