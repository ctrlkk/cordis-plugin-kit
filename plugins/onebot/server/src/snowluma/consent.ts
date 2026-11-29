import { DEFAULT_SNOWLUMA_VERSION } from "snowluma";

/** 下载完成后、启动 SnowLuma 或 QQ 前调用；仅配置中明确同意协议才允许启动。 */
export async function ensureSnowLumaConsent(
  settings: { accept_agreement?: boolean },
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (settings.accept_agreement === true) return;

  const tag = encodeURIComponent(DEFAULT_SNOWLUMA_VERSION);
  throw new Error(
    [
      "未同意 SnowLuma EULA 和隐私政策，已取消启动 SnowLuma / QQ。",
      "请先阅读以下官方固定版本协议（非官方 QQ 工具可能带来账号风险）：",
      `EULA：https://github.com/SnowLuma/SnowLuma/blob/${tag}/EULA.md`,
      `隐私政策：https://github.com/SnowLuma/SnowLuma/blob/${tag}/PRIVACY.md`,
      "阅读并同意后，请在插件设置中勾选同意并保存，然后重新启用渠道：",
      '"accept_agreement": true',
    ].join("\n"),
  );
}
