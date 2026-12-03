const CC_LABELS = new Map([
  [1, "调制"],
  [7, "音量"],
  [10, "声像"],
  [11, "表情"],
  [64, "延音踏板"],
]);

export function getMidiEditorNotes(track) {
  const regions = track?.midiRegions || [];
  const region = regions.find(item => item.id === track.selectedMidiRegionId) || regions[0];
  const ids = region ? new Set(region.noteIds || []) : null;
  const hidden = new Set((track?.takes || []).filter(take => take.hidden).map(take => take.id));
  return (track?.midiNotes || []).filter(note => (!ids || ids.has(note.id)) && (!note.takeId || !hidden.has(note.takeId)) && (!track.selectedTakeId || !note.takeId || note.takeId === track.selectedTakeId));
}

export function getMidiVelocityColor(velocity) {
  const normalized = Math.max(0, Math.min(1, Number(velocity) || 0));
  const colors = [[146, 78, 255], [64, 118, 255], [52, 199, 89], [255, 214, 10], [255, 149, 0], [255, 59, 48]];
  const position = normalized * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(position));
  const fraction = position - index;
  const rgb = colors[index].map((value, channel) => Math.round(value + (colors[index + 1][channel] - value) * fraction));
  return `rgb(${rgb.join(", ")})`;
}

const MIDI_PITCH_HUES = [210, 238, 270, 310, 344, 12, 34, 55, 92, 142, 174, 194];

export function getMidiPitchVelocityColor(pitch, velocity) {
  const pitchClass = ((Math.round(Number(pitch) || 0) % 12) + 12) % 12;
  const normalized = Math.max(0, Math.min(1, Number(velocity) || 0));
  const saturation = Math.round(62 + normalized * 24);
  const lightness = Math.round(68 - normalized * 30);
  return `hsl(${MIDI_PITCH_HUES[pitchClass]} ${saturation}% ${lightness}%)`;
}

export function selectMidiContentTracks(parsed) {
  const tracks = Array.isArray(parsed?.tracks) ? parsed.tracks : [];
  const contentTracks = tracks.filter((track) => {
    if (track?.notes?.length) return true;
    return (track?.events || []).some((event) => event.type !== "program-change");
  });
  if (contentTracks.length) return contentTracks;
  if (tracks.length) return [tracks[0]];
  return [{ name: parsed?.name || "导入 MIDI", notes: parsed?.notes || [], events: [] }];
}

export function getMidiEditorPitchRange(notes, { defaultMin = 36, defaultMax = 84, padding = 2 } = {}) {
  const pitches = (notes || []).map((note) => Number(note?.pitch)).filter(Number.isFinite);
  if (!pitches.length) return { minPitch: defaultMin, maxPitch: defaultMax };
  return {
    minPitch: Math.max(0, Math.min(defaultMin, Math.floor(Math.min(...pitches) - padding))),
    maxPitch: Math.min(127, Math.max(defaultMax, Math.ceil(Math.max(...pitches) + padding))),
  };
}

export function getMidiControllerLanes(events) {
  const controllers = new Set([1, 11]);
  for (const event of events || []) {
    if (event?.type === "cc" && Number.isInteger(Number(event.controller))) {
      controllers.add(Math.max(0, Math.min(127, Number(event.controller))));
    }
  }
  return [...controllers]
    .sort((a, b) => a - b)
    .map((controller) => ({
      value: `cc${controller}`,
      controller,
      label: `CC${controller}${CC_LABELS.has(controller) ? ` ${CC_LABELS.get(controller)}` : ""}`,
    }));
}

export function getMidiLaneSpec(lane) {
  const ccMatch = /^cc(\d{1,3})$/.exec(String(lane || ""));
  if (ccMatch) {
    const controller = Math.max(0, Math.min(127, Number(ccMatch[1])));
    const name = CC_LABELS.get(controller);
    return { type: "cc", controller, label: `CC${controller}${name ? ` ${name}` : ""}`, min: 0, max: 127 };
  }
  if (lane === "pitch-bend") return { type: "pitch-bend", label: "Pitch Bend", min: -8192, max: 8191 };
  if (lane === "channel-pressure") return { type: "channel-pressure", label: "Aftertouch", min: 0, max: 127 };
  return null;
}
