import { uid } from '../foundation/id.js';
import { snapBeat } from './grid.js';
import { prepareMidiNoteTimeEdits, applyMidiRegionTimeEdits, includeMidiRegionBounds } from './midi-time-edits.js';
import { getMidiEditorNotes } from '../midi/editor-model.js';
import { getEffectDefinition, getInstrumentDefinition, normalizePluginId } from '../plugins/catalog.js';
import {
  createMidiRegion, getMidiRegion, getMidiRegionContent,
  getMidiEventsWithinRegions, midiContentBounds, moveMidiRegion as moveMidiRegionModel,
  normalizeMidiRegions, resizeMidiRegion as resizeMidiRegionModel,
} from '../midi/regions.js';

export function createMidiTrack(store, name, { emit = true } = {}) {
  const track = {
    id: uid("t"),
    kind: "midi",
    name: name || `MIDI ${store.project.tracks.length + 1}`,
    instrument: "synth",
    instrumentConfig: { type: "builtin-synth", name: "内置合成器", waveform: "triangle" },
    midiChannel: 0,
    midiProgram: null,
    midiBankMsb: null,
    midiBankLsb: null,
    selectedTakeId: null,
    takeMode: "merge",
    takes: [],
    externalAudioFileId: null,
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
    midiEvents: [],
    midiRegions: [],
    selectedMidiRegionId: null,
    midiEditorView: { beatWidth: 48, rowHeight: 20, colorMode: "pitch" },
    selectedMidiNoteIds: [],
    selectedMidiEventId: null,
    busId: null,
  };
  store.project.tracks.push(track);
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  if (emit) store.emit();
  return track;
}

export function addMidiNote(store, { trackId, pitch = 60, startBeat = 0, durationBeats = 0.5, velocity = 0.85, channel } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const nextStart = snapBeat(store, Math.max(0, Number(startBeat) || 0));
  const nextPitch = Math.max(0, Math.min(127, Math.round(Number(pitch) || 60)));
  const existing = track.midiNotes.find((note) => note.pitch === nextPitch && Math.abs(note.startBeat - nextStart) < 0.001);
  if (existing) {
    track.midiNotes = track.midiNotes.filter((note) => note.id !== existing.id);
    track.selectedMidiNoteIds = (track.selectedMidiNoteIds || []).filter((id) => id !== existing.id);
    store.emit();
    return { removed: true, note: existing };
  }
  const note = {
    id: uid("note"),
    pitch: nextPitch,
    startBeat: nextStart,
    durationBeats: Math.max(Number(store.project.gridDivision) || 0.25, Number(durationBeats) || 0.5),
    velocity: Math.max(0, Math.min(1, Number(velocity) || 0.85)),
    channel: Math.max(0, Math.min(15, Math.round(Number(channel ?? track.midiChannel) || 0))),
  };
  let region = getMidiRegion(track);
  track.midiNotes.push(note);
  if (!region) {
    region = createMidiRegion({
      name: track.name,
      startBeat: note.startBeat,
      durationBeats: Math.max(4, note.durationBeats),
    });
    track.midiRegions = [region];
    track.selectedMidiRegionId = region.id;
  }
  region.noteIds = [...new Set([...region.noteIds, note.id])];
  includeMidiRegionBounds(region, note.startBeat, note.startBeat + note.durationBeats);
  track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  track.selectedMidiNoteIds = [note.id];
  store.emit();
  return note;
}

function requireMidiTrack(store, trackId) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  if (!Array.isArray(track.selectedMidiNoteIds)) track.selectedMidiNoteIds = [];
  return track;
}

export function selectMidiNotes(store, { trackId, noteIds = [], additive = false, toggle = false } = {}) {
  const track = requireMidiTrack(store, trackId);
  const valid = new Set((track.midiNotes || []).map((note) => note.id));
  const nextIds = (Array.isArray(noteIds) ? noteIds : [noteIds]).filter((id) => valid.has(id));
  const selected = new Set(additive ? track.selectedMidiNoteIds : []);
  for (const id of nextIds) {
    if (toggle && selected.has(id)) selected.delete(id);
    else selected.add(id);
  }
  track.selectedMidiNoteIds = [...selected];
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit({ history: false });
  return [...track.selectedMidiNoteIds];
}

export function selectMidiNotesInRange(store, { trackId, startBeat = 0, endBeat = Infinity, minPitch = 0, maxPitch = 127, additive = false } = {}) {
  const track = requireMidiTrack(store, trackId);
  const start = Math.max(0, Math.min(Number(startBeat) || 0, Number(endBeat) || 0));
  const end = Math.max(start, Math.max(Number(startBeat) || 0, Number(endBeat) || 0));
  const low = Math.max(0, Math.min(127, Math.min(Number(minPitch) || 0, Number(maxPitch) || 0)));
  const high = Math.max(low, Math.min(127, Math.max(Number(minPitch) || 0, Number(maxPitch) || 0)));
  const ids = (track.midiNotes || [])
    .filter((note) => note.startBeat < end && note.startBeat + note.durationBeats > start && note.pitch >= low && note.pitch <= high)
    .map((note) => note.id);
  return selectMidiNotes(store, { trackId, noteIds: ids, additive });
}

