import Schema from "@deepseek-ai/schemastery";
import { QQ_ID } from "./settings.ts";

export const Config = Schema.object({
  enabled: Schema.boolean().default(false).volatile(),
  mode: Schema.union(["builtin", "external"] as const)
    .default("builtin")
    .volatile(),
  accept_agreement: Schema.boolean().default(false).volatile(),
  download_snowluma: Schema.boolean()
    .default(false)
    .description("仅在取得 SnowLuma 著作权人的书面授权后启用自动下载")
    .volatile(),
  qq_id: Schema.string()
    .pattern(/^(?:[1-9]\d{4,9})?$/)
    .default("")
    .volatile(),
  ws_url: Schema.string().default("").volatile(),
  private_chats: Schema.array(Schema.string().pattern(QQ_ID)).default([]).volatile(),
  groups: Schema.array(Schema.string().pattern(QQ_ID)).default([]).volatile(),
});

type ConfigRefs = ReturnType<typeof Config>;

export function readConfig(config: ConfigRefs) {
  return {
    enabled: config.enabled.get(),
    mode: config.mode.get(),
    accept_agreement: config.accept_agreement.get(),
    download_snowluma: config.download_snowluma.get(),
    qq_id: config.qq_id.get(),
    ws_url: config.ws_url.get(),
    private_chats: Array.from(config.private_chats.get()),
    groups: Array.from(config.groups.get()),
  };
}
