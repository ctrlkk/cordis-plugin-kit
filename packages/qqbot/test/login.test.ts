import { createCipheriv, randomBytes } from "node:crypto";
import { expect, onTestFinished, test, vi } from "vitest";
import { type QQBotQrCredentials, startQQBotQrLogin } from "../src/index.ts";

function bindingResult(key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const encrypted = Buffer.concat([iv, cipher.update("test-secret"), cipher.final(), cipher.getAuthTag()]);
  return Response.json({
    retcode: 0,
    data: { status: 2, bot_appid: "test-app", bot_encrypt_secret: encrypted.toString("base64") },
  });
}

test("QQ 扫码绑定自动刷新过期二维码，并解密返回的新凭证", async () => {
  let key = "";
  let tasks = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(input).endsWith("/create_bind_task")) {
      key = body.key;
      return Response.json({ retcode: 0, data: { task_id: `task-${++tasks}` } });
    }
    if (body.task_id === "task-1") return Response.json({ retcode: 0, data: { status: 3 } });
    expect(body.task_id).toBe("task-2");
    return bindingResult(key);
  });
  const events: string[] = [];
  const result = await new Promise<QQBotQrCredentials>((resolve, reject) => {
    onTestFinished(
      startQQBotQrLogin(
        {
          onQrUrl(url) {
            const page = new URL(url);
            expect(page.origin).toBe("https://q.qq.com");
            events.push(page.searchParams.get("task_id")!);
          },
          onExpired: () => events.push("expired"),
          onSuccess: resolve,
          onError: reject,
        },
        { fetch, pollIntervalMs: 1 },
      ),
    );
  });
  expect(events).toEqual(["task-1", "expired", "task-2"]);
  expect(result).toEqual({ appId: "test-app", appSecret: "test-secret" });
});

test("取消进行中的 QQ 扫码绑定后，晚到的成功响应不会交付凭证", async () => {
  let key = "";
  const pollStarted = Promise.withResolvers<AbortSignal>();
  const pollResponse = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (String(input).endsWith("/create_bind_task")) {
      key = JSON.parse(String(init?.body)).key;
      return Response.json({ retcode: 0, data: { task_id: "task" } });
    }
    pollStarted.resolve(init!.signal!);
    return pollResponse.promise;
  });
  const failure = Promise.withResolvers<Error>();
  const onSuccess = vi.fn();
  const cancel = startQQBotQrLogin(
    {
      onQrUrl: vi.fn(),
      onSuccess,
      onError: failure.resolve,
    },
    { fetch },
  );
  onTestFinished(cancel);

  const signal = await pollStarted.promise;
  cancel();
  expect(signal.aborted).toBe(true);
  pollResponse.resolve(bindingResult(key));
  expect((await failure.promise).message).toContain("取消");
  expect(onSuccess).not.toHaveBeenCalled();
});
