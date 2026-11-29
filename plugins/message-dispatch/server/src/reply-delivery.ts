import type { ChannelReplyContext, MessagePart, ReplyOutput } from "message-contract";
import { sleep } from "utils/time";

export interface ReplyDeliveryOptions {
  delayMs?: number;
  /**
   * 把群聊文本中的 @昵称 解析为行内提及段。
   * OneBot 群聊需要结合用户表解析；其余渠道或未提供时不做解析。
   */
  resolveMentions?: (groups: MessagePart[][]) => MessagePart[][];
}

/** IM 平台通常将贴纸作为独立消息发送，不与文字合并。 */
function separateStickers(groups: readonly (readonly MessagePart[])[]) {
  return groups.flatMap((parts) => {
    const separated: MessagePart[][] = [];
    let current: MessagePart[] = [];
    for (const part of parts) {
      if (typeof part === "string" || part.type !== "sticker") {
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

/**
 * 发送回复消息。
 * @param output 回复消息。
 * @param ctx 回复上下文。
 * @param options 回复交付选项。
 */
export async function deliverReply(
  output: ReplyOutput,
  ctx: ChannelReplyContext,
  options: ReplyDeliveryOptions = {},
) {
  const groups = separateStickers(options.resolveMentions ? options.resolveMentions(output.groups) : output.groups);
  const delayMs = options.delayMs ?? 500;
  for (const parts of groups) {
    await ctx.reply(parts);
    await sleep(delayMs);
  }
}
