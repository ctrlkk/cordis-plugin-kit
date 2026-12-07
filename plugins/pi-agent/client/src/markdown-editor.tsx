import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  placeholder as editorPlaceholder,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef, useState } from "react";
import css from "./style.module.css?plugin";

/** 语法高亮配色：全部走 cordis-ui 令牌，亮暗主题自动跟随。 */
const promptHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: "var(--text)", fontWeight: "600", fontSize: "1.05em" },
  {
    tag: [tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6],
    color: "var(--text)",
    fontWeight: "600",
  },
  { tag: tags.strong, color: "var(--text)", fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.monospace, color: "var(--text)" },
  { tag: tags.link, color: "var(--text-2)", textDecoration: "underline" },
  { tag: tags.quote, color: "var(--text-2)", fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.list, color: "var(--text)" },
]);

interface MarkdownEditorProps {
  /** 初始内容；仅挂载时生效，服务端数据变化由父级通过 key 重建组件。 */
  defaultValue: string;
  placeholder?: string;
  disabled?: boolean;
  /** 内容变化时回调。 */
  onChange?: (value: string) => void;
}

function editingMode(disabled: boolean) {
  return [EditorState.readOnly.of(disabled), EditorView.editable.of(!disabled)];
}

/**
 * Markdown 源码编辑器：CodeMirror 6 封装，提供撤销历史、GFM 语法高亮、自动换行。
 * 视觉不使用 CodeMirror 默认主题，样式集中在页面样式表中以令牌取色。
 */
export function MarkdownEditor({ defaultValue, placeholder, disabled = false, onChange }: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [editingCompartment] = useState(() => new Compartment());
  const initialConfigRef = useRef({ defaultValue, placeholder, disabled, editingCompartment });

  useEffect(() => {
    const { defaultValue, placeholder, disabled, editingCompartment } = initialConfigRef.current;
    const view = new EditorView({
      parent: hostRef.current as HTMLElement,
      state: EditorState.create({
        doc: defaultValue,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(promptHighlight),
          editingCompartment.of(editingMode(disabled)),
          placeholder ? editorPlaceholder(placeholder) : [],
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // defaultValue 仅在挂载时读取；编辑器内容此后由用户输入驱动。
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editingCompartment.reconfigure(editingMode(disabled)),
    });
  }, [disabled, editingCompartment]);

  return <div className={css.markdown} ref={hostRef} />;
}
