/** UI 与 Agent 共用的编辑命令门面。 */
import { createAssetOperation, prepareFieldOperation, reportOperation } from './operations.js';
import { listMusicJobs, resumeMusicJob, restartMusicJob, subscribeMusicJobs } from '../generation/music.js';
export { getMusicRevision } from "../generation/provider.js";
import { prepareAccompanimentDraft, validateAccompanimentToolArgs, publishAccompanimentDraft } from './accompaniment.js';
import { prepareChordRangeCopy, validateChordCopyToolArgs, prepareChordTrackEdit, validateChordEditToolArgs } from './chord-track.js';
import { prepareSongSectionEdit, validateSongSectionToolArgs } from './song-sections.js';

export const listRecoverableMusicJobs = store => listMusicJobs(store);
export const subscribeMusicGenerationJobs = listener => subscribeMusicJobs(listener);
export function resumeMusicGeneration(store, requestId, options = {}) {
  const assertCurrent = createAsyncEditGuard(store, options);
  return resumeMusicJob(store, requestId, { ...options, assertCurrent, onAssetsCommitted: files => reportOperation(store, options.onOperationCommitted, () => createAssetOperation(store, files)) });
}
export function restartMusicGeneration(store, requestId, options = {}) {
  const assertCurrent = createAsyncEditGuard(store, options);
  return restartMusicJob(store, requestId, { ...options, assertCurrent, onAssetsCommitted: files => reportOperation(store, options.onOperationCommitted, () => createAssetOperation(store, files)) });
}

import { snapBeat } from './grid.js';
export { snapBeat };
import {
  createMidiTrack, addMidiNote, selectMidiNotes, selectMidiNotesInRange, updateMidiNotes,
  resizeMidiNotes, deleteSelectedMidiNotes, copySelectedMidiNotes, pasteMidiNotes,
  setMidiEvent, deleteMidiEvent, beginMidiTake, finishMidiTake, setMidiTakeMode,
  renameMidiTake, toggleMidiTakeHidden, setMidiTakesHidden, deleteMidiTake,
  toggleMidiTakeMute, mergeMidiTakes, recordMidiNote, quantizeMidiNotes,
  transposeMidiNotes, setMidiVelocity, adjustMidiVelocities, transformMidiNotes, previewMidiTransform,
  setMidiInstrument, setMidiExternalOutput, setMidiVoice, clearMidiNotes,
  selectMidiRegion, moveMidiRegion, moveMidiRegionToTrack, resizeMidiRegion,
  duplicateMidiRegion, deleteMidiRegion, createMidiRegionFromContent, clearMidiNotesInRange,
} from './midi-commands.js';
export {
  createMidiTrack, addMidiNote, selectMidiNotes, selectMidiNotesInRange, updateMidiNotes,
  resizeMidiNotes, deleteSelectedMidiNotes, copySelectedMidiNotes, pasteMidiNotes,
  setMidiEvent, deleteMidiEvent, beginMidiTake, finishMidiTake, setMidiTakeMode,
  renameMidiTake, toggleMidiTakeHidden, setMidiTakesHidden, deleteMidiTake,
  toggleMidiTakeMute, mergeMidiTakes, recordMidiNote, quantizeMidiNotes,
  transposeMidiNotes, setMidiVelocity, adjustMidiVelocities, transformMidiNotes, previewMidiTransform,
  setMidiInstrument, setMidiExternalOutput, setMidiVoice, clearMidiNotes,
  selectMidiRegion, moveMidiRegion, moveMidiRegionToTrack, resizeMidiRegion,
  duplicateMidiRegion, deleteMidiRegion, createMidiRegionFromContent, clearMidiNotesInRange,
};
import { setBpm } from './transport.js';
export { setBpm };
import { analyzeClipTransients, alignClipTransients } from './transients.js';
export { analyzeClipTransients, alignClipTransients };
import { createAsyncEditGuard } from './async-state.js';
import { normalizeAudioInputSettings } from '../audio/input.js';
import { referencesAudioFiles } from './media-references.js';
import { createChordMidiTrackFromAnalysis, updateMusicAnalysis, applyMusicAnalysisBpm } from './analysis-commands.js';
export { createChordMidiTrackFromAnalysis, updateMusicAnalysis, applyMusicAnalysisBpm };

import {
  paramEventsForClip, createEffectRenderSegments, renderClipWithNativeHost,
  renderMixNodeWithNativeHost, renderMidiInstrumentWithNativeHost,
} from '../rendering/native-chain.js';
export {
  paramEventsForClip, createEffectRenderSegments, renderClipWithNativeHost,
  renderMixNodeWithNativeHost, renderMidiInstrumentWithNativeHost,
};

import {
  createEffectInstance,
  getEffectDefinition,
  getInstrumentDefinition,
  getPluginSidechainCapability,
  getUnsupportedRealtimeEffects,
  getPluginParameterCapability,
  assertPluginParameterWritable,
  assertPluginAutomationSupported,
  getUnsupportedPluginAutomation,
  listEffectPlugins,
  normalizeEffectInstance,
  normalizePluginId,
} from "../plugins/catalog.js";
import { resolveAgentToolArgs } from "./tool-context.js";
import { uid } from "../foundation/id.js";
import {
  assignMidiContentToRegion,
  createMidiRegion,
  getMidiRegion,
  getMidiRegionContent,
  getMidiEventsWithinRegions,
  midiContentBounds,
  moveMidiRegion as moveMidiRegionModel,
  normalizeMidiRegions,
  resizeMidiRegion as resizeMidiRegionModel,
} from "../midi/regions.js";
import {
  clampStretchedTimelineDuration,
  clipPlaybackRate,
  clipSourceDurationSec,
  sourceDurationForTimelineRange,
} from "../audio/clip-edit.js";

export async function relinkAudioFile(store, engine, { fileId, blob, name } = {}) {
  const result = await store.relinkFileFromBlob(fileId, blob, { name });
  engine.stop();
  engine.bufferCache.delete(fileId);
  engine.invalidateRenderCaches();
  return result;
}

export function createTrack(store, name, { emit = true } = {}) {
  const track = {
    id: uid("t"),
    kind: "audio",
    name: name || `音轨 ${store.project.tracks.length + 1}`,
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    effects: [],
    automation: { volume: [], pan: [] },
    sends: { reverb: 0 },
    sidechain: { enabled: false, mode: "ducking", sourceTrackId: null, sources: [], targetEffectId: null, amount: 0.55, sourceMode: "post-fader", attack: 0.01, release: 0.18, eq: { enabled: false, lowCutHz: 20, highCutHz: 20000 } },
    clips: [],
  };
  store.project.tracks.push(track);
  store.project.selectedTrackId = track.id;
  if (emit) store.emit();
  return track;
}

export function duplicateTrack(store, { trackId, name } = {}) {
  const index = store.project.tracks.findIndex((track) => track.id === trackId);
  if (index < 0) throw new Error("音轨不存在");
  const source = store.project.tracks[index];
  const clone = structuredClone(source);
  const effectIds = new Map();
  const takeIds = new Map();
  const noteIds = new Map();
  const eventIds = new Map();

  clone.id = uid("t");
  clone.name = name || `${source.name} 副本`;
  clone.effects = (clone.effects || []).map((effect) => {
    const nextId = uid("fx");
    effectIds.set(effect.id, nextId);
    return { ...effect, id: nextId };
  });
  clone.clips = (clone.clips || []).map((clip) => ({ ...clip, id: uid("c") }));
  clone.takes = (clone.takes || []).map((take) => {
    const nextId = uid("take");
    takeIds.set(take.id, nextId);
    return { ...take, id: nextId };
  });
  clone.midiNotes = (clone.midiNotes || []).map((note) => ({
    ...note,
    id: (() => {
      const nextId = uid("note");
      noteIds.set(note.id, nextId);
      return nextId;
    })(),
    ...(note.takeId ? { takeId: takeIds.get(note.takeId) || note.takeId } : {}),
  }));
  clone.midiEvents = (clone.midiEvents || []).map((event) => {
    const nextId = uid("midi-event");
    eventIds.set(event.id, nextId);
    return { ...event, id: nextId };
  });
  clone.midiRegions = (clone.midiRegions || []).map((region) => ({
    ...region,
    id: uid("midi-region"),
    noteIds: (region.noteIds || []).map((id) => noteIds.get(id)).filter(Boolean),
    eventIds: (region.eventIds || []).map((id) => eventIds.get(id)).filter(Boolean),
  }));
  clone.selectedMidiNoteIds = (source.selectedMidiNoteIds || [])
    .map((id) => noteIds.get(id))
    .filter(Boolean);
  clone.selectedMidiEventId = eventIds.get(source.selectedMidiEventId) || null;
  clone.selectedMidiRegionId = clone.midiRegions[0]?.id || null;
  if (clone.selectedTakeId) clone.selectedTakeId = takeIds.get(clone.selectedTakeId) || null;
  if (clone.sidechain) {
    clone.sidechain = {
      ...clone.sidechain,
      targetEffectId: effectIds.get(clone.sidechain.targetEffectId) || null,
      sources: (clone.sidechain.sources || []).filter((sourceItem) => sourceItem.trackId !== source.id),
    };
    clone.sidechain.sourceTrackId = clone.sidechain.sources[0]?.trackId || null;
    clone.sidechain.enabled = Boolean(clone.sidechain.enabled && clone.sidechain.sources.length);
  }
  if (clone.automation?.plugins) {
    clone.automation.plugins = Object.fromEntries(
      Object.entries(clone.automation.plugins).map(([effectId, params]) => [
        effectIds.get(effectId) || effectId,
        params,
      ]),
    );
  }

  store.project.tracks.splice(index + 1, 0, clone);
  store.project.selectedTrackId = clone.id;
  store.project.selectedClipIds = clone.clips.map((clip) => clip.id);
  store.project.selectedClipId = clone.clips[0]?.id || null;
  store.emit();
  return clone;
}

export function createBusTrack(store, name) {
  const track = {
    id: uid("bus"),
    kind: "bus",
    name: name || `总线 ${store.project.tracks.filter((item) => item.kind === "bus").length + 1}`,
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    effects: [],
    automation: { volume: [], pan: [], plugins: {} },
    sends: { reverb: 0 },
    sidechain: { enabled: false, mode: "ducking", sourceTrackId: null, sources: [], targetEffectId: null, amount: 0.55, sourceMode: "post-fader", attack: 0.01, release: 0.18, eq: { enabled: false, lowCutHz: 20, highCutHz: 20000 } },
    clips: [],
    midiNotes: [],
    busId: null,
  };
  store.project.tracks.push(track);
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit();
  return track;
}

function findMixTrack(store, trackId) {
  return store.project.tracks.find((item) => item.id === trackId)
    || (store.project.returns || []).find((item) => item.id === trackId)
    || null;
}

export function createReturnTrack(store, name, pluginId = "builtin:delay") {
  if (!Array.isArray(store.project.returns)) store.project.returns = [];
  const track = {
    id: uid("return"),
    kind: "return",
    name: name || `Return ${store.project.returns.length + 1}`,
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    effects: [createEffectInstance(pluginId, uid("fx"))],
    automation: { volume: [], pan: [], plugins: {} },
  };
  store.project.returns.push(track);
  store.emit();
  return track;
}

export function deleteReturnTrack(store, returnId) {
  const returns = store.project.returns || [];
  const index = returns.findIndex((item) => item.id === returnId);
  if (index < 0) throw new Error("Return 不存在");
  if (returns[index].id === "return-reverb") {
    throw new Error("默认混响 Return 不能删除");
  }
  returns.splice(index, 1);
  for (const track of store.project.tracks) {
    if (track.sends) delete track.sends[returnId];
  }
  store.emit();
  return { returnId };
}

export function setTrackBus(store, trackId, busId) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track) throw new Error("轨道不存在");
  const bus = busId ? store.project.tracks.find((item) => item.id === busId && item.kind === "bus") : null;
  if (busId && !bus) throw new Error("总线不存在");
  if (bus?.id === track.id) throw new Error("轨道不能路由到自己");
  if (bus && createsBusCycle(store.project.tracks, track.id, bus.id)) throw new Error("总线路由会形成循环");
  track.busId = bus?.id || null;
  store.project.selectedTrackId = track.id;
  store.emit();
  return { trackId, busId: track.busId };
}

function createsBusCycle(tracks, trackId, busId) {
  const visited = new Set();
  let currentId = busId;
  while (currentId) {
    if (currentId === trackId) return true;
    if (visited.has(currentId)) return true;
    visited.add(currentId);
    currentId = tracks.find((item) => item.id === currentId)?.busId || null;
  }
  return false;
}

export function addClipToTrack(store, engine, { fileId, trackId, startBeat = 0 }) {
  const file = store.getFile(fileId);
  if (!file) throw new Error(`文件不存在: ${fileId}`);
  let track = store.project.tracks.find((t) => t.id === trackId);
  if (!track) track = store.project.tracks[0];
  if (!track) track = createTrack(store, "音轨 1");
  if (track.kind === "bus") throw new Error("总线不能直接放置音频片段");

  const clip = {
    id: uid("c"),
    fileId,
    startBeat: snapBeat(store, startBeat),
    offsetSec: 0,
    durationSec: file.durationSec || 8,
    sourceDurationSec: file.durationSec || 8,
    transientMarkers: [],
    fadeInSec: 0,
    fadeOutSec: 0,
  };
  track.clips.push(clip);
  store.project.selectedClipId = clip.id;
  store.project.selectedClipIds = [clip.id];
  store.project.selectedTrackId = track.id;
  store.emit();
  return clip;
}

export function addClipToNewTrack(store, engine, { fileId, startBeat = 0, name } = {}) {
  const file = store.getFile(fileId);
  if (!file) throw new Error(`文件不存在: ${fileId}`);
  const audioCount = store.project.tracks.filter((track) => track.kind === "audio").length;
  const track = createTrack(store, name || `音轨 ${audioCount + 1}`, { emit: false });
  return addClipToTrack(store, engine, { fileId, trackId: track.id, startBeat });
}

export function selectTrack(store, trackId) {
  const track = store.project.tracks.find((x) => x.id === trackId);
  if (!track) throw new Error("轨道不存在");
  store.project.selectedTrackId = track.id;
  store.emit({ history: false });
  return track;
}

export function selectClip(store, clipId, { additive = false, range = false } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const current = store.project.selectedClipIds || [];
  let next = [];
  if (additive) {
    next = current.includes(clipId)
      ? current.filter((id) => id !== clipId)
      : [...current, clipId];
  } else if (range) {
    next = selectClipRange(store, clipId);
  } else {
    next = [clipId];
  }
  store.project.selectedClipIds = next;
  store.project.selectedClipId = next.includes(clipId) ? clipId : next[0] || null;
  store.project.selectedTrackId = found.track.id;
  store.emit({ history: false });
  return next;
}

