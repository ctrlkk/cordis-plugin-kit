/** 回复消息片段：文本为 string，其余为带语义的结构化片段。 */
export interface AtPart {
  type: "at";
  userId: string;
  raw: string;
}

export interface ImagePart {
  type: "image";
  raw: string;
  href: string;
  alt: string;
}

export interface VideoPart {
  type: "video";
  raw: string;
  href: string;
}

export interface StickerPart {
  type: "sticker";
  raw: string;
  name: string;
}

/** 显式文件附件，不用于表示需要分块传输的图片或视频。 */
export interface FilePart {
  type: "file";
  raw: string;
  filePath: string;
  fileName: string;
}

export type MessagePart = string | AtPart | ImagePart | VideoPart | StickerPart | FilePart;

export interface ReplyOutput {
  /** 每组尽量作为一条消息发送，组间保留聊天节奏。 */
  groups: MessagePart[][];
}
