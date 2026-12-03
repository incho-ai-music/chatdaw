export function checkTask({ signal, assertCurrent } = {}) {
  if (signal?.aborted) throw new DOMException("生成任务已取消", "AbortError");
  assertCurrent?.();
}

export function waitForTask(ms, options = {}) {
  checkTask(options);
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); options.signal?.removeEventListener("abort", abort); reject(new DOMException("生成任务已取消", "AbortError")); };
    const timer = setTimeout(() => {
      options.signal?.removeEventListener("abort", abort);
      try { checkTask(options); resolve(); } catch (error) { reject(error); }
    }, ms);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
  });
}