export function updateMidiNotes(store, { trackId, noteIds, deltaBeat = 0, deltaPitch = 0, durationBeats, velocity, startBeat, pitch, history = true } = {}) {
  const track = store.project.tracks.find(item => item.id === trackId && item.kind === "midi");
  if (!track) throw new Error("请选择 MIDI 音轨");
  const ids = new Set(Array.isArray(noteIds) && noteIds.length ? noteIds : track.selectedMidiNoteIds || []);
  const notes = (track.midiNotes || []).filter((note) => ids.has(note.id));
  if (!notes.length) return { trackId, changed: 0 };
  const minStart = Math.min(...notes.map((note) => note.startBeat));
  const minPitch = Math.min(...notes.map((note) => note.pitch));
  const beatShift = Number.isFinite(Number(startBeat))
    ? snapBeat(store, Math.max(0, Number(startBeat))) - minStart
    : Number(deltaBeat) || 0;
  const pitchShift = Number.isFinite(Number(pitch)) ? Math.round(Number(pitch)) - minPitch : Math.round(Number(deltaPitch) || 0);
  const movesTime = Number.isFinite(Number(startBeat)) || beatShift !== 0;
  const changes = notes.map(note => {
    const after = { ...note, startBeat: movesTime ? snapBeat(store, Math.max(0, note.startBeat + beatShift)) : note.startBeat, pitch: Math.max(0, Math.min(127, note.pitch + pitchShift)) };
    if (Number.isFinite(Number(durationBeats))) after.durationBeats = Math.max(0.0625, Number(durationBeats));
    if (Number.isFinite(Number(velocity))) after.velocity = Math.max(0.02, Math.min(1, Number(velocity)));
    return { id: note.id, before: note, after };
  });
  const regionChanges = prepareMidiNoteTimeEdits(track, changes);
  for (const change of changes) Object.assign(change.before, change.after);
  applyMidiRegionTimeEdits(track, regionChanges);
  track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  store.emit({ history });
  return { trackId, changed: notes.length, noteIds: notes.map((note) => note.id) };
}

export function resizeMidiNotes(store, { trackId, noteIds, deltaBeats = 0, durationBeats, history = true } = {}) {
  const track = store.project.tracks.find(item => item.id === trackId && item.kind === "midi");
  if (!track) throw new Error("请选择 MIDI 音轨");
  const ids = new Set(Array.isArray(noteIds) && noteIds.length ? noteIds : track.selectedMidiNoteIds || []);
  const changes = [];
  for (const note of track.midiNotes || []) {
    if (!ids.has(note.id)) continue;
    const next = Number.isFinite(Number(durationBeats)) ? Number(durationBeats) : note.durationBeats + (Number(deltaBeats) || 0);
    const after = { ...note, durationBeats: Math.max(0.0625, snapBeat(store, Math.max(0.0625, next)) || 0.0625) };
    changes.push({ id: note.id, before: note, after });
  }
  const regionChanges = prepareMidiNoteTimeEdits(track, changes);
  for (const change of changes) Object.assign(change.before, change.after);
  applyMidiRegionTimeEdits(track, regionChanges);
  const changed = changes.length;
  if (changed) store.emit({ history });
  return { trackId, changed };
}

export function deleteSelectedMidiNotes(store, { trackId } = {}) {
  const track = requireMidiTrack(store, trackId);
  const ids = new Set(track.selectedMidiNoteIds);
  const before = track.midiNotes.length;
  track.midiNotes = track.midiNotes.filter((note) => !ids.has(note.id));
  for (const region of normalizeMidiRegions(track)) region.noteIds = region.noteIds.filter((id) => !ids.has(id));
  track.selectedMidiNoteIds = [];
  const deleted = before - track.midiNotes.length;
  if (deleted) store.emit();
  return { trackId, deleted };
}

export function copySelectedMidiNotes(store, { trackId } = {}) {
  const track = requireMidiTrack(store, trackId);
  const ids = new Set(track.selectedMidiNoteIds);
  const notes = track.midiNotes.filter((note) => ids.has(note.id));
  if (!notes.length) return null;
  const anchorBeat = Math.min(...notes.map((note) => note.startBeat));
  return { notes: structuredClone(notes), anchorBeat };
}

