import { waitWithSignal } from "utils/abort";
import { messageDataToString } from "utils/websocket";

export type OneBotEcho = string | number;

export interface TextSegment {
  type: "text";
  data: { text: string };
}

export interface AtSegment {
  type: "at";
  data: { qq: string };
}

export interface FaceSegment {
  type: "face";
  data: Record<string, unknown>;
}

export interface ReplySegment {
  type: "reply";
  data: { id: string };
}

/** 接收到的 JSON 卡片消息段 */
export interface IncomingJsonSegment {
  type: "json";
  data: { data: string; [key: string]: unknown };
}

/** 接收到的图片消息段 */
export interface IncomingImageSegment {
  type: "image";
  data: {
    file: string;
    /** NapCat 在极端情况下可能无法直接提供图片 URL */
    url?: string;
    file_size?: number | string;
    summary?: string;
    sub_type?: number;
    [key: string]: unknown;
  };
}

/** 接收到的视频消息段 */
export interface IncomingVideoSegment {
  type: "video";
  data: {
    file: string;
    /** NapCat 在极端情况下可能无法获取视频 URL，因此这里保留可选 */
    url?: string;
    file_size?: number | string;
    [key: string]: unknown;
  };
}

/** 接收到的语音消息段 */
export interface IncomingRecordSegment {
  type: "record";
  data: {
    file: string;
    path: string;
    file_size?: number | string;
    url?: string;
    [key: string]: unknown;
  };
}

/** 接收到的文件消息段 */
export interface IncomingFileSegment {
  type: "file";
  data: {
    file: string;
    file_id: string;
    file_size?: number | string;
    url?: string;
    [key: string]: unknown;
  };
}

/** 发送图片消息段 */
export interface OutgoingImageSegment {
  type: "image";
  /** 运行时需至少提供 file / url / path 之一 */
  data: {
    file?: string;
    url?: string;
    path?: string;
    summary?: string;
    sub_type?: number;
    [key: string]: unknown;
  };
}

/** 发送视频消息段 */
export interface OutgoingVideoSegment {
  type: "video";
  /** 运行时需至少提供 file / url / path 之一 */
  data: {
    file?: string;
    url?: string;
    path?: string;
    name?: string;
    thumb?: string;
    [key: string]: unknown;
  };
}

/** 发送语音消息段 */
export interface OutgoingRecordSegment {
  type: "record";
  /** 运行时需至少提供 file / url / path 之一 */
  data: {
    file?: string;
    url?: string;
    path?: string;
    [key: string]: unknown;
  };
}

/** 发送文件消息段 */
export interface OutgoingFileSegment {
  type: "file";
  /** 运行时需至少提供 file / url / path 之一 */
  data: {
    file?: string;
    url?: string;
    path?: string;
    name?: string;
    [key: string]: unknown;
  };
}

/** 接收消息中可能出现的消息段 */
export type OneBotIncomingMessageSegment =
  | TextSegment
  | IncomingImageSegment
  | IncomingVideoSegment
  | IncomingRecordSegment
  | AtSegment
  | FaceSegment
  | ReplySegment
  | IncomingJsonSegment
  | IncomingFileSegment;

/** 发送消息时可能使用的消息段 */
export type OneBotOutgoingMessageSegment =
  | TextSegment
  | OutgoingImageSegment
  | OutgoingVideoSegment
  | OutgoingRecordSegment
  | AtSegment
  | FaceSegment
  | ReplySegment
  | OutgoingFileSegment;

export interface OneBotMessageChainLike {
  toSegments(): OneBotOutgoingMessageSegment[];
}

/** 发送消息时可接受的输入类型 */
export type OneBotOutgoingMessage =
  | string
  | OneBotOutgoingMessageSegment
  | OneBotOutgoingMessageSegment[]
  | OneBotMessageChainLike;

export interface OneBotApiParams {
  [key: string]: unknown;
}

