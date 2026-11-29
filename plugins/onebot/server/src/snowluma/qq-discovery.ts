import { execFile } from "node:child_process";
import { constants, type Dirent } from "node:fs";
import { access, readdir, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

const REGISTRY_KEYS = [
  "HKCU\\SOFTWARE\\Tencent\\QQNT",
  "HKLM\\SOFTWARE\\Tencent\\QQNT",
  "HKCU\\SOFTWARE\\WOW6432Node\\Tencent\\QQNT",
  "HKLM\\SOFTWARE\\WOW6432Node\\Tencent\\QQNT",
  ...["HKCU", "HKLM"].flatMap((hive) =>
    ["SOFTWARE", "SOFTWARE\\WOW6432Node"].flatMap((software) =>
      ["QQNT", "QQ"].map((name) => `${hive}\\${software}\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`),
    ),
  ),
];

function errorCode(error: unknown): unknown {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function unavailable(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(String(errorCode(error)));
}

// 不探测 UNC 路径，包括注册表提供的路径。
function localWindowsPath(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value) && !/[\p{Cc}"<>|?*]/u.test(value) && !value.slice(2).includes(":");
}

function environment(name: string): string | undefined {
  const key = Object.keys(process.env).find((key) => key.toLowerCase() === name.toLowerCase());
  return key ? process.env[key] : undefined;
}

function expandWindowsEnvironment(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, name: string) => environment(name) ?? match);
}

async function verifyExecutable(
  candidate: string,
  windows: boolean,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  try {
    const resolved = await realpath(candidate);
    signal?.throwIfAborted();
    if (
      windows
        ? !localWindowsPath(resolved) || win32.extname(resolved).toLowerCase() !== ".exe"
        : !posix.isAbsolute(resolved)
    ) {
      return undefined;
    }
    const info = await stat(resolved);
    signal?.throwIfAborted();
    if (!info.isFile()) return undefined;
    await access(resolved, windows ? constants.R_OK : constants.X_OK);
    signal?.throwIfAborted();
    return resolved;
  } catch (error) {
    signal?.throwIfAborted();
    if (!unavailable(error)) throw error;
    return undefined;
  }
}

async function queryRegistry(key: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const systemRoot = environment("SystemRoot") ?? "C:\\Windows";
  const executable = win32.join(localWindowsPath(systemRoot) ? systemRoot : "C:\\Windows", "System32", "reg.exe");
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ["query", key],
      {
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        timeout: 2_000,
        maxBuffer: 256 * 1024,
        ...(signal ? { signal } : {}),
      },
      (error, stdout) => {
        if (signal?.aborted) {
          reject(signal.reason);
        } else if (!error) {
          resolve(stdout);
        } else if (unavailable(error) || errorCode(error) === 1 || (error.killed && error.signal === "SIGTERM")) {
          // 注册表项不存在、不可访问或可选辅助进程超时时，允许回退到目录查找。
          resolve("");
        } else {
          // 错误中绝不包含注册表输出或可能带有该输出的子进程错误。
          reject(new Error("读取 QQ 安装信息失败"));
        }
      },
    );
  });
}

/** 只提取字面量形式的可执行文件路径，不执行卸载命令。 */
function executableToken(value: string, icon: boolean): string | undefined {
  const match = value.startsWith('"')
    ? /^"([^"\r\n]+\.exe)"(.*)$/i.exec(value)
    : /^(.+?\.exe)(?=\s|,|$)(.*)$/i.exec(value);
  if (!match) return undefined;
  if (icon && !/^\s*(?:,\s*-?\d+)?\s*$/.test(match[2]!)) return undefined;
  if (!icon && match[2] && !/^\s/.test(match[2])) return undefined;
  const executable = match[1]!;
  return localWindowsPath(executable) ? win32.normalize(executable) : undefined;
}

