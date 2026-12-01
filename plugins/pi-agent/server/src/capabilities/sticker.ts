import type { AgentCapability } from "message-contract";
import type { createStickerStore } from "message-kit";

export function createStickerCapability(
  stickers: ReturnType<typeof createStickerStore>,
): AgentCapability<{ name: string }> {
  return {
    name: "sticker",
    standalone: true,
    async sections() {
      return {
        sticker_library: (await stickers.context()).content,
      };
    },
    syntax: {
      // 避免吞掉链接、引用链接与 [1]、[x] 之类的文本。
      pattern: /^\[([\p{L}][\p{L}\p{N}_-]+)\](?![([])/u,
      start: (src) => src.indexOf("["),
      toData: (match) => ({ name: match[1]! }),
    },
    async resolve({ name }, raw) {
      const href = await stickers.getPath(name);
      return href ? [{ type: "sticker", href, raw, alt: raw }] : undefined;
    },
  };
}
