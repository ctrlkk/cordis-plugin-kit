import type { AgentCapabilities, AgentCapability } from "message-contract";

export function createAgentCapabilities(): AgentCapabilities {
  const capabilities = new Map<string, AgentCapability>();
  return {
    register(capability) {
      const { name } = capability;
      if (capabilities.has(name)) throw new Error(`Agent 能力「${name}」已注册。`);
      capabilities.set(name, capability);
      let registered = true;
      return () => {
        if (!registered || capabilities.get(name) !== capability) return;
        registered = false;
        capabilities.delete(name);
      };
    },
    list: () => [...capabilities.values()],
  };
}
