import type { Logger } from "@deepseek-ai/cordis";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { AgentCapability } from "message-contract";

interface SystemContextOptions {
  capabilities(): AgentCapability[];
  logger: Logger;
}

// Pi 在渲染时才生成内置段落，不能只检查传入的 sections。
const piSectionKeys = new Set(["preamble", "tools", "rules", "docs", "addendum", "project_context", "skills", "cwd"]);
const sectionKeyPattern = /^[a-z][a-z0-9_-]*$/;

/** 将能力提供的上下文交给 Pi 追加为系统段落补丁或尾部快照，保持已有请求前缀。 */
export function createSystemContextExtension(options: SystemContextOptions): ExtensionFactory {
  return (pi) => {
    const capabilities = options.capabilities().toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    // Pi 为每个 handler 创建独立事件对象，但同一轮共用 systemPromptOptions。
    const contributions = new WeakMap<object, { sectionKeys: Set<string>; snapshotTypes: Set<string> }>();
    const { logger } = options;
    for (const capability of capabilities) {
      pi.on("before_agent_start", async ({ systemPromptOptions }, ctx) => {
        try {
          let claimed = contributions.get(systemPromptOptions);
          if (!claimed) {
            claimed = { sectionKeys: new Set(), snapshotTypes: new Set() };
            contributions.set(systemPromptOptions, claimed);
          }
          const sections = await capability.sections?.();
          for (const [key, content] of Object.entries(sections ?? {})) {
            if (claimed.sectionKeys.has(key) || key in systemPromptOptions.sections) {
              logger.warn("上下文段落键冲突，已跳过", {
                event: "agent_context.section.conflict",
                provider: capability.name,
                key,
              });
              continue;
            }
            if (piSectionKeys.has(key) || !sectionKeyPattern.test(key)) {
              logger.warn("上下文段落键无效或由 Pi 保留，已跳过", {
                event: "agent_context.section.invalid",
                provider: capability.name,
                key,
              });
              continue;
            }
            claimed.sectionKeys.add(key);
            systemPromptOptions.sections[key] = content;
          }

          const snapshot = await capability.snapshot?.();
          if (!snapshot) return;
          const { type, content } = snapshot;
          if (claimed.snapshotTypes.has(type)) {
            logger.warn("上下文快照类型冲突，已跳过", {
              event: "agent_context.snapshot.conflict",
              provider: capability.name,
              type,
            });
            return;
          }
          claimed.snapshotTypes.add(type);
          // 比较当前上下文，而不是整份记录；压缩移除旧快照后需要重新提供。
          const previous = ctx.sessionManager
            .buildSessionProjection()
            .messages.findLast((message) => message.role === "custom" && message.customType === type);
          if (previous?.role === "custom" && previous.content === content) return;
          return { message: { customType: type, content, display: false } };
        } catch (error) {
          logger.error("生成 Agent 上下文失败", {
            event: "agent_context.provider.failed",
            provider: capability.name,
            reason: String(error),
          });
        }
      });
    }
  };
}
