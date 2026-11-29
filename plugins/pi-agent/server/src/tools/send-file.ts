import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type SendFile = (filePath: string, fileName: string, signal?: AbortSignal) => Promise<unknown>;

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function toolResult(result: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: result };
}

/** 把工作区内的文件作为附件发到当前对话；发送能力由渠道的回复上下文提供。 */
export function sendFileTool(sendFile: SendFile, workspace: string, log: Logger) {
  return defineTool({
    name: "send_file",
    label: "send_file",
    description: [
      "将本地文件作为附件发送到当前对话。",
      "只能发送工作区目录内的普通文件；使用绝对路径或相对于工作区的路径。",
    ].join("\n"),
    parameters: Type.Object({
      path: Type.String({ minLength: 1, description: "工作区内文件的绝对路径或相对路径" }),
      name: Type.Optional(
        Type.String({ minLength: 1, maxLength: 255, description: "接收方看到的文件名，默认使用原文件名" }),
      ),
    }),
    async execute(_toolCallId, { path: inputPath, name }, signal) {
      try {
        signal?.throwIfAborted();
        const root = await realpath(workspace);
        const candidate = await realpath(isAbsolute(inputPath) ? inputPath : resolve(root, inputPath));
        if (!isInside(root, candidate)) throw new Error("只能发送工作区目录内的文件");

        const info = await stat(candidate);
        if (!info.isFile()) throw new Error("指定路径不是普通文件");

        const fileName = name?.trim() || candidate.split(/[\\/]/u).at(-1) || "file";
        if (/[\\/]/u.test(fileName) || /\p{Cc}/u.test(fileName) || fileName === "." || fileName === "..") {
          throw new Error("文件名不能包含路径分隔符或控制字符");
        }

        signal?.throwIfAborted();
        await sendFile(candidate, fileName, signal);
        return toolResult({ sent: true, file_name: fileName, size_bytes: info.size });
      } catch (error) {
        log.error("发送文件失败", {
          event: "send_file.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: error instanceof Error ? error.message : "未知错误" });
      }
    },
  });
}
