import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { BilibiliAuthorization } from "../../shared/config.ts";
import { SITE_HEADERS } from "./bilibili.ts";

const PASSPORT_ORIGIN = "https://passport.bilibili.com";
const POLL_INTERVAL = 2_000;
const QR_LIFETIME = 3 * 60_000;

const passportSchema = z.object({ code: z.number(), data: z.unknown() });
const qrSchema = z.object({ url: z.string(), qrcode_key: z.string().regex(/^[a-zA-Z0-9_-]{16,128}$/) });
const pollSchema = z.object({ code: z.number() });

class AuthorizationError extends Error {}

async function passport(url: URL, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: SITE_HEADERS,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new AuthorizationError(`B 站授权服务请求失败（HTTP ${response.status}）。`);
  }
  const { code, data } = passportSchema.parse(await response.json());
  if (code !== 0) throw new AuthorizationError(`B 站授权服务返回错误（${code}）。`);
  return { data, headers: response.headers };
}

function sessionCookie(headers: Headers): string {
  for (const header of headers.getSetCookie()) {
    const value = /^SESSDATA=([^;]+)/.exec(header)?.[1];
    if (value) return value;
  }
  throw new AuthorizationError("手机已确认，但 B 站没有返回可用的会话。请重新扫码。");
}

export function createAuthorization(saveSession: (sessdata: string) => void) {
  let state: BilibiliAuthorization = { status: "idle" };
  let active: AbortController | undefined;

  async function authorize(signal: AbortSignal, expiry: AbortController) {
    const reply = await passport(new URL("/x/passport-login/web/qrcode/generate", PASSPORT_ORIGIN), signal);
    signal.throwIfAborted();
    const { url, qrcode_key } = qrSchema.parse(reply.data);
    const qr = URL.parse(url);
    if (
      !qr ||
      !["https://account.bilibili.com", PASSPORT_ORIGIN].includes(qr.origin) ||
      qr.username ||
      qr.password ||
      qr.searchParams.get("qrcode_key") !== qrcode_key
    ) {
      throw new AuthorizationError("B 站返回的授权二维码地址无效。");
    }

    state = { status: "waiting", qr_url: qr.href };
    const pollUrl = new URL("/x/passport-login/web/qrcode/poll", PASSPORT_ORIGIN);
    pollUrl.searchParams.set("qrcode_key", qrcode_key);
    const timer = setTimeout(() => expiry.abort(), QR_LIFETIME);
    timer.unref();
    const pollSignal = AbortSignal.any([signal, expiry.signal]);
    try {
      while (true) {
        await delay(POLL_INTERVAL, undefined, { signal: pollSignal });
        const { data, headers } = await passport(pollUrl, pollSignal);
        pollSignal.throwIfAborted();
        const { code } = pollSchema.parse(data);
        switch (code) {
          case 86101:
            break;
          case 86090:
            state = { status: "scanned" };
            break;
          case 86038:
            state = { status: "expired" };
            return;
          case 0:
            saveSession(sessionCookie(headers));
            state = { status: "authorized" };
            return;
          default:
            throw new AuthorizationError(`B 站扫码授权失败（${code}）。请重新扫码。`);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    snapshot: () => state,
    start() {
      if (active) return;
      const controller = new AbortController();
      const expiry = new AbortController();
      active = controller;
      state = { status: "generating" };
      void authorize(controller.signal, expiry)
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (expiry.signal.aborted) state = { status: "expired" };
          else {
            state = {
              status: "failed",
              error: error instanceof AuthorizationError ? error.message : "无法完成 B 站扫码授权，请重新扫码。",
            };
          }
        })
        .finally(() => {
          if (active === controller) active = undefined;
        });
    },
    cancel() {
      active?.abort();
      active = undefined;
      state = { status: "idle" };
    },
  };
}
