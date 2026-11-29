import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createStickerStore, MAX_STICKERS } from "../src/stickers.ts";
import { createWorkspace } from "../src/workspace.ts";

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), "stickers-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const workspace = createWorkspace(directory);
  return { workspace, store: createStickerStore(workspace.stickersDir) };
}

const png = () => new File([Uint8Array.from([1, 2, 3])], "开心.png", { type: "image/png" });

test("贴纸库为空时解析不到贴纸，提示词标注暂无资源", async () => {
  const { workspace, store } = await createStore();
  expect(await workspace.resolveStickerPath("开心")).toBeUndefined();
  const context = await store.context();
  expect(context.stickers).toEqual([]);
  expect(context.content).toContain("[暂无贴纸资源]");
});

test("添加、列出、解析与移除贴纸", async () => {
  const { workspace, store } = await createStore();
  await store.add("开心", "  开心的表情  ", png());

  expect(await store.list()).toEqual([
    expect.objectContaining({ name: "开心", filename: "开心.png", description: "开心的表情", size: 3 }),
  ]);
  const path = await workspace.resolveStickerPath("开心");
  expect(path).toBe(join(workspace.stickersDir, "开心.png").replaceAll("\\", "/"));
  const context = await store.context();
  expect(context.content).toContain("<name>开心</name>\n开心的表情\n</sticker>");

  await store.remove("开心");
  expect(await workspace.resolveStickerPath("开心")).toBeUndefined();
});

test("校验名称、扩展名与容量", async () => {
  const { store } = await createStore();
  await expect(store.add("x", "单个字符", png())).rejects.toThrow("贴纸名必须为");
  await expect(store.add("贴纸", "描述", new File([Uint8Array.from([1])], "贴纸.txt"))).rejects.toThrow(
    "仅支持 webp、png、jpg、jpeg 或 gif 图片",
  );
  await store.add("贴纸", "描述", png());
  await expect(store.add("贴纸", "描述", png())).rejects.toThrow("已存在");
  await expect(store.remove("不存在")).rejects.toThrow("不存在");
  expect(MAX_STICKERS).toBe(30);
});

test("贴纸目录不存在时列出为空且不报错", async () => {
  const { store } = await createStore();
  expect(await store.list()).toEqual([]);
});
