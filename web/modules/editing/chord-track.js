import { uid } from "../foundation/id.js";
import { CHORD_ROOTS, validateChordTrack, validateChordCopyArgs, buildChordRangeCopies } from "../midi/chord-track.js";
import { mapAnalysisHarmony, analysisHarmonyFingerprint } from "./analysis-harmony-source.js";
import { createAsyncEditGuard } from "./async-state.js";

export function captureChordTrackTarget(store) {
  const project = store.project, signature = JSON.stringify(project.chordTrack);
  return () => {
    if (store.project !== project || JSON.stringify(store.project.chordTrack) !== signature) throw new Error("和弦轨或工程已经变化，请重新打开编辑，当前修改未被覆盖");
  };
}

function commit(store, events, assertCurrent, endBeat = 0) {
  assertCurrent?.();
  if (store.historyGroupDepth > 0) throw new Error("请先结束当前编辑手势");
  const chordTrack = validateChordTrack({ events }), previousProject = store.project;
  store.commitPreparedProject({ ...previousProject, chordTrack,
    timelineBeats: Math.max(previousProject.timelineBeats || 64, Math.ceil(endBeat), ...chordTrack.events.map(e => Math.ceil(e.startBeat + e.durationBeats))),
  }, new Map(), { revision: store.getRevision(), previousProject, preserveHistory: true, preserveOperations: true });
  return chordTrack;
}

export function addChordEvent(store, chord, { assertCurrent } = {}) {
  return commit(store, [...(store.project.chordTrack?.events || []), { ...chord, id: uid("chord") }], assertCurrent);
}

export function updateChordEvent(store, id, changes, { assertCurrent } = {}) {
  const events = store.project.chordTrack?.events || [];
  if (!events.some(e => e.id === id)) throw new Error("和弦段不存在，未修改其他对象");
  if (!changes || Object.keys(changes).some(k => !["root", "quality", "startBeat", "durationBeats"].includes(k))) throw new Error("和弦修改字段无效");
  return commit(store, events.map(e => e.id === id ? { ...e, ...changes } : e), assertCurrent);
}

export function deleteChordEvent(store, id, { assertCurrent } = {}) {
  const events = store.project.chordTrack?.events || [];
  if (!events.some(e => e.id === id)) throw new Error("和弦段不存在，未删除其他对象");
  return commit(store, events.filter(e => e.id !== id), assertCurrent);
}

export function transposeChordTrack(store, semitones, { assertCurrent } = {}) {
  if (!Number.isInteger(semitones) || Math.abs(semitones) > 12 || !semitones) throw new Error("移调须为 -12 至 12 的非零整数半音");
  const events = store.project.chordTrack?.events || [];
  if (!events.length) throw new Error("和弦轨为空");
  return commit(store, events.map(e => ({ ...e, root: e.root === null ? null : CHORD_ROOTS[(CHORD_ROOTS.indexOf(e.root) + semitones + 12) % 12] })), assertCurrent);
}

export function appendChordSequence(store, chords, startBeat, { assertCurrent } = {}) {
  if (!Array.isArray(chords) || !chords.length || chords.length > 256) throw new Error("请填写 1–256 段和弦");
  let beat = startBeat;
  const additions = chords.map(chord => {
    if (!chord || Object.keys(chord).some(k => !["root", "quality", "durationBeats"].includes(k))) throw new Error("和弦列表格式无效");
    const event = { ...chord, id: uid("chord"), startBeat: beat }; beat += chord.durationBeats; return event;
  });
  return commit(store, [...(store.project.chordTrack?.events || []), ...additions], assertCurrent);
}

