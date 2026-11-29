import type { Context } from "cordis-plugin-sdk/client";
import { DispatchNavigation } from "./dispatch-navigation.tsx";
import { DispatchPage } from "./dispatch-page.tsx";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "sidebar", id: "message-dispatch.nav", order: 30 }, DispatchNavigation);
  ctx.slots.register({ name: "main", id: "message-dispatch.page" }, DispatchPage);
}
