import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SessionDetail, SessionEntryPayload, SessionSummary } from "../../shared/types.ts";

/** 只允许普通文件名，防止路径穿越。 */
export function isSafeSessionFile(file: string): boolean {
  return /^[\w][\w.-]*\.jsonl$/i.test(file);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

interface ParsedFile {
  entries: SessionEntryPayload[];
  brokenLines: number[];
}

/** 逐行解析 JSONL；损坏的行只记录行号，不让整个文件读不出来。 */
function parseJsonl(text: string): ParsedFile {
  const entries: SessionEntryPayload[] = [];
  const brokenLines: number[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const data = JSON.parse(trimmed);
      if (data && typeof data === "object" && !Array.isArray(data)) {
        entries.push({ line, data: data as Record<string, unknown> });
      }
    } catch {
      brokenLines.push(line);
    }
  });
  return { entries, brokenLines };
}

/** 从解析结果里汇总出一份摘要。 */
function summarize(file: string, sizeBytes: number, parsed: ParsedFile): SessionSummary | null {
  const header = parsed.entries.find((entry) => entry.data.type === "session");
  if (!header) return null;
  let name = "";
  let model = "";
  let lastAt = "";
  let messageCount = 0;
  for (const entry of parsed.entries) {
    const { data } = entry;
    if (data.type === "session_info" && asString(data.name)) name = asString(data.name);
    if (data.type === "model_change") {
      const provider = asString(data.provider);
      const modelId = asString(data.modelId);
      if (provider || modelId) model = [provider, modelId].filter(Boolean).join("/");
    }
    const timestamp = asString(data.timestamp);
    if (timestamp) lastAt = timestamp;
    if (data.type === "message") messageCount += 1;
  }
  return {
    file,
    sessionId: asString(header.data.id),
    name: name || file,
    cwd: asString(header.data.cwd),
    startedAt: asString(header.data.timestamp),
    lastAt,
    messageCount,
    entryCount: parsed.entries.length,
    sizeBytes,
    model,
  };
}

/** 列出目录下全部可解析的会话文件，按最后活动时间倒序。 */
export async function listSessions(dir: string): Promise<SessionSummary[]> {
  const names = await readdir(dir);
  const summaries: SessionSummary[] = [];
  for (const name of names) {
    if (!isSafeSessionFile(name)) continue;
    const path = join(dir, name);
    const info = await stat(path);
    if (!info.isFile()) continue;
    const parsed = parseJsonl(await readFile(path, "utf8"));
    const summary = summarize(name, info.size, parsed);
    if (summary) summaries.push(summary);
  }
  return summaries.sort((a, b) => (b.lastAt || b.startedAt).localeCompare(a.lastAt || a.startedAt));
}

/** 读取单个会话文件的完整记录。 */
export async function readSessionDetail(dir: string, file: string): Promise<SessionDetail> {
  const path = join(dir, file);
  const info = await stat(path);
  const parsed = parseJsonl(await readFile(path, "utf8"));
  const summary = summarize(file, info.size, parsed);
  if (!summary) throw new Error("文件里没有 session 头记录，可能不是 Pi 会话文件。");
  return { summary, entries: parsed.entries, brokenLines: parsed.brokenLines };
}