export interface ApiResponse<TData = any> {
  status: "ok" | "failed";
  retcode: number;
  data: TData;
  echo?: OneBotEcho;
  wording?: string;
}

export interface OneBotBaseEvent {
  time: number;
  self_id: number;
  post_type: string;
  [key: string]: unknown;
}

export interface OneBotSender {
  user_id: number;
  nickname: string;
  sex?: "male" | "female" | "unknown" | string;
  age?: number;
  card?: string;
  area?: string;
  level?: string;
  role?: "owner" | "admin" | "member" | string;
  title?: string;
  [key: string]: unknown;
}

export interface OneBotPrivateMessageEvent extends OneBotBaseEvent {
  post_type: "message" | "message_sent";
  message_type: "private";
  sub_type: string;
  message_id: number;
  user_id: number;
  message: OneBotIncomingMessageSegment[];
  raw_message: string;
  font: number;
  sender: OneBotSender;
}

export interface OneBotGroupMessageEvent extends OneBotBaseEvent {
  post_type: "message" | "message_sent";
  message_type: "group";
  sub_type: string;
  message_id: number;
  group_id: number;
  user_id: number;
  message: OneBotIncomingMessageSegment[];
  raw_message: string;
  font: number;
  sender: OneBotSender;
}

export type OneBotMessageEvent = OneBotPrivateMessageEvent | OneBotGroupMessageEvent;

export interface OneBotNoticeEvent extends OneBotBaseEvent {
  post_type: "notice";
  notice_type: string;
}

export interface OneBotRequestEvent extends OneBotBaseEvent {
  post_type: "request";
  request_type: string;
  flag: string;
  sub_type?: string;
  group_id?: number;
  user_id?: number;
  comment?: string;
}

export interface OneBotMetaEvent extends OneBotBaseEvent {
  post_type: "meta_event";
  meta_event_type: string;
}

export type OneBotEvent =
  | OneBotMessageEvent
  | OneBotNoticeEvent
  | OneBotRequestEvent
  | OneBotMetaEvent
  | OneBotBaseEvent;