function selectClipRange(store, clipId) {
  const found = store.findClip(clipId);
  const primary = store.project.selectedClipId ? store.findClip(store.project.selectedClipId) : null;
  if (!found || !primary || found.track.id !== primary.track.id) return [clipId];
  const clips = found.track.clips
    .slice()
    .sort((a, b) => a.startBeat - b.startBeat);
  const a = clips.findIndex((clip) => clip.id === primary.clip.id);
  const b = clips.findIndex((clip) => clip.id === clipId);
  if (a < 0 || b < 0) return [clipId];
  const [from, to] = a < b ? [a, b] : [b, a];
  return clips.slice(from, to + 1).map((clip) => clip.id);
}

export function setGridDivision(store, division) {
  const allowed = [1, 0.5, 0.25, 0.125, 0.0625];
  const next = allowed.includes(Number(division)) ? Number(division) : 0.25;
  store.project.gridDivision = next;
  store.emit();
  return next;
}

export function setLoop(store, { enabled, startBeat, endBeat } = {}) {
  const division = Number(store.project.gridDivision) || 0.25;
  const start = Math.max(0, snapBeat(store, Number(startBeat) || 0));
  const end = Math.max(start + division, snapBeat(store, Number(endBeat) || start + 16));
  store.project.loop = {
    enabled: typeof enabled === "boolean" ? enabled : Boolean(store.project.loop?.enabled),
    startBeat: start,
    endBeat: end,
  };
  store.emit();
  return store.project.loop;
}

export function setTimeSelection(store, { enabled = true, startBeat = 0, endBeat = 4, scope = "all", trackId = null } = {}) {
  const division = Number(store.project.gridDivision) || 0.25;
  const start = Math.max(0, snapBeat(store, Number(startBeat) || 0));
  const end = Math.max(start + division, snapBeat(store, Number(endBeat) || start + 4));
  const targetTrack = scope === "track" && trackId
    ? store.project.tracks.find((track) => track.id === trackId)
    : null;
  store.project.timeSelection = {
    enabled: Boolean(enabled),
    startBeat: start,
    endBeat: end,
    scope: targetTrack ? "track" : "all",
    trackId: targetTrack?.id || null,
  };
  store.emit();
  return store.project.timeSelection;
}

export function clearTimeSelection(store) {
  store.project.timeSelection = {
    ...(store.project.timeSelection || { startBeat: 0, endBeat: 4 }),
    enabled: false,
  };
  store.emit({ history: false });
}

export function deleteTimeSelection(store, engine, { startBeat, endBeat, scope = "all", trackId = null } = {}) {
  const start = Math.max(0, Number(startBeat) || 0);
  const end = Math.max(start, Number(endBeat) || start);
  if (end - start < 0.0001) return 0;
  let deleted = 0;
  const tracks = scope === "track" && trackId
    ? store.project.tracks.filter((track) => track.id === trackId)
    : store.project.tracks;
  for (const track of tracks) {
    if (track.kind === "midi") {
      const before = track.midiNotes?.length || 0;
      track.midiNotes = (track.midiNotes || []).filter((note) => {
        const noteEnd = note.startBeat + note.durationBeats;
        return noteEnd <= start || note.startBeat >= end;
      });
      deleted += before - track.midiNotes.length;
      continue;
    }
    const next = [];
    for (const clip of track.clips || []) {
      const clipStart = clip.startBeat;
      const clipEnd = clipStart + engine.secToBeats(clip.durationSec);
      if (clipEnd <= start || clipStart >= end) {
        next.push(clip);
        continue;
      }
      deleted += 1;
      if (clipStart < start) {
        next.push({
          ...clip,
          durationSec: engine.beatsToSec(start - clipStart),
          fadeOutSec: Math.min(Number(clip.fadeOutSec) || 0, engine.beatsToSec(start - clipStart) * 0.5),
        });
      }
      if (clipEnd > end) {
        const offsetSec = (Number(clip.offsetSec) || 0) + engine.beatsToSec(Math.max(0, end - clipStart));
        next.push({
          ...clip,
          id: uid("c"),
          startBeat: end,
          offsetSec,
          durationSec: engine.beatsToSec(clipEnd - end),
          fadeInSec: Math.min(Number(clip.fadeInSec) || 0, engine.beatsToSec(clipEnd - end) * 0.5),
        });
      }
    }
    track.clips = next.sort((a, b) => a.startBeat - b.startBeat);
  }
  store.project.timeSelection = {
    ...(store.project.timeSelection || { startBeat: start, endBeat: end }),
    enabled: false,
  };
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit();
  return deleted;
}

export function setTrackVolume(store, trackId, volume) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  t.volume = Math.max(0, Math.min(1, Number(volume)));
  store.emit();
}

export function setTrackPan(store, trackId, pan) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  t.pan = Math.max(-1, Math.min(1, Number(pan)));
  store.emit();
}

export function setTracksMixBatch(store, {
  trackIds = [],
  volume,
  pan,
  mute,
  solo,
} = {}) {
  const ids = [...new Set(trackIds)];
  if (!ids.length) throw new Error("至少选择一条音轨");
  const tracks = ids.map((trackId) => store.project.tracks.find((item) => item.id === trackId));
  const missing = ids.filter((trackId, index) => !tracks[index]);
  if (missing.length) throw new Error(`音轨不存在：${missing.join(", ")}`);
  if (![volume, pan, mute, solo].some((value) => value !== undefined)) {
    throw new Error("批量混音至少需要提供音量、声像、Mute 或 Solo");
  }

  for (const track of tracks) {
    if (volume !== undefined) track.volume = Math.max(0, Math.min(1, Number(volume)));
    if (pan !== undefined) track.pan = Math.max(-1, Math.min(1, Number(pan)));
    if (mute !== undefined) track.mute = Boolean(mute);
    if (solo !== undefined) track.solo = Boolean(solo);
  }
  store.project.selectedTrackId = tracks[tracks.length - 1].id;
  store.emit();
  return {
    ok: true,
    trackIds: tracks.map((track) => track.id),
    count: tracks.length,
    changes: {
      ...(volume !== undefined ? { volume } : {}),
      ...(pan !== undefined ? { pan } : {}),
      ...(mute !== undefined ? { mute: Boolean(mute) } : {}),
      ...(solo !== undefined ? { solo: Boolean(solo) } : {}),
    },
  };
}

export function setTrackSend(store, trackId, returnId, value) {
  const t = store.project.tracks.find((x) => x.id === trackId);
  if (!t) throw new Error("轨道不存在");
  const returnTrack = (store.project.returns || []).find((item) => item.id === returnId);
  if (!returnTrack) throw new Error("Return 不存在");
  if (!t.sends) t.sends = {};
  t.sends[returnId] = Math.max(0, Math.min(1, Number(value) || 0));
  store.emit();
  return { trackId, returnId, value: t.sends[returnId] };
}

export function setTrackSendReverb(store, trackId, value) {
  return setTrackSend(store, trackId, "return-reverb", value);
}

export function setTrackSidechain(store, {
  trackId,
  sourceTrackId,
  sourceTrackIds,
  sources,
  sourceId,
  weight,
  amount,
  enabled,
  mode,
  targetEffectId,
  sourceMode,
  attack,
  release,
  eq,
  eqEnabled,
  lowCutHz,
  highCutHz,
} = {}) {
  const target = store.project.tracks.find((item) => item.id === trackId);
  if (!target) throw new Error("目标轨道不存在");
  const current = target.sidechain || {
    enabled: false,
    mode: "ducking",
    sourceTrackId: null,
    sources: [],
    targetEffectId: null,
    amount: 0.55,
    sourceMode: "post-fader",
    attack: 0.01,
    release: 0.18,
    eq: { enabled: false, lowCutHz: 20, highCutHz: 20000 },
  };
  let nextSources = normalizeSidechainSources(current.sources, current.sourceTrackId);
  if (Array.isArray(sourceTrackIds)) {
    nextSources = sourceTrackIds.map((id) => ({
      trackId: id,
      weight: nextSources.find((item) => item.trackId === id)?.weight ?? 1,
    }));
  } else if (Array.isArray(sources)) {
    nextSources = sources;
  } else if (sourceTrackId !== undefined) {
    nextSources = sourceTrackId ? [{
      trackId: sourceTrackId,
      weight: nextSources.find((item) => item.trackId === sourceTrackId)?.weight ?? 1,
    }] : [];
  }
  if (sourceId !== undefined) {
    if (weight === undefined) {
      nextSources = nextSources.filter((item) => item.trackId !== sourceId);
    } else {
      const found = nextSources.find((item) => item.trackId === sourceId);
      if (found) found.weight = weight;
      else nextSources.push({ trackId: sourceId, weight });
    }
  }
  const seen = new Set();
  nextSources = nextSources.map((item) => ({
    trackId: typeof item === "string" ? item : item?.trackId,
    weight: Math.max(0, Math.min(1, Number.isFinite(Number(typeof item === "string" ? 1 : item?.weight)) ? Number(typeof item === "string" ? 1 : item?.weight) : 1)),
  })).filter((item) => {
    if (!item.trackId || seen.has(item.trackId)) return false;
    seen.add(item.trackId);
    return true;
  });
  for (const item of nextSources) {
    const source = store.project.tracks.find((track) => track.id === item.trackId);
    if (!source) throw new Error("侧链源轨道不存在");
    if (source.id === target.id) throw new Error("侧链源不能是目标轨道自身");
    if (source.kind === "bus" && target.busId === source.id) throw new Error("侧链源总线不能包含目标轨道");
  }
  const rawAmount = Number(amount ?? current.amount);
  const nextAmount = Number.isFinite(rawAmount)
    ? Math.max(0, Math.min(1, rawAmount))
    : 0.55;
  const nextAttack = clampSidechainTime(attack ?? current.attack, 0.001, 1, 0.01);
  const nextRelease = clampSidechainTime(release ?? current.release, 0.01, 2, 0.18);
  const currentEq = current.eq || {};
  const nextLowCut = Math.max(20, Math.min(19990, Number.isFinite(Number(lowCutHz ?? eq?.lowCutHz ?? currentEq.lowCutHz)) ? Number(lowCutHz ?? eq?.lowCutHz ?? currentEq.lowCutHz) : 20));
  const nextHighCut = Math.max(nextLowCut + 10, Math.min(20000, Number.isFinite(Number(highCutHz ?? eq?.highCutHz ?? currentEq.highCutHz)) ? Number(highCutHz ?? eq?.highCutHz ?? currentEq.highCutHz) : 20000));
  const nextTargetEffectId = targetEffectId === undefined
    ? current.targetEffectId || null
    : targetEffectId || null;
  if (nextTargetEffectId && !(target.effects || []).some((effect) => effect.id === nextTargetEffectId)) {
    throw new Error("侧链目标效果器不存在");
  }
  target.sidechain = {
    enabled: typeof enabled === "boolean" ? enabled && Boolean(nextSources.length) : Boolean(nextSources.length) && current.enabled,
    mode: mode === "plugin-aux" ? "plugin-aux" : mode === "ducking" ? "ducking" : current.mode === "plugin-aux" ? "plugin-aux" : "ducking",
    sourceTrackId: nextSources[0]?.trackId || null,
    sources: nextSources,
    targetEffectId: nextTargetEffectId,
    amount: nextAmount,
    sourceMode: sourceMode === "pre-fader" || sourceMode === "post-fader"
      ? sourceMode
      : current.sourceMode === "pre-fader" ? "pre-fader" : "post-fader",
    attack: nextAttack,
    release: nextRelease,
    eq: {
      enabled: typeof eqEnabled === "boolean" ? eqEnabled : Boolean(eq?.enabled ?? currentEq.enabled),
      lowCutHz: nextLowCut,
      highCutHz: nextHighCut,
    },
  };
  store.project.selectedTrackId = target.id;
  store.emit();
  return { trackId, ...target.sidechain };
}

function normalizeSidechainSources(sources, legacySourceTrackId) {
  if (Array.isArray(sources) && sources.length) return sources.map((item) => ({ ...item }));
  return legacySourceTrackId ? [{ trackId: legacySourceTrackId, weight: 1 }] : [];
}

function clampSidechainTime(value, min, max, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(min, Math.min(max, numeric)) : fallback;
}

export function setMasterVolume(store, volume) {
  if (!store.project.master) store.project.master = { volume: 0.9 };
  store.project.master.volume = Math.max(0, Math.min(1, Number(volume)));
  store.emit();
}

export function setMasterLimiter(store, { enabled, ceilingDb, release } = {}) {
  if (!store.project.master) store.project.master = { volume: 0.9 };
  if (typeof enabled === "boolean") store.project.master.limiterEnabled = enabled;
  const nextCeiling = Number(ceilingDb);
  if (Number.isFinite(nextCeiling)) {
    store.project.master.limiterCeilingDb = Math.max(-6, Math.min(-0.01, nextCeiling));
  }
  const nextRelease = Number(release);
  if (Number.isFinite(nextRelease)) {
    store.project.master.limiterRelease = Math.max(0.01, Math.min(1, nextRelease));
  }
  store.emit();
  return {
    enabled: Boolean(store.project.master.limiterEnabled),
    ceilingDb: store.project.master.limiterCeilingDb,
    release: store.project.master.limiterRelease,
  };
}

export function toggleTrackMute(store, trackId) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  t.mute = !t.mute;
  store.project.selectedTrackId = t.id;
  store.emit();
  return { trackId: t.id, mute: t.mute };
}

export function toggleTrackSolo(store, trackId) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  t.solo = !t.solo;
  store.project.selectedTrackId = t.id;
  store.emit();
  return { trackId: t.id, solo: t.solo };
}

export function addEffect(store, trackId, type) {
  return addPluginToTrack(store, { trackId, pluginId: type });
}

export function addPluginToTrack(store, { trackId, pluginId }) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  const fx = createEffectInstance(pluginId, uid("fx"));
  t.effects.push(fx);
  store.emit();
  return fx;
}

export function rebindPluginInstance(store, { trackId, effectId, pluginId } = {}) {
  const track = findMixTrack(store, trackId);
  if (!track) throw new Error("轨道不存在");
  const effect = (track.effects || []).find((item) => item.id === effectId);
  if (!effect) throw new Error("效果器不存在");
  const definition = getEffectDefinition(pluginId);
  if (!definition || String(definition.provider || "").startsWith("native") && definition.audioReady === false) {
    throw new Error("目标插件未完成本机音频验证，不能重新绑定");
  }
  const previousPluginId = effect.pluginId;
  const normalized = createEffectInstance(pluginId, effect.id);
  const existingParams = effect.params || {};
  normalized.params = Object.fromEntries((definition.params || []).map((param) => [param.id, existingParams[param.id] ?? param.value]));
  normalized.bypass = Boolean(effect.bypass);
  Object.assign(effect, normalized, { id: effect.id });
  store.emit();
  return { trackId: track.id, effectId: effect.id, previousPluginId, pluginId: effect.pluginId, name: effect.name };
}

