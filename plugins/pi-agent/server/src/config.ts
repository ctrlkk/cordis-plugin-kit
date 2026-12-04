import { z } from "zod";
import {
  modelTextMaxLength,
  type PiAgentSettings,
  splitterMax,
  splitterMin,
  thinkingLevels,
} from "../../shared/status.ts";

const modelSchema = z.object({
  provider: z.string().trim().min(1).max(modelTextMaxLength),
  id: z.string().trim().min(1).max(modelTextMaxLength),
  thinking_level: z.enum(thinkingLevels),
});

const splitterSchema = z.object({
  enable: z.boolean(),
  max_length: z.number().int().min(splitterMin).max(splitterMax.max_length),
  max_sentence_num: z.number().int().min(splitterMin).max(splitterMax.max_sentence_num),
  max_split_num: z.number().int().min(splitterMin).max(splitterMax.max_split_num),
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
