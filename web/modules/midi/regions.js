const DEFAULT_REGION_BEATS = 4;

function regionId() {
  return `midi-region_${Math.random().toString(36).slice(2, 9)}`;
}

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

export function midiContentBounds(notes = [], events = []) {
  const starts = [
    ...notes.map((note) => finite(note.startBeat)),
    ...events.map((event) => finite(event.beat)),
  ];
  const ends = [
    ...notes.map((note) => finite(note.startBeat) + Math.max(0.0625, finite(note.durationBeats, 0.25))),
    ...events.map((event) => finite(event.beat)),
  ];
  if (!starts.length) return { startBeat: 0, endBeat: DEFAULT_REGION_BEATS };
  const startBeat = Math.max(0, Math.min(...starts));
  return {
    startBeat,
    endBeat: Math.max(startBeat + 0.0625, Math.max(...ends)),
  };
}

export function createMidiRegion({
  id = regionId(),
  name = "MIDI Region",
  startBeat = 0,
  durationBeats = DEFAULT_REGION_BEATS,
  noteIds = [],
  eventIds = [],
  colorMode = "pitch",
} = {}) {
  const start = Math.max(0, finite(startBeat));
  return {
    id: String(id),
    name: String(name || "MIDI Region").trim().slice(0, 96) || "MIDI Region",
    startBeat: start,
    durationBeats: Math.max(0.0625, finite(durationBeats, DEFAULT_REGION_BEATS)),
    noteIds: [...new Set(noteIds.map(String))],
    eventIds: [...new Set(eventIds.map(String))],
    colorMode: ["pitch", "track", "velocity", "channel"].includes(colorMode) ? colorMode : "pitch",
  };
}

export function normalizeMidiRegions(track) {
  if (!track || track.kind !== "midi") return [];
  const notes = Array.isArray(track.midiNotes) ? track.midiNotes : [];
  const events = Array.isArray(track.midiEvents) ? track.midiEvents : [];
  const noteById = new Map(notes.map((note) => [String(note.id), note]));
  const eventById = new Map(events.map((event) => [String(event.id), event]));
  let regions = Array.isArray(track.midiRegions)
    ? track.midiRegions.map((region) => Object.assign(region, createMidiRegion(region)))
    : [];

  if (!regions.length && (notes.length || events.length)) {
    const bounds = midiContentBounds(notes, events);
    regions = [createMidiRegion({
      name: track.name || "MIDI Region",
      startBeat: bounds.startBeat,
      durationBeats: Math.max(DEFAULT_REGION_BEATS, bounds.endBeat - bounds.startBeat),
      noteIds: notes.map((note) => note.id),
      eventIds: events.map((event) => event.id),
    })];
  }

  const assignedNotes = new Set();
  const assignedEvents = new Set();
  regions = regions.map((region) => {
    const normalized = Object.assign(region, createMidiRegion(region));
    normalized.noteIds = normalized.noteIds.filter((id) => noteById.has(id));
    normalized.eventIds = normalized.eventIds.filter((id) => eventById.has(id));
    normalized.noteIds.forEach((id) => assignedNotes.add(id));
    normalized.eventIds.forEach((id) => assignedEvents.add(id));
    return normalized;
  });

  const unassignedNotes = notes.filter((note) => !assignedNotes.has(String(note.id)));
  const unassignedEvents = events.filter((event) => !assignedEvents.has(String(event.id)));
  if (unassignedNotes.length || unassignedEvents.length) {
    const bounds = midiContentBounds(unassignedNotes, unassignedEvents);
    regions.push(createMidiRegion({
      name: regions.length ? `${track.name || "MIDI"} ${regions.length + 1}` : track.name,
      startBeat: bounds.startBeat,
      durationBeats: Math.max(DEFAULT_REGION_BEATS, bounds.endBeat - bounds.startBeat),
      noteIds: unassignedNotes.map((note) => note.id),
      eventIds: unassignedEvents.map((event) => event.id),
    }));
  }

  const validRegionIds = new Set(regions.map((region) => region.id));
  track.midiRegions = regions;
  track.selectedMidiRegionId = validRegionIds.has(track.selectedMidiRegionId)
    ? track.selectedMidiRegionId
    : regions[0]?.id || null;
  return regions;
}

