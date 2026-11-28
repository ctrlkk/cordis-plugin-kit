import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import type { LogPage } from "../../../plugins/logging/shared/logs.ts";
import type { QQBotStatus } from "../../../plugins/qqbot/shared/status.ts";
import { createPluginHost } from "../src/host/plugin-host.ts";

class FakeGateway extends EventTarget {
  static current: FakeGateway;
  readyState = 1;

  constructor() {
    super();
    FakeGateway.current = this;
    queueMicrotask(() => this.emit({ op: 10, d: { heartbeat_interval: 30_000 } }));
  }

  send(data: string) {
    if (JSON.parse(data).op === 2) this.emit({ op: 0, t: "READY", s: 1, d: { session_id: "gateway-session" } });
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }

  emit(payload: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }

  group(id: string, event: "GROUP_MESSAGE_CREATE" | "GROUP_AT_MESSAGE_CREATE") {
    this.emit({
      op: 0,
      t: event,
      d: { id, group_openid: "group", author: { member_openid: "member" }, content: id, timestamp: "2026-11-28T00:00:00Z" },
    });
  }
}

test("Cordis discovers both plugins, binds QQ, routes a batch, and reconnects dispatch without restarting QQ", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "cordis-fatfish-test-"));
  let host: Awaited<ReturnType<typeof createPluginHost>> | undefined;
  onTestFinished(async () => {
    try {
      await host?.dispose();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(dataDir, { force: true, recursive: true });
    }
  });

  let key = "";
  const scan = Promise.withResolvers<Response>();
  const sends: { path: string; body: unknown }[] = [];
  const inFlight = Promise.withResolvers<AbortSignal>();
  let holdNextSend = false;
  vi.stubEnv("LOG_LEVEL", "info");
  vi.stubGlobal("WebSocket", FakeGateway);
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/create_bind_task")) {
      key = JSON.parse(String(init?.body)).key;
      return Response.json({ retcode: 0, data: { task_id: "bind-test" } });
    }
    if (path.endsWith("/poll_bind_result")) return scan.promise;
    if (path === "/app/getAppAccessToken") return Response.json({ access_token: "test-token" });
    if (path === "/gateway") return Response.json({ url: "wss://gateway.invalid/" });
    if (path === "/v2/groups/group/messages" || path === "/v2/users/private-user/messages") {
      const body = JSON.parse(String(init?.body));
      sends.push({ path, body });
      if (body.msg_id === "reply-error") {
        return Response.json({ message: "mock-private-platform-response" }, { status: 400 });
      }
      if (holdNextSend) {
        const signal = init!.signal!;
        inFlight.resolve(signal);
        return new Promise<Response>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return Response.json({ id: "reply" });
    }
    throw new Error(`Unexpected QQ API: ${path}`);
  }));

  const server = await createPluginHost({
    pluginsDir: fileURLToPath(new URL("../../../plugins/", import.meta.url)),
    dataDir,
    source: {
      loadBackend: async (file) => (await import(pathToFileURL(file).href)).default,
      frontendUrl: (id) => `/source/${id}.js`,
    },
  });
  host = server;
  async function request(path: string, method = "GET", body?: object) {
    const response = await server.app.request(`/api/plugins${path}`, {
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  const qq = (): Promise<QQBotStatus> => request("/qqbot/");
  const logs = (query = ""): Promise<LogPage> => request(`/logging/?${query}`);

  expect(await request("")).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "qqbot", state: "ACTIVE" }),
    expect.objectContaining({ id: "message-dispatch", state: "ACTIVE" }),
  ]));
  expect((await qq()).dispatch).toEqual({ runnerName: null });
  await request("/qqbot/binding", "POST");
  await vi.waitFor(async () => {
    expect((await qq()).binding).toEqual({ state: "waiting", url: expect.stringContaining("task_id=bind-test") });
  });
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const ciphertext = Buffer.concat([iv, cipher.update("test-secret"), cipher.final(), cipher.getAuthTag()]);
  scan.resolve(Response.json({
    retcode: 0,
    data: { status: 2, bot_appid: "test-app", bot_encrypt_secret: ciphertext.toString("base64") },
  }));
  await vi.waitFor(async () => {
    const status = await qq();
    expect(status).toMatchObject({ appId: "test-app", hasSecret: true, connection: { state: "connected" } });
    expect(JSON.stringify(status)).not.toContain("test-secret");
  });
  expect(JSON.parse(await readFile(join(dataDir, "qqbot", "config.json"), "utf8"))).toMatchObject({ enabled: true, clientSecret: "test-secret" });

  await request("/message-dispatch/settings", "PUT", { debounceMs: 100, maxQueue: 10 });
  const gateway = FakeGateway.current;
  gateway.group("before-runner", "GROUP_AT_MESSAGE_CREATE");
  await vi.waitFor(async () => {
    expect((await qq()).messages[0]).toMatchObject({ outcome: "no-runner" });
  });
  const warnings = await logs("source=qqbot&level=warn");
  expect(warnings.entries).toMatchObject([
    { source: "qqbot", level: "warn", fields: { event: "message.not-queued", outcome: "no-runner" } },
  ]);
  expect(warnings.sources).toContain("cordis-host");
  await request("/logging/disable", "POST");
  expect((await server.app.request("/api/plugins/logging/")).status).toBe(404);

  await request("/message-dispatch/test-runner", "POST");
  gateway.group("context", "GROUP_MESSAGE_CREATE");
  await vi.waitFor(async () => {
    expect((await qq()).messages[0]).toMatchObject({ outcome: "queued", triggersReply: false });
  });
  expect(sends).toHaveLength(0);
  gateway.group("trigger", "GROUP_AT_MESSAGE_CREATE");
  gateway.group("more context", "GROUP_MESSAGE_CREATE");
  await vi.waitFor(async () => {
    expect(await request("/message-dispatch/")).toMatchObject({ completedTurns: 1, failedTurns: 0 });
  });
  expect(sends[0]).toEqual({
    path: "/v2/groups/group/messages",
    body: expect.objectContaining({ content: "消息调度测试：本批收到 3 条消息。", msg_id: "trigger" }),
  });
  await request("/logging/enable", "POST");
  const resumed = await logs(`source=message-dispatch&after=${encodeURIComponent(warnings.cursor)}`);
  expect(resumed.reset).toBe(true);
  expect(resumed.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ fields: expect.objectContaining({ event: "turn.completed", messageId: "trigger", messageCount: 3 }) }),
  ]));

  holdNextSend = true;
  gateway.group("cancelled", "GROUP_AT_MESSAGE_CREATE");
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  const signal = await inFlight.promise;
  await request("/message-dispatch/disable", "POST");
  expect(signal.aborted).toBe(true);
  expect((await qq()).dispatch).toBeNull();
  expect(gateway.readyState).toBe(1);

  await request("/message-dispatch/enable", "POST");
  expect((await qq()).dispatch).toEqual({ runnerName: null });
  expect(await request("/message-dispatch/")).toMatchObject({ settings: { debounceMs: 100, maxQueue: 10 } });
  await request("/message-dispatch/test-runner", "POST");
  holdNextSend = false;
  gateway.emit({
    op: 0,
    t: "C2C_MESSAGE_CREATE",
    d: { id: "after-enable", author: { user_openid: "private-user" }, content: "private message" },
  });
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  expect(sends[2]).toEqual({
    path: "/v2/users/private-user/messages",
    body: expect.objectContaining({ msg_id: "after-enable" }),
  });
  expect(FakeGateway.current).toBe(gateway);
  gateway.group("reply-error", "GROUP_AT_MESSAGE_CREATE");
  await vi.waitFor(async () => {
    expect(await request("/message-dispatch/")).toMatchObject({ failedTurns: 1 });
  });
  const failures = await logs("level=error");
  expect(failures.entries.map(({ fields }) => fields)).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "reply.failed", messageId: "reply-error", httpStatus: 400 }),
    expect.objectContaining({ event: "turn.failed", messageId: "reply-error", turnId: expect.any(String) }),
  ]));
  expect(JSON.stringify(failures)).not.toContain("mock-private-platform-response");

  const baseline = await logs("source=cordis-host");
  server.logger.info("游标验证：第一条", { event: "test.first", clientSecret: "not-for-web" });
  server.logger.info("游标验证：第二条", { event: "test.second" });
  const first = await logs(`source=cordis-host&limit=1&after=${encodeURIComponent(baseline.cursor)}`);
  expect(first).toMatchObject({
    more: true, reset: false, entries: [{ fields: { event: "test.first" } }],
  });
  expect(JSON.stringify(first)).not.toContain("not-for-web");
  const second = await logs(`source=cordis-host&limit=1&after=${encodeURIComponent(first.cursor)}`);
  expect(second).toMatchObject({
    more: false, reset: false, entries: [{ fields: { event: "test.second" } }],
  });
  await request("/qqbot/disable", "POST");
  expect(gateway.readyState).toBe(3);
});
