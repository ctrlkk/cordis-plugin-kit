import type { AgentCapability } from "message-contract";
import { dayjs } from "message-kit";

export function createDateCapability(): AgentCapability {
  return {
    name: "date",
    async sections() {
      return { current_date: `当前时间：${dayjs().format("YYYY年M月D日 dddd")}` };
    },
  };
}
