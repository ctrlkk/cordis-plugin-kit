import { afterEach, expect, test, vi } from "vitest";
import { applyConfigInput, configDefaults, configSchema, snapshotOf } from "../src/config.ts";
import {
  createDoubaoCredentialsProvider,
  createImageModelCatalog,
  doubaoGenerateImage,
  resolveImageModel,
} from "../src/doubao.ts";

const credentials = { sessionid: "test-session", ttwid: "test-ttwid" };
const model = "Seedream 4.5";
const imageUri = "tos-cn-fixture/rc_gen_image/sample.jpeg";
const defaultUrl = "https://images.example.com/sample.jpeg~tplv-fixture-cgen_dwm3?sign=default";
const downloadUrl = "https://images.example.com/sample.jpeg~tplv-fixture-cgen_wm0?sign=signed";
const image = { key: imageUri, image_ori: { url: defaultUrl, width: 1664, height: 2496 } };

function streamChunk(patchImage: object) {
  const payload = {
    patch_op: [
      {
        patch_value: {
          content_block: [{ block_type: 2074, content: { creation_block: { creations: [{ image: patchImage }] } } }],
        },
      },
    ],
  };
  return `id: 1\r\nevent: STREAM_CHUNK\r\ndata: ${JSON.stringify(payload)}\r\n\r\n`;
}

