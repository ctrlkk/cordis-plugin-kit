import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QQBotCredentials, QQBotMessageResponse, QQBotReplyTarget } from "./protocol.ts";
import { QQBotApiError } from "./protocol.ts";

type Fetcher = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => ReturnType<typeof fetch>;

const DEFAULT_API_BASE_URL = "https://api.sgroup.qq.com";
const DEFAULT_TOKEN_BASE_URL = "https://bots.qq.com";
const MAX_FILE_SIZE = 200 * 1024 * 1024;
const MD5_10M_SIZE = 10_002_432;
const HASH_CHUNK_SIZE = 1024 * 1024;

interface QQBotUploadPart {
  index: number;
  presigned_url: string;
  block_size?: string;
}

interface QQBotUploadPrepareResponse {
  upload_id?: string;
  block_size?: string;
  parts?: QQBotUploadPart[];
}

interface QQBotFileUploadResponse {
  file_info?: string;
}

export interface QQBotHttpClientOptions {
  apiBaseUrl?: string;
  fetch?: Fetcher;
  requestTimeoutMs?: number;
  signal?: AbortSignal;
  tokenBaseUrl?: string;
  userAgent?: string;
}

interface AccessToken {
  value: string;
  refreshAt: number;
}

export class QQBotHttpClient {
  private readonly apiBaseUrl: string;
  private readonly fetcher: Fetcher;
  private readonly requestTimeoutMs: number;
  private readonly signal?: AbortSignal;
  private readonly tokenBaseUrl: string;
  private readonly userAgent: string;
  private token: AccessToken | null = null;
  private tokenRequest: Promise<string> | null = null;

  constructor(
    private readonly credentials: QQBotCredentials,
    options: QQBotHttpClientOptions = {},
  ) {
    this.apiBaseUrl = trimTrailingSlash(options.apiBaseUrl ?? DEFAULT_API_BASE_URL);
    this.fetcher = options.fetch ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.signal = options.signal;
    this.tokenBaseUrl = trimTrailingSlash(options.tokenBaseUrl ?? DEFAULT_TOKEN_BASE_URL);
    this.userAgent = options.userAgent ?? "openclaw/1.0";
  }

  async getGatewayUrl(): Promise<string> {
    const response = await this.request<{ url?: string }>("/gateway", "GET");
    if (!response.url) throw new Error("QQ Bot Gateway 响应缺少 url");
    return response.url;
  }

