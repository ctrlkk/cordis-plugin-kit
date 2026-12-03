import { Marked, type Token, type TokenizerAndRendererExtension } from "marked";
import type { MessagePart, ReplySyntax } from "message-contract";

export interface ReplyRule {
  name: string;
  syntax: ReplySyntax<unknown>;
}

// 避免能力名与 marked 内置类型冲突，例如相邻的 text token 会被合并。
const capabilityTokenPrefix = "reply-capability:";

function toExtension({ name, syntax }: ReplyRule): TokenizerAndRendererExtension {
  const type = `${capabilityTokenPrefix}${name}`;
  const pattern = new RegExp(syntax.pattern);
  return {
    name: type,
    level: "inline",
    start: syntax.start?.bind(syntax),
    tokenizer(src) {
      pattern.lastIndex = 0;
      const match = pattern.exec(src);
      if (!match?.[0] || match.index !== 0) return undefined;
      const data = syntax.toData(match);
      if (data === undefined) return undefined;
      return { type, raw: match[0], data };
    },
    renderer() {
      // 片段由 parseMarkdown 使用，不需要 HTML 渲染。
      return "";
    },
  };
}

function isVideoReference(href: string): boolean {
  const path = URL.canParse(href) ? new URL(href).pathname : href;
  return /\.(?:mp4|webm|mov|avi|mkv|flv|wmv|m4v)$/i.test(path);
}

function flattenTokens(tokens: Token[]): MessagePart[] {
  return tokens.flatMap((token): MessagePart[] => {
    if (token.type.startsWith(capabilityTokenPrefix) && "data" in token) {
      return [
        { type: "capability", name: token.type.slice(capabilityTokenPrefix.length), raw: token.raw, data: token.data },
      ];
    }
    if (token.type === "image") {
      return [
        isVideoReference(token.href)
          ? { type: "video", href: token.href, raw: token.raw }
          : { type: "image", href: token.href, alt: token.text, raw: token.raw },
      ];
    }
    if (token.type === "link") {
      return [token.raw];
    }
    // 含子 tokens 的容器节点（paragraph、heading、strong 等），递归展开
    if ("tokens" in token && token.tokens?.length) {
      return flattenTokens(token.tokens);
    }
    // list 的子节点在 items 字段
    if (token.type === "list") {
      return flattenTokens(token.items as unknown as Token[]);
    }
    // 其余叶子节点统一保持文本形式
    return [token.raw];
  });
}

/** 保留同一 Markdown 块中的图文顺序；连续的纯文本仍交给拆句器分组。 */
export function parseMarkdown(content: string, rules: readonly ReplyRule[] = []): MessagePart[][] {
  const marked = new Marked({ extensions: rules.map(toExtension) });
  const groups: MessagePart[][] = [];
  let plainText = "";
  const flushPlainText = () => {
    const text = plainText.trim();
    if (text) groups.push([text]);
    plainText = "";
  };

  for (const block of marked.lexer(content)) {
    const parts: MessagePart[] = [];
    let text = "";
    for (const part of flattenTokens([block])) {
      if (typeof part === "string") {
        text += part;
      } else {
        // 去除组首的空白，但保留图文之间的空格或换行。
        if (parts.length === 0) text = text.trimStart();
        if (text) parts.push(text);
        text = "";
        parts.push(part);
      }
    }

    if (parts.length === 0) {
      plainText += text;
    } else {
      flushPlainText();
      const tail = text.trimEnd();
      if (tail) parts.push(tail);
      groups.push(parts);
    }
  }
  flushPlainText();
  return groups;
}
