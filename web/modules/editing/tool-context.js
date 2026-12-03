import { getEffectDefinition, getPluginParameterCapability, listEffectPlugins, normalizeEffectInstance } from "../plugins/catalog.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { resolveSongSection } from "./song-sections.js";

const CURRENT_TOKENS = new Set(["当前", "现在", "选中", "选中的", "这个", "这条", "本条"]);
const LATEST_FILE_TOKENS = new Set(["最新", "最新素材"]);
const GENERATED_FILE_TOKENS = new Set(["最近生成", "最新生成"]);

export function getAgentFileReferenceKind(reference) {
  const value = text(reference);
  return LATEST_FILE_TOKENS.has(value) ? "latest" : GENERATED_FILE_TOKENS.has(value) ? "generated" : null;
}

function generatedMusicFile(file) {
  return file.source === "suno" || file.generationProvider === "yinchao" || Boolean(file.sunoTaskId || file.sunoRequestId || file.sunoTrackId);
}

function text(value) {
  return String(value ?? "").trim();
}

function lower(value) {
  return text(value).toLocaleLowerCase();
}

function isCurrentReference(value) {
  return CURRENT_TOKENS.has(text(value));
}

function indexedReference(value) {
  const match = text(value).match(/第\s*(\d+)\s*(?:条|轨|轨道|个|段|片段|个插件)?/);
  return match ? Math.max(0, Number(match[1]) - 1) : null;
}

function uniqueReference(items, reference) {
  if (items.length > 1) {
    const error = new Error(`“${text(reference)}”对应多个对象，请指定稳定 ID：${items.slice(0, 8).map(item => `${item.track?.name ? `${item.track.name} / ` : ""}${item.name || item.label || "对象"} (${item.id})`).join("、")}`);
    error.code = "ambiguous-reference";
    error.candidates = items.slice(0, 8).map(item => ({ id: item.id, name: item.name || item.label || "", trackId: item.track?.id }));
    throw error;
  }
  return items[0] || null;
}

function findByReference(items, reference, { aliases = new Map(), currentId = "" } = {}) {
  const raw = text(reference);
  if (!raw) return null;
  if (isCurrentReference(raw) && currentId) return items.find((item) => item.id === currentId) || null;
  const direct = items.find((item) => item.id === raw);
  if (direct) return direct;
  const aliasId = aliases.get(lower(raw));
  if (aliasId) return items.find((item) => item.id === aliasId) || null;
  const index = indexedReference(raw);
  if (index !== null && items[index]) return items[index];
  const normalized = lower(raw);
  const exact = items.filter((item) => lower(item.name) === normalized);
  if (exact.length) return uniqueReference(exact, raw);
  const partial = items.filter((item) => lower(item.name) && (lower(item.name).includes(normalized) || normalized.includes(lower(item.name))));
  return uniqueReference(partial, raw);
}

function trackItems(store) {
  return Array.isArray(store?.project?.tracks) ? store.project.tracks : [];
}

function returnItems(store) {
  return Array.isArray(store?.project?.returns) ? store.project.returns : [];
}

function trackAliases(store) {
  const tracks = trackItems(store);
  const aliases = new Map();
  const audioTracks = tracks.filter((track) => track.kind === "audio");
  if (audioTracks[0]) {
    for (const alias of ["主轨", "主音轨", "main", "main track"]) aliases.set(alias, audioTracks[0].id);
  }
  tracks.forEach((track, index) => {
    for (const alias of [`音轨${index + 1}`, `轨道${index + 1}`, `track ${index + 1}`]) aliases.set(alias, track.id);
  });
  return aliases;
}

export function resolveAgentTrack(store, reference, { fallbackSelected = true } = {}) {
  const tracks = trackItems(store);
  return findByReference(tracks, reference, {
    aliases: trackAliases(store),
    currentId: fallbackSelected ? store.project.selectedTrackId : "",
  });
}

