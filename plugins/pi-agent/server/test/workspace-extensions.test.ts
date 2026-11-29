import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, test } from "vitest";
import { getWorkspaceExtensionPaths } from "../src/workspace-extensions.ts";

let workspace: string;

afterEach(async () => {
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

test("扩展目录不存在时不加载扩展", async () => {
  workspace = await mkdtemp(join(tmpdir(), "pi-agent-extensions-"));
  expect(await getWorkspaceExtensionPaths(workspace)).toEqual([]);
});

test("只显式加载工作区扩展，并保留 Pi 默认扩展隔离", async () => {
  workspace = await mkdtemp(join(tmpdir(), "pi-agent-extensions-"));
  const extensions = join(workspace, ".pi", "extensions");
  const agentDir = join(workspace, "agent");
  await mkdir(join(extensions, "nested"), { recursive: true });
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(
    join(extensions, "hello.ts"),
    `
    import { appendFileSync } from "node:fs";
    export default (pi) => {
      pi.registerTool({ name: "hello", label: "Hello", description: "Hello", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [], details: undefined }) });
      pi.on("session_start", () => appendFileSync(${JSON.stringify(join(workspace, "events"))}, "start\\n"));
      pi.on("session_shutdown", () => appendFileSync(${JSON.stringify(join(workspace, "events"))}, "stop\\n"));
    };
  `,
  );
  await writeFile(join(extensions, "nested", "index.js"), 'export default (pi) => pi.on("agent_end", () => {});');
  await writeFile(join(extensions, "ignored.txt"), "ignored");
  await writeFile(
    join(agentDir, "extensions", "unwanted.js"),
    'export default (pi) => pi.on("agent_start", () => {});',
  );

  const paths = await getWorkspaceExtensionPaths(workspace);
  expect(paths).toEqual([join(extensions, "hello.ts"), join(extensions, "nested")]);
  const loader = new DefaultResourceLoader({
    cwd: workspace,
    agentDir,
    settingsManager: SettingsManager.inMemory(),
    noExtensions: true,
    additionalExtensionPaths: paths,
  });
  await loader.reload();
  expect(loader.getExtensions().errors).toEqual([]);
  expect(loader.getExtensions().extensions).toHaveLength(2);
  const { session } = await createAgentSession({
    cwd: workspace,
    agentDir,
    settingsManager: SettingsManager.inMemory(),
    sessionManager: SessionManager.inMemory(),
    resourceLoader: loader,
    tools: ["hello"],
  });
  try {
    await session.bindExtensions({ mode: "print" });
    expect(session.getActiveToolNames()).toContain("hello");
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    expect(await readFile(join(workspace, "events"), "utf8")).toBe("start\nstop\n");
  } finally {
    session.dispose();
  }
});
