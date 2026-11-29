import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { OneBotClient, OneBotGroupMessageEvent, OneBotPrivateMessageEvent, OutgoingVideoSegment } from "onebot";

const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024;
const FILE_RETENTION_MS = 5 * 60 * 1000;
const VIDEO_SEND_TIMEOUT_MS = 5 * 60 * 1000;

type MessageTarget =
  | Pick<OneBotPrivateMessageEvent, "message_type" | "user_id">
  | Pick<OneBotGroupMessageEvent, "message_type" | "group_id">;

type StreamUploadAck = {
  type: "stream";
  status: "chunk_received";
  stream_id: string;
  received_chunks: number;
  total_chunks: number;
};

type StreamUploadComplete = {
  type: "response";
  status: "file_complete";
  stream_id: string;
  received_chunks: number;
  total_chunks: number;
  file_path: string;
  file_name: string;
  file_size: number;
  sha256: string;
};

function isUploadAck(value: unknown): value is StreamUploadAck {
  if (typeof value !== "object" || value === null) return false;
  const ack = value as Record<string, unknown>;
  return ack.type === "stream" && ack.status === "chunk_received";
}

function isUploadComplete(value: unknown): value is StreamUploadComplete {
  if (typeof value !== "object" || value === null) return false;
  const result = value as Record<string, unknown>;
  return (
    result.type === "response" &&
    result.status === "file_complete" &&
    typeof result.file_path === "string" &&
    typeof result.file_name === "string" &&
    typeof result.file_size === "number" &&
    typeof result.sha256 === "string"
  );
}

/**
 * 通过 SnowLuma v2.2.1 Stream Action 分块上传，返回 SnowLuma 主机上的文件路径。
 * OneBot 消息仍是 JSON，因此每个有限大小的数据块会单独 Base64 编码。
 */
async function uploadOneBotFile(
  client: Pick<OneBotClient, "call">,
  filePath: string,
  fileName: string,
  signal?: AbortSignal,
) {
  const handle = await open(filePath, "r");
  let streamId: string | undefined;

  try {
    const { size: fileSize } = await handle.stat();
    if (!Number.isSafeInteger(fileSize) || fileSize < 0 || fileSize > MAX_FILE_BYTES) {
      throw new Error(`文件大小超出 OneBot 流式上传限制（最大 ${MAX_FILE_BYTES} 字节）`);
    }

    streamId = randomUUID();
    const totalChunks = Math.max(1, Math.ceil(fileSize / CHUNK_BYTES));
    const hash = createHash("sha256");
    for (let index = 0, offset = 0; index < totalChunks; index++) {
      signal?.throwIfAborted();
      const chunkSize = fileSize === 0 ? 0 : Math.min(CHUNK_BYTES, fileSize - offset);
      const chunk = Buffer.allocUnsafe(chunkSize);
      let filled = 0;
      while (filled < chunkSize) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(chunk, filled, chunkSize - filled, offset + filled);
        if (bytesRead === 0) throw new Error("文件在上传过程中被截断");
        filled += bytesRead;
      }
      hash.update(chunk);

      const ack: StreamUploadAck = await client.call<StreamUploadAck>(
        "upload_file_stream",
        {
          stream_id: streamId,
          filename: fileName,
          total_chunks: totalChunks,
          file_size: fileSize,
          file_retention: FILE_RETENTION_MS,
          chunk_index: index,
          chunk_data: chunk.toString("base64"),
        },
        signal ? { signal } : undefined,
      );
      if (
        !isUploadAck(ack) ||
        ack.stream_id !== streamId ||
        ack.total_chunks !== totalChunks ||
        ack.received_chunks !== index + 1
      ) {
        throw new Error("OneBot 流式上传返回了不匹配的分块确认");
      }
      offset += chunkSize;
    }

    signal?.throwIfAborted();
    if ((await handle.stat()).size !== fileSize) throw new Error("文件在上传过程中发生变化");
    const expectedSha256 = hash.digest("hex");
    const result: StreamUploadComplete = await client.call<StreamUploadComplete>(
      "upload_file_stream",
      { stream_id: streamId, expected_sha256: expectedSha256, is_complete: true },
      signal ? { signal } : undefined,
    );
    if (
      !isUploadComplete(result) ||
      result.stream_id !== streamId ||
      result.received_chunks !== totalChunks ||
      result.total_chunks !== totalChunks ||
      result.file_size !== fileSize ||
      result.file_path.length === 0 ||
      !/^[a-f0-9]{64}$/i.test(result.sha256) ||
      result.sha256.toLowerCase() !== expectedSha256
    ) {
      throw new Error("OneBot 流式上传完成信息无效");
    }
    return { remotePath: result.file_path, fileSize };
  } catch (error) {
    // 未完成的临时上传会在服务端超时清理；主动取消时不重置，避免与在途分块竞态。
    if (streamId && !signal?.aborted) {
      await client
        .call("upload_file_stream", { stream_id: streamId, reset: true }, { timeoutMs: 5_000 })
        .catch(() => undefined);
    }
    throw error;
  } finally {
    await handle.close();
  }
}

export async function sendOneBotFile(
  client: Pick<OneBotClient, "call">,
  target: MessageTarget,
  filePath: string,
  fileName: string,
  signal?: AbortSignal,
) {
  const { remotePath, fileSize } = await uploadOneBotFile(client, filePath, fileName, signal);
  signal?.throwIfAborted();
  if (target.message_type === "group") {
    await client.call(
      "upload_group_file",
      { group_id: target.group_id, file: remotePath, name: fileName, upload_file: true },
      signal ? { signal } : undefined,
    );
  } else {
    await client.call(
      "upload_private_file",
      { user_id: target.user_id, file: remotePath, name: fileName, upload_file: true },
      signal ? { signal } : undefined,
    );
  }
  return { fileName, fileSize };
}

export async function sendOneBotVideo(
  client: Pick<OneBotClient, "call" | "sendGroupMessage" | "sendPrivateMessage">,
  target: MessageTarget,
  filePath: string,
  fileName: string,
  signal?: AbortSignal,
) {
  const { remotePath } = await uploadOneBotFile(client, filePath, fileName, signal);
  signal?.throwIfAborted();
  const message: OutgoingVideoSegment = { type: "video", data: { file: remotePath } };
  // 发消息时 SnowLuma 还要把视频上传到 QQ，可能超过默认的请求超时。
  const options = { timeoutMs: VIDEO_SEND_TIMEOUT_MS, ...(signal ? { signal } : {}) };
  return target.message_type === "group"
    ? await client.sendGroupMessage(target.group_id, message, options)
    : await client.sendPrivateMessage(target.user_id, message, options);
}
