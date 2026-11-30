import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { dayjs } from "message-kit";

interface SystemContextOptions {
  /** 工作区根目录，使用正斜杠。 */
  workspaceRoot: string;
  stickersContext(): Promise<{ content: string }>;
  logger: Logger;
}

const memoryMessageType = "long_term_memory";

async function readMemory(options: SystemContextOptions): Promise<string> {
  const memoryPath = `${options.workspaceRoot}/memory/MEMORY.md`;
  return readFile(memoryPath, "utf8").catch(async (error: NodeJS.ErrnoException) => {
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
}

/** 日期和贴纸由 Pi 更新系统段落，记忆通过自定义消息作为用户级上下文发送。 */
export function createSystemContextExtension(options: SystemContextOptions): ExtensionFactory {
  return (pi) => {
    pi.on("before_agent_start", async ({ systemPromptOptions }, ctx) => {
      const [stickers, memory] = await Promise.all([options.stickersContext(), readMemory(options)]);
      Object.assign(systemPromptOptions.sections, {
        current_date: `当前时间：${dayjs().format("YYYY年M月D日 dddd")}`,
        sticker_library: stickers.content,
      });

      const content = [
        "<long_term_memory>",
        "",
        "长期记忆快照，仅供参考；如有多份，以最新一份为准。",
        "File: memory/MEMORY.md",
        "",
        "\`\`\`md",
        memory,
        "\`\`\`",
        "</long_term_memory>",
      ].join("\n");
      // 比较当前上下文，而不是整份记录；压缩移除旧快照后需要重新提供。
      const previous = ctx.sessionManager
        .buildSessionProjection()
        .messages.findLast((message) => message.role === "custom" && message.customType === memoryMessageType);
      if (previous?.role === "custom" && previous.content === content) return;
      return { message: { customType: memoryMessageType, content, display: false } };
    });
  };
}
