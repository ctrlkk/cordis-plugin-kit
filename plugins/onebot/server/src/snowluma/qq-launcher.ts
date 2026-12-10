import { type ChildProcess, execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

export type QQLaunch = {
  /** 启动结果仅供诊断；选择目标时应使用 getOwnedPids()，不能只依据此 PID。 */
  pid: number;
  /** 仅包含当前存活且可确认归属的候选进程；选择前需与 QQ 进程列表取交集。 */
  getOwnedPids(): Promise<ReadonlySet<number>>;
  /** 仅停止跟踪。QQ 始终由用户负责，即使操作取消或失败也不会代为结束。 */
  dispose(): void;
};

type ProcessIdentity = { pid: number; parent: number; born: number; identity: string };
type ProcessTable = { pids: Set<number>; rows: Map<number, ProcessIdentity>; clock: number };

const pollInterval = 200;
const helperOptions = {
  encoding: "utf8",
  shell: false,
  windowsHide: true,
  timeout: 5_000,
  maxBuffer: 8 * 1024 * 1024,
} as const;
// 不读取 CommandLine：QQ 或辅助进程的参数可能包含凭据。
const windowsProcessQuery = [
  "$ErrorActionPreference = 'Stop';",
  "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,",
  "@{Name='Created';Expression={if ($_.CreationDate) {$_.CreationDate.ToUniversalTime().ToString('o')}}})",
  "| ConvertTo-Json -Compress",
].join(" ");

function runHelper(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, helperOptions, (error, stdout) => {
      if (error) reject(new Error("无法读取 QQ 启动归属所需的系统进程信息", { cause: error }));
      else resolve(stdout);
    });
  });
}

function validPid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function readWindowsTable(): Promise<ProcessTable> {
  const output = await runHelper("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsProcessQuery]);
  const parsed: unknown = JSON.parse(output.replace(/^\uFEFF/, ""));
  const entries: unknown[] = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
  const pids = new Set<number>();
  const rows = new Map<number, ProcessIdentity>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") throw new Error("系统进程表格式无效");
    const row = entry as Record<string, unknown>;
    if (!validPid(row.ProcessId)) continue; // Windows also reports PID 0.
    pids.add(row.ProcessId);
    const born = typeof row.Created === "string" ? Date.parse(row.Created) : NaN;
    if (
      Number.isFinite(born) &&
      typeof row.ParentProcessId === "number" &&
      Number.isSafeInteger(row.ParentProcessId) &&
      row.ParentProcessId >= 0
    ) {
      // 保留完整时间戳（包括亚毫秒精度），用于检测 PID 是否被复用。
      rows.set(row.ProcessId, {
        pid: row.ProcessId,
        parent: row.ParentProcessId,
        born,
        identity: row.Created as string,
      });
    }
  }
  return { pids, rows, clock: Date.now() };
}

async function readLinuxTable(ticks: number): Promise<ProcessTable> {
  const pids = new Set(
    (await readdir("/proc"))
      .filter((name) => /^[1-9]\d*$/.test(name))
      .map(Number)
      .filter(validPid),
  );
  const rows = new Map<number, ProcessIdentity>();
  const ids = [...pids];
  // 限制并发读取数量；/proc 中可能包含大量无关进程。
  for (let offset = 0; offset < ids.length; offset += 32) {
    await Promise.all(
      ids.slice(offset, offset + 32).map(async (pid) => {
        let text: string;
        try {
          text = await readFile(`/proc/${pid}/stat`, "utf8");
        } catch (error) {
          // 即使进程不可读或已消失，也将其 PID 保留在启动前排除集合中。
          if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
          throw error;
        }
        // comm 可能包含空格、换行和括号；这里不会读取 cmdline。
        const fields = text
          .slice(text.lastIndexOf(")") + 1)
          .trim()
          .split(/\s+/);
        const parent = Number(fields[1]);
        const born = Number(fields[19]); // /proc/<pid>/stat field 22: starttime, in clock ticks.
        if (Number.isSafeInteger(parent) && parent >= 0 && Number.isSafeInteger(born) && born > 0) {
          rows.set(pid, { pid, parent, born, identity: String(born) });
        }
      }),
    );
  }
  const uptime = Number((await readFile("/proc/uptime", "utf8")).trim().split(/\s+/)[0]);
  if (!Number.isFinite(uptime) || uptime <= 0) throw new Error("无法读取系统进程时钟");
  return { pids, rows, clock: Math.floor(uptime * ticks) };
}