export function prepareAnalysisChordTrack(store, input, { signal } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !["fileId", "clipId", "startBeat"].includes(k))
    || typeof input.fileId !== "string" || !input.fileId.trim() || input.clipId !== undefined && (typeof input.clipId !== "string" || !input.clipId.trim())
    || input.startBeat !== undefined && (!Number.isFinite(input.startBeat) || input.startBeat < 0 || input.startBeat > 1e6)) throw new Error("请选择明确的分析素材、可选片段和有效起始拍");
  const args = structuredClone(input), p = store.project, file = store.getFile(args.fileId), clip = args.clipId ? store.findClip(args.clipId)?.clip : null;
  if (!file || !Number.isFinite(file.durationSec) || file.durationSec <= 0) throw new Error("分析素材的时长无效");
  if (args.clipId && (!clip || clip.fileId !== file.id || !Number.isFinite(clip.startBeat) || clip.startBeat < 0 || !Number.isFinite(clip.durationSec) || clip.durationSec <= 0
    || clip.offsetSec !== undefined && (!Number.isFinite(clip.offsetSec) || clip.offsetSec < 0)
    || clip.sourceDurationSec !== undefined && (!Number.isFinite(clip.sourceDurationSec) || clip.sourceDurationSec <= 0))) throw new Error("参考片段或源区间无效，请重新选择");
  const fingerprint = () => JSON.stringify([analysisHarmonyFingerprint(store, args), p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap, p.chordTrack]);
  const baseline = fingerprint(), assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => fingerprint() === baseline });
  assertCurrent(); store.assertPersistenceCurrent?.();
  const mapped = mapAnalysisHarmony(store, args);
  if (!mapped.segments.length) throw new Error("该范围内没有分析和弦，未追加任何内容");
  if (mapped.segments.some(s => s.endBeat - s.startBeat < 1 / 16)) throw new Error("映射后存在短于 1/16 拍的和弦，请调整片段边界或修正分析后重试");
  const additions = validateChordTrack({ events: mapped.segments.map(s => ({ id: uid("chord"), root: s.root, quality: s.quality, startBeat: s.startBeat, durationBeats: s.endBeat - s.startBeat })) }).events;
  validateChordTrack({ events: [...(p.chordTrack?.events || []), ...additions] });
  const startBeat = additions[0].startBeat, endBeat = additions.at(-1).startBeat + additions.at(-1).durationBeats;
  const preview = { fileId: args.fileId, clipId: args.clipId || null, fileName: mapped.fileName, trackName: mapped.trackName,
    sourceStartSec: mapped.sourceStartSec, sourceEndSec: mapped.sourceEndSec, anchorBeat: mapped.anchorBeat,
    startBeat, endBeat,
    warnings: (Array.isArray(file.musicAnalysis.warnings) ? file.musicAnalysis.warnings : []).filter(warning => typeof warning === "string" && warning.trim()),
    restCount: additions.filter(e => e.root === null).length, events: structuredClone(additions) };
  let published = false;
  return { preview, assertCurrent, publish() {
    assertCurrent(); if (published) throw new Error("该分析和弦已写入，请勿重复提交");
    commit(store, [...(store.project.chordTrack?.events || []), ...additions], assertCurrent);
    published = true; return { eventIds: additions.map(e => e.id), addedCount: additions.length, startBeat, endBeat };
  } };
}

export function validateChordCopyToolArgs(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !["sourceRange", "startBeat", "copies", "confirmed"].includes(k)) || input.confirmed !== undefined && typeof input.confirmed !== "boolean") throw new Error("和弦复制工具参数无效");
  const { confirmed, ...args } = input;
  return validateChordCopyArgs(args);
}

export function validateChordEditToolArgs(input) {
  const fields = { append: ["startBeat", "chords"], update: ["eventId", "root", "quality", "startBeat", "durationBeats"], delete: ["eventId"], transpose: ["semitones"] };
  if (!input || typeof input !== "object" || Array.isArray(input) || !Object.hasOwn(fields, input.action)
    || Object.keys(input).some(k => !["action", "confirmed", ...fields[input.action]].includes(k))
    || input.confirmed !== undefined && typeof input.confirmed !== "boolean") throw new Error("和弦编辑参数无效，请按操作提供完整字段");
  const { confirmed, ...args } = input;
  if (fields[args.action].some(k => !Object.hasOwn(args, k))) throw new Error("和弦编辑缺少完整字段");
  if (["update", "delete"].includes(args.action) && (typeof args.eventId !== "string" || !args.eventId.trim() || args.eventId.length > 200)) throw new Error("请明确指定已有和弦段的稳定 ID");
  if (args.action === "transpose" && (!Number.isInteger(args.semitones) || !args.semitones || Math.abs(args.semitones) > 12)) throw new Error("移调须为 -12 至 12 的非零整数半音");
  if (args.action === "update") validateChordTrack({ events: [{ id: args.eventId, root: args.root, quality: args.quality, startBeat: args.startBeat, durationBeats: args.durationBeats }] });
  if (args.action === "append") {
    if (!Array.isArray(args.chords) || !args.chords.length || args.chords.length > 256) throw new Error("请填写 1–256 段明确和弦");
    let beat = args.startBeat;
    for (const chord of args.chords) {
      if (!chord || typeof chord !== "object" || Array.isArray(chord) || Object.keys(chord).some(k => !["root", "quality", "durationBeats"].includes(k))) throw new Error("和弦列表格式无效");
      validateChordTrack({ events: [{ ...chord, id: "validation", startBeat: beat }] }); beat += chord.durationBeats;
    }
  }
  return structuredClone(args);
}

