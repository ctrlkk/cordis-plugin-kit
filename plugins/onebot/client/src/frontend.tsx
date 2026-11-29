import type { Context } from "cordis-plugin-sdk/client";
import { OneBotNavigation } from "./onebot-navigation.tsx";
import { OneBotPage } from "./onebot-page.tsx";
export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "sidebar", id: "onebot.nav", order: 33 }, OneBotNavigation);
  ctx.slots.register({ name: "main", id: "onebot.page" }, OneBotPage);
}
