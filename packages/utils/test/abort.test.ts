import { waitWithSignal } from "utils/abort";
import { expect, test, vi } from "vitest";

test("取消一个等待者不会影响共享任务或其他等待者", async () => {
  const task = Promise.withResolvers<string>();
  const cancelled = new AbortController();
  const live = new AbortController();
  const removeCancelled = vi.spyOn(cancelled.signal, "removeEventListener");
  const removeLive = vi.spyOn(live.signal, "removeEventListener");
  const reason = new Error("取消等待");

  const first = expect(waitWithSignal(task.promise, cancelled.signal)).rejects.toBe(reason);
  const second = waitWithSignal(task.promise, live.signal);
  cancelled.abort(reason);
  await first;
  expect(removeCancelled).toHaveBeenCalledWith("abort", expect.any(Function));

  task.resolve("完成");
  await expect(second).resolves.toBe("完成");
  expect(removeLive).toHaveBeenCalledWith("abort", expect.any(Function));
});

test("调用方可以区分等待开始前和等待期间的取消原因", async () => {
  const reason = "原始取消原因";
  function getAbortReason(signal: AbortSignal, alreadyAborted: boolean) {
    return alreadyAborted ? signal.reason : new DOMException("取消等待", "AbortError");
  }
  await expect(waitWithSignal(Promise.resolve("已完成"), AbortSignal.abort(reason), getAbortReason)).rejects.toBe(
    reason,
  );

  const task = Promise.withResolvers<void>();
  const controller = new AbortController();
  const waiting = expect(waitWithSignal(task.promise, controller.signal, getAbortReason)).rejects.toMatchObject({
    name: "AbortError",
    message: "取消等待",
  });
  controller.abort(reason);
  await waiting;
  task.reject(new Error("共享任务随后失败"));
});
