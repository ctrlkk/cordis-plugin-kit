import { randomUUID } from "node:crypto";
import type { Message } from "@deepseek-ai/cordis";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { z } from "zod";
import { type LogEntry, type LogPage, logLevels } from "../../shared/logs.ts";

const querySchema = z.object({
  source: z.string().max(200).optional(),
  level: z.enum(logLevels).optional(),
  after: z
    .string()
    .regex(/^[a-f0-9-]{36}:\d{1,16}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const displayFields = [
  "event",
  "messageId",
  "turnId",
  "channel",
  "outcome",
  "messageCount",
  "durationMs",
  "debounceMs",
  "httpStatus",
  "closeCode",
  "code",
  "agent",
  "appId",
  "enabled",
  "reason",
  "url",
  "toolName",
  "stopReason",
  "isError",
  "error",
  "attempt",
  "path",
  "count",
  "date",
  "length",
  "model",
  "status",
];

function toEntry(record: Message): LogEntry {
  const [message, metadata] = record.args;
  const fields: LogEntry["fields"] = {};
  // Cordis 保留了原始参数；只输出显式用于诊断的字段，不展开 Error、对象或格式化参数。
  if (typeof message === "string" && metadata && typeof metadata === "object") {
    for (const key of displayFields) {
      const value = Object.getOwnPropertyDescriptor(metadata, key)?.value;
      if (typeof value === "string") fields[key] = value.slice(0, 256);
      if (typeof value === "number" && Number.isFinite(value)) fields[key] = value;
    }
  }
  return {
    sequence: record.sn,
    time: new Date(record.ts).toISOString(),
    source: record.name,
    level: record.type,
    message: typeof message === "string" ? message.slice(0, 1000) : "日志未提供可展示的文本",
    fields,
  };
}

export default {
  name: "logging",
  inject: ["webui"],
  apply(ctx, { id }) {
    const logger = ctx.logger;
    const generation = randomUUID();
    const app = new Hono();

    app.get("/", (c) => {
      c.header("Cache-Control", "no-store");
      const query = querySchema.safeParse(c.req.query());
      if (!query.success) return c.json({ error: "日志筛选条件或游标无效。" }, 400);
      const { after, level, source, limit } = query.data;
      const [previousGeneration, sequence] = after?.split(":") ?? [];
      const since = Number(sequence);
      const buffer = logger.buffer;
      const latest = buffer.at(-1)?.sn ?? 0;
      const oldest = buffer[0]?.sn ?? 1;
      const reset =
        previousGeneration !== generation ||
        since > latest ||
        (buffer.length >= logger.bufferSize && since < oldest - 1);
      const sources = [...new Set(buffer.map((record) => record.name))].sort();
      const matches = buffer.filter(
        (record) =>
          (reset || record.sn > since) && (!source || record.name === source) && (!level || record.type === level),
      );
      const records = reset ? matches.slice(-limit) : matches.slice(0, limit);
      const more = !reset && matches.length > records.length;
      // 没有更多匹配项时跳过已检查的不匹配条目；分批读取时只推进到已返回的位置。
      const next = more ? records.at(-1)!.sn : latest;
      return c.json({
        entries: records.map(toEntry),
        sources,
        cursor: `${generation}:${next}`,
        reset,
        more,
      } satisfies LogPage);
    });

    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
