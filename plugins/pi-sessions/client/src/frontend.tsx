import type { Context } from "cordis-plugin-sdk/client";
import { SessionsPage } from "./components/sessions-page.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({ id: "pi-sessions.nav", order: 33, label: "Pi 会话", description: "查看会话记录文件" });
  ctx.slots.register({ name: "main", id: "pi-sessions.page" }, SessionsPage);
}
