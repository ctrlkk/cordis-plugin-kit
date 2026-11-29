import type { Context } from "cordis-plugin-sdk/client";
import { PiAgentNavigation } from "./pi-agent-navigation.tsx";
import { PiAgentPage } from "./pi-agent-page.tsx";
export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "sidebar", id: "pi-agent.nav", order: 32 }, PiAgentNavigation);
  ctx.slots.register({ name: "main", id: "pi-agent.page" }, PiAgentPage);
}
