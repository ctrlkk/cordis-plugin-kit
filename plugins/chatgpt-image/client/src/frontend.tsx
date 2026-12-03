import type { Context } from "cordis-plugin-sdk/client";
import { ChatGPTImagePage } from "./chatgpt-image-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "chatgpt-image.nav",
    order: 46,
    label: "ChatGPT 画图",
    description: "配置 ChatGPT Codex 凭证",
  });
  ctx.slots.register({ name: "main", id: "chatgpt-image.page" }, ChatGPTImagePage);
}
