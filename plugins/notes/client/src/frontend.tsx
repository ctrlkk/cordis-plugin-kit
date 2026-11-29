import type { ClientConfig, Context } from "cordis-plugin-sdk/client";
import { NotesPage } from "./components/notes-page.tsx";
import { NotesSummary } from "./components/notes-summary.tsx";

export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context, _config: ClientConfig) {
  ctx.slots.registerNav({ id: "notes.nav", order: 10, label: "中文便签", description: "记录想法，本地持久保存" });
  ctx.slots.register({ name: "main", id: "notes.page" }, NotesPage);
  ctx.slots.register({ name: "dashboard", id: "notes.summary", order: 10 }, NotesSummary);
}
