import * as commands from "./commands.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { clipSourceDurationSec, timelineOffsetForSourceTime } from "../audio/clip-edit.js";
import { resolveAgentToolArgs } from "./tool-context.js";
import { prepareAccompanimentDraft } from "./accompaniment.js";
import { prepareChordRangeCopy, prepareChordTrackEdit } from "./chord-track.js";
import { validateChordTrack } from "../midi/chord-track.js";
import { prepareSongSectionEdit } from "./song-sections.js";
import { validateSongSections } from "../foundation/song-sections.js";

const pick = (value, keys) => value && Object.fromEntries(keys.map(key => [key, value[key]]));
const owners = project => [...(project.tracks || []), ...(project.returns || [])];
const track = (project, args) => owners(project).find(item => item.id === args.trackId);
const clip = (project, id) => {
  for (const owner of project.tracks || []) {
    const item = owner.clips?.find(item => item.id === id);
    if (item) return { trackId: owner.id, clip: item };
  }
  return null;
};
const effectFields = ["id", "pluginId", "params", "bypass", "latencySamples"];
const fx = (project, args) => {
  const owner = track(project, args);
  return owner && { id: owner.id, effects: owner.effects?.map(item => pick(item, effectFields)), automation: owner.automation, sidechain: owner.sidechain };
};
const notes = (project, args) => pick(track(project, args), ["id", "kind", "midiNotes", "midiEvents"]);
const takes = (project, args) => pick(track(project, args), ["id", "kind", "takes", "midiNotes", "midiEvents", "takeMode", "selectedTakeId"]);
const voice = (project, args) => pick(track(project, args), ["id", "kind", "instrument", "instrumentConfig", "midiChannel", "midiProgram", "midiBankMsb", "midiBankLsb"]);
const arrangement = project => ({ tracks: project.tracks, returns: project.returns });
const clips = project => project.tracks.map(item => ({ id: item.id, kind: item.kind, name: item.name, clips: item.clips }));
const mix = project => ({ master: project.master, channels: owners(project).map(item => pick(item, ["id", "volume", "pan", "mute", "solo"])) });
const property = key => (project, args) => ({ id: track(project, args)?.id, [key]: track(project, args)?.[key] });
const targetClip = (project, args) => clip(project, args.clipId);
const spec = (apply, select) => ({ apply, select });
const ok = apply => (store, args, engine) => { apply(store, args, engine); return { ok: true }; };

