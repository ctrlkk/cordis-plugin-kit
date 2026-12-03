import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { createJsonConfig } from "../src/index.ts";

interface TestConfig {
  queue: { capacity: number };
}

function configOptions() {
  const directory = mkdtempSync(join(tmpdir(), "cordis-config-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    file: join(directory, "config.json"),
    defaults: { queue: { capacity: 10 } },
    schema: {
      parse(input: unknown): TestConfig {
        const config = input as TestConfig;
        if (!Number.isInteger(config?.queue?.capacity) || config.queue.capacity < 1) {
          throw new Error("队列容量须为正整数。");
        }
        return config;
      },
    },
  };
}

test("首次读取使用默认值，更新从最新配置开始并隔离快照", () => {
  const options = configOptions();
  const config = createJsonConfig(options);
  expect(config.get()).toEqual({ queue: { capacity: 10 } });
  expect(existsSync(options.file)).toBe(false);

  const snapshot = config.get();
  snapshot.queue.capacity = 99;
  for (let index = 0; index < 2; index += 1) {
    config.update((current) => ({ queue: { capacity: current.queue.capacity + 1 } }));
  }
  expect(createJsonConfig(options).get()).toEqual({ queue: { capacity: 12 } });

  expect(() =>
    config.update((current) => {
      current.queue.capacity = 0;
      return current;
    }),
  ).toThrow("队列容量须为正整数。");
  expect(config.get()).toEqual({ queue: { capacity: 12 } });
  expect(JSON.parse(readFileSync(options.file, "utf8"))).toEqual({ queue: { capacity: 12 } });
});

test.each(['{"queue":', '{"queue":{"capacity":0}}'])("不使用默认值覆盖无效配置文件 %s", (contents) => {
  const options = configOptions();
  writeFileSync(options.file, contents);
  expect(() => createJsonConfig(options)).toThrow("配置文件无效");
  expect(readFileSync(options.file, "utf8")).toBe(contents);
});

test("写入时才创建缺失的目录", () => {
  const options = configOptions();
  const file = join(options.directory, "nested", "deep", "config.json");
  const config = createJsonConfig({ ...options, file });

  expect(config.get()).toEqual({ queue: { capacity: 10 } });
  expect(existsSync(dirname(file))).toBe(false);

  expect(config.update(() => ({ queue: { capacity: 20 } }))).toEqual({ queue: { capacity: 20 } });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ queue: { capacity: 20 } });
});

test("写入失败时保留当前配置、移除临时文件，并允许重试", () => {
  const options = configOptions();
  const config = createJsonConfig(options);
  mkdirSync(options.file);

  expect(() => config.update(() => ({ queue: { capacity: 20 } }))).toThrow();
  expect(config.get()).toEqual({ queue: { capacity: 10 } });
  expect(readdirSync(options.directory)).toEqual(["config.json"]);

  rmSync(options.file, { recursive: true });
  expect(config.update(() => ({ queue: { capacity: 30 } }))).toEqual({ queue: { capacity: 30 } });
  expect(createJsonConfig(options).get()).toEqual({ queue: { capacity: 30 } });
});
