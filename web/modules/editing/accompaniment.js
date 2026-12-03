import { buildAccompanimentPattern, getAccompanimentChordPitches, ACCOMPANIMENT_QUALITIES } from "../midi/accompaniment.js";
import { createMidiRegion } from "../midi/regions.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { uid } from "../foundation/id.js";
import { createMidiTrack } from "./midi-commands.js";
import { createAsyncEditGuard } from "./async-state.js";
import { buildDrumPattern } from "../midi/drum-pattern.js";
import { validateChordTrack } from "../midi/chord-track.js";
import { mapAnalysisHarmony, analysisHarmonyFingerprint } from "./analysis-harmony-source.js";
import { resolveSongSection } from "./song-sections.js";

const preparedDrafts = new WeakMap();
function argumentSignature(input) {
  const { confirmed, ...args } = input;
  return JSON.stringify(args, Object.keys(args).concat(["root", "quality", "durationBeats", "startBeat", "endBeat"]).sort());
}

export function publishAccompanimentDraft(store, args, draft, { signal } = {}) {
  validateAccompanimentToolArgs(args);
  if (signal?.aborted) throw new DOMException("伴奏已取消", "AbortError");
  const prepared = preparedDrafts.get(draft);
  if (!prepared || prepared.store !== store || prepared.signature !== argumentSignature(args)) throw new Error("试听草稿与确认参数或工程不匹配，请重新准备");
  const result = prepared.publish(), p = prepared.preview;
  return { ...result, startBeat: p.startBeat, endBeat: p.endBeat, style: p.style, sourceName: p.sourceName };
}

export function validateAccompanimentToolArgs(args) {
  const keys = new Set(["mode", "fileId", "clipId", "chords", "startBeat", "style", "parts", "velocity", "instrument", "confirmed", "durationBeats", "drumPattern", "drumDensity", "sourceRange", "sourceSectionId"]);
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !keys.has(key))) throw new Error("伴奏参数包含不支持的字段；请使用本地 MIDI 伴奏参数");
  if (!["manual", "analysis", "rhythm", "chord-track"].includes(args.mode)) throw new Error("伴奏需要明确选择 manual、analysis、rhythm 或 chord-track 来源");
  if (args.sourceSectionId !== undefined && (args.mode !== "chord-track" || typeof args.sourceSectionId !== "string" || !args.sourceSectionId.trim() || args.sourceSectionId.length > 200 || args.sourceRange !== undefined)) throw new Error("段落来源仅用于工程和弦轨，须指定稳定 ID，且不能同时指定 sourceRange");
  if (args.mode === "chord-track" && ["fileId", "clipId", "chords", "durationBeats"].some(key => args[key] !== undefined)) throw new Error("工程和弦轨模式不接受其他和弦来源或时长");
  if (args.sourceRange !== undefined) {
    const r = args.sourceRange;
    if (args.mode !== "chord-track" || !r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some(k => !["startBeat", "endBeat"].includes(k))
      || !Number.isFinite(r.startBeat) || !Number.isFinite(r.endBeat) || r.startBeat < 0 || r.endBeat > 1e6 || r.endBeat - r.startBeat < 1 / 16 || r.endBeat - r.startBeat > 4096) throw new Error("来源区间仅用于工程和弦轨，须为有效的 1/16–4096 拍区间");
    if ((args.startBeat ?? r.startBeat) + r.endBeat - r.startBeat > 1e6) throw new Error("伴奏落点与来源时长超过工程范围");
  }
  if (args.confirmed !== undefined && typeof args.confirmed !== "boolean") throw new Error("伴奏确认标记无效");
  if (args.style !== undefined && !["sustain", "arpeggio", "pulse"].includes(args.style)) throw new Error("伴奏织体无效");
  if (args.instrument !== undefined && !["piano", "synth"].includes(args.instrument)) throw new Error("伴奏只支持内置钢琴或合成器");
  if (args.parts !== undefined && (!Array.isArray(args.parts) || !args.parts.length || new Set(args.parts).size !== args.parts.length || args.parts.some(p => !["chords", "bass", "drums"].includes(p)))) throw new Error("伴奏声部只支持不重复的 chords/bass/drums");
  const withDrums = args.parts?.includes("drums") || args.mode === "rhythm";
  if (args.drumPattern !== undefined && (!withDrums || !["eighth", "sixteenth"].includes(args.drumPattern))) throw new Error("鼓组模板仅在鼓声部启用时有效，支持 eighth/sixteenth");
  if (args.drumDensity !== undefined && (!withDrums || !["low", "normal", "high"].includes(args.drumDensity))) throw new Error("鼓组密度仅在鼓声部启用时有效，支持 low/normal/high");
  if (args.mode === "rhythm") {
    if (["fileId", "clipId", "chords", "style", "instrument"].some(key => args[key] !== undefined) || args.parts && (args.parts.length !== 1 || args.parts[0] !== "drums")) throw new Error("节奏区间只生成鼓轨，不接受和弦来源或和弦音源参数");
    if (!Number.isFinite(args.durationBeats) || args.durationBeats < 1 / 16 || args.durationBeats > 4096) throw new Error("节奏时长须为 1/16–4096 拍");
  } else if (args.durationBeats !== undefined) throw new Error("durationBeats 仅用于 rhythm 模式；其他模式使用来源的时长");
  if (args.velocity !== undefined && (!Number.isFinite(args.velocity) || args.velocity < 0.1 || args.velocity > 1)) throw new Error("伴奏力度必须在 0.1 到 1 之间");
  if (args.startBeat !== undefined && (!Number.isFinite(args.startBeat) || args.startBeat < 0 || args.startBeat > 1e6)) throw new Error("伴奏起始拍无效");
  if (args.mode === "analysis" && (!args.fileId || args.chords !== undefined)) throw new Error("分析伴奏需要明确 fileId，不能同时指定手动和弦");
  if (args.mode === "manual" && (args.fileId !== undefined || args.clipId !== undefined || !Array.isArray(args.chords) || !args.chords.length || args.chords.length > 256)) throw new Error("手动伴奏需要 1 到 256 段和弦，不能同时引用素材或片段");
  if (args.chords?.some(chord => !chord || typeof chord !== "object" || Array.isArray(chord) || Object.keys(chord).some(key => !["root", "quality", "durationBeats"].includes(key))
    || !Number.isFinite(chord.durationBeats) || chord.durationBeats < 1 / 16 || chord.durationBeats > 128
    || !(chord.root === null && chord.quality === "none" || ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].includes(chord.root) && ACCOMPANIMENT_QUALITIES.includes(chord.quality)))) throw new Error("伴奏和弦只支持大小三和弦、大七、小七、属七或 root=null、quality=none 的休止，时值为 1/16–128 拍");
}