/** 仅启动明确配置的 QQ；不查找、不登录、不注入，也不结束进程。 */
export async function launchQQ(options: {
  executable: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}): Promise<QQLaunch> {
  const { executable, signal, env } = options;
  signal?.throwIfAborted();
  const platform = process.platform;
  if (platform !== "win32" && platform !== "linux") throw new Error("启动 QQ 仅支持 Windows 和 Linux");
  const paths = platform === "win32" ? win32 : posix;
  const absolute =
    platform === "win32"
      ? /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/i.test(executable)
      : paths.isAbsolute(executable);
  if (
    !absolute ||
    executable.includes("\0") ||
    (platform === "win32" && paths.extname(executable).toLowerCase() !== ".exe")
  ) {
    throw new Error("请显式配置 QQ 可执行文件的绝对路径（Windows 必须是 .exe）");
  }
  if (!(await stat(executable)).isFile()) throw new Error("QQ 可执行文件路径必须指向文件");
  await access(executable, platform === "linux" ? constants.X_OK : constants.R_OK);
  signal?.throwIfAborted();
  let ticks = 0;
  if (platform === "linux") {
    ticks = Number((await runHelper("getconf", ["CLK_TCK"])).trim());
    if (!Number.isSafeInteger(ticks) || ticks <= 0) throw new Error("无法读取系统进程时钟频率");
  }
  const readTable = () => (platform === "win32" ? readWindowsTable() : readLinuxTable(ticks));
  const before = await readTable();
  signal?.throwIfAborted();
  if (!before.pids.has(process.pid)) throw new Error("无法获得完整的启动前系统进程快照");

  // 不传入 signal，避免 Node 在取消时结束 QQ；不调用 shell，也不传递登录参数。
  const child = spawn(executable, [], {
    cwd: paths.dirname(executable),
    env,
    stdio: "ignore",
    shell: false,
    detached: true,
    windowsHide: false,
  });
  let disposed = false;
  let rootExited = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const owned = new Map<number, ProcessIdentity>();
  const onExit = () => {
    rootExited = true;
    if (child.pid !== undefined) owned.delete(child.pid);
  };
  child.once("exit", onExit);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (timer !== undefined) clearInterval(timer);
    signal?.removeEventListener("abort", onAbort);
    child.removeListener("exit", onExit);
    owned.clear();
  };
  const onAbort = () => {
    dispose();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await waitForSpawn(child, signal);
    signal?.throwIfAborted();
    const pid = child.pid;
    if (!validPid(pid)) throw new Error("QQ 启动未返回有效 PID");

    let pending: Promise<ReadonlySet<number>> | undefined;
    let initialized = false;
    const refresh = (): Promise<ReadonlySet<number>> => {
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (disposed) return Promise.resolve(new Set());
      if (pending) return pending;
      pending = (async () => {
        const table = await readTable();
        signal?.throwIfAborted();
        if (disposed) return new Set<number>();
        if (!initialized) {
          initialized = true;
          const root = table.rows.get(pid);
          // 若启动器退出前未能识别其身份，就无法证明进程归属。
          if (
            !rootExited &&
            root &&
            root.parent === process.pid &&
            !before.pids.has(pid) &&
            root.born >= before.clock &&
            root.born <= table.clock
          ) {
            owned.set(pid, root);
          }
        }
        // 进程身份（而非单独的 PID）可用于追踪父子关系变更；缺失或已复用的身份会被丢弃。
        for (const [id, identity] of owned) {
          if (table.rows.get(id)?.identity !== identity.identity) owned.delete(id);
        }
        let changed: boolean;
        do {
          changed = false;
          for (const row of table.rows.values()) {
            if (owned.has(row.pid) || before.pids.has(row.pid)) continue;
            const parent = owned.get(row.parent);
            if (parent !== undefined && row.born >= parent.born && row.born <= table.clock) {
              owned.set(row.pid, row);
              changed = true;
            }
          }
        } while (changed);
        return new Set(owned.keys());
      })().finally(() => {
        pending = undefined;
      });
      return pending;
    };
    await refresh();
    signal?.throwIfAborted();
    // 尽早轮询以捕获短暂存在的启动器；查询会与调用方的刷新操作串行执行。
    timer = setInterval(() => {
      void refresh().catch(() => {});
    }, pollInterval);
    timer.unref();
    return { pid, getOwnedPids: refresh, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/**
 * 排除已知的 Electron 子进程角色。此检查不能证明任意 PID 都属于 QQ；
 * 调用方还必须检查 QQ 进程列表及进程归属，或确认用户明确选择了该 PID。
 * 只读取此 PID 的命令行，且绝不向外传递可能包含敏感内容的系统错误。
 */
export async function isQQMainProcess(pid: number, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  if (!validPid(pid)) throw new Error("QQ 进程 PID 必须是正整数");
  const platform = process.platform;
  let argv: string[];
  if (platform === "linux") {
    let commandLine: string;
    try {
      commandLine = await readFile(`/proc/${pid}/cmdline`, { encoding: "utf8", ...(signal ? { signal } : {}) });
    } catch (error) {
      signal?.throwIfAborted();
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "ESRCH") return false;
      throw new Error("无法读取指定 QQ 进程的命令行，无法确认主进程角色");
    }
    signal?.throwIfAborted();
    argv = commandLine.split("\0");
  } else if (platform === "win32") {
    let output: string;
    try {
      // pid 已验证为整数；固定查询中不会包含路径、凭据或任意字符串，
      // 也绝不枚举其他进程的命令行。
      const query =
        "$ErrorActionPreference = 'Stop'; " +
        `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' ` +
        "| Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
      output = await new Promise<string>((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", query],
          {
            ...helperOptions,
            ...(signal ? { signal } : {}),
          },
          (error, stdout) => {
            // 与进程表辅助查询不同，此查询的错误中可能包含秘密信息。
            if (error) reject(new Error("无法读取指定 QQ 进程的命令行，无法确认主进程角色"));
            else resolve(stdout);
          },
        );
      });
    } catch {
      signal?.throwIfAborted();
      throw new Error("无法读取指定 QQ 进程的命令行，无法确认主进程角色");
    }
    signal?.throwIfAborted();
    let entry: unknown;
    try {
      entry = output.trim() ? (JSON.parse(output.replace(/^\uFEFF/, "")) as unknown) : null;
    } catch {
      // JSON.parse 错误可能引用命令行内容，因此不要附加错误消息或 cause。
      throw new Error("指定 QQ 进程的角色查询结果无效");
    }
    if (entry === null || (Array.isArray(entry) && entry.length === 0)) return false;
    if (Array.isArray(entry) && entry.length === 1) entry = entry[0];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("指定 QQ 进程的角色查询结果无效");
    const row = entry as Record<string, unknown>;
    if (row.ProcessId !== pid) throw new Error("指定 QQ 进程的角色查询结果无效");
    // 即使 PID 存在，CIM 在访问被拒绝时也会将 CommandLine 返回为 null。
    if (typeof row.CommandLine !== "string") throw new Error("无法读取指定 QQ 进程的命令行，无法确认主进程角色");
    const parsed = splitWindowsCommandLine(row.CommandLine);
    if (!parsed) throw new Error("无法解析指定 QQ 进程的角色参数");
    argv = parsed;
  } else {
    throw new Error("检查 QQ 进程角色仅支持 Windows 和 Linux");
  }
  if (!argv[0]?.trim()) return false;
  return !argv.some(
    (arg) => /^--(?:type|process-type|utility-sub-type)(?:=|$)/i.test(arg) || /crashpad[-_]handler/i.test(arg),
  );
}

