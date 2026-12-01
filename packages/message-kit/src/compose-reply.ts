import type { MessagePart, ReplyOutput } from "message-contract";
import { parseMarkdown, type ReplyRule } from "./markdown.ts";
import { cleanMessage, splitMessage, type SplitterConfig } from "./splitter.ts";

export interface ReplySettings {
  /** 是否移除括号旁白。 */
  removeBracketedNarration: boolean;
  splitter: SplitterConfig;
}

/** 把 Agent 的一段 Markdown 文本转换为按发送顺序排列的回复片段。 */
export function composeReply(text: string, settings: ReplySettings, rules: readonly ReplyRule[] = []): ReplyOutput {
  const { splitter, removeBracketedNarration } = settings;
  const groups = parseMarkdown(text, rules).flatMap((parts): MessagePart[][] => {
    const [first] = parts;
    if (parts.length === 1 && typeof first === "string") {
      return splitMessage(cleanMessage(first, removeBracketedNarration), splitter)
        .filter((segment) => segment.trim())
        .map((segment) => [segment]);
    }

    // 图文组内不拆句，以免说明文字和媒体分离；纯空白可能是有意保留的排版。
    return [
      parts.map((part) =>
        typeof part === "string" && part.trim() ? cleanMessage(part, removeBracketedNarration) : part,
      ),
    ];
  });
  return { groups };
}
