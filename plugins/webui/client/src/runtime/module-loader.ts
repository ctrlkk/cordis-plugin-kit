import * as Cordis from "@deepseek-ai/cordis";
import * as CordisUI from "cordis-ui";
import type { ClientPlugin } from "cordis-plugin-sdk/client";
import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import type { SharedModuleName } from "cordis-plugin-sdk/shared-modules";
import * as React from "react";
import * as ReactJSXRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";

type ModuleFactory = (require: (specifier: string) => unknown) => ClientPlugin;
export interface ClientBundle {
  plugin: ClientPlugin;
  dispose(): void;
}

export interface PreparedModule {
  /** 旧 Fiber 清理完成之后才执行模块代码并启用样式。 */
  activate(): ClientBundle;
  dispose(): void;
}

export interface ClientModuleLoader {
  prefetch(info: PluginInfo): Promise<PreparedModule>;
  subscribe?(onUpdate: (id: string) => void): () => void;
  dispose?(): void;
}

interface RegistrationFacade {
  register(id: string, factory: ModuleFactory): void;
}

declare global {
  interface Window {
    __PLAYGROUND_MODULES__?: RegistrationFacade;
  }
}

const sharedModules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": ReactJSXRuntime,
  "react-dom": ReactDOM,
  "react-dom/client": ReactDOMClient,
  "@deepseek-ai/cordis": Cordis,
  "cordis-ui": CordisUI,
} satisfies Record<SharedModuleName, unknown>;

function resourceUrl(path: string, revision: string) {
  const url = new URL(path, window.location.href);
  url.searchParams.set("rev", revision);
  return url.href;
}

/** 只加载预构建产物；require 查共享模块表，不执行 Node 的模块解析。 */
export class ModuleLoader implements ClientModuleLoader {
  private readonly factories = new Map<string, ModuleFactory>();
  private readonly facade: RegistrationFacade = {
    register: (id, factory) => {
      this.factories.set(id, factory);
    },
  };

  constructor() {
    window.__PLAYGROUND_MODULES__ = this.facade;
  }

  async prefetch(info: PluginInfo): Promise<PreparedModule> {
    if (!info.frontendCssUrl) throw new Error(`${info.id} 缺少前端样式地址`);
    const script = document.createElement("script");
    script.src = resourceUrl(info.frontendUrl, info.clientRevision);
    script.dataset.plugin = info.id;
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = resourceUrl(info.frontendCssUrl, info.clientRevision);
    stylesheet.dataset.plugin = info.id;
    stylesheet.dataset.revision = info.clientRevision;
    // 允许浏览器预取 CSS，但不能让新版样式影响仍在运行的旧组件。
    stylesheet.media = "not all";

    const javascriptReady = new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`无法加载 ${info.id} 的前端脚本`));
    });
    const stylesheetReady = new Promise<void>((resolve, reject) => {
      stylesheet.onload = () => resolve();
      stylesheet.onerror = () => reject(new Error(`无法加载 ${info.id} 的前端样式`));
    });
    document.head.append(stylesheet, script);

    try {
      // 等两个资源都收束再清理，避免 CSS 先失败、稍后的脚本又留下过期注册。
      const results = await Promise.allSettled([javascriptReady, stylesheetReady]);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      const factory = this.factories.get(info.id);
      if (!factory) throw new Error(`${info.id} 的脚本未注册模块工厂`);
      const dispose = () => stylesheet.remove();
      return {
        activate() {
          try {
            const plugin = factory((specifier) => {
              if (!Object.hasOwn(sharedModules, specifier)) {
                throw new Error(`${info.id} 请求了未提供的共享模块：${specifier}`);
              }
              return sharedModules[specifier];
            });
            if (typeof plugin.apply !== "function" || !Array.isArray(plugin.inject)) {
              throw new Error(`${info.id} 必须导出 inject 和 apply，而不是默认导出 React 页面`);
            }
            stylesheet.media = "all";
            return { plugin, dispose };
          } catch (error) {
            dispose();
            throw error;
          }
        },
        dispose,
      };
    } catch (error) {
      stylesheet.remove();
      throw error;
    } finally {
      script.remove();
      this.factories.delete(info.id);
    }
  }

  dispose() {
    if (window.__PLAYGROUND_MODULES__ === this.facade) delete window.__PLAYGROUND_MODULES__;
    this.factories.clear();
  }
}
