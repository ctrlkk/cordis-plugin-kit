import { onTestFinished, vi } from "vitest";

/** 不创建网络连接的 WebSocket 替身。 */
export class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState: number = FakeWebSocket.CONNECTING;
  readonly send = vi.fn<(data: string) => void>();

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  receive(packet: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(packet) }));
  }

  close(code = 1000, reason = "normal") {
    this.readyState = FakeWebSocket.CLOSED;
    queueMicrotask(() => this.dispatchEvent(Object.assign(new Event("close"), { code, reason })));
  }

  packets(): Array<Record<string, any>> {
    return this.send.mock.calls.map(([data]) => JSON.parse(data));
  }
}

export function mockWebSocket() {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

export async function flushMicrotasks() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}
