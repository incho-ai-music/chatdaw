import { uid } from '../foundation/id.js';
import { chordToMidiPitches } from '../analysis/music.js';
import { createMidiTrack } from './midi-commands.js';
import { setBpm } from './transport.js';
import { createMidiRegion, midiContentBounds } from '../midi/regions.js';
import { clipPlaybackRate } from '../audio/clip-edit.js';

/** 将素材分析出的三和弦时间线写成普通 MIDI 音符，供钢琴卷帘继续编辑。 */
export function createChordMidiTrackFromAnalysis(store, engine, { fileId, name, startBeat } = {}) {
  const file = store.getFile(fileId);
  const analysis = file?.musicAnalysis;
  const sourceChords = (analysis?.chords || []).filter((chord) => MUSIC_ANALYSIS_NOTE_SET.has(chord?.root) && ["major", "minor"].includes(chord.quality));
  if (!file) throw new Error("音频素材不存在");
  if (!sourceChords.length) throw new Error("该素材还没有可用的和弦分析结果");

  const matchingClip = (store.project.tracks || [])
    .flatMap((track) => (track.clips || []).map((clip) => ({ track, clip })))
    .filter((item) => item.clip.fileId === fileId)
    .sort((left, right) => left.clip.startBeat - right.clip.startBeat)[0]?.clip || null;
  const explicitStart = startBeat == null ? null : Number(startBeat);
  if (explicitStart !== null && (!Number.isFinite(explicitStart) || explicitStart < 0 || startBeat === "")) throw new Error("起始拍必须是有效的非负数");
  const referenceStartSec = explicitStart !== null
    ? engine.timelineBeatToSec(explicitStart)
    : matchingClip ? engine.timelineBeatToSec(matchingClip.startBeat) : engine.timelineBeatToSec(0);
  const sourceOffsetSec = matchingClip ? Number(matchingClip.offsetSec) || 0 : 0;
  const playbackRate = matchingClip ? clipPlaybackRate(matchingClip) : 1;
  const sourceEndSec = Math.min(Number(file.durationSec) || Infinity,
    matchingClip ? sourceOffsetSec + Number(matchingClip.durationSec) * playbackRate : Infinity);
  const notes = [];
  let writtenChords = 0;
  for (const chord of sourceChords) {
    if (!Number.isFinite(chord.startSec) || !Number.isFinite(chord.endSec) || chord.startSec < 0 || chord.endSec <= chord.startSec) throw new Error("和弦时间无效，请先修正分析结果");
    const clippedStartSec = Math.max(sourceOffsetSec, chord.startSec);
    const clippedEndSec = Math.min(sourceEndSec, chord.endSec);
    if (clippedEndSec - clippedStartSec < 0.02) continue;
    const timelineStartSec = referenceStartSec + (clippedStartSec - sourceOffsetSec) / playbackRate;
    const timelineEndSec = referenceStartSec + (clippedEndSec - sourceOffsetSec) / playbackRate;
    const noteStart = Math.max(0, engine.timelineSecToBeat(timelineStartSec));
    const noteEnd = Math.max(noteStart + 0.0625, engine.timelineSecToBeat(timelineEndSec));
    if (!Number.isFinite(noteStart) || !Number.isFinite(noteEnd)) throw new Error("和弦时间映射无效");
    const durationBeats = Math.max(0.0625, noteEnd - noteStart);
    const velocity = Math.max(0.45, Math.min(0.88, 0.62 + (Number(chord.confidence) || 0) * 0.22));
    for (const pitch of chordToMidiPitches(chord, 3)) {
      notes.push({
        id: uid("note"),
        pitch,
        startBeat: noteStart,
        durationBeats,
        velocity,
        channel: 0,
      });
    }
    writtenChords += 1;
  }
  if (!notes.length) {
    throw new Error("和弦分析未包含可写入 MIDI 的三和弦");
  }
  const bounds = midiContentBounds(notes, []);
  const region = createMidiRegion({
    name: `${String(file.name || "音频").replace(/\.[^/.]+$/, "").slice(0, 48)} · 和弦`,
    startBeat: bounds.startBeat,
    durationBeats: Math.max(4, bounds.endBeat - bounds.startBeat),
    noteIds: notes.map((note) => note.id),
    colorMode: "pitch",
  });
  const track = createMidiTrack(store, name || `${String(file.name || "音频").replace(/\.[^/.]+$/, "").slice(0, 42)} · 和弦`, { emit: false });
  track.midiNotes = notes.sort((left, right) => left.startBeat - right.startBeat || left.pitch - right.pitch);
  track.midiRegions = [region];
  track.selectedMidiRegionId = region.id;
  track.selectedMidiNoteIds = notes.map((note) => note.id);
  store.project.selectedTrackId = track.id;
  store.project.selectedClipId = null;
  store.project.selectedClipIds = [];
  store.emit();
  return { trackId: track.id, regionId: region.id, notes: notes.length, chords: writtenChords, fileId };
}

const MUSIC_ANALYSIS_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MUSIC_ANALYSIS_NOTE_SET = new Set(MUSIC_ANALYSIS_NOTE_NAMES);

