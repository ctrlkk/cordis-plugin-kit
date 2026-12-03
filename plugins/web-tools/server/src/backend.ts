import type { BackendPlugin } from "cordis-plugin-sdk/host";
import type { AgentTools } from "message-contract";
import { webfetch } from "./web-fetch.ts";
import { websearch } from "./web-search.ts";

export default {
  name: "web-tools",
  // 不强依赖 webui：本插件只向注册表贡献工具，没有管理页面。
  inject: [],
  apply(ctx) {
    const logger = ctx.logger();
    ctx.inject(["agentTools"], (scope) => {
      const tools = scope.agentTools as AgentTools;
      const unregister = [websearch(), webfetch()].map((tool) => tools.register(tool));
      logger.info("网络查询工具已注册", { event: "tools.registered", tools: ["web_search", "web_fetch"] });
      scope.effect(() => () => {
        for (const dispose of unregister) dispose();
        logger.info("网络查询工具已注销", { event: "tools.unregistered" });
      });
    });
  },
} satisfies BackendPlugin;
