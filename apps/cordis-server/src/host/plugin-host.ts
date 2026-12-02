import { randomUUID } from "node:crypto";
import { access, readdir, readFile, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, type Fiber } from "@deepseek-ai/cordis";
import ConsoleExporter from "@deepseek-ai/cordis-plugin-logger-console";
import { Hono } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  type ClientArtifact,
  clientArtifactFile,
  pluginBackendSourceEntry,
  pluginFrontendSourceEntry,
  shellArtifactFile,
} from "cordis-plugin-sdk/artifacts";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import type { HostEvent, HostSnapshot, PluginInfo, PluginManifest } from "cordis-plugin-sdk/protocol";
import type { HostOptions } from "./types.ts";
import { WebUIService } from "./webui.ts";

export type { HostOptions } from "./types.ts";

const manifestSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().min(1),
  description: z.string(),
});

const clientArtifactSchema = z.object({
  revision: z.string().regex(/^[a-zA-Z0-9_-]*$/),
  error: z.string().optional(),
});
const shellArtifactSchema = z.object({ revision: z.string().min(1) });

interface PluginRecord {
  manifest: PluginManifest;
  directory: string;
  hasBackend: boolean;
  hasFrontend: boolean;
  enabled: boolean;
  revision: string;
  clientRevision: string;
  clientBuildError?: string;
  clientArtifactContent?: string;
  fiber?: Fiber;
  error?: string;
}

