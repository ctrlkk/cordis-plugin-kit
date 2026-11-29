import type { Context } from "cordis-plugin-sdk/client";
import { DispatchPage } from "./dispatch-page.tsx";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({
    id: "message-dispatch.nav",
    order: 30,
    label: "消息调度",
    description: "按会话合并消息，交给 Agent",
  });
  ctx.slots.register({ name: "main", id: "message-dispatch.page" }, DispatchPage);
}