/** 保存用户对主调、速度和和弦分段的校正，原始音频不会被改写。 */
export function updateMusicAnalysis(store, {
  fileId,
  keyTonic,
  keyMode,
  tempoBpm,
  chords,
} = {}) {
  const file = store.getFile(fileId);
  const current = file?.musicAnalysis;
  if (!file) throw new Error("音频素材不存在");
  if (!current) throw new Error("该素材还没有可编辑的分析结果");

  if (keyTonic !== undefined && !MUSIC_ANALYSIS_NOTE_SET.has(keyTonic)) throw new Error("主调无效，请选择有效音名");
  if (keyMode !== undefined && !["major", "minor"].includes(keyMode)) throw new Error("调式无效，请选择大调或小调");
  const tonic = keyTonic ?? current.key?.tonic ?? "C";
  const mode = keyMode ?? current.key?.mode ?? "major";
  const bpm = Number(tempoBpm === undefined ? current.tempo?.bpm : tempoBpm);
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300 || tempoBpm === "" || tempoBpm === null) throw new Error("BPM 必须是 30 至 300 的有效数值");
  if (chords !== undefined && !Array.isArray(chords)) throw new Error("和弦列表无效");
  const sourceChords = Array.isArray(chords) ? chords : current.chords || [];
  if (sourceChords.length > 1600) throw new Error("和弦分段超过工程支持的 1600 段上限，请拆分素材后再保存");
  const maxDuration = Math.max(0, Number(file.durationSec) || Number(current.durationSec) || Number(current.analyzedDurationSec) || 0);
  const normalizedChords = sourceChords.map((chord, index) => {
    if (chord?.startSec == null || chord?.endSec == null || chord.startSec === "" || chord.endSec === "") throw new Error(`第 ${index + 1} 段和弦的时间不能为空`);
    const startSec = Number(chord?.startSec);
    const endSec = Number(chord?.endSec);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || (maxDuration > 0 && endSec > maxDuration + 0.001) || endSec - startSec < 0.02) {
      throw new Error(`第 ${index + 1} 段和弦的结束时间必须晚于开始时间`);
    }
    if (chord?.root && !MUSIC_ANALYSIS_NOTE_SET.has(chord.root)) throw new Error(`第 ${index + 1} 段和弦根音无效`);
    if (chord?.root && !["major", "minor"].includes(chord.quality)) throw new Error(`第 ${index + 1} 段和弦性质无效`);
    const root = chord?.root || null;
    const quality = root && chord?.quality === "minor" ? "minor" : root ? "major" : "none";
    const symbol = root ? `${root}${quality === "minor" ? "m" : ""}` : "N.C.";
    const beatOffsetSec = Math.max(0, Number(current.tempo?.beatOffsetSec) || 0);
    const secondsPerBeat = 60 / bpm;
    return {
      startSec,
      endSec,
      startAnalysisBeat: (startSec - beatOffsetSec) / secondsPerBeat,
      endAnalysisBeat: (endSec - beatOffsetSec) / secondsPerBeat,
      root,
      quality,
      symbol,
      confidence: Math.max(0, Math.min(1, Number(chord?.confidence) || 0)),
    };
  }).sort((left, right) => left.startSec - right.startSec || left.endSec - right.endSec);

  for (let index = 1; index < normalizedChords.length; index++) {
    if (normalizedChords[index].startSec < normalizedChords[index - 1].endSec - 0.001) {
      throw new Error("和弦分段不能重叠，请检查相邻的开始和结束时间");
    }
  }

  const voicedChords = normalizedChords.filter((chord) => chord.symbol !== "N.C.");
  const durations = new Map();
  for (const chord of voicedChords) {
    durations.set(chord.symbol, (durations.get(chord.symbol) || 0) + Math.max(0, chord.endSec - chord.startSec));
  }
  const dominantChords = [...durations.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 6)
    .map(([symbol, durationSec]) => ({ symbol, durationSec }));
  const confidence = voicedChords.length
    ? voicedChords.reduce((sum, chord) => sum + chord.confidence, 0) / voicedChords.length
    : 0;

  file.musicAnalysis = {
    ...current,
    tempo: {
      ...current.tempo,
      bpm,
      source: "manual",
    },
    key: {
      ...current.key,
      tonic,
      mode,
      label: `${tonic} ${mode === "minor" ? "小调" : "大调"}`,
    },
    chords: normalizedChords,
    summary: {
      ...current.summary,
      chordCount: voicedChords.length,
      chordConfidence: confidence,
      dominantChords,
    },
    editedAt: new Date().toISOString(),
    editSource: "manual",
  };
  store.emit();
  return file.musicAnalysis;
}

/** 将素材分析出的速度写入工程起始 Tempo Map；不会拉伸或移动现有音频。 */
export function applyMusicAnalysisBpm(store, engine, { fileId } = {}) {
  const file = store.getFile(fileId);
  const bpm = Number(file?.musicAnalysis?.tempo?.bpm);
  if (!file) throw new Error("音频素材不存在");
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300) throw new Error("该素材还没有可用的速度分析结果");
  const previousBpm = Number(store.project.bpm) || 120;
  const nextBpm = setBpm(store, engine, bpm);
  return { fileId, previousBpm, bpm: nextBpm };
}
