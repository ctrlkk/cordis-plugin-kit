import type { Context } from "cordis-plugin-sdk/client";
import { WeixinNavigation } from "./weixin-navigation.tsx";
import { WeixinPage } from "./weixin-page.tsx";
export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "sidebar", id: "weixin.nav", order: 32 }, WeixinNavigation);
  ctx.slots.register({ name: "main", id: "weixin.page" }, WeixinPage);
}