export interface RequestOptions {
  echo?: OneBotEcho;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ReconnectOptions {
  retries?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
}

export interface OneBotWebSocketClientOptions {
  url: string;
  accessToken?: string;
  requestTimeoutMs?: number;
  reconnect?: boolean | ReconnectOptions;
}

type Handler<T> = (value: T) => void | Promise<void>;

interface PendingRequest {
  resolve: (response: ApiResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** OneBot API 调用返回非 ok/retcode!=0 时抛出的错误 */
export class OneBotApiError extends Error {
  constructor(public response: ApiResponse) {
    super(response.wording || `OneBot API 调用失败：${response.retcode}`);
  }
}

/**
 * OneBot v11 WebSocket 传输层客户端。
 * 仅负责连接、收发原始数据、请求/响应匹配和事件分发。
 * 业务级 API（如 sendPrivateMessage）请使用 {@link OneBotClient}。
 */
export class OneBotWebSocketClient {
  private url: string;
  private accessToken: string | undefined;
  private requestTimeoutMs: number;
  private reconnect: ReconnectOptions | false;
  private socket: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;
  private closedByUser = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<string, PendingRequest>();
  private eventHandlers = new Set<Handler<OneBotEvent>>();
  private rawHandlers = new Set<Handler<unknown>>();
  private openHandlers = new Set<Handler<void>>();
  private closeHandlers = new Set<Handler<{ code: number; reason: string }>>();
  private errorHandlers = new Set<Handler<unknown>>();

  constructor(options: OneBotWebSocketClientOptions) {
    this.url = options.url;
    this.accessToken = options.accessToken;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.reconnect = normalizeReconnect(options.reconnect);
  }

  get isConnected() {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** 注册连接成功回调，返回取消注册的函数 */
  onOpen(handler: Handler<void>) {
    return addHandler(this.openHandlers, handler);
  }

  /** 注册连接关闭回调 */
  onClose(handler: Handler<{ code: number; reason: string }>) {
    return addHandler(this.closeHandlers, handler);
  }

  /** 注册异常回调 */
  onError(handler: Handler<unknown>) {
    return addHandler(this.errorHandlers, handler);
  }

  /** 手动触发异常回调 */
  emitError(error: unknown) {
    emit(this.errorHandlers, error);
  }

  /** 注册原始消息回调（JSON 字符串） */
  onRaw(handler: Handler<unknown>) {
    return addHandler(this.rawHandlers, handler);
  }

  /** 注册 OneBot 事件回调 */
  onEvent(handler: Handler<OneBotEvent>) {
    return addHandler(this.eventHandlers, handler);
  }

  /** 注册消息事件回调（私聊 + 群聊） */
  onMessage(handler: Handler<OneBotMessageEvent>) {
    return this.onEvent((event) => {
      if (isMessageEvent(event)) return handler(event);
    });
  }

  /** 注册私聊消息回调 */
  onPrivateMessage(handler: Handler<OneBotPrivateMessageEvent>) {
    return this.onMessage((event) => {
      if (event.message_type === "private") return handler(event);
    });
  }

  onGroupMessage(handler: Handler<OneBotGroupMessageEvent>) {
    return this.onMessage((event) => {
      if (event.message_type === "group") return handler(event);
    });
  }

  /** 构建 WebSocket 连接，可重复调用 */
  async connect() {
    if (this.isConnected) return;
    if (this.connectPromise) return this.connectPromise;

    this.closedByUser = false;
    this.connectPromise = new Promise((resolve, reject) => {
      const socket = new WebSocket(withAccessToken(this.url, this.accessToken));
      this.socket = socket;

      // 连接成功后才认为客户端可用，未 open 前 close 会让 connect() 失败。
      socket.addEventListener(
        "open",
        () => {
          this.reconnectAttempts = 0;
          this.connectPromise = null;
          emit(this.openHandlers, undefined);
          resolve();
        },
        { once: true },
      );

      socket.addEventListener(
        "close",
        (event) => {
          if (this.connectPromise) reject(new Error("OneBot WebSocket 在连接建立前已关闭"));
          this.handleClose(event.code, event.reason);
        },
        { once: true },
      );

      socket.addEventListener("message", (event) => {
        this.handleMessage(event).catch((error) => emit(this.errorHandlers, error));
      });
      socket.addEventListener("error", (event) => emit(this.errorHandlers, event));
    });

    return this.connectPromise;
  }

  /** 关闭连接，停止重连，拒绝所有未完成的请求 */
  close(code = 1000, reason = "normal") {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.rejectPending(new Error("OneBot WebSocket 客户端已关闭"));
    this.socket?.close(code, reason);
    this.socket = null;
    this.connectPromise = null;
  }

  /**
   * 发送 OneBot API 请求，返回原始 ApiResponse（不检查 status/retcode）。
   * 自动确保已连接。
   */
  async request<TData = unknown>(action: string, params: OneBotApiParams = {}, options: RequestOptions = {}) {
    options.signal?.throwIfAborted();
    await waitWithSignal(
      this.connect(),
      options.signal,
      (signal, alreadyAborted) => alreadyAborted ? signal.reason : abortError(signal),
    );
    options.signal?.throwIfAborted();

    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("OneBot WebSocket 未连接");
    }

    const echo = options.echo ?? `onebot:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const key = JSON.stringify(echo);
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;

    // OneBot11 WebSocket API 通过 echo 把请求和响应关联起来。
    const response = new Promise<ApiResponse<TData>>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const pending: PendingRequest = {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timer: null,
      };
      const onAbort = () => {
        if (this.pending.get(key) === pending) this.pending.delete(key);
        pending.reject(abortError(options.signal!));
      };

      timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (this.pending.get(key) === pending) this.pending.delete(key);
              pending.reject(new Error(`OneBot 请求超时：${action}，等待 ${timeoutMs}ms 后仍未收到响应`));
            }, timeoutMs)
          : null;
      pending.timer = timer;

      this.pending.set(key, pending);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) {
        onAbort();
        return;
      }

      try {
        socket.send(JSON.stringify({ action, params, echo }));
      } catch (error) {
        if (this.pending.get(key) === pending) this.pending.delete(key);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return response;
  }

  /**
   * 发送 OneBot API 请求，返回 data 字段。
   * status 不为 ok 或 retcode 不为 0 时抛出 {@link OneBotApiError}。
   */
  async call<TData = unknown>(action: string, params: OneBotApiParams = {}, options?: RequestOptions) {
    const response = await this.request<TData>(action, params, options);
    if (response.status !== "ok" || response.retcode !== 0) throw new OneBotApiError(response);
    return response.data;
  }

  private async handleMessage(event: MessageEvent) {
    const raw = await messageDataToString(event.data);
    emit(this.rawHandlers, raw);

    let packet: any;
    try {
      packet = JSON.parse(raw);
    } catch (error) {
      emit(this.errorHandlers, error);
      return;
    }

    // 带 echo 的包优先作为 API 响应处理，其他 post_type 包作为事件分发。
    if (packet?.echo !== undefined) {
      const pending = this.pending.get(JSON.stringify(packet.echo));
      if (pending) {
        this.pending.delete(JSON.stringify(packet.echo));
        pending.resolve(packet);
        return;
      }
    }

    if (typeof packet?.post_type === "string") {
      emit(this.eventHandlers, packet);
    }
  }

  private handleClose(code: number, reason: string) {
    this.socket = null;
    this.connectPromise = null;
    this.rejectPending(new Error("OneBot WebSocket 连接已关闭"));
    emit(this.closeHandlers, { code, reason });

    if (!this.closedByUser && this.reconnect) this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || !this.reconnect) return;
    if (this.reconnect.retries !== undefined && this.reconnectAttempts >= this.reconnect.retries) return;

    // 简单指数退避，避免连接断开后持续快速重试。
    const minDelayMs = this.reconnect.minDelayMs ?? 1000;
    const maxDelayMs = this.reconnect.maxDelayMs ?? 30_000;
    const delay = Math.min(maxDelayMs, minDelayMs * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((error) => {
        emit(this.errorHandlers, error);
        if (!this.closedByUser) this.scheduleReconnect();
      });
    }, delay);
  }

  private rejectPending(error: Error) {
    for (const request of this.pending.values()) {
      if (request.timer) clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
  }
}

function addHandler<T>(handlers: Set<Handler<T>>, handler: Handler<T>) {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

function emit<T>(handlers: Set<Handler<T>>, value: T) {
  for (const handler of handlers) {
    Promise.resolve(handler(value)).catch(() => undefined);
  }
}

function isMessageEvent(event: OneBotEvent): event is OneBotMessageEvent {
  return (
    (event.post_type === "message" || event.post_type === "message_sent") && (event as any).message_type !== undefined
  );
}

function normalizeReconnect(reconnect?: boolean | ReconnectOptions) {
  if (!reconnect) return false;
  if (reconnect === true) return {};
  return reconnect;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("OneBot 请求已取消", "AbortError");
}

function withAccessToken(url: string, accessToken?: string) {
  if (!accessToken) return url;

  const parsed = new URL(url);
  parsed.searchParams.set("access_token", accessToken);
  return parsed.toString();
}

/** 将 OneBotOutgoingMessage 统一转换为片段数组，供 API 调用时使用 */
export function normalizeMessage(message: OneBotOutgoingMessage): string | OneBotOutgoingMessageSegment[] {
  if (typeof message === "string") return message;
  if (isMessageChainLike(message)) return message.toSegments();
  return Array.isArray(message) ? message : [message];
}

function isMessageChainLike(value: unknown): value is OneBotMessageChainLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "toSegments" in value &&
    typeof (value as OneBotMessageChainLike).toSegments === "function"
  );
}
