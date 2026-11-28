/** 取消只结束本次等待，仍观察底层 Promise 的结果，其他调用者可以继续等待。 */
export async function waitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  getAbortReason: (signal: AbortSignal, alreadyAborted: boolean) => unknown = (signal) => signal.reason,
): Promise<T> {
  if (!signal) return promise;

  const alreadyAborted = signal.aborted;
  const cancellation = Promise.withResolvers<never>();
  const onAbort = () => {
    try {
      cancellation.reject(getAbortReason(signal, alreadyAborted));
    } catch (error) {
      cancellation.reject(error);
    }
  };

  if (alreadyAborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  try {
    return await Promise.race([cancellation.promise, promise]);
  } finally {
    if (!alreadyAborted) signal.removeEventListener("abort", onAbort);
  }
}
