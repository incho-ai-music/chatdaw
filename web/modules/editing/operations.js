const fields = { analysis: new Set(["file:musicAnalysis"]), transients: new Set(["clip:transientMarkers"]), align: new Set(["clip:transientMarkers", "clip:startBeat"]) };
const activeReceipts = new WeakSet();
const clone = value => structuredClone(value);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const property = (target, key, copy = true) => ({ exists: Object.hasOwn(target, key), value: copy ? clone(target[key]) : target[key] });
const fail = message => { const error = new Error(message); error.code = "operation-conflict"; throw error; };

function locate(project, target) {
  const matches = target.entity === "file" ? (project.files || []).filter(file => file.id === target.id)
    : (project.tracks || []).flatMap(track => (track.clips || []).filter(clip => clip.id === target.id));
  if (matches.length !== 1) fail("操作目标已删除或不唯一，未覆盖当前编辑");
  return matches[0];
}

function source(project, fileId) {
  const file = locate(project, { entity: "file", id: fileId });
  return { id: file.id, storageKey: file.storageKey ?? null, objectUrl: file.objectUrl ?? null, durationSec: file.durationSec };
}

function base(store, kind) {
  if (!store.project.id) fail("工程缺少稳定标识，无法记录按操作恢复");
  return { version: 1, id: crypto.randomUUID(), projectId: store.project.id, epoch: store.operationEpoch, kind };
}

export function prepareFieldOperation(store, kind, targets) {
  if (!fields[kind]) fail("未知的操作类型");
  const changes = targets.map(target => {
    if (!fields[kind].has(`${target.entity}:${target.key}`)) fail("字段不属于该操作");
    return { ...target, before: property(locate(store.project, target), target.key) };
  });
  const guards = targets.map(target => {
    const item = locate(store.project, target);
    const fileId = target.entity === "file" ? item.id : item.fileId;
    return { entity: target.entity, id: target.id, fileId, source: source(store.project, fileId) };
  });
  return () => {
    const patches = changes.map(change => ({ ...change, after: property(locate(store.project, change), change.key) })).filter(change => !same(change.before, change.after));
    if (!patches.length) return null;
    const receipt = { ...base(store, kind), guards, patches }; activeReceipts.add(receipt); return receipt;
  };
}

export function createAssetOperation(store, files) {
  const receipt = { ...base(store, "assets"), files: clone(files), anchors: store.project.files.filter(file => !files.some(item => item.id === file.id)).map(file => file.id) };
  store.retainOperationAssets(receipt.id, files);
  activeReceipts.add(receipt);
  return receipt;
}

export function releaseOperation(store, receipt) { activeReceipts.delete(receipt); store.releaseOperationAssets?.(receipt.id); }

export function reportOperation(store, callback, create) {
  if (!callback || !create) return;
  let receipt;
  try { receipt = create(); if (receipt) callback(receipt); }
  catch { if (receipt) releaseOperation(store, receipt); store.loadWarnings?.push("结果已写入，但未能记录按操作恢复信息"); }
}

import { referencesAudioFiles as references } from './media-references.js';

function projectWithOperation(store, receipt, direction, apply = true) {
  if (!["undo", "redo"].includes(direction)) fail("恢复方向无效");
  if (!activeReceipts.has(receipt)) fail("操作记录已释放或不是当前会话记录");
  if (receipt?.version !== 1 || receipt.projectId !== store.project.id || receipt.epoch !== store.operationEpoch) fail("工程已经切换，不能恢复旧工程操作");
  if (store.projectImportActive) fail("工程正在切换，请稍后重试");
  if (store.historyGroupDepth > 0) fail("已有编辑手势尚未结束，请结束后重试");
  store.assertPersistenceCurrent?.();
  const project = apply ? clone(store.project) : store.project;
  if (receipt.kind === "assets") {
    if (!receipt.files?.length || new Set(receipt.files.map(file => file.id)).size !== receipt.files.length) fail("素材操作记录无效");
    const ids = new Set(receipt.files.map(file => file.id));
    if (direction === "undo") {
      if (!store.hasOperationAssets(receipt.id, receipt.files)) fail("操作音频缓存已释放");
      for (const file of receipt.files) if (!same(locate(project, { entity: "file", id: file.id }), file)) fail("生成素材已有后续修改，未移除该素材");
      const { files: inventory, ...rest } = project;
      if (references(rest, ids)) fail("素材已被片段、冻结轨道或外部音源引用，请先撤销依赖操作");
      if (apply) project.files = project.files.filter(file => !ids.has(file.id));
    } else {
      if (project.files.some(file => ids.has(file.id))) fail("素材已存在，未重复恢复");
      if (!store.hasOperationAssets(receipt.id, receipt.files)) fail("恢复所需音频缓存已释放，请从工程历史或原任务恢复");
      if (apply) {
        const anchor = receipt.anchors.map(id => project.files.findIndex(file => file.id === id)).find(index => index >= 0);
        project.files.splice(anchor ?? project.files.length, 0, ...clone(receipt.files).reverse());
      }
    }
  } else {
    if (!fields[receipt.kind] || !receipt.patches?.length || !Array.isArray(receipt.guards)) fail("字段操作记录无效");
    for (const guard of receipt.guards) {
      const item = locate(project, guard);
      if ((guard.entity === "file" ? item.id : item.fileId) !== guard.fileId || !same(source(project, guard.fileId), guard.source)) fail("源音频已经改变，未应用旧操作");
    }
    for (const patch of receipt.patches) {
      if (!fields[receipt.kind].has(`${patch.entity}:${patch.key}`)) fail("字段操作记录越界");
      if (!receipt.guards.some(guard => guard.entity === patch.entity && guard.id === patch.id)) fail("字段操作缺少来源保护");
      const item = locate(project, patch), expected = direction === "undo" ? patch.after : patch.before;
      if (!same(property(item, patch.key, false), expected)) fail("目标字段已有后续修改，未覆盖当前编辑");
    }
    if (apply) for (const patch of receipt.patches) {
      const item = locate(project, patch), next = direction === "undo" ? patch.before : patch.after;
      if (next.exists) item[patch.key] = clone(next.value); else delete item[patch.key];
    }
  }
  return project;
}

export function inspectOperation(store, receipt, { direction = "undo" } = {}) {
  try { projectWithOperation(store, receipt, direction, false); return { allowed: true, reason: "仅恢复本操作的结果，保留其他编辑" }; }
  catch (error) { return { allowed: false, reason: error.message }; }
}

export function inspectOperationDelta(store, receipt, beforeProject) {
  try {
    const withoutResult = projectWithOperation(store, receipt, "undo");
    if (beforeProject?.id !== receipt.projectId || !same(withoutResult, beforeProject)) fail("工程还包含本步结果以外的变化，后续计划需要重新确认");
    return { owned: true };
  } catch (error) { return { owned: false, reason: error.message }; }
}

export async function restoreOperation(store, receipt, { direction = "undo" } = {}) {
  const previousProject = store.project, revision = store.getRevision(), before = JSON.stringify(previousProject);
  const project = projectWithOperation(store, receipt, direction);
  if (receipt.kind === "assets" && direction === "redo") await store.validateOperationAssets(receipt.id, receipt.files);
  if (store.project !== previousProject || store.getRevision() !== revision || JSON.stringify(store.project) !== before) fail("恢复期间工程发生变化，请重新核对后重试");
  store.assertPersistenceCurrent?.();
  store.commitPreparedProject(project, new Map(), { revision, previousProject, preserveHistory: true, preserveOperations: true });
  return { restored: true, operationId: receipt.id, direction };
}
