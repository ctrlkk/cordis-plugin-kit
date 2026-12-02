const endpoint = "https://chatgpt.com/backend-api/codex/responses";

export class ChatGPTImageError extends Error {}

export function safeErrorDetail(value: string, token: string, prompt: string): string {
  let detail = token ? value.replaceAll(token, "[redacted]") : value;
  if (prompt) detail = detail.replaceAll(prompt, "[redacted]");
  return detail
    .replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, 600);
}

async function readErrorDetail(response: Response, token: string, prompt: string): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < 8192) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const part = chunk.value.subarray(0, 8192 - bytes);
      bytes += part.byteLength;
      text += decoder.decode(part, { stream: true });
    }
    text += decoder.decode();
  } catch {
    return "";
  } finally {
    void reader.cancel().catch(() => {});
  }
  try {
    const body = JSON.parse(text);
    const error = body?.error ?? body;
    const details = [error?.message, error?.code, error?.param].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    return safeErrorDetail(details.join("; "), token, prompt);
  } catch {
    // HTML 错误页面可能包含与排查无关的会话信息，不写入日志。
    if (text.trimStart().startsWith("<")) return "";
    return safeErrorDetail(text, token, prompt);
  }
}

export function accountId(token: string): string {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    const id = payload["https://api.openai.com/auth"]?.chatgpt_account_id;
    if (typeof id === "string" && id) return id;
  } catch {
    /* 凭据无效时使用统一错误，避免泄露 token。 */
  }
  throw new ChatGPTImageError("Codex 凭证中缺少账号 ID，请重新获取 ChatGPT 凭证");
}

interface ChatGPTImageInput {
  prompt: string;
  token: string;
  referenceImages?: string[];
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch;
}

export interface ChatGPTImageResult {
  images: Buffer[];
  text?: string;
}

/** 使用 Codex Responses 内部接口；此接口和额度均不同于公开的 Images API。 */
export async function generateChatGPTImage({
  prompt,
  token,
  referenceImages = [],
  signal,
  fetchImpl = fetch,
}: ChatGPTImageInput): Promise<ChatGPTImageResult> {
  signal?.throwIfAborted();
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${token}`,
        "chatgpt-account-id": accountId(token),
        "content-type": "application/json",
        accept: "text/event-stream",
        "openai-beta": "responses=experimental",
      },
      body: JSON.stringify({
        model: "gpt-6-luna",
        instructions:
          "你是图片生成助手。请严格按照用户提供的提示词生成图片，不要擅自改写、补充、删减或偏离提示词。除非确实遇到无法生成的情况，否则不要拒绝生成；如果无法生成，请如实说明具体原因。",
        input: [
          {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: prompt,
              },
              ...referenceImages.map((imageUrl) => ({ type: "input_image", image_url: imageUrl })),
            ],
          },
        ],
        tools: [{ type: "image_generation", output_format: "png" }],
        tool_choice: "auto",
        parallel_tool_calls: false,
        stream: true,
        store: false,
      }),
      signal: signal ?? null,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ChatGPTImageError(`ChatGPT 生图请求失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    const detail = await readErrorDetail(response, token, prompt);
    throw new ChatGPTImageError(`ChatGPT 生图请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ""}`);
  }
  if (!response.body) throw new ChatGPTImageError("ChatGPT 生图响应没有内容");

  const images: string[] = [];
  const outputText = new Map<string, string>();
  let pending = "";
  let data: string[] = [];
  const processEvent = () => {
    if (!data.length) return;
    const raw = data.join("\n");
    data = [];
    if (raw === "[DONE]") return;
    let event: any;
    try {
      event = JSON.parse(raw);
    } catch {
      throw new ChatGPTImageError("ChatGPT 生图响应格式无效");
    }
    if (event.type === "error" || event.type === "response.failed") {
      const detail = event.response?.error?.message ?? event.error?.message ?? event.message ?? event.code;
      throw new ChatGPTImageError(
        `ChatGPT 生图失败${typeof detail === "string" ? `：${safeErrorDetail(detail, token, prompt)}` : ""}`,
      );
    }
    if (
      event.type === "response.output_item.done" &&
      event.item?.type === "image_generation_call" &&
      typeof event.item.result === "string"
    ) {
      images.push(event.item.result);
    }
    if (
      event.type === "response.output_item.done" &&
      event.item?.type === "message" &&
      Array.isArray(event.item.content)
    ) {
      for (const [index, part] of event.item.content.entries()) {
        const text = part.type === "output_text" ? part.text : part.type === "refusal" ? part.refusal : undefined;
        if (typeof text === "string") outputText.set(`${event.output_index ?? 0}:${index}`, text);
      }
    }
    const key = `${event.output_index ?? 0}:${event.content_index ?? 0}`;
    if (
      (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") &&
      typeof event.delta === "string"
    ) {
      outputText.set(key, (outputText.get(key) ?? "") + event.delta);
    }
    if (event.type === "response.output_text.done" && typeof event.text === "string") outputText.set(key, event.text);
    if (event.type === "response.refusal.done" && typeof event.refusal === "string") outputText.set(key, event.refusal);
  };
  const processLine = (line: string) => {
    if (!line) processEvent();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
  };
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true });
    while (true) {
      const newline = pending.indexOf("\n");
      if (newline === -1) break;
      processLine(pending.slice(0, newline).replace(/\r$/u, ""));
      pending = pending.slice(newline + 1);
    }
  }
  pending += decoder.decode();
  if (pending) processLine(pending.replace(/\r$/u, ""));
  processEvent();
  const text = safeErrorDetail([...outputText.values()].join("\n"), token, prompt);
  const decodedImages = images.map((image) => {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(image)) {
      throw new ChatGPTImageError("ChatGPT 返回的图像 Base64 无效");
    }
    return Buffer.from(image, "base64");
  });
  return { images: decodedImages, ...(text ? { text } : {}) };
}
