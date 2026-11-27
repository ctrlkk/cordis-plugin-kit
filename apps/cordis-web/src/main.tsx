import { createRoot } from "react-dom/client";
import { createClientRuntime } from "./runtime/runtime.ts";
import App from "./App.tsx";
import "./style.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("找不到应用挂载节点 #root");
}

const source = import.meta.env.DEV ? await import("./runtime/source-loader.ts") : undefined;
const runtime = await createClientRuntime(source ? new source.SourceModuleLoader() : undefined);
createRoot(root).render(<App runtime={runtime} />);
window.addEventListener("pagehide", (event) => {
  // 返回缓存中的页面时不会重新执行入口，不能提前销毁它的插件运行时。
  if (!event.persisted) void runtime.dispose();
});
