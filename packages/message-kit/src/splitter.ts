/**
 * 消息分割器
 * 将 LLM 输出的长文本分割为多条可发送的短消息。
 */

export interface SplitterConfig {
  enable: boolean;
  maxLength: number;
  maxSentenceNum: number;
  maxSplitNum: number;
}

/** 是否移除回复中的括号旁白；与分段无关，由调用方决定默认值。 */
export const DEFAULT_SPLITTER_CONFIG: SplitterConfig = {
  enable: true,
  maxLength: 512,
  maxSentenceNum: 10,
  maxSplitNum: 3,
};

function getWesternRatio(paragraph: string): number {
  const chars = [...paragraph];
  const alnumChars = chars.filter((c) => /[a-zA-Z0-9]/.test(c));
  if (alnumChars.length === 0) return 0;
  return alnumChars.filter((c) => /[a-zA-Z]/i.test(c)).length / alnumChars.length;
}

// 单个句号等仍按聊天习惯省略，但不截断「？！」「。。」等连续标点。
const TRAILING_PUNCTUATION = /(?<![。；，,？！?!….])[。；，,]$/;
const NARRATION_PATTERN = /(?:（[^）]*?[\u4e00-\u9fff][^）]*?）|\[[^\]]*?[\u4e00-\u9fff][^\]]*?\](?!\())/g;

/**
 * 按需移除回复中的括号旁白，同时保留完整标点。
 */
export function cleanMessage(text: string, removeBracketedNarration = true): string {
  if (!removeBracketedNarration) return text;
  const cleanedText = text.replace(NARRATION_PATTERN, "");
  return cleanedText.trim() ? cleanedText : "呃呃";
}

const OPENING_DELIMITERS = new Map([
  ["“", "”"],
  ["‘", "’"],
  ["「", "」"],
  ["『", "』"],
  ["（", "）"],
  ["(", ")"],
  ["[", "]"],
  ["【", "】"],
  ["《", "》"],
  ["〈", "〉"],
  ["{", "}"],
]);
const QUOTE_CLOSERS = new Set(["”", "’", "」", "』", '"', "'"]);

enum Boundary {
  Sentence = 0,
  Line = 1,
  Paragraph = 2,
}

interface MessageChunk {
  text: string;
  boundaryBefore: Boundary;
  containsCodeFence: boolean;
  preserveTrailingPunctuation: boolean;
}

/** 代码内部的引号、括号和换行不参与外层结构识别；未闭合时保护剩余全文。 */
function findCodeEnd(text: string, start: number): { end: number; fenced: boolean } {
  const marker = text[start]!;
  let end = start + 1;
  while (text[end] === marker) end++;
  const width = end - start;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  if (width >= 3 && /^[ \t]{0,3}$/.test(text.slice(lineStart, start))) {
    const closingFence = new RegExp(`^[ \\t]{0,3}${marker}{${width},}[ \\t]*(?=\\n|$)`, "gm");
    // 围栏只能在后续行闭合，语言标签和代码里的同名字符串都不是结束标记。
    closingFence.lastIndex = text.indexOf("\n", end);
    if (closingFence.lastIndex < 0) return { end: text.length, fenced: true };
    const match = closingFence.exec(text);
    return { end: match ? match.index + match[0].length : text.length, fenced: true };
  }

  const delimiter = marker.repeat(width);
  let next = text.indexOf(delimiter, end);
  while (next !== -1) {
    let closingEnd = next + width;
    while (text[closingEnd] === marker) closingEnd++;
    if (closingEnd - next === width) return { end: closingEnd, fenced: false };
    next = text.indexOf(delimiter, closingEnd);
  }
  return { end: text.length, fenced: false };
}

/** 句末标点串只产生一个候选边界；单个英文句点不用于猜测缩写、小数或域名。 */
function findPunctuationEnd(text: string, start: number): number {
  let end = start;
  while (end < text.length) {
    if (/[。；？！?!…]/.test(text[end]!)) {
      end++;
    } else if (text.startsWith("...", end)) {
      while (text[end] === ".") end++;
    } else {
      break;
    }
  }
  return end;
}

