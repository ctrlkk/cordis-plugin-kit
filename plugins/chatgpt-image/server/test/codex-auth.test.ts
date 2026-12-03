import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { AgentTool } from "message-contract";
import { afterEach, expect, test, vi } from "vitest";
import type { ChatGPTSnapshot } from "../../shared/config.ts";
import backend from "../src/backend.ts";

function token(account: string): string {
  const claim = { "https://api.openai.com/auth": { chatgpt_account_id: account } };
  return `header.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.signature`;
}

function mount(dataDir: string, externalPath = "") {
  vi.stubEnv("CHATGPT_IMAGE_PI_AUTH_PATH", externalPath);
  const app = new Hono();
  const effects: Array<() => void | Promise<void>> = [];
  const tools: AgentTool[] = [];
  const effect = (setup: () => () => void | Promise<void>) => effects.push(setup());
  const ctx = {
    logger: () => ({ info() {}, error() {} }),
    inject: (_services: string[], use: (scope: unknown) => void) =>
      use({
        workspace: { root: dataDir },
        agentTools: {
          register(tool: AgentTool) {
            tools.push(tool);
            return () => {};
          },
        },
        effect: () => {},
      }),
    effect,
    webui: {
      register: (_id: string, router: Hono) => {
        app.route("/", router);
        return () => {};
      },
    },
  } as unknown as Parameters<typeof backend.apply>[0];
  backend.apply(ctx, { id: "chatgpt-image", dataDir });
  return {
    request: (path: string, method: string, body?: unknown) =>
      app.request(path, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    snapshot: async () => (await app.request("/")).json() as Promise<ChatGPTSnapshot>,
    generate: () => tools[0]!.execute("test", { prompt: "一只猫" }),
    async dispose() {
      for (const cleanup of effects.reverse()) await cleanup();
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("网页登录只接受当前回调，保存 Pi OAuth 凭证后可取消重登和清除授权", async () => {
  const access = token("oauth");
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe("https://auth.openai.com/oauth/token");
    expect(new URLSearchParams(String(init?.body)).get("code")).toBe("example-code");
    return Response.json({ access_token: access, refresh_token: "example-refresh", expires_in: 3600 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const root = await mkdtemp(join(tmpdir(), "chatgpt-image-login-"));
  const { request, snapshot, dispose } = mount(root);
  try {
    expect((await snapshot()).oauth.configured).toBe(false);
    const started = await request("/oauth/login", "PUT");
    expect(started.status).toBe(200);
    const { authorization } = (await started.json()) as ChatGPTSnapshot;
    const url = new URL(authorization!.url);
    expect(url.origin).toBe("https://auth.openai.com");
    expect(await snapshot()).not.toHaveProperty("authorization");
    expect((await request("/oauth/login", "PUT")).status).toBe(409);

    const callback = new URL(url.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "example-code");
    const path = `/oauth/login/${authorization!.id}`;
    expect((await request(`${path}/callback`, "PUT", { url: callback.href })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    callback.searchParams.set("state", url.searchParams.get("state")!);
    expect((await request(`${path}/callback`, "PUT", { url: callback.href })).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await snapshot()).toMatchObject({ oauth: { configured: true, login_id: null } });
    });
    expect(JSON.stringify(await snapshot())).not.toContain(access);
    const stored = JSON.parse(await readFile(join(root, "pi", "auth.json"), "utf8"));
    expect(stored["openai-codex"]).toMatchObject({ type: "oauth", access, refresh: "example-refresh" });

    const retry = (await (await request("/oauth/login", "PUT")).json()) as ChatGPTSnapshot;
    expect((await request(`/oauth/login/${retry.authorization!.id}`, "DELETE")).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await snapshot()).toMatchObject({ oauth: { configured: true, login_id: null } });
    });
    expect((await request("/oauth", "DELETE")).status).toBe(200);
    expect((await snapshot()).oauth.configured).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    await dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("远程设备码登录无需回调，只有发起请求会收到设备码", async () => {
  const approval = Promise.withResolvers<void>();
  const access = token("device");
  const exchanges = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      switch (String(url)) {
        case "https://auth.openai.com/api/accounts/deviceauth/usercode":
          return Response.json({ device_auth_id: "private-device-id", user_code: "TEST-CODE", interval: 1 });
        case "https://auth.openai.com/api/accounts/deviceauth/token":
          expect(JSON.parse(String(init?.body))).toEqual({
            device_auth_id: "private-device-id",
            user_code: "TEST-CODE",
          });
          await approval.promise;
          init?.signal?.throwIfAborted();
          return Response.json({ authorization_code: "device-auth-code", code_verifier: "device-verifier" });
        default: {
          expect(url).toBe("https://auth.openai.com/oauth/token");
          const params = new URLSearchParams(String(init?.body));
          expect(params.get("code")).toBe("device-auth-code");
          expect(params.get("redirect_uri")).toBe("https://auth.openai.com/deviceauth/callback");
          exchanges();
          return Response.json({ access_token: access, refresh_token: "test-device-refresh", expires_in: 3600 });
        }
      }
    }),
  );
  const root = await mkdtemp(join(tmpdir(), "chatgpt-image-device-login-"));
  const { request, snapshot, dispose } = mount(root);
  try {
    const started = await request("/oauth/login?method=device_code", "PUT");
    expect(started.status).toBe(200);
    const { authorization } = (await started.json()) as ChatGPTSnapshot;
    expect(authorization).toMatchObject({
      method: "device_code",
      url: "https://auth.openai.com/codex/device",
      user_code: "TEST-CODE",
    });
    expect(await snapshot()).not.toHaveProperty("authorization");
    const callback = await request(`/oauth/login/${authorization!.id}/callback`, "PUT", {
      url: "https://example.test/",
    });
    expect(callback.status).toBe(409);
    expect(exchanges).not.toHaveBeenCalled();
    approval.resolve();
    await vi.waitFor(async () => {
      expect(await snapshot()).toMatchObject({ oauth: { configured: true, login_id: null } });
    });
    const stored = JSON.parse(await readFile(join(root, "pi", "auth.json"), "utf8"));
    expect(stored["openai-codex"]).toMatchObject({ type: "oauth", access });
    expect(exchanges).toHaveBeenCalledTimes(1);
  } finally {
    await dispose();
    approval.resolve();
    await rm(root, { recursive: true, force: true });
  }
});

test("生图优先复用并刷新外部 Pi OAuth，没有 OAuth 时使用手动 token", async () => {
  const root = await mkdtemp(join(tmpdir(), "chatgpt-image-shared-auth-"));
  const authPath = join(root, "auth.json");
  const { request, snapshot, generate, dispose } = mount(root, authPath);
  const access = token("refreshed");
  const manual = token("manual");
  const usedTokens: Array<string | null> = [];
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
    if (url === "https://auth.openai.com/oauth/token") {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("refresh_token");
      expect(body.get("refresh_token")).toBe("old-refresh");
      return Response.json({ access_token: access, refresh_token: "new-refresh", expires_in: 3600 });
    }
    expect(url).toBe("https://chatgpt.com/backend-api/codex/responses");
    usedTokens.push(new Headers(init?.headers).get("authorization"));
    return new Response("data: [DONE]\n\n");
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    expect((await request("/config", "PUT", { token: manual })).status).toBe(200);
    await generate();
    await writeFile(
      authPath,
      JSON.stringify({
        "openai-codex": { type: "oauth", access: token("old"), refresh: "old-refresh", expires: 0 },
      }),
    );
    expect(await snapshot()).toMatchObject({ oauth: { external: true, configured: true } });
    expect((await request("/oauth", "DELETE")).status).toBe(409);
    expect((await request("/oauth/login", "PUT")).status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await Promise.all([generate(), generate()]);
    expect(usedTokens).toEqual([`Bearer ${manual}`, `Bearer ${access}`, `Bearer ${access}`]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const stored = JSON.parse(await readFile(authPath, "utf8"));
    expect(stored["openai-codex"]).toMatchObject({ access, refresh: "new-refresh" });
  } finally {
    await dispose();
    await rm(root, { recursive: true, force: true });
  }
});
