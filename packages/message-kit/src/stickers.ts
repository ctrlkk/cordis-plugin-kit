import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, parse } from "node:path";

export const MAX_STICKERS = 30;
export const MAX_STICKER_SIZE = 10 * 1024 * 1024;

const STICKER_PROMPT = `贴纸不是回复的固定组成部分，而是偶尔出现的聊天动作。默认不使用贴纸。

只有当贴纸比文字更自然、更准确地传达即时情绪时，才考虑使用：
- 明显的即时反应：错愕、兴奋、害怕、心动、犹豫；
- 轻松收尾或短暂陪伴：晚安、等待、探头；
- 文字本身显得多余时。

频率与节奏：
- 距离上一次发送贴纸少于 3 次助手回复时，默认不使用贴纸。
- 不要在解释、教学、技术排障、正式答复、道歉、拒绝、风险提示中使用贴纸。
- 用户连续使用贴纸，或当前话题情绪浓度很高时，可以酌情例外。

贴纸可单独发送：
- 当回复只需要表达情绪，而不需要提供信息、回答问题或推进任务时，可以只发送一张贴纸。
- 例如：“晚安”“好可爱”“我终于搞定了”“呜呜好累”“吓我一跳”。

贴纸输出格式：
- 贴纸名必须从“可用贴纸”列表中原样选取，不得编造。
- 例如：[兴奋]、[错愕]、[晚安]

可用贴纸：`;

const stickerExtensions = new Set([".webp", ".png", ".jpg", ".jpeg", ".gif"]);

type StickerFile = { filename: string; name: string; path: string };

export interface Sticker {
  name: string;
  filename: string;
  description: string;
  size: number;
  updated_at: number;
}

/** 串行化会改动贴纸库的操作，避免并发写入绕过容量与重名检查。 */
function createLock() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

function isStickerImage(filename: string) {
  return stickerExtensions.has(parse(filename).ext.toLowerCase());
}

function isValidStickerName(name: string) {
  return /^[\p{L}][\p{L}\p{N}_-]+$/u.test(name) && name.length >= 2 && name.length <= 32;
}

function validateStickerName(name: string) {
  if (isValidStickerName(name)) return;
  throw new Error("贴纸名必须为 2 至 32 个字符，以字母开头，且只能包含字母、数字、下划线或连字符");
}

function validateStickerDescription(description: string) {
  const normalized = description.trim();
  if (!normalized) throw new Error("贴纸描述不能为空");
  if (normalized.length > 10_000) throw new Error("贴纸描述不能超过 10000 个字符");
  return normalized;
}

function validateExtension(extension: string) {
  if (stickerExtensions.has(extension)) return;
  throw new Error("仅支持 webp、png、jpg、jpeg 或 gif 图片");
}

async function readStickerFiles(stickersDir: string): Promise<StickerFile[]> {
  const filenames = await readdir(stickersDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return filenames
    .filter(isStickerImage)
    .map((filename) => ({ filename, name: parse(filename).name, path: join(stickersDir, filename) }));
}

async function findStickerFile(stickersDir: string, name: string) {
  validateStickerName(name);
  return (await readStickerFiles(stickersDir)).find((file) => file.name === name);
}

async function readStickerDescription(path: string) {
  return (await readFile(`${path}.txt`, "utf8").catch(() => "")).trim();
}

/** 供回复发送阶段按名称查找贴纸；名称非法或不存在时返回 undefined。 */
export async function resolveSticker(stickersDir: string, name: string) {
  if (!isValidStickerName(name)) return undefined;
  return (await readStickerFiles(stickersDir)).find((file) => file.name === name)?.path.replaceAll("\\", "/");
}

async function createStickerFile(
  stickersDir: string,
  name: string,
  description: string,
  extension: string,
  writeImage: (path: string) => Promise<void>,
) {
  validateStickerName(name);
  validateExtension(extension);
  const normalizedDescription = validateStickerDescription(description);

  await mkdir(stickersDir, { recursive: true });
  const files = await readStickerFiles(stickersDir);
  if (files.some((file) => file.name === name))
    throw new Error(`贴纸 [${name}] 已存在，请使用其他名称或先移除现有贴纸`);
  if (files.length >= MAX_STICKERS) throw new Error(`贴纸库最多容纳 ${MAX_STICKERS} 张贴纸，请先移除不再需要的贴纸`);

  const imagePath = join(stickersDir, `${name}${extension}`);
  const descriptionPath = `${imagePath}.txt`;
  await writeFile(descriptionPath, normalizedDescription, { encoding: "utf8", flag: "wx" });
  try {
    await writeImage(imagePath);
  } catch (error) {
    await rm(descriptionPath, { force: true });
    throw error;
  }
}

/** 绑定到某个贴纸目录的贴纸库；工作区服务与贴纸管理页面共用同一套实现。 */
export function createStickerStore(stickersDir: string) {
  const lock = createLock();

  return {
    async list(): Promise<Sticker[]> {
      const files = await readStickerFiles(stickersDir);
      const stickers = await Promise.all(
        files.map(async ({ filename, name, path }) => {
          const [description, fileStat] = await Promise.all([readStickerDescription(path), stat(path)]);
          return { name, filename, description, size: fileStat.size, updated_at: fileStat.mtimeMs };
        }),
      );
      return stickers.sort((left, right) => left.name.localeCompare(right.name));
    },
    getPath(name: string) {
      return resolveSticker(stickersDir, name);
    },
    add(name: string, description: string, image: File) {
      if (image.size > MAX_STICKER_SIZE) throw new Error("贴纸图片不能超过 10 MB");
      const extension = parse(image.name).ext.toLowerCase();
      return lock(() =>
        createStickerFile(stickersDir, name, description, extension, async (path) => {
          await writeFile(path, new Uint8Array(await image.arrayBuffer()), { flag: "wx" });
        }),
      );
    },
    async remove(name: string) {
      await lock(async () => {
        const file = await findStickerFile(stickersDir, name);
        if (!file) throw new Error(`贴纸 [${name}] 不存在`);
        await Promise.all([rm(file.path), rm(`${file.path}.txt`, { force: true })]);
      });
    },
    /** 生成注入 Agent 系统提示的贴纸说明。 */
    async context() {
      const stickers = await Promise.all(
        (await readStickerFiles(stickersDir)).map(async ({ name, path }) => ({
          name,
          description: await readStickerDescription(path),
        })),
      );
      stickers.sort((left, right) => left.name.localeCompare(right.name));
      const list = stickers.length
        ? stickers
            .map(({ name, description }) => `<sticker>\n<name>${name}</name>\n${description}\n</sticker>`)
            .join("\n")
        : "[暂无贴纸资源]";
      return { stickers, content: `<stickers>\n${STICKER_PROMPT}\n${list}\n</stickers>` };
    },
  };
}
