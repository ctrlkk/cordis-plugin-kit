import type { Context } from "cordis-plugin-sdk/client";
import { OneBotPage } from "./onebot-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({ id: "onebot.nav", order: 33, label: "OneBot", description: "QQ 机器人渠道" });
  ctx.slots.register({ name: "main", id: "onebot.page" }, OneBotPage);
}
