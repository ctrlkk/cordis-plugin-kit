import type { Logger } from "@deepseek-ai/cordis";
import type {
  AgentCapabilities,
  AgentCapability,
  ChannelPart,
  ChannelReplyContext,
  MessagePart,
  ReplyOutput,
} from "message-contract";
import { sleep } from "utils/time";

export interface ReplyDeliveryOptions {
  capabilities: AgentCapabilities;
  logger: Logger;
  delayMs?: number;
  /**
   * 把群聊文本中的 @昵称 解析为行内提及段。
   * OneBot 群聊需要结合用户表解析；其余渠道或未提供时不做解析。
   */
  resolveMentions?: (groups: ChannelPart[][]) => ChannelPart[][];
}

function separateStandalone(groups: MessagePart[][], capabilities: ReadonlyMap<string, AgentCapability>) {
  return groups.flatMap((parts) => {
    const separated: MessagePart[][] = [];
    let current: MessagePart[] = [];
    for (const part of parts) {
      if (typeof part === "string" || part.type !== "capability" || !capabilities.get(part.name)?.standalone) {
        current.push(part);
        continue;
      }
      if (current.length) separated.push(current);
      separated.push([part]);
      current = [];
    }
    if (current.length) separated.push(current);
    return separated;
  });
}

export async function deliverReply(output: ReplyOutput, ctx: ChannelReplyContext, options: ReplyDeliveryOptions) {
  const { logger, resolveMentions, delayMs = 500 } = options;
  const capabilities = new Map(options.capabilities.list().map((capability) => [capability.name, capability]));
  const groups: ChannelPart[][] = [];
  for (const parts of separateStandalone(output.groups, capabilities)) {
    const resolved: ChannelPart[] = [];
    for (const part of parts) {
      if (typeof part === "string" || part.type !== "capability") {
        resolved.push(part);
        continue;
      }
      try {
        const replacement = await capabilities.get(part.name)?.resolve?.(part.data, part.raw);
        resolved.push(...(replacement ?? [part.raw]));
      } catch (error) {
        logger.error("解析能力片段失败", {
          event: "capability.resolve.failed",
          capability: part.name,
          reason: String(error),
        });
        resolved.push(part.raw);
      }
    }
    groups.push(resolved);
  }

  for (const parts of resolveMentions ? resolveMentions(groups) : groups) {
    if (parts.length === 0) continue;
    await ctx.reply(parts);
    await sleep(delayMs);
  }
}