export function getMidiRegion(track, regionId = null) {
  const regions = normalizeMidiRegions(track);
  const targetId = regionId || track?.selectedMidiRegionId || regions[0]?.id;
  return regions.find((region) => region.id === targetId) || null;
}

export function getMidiRegionContent(track, regionId = null) {
  const region = getMidiRegion(track, regionId);
  if (!region) return { region: null, notes: [], events: [] };
  const noteIds = new Set(region.noteIds);
  const eventIds = new Set(region.eventIds);
  return {
    region,
    notes: (track.midiNotes || []).filter((note) => noteIds.has(String(note.id))),
    events: (track.midiEvents || []).filter((event) => eventIds.has(String(event.id))),
  };
}

export function getMidiNotesWithinRegions(track) {
  const regions = normalizeMidiRegions(track);
  if (!regions.length) return Array.isArray(track?.midiNotes) ? track.midiNotes : [];
  const notes = new Map((track.midiNotes || []).map((note) => [String(note.id), note]));
  const playable = [];
  for (const region of regions) {
    const regionEnd = region.startBeat + region.durationBeats;
    for (const id of region.noteIds) {
      const note = notes.get(String(id));
      if (!note) continue;
      const start = Math.max(region.startBeat, finite(note.startBeat));
      const end = Math.min(regionEnd, finite(note.startBeat) + Math.max(0.0625, finite(note.durationBeats, 0.25)));
      if (end <= start) continue;
      playable.push({ ...note, startBeat: start, durationBeats: end - start });
    }
  }
  return playable.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
}

export function getMidiEventsWithinRegions(track) {
  const regions = normalizeMidiRegions(track);
  if (!regions.length) return Array.isArray(track?.midiEvents) ? track.midiEvents : [];
  const events = new Map((track.midiEvents || []).map((event) => [String(event.id), event]));
  return regions.flatMap((region) => region.eventIds
    .map((id) => events.get(String(id)))
    .filter((event) => {
      if (!event || finite(event.beat) < region.startBeat) return false;
      const end = region.startBeat + region.durationBeats;
      const beat = finite(event.beat);
      // A pedal release owned by this Region closes its voices at the boundary.
      const closingPedal = event.type === "cc" && Number(event.controller) === 64
        && Number(event.value) < 64 && Math.abs(beat - end) < 1e-9;
      return beat < end || closingPedal;
    }));
}

export function moveMidiRegion(track, regionId, startBeat) {
  const { region, notes, events } = getMidiRegionContent(track, regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  const nextStart = Math.max(0, finite(startBeat));
  const deltaBeat = nextStart - region.startBeat;
  region.startBeat = nextStart;
  for (const note of notes) note.startBeat = Math.max(0, finite(note.startBeat) + deltaBeat);
  for (const event of events) event.beat = Math.max(0, finite(event.beat) + deltaBeat);
  return { region, deltaBeat, notes: notes.length, events: events.length };
}

export function resizeMidiRegion(track, regionId, durationBeats) {
  const region = getMidiRegion(track, regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  region.durationBeats = Math.max(0.0625, finite(durationBeats, region.durationBeats));
  return region;
}

export function assignMidiContentToRegion(track, regionId, { noteIds = [], eventIds = [] } = {}) {
  const region = getMidiRegion(track, regionId);
  if (!region) throw new Error("MIDI Region 不存在");
  region.noteIds = [...new Set([...region.noteIds, ...noteIds.map(String)])];
  region.eventIds = [...new Set([...region.eventIds, ...eventIds.map(String)])];
  return region;
}