export function resolveAgentFile(store, reference, { fallbackLatest = true } = {}) {
  const files = Array.isArray(store?.project?.files) ? store.project.files : [];
  const raw = text(reference);
  if (!raw) return fallbackLatest ? files[0] || null : null;
  const direct = files.find((file) => file.id === raw);
  if (direct) return direct;
  const kind = getAgentFileReferenceKind(raw);
  if (kind === "latest") return files[0] || null;
  if (kind === "generated") return files.find(generatedMusicFile) || null;
  const normalized = lower(raw);
  const exact = files.filter((file) => lower(file.name) === normalized);
  if (exact.length) return uniqueReference(exact, raw);
  const partial = files.filter((file) => lower(file.name).includes(normalized));
  return uniqueReference(partial, raw);
}

function allClips(store) {
  const files = new Map((store.project.files || []).map((file) => [file.id, file]));
  return trackItems(store).flatMap((track) => (track.clips || []).map((clip) => ({
    ...clip,
    track,
    file: files.get(clip.fileId) || null,
  })));
}

export function resolveAgentClip(store, reference, { fallbackSelected = true } = {}) {
  const clips = allClips(store);
  const selectedId = fallbackSelected ? store.project.selectedClipId : "";
  if (!text(reference) && selectedId) return clips.find((clip) => clip.id === selectedId) || null;
  if (isCurrentReference(reference) && selectedId) return clips.find((clip) => clip.id === selectedId) || null;
  const raw = text(reference);
  const direct = clips.find((clip) => clip.id === raw);
  if (direct) return direct;
  const normalized = lower(raw);
  const exact = clips.filter(clip => lower(clip.file?.name) === normalized);
  if (exact.length) return uniqueReference(exact, raw);
  const matches = clips.filter((clip) => lower(clip.file?.name).includes(normalized));
  return uniqueReference(matches, raw);
}

export function resolveAgentReturn(store, reference) {
  const returns = returnItems(store);
  if (!text(reference)) return null;
  return findByReference(returns, reference, {
    aliases: new Map([["混响", "return-reverb"], ["reverb", "return-reverb"]]),
    currentId: store.project.selectedTrackId || "",
  });
}

export function resolveAgentEffect(store, reference, trackReference = "") {
  const owners = [...trackItems(store), ...returnItems(store)];
  const raw = text(reference);
  // A stable instance ID is global unless the caller explicitly scoped its owner.
  if (!text(trackReference) && raw) {
    const owner = owners.find(item => item.effects?.some(effect => effect.id === raw));
    if (owner) return { ...normalizeEffectInstance(owner.effects.find(effect => effect.id === raw)), track: owner };
  }
  const track = text(trackReference)
    ? resolveAgentTrack(store, trackReference) || resolveAgentReturn(store, trackReference)
    : owners.find(item => item.id === store.project.selectedTrackId && item.effects?.length)
      || owners.find(item => item.effects?.some(effect => effect.id === store.project.selectedEffectId));
  if (text(trackReference) && !track) return null;
  const candidates = track
    ? [{ track, effects: track.effects || [] }]
    : owners.map((item) => ({ track: item, effects: item.effects || [] }));
  const effects = candidates.flatMap(({ track: owner, effects: ownerEffects }) => ownerEffects.map((effect) => ({
    ...normalizeEffectInstance(effect),
    track: owner,
  })));
  if (!raw || isCurrentReference(raw)) {
    const selected = effects.find(effect => effect.id === store.project.selectedEffectId);
    return selected || uniqueReference(effects, raw || "当前插件");
  }
  if (["第一个插件", "第一个效果器"].includes(raw)) return effects[0] || null;
  const direct = effects.find((effect) => effect.id === raw);
  if (direct) return direct;
  const plugins = effects.filter(effect => effect.pluginId === raw);
  if (plugins.length) return uniqueReference(plugins, raw);
  const normalized = lower(raw);
  const exact = effects.filter(effect => lower(effect.name) === normalized);
  if (exact.length) return uniqueReference(exact, raw);
  const matches = effects.filter((effect) => lower(effect.name).includes(normalized) || lower(effect.pluginId).includes(normalized));
  return uniqueReference(matches, raw);
}

export function resolveAgentPlugin(reference) {
  const plugins = listEffectPlugins();
  const raw = text(reference);
  if (!raw) return null;
  const direct = plugins.find((plugin) => plugin.id === raw);
  if (direct) return direct;
  const normalized = lower(raw);
  const exact = plugins.filter((plugin) => lower(plugin.name) === normalized);
  if (exact.length) return uniqueReference(exact, raw);
  const matches = plugins.filter((plugin) => lower(plugin.name).includes(normalized));
  return uniqueReference(matches, raw);
}

