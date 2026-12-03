import { createMidiTrack } from "./midi-commands.js";
import { parseMidiFile } from "../midi/file.js";
import { selectMidiContentTracks } from "../midi/editor-model.js";
import { createMidiRegion, midiContentBounds } from "../midi/regions.js";
import { uid } from "../foundation/id.js";
import { withDiagnostic } from "../application/diagnostics.js";

function optionalMidiValue(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
}

export function isMidiFile(file) {
  const mimeType = String(file?.type || "").toLowerCase();
  return Boolean(file && (mimeType === "audio/midi" || /\.(mid|midi)$/i.test(file.name || "")));
}

export function importMidiFile(store, file, options) {
  return withDiagnostic("midi_import", () => importFile(store, file, options));
}

async function importFile(store, file, { startBeat = 0 } = {}) {
  if (!isMidiFile(file)) throw new Error("不是可识别的 MIDI 文件");
  const parsed = parseMidiFile(await file.arrayBuffer());
  const baseName = file.name.replace(/\.(midi?|MID?)$/i, "") || "导入 MIDI";
  const parsedTracks = selectMidiContentTracks(parsed);
  const importOffset = Math.max(0, Number(startBeat) || 0);
  const importedTracks = parsedTracks.map((parsedTrack, trackIndex) => {
    const trackName = parsedTrack.name && !/^MIDI \d+$/.test(parsedTrack.name)
      ? parsedTrack.name
      : parsedTracks.length === 1 ? baseName : `${baseName} ${trackIndex + 1}`;
    const track = createMidiTrack(store, trackName, { emit: false });
    track.midiChannel = Number.isFinite(Number(parsedTrack.channel)) ? Number(parsedTrack.channel) : 0;
    track.midiProgram = optionalMidiValue(parsedTrack.program);
    track.midiBankMsb = optionalMidiValue(parsedTrack.bankMsb);
    track.midiBankLsb = optionalMidiValue(parsedTrack.bankLsb);
    track.midiEvents = (parsedTrack.events || []).map((event) => ({
      ...event,
      beat: Math.max(0, Number(event.beat) || 0) + importOffset,
      id: uid("midi-event-import"),
    }));
    track.midiNotes = (parsedTrack.notes || []).map((note) => ({
      ...note,
      startBeat: Math.max(0, Number(note.startBeat) || 0) + importOffset,
      id: uid("midi-import"),
    }));
    const bounds = midiContentBounds(track.midiNotes, track.midiEvents);
    const lastEventEnd = track.midiEvents.reduce((end, event) => Math.max(end, event.beat + 1 / parsed.division), 0);
    const region = createMidiRegion({
      name: trackName,
      startBeat: bounds.startBeat,
      durationBeats: Math.max(4, Math.max(bounds.endBeat, lastEventEnd) - bounds.startBeat),
      noteIds: track.midiNotes.map((note) => note.id),
      eventIds: track.midiEvents.map((event) => event.id),
    });
    track.midiRegions = [region];
    track.selectedMidiRegionId = region.id;
    return track;
  });
  if (importOffset === 0 && Number.isFinite(parsed.bpm)) {
    store.project.bpm = Math.max(40, Math.min(240, Math.round(parsed.bpm)));
  }
  if (importOffset === 0) {
    store.project.tempoMap = parsed.tempoMap || [{ beat: 0, bpm: store.project.bpm }];
    store.project.timeSignatureMap = parsed.timeSignatureMap || [{ beat: 0, numerator: 4, denominator: 4 }];
    const firstSignature = store.project.timeSignatureMap[0];
    store.project.timeSignature = [firstSignature?.numerator || 4, firstSignature?.denominator || 4];
  }
  store.project.timelineBeats = Math.max(
    store.project.timelineBeats || 64,
    ...importedTracks.flatMap((track) => track.midiRegions.map((region) => region.startBeat + region.durationBeats + 4)),
  );
  store.project.selectedTrackId = importedTracks.at(-1)?.id || store.project.selectedTrackId;
  store.emit();
  return {
    importedTracks,
    noteCount: importedTracks.reduce((sum, track) => sum + track.midiNotes.length, 0),
    eventCount: importedTracks.reduce((sum, track) => sum + track.midiEvents.length, 0),
  };
}
