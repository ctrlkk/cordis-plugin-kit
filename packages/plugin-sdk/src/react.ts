import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";

export interface Polled<T> {
  data: T | null;
  setData: Dispatch<SetStateAction<T | null>>;
  error: string;
  /** 正在提交修改；期间暂停轮询，避免旧状态覆盖刚保存的结果。 */
  busy: boolean;
  /** 向插件 API 提交修改；失败时返回 null 并把原因写入 error。 */
  request(path: string, method: string, body?: unknown, fallback?: string): Promise<T | null>;
}

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** 每隔一段时间读取插件状态，并在修改期间暂停轮询。 */
export function usePluginPolling<T>(apiBase: string, intervalMs = 1000): Polled<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const poll = useRef<AbortController | null>(null);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    poll.current = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const response = await fetch(`${apiBase}/`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("无法读取状态，正在重试。");
        const next: T = await response.json();
        if (controller.signal.aborted) return;
        setData(next);
        setError("");
      } catch (err) {
        if (!controller.signal.aborted) setError(messageOf(err, "无法读取状态，正在重试。"));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), intervalMs);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, intervalMs, busy]);

  async function request(path: string, method: string, body?: unknown, fallback = "操作失败。") {
    poll.current?.abort();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const result: T | null = await response.json().catch(() => null);
      if (!response.ok) {
        const reason = result && typeof result === "object" && "error" in result ? result.error : undefined;
        throw new Error(typeof reason === "string" ? reason : fallback);
      }
      setData(result);
      return result;
    } catch (err) {
      setError(messageOf(err, fallback));
      return null;
    } finally {
      setBusy(false);
    }
  }

  return { data, setData, error, busy, request };
}
