import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "@deepseek-ai/cordis";
import { getSnowLumaProcessUin, type SnowLumaApi, type SnowLumaProcess } from "snowluma";
import { SNOWLUMA_LOGIN_TIMEOUT_MS } from "./defaults.ts";
import { isQQMainProcess, type QQLaunch } from "./qq-launcher.ts";

export interface SnowLumaTargetOptions {
  mode: "launch" | "account";
  qqId?: string;
  launch?: Pick<QQLaunch, "getOwnedPids">;
  signal?: AbortSignal;
  logger: Pick<Logger, "warn">;
}

function isUin(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{4,9}$/.test(value);
}

/** 即使启动器或不接受 signal 的加载操作尚未返回，也能及时结束等待。 */
async function abortable<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
      operation(),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** 选择明确授权的目标；只有 launch 模式允许在识别真实登录账号前加载自有 QQ。 */
export async function resolveSnowLumaTarget(
  api: SnowLumaApi,
  options: SnowLumaTargetOptions,
): Promise<{ qqId: string; qqPid: number }> {
  const { logger } = options;
  options.signal?.throwIfAborted();
  if (options.mode !== "launch" && options.mode !== "account") {
    throw new Error("无效的 SnowLuma 目标选择方式");
  }
  if (options.mode !== "launch" || options.qqId !== undefined) {
    if (!isUin(options.qqId)) throw new Error("需要有效的 qq_id");
  }
  if (options.mode === "launch" && !options.launch) throw new Error("launch 方式需要 QQ 启动句柄");

  const timeout = new AbortController();
  const timeoutMessage =
    options.mode === "launch"
      ? "等待本次启动的 QQ 主进程或登录超时；请检查 QQ 安装与登录状态"
      : "等待 SnowLuma QQ 目标或账号登录超时；请检查 QQ 安装、确认目标账号已登录且可识别";
  const timer = setTimeout(() => timeout.abort(new Error(timeoutMessage)), SNOWLUMA_LOGIN_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  const list = () => abortable(() => api.listProcesses(signal), signal);
  const pause = () => delay(500, undefined, { signal });
  const select = (candidates: SnowLumaProcess[]): number => {
    const pid = candidates[0]!.pid;
    if (candidates.length > 1) {
      logger.warn("发现多个匹配的 QQ 主进程，自动选择第一个", {
        event: "snowluma.target.ambiguous",
        pid,
        candidatePids: candidates.map((entry) => entry.pid),
      });
    }
    return pid;
  };

  const mainProcesses = async (processes: SnowLumaProcess[]) => {
    const mains: SnowLumaProcess[] = [];
    for (const entry of processes) {
      const main = await abortable(() => isQQMainProcess(entry.pid, signal), signal);
      signal.throwIfAborted();
      if (main) mains.push(entry);
    }
    return mains;
  };
  const ownedProcesses = async () => {
    const processes = await list();
    const owned = await abortable(() => options.launch!.getOwnedPids(), signal);
    signal.throwIfAborted();
    return await mainProcesses(processes.filter((entry) => owned.has(entry.pid)));
  };
  const verifyOwned = async (pid: number): Promise<SnowLumaProcess> => {
    const processes = await list();
    const owned = await abortable(() => options.launch!.getOwnedPids(), signal);
    const target = processes.find((entry) => entry.pid === pid);
    if (!target || !owned.has(pid) || !(await mainProcesses([target])).length) {
      throw new Error(`QQ 进程 ${pid} 已消失、不再属于本次启动或不再是 QQ 主进程，拒绝继续注入或连接`);
    }
    signal.throwIfAborted();
    if (target.status === "error") throw new Error(`QQ 进程 ${pid} 的 Hook 加载失败，请检查 SnowLuma 日志`);
    return target;
  };

  try {
    if (options.mode === "account") {
      while (true) {
        const candidates = (await list()).filter((entry) => getSnowLumaProcessUin(entry) === options.qqId);
        const matches = await mainProcesses(candidates);
        signal.throwIfAborted();
        if (matches.length) {
          const pid = select(matches);
          // 返回前再次验证身份和角色，绝不把陈旧选择交给连接层注入。
          const target = (await list()).find((entry) => entry.pid === pid);
          if (!target || getSnowLumaProcessUin(target) !== options.qqId || !(await mainProcesses([target])).length) {
            throw new Error("所选 QQ 进程已消失、账号已变化或不再是 QQ 主进程，拒绝继续注入或连接");
          }
          signal.throwIfAborted();
          return { qqId: options.qqId!, qqPid: pid };
        }
        await pause();
      }
    }

    let pid: number;
    while (true) {
      const owned = await ownedProcesses();
      if (owned.length) {
        pid = select(owned);
        break;
      }
      await pause();
    }

    // 再取一次进程及启动归属快照，不能依据首次发现的陈旧 PID 执行注入。
    const target = await verifyOwned(pid);
    if (!target.injected) await abortable(() => api.loadProcess(pid), signal);
    else if (!target.connected) await abortable(() => api.refreshProcess(pid), signal);

    while (true) {
      const current = await verifyOwned(pid);
      // account.uin 只是磁盘缓存，绝不能据此判断本次登录账号或在线状态。
      if (current.status === "online" && current.connected && current.loggedIn && isUin(current.uin)) {
        if (options.qqId !== undefined && current.uin !== options.qqId) {
          throw new Error("本次启动 QQ 实际登录的账号与 qq_id 不一致");
        }
        return { qqId: current.uin, qqPid: pid };
      }
      await pause();
    }
  } catch (error) {
    options.signal?.throwIfAborted();
    timeout.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
