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

/** 以表情方式发送的本地图片；IM 平台通常把它作为独立消息发送。 */
export interface StickerPart {
  type: "sticker";
  raw: string;
  /** 图片说明文字，IM 平台通常在通知预览中显示。 */
  alt: string;
  /** 已解析好的本地图片路径。 */
  href: string;
}

/** 显式文件附件，不用于表示需要分块传输的图片或视频。 */
export interface FilePart {
  type: "file";
  raw: string;
  filePath: string;
  fileName: string;
}

/** 能力片段：data 由产生该片段的能力解释。 */
export interface CapabilityPart<T = unknown> {
  type: "capability";
  name: string;
  raw: string;
  data: T;
}

/** 渠道插件唯一需要认识的片段种类。 */
export type ChannelPart = string | AtPart | ImagePart | VideoPart | StickerPart | FilePart;

export type MessagePart = ChannelPart | CapabilityPart;

export interface ReplyOutput {
  /** 每组尽量作为一条消息发送，组间保留聊天节奏。 */
  groups: MessagePart[][];
}