export function pasteMidiNotes(store, { trackId, clipboard, atBeat } = {}) {
  const track = requireMidiTrack(store, trackId);
  if (!clipboard?.notes?.length) return { trackId, pasted: 0, noteIds: [] };
  const destination = Number.isFinite(Number(atBeat)) ? Math.max(0, Number(atBeat)) : clipboard.anchorBeat + (Number(store.project.gridDivision) || 0.25);
  const offset = destination - clipboard.anchorBeat;
  const notes = clipboard.notes.map((source) => ({
    ...structuredClone(source),
    id: uid("note"),
    startBeat: snapBeat(store, Math.max(0, source.startBeat + offset)),
  }));
  let region = getMidiRegion(track);
  track.midiNotes.push(...notes);
  if (!region) {
    const bounds = midiContentBounds(notes, []);
    region = createMidiRegion({ name: track.name, startBeat: bounds.startBeat, durationBeats: Math.max(4, bounds.endBeat - bounds.startBeat) });
    track.midiRegions = [region];
    track.selectedMidiRegionId = region.id;
  }
  region.noteIds = [...new Set([...region.noteIds, ...notes.map(note => note.id)])];
  const pastedEnd = Math.max(...notes.map((note) => note.startBeat + note.durationBeats));
  includeMidiRegionBounds(region, Math.min(...notes.map((note) => note.startBeat)), pastedEnd);
  track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  track.selectedMidiNoteIds = notes.map((note) => note.id);
  store.emit();
  return { trackId, pasted: notes.length, noteIds: [...track.selectedMidiNoteIds] };
}

export function setMidiEvent(store, { trackId, eventId = null, type = "cc", beat = 0, channel, controller = 1, value = 0, history = true } = {}) {
  const track = requireMidiTrack(store, trackId);
  if (!Array.isArray(track.midiEvents)) track.midiEvents = [];
  const allowed = new Set(["cc", "pitch-bend", "channel-pressure", "poly-aftertouch", "program-change"]);
  const nextType = allowed.has(type) ? type : "cc";
  const ownerId = eventId ? track.midiRegions?.find(region => region.eventIds?.includes(eventId))?.id : null;
  let region = getMidiRegion(track, ownerId);
  let event = eventId ? track.midiEvents.find((item) => item.id === eventId) : null;
  if (!event) {
    event = { id: uid("midi-event") };
    track.midiEvents.push(event);
  }
  Object.assign(event, {
    type: nextType,
    beat: snapBeat(store, Math.max(0, Number(beat) || 0)),
    channel: Math.max(0, Math.min(15, Math.round(Number(channel ?? track.midiChannel) || 0))),
    controller: nextType === "cc" ? Math.max(0, Math.min(127, Math.round(Number(controller) || 0))) : undefined,
    value: nextType === "pitch-bend"
      ? Math.max(-8192, Math.min(8191, Math.round(Number(value) || 0)))
      : Math.max(0, Math.min(127, Math.round(Number(value) || 0))),
  });
  track.midiEvents.sort((a, b) => a.beat - b.beat);
  if (!region) {
    region = createMidiRegion({ name: track.name, startBeat: event.beat, durationBeats: 4 });
    track.midiRegions = [region];
    track.selectedMidiRegionId = region.id;
  }
  region.eventIds = [...new Set([...region.eventIds, event.id])];
  includeMidiRegionBounds(region, event.beat, event.beat + 0.0625);
  track.selectedMidiEventId = event.id;
  store.emit({ history });
  return structuredClone(event);
}

export function deleteMidiEvent(store, { trackId, eventId } = {}) {
  const track = requireMidiTrack(store, trackId);
  const before = (track.midiEvents || []).length;
  track.midiEvents = (track.midiEvents || []).filter((event) => event.id !== eventId);
  for (const region of normalizeMidiRegions(track)) region.eventIds = region.eventIds.filter((id) => id !== eventId);
  if (track.selectedMidiEventId === eventId) track.selectedMidiEventId = null;
  const deleted = before - track.midiEvents.length;
  if (deleted) store.emit();
  return { trackId, eventId, deleted };
}

export function beginMidiTake(store, { trackId, startBeat = 0, endBeat = Infinity } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  if (!Array.isArray(track.takes)) track.takes = [];
  for (const take of track.takes) take.active = false;
  const id = uid("take");
  const take = {
    id,
    name: `Take ${track.takes.length + 1}`,
    startBeat: Math.max(0, Number(startBeat) || 0),
    endBeat: Number.isFinite(Number(endBeat)) ? Math.max(0, Number(endBeat)) : 0,
    active: true,
    muted: false,
    hidden: false,
    mergedFrom: [],
  };
  track.takes.push(take);
  track.selectedTakeId = id;
  store.project.selectedTrackId = track.id;
  store.emit();
  return structuredClone(take);
}

export function finishMidiTake(store, { trackId, takeId, endBeat } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  const take = track?.takes?.find((item) => item.id === takeId);
  if (!track || track.kind !== "midi" || !take) return null;
  take.endBeat = Math.max(take.startBeat, Number(endBeat) || take.endBeat || take.startBeat);
  take.active = false;
  track.selectedTakeId = take.id;
  store.emit();
  return structuredClone(take);
}

export function setMidiTakeMode(store, { trackId, mode = "merge" } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  track.takeMode = ["merge", "replace", "loop"].includes(mode) ? mode : "merge";
  store.emit();
  return track.takeMode;
}

