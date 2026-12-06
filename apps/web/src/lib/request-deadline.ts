/** Bound a read, even if an SDK could not cancel the work it already started. */
export function withRequestDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>, timeoutMs = 70_000, callerSignal?: AbortSignal
): Promise<T> {
  if (callerSignal?.aborted) return Promise.reject(callerSignal.reason);
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const cancel = () => {
      controller.abort(callerSignal?.reason);
      cleanup();
      reject(controller.signal.reason);
    };
    const timer = setTimeout(() => {
      const error = new DOMException('The request took too long.', 'TimeoutError');
      controller.abort(error);
      cleanup();
      reject(error);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', cancel);
    };
    callerSignal?.addEventListener('abort', cancel, { once: true });
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    }).then(resolve, reject).finally(cleanup);
  });
}
