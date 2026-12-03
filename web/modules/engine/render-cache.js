export function effectRenderState({ latencySamples, latencyKnown, lastRenderVerification, ...effect }) {
  return effect;
}

export function audioSourceState(file) {
  return file ? { id: file.id, storageKey: file.storageKey, objectUrl: file.objectUrl, durationSec: file.durationSec } : null;
}

export function trackRenderState(track, midi = null) {
  const state = {
    id: track.id, kind: track.kind, volume: track.volume, pan: track.pan, mute: track.mute, solo: track.solo,
    busId: track.busId, effects: (track.effects || []).map(effectRenderState), automation: track.automation,
    sends: track.sends, sidechain: track.sidechain,
    clips: (track.clips || []).map(clip => ({ id: clip.id, fileId: clip.fileId, startBeat: clip.startBeat, offsetSec: clip.offsetSec, durationSec: clip.durationSec, sourceDurationSec: clip.sourceDurationSec, fadeInSec: clip.fadeInSec, fadeOutSec: clip.fadeOutSec })),
  };
  return midi ? {
    ...state, instrumentConfig: track.instrumentConfig, midiChannel: track.midiChannel,
    midiProgram: track.midiProgram, midiBankMsb: track.midiBankMsb, midiBankLsb: track.midiBankLsb,
    externalAudioFileId: track.externalAudioFileId, midiNotes: midi.notes, midiEvents: midi.events,
  } : state;
}

export function clipRenderCacheKey(project, track, clip, sampleRate) {
  const fileState = id => audioSourceState((project.files || []).find(file => file.id === id));
  const sources = track.sidechain?.sources?.length ? track.sidechain.sources : [{ trackId: track.sidechain?.sourceTrackId }];
  const sourceIds = new Set(sources.map(source => source.trackId).filter(Boolean));
  const auxiliarySources = track.sidechain?.enabled
    ? (project.tracks || []).filter(source => sourceIds.has(source.id)).map(source => ({
      id: source.id, kind: source.kind, mute: source.mute, volume: source.volume,
      automation: source.automation?.volume,
      clips: (source.clips || []).map(item => ({ ...item, source: fileState(item.fileId) })),
    }))
    : [];
  return JSON.stringify({
    sampleRate, bpm: project.bpm, tempoMap: project.tempoMap,
    clip: { fileId: clip.fileId, startBeat: clip.startBeat, offsetSec: clip.offsetSec, durationSec: clip.durationSec, sourceDurationSec: clip.sourceDurationSec, fadeInSec: clip.fadeInSec, fadeOutSec: clip.fadeOutSec },
    source: fileState(clip.fileId), effects: (track.effects || []).map(effectRenderState),
    automation: track.automation?.plugins || {}, sidechain: track.sidechain, auxiliarySources,
  });
}