export function renameMidiTake(store, { trackId, takeId, name } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  const take = track?.takes?.find((item) => item.id === takeId);
  if (!track || track.kind !== "midi" || !take) throw new Error("Take 不存在");
  take.name = String(name || "未命名 Take").trim().slice(0, 64) || "未命名 Take";
  store.emit();
  return structuredClone(take);
}

export function toggleMidiTakeHidden(store, { trackId, takeId } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  const take = track?.takes?.find((item) => item.id === takeId);
  if (!track || track.kind !== "midi" || !take) throw new Error("Take 不存在");
  take.hidden = !take.hidden;
  const visibleIds = new Set(getMidiEditorNotes(track).map(note => note.id));
  track.selectedMidiNoteIds = (track.selectedMidiNoteIds || []).filter(id => visibleIds.has(id));
  store.emit();
  return { takeId, hidden: take.hidden };
}

export function setMidiTakesHidden(store, { trackId, takeIds = [], hidden = true } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const ids = new Set(Array.isArray(takeIds) ? takeIds : []);
  let changed = 0;
  for (const take of track.takes || []) {
    if (!ids.has(take.id) || take.hidden === Boolean(hidden)) continue;
    take.hidden = Boolean(hidden);
    changed++;
  }
  if (changed) {
    const visibleIds = new Set(getMidiEditorNotes(track).map(note => note.id));
    track.selectedMidiNoteIds = (track.selectedMidiNoteIds || []).filter(id => visibleIds.has(id));
    store.emit();
  }
  return { trackId, hidden: Boolean(hidden), changed };
}

export function deleteMidiTake(store, { trackId, takeId } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const take = track.takes?.find((item) => item.id === takeId);
  if (!take) throw new Error("Take 不存在");
  track.takes = track.takes.filter((item) => item.id !== takeId);
  track.midiNotes = track.midiNotes.filter((note) => note.takeId !== takeId);
  if (track.selectedTakeId === takeId) track.selectedTakeId = track.takes.find((item) => !item.hidden)?.id || null;
  store.emit();
  return { takeId, deleted: true };
}

export function toggleMidiTakeMute(store, { trackId, takeId } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  const take = track?.takes?.find((item) => item.id === takeId);
  if (!track || track.kind !== "midi" || !take) throw new Error("Take 不存在");
  take.muted = !take.muted;
  store.emit();
  return { takeId, muted: take.muted };
}

export function mergeMidiTakes(store, { trackId, takeIds, name = "合并 Take" } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const ids = new Set(Array.isArray(takeIds) && takeIds.length ? takeIds : track.takes.map((take) => take.id));
  const sourceTakes = track.takes.filter((take) => ids.has(take.id));
  if (sourceTakes.length < 2) throw new Error("至少需要两个 Take 才能合并");
  const nextTakeId = uid("take");
  const nextTake = {
    id: nextTakeId,
    name,
    startBeat: Math.min(...sourceTakes.map((take) => take.startBeat)),
    endBeat: Math.max(...sourceTakes.map((take) => take.endBeat)),
    active: false,
    muted: false,
    hidden: false,
    mergedFrom: sourceTakes.map((take) => take.id),
  };
  const sourceSet = new Set(sourceTakes.map((take) => take.id));
  const mergedNotes = track.midiNotes
    .filter((note) => sourceSet.has(note.takeId))
    .map((note) => ({ ...note, id: uid("note"), takeId: nextTakeId }));
  track.midiNotes = track.midiNotes.concat(mergedNotes)
    .sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  for (const take of sourceTakes) take.hidden = true;
  track.takes.push(nextTake);
  track.selectedTakeId = nextTakeId;
  store.emit();
  return { take: structuredClone(nextTake), merged: sourceTakes.length, notes: mergedNotes.length };
}

export function recordMidiNote(store, { trackId, pitch = 60, startBeat = 0, durationBeats = 0.25, velocity = 0.85, takeId = null } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const note = {
    id: uid("note"),
    pitch: Math.max(0, Math.min(127, Math.round(Number(pitch) || 60))),
    startBeat: Math.max(0, Number(startBeat) || 0),
    durationBeats: Math.max(0.0625, Number(durationBeats) || 0.25),
    velocity: Math.max(0.02, Math.min(1, Number(velocity) || 0.85)),
    takeId: takeId || null,
  };
  let region = getMidiRegion(track);
  track.midiNotes.push(note);
  if (!region) {
    region = createMidiRegion({ name: track.name, startBeat: note.startBeat, durationBeats: Math.max(4, note.durationBeats) });
    track.midiRegions = [region];
    track.selectedMidiRegionId = region.id;
  }
  region.noteIds = [...new Set([...region.noteIds, note.id])];
  includeMidiRegionBounds(region, note.startBeat, note.startBeat + note.durationBeats);
  track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit();
  return note;
}

