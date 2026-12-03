export function createAsyncEditGuard(store, { signal, isCurrent = () => true } = {}) {
  const project = store.project;
  return () => {
    if (signal?.aborted) throw new DOMException("编辑任务已取消", "AbortError");
    if (store.project !== project || !isCurrent()) {
      const error = new Error("任务期间目标素材或工程发生变化，旧结果未写入");
      error.code = "stale-edit";
      throw error;
    }
  };
}
