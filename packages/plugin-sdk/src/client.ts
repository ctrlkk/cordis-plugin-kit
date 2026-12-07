import type { Context } from "@deepseek-ai/cordis";
import type { ComponentType } from "react";
import type { PluginManifest } from "./protocol.js";

export type { Context } from "@deepseek-ai/cordis";

/** 根插件的 ESM 入口；由浏览器启动器调用，根插件自行管理运行时。 */
export type RootPluginMount = (root: HTMLElement) => void | Promise<void>;

/** 宿主提供的插槽：`main` 为插件主页面，`dashboard` 为总览页里的摘要块。 */
export type SlotName = "main" | "dashboard";

export interface ClientConfig {
  id: string;
  apiBase: string;
}

export interface SlotProps {
  pluginId: string;
  apiBase: string;
  /** 清单里的名称与描述，供插件在自己的页头（PageHeader）里复用，避免文案两处维护。 */
  meta: PluginManifest;
  selectedId: string | null;
  navigate(id: string | null): void;
}

export interface SlotOptions {
  name: SlotName;
  id: string;
  order?: number;
}

/** 侧边栏导航条目：插件只声明内容，外观与交互由宿主统一渲染。 */
export interface SidebarNavEntry {
  /** 在所有导航条目中唯一，惯例为 `<插件 id>.nav`。 */
  id: string;
  order?: number;
  label: string;
  description?: string;
}

export interface Slots {
  /** 注册自动归属调用插件的 Fiber，插件停用时撤销，无需手工维护列表。 */
  register(options: SlotOptions, component: ComponentType<SlotProps>): () => void;
  /** 注册侧边栏导航条目，随插件启停自动撤销。 */
  registerNav(entry: SidebarNavEntry): () => void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    slots: Slots;
  }
}

export interface ClientPlugin {
  inject: string[];
  /** 用 `export { styles } from "./style.module.css?plugin"` 让插件样式随启停加载和撤销。 */
  styles?: string;
  apply(ctx: Context, config: ClientConfig): void | Promise<void>;
}
