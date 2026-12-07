import type { Context } from "cordis-plugin-sdk/client";
import { WeixinPage } from "./weixin-page.tsx";

export { styles } from "./style.module.css?plugin";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({ id: "weixin.nav", order: 32, label: "Weixin", description: "微信机器人渠道" });
  ctx.slots.register({ name: "main", id: "weixin.page" }, WeixinPage);
}