function resolveId(next, key, resolver, ...options) {
  if (next[key] === undefined || next[key] === null || next[key] === "") return;
  const found = resolver(next[key], ...options);
  if (found?.id) next[key] = found.id;
}

function projectBpm(store) {
  const bpm = Number(store?.project?.bpm);
  return Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
}

function secondsToBeats(store, value) {
  const seconds = numericAlias(value, "秒数");
  if (seconds < 0) throw new Error("秒数必须是有效非负数");
  return secondsToBeat(seconds, store.project.tempoMap, projectBpm(store));
}

function numericAlias(value, label) {
  if (!["number", "string"].includes(typeof value) || value === "" || (typeof value === "string" && !value.trim()) || !Number.isFinite(Number(value))) throw new Error(`${label}必须是有效数值`);
  return Number(value);
}

function normalizeAgentUnits(store, name, next) {
  if (name === "set_track_volume" || name === "set_master_volume" || name === "batch_set_track_mix") {
    if (next.volume === undefined && next.volumeDb !== undefined) {
      next.volume = 10 ** (numericAlias(next.volumeDb, "音量 dB") / 20);
    }
    if (next.volume === undefined && next.volumePercent !== undefined) {
      next.volume = numericAlias(next.volumePercent, "音量百分比") / 100;
    }
  }
  if ((name === "set_track_pan" || name === "batch_set_track_mix") && next.pan === undefined) {
    if (next.panPercent !== undefined) next.pan = numericAlias(next.panPercent, "声像百分比") / 100;
  }
  if (name === "set_bpm" && next.bpm === undefined && next.tempo !== undefined) {
    next.bpm = next.tempo;
  }
  if (name === "set_grid_division" && next.division === undefined && next.divisionBeats !== undefined) {
    next.division = next.divisionBeats;
  }

  const beatAliases = [
    ["startBeat", "startSeconds"],
    ["endBeat", "endSeconds"],
  ];
  if ([
    "add_clip_to_track",
    "add_clip_to_new_track",
    "begin_midi_take",
    "finish_midi_take",
    "set_loop",
    "set_time_selection",
    "delete_time_selection",
    "add_midi_note",
    "clear_midi_notes_range",
    "transpose_midi_notes",
    "set_midi_velocity",
    "transform_midi_notes",
  ].includes(name)) {
    for (const [beatKey, secondsKey] of beatAliases) {
      if (next[beatKey] === undefined && next[secondsKey] !== undefined) {
        next[beatKey] = secondsToBeats(store, next[secondsKey]);
      }
    }
  }
  if (name === "add_midi_note" && next.durationBeats === undefined && next.durationSeconds !== undefined) {
    const start = numericAlias(next.startBeat ?? 0, "起始拍");
    const duration = numericAlias(next.durationSeconds, "音符时长");
    if (start < 0 || duration <= 0) throw new Error("起始拍必须非负，音符时长必须是有效正数");
    const at = beatToSeconds(start, store.project.tempoMap, projectBpm(store));
    next.durationBeats = secondsToBeats(store, at + duration) - start;
  }
  if (name === "split_clip" && next.atBeat === undefined && next.atSeconds !== undefined) {
    next.atBeat = secondsToBeats(store, next.atSeconds);
  }
  if (name === "move_clip" && next.startBeat === undefined && next.startSeconds !== undefined) {
    next.startBeat = secondsToBeats(store, next.startSeconds);
  }

  if (name === "set_plugin_param") {
    if (next.value === undefined && next.paramValue !== undefined) next.value = next.paramValue;
    if (next.value === undefined && next.valueDb !== undefined) next.value = next.valueDb;
    if (next.value === undefined && next.valueHz !== undefined) next.value = next.valueHz;
    if (next.value === undefined && next.valueSeconds !== undefined) next.value = next.valueSeconds;
    if (next.value === undefined && next.valuePercent !== undefined) next.value = numericAlias(next.valuePercent, "参数百分比") / 100;
  }
  return next;
}

