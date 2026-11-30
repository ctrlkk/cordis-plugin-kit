import type { AgentContext, AgentContextProvider } from "message-contract";

export function createAgentContext(): AgentContext {
  const providers = new Map<string, AgentContextProvider>();
  return {
    register(provider) {
      const { name } = provider;
      if (providers.has(name)) throw new Error(`Agent 上下文提供者「${name}」已注册。`);
      providers.set(name, provider);
      let registered = true;
      return () => {
        if (!registered || providers.get(name) !== provider) return;
        registered = false;
        providers.delete(name);
      };
    },
    providers: () => [...providers.values()],
  };
}