export function removeEffect(store, trackId, effectId) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  const before = t.effects.length;
  t.effects = t.effects.filter((e) => e.id !== effectId);
  if (t.effects.length === before) throw new Error("效果器不存在或已被删除");
  if (t.sidechain?.targetEffectId === effectId) t.sidechain.targetEffectId = null;
  store.emit();
  return { removed: true, effectId };
}

export function moveEffect(store, { trackId, effectId, direction }) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  const index = t.effects.findIndex((e) => e.id === effectId);
  if (index < 0) throw new Error("效果器不存在");
  const offset = direction === "up" ? -1 : direction === "down" ? 1 : 0;
  const nextIndex = index + offset;
  if (nextIndex < 0 || nextIndex >= t.effects.length) return { moved: false };
  const [fx] = t.effects.splice(index, 1);
  t.effects.splice(nextIndex, 0, fx);
  store.emit();
  return { moved: true, index: nextIndex };
}

export function copyTrackEffects(store, { sourceTrackId, targetTrackId, replace = true }) {
  const source = store.project.tracks.find((x) => x.id === sourceTrackId);
  const target = store.project.tracks.find((x) => x.id === targetTrackId);
  if (!source) throw new Error("源轨道不存在");
  if (!target) throw new Error("目标轨道不存在");
  if (source.id === target.id) throw new Error("请选择另一条目标轨道");
  const copied = (source.effects || []).map((fx) => ({
    ...normalizeEffectInstance(fx),
    id: uid("fx"),
    params: { ...(normalizeEffectInstance(fx).params || {}) },
  }));
  target.effects = replace ? copied : [...(target.effects || []), ...copied];
  store.project.selectedTrackId = target.id;
  store.emit();
  return { copied: copied.length, targetTrackId: target.id };
}

export function validateExportReadiness(store, options = {}) {
  const { allowNative = false } = options;
  const issues = [];
  const tracks = store.project.tracks || [];
  issues.push(...getUnsupportedPluginAutomation([...tracks, ...(store.project.returns || [])]));
  const audibleTracks = tracks.filter((track) => isTrackAudibleForExport(track, tracks));
  const audibleClips = audibleTracks.flatMap((track) =>
    (track.clips || []).map((clip) => ({ track, clip }))
  );
  const externalMidiTracks = audibleTracks.filter((track) =>
    track.kind === "midi"
    && track.instrumentConfig?.type === "external-midi"
    && (track.midiNotes || []).some((note) => !note.takeId || !track.takes?.some((take) => take.id === note.takeId && (take.hidden || take.muted)))
  );

  const hasAudibleMidi = audibleTracks.some((track) =>
    track.kind === "midi"
    && (track.midiNotes || []).some((note) => !note.takeId || !track.takes?.some((take) => take.id === note.takeId && (take.hidden || take.muted)))
  );
  if (!audibleClips.length && !hasAudibleMidi) {
    issues.push({ level: "error", message: "没有可导出的可听片段" });
  }

  if (externalMidiTracks.length) {
    issues.push({
      level: "error",
      message: `外部 MIDI 音源${externalMidiTracks.slice(0, 2).map((track) => `「${track.name}」`).join("、")}没有音频回传，不能直接导出 WAV；请先导出外部音源渲染包或录入返回音频。`,
    });
  }

  for (const { track, clip } of audibleClips) {
    const file = store.getFile(clip.fileId);
    if (!file?.objectUrl) {
      issues.push({
        level: "error",
        message: `${track.name} 中有缺失音频：${clip.fileId}`,
      });
    }
  }

  const nativeEffects = [
    ...audibleTracks.flatMap((track) =>
      getUnsupportedRealtimeEffects(track.effects).map((fx) => ({
        scope: track.kind === "bus" ? "bus" : "track",
        trackId: track.id,
        trackName: track.name,
        name: fx.name || fx.pluginId,
        format: fx.format,
      }))
    ),
    ...(store.project.returns || [])
      .filter((track) => !track.mute)
      .flatMap((track) => getUnsupportedRealtimeEffects(track.effects).map((fx) => ({
        scope: "return",
        trackId: track.id,
        trackName: track.name,
        name: fx.name || fx.pluginId,
        format: fx.format,
      }))),
  ];
  if (nativeEffects.length && !allowNative) {
    const names = nativeEffects
      .slice(0, 3)
      .map((fx) => `${fx.trackName} / ${fx.name}${fx.format ? ` (${fx.format})` : ""}`)
      .join("、");
    issues.push({
      level: "error",
      message: `全曲导出暂不支持本机插件链：${names}。请先渲染相关片段或旁路插件。`,
    });
  }
  const maxPeakRisk = (store.project.master?.volume ?? 0.9) >= 0.98;
  if (maxPeakRisk) {
    issues.push({
      level: "warning",
      message: "主输出接近 100%，导出时可能削波；建议预留 1-3 dB 余量。",
    });
  }

  return {
    ok: !issues.some((issue) => issue.level === "error"),
    issues,
    nativePlan: buildNativeExportPlan(store),
  };
}

const AGENT_MIX_TEMPLATES = [
  {
    id: "vocal-clean",
    name: "人声清晰",
    description: "在目标音轨建立基础 EQ、压缩和少量混响发送。",
    requiresTrack: true,
  },
  {
    id: "master-safe",
    name: "安全母带",
    description: "启用 Master Limiter，并把天花板设为 -1 dB。",
    requiresTrack: false,
  },
];

export function getAgentMixTemplates() {
  return structuredClone(AGENT_MIX_TEMPLATES);
}

function ensureBuiltinEffect(store, track, pluginId) {
  const existing = (track.effects || []).find((effect) => effect.pluginId === pluginId);
  return existing || addPluginToTrack(store, { trackId: track.id, pluginId });
}

export function applyMixTemplate(store, { templateId, trackId } = {}) {
  const template = AGENT_MIX_TEMPLATES.find((item) => item.id === templateId);
  if (!template) throw new Error("混音模板不存在");
  if (template.requiresTrack && !trackId) throw new Error("该模板需要指定目标音轨");
  const target = trackId ? findMixTrack(store, trackId) : null;
  if (template.requiresTrack && !target) throw new Error("目标音轨不存在");

  if (templateId === "master-safe") {
    return {
      templateId,
      templateName: template.name,
      master: setMasterLimiter(store, { enabled: true, ceilingDb: -1, release: 0.1 }),
    };
  }

  const eq = ensureBuiltinEffect(store, target, "builtin:eq");
  const compressor = ensureBuiltinEffect(store, target, "builtin:compressor");
  setPluginParam(store, { trackId: target.id, effectId: eq.id, paramId: "frequency", value: 120 });
  setPluginParam(store, { trackId: target.id, effectId: eq.id, paramId: "gain", value: 1.5 });
  setPluginParam(store, { trackId: target.id, effectId: compressor.id, paramId: "threshold", value: -18 });
  setPluginParam(store, { trackId: target.id, effectId: compressor.id, paramId: "ratio", value: 3 });
  setTrackSendReverb(store, target.id, 0.16);
  return {
    templateId,
    templateName: template.name,
    trackId: target.id,
    effects: [eq.id, compressor.id],
    reverbSend: target.sends?.reverb ?? 0,
  };
}

export function analyzeMix(store) {
  const project = store.project || {};
  const tracks = project.tracks || [];
  const audibleTracks = tracks.filter((track) => isTrackAudibleForExport(track, tracks));
  const clips = audibleTracks.flatMap((track) => track.clips || []);
  const midiNotes = audibleTracks.reduce((total, track) => total + (track.midiNotes || []).length, 0);
  const issues = [...validateExportReadiness(store, { allowNative: true }).issues];

  if (!project.master?.limiterEnabled) {
    issues.push({ level: "warning", code: "master-limiter-off", message: "Master Limiter 当前未启用，导出前建议保留峰值余量。" });
  }
  for (const track of audibleTracks) {
    if ((track.volume ?? 0.85) >= 0.98) {
      issues.push({ level: "warning", code: "track-hot", trackId: track.id, message: `音轨「${track.name}」音量接近满刻度，可能产生削波。` });
    }
    if (track.sidechain?.enabled && !(track.sidechain.sources || []).length && !track.sidechain.sourceTrackId) {
      issues.push({ level: "warning", code: "sidechain-source-missing", trackId: track.id, message: `音轨「${track.name}」启用了侧链，但没有有效源轨。` });
    }
    const unsupported = getUnsupportedRealtimeEffects(track.effects || []);
    if (unsupported.length) {
      issues.push({ level: "info", code: "native-effect", trackId: track.id, message: `音轨「${track.name}」包含 ${unsupported.length} 个需要本机宿主处理的效果器。` });
    }
  }
  return {
    ok: !issues.some((issue) => issue.level === "error"),
    issues,
    stats: {
      trackCount: tracks.length,
      audibleTrackCount: audibleTracks.length,
      clipCount: clips.length,
      midiNoteCount: midiNotes,
      masterLimiterEnabled: Boolean(project.master?.limiterEnabled),
    },
  };
}

