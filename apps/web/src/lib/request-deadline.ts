/** Bound a read, even if an SDK could not cancel the work it already started. */
export function withRequestDeadline<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs = 70_000): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new DOMException('The request took too long.', 'TimeoutError');
      controller.abort(error);
      reject(error);
    }, timeoutMs);
    Promise.resolve().then(() => operation(controller.signal)).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