  async getAccessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.refreshAt) return this.token.value;
    if (!this.tokenRequest) {
      this.tokenRequest = this.fetchAccessToken().finally(() => {
        this.tokenRequest = null;
      });
    }
    return await this.tokenRequest;
  }

  clearAccessToken() {
    this.token = null;
  }

  async sendText(target: QQBotReplyTarget, text: string, signal?: AbortSignal): Promise<QQBotMessageResponse> {
    const path =
      target.scope === "c2c"
        ? `/v2/users/${encodeURIComponent(target.targetId)}/messages`
        : `/v2/groups/${encodeURIComponent(target.targetId)}/messages`;
    const body: Record<string, unknown> = { content: text, msg_type: 0 };
    if (target.msgId) {
      body.msg_id = target.msgId;
      body.msg_seq = nextMessageSequence();
    }
    return await this.request<QQBotMessageResponse>(path, "POST", body, signal);
  }

  async sendFile(
    target: QQBotReplyTarget,
    filePath: string,
    fileName: string,
    signal?: AbortSignal,
    fileType = 4,
  ): Promise<QQBotMessageResponse> {
    throwIfAborted(signal);
    const scopePath = target.scope === "c2c" ? "users" : "groups";
    const encodedTargetId = encodeURIComponent(target.targetId);
    const basePath = `/v2/${scopePath}/${encodedTargetId}`;
    const file = await open(filePath, "r");

    try {
      const fileStat = await file.stat();
      if (!fileStat.isFile()) throw new Error("QQ Bot 发送文件路径不是普通文件");
      if (fileStat.size > MAX_FILE_SIZE) throw new Error("QQ Bot 文件不能超过 200 MB");

      const checksums = await calculateFileChecksums(file, fileStat.size, signal);
      const prepared = await this.request<QQBotUploadPrepareResponse>(
        `${basePath}/upload_prepare`,
        "POST",
        {
          file_type: fileType,
          file_size: String(fileStat.size),
          file_name: fileName,
          ...checksums,
        },
        signal,
      );
      if (!prepared.upload_id) throw new Error("QQ Bot 分片预上传响应缺少 upload_id");

      const parts = validateUploadParts(prepared, fileStat.size);
      let offset = 0;
      for (const part of parts) {
        throwIfAborted(signal);
        const partSize = part.size;
        const chunk = Buffer.allocUnsafe(partSize);
        const { bytesRead } = await file.read(chunk, 0, partSize, offset);
        if (bytesRead !== partSize) throw new Error("QQ Bot 发送文件时文件内容发生变化");
        const data = chunk.subarray(0, bytesRead);

        const uploadResponse = await this.fetchWithTimeout(part.url, { method: "PUT", body: data }, signal);
        if (!uploadResponse.ok) {
          throw new QQBotApiError(
            `QQ Bot 文件分片上传失败：HTTP ${uploadResponse.status}`,
            uploadResponse.status,
            `${basePath}/upload_prepare`,
            await uploadResponse.text(),
          );
        }

        await this.request(
          `${basePath}/upload_part_finish`,
          "POST",
          {
            upload_id: prepared.upload_id,
            part_index: part.index,
            block_size: String(bytesRead),
            md5: createHash("md5").update(data).digest("hex"),
          },
          signal,
        );
        offset += bytesRead;
      }

      if (offset !== fileStat.size) throw new Error("QQ Bot 分片信息与文件大小不一致");
      const uploaded = await this.request<QQBotFileUploadResponse>(
        `${basePath}/files`,
        "POST",
        { file_type: fileType, srv_send_msg: false, file_name: fileName, upload_id: prepared.upload_id },
        signal,
      );
      if (!uploaded.file_info) throw new Error("QQ Bot 文件上传响应缺少 file_info");

      const messageBody: Record<string, unknown> = { msg_type: 7, media: { file_info: uploaded.file_info } };
      if (target.msgId) {
        messageBody.msg_id = target.msgId;
        messageBody.msg_seq = nextMessageSequence();
      }
      return await this.request<QQBotMessageResponse>(`${basePath}/messages`, "POST", messageBody, signal);
    } finally {
      await file.close();
    }
  }

  async sendImage(target: QQBotReplyTarget, dataUrl: string): Promise<QQBotMessageResponse> {
    const match = /^data:image\/(png|jpe?g|gif|webp);base64,([\da-z+/]+=*)$/i.exec(dataUrl);
    if (!match) throw new Error("QQ Bot 图片必须是受支持格式的 base64 data URL");
    const extension = match[1]!.toLowerCase().replace("jpeg", "jpg");
    const directory = await mkdtemp(join(tmpdir(), "fatfish-qqbot-image-"));
    const fileName = `image.${extension}`;
    const filePath = join(directory, fileName);
    try {
      await writeFile(filePath, Buffer.from(match[2]!, "base64"));
      return await this.sendFile(target, filePath, fileName, undefined, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async sendTyping(target: QQBotReplyTarget): Promise<QQBotMessageResponse> {
    if (target.scope !== "c2c") throw new Error("QQ Bot 仅支持在单聊中设置输入状态");
    const path = `/v2/users/${encodeURIComponent(target.targetId)}/messages`;
    const body: Record<string, unknown> = {
      msg_type: 6,
      input_notify: { input_type: 1, input_second: 60 },
    };
    if (target.msgId) {
      body.msg_id = target.msgId;
      body.msg_seq = nextMessageSequence();
    }
    return await this.request<QQBotMessageResponse>(path, "POST", body);
  }

  private async fetchAccessToken(): Promise<string> {
    const response = await this.fetchWithTimeout(new URL("/app/getAppAccessToken", this.tokenBaseUrl).toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": this.userAgent,
      },
      body: JSON.stringify({ appId: this.credentials.appId, clientSecret: this.credentials.appSecret }),
    });
    const body = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(
        `QQ Bot token 请求失败：HTTP ${response.status}`,
        response.status,
        "/app/getAppAccessToken",
        body,
      );
    }

    const result = parseJson<{ access_token?: string; expires_in?: number }>(body, "/app/getAppAccessToken");
    if (!result.access_token) throw new Error("QQ Bot token 响应缺少 access_token");
    const expiresInMs = (result.expires_in ?? 7200) * 1000;
    const refreshEarlyMs = Math.min(5 * 60_000, expiresInMs / 3);
    this.token = { value: result.access_token, refreshAt: Date.now() + Math.max(0, expiresInMs - refreshEarlyMs) };
    return result.access_token;
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST",
    body?: unknown,
    signal?: AbortSignal,
    retried = false,
  ): Promise<T> {
    throwIfAborted(signal);
    const token = await waitForSignal(this.getAccessToken(), signal);
    const response = await this.fetchWithTimeout(
      new URL(path, this.apiBaseUrl).toString(),
      {
        method,
        headers: {
          Authorization: `QQBot ${token}`,
          "Content-Type": "application/json",
          "User-Agent": this.userAgent,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      signal,
    );
    const responseBody = await response.text();
    if (response.status === 401 && !retried) {
      this.clearAccessToken();
      return await this.request<T>(path, method, body, signal, true);
    }
    if (!response.ok)
      throw new QQBotApiError(
        `QQ Bot API 请求失败：${method} ${path} HTTP ${response.status}`,
        response.status,
        path,
        responseBody,
      );
    return parseJson<T>(responseBody, path);
  }

  private async fetchWithTimeout(input: string | URL, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    throwIfAborted(signal);
    throwIfAborted(this.signal);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    const signals = [controller.signal];
    if (signal) signals.push(signal);
    if (this.signal) signals.push(this.signal);
    try {
      return await this.fetcher(input, { ...init, signal: AbortSignal.any(signals) });
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function calculateFileChecksums(
  file: Awaited<ReturnType<typeof open>>,
  expectedSize: number,
  signal?: AbortSignal,
) {
  const md5 = createHash("md5");
  const sha1 = createHash("sha1");
  const md5_10m = createHash("md5");
  let offset = 0;

  while (offset < expectedSize) {
    throwIfAborted(signal);
    const length = Math.min(HASH_CHUNK_SIZE, expectedSize - offset);
    const chunk = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(chunk, 0, length, offset);
    if (bytesRead !== length) throw new Error("QQ Bot 发送文件时文件内容发生变化");
    md5.update(chunk);
    sha1.update(chunk);
    const prefixLength = Math.min(bytesRead, MD5_10M_SIZE - offset);
    if (prefixLength > 0) md5_10m.update(chunk.subarray(0, prefixLength));
    offset += bytesRead;
  }

  if (offset !== expectedSize) throw new Error("QQ Bot 发送文件时文件内容发生变化");
  return { md5: md5.digest("hex"), sha1: sha1.digest("hex"), md5_10m: md5_10m.digest("hex") };
}

function validateUploadParts(response: QQBotUploadPrepareResponse, fileSize: number) {
  const defaultBlockSize = Number(response.block_size);
  if (!Number.isSafeInteger(defaultBlockSize) || defaultBlockSize <= 0)
    throw new Error("QQ Bot 分片预上传响应包含无效 block_size");
  if (!Array.isArray(response.parts)) throw new Error("QQ Bot 分片预上传响应缺少 parts");

  const parts = [...response.parts].sort((left, right) => left.index - right.index);
  let totalSize = 0;
  const validated: Array<{ index: number; url: string; size: number }> = [];
  const firstIndex = parts[0]?.index;
  if (parts.length > 0 && firstIndex !== 0 && firstIndex !== 1) throw new Error("QQ Bot 分片预上传响应包含无效 parts");
  for (const [position, part] of parts.entries()) {
    if (
      !Number.isSafeInteger(part.index) ||
      part.index !== (firstIndex ?? 0) + position ||
      typeof part.presigned_url !== "string" ||
      part.presigned_url.length === 0
    )
      throw new Error("QQ Bot 分片预上传响应包含无效 parts");
    const size =
      part.block_size === undefined ? Math.min(defaultBlockSize, fileSize - totalSize) : Number(part.block_size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("QQ Bot 分片预上传响应包含无效分片大小");
    validated.push({ index: part.index, url: part.presigned_url, size });
    totalSize += size;
  }
  if (totalSize !== fileSize) throw new Error("QQ Bot 分片信息与文件大小不一致");
  return validated;
}

function throwIfAborted(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

function waitForSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function parseJson<T>(body: string, path: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`QQ Bot API ${path} 返回了无效 JSON`);
  }
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, "");
}

function nextMessageSequence() {
  return (Date.now() ^ Math.floor(Math.random() * 65_536)) & 0xffff;
}
