import type { Context } from "cordis-plugin-sdk/client";
import { JmPage } from "./jm-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "jm-tools.nav",
    order: 40,
    label: "JM 工具",
    description: "配置 JM 站点的 API 与图片域名",
  });
  ctx.slots.register({ name: "main", id: "jm-tools.page" }, JmPage);
}
