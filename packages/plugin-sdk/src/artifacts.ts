/** 构建工具发布的前端版本指针；宿主只读取它，不回调编译器。 */
export interface ClientArtifact {
  revision: string;
  error?: string;
}

export const clientArtifactFile = "client.json";
export const shellArtifactFile = "shell.json";
export const sourcePluginEntryPrefix = "/@playground/plugins/";
export const sourcePluginUpdateEvent = "cordis:source-plugin-update";

// 相对于插件的 server 和 client 包根目录。
export const pluginBackendSourceEntry = "src/backend.ts";
export const pluginFrontendSourceEntry = "src/frontend.tsx";