export function resolveAgentToolArgs(store, name, args = {}, { deferFileReference = false } = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("工具参数必须是有效对象");
  for (const key of ["trackId", "clipId", "effectId", "fileId", "returnId", "pluginId", "paramId"]) {
    if (args[key] !== undefined && (typeof args[key] !== "string" || !args[key].trim())) throw new Error(`${name}.${key} 必须是非空字符串`);
  }
  const next = normalizeAgentUnits(store, name, { ...(args || {}) });
  if (name === "edit_song_section" && next.sectionId !== undefined) next.sectionId = resolveSongSection(store, next.sectionId, { allowName: true }).id;
  if (name === "create_accompaniment" && next.sourceSectionId !== undefined) next.sourceSectionId = resolveSongSection(store, next.sourceSectionId, { allowName: true }).id;
  const selectedTrack = resolveAgentTrack(store, "当前") || resolveAgentReturn(store, "当前");
  const trackReference = next.trackId || (selectedTrack ? "当前" : "");
  if (next.trackId !== undefined || ["set_track_volume", "set_track_pan", "set_track_send_reverb", "set_master_limiter"].includes(name)) {
    const track = resolveAgentTrack(store, trackReference) || resolveAgentReturn(store, trackReference);
    if (track) next.trackId = track.id;
  }
  for (const key of ["sourceTrackId", "targetTrackId"]) resolveId(next, key, (value) => resolveAgentTrack(store, value, { fallbackSelected: false }));
  if (Array.isArray(next.trackIds)) {
    next.trackIds = next.trackIds.map((value) => resolveAgentTrack(store, value, { fallbackSelected: false })?.id || value);
  }
  if (Array.isArray(next.sourceTrackIds)) {
    next.sourceTrackIds = next.sourceTrackIds.map((value) => resolveAgentTrack(store, value, { fallbackSelected: false })?.id || value);
  }
  for (const key of ["clipId", "leftClipId", "rightClipId"]) resolveId(next, key, (value) => resolveAgentClip(store, value));
  if (!(deferFileReference && getAgentFileReferenceKind(next.fileId))) resolveId(next, "fileId", (value) => resolveAgentFile(store, value));
  if ((name === "analyze_audio_file" || name === "analyze_music_file" || name === "align_lrc") && !next.fileId) {
    const selectedClip = resolveAgentClip(store, "当前");
    if (selectedClip?.fileId) next.fileId = selectedClip.fileId;
  }
  resolveId(next, "returnId", (value) => resolveAgentReturn(store, value));
  resolveId(next, "busId", (value) => resolveAgentTrack(store, value, { fallbackSelected: false }));
  resolveId(next, "effectId", (value) => resolveAgentEffect(store, value, next.trackId));
  if (next.effectId && !next.trackId) {
    const effect = resolveAgentEffect(store, next.effectId);
    if (effect) next.trackId = effect.track.id;
  }
  resolveId(next, "pluginId", (value) => resolveAgentPlugin(value));
  if (next.effectId && next.paramId) {
    const effect = resolveAgentEffect(store, next.effectId, next.trackId);
    const params = getEffectDefinition(effect?.pluginId)?.params || [];
    const param = params.find((item) => item.id === next.paramId)
      || uniqueReference(params.filter(item => lower(item.label) === lower(next.paramId)), next.paramId)
      || uniqueReference(params.filter((item) => lower(item.label).includes(lower(next.paramId))), next.paramId);
    if (param) next.paramId = param.id;
  }
  const trackForTake = resolveAgentTrack(store, next.trackId || "当前");
  if (next.takeId && trackForTake?.takes) {
    const take = trackForTake.takes.find((item) => item.id === next.takeId)
      || uniqueReference(trackForTake.takes.filter((item) => lower(item.name) === lower(next.takeId)), next.takeId);
    if (take) next.takeId = take.id;
  }
  return next;
}

