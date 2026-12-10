import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent-default-model";
import { createAssistantMessage, createUserMessage, type RequestMessage } from "@deepseek-ai/dsh-llm";
import type { OneBotEventContext, OneBotMessageEvent } from "onebot";

const MAX_SESSIONS = 64;
const MAX_PENDING = 4;
const MAX_TURNS = 6;

type Conversation = { messages: RequestMessage[]; tail: Promise<void>; pending: number };

export function createChat(ctx: Context, allowPrivate: string[], allowGroups: string[]) {
  const privateIds = new Set(allowPrivate);
  const groupIds = new Set(allowGroups);
  const conversations = new Map<string, Conversation>();
  const logger = ctx.logger();

  return function onMessage(event: OneBotMessageEvent, bot: OneBotEventContext, selfId: string, signal: AbortSignal) {
    if (event.post_type !== "message" || String(event.self_id) !== selfId || String(event.user_id) === selfId) return;
    const sender = String(event.user_id);
    const isGroup = event.message_type === "group";
    if (!Array.isArray(event.message)) return;
    if (isGroup) {
      if (!groupIds.has(String(event.group_id))) return;
      if (!event.message.some((part) => part?.type === "at" && String(part.data?.qq) === selfId)) return;
    } else if (!privateIds.has(sender)) {
      return;
    }
    const text = event.message
      .flatMap((part) => (part?.type === "text" && typeof part.data?.text === "string" ? [part.data.text] : []))
      .join("")
      .trim()
      .slice(0, 4000);
    if (!text) return;

    const id = isGroup ? `group:${event.group_id}` : `private:${sender}`;
    let session = conversations.get(id);
    if (!session) {
      if (conversations.size >= MAX_SESSIONS) {
        const idle = [...conversations].find(([, value]) => value.pending === 0);
        if (!idle) return;
        conversations.delete(idle[0]);
      }
      session = { messages: [], tail: Promise.resolve(), pending: 0 };
    }
    if (session.pending >= MAX_PENDING) return;
    conversations.delete(id);
    conversations.set(id, session);
    const conversation = session;
    conversation.pending++;
    conversation.tail = conversation.tail
      .then(async () => {
        signal.throwIfAborted();
        const reply = (text: string) => bot.reply([{ type: "text", data: { text } }], { signal });
        try {
          const selection = ctx.agentDefaultModel.currentSelection();
          const user = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text }] });
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
          let answer = "";
          let completed = false;
          for await (const chunk of ctx.llm.stream({
            ...selection,
            messages: [...conversation.messages, user],
            maxTokens: 1024,
            signal: deadline,
          })) {
            if (chunk.type === "text-delta") answer = (answer + chunk.text).slice(0, 1800);
            if (chunk.type === "finish") {
              completed = chunk.reason.kind === "stop" || chunk.reason.kind === "max-tokens";
            }
          }
          deadline.throwIfAborted();
          answer = answer.trim();
          if (!completed || !answer) throw new Error("没有收到模型回复");
          const assistant = createAssistantMessage({
            source: { provider: selection.provider, model: selection.model },
            content: [{ type: "text", text: answer }],
          });
          await reply(answer);
          conversation.messages = [...conversation.messages, user, assistant].slice(-MAX_TURNS * 2);
        } catch {
          if (signal.aborted) return;
          logger.warn("QQ 对话失败，请检查 DSH 默认模型和 OneBot 连接");
          await reply("暂时无法完成回复，请稍后再试。").catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => {
        conversation.pending--;
      });
  };
}
