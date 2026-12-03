import { runTool } from "../editing/commands.js";
import { READ_ONLY_AGENT_TOOLS } from "./plan.js";
import { inspectOperationDelta, releaseOperation } from "../editing/operations.js";

const RETRYABLE_AGENT_TOOLS = new Set([
  "get_project_state", "list_effect_plugins", "validate_export_readiness",
  "analyze_audio_file", "check_plugin_environment",
]);
const ASYNC_WRITES = new Set(["generate_music", "analyze_music_file", "render_clip_with_plugins", "analyze_clip_transients", "align_clip_transients", "generate_image"]);
const COMPLETED_READ_OUTPUTS = new Set(["generate_lrc", "align_lrc"]);

export function supportsSnapshotAudit(name) {
  return !ASYNC_WRITES.has(name);
}

export function attachToolOutcome(summary, result) {
  if (!summary || typeof summary !== "object") return summary;
  const next = { ...summary };
  for (const key of ["verification", "error", "code", "cancelled", "stopped", "staleState", "retryRequired", "confirmationRequired", "failure", "skipped", "completionUnknown", "executionConflict", "reason"]) {
    if (result && Object.hasOwn(result, key)) next[key] = result[key];
  }
  if (result?.error || result?.cancelled || result?.staleState || result?.confirmationRequired || result?.verification?.verified === false) {
    if (Object.hasOwn(next, "ok")) next.ok = false;
    if (Object.hasOwn(next, "message")) next.message = result.error || result.reason || "结果未通过核对或执行已停止，请读取当前工程后再继续";
  }
  return next;
}

export function settlePendingToolCalls(messages, reason) {
  const pending = new Map();
  for (const message of messages) {
    if (message.role === "assistant") for (const call of message.tool_calls || []) pending.set(call.id, call);
    if (message.role === "tool") pending.delete(message.tool_call_id);
  }
  for (const id of pending.keys()) messages.push({
    role: "tool", tool_call_id: id,
    content: JSON.stringify({ cancelled: true, completionUnknown: true, reason }),
  });
}

export function captureExecutionState(store) {
  return { project: store.project, revision: store.getRevision(), json: JSON.stringify(store.project) };
}

export function matchesExecutionState(store, state) {
  return store.project === state.project && store.getRevision() === state.revision
    && JSON.stringify(store.project) === state.json;
}

export function assertExecutionActive(signal) {
  if (signal?.aborted) throw new DOMException("请求已取消", "AbortError");
}

function retryDelay(signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new DOMException("请求已取消", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, 160);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export async function runGuardedAgentTool(store, engine, name, args, { signal, onRetry, generationRequestId, onOperationCommitted, accompanimentDraft } = {}) {
  const initial = captureExecutionState(store);
  const assertReadUnchanged = () => {
    if (READ_ONLY_AGENT_TOOLS.has(name) && !matchesExecutionState(store, initial)) {
      const error = new Error("只读检查期间工程发生变化，旧检查结果未采用，请重新确认计划");
      error.code = "stale-execution";
      throw error;
    }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    assertExecutionActive(signal);
    if (!matchesExecutionState(store, initial)) {
      const error = new Error("工程在重试等待期间发生变化，请重新确认计划");
      error.code = "stale-execution";
      throw error;
    }
    if (!READ_ONLY_AGENT_TOOLS.has(name) && store.historyGroupDepth > 0) {
      const error = new Error("当前编辑手势尚未结束，未执行助手修改，请结束编辑后重新确认");
      error.code = "stale-execution";
      throw error;
    }
    const receipts = [];
    let committedState, onlyOwnedCommit = false;
    const observeCommit = receipt => {
      receipts.push(receipt);
      onlyOwnedCommit = receipts.length === 1 && store.project === initial.project
        && store.getRevision() === initial.revision
        && inspectOperationDelta(store, receipt, JSON.parse(initial.json)).owned;
      committedState = captureExecutionState(store);
      onOperationCommitted?.(receipt);
    };
    try {
      // Group only the synchronous command dispatch, never user edits during an await.
      // This command owns an atomic prepared-project commit and its single undo entry.
      const ownsHistory = ["create_accompaniment", "copy_chord_range", "edit_song_section", "edit_chord_track"].includes(name);
      if (!ownsHistory) store.beginHistoryGroup();
      let pending;
      try { pending = runTool(store, engine, name, args, { signal, generationRequestId, accompanimentDraft, onOperationCommitted: ASYNC_WRITES.has(name) ? observeCommit : onOperationCommitted }); }
      finally { if (!ownsHistory) store.endHistoryGroup(); }
      const result = await pending;
      assertExecutionActive(signal);
      if (ASYNC_WRITES.has(name)) {
        const ownState = committedState && onlyOwnedCommit && store.project === committedState.project
          && store.getRevision() === committedState.revision + 1 && JSON.stringify(store.project) === committedState.json;
        if (!ownState && !matchesExecutionState(store, initial)) return {
          ...result, executionConflict: true,
          reason: "本步结果已保留；工程变化不能确认为仅来自本步，后续旧计划停止，请重新确认",
        };
      }
      // Preserve delivered files; stop the dependent plan without repeating the request.
      if (COMPLETED_READ_OUTPUTS.has(name) && !matchesExecutionState(store, initial)) return {
        ...result, executionConflict: true,
        reason: "原请求已完成，文件结果已保留；工程在等待期间发生变化，后续旧计划未执行",
      };
      assertReadUnchanged();
      return result;
    } catch (error) {
      assertExecutionActive(signal);
      assertReadUnchanged();
      if (attempt || !RETRYABLE_AGENT_TOOLS.has(name) || !matchesExecutionState(store, initial)) throw error;
      onRetry?.(name);
      await retryDelay(signal);
    } finally {
      if (!onOperationCommitted) for (const receipt of receipts) releaseOperation(store, receipt);
    }
  }
}
