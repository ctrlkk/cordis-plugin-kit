import { createHash, createHmac, randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { crc32 } from "node:zlib";
import { z } from "zod";

export const MAX_REFERENCE_IMAGES = 10;
export const MAX_REFERENCE_IMAGE_MIB = 20;
const MAX_REFERENCE_IMAGE_BYTES = MAX_REFERENCE_IMAGE_MIB * 1024 * 1024;

export interface ReferenceImage {
  file: Blob;
  name: string;
  extension: string;
}

export interface UploadedReferenceImage {
  uri: string;
  name: string;
  width: number;
  height: number;
  format: string;
}

function imageExtension(header: Buffer, filename: string): string | undefined {
  if (header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return extname(filename).toLowerCase() === ".apng" ? ".apng" : ".png";
  }
  if (header.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return ".jpeg";
  if (header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP") return ".webp";
  return undefined;
}

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

export async function loadReferenceImages(
  root: string,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<ReferenceImage[]> {
  if (paths.length === 0) return [];
  if (paths.length > MAX_REFERENCE_IMAGES) throw new Error(`最多可上传 ${MAX_REFERENCE_IMAGES} 张参考图`);

  const configuredRoot = resolve(root);
  const workspace = await realpath(configuredRoot);
  return Promise.all(
    paths.map(async (path, index) => {
      const label = `第 ${index + 1} 张参考图`;
      signal.throwIfAborted();
      const requested = resolve(configuredRoot, path);
      if (!isWithin(configuredRoot, requested) && !isWithin(workspace, requested)) {
        throw new Error(`${label}须位于 Agent 工作区内`);
      }
      const target = await realpath(requested).catch(() => {
        throw new Error(`${label}不存在或无法访问`);
      });
      if (!isWithin(workspace, target)) {
        throw new Error(`${label}须位于 Agent 工作区内`);
      }
      if (!(await stat(target)).isFile()) throw new Error(`${label}不是普通文件`);

      const file = await openAsBlob(target);
      if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
        throw new Error(`${label}超过 ${MAX_REFERENCE_IMAGE_MIB} MiB`);
      }
      const filename = basename(path);
      const header = Buffer.from(await file.slice(0, 12).arrayBuffer());
      signal.throwIfAborted();
      const extension = imageExtension(header, filename);
      if (!extension) throw new Error(`${label}格式不受支持，请使用 PNG、APNG、JPEG 或 WebP`);

      const stem = basename(filename, extname(filename))
        .replace(/[\r\n"]/g, "_")
        .slice(0, 100)
        .toWellFormed();
      return { file, name: `${stem || "reference"}${extension}`, extension };
    }),
  );
}

interface UploadRequest {
  origin: string;
  params: URLSearchParams;
  headers: Record<string, string>;
  signal: AbortSignal;
}

const temporaryCredentials = z.object({
  access_key: z.string().min(1),
  secret_key: z.string().min(1),
  session_token: z.string().min(1),
});

const prepareSchema = z.object({
  code: z.union([z.literal(0), z.literal("0")]),
  data: z.object({ service_id: z.string().min(1), upload_auth_token: temporaryCredentials }),
});

const accountSchema = z.object({ data: z.object({ user_id_str: z.string().regex(/^\d+$/) }) });

const addressSchema = z.object({
  Result: z.object({
    UploadAddress: z.object({
      // 网页返回上传对象、目标主机以及提交时使用的原始 SessionKey。
      StoreInfos: z
        .tuple([
          z.object({
            StoreUri: z.string().regex(/^tos-[a-z0-9-]+\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/),
            Auth: z.string().min(1),
          }),
        ])
        .rest(z.unknown()),
      UploadHosts: z.tuple([z.string().regex(/^tos-[a-z0-9-]+\.snssdk\.com$/)]).rest(z.unknown()),
      UploadHeader: z.record(z.string(), z.string()).nullish(),
      SessionKey: z.string().min(1),
    }),
  }),
});

const storageSchema = z.object({ code: z.union([z.literal(2000), z.literal("2000")]) });

const commitSchema = z.object({
  Result: z.object({
    PluginResult: z
      .tuple([
        z.object({
          ImageUri: z.string().min(1),
          ImageWidth: z.number().int().positive(),
          ImageHeight: z.number().int().positive(),
          ImageFormat: z.string().min(1),
        }),
      ])
      .rest(z.unknown()),
  }),
});

async function uploadJson<T>(
  stage: string,
  url: URL,
  init: RequestInit,
  signal: AbortSignal,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await fetch(url, { ...init, redirect: "error", signal });
  if (!response.ok) throw new Error(`${stage}失败（HTTP ${response.status}）`);

  const payload: unknown = await response.json().catch(() => undefined);
  signal.throwIfAborted();
  const result = schema.safeParse(payload);
  if (!result.success) throw new Error(`${stage}失败：豆包未返回有效数据`);
  return result.data;
}

function imagexUrl(origin: string, action: string, serviceId: string): URL {
  const url = new URL("/top/v1", origin);
  url.search = new URLSearchParams({ Action: action, Version: "2018-08-01", ServiceId: serviceId }).toString();
  return url;
}

function encodeQuery(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

// ImageX 校验以 prepare_upload 发放的临时凭证签名的请求。
function signImagex(
  url: URL,
  method: "GET" | "POST",
  body: string,
  credentials: z.infer<typeof temporaryCredentials>,
): Record<string, string> {
  const date = new Date().toISOString().replace(/[-:]|\.\d{3}(?=Z)/g, "");
  const day = date.slice(0, 8);
  const region = "cn-north-1";
  const service = "imagex";
  const algorithm = "AWS4-HMAC-SHA256";
  const scope = `${day}/${region}/${service}/aws4_request`;
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
  const payloadHash = hash(body);
  const headers: Record<string, string> = { "x-amz-date": date, "x-amz-security-token": credentials.session_token };
  if (method === "POST") headers["x-amz-content-sha256"] = payloadHash;

  const canonicalHeaders = Object.entries(headers)
    .map(([key, value]) => `${key}:${value.trim()}\n`)
    .sort()
    .join("");
  const signed = Object.keys(headers).sort().join(";");
  const params = new URLSearchParams(url.search);
  params.sort();
  const query = [...params].map(([key, value]) => `${encodeQuery(key)}=${encodeQuery(value)}`).join("&");
  const canonical = [method, url.pathname, query, canonicalHeaders, signed, payloadHash].join("\n");
  const toSign = [algorithm, date, scope, hash(canonical)].join("\n");
  const dateKey = hmac(`AWS4${credentials.secret_key}`, day);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = hmac(signingKey, toSign).toString("hex");
  headers.Authorization = `${algorithm} Credential=${credentials.access_key}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return headers;
}

export async function uploadReferenceImages(
  images: readonly ReferenceImage[],
  request: UploadRequest,
): Promise<UploadedReferenceImage[]> {
  if (images.length === 0) return [];

  const { origin, params, headers, signal } = request;
  const [prepared, account] = await Promise.all([
    uploadJson(
      "初始化参考图上传",
      new URL(`/alice/resource/prepare_upload?${params}`, origin),
      { method: "POST", headers, body: JSON.stringify({ tenant_id: "5", scene_id: "5", resource_type: 2 }) },
      signal,
      prepareSchema,
    ),
    uploadJson(
      "读取参考图上传账号",
      new URL(`/passport/account/info/v2/?${params}`, origin),
      { headers },
      signal,
      accountSchema,
    ),
  ]);
  const { service_id: serviceId, upload_auth_token: credentials } = prepared.data;

  const uploaded: UploadedReferenceImage[] = [];
  for (const image of images) {
    signal.throwIfAborted();
    const label = `第 ${uploaded.length + 1} 张参考图`;
    const bytes = Buffer.from(await image.file.arrayBuffer());
    const apply = imagexUrl(origin, "ApplyImageUpload", serviceId);
    apply.searchParams.set("NeedFallback", "true");
    apply.searchParams.set("FileSize", String(bytes.length));
    apply.searchParams.set("FileExtension", image.extension);
    apply.searchParams.set("s", randomUUID().replaceAll("-", "").slice(0, 11));
    const {
      Result: { UploadAddress: address },
    } = await uploadJson(
      `申请${label}上传地址`,
      apply,
      { headers: { ...headers, ...signImagex(apply, "GET", "", credentials) } },
      signal,
      addressSchema,
    );

    const [{ StoreUri: storeUri, Auth: storageAuth }] = address.StoreInfos;
    const segments = storeUri.split("/");
    if (segments.some((segment) => segment === "." || segment === "..")) throw new Error(`${label}上传地址无效`);
    const storage = new URL(
      `/upload/v1/${segments.map(encodeURIComponent).join("/")}`,
      `https://${address.UploadHosts[0]}`,
    );
    const storageHeaders = new Headers(address.UploadHeader ?? undefined);
    storageHeaders.delete("cookie");
    storageHeaders.delete("host");
    storageHeaders.set("Authorization", storageAuth);
    storageHeaders.set("Origin", origin);
    storageHeaders.set("Content-Type", "application/octet-stream");
    storageHeaders.set("Content-CRC32", crc32(bytes).toString(16).padStart(8, "0"));
    storageHeaders.set("Content-Disposition", `attachment; filename="${encodeURIComponent(image.name)}"`);
    storageHeaders.set("X-Storage-U", account.data.user_id_str);
    await uploadJson(
      `上传${label}`,
      storage,
      { method: "POST", headers: storageHeaders, body: bytes },
      signal,
      storageSchema,
    );

    const commit = imagexUrl(origin, "CommitImageUpload", serviceId);
    const body = JSON.stringify({ SessionKey: address.SessionKey });
    const result = await uploadJson(
      `提交${label}`,
      commit,
      { method: "POST", headers: { ...headers, ...signImagex(commit, "POST", body, credentials) }, body },
      signal,
      commitSchema,
    );
    const [info] = result.Result.PluginResult;
    uploaded.push({
      uri: info.ImageUri,
      name: image.name,
      width: info.ImageWidth,
      height: info.ImageHeight,
      format: info.ImageFormat,
    });
  }
  return uploaded;
}
