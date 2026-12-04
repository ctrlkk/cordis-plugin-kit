import { z } from "zod";
import {
  type ModelSelection,
  type PiAgentSettings,
  type SplitterSettings,
  thinkingLevels,
} from "../../shared/status.ts";

const modelSchema = z.object({
  provider: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  thinking_level: z.enum(thinkingLevels),
});

const splitterSchema = z.object({
  enable: z.boolean(),
  max_length: z.number().int().min(1).max(100_000),
  max_sentence_num: z.number().int().min(1).max(1000),
  max_split_num: z.number().int().min(1).max(100),
  remove_bracketed_narration: z.boolean(),
});

export const settingsSchema = z.object({
  enabled: z.boolean(),
  model: modelSchema,
  splitter: splitterSchema,
});

/** 首次启动的占位模型：需要用户按自己的 Pi 配置填写。 */
export const defaults: PiAgentSettings = {
  enabled: false,
  model: { provider: "openai", id: "gpt-5.4", thinking_level: "high" },
  splitter: {
    enable: true,
    max_length: 512,
    max_sentence_num: 10,
    max_split_num: 3,
    remove_bracketed_narration: true,
  },
};
