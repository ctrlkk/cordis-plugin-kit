import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadReferenceImages } from "../src/reference-images.ts";

test("参考图路径须在工作区内，图片格式按文件内容判断", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "doubao-references-"));
  try {
    const workspace = join(fixture, "workspace");
    const cache = join(workspace, "cache");
    await mkdir(cache, { recursive: true });
    const png = Buffer.from("89504e470d0a1a0a00000000", "hex");
    await writeFile(join(cache, "relative.png"), png);
    await writeFile(join(cache, "absolute"), png);
    await writeFile(join(cache, "not-an-image.png"), "plain text");
    await writeFile(join(fixture, "outside.png"), png);
    const signal = new AbortController().signal;

    const images = await loadReferenceImages(workspace, ["cache/relative.png", join(cache, "absolute")], signal);
    expect(images).toMatchObject([
      { name: "relative.png", extension: ".png" },
      { name: "absolute.png", extension: ".png" },
    ]);
    expect(Buffer.from(await images[0]!.file.arrayBuffer())).toEqual(png);
    await expect(loadReferenceImages(workspace, ["../outside.png"], signal)).rejects.toThrow("须位于 Agent 工作区内");
    await expect(loadReferenceImages(workspace, ["cache/not-an-image.png"], signal)).rejects.toThrow("格式不受支持");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
