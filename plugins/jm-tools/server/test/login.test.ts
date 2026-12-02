import { createCipheriv, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Logger } from "@deepseek-ai/cordis";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import backend from "../src/backend.ts";
import { JmClient } from "../src/jm.ts";

const logger = { info() {}, warn() {} } as Logger;
const account = { username: "test-user", password: "test-password" };
const primary = "primary.example.test";
const backup = "backup.example.test";

function apiResponse(data: unknown, request?: RequestInit, headers?: HeadersInit) {
  const timestamp = new Headers(request?.headers).get("tokenparam")?.split(",")[0];
  const key = createHash("md5").update(`${timestamp}185Hcomic3PAPP7R`).digest("hex");
  const cipher = createCipheriv("aes-256-ecb", Buffer.from(key), null);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]).toString("base64");
  return Response.json({ code: 200, data: encrypted }, { headers });
}

afterEach(() => vi.unstubAllGlobals());

test("首次保存立即登录，失败可重试，API 域名返回 500 时使用备用域名", async () => {
  const loginHosts: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, request) => {
      const { hostname, pathname } = new URL(String(url));
      if (pathname === "/setting") return apiResponse({}, request);
      expect(pathname).toBe("/login");
      expect(new URLSearchParams(String(request?.body)).get("password")).toBe(account.password);
      loginHosts.push(hostname);
      if (loginHosts.length === 1) return Response.json({ code: 401, data: [] }, { status: 401 });
      if (hostname === primary) return Response.json({ code: 500, data: [] }, { status: 500 });
      return apiResponse({ s: "signed-in" }, request);
    }),
  );
  const dataDir = await mkdtemp(join(tmpdir(), "jm-tools-"));
  try {
    const app = new Hono();
    const ctx = {
      logger: () => logger,
      inject: () => {},
      effect: (callback: () => void) => callback(),
      webui: { register: (_id: string, router: Hono) => app.route("/", router) },
    } as unknown as Parameters<typeof backend.apply>[0];
    backend.apply(ctx, { id: "jm-tools", dataDir });
    const snapshot = async () => (await app.request("/")).json();
    expect(await snapshot()).toMatchObject({ login_status: "logged_out", has_password: false });

    const saved = await app.request("/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_domains: [primary, backup], image_domains: [], ...account }),
    });
    const body = await saved.json();
    expect(body).toMatchObject({ login_status: "logging_in", has_password: true });
    expect(body).not.toHaveProperty("password");
    await vi.waitFor(async () => {
      expect(await snapshot()).toMatchObject({
        login_status: "failed",
        login_error: expect.stringContaining("用户名和密码"),
      });
    });
    expect(loginHosts).toEqual([primary]);

    const retry = await app.request("/login", { method: "POST" });
    expect(await retry.json()).toMatchObject({ login_status: "logging_in" });
    await vi.waitFor(async () => {
      expect(await snapshot()).toMatchObject({ login_status: "logged_in", login_error: null });
    });
    expect(loginHosts).toEqual([primary, primary, backup]);
  } finally {
    await rm(dataDir, { force: true, recursive: true });
  }
});

test("取消工具等待不影响后台登录，旧账号响应不会覆盖新会话", async () => {
  const oldLogin = Promise.withResolvers<void>();
  const oldLoginStarted = Promise.withResolvers<void>();
  let searchCookie: string | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, request) => {
      const { pathname } = new URL(String(url));
      if (pathname === "/setting") return apiResponse({}, request, { "set-cookie": "AVS=guest; Path=/" });
      if (pathname === "/login") {
        if (new URLSearchParams(String(request?.body)).get("username") === account.username) {
          oldLoginStarted.resolve();
          await oldLogin.promise;
          return apiResponse({ s: "old" }, request);
        }
        return apiResponse({ s: "new" }, request, { "set-cookie": "AVS=duplicate; Path=/" });
      }
      expect(pathname).toBe("/search");
      searchCookie = new Headers(request?.headers).get("cookie");
      return apiResponse({ total: 0, content: [] }, request);
    }),
  );
  const client = new JmClient(logger);
  client.applyConfig([primary], [], account);
  await oldLoginStarted.promise;
  const controller = new AbortController();
  const search = client.search("test", {}, controller.signal);
  controller.abort();
  await expect(search).rejects.toMatchObject({ name: "AbortError" });
  expect(client.loginStatus().state).toBe("logging_in");

  client.applyConfig([primary], [], { ...account, username: "new-user" });
  await client.search("test", {});
  expect(client.loginStatus().state).toBe("logged_in");
  oldLogin.resolve();
  await setImmediate();
  await client.search("test", {});
  expect(searchCookie).toBe("AVS=new");
});

test("空专辑和空图片列表对访客提供登录提示，明确的登录限制提供重新登录提示", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, request) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname === "/setting") return apiResponse({}, request);
      if (pathname === "/login") return apiResponse({ s: "signed-in" }, request);
      if (pathname === "/chapter") return apiResponse({ id: 2, name: "测试章节", images: [] }, request);
      if (searchParams.get("id") === "3") {
        return Response.json({ code: 403, errorMsg: "請先登入才能觀看", data: [] });
      }
      return Response.json({ code: 200, data: [] });
    }),
  );
  const client = new JmClient(logger);
  client.applyConfig([primary], []);
  await expect(client.getAlbum("1")).rejects.toThrow(/暂未返回该专辑的详情.*配置页登录/);
  await expect(client.getPhoto("2", null)).rejects.toThrow(/未提供图片列表.*配置页登录/);

  client.applyConfig([primary], [], account);
  await expect(client.getAlbum("1")).rejects.toThrow(/^JM 暂未返回该专辑的详情，请确认专辑 ID 或稍后重试。$/);
  await expect(client.getAlbum("3")).rejects.toThrow(/要求登录.*重新登录/);
});

test("专辑和章节分别记住可用的备用域名，失效时再切换", async () => {
  const third = "third.example.test";
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, request) => {
      const { hostname, pathname, searchParams } = new URL(String(url));
      if (pathname === "/setting") return apiResponse({}, request);
      requests.push(`${hostname}${pathname}`);
      if (hostname === primary) return Response.json({ code: 200, data: [] });
      if (pathname === "/album") return apiResponse({ id: 1, name: "测试专辑" }, request);
      const id = searchParams.get("id");
      if (hostname === third && id !== "2") {
        return Response.json({ code: 200, data: [] });
      }
      const images = hostname === third || id === "4" ? ["00001.webp"] : [];
      return apiResponse({ id, name: "测试章节", images }, request);
    }),
  );
  const client = new JmClient(logger);
  client.applyConfig([primary, backup, third], []);
  const album = await client.getAlbum("1");
  await expect(client.getPhoto("2", album)).resolves.toMatchObject({ images: ["00001.webp"] });
  expect(requests).toEqual([
    `${primary}/album`,
    `${backup}/album`,
    `${primary}/chapter`,
    `${backup}/chapter`,
    `${third}/chapter`,
  ]);
  await expect(client.getPhoto("3", album)).rejects.toThrow("JM 返回了章节详情，但未提供图片列表");
  requests.length = 0;
  await client.getAlbum("1");
  await client.getPhoto("2", album);
  expect(requests).toEqual([`${backup}/album`, `${third}/chapter`]);

  requests.length = 0;
  await client.getPhoto("4", album);
  await client.getPhoto("4", album);
  expect(requests).toEqual([`${third}/chapter`, `${primary}/chapter`, `${backup}/chapter`, `${backup}/chapter`]);
});