function mixPlanNumber(value, fallback) {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

export const MIX_PLAN_PROFILES = Object.freeze([
  { id: "safe-master", name: "稳妥母带", rank: 1, description: "优先保留峰值余量与导出安全，不主动改变编曲平衡。" },
  { id: "vocal-focus", name: "人声优先", rank: 2, description: "在安全母带基础上突出疑似人声轨，并给出人声频段与动态处理建议。" },
  { id: "arrangement-balance", name: "编曲平衡", rank: 3, description: "优先检查音轨层次、低频拥挤和总线余量，给出编曲侧审阅建议。" },
]);

function getMixPlanProfile(profileId) {
  return MIX_PLAN_PROFILES.find((item) => item.id === profileId) || MIX_PLAN_PROFILES[0];
}

function likelyVocalTracks(project) {
  return (project.tracks || []).filter((track) => track.kind === "audio" && /人声|主唱|歌声|vocal|lead|voice/i.test(String(track.name || "")));
}

function mixPlanCloseEnough(left, right, epsilon = 0.00001) {
  if (left === null || right === null || left === undefined || right === undefined) return left === right;
  return Math.abs(Number(left) - Number(right)) <= epsilon;
}

/**
 * 根据本地混音检查生成可审阅的方案。方案只描述工程变更，不在此处修改工程。
 * targetLufs 是导出/试听目标，不会被误写成轨道音量或 Master 音量。
 */
export function buildMixPlan(store, { targetLufs = -14, ceilingDb = -1, profile = "safe-master" } = {}) {
  const project = store.project || {};
  const analysis = analyzeMix(store);
  const normalizedTargetLufs = Math.max(-24, Math.min(-6, mixPlanNumber(targetLufs, -14)));
  const normalizedCeilingDb = Math.max(-6, Math.min(-0.01, mixPlanNumber(ceilingDb, -1)));
  const selectedProfile = getMixPlanProfile(profile);
  const master = project.master || {};
  const changes = [];
  const recommendations = [];

  if (!master.limiterEnabled || Number(master.limiterCeilingDb ?? -1) > normalizedCeilingDb + 0.00001) {
    changes.push({
      id: uid("mix-change"),
      type: "set_master_limiter",
      targetId: "master",
      targetName: "主输出",
      before: {
        enabled: Boolean(master.limiterEnabled),
        ceilingDb: Number.isFinite(Number(master.limiterCeilingDb)) ? Number(master.limiterCeilingDb) : null,
        release: Number.isFinite(Number(master.limiterRelease)) ? Number(master.limiterRelease) : null,
      },
      after: { enabled: true, ceilingDb: normalizedCeilingDb, release: 0.1 },
      reason: "为导出保留峰值余量并降低削波风险",
    });
  }

  for (const track of project.tracks || []) {
    if (track.kind === "bus" || track.mute || !Number.isFinite(Number(track.volume)) || Number(track.volume) < 0.98) continue;
    changes.push({
      id: uid("mix-change"),
      type: "set_track_volume",
      targetId: track.id,
      targetName: track.name || "音轨",
      before: { volume: Number(track.volume) },
      after: { volume: 0.85 },
      reason: "为高电平音轨预留混音余量",
    });
  }

  if (selectedProfile.id === "vocal-focus") {
    const vocals = likelyVocalTracks(project);
    if (vocals.length) {
      recommendations.push({
        priority: "high",
        target: vocals.map((track) => track.name || "人声").join("、"),
        action: "检查人声在 1-5 kHz 的清晰度与 2-4 dB 的动态余量，再决定 EQ/Compression 强度。",
        reason: "根据音轨名称识别到疑似人声轨；仅作为审阅建议，不自动写入插件参数。",
      });
      for (const track of vocals) {
        if (Number(track.volume) >= 0.98 || Number(track.volume) <= 0 || track.mute) continue;
        const after = Math.min(0.95, Number(track.volume) * 1.04);
        if (after > Number(track.volume) + 0.00001) {
          changes.push({
            id: uid("mix-change"),
            type: "set_track_volume",
            targetId: track.id,
            targetName: track.name || "人声",
            before: { volume: Number(track.volume) },
            after: { volume: after },
            reason: "人声优先方案仅做小幅电平提升，保留人工试听确认。",
          });
        }
      }
    } else {
      recommendations.push({ priority: "high", target: "人声轨", action: "请先命名或选中人声音轨，再检查 1-5 kHz 清晰度与压缩量。", reason: "当前工程没有可由名称识别的人声轨，方案不自动猜测目标。" });
    }
  }

  if (selectedProfile.id === "arrangement-balance") {
    const audioTracks = (project.tracks || []).filter((track) => track.kind === "audio" && !track.mute);
    recommendations.push({
      priority: "high",
      target: "音轨层次",
      action: `逐轨检查 ${audioTracks.length} 条音频轨的低频冲突，并优先用单轨 Solo/A-B 确认层次。`,
      reason: "浏览器本地分析能判断峰值与频段风险，但不能代替编曲语义判断。",
    });
    if (audioTracks.length > 1) {
      recommendations.push({ priority: "medium", target: "Bus / Return", action: "把空间类效果集中到 Return，控制每条音轨发送量，避免多个原生插件重复处理。", reason: "工程包含多条音频轨，建议先整理路由再扩大处理量。" });
    }
  }

  if (selectedProfile.id === "safe-master") {
    recommendations.push({ priority: "medium", target: "主输出", action: `试听目标为 ${normalizedTargetLufs.toFixed(1)} LUFS；导出前复核 True Peak 与响度匹配。`, reason: "目标响度只影响试听/导出，不直接改写 Master 音量。" });
  }

  const warningCount = analysis.issues.filter((issue) => issue.level === "warning").length;
  return {
    schemaVersion: 1,
    id: uid("mix-plan"),
    createdAt: new Date().toISOString(),
    targetLufs: normalizedTargetLufs,
    ceilingDb: normalizedCeilingDb,
    profile: selectedProfile.id,
    profileName: selectedProfile.name,
    rank: selectedProfile.rank,
    source: {
      stats: structuredClone(analysis.stats),
      issues: analysis.issues.map(({ level, code, trackId, message }) => ({ level, code: code || "", trackId: trackId || "", message })),
    },
    changes,
    recommendations,
    summary: changes.length
      ? `${selectedProfile.name}：建议 ${changes.length} 项工程调整${warningCount ? `，基于 ${warningCount} 条风险提示` : ""}；试听目标 ${normalizedTargetLufs.toFixed(1)} LUFS`
      : `${selectedProfile.name}：当前工程没有需要自动调整的安全项；试听目标 ${normalizedTargetLufs.toFixed(1)} LUFS`,
  };
}

export function buildMixPlanOptions(store, options = {}) {
  const plans = MIX_PLAN_PROFILES.map((profile) => buildMixPlan(store, { ...options, profile: profile.id }));
  return {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    targetLufs: plans[0]?.targetLufs ?? -14,
    recommendedProfile: "safe-master",
    plans,
    summary: `已生成 ${plans.length} 套可审阅方案；默认推荐「稳妥母带」`,
  };
}

function mixPlanTrack(project, trackId) {
  return (project.tracks || []).find((track) => track.id === trackId)
    || (project.returns || []).find((track) => track.id === trackId)
    || null;
}

/** 在副本上应用方案，用于试听预览；不会触发 store.emit。 */
export function applyMixPlanToProject(project, plan) {
  if (!plan || plan.schemaVersion !== 1 || !Array.isArray(plan.changes) || plan.changes.length > 64) {
    throw new Error("无效的混音方案");
  }
  const next = structuredClone(project || {});
  for (const change of plan.changes) {
    if (!change || !change.type || !change.before || !change.after) throw new Error("混音方案包含无效步骤");
    if (change.type === "set_master_limiter") {
      const master = next.master || (next.master = { volume: 0.9 });
      const actual = {
        enabled: Boolean(master.limiterEnabled),
        ceilingDb: Number.isFinite(Number(master.limiterCeilingDb)) ? Number(master.limiterCeilingDb) : null,
        release: Number.isFinite(Number(master.limiterRelease)) ? Number(master.limiterRelease) : null,
      };
      if (!mixPlanCloseEnough(actual.enabled ? 1 : 0, change.before.enabled ? 1 : 0)
        || !mixPlanCloseEnough(actual.ceilingDb, change.before.ceilingDb)
        || !mixPlanCloseEnough(actual.release, change.before.release)) {
        throw new Error("混音方案已过期，请重新生成");
      }
      master.limiterEnabled = Boolean(change.after.enabled);
      master.limiterCeilingDb = Math.max(-6, Math.min(-0.01, Number(change.after.ceilingDb)));
      master.limiterRelease = Math.max(0.01, Math.min(1, Number(change.after.release)));
      continue;
    }
    if (change.type === "set_track_volume") {
      const track = mixPlanTrack(next, change.targetId);
      if (!track) throw new Error(`方案目标音轨不存在：${change.targetName || change.targetId}`);
      if (!mixPlanCloseEnough(Number(track.volume), Number(change.before.volume))) {
        throw new Error(`方案目标已变化：${change.targetName || change.targetId}`);
      }
      track.volume = Math.max(0, Math.min(1, Number(change.after.volume)));
      continue;
    }
    throw new Error(`混音方案不支持步骤：${change.type}`);
  }
  return next;
}

export function applyMixPlan(store, { plan } = {}) {
  // 先在副本上做完整过期/结构校验，再原地写入，保证现有 UI 引用和宿主连接不失效。
  applyMixPlanToProject(store.project, plan);
  for (const change of plan.changes) {
    if (change.type === "set_master_limiter") {
      const master = store.project.master || (store.project.master = { volume: 0.9 });
      master.limiterEnabled = Boolean(change.after.enabled);
      master.limiterCeilingDb = Math.max(-6, Math.min(-0.01, Number(change.after.ceilingDb)));
      master.limiterRelease = Math.max(0.01, Math.min(1, Number(change.after.release)));
    } else if (change.type === "set_track_volume") {
      const track = mixPlanTrack(store.project, change.targetId);
      track.volume = Math.max(0, Math.min(1, Number(change.after.volume)));
    }
  }
  store.project.selectedTrackId = store.project.selectedTrackId || store.project.tracks?.[0]?.id || null;
  store.emit();
  return {
    planId: plan.id || "",
    changed: plan.changes.length,
    targetLufs: plan.targetLufs,
    changes: plan.changes.map((change) => ({
      id: change.id,
      type: change.type,
      targetId: change.targetId,
      targetName: change.targetName,
      after: structuredClone(change.after),
    })),
  };
}

export function getPluginRuntimeStatus(store, { trackId = "", effectId = "" } = {}) {
  const owners = [
    ...(store.project.tracks || []),
    ...(store.project.returns || []),
  ];
  const candidates = owners
    .filter((owner) => !trackId || owner.id === trackId)
    .flatMap((owner) => (owner.effects || []).map((effect) => ({ owner, effect })));
  const selected = effectId ? candidates.filter(({ effect }) => effect.id === effectId) : candidates;
  if (effectId && !selected.length) throw new Error("效果器实例不存在");
  const effects = selected.map(({ owner, effect }) => {
    const pluginId = String(effect.pluginId || effect.provider || "builtin:unknown");
    const provider = String(effect.provider || pluginId.split(":")[0] || "builtin").toLowerCase();
    const native = provider === "native"
      || provider.startsWith("native:")
      || /^(native:)?(au|clap|vst3):/i.test(pluginId);
    const pluginFormat = pluginId.match(/(?:native:)?(au|clap|vst3):/i)?.[1] || "";
    const format = native
      ? String(effect.format || pluginFormat || "native").toUpperCase()
      : "BUILTIN";
    const verification = effect.lastRenderVerification || null;
    const status = native
      ? verification?.verified && verification.changed
        ? `本机 ${format}：最近一次输出已验证发生变化`
        : verification?.verified
          ? `本机 ${format}：最近一次输出与输入基本一致，请检查旁路或参数`
          : format === "AU" ? "本机 AU：可离线渲染；AU 实时处理取决于当前桥连接" : `本机 ${format}：可离线渲染；网页参数面板不是原生 DSP`
      : "内置效果器：支持浏览器实时和离线处理；混合原生链的播放前处理需重新播放生效";
    return {
      effectId: effect.id,
      trackId: owner.id,
      trackName: owner.name,
      name: effect.name || pluginId,
      pluginId,
      format,
      bypass: Boolean(effect.bypass),
      status,
      // Preserve the legacy discriminator; runtimeMode describes the expanded capability.
      processing: native ? "native-host" : "browser-offline",
      runtimeMode: native ? "native-host" : "browser-realtime-and-offline",
      parameters: (getEffectDefinition(normalizeEffectInstance(effect).pluginId)?.params || []).map((param) => ({
        id: param.id, label: param.label, ...getPluginParameterCapability(effect, param),
      })),
      actualAudioChanged: verification?.verified ? verification.changed : null,
      signalVerification: verification,
      latencySamples: Number.isFinite(Number(effect.latencySamples)) ? Number(effect.latencySamples) : null,
    };
  });
  return { effects, count: effects.length };
}

export function validateProjectEnvironment(store) {
  const resources = typeof store.getResourceDiagnostics === "function"
    ? store.getResourceDiagnostics()
    : { ok: true, missingFiles: [], referencedMissingFiles: [] };
  const runtime = getPluginRuntimeStatus(store);
  const issues = [];
  issues.push(...getUnsupportedPluginAutomation([...(store.project.tracks || []), ...(store.project.returns || [])]));
  if (!resources.ok) {
    issues.push(...(resources.missingFiles || []).map((file) => ({
      level: "error",
      code: "missing-audio-resource",
      message: `缺少音频素材：${file.name || file.id}`,
    })));
  }
  const nativeEffects = runtime.effects.filter((effect) => effect.processing === "native-host");
  const availablePlugins = listEffectPlugins();
  const migration = [];
  for (const effect of nativeEffects) {
    const owner = [...(store.project.tracks || []), ...(store.project.returns || [])]
      .find((track) => track.id === effect.trackId);
    const instance = owner?.effects?.find((item) => item.id === effect.effectId);
    const available = availablePlugins.find((plugin) => plugin.id === effect.pluginId);
    const candidates = available ? [] : availablePlugins
      .filter((plugin) => plugin.provider === "native" && String(plugin.format || "").toUpperCase() === effect.format)
      .map((plugin) => ({ id: plugin.id, name: plugin.name, format: plugin.format, audioReady: plugin.audioReady }))
      .filter((plugin) => plugin.name && effect.name && (plugin.name.toLowerCase().includes(effect.name.toLowerCase()) || effect.name.toLowerCase().includes(plugin.name.toLowerCase())))
      .slice(0, 5);
    if (!available) {
      migration.push({
        effectId: effect.effectId,
        trackId: effect.trackId,
        name: effect.name,
        pluginId: effect.pluginId,
        format: effect.format,
        status: "missing",
        candidates,
        actions: candidates.length ? ["rebind", "bypass"] : ["install-or-render-in-place", "bypass"],
      });
      issues.push({ level: "warning", code: "plugin-missing-on-machine", effectId: effect.effectId, message: `${effect.name} 未在当前电脑的插件扫描结果中找到` });
    } else if (available.loadState === "audio-incompatible" || available.audioReady === false || instance?.loadState === "audio-incompatible" || instance?.audioReady === false) {
      issues.push({ level: "error", code: "plugin-audio-incompatible", effectId: effect.effectId, message: `${effect.name} 当前宿主不支持音频处理` });
    } else if (!instance?.path && !instance?.executablePath && !instance?.audioReady && !instance?.lastRenderVerification) {
      issues.push({ level: "warning", code: "plugin-needs-scan", effectId: effect.effectId, message: `${effect.name} 尚未完成本机插件环境确认` });
    }
  }
  const nativePlan = buildNativeExportPlan(store);
  return {
    ok: !issues.some((issue) => issue.level === "error"),
    issues,
    resources,
    plugins: runtime,
    nativePlan,
    migration,
    portable: issues.every((issue) => !["plugin-needs-scan", "plugin-missing-on-machine"].includes(issue.code)),
  };
}

export function buildNativeExportPlan(store) {
  const tracks = store.project.tracks || [];
  const returns = store.project.returns || [];
  const clipTargets = tracks.filter((track) => track.kind !== "bus" && getUnsupportedRealtimeEffects(track.effects).length);
  const busTargets = tracks.filter((track) => track.kind === "bus" && getUnsupportedRealtimeEffects(track.effects).length);
  const returnTargets = returns.filter((track) => !track.mute && getUnsupportedRealtimeEffects(track.effects).length);
  const formats = new Set(
    [...clipTargets, ...busTargets, ...returnTargets]
      .flatMap((track) => getUnsupportedRealtimeEffects(track.effects))
      .map((effect) => String(effect.format || effect.provider || "native").toUpperCase()),
  );
  return {
    requiresNative: Boolean(clipTargets.length || busTargets.length || returnTargets.length),
    clipTracks: clipTargets.map((track) => ({ id: track.id, name: track.name, effectCount: getUnsupportedRealtimeEffects(track.effects).length })),
    busTracks: busTargets.map((track) => ({ id: track.id, name: track.name, effectCount: getUnsupportedRealtimeEffects(track.effects).length })),
    returnTracks: returnTargets.map((track) => ({ id: track.id, name: track.name, effectCount: getUnsupportedRealtimeEffects(track.effects).length })),
    formats: Array.from(formats),
    stageCount: clipTargets.length + busTargets.length + returnTargets.length,
  };
}

export function addAutomationPoint(store, { trackId, param, beat, value, history = true }) {
  const track = findMixTrack(store, trackId);
  if (!track) throw new Error("轨道不存在");
  if (param?.startsWith("plugin:")) {
    const [, effectId, paramId] = param.split(":");
    return addPluginAutomationPoint(store, { trackId, effectId, paramId, beat, value, history });
  }
  const spec = automationSpec(param);
  if (!track.automation) track.automation = { volume: [], pan: [], plugins: {} };
  const points = track.automation[spec.param] || [];
  const next = {
    id: uid("auto"),
    beat: snapBeat(store, Math.max(0, Number(beat) || 0)),
    value: clampAutomationValue(value, spec),
  };
  const existing = points.find((point) => Math.abs(point.beat - next.beat) < 0.001);
  if (existing) {
    existing.value = next.value;
  } else {
    points.push(next);
  }
  track.automation[spec.param] = points.sort((a, b) => a.beat - b.beat);
  store.emit({ history });
  return existing || next;
}

export function clearAutomation(store, { trackId, param, history = true }) {
  const track = findMixTrack(store, trackId);
  if (!track) throw new Error("轨道不存在");
  if (param?.startsWith("plugin:")) {
    const [, effectId, paramId] = param.split(":");
    return clearPluginAutomation(store, { trackId, effectId, paramId, history });
  }
  const spec = automationSpec(param);
  if (!track.automation) track.automation = { volume: [], pan: [], plugins: {} };
  const count = (track.automation[spec.param] || []).length;
  track.automation[spec.param] = [];
  store.emit({ history });
  return { cleared: count };
}

export function addPluginAutomationPoint(store, { trackId, effectId, paramId, beat, value, history = true }) {
  const track = findMixTrack(store, trackId);
  if (!track) throw new Error("轨道不存在");
  const fx = track.effects.find((item) => item.id === effectId);
  if (!fx) throw new Error("效果器不存在");
  const normalized = normalizeEffectInstance(fx);
  const def = getEffectDefinition(normalized.pluginId);
  const param = def?.params.find((item) => item.id === paramId);
  if (!param) throw new Error("参数不存在");
  assertPluginParameterWritable(normalized, paramId, { automation: true });
  if (!track.automation) track.automation = { volume: [], pan: [], plugins: {} };
  if (!track.automation.plugins) track.automation.plugins = {};
  if (!track.automation.plugins[effectId]) track.automation.plugins[effectId] = {};
  const points = track.automation.plugins[effectId][paramId] || [];
  const next = {
    id: uid("auto"),
    beat: snapBeat(store, Math.max(0, Number(beat) || 0)),
    value: clampAutomationValue(value, param),
  };
  const existing = points.find((point) => Math.abs(point.beat - next.beat) < 0.001);
  if (existing) {
    existing.value = next.value;
  } else {
    points.push(next);
  }
  track.automation.plugins[effectId][paramId] = points.sort((a, b) => a.beat - b.beat);
  store.emit({ history });
  return existing || next;
}

export function clearPluginAutomation(store, { trackId, effectId, paramId, history = true }) {
  const track = findMixTrack(store, trackId);
  if (!track) throw new Error("轨道不存在");
  const points = track.automation?.plugins?.[effectId]?.[paramId] || [];
  const count = points.length;
  if (track.automation?.plugins?.[effectId]) {
    track.automation.plugins[effectId][paramId] = [];
  }
  store.emit({ history });
  return { cleared: count };
}

function automationStorage(track, param, { create = false } = {}) {
  if (!track) return null;
  if (!track.automation && create) track.automation = { volume: [], pan: [], plugins: {} };
  if (param === "volume" || param === "pan") {
    if (!Array.isArray(track.automation?.[param])) {
      if (!create) return null;
      track.automation[param] = [];
    }
    return {
      points: track.automation[param],
      spec: param === "volume" ? { min: 0, max: 1 } : { min: -1, max: 1 },
    };
  }
  if (!String(param || "").startsWith("plugin:")) return null;
  const [, effectId, paramId] = String(param).split(":");
  const effect = track.effects?.find((item) => item.id === effectId);
  const definition = getEffectDefinition(normalizeEffectInstance(effect || {}).pluginId);
  const spec = definition?.params?.find((item) => item.id === paramId);
  if (!effect || !spec) return null;
  if (!track.automation.plugins && create) track.automation.plugins = {};
  if (!track.automation.plugins?.[effectId] && create) track.automation.plugins[effectId] = {};
  if (!Array.isArray(track.automation.plugins?.[effectId]?.[paramId])) {
    if (!create) return null;
    track.automation.plugins[effectId][paramId] = [];
  }
  return {
    points: track.automation.plugins[effectId][paramId],
    spec,
  };
}

export function moveAutomationPoint(store, { trackId, param, pointId, beat, value, history = true }) {
  const track = findMixTrack(store, trackId);
  if (String(param).startsWith("plugin:")) {
    const [, effectId, paramId] = param.split(":");
    const effect = track?.effects?.find((item) => item.id === effectId);
    if (effect) assertPluginParameterWritable(effect, paramId, { automation: true });
  }
  const storage = automationStorage(track, param);
  const point = storage?.points.find((item) => item.id === pointId);
  if (!storage || !point) throw new Error("自动化点不存在");
  point.beat = snapBeat(store, Math.max(0, Number(beat) || 0));
  point.value = clampAutomationValue(value, storage.spec);
  storage.points.sort((a, b) => a.beat - b.beat);
  store.emit({ history });
  return point;
}

export function deleteAutomationPoint(store, { trackId, param, pointId, history = true }) {
  const track = findMixTrack(store, trackId);
  const storage = automationStorage(track, param);
  const index = storage?.points.findIndex((item) => item.id === pointId) ?? -1;
  if (!storage || index < 0) throw new Error("自动化点不存在");
  const [deleted] = storage.points.splice(index, 1);
  store.emit({ history });
  return deleted;
}

function automationSpec(param) {
  if (param === "volume") return { param, min: 0, max: 1 };
  if (param === "pan") return { param, min: -1, max: 1 };
  throw new Error("暂不支持该自动化参数");
}

function clampAutomationValue(value, spec) {
  const numeric = Number(value);
  const fallback = spec.min < 0 ? 0 : spec.min;
  return Math.max(spec.min, Math.min(spec.max, Number.isFinite(numeric) ? numeric : fallback));
}

function isTrackAudibleForExport(track, tracks) {
  const anySolo = tracks.some((item) => item.solo);
  if (anySolo) return Boolean(track.solo);
  return !track.mute;
}

export function setPluginParam(store, { trackId, effectId, paramId, value }) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  const fx = t.effects.find((e) => e.id === effectId);
  if (!fx) throw new Error("效果器不存在");
  const normalized = normalizeEffectInstance(fx);
  const def = getEffectDefinition(normalized.pluginId);
  const param = def?.params.find((p) => p.id === paramId);
  if (!param) throw new Error("参数不存在");
  assertPluginParameterWritable(normalized, paramId);
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error("参数必须是有效数值");
  const next = Math.max(param.min, Math.min(param.max, numeric));
  Object.assign(fx, normalized, {
    params: { ...normalized.params, [paramId]: next },
  });
  store.emit();
  return { effectId, paramId, value: next };
}

