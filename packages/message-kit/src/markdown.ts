import { Marked, type Token } from "marked";
import type { MessagePart } from "message-contract";

/** 独立的 Markdown 实例：注册贴纸扩展不会影响进程内其他调用方。 */
const marked = new Marked();

marked.use({
  extensions: [
    {
      name: "sticker",
      level: "inline",
      // 标记下一个潜在匹配位置，防止 lexer 跳过含 [ 的文本段
      start(src: string) {
        return src.indexOf("[");
      },
      tokenizer(src: string) {
        // [name] 且后面不跟 ( 或 [，避免吞掉链接 [text](url) 和引用链接 [text][ref]
        // name 须以字母（\p{L} 覆盖中文等 Unicode 字母）开头，且至少 2 个字符，避免误匹配 [1]、[x] 这类文本
        const match = /^\[([\p{L}][\p{L}\p{N}_-]+)\](?![([])/u.exec(src);
        if (!match) return undefined;
        return {
          type: "sticker",
          raw: match[0],
          text: match[1],
        };
      },
      renderer() {
        // 片段由 parseMarkdown 使用，不需要 HTML 渲染。
        return "";
      },
    },
  ],
});

function isVideoReference(href: string): boolean {
  const path = URL.canParse(href) ? new URL(href).pathname : href;
  return /\.(?:mp4|webm|mov|avi|mkv|flv|wmv|m4v)$/i.test(path);
}

function flattenTokens(tokens: Token[]): MessagePart[] {
  return tokens.flatMap((token): MessagePart[] => {
    if (token.type === "image") {
      return [
        isVideoReference(token.href)
          ? { type: "video", href: token.href, raw: token.raw }
          : { type: "image", href: token.href, alt: token.text, raw: token.raw },
      ];
    }
    if (token.type === "sticker") {
      return [{ type: "sticker", name: token.text, raw: token.raw }];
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
export function parseMarkdown(content: string): MessagePart[][] {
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
