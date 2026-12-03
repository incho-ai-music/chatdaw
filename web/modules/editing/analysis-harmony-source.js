import { chordToMidiPitches } from "../analysis/music.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { clipPlaybackRate } from "../audio/clip-edit.js";

export function analysisHarmonyFingerprint(store, { fileId, clipId }) {
  const file = store.getFile(fileId), found = clipId ? store.findClip(clipId) : null;
  return JSON.stringify([file?.name, file?.musicAnalysis, file?.objectUrl, file?.storageKey, file?.durationSec, found?.track?.id, found?.clip]);
}

// Shared source-seconds -> absolute-beats mapping for accompaniment and chord import.
export function mapAnalysisHarmony(store, { fileId, clipId, startBeat }) {
  const p = store.project, file = store.getFile(fileId), analysis = file?.musicAnalysis;
  if (!file || !Array.isArray(analysis?.chords) || !analysis.chords.length || analysis.chords.length > 1600) throw new Error("该素材没有可用的和弦分析，请先分析或修正");
  const found = clipId ? store.findClip(clipId) : null, clip = found?.clip;
  if (clipId && (!clip || clip.fileId !== file.id)) throw new Error("目标片段不属于所选分析素材");
  const rate = clip ? clipPlaybackRate(clip) : 1, offset = clip ? Number(clip.offsetSec) || 0 : 0;
  const end = Math.min(Number(file.durationSec) || Infinity, clip ? offset + clip.durationSec * rate : Infinity);
  const anchorBeat = startBeat ?? clip?.startBeat ?? 0, anchor = beatToSeconds(anchorBeat, p.tempoMap, p.bpm), segments = [];
  let previousEnd = -1;
  for (const chord of analysis.chords) {
    if (typeof chord?.startSec !== "number" || typeof chord.endSec !== "number" || !Number.isFinite(chord.startSec) || !Number.isFinite(chord.endSec)
      || chord.startSec < 0 || chord.endSec <= chord.startSec || chord.startSec < previousEnd - 1e-6 || Number.isFinite(file.durationSec) && chord.endSec > file.durationSec + 0.001) throw new Error("分析和弦的时间无效或重叠，请先修正");
    previousEnd = chord.endSec;
    const rest = !chord.root && (chord.quality === "none" || chord.quality === undefined);
    const pitches = rest ? [] : chordToMidiPitches(chord, 3);
    if (!rest && pitches.length !== 3) throw new Error("只支持有效的大/小三和弦或 N.C.，请先修正和弦");
    const left = Math.max(offset, chord.startSec), right = Math.min(end, chord.endSec);
    if (right <= left) continue;
    segments.push({ root: rest ? null : chord.root, quality: rest ? "none" : chord.quality, pitches,
      startBeat: secondsToBeat(anchor + (left - offset) / rate, p.tempoMap, p.bpm), endBeat: secondsToBeat(anchor + (right - offset) / rate, p.tempoMap, p.bpm) });
  }
  return { segments, anchorBeat, sourceStartSec: offset, sourceEndSec: end, fileName: file.name, trackName: found?.track?.name || null };
}
