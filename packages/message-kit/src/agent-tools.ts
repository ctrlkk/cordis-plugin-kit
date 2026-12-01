import type { AgentTool, AgentTools } from "message-contract";

export function createAgentTools(): AgentTools {
  const tools = new Map<string, AgentTool>();
  return {
    register(tool) {
      const { name } = tool;
      if (tools.has(name)) throw new Error(`Agent 工具「${name}」已注册。`);
      tools.set(name, tool);
      let registered = true;
      return () => {
        if (!registered || tools.get(name) !== tool) return;
        registered = false;
        tools.delete(name);
      };
    },
    list: () => [...tools.values()],
  };
}