function eventStream(body: string) {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("匿名获取 ttwid，仅在内存复用，按 Cookie 的有效期重新获取", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("<html></html>", {
        headers: [
          ["Set-Cookie", "sessionid=ignored; HttpOnly"],
          ["Set-Cookie", "ttwid=signed%7Ctoken=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly"],
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { headers: { "Set-Cookie": "ttwid=reissued; Max-Age=60" } }));
  vi.stubGlobal("fetch", fetchMock);
  const getCredentials = createDoubaoCredentialsProvider();

  const [first, concurrent] = await Promise.all([getCredentials(credentials.sessionid), getCredentials("other")]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [[url, init]] = fetchMock.mock.calls;
  expect(url).toBe("https://www.doubao.com/chat/");
  expect(new Headers(init?.headers).has("cookie")).toBe(false);
  expect(first).toEqual({ sessionid: credentials.sessionid, ttwid: "signed%7Ctoken=1" });
  expect(concurrent).toEqual({ sessionid: "other", ttwid: first.ttwid });

  now.mockReturnValue(69_999);
  await expect(getCredentials(credentials.sessionid)).resolves.toEqual(first);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  now.mockReturnValue(70_000);
  await expect(getCredentials(credentials.sessionid)).resolves.toMatchObject({ ttwid: "reissued" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("未取得 ttwid 时沿用 sessionid，短暂等待后再尝试获取", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError("network unavailable"))
    .mockResolvedValueOnce(new Response(null, { headers: { "Set-Cookie": "ttwid=reissued; Max-Age=60" } }));
  vi.stubGlobal("fetch", fetchMock);
  const getCredentials = createDoubaoCredentialsProvider();

  await expect(getCredentials(credentials.sessionid)).resolves.toEqual({ sessionid: credentials.sessionid });
  await expect(getCredentials(credentials.sessionid)).resolves.toEqual({ sessionid: credentials.sessionid });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  now.mockReturnValue(20_000);
  await expect(getCredentials(credentials.sessionid)).resolves.toMatchObject({ ttwid: "reissued" });
});

test("模型列表沿用豆包顺序和升级标记，默认使用首个可用模型", async () => {
  const actionId = "45033999706177282";
  const modelSelector = {
    key: "model",
    default_selection_id: 3,
    option_list: [
      { option_key: "Seedream 5.0 Pro", display_text: "Seedream 5.0 Pro", subscribe_config: { need_upgrade: true } },
      { option_key: "Seedream 5.5", display_text: "Seedream 5.5" },
      { option_key: model, display_text: model },
    ],
  };
  const selectors = [{ key: "ratio", option_list: [] }, modelSelector];
  const template = JSON.stringify({
    selector_list: selectors.map((selector) => ({ template: JSON.stringify(selector) })),
  });
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      code: 0,
      data: {
        item_list: { [actionId]: { instruction_conf: { instruction_item_list: [{ template }] } } },
      },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const getModels = createImageModelCatalog();
  const [models, shared] = await Promise.all([getModels(credentials), getModels({ ...credentials })]);
  expect(shared).toBe(models);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [[url, init]] = fetchMock.mock.calls;
  expect(new URL(String(url)).pathname).toBe("/alice/slot/action_bar_v3/get_item_conf");
  expect(JSON.parse(String(init?.body))).toMatchObject({ item_ids: [actionId] });
  expect(new Headers(init?.headers).get("cookie")).toBe("sessionid=test-session; ttwid=test-ttwid");
  expect(models.map((entry) => [entry.key, entry.requires_upgrade])).toEqual([
    ["Seedream 5.0 Pro", true],
    ["Seedream 5.5", false],
    [model, false],
  ]);
  expect(resolveImageModel(models, null).key).toBe("Seedream 5.5");
  expect(resolveImageModel(models, model).key).toBe(model);
  expect(() => resolveImageModel(models, "Seedream 5.0 Pro")).toThrow("当前不可用");
  expect(() => resolveImageModel(models, "已下架模型")).toThrow("当前不可用");
  await getModels({ ...credentials, sessionid: "other-session" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("首次使用或配置缺少会话模式时默认使用单次工具消息", () => {
  expect(configDefaults.memory_type).toBe(2);
  expect(configSchema.parse({ sessionid: credentials.sessionid }).memory_type).toBe(2);
});

test("旧配置保留 sessionid 和普通会话设置，忽略手填 ttwid，模型设置仍可保存和恢复默认", () => {
  const old = configSchema.parse({ ...credentials, memory_type: 0 });
  expect(old).not.toHaveProperty("ttwid");
  expect(snapshotOf(old)).toMatchObject({ model: null, memory_type: 0, session_configured: true });
  const fixed = applyConfigInput(old, { model });
  expect(applyConfigInput(fixed, { memory_type: 2 }).model).toBe(model);
  expect(applyConfigInput(fixed, { model: null })).toEqual(old);
});

test("比例通过新版生图字段传入，图片去重后按资源 URI 请求无水印下载地址", async () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock
    .mockResolvedValueOnce(
      eventStream(streamChunk({ placeholder: { width: 1664 } }) + streamChunk(image) + streamChunk(image)),
    )
    .mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          without_watermark: true,
          download_image: { [imageUri]: { url: downloadUrl, width: 0, height: 0 } },
        },
      }),
    );

  const result = await doubaoGenerateImage(
    credentials,
    { prompt: "蓝色圆球", model, ratio: "2:3", memory_type: 0 },
    new AbortController().signal,
  );

  const [[generateUrl, generateInit], [resourceUrl, resourceInit]] = fetchMock.mock.calls;
  expect(new URL(String(generateUrl)).pathname).toBe("/chat/completion");
  const request = JSON.parse(String(generateInit?.body));
  expect(request.messages[0].content_block[0].content.text_block.text).toBe("生成图片：蓝色圆球，2:3");
  expect(JSON.parse(request.chat_ability.ability_param).ability_param).toMatchObject({
    model,
    ratio: "2:3",
    input_box_content: { user_input_content: "蓝色圆球" },
  });
  expect(request.option.message_storage_type).toBe(0);
  expect(new URL(String(resourceUrl)).pathname).toBe("/creativity/resource/get_without_watermark");
  expect(JSON.parse(String(resourceInit?.body))).toEqual({ uri: [imageUri] });
  expect(result).toEqual({
    ratio: "2:3",
    images: [{ uri: imageUri, url: downloadUrl, width: 1664, height: 2496, withoutWatermark: true }],
    watermarkLookupFailed: false,
  });
});

test.each([undefined, "auto"] as const)("ratio=%s 时保持自动比例和提示词中的构图要求", async (ratio) => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock
    .mockResolvedValueOnce(eventStream(streamChunk(image)))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { without_watermark: false } }));

  const prompt = "用 9:16 的竖幅构图画蓝色圆球";
  const result = await doubaoGenerateImage(
    credentials,
    { prompt, model, ratio, memory_type: 0 },
    new AbortController().signal,
  );

  const request = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
  expect(request.messages[0].content_block[0].content.text_block.text).toBe(`生成图片：${prompt}`);
  expect(JSON.parse(request.chat_ability.ability_param).ability_param).toMatchObject({
    ratio: "auto",
    input_box_content: { user_input_content: prompt },
  });
  expect(result.ratio).toBe("auto");
});

