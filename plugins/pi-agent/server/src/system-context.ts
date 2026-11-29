import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { dayjs } from "message-kit";

type SystemUpdate = { current_date: string; stickers_hash: string; memory_hash: string };

/** 最小化的会话接口，便于测试；与 pi-coding-agent 的 AgentSession 兼容。 */
export type ContextSession = Pick<AgentSession, "messages" | "sendCustomMessage">;

export interface SystemContextOptions {
  /** 工作区根目录，使用正斜杠。 */
  workspaceRoot: string;
  stickersContext(): Promise<{ stickers: unknown[]; content: string }>;
  logger: Logger;
}

/** 将变更的动态上下文（日期、贴纸库、长期记忆）作为非触发回合的自定义消息追加到会话。 */
export async function injectSystemContext(session: ContextSession, options: SystemContextOptions): Promise<void> {
  const previous = session.messages.findLast(
    (message) => message.role === "custom" && message.customType === "system_update",
  );
  const state = previous?.role === "custom" ? (previous.details as SystemUpdate | undefined) : undefined;
  const formattedDate = dayjs().format("YYYY年M月D日 dddd");
  const stickersContext = await options.stickersContext();
  const stickersHash = createHash("sha256").update(stickersContext.content).digest("hex");
  const memoryPath = `${options.workspaceRoot}/memory/MEMORY.md`;
  const memoryContent = await readFile(memoryPath, "utf8").catch(async (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      try {
        await mkdir(dirname(memoryPath), { recursive: true });
        await writeFile(memoryPath, "", { encoding: "utf8", flag: "a" });
        return await readFile(memoryPath, "utf8");
      } catch (error) {
        options.logger.error("创建 MEMORY.md 失败", { event: "memory.create.failed", reason: String(error) });
        return "";
      }
    }
    options.logger.error("读取 MEMORY.md 失败", { event: "memory.read.failed", reason: String(error) });
    return "";
  });
  const memoryHash = createHash("sha256").update(memoryContent).digest("hex");
  const updates: string[] = [];
  if (state?.current_date !== formattedDate) {
    options.logger.info("系统时间更新", { event: "context.date", date: formattedDate });
    updates.push(`<current_date>当前时间：${formattedDate}</current_date>`);
  }
  if (state?.stickers_hash !== stickersHash) {
    options.logger.info("贴纸上下文更新", { event: "context.stickers", count: stickersContext.stickers.length });
    updates.push(
      "<stickers_update>",
      "以下内容替换此前的完整贴纸上下文。",
      stickersContext.content,
      "</stickers_update>",
    );
  }
  if (state?.memory_hash !== memoryHash) {
    options.logger.info("长期记忆上下文更新", { event: "context.memory" });
    updates.push(
      "<memory_update>",
      "以下内容替换此前的完整长期记忆。",
      "File: memory/MEMORY.md",
      "",
      "```md",
      memoryContent,
      "```",
      "</memory_update>",
    );
  }
  if (updates.length === 0) return;
  await session.sendCustomMessage<SystemUpdate>(
    {
      customType: "system_update",
      content: `<system_update>\n${updates.join("\n")}\n</system_update>`,
      display: false,
      details: { current_date: formattedDate, stickers_hash: stickersHash, memory_hash: memoryHash },
    },
    { triggerTurn: false },
  );
}