function registryRoots(output: string): string[] {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(Install|InstallLocation|UninstallString|DisplayIcon)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i.exec(
      line,
    );
    if (match) values.set(match[1]!.toLowerCase(), expandWindowsEnvironment(match[2]!));
  }
  const roots: string[] = [];
  for (const name of ["install", "installlocation", "displayicon", "uninstallstring"]) {
    const value = values.get(name);
    if (!value || /\p{Cc}/u.test(value) || /%[^%]+%/.test(value)) continue;
    if (name === "install" || name === "installlocation") {
      const path = value.replace(/^"([^"\r\n]+)"$/, "$1");
      if (!localWindowsPath(path)) continue;
      if (win32.extname(path).toLowerCase() === ".exe") {
        if (win32.basename(path).toLowerCase() === "qq.exe") roots.push(win32.dirname(path));
      } else {
        roots.push(win32.normalize(path));
      }
    } else {
      const executable = executableToken(value, name === "displayicon");
      if (!executable) continue;
      const basename = win32.basename(executable).toLowerCase();
      if (
        basename === "qq.exe" ||
        (name === "uninstallstring" && /^(?:uninstall|unins\d*|qquninst(?:all)?)\.exe$/.test(basename))
      ) {
        roots.push(win32.dirname(executable));
      }
    }
  }
  return roots;
}

async function findWindows(signal?: AbortSignal): Promise<string | undefined> {
  const visited = new Set<string>();
  async function inspectVersions(root: string): Promise<string | undefined> {
    signal?.throwIfAborted();
    let entries: Dirent[];
    try {
      entries = await readdir(root, { withFileTypes: true });
      signal?.throwIfAborted();
    } catch (error) {
      signal?.throwIfAborted();
      if (!unavailable(error)) throw error;
      return undefined;
    }
    const versions = entries.filter(
      (entry) => entry.isDirectory() && /^\d+(?:\.\d+)*(?:[-_][a-z\d.-]+)?$/i.test(entry.name),
    );
    versions.sort((a, b) => b.name.localeCompare(a.name, "en", { numeric: true }));
    for (const entry of versions) {
      const found = await verifyExecutable(win32.join(root, entry.name, "QQ.exe"), true, signal);
      if (found) return found;
    }
    return undefined;
  }

  async function inspectRoot(root: string): Promise<string | undefined> {
    signal?.throwIfAborted();
    if (!localWindowsPath(root)) return undefined;
    const key = win32.normalize(root).toLowerCase();
    if (visited.has(key)) return undefined;
    visited.add(key);
    const direct = await verifyExecutable(win32.join(root, "QQ.exe"), true, signal);
    if (direct) return direct;
    // 仅检查有限的 QQNT 目录布局：<root>/<version> 和 <root>/versions/<version>。
    // 不递归遍历目录，也不查找无关安装目录或用户配置文件。
    return (await inspectVersions(root)) ?? (await inspectVersions(win32.join(root, "versions")));
  }

  for (const key of REGISTRY_KEYS) {
    const output = await queryRegistry(key, signal);
    for (const root of registryRoots(output)) {
      const found = await inspectRoot(root);
      if (found) return found;
    }
  }

  const programFiles = [
    environment("ProgramFiles") ?? "C:\\Program Files",
    environment("ProgramFiles(x86)") ?? "C:\\Program Files (x86)",
  ];
  const roots = programFiles.flatMap((root) =>
    ["Tencent\\QQNT", "Tencent\\QQ", "QQNT", "QQ"].map((name) => win32.join(root, name)),
  );
  const local = environment("LOCALAPPDATA");
  if (local) {
    roots.push(
      ...[
        "Tencent\\QQNT",
        "Tencent\\QQ",
        "QQNT",
        "QQ",
        "Programs\\Tencent\\QQNT",
        "Programs\\Tencent\\QQ",
        "Programs\\QQNT",
        "Programs\\QQ",
      ].map((name) => win32.join(local, name)),
    );
  }
  for (const root of roots) {
    const found = await inspectRoot(root);
    if (found) return found;
  }
  return undefined;
}

/** 只读查找：不会启动 QQ，也不会执行卸载命令。 */
export async function findQQExecutable(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  let found: string | undefined;
  if (process.platform === "win32") {
    found = await findWindows(signal);
  } else if (process.platform === "linux") {
    const candidates = new Set(["/opt/QQ/qq", "/opt/qq/qq", "/usr/bin/qq"]);
    for (const directory of (process.env.PATH ?? "").split(":")) {
      // PATH 中的空条目不会导致隐式搜索当前工作目录。
      if (directory) candidates.add(posix.resolve(directory, "qq"));
    }
    for (const candidate of candidates) {
      found = await verifyExecutable(candidate, false, signal);
      if (found) break;
    }
  } else {
    throw new Error("QQ 自动查找仅支持 Windows 和 Linux");
  }
  signal?.throwIfAborted();
  if (!found) throw new Error("未找到 QQ 可执行文件，请先安装官方 QQ 客户端后重试");
  return found;
}
