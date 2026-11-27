import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { HostEvent, HostSnapshot, PluginInfo } from "cordis-plugin-sdk/protocol";
import type { ClientRuntime } from "./runtime.ts";

export type PluginAction = "enable" | "disable" | "reload";
export type PendingAction = { id: string; action: PluginAction } | "rescan" | null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `请求失败（${response.status}）`);
  }
  return (await response.json()) as T;
}

/** HTTP 操作与实时快照共用序列，避免旧响应覆盖较新的宿主状态。 */
export function usePluginHost(runtime: ClientRuntime) {
  const clients = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [events, setEvents] = useState<HostEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [eventError, setEventError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const pendingRef = useRef(false);
  const listRequest = useRef(0);
  const eventsRequest = useRef(0);
  const alive = useRef(true);
  const deferredSnapshot = useRef<HostSnapshot | null>(null);
  const shellRevision = useRef<string | undefined>(undefined);

  const refresh = useCallback(
    async (showLoading = false) => {
      const listSequence = ++listRequest.current;
      const eventSequence = ++eventsRequest.current;
      if (showLoading) setLoading(true);
      await Promise.all([
        request<PluginInfo[]>("/api/plugins")
          .then(async (data) => {
            if (!alive.current || listSequence !== listRequest.current) return;
            setPlugins(data);
            setListError(null);
            try {
              await runtime.reconcile(data);
              if (alive.current && listSequence === listRequest.current) setRuntimeError(null);
            } catch (error) {
              if (alive.current && listSequence === listRequest.current) setRuntimeError(messageOf(error));
            }
          })
          .catch((error: unknown) => {
            if (alive.current && listSequence === listRequest.current) setListError(messageOf(error));
          })
          .finally(() => {
            if (alive.current && listSequence === listRequest.current) setLoading(false);
          }),
        request<HostEvent[]>("/api/events")
          .then((data) => {
            if (!alive.current || eventSequence !== eventsRequest.current) return;
            setEvents(data);
            setEventError(null);
          })
          .catch((error: unknown) => {
            if (alive.current && eventSequence === eventsRequest.current) setEventError(messageOf(error));
          }),
      ]);
    },
    [runtime],
  );

  const applySnapshot = useCallback(
    (data: HostSnapshot) => {
      // 应用壳更新需要重新加载文档；插件版本变化仍只替换对应插件。
      if (data.shellRevision) {
        const previous = shellRevision.current;
        shellRevision.current = data.shellRevision;
        if (previous && previous !== data.shellRevision) {
          window.location.reload();
          return;
        }
      }
      // 实时快照比已经发出的 HTTP 请求更新，旧响应和旧 reconcile 结果不能覆盖它。
      const sequence = ++listRequest.current;
      ++eventsRequest.current;
      setPlugins(data.plugins);
      setEvents(data.events);
      setListError(null);
      setEventError(null);
      setLiveError(null);
      setLoading(false);
      void runtime.reconcile(data.plugins).then(
        () => {
          if (alive.current && sequence === listRequest.current) setRuntimeError(null);
        },
        (error: unknown) => {
          if (alive.current && sequence === listRequest.current) setRuntimeError(messageOf(error));
        },
      );
    },
    [runtime],
  );

  useEffect(() => {
    alive.current = true;
    const source = new EventSource("/api/live");
    source.onopen = () => {
      if (alive.current) setLiveError(null);
    };
    source.onerror = () => {
      if (alive.current) setLiveError("实时连接中断，正在重连…");
    };
    source.addEventListener("snapshot", (event) => {
      if (!alive.current) return;
      let data: HostSnapshot;
      try {
        data = JSON.parse(event.data) as HostSnapshot;
      } catch (error) {
        setLiveError(`实时快照解析失败：${messageOf(error)}`);
        return;
      }
      if (pendingRef.current) {
        deferredSnapshot.current = data;
      } else {
        applySnapshot(data);
      }
    });
    return () => {
      alive.current = false;
      ++listRequest.current;
      ++eventsRequest.current;
      source.close();
    };
  }, [applySnapshot]);

  async function finishAction(showLoading = false) {
    // 之前的事件由新 HTTP 请求覆盖；刷新期间的新事件则必须保留，不能丢更新。
    deferredSnapshot.current = null;
    await refresh(showLoading);
    pendingRef.current = false;
    setPending(null);
    if (deferredSnapshot.current) {
      applySnapshot(deferredSnapshot.current);
      deferredSnapshot.current = null;
    }
  }

  async function runAction(plugin: PluginInfo, action: PluginAction) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    ++listRequest.current;
    ++eventsRequest.current;
    setPending({ id: plugin.id, action });
    setActionError(null);
    try {
      await runtime.suspend(plugin.id);
      const updated = await request<PluginInfo>(`/api/plugins/${encodeURIComponent(plugin.id)}/${action}`, {
        method: "POST",
      });
      setPlugins((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (error) {
      setActionError(messageOf(error));
    } finally {
      await finishAction();
    }
  }

  async function rescan() {
    if (pendingRef.current) return;
    pendingRef.current = true;
    ++listRequest.current;
    ++eventsRequest.current;
    setPending("rescan");
    setActionError(null);
    try {
      await request<unknown>("/api/plugins/rescan", { method: "POST" });
    } catch (error) {
      setActionError(messageOf(error));
    } finally {
      await finishAction(true);
    }
  }

  return {
    plugins,
    events,
    clients,
    loading,
    pending,
    listError,
    runtimeError,
    eventError,
    liveError,
    actionError,
    refresh,
    rescan,
    runAction,
    clearActionError: () => setActionError(null),
  };
}
