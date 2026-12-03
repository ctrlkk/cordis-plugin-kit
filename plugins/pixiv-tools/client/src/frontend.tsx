import type { Context } from "cordis-plugin-sdk/client";
import { PixivPage } from "./pixiv-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "pixiv-tools.nav",
    order: 44,
    label: "Pixiv 工具",
    description: "配置 Pixiv 登录 Cookie（PHPSESSID）",
  });
  ctx.slots.register({ name: "main", id: "pixiv-tools.page" }, PixivPage);
}
