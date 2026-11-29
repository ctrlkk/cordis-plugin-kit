import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { resolveFilePath } from "../src/path.ts";
import { sleep } from "../src/time.ts";

describe("sleep", () => {
  test("按指定时长后 resolve", async () => {
    await expect(sleep(5)).resolves.toBeUndefined();
  });

  test("signal 中止时立即以中止原因 reject", async () => {
    const controller = new AbortController();
    const waiting = sleep(10_000, controller.signal);
    controller.abort(new Error("已停止"));
    await expect(waiting).rejects.toThrow("已停止");
  });

  test("signal 已中止时不再等待", async () => {
    const controller = new AbortController();
    controller.abort(new Error("已停止"));
    await expect(sleep(10_000, controller.signal)).rejects.toThrow("已停止");
  });
});

describe("resolveFilePath", () => {
  test("真实绝对路径保持原路径并统一为正斜杠", () => {
    expect(resolveFilePath(join(resolve(tmpdir()), "cache", "a.png").replaceAll("/", "\\"))).toBe(
      join(resolve(tmpdir()), "cache", "a.png").replaceAll("\\", "/"),
    );
  });

  test("相对路径不可用", () => {
    expect(resolveFilePath("relative.png")).toBeUndefined();
  });
});
