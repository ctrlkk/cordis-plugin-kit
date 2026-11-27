import type { SlotProps } from "cordis-plugin-sdk/client";
import { useEffect, useState } from "react";
import type { Note } from "../types.ts";

export function NotesSummary({ apiBase, pluginId, navigate }: SlotProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    async function load() {
      try {
        const response = await fetch(`${apiBase}/`, { signal: controller.signal });
        if (!response.ok) throw new Error("加载便签摘要失败，请稍后重试。");
        const data: Note[] = await response.json();
        if (!controller.signal.aborted) setNotes(data);
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "加载便签摘要失败。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [apiBase]);

  const latest = notes[0];
  return (
    <section className="plugin-dashboard-card notes-summary" aria-label="中文便签摘要" aria-busy={loading}>
      <header>
        <h3>中文便签</h3>
      </header>
      {loading && <p className="muted">正在读取便签…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && (
        <>
          <p className="notes-summary-count">
            <strong>{notes.length}</strong> 条便签
          </p>
          {latest ? (
            <div className="notes-summary-latest">
              <p>{latest.text}</p>
              <time dateTime={latest.createdAt}>{new Date(latest.createdAt).toLocaleString("zh-CN")}</time>
            </div>
          ) : (
            <p className="muted">还没有便签，记下第一个想法吧。</p>
          )}
        </>
      )}
      <button className="button secondary" type="button" onClick={() => navigate(pluginId)}>
        打开便签
      </button>
    </section>
  );
}