export function togglePluginBypass(store, { trackId, effectId, bypass }) {
  const t = findMixTrack(store, trackId);
  if (!t) throw new Error("轨道不存在");
  const fx = t.effects.find((e) => e.id === effectId);
  if (!fx) throw new Error("效果器不存在");
  const nextBypass = typeof bypass === "boolean" ? bypass : !fx.bypass;
  if (!nextBypass) assertPluginAutomationSupported([{ ...t, effects: [{ ...fx, bypass: false }] }]);
  Object.assign(fx, normalizeEffectInstance(fx), {
    bypass: nextBypass,
  });
  store.emit();
  return { effectId, bypass: fx.bypass };
}

export function moveClip(store, { clipId, startBeat, trackId, history = true }) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { track, clip } = found;
  const dest = trackId && trackId !== track.id
    ? store.project.tracks.find((t) => t.id === trackId)
    : null;

  if (trackId && trackId !== track.id && !dest) throw new Error("目标轨道不存在");
  if (dest?.kind === "bus") throw new Error("总线不能直接放置音频片段");

  if (typeof startBeat === "number") {
    clip.startBeat = snapBeat(store, startBeat);
  }

  if (dest) {
    track.clips = track.clips.filter((c) => c.id !== clipId);
    dest.clips.push(clip);
    dest.clips.sort((a, b) => a.startBeat - b.startBeat);
    store.project.selectedTrackId = dest.id;
  } else {
    store.project.selectedTrackId = track.id;
  }
  store.emit({ history });
}

export function moveSelectedClips(store, { clipId, startBeat, trackId, history = true }) {
  const ids = selectedClipIds(store);
  if (!ids.includes(clipId) || ids.length <= 1) {
    moveClip(store, { clipId, startBeat, trackId, history });
    return;
  }
  const anchor = store.findClip(clipId);
  if (!anchor) throw new Error("片段不存在");
  const dest = trackId ? store.project.tracks.find((t) => t.id === trackId) : null;
  if (trackId && !dest) throw new Error("目标轨道不存在");
  if (dest?.kind === "bus") throw new Error("总线不能直接放置音频片段");
  const delta = startBeat - anchor.clip.startBeat;
  for (const id of ids) {
    const found = store.findClip(id);
    if (!found) continue;
    found.clip.startBeat = snapBeat(store, Math.max(0, found.clip.startBeat + delta));
    if (dest && dest.id !== found.track.id) {
      found.track.clips = found.track.clips.filter((clip) => clip.id !== id);
      dest.clips.push(found.clip);
      dest.clips.sort((a, b) => a.startBeat - b.startBeat);
      store.project.selectedTrackId = dest.id;
    } else {
      store.project.selectedTrackId = found.track.id;
    }
  }
  store.emit({ history });
}

export function trimClip(store, { clipId, offsetSec, durationSec, sourceDurationSec, history = true }) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { clip } = found;
  const file = store.getFile(clip.fileId);
  const maxDur = Math.max(0.05, Number(file?.durationSec) || clipSourceDurationSec(clip));
  const previousOffset = Math.max(0, Number(clip.offsetSec) || 0);
  const previousSourceDuration = clipSourceDurationSec(clip);
  const previousTimelineDuration = Math.max(0.05, Number(clip.durationSec) || previousSourceDuration);
  const rate = clipPlaybackRate(clip);
  let nextOffset = previousOffset;
  let nextSourceDuration = previousSourceDuration;

  if (typeof offsetSec === "number") {
    nextOffset = Math.max(0, Math.min(maxDur - 0.05, offsetSec));
    if (sourceDurationSec === undefined && durationSec === undefined) {
      nextSourceDuration = Math.max(0.05, previousSourceDuration - (nextOffset - previousOffset));
    }
  }
  const sourceAvailable = Math.max(0.05, maxDur - nextOffset);
  if (typeof sourceDurationSec === "number") nextSourceDuration = Math.max(0.05, Math.min(sourceAvailable, sourceDurationSec));
  if (typeof durationSec === "number") {
    if (sourceDurationSec === undefined) nextSourceDuration = Math.max(0.05, Math.min(sourceAvailable, Math.max(0.05, durationSec) * rate));
  }
  nextSourceDuration = Math.max(0.05, Math.min(sourceAvailable, nextSourceDuration));
  const nextTimelineDuration = typeof durationSec === "number"
    ? clampStretchedTimelineDuration(nextSourceDuration, durationSec)
    : clampStretchedTimelineDuration(nextSourceDuration, previousTimelineDuration * (nextSourceDuration / previousSourceDuration));
  clip.offsetSec = nextOffset;
  clip.sourceDurationSec = nextSourceDuration;
  clip.durationSec = nextTimelineDuration;
  clip.fadeInSec = Math.min(Number(clip.fadeInSec) || 0, clip.durationSec * 0.5);
  clip.fadeOutSec = Math.min(Number(clip.fadeOutSec) || 0, clip.durationSec * 0.5);
  store.emit({ history });
  return clip;
}

export function slipClip(store, { clipId, offsetSec, history = true } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const file = store.getFile(found.clip.fileId);
  const sourceDuration = clipSourceDurationSec(found.clip);
  const maxOffset = Math.max(0, (Number(file?.durationSec) || found.clip.offsetSec + sourceDuration) - sourceDuration);
  found.clip.offsetSec = Math.max(0, Math.min(maxOffset, Number(offsetSec) || 0));
  store.emit({ history });
  return found.clip;
}

export function stretchClip(store, { clipId, durationSec, rate, history = true } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { clip } = found;
  const sourceDuration = clipSourceDurationSec(clip);
  const requestedRate = Number(rate);
  const targetDuration = Number.isFinite(Number(durationSec))
    ? Number(durationSec)
    : Number.isFinite(requestedRate) && requestedRate > 0
      ? sourceDuration / requestedRate
      : clip.durationSec;
  clip.sourceDurationSec = sourceDuration;
  clip.durationSec = clampStretchedTimelineDuration(sourceDuration, targetDuration);
  clip.fadeInSec = Math.min(Number(clip.fadeInSec) || 0, clip.durationSec * 0.5);
  clip.fadeOutSec = Math.min(Number(clip.fadeOutSec) || 0, clip.durationSec * 0.5);
  store.emit({ history });
  return {
    clipId: clip.id,
    sourceDurationSec: clip.sourceDurationSec,
    durationSec: clip.durationSec,
    playbackRate: clipPlaybackRate(clip),
    pitchPreserved: false,
  };
}


export function rippleTrimClip(store, { clipId, durationSec, fromDurationSec, history = true } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { track, clip } = found;
  const bpm = Math.max(1, Number(store.project.bpm) || 120);
  const previousDuration = Math.max(0.05, Number(fromDurationSec) || Number(clip.durationSec) || 0.05);
  const previousEnd = clip.startBeat + previousDuration * bpm / 60;
  trimClip(store, { clipId, durationSec, history: false });
  const nextEnd = clip.startBeat + (Number(clip.durationSec) || 0) * bpm / 60;
  const deltaBeat = nextEnd - previousEnd;
  if (Math.abs(deltaBeat) > 0.000001) {
    for (const item of track.clips) {
      if (item.id === clipId || item.startBeat < previousEnd - 0.000001) continue;
      item.startBeat = Math.max(nextEnd, item.startBeat + deltaBeat);
    }
    track.clips.sort((a, b) => a.startBeat - b.startBeat);
  }
  store.emit({ history });
  return { clip, deltaBeat };
}

export function setClipFades(store, { clipId, fadeInSec, fadeOutSec } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { clip } = found;
  const maxFade = Math.max(0, clip.durationSec * 0.5);
  if (typeof fadeInSec === "number") clip.fadeInSec = Math.max(0, Math.min(maxFade, fadeInSec));
  if (typeof fadeOutSec === "number") clip.fadeOutSec = Math.max(0, Math.min(maxFade, fadeOutSec));
  store.emit();
  return { fadeInSec: clip.fadeInSec, fadeOutSec: clip.fadeOutSec };
}

export function crossfadeClips(store, engine, { leftClipId, rightClipId, durationSec = 0.25 } = {}) {
  const leftFound = store.findClip(leftClipId);
  const rightFound = store.findClip(rightClipId);
  if (!leftFound || !rightFound) throw new Error("请选择两个音频片段");
  if (leftFound.track.id !== rightFound.track.id) throw new Error("交叉淡化只能用于同一条音轨");

  let left = leftFound.clip;
  let right = rightFound.clip;
  if (left.startBeat > right.startBeat) [left, right] = [right, left];
  const maxDuration = Math.min(left.durationSec, right.durationSec) * 0.5;
  const actualDuration = Math.max(0.05, Math.min(maxDuration, Number(durationSec) || 0.25));
  const overlapBeats = engine.secToBeats(actualDuration);
  const leftEndBeat = left.startBeat + engine.secToBeats(left.durationSec);
  right.startBeat = Math.max(left.startBeat, leftEndBeat - overlapBeats);
  left.fadeOutSec = actualDuration;
  right.fadeInSec = actualDuration;
  store.project.selectedClipId = right.id;
  store.project.selectedClipIds = [left.id, right.id];
  store.project.selectedTrackId = leftFound.track.id;
  store.emit();
  return { leftClipId: left.id, rightClipId: right.id, durationSec: actualDuration };
}

export function splitClip(store, engine, { clipId, atBeat }) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const { track, clip } = found;
  const splitAt = snapBeat(store, atBeat);
  const start = clip.startBeat;
  const end = start + engine.secToBeats(clip.durationSec);
  if (splitAt <= start + 0.01 || splitAt >= end - 0.01) {
    throw new Error("分割点需落在片段内部");
  }

  const leftDurBeats = splitAt - start;
  const leftDurSec = engine.beatsToSec(leftDurBeats);
  const leftSourceDurationSec = sourceDurationForTimelineRange(clip, leftDurSec);
  const sourceDurationSec = clipSourceDurationSec(clip);
  const right = {
    id: uid("c"),
    fileId: clip.fileId,
    startBeat: splitAt,
    offsetSec: clip.offsetSec + leftSourceDurationSec,
    durationSec: clip.durationSec - leftDurSec,
    sourceDurationSec: Math.max(0.05, sourceDurationSec - leftSourceDurationSec),
    transientMarkers: Array.isArray(clip.transientMarkers) ? structuredClone(clip.transientMarkers) : [],
    fadeInSec: Math.min(Number(clip.fadeInSec) || 0, (clip.durationSec - leftDurSec) * 0.5),
    fadeOutSec: Math.min(Number(clip.fadeOutSec) || 0, (clip.durationSec - leftDurSec) * 0.5),
  };
  clip.durationSec = leftDurSec;
  clip.sourceDurationSec = Math.max(0.05, leftSourceDurationSec);
  clip.fadeInSec = Math.min(Number(clip.fadeInSec) || 0, leftDurSec * 0.5);
  clip.fadeOutSec = Math.min(Number(clip.fadeOutSec) || 0, leftDurSec * 0.5);
  track.clips.push(right);
  store.project.selectedClipId = right.id;
  store.emit();
  return right;
}