/** 按 Windows 规则解析引号和反斜杠，包括带引号或部分带引号的参数。 */
function splitWindowsCommandLine(value: string): string[] | undefined {
  const argv: string[] = [];
  let index = 0;
  while (index < value.length) {
    while (/\s/.test(value[index] ?? "") && index < value.length) index += 1;
    if (index === value.length) break;
    let arg = "";
    let quoted = false;
    while (index < value.length) {
      let slashes = 0;
      while (value[index] === "\\") {
        slashes += 1;
        index += 1;
      }
      if (value[index] === '"') {
        arg += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2) {
          arg += '"';
          index += 1;
        } else if (quoted && value[index + 1] === '"') {
          arg += '"';
          index += 2;
        } else {
          quoted = !quoted;
          index += 1;
        }
      } else {
        arg += "\\".repeat(slashes);
        if (index === value.length || (!quoted && /\s/.test(value[index]!))) break;
        arg += value[index];
        index += 1;
      }
    }
    if (quoted) return undefined;
    argv.push(arg);
  }
  return argv;
}

function waitForSpawn(child: ChildProcess, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      child.removeListener("spawn", onSpawn);
      child.removeListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onSpawn = () => {
      child.unref();
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      signal?.removeEventListener("abort", onAbort);
      // 保留 spawn/error 处理器直到启动结果确定：取消既不能结束 QQ，也不能留下未处理的
      // 子进程错误；若稍后启动成功，仍须对其调用 unref()。
      reject(signal?.reason);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
