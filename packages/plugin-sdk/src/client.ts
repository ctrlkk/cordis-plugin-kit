import type { Context } from "@deepseek-ai/cordis";
import type { ComponentType } from "react";

export type { Context } from "@deepseek-ai/cordis";

export type SlotName = "sidebar" | "main" | "dashboard";

export interface ClientConfig {
  id: string;
  apiBase: string;
}

export interface SlotProps {
  pluginId: string;
  apiBase: string;
  selectedId: string | null;
  navigate(id: string | null): void;
}

export interface SlotOptions {
  name: SlotName;
  id: string;
  order?: number;
}

export interface Slots {
  /** 注册自动归属调用插件的 Fiber，插件停用时撤销，无需手工维护列表。 */
  register(options: SlotOptions, component: ComponentType<SlotProps>): () => void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    slots: Slots;
  }
}

export interface ClientPlugin {
  inject: string[];
  /** 可用 `export { default as styles } from "./style.css?inline"` 让样式随插件启停。 */
  styles?: string;
  apply(ctx: Context, config: ClientConfig): void | Promise<void>;
}
