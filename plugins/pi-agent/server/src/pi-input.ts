import type { AgentInput, MessageContent } from "message-contract";
import { dayjs } from "message-kit";

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
    return entities[char]!;
  });
}

function formatContent(content: MessageContent[]): string {
  const parts = content.flatMap((part): { content: string; standalone: boolean }[] => {
    if (part.type === "text") return part.text ? [{ content: part.text, standalone: false }] : [];
    if (part.type === "mention") return part.nickname ? [{ content: `@${part.nickname}`, standalone: false }] : [];
    if (part.type === "image" || part.type === "video" || part.type === "audio") {
      const label = { image: "图片", video: "视频", audio: "音频" }[part.type];
      return [{ content: part.path ? `\`${part.path}\`` : `[${label}]`, standalone: false }];
    }
    if (part.type === "card") return [{ content: `<card>\n${part.json}\n</card>`, standalone: true }];
    if (part.type === "reply") {
      const inner = formatContent(part.content);
      if (!inner) return [];
      const identity = [
        part.sender?.id !== undefined ? ` user_id="${escapeXml(part.sender.id)}"` : "",
        part.sender?.nickname !== undefined ? ` nickname="${escapeXml(part.sender.nickname)}"` : "",
      ].join("");
      return [{ content: `<reply${identity}>${inner}</reply>`, standalone: true }];
    }
    return [];
  });

  return parts
    .map((part, index) => {
      const separator = index === 0 ? "" : part.standalone || parts[index - 1]?.standalone ? "\n" : "";
      return `${separator}${part.content}`;
    })
    .join("");
}

/** Pi 使用文本输入：消息结构在此边界序列化，图片以工作区路径引用，由 Agent 自行查看。 */
export function renderPiInput(input: AgentInput, now = dayjs()): string {
  return input.messages
    .map((message) => {
      const date = dayjs(message.time);
      const fmt = date.isSame(now, "day") ? "A hh:mm" : "MM-DD A hh:mm";
      return `<user_input user_id="${escapeXml(message.sender.id)}" date="${date.format(fmt)}" nickname="${escapeXml(message.sender.nickname)}">\n${formatContent(message.content)}\n</user_input>`;
    })
    .join("\n\n")
    .trim();
}
