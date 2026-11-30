import { z } from "zod";
import type { PiSessionSettings } from "../../shared/types.ts";

export const settingsSchema = z.object({
  /** 自定义会话目录；留空时使用 pi-agent 插件的默认会话目录。 */
  sessionsDir: z.string().trim().max(1024),
});

export const defaults: PiSessionSettings = { sessionsDir: "" };