function buildSegments(store, input) {
  const p = store.project, start = input.startBeat ?? 0;
  if (typeof start !== "number" || !Number.isFinite(start) || start < 0 || start > 1e6) throw new Error("伴奏起始拍无效");
  if (input.mode === "rhythm") return [{ startBeat: start, endBeat: start + input.durationBeats, pitches: [48, 52, 55] }];
  if (input.mode === "chord-track") {
    const events = validateChordTrack(p.chordTrack).events;
    if (!events.length) throw new Error("工程和弦轨为空，请先添加和弦");
    const range = input.sourceRange, shift = input.startBeat === undefined ? 0 : input.startBeat - (range?.startBeat ?? events[0].startBeat);
    const segments = events.map(event => ({ startBeat: Math.max(event.startBeat, range?.startBeat ?? 0),
      endBeat: Math.min(event.startBeat + event.durationBeats, range?.endBeat ?? 1e6), pitches: getAccompanimentChordPitches(event) }))
      .filter(segment => segment.endBeat > segment.startBeat).map(segment => ({ ...segment, startBeat: segment.startBeat + shift, endBeat: segment.endBeat + shift }));
    if (range && segments.some(segment => segment.endBeat - segment.startBeat < 1 / 16)) throw new Error("来源边界截出短于 1/16 拍的和弦，请调整区间后重试");
    return segments;
  }
  if (input.mode === "manual") {
    if (input.fileId || input.clipId || !Array.isArray(input.chords) || !input.chords.length || input.chords.length > 256) throw new Error("手动和弦需要 1 到 256 段，不能同时引用音频");
    let beat = start;
    return input.chords.map(chord => {
      if (typeof chord?.durationBeats !== "number" || !Number.isFinite(chord.durationBeats) || chord.durationBeats < 1 / 16 || chord.durationBeats > 128) throw new Error("每段和弦时值必须在 1/16 到 128 拍之间");
      const segment = { startBeat: beat, endBeat: beat + chord.durationBeats, pitches: getAccompanimentChordPitches(chord) }; beat = segment.endBeat; return segment;
    });
  }
  if (input.mode !== "analysis" || !input.fileId) throw new Error("请选择分析素材或手动和弦");
  return mapAnalysisHarmony(store, input).segments.map(({ startBeat, endBeat, pitches }) => ({ startBeat, endBeat, pitches }));
}