export function quantizeMidiNotes(store, { trackId, division, strength = 1, noteIds } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const grid = Math.max(0.0625, Number(division) || Number(store.project.gridDivision) || 0.25);
  const amount = Math.max(0, Math.min(1, Number(strength) || 0));
  const ids = new Set(Array.isArray(noteIds) && noteIds.length ? noteIds : track.selectedMidiNoteIds || []);
  const useSelection = ids.size > 0;
  const changes = [];
  for (const note of track.midiNotes || []) {
    if (useSelection && !ids.has(note.id)) continue;
    const snapped = Math.round(note.startBeat / grid) * grid;
    changes.push({ id: note.id, before: note, after: { ...note, startBeat: Math.max(0, note.startBeat + (snapped - note.startBeat) * amount) } });
  }
  const regionChanges = prepareMidiNoteTimeEdits(track, changes);
  for (const change of changes) Object.assign(change.before, change.after);
  applyMidiRegionTimeEdits(track, regionChanges);
  const count = changes.length;
  track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  store.emit();
  return { trackId, division: grid, strength: amount, count };
}

export function transposeMidiNotes(store, { trackId, semitones = 0, startBeat = 0, endBeat = Infinity } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const shift = Math.max(-48, Math.min(48, Math.round(Number(semitones) || 0)));
  const start = Math.max(0, Number(startBeat) || 0);
  const end = Number.isFinite(Number(endBeat)) ? Math.max(start, Number(endBeat)) : Infinity;
  const ids = new Set(track.selectedMidiNoteIds || []);
  const useSelection = ids.size > 0;
  let changed = 0;
  for (const note of track.midiNotes || []) {
    if ((useSelection && !ids.has(note.id)) || note.startBeat < start || note.startBeat >= end || !shift) continue;
    const nextPitch = Math.max(0, Math.min(127, note.pitch + shift));
    if (nextPitch === note.pitch) continue;
    note.pitch = nextPitch;
    changed++;
  }
  if (changed) {
    track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
    store.emit();
  }
  return { trackId, semitones: shift, startBeat: start, endBeat: end, changed };
}

export function setMidiVelocity(store, { trackId, velocity = 0.85, startBeat = 0, endBeat = Infinity } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const value = Math.max(0.02, Math.min(1, Number(velocity) || 0.85));
  const start = Math.max(0, Number(startBeat) || 0);
  const end = Number.isFinite(Number(endBeat)) ? Math.max(start, Number(endBeat)) : Infinity;
  const ids = new Set(track.selectedMidiNoteIds || []);
  const useSelection = ids.size > 0;
  let changed = 0;
  for (const note of track.midiNotes || []) {
    if ((useSelection && !ids.has(note.id)) || note.startBeat < start || note.startBeat >= end || Math.abs(Number(note.velocity) - value) < 0.0001) continue;
    note.velocity = value;
    changed++;
  }
  if (changed) store.emit();
  return { trackId, velocity: value, startBeat: start, endBeat: end, changed };
}

export function adjustMidiVelocities(store, { trackId, noteIds, delta = 0 } = {}) {
  const track = requireMidiTrack(store, trackId);
  const ids = new Set(Array.isArray(noteIds) && noteIds.length ? noteIds : track.selectedMidiNoteIds || []);
  const amount = Number(delta) || 0;
  let changed = 0;
  for (const note of track.midiNotes || []) {
    if (!ids.has(note.id)) continue;
    const next = Math.max(0.02, Math.min(1, Number(note.velocity) + amount));
    if (Math.abs(next - Number(note.velocity)) < 0.0001) continue;
    note.velocity = next;
    changed++;
  }
  if (changed) store.emit();
  return { trackId, delta: amount, changed };
}