// Explicitly limited to synchronous, in-memory editing commands. No provider, DSP or persistence calls.
const projections = {
  create_track: spec((s, a) => commands.createTrack(s, a.name), arrangement),
  create_midi_track: spec((s, a) => commands.createMidiTrack(s, a.name), arrangement),
  create_bus: spec((s, a) => commands.createBusTrack(s, a.name), arrangement),
  create_return: spec((s, a) => commands.createReturnTrack(s, a.name, a.pluginId), arrangement),
  duplicate_track: spec(commands.duplicateTrack, arrangement),
  delete_track: spec((s, a) => commands.deleteTrack(s, a.trackId, { force: a.force === true }), arrangement),
  delete_return: spec((s, a) => commands.deleteReturnTrack(s, a.returnId), arrangement),
  add_clip_to_track: spec((s, a, e) => commands.addClipToTrack(s, e, a), clips),
  add_clip_to_new_track: spec((s, a, e) => commands.addClipToNewTrack(s, e, a), clips),
  trim_clip: spec(ok(commands.trimClip), targetClip),
  move_clip: spec(ok(commands.moveClip), targetClip),
  stretch_clip: spec(commands.stretchClip, targetClip),
  set_clip_fades: spec(commands.setClipFades, targetClip),
  split_clip: spec((s, a, e) => commands.splitClip(s, e, a), clips),
  repeat_clip: spec((s, a, e) => commands.repeatClip(s, e, a), clips),
  duplicate_selected_clip: spec((s, a, e) => commands.duplicateSelectedClip(s, e), clips),
  crossfade_clips: spec((s, a, e) => commands.crossfadeClips(s, e, a), (p, a) => [clip(p, a.leftClipId), clip(p, a.rightClipId)]),
  delete_clip: spec(ok((s, a) => commands.deleteClip(s, a.clipId)), targetClip),
  delete_time_selection: spec((s, a, e) => commands.deleteTimeSelection(s, e, a), p => ({ tracks: p.tracks.map(t => pick(t, ["id", "clips", "midiNotes"])), selection: p.timeSelection })),
  set_track_volume: spec(ok((s, a) => commands.setTrackVolume(s, a.trackId, a.volume)), property("volume")),
  set_track_pan: spec(ok((s, a) => commands.setTrackPan(s, a.trackId, a.pan)), property("pan")),
  toggle_track_mute: spec((s, a) => commands.toggleTrackMute(s, a.trackId), property("mute")),
  toggle_track_solo: spec((s, a) => commands.toggleTrackSolo(s, a.trackId), property("solo")),
  batch_set_track_mix: spec(commands.setTracksMixBatch, mix),
  set_track_bus: spec((s, a) => commands.setTrackBus(s, a.trackId, a.busId), property("busId")),
  set_track_send: spec((s, a) => commands.setTrackSend(s, a.trackId, a.returnId, a.value), property("sends")),
  set_track_send_reverb: spec(ok((s, a) => commands.setTrackSendReverb(s, a.trackId, a.value)), property("sends")),
  set_track_sidechain: spec(commands.setTrackSidechain, property("sidechain")),
  set_master_volume: spec(ok((s, a) => commands.setMasterVolume(s, a.volume)), p => p.master),
  set_master_limiter: spec(commands.setMasterLimiter, p => p.master),
  apply_mix_plan: spec(commands.applyMixPlan, mix),
  apply_mix_template: spec(commands.applyMixTemplate, (p, a) => ({ mix: mix(p), effects: a.trackId ? fx(p, a) : null, sends: a.trackId ? property("sends")(p, a) : null })),
  set_grid_division: spec((s, a) => commands.setGridDivision(s, a.division), p => p.gridDivision),
  set_loop: spec(commands.setLoop, p => p.loop),
  set_time_selection: spec(commands.setTimeSelection, p => p.timeSelection),
  clear_time_selection: spec(ok(s => commands.clearTimeSelection(s)), p => p.timeSelection),
  set_bpm: spec((s, a, e) => ({ bpm: commands.setBpm(s, e, a.bpm) }), p => pick(p, ["bpm", "tempoMap"])),
  add_midi_note: spec(commands.addMidiNote, (p, a) => ({ notes: notes(p, a), regions: track(p, a)?.midiRegions })),
  quantize_midi_notes: spec(commands.quantizeMidiNotes, notes),
  transpose_midi_notes: spec(commands.transposeMidiNotes, notes),
  set_midi_velocity: spec(commands.setMidiVelocity, notes),
  transform_midi_notes: spec(commands.transformMidiNotes, notes),
  clear_midi_notes_range: spec(commands.clearMidiNotesInRange, notes),
  set_midi_instrument: spec(commands.setMidiInstrument, voice),
  set_midi_external_output: spec(commands.setMidiExternalOutput, voice),
  set_midi_voice: spec(commands.setMidiVoice, voice),
  begin_midi_take: spec(commands.beginMidiTake, takes),
  finish_midi_take: spec(commands.finishMidiTake, takes),
  set_midi_take_mode: spec(commands.setMidiTakeMode, takes),
  toggle_midi_take_mute: spec(commands.toggleMidiTakeMute, takes),
  rename_midi_take: spec(commands.renameMidiTake, takes),
  toggle_midi_take_hidden: spec(commands.toggleMidiTakeHidden, takes),
  set_midi_takes_hidden: spec(commands.setMidiTakesHidden, takes),
  delete_midi_take: spec(commands.deleteMidiTake, takes),
  merge_midi_takes: spec(commands.mergeMidiTakes, takes),
  add_effect: spec((s, a) => commands.addEffect(s, a.trackId, a.type), fx),
  add_plugin_to_track: spec((s, a) => commands.addPluginToTrack(s, { trackId: a.trackId, pluginId: a.pluginId || a.type }), fx),
  rebind_plugin_instance: spec(commands.rebindPluginInstance, fx),
  remove_effect: spec(ok((s, a) => commands.removeEffect(s, a.trackId, a.effectId)), fx),
  move_effect: spec(commands.moveEffect, fx),
  copy_track_effects: spec(commands.copyTrackEffects, (p, a) => fx(p, { trackId: a.targetTrackId })),
  set_plugin_param: spec(commands.setPluginParam, fx),
  toggle_plugin_bypass: spec(commands.togglePluginBypass, fx),
  add_automation_point: spec(commands.addAutomationPoint, property("automation")),
  clear_automation: spec(commands.clearAutomation, property("automation")),
};

