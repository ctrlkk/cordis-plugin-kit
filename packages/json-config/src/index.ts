import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

interface JsonConfigOptions<T> {
  file: string;
  /** 校验后的配置应当是可往返 JSON 的数据。 */
  schema: { parse(input: unknown): T };
  defaults: unknown;
}

function readJsonConfig<T>({ file, schema, defaults }: JsonConfigOptions<T>): T {
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }

  try {
    const input: unknown = text === undefined ? defaults : JSON.parse(text);
    return structuredClone(schema.parse(input));
  } catch (cause) {
    const source = text === undefined ? "默认配置" : "配置文件";
    throw new Error(`${source}无效：${file}`, { cause });
  }
}

function writeJsonConfig(file: string, contents: string) {
  // 只在真正落盘时创建目录，让不保存配置的插件不产生数据目录。
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // 保留写入失败的原始原因。
    }
    throw error;
  }
}

/** 为插件维护一份服务端配置；首次写入时才创建配置文件所在目录。 */
export function createJsonConfig<T>(options: JsonConfigOptions<T>) {
  let current = readJsonConfig(options);
  let updating = false;

  return {
    get(): T {
      return structuredClone(current);
    },
    update(edit: (snapshot: T) => T): T {
      if (updating) throw new Error("不能在配置更新过程中再次更新同一份配置。");
      updating = true;
      try {
        const next = structuredClone(options.schema.parse(edit(structuredClone(current))));
        const json = JSON.stringify(next, null, 2);
        if (json === undefined) throw new TypeError("配置必须能序列化为 JSON。");
        writeJsonConfig(options.file, `${json}\n`);
        current = next;
        return structuredClone(current);
      } finally {
        updating = false;
      }
    },
  };
}