function effectContext(effect) {
  const normalized = normalizeEffectInstance(effect);
  const definition = getEffectDefinition(normalized.pluginId);
  return {
    id: normalized.id,
    name: normalized.name,
    pluginId: normalized.pluginId,
    provider: normalized.provider,
    format: normalized.format,
    bypass: Boolean(normalized.bypass),
    params: (definition?.params || []).map((param) => ({
      id: param.id,
      label: param.label,
      value: normalized.params?.[param.id] ?? param.value,
      unit: param.unit || "",
      ...getPluginParameterCapability(normalized, param),
    })),
  };
}

function trackContext(store, track, index, fileMap = new Map((store.project.files || []).map((file) => [file.id, file])), bpm = Number(store.project.bpm) || 120) {
  const aliases = [
    index === 0 && track.kind === "audio" ? "主轨" : null,
    `${track.kind === "midi" ? "MIDI" : track.kind === "bus" ? "总线" : "音轨"}${index + 1}`,
  ].filter(Boolean);
  return {
    id: track.id,
    name: track.name,
    kind: track.kind,
    aliases,
    busId: track.busId || null,
    volume: track.volume,
    pan: track.pan,
    mute: Boolean(track.mute),
    solo: Boolean(track.solo),
    clipCount: (track.clips || []).length,
    clips: (track.clips || []).map((clip) => ({
      id: clip.id,
      fileId: clip.fileId,
      fileName: fileMap.get(clip.fileId)?.name || "未命名素材",
      startBeat: clip.startBeat,
      durationSec: clip.durationSec,
      endBeat: Number(clip.startBeat || 0) + Number(clip.durationSec || 0) * bpm / 60,
      offsetSec: clip.offsetSec || 0,
    })),
    effects: (track.effects || []).map(effectContext),
    automation: {
      volume: (track.automation?.volume || []).length,
      pan: (track.automation?.pan || []).length,
      plugins: Object.values(track.automation?.plugins || {}).reduce(
        (total, params) => total + Object.values(params || {}).reduce((count, points) => count + (points || []).length, 0), 0
      ),
    },
    midi: track.kind === "midi" ? {
      noteCount: (track.midiNotes || []).length,
      takeCount: (track.takes || []).length,
      instrument: track.instrumentConfig || null,
    } : null,
  };
}

export function buildAgentProjectContext(store) {
  const project = store?.project || {};
  const latestGeneratedFile = (project.files || []).find(generatedMusicFile);
  const fileMap = new Map((project.files || []).map((file) => [file.id, file]));
  const bpm = Number(project.bpm) || 120;
  const tracks = trackItems(store).map((track, index) => trackContext(store, track, index, fileMap, bpm));
  const returns = returnItems(store).map((track) => ({
    id: track.id,
    name: track.name,
    kind: "return",
    volume: track.volume,
    pan: track.pan,
    effects: (track.effects || []).map(effectContext),
  }));
  const selectedTrack = tracks.find((track) => track.id === project.selectedTrackId)
    || returns.find((track) => track.id === project.selectedTrackId) || null;
  const selectedClip = allClips(store).find((clip) => clip.id === project.selectedClipId) || null;
  return {
    schemaVersion: project.schemaVersion || 9,
    name: project.name || "未命名工程",
    bpm: project.bpm,
    timeSignature: project.timeSignature || [4, 4],
    gridDivision: project.gridDivision,
    loop: project.loop || null,
    timeSelection: project.timeSelection || null,
    ...(project.songSections ? { songSections: structuredClone(project.songSections) } : {}),
    selectedTrack: selectedTrack ? { id: selectedTrack.id, name: selectedTrack.name, kind: selectedTrack.kind } : null,
    selectedClip: selectedClip ? {
      id: selectedClip.id,
      fileId: selectedClip.fileId,
      fileName: selectedClip.file?.name || "未命名素材",
      trackId: selectedClip.track.id,
      trackName: selectedClip.track.name,
    } : null,
    tracks,
    returns,
    files: (project.files || []).map((file, index) => ({
      id: file.id,
      name: file.name,
      source: file.source,
      durationSec: file.durationSec,
      latest: index === 0,
      latestGenerated: file === latestGeneratedFile,
    })),
    references: {
      track: "可使用 id、名称、主轨、音轨1、当前轨道等引用音轨。",
      clip: "可使用 id、素材名、当前片段、最新素材等引用对象。",
      effect: "可使用 id、插件名、第一个插件等引用效果器。",
    },
  };
}
