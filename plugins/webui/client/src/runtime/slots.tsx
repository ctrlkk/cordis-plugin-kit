import { type Context, Service } from "@deepseek-ai/cordis";
import type { ClientConfig, SidebarNavEntry, SlotName, SlotOptions, SlotProps, Slots } from "cordis-plugin-sdk/client";
import type { PluginManifest } from "cordis-plugin-sdk/protocol";
import { Component, type ComponentType, type ReactNode, useSyncExternalStore } from "react";

export interface SlotEntry {
  readonly key: string;
  readonly options: Readonly<SlotOptions>;
  readonly pluginId: string;
  readonly apiBase: string;
  readonly component: ComponentType<SlotProps>;
}

export interface NavEntry {
  readonly key: string;
  readonly pluginId: string;
  readonly entry: Readonly<SidebarNavEntry>;
}

/** 仅在条目增删时替换快照，避免 useSyncExternalStore 反复渲染。 */
export class SlotStore {
  private entries: readonly SlotEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private sequence = 0;

  readonly getSnapshot = (): readonly SlotEntry[] => this.entries;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  add(entry: Omit<SlotEntry, "key">): () => void {
    const { name, id } = entry.options;
    if (this.entries.some((item) => item.options.name === name && item.options.id === id)) {
      throw new Error(`插槽 ${name} 已注册条目 ${id}`);
    }
    const item: SlotEntry = { ...entry, options: { ...entry.options }, key: `slot-${++this.sequence}` };
    this.entries = [...this.entries, item].sort((a, b) => (a.options.order ?? 0) - (b.options.order ?? 0));
    this.emit();
    return () => {
      if (!this.entries.includes(item)) return;
      this.entries = this.entries.filter((entry) => entry !== item);
      this.emit();
    };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export class NavStore {
  private entries: readonly NavEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private sequence = 0;

  readonly getSnapshot = (): readonly NavEntry[] => this.entries;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  add(pluginId: string, entry: SidebarNavEntry): () => void {
    if (this.entries.some((item) => item.entry.id === entry.id)) {
      throw new Error(`侧边栏已注册导航条目 ${entry.id}`);
    }
    const item: NavEntry = { pluginId, entry, key: `nav-${++this.sequence}` };
    this.entries = [...this.entries, item].sort((a, b) => (a.entry.order ?? 0) - (b.entry.order ?? 0));
    this.emit();
    return () => {
      if (!this.entries.includes(item)) return;
      this.entries = this.entries.filter((existing) => existing !== item);
      this.emit();
    };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export class SlotRegistryService extends Service implements Slots {
  constructor(
    ctx: Context,
    private readonly stores: { slots: SlotStore; nav: NavStore },
  ) {
    super(ctx, "slots");
  }

  // 必须保留原型方法，让 Cordis 代理把 ctx 关联到调用插件，而非宿主。
  register(options: SlotOptions, component: ComponentType<SlotProps>): () => void {
    const { id, apiBase } = this.ctx.fiber.config as ClientConfig;
    return this.ctx.effect(() => this.stores.slots.add({ options, component, pluginId: id, apiBase }));
  }

  registerNav(entry: SidebarNavEntry): () => void {
    const { id } = this.ctx.fiber.config as ClientConfig;
    return this.ctx.effect(() => this.stores.nav.add(id, entry));
  }
}

class SlotBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.error !== null) {
      return (
        <div className="slot-error" role="alert">
          <strong>插件组件发生错误</strong>
          <p>{this.state.error}</p>
          <small>其他组件不受影响，可重新加载此插件重试。</small>
        </div>
      );
    }
    return this.props.children;
  }
}

/** 订阅某个插槽下属于指定插件的条目，随注册/撤销实时更新。 */
export function useSlotEntries(store: SlotStore, name: SlotName, owner?: string) {
  const entries = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return entries.filter((entry) => entry.options.name === name && (owner === undefined || entry.pluginId === owner));
}

export function Slot({
  store,
  name,
  owner,
  meta,
  selectedId,
  navigate,
}: {
  store: SlotStore;
  name: SlotName;
  owner?: string;
  meta: PluginManifest;
  selectedId: string | null;
  navigate: SlotProps["navigate"];
}) {
  const entries = useSlotEntries(store, name, owner);
  return entries.map((entry) => {
    const View = entry.component;
    return (
      <SlotBoundary key={entry.key}>
        <View
          pluginId={entry.pluginId}
          apiBase={entry.apiBase}
          meta={meta}
          selectedId={selectedId}
          navigate={navigate}
        />
      </SlotBoundary>
    );
  });
}
