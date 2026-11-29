import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { SNOWLUMA_PASSWORD_ENV } from "./defaults.ts";

const RECORD_NAME = "cordis-webui-credentials.json";
const MIN_PASSWORD_LENGTH = 8;

type Credentials = { password: string; commit(): Promise<void> };
type UpstreamCredentials = { passwordHash: string; passwordSalt: string };

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function validPassword(password: unknown): password is string {
  return typeof password === "string" && password.length >= MIN_PASSWORD_LENGTH;
}

async function readPassword(path: string, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted();
  let content: string;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("凭据文件不安全");
  } catch (error) {
    signal?.throwIfAborted();
    if (hasCode(error, "ENOENT")) return undefined;
    // 不附加底层错误或文件内容，防止凭据出现在错误及日志中。
    throw new Error("无法读取 Cordis SnowLuma WebUI 凭据，请检查文件权限；不会自动重置密码");
  }
  try {
    content = await readFile(path, { encoding: "utf8", ...(signal ? { signal } : {}) });
  } catch {
    signal?.throwIfAborted();
    throw new Error("Cordis SnowLuma WebUI 凭据在读取期间丢失或不可读，请检查权限；不会自动重置密码");
  }
  signal?.throwIfAborted();
  let record: unknown;
  try {
    record = JSON.parse(content);
  } catch {
    throw new Error("Cordis SnowLuma WebUI 凭据记录损坏，不会自动重置密码");
  }
  if (
    typeof record !== "object" ||
    record === null ||
    Array.isArray(record) ||
    !("version" in record) ||
    record.version !== 1 ||
    !("password" in record) ||
    !validPassword(record.password) ||
    Object.keys(record).length !== 2
  ) {
    throw new Error("Cordis SnowLuma WebUI 凭据记录无效，不会自动重置密码");
  }
  return record.password;
}

/** 临时文件与目标位于同一目录；用 `link()` 原子发布且不覆盖，`rename()` 只用于已认证的恢复。 */
async function savePassword(
  runtimeDir: string,
  password: string,
  replace: boolean,
  signal?: AbortSignal,
): Promise<"saved" | "exists"> {
  signal?.throwIfAborted();
  const temporary = join(runtimeDir, `.${RECORD_NAME}.${randomUUID()}.tmp`);
  let created = false;
  let result: "saved" | "exists" = "saved";
  let failed = false;
  let failure: unknown;
  try {
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    signal?.throwIfAborted();
    const handle = await open(temporary, "wx", 0o600);
    created = true;
    try {
      signal?.throwIfAborted();
      await handle.writeFile(JSON.stringify({ version: 1, password }), { encoding: "utf8" });
      await handle.sync();
    } finally {
      await handle.close();
    }
    signal?.throwIfAborted();
    if (replace) {
      await rename(temporary, join(runtimeDir, RECORD_NAME));
      created = false;
    } else {
      try {
        await link(temporary, join(runtimeDir, RECORD_NAME));
      } catch (error) {
        if (hasCode(error, "EEXIST")) result = "exists";
        else throw error;
      }
    }
    if (result === "saved") signal?.throwIfAborted();
  } catch {
    try {
      signal?.throwIfAborted();
    } catch (abortError) {
      failed = true;
      failure = abortError;
    }
    if (!failed) {
      failed = true;
      failure = new Error("无法安全保存 Cordis SnowLuma WebUI 凭据，请检查文件权限；未重置上游密码");
    }
  }
  if (created) {
    try {
      await unlink(temporary);
    } catch (error) {
      if (!hasCode(error, "ENOENT") && !failed) {
        throw new Error("无法清理 Cordis SnowLuma WebUI 临时凭据，请检查文件权限");
      }
    }
  }
  if (failed) throw failure;
  return result;
}

async function directoryNames(path: string, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  try {
    return await readdir(path);
  } catch (error) {
    signal?.throwIfAborted();
    if (hasCode(error, "ENOENT")) return [];
    throw new Error("无法检查 SnowLuma WebUI 凭据恢复状态，请检查目录权限；不会自动重置密码");
  }
}

