import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createPluginHost } from "../src/host/plugin-host.ts";

const pluginsDir = fileURLToPath(new URL("../../../plugins/", import.meta.url));

/** 代替 QQ Gateway：收到 IDENTIFY 后立即回 READY，并记录网关消息。 */
class FakeGateway extends EventTarget {
  static current: FakeGateway;
  readyState = 1;
  sent: unknown[] = [];

  constructor() {
    super();
    FakeGateway.current = this;
    queueMicrotask(() => this.emit({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }

  send(data: string) {
    const payload = JSON.parse(data) as { op: number };
    this.sent.push(payload);
    if (payload.op === 2) this.emit({ op: 0, t: "READY", s: 1, d: { session_id: "gateway-session" } });
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }

  emit(payload: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }

  group(id: string, content: string) {
    this.emit({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: {
        id,
        group_openid: "group",
        author: { member_openid: "member", username: "成员" },
        content,
        timestamp: new Date().toISOString(),
      },
    });
  }
}

interface SentMessage {
  path: string;
  body: Record<string, unknown>;
}

/** 只模拟 QQ 开放平台的 HTTP 接口；发消息的请求被记录下来用于断言。 */
function createFakeApi() {
  const sent: SentMessage[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/app/getAppAccessToken")
      return Response.json({ access_token: "test-token", expires_in: 7200 });
    if (url.pathname === "/gateway") return Response.json({ url: "wss://gateway.invalid/" });
    if (url.pathname.endsWith("/messages")) {
      sent.push({ path: url.pathname, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return Response.json({ id: "sent", timestamp: Math.floor(Date.now() / 1000) });
    }
    throw new Error(`Unexpected QQ API: ${url.pathname}`);
  });
  return { fetch, sent };
}

interface QQBotSnapshot {
  runtime: { status: string };
  dispatch: { connected: boolean; agent: string | null };
}

interface PiAgentStatus {
  registered: boolean;
  agent: string | null;
  settings: { enabled: boolean };
  role: string;
  model: { status: string; error?: string };
}

interface HostSnapshot {
  plugins: { id: string; name: string; state: string; enabled: boolean; error?: string }[];
}

let host: Awaited<ReturnType<typeof createPluginHost>>;
let dataDir: string;
let qqApi: ReturnType<typeof createFakeApi>;

async function call(path: string, method = "GET", body?: unknown) {
  const response = await host.app.request(`/api/plugins${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result: unknown = await response.json().catch(() => null);
  return { response, result };
}

function qqbotState() {
  return call("/qqbot/").then(({ result }) => result as QQBotSnapshot);
}

beforeAll(async () => {
  // 调度器把 workspace 放在数据目录的上两级，这里让整套数据落在临时目录的一个子树里。
  const root = await mkdtemp(join(tmpdir(), "cordis-kit-"));
  dataDir = join(root, "plugins");
  qqApi = createFakeApi();
  vi.stubGlobal("fetch", qqApi.fetch);
  vi.stubGlobal("WebSocket", FakeGateway);
  // Pi 的模型目录刷新在离线模式下跳过网络请求，假 fetch 只需处理 QQ 接口。
  process.env.PI_OFFLINE = "1";
  host = await createPluginHost({
    pluginsDir,
    dataDir,
    source: {
      frontendUrl: (id) => `/@playground/plugins/${id}.js`,
      async loadBackend(file) {
        const module = (await import(pathToFileURL(file).href)) as { default: BackendPlugin };
        return module.default;
      },
    },
  });
});

afterAll(async () => {
  await host?.dispose();
  vi.unstubAllGlobals();
  delete process.env.PI_OFFLINE;
  // 临时目录体积极小，交给系统清理，避免删除失败或缓慢拖累测试结束。
});

test("宿主发现并启动三个插件，各自注册了 API", async () => {
  const { result } = await call("");
  const plugins = (Array.isArray(result) ? result : []) as HostSnapshot["plugins"];
  const states = Object.fromEntries(plugins.map((plugin) => [plugin.id, plugin]));
  expect(states["message-dispatch"]).toMatchObject({ name: "消息调度", state: "ACTIVE", enabled: true });
  expect(states["qqbot"]).toMatchObject({ name: "QQ Bot", state: "ACTIVE", enabled: true });
  expect(states["pi-agent"]).toMatchObject({ name: "Pi Agent", state: "ACTIVE", enabled: true });
  for (const plugin of plugins) expect(plugin.error).toBeUndefined();
});

test("Pi Agent 默认不接入调度器；启用后成为调度器的 Agent，并在调度器重启后重新注册", async () => {
  const initial = await call("/pi-agent/");
  expect(initial.response.status).toBe(200);
  expect(initial.result).toMatchObject({ registered: false, agent: null, settings: { enabled: false } });

  // 没有凭据与模型配置时，检查给出明确结论而不是让插件出错。
  const checked = await call("/pi-agent/model/check", "POST");
  expect(["ok", "error"]).toContain((checked.result as PiAgentStatus).model.status);

  const settings = (initial.result as PiAgentStatus).settings;
  const enabled = await call("/pi-agent/settings", "PUT", { ...settings, enabled: true });
  expect(enabled.response.status).toBe(200);
  expect(enabled.result).toMatchObject({ registered: true, agent: "Pi Agent" });
  expect(await call("/message-dispatch/").then(({ result }) => (result as { agent: string | null }).agent)).toBe(
    "Pi Agent",
  );

  await call("/message-dispatch/disable", "POST");
  await call("/message-dispatch/enable", "POST");
  await vi.waitFor(async () => {
    expect((await call("/pi-agent/")).result).toMatchObject({ registered: true, agent: "Pi Agent" });
  });

  const role = await call("/pi-agent/role", "PUT", { role: "你是一只海獭。" });
  expect((role.result as PiAgentStatus).role).toBe("你是一只海獭。");
  await call("/pi-agent/role", "PUT", { role: "" });
  expect((await call("/pi-agent/")).result).toMatchObject({ role: "你是一个乐于助人的助手。" });

  const disabled = await call("/pi-agent/settings", "PUT", { ...settings, enabled: false });
  expect(disabled.result).toMatchObject({ registered: false, agent: null });
});

test("QQ Bot 接入调度器：入站消息经防抖合并后由 Agent 回复原会话", async () => {
  const configured = await call("/qqbot/config", "PUT", {
    enabled: true,
    app_id: "app",
    app_secret: "secret",
    admins: [],
  });
  expect(configured.response.status).toBe(200);
  expect((configured.result as QQBotSnapshot).runtime.status).toBe("connecting");

  await call("/message-dispatch/settings", "PUT", { debounce_ms: 1000, max_queue: 10, preprocess_group_media: true });
  // 测试自带回声 Agent（结构与 message-contract 的 Agent 兼容），经 Cordis 服务注册，
  // 不依赖调度器内置的测试入口。
  const echoAgent = {
    name: "回声 Agent",
    async run({
      input,
      onReply,
    }: {
      input: { messages: { length: number }[] };
      onReply: (output: { groups: string[][] }) => Promise<void>;
    }) {
      await onReply({ groups: [[`消息调度测试：本批收到 ${input.messages.length} 条消息。`]] });
    },
  };
  const dispatch = host.root as unknown as {
    messageDispatch: { registerAgent(agent: typeof echoAgent): () => void };
  };
  dispatch.messageDispatch.registerAgent(echoAgent);

  await vi.waitFor(async () => expect(await qqbotState()).toMatchObject({ runtime: { status: "ready" } }), {
    timeout: 5000,
  });
  const snapshot = await qqbotState();
  expect(snapshot.dispatch.connected).toBe(true);
  expect(snapshot.dispatch.agent).toEqual(expect.any(String));

  const gateway = FakeGateway.current;
  expect(gateway.sent.some((frame) => (frame as { op?: number }).op === 2)).toBe(true);
  qqApi.sent.length = 0;
  gateway.group("m1", "你好");
  gateway.group("m2", "再见");

  await vi.waitFor(() => expect(qqApi.sent.length).toBeGreaterThan(0), { timeout: 5000 });
  expect(qqApi.sent).toHaveLength(1);
  expect(qqApi.sent[0]?.path).toBe("/v2/groups/group/messages");
  // 回复通过批次中第一条消息的渠道上下文发出，因此引用的是 m1。
  expect(qqApi.sent[0]?.body).toMatchObject({ content: "消息调度测试：本批收到 2 条消息。", msg_id: "m1" });
});

test("调度器停用后渠道解除接入并丢弃消息；重新启用后恢复", async () => {
  const disabled = await call("/message-dispatch/disable", "POST");
  expect(disabled.response.status).toBe(200);
  await vi.waitFor(async () => expect((await qqbotState()).dispatch).toEqual({ connected: false, agent: null }));

  qqApi.sent.length = 0;
  FakeGateway.current.group("m3", "还有人在吗");
  // 给防抖留出足够的时间，确认没有任何回复被发出。
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(qqApi.sent).toHaveLength(0);

  await call("/message-dispatch/enable", "POST");
  await vi.waitFor(async () => {
    const snapshot = await qqbotState();
    expect(snapshot.dispatch.connected).toBe(true);
  });
});

test("停用 QQ Bot 后断开网关，API 不再可用", async () => {
  await call("/qqbot/disable", "POST");
  expect(FakeGateway.current.readyState).toBe(3);
  const { response } = await call("/qqbot/");
  expect(response.status).toBe(404);
});
