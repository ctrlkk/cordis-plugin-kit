import type { Context } from "@deepseek-ai/cordis";
import type { Hono } from "hono";

export type { Context } from "@deepseek-ai/cordis";

export interface PluginConfig {
  id: string;
  dataDir: string;
}

export interface WebUI {
  register(id: string, api: Hono): () => void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    webui: WebUI;
  }
}

export interface BackendPlugin {
  name: string;
  inject: string[];
  apply(ctx: Context, config: PluginConfig): void | Promise<void>;
}
