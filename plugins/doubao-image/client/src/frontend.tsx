import type { Context } from "cordis-plugin-sdk/client";
import { DoubaoImagePage } from "./doubao-image-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "doubao-image.nav",
    order: 45,
    label: "豆包画图",
    description: "配置豆包网页版登录凭证与会话模式",
  });
  ctx.slots.register({ name: "main", id: "doubao-image.page" }, DoubaoImagePage);
}
