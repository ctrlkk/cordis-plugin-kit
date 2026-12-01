import { basename } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { ChannelPart, ChannelReplyContext, UnifiedInboundMessage } from "message-contract";
import { INLINE_MEDIA_LIMIT, type ReplyMedia } from "message-kit";
import type {
  OneBotClient,
  OneBotEventContext,
  OneBotGroupMessageEvent,
  OneBotIncomingMessageSegment,
  OneBotMessageEvent,
  OneBotOutgoingMessageSegment,
  OutgoingVideoSegment,
} from "onebot";
import { sendOneBotFile, sendOneBotVideo } from "./onebot-file.ts";
import { videoThumbnail } from "./video-thumbnail.ts";

export type MediaSettings = { receive_image: boolean; receive_video: boolean; receive_audio: boolean };

export function guessFileType(fileName: string): "image" | "video" | "audio" | "other" {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "ico"].includes(ext)) return "image";
  if (["mp4", "avi", "mov", "mkv", "webm", "flv", "wmv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "flac", "aac", "silk", "amr"].includes(ext)) return "audio";
  return "other";
}

function exceedsSize(fileSize: number | string | undefined, limit: number): boolean {
  const size = Number(fileSize);
  return Number.isFinite(size) && size > limit;
}

export async function replyOneBot(
  ctx: Pick<OneBotEventContext<OneBotMessageEvent>, "event" | "client" | "reply">,
  parts: readonly ChannelPart[],
  replyMedia: ReplyMedia,
  logger: Logger,
  signal?: AbortSignal,
) {
  let segments: OneBotOutgoingMessageSegment[] = [];
  let inlineMediaBytes = 0;
  let result: unknown;
  const addText = (text: string) => {
    if (text) segments.push({ type: "text", data: { text } });
  };
  const flush = async () => {
    const first = segments[0];
    if (!first) return;
    signal?.throwIfAborted();
    if (segments.some((segment) => segment.type !== "text" || segment.data.text.trim())) {
      if (segments.length === 1) result = await ctx.reply(first.type === "text" ? first.data.text : first);
      else result = await ctx.reply(segments);
    }
    segments = [];
    inlineMediaBytes = 0;
  };

  for (const part of parts) {
    signal?.throwIfAborted();
    if (typeof part === "string") {
      addText(part);
      continue;
    }
    if (part.type === "at") {
      segments.push({ type: "at", data: { qq: part.userId } });
      continue;
    }
    if (part.type === "file") {
      await flush();
      result = await sendOneBotFile(
        ctx.client,
        ctx.event,
        part.filePath,
        part.fileName || basename(part.filePath),
        signal,
      );
      continue;
    }

    const media = await replyMedia.openMedia(part, signal);
    signal?.throwIfAborted();
    if (!media) {
      addText(part.raw);
      continue;
    }
    if (part.type !== "sticker" && media.file.size > INLINE_MEDIA_LIMIT) {
      await flush();
      const send = part.type === "video" ? sendOneBotVideo : sendOneBotFile;
      result = await send(ctx.client, ctx.event, media.filePath, media.fileName, signal);
      continue;
    }

    // 多个小媒体合发也不能无限叠加，控制在原有单个 Data URL 的大小预算内。
    if (inlineMediaBytes + media.file.size > INLINE_MEDIA_LIMIT) await flush();
    const url = await replyMedia.readDataUrl(media.file);
    signal?.throwIfAborted();
    if (!url) {
      addText(part.raw);
      continue;
    }
    inlineMediaBytes += media.file.size;
    if (part.type === "video") {
      const thumb = await videoThumbnail(media.file, logger);
      segments.push({ type: "video", data: { url, thumb } } satisfies OutgoingVideoSegment);
    } else {
      const data = part.type === "sticker" ? { url, sub_type: 1, summary: part.alt } : { url };
      segments.push({ type: "image", data });
    }
  }
  await flush();
  return result;
}

export async function parseOneBotMessage(
  segments: OneBotIncomingMessageSegment[],
  getNickname: (qq: number) => Promise<string>,
  getMessage: (id: number) => Promise<{ userId: number; message: OneBotIncomingMessageSegment[] } | null>,
  getRecordDataUrl: (file: string) => Promise<string | undefined>,
  allowVideo: boolean,
  media: MediaSettings,
  selfId: string,
  logger: Logger,
): Promise<UnifiedInboundMessage[]> {
  const messages: UnifiedInboundMessage[] = [];
  for (const seg of segments) {
    if (seg.type === "text") {
      messages.push({ type: "text", text: seg.data.text });
    } else if (seg.type === "at") {
      if (seg.data.qq === "all") {
        messages.push({ type: "at", data: { userId: "all", nickname: "全体成员" } });
        continue;
      }
      const nickname = await getNickname(Number(seg.data.qq));
      messages.push({ type: "at", data: { userId: seg.data.qq, nickname: nickname ?? " " } });
    } else if (seg.type === "image") {
      if (!media.receive_image) continue;
      const url = seg.data.url!;
      if (exceedsSize(seg.data.file_size, 5 * 1024 * 1024)) {
        logger.info("忽略图片，大小超过5MB", { event: "message.media.skipped", url: seg.data.url });
      } else {
        messages.push({ type: "image", data: { url } });
      }
    } else if (seg.type === "video") {
      if (!media.receive_video || !allowVideo) continue;
      const url = seg.data.url!;
      if (exceedsSize(seg.data.file_size, 20 * 1024 * 1024)) {
        logger.info("忽略视频，大小超过20MB", { event: "message.media.skipped", url });
      } else {
        messages.push({ type: "video", data: { url } });
      }
    } else if (seg.type === "record") {
      if (!media.receive_audio) continue;
      const url = await getRecordDataUrl(seg.data.file);
      if (!url) {
        logger.warn("语音消息缺少可用音频内容，跳过处理", { event: "message.record.skipped", file: seg.data.file });
      } else if (exceedsSize(seg.data.file_size, 5 * 1024 * 1024)) {
        logger.info("忽略语音，大小超过5MB", { event: "message.media.skipped", file: seg.data.file });
      } else {
        messages.push({ type: "audio", data: { url } });
      }
    } else if (seg.type === "file") {
      if (!media.receive_audio || guessFileType(seg.data.file) !== "audio") continue;

      const url = seg.data.url;
      if (!url) continue;
      if (exceedsSize(seg.data.file_size, 5 * 1024 * 1024)) {
        logger.info("忽略音频文件，大小超过5MB", {
          event: "message.media.skipped",
          fileId: seg.data.file_id,
          fileName: seg.data.file,
        });
      } else {
        messages.push({ type: "audio", data: { url } });
      }
    } else if (seg.type === "json") {
      messages.push({ type: "json", data: { json: seg.data.data } });
    } else if (seg.type === "reply") {
      const result = await getMessage(Number(seg.data.id));
      if (!result) continue;
      const inner = await parseOneBotMessage(
        result.message,
        getNickname,
        () => Promise.resolve(null),
        getRecordDataUrl,
        allowVideo,
        media,
        selfId,
        logger,
      );
      if (inner.length === 0) continue;
      if (String(result.userId) === selfId) {
        messages.push({ type: "reply", data: { segments: inner } });
        continue;
      }
      const nickname = await getNickname(result.userId);
      messages.push({ type: "reply", data: { userId: String(result.userId), nickname, segments: inner } });
    }
  }
  return messages;
}

/** 群聊/私聊成员昵称；群成员信息失败时回退到陌生人信息。 */
export function createNicknameResolver(client: OneBotClient, event: OneBotMessageEvent) {
  return async (qq: number): Promise<string> => {
    try {
      if (event.message_type === "group") {
        const { nickname } = await client.getGroupMemberInfo(Number(event.group_id), qq);
        return nickname;
      }
      const { nickname } = await client.getStrangerInfo(qq);
      return nickname;
    } catch {
      return "";
    }
  };
}

export type { OneBotGroupMessageEvent };
