import { uid } from "../foundation/id.js";
import { validateChordTrack } from "../midi/chord-track.js";
import { validateSongSections } from "../foundation/song-sections.js";

export function validateProjectBundle(bundle, schemaVersion) {
  if (!bundle || bundle.format !== "ChatDawProject") throw new Error("不是有效的 ChatDaw 工程文件");
  const version = Number(bundle.version ?? bundle.schemaVersion ?? 1);
  if (!Number.isInteger(version) || version < 1 || version > schemaVersion) throw new Error(`不支持的 ChatDaw 工程版本：${bundle.version}`);
  if (!bundle.project || typeof bundle.project !== "object" || Array.isArray(bundle.project) || !Array.isArray(bundle.files)) throw new Error("工程文件结构不完整");
  if (bundle.project.tracks !== undefined && !Array.isArray(bundle.project.tracks)) throw new Error("工程音轨结构无效");
  if (bundle.project.files !== undefined && !Array.isArray(bundle.project.files)) throw new Error("工程素材清单结构无效");
  if (Object.hasOwn(bundle.project, "chordTrack")) validateChordTrack(bundle.project.chordTrack);
  if (Object.hasOwn(bundle.project, "songSections")) validateSongSections(bundle.project.songSections);
  const ids = new Set();
  for (const item of bundle.files) {
    if (!item || typeof item.id !== "string" || !item.id.trim() || typeof item.audioBase64 !== "string" || !item.audioBase64) throw new Error("工程素材缺少音频数据");
    if (ids.has(item.id)) throw new Error(`工程素材 ID 重复：${item.id}`);
    ids.add(item.id);
  }
  for (const file of bundle.project.files || []) {
    if (!file || !ids.has(file.id)) throw new Error(`工程素材缺失：${file?.name || file?.id || "未知素材"}`);
  }
  const inspectTrack = (track, depth = 0) => {
    if (!track || typeof track !== "object" || Array.isArray(track) || depth > 4) throw new Error("工程音轨结构无效");
    if (track.clips !== undefined && !Array.isArray(track.clips)) throw new Error("音轨片段结构无效");
    const required = (id) => { if (id && !ids.has(id)) throw new Error(`片段引用的素材缺失：${id}`); };
    for (const clip of track.clips || []) {
      if (!clip || typeof clip.fileId !== "string" || !clip.fileId) throw new Error("片段缺少素材引用");
      required(clip.fileId);
    }
    required(track.externalAudioFileId);
    if (track.freezeState?.status === "frozen") {
      required(track.freezeState.renderedFileId);
      if (track.freezeState.sourceTrack) inspectTrack(track.freezeState.sourceTrack, depth + 1);
    }
  };
  (bundle.project.tracks || []).forEach(track => inspectTrack(track));
  return version;
}

export async function readAudioDuration(blob) {
  const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Context) throw new Error("当前浏览器不支持音频解码");
  const context = new Context(1, 1, 44100);
  let buffer;
  try { buffer = await context.decodeAudioData(await blob.arrayBuffer()); }
  catch { throw new Error("所选文件无法解码为音频"); }
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error("音频数据为空或无法解码");
  return buffer.duration;
}

export async function prepareBundleMedia(files) {
  const batch = globalThis.crypto?.randomUUID?.() || uid("bundle");
  const prepared = [];
  for (const [index, item] of files.entries()) {
    let blob, durationSec;
    try {
      const binary = atob(item.audioBase64);
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      blob = new Blob([bytes], { type: item.mimeType || "application/octet-stream" });
      durationSec = await readAudioDuration(blob);
    } catch { throw new Error(`工程素材无法解码：${item.name || item.id}`); }
    prepared.push({ item, blob, durationSec, storageKey: `bundle:${batch}:${index}` });
  }
  return prepared;
}
