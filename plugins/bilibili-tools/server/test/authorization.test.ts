import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAuthorization } from "../src/authorization.ts";

vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}));

const QR_KEY = "0123456789abcdef0123456789abcdef";
const QR_URL = `https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=${QR_KEY}`;

function passportReply(data: object, cookies: string[] = []) {
  const headers = new Headers();
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return Response.json({ code: 0, data }, { headers });
}

const qrReply = () => passportReply({ url: QR_URL, qrcode_key: QR_KEY });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("saves SESSDATA only after phone confirmation", async () => {
  const fetch = vi
    .fn()
    .mockImplementationOnce(qrReply)
    .mockImplementationOnce(() => passportReply({ code: 86090 }))
    .mockImplementationOnce(() =>
      passportReply({ code: 0 }, ["DedeUserID=123; Path=/", "SESSDATA=example%2Cencoded; Path=/; HttpOnly"]),
    );
  vi.stubGlobal("fetch", fetch);
  const save = vi.fn();
  const authorization = createAuthorization(save);

  authorization.start();
  authorization.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(authorization.snapshot()).toEqual({ status: "waiting", qr_url: QR_URL });
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(authorization.snapshot()).toEqual({ status: "scanned" });
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(authorization.snapshot()).toEqual({ status: "authorized" });
  expect(save).toHaveBeenCalledExactlyOnceWith("example%2Cencoded");
});

test("ignores confirmation from a cancelled poll after a new authorization starts", async () => {
  const pendingPoll = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockImplementationOnce(qrReply).mockReturnValueOnce(pendingPoll.promise);
  fetch.mockImplementationOnce(qrReply).mockImplementationOnce(() => passportReply({ code: 86038 }));
  vi.stubGlobal("fetch", fetch);
  const save = vi.fn();
  const authorization = createAuthorization(save);

  authorization.start();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  authorization.cancel();
  authorization.start();
  pendingPoll.resolve(passportReply({ code: 0 }, ["SESSDATA=cancelled; Path=/"]));
  await vi.advanceTimersByTimeAsync(0);
  expect(save).not.toHaveBeenCalled();
  expect(authorization.snapshot()).toEqual({ status: "waiting", qr_url: QR_URL });

  await vi.advanceTimersByTimeAsync(2_000);
  expect(authorization.snapshot()).toEqual({ status: "expired" });
});
