import type { SlotProps } from "cordis-plugin-sdk/client";
import type { SubmitEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import type { Note } from "../types.ts";

export function NotesPage({ apiBase }: SlotProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`${apiBase}/`, { signal });
        if (!response.ok) throw new Error("加载便签失败，请稍后重试。");
        const data: Note[] = await response.json();
        if (!signal?.aborted) setNotes(data);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : "加载便签失败。");
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [apiBase],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  async function addNote(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || busy || loading) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) throw new Error("保存失败，请检查内容并重试。");
      const note: Note = await response.json();
      setNotes((current) => [note, ...current]);
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存便签失败。");
    } finally {
      setBusy(false);
    }
  }

  async function deleteNote(noteId: string) {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(noteId)}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("删除失败，请刷新列表后重试。");
      setNotes((current) => current.filter((note) => note.id !== noteId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除便签失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="中文便签">
      <header className="page-heading">
        <button className="button secondary" type="button" disabled={loading || busy} onClick={() => void refresh()}>
          {loading ? "加载中…" : "刷新"}
        </button>
      </header>
      <form onSubmit={addNote}>
        <label className="field">
          <span>便签内容</span>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
            rows={4}
            required
            placeholder="有什么值得记下来？"
            disabled={busy}
          />
        </label>
        <div className="inline-actions">
          <button className="button" type="submit" disabled={busy || loading || !text.trim()}>
            {busy ? "处理中…" : "添加便签"}
          </button>
          <span className="muted">{text.length} / 2000</span>
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div aria-busy={loading}>
        {loading && <output className="muted">正在读取便签…</output>}
        {!loading && !error && notes.length === 0 && <p className="empty-state">还没有便签，写下第一条吧。</p>}
        <ul className="note-list">
          {notes.map((note) => (
            <li className="note-card" key={note.id}>
              <p className="note-text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {note.text}
              </p>
              <div className="note-meta">
                <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString("zh-CN")}</time>
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy || loading}
                  onClick={() => void deleteNote(note.id)}
                  aria-label={`删除便签：${note.text.slice(0, 20)}`}
                >
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