function scanMessage(text: string): MessageChunk[] {
  const chunks: MessageChunk[] = [];
  const stack: string[] = [];
  // 直接跳过原文，不使用可能与用户内容碰撞的占位符。
  const kaomoji =
    /([([（【](?![^()[\]（）【】]*[\u4e00-\u9fa5])[^()[\]（）【】]*?[^\u4e00-\u9fa5a-zA-Z0-9\s][^()[\]（）【】]*?[)\]）】])|([▼▽・ᴥω･﹏^><≧≦￣｀´∀ヮДд︿﹀へ｡ﾟ╥╯╰︶︹•⁄]{2,15})|[:;=][-^']?[()]+/y;
  const url = /(?:https?:\/\/|www\.)[^\s<>"`「」『』“”‘’（）()[\]【】《》。，；！？]+/iy;
  let start = 0;
  let boundaryBefore = Boundary.Sentence;
  let protectedEnd = 0;
  let containsCodeFence = false;

  const flush = (end: number, nextStart: number, boundary: Boundary) => {
    const raw = text.slice(start, end).trimEnd();
    const content = raw.trimStart();
    if (content) {
      chunks.push({
        text: content,
        boundaryBefore,
        containsCodeFence,
        preserveTrailingPunctuation: stack.length > 0 || start + raw.length <= protectedEnd,
      });
      boundaryBefore = boundary;
    } else {
      boundaryBefore = Math.max(boundaryBefore, boundary);
    }
    start = nextStart;
    containsCodeFence = false;
  };

  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 2;
      protectedEnd = i;
      continue;
    }
    if (
      ch === "`" ||
      (text.startsWith("~~~", i) && /^[ \t]{0,3}$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i)))
    ) {
      const code = findCodeEnd(text, i);
      containsCodeFence ||= code.fenced;
      i = code.end;
      protectedEnd = i;
      continue;
    }

    kaomoji.lastIndex = i;
    const face = kaomoji.exec(text);
    if (face) {
      i += face[0].length;
      protectedEnd = i;
      continue;
    }
    url.lastIndex = i;
    const link = url.exec(text);
    if (link) {
      let address = link[0].replace(/[.,;!?]+$/, "");
      // 撇号可以属于 URL，但单引号包裹 URL 时，末尾的闭引号仍需交给结构扫描。
      if (stack.at(-1) === "'") address = address.replace(/'$/, "");
      i += address.length;
      protectedEnd = i;
      continue;
    }

    // 英文单词内的 apostrophe 不是引号；中文「‘你好’称为…」中的闭引号仍需闭合。
    const apostrophe =
      (ch === "'" || ch === "’") && /[a-zA-Z0-9]/.test(text[i - 1] ?? "") && /[a-zA-Z0-9]/.test(text[i + 1] ?? "");
    if (!apostrophe && ch === stack.at(-1)) {
      stack.pop();
      i++;
      continue;
    }
    const closing = OPENING_DELIMITERS.get(ch);
    // 引号已经保护了内部全文，字面括号无需另行配对，以免阻止外层引号闭合。
    const bracketInsideQuote = closing && !QUOTE_CLOSERS.has(closing) && QUOTE_CLOSERS.has(stack.at(-1) ?? "");
    if ((closing && !bracketInsideQuote) || ch === '"' || (ch === "'" && !/[a-zA-Z0-9]/.test(text[i - 1] ?? ""))) {
      stack.push(closing ?? ch);
      i++;
      continue;
    }
    if (stack.length > 0) {
      i++;
      continue;
    }

    if (ch === "\n") {
      let end = i + 1;
      while (end < text.length && /[ \t\n]/.test(text[end]!)) end++;
      const boundary = text.slice(i + 1, end).includes("\n") ? Boundary.Paragraph : Boundary.Line;
      flush(i, end, boundary);
      i = end;
      continue;
    }
    const end = findPunctuationEnd(text, i);
    if (end > i) {
      flush(end, end, Boundary.Sentence);
      i = end;
    } else {
      i++;
    }
  }
  flush(text.length, text.length, Boundary.Sentence);
  return chunks;
}

