import type { Context } from "cordis-plugin-sdk/client";
import { QQBotPage } from "./qqbot-page.tsx";
export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "main", id: "qqbot.page" }, QQBotPage);
}
