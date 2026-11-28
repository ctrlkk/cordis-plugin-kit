import type { Context } from "cordis-plugin-sdk/client";
import { DispatchPage } from "./dispatch-page.tsx";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "main", id: "message-dispatch.page" }, DispatchPage);
}