test.each([
  ["账号设置保留水印", { code: 0, data: { without_watermark: false } }, false],
  ["豆包未提供该图片的无水印地址", { code: 0, data: { without_watermark: true, download_image: {} } }, false],
  ["水印接口返回错误", { code: 1, msg: "unavailable" }, true],
] as const)("%s时使用默认地址", async (_name, response, watermarkLookupFailed) => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValueOnce(eventStream(streamChunk(image))).mockResolvedValueOnce(Response.json(response));

  const result = await doubaoGenerateImage(
    credentials,
    { prompt: "蓝色圆球", model, memory_type: 2 },
    new AbortController().signal,
  );

  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).option.message_storage_type).toBe(1);
  expect(result).toMatchObject({
    ratio: "auto",
    images: [{ url: defaultUrl, withoutWatermark: false }],
    watermarkLookupFailed,
  });
});

test("将新版 STREAM_ERROR 作为生图失败返回", async () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValueOnce(
    eventStream('id: 1\nevent: STREAM_ERROR\ndata: {"error_code":123,"error_msg":"额度不足"}\n\n'),
  );

  await expect(
    doubaoGenerateImage(credentials, { prompt: "蓝色圆球", model, memory_type: 0 }, new AbortController().signal),
  ).rejects.toThrow("123：额度不足");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([
  [710022002, "豆包限流（710022002）：当前服务访问频繁，请稍后再试"],
  [710022004, "豆包风控拦截（710022004），请在豆包网页版检查登录状态或完成验证后重试"],
])("单次工具消息收到 %s 时保留上游请求信息并区分错误", async (code, message) => {
  const response = new Response(`event: STREAM_ERROR\ndata: ${JSON.stringify({ error_code: code })}\n\n`, {
    headers: { "Content-Type": "text/event-stream", "x-tt-logid": "20261205235632TESTLOGID" },
  });
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);

  await expect(
    doubaoGenerateImage(credentials, { prompt: "蓝色圆球", model, memory_type: 2 }, new AbortController().signal),
  ).rejects.toMatchObject({
    message,
    upstream: {
      upstream_endpoint: "/chat/completion",
      upstream_http_status: 200,
      upstream_log_id: "20261205235632TESTLOGID",
      upstream_code: code,
    },
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).option.message_storage_type).toBe(1);
});

