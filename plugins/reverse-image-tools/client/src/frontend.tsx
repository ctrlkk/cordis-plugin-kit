import type { Context } from "cordis-plugin-sdk/client";
import { ReverseImagePage } from "./reverse-image-page.tsx";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "reverse-image-tools.nav",
    order: 45,
    label: "以图搜图",
    description: "配置豆包搜索 API Key（火山引擎联网搜索）",
  });
  ctx.slots.register({ name: "main", id: "reverse-image-tools.page" }, ReverseImagePage);
}
