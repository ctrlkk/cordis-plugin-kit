import { rm } from "node:fs/promises";

// 清掉本项目的构建产物，避免已删除插件的旧入口残留在生产目录。
await rm(new URL("../dist/", import.meta.url), { recursive: true, force: true });
