import type { AgentContextProvider } from "message-contract";
import type { createStickerStore } from "message-kit";

export function createStickerProvider(stickers: ReturnType<typeof createStickerStore>): AgentContextProvider {
  return {
    name: "sticker",
    async sections() {
      return {
        sticker_library: (await stickers.context()).content,
      };
    },
  };
}
