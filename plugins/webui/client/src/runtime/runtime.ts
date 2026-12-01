import { Context, type Fiber } from "@deepseek-ai/cordis";
import type { ClientConfig } from "cordis-plugin-sdk/client";
import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import { type ClientModuleLoader, ModuleLoader, type PreparedModule } from "./module-loader.ts";
import { NavStore, SlotRegistryService, SlotStore } from "./slots.tsx";

export interface ClientState {
  id: string;
  revision: string;
  clientRevision: string;
  state: string;
  error?: string;
  updateError?: string;
}

interface ClientRecord {
  id: string;
  revision: string;
  clientRevision: string;
  scope?: Fiber;
  fiber?: Fiber;
  error?: string;
  updateError?: string;
  failedUpdate?: string;
}

const stateNames = ["PENDING", "LOADING", "ACTIVE", "FAILED", "DISPOSED", "UNLOADING"];

/** 每个浏览器独立拥有 Context；服务端状态只用来协调这里的插件运行实例。 */
export class ClientRuntime {
  readonly slots = new SlotStore();
  readonly nav = new NavStore();
  private readonly records = new Map<string, ClientRecord>();
  private readonly listeners = new Set<() => void>();
  private readonly sourceUpdates = new Set<string>();
  private readonly stopUpdates?: () => void;
  private snapshot: readonly ClientState[] = [];
  private desired: readonly PluginInfo[] = [];
  private operation: Promise<void> = Promise.resolve();

  private constructor(
    private readonly host: Fiber,
    private readonly modules: ClientModuleLoader,
  ) {
    this.stopUpdates = modules.subscribe?.((id) => {
      if (!this.desired.some((info) => info.id === id && this.wanted(info))) return;
      this.sourceUpdates.add(id);
      void this.reconcile(this.desired).catch((error) => console.error(`[插件前端] 更新 ${id} 失败：`, error));
    });
  }

  static async create(modules?: ClientModuleLoader) {
    const root = new Context();
    // 显式宿主子树统一释放；不调用具有重启语义的 root.fiber.dispose()。
    const host = await root.plugin({ name: "browser-host", apply() {} });
    const runtime = new ClientRuntime(host, modules ?? new ModuleLoader());
    await host.ctx.plugin(SlotRegistryService, { slots: runtime.slots, nav: runtime.nav });
    host.ctx.on("internal/status", () => runtime.publish());
    return runtime;
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish() {
    this.snapshot = [...this.records.values()].map((record) => ({
      id: record.id,
      revision: record.revision,
      clientRevision: record.clientRevision,
      state: record.error ? "FAILED" : record.fiber ? stateNames[record.fiber.state]! : "LOADING",
      ...(record.error ? { error: record.error } : {}),
      ...(record.updateError ? { updateError: record.updateError } : {}),
    }));
    for (const listener of this.listeners) listener();
  }

  private enqueue(execute: () => Promise<void>) {
    const next = this.operation.then(execute);
    this.operation = next.catch(() => {});
    return next;
  }

  private wanted(info: PluginInfo) {
    return (
      // 纯后端插件没有前端模块，浏览器运行时不参与其生命周期。
      info.hasFrontend !== false &&
      this.desired.some(
        (item) =>
          item.id === info.id &&
          item.revision === info.revision &&
          item.clientRevision === info.clientRevision &&
          item.clientRevision !== "" &&
          item.enabled &&
          item.state === "ACTIVE",
      )
    );
  }

  private async unload(id: string) {
    const record = this.records.get(id);
    if (!record) return;
    await record.scope?.dispose();
    this.records.delete(id);
    this.publish();
  }

  reconcile(plugins: readonly PluginInfo[]) {
    this.desired = plugins;
    return this.enqueue(async () => {
      for (const record of this.records.values()) {
        const info = this.desired.find((item) => item.id === record.id);
        // 版本变化先保留旧 Fiber，直到新产物预取成功；真正停用则立即清理。
        if (!info || !this.wanted(info)) await this.unload(record.id);
      }
      for (const info of this.desired) {
        if (!this.wanted(info)) continue;
        const previous = this.records.get(info.id);
        const update = `${info.revision}:${info.clientRevision}`;
        const sourceChanged = this.sourceUpdates.delete(info.id);
        if (
          !sourceChanged &&
          previous &&
          ((previous.revision === info.revision && previous.clientRevision === info.clientRevision) ||
            previous.failedUpdate === update)
        ) {
          continue;
        }
        let prepared: PreparedModule;
        try {
          prepared = await this.modules.prefetch(info);
        } catch (error) {
          if (!this.wanted(info)) continue;
          const message = error instanceof Error ? error.message : String(error);
          if (previous?.scope) {
            previous.updateError = `新版本预取失败，旧版仍在运行：${message}。可点击重新加载重试。`;
            previous.failedUpdate = update;
          } else {
            this.records.set(info.id, {
              id: info.id,
              revision: info.revision,
              clientRevision: info.clientRevision,
              error: message,
            });
          }
          this.publish();
          continue;
        }
        // 下载期间可能收到停用或更新后的清单，不执行已经过期的模块。
        if (!this.wanted(info)) {
          prepared.dispose();
          continue;
        }
        await this.unload(info.id);
        if (!this.wanted(info)) {
          prepared.dispose();
          continue;
        }
        const record: ClientRecord = {
          id: info.id,
          revision: info.revision,
          clientRevision: info.clientRevision,
        };
        this.records.set(info.id, record);
        this.publish();
        try {
          const bundle = prepared.activate();
          const config: ClientConfig = { id: info.id, apiBase: `/api/plugins/${info.id}` };
          record.scope = this.host.ctx.plugin({
            name: `client:${info.id}`,
            apply(ctx) {
              // 外层即使在消费插件缺依赖时也能持有和释放 CSS。
              ctx.effect(() => bundle.dispose);
              record.fiber = ctx.plugin(bundle.plugin, config);
            },
          });
          await record.scope;
          // 只等待本轮生命周期稳定；依赖未齐全时状态仍可能为 PENDING。
          await record.fiber;
        } catch (error) {
          await record.scope?.dispose();
          prepared.dispose();
          record.scope = undefined;
          record.fiber = undefined;
          record.error = error instanceof Error ? error.message : String(error);
        }
        this.publish();
      }
    });
  }

  suspend(id: string) {
    this.desired = this.desired.filter((item) => item.id !== id);
    return this.enqueue(() => this.unload(id));
  }

  dispose() {
    this.desired = [];
    this.stopUpdates?.();
    return this.enqueue(async () => {
      await this.host.dispose();
      this.records.clear();
      this.modules.dispose?.();
      this.publish();
    });
  }
}

export const createClientRuntime = (modules?: ClientModuleLoader) => ClientRuntime.create(modules);
