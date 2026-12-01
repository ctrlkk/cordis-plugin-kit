/** Host 与浏览器共用的协议，不依赖 Node、DOM 或 Cordis 上下文。 */
export interface PluginManifest {
  id: string;
  name: string;
  description: string;
}

export interface PluginInfo extends PluginManifest {
  enabled: boolean;
  state: string;
  /** 插件提供的能力侧；至少存在一侧。纯前端插件没有后端 Fiber，启用后即为 ACTIVE。 */
  hasBackend: boolean;
  hasFrontend: boolean;
  /** 后端 Fiber 的装载版本，与前端源码更新分开。 */
  revision: string;
  clientRevision: string;
  frontendUrl: string;
  frontendCssUrl?: string;
  clientBuildError?: string;
  error?: string;
}

export interface HostEvent {
  time: string;
  message: string;
}

/** SSE 建连及每次变更都发送完整快照，断线重连不依赖补发历史事件。 */
export interface HostSnapshot {
  plugins: PluginInfo[];
  events: HostEvent[];
  /** 应用壳构建成功后变化，与插件自身的热替换版本独立。 */
  shellRevision?: string;
}