function mockUploadBootstrap() {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock
    .mockResolvedValueOnce(
      Response.json({
        code: 0,
        data: {
          service_id: "fixture",
          upload_auth_token: { access_key: "test-access", secret_key: "test-secret", session_token: "test-token" },
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: { user_id_str: "1234567890" } }));
  return fetchMock;
}

function uploadAddress(uri: string, sessionKey: string, host = "tos-d-fixture.snssdk.com") {
  return Response.json({
    Result: {
      UploadAddress: {
        StoreInfos: [{ StoreUri: uri, Auth: "test-storage-auth" }],
        UploadHosts: [host],
        UploadHeader: null,
        SessionKey: sessionKey,
      },
    },
  });
}

test("按顺序上传并提交多张参考图，再把所有图片 URI 放进提示词前的附件消息", async () => {
  const fetchMock = mockUploadBootstrap();
  const firstUri = "tos-cn-fixture/first.png";
  const secondUri = "tos-cn-fixture/second.webp";
  for (const [uri, format, sessionKey] of [
    [firstUri, "png", "commit-first"],
    [secondUri, "webp", "commit-second"],
  ] as const) {
    fetchMock
      .mockResolvedValueOnce(uploadAddress(uri, sessionKey))
      .mockResolvedValueOnce(Response.json({ code: 2000 }))
      .mockResolvedValueOnce(
        Response.json({
          Result: { PluginResult: [{ ImageUri: uri, ImageWidth: 512, ImageHeight: 384, ImageFormat: format }] },
        }),
      );
  }
  fetchMock
    .mockResolvedValueOnce(eventStream(streamChunk(image)))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { without_watermark: false } }));

  const signal = new AbortController().signal;
  const result = await doubaoGenerateImage(
    credentials,
    {
      prompt: "用图 1 的构图和图 2 的配色",
      model,
      memory_type: 0,
      referenceImages: [
        { file: new Blob(["123456789"]), name: "构图.png", extension: ".png" },
        { file: new Blob(["second"]), name: "配色.webp", extension: ".webp" },
      ],
    },
    signal,
  );

  const calls = fetchMock.mock.calls.map(([url, init]) => ({ url: new URL(String(url)), init }));
  expect(calls.map(({ url }) => url.searchParams.get("Action") ?? url.pathname)).toEqual([
    "/alice/resource/prepare_upload",
    "/passport/account/info/v2/",
    "ApplyImageUpload",
    `/upload/v1/${firstUri}`,
    "CommitImageUpload",
    "ApplyImageUpload",
    `/upload/v1/${secondUri}`,
    "CommitImageUpload",
    "/chat/completion",
    "/creativity/resource/get_without_watermark",
  ]);
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ tenant_id: "5", scene_id: "5", resource_type: 2 });
  expect(calls[2]?.url.searchParams.get("FileSize")).toBe("9");
  expect(calls[2]?.url.searchParams.get("FileExtension")).toBe(".png");
  expect(new Headers(calls[2]?.init?.headers).get("authorization")).toMatch(
    /^AWS4-HMAC-SHA256 Credential=test-access\/\d{8}\/cn-north-1\/imagex\/aws4_request, SignedHeaders=x-amz-date;x-amz-security-token, Signature=[a-f\d]{64}$/,
  );
  const storageHeaders = new Headers(calls[3]?.init?.headers);
  expect(storageHeaders.get("content-crc32")).toBe("cbf43926");
  expect(storageHeaders.get("x-storage-u")).toBe("1234567890");
  expect(storageHeaders.get("authorization")).toBe("test-storage-auth");
  expect(storageHeaders.has("cookie")).toBe(false);
  expect(calls[3]?.init?.signal).toBe(signal);
  expect(JSON.parse(String(calls[4]?.init?.body))).toEqual({ SessionKey: "commit-first" });

  const { messages } = JSON.parse(String(calls[8]?.init?.body));
  expect(messages).toHaveLength(2);
  expect(messages[0].content_block).toMatchObject([
    {
      block_type: 10052,
      content: {
        attachment_block: {
          attachments: [
            {
              type: 1,
              upload_status: 1,
              image: { uri: firstUri, name: "构图.png", image_ori: { width: 512, height: 384 } },
            },
            { type: 1, upload_status: 1, image: { uri: secondUri, name: "配色.webp", image_ori: { format: "webp" } } },
          ],
        },
      },
    },
  ]);
  expect(messages[1].content_block[0].content.text_block.text).toBe("生成图片：用图 1 的构图和图 2 的配色");
  expect(result.images[0]?.url).toBe(defaultUrl);
});

test("参考图上传地址无效时停止，不发送缺少参考图的生图请求", async () => {
  const fetchMock = mockUploadBootstrap();
  fetchMock.mockResolvedValueOnce(uploadAddress("tos-cn-fixture/file.png", "commit", "unexpected.example.com"));

  await expect(
    doubaoGenerateImage(
      credentials,
      {
        prompt: "重绘参考图",
        model,
        memory_type: 0,
        referenceImages: [{ file: new Blob(["fixture"]), name: "图.png", extension: ".png" }],
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow("申请第 1 张参考图上传地址失败");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
