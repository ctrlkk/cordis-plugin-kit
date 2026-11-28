import { createEmptyOneBotConfig, createSnowLumaApi, waitForSnowLumaOnline } from "snowluma";
import { afterEach, expect, test, vi } from "vitest";
import { qqProcess } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

function mockApi(handler: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return await handler(url.pathname, init);
  });
}

test("使用 SnowLuma 登录格式和专用会话头", async () => {
  mockApi((path, init) => {
    if (path === "/api/login") {
      expect(JSON.parse(String(init?.body))).toEqual({ password: "Password!123" });
      expect(init?.redirect).toBe("error");
      return Response.json({ success: true, token: "session", mustChangePassword: false });
    }
    expect(new Headers(init?.headers).get("x-snowluma-token")).toBe("session");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    return Response.json({ status: "running" });
  });
  const api = await createSnowLumaApi({ password: "Password!123" });
  await expect(api.getStatus()).resolves.toEqual({ status: "running" });
});

test("可直接使用现有会话，无需发送密码", async () => {
  const fetch = mockApi((path) => {
    expect(path).toBe("/api/qq-list");
    return Response.json({ list: [{ uin: "123456", nickname: "test" }] });
  });
  const api = await createSnowLumaApi({ sessionToken: "session" });
  expect(await api.listAccounts()).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("并发 401 只刷新一次凭证", async () => {
  let logins = 0;
  mockApi((path, init) => {
    if (path === "/api/login") return Response.json({ success: true, token: `session-${++logins}` });
    if (new Headers(init?.headers).get("x-snowluma-token") === "session-1") {
      return Response.json({ status: "failed" }, { status: 401 });
    }
    return Response.json({ status: "running" });
  });
  const api = await createSnowLumaApi({ password: "Password!123" });
  await Promise.all([api.getStatus(), api.getStatus()]);
  expect(logins).toBe(2);
});

test.each([
  [{ success: false, needsTotp: true }, "totp-required"],
  [{ success: true, token: "session", mustChangePassword: true }, "password-change-required"],
  [{ success: false }, "authentication"],
])("明确报告登录限制：%s", async (body, kind) => {
  mockApi(() => Response.json(body));
  await expect(createSnowLumaApi({ password: "Password!123" })).rejects.toMatchObject({ kind });
});

test("支持由宿主提供 TOTP", async () => {
  mockApi((_path, init) => {
    expect(JSON.parse(String(init?.body))).toEqual({ password: "Password!123", totp: "123456" });
    return Response.json({ success: true, token: "session" });
  });
  await createSnowLumaApi({ password: "Password!123", getTotp: () => "123456" });
});

test("协议未确认时不重试、不自动接受", async () => {
  const fetch = mockApi(() => Response.json({ consentRequired: true }, { status: 403 }));
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(api.listProcesses()).rejects.toMatchObject({ kind: "consent-required" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("HTTP 200 的进程操作失败也必须报错", async () => {
  mockApi(() => Response.json({ success: false, process: qqProcess({ status: "error" }) }));
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(api.loadProcess(123)).rejects.toMatchObject({ kind: "operation-failed" });
});

test("配置直接作为请求体发送，并保留 saved 与 applied 的区别", async () => {
  const config = createEmptyOneBotConfig();
  mockApi((path, init) => {
    expect(path).toBe("/api/config/123456");
    expect(JSON.parse(String(init?.body))).toEqual(config);
    return Response.json({ success: true, saved: true, online: true, applied: false, errors: ["bind failed"] });
  });
  const api = await createSnowLumaApi({ sessionToken: "session" });
  expect(await api.setOneBotConfig("123456", config)).toMatchObject({ saved: true, applied: false });
});

test("不泄露网络错误原文中的秘密", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Bearer secret password=Password!123"));
  await expect(createSnowLumaApi({ password: "Password!123" })).rejects.toMatchObject({ kind: "network" });
  await expect(createSnowLumaApi({ password: "Password!123" })).rejects.not.toThrow(/secret|Password!123/);
});

test("拒绝无效格式和非 JSON 响应", async () => {
  const fetch = mockApi(() => Response.json({ list: "invalid" }));
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(api.listProcesses()).rejects.toMatchObject({ kind: "invalid-response" });
  fetch.mockResolvedValue(new Response("not json"));
  await expect(api.getStatus()).rejects.toMatchObject({ kind: "invalid-response" });
});

test("不接受危险地址、无效 PID 或账号", async () => {
  const fetch = mockApi(() => Response.json({}));
  await expect(createSnowLumaApi({ baseUrl: "file:///tmp/", sessionToken: "session" })).rejects.toThrow(/HTTP/);
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(api.loadProcess(-1)).rejects.toThrow(/PID/);
  await expect(api.getOneBotConfig("../123456")).rejects.toThrow(/账号/);
  expect(fetch).not.toHaveBeenCalled();
});

test("必须等实际在线，不能把本地账号识别当作在线", async () => {
  let polls = 0;
  mockApi(() =>
    Response.json({
      list: [
        qqProcess(
          ++polls === 1
            ? { account: { uin: "123456", nickname: "test" } }
            : { uin: "123456", status: "online", connected: true, loggedIn: true },
        ),
      ],
    }),
  );
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(waitForSnowLumaOnline(api, 123, "123456", { pollIntervalMs: 1 })).resolves.toMatchObject({
    status: "online",
  });
  expect(polls).toBe(2);
});

test("等待支持超时、取消和账号不匹配检测", async () => {
  const fetch = mockApi(() => Response.json({ list: [qqProcess()] }));
  const api = await createSnowLumaApi({ sessionToken: "session" });
  await expect(waitForSnowLumaOnline(api, 123, "123456", { timeoutMs: 5, pollIntervalMs: 1 })).rejects.toThrow(/超时/);
  await expect(
    waitForSnowLumaOnline(api, 123, "123456", { signal: AbortSignal.abort(new Error("cancelled")) }),
  ).rejects.toThrow("cancelled");
  fetch.mockResolvedValue(Response.json({ list: [qqProcess({ uin: "654321" })] }));
  await expect(waitForSnowLumaOnline(api, 123, "123456")).rejects.toThrow(/不一致/);
});
