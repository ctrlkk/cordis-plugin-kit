import { z } from "zod";

/** 域名格式：主机名或完整来源（https:// 前缀可选）。 */
const domainSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^(https?:\/\/)?[a-z0-9.-]+(:\d+)?$/i, "域名格式无效");

/** 持久化在插件数据目录中的配置：域名留空用内置域名，账号留空则不登录。 */
export const configSchema = z.object({
  api_domains: z.array(domainSchema).max(20),
  image_domains: z.array(domainSchema).max(20),
  username: z.string().trim().max(100).default(""),
  password: z.string().max(200).default(""),
});

export type JmConfig = z.infer<typeof configSchema>;

/** 保存配置时的请求体：username/password 均可选。密码留空（或不传）表示保持已保存的密码不变。 */
export const configInputSchema = configSchema.extend({
  username: z.string().trim().max(100).optional(),
  password: z.string().max(200).optional(),
});

export type JmConfigInput = z.infer<typeof configInputSchema>;

export const configDefaults: JmConfig = { api_domains: [], image_domains: [], username: "", password: "" };
