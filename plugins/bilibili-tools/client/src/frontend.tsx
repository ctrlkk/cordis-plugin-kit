import type { Context } from "cordis-plugin-sdk/client";
import { BilibiliPage } from "./bilibili-page.tsx";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "bilibili-tools.nav",
    order: 41,
    label: "哔哩哔哩工具",
    description: "配置可选的哔哩哔哩账号会话",
  });
  ctx.slots.register({ name: "main", id: "bilibili-tools.page" }, BilibiliPage);
}
