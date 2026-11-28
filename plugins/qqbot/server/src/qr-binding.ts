import type { Logger } from "@deepseek-ai/cordis";
import { startQQBotQrLogin, type QQBotQrCredentials } from "qqbot";
import type { BindingStatus } from "../../shared/status.ts";

export function createBinding(save: (credentials: QQBotQrCredentials) => void, logger: Logger) {
  let status: BindingStatus = { state: "idle" };
  let active: AbortController | undefined;

  return {
    status: () => status,
    start() {
      if (active) return;
      const task = new AbortController();
      active = task;
      status = { state: "starting" };
      startQQBotQrLogin({
        onQrUrl(url) {
          if (active === task) status = { state: "waiting", url };
        },
        onExpired() {
          if (active === task) status = { state: "starting" };
        },
        onError() {
          if (active !== task) return;
          active = undefined;
          status = { state: "error", message: "无法完成 QQ 扫码绑定，请检查网络后重试。" };
          logger.warn(status.message, { event: "binding.failed" });
        },
        onSuccess(credentials) {
          if (active !== task) return;
          active = undefined;
          try {
            save(credentials);
            status = { state: "bound" };
            logger.info("QQ 扫码绑定成功", { event: "binding.completed" });
          } catch {
            status = { state: "error", message: "无法保存 QQ Bot 凭证，请检查插件数据目录后重试。" };
            logger.error(status.message, { event: "binding.save.failed" });
          }
        },
      }, { signal: AbortSignal.any([task.signal, AbortSignal.timeout(5 * 60_000)]) });
    },
    cancel() {
      active?.abort();
      active = undefined;
      status = { state: "idle" };
    },
  };
}