export function deleteClip(store, clipId) {
  for (const t of store.project.tracks) {
    const before = t.clips.length;
    t.clips = t.clips.filter((c) => c.id !== clipId);
    if (t.clips.length !== before) {
      if (store.project.selectedClipId === clipId) {
        store.project.selectedClipId = null;
      }
      store.project.selectedClipIds = (store.project.selectedClipIds || []).filter((id) => id !== clipId);
      store.project.selectedTrackId = t.id;
      store.emit();
      return true;
    }
  }
  return false;
}

export function deleteSelectedClips(store) {
  const ids = selectedClipIds(store);
  if (!ids.length && store.project.selectedClipId) ids.push(store.project.selectedClipId);
  const selected = new Set(ids);
  let deleted = 0;
  for (const track of store.project.tracks) {
    const before = track.clips.length;
    track.clips = track.clips.filter((clip) => !selected.has(clip.id));
    deleted += before - track.clips.length;
  }
  if (!deleted) return 0;
  store.project.selectedClipIds = [];
  store.project.selectedClipId = null;
  store.emit();
  return deleted;
}

export function deleteTrack(store, trackId, { force = false } = {}) {
  const index = store.project.tracks.findIndex((x) => x.id === trackId);
  if (index < 0) throw new Error("轨道不存在");
  if (store.project.tracks.length <= 1) throw new Error("至少保留一条轨道");
  const track = store.project.tracks[index];
  if (track.clips.length && !force) {
    throw new Error("轨道里还有片段，删除前需要确认");
  }
  store.project.tracks.splice(index, 1);
  if (track.kind === "bus") {
    for (const item of store.project.tracks) {
      if (item.busId === trackId) item.busId = null;
    }
  }
  for (const item of store.project.tracks) {
    if (!item.sidechain) continue;
    item.sidechain.sources = (item.sidechain.sources || []).filter((source) => source.trackId !== trackId);
    item.sidechain.sourceTrackId = item.sidechain.sources[0]?.trackId || null;
    if (!item.sidechain.sources.length) item.sidechain.enabled = false;
  }
  if (store.project.selectedTrackId === trackId) {
    store.project.selectedTrackId =
      store.project.tracks[Math.max(0, index - 1)]?.id || store.project.tracks[0]?.id || null;
  }
  if (store.project.selectedClipId && !store.findClip(store.project.selectedClipId)) {
    store.project.selectedClipId = null;
  }
  store.project.selectedClipIds = (store.project.selectedClipIds || []).filter((clipId) => store.findClip(clipId));
  if (!store.project.selectedClipIds.length) store.project.selectedClipId = null;
  store.emit();
  return { trackId };
}

export function copySelectedClip(store) {
  const ids = selectedClipIds(store);
  const clips = ids
    .map((id) => store.findClip(id))
    .filter(Boolean)
    .map(({ track, clip }) => ({
      trackId: track.id,
      clip: structuredClone(clip),
    }));
  if (clips.length) return clips;
  const found = store.findClip(store.project.selectedClipId);
  return found ? [{ trackId: found.track.id, clip: structuredClone(found.clip) }] : null;
}

export function pasteClip(store, engine, source, { trackId, startBeat } = {}) {
  if (!source) throw new Error("没有可粘贴的片段");
  const sources = Array.isArray(source) ? source : [{ trackId, clip: source }];
  const first = sources[0]?.clip;
  if (!first) throw new Error("没有可粘贴的片段");
  const dest = store.project.tracks.find((t) => t.id === trackId) || store.findClip(store.project.selectedClipId)?.track || store.project.tracks[0];
  if (!dest) throw new Error("轨道不存在");
  const baseBeat = Math.min(...sources.map((item) => item.clip.startBeat));
  const pasteBeat = snapBeat(store, typeof startBeat === "number" ? startBeat : engine.getPlayheadBeat());
  const pasted = [];
  for (const item of sources) {
    const clip = {
      ...structuredClone(item.clip),
      id: uid("c"),
      startBeat: snapBeat(store, pasteBeat + (item.clip.startBeat - baseBeat)),
    };
    dest.clips.push(clip);
    pasted.push(clip);
  }
  store.project.selectedClipIds = pasted.map((clip) => clip.id);
  store.project.selectedClipId = pasted[0]?.id || null;
  store.project.selectedTrackId = dest.id;
  store.emit();
  return pasted.length === 1 ? pasted[0] : pasted;
}

export function duplicateSelectedClip(store, engine) {
  const selection = copySelectedClip(store);
  if (!selection?.length) throw new Error("请先选中片段");
  const endBeat = Math.max(
    ...selection.map((item) => item.clip.startBeat + engine.secToBeats(item.clip.durationSec))
  );
  return pasteClip(store, engine, selection, { trackId: selection[0].trackId, startBeat: endBeat });
}

export function repeatClip(store, engine, { clipId, count = 2 } = {}) {
  const found = store.findClip(clipId || store.project.selectedClipId);
  if (!found) throw new Error("请先选中片段");
  const repetitions = Math.max(2, Math.min(32, Math.round(Number(count) || 2)));
  const created = [];
  const stepBeats = engine.secToBeats(found.clip.durationSec);
  for (let index = 1; index < repetitions; index++) {
    const clip = {
      ...structuredClone(found.clip),
      id: uid("c"),
      startBeat: snapBeat(store, found.clip.startBeat + stepBeats * index),
    };
    found.track.clips.push(clip);
    created.push(clip);
  }
  store.project.selectedClipIds = [found.clip.id, ...created.map((clip) => clip.id)];
  store.project.selectedClipId = created[created.length - 1]?.id || found.clip.id;
  store.project.selectedTrackId = found.track.id;
  store.emit();
  return { count: repetitions, created };
}

export function selectedClipIds(store) {
  return (store.project.selectedClipIds || []).filter((id) => store.findClip(id));
}

export function zoomTimeline(store, direction, { history = true } = {}) {
  const current = Number(store.project.pxPerBeat) || 56;
  const factor = direction > 0 ? 1.18 : 1 / 1.18;
  store.project.pxPerBeat = Math.max(2.5, Math.min(180, Math.round(current * factor * 100) / 100));
  store.emit({ history });
  return store.project.pxPerBeat;
}

export function zoomTrackHeight(store, direction, { history = true } = {}) {
  const current = Number(store.project.trackHeight) || 108;
  const factor = direction > 0 ? 1.18 : 1 / 1.18;
  store.project.trackHeight = Math.max(76, Math.min(220, Math.round(current * factor)));
  store.emit({ history });
  return store.project.trackHeight;
}

export async function renderClipWithPlugins(store, engine, { clipId, signal = null, onAssetsCommitted } = {}) {
  const found = store.findClip(clipId || store.project.selectedClipId);
  if (!found) throw new Error("请先选中片段");
  if (typeof engine.buildNativePlaybackCacheKey !== "function") throw new Error("当前引擎缺少渲染输入校验能力");
  const renderKey = engine.buildNativePlaybackCacheKey(found.track, found.clip, 44100);
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => {
    const current = store.findClip(found.clip.id);
    return current && engine.buildNativePlaybackCacheKey(current.track, current.clip, 44100) === renderKey;
  } });
  assertCurrent();
  const file = store.getFile(found.clip.fileId);
  const unsupported = getUnsupportedRealtimeEffects(found.track.effects);
  const renderedOutput = unsupported.length
    ? await renderClipWithNativeHost(engine, found, { signal })
    : await engine.renderClipWithTrackEffects(found.clip.id, { signal });
  assertCurrent();
  const blob = renderedOutput?.blob || renderedOutput;
  const base = file?.name ? file.name.replace(/\.[^.]+$/, "") : "片段";
  const rendered = await store.addFileFromBlob(blob, {
    name: `${base}_已渲染.wav`,
    source: unsupported.length ? "native-render" : "render",
    signal,
    assertCurrent,
    onAssetsCommitted,
  });
  return {
    fileId: rendered.id,
    name: rendered.name,
    latencySamples: Number(renderedOutput?.latencySamples) || 0,
    signalVerification: renderedOutput?.signalVerification || null,
  };
}

export async function exportProjectWav(store, engine, { range = null, targetLufs = null, ceilingDb = -1, signal = null, onProgress = null } = {}) {
  const readiness = validateExportReadiness(store, { allowNative: true });
  if (!readiness.ok) {
    throw new Error(readiness.issues.find((issue) => issue.level === "error")?.message || "工程暂不能导出");
  }
  const plan = readiness.nativePlan || buildNativeExportPlan(store);
  if (plan.clipTracks.length && typeof engine.nativeRenderClip !== "function") {
    throw new Error("工程包含音轨本机插件，但当前未接入片段原生渲染宿主");
  }
  if ((plan.busTracks.length || plan.returnTracks.length) && typeof engine.nativeRenderMix !== "function") {
    throw new Error("工程包含 Bus/Return 本机插件，但当前未接入多阶段混音渲染宿主");
  }
  const rendered = await engine.exportWav({
    range: range?.enabled ? range : null,
    targetLufs,
    ceilingDb,
    signal,
    onProgress,
    renderNativeClip: async ({ track, clip, signal: renderSignal }) => renderClipWithNativeHost(engine, { track, clip }, { signal: renderSignal || signal }),
    renderNativeMix: async ({ track, source, startBeat, signal: renderSignal }) => renderMixNodeWithNativeHost(engine, {
      track,
      source,
      startBeat,
    }, { signal: renderSignal || signal }),
  });
  return rendered;
}

export async function exportTrackStemWav(store, engine, { trackId, targetLufs = null, ceilingDb = -1, signal = null, onProgress = null } = {}) {
  const track = (store.project.tracks || []).find((item) => item.id === trackId);
  if (!track || track.kind === "bus") throw new Error("请选择音频或 MIDI 音轨导出分轨");
  const blob = await engine.exportWav({
    captureTrackId: track.id,
    targetLufs,
    ceilingDb,
    signal,
    onProgress,
    renderNativeClip: async ({ track: renderTrack, clip, signal: renderSignal }) => renderClipWithNativeHost(engine, { track: renderTrack, clip }, { signal: renderSignal || signal }),
    renderNativeMix: async ({ track: renderTrack, source, startBeat, signal: renderSignal }) => renderMixNodeWithNativeHost(engine, {
      track: renderTrack,
      source,
      startBeat,
    }, { signal: renderSignal || signal }),
  });
  return {
    blob,
    name: `${String(track.name || "音轨").replace(/[\\/:*?"<>|]+/g, "-")}_分轨.wav`,
    analysis: engine.lastOfflineAnalysis || null,
  };
}

export async function exportTrackStemsWav(store, engine, { trackIds = [], targetLufs = null, ceilingDb = -1, signal = null, onProgress = null } = {}) {
  const tracks = (store.project.tracks || []).filter((track) => track.kind !== "bus" && (!trackIds.length || trackIds.includes(track.id)));
  if (!tracks.length) throw new Error("没有可导出的音频或 MIDI 音轨");
  const results = [];
  for (let index = 0; index < tracks.length; index++) {
    if (signal?.aborted) {
      const error = new Error("导出已取消");
      error.name = "AbortError";
      throw error;
    }
    const track = tracks[index];
    const result = await exportTrackStemWav(store, engine, {
      trackId: track.id,
      targetLufs,
      ceilingDb,
      signal,
      onProgress: (event) => onProgress?.({ ...event, index, total: tracks.length, trackId: track.id }),
    });
    results.push({ ...result, trackId: track.id });
  }
  return { results, targetLufs, ceilingDb };
}

function throwIfFreezeAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("冻结已取消");
  error.name = "AbortError";
  throw error;
}

function freezeTrackName(track) {
  return `${String(track?.name || "音轨").replace(/[\\/:*?"<>|]+/g, "-")}_冻结.wav`;
}

export async function freezeTrack(store, engine, { trackId, signal = null, onProgress = null } = {}) {
  const track = (store.project.tracks || []).find((item) => item.id === trackId);
  if (!track || track.kind === "bus") throw new Error("请选择音频或 MIDI 音轨冻结");
  if (track.freezeState?.status === "frozen") return { alreadyFrozen: true, trackId, fileId: track.freezeState.renderedFileId };
  if (track.kind === "midi" && track.instrumentConfig?.type === "external-midi") {
    throw new Error("外部 MIDI 音源不能冻结，请先切换到内置或 AU 音源");
  }

  const originalTrack = structuredClone(track);
  const source = JSON.stringify(track);
  const renderKey = engine.buildNativeMixPlaybackCacheKey?.();
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => {
    const current = store.project.tracks.find(item => item.id === trackId);
    return JSON.stringify(current) === source && (!engine.buildNativeMixPlaybackCacheKey || engine.buildNativeMixPlaybackCacheKey() === renderKey);
  } });
  onProgress?.({ progress: 0.02, phase: "prepare", detail: `准备冻结 ${track.name}` });
  throwIfFreezeAborted(signal);
  assertCurrent();
  const rendered = await exportTrackStemWav(store, engine, {
    trackId: track.id,
    signal,
    onProgress: (event) => onProgress?.({
      ...event,
      progress: Math.min(0.92, Number(event.progress || 0) * 0.9 + 0.02),
      detail: event.detail || `正在渲染 ${track.name}`,
    }),
  });
  throwIfFreezeAborted(signal);
  assertCurrent();
  const clipId = uid("freeze-clip");
  const file = await store.addFileFromBlob(rendered.blob, {
    name: freezeTrackName(track),
    source: "freeze",
    signal,
    assertCurrent,
    prepareProjectPatch: ([file]) => {
      const frozen = structuredClone(originalTrack);
      const frozenDuration = Math.max(0.05, Number(file.durationSec) || 0.05);
      frozen.freezeState = {
        version: 1, status: "frozen", renderedFileId: file.id, renderedClipId: clipId,
        createdAt: new Date().toISOString(), sourceRevision: store.getRevision?.() || 0,
        sourceTrack: originalTrack,
      };
      Object.assign(frozen, {
        kind: "audio", effects: [], automation: { volume: [], pan: [], plugins: {} }, volume: 1, pan: 0,
        sidechain: { ...(frozen.sidechain || {}), enabled: false, sources: [], sourceTrackId: null, targetEffectId: null },
        midiNotes: [], midiEvents: [], midiRegions: [], selectedMidiNoteIds: [], selectedMidiEventId: null,
        selectedMidiRegionId: null, instrumentConfig: undefined, instrument: undefined,
        clips: [{ id: clipId, fileId: file.id, startBeat: 0, offsetSec: 0, durationSec: frozenDuration, fadeInSec: 0, fadeOutSec: 0 }],
      });
      return {
        tracks: store.project.tracks.map(item => item.id === trackId ? frozen : item),
        selectedTrackId: trackId, selectedClipId: clipId, selectedClipIds: [clipId],
      };
    },
  });
  try { onProgress?.({ progress: 1, phase: "finalize", detail: `${track.name} 已冻结` }); }
  catch { store.loadWarnings?.push("冻结已保存，但进度界面未刷新"); }
  return {
    trackId: track.id,
    fileId: file.id,
    clipId,
    name: file.name,
    analysis: rendered.analysis || null,
  };
}

