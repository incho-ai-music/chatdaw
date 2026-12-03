import { uid } from "../foundation/id.js";
import { validateSongSections, validateSongSectionFields } from "../foundation/song-sections.js";
import { createAsyncEditGuard } from "./async-state.js";

export function captureSongSectionsTarget(store) {
  const p = store.project, fingerprint = () => JSON.stringify([p.songSections, p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap]), baseline = fingerprint();
  return createAsyncEditGuard(store, { isCurrent: () => fingerprint() === baseline });
}

function events(store) { return validateSongSections(store.project.songSections ?? { events: [] }).events; }
export function resolveSongSection(store, reference, { allowName = false } = {}) {
  if (typeof reference !== "string" || !reference.trim() || reference.length > 200) throw new Error("请指定有效的段落 ID");
  const list = events(store), exact = list.find(e => e.id === reference), matches = exact ? [exact] : allowName ? list.filter(e => e.name === reference) : [];
  if (matches.length > 1) { const error = new Error(`存在多个同名段落“${reference}”，请核对开始拍并指定稳定 ID`); error.code = "ambiguous-reference"; throw error; }
  if (!matches.length) throw new Error("指定段落不存在，请重新读取工程并选择；未回退到整轨或其他段落");
  const e = matches[0]; return { id: e.id, name: e.name, type: e.type, startBeat: e.startBeat, endBeat: e.startBeat + e.durationBeats };
}
function commit(store, additions, assertCurrent, extra = {}) {
  assertCurrent?.();
  if (store.historyGroupDepth > 0) throw new Error("请先结束当前编辑手势");
  const songSections = validateSongSections({ events: additions }), previousProject = store.project;
  const timelineBeats = Math.max(previousProject.timelineBeats || 64, ...songSections.events.map(e => Math.ceil(e.startBeat + e.durationBeats)));
  store.commitPreparedProject({ ...previousProject, songSections, timelineBeats, ...extra }, new Map(), { revision: store.getRevision(), previousProject, preserveHistory: true, preserveOperations: true });
  return structuredClone(songSections);
}

export function addSongSection(store, fields, { assertCurrent } = {}) {
  return commit(store, [...events(store), { id: uid("section"), ...validateSongSectionFields(fields) }], assertCurrent);
}

export function updateSongSection(store, id, fields, { assertCurrent } = {}) {
  const current = events(store);
  if (!current.some(e => e.id === id)) throw new Error("段落已不存在，未修改其他对象");
  const next = validateSongSectionFields(fields);
  return commit(store, current.map(e => e.id === id ? { id, ...next } : e), assertCurrent);
}

export function deleteSongSection(store, id, { assertCurrent } = {}) {
  const current = events(store);
  if (!current.some(e => e.id === id)) throw new Error("段落已不存在，未删除其他对象");
  return commit(store, current.filter(e => e.id !== id), assertCurrent);
}

export function selectSongSectionRange(store, id) {
  const current = events(store), section = current.find(e => e.id === id);
  if (!section) throw new Error("段落已不存在");
  const timeSelection = { enabled: true, startBeat: section.startBeat, endBeat: section.startBeat + section.durationBeats, scope: "all", trackId: null };
  commit(store, current, null, { timeSelection });
  return { ...timeSelection };
}

export function validateSongSectionToolArgs(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !["action", "sectionId", "name", "type", "startBeat", "durationBeats", "confirmed"].includes(k)) || input.confirmed !== undefined && typeof input.confirmed !== "boolean") throw new Error("段落编辑参数无效");
  const { action, sectionId, confirmed, ...fields } = input;
  if (!["add", "update", "delete"].includes(action)) throw new Error("段落操作须为 add/update/delete");
  if (action === "add" ? sectionId !== undefined : typeof sectionId !== "string" || !sectionId.trim() || sectionId.length > 200) throw new Error("新增段落不接受 sectionId；修改/删除须明确指定段落 ID");
  if (action === "delete") { if (Object.keys(fields).length) throw new Error("删除标记不接受名称或范围字段"); return { action, sectionId }; }
  const valid = validateSongSectionFields(fields);
  return { action, ...(sectionId === undefined ? {} : { sectionId }), ...valid };
}

export function prepareSongSectionEdit(store, input, { signal } = {}) {
  const args = validateSongSectionToolArgs(input), target = captureSongSectionsTarget(store);
  const assertCurrent = () => { if (signal?.aborted) throw new DOMException("段落编辑已取消", "AbortError"); target(); };
  assertCurrent(); store.assertPersistenceCurrent?.();
  const current = events(store), previousSection = args.action === "add" ? null : current.find(e => e.id === args.sectionId);
  if (args.action !== "add" && !previousSection) throw new Error("指定段落不存在，未修改其他标记或媒体");
  const { action, sectionId, ...fields } = args;
  const section = action === "delete" ? { ...previousSection } : { id: previousSection?.id || uid("section"), ...fields };
  const next = validateSongSections({ events: action === "add" ? [...current, section] : action === "update" ? current.map(e => e.id === sectionId ? section : e) : current.filter(e => e.id !== sectionId) }).events;
  const receipt = { action, section, previousSection: previousSection ? { ...previousSection } : null }, preview = structuredClone(receipt);
  let published = false;
  return { preview, assertCurrent, publish() {
    assertCurrent(); if (published) throw new Error("该段落编辑已保存，请勿重复提交");
    commit(store, next, assertCurrent); published = true; return structuredClone(receipt);
  } };
}
