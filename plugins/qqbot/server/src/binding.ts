import { startQQBotQrLogin, type QQBotQrCredentials } from "@fatfish/qqbot";
import type { QQBotBindingStatus } from "../../shared/types.ts";

const BINDING_WINDOW_MS = 5 * 60_000;

export function createQQBotBinding(saveCredentials: (credentials: QQBotQrCredentials) => void) {
  let binding: QQBotBindingStatus = { status: "idle" };
  let active: AbortController | undefined;

  function start() {
    if (active) return;

    const controller = new AbortController();
    const deadline = AbortSignal.timeout(BINDING_WINDOW_MS);
    const signal = AbortSignal.any([controller.signal, deadline]);
    active = controller;
    binding = { status: "creating" };

    function finish(next: QQBotBindingStatus) {
      if (active !== controller) return;
      active = undefined;
      binding = next;
      controller.abort();
    }

    startQQBotQrLogin({
      onQrUrl(url) {
        if (active === controller && !signal.aborted) binding = { status: "waiting", url };
      },
      onExpired() {
        if (active === controller && !signal.aborted) binding = { status: "creating" };
      },
      onSuccess(credentials) {
        if (active !== controller || signal.aborted) return;
        try {
          saveCredentials(credentials);
        } catch {
          finish({ status: "error", error: "无法保存扫码取得的凭证，请检查插件数据目录后重试。" });
          return;
        }
        finish({ status: "bound" });
      },
      onError() {
        finish(deadline.aborted
          ? { status: "expired" }
          : { status: "error", error: "无法完成 QQ Bot 扫码绑定，请稍后重试。" });
      },
    }, { signal });
  }

  function cancel() {
    const controller = active;
    active = undefined;
    binding = { status: "idle" };
    controller?.abort();
  }

  return { start, cancel, snapshot: () => binding };
}