export function prepareExternalAudioReturn(store, { trackId, startBeat = 0, signal = null } = {}) {
  const track = store.project.tracks.find(item => item.id === trackId);
  if (track?.kind !== "midi" || track.instrumentConfig?.type !== "external-midi") throw new Error("请选择使用外部 MIDI 音源的音轨");
  if (!Number.isFinite(startBeat) || startBeat < 0) throw new Error("回录起点无效");
  const source = JSON.stringify(track);
  const timing = () => JSON.stringify([store.project.bpm, store.project.tempoMap, store.project.timelineBeats]);
  const originalTiming = timing();
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () =>
    JSON.stringify(store.project.tracks.find(item => item.id === trackId)) === source && timing() === originalTiming,
  });
  assertCurrent();
  let committed = false, pending = false;
  const publish = async (result) => {
    if (committed || pending) throw new Error("这次回录已在保存或已保存，请勿重复写入");
    assertCurrent();
    pending = true;
    let returnTrack, clipId;
    try {
      const extension = result.format === "pcm-float32-wav" ? "wav" : result.blob.type.includes("ogg") ? "ogg" : "webm";
      const file = await store.addFileFromBlob(result.blob, {
        name: `${track.name}_外部返回.${extension}`, source: "external-audio-capture", signal, assertCurrent,
        prepareProjectPatch: ([file]) => {
          const draft = { tracks: [...store.project.tracks] };
          returnTrack = createTrack({ project: draft }, `外部返回 · ${track.name}`, { emit: false });
          clipId = uid("c");
          returnTrack.clips = [{ id: clipId, fileId: file.id, startBeat, offsetSec: 0, durationSec: file.durationSec, fadeInSec: 0, fadeOutSec: 0 }];
          return {
            tracks: draft.tracks.map(item => item.id === trackId ? { ...item, externalAudioFileId: file.id, mute: true } : item),
            selectedTrackId: returnTrack.id, selectedClipId: clipId, selectedClipIds: [clipId],
            audioInput: normalizeAudioInputSettings({ ...store.project.audioInput, ...result.input, lastCaptureAt: new Date().toISOString(), lastCaptureFormat: result.format || result.blob.type, permission: "granted" }),
          };
        },
      });
      committed = true;
      return { file, trackId: returnTrack.id, clipId };
    } finally { pending = false; }
  };
  return { assertCurrent, publish };
}

export async function unfreezeTrack(store, { trackId, onCommitted } = {}) {
  if (store.projectImportActive || store.historyGroupDepth > 0) throw new Error("请结束当前编辑或工程切换后再解冻");
  const index = (store.project.tracks || []).findIndex((item) => item.id === trackId);
  if (index < 0) throw new Error("音轨不存在");
  const track = store.project.tracks[index];
  const freezeState = track.freezeState;
  if (freezeState?.status !== "frozen" || !freezeState.sourceTrack) {
    throw new Error("该音轨没有可恢复的冻结快照");
  }
  const frozenFileId = freezeState.renderedFileId;
  const previousProject = store.project, revision = store.getRevision();
  const project = structuredClone(previousProject);
  const restored = structuredClone(freezeState.sourceTrack);
  project.tracks[index] = restored;
  project.selectedTrackId = restored.id;
  project.selectedClipId = restored.clips?.[0]?.id || null;
  project.selectedClipIds = restored.clips?.length ? [restored.clips[0].id] : [];
  const { files, ...references } = project;
  const stillUsed = referencesAudioFiles(references, new Set([frozenFileId]));
  const frozenFile = store.getFile?.(frozenFileId);
  const removeFile = !stillUsed && frozenFile?.source === "freeze";
  if (removeFile) project.files = files.filter(file => file.id !== frozenFileId);
  store.assertPersistenceCurrent?.();
  store.commitPreparedProject(project, new Map(), { revision, previousProject, preserveHistory: true, preserveOperations: true });
  try { onCommitted?.(project); }
  catch { store.loadWarnings?.push("解冻已保存，但播放恢复状态未更新"); }
  try { await store.releaseUnusedAudio?.(); }
  catch { store.loadWarnings?.push("解冻已保存，但未使用音频缓存暂未清理"); }
  return { trackId: restored.id, restored: true, removedFileId: removeFile ? frozenFileId : null };
}

export function buildExportQueue(store, { includeMaster = true, trackIds = [] } = {}) {
  const tracks = (store.project.tracks || []).filter((track) => track.kind !== "bus" && (!trackIds.length || trackIds.includes(track.id)));
  const tasks = [];
  if (includeMaster) tasks.push({ id: "master", type: "master", name: "chatdaw-master.wav" });
  for (const track of tracks) tasks.push({ id: `stem:${track.id}`, type: "stem", trackId: track.id, name: `${String(track.name || "音轨").replace(/[\\/:*?"<>|]+/g, "-")}_分轨.wav` });
  if (!tasks.length) throw new Error("导出队列没有可执行任务");
  return tasks;
}

export async function runExportQueue(store, engine, {
  tasks = [],
  range = null,
  targetLufs = null,
  ceilingDb = -1,
  retries = 1,
  signal = null,
  onProgress = null,
} = {}) {
  if (!tasks.length) throw new Error("导出队列为空");
  const results = [];
  const startedAt = new Date().toISOString();
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index];
    let lastError = null;
    for (let attempt = 0; attempt <= Math.max(0, Math.min(3, Math.round(retries))); attempt += 1) {
      if (signal?.aborted) {
        const error = new Error("导出队列已取消");
        error.name = "AbortError";
        throw error;
      }
      try {
        onProgress?.({ phase: "queue", progress: index / tasks.length, index, total: tasks.length, task, attempt, detail: `${task.name} · 第 ${attempt + 1} 次` });
        const result = task.type === "master"
          ? { blob: await exportProjectWav(store, engine, { range, targetLufs, ceilingDb, signal, onProgress: (event) => onProgress?.({ ...event, index, total: tasks.length, task, attempt }) }), name: task.name, analysis: engine.lastOfflineAnalysis || null }
          : await exportTrackStemWav(store, engine, { trackId: task.trackId, targetLufs, ceilingDb, signal, onProgress: (event) => onProgress?.({ ...event, index, total: tasks.length, task, attempt }) });
        results.push({ ...task, ...result, attempts: attempt + 1, ok: true });
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (error?.name === "AbortError" || attempt >= retries) break;
      }
    }
    if (lastError) {
      results.push({ ...task, attempts: Math.max(1, Math.min(3, Math.round(retries) + 1)), ok: false, error: lastError.message });
      throw Object.assign(new Error(`${task.name} 导出失败：${lastError.message}`), { cause: lastError, task, results });
    }
    onProgress?.({ phase: "queue", progress: (index + 1) / tasks.length, index, total: tasks.length, task, attempt: results.at(-1)?.attempts || 1, detail: `${task.name} 已完成` });
  }
  return {
    results,
    report: {
      schemaVersion: "chatdaw.export-queue.v1",
      startedAt,
      completedAt: new Date().toISOString(),
      targetLufs,
      ceilingDb,
      tasks: results.map(({ blob, ...item }) => ({ ...item, bytes: blob?.size || 0, analysis: item.analysis || null })),
    },
  };
}

const AGENT_CONFIRMATION_REASONS = {
  edit_chord_track: "仅修改全局和弦轨；核对完整进行、修改前后或整轨移调幅度。不改音频、MIDI或已有伴奏。",
  edit_song_section: "仅修改全局段落标记，确认修改前后名称、类型与拍区间；不改音频、MIDI或已有伴奏。",
  copy_chord_range: "按明确范围追加和弦副本，不包含原段；目标重叠整批拒绝，不修改音频或 MIDI。",
  create_accompaniment: "按指定和弦或节奏区间在本地新增可编辑 MIDI 伴奏轨，不覆盖原轨、不调用外部生成服务；确认后一次写入工程。",
  delete_clip: "删除音频片段会改变当前编曲，且无法从助手对话中自动恢复。",
  delete_track: "删除音轨会同时影响其中的音频、MIDI、插件和自动化。",
  delete_return: "删除 Return 会移除对应的发送目标和效果链。",
  remove_effect: "移除效果器会改变当前混音链。",
  clear_automation: "清空自动化会删除该参数的全部节点。",
  delete_time_selection: "删除时间区间会切分并移除区间内的音频或 MIDI 内容。",
  clear_midi_notes_range: "清除 MIDI 区间会删除范围内的音符。",
  delete_midi_take: "删除 MIDI Take 会同时删除该 Take 关联的音符。",
  generate_music: "生成音乐会调用外部生成服务，可能消耗额度并新增素材。",
    generate_image: "生成图片会调用外部生图服务，可能消耗额度；结果只显示在助手对话区。",
  apply_mix_template: "应用混音模板会一次修改多个混音参数和效果器链。",
  apply_mix_plan: "应用 AI 混音方案会一次修改多个混音参数。",
  rebind_plugin_instance: "重新绑定插件会替换当前效果器的宿主实例和参数定义。",
  batch_set_track_mix: "批量混音会同时修改多条音轨的音量、声像或 Mute/Solo 状态。",
};

export function getAgentActionRisk(name, args = {}) {
  if (args?.confirmed === true) return null;
  if (AGENT_CONFIRMATION_REASONS[name]) {
    return { level: "confirm", reason: AGENT_CONFIRMATION_REASONS[name] };
  }
  if (name === "copy_track_effects" && args.replace !== false) {
    return { level: "confirm", reason: "替换目标音轨插件链会覆盖目标轨当前效果器。" };
  }
  return null;
}