function groupSentences(sentences: MessageChunk[], maxCount: number): MessageChunk[] {
  if (sentences.length <= maxCount) return sentences;

  const prefixLengths = [0];
  for (const sentence of sentences) {
    prefixLengths.push(
      prefixLengths[prefixLengths.length - 1]! +
        sentence.text.length +
        Number(sentence.boundaryBefore > Boundary.Sentence),
    );
  }

  const targetLength = prefixLengths[sentences.length]! / maxCount;
  const costs: number[][] = Array.from({ length: maxCount + 1 }, () =>
    Array<number>(sentences.length + 1).fill(Infinity),
  );
  const splitPoints: number[][] = Array.from({ length: maxCount + 1 }, () =>
    Array<number>(sentences.length + 1).fill(-1),
  );
  const boundaryScores: number[][] = Array.from({ length: maxCount + 1 }, () =>
    Array<number>(sentences.length + 1).fill(-Infinity),
  );
  costs[0]![0] = 0;
  boundaryScores[0]![0] = 0;

  // 优先保留空行、其次换行；只有边界质量相同时才比较长度均衡。
  for (let groupCount = 1; groupCount <= maxCount; groupCount++) {
    for (let end = groupCount; end <= sentences.length; end++) {
      for (let start = groupCount - 1; start < end; start++) {
        // 分组开头不需要段落分隔空格，只计算组内实际拼接长度。
        const boundary = sentences[start]!.boundaryBefore;
        const reward =
          start === 0 ? 0 : boundary === Boundary.Paragraph ? sentences.length + 1 : boundary === Boundary.Line ? 1 : 0;
        const score = boundaryScores[groupCount - 1]![start]! + reward;
        const length = prefixLengths[end]! - prefixLengths[start]! - Number(boundary > Boundary.Sentence);
        const cost = costs[groupCount - 1]![start]! + (length - targetLength) ** 2;
        if (
          score > boundaryScores[groupCount]![end]! ||
          (score === boundaryScores[groupCount]![end]! && cost < costs[groupCount]![end]!)
        ) {
          boundaryScores[groupCount]![end] = score;
          costs[groupCount]![end] = cost;
          splitPoints[groupCount]![end] = start;
        }
      }
    }
  }

  const chunks: MessageChunk[] = [];
  let end = sentences.length;
  for (let groupCount = maxCount; groupCount > 0; groupCount--) {
    const start = splitPoints[groupCount]![end]!;
    const group = sentences.slice(start, end);
    chunks.unshift({
      ...group[0]!,
      containsCodeFence: group.some((sentence) => sentence.containsCodeFence),
      preserveTrailingPunctuation: group.at(-1)!.preserveTrailingPunctuation,
      text: group
        .map((sentence, index) => {
          if (index === 0 || sentence.boundaryBefore === Boundary.Sentence) return sentence.text;
          // 围栏必须独占一行，合并消息时也不能把它接到普通文字后面。
          const separator = sentence.containsCodeFence || group[index - 1]!.containsCodeFence ? "\n" : " ";
          return separator + sentence.text;
        })
        .join(""),
    });
    end = start;
  }
  return chunks;
}

export function splitMessage(text: string, config: Partial<SplitterConfig> = {}): string[] {
  const cfg = { ...DEFAULT_SPLITTER_CONFIG, ...config };
  if (!cfg.enable) return [text];

  const maxLength = cfg.maxLength * 2;
  if (getWesternRatio(text) < 0.1 && text.length > maxLength) {
    return [text];
  }

  const sentences = scanMessage(text.replace(/\r\n?/g, "\n"));
  if (sentences.length > cfg.maxSentenceNum) {
    return [text];
  }

  const chunks = groupSentences(sentences, cfg.maxSplitNum)
    .map((chunk) => (chunk.preserveTrailingPunctuation ? chunk.text : chunk.text.replace(TRAILING_PUNCTUATION, "")))
    .filter(Boolean);

  if (chunks.length === 0) return [text];

  return chunks;
}
