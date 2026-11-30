import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { AgentContextProvider } from "message-contract";

interface MemoryOptions {
  workspaceRoot: string;
  logger: Logger;
}

async function readMemory(options: MemoryOptions): Promise<string> {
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

export function createMemoryProvider(options: MemoryOptions): AgentContextProvider {
  return {
    name: "memory",
    async sections() {
      return {
        memory_instructions: `在工作区的 memory 目录中维护一个 Obsidian 风格的知识库。它同时承担知识、叙事素材与长期记忆的职责；将它视为可渐进披露、可持续重构的结构化笔记本，而不是聊天记录或日志的倾倒处。
memory/MEMORY.md 是跨会话常驻记忆，也是对整个知识与记忆库的高密度概览，优先保存稳定的全局事实、长期目标、重要约定、关键关系、当前有效结论，以及会持续影响未来行为的信息。`,
      };
    },
    async snapshot() {
      const memory = await readMemory(options);
      const content = [
        "<long_term_memory>",
        "",
        "长期记忆快照，仅供参考；如有多份，以最新一份为准。",
        "File: memory/MEMORY.md",
        "",
        "```md",
        memory,
        "```",
        "</long_term_memory>",
      ].join("\n");
      return { type: "long_term_memory", content };
    },
  };
}
