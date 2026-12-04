import { type KeyboardEvent, useState } from "react";

/** 按换行、逗号（中英文）分隔成去重、去空的列表。 */
export function textToList(value: string) {
  return [
    ...new Set(
      value
        .split(/[\n,，]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

/** 标签输入：回车/逗号落标签，Backspace 删除末尾标签。 */
export function TagInput({
  value,
  placeholder,
  ariaLabel,
  disabled,
  onChange,
}: {
  value: string[];
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (update: (value: string[]) => string[]) => void;
}) {
  const [input, setInput] = useState("");

  function addTags(rawValue: string) {
    const tags = textToList(rawValue);
    if (tags.length > 0) onChange((current) => [...new Set([...current, ...tags])]);
    setInput("");
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addTags(input);
    } else if (event.key === "Backspace" && !input && value.length > 0) {
      onChange((current) => current.slice(0, -1));
    }
  }

  return (
    <div className="tag-input">
      {value.map((tag) => (
        <span key={tag} className="tag">
          {tag}
          <button
            type="button"
            aria-label={`删除 ${tag}`}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChange((current) => current.filter((item) => item !== tag))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={input}
        disabled={disabled}
        onChange={(event) => {
          // 输入过程中带分隔符时直接落成标签，否则保留为正在输入的文本。
          if (textToList(event.target.value).length > 1 || /[,，]/.test(event.target.value))
            addTags(event.target.value);
          else setInput(event.target.value);
        }}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}
