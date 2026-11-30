import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { isSafeSessionFile, listSessions, readSessionDetail } from "../src/session-reader.ts";

const lines = [
  JSON.stringify({
    type: "session",
    version: 3,
    id: "01a22594-eff6-73fb-a1a2-bb20f74139a5",
    timestamp: "2026-11-29T04:34:07.478Z",
    cwd: "E:\\workspace",
  }),
  JSON.stringify({
    type: "session_info",
    id: "bc1ffc5c",
    parentId: null,
    timestamp: "2026-11-29T04:34:07.479Z",
    name: "qqbot:private:test",
  }),
  JSON.stringify({
    type: "model_change",
    id: "10d406d0",
    parentId: "bc1ffc5c",
    timestamp: "2026-11-29T04:34:07.479Z",
    provider: "openai",
    modelId: "gpt-6-luna",
  }),
  JSON.stringify({
    type: "message",
    id: "8ffc1b59",
    parentId: "e0ddf188",
    timestamp: "2026-11-29T04:34:07.486Z",
    message: { role: "user", content: [{ type: "text", text: "你好" }] },
  }),
  JSON.stringify({
    type: "message",
    id: "26b6b80d",
    parentId: "8ffc1b59",
    timestamp: "2026-11-29T04:34:08.014Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "你好！" }],
      provider: "openai",
      model: "gpt-6-luna",
    },
  }),
  "{broken json",
].join("\n");

test("拒绝路径穿越的文件名", () => {
  expect(isSafeSessionFile("abc.jsonl")).toBe(true);
  expect(isSafeSessionFile("../secret.jsonl")).toBe(false);
  expect(isSafeSessionFile("sub/dir.jsonl")).toBe(false);
  expect(isSafeSessionFile("notes.json")).toBe(false);
});

test("汇总会话摘要并跳过损坏行与非会话文件", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-sessions-"));
  await writeFile(join(dir, "a.jsonl"), lines, "utf8");
  await writeFile(join(dir, "not-a-session.jsonl"), '{"type":"message"}\n', "utf8");
  await writeFile(join(dir, "ignore.txt"), "hello", "utf8");

  const summaries = await listSessions(dir);
  expect(summaries).toHaveLength(1);
  const summary = summaries[0]!;
  expect(summary.file).toBe("a.jsonl");
  expect(summary.name).toBe("qqbot:private:test");
  expect(summary.sessionId).toBe("01a22594-eff6-73fb-a1a2-bb20f74139a5");
  expect(summary.messageCount).toBe(2);
  expect(summary.entryCount).toBe(5);
  expect(summary.model).toBe("openai/gpt-6-luna");
  expect(summary.lastAt).toBe("2026-11-29T04:34:08.014Z");
});

test("读取详情返回全部条目与损坏行号", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-sessions-"));
  await writeFile(join(dir, "a.jsonl"), lines, "utf8");
  const detail = await readSessionDetail(dir, "a.jsonl");
  expect(detail.entries).toHaveLength(5);
  expect(detail.brokenLines).toEqual([6]);
  expect(detail.summary.messageCount).toBe(2);
  const roles = detail.entries
    .filter((entry) => entry.data.type === "message")
    .map((entry) => (entry.data as { message: { role: string } }).message.role);
  expect(roles).toEqual(["user", "assistant"]);
});

test("非会话文件读取详情时抛错", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-sessions-"));
  await writeFile(join(dir, "b.jsonl"), '{"type":"message"}\n', "utf8");
  await expect(readSessionDetail(dir, "b.jsonl")).rejects.toThrow("session 头记录");
});
