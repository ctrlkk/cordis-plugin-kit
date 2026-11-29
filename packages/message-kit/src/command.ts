export type CommandContext = {
  rawText: string;
  isAdmin: boolean;
  latency: number;
  reply: (message: string) => Promise<unknown>;
};

/** 各渠道共用的会话指令；仅管理员可用，返回是否已拦截该消息。 */
export async function handleCommand(context: CommandContext): Promise<boolean> {
  if (!context.isAdmin) return false;

  if (context.rawText === "/help") {
    await context.reply(["可用指令：", "/help 查看帮助", "/ping 检查存活"].join("\n"));
    return true;
  }

  if (context.rawText === "/ping") {
    await context.reply(`pong (${context.latency}ms)`);
    return true;
  }

  return false;
}
