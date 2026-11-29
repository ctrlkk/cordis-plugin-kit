export {};

const root = document.getElementById("root");
if (!root) throw new Error("找不到应用挂载节点 #root");

try {
  const { mount } = await import("@root-plugin");
  await mount(root);
} catch (error) {
  console.error("根插件启动失败：", error);
  root.setAttribute("role", "alert");
  root.textContent = "无法启动界面。";
}