// 将常见的 MIDI 编曲变换收敛到一个可组合的命令，避免助手只能执行单一固定动作。
export function previewMidiTransform(store, {
  trackId,
  scope = "track",
  noteIds,
  startBeat = 0,
  endBeat = Infinity,
  transposeSemitones,
  moveBeats,
  timingScale,
  anchorBeat,
  durationScale,
  velocityScale,
  velocityDelta,
  velocityValue,
} = {}) {
  const track = store.project.tracks.find(item => item.id === trackId && item.kind === "midi");
  if (!track) throw new Error("请选择 MIDI 音轨");
  if (track.freezeState?.status === "frozen") throw new Error("请先解冻 MIDI 音轨再编辑音符");
  if (!["track", "selection"].includes(scope)) throw new Error("MIDI 编辑范围必须是 track 或 selection");
  const numeric = (value, key, min, max) => {
    if (!["number", "string"].includes(typeof value) || String(value).trim() === "" || !Number.isFinite(Number(value)) || Number(value) < min || Number(value) > max) throw new Error(`MIDI ${key} 必须在 ${min} 到 ${max} 之间`);
    return Number(value);
  };
  const start = numeric(startBeat, "起始拍", 0, 1e9);
  const end = endBeat === Infinity ? Infinity : numeric(endBeat, "结束拍", 0, 1e9);
  if (end <= start) throw new Error("MIDI 结束拍必须大于起始拍");
  if (noteIds !== undefined && (!Array.isArray(noteIds) || !noteIds.length || noteIds.some(id => typeof id !== "string" || !id.trim()))) throw new Error("明确的 MIDI 音符列表不能为空，且必须包含有效 ID");
  const explicitIds = noteIds || [];
  const selectedIds = explicitIds.length ? explicitIds : (track.selectedMidiNoteIds || []);
  const ids = new Set(selectedIds);
  const useSelection = scope === "selection" || explicitIds.length > 0;
  if (useSelection && ids.size === 0) throw new Error("当前没有选中的 MIDI 音符");
  const validIds = new Set((track.midiNotes || []).map(note => note.id));
  if (useSelection && [...ids].some(id => !validIds.has(id))) throw new Error("选中的 MIDI 音符已变化，请重新选择");

  const optional = (value, key, min, max) => value === undefined ? null : numeric(value, key, min, max);
  const semitones = optional(transposeSemitones, "移调", -48, 48);
  if (semitones !== null && !Number.isInteger(semitones)) throw new Error("MIDI 移调必须是整数半音");
  const offset = optional(moveBeats, "移动拍数", -1024, 1024);
  const timeFactor = optional(timingScale, "时间比例", 0.1, 8);
  const durationFactor = optional(durationScale, "时值比例", 0.1, 8);
  const velocityFactor = optional(velocityScale, "力度比例", 0.01, 4);
  const velocityOffset = optional(velocityDelta, "力度增量", -1, 1);
  const fixedVelocity = optional(velocityValue, "固定力度", 0.02, 1);
  const timeAnchor = anchorBeat === undefined ? start : numeric(anchorBeat, "时间锚点", 0, 1e9);
  if ([semitones, offset, timeFactor, durationFactor, velocityFactor, velocityOffset, fixedVelocity].every(value => value === null)) throw new Error("MIDI 变换至少需要一个修改参数");
  const changes = [], targets = [];

  for (const note of track.midiNotes || []) {
    if ((useSelection && !ids.has(String(note.id))) || note.startBeat < start || note.startBeat >= end) continue;
    targets.push(note.id);
    const previous = {
      pitch: Number(note.pitch),
      startBeat: Number(note.startBeat),
      durationBeats: Number(note.durationBeats),
      velocity: Number(note.velocity),
    };
    if (Object.values(previous).some(value => !Number.isFinite(value))) throw new Error("MIDI 音符包含无效数值，未执行部分修改");
    const current = { ...previous };
    if (semitones !== null) current.pitch = Math.max(0, Math.min(127, previous.pitch + semitones));
    if (timeFactor !== null) current.startBeat = Math.max(0, timeAnchor + (previous.startBeat - timeAnchor) * timeFactor);
    if (offset !== null) current.startBeat = Math.max(0, current.startBeat + offset);
    if (durationFactor !== null) current.durationBeats = Math.max(1 / 64, previous.durationBeats * durationFactor);
    let nextVelocity = previous.velocity;
    if (velocityFactor !== null) nextVelocity *= velocityFactor;
    if (velocityOffset !== null) nextVelocity += velocityOffset;
    if (fixedVelocity !== null) nextVelocity = fixedVelocity;
    if (velocityFactor !== null || velocityOffset !== null || fixedVelocity !== null) {
      current.velocity = Math.max(1 / 127, Math.min(1, Math.round(nextVelocity * 127) / 127));
    }
    if (JSON.stringify(previous) === JSON.stringify(current)) continue;
    changes.push({ id: note.id, before: previous, after: current });
  }
  const regionChanges = prepareMidiNoteTimeEdits(track, changes);
  return { trackId, scope: useSelection ? "selection" : "track", startBeat: start, endBeat: end, noteIds: targets, total: targets.length, changed: changes.length, changes, regionChanges };
}

export function transformMidiNotes(store, args = {}) {
  const preview = previewMidiTransform(store, args);
  const track = store.project.tracks.find(item => item.id === preview.trackId);
  if (preview.changed) {
    const changes = new Map(preview.changes.map(change => [change.id, change.after]));
    for (const note of track.midiNotes) if (changes.has(note.id)) Object.assign(note, changes.get(note.id));
    applyMidiRegionTimeEdits(track, preview.regionChanges);
    track.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
    store.emit();
  }
  const { changes, noteIds, ...result } = preview;
  return { ...result, samples: changes.slice(0, 3).map(({ before, after }) => ({ before, after })) };
}

