import { Button, Dialog } from "cordis-plugin-sdk/ui";
import { Marked } from "marked";
import { useMemo } from "react";
import type { ContentBlock } from "./session-format.ts";
import css from "./style.module.css?plugin";

/** HTML 转义：marked 默认放行原始 HTML，会话内容不可信，必须自己挡掉。 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 只放行安全协议，`javascript:` / `data:` 一律降级为纯文本。 */
function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return escapeHtml(trimmed);
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? escapeHtml(trimmed)
      : null;
  } catch {
    return null;
  }
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // 原始 HTML 一律按文本展示，既保留内容又不执行。
    // 不包 <p>：该 token 可能是行内片段，包了会形成 p 嵌 p 的非法嵌套。
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      if (!safe) return `<span>${inner}</span>`;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${safe}"${titleAttr} target="_blank" rel="noreferrer noopener">${inner}</a>`;
    },
    image({ href, title, text }) {
      const safe = safeHref(href);
      const alt = escapeHtml(text ?? "");
      if (!safe) return `<span>${alt}</span>`;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<img src="${safe}" alt="${alt}"${titleAttr} loading="lazy" />`;
    },
    code({ text, lang }) {
      const language = escapeHtml((lang ?? "").split(/\s+/)[0] ?? "");
      return `<pre class="pi-md-code"${language ? ` data-lang="${language}"` : ""}><code>${escapeHtml(
        text,
      )}</code></pre>`;
    },
  },
});

/** 把 markdown 文本渲染成安全 HTML 字符串。 */
export function renderMarkdown(source: string): string {
  const result = marked.parse(source);
  // 同步模式下 parse 返回字符串；async 开启时才返回 Promise。
  return typeof result === "string" ? result : escapeHtml(source);
}

/** 会话正文渲染：markdown 走 marked，其余原样输出。 */
export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  // 内容已在上方完成转义与协议白名单过滤，这里可以安全地交给浏览器。
  // biome-ignore lint/security/noDangerouslySetInnerHtml: 渲染前已转义并过滤危险协议
  return <div className={css.md} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function MarkdownSourceDialog({ blocks, role, line }: { blocks: ContentBlock[]; role: string; line: number }) {
  const sources = blocks.flatMap((block, index) => {
    if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
      return [{ index, label: "正文", text: block.text }];
    }
    if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.length > 0) {
      return [{ index, label: "思考过程", text: block.thinking }];
    }
    return [];
  });
  if (sources.length === 0) return null;

  return (
    <Dialog
      title="Markdown 原文"
      description={`${role} · 第 ${line} 行`}
      trigger={
        <Button
          variant="secondary"
          className={css.markdownSourceTrigger}
          aria-label={`查看 Markdown 原文：${role}，第 ${line} 行`}
        >
          Markdown 原文
        </Button>
      }
    >
      <section
        className={css.markdownSource}
        aria-label="Markdown 内容"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 让键盘用户可以聚焦并滚动原文。
        tabIndex={0}
      >
        {sources.map(({ index, label, text }) => (
          <div key={index} className={css.markdownSourceBlock}>
            <h3>{sources.length > 1 ? `${label} · 内容块 ${index + 1}` : label}</h3>
            <pre>
              <code>{text}</code>
            </pre>
          </div>
        ))}
      </section>
    </Dialog>
  );
}