export function prepareAccompanimentDraft(store, input = {}, { signal } = {}) {
  validateAccompanimentToolArgs(input);
  const args = structuredClone(input), p = store.project;
  const sourceSection = args.sourceSectionId === undefined ? null : resolveSongSection(store, args.sourceSectionId);
  if (sourceSection) {
    args.sourceRange = { startBeat: sourceSection.startBeat, endBeat: sourceSection.endBeat };
    if ((args.startBeat ?? sourceSection.startBeat) + sourceSection.endBeat - sourceSection.startBeat > 1e6) throw new Error("伴奏落点与段落时长超过工程范围");
  }
  if (args.instrument !== undefined && !["piano", "synth"].includes(args.instrument)) throw new Error("伴奏和弦音源无效");
  const source = () => args.mode === "analysis" ? analysisHarmonyFingerprint(store, args) : args.mode === "chord-track" ? JSON.stringify([store.project.chordTrack, sourceSection ? resolveSongSection(store, args.sourceSectionId) : null]) : "manual";
  const signature = source(), timing = JSON.stringify([p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap]);
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => source() === signature && JSON.stringify([p.bpm, p.tempoMap, p.timeSignature, p.timeSignatureMap]) === timing });
  assertCurrent(); store.assertPersistenceCurrent?.();
  const segments = buildSegments(store, args);
  if (!segments.length) throw new Error(args.sourceRange ? "来源区间内没有和弦，请调整范围" : "分析和弦与参考片段没有交集");
  const outputStart = args.sourceRange ? args.startBeat ?? args.sourceRange.startBeat : segments[0].startBeat;
  const outputEnd = args.sourceRange ? outputStart + args.sourceRange.endBeat - args.sourceRange.startBeat : segments.at(-1).endBeat;
  const signatureMap = p.timeSignatureMap || [], active = signatureMap.filter(item => item.beat <= outputStart).at(-1);
  if (signatureMap.some(item => item.beat > outputStart && item.beat < outputEnd)) throw new Error("伴奏跨越拍号变更，请选择单一拍号区间");
  const timeSignature = active ? [active.numerator, active.denominator] : p.timeSignature || [4, 4];
  const parts = args.parts || (args.mode === "rhythm" ? ["drums"] : ["chords", "bass"]), harmony = parts.filter(p => p !== "drums");
  const pattern = harmony.length ? buildAccompanimentPattern({ segments, style: args.style, parts: harmony, velocity: args.velocity, timeSignature })
    : { parts: {}, noteCount: 0, startBeat: segments[0].startBeat, endBeat: segments.at(-1).endBeat, style: args.mode === "rhythm" ? "rhythm" : args.style || "arpeggio" };
  if (args.sourceRange) { pattern.startBeat = outputStart; pattern.endBeat = outputEnd; }
  if (parts.includes("drums")) {
    pattern.parts.drums = buildDrumPattern({ segments: segments.map(s => ({ startBeat: s.startBeat, endBeat: s.endBeat, active: args.mode === "rhythm" || s.pitches.length > 0 })), timeSignature, barOriginBeat: active?.beat || 0, pattern: args.drumPattern, density: args.drumDensity, velocity: args.velocity });
    pattern.noteCount += pattern.parts.drums.length;
  }
  if (!pattern.noteCount) throw new Error("所选区间没有可生成的音符");
  if (pattern.noteCount > 20000) throw new Error("伴奏超过 20000 个音符，请缩短区间或降低密度");
  const shadow = { project: { ...p, tracks: [] } }, tracks = [];
  const sourceName = args.mode === "analysis" ? store.getFile(args.fileId).name.replace(/\.[^.]+$/, "") : args.mode === "rhythm" ? "节奏区间" : args.mode === "chord-track" ? `工程和弦轨${sourceSection ? ` · ${sourceSection.name}` : ""}` : "手动和弦";
  for (const [part, notes] of Object.entries(pattern.parts)) {
    if (!notes.length) continue;
    const track = createMidiTrack(shadow, `${sourceName.slice(0, 36)} · ${part === "drums" ? "电子鼓" : part === "chords" ? "和弦伴奏" : "合成贝斯"}`, { emit: false });
    track.volume = part === "chords" ? 0.6 : 0.7; track.midiChannel = part === "drums" ? 9 : part === "chords" ? 0 : 1;
    track.midiProgram = part === "bass" ? 33 : 0;
    if (part === "drums") { track.instrument = "drums"; track.instrumentConfig = { type: "builtin-drums", name: "内置电子鼓" }; }
    else if (part === "chords" && args.instrument !== "synth") { track.instrument = "piano"; track.instrumentConfig = { type: "builtin-piano", name: "内置钢琴 · Salamander", preset: "salamander" }; }
    else track.instrumentConfig = { type: "builtin-synth", name: part === "bass" ? "合成贝斯" : "内置合成器", waveform: "triangle" };
    track.midiEditorView.colorMode = "velocity";
    track.midiNotes = notes.map(note => ({ ...note, id: uid("note"), channel: track.midiChannel, takeId: null }));
    const region = createMidiRegion({ name: track.name, startBeat: pattern.startBeat, durationBeats: pattern.endBeat - pattern.startBeat, noteIds: track.midiNotes.map(note => note.id), colorMode: "velocity" });
    track.midiRegions = [region]; track.selectedMidiRegionId = region.id; tracks.push(track);
  }
  const previewStartBeat = args.sourceRange ? Math.min(...tracks.map(track => track.midiNotes[0].startBeat)) : pattern.startBeat;
  const startSec = beatToSeconds(previewStartBeat, p.tempoMap, p.bpm);
  const previewEndBeat = Math.min(pattern.endBeat, previewStartBeat + 4 * timeSignature[0] * 4 / timeSignature[1], secondsToBeat(startSec + 30, p.tempoMap, p.bpm));
  const chordCount = args.mode === "rhythm" ? 0 : segments.filter(segment => segment.pitches.length).length;
  const preview = { tracks: structuredClone(tracks), noteCount: pattern.noteCount, chordCount,
    startBeat: pattern.startBeat, endBeat: pattern.endBeat, previewEndBeat, style: pattern.style, sourceName, timeSignature,
    ...(args.sourceRange ? { sourceRange: structuredClone(args.sourceRange), previewStartBeat } : {}), ...(sourceSection ? { sourceSection: structuredClone(sourceSection) } : {}) };
  let published = false;
  const draft = { preview, assertCurrent,
    async renderPreview(engine) {
      assertCurrent(); const rendered = await engine.renderMidiDraft(tracks, { startBeat: previewStartBeat, endBeat: previewEndBeat, signal }); assertCurrent(); return rendered;
    },
    publish() {
      assertCurrent();
      if (published) throw new Error("此伴奏草稿已上轨，请勿重复提交");
      if (store.historyGroupDepth > 0) throw new Error("请先结束当前编辑手势");
      const previousProject = store.project, revision = store.getRevision(), ids = new Set();
      for (const track of [...previousProject.tracks, ...(previousProject.returns || [])]) { ids.add(track.id); for (const item of [...(track.midiNotes || []), ...(track.midiRegions || [])]) ids.add(item.id); }
      for (const track of tracks) for (const item of [track, ...track.midiNotes, ...track.midiRegions]) { if (ids.has(item.id)) throw new Error("伴奏对象 ID 冲突，请重新准备"); ids.add(item.id); }
      store.commitPreparedProject({ ...previousProject, tracks: [...previousProject.tracks, ...structuredClone(tracks)], selectedTrackId: tracks[0].id, selectedClipId: null, selectedClipIds: [], timelineBeats: Math.max(previousProject.timelineBeats || 64, Math.ceil(pattern.endBeat)) }, new Map(), { previousProject, revision, preserveHistory: true, preserveOperations: true });
      published = true; return { trackIds: tracks.map(track => track.id), notes: pattern.noteCount, chords: chordCount,
        ...(args.sourceRange ? { sourceRange: structuredClone(args.sourceRange) } : {}),
        ...(sourceSection ? { sourceSection: structuredClone(sourceSection) } : {}),
        warnings: previousProject.tracks.some(track => track.solo) ? ["原工程有独奏轨道；独奏状态已保留，试听新增伴奏时请核对独奏设置"] : [] };
    },
  };
  preparedDrafts.set(draft, { store, signature: argumentSignature(input), preview: structuredClone(preview), publish: draft.publish });
  return draft;
}
