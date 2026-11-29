import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

/** 每个渠道会话对应一份独立的 Pi 会话记录，文件名使用会话 ID 的摘要。 */
export function createSessionStore(sessionsDir: string, cwd: string) {
  return {
    async open(sessionId: string) {
      await mkdir(sessionsDir, { recursive: true });
      const path = join(sessionsDir, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`);
      const manager = SessionManager.open(path, dirname(path), cwd);
      if (!manager.getSessionName()) manager.appendSessionInfo(sessionId);
      return manager;
    },
  };
}
