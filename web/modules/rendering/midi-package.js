/** 外部 MIDI 音源渲染包：把可播放 Take 转成确定性的事件清单，交给外部音频回传宿主。 */

import { buildMidiOutputEvents, getPlayableMidiNotes } from "../engine/audio-engine.js";
import { normalizeMidiSync } from "../midi/clock.js";
import { getMidiEventsWithinRegions } from "../midi/regions.js";

export const MIDI_RENDER_PACKAGE_VERSION = 1;

export function buildMidiRenderPackage(project = {}) {
  const bpm = Math.max(1, Number(project.bpm) || 120);
  const tracks = (Array.isArray(project.tracks) ? project.tracks : [])
    .filter((track) => track.kind === "midi" && track.instrumentConfig?.type === "external-midi")
    .map((track) => {
      const notes = getPlayableMidiNotes(track, project).map((note) => ({
        pitch: Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60))),
        startBeat: Math.max(0, Number(note.startBeat) || 0),
        durationBeats: Math.max(0.0625, Number(note.durationBeats) || 0.25),
        velocity: Math.max(0.02, Math.min(1, Number(note.velocity) || 0.85)),
      }));
      const events = buildMidiOutputEvents({
        notes,
        events: getMidiEventsWithinRegions(track),
        startBeat: 0,
        bpm,
        channel: track.midiChannel,
        program: track.midiProgram,
        bankMsb: track.midiBankMsb,
        bankLsb: track.midiBankLsb,
      }).map((event) => ({
        ...event,
        timeSec: Math.round((event.delayMs / 1000) * 1000000) / 1000000,
      }));
      return {
        trackId: track.id,
        name: track.name,
        channel: Math.max(0, Math.min(15, Math.round(Number(track.midiChannel) || 0))),
        program: track.midiProgram !== null && track.midiProgram !== "" && Number.isFinite(Number(track.midiProgram)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiProgram)))) : null,
        bankMsb: track.midiBankMsb !== null && track.midiBankMsb !== "" && Number.isFinite(Number(track.midiBankMsb)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankMsb)))) : null,
        bankLsb: track.midiBankLsb !== null && track.midiBankLsb !== "" && Number.isFinite(Number(track.midiBankLsb)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankLsb)))) : null,
        output: {
          id: track.instrumentConfig.outputId || "",
          name: track.instrumentConfig.outputName || "",
        },
        takeMode: track.takeMode || "merge",
        selectedTakeId: track.selectedTakeId || null,
        notes,
        events,
      };
    });

  return {
    kind: "chatdaw-midi-render-package",
    version: MIDI_RENDER_PACKAGE_VERSION,
    render: {
      mode: "external-midi-audio-return",
      audioReturnRequired: true,
      audioReturnStatus: "not-configured",
      sampleRate: 44100,
      channels: 2,
    },
    project: {
      name: project.name || "未命名工程",
      bpm,
      timeSignature: Array.isArray(project.timeSignature) ? project.timeSignature : [4, 4],
      timelineBeats: Math.max(1, Number(project.timelineBeats) || 64),
    },
    midiSync: normalizeMidiSync(project.midiSync),
    tracks,
    createdAt: new Date().toISOString(),
  };
}

export function validateMidiRenderPackage(packageData) {
  if (!packageData || packageData.kind !== "chatdaw-midi-render-package") return { ok: false, error: "不是 ChatDaw 外部 MIDI 渲染包" };
  if (Number(packageData.version) !== MIDI_RENDER_PACKAGE_VERSION) return { ok: false, error: "外部 MIDI 渲染包版本不兼容" };
  if (!Array.isArray(packageData.tracks) || !packageData.tracks.length) return { ok: false, error: "渲染包没有外部 MIDI 音轨" };
  const events = packageData.tracks.flatMap((track) => Array.isArray(track.events) ? track.events : []);
  if (!events.length) return { ok: false, error: "外部 MIDI 音轨没有可渲染事件" };
  return { ok: true, trackCount: packageData.tracks.length, eventCount: events.length };
}