function snapshotStore(snapshot) {
  const project = structuredClone(snapshot);
  return { project, emit() {}, getFile: id => project.files?.find(file => file.id === id), findClip: id => {
    const found = clip(project, id);
    return found && { clip: found.clip, track: project.tracks.find(item => item.id === found.trackId) };
  } };
}

function snapshotEngine(project) {
  return {
    beatsToSec: beats => beats * 60 / project.bpm,
    secToBeats: seconds => seconds * project.bpm / 60,
    timelineBeatToSec: beat => beatToSeconds(beat, project.tempoMap, project.bpm),
    secToBeat: seconds => secondsToBeat(seconds, project.tempoMap, project.bpm),
  };
}

const ignoredViewFields = new Set(["selectedTrackId", "selectedClipId", "selectedClipIds", "selectedMidiNoteIds", "selectedMidiEventId", "selectedMidiRegionId", "midiEditorView", "automationView", "lastRenderVerification", "lastNativeRenderVerification"]);
function declaredIds(value, result = new Set()) {
  if (!value || typeof value !== "object") return result;
  if (typeof value.id === "string") result.add(value.id);
  for (const item of Object.values(value)) declaredIds(item, result);
  return result;
}

// New IDs differ when the same command is projected. Preserve all pre-existing IDs and graph references.
function canonical(value, existingIds) {
  const replacements = new Map();
  let prefix = "@new:";
  while ([...existingIds].some(id => id.startsWith(prefix))) prefix = `@${prefix}`;
  const collect = item => {
    if (!item || typeof item !== "object") return;
    if (typeof item.id === "string" && !existingIds.has(item.id) && !replacements.has(item.id)) replacements.set(item.id, `${prefix}${replacements.size}`);
    for (const key of Object.keys(item).sort()) if (!ignoredViewFields.has(key)) collect(item[key]);
  };
  collect(value);
  const walk = item => {
    if (typeof item === "string") return replacements.get(item) ?? item;
    if (!item || typeof item !== "object") return item;
    if (Array.isArray(item)) return item.map(walk);
    return Object.fromEntries(Object.keys(item).filter(key => !ignoredViewFields.has(key)).sort().map(key => [replacements.get(key) ?? key, walk(item[key])]));
  };
  return walk(value);
}

