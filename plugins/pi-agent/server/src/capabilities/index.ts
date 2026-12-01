import type { Logger } from "@deepseek-ai/cordis";
import type { AgentCapability, Workspace } from "message-contract";
import { createStickerStore } from "message-kit";
import { createDateCapability } from "./date.ts";
import { createMemoryCapability } from "./memory.ts";
import { createStickerCapability } from "./sticker.ts";

export function createBuiltInCapabilities({
  workspace,
  logger,
}: {
  workspace: Workspace;
  logger: Logger;
}): AgentCapability[] {
  return [
    createDateCapability(),
    createMemoryCapability({ workspaceRoot: workspace.root, logger }),
    createStickerCapability(createStickerStore(`${workspace.root}/stickers`)),
  ];
}
