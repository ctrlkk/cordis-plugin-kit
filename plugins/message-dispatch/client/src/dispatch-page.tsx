import type { DispatchSettings, DispatchSnapshot } from "@fatfish/message-dispatch";
import type { SlotProps } from "cordis-plugin-sdk/client";
import { useEffect, useState, type SubmitEvent } from "react";

async function readSnapshot(response: Response): Promise<DispatchSnapshot> {
  if (response.ok) return response.json();
  const problem = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(problem?.error ?? "无法读取主消息调度状态。");
}

export function DispatchPage({ apiBase }: SlotProps) {
  const [snapshot, setSnapshot] = useState<DispatchSnapshot>();
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const next = await readSnapshot(await fetch(`${apiBase}/`, { signal: controller.signal }));
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error instanceof Error ? error.message : "无法读取主消息调度状态。");
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, busy]);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const settings: DispatchSettings = {
      maxQueue: Number(form.get("maxQueue")),
      debounceMs: Number(form.get("debounceMs")),
    };
    setBusy(true);
    setSaved(false);
    setSaveError("");
    try {
      const response = await fetch(`${apiBase}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      setSnapshot(await readSnapshot(response));
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存调度配置失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="主消息调度">
      <div className="section-heading">
        <h2>队列状态</h2>
        <output className="status">
          {snapshot ? (snapshot.runnerAvailable ? "执行器已就绪" : "等待 Agent 执行器") : "读取中"}
        </output>
      </div>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {snapshot && (
        <>
          {!snapshot.runnerAvailable && <p className="muted">没有执行器时，渠道消息不会进入队列。</p>}
          <dl className="metric-grid">
            <div className="metric-card">
              <dt className="metric-label">待处理消息</dt>
              <dd className="metric-value">{snapshot.queuedMessages}</dd>
            </div>
            <div className="metric-card">
              <dt className="metric-label">排队会话</dt>
              <dd className="metric-value">{snapshot.queuedSessions}</dd>
            </div>
            <div className="metric-card">
              <dt className="metric-label">执行中会话</dt>
              <dd className="metric-value">{snapshot.runningSessions}</dd>
            </div>
            <div className="metric-card">
              <dt className="metric-label">失败批次</dt>
              <dd className="metric-value">{snapshot.failedTurns}</dd>
            </div>
          </dl>
          <div className="section-heading"><h2>调度设置</h2></div>
          <form key={`${snapshot.settings.maxQueue}:${snapshot.settings.debounceMs}`} onSubmit={save}>
            <label className="field">
              <span>每个会话的队列容量</span>
              <input
                type="number"
                name="maxQueue"
                min={1}
                step={1}
                required
                disabled={busy}
                defaultValue={snapshot.settings.maxQueue}
              />
            </label>
            <label className="field">
              <span>防抖时长（毫秒）</span>
              <input
                type="number"
                name="debounceMs"
                min={1000}
                max={10000}
                step={1}
                required
                disabled={busy}
                defaultValue={snapshot.settings.debounceMs}
              />
            </label>
            <div className="inline-actions">
              <button className="button" type="submit" disabled={busy}>{busy ? "保存中…" : "保存设置"}</button>
              {saved && <output className="muted">设置已保存</output>}
            </div>
            {saveError && <p className="error" role="alert">{saveError}</p>}
          </form>
        </>
      )}
    </section>
  );
}
