import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WeixinSyncBufferStore } from "weixin";

/**
 * 把微信长轮询的 get_updates_buf 按账号落盘，重启后从上次位置继续拉取，不重复消费旧消息。
 * 原型来自 fatfish 的 weixin-sync-store，这里改为落在插件数据目录内。
 */
export function createFileSyncBufferStore(dataDir: string, accountId: string): WeixinSyncBufferStore {
  const safeAccountId = accountId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const syncPath = join(dataDir, "accounts", `${safeAccountId}.sync.json`);

  return {
    async load() {
      try {
        return (JSON.parse(await readFile(syncPath, "utf8")) as { get_updates_buf?: string }).get_updates_buf ?? "";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    },
    async save(value: string) {
      await mkdir(join(syncPath, ".."), { recursive: true });
      const temporaryPath = `${syncPath}.tmp-${process.pid}`;
      try {
        await writeFile(temporaryPath, JSON.stringify({ get_updates_buf: value }), "utf8");
        await rename(temporaryPath, syncPath);
      } catch {
        await unlink(temporaryPath).catch(() => undefined);
        throw new Error("微信同步游标保存失败，请检查插件数据目录后重试。");
      }
    },
  };
}
