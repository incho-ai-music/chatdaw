const EPSILON = 1e-9;

export function prepareMidiNoteTimeEdits(track, changes) {
  const temporal = changes.filter(({ before, after }) => Number(before.startBeat) !== Number(after.startBeat)
    || Number(before.durationBeats) !== Number(after.durationBeats));
  if (!temporal.length) return [];
  if (track.freezeState?.status === "frozen") throw new Error("请先解冻 MIDI 音轨再编辑音符");
  const regions = track.midiRegions || [];
  const owners = new Map();
  for (const region of regions) for (const id of region.noteIds || []) {
    const list = owners.get(String(id)) || [];
    list.push(region);
    owners.set(String(id), list);
  }
  const expansions = new Map();
  const reject = region => {
    const error = new Error(`音符时间编辑将影响 MIDI Region「${region?.name || region?.id || "未归属区域"}」的裁切内容、区域归属或相邻区域；请先检查归属并调整 Region 边界，或移动整个 Region。此次修改未执行。`);
    error.code = "midi-region-boundary";
    throw error;
  };
  for (const { id, before, after } of temporal) {
    const start = Number(after.startBeat), duration = Number(after.durationBeats);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || start < 0 || duration <= 0) throw new Error("MIDI 时间无效，未执行部分修改");
    const assigned = owners.get(String(id)) || [];
    if (regions.length && assigned.length !== 1) reject(assigned[0]);
    for (const region of assigned) {
      const left = Number(region.startBeat), right = left + Number(region.durationBeats);
      if (!Number.isFinite(left) || !Number.isFinite(right) || right <= left) reject(region);
      if (start >= left - EPSILON && start + duration <= right + EPSILON) continue;
      if (Number(before.startBeat) < left - EPSILON || Number(before.startBeat) + Number(before.durationBeats) > right + EPSILON) reject(region);
      const bounds = expansions.get(region.id) || { region, left, right };
      bounds.left = Math.min(bounds.left, start);
      bounds.right = Math.max(bounds.right, start + duration);
      expansions.set(region.id, bounds);
    }
  }
  const temporalIds = new Set(temporal.map(change => String(change.id)));
  for (const { region, left, right } of expansions.values()) {
    const oldLeft = Number(region.startBeat), oldRight = oldLeft + Number(region.durationBeats);
    const noteIds = new Set((region.noteIds || []).map(String));
    for (const note of track.midiNotes || []) {
      if (!noteIds.has(String(note.id)) || temporalIds.has(String(note.id))) continue;
      const start = Number(note.startBeat), end = start + Math.max(0.0625, Number(note.durationBeats));
      if ((start < oldLeft - EPSILON && end > left + EPSILON) || (end > oldRight + EPSILON && start < right - EPSILON)) reject(region);
    }
    const eventIds = new Set((region.eventIds || []).map(String));
    for (const event of track.midiEvents || []) {
      if (!eventIds.has(String(event.id))) continue;
      const beat = Number(event.beat);
      const closingPedal = event.type === "cc" && Number(event.controller) === 64 && Number(event.value) < 64 && Math.abs(beat - oldRight) < EPSILON;
      if (!closingPedal && beat >= left && beat < right && (beat < oldLeft || beat >= oldRight)) reject(region);
    }
    for (const other of regions) {
      if (other === region) continue;
      const bounds = expansions.get(other.id);
      const otherLeft = bounds?.left ?? Number(other.startBeat), otherRight = bounds?.right ?? Number(other.startBeat) + Number(other.durationBeats);
      const previousOverlap = Math.max(0, Math.min(oldRight, Number(other.startBeat) + Number(other.durationBeats)) - Math.max(oldLeft, Number(other.startBeat)));
      const nextOverlap = Math.max(0, Math.min(right, otherRight) - Math.max(left, otherLeft));
      if (nextOverlap > previousOverlap + EPSILON) reject(region);
    }
  }
  return [...expansions.values()].map(({ region, left, right }) => ({ id: region.id,
    before: { startBeat: region.startBeat, durationBeats: region.durationBeats },
    after: { startBeat: left, durationBeats: right - left } }));
}

export function applyMidiRegionTimeEdits(track, changes) {
  const regions = new Map((track.midiRegions || []).map(region => [region.id, region]));
  for (const change of changes) Object.assign(regions.get(change.id), change.after);
}

// Moving the left edge must preserve the existing absolute right edge.
export function includeMidiRegionBounds(region, start, end) {
  const previousEnd = region.startBeat + region.durationBeats;
  region.startBeat = Math.min(region.startBeat, start);
  region.durationBeats = Math.max(previousEnd, end) - region.startBeat;
}