export async function createPluginHost(options: HostOptions) {
  const publicUrl = options.publicOrigin ? new URL(options.publicOrigin) : undefined;
  if (publicUrl && publicUrl.protocol !== "http:" && publicUrl.protocol !== "https:") {
    throw new Error("公开地址必须使用 HTTP 或 HTTPS");
  }
  // Cordis 按 error、warn、info、debug 的顺序定义等级。
  const level = ["error", "warn", "info", "debug"].indexOf(process.env.LOG_LEVEL ?? "info");
  const root = new Context().intercept("logger", { level: level === -1 ? 2 : level });
  await root.plugin(ConsoleExporter);
  const logger = root.logger("cordis-host");
  const routes = new Map<string, Hono>();
  await root.plugin(WebUIService, routes);
  const records = new Map<string, PluginRecord>();
  const events: HostEvent[] = [];
  const streams = new Set<SSEStreamingApi>();
  let disposed = false;
  let shellRevision: string | undefined;
  let shellArtifactContent: string | undefined;
  const backendEntry = options.source ? join("server", pluginBackendSourceEntry) : "backend.js";
  // 前端侧的发现依据：源码模式看入口文件，产物模式看已发布的版本指针。
  const frontendEntry = options.source ? join("client", pluginFrontendSourceEntry) : clientArtifactFile;

  function snapshot(): HostSnapshot {
    return { plugins: [...records.values()].map(info), events, shellRevision };
  }

  function publish() {
    if (disposed || !streams.size) return;
    const data = JSON.stringify(snapshot());
    for (const stream of streams) {
      void stream.writeSSE({ event: "snapshot", data }).catch(() => {
        logger.warn("推送插件状态快照失败");
        stream.abort();
      });
    }
  }

  function log(
    message: string,
    {
      level = "info",
      pluginId,
      summary = message,
    }: {
      level?: "info" | "warn" | "error";
      pluginId?: string;
      summary?: string;
    } = {},
  ) {
    events.unshift({ time: new Date().toISOString(), message });
    events.splice(60);
    (pluginId ? root.logger(pluginId) : logger)[level](summary);
    publish();
  }

  function info(record: PluginRecord): PluginInfo {
    const states = ["PENDING", "LOADING", "ACTIVE", "FAILED", "DISPOSED", "UNLOADING"];
    const base = `/plugins/${record.manifest.id}/${record.clientRevision}/`;
    const state = record.error
      ? "FAILED"
      : !record.enabled
        ? "DISABLED"
        : record.fiber
          ? (states[record.fiber.state] ?? "LOADING")
          : // 纯前端插件没有后端 Fiber，启用即视为运行。
            "ACTIVE";
    return {
      ...record.manifest,
      enabled: record.enabled,
      hasBackend: record.hasBackend,
      hasFrontend: record.hasFrontend,
      revision: record.revision,
      clientRevision: record.clientRevision,
      state,
      ...(options.source
        ? { frontendUrl: options.source.frontendUrl(record.manifest.id) }
        : { frontendUrl: `${base}frontend.js`, frontendCssUrl: `${base}frontend.css` }),
      ...(record.clientBuildError ? { clientBuildError: record.clientBuildError } : {}),
      ...(record.error ? { error: record.error } : {}),
    };
  }

  const stopStatus = root.on("internal/status", () => publish());

  async function updateClient(record: PluginRecord, onlyChanged = false) {
    // 纯后端插件没有前端产物，静默跳过而不是报构建失败。
    if (!record.hasFrontend) return;
    let content: string | undefined;
    let result: ClientArtifact;
    try {
      content = await readFile(join(record.directory, clientArtifactFile), "utf8");
      if (onlyChanged && content === record.clientArtifactContent) return;
      result = clientArtifactSchema.parse(JSON.parse(content));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      content ??= `error:${message}`;
      if (onlyChanged && content === record.clientArtifactContent) return;
      // 标记缺失或损坏不阻止后端启动，也不撤销浏览器仍在使用的成功版本。
      result = { revision: record.clientRevision, error: `前端产物 ${clientArtifactFile} 读取失败：${message}` };
    }
    if (disposed) return;
    record.clientArtifactContent = content;
    record.clientRevision = result.revision;
    record.clientBuildError = result.error;
    if (result.error) {
      log(`「${record.manifest.name}」前端构建失败：${result.error}`, {
        level: "warn",
        pluginId: record.manifest.id,
        summary: "插件前端构建失败",
      });
    } else {
      log(`「${record.manifest.name}」前端资源已就绪`, { pluginId: record.manifest.id });
    }
  }

  async function updateShell() {
    if (options.source || !options.webDir) return;
    let content: string | undefined;
    try {
      content = await readFile(join(options.webDir, shellArtifactFile), "utf8");
      if (content === shellArtifactContent) return;
      const result = shellArtifactSchema.parse(JSON.parse(content));
      shellArtifactContent = content;
      if (disposed || result.revision === shellRevision) return;
      shellRevision = result.revision;
      log("应用壳产物已更新");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      const message = error instanceof Error ? error.message : String(error);
      content ??= `error:${message}`;
      if (disposed || content === shellArtifactContent) return;
      shellArtifactContent = content;
      log(`应用壳产物 ${shellArtifactFile} 读取失败：${message}`, {
        level: "warn",
        summary: "应用壳产物读取失败",
      });
    }
  }

  async function loadBackend(record: PluginRecord): Promise<BackendPlugin> {
    const file = join(record.directory, backendEntry);
    if (options.source) return options.source.loadBackend(file);
    const url = pathToFileURL(file);
    // 显式重新加载产物入口，得到新的 Cordis 插件运行实例。
    url.searchParams.set("revision", record.revision);
    const module = (await import(url.href)) as { default: BackendPlugin };
    return module.default;
  }

  async function enable(record: PluginRecord) {
    if (record.enabled) return;
    record.enabled = true;
    record.revision = randomUUID();
    record.error = undefined;
    publish();
    const { id } = record.manifest;
    try {
      if (!options.source) await updateClient(record);
      // 数据目录不预先创建：只有真正落盘的插件（经 json-config 等写入方）才会按需建立目录。
      const dataDir = join(options.dataDir, id);
      // 后端是可选侧：纯前端插件跳过后端装载，仍由前端运行时接管页面。
      if (record.hasBackend) {
        const backend = await loadBackend(record);
        record.fiber = root.plugin({
          name: id,
          inject: backend.inject,
          apply: (ctx) => backend.apply(ctx, { id, dataDir }),
        });
      }
      publish();
      await record.fiber;
      log(`已启用「${record.manifest.name}」`, { pluginId: id });
    } catch (error) {
      // 单个插件失败不会阻止其他插件启动；保留 Fiber，允许用户停用并清理。
      record.error = error instanceof Error ? error.message : String(error);
      log(`「${record.manifest.name}」加载失败：${record.error}`, {
        level: "error",
        pluginId: id,
        summary: "插件后端加载失败",
      });
    }
  }

  async function disable(record: PluginRecord) {
    await record.fiber?.dispose();
    record.fiber = undefined;
    record.enabled = false;
    record.error = undefined;
    log(`已停用「${record.manifest.name}」，API 和资源已撤销`, { pluginId: record.manifest.id });
  }

  async function rescan() {
    const discovered = new Map<
      string,
      { manifest: PluginManifest; directory: string; hasBackend: boolean; hasFrontend: boolean }
    >();
    for (const entry of await readdir(options.pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const directory = join(options.pluginsDir, entry.name);
      let manifestContent: string;
      try {
        manifestContent = await readFile(join(directory, "plugin.json"), "utf8");
      } catch (error) {
        // 新插件在首次产物完成后才发布清单，忽略尚未发布的目录。
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      try {
        const manifest = manifestSchema.parse(JSON.parse(manifestContent));
        if (manifest.id !== entry.name) throw new Error(`${entry.name} 的目录名必须与插件 id 相同`);
        // 两侧均可选，但至少要有一侧：只注册后端或只注册前端的插件都合法。
        const [hasBackend, hasFrontend] = await Promise.all([
          access(join(directory, backendEntry)).then(
            () => true,
            () => false,
          ),
          access(join(directory, frontendEntry)).then(
            () => true,
            () => false,
          ),
        ]);
        if (!hasBackend && !hasFrontend) {
          throw new Error(
            `插件目录里既没有后端入口 ${backendEntry}，也没有前端入口 ${frontendEntry}；两侧都缺失的插件无法启用`,
          );
        }
        discovered.set(manifest.id, { manifest, directory, hasBackend, hasFrontend });
      } catch (error) {
        if (!options.source) throw error;
        // 开发时可能扫到正在编辑的清单或尚未写完的目录。
        const previous = records.get(entry.name);
        if (previous) discovered.set(entry.name, previous);
        log(`无法发现插件 ${entry.name}：${error instanceof Error ? error.message : String(error)}`, {
          level: "warn",
          pluginId: entry.name,
          summary: "无法发现插件",
        });
      }
    }
    for (const [id, record] of records) {
      if (discovered.has(id)) continue;
      await disable(record);
      records.delete(id);
      log(`已移除插件 ${id}`, { pluginId: id });
    }
    for (const [id, found] of discovered) {
      const existing = records.get(id);
      if (existing) {
        existing.manifest = found.manifest;
        // 侧别可能随编辑变化（如补上前端目录），保持记录与磁盘一致。
        existing.hasBackend = found.hasBackend;
        existing.hasFrontend = found.hasFrontend;
        continue;
      }
      const record: PluginRecord = {
        ...found,
        enabled: false,
        revision: "",
        clientRevision: options.source ? "source" : "",
      };
      records.set(id, record);
      await enable(record);
    }
    log(`目录扫描完成，发现 ${records.size} 个插件`);
  }

  // 来自多个页面的启停和扫描串行执行，避免同一个 Fiber 被并发替换。
  let operation = Promise.resolve();
  function mutate<T>(execute: () => Promise<T>): Promise<T> {
    const next = operation.then(execute);
    operation = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  const app = new Hono();
  // /plugins/:id 是工作台页面；只有带子路径的 URL 才是插件资源。
  const pluginResource = "/plugins/:id/:resource{.+}";
  app.get(pluginResource, async (c) => {
    const id = c.req.param("id")!;
    const record = records.get(id);
    if (!record?.enabled || record.error) return c.notFound();
    let resource: string;
    try {
      resource = decodeURIComponent(c.req.path.replace(/^\/plugins\/[^/]+\//, ""));
    } catch {
      return c.notFound();
    }
    // URL 路径只接受普通相对文件路径；Windows 分隔符也必须显式拒绝。
    if (
      resource.includes("\\") ||
      resource.includes("\0") ||
      resource.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      return c.notFound();
    }
    const directory = join(record.directory, "public");
    try {
      const root = await realpath(directory);
      const file = await realpath(resolve(root, resource));
      const path = relative(root, file);
      // realpath 后再检查边界，防止符号链接将请求导向插件公开目录之外。
      if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return c.notFound();
      const body = await readFile(file);
      const types: Record<string, string> = {
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".map": "application/json; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".avif": "image/avif",
        ".svg": "image/svg+xml",
        ".ico": "image/x-icon",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
        ".ttf": "font/ttf",
        ".otf": "font/otf",
        ".eot": "application/vnd.ms-fontobject",
      };
      return new Response(body, {
        headers: {
          "Content-Type": types[extname(file).toLowerCase()] ?? "application/octet-stream",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return c.notFound();
      throw error;
    }
  });
  app.all(pluginResource, (c) => c.notFound());
  app.use("/api/*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin && origin !== (publicUrl?.origin ?? new URL(c.req.url).origin)) {
      return c.json({ error: "只允许同源请求" }, 403);
    }
    await next();
  });
  app.get("/api/plugins", (c) => c.json([...records.values()].map(info)));
  app.get("/api/events", (c) => c.json(events));
  app.get("/api/live", (c) =>
    streamSSE(c, async (stream) => {
      await new Promise<void>((resolve) => {
        const close = () => {
          streams.delete(stream);
          resolve();
        };
        streams.add(stream);
        stream.onAbort(close);
        if (disposed) {
          stream.abort();
          return;
        }
        void stream.writeSSE({ event: "snapshot", data: JSON.stringify(snapshot()) }).catch(() => {
          logger.warn("发送初始插件状态快照失败");
          stream.abort();
        });
      });
    }),
  );
  app.post("/api/plugins/rescan", async (c) => {
    await mutate(rescan);
    return c.json([...records.values()].map(info));
  });
  for (const action of ["enable", "disable", "reload"] as const) {
    app.post(`/api/plugins/:id/${action}`, async (c) => {
      const result = await mutate(async () => {
        const record = records.get(c.req.param("id")!);
        if (!record) return undefined;
        if (action === "disable" || action === "reload") await disable(record);
        if (action === "enable" || action === "reload") await enable(record);
        return info(record);
      });
      if (!result) return c.json({ error: "未找到插件" }, 404);
      return c.json(result, result.error ? 500 : 200);
    });
  }

  app.all("/api/plugins/:id/*", (c) => {
    const id = c.req.param("id")!;
    const api = routes.get(id);
    if (!api) return c.json({ error: "插件未启用或未注册 API" }, 404);
    const url = new URL(c.req.url);
    url.pathname = url.pathname.slice(`/api/plugins/${id}`.length) || "/";
    return api.fetch(new Request(url, c.req.raw));
  });
  app.all("/api/*", (c) => c.json({ error: "API 不存在" }, 404));
  app.onError((error, c) => {
    logger.error("插件宿主请求失败", { event: "request.failed" });
    return c.json({ error: error.message }, 500);
  });

  try {
    await updateShell();
    await rescan();
  } catch (error) {
    await root.fiber.dispose();
    throw error;
  }
  let artifactTimer: ReturnType<typeof setTimeout> | undefined;
  let artifactCheck = Promise.resolve();
  function scheduleArtifactCheck() {
    if (disposed) return;
    artifactTimer = setTimeout(() => {
      // 等待上轮及手动操作完成后再安排下一轮，避免慢磁盘造成轮询重叠。
      artifactCheck = mutate(async () => {
        if (disposed) return;
        await updateShell();
        for (const record of records.values()) {
          if (disposed) break;
          await updateClient(record, true);
        }
      })
        .catch((error) => {
          if (!disposed)
            log(`产物检测失败：${error instanceof Error ? error.message : String(error)}`, {
              level: "warn",
              summary: "产物检测失败",
            });
        })
        .finally(scheduleArtifactCheck);
    }, 250);
  }
  if (!options.source && options.watchArtifacts) scheduleArtifactCheck();
  return {
    app,
    logger,
    /** 宿主根 context；fiber-less 访问可直接读取插件提供的服务（如 messageDispatch）。 */
    root,
    async dispose() {
      disposed = true;
      clearTimeout(artifactTimer);
      await artifactCheck;
      await mutate(async () => {
        stopStatus();
        for (const stream of streams) stream.abort();
        try {
          for (const record of [...records.values()].reverse()) {
            if (record.enabled) await disable(record);
          }
        } finally {
          await root.fiber.dispose();
        }
      });
    },
  };
}
