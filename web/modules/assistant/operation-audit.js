import { inspectOperation, restoreOperation } from "../editing/operations.js";

export function mountOperationControls(store, receipt, isBusy) {
  const element = document.createElement("div"); element.className = "agent-operation-actions";
  const undo = document.createElement("button"), redo = document.createElement("button"), status = document.createElement("small");
  undo.type = redo.type = "button"; undo.textContent = "撤销此结果"; redo.textContent = "恢复此结果";
  undo.dataset.operation = "undo"; redo.dataset.operation = "redo";
  element.append(undo, redo, status);
  let undone = false, pending = false, disposed = false, lastError = "";
  function refresh() {
    if (disposed) return;
    const direction = undone ? "redo" : "undo", check = inspectOperation(store, receipt, { direction });
    undo.disabled = undone || pending || isBusy() || !check.allowed;
    redo.disabled = !undone || pending || isBusy() || !check.allowed;
    status.textContent = pending ? "恢复中" : !check.allowed ? check.reason : lastError || (undone ? "已撤销，可恢复" : "可单独撤销，保留其他编辑");
  }
  async function apply(direction) {
    if (pending || isBusy() || !inspectOperation(store, receipt, { direction }).allowed) { refresh(); return; }
    pending = true; lastError = ""; refresh();
    try { await restoreOperation(store, receipt, { direction }); undone = direction === "undo"; }
    catch (error) { lastError = `未恢复：${error.message}`; }
    finally { pending = false; if (!disposed) refresh(); }
  }
  undo.addEventListener("click", () => { void apply("undo"); }); redo.addEventListener("click", () => { void apply("redo"); });
  const unsubscribe = store.subscribe(refresh); refresh();
  return { element, refresh, dispose() { disposed = true; unsubscribe(); } };
}
