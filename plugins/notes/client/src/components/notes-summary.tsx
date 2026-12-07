import type { SlotProps } from "cordis-plugin-sdk/client";
import { Alert, Button, Spinner } from "cordis-plugin-sdk/ui";
import { useEffect, useState } from "react";
import css from "../style.module.css?plugin";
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
    <section className={`plugin-dashboard-card ${css.summary}`} aria-label="中文便签摘要" aria-busy={loading}>
      <header>
        <h3>中文便签</h3>
      </header>
      {loading && (
        <p className="muted">
          <Spinner label="正在读取便签" />
        </p>
      )}
      {error && <Alert tone="fail">{error}</Alert>}
      {!loading && !error && (
        <>
          <p className={css.summaryCount}>
            <strong>{notes.length}</strong> 条便签
          </p>
          {latest ? (
            <div className={css.summaryLatest}>
              <p>{latest.text}</p>
              <time dateTime={latest.createdAt}>{new Date(latest.createdAt).toLocaleString("zh-CN")}</time>
            </div>
          ) : (
            <p className="muted">还没有便签，记下第一个想法吧。</p>
          )}
        </>
      )}
      <Button variant="secondary" onClick={() => navigate(pluginId)}>
        打开便签
      </Button>
    </section>
  );
}