export function setMidiInstrument(store, { trackId, type = "builtin-synth", waveform = "triangle", outputId = "", outputName = "", pluginId = "" } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const allowed = new Set(["sine", "triangle", "square", "sawtooth"]);
  const nextWaveform = allowed.has(waveform) ? waveform : "triangle";
  const external = type === "external-midi";
  const piano = type === "builtin-piano";
  const drums = type === "builtin-drums";
  const nativeAu = type === "native-au-instrument";
  const definition = nativeAu ? getInstrumentDefinition(pluginId) : null;
  if (nativeAu && !definition) throw new Error("AU 音源不存在，请先刷新本机插件");
  track.instrument = external ? "external-midi" : nativeAu ? pluginId : drums ? "drums" : piano ? "piano" : "synth";
  const baseConfig = {
    type: external ? "external-midi" : nativeAu ? "native-au-instrument" : drums ? "builtin-drums" : piano ? "builtin-piano" : "builtin-synth",
    name: external ? "外部 MIDI 音源" : nativeAu ? definition.name : drums ? "内置电子鼓" : piano ? "内置钢琴 · Salamander" : "内置合成器",
    ...(piano ? { preset: "salamander" } : {}),
    waveform: nextWaveform,
    outputId: external ? String(outputId || "") : "",
    outputName: external ? String(outputName || "") : "",
  };
  track.instrumentConfig = nativeAu ? {
    ...baseConfig,
    pluginId: nativeAu ? definition.id : "",
    provider: nativeAu ? definition.provider : "",
    format: nativeAu ? definition.format : "",
    componentType: nativeAu ? definition.componentType : "",
    componentSubType: nativeAu ? definition.componentSubType : "",
    componentManufacturer: nativeAu ? definition.componentManufacturer : "",
    guiAvailable: nativeAu && Boolean(definition.guiAvailable),
    audioReady: !nativeAu || definition.audioReady !== false,
    params: nativeAu
      ? Object.fromEntries((definition.params || []).map((param) => [param.id, param.value]))
      : {},
  } : baseConfig;
  store.project.selectedTrackId = track.id;
  store.emit();
  return structuredClone(track.instrumentConfig);
}

export function setMidiExternalOutput(store, { trackId, outputId = "", outputName = "" } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  if (track.instrumentConfig?.type !== "external-midi") return structuredClone(track.instrumentConfig);
  track.instrumentConfig.outputId = String(outputId || "");
  track.instrumentConfig.outputName = String(outputName || "");
  store.emit();
  return structuredClone(track.instrumentConfig);
}

export function setMidiVoice(store, { trackId, channel, program, bankMsb, bankLsb } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  if (channel !== undefined && channel !== "") track.midiChannel = Math.max(0, Math.min(15, Math.round(Number(channel) || 0)));
  if (program === null || program === "") track.midiProgram = null;
  else if (program !== undefined) track.midiProgram = Math.max(0, Math.min(127, Math.round(Number(program) || 0)));
  const optionalBank = (value, fallback) => {
    if (value === null || value === "") return null;
    if (value === undefined) return fallback;
    return Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
  };
  track.midiBankMsb = optionalBank(bankMsb, track.midiBankMsb ?? null);
  track.midiBankLsb = optionalBank(bankLsb, track.midiBankLsb ?? null);
  store.project.selectedTrackId = track.id;
  store.emit();
  return {
    channel: track.midiChannel,
    program: track.midiProgram,
    bankMsb: track.midiBankMsb,
    bankLsb: track.midiBankLsb,
  };
}

export function clearMidiNotes(store, trackId) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const cleared = track.midiNotes.length;
  track.midiNotes = [];
  track.selectedMidiNoteIds = [];
  for (const region of normalizeMidiRegions(track)) region.noteIds = [];
  store.emit();
  return { cleared };
}