export function validateAgentToolArgs(name, args = {}) {
  if (name === "edit_chord_track") validateChordEditToolArgs(args);
  if (name === "edit_song_section") validateSongSectionToolArgs(args);
  if (name === "copy_chord_range") validateChordCopyToolArgs(args);
  if (name === "create_accompaniment") validateAccompanimentToolArgs(args);
  const numericRanges = {
    set_track_volume: { volume: [0, 1] },
    set_track_pan: { pan: [-1, 1] },
    batch_set_track_mix: { volume: [0, 1], pan: [-1, 1] },
    set_master_volume: { volume: [0, 1] },
    set_bpm: { bpm: [40, 240] },
    add_midi_note: { pitch: [0, 127], velocity: [0, 1] },
    transpose_midi_notes: { semitones: [-48, 48] },
    set_midi_velocity: { velocity: [0.02, 1] },
    transform_midi_notes: {
      transposeSemitones: [-48, 48],
      moveBeats: [-1024, 1024],
      timingScale: [0.1, 8],
      anchorBeat: [0, 1e9],
      durationScale: [0.1, 8],
      velocityScale: [0.01, 4],
      velocityDelta: [-1, 1],
      velocityValue: [0.02, 1],
    },
    set_track_send: { value: [0, 1] },
    set_track_send_reverb: { value: [0, 1] },
    set_plugin_param: { value: [-1e12, 1e12] },
    set_track_volume_units: { volumeDb: [-60, 6], volumePercent: [0, 100] },
    set_track_pan_units: { panPercent: [-100, 100] },
    batch_set_track_mix_units: { volumeDb: [-60, 6], volumePercent: [0, 100], panPercent: [-100, 100] },
    set_master_volume_units: { volumeDb: [-60, 6], volumePercent: [0, 100] },
    set_plugin_param_units: { valuePercent: [0, 100], valueDb: [-1e12, 1e12], valueHz: [0, 1e12], valueSeconds: [0, 1e12] },
    stretch_clip: { durationSec: [0.05, 3600], rate: [0.25, 4] },
    time_seconds: { startSeconds: [0, 1e9], endSeconds: [0, 1e9], durationSeconds: [0.000001, 1e9], atSeconds: [0, 1e9], startBeat: [0, 1e9], endBeat: [0, 1e9], atBeat: [0, 1e9], durationBeats: [0.000001, 1e9] },
  };
  const rules = {
    ...(numericRanges[name] || {}),
    ...(numericRanges[`${name}_units`] || {}),
    ...(name === "set_loop" || name === "set_time_selection" || name === "delete_time_selection"
      || name === "add_clip_to_track" || name === "add_clip_to_new_track" || name === "begin_midi_take"
      || name === "finish_midi_take" || name === "add_midi_note" || name === "clear_midi_notes_range"
      || name === "transpose_midi_notes" || name === "set_midi_velocity" || name === "transform_midi_notes"
      || name === "split_clip" || name === "move_clip" ? numericRanges.time_seconds : {}),
  };
  for (const [key, [min, max]] of Object.entries(rules || {})) {
    if (args[key] === undefined) continue;
    const value = Number(args[key]);
    if (!["number", "string"].includes(typeof args[key]) || args[key] === "" || (typeof args[key] === "string" && !args[key].trim()) || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${name}.${key} 必须在 ${min} 到 ${max} 之间`);
    }
  }
  const alternatives = {
    set_track_volume: ["volume", "volumeDb", "volumePercent"],
    set_track_pan: ["pan", "panPercent"],
    batch_set_track_mix: ["volume", "volumeDb", "volumePercent", "pan", "panPercent", "mute", "solo"],
    set_master_volume: ["volume", "volumeDb", "volumePercent"],
    set_plugin_param: ["value", "paramValue", "valueDb", "valueHz", "valueSeconds", "valuePercent"],
    transpose_midi_notes: ["semitones"],
    set_midi_velocity: ["velocity"],
    transform_midi_notes: ["transposeSemitones", "moveBeats", "timingScale", "durationScale", "velocityScale", "velocityDelta", "velocityValue"],
    split_clip: ["atBeat", "atSeconds"],
  };
  const requiredAlternatives = alternatives[name];
  if (requiredAlternatives && !requiredAlternatives.some((key) => args[key] !== undefined)) {
    throw new Error(`${name} 缺少可用参数：${requiredAlternatives.join(" / ")}`);
  }
  for (const key of ["trackId", "clipId", "effectId", "fileId", "returnId", "pluginId"]) {
    if (args[key] !== undefined && (typeof args[key] !== "string" || !args[key].trim())) {
      throw new Error(`${name}.${key} 必须是非空字符串`);
    }
  }
  if (args.trackIds !== undefined && (!Array.isArray(args.trackIds) || args.trackIds.length < 1 || args.trackIds.length > 32)) {
    throw new Error(`${name}.trackIds 必须包含 1 到 32 条音轨`);
  }
  if (Array.isArray(args.trackIds) && args.trackIds.some((trackId) => typeof trackId !== "string" || !trackId.trim())) {
    throw new Error(`${name}.trackIds 必须是非空字符串数组`);
  }
  for (const key of ["mute", "solo"]) {
    if (args[key] !== undefined && typeof args[key] !== "boolean") throw new Error(`${name}.${key} 必须是布尔值`);
  }
  if (args.name !== undefined && String(args.name).trim().length > 80) {
    throw new Error(`${name}.name 不能超过 80 个字符`);
  }
  if (name === "get_mix_plan" && args.targetLufs !== undefined) {
    const targetLufs = Number(args.targetLufs);
    if (!Number.isFinite(targetLufs) || targetLufs < -24 || targetLufs > -6) {
      throw new Error("get_mix_plan.targetLufs 必须在 -24 到 -6 之间");
    }
  }
  if (name === "get_mix_plan_options" && args.targetLufs !== undefined) {
    const targetLufs = Number(args.targetLufs);
    if (!Number.isFinite(targetLufs) || targetLufs < -24 || targetLufs > -6) {
      throw new Error("get_mix_plan_options.targetLufs 必须在 -24 到 -6 之间");
    }
  }
  if (name === "apply_mix_plan" && (!args.plan || typeof args.plan !== "object")) {
    throw new Error("apply_mix_plan.plan 必须是结构化混音方案");
  }
  if (name === "generate_music" && String(args.prompt || "").length > 4000) {
    throw new Error("生成描述不能超过 4000 个字符");
  }
  if (name === "generate_music" && String(args.lyrics || "").length > 5000) {
    throw new Error("歌词不能超过 5000 个字符");
  }
  if (name === "generate_music" && String(args.style || "").length > 1000) {
    throw new Error("曲风描述不能超过 1000 个字符");
  }
  if (name === "generate_music" && args.customMode !== undefined && typeof args.customMode !== "boolean") {
    throw new Error("generate_music.customMode 必须是布尔值");
  }
  if (name === "generate_image" && !String(args.prompt || "").trim()) {
    throw new Error("generate_image.prompt 必填");
  }
  if (name === "generate_image" && String(args.prompt || "").length > 4000) {
    throw new Error("图片提示词不能超过 4000 个字符");
  }
  if (name === "generate_image" && args.size !== undefined && args.size !== "1024x1024") {
    throw new Error("generate_image.size 当前仅支持 1024x1024");
  }
  if (name === "generate_lrc" && !String(args.lyrics || "").trim()) {
    throw new Error("generate_lrc.lyrics 必填");
  }
  if (name === "generate_lrc" && String(args.lyrics || "").length > 24000) {
    throw new Error("歌词内容不能超过 24000 个字符");
  }
  if (name === "generate_lrc" && args.timingMode !== undefined && !["auto", "preserve"].includes(args.timingMode)) {
    throw new Error("generate_lrc.timingMode 只能是 auto 或 preserve");
  }
  if (name === "generate_lrc" && args.durationSeconds !== undefined) {
    const duration = Number(args.durationSeconds);
    if (!Number.isFinite(duration) || duration < 1 || duration > 3600) {
      throw new Error("generate_lrc.durationSeconds 必须在 1 到 3600 秒之间");
    }
  }
  if (name === "generate_lrc" && args.offsetMs !== undefined) {
    const offset = Number(args.offsetMs);
    if (!Number.isFinite(offset) || offset < -600000 || offset > 600000) {
      throw new Error("generate_lrc.offsetMs 必须在 -600000 到 600000 毫秒之间");
    }
  }
  if (name === "align_lrc" && !String(args.lyrics || "").trim()) {
    throw new Error("align_lrc.lyrics 必填");
  }
  if (name === "align_lrc" && String(args.lyrics || "").length > 24000) {
    throw new Error("歌词内容不能超过 24000 个字符");
  }
  if (name === "align_lrc" && !String(args.fileId || "").trim()) {
    throw new Error("align_lrc.fileId 必填，请先选中一条音频片段");
  }
  if (name === "align_lrc" && args.staPuncMode !== undefined && ![1, 2, 3].includes(Number(args.staPuncMode))) {
    throw new Error("align_lrc.staPuncMode 必须是 1、2 或 3");
  }
  if (name === "align_lrc" && args.offsetMs !== undefined) {
    const offset = Number(args.offsetMs);
    if (!Number.isFinite(offset) || offset < -600000 || offset > 600000) {
      throw new Error("align_lrc.offsetMs 必须在 -600000 到 600000 毫秒之间");
    }
  }
  if (args.sourceTrackIds !== undefined && (!Array.isArray(args.sourceTrackIds) || args.sourceTrackIds.length > 32)) {
    throw new Error("sourceTrackIds 最多支持 32 条音轨");
  }
  if (name === "repeat_clip" && (!Number.isInteger(Number(args.count)) || Number(args.count) < 2 || Number(args.count) > 128)) {
    throw new Error("repeat_clip.count 必须是 2 到 128 之间的整数");
  }
}

/** 执行 Agent tool，返回可读结果 */
export async function runTool(store, engine, name, args = {}, { signal = null, generationRequestId, onOperationCommitted, accompanimentDraft } = {}) {
  if (signal?.aborted) throw new DOMException("请求已取消", "AbortError");
  const assertCurrent = createAsyncEditGuard(store, { signal });
  // 命令层也做一次本地解析，保证测试、扩展入口和助手 UI 使用同一套单位与对象规则。
  args = resolveAgentToolArgs(store, name, args);
  validateAgentToolArgs(name, args);
  const risk = getAgentActionRisk(name, args);
  const onAssetsCommitted = files => reportOperation(store, onOperationCommitted, () => createAssetOperation(store, files));
  if (risk) {
    return {
      confirmationRequired: true,
      name,
      reason: risk.reason,
    };
  }
  switch (name) {
    case "edit_chord_track":
      return prepareChordTrackEdit(store, args, { signal }).publish();
    case "edit_song_section":
      return prepareSongSectionEdit(store, args, { signal }).publish();
    case "copy_chord_range":
      return prepareChordRangeCopy(store, args, { signal }).publish();
    case "create_accompaniment": {
      return publishAccompanimentDraft(store, args, accompanimentDraft || prepareAccompanimentDraft(store, args, { signal }), { signal });
    }
    case "get_project_state":
      return store.getPublicState();
    case "list_effect_plugins":
      return { plugins: listEffectPlugins() };
    case "generate_music": {
      const { generateMusicViaProxy } = await import("../generation/music.js");
      assertCurrent();
      const files = await generateMusicViaProxy(store, args, { signal, assertCurrent, requestId: generationRequestId, onAssetsCommitted });
      return {
        addedFiles: files.map((f) => ({ id: f.id, name: f.name })),
        tracks: files.map((f) => ({
          id: f.id,
          name: f.name,
          title: f.sunoTitle || f.name.replace(/\.mp3$/i, ""),
          lyrics: f.sunoLyrics || "",
          style: f.sunoStyle || "",
        })),
      };
    }
    case "generate_image": {
      const { generateImageViaProxy } = await import("../generation/images.js");
      assertCurrent();
      return generateImageViaProxy(args, { signal, assertCurrent });
    }
    case "generate_lrc": {
      const { generateLrcViaProxy } = await import("../generation/lyrics.js");
      assertCurrent();
      return generateLrcViaProxy(args, { signal, assertCurrent });
    }
    case "align_lrc": {
      const file = store.getFile(args.fileId);
      if (!file) throw new Error("音频素材不存在或已丢失，请重新导入后再打轴");
      const source = file.objectUrl;
      const assertFile = () => { assertCurrent(); if (store.getFile(file.id)?.objectUrl !== source) throw new Error("打轴期间源音频发生变化，旧结果未应用"); };
      const { alignLrcViaProxy } = await import("../generation/lyrics.js");
      assertFile();
      return alignLrcViaProxy({ ...args, audioFile: file }, { signal, assertCurrent: assertFile });
    }
    case "add_clip_to_track":
      return addClipToTrack(store, engine, args);
    case "add_clip_to_new_track":
      return addClipToNewTrack(store, engine, args);
    case "create_track":
      return createTrack(store, args.name);
    case "create_midi_track":
      return createMidiTrack(store, args.name);
    case "duplicate_track":
      return duplicateTrack(store, args);
    case "delete_track":
      return deleteTrack(store, args.trackId, { force: args.force === true });
    case "create_bus":
      return createBusTrack(store, args.name);
    case "create_return":
      return createReturnTrack(store, args.name, args.pluginId);
    case "delete_return":
      return deleteReturnTrack(store, args.returnId);
    case "trim_clip":
      trimClip(store, args);
      return { ok: true };
    case "split_clip":
      return splitClip(store, engine, args);
    case "move_clip":
      moveClip(store, args);
      return { ok: true };
    case "set_clip_fades":
      return setClipFades(store, args);
    case "stretch_clip":
      return stretchClip(store, args);
    case "analyze_clip_transients":
      return analyzeClipTransients(store, engine, { ...args, signal, onOperationCommitted });
    case "align_clip_transients":
      return alignClipTransients(store, engine, { ...args, signal, onOperationCommitted });
    case "crossfade_clips":
      return crossfadeClips(store, engine, args);
    case "repeat_clip":
      return repeatClip(store, engine, args);
    case "set_track_volume":
      setTrackVolume(store, args.trackId, args.volume);
      return { ok: true };
    case "set_track_pan":
      setTrackPan(store, args.trackId, args.pan);
      return { ok: true };
    case "batch_set_track_mix":
      return setTracksMixBatch(store, args);
    case "set_track_bus":
      return setTrackBus(store, args.trackId, args.busId);
    case "set_track_send_reverb":
      setTrackSendReverb(store, args.trackId, args.value);
      return { ok: true };
    case "set_track_send":
      return setTrackSend(store, args.trackId, args.returnId, args.value);
    case "set_track_sidechain":
      return setTrackSidechain(store, args);
    case "set_grid_division":
      return setGridDivision(store, args.division);
    case "set_loop":
      return setLoop(store, args);
    case "set_time_selection":
      return setTimeSelection(store, args);
    case "clear_time_selection":
      clearTimeSelection(store);
      return { ok: true };
    case "delete_time_selection":
      return deleteTimeSelection(store, engine, args);
    case "add_midi_note":
      return addMidiNote(store, args);
    case "quantize_midi_notes":
      return quantizeMidiNotes(store, args);
    case "transpose_midi_notes":
      return transposeMidiNotes(store, args);
    case "set_midi_velocity":
      return setMidiVelocity(store, args);
    case "transform_midi_notes":
      return transformMidiNotes(store, args);
    case "set_midi_instrument":
      return setMidiInstrument(store, args);
    case "set_midi_external_output":
      return setMidiExternalOutput(store, args);
    case "set_midi_voice":
      return setMidiVoice(store, args);
    case "clear_midi_notes_range":
      return clearMidiNotesInRange(store, args);
    case "begin_midi_take":
      return beginMidiTake(store, args);
    case "finish_midi_take":
      return finishMidiTake(store, args);
    case "set_midi_take_mode":
      return setMidiTakeMode(store, args);
    case "toggle_midi_take_mute":
      return toggleMidiTakeMute(store, args);
    case "rename_midi_take":
      return renameMidiTake(store, args);
    case "toggle_midi_take_hidden":
      return toggleMidiTakeHidden(store, args);
    case "set_midi_takes_hidden":
      return setMidiTakesHidden(store, args);
    case "delete_midi_take":
      return deleteMidiTake(store, args);
    case "merge_midi_takes":
      return mergeMidiTakes(store, args);
    case "set_master_volume":
      setMasterVolume(store, args.volume);
      return { ok: true };
    case "set_master_limiter":
      return setMasterLimiter(store, args);
    case "toggle_track_mute":
      return toggleTrackMute(store, args.trackId);
    case "toggle_track_solo":
      return toggleTrackSolo(store, args.trackId);
    case "delete_clip":
      deleteClip(store, args.clipId);
      return { ok: true };
    case "duplicate_selected_clip":
      return duplicateSelectedClip(store, engine);
    case "validate_export_readiness":
      return validateExportReadiness(store);
    case "analyze_mix":
      return analyzeMix(store);
    case "get_mix_plan":
      return buildMixPlan(store, args);
    case "get_mix_plan_options":
      return buildMixPlanOptions(store, args);
    case "analyze_audio_file":
      if (typeof engine?.analyzeAudioFile !== "function") throw new Error("当前播放引擎不支持本地音频分析");
      return engine.analyzeAudioFile(args.fileId);
    case "analyze_music_file":
      if (typeof engine?.analyzeMusicFile !== "function") throw new Error("当前播放引擎不支持本机音乐分析");
      return engine.analyzeMusicFile(args.fileId, { signal, onBeforeCommit: onOperationCommitted ? () => {
        const record = prepareFieldOperation(store, "analysis", [{ entity: "file", id: args.fileId, key: "musicAnalysis" }]);
        return () => reportOperation(store, onOperationCommitted, record);
      } : undefined });
    case "get_plugin_runtime_status":
      return getPluginRuntimeStatus(store, args);
    case "check_plugin_environment":
      return validateProjectEnvironment(store);
    case "rebind_plugin_instance":
      return rebindPluginInstance(store, args);
    case "get_agent_templates":
      return { templates: getAgentMixTemplates() };
    case "apply_mix_template":
      return applyMixTemplate(store, args);
    case "apply_mix_plan":
      return applyMixPlan(store, args);
    case "add_automation_point":
      return addAutomationPoint(store, args);
    case "clear_automation":
      return clearAutomation(store, args);
    case "add_effect":
      return addEffect(store, args.trackId, args.type);
    case "add_plugin_to_track":
      return addPluginToTrack(store, {
        trackId: args.trackId,
        pluginId: normalizePluginId(args.pluginId || args.type),
      });
    case "remove_effect":
      removeEffect(store, args.trackId, args.effectId);
      return { ok: true };
    case "move_effect":
      return moveEffect(store, args);
    case "copy_track_effects":
      return copyTrackEffects(store, args);
    case "set_plugin_param":
      return setPluginParam(store, args);
    case "toggle_plugin_bypass":
      return togglePluginBypass(store, args);
    case "render_clip_with_plugins":
      return renderClipWithPlugins(store, engine, { ...args, signal, onAssetsCommitted });
    case "set_bpm":
      return { bpm: setBpm(store, engine, args.bpm) };
    default:
      throw new Error(`未知工具: ${name}`);
  }
}
