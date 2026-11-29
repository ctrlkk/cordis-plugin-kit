import { type Context, Service } from "@deepseek-ai/cordis";
import type { Hono } from "hono";
import type { WebUI } from "cordis-plugin-sdk/host";

/** 不向 Hono 反复追加路由，改由固定入口查表分发，才能真正撤销插件 API。 */
export class WebUIService extends Service implements WebUI {
  private readonly routes: Map<string, Hono>;

  constructor(ctx: Context, routes: Map<string, Hono>) {
    super(ctx, "webui");
    this.routes = routes;
  }

  register(id: string, api: Hono) {
    if (this.routes.has(id)) throw new Error(`插件 ${id} 已注册 API`);
    this.routes.set(id, api);
    return () => {
      this.routes.delete(id);
    };
  }
}
