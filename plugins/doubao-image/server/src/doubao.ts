import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { DoubaoImageModel, DoubaoMemoryType } from "../../shared/config.ts";
import { type ReferenceImage, type UploadedReferenceImage, uploadReferenceImages } from "./reference-images.ts";

const ORIGIN = "https://www.doubao.com";
const COMPLETION_PATH = "/chat/completion";
const MODEL_CONFIG_PATH = "/alice/slot/action_bar_v3/get_item_conf";
const WEB_VERSION = "3.48.1";
const DEFAULT_BOT_ID = "7338286299411103781";
// 豆包网页版「图片生成」工具的操作栏配置项。
const IMAGE_ACTION_ID = "45033999706177282";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const TTWID_TIMEOUT_MS = 5_000;
const TTWID_RETRY_MS = 10_000;
const WATERMARK_TIMEOUT_MS = 10_000;
const MODELS_TIMEOUT_MS = 8_000;
const MODELS_CACHE_MS = 60_000;
const MODELS_RETRY_MS = 10_000;

export const DOUBAO_TIMEOUT_MS = 180_000;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const DOUBAO_IMAGE_RATIOS = ["auto", "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"] as const;
type ImageRatio = (typeof DOUBAO_IMAGE_RATIOS)[number];

interface DoubaoUpstreamResponse {
  upstream_endpoint: string;
  upstream_http_status: number;
  upstream_log_id?: string;
  upstream_code?: number | string;
}

export class DoubaoImageError extends Error {
  readonly upstream?: DoubaoUpstreamResponse;

  constructor(message: string, upstream?: DoubaoUpstreamResponse) {
    super(message);
    this.upstream = upstream;
  }
}

export interface DoubaoCredentials {
  sessionid: string;
  ttwid?: string;
}

interface DoubaoImageInput {
  prompt: string;
  model: string;
  ratio?: ImageRatio;
  memory_type: DoubaoMemoryType;
  referenceImages?: readonly ReferenceImage[];
}

interface GeneratedImage {
  uri: string;
  url: string;
  width?: number;
  height?: number;
  withoutWatermark: boolean;
}

interface DoubaoImageResult {
  ratio: ImageRatio;
  images: GeneratedImage[];
  watermarkLookupFailed: boolean;
}

function randomDecimalId(): string {
  return (randomBytes(8).readBigUInt64BE() % 10n ** 18n).toString().padStart(18, "0");
}

const DEVICE_ID = `7${randomDecimalId()}`;
const WEB_ID = `7${randomDecimalId()}`;
const FP = `verify_${Date.now().toString(36)}_${randomUUID().replaceAll("-", "_")}`;

function webParams() {
  return new URLSearchParams({
    aid: "497858",
    real_aid: "497858",
    device_id: DEVICE_ID,
    tea_uuid: WEB_ID,
    web_id: WEB_ID,
    device_platform: "web",
    doubao_device_platform: "web",
    doubao_pc_version: WEB_VERSION,
    pc_version: WEB_VERSION,
    language: "zh",
    os: "windows",
    region: "CN",
    sys_region: "CN",
    pkg_type: "release_version",
    version_code: "20800",
    samantha_web: "1",
    web_platform: "browser",
    "use-olympus-account": "1",
    fp: FP,
    web_tab_id: randomUUID(),
  });
}

function webHeaders(credentials: DoubaoCredentials): Record<string, string> {
  const { sessionid, ttwid } = credentials;
  return {
    "Content-Type": "application/json",
    "Agw-Js-Conv": "str",
    Cookie: ttwid ? `sessionid=${sessionid}; ttwid=${ttwid}` : `sessionid=${sessionid}`,
    Origin: ORIGIN,
    Referer: `${ORIGIN}/chat/`,
    "User-Agent": CHROME_UA,
  };
}

