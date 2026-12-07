import type { Context } from "cordis-plugin-sdk/client";
import { PiAgentPage } from "./pi-agent-page.tsx";

export { styles } from "./style.module.css?plugin";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({ id: "pi-agent.nav", order: 32, label: "Pi Agent", description: "对话 Agent" });
  ctx.slots.register({ name: "main", id: "pi-agent.page" }, PiAgentPage);
}
