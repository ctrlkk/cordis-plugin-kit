import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { SnowLumaProcess } from "snowluma";

export function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "fatfish-snowluma-test-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function qqProcess(overrides: Partial<SnowLumaProcess> = {}): SnowLumaProcess {
  return {
    pid: 123,
    name: "QQ.exe",
    path: "",
    injected: false,
    connected: false,
    loggedIn: false,
    uin: "0",
    status: "available",
    error: "",
    method: "",
    account: null,
    ...overrides,
  };
}
