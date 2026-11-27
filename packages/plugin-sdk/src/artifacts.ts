/** 构建工具发布的前端版本指针；宿主只读取它，不回调编译器。 */
export interface ClientArtifact {
  revision: string;
  error?: string;
}

export const clientArtifactFile = "client.json";
export const shellArtifactFile = "shell.json";
export const sourcePluginEntryPrefix = "/@playground/plugins/";