export function selectMidiRegion(store, { trackId, regionId } = {}) {
  const track = requireMidiTrack(store, trackId);
  const region = normalizeMidiRegions(track).find((item) => item.id === regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  track.selectedMidiRegionId = region.id;
  track.selectedMidiNoteIds = [];
  track.selectedMidiEventId = null;
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit({ history: false });
  return region;
}

export function moveMidiRegion(store, { trackId, regionId, startBeat } = {}) {
  const track = requireMidiTrack(store, trackId);
  const result = moveMidiRegionModel(track, regionId, snapBeat(store, startBeat));
  store.project.selectedTrackId = track.id;
  track.selectedMidiRegionId = regionId;
  store.emit();
  return result;
}

export function moveMidiRegionToTrack(store, { trackId, targetTrackId, regionId, startBeat } = {}) {
  const source = requireMidiTrack(store, trackId);
  const target = requireMidiTrack(store, targetTrackId);
  if (source.id === target.id) return moveMidiRegion(store, { trackId, regionId, startBeat });
  const region = normalizeMidiRegions(source).find((item) => item.id === regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  const noteIds = new Set(region.noteIds || []);
  const eventIds = new Set(region.eventIds || []);
  const moved = moveMidiRegionModel(source, regionId, snapBeat(store, startBeat));
  const notes = source.midiNotes.filter((note) => noteIds.has(note.id));
  const events = source.midiEvents.filter((event) => eventIds.has(event.id));
  source.midiNotes = source.midiNotes.filter((note) => !noteIds.has(note.id));
  source.midiEvents = source.midiEvents.filter((event) => !eventIds.has(event.id));
  source.midiRegions = source.midiRegions.filter((item) => item.id !== regionId);
  source.selectedMidiRegionId = source.midiRegions[0]?.id || null;
  source.selectedMidiNoteIds = [];
  target.midiNotes.push(...notes);
  target.midiEvents.push(...events);
  target.midiRegions = [...(target.midiRegions || []), moved.region];
  target.selectedMidiRegionId = moved.region.id;
  target.selectedMidiNoteIds = [];
  target.midiNotes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  target.midiEvents.sort((a, b) => a.beat - b.beat);
  store.project.selectedTrackId = target.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit();
  return { region: moved.region, sourceTrackId: source.id, targetTrackId: target.id, notes: notes.length, events: events.length };
}

export function resizeMidiRegion(store, { trackId, regionId, durationBeats } = {}) {
  const track = requireMidiTrack(store, trackId);
  const region = resizeMidiRegionModel(track, regionId, snapBeat(store, durationBeats));
  store.emit();
  return region;
}

export function duplicateMidiRegion(store, { trackId, regionId, startBeat } = {}) {
  const track = requireMidiTrack(store, trackId);
  const { region, notes, events } = getMidiRegionContent(track, regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  const destination = snapBeat(store, Number.isFinite(Number(startBeat)) ? Number(startBeat) : region.startBeat + region.durationBeats);
  const deltaBeat = destination - region.startBeat;
  const noteIds = new Map();
  const eventIds = new Map();
  const copies = notes.map((note) => {
    const id = uid("note");
    noteIds.set(note.id, id);
    return { ...structuredClone(note), id, startBeat: Math.max(0, note.startBeat + deltaBeat) };
  });
  const eventCopies = events.map((event) => {
    const id = uid("midi-event");
    eventIds.set(event.id, id);
    return { ...structuredClone(event), id, beat: Math.max(0, event.beat + deltaBeat) };
  });
  const duplicate = createMidiRegion({
    ...structuredClone(region),
    id: uid("midi-region"),
    name: `${region.name} 副本`,
    startBeat: destination,
    noteIds: region.noteIds.map((id) => noteIds.get(id)).filter(Boolean),
    eventIds: region.eventIds.map((id) => eventIds.get(id)).filter(Boolean),
  });
  track.midiNotes.push(...copies);
  track.midiEvents.push(...eventCopies);
  track.midiRegions.push(duplicate);
  track.selectedMidiRegionId = duplicate.id;
  track.selectedMidiNoteIds = [];
  store.emit();
  return duplicate;
}

export function deleteMidiRegion(store, { trackId, regionId } = {}) {
  const track = requireMidiTrack(store, trackId);
  const region = normalizeMidiRegions(track).find((item) => item.id === regionId);
  if (!region) return { deleted: false };
  const noteIds = new Set(region.noteIds);
  const eventIds = new Set(region.eventIds);
  track.midiNotes = track.midiNotes.filter((note) => !noteIds.has(note.id));
  track.midiEvents = track.midiEvents.filter((event) => !eventIds.has(event.id));
  track.midiRegions = track.midiRegions.filter((item) => item.id !== region.id);
  track.selectedMidiRegionId = track.midiRegions[0]?.id || null;
  track.selectedMidiNoteIds = [];
  track.selectedMidiEventId = null;
  store.emit();
  return { deleted: true, regionId: region.id, notes: noteIds.size, events: eventIds.size };
}

export function createMidiRegionFromContent(store, { trackId, name } = {}) {
  const track = requireMidiTrack(store, trackId);
  const assignedNotes = new Set((track.midiRegions || []).flatMap((region) => region.noteIds || []));
  const assignedEvents = new Set((track.midiRegions || []).flatMap((region) => region.eventIds || []));
  const notes = track.midiNotes.filter((note) => !assignedNotes.has(note.id));
  const events = track.midiEvents.filter((event) => !assignedEvents.has(event.id));
  const bounds = midiContentBounds(notes, events);
  const region = createMidiRegion({
    name: name || track.name,
    startBeat: bounds.startBeat,
    durationBeats: Math.max(4, bounds.endBeat - bounds.startBeat),
    noteIds: notes.map((note) => note.id),
    eventIds: events.map((event) => event.id),
  });
  track.midiRegions = [...(track.midiRegions || []), region];
  track.selectedMidiRegionId = region.id;
  store.emit();
  return region;
}

export function clearMidiNotesInRange(store, { trackId, startBeat = 0, endBeat = Infinity } = {}) {
  const track = store.project.tracks.find((item) => item.id === trackId);
  if (!track || track.kind !== "midi") throw new Error("请选择 MIDI 音轨");
  const start = Math.max(0, Number(startBeat) || 0);
  const end = Number.isFinite(Number(endBeat)) ? Math.max(start, Number(endBeat)) : Infinity;
  const before = track.midiNotes.length;
  track.midiNotes = track.midiNotes.filter((note) => {
    const noteStart = Number(note.startBeat) || 0;
    const noteEnd = noteStart + Math.max(0.0625, Number(note.durationBeats) || 0.25);
    return noteEnd <= start || noteStart >= end;
  });
  const cleared = before - track.midiNotes.length;
  if (cleared) store.emit();
  return { trackId, startBeat: start, endBeat: end, cleared };
}