async function requestTtwid() {
  // 豆包首页会为匿名访问签发 ttwid，无需发送 sessionid。
  const response = await fetch(`${ORIGIN}/chat/`, {
    headers: { "User-Agent": CHROME_UA },
    redirect: "error",
    signal: AbortSignal.timeout(TTWID_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (!response.ok) return;

  const cookie = response.headers.getSetCookie().find((header) => header.startsWith("ttwid="));
  const value = cookie?.match(/^ttwid=([^\s;,]+)(?:;|$)/)?.[1];
  if (!cookie || !value) return;
  const maxAge = cookie.match(/;\s*Max-Age=(-?\d+)\s*(?:;|$)/i)?.[1];
  const expires = cookie.match(/;\s*Expires=([^;]+)/i)?.[1];
  const now = Date.now();
  const expiresAt = maxAge === undefined ? Date.parse(expires ?? "") : now + Number(maxAge) * 1000;
  if (expiresAt <= now) return;
  return { value, expiresAt: Number.isNaN(expiresAt) ? Infinity : expiresAt };
}

export function createDoubaoCredentialsProvider() {
  let cached: { expiresAt: number; ttwid: Promise<string | undefined> } | undefined;
  return async (sessionid: string): Promise<DoubaoCredentials> => {
    if (!cached || cached.expiresAt <= Date.now()) {
      const entry = {
        expiresAt: Infinity,
        ttwid: requestTtwid()
          // ttwid 可选，首页暂时不可用时仍可使用 sessionid。
          .catch(() => undefined)
          .then((cookie) => {
            entry.expiresAt = cookie?.expiresAt ?? Date.now() + TTWID_RETRY_MS;
            return cookie?.value;
          }),
      };
      cached = entry;
    }
    return { sessionid, ttwid: await cached.ttwid };
  };
}

function completionMessage(blockType: number, content: object) {
  return {
    local_message_id: randomUUID(),
    content_block: [
      {
        block_id: randomUUID(),
        block_type: blockType,
        parent_id: "",
        content: { ...content, pc_event_block: "" },
        meta_info: [],
        extra_info: {},
        append_fields: [],
      },
    ],
    message_status: 0,
  };
}

// 与 2026-12 豆包网页版「图片生成」一致：附件消息在前，随后是提示词消息。
function completionBody(
  prompt: string,
  model: string,
  ratio: ImageRatio,
  memoryType: DoubaoMemoryType,
  references: readonly UploadedReferenceImage[],
) {
  const now = Date.now();
  const replyFormat = "生成图片：%s";
  const displayText = replyFormat.replace("%s", () => prompt);
  const init = { need_ack_conversation: true };
  const task = { server_do_compare: true };
  const messages = [];
  if (references.length) {
    messages.push(
      completionMessage(10052, {
        attachment_block: {
          attachments: references.map(({ uri, name, width, height, format }) => ({
            identifier: randomUUID(),
            type: 1,
            image: { uri, name, image_ori: { format, width, height, url: "", url_formats: {} } },
            parse_state: 0,
            progress: 100,
            review_state: 1,
            src: "",
            upload_status: 1,
          })),
        },
      }),
    );
  }
  messages.push(
    completionMessage(10000, {
      text_block: {
        text: ratio === "auto" ? displayText : `${displayText}，${ratio}`,
        icon_url: "",
        icon_url_dark: "",
        summary: "",
      },
    }),
  );
  return {
    client_meta: {
      local_conversation_id: `local_${randomDecimalId()}`,
      conversation_id: "",
      bot_id: DEFAULT_BOT_ID,
      last_section_id: "",
      last_message_index: null,
      local_permissions: [
        { permission_name: "ACCESS_COARSE_LOCATION", status: 3 },
        { permission_name: "ACCESS_FINE_LOCATION", status: 3 },
        { permission_name: "ACCESS_BACKGROUND_LOCATION", status: 3 },
      ],
    },
    messages,
    option: {
      send_message_scene: "",
      create_time_ms: now,
      collect_id: "",
      is_audio: false,
      answer_with_suggest: false,
      tts_switch: false,
      need_deep_think: 0,
      click_clear_context: false,
      from_suggest: false,
      is_regen: false,
      is_replace: false,
      is_from_click_option: false,
      is_from_click_softlink: false,
      disable_sse_cache: false,
      select_text_action: "",
      is_select_text: false,
      resend_for_regen: false,
      scene_type: 0,
      unique_key: randomUUID(),
      start_seq: 0,
      need_create_conversation: true,
      conversation_init_option: init,
      regen_query_id: [],
      edit_query_id: [],
      regen_instruction: "",
      no_replace_for_regen: false,
      message_from: 0,
      shared_app_name: "",
      shared_app_id: "",
      sse_recv_event_options: { support_chunk_delta: true },
      support_lazy_fetch_stream: true,
      is_ai_playground: false,
      is_old_user: true,
      general_task_param: task,
      queue_client_state: { queue_enabled: true, queue_is_empty: true, queue_submit_mode: 2 },
      recovery_option: {
        is_recovery: false,
        req_create_time_sec: Math.floor(now / 1000),
        append_sse_event_scene: 0,
      },
      // 新版 SDK 的单次工具消息使用 TOOL_MESSAGE = 1。
      message_storage_type: memoryType === 2 ? 1 : 0,
      related_deleted_message_ids: {},
      connector_info_list: [],
      model_config: { model_item_key: "", model_extra_params: {} },
      aggregate_params: {
        mention_skill_list: "[]",
        mention_plugin_list: "[]",
        mention_ext: "[{}]",
        conversation_mode: "1",
        mode_id: "",
        model_item_key: "",
        agent_mode: "",
        reasoning_effort: "",
        provider_id: "",
      },
      conversation_mode: 1,
    },
    chat_ability: {
      ability_type: 3,
      ability_param: JSON.stringify({
        ability_type: 1,
        ability_param: {
          model,
          ratio,
          input_box_content: { user_input_content: prompt, reply_message_format: replyFormat },
        },
      }),
    },
    user_context: [],
    ext: {
      answer_with_suggest: "0",
      sub_conv_firstmet_type: "1",
      general_task_param: JSON.stringify(task),
      collection_id: "",
      is_finish: "1",
      conversation_init_option: JSON.stringify(init),
      commerce_credit_config_enable: "0",
    },
  };
}

const signedImageSchema = z.object({
  url: z.url({ protocol: /^https$/ }),
  // 无水印下载接口可能用 0 表示未返回尺寸。
  width: z.number().positive().optional().catch(undefined),
  height: z.number().positive().optional().catch(undefined),
});

const imageSchema = z.object({
  key: z.string().min(1),
  image_ori: signedImageSchema.optional().catch(undefined),
  image_preview: signedImageSchema.optional().catch(undefined),
  image_thumb: signedImageSchema.optional().catch(undefined),
});

interface ContentBlock {
  block_type?: number;
  content?: { creation_block?: { creations?: { image?: unknown }[] } };
}

interface StreamPayload {
  patch_op?: { patch_value?: { content_block?: ContentBlock[] } }[];
  content?: { content_block?: ContentBlock[] };
  error_code?: number | string;
  code?: number | string;
  error_msg?: string;
  message?: string;
  msg?: string;
  error_details?: { error_code?: number | string; error_message?: string };
}

function parseJson<T>(data: string): T | undefined {
  try {
    return JSON.parse(data) as T;
  } catch {
    return undefined;
  }
}

function responseInfo(response: Response, endpoint: string): DoubaoUpstreamResponse {
  const logId = response.headers.get("x-tt-logid");
  return {
    upstream_endpoint: endpoint,
    upstream_http_status: response.status,
    upstream_log_id: logId?.match(/^[a-zA-Z0-9_-]{1,128}$/)?.[0],
  };
}

function upstreamError(data: StreamPayload | undefined, response: DoubaoUpstreamResponse): DoubaoImageError {
  const code = data?.error_code ?? data?.code ?? data?.error_details?.error_code;
  const status = response.upstream_http_status;
  const upstream = {
    ...response,
    upstream_code: typeof code === "number" || /^\d{1,12}$/.test(String(code)) ? code : undefined,
  };
  if (Number(code) === 710022002) {
    return new DoubaoImageError(`豆包限流（${code}）：当前服务访问频繁，请稍后再试`, upstream);
  }
  if (Number(code) === 710022004) {
    return new DoubaoImageError(`豆包风控拦截（${code}），请在豆包网页版检查登录状态或完成验证后重试`, upstream);
  }
  if (Number(code) === 710010202) {
    return new DoubaoImageError("豆包未接受当前登录凭证，请检查 sessionid", upstream);
  }
  if (status === 401 || Number(code) === 710012001) {
    return new DoubaoImageError("豆包登录凭证已失效，请在豆包画图页面更新 sessionid", upstream);
  }
  const detail = data?.error_msg ?? data?.message ?? data?.msg ?? data?.error_details?.error_message;
  const reason = [status >= 300 && `HTTP ${status}`, code, typeof detail === "string" && detail.slice(0, 300)]
    .filter(Boolean)
    .join("：");
  return new DoubaoImageError(reason ? `豆包返回错误：${reason}` : "豆包返回了无法识别的生图响应", upstream);
}

const templateSchema = z.object({ template: z.string() });
const imageActionSchema = z.object({
  instruction_conf: z.object({ instruction_item_list: z.array(templateSchema) }),
});
const modelGroupSchema = z.object({ selector_list: z.array(templateSchema) });
const modelSelectorSchema = z.object({
  key: z.literal("model"),
  option_list: z.array(
    z.object({
      option_key: z.string().trim().min(1).max(200),
      display_text: z.string().min(1),
      subscribe_config: z.object({ need_upgrade: z.boolean().optional() }).nullish(),
    }),
  ),
});

async function listImageModels(credentials: DoubaoCredentials): Promise<DoubaoImageModel[]> {
  const response = await fetch(`${ORIGIN}${MODEL_CONFIG_PATH}?${webParams()}`, {
    method: "POST",
    headers: { ...webHeaders(credentials), Accept: "application/json" },
    body: JSON.stringify({ language_code: "zh", bot_id: DEFAULT_BOT_ID, item_ids: [IMAGE_ACTION_ID] }),
    signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
    redirect: "error",
  });
  const body = parseJson<StreamPayload & { data?: { item_list?: Record<string, unknown> } }>(await response.text());
  if (!response.ok || !body || String(body.code) !== "0") {
    throw upstreamError(body, responseInfo(response, MODEL_CONFIG_PATH));
  }

  const action = imageActionSchema.safeParse(body.data?.item_list?.[IMAGE_ACTION_ID]);
  for (const instruction of action.data?.instruction_conf.instruction_item_list ?? []) {
    const group = modelGroupSchema.safeParse(parseJson<unknown>(instruction.template));
    for (const selector of group.data?.selector_list ?? []) {
      const model = modelSelectorSchema.safeParse(parseJson<unknown>(selector.template));
      if (model.success) {
        return model.data.option_list.map((option) => ({
          key: option.option_key,
          label: option.display_text,
          requires_upgrade: option.subscribe_config?.need_upgrade === true,
        }));
      }
    }
  }
  throw new DoubaoImageError("豆包未返回可识别的生图模型列表", responseInfo(response, MODEL_CONFIG_PATH));
}

// 配置页会轮询。对同一份凭证共享短期结果和进行中的请求，失败时也短暂等待再重试。
export function createImageModelCatalog() {
  let cached: { credentials: DoubaoCredentials; expiresAt: number; result: Promise<DoubaoImageModel[]> } | undefined;
  return (credentials: DoubaoCredentials) => {
    if (
      cached &&
      cached.expiresAt > Date.now() &&
      cached.credentials.sessionid === credentials.sessionid &&
      cached.credentials.ttwid === credentials.ttwid
    ) {
      return cached.result;
    }
    const entry = {
      credentials,
      expiresAt: Date.now() + MODELS_CACHE_MS,
      result: listImageModels(credentials).catch((error: unknown) => {
        entry.expiresAt = Date.now() + MODELS_RETRY_MS;
        if (error instanceof DoubaoImageError) throw error;
        throw new DoubaoImageError("暂时无法获取豆包生图模型列表，请稍后重试");
      }),
    };
    cached = entry;
    return entry.result;
  };
}

export function resolveImageModel(models: DoubaoImageModel[], selected: string | null): DoubaoImageModel {
  if (selected === null) {
    const first = models.find((model) => !model.requires_upgrade);
    if (first) return first;
    throw new DoubaoImageError("当前豆包账号没有可用的生图模型");
  }
  const model = models.find((item) => item.key === selected);
  if (!model || model.requires_upgrade) {
    throw new DoubaoImageError(`所选模型「${selected}」当前不可用，请在豆包画图配置中重新选择`);
  }
  return model;
}

function readGeneratedImages(raw: string, response: DoubaoUpstreamResponse): GeneratedImage[] {
  const images = new Map<string, GeneratedImage>();
  for (const event of raw.split(/\r?\n\r?\n/)) {
    const lines = event.split(/\r?\n/);
    const eventLine = lines.find((line) => line.startsWith("event:"));
    const name = eventLine?.slice(6).trim();
    const failed = name === "STREAM_ERROR" || name === "gateway-error";
    if (!failed && name !== "STREAM_CHUNK" && name !== "STREAM_MSG_NOTIFY") continue;
    const payload = parseJson<StreamPayload>(
      lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    );
    if (failed) throw upstreamError(payload, response);

    const blocks =
      name === "STREAM_CHUNK"
        ? payload?.patch_op?.flatMap((patch) => patch.patch_value?.content_block ?? [])
        : payload?.content?.content_block;
    for (const block of blocks ?? []) {
      if (block.block_type !== 2074) continue;
      for (const creation of block.content?.creation_block?.creations ?? []) {
        const { data: image } = imageSchema.safeParse(creation.image);
        if (!image) continue;
        const original = image.image_ori ?? image.image_preview ?? image.image_thumb;
        if (original) images.set(image.key, { uri: image.key, ...original, withoutWatermark: false });
      }
    }
  }
  return [...images.values()];
}

const watermarkSchema = z.object({
  code: z.union([z.literal(0), z.literal("0")]).optional(),
  data: z.object({
    without_watermark: z.boolean().optional(),
    download_image: z.record(z.string(), signedImageSchema.nullable().catch(null)).optional(),
  }),
});

async function applyWatermarkPreference(
  images: GeneratedImage[],
  params: URLSearchParams,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<GeneratedImage[]> {
  const response = await fetch(`${ORIGIN}/creativity/resource/get_without_watermark?${params}`, {
    method: "POST",
    headers: { ...headers, Accept: "application/json" },
    body: JSON.stringify({ uri: images.map((image) => image.uri) }),
    signal,
  });
  if (!response.ok) throw new DoubaoImageError(`豆包图片下载接口返回 HTTP ${response.status}`);
  const { data } = watermarkSchema.parse(await response.json());
  if (data.without_watermark === false) return images;
  return images.map((image) => {
    const download = data.download_image?.[image.uri];
    if (!download) return image;
    return {
      ...image,
      url: download.url,
      width: download.width ?? image.width,
      height: download.height ?? image.height,
      withoutWatermark: true,
    };
  });
}

export async function doubaoGenerateImage(
  credentials: DoubaoCredentials,
  input: DoubaoImageInput,
  signal: AbortSignal,
): Promise<DoubaoImageResult> {
  const ratio = input.ratio ?? "auto";
  const params = webParams();
  const completionParams = new URLSearchParams(params);
  completionParams.set("tz_name", "Asia/Shanghai");
  const headers = webHeaders(credentials);
  const references = await uploadReferenceImages(input.referenceImages ?? [], {
    origin: ORIGIN,
    params,
    headers,
    signal,
  });
  const response = await fetch(`${ORIGIN}${COMPLETION_PATH}?${completionParams}`, {
    method: "POST",
    headers: {
      ...headers,
      Accept: "text/event-stream",
      "X-Flow-Trace": `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`,
    },
    body: JSON.stringify(completionBody(input.prompt, input.model, ratio, input.memory_type, references)),
    signal,
  });
  const raw = await response.text();
  const upstream = responseInfo(response, COMPLETION_PATH);
  if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
    throw upstreamError(parseJson<StreamPayload>(raw), upstream);
  }

  const images = readGeneratedImages(raw, upstream);
  if (images.length === 0) throw new DoubaoImageError("豆包未返回生成图片，请检查提示词和账号额度", upstream);

  try {
    const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(WATERMARK_TIMEOUT_MS)]);
    const downloads = await applyWatermarkPreference(images, params, headers, downloadSignal);
    return { ratio, images: downloads, watermarkLookupFailed: false };
  } catch {
    signal.throwIfAborted();
    return { ratio, images, watermarkLookupFailed: true };
  }
}
