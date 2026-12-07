import type { SlotProps } from "cordis-plugin-sdk/client";
import {
  Alert,
  Button,
  Dialog,
  EmptyState,
  Field,
  PageHeader,
  Spinner,
  Textarea,
  ToastProvider,
  useToast,
} from "cordis-plugin-sdk/ui";
import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";
import css from "../style.module.css?plugin";
import type { Note } from "../types.ts";

export function NotesPage({ apiBase, meta, navigate }: SlotProps) {
  return (
    <ToastProvider>
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      <NotesPageBody apiBase={apiBase} />
    </ToastProvider>
  );
}

function NotesPageBody({ apiBase }: { apiBase: string }) {
  const toast = useToast();
  const [notes, setNotes] = useState<Note[]>([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** 待删除的便签；非 null 时展示确认对话框。 */
  const [pending, setPending] = useState<Note | null>(null);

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

  async function addNote(event: FormEvent<HTMLFormElement>) {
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
      toast({ title: "便签已添加", tone: "ok" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存便签失败。");
    } finally {
      setBusy(false);
    }
  }

  async function deletePending() {
    if (!pending || busy || loading) return;
    const target = pending;
    setPending(null);
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(target.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error("删除失败，请刷新列表后重试。");
      setNotes((current) => current.filter((note) => note.id !== target.id));
      toast({ title: "便签已删除", tone: "ok" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除便签失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="中文便签">
      <div className="page-actions">
        <Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>
          {loading ? "加载中…" : "刷新"}
        </Button>
      </div>
      <form onSubmit={addNote}>
        <Field label="便签内容" hint={`${text.length} / 2000`}>
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
            rows={4}
            required
            placeholder="有什么值得记下来？"
            disabled={busy}
          />
        </Field>
        <div className="inline-actions">
          <Button type="submit" disabled={busy || loading || !text.trim()}>
            {busy ? "处理中…" : "添加便签"}
          </Button>
        </div>
      </form>
      {error && <Alert tone="fail">{error}</Alert>}
      <div aria-busy={loading}>
        {loading && (
          <output className={css.loading}>
            <Spinner label="正在读取便签" />
            正在读取便签…
          </output>
        )}
        {!loading && !error && notes.length === 0 && (
          <EmptyState title="还没有便签">写下第一条想法吧，内容保存在本地。</EmptyState>
        )}
        <ul className="note-list">
          {notes.map((note) => (
            <li className="note-card" key={note.id}>
              <p className="note-text">{note.text}</p>
              <div className="note-meta">
                <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString("zh-CN")}</time>
                <Button
                  variant="secondary"
                  disabled={busy || loading}
                  onClick={() => setPending(note)}
                  aria-label={`删除便签：${note.text.slice(0, 20)}`}
                >
                  删除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title="删除这条便签？"
        description={
          pending ? `“${pending.text.slice(0, 40)}${pending.text.length > 40 ? "…" : ""}” 删除后无法恢复。` : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setPending(null)}>
              取消
            </Button>
            <Button onClick={() => void deletePending()}>删除</Button>
          </>
        }
      />
    </section>
  );
}