function equal(left, right) {
  if (left === right) return true;
  if (typeof left === "number" && typeof right === "number") return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= 1e-7;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

function mismatchPath(actual, expected, path = "target") {
  if (equal(actual, expected)) return null;
  if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object") return path;
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
  for (const key of keys) {
    if (!Object.hasOwn(actual, key) || !Object.hasOwn(expected, key)) return `${path}.${key}`;
    const mismatch = mismatchPath(actual[key], expected[key], `${path}.${key}`);
    if (mismatch) return mismatch;
  }
  return path;
}

const receiptKeys = ["id", "trackId", "clipId", "effectId", "takeId", "count", "changed", "cleared", "merged", "removed", "deleted", "moved"];
function receipt(value, template = value) {
  if (template === null || typeof template !== "object") return value;
  const result = {};
  for (const key of receiptKeys) if (Object.hasOwn(template, key)) result[key] = value?.[key];
  for (const key of ["note", "take"]) if (template[key]) result[key] = { id: value?.[key]?.id };
  if (Array.isArray(template.created)) result.created = value?.created?.map(item => ({ id: item.id }));
  return result;
}

const outcome = (verified, reason, extra = {}) => ({ verified: Boolean(verified), reason, method: "target-postcondition", ...extra });
const asyncNames = ["generate_music", "generate_image", "analyze_music_file", "analyze_clip_transients", "align_clip_transients", "render_clip_with_plugins"];
export const VERIFIED_AGENT_TOOLS = Object.freeze([...Object.keys(projections), ...asyncNames, "create_accompaniment", "copy_chord_range", "edit_song_section", "edit_chord_track"]);

export function verifyToolOutcome(store, name, args = {}, result = {}, beforeSnapshot = null) {
  if (result === null || result === undefined || result?.error || result?.cancelled || result?.staleState || result?.confirmationRequired) return outcome(false, "工具没有确认完成目标操作");
  const project = store?.project;
  if (!project) return outcome(false, "当前工程不存在");
  if (name === "generate_image") {
    const valid = typeof result.imageDataUri === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(result.imageDataUri);
    return outcome(valid, valid ? "图片数据 URI 已返回，内容与显示仍需单独验收" : "返回的图片数据格式无效，未展示结果");
  }
  if (!beforeSnapshot) return outcome(false, "缺少执行前快照，不能核对目标结果");
  let preview;
  try { preview = snapshotStore(beforeSnapshot); args = resolveAgentToolArgs(preview, name, args); }
  catch (error) { return outcome(false, `目标引用无效：${error.message}`); }
  const projection = projections[name];
  if (name === "edit_chord_track") {
    try {
      const draft = prepareChordTrackEdit(preview, args).preview, ids = declaredIds(beforeSnapshot), removed = new Set(draft.before.map(e => e.id));
      const chordTrack = validateChordTrack({ events: [...(beforeSnapshot.chordTrack?.events || []).filter(e => !removed.has(e.id)), ...draft.after] });
      const expected = { ...beforeSnapshot, chordTrack, timelineBeats: Math.max(beforeSnapshot.timelineBeats || 64, ...chordTrack.events.map(e => Math.ceil(e.startBeat + e.durationBeats))) };
      const actualReceipt = Object.fromEntries(Object.keys(draft).map(k => [k, result[k]]));
      const actual = canonical({ project, receipt: actualReceipt }, ids), target = canonical({ project: expected, receipt: draft }, ids), verified = equal(actual, target);
      return outcome(verified, verified ? "和弦轨及完整回执符合预期，原音频、MIDI和段落保留" : "和弦目标、回执或原工程内容与预期不一致", verified ? {} : { mismatchPath: mismatchPath(actual, target) });
    } catch (error) { return outcome(false, `无法核对和弦编辑：${error.message}`); }
  }
  if (name === "edit_song_section") {
    try {
      const draft = prepareSongSectionEdit(preview, args).preview, ids = declaredIds(beforeSnapshot), old = beforeSnapshot.songSections?.events || [];
      const events = draft.action === "add" ? [...old, draft.section] : draft.action === "update" ? old.map(e => e.id === draft.section.id ? draft.section : e) : old.filter(e => e.id !== draft.section.id);
      const songSections = validateSongSections({ events }), expected = { ...beforeSnapshot, songSections, timelineBeats: Math.max(beforeSnapshot.timelineBeats || 64, ...songSections.events.map(e => Math.ceil(e.startBeat + e.durationBeats))) };
      const actualReceipt = Object.fromEntries(Object.keys(draft).map(k => [k, result[k]]));
      const actual = canonical({ project, receipt: actualReceipt }, ids), target = canonical({ project: expected, receipt: draft }, ids), verified = equal(actual, target);
      return outcome(verified, verified ? "段落标记及完整回执符合预期，原媒体和和弦保留" : "段落目标、回执或原工程内容与预期不一致", verified ? {} : { mismatchPath: mismatchPath(actual, target) });
    } catch (error) { return outcome(false, `无法核对段落编辑：${error.message}`); }
  }
  if (name === "copy_chord_range") {
    try {
      const draft = prepareChordRangeCopy(preview, args).preview, ids = declaredIds(beforeSnapshot);
      const expected = { ...beforeSnapshot, chordTrack: validateChordTrack({ events: [...beforeSnapshot.chordTrack.events, ...draft.events] }), timelineBeats: Math.max(beforeSnapshot.timelineBeats || 64, Math.ceil(draft.endBeat)) };
      const expectedReceipt = { eventIds: draft.events.map(e => e.id), addedCount: draft.events.length, sourceCount: draft.sourceCount, copies: draft.copies, sourceRange: draft.sourceRange, startBeat: draft.startBeat, endBeat: draft.endBeat };
      const actualReceipt = Object.fromEntries(Object.keys(expectedReceipt).map(key => [key, result[key]]));
      const actual = canonical({ project, receipt: actualReceipt }, ids), target = canonical({ project: expected, receipt: expectedReceipt }, ids), verified = equal(actual, target);
      return outcome(verified, verified ? "和弦副本及完整回执符合预期；原工程内容保留" : "和弦副本、回执或原工程内容与预期不一致", verified ? {} : { mismatchPath: mismatchPath(actual, target) });
    } catch (error) { return outcome(false, `无法核对和弦复制：${error.message}`); }
  }
  if (name === "create_accompaniment") {
    try {
      const draft = prepareAccompanimentDraft(preview, args).preview, ids = declaredIds(beforeSnapshot);
      const expected = { ...beforeSnapshot, tracks: [...beforeSnapshot.tracks, ...draft.tracks], timelineBeats: Math.max(beforeSnapshot.timelineBeats || 64, Math.ceil(draft.endBeat)) };
      const expectedReceipt = { trackIds: draft.tracks.map(t => t.id), notes: draft.noteCount, chords: draft.chordCount, startBeat: draft.startBeat, endBeat: draft.endBeat, style: draft.style, sourceName: draft.sourceName,
        ...(draft.sourceRange ? { sourceRange: draft.sourceRange } : {}), ...(draft.sourceSection ? { sourceSection: draft.sourceSection } : {}) };
      const actualReceipt = Object.fromEntries(Object.keys(expectedReceipt).map(key => [key, result[key]]));
      const actual = canonical({ project, receipt: actualReceipt }, ids), target = canonical({ project: expected, receipt: expectedReceipt }, ids), verified = equal(actual, target);
      return outcome(verified, verified ? "新增伴奏轨、音符、Region 和回执符合和弦草稿；原工程内容未被覆盖" : "伴奏轨或原工程内容与预期不一致", verified ? {} : { mismatchPath: mismatchPath(actual, target) });
    } catch (error) { return outcome(false, `无法核对伴奏：${error.message}`); }
  }
  if (projection) {
    try {
      if (name === "set_midi_external_output" && track(beforeSnapshot, args)?.instrumentConfig?.type !== "external-midi") return outcome(false, "目标音轨未使用外部 MIDI 音源，输出设置没有应用");
      const expectedResult = projection.apply(preview, args, snapshotEngine(preview.project));
      if (expectedResult?.then) throw new Error("异步命令不能作为同步预期计算");
      if (expectedResult === null) return outcome(false, "目标对象不存在或操作未执行");
      const ids = declaredIds(beforeSnapshot);
      const expected = projection.select(preview.project, args), actual = projection.select(project, args);
      const canonicalActual = canonical({ target: actual, receipt: receipt(result, expectedResult) }, ids);
      const canonicalExpected = canonical({ target: expected, receipt: receipt(expectedResult) }, ids);
      const verified = equal(canonicalActual, canonicalExpected);
      const noChange = verified && equal(canonical(expected, ids), canonical(projection.select(beforeSnapshot, args), ids));
      return outcome(verified, verified ? noChange ? "目标已处于要求状态，无需改动" : "目标内容与编辑命令预期一致" : "目标内容或工具回执与预期不一致", { noChange, ...(!verified ? { mismatchPath: mismatchPath(canonicalActual, canonicalExpected, "outcome") } : {}) });
    } catch (error) { return outcome(false, `无法核对目标：${error.message}`); }
  }
  if (name === "analyze_music_file") {
    const file = project.files?.find(item => item.id === args.fileId), analysis = file?.musicAnalysis;
    const reported = { ...result }; delete reported.fileId; delete reported.name;
    return outcome(result.fileId === args.fileId && beforeSnapshot.files?.some(item => item.id === args.fileId && item.objectUrl === file?.objectUrl)
      && analysis?.provider && Array.isArray(analysis.chords) && equal(analysis, reported), "核对指定素材的分析写回与返回结果，不代表识别准确率");
  }
  if (name === "generate_music" || name === "reference_music" || name === "render_clip_with_plugins") {
    const ids = name !== "render_clip_with_plugins" ? result.addedFiles?.map(item => item.id) : [result.fileId];
    const files = ids?.map(id => project.files?.find(item => item.id === id));
    let verified = Boolean(ids?.length && ids.every(id => typeof id === "string" && id) && new Set(ids).size === ids.length && files.every(file => file && file.objectUrl && Number.isFinite(Number(file.durationSec)) && Number(file.durationSec) > 0 && !beforeSnapshot.files?.some(item => item.id === file.id)));
    if (name === "generate_music") verified = verified && result.tracks?.length === ids.length && result.tracks.every((item, index) => item.id === ids[index] && item.lyrics === (files[index].sunoLyrics || ""));
    else if (name === "reference_music") verified = verified && result.tracks?.length === ids.length && result.tracks.every((item, index) => item.id === ids[index] && item.lyrics === (files[index].generationLyrics || "") && files[index].generationProvider === "yinchao"
      && (args.fileId ? files[index].generationSourceFileId === args.fileId : args.clipId ? files[index].referenceOriginKind === "clip" && files[index].referenceOriginId === args.clipId : files[index].referenceOriginKind === "midi" && files[index].referenceOriginTrackId === args.trackId && (!args.regionId || files[index].referenceOriginId === args.regionId)));
    else verified = verified && Boolean(clip(beforeSnapshot, args.clipId || beforeSnapshot.selectedClipId)) && ["render", "native-render"].includes(files[0].source);
    return outcome(verified, verified ? "返回的音频素材已出现在工程清单" : "返回素材、工程清单或来源不一致");
  }
  if (name === "analyze_clip_transients") {
    const found = clip(project, args.clipId), markers = found?.clip.transientMarkers;
    return outcome(result.clipId === args.clipId && Boolean(clip(beforeSnapshot, args.clipId)) && Array.isArray(markers) && markers.every(marker => Number.isFinite(marker.timeSec) && marker.timeSec >= 0) && markers.length === result.count && equal(markers, result.markers), "核对指定片段的瞬态标记写回");
  }
  if (name === "align_clip_transients") {
    const target = clip(project, args.clipId)?.clip, reference = clip(project, args.referenceClipId)?.clip;
    const within = item => (item?.transientMarkers || []).filter(marker => marker.timeSec >= (item.offsetSec || 0) && marker.timeSec <= (item.offsetSec || 0) + clipSourceDurationSec(item));
    const targetMarker = within(target)[Math.max(0, Math.round(Number(args.transientIndex) || 0))];
    const referenceMarker = within(reference)[Math.max(0, Math.round(Number(args.referenceTransientIndex) || 0))];
    if (!target || !reference || !targetMarker || !referenceMarker || target.id === reference.id) return outcome(false, "缺少目标或参考瞬态");
    const absolute = beatToSeconds(reference.startBeat, project.tempoMap, project.bpm) + timelineOffsetForSourceTime(reference, referenceMarker.timeSec) - timelineOffsetForSourceTime(target, targetMarker.timeSec);
    const expected = secondsToBeat(Math.max(0, absolute), project.tempoMap, project.bpm);
    return outcome(result.clipId === target.id && result.referenceClipId === reference.id && equal(target.startBeat, expected) && equal(result.startBeat, target.startBeat)
      && equal(result.targetTransientSec, targetMarker.timeSec) && equal(result.referenceTransientSec, referenceMarker.timeSec), "核对裁切、伸缩与 Tempo Map 下的目标瞬态位置");
  }
  return outcome(false, `工具 ${name} 尚无目标后置条件，不能报告验证成功`, { unsupported: true });
}