export function prepareChordTrackEdit(store, input, { signal } = {}) {
  const args = validateChordEditToolArgs(input), p = store.project;
  const fingerprint = () => JSON.stringify([p.chordTrack, p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap]);
  const baseline = fingerprint(), assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => fingerprint() === baseline });
  assertCurrent(); store.assertPersistenceCurrent?.();
  const current = validateChordTrack(Object.hasOwn(p, "chordTrack") ? p.chordTrack : { events: [] }).events;
  const previous = current.find(e => e.id === args.eventId);
  if (["update", "delete"].includes(args.action) && !previous) throw new Error("指定和弦段不存在，请重新读取稳定 ID；未修改其他对象");
  let before = [], after = [];
  if (args.action === "append") {
    let beat = args.startBeat;
    after = args.chords.map(chord => { const e = { ...chord, id: uid("chord"), startBeat: beat }; beat += chord.durationBeats; return e; });
  } else if (args.action === "update") {
    before = [previous]; after = [{ id: previous.id, root: args.root, quality: args.quality, startBeat: args.startBeat, durationBeats: args.durationBeats }];
    if (["root", "quality", "startBeat", "durationBeats"].every(k => previous[k] === after[0][k])) throw new Error("和弦段已是所需状态，无需修改");
  } else if (args.action === "delete") before = [previous];
  else {
    if (!current.some(e => e.root !== null)) throw new Error("和弦轨没有可移调的和弦");
    before = current; after = current.map(e => ({ ...e, root: e.root === null ? null : CHORD_ROOTS[(CHORD_ROOTS.indexOf(e.root) + args.semitones + 12) % 12] }));
    if (current.every((e, i) => e.root === after[i].root)) throw new Error("和弦标记不含八度；整八度移调不会改变根音，无需修改");
  }
  const removed = new Set(before.map(e => e.id)), next = validateChordTrack({ events: [...current.filter(e => !removed.has(e.id)), ...after] }).events;
  const receipt = structuredClone({ action: args.action, before, after, ...(args.action === "transpose" ? { semitones: args.semitones } : {}) });
  let published = false;
  return { preview: structuredClone(receipt), assertCurrent, publish() {
    assertCurrent(); if (published) throw new Error("该和弦编辑已保存，请勿重复提交");
    commit(store, next, assertCurrent); published = true; return structuredClone(receipt);
  } };
}

export function prepareChordRangeCopy(store, input, { signal } = {}) {
  const args = validateChordCopyToolArgs(input), p = store.project;
  const fingerprint = () => JSON.stringify([p.chordTrack, p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap]);
  const baseline = fingerprint(), assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => fingerprint() === baseline });
  assertCurrent(); store.assertPersistenceCurrent?.();
  const plan = buildChordRangeCopies(p.chordTrack, args), additions = plan.events.map(e => ({ ...e, id: uid("chord") }));
  validateChordTrack({ events: [...p.chordTrack.events, ...additions] });
  const preview = structuredClone({ ...plan, events: additions }); let published = false;
  return { preview, assertCurrent, publish() {
    assertCurrent(); if (published) throw new Error("该复制结果已写入，请勿重复提交");
    commit(store, [...store.project.chordTrack.events, ...additions], assertCurrent, plan.endBeat); published = true;
    return { eventIds: additions.map(e => e.id), addedCount: additions.length, sourceCount: plan.sourceCount, copies: plan.copies, sourceRange: { ...plan.sourceRange }, startBeat: plan.startBeat, endBeat: plan.endBeat };
  } };
}