/** v2.2.1 会重建损坏的认证文件并旋转待修改密码，因此必须在启动前检查。 */
async function readUpstreamCredentials(
  runtimeDir: string,
  signal?: AbortSignal,
): Promise<UpstreamCredentials | undefined> {
  signal?.throwIfAborted();
  const configDir = join(runtimeDir, "config");
  const [runtimeNames, configNames] = await Promise.all([
    directoryNames(runtimeDir, signal),
    directoryNames(configDir, signal),
  ]);
  signal?.throwIfAborted();
  if ([...runtimeNames, ...configNames].some((name) => name.startsWith(".restore-transaction-"))) {
    throw new Error("SnowLuma WebUI 存在未完成的恢复事务，需要人工恢复；不会启动或重置密码");
  }
  let content: string;
  const path = join(configDir, "webui.json");
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("上游凭据文件不安全");
  } catch (error) {
    signal?.throwIfAborted();
    if (hasCode(error, "ENOENT")) {
      if (configNames.some((name) => name === "webui.json.tmp" || name.startsWith("webui.json.bak."))) {
        throw new Error("SnowLuma WebUI 缺少正常凭据文件且存在恢复残留，需要人工恢复；不会自动初始化密码");
      }
      return undefined;
    }
    throw new Error("SnowLuma WebUI 上游凭据不可读或不是普通文件，请检查权限和符号链接；不会启动或重置密码");
  }
  try {
    content = await readFile(path, { encoding: "utf8", ...(signal ? { signal } : {}) });
  } catch {
    signal?.throwIfAborted();
    throw new Error("SnowLuma WebUI 上游凭据在读取期间丢失或不可读；不会启动或重置密码，请检查权限");
  }
  signal?.throwIfAborted();
  let record: unknown;
  try {
    record = JSON.parse(content);
  } catch {
    throw new Error("SnowLuma WebUI 上游凭据损坏，需要人工恢复；不会启动或重置密码");
  }
  if (
    typeof record !== "object" ||
    record === null ||
    Array.isArray(record) ||
    !("passwordHash" in record) ||
    typeof record.passwordHash !== "string" ||
    !/^[a-f\d]{128}$/i.test(record.passwordHash) ||
    !("passwordSalt" in record) ||
    typeof record.passwordSalt !== "string" ||
    !/^[a-f\d]{32}$/i.test(record.passwordSalt) ||
    !("mustChangePassword" in record) ||
    typeof record.mustChangePassword !== "boolean" ||
    !("generatedAt" in record) ||
    typeof record.generatedAt !== "string" ||
    !Number.isFinite(Date.parse(record.generatedAt)) ||
    !("updatedAt" in record) ||
    typeof record.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(record.updatedAt))
  ) {
    throw new Error("SnowLuma WebUI 上游凭据格式无效，需要人工恢复；不会启动或重置密码");
  }
  if (record.mustChangePassword) {
    throw new Error("SnowLuma WebUI 凭据标记 mustChangePassword，需要人工恢复；自动启动会旋转密码，已拒绝启动");
  }
  // 不猜测 TOTP 字段结构，也不忽略损坏字段；当前宿主不能安全接管此类已有凭据。
  if ("totp" in record) {
    throw new Error("SnowLuma WebUI 已有 TOTP 凭据状态，需要人工检查恢复；不会启动或修改上游凭据");
  }
  return { passwordHash: record.passwordHash, passwordSalt: record.passwordSalt };
}

function verifyPassword(password: string, upstream: UpstreamCredentials, override: boolean): void {
  const hash = scryptSync(password, Buffer.from(upstream.passwordSalt, "hex"), 64, { N: 16_384, r: 8, p: 1 });
  if (!timingSafeEqual(hash, Buffer.from(upstream.passwordHash, "hex"))) {
    throw new Error(
      override
        ? `可选恢复环境变量 ${SNOWLUMA_PASSWORD_ENV} 与已有 SnowLuma WebUI 密码不匹配；未启动且未修改本地凭据`
        : `Cordis 保存的密码与已有 SnowLuma WebUI 凭据不匹配；请用可选环境变量 ${SNOWLUMA_PASSWORD_ENV} 提供原密码恢复一次，不会重置密码`,
    );
  }
}

/** 内置 WebUI 凭据只属于宿主；恢复密码必须在 WebUI 认证成功后调用 `commit()` 保存。 */
export async function prepareSnowLumaCredentials(runtimeDir: string, signal?: AbortSignal): Promise<Credentials> {
  signal?.throwIfAborted();
  const override = process.env[SNOWLUMA_PASSWORD_ENV];
  if (override !== undefined && !validPassword(override)) {
    throw new Error(`可选恢复环境变量 ${SNOWLUMA_PASSWORD_ENV} 至少需要 ${MIN_PASSWORD_LENGTH} 个字符`);
  }
  const upstream = await readUpstreamCredentials(runtimeDir, signal);
  if (override !== undefined) {
    if (upstream) verifyPassword(override, upstream, true);
    signal?.throwIfAborted();
    let committed: Promise<void> | undefined;
    return {
      password: override,
      commit: () => {
        if (!committed) committed = savePassword(runtimeDir, override, true, signal).then(() => {});
        return committed;
      },
    };
  }

  const path = join(runtimeDir, RECORD_NAME);
  const existing = await readPassword(path, signal);
  if (existing !== undefined) {
    if (upstream) verifyPassword(existing, upstream, false);
    signal?.throwIfAborted();
    return { password: existing, commit: async () => {} };
  }
  if (upstream) {
    throw new Error(
      `SnowLuma 已有 WebUI 凭据，无法从密码 hash 恢复原密码；请通过可选环境变量 ${SNOWLUMA_PASSWORD_ENV} 提供原密码恢复一次，不会自动重置 QQ 或 SnowLuma 密码`,
    );
  }
  signal?.throwIfAborted();
  const generated = `Cd9!${randomBytes(32).toString("base64url")}`;
  const result = await savePassword(runtimeDir, generated, false, signal);
  if (result === "saved") return { password: generated, commit: async () => {} };
  const published = await readPassword(path, signal);
  if (published === undefined) throw new Error("Cordis SnowLuma WebUI 凭据在并发初始化后丢失；拒绝自动重置密码");
  return { password: published, commit: async () => {} };
}
