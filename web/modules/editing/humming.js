import { analyzeHummingPcm, HUMMING_MAX_SECONDS } from "../analysis/melody.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { uid } from "../foundation/id.js";
import { createMidiRegion } from "../midi/regions.js";
import { createMidiTrack } from "./midi-commands.js";
import { createAsyncEditGuard } from "./async-state.js";

export async function prepareHummingInput(store, engine, { blob, fileId, name = "哼唱录音.wav", signal, onProgress } = {}) {
  if (Boolean(blob) === Boolean(fileId)) throw new Error("请选择一份录音、音频文件或已有素材");
  if (blob && (!(blob instanceof Blob) || !blob.size || blob.size > 64 * 1024 * 1024)) throw new Error("请选择 64MB 以内的有效音频文件");
  const source = fileId ? store.getFile(fileId) : null;
  if (fileId && !source?.objectUrl) throw new Error("哼唱源素材不存在或音频缺失");
  const tempo = JSON.stringify([store.project.bpm, store.project.tempoMap]);
  const sourceUrl = source?.objectUrl;
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => tempo === JSON.stringify([store.project.bpm, store.project.tempoMap])
    && (!fileId || store.getFile(fileId)?.objectUrl === sourceUrl) });
  assertCurrent();
  let buffer;
  if (source) buffer = await engine.getBuffer(fileId);
  else {
    const ctx = new OfflineAudioContext(1, 1, 16000);
    buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  }
  assertCurrent();
  if (!buffer?.length || buffer.duration > HUMMING_MAX_SECONDS + 0.001) throw new Error("哼唱音频最长支持 60 秒，请先裁剪后导入");
  // The strongest input channel avoids cancellation from anti-phase stereo recordings.
  let samples, bestEnergy = -1;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel); let energy = 0;
    for (const value of data) { if (!Number.isFinite(value)) throw new Error("音频包含无效采样"); energy += value * value; }
    if (energy > bestEnergy) { samples = data; bestEnergy = energy; }
  }
  const result = await analyzeHummingPcm({ samples, sampleRate: buffer.sampleRate }, { signal, onProgress });
  assertCurrent();
  let publishing = false, published = false;
  const sourceName = String(source?.name || name).trim().slice(0, 160) || "哼唱录音.wav";
  function preparePatch(startBeat) {
    const shadow = { project: { ...store.project, tracks: [...store.project.tracks] } };
    const track = createMidiTrack(shadow, `哼唱旋律 · ${sourceName.replace(/\.[^.]+$/, "")}`, { emit: false });
    const anchor = beatToSeconds(startBeat, store.project.tempoMap, store.project.bpm);
    track.midiNotes = result.notes.map(note => {
      const start = secondsToBeat(anchor + note.startSec, store.project.tempoMap, store.project.bpm);
      const end = secondsToBeat(anchor + note.startSec + note.durationSec, store.project.tempoMap, store.project.bpm);
      return { id: uid("note"), pitch: note.pitch, startBeat: start, durationBeats: Math.max(1 / 64, end - start), velocity: note.velocity, channel: 0, takeId: null };
    });
    const end = secondsToBeat(anchor + result.durationSec, store.project.tempoMap, store.project.bpm);
    const region = createMidiRegion({ name: "哼唱旋律", startBeat, durationBeats: Math.max(0.0625, end - startBeat), noteIds: track.midiNotes.map(note => note.id) });
    track.midiRegions = [region]; track.selectedMidiRegionId = region.id;
    return { track, patch: { tracks: shadow.project.tracks, selectedTrackId: track.id, selectedClipId: null, selectedClipIds: [] } };
  }
  return { preview: structuredClone(result), sourceName,
    async publish({ startBeat = 0 } = {}) {
      if (publishing || published) throw new Error("此哼唱结果已提交或正在提交，请勿重复创建");
      if (typeof startBeat !== "number" || !Number.isFinite(startBeat) || startBeat < 0 || startBeat > 1e6) throw new Error("MIDI 起始拍无效");
      assertCurrent();
      if (store.historyGroupDepth > 0) throw new Error("请先结束当前编辑手势");
      publishing = true;
      try {
        let track;
        if (blob) {
          await store.addFileFromBlob(blob, { name: sourceName, source: "humming", signal, assertCurrent,
            prepareProjectPatch: () => { assertCurrent(); const prepared = preparePatch(startBeat); track = prepared.track; return prepared.patch; } });
        } else {
          const previousProject = store.project, revision = store.getRevision();
          const prepared = preparePatch(startBeat); track = prepared.track;
          assertCurrent(); store.commitPreparedProject({ ...store.project, ...prepared.patch }, new Map(), { previousProject, revision, preserveHistory: true, preserveOperations: true });
        }
        published = true;
        return { trackId: track.id, noteCount: track.midiNotes.length, sourceName };
      } finally { publishing = false; }
    },
  };
}
