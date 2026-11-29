import type { AtPart, MessagePart } from "message-contract";

export type PlainReplyPart = Exclude<MessagePart, AtPart>;

/** 用于不能混发图文的渠道：合并相邻文本，遇到媒体则按原顺序单独发送。 */
export async function replyWithSeparateMedia(
  parts: readonly MessagePart[],
  sendPart: (part: PlainReplyPart) => Promise<unknown>,
) {
  let text = "";
  let result: unknown;
  for (const part of parts) {
    if (typeof part === "string" || part.type === "at") {
      text += typeof part === "string" ? part : part.raw;
      continue;
    }
    const caption = text.trim();
    if (caption) result = await sendPart(caption);
    text = "";
    result = await sendPart(part);
  }
  const tail = text.trim();
  return tail ? await sendPart(tail) : result;
}
