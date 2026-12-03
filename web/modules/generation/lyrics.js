import { checkTask, waitForTask } from "./task-control.js";

function encodeTextForDownload(value) {
  return `data:text/plain;charset=utf-8,${encodeURIComponent(String(value || ""))}`;
}

export function buildLrcDownloadUri(lrc) {
  return encodeTextForDownload(lrc);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

function writeAscii(view, offset, value) {
  for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
}

function audioBufferToWavBlob(audioBuffer) {
  const channels = Math.max(1, Math.min(2, audioBuffer.numberOfChannels || 1));
  const frames = audioBuffer.length;
  const bytesPerSample = 2;
  const dataSize = frames * channels * bytesPerSample;
  const output = new ArrayBuffer(44 + dataSize);
  const view = new DataView(output);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, audioBuffer.sampleRate, true);
  view.setUint32(28, audioBuffer.sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const channelData = Array.from({ length: channels }, (_, index) => audioBuffer.getChannelData(index));
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = Math.max(-1, Math.min(1, channelData[channel][frame] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([output], { type: "audio/wav" });
}

async function normalizeAudioForAlignment(audioFile, options) {
  checkTask(options);
  if (!audioFile?.objectUrl) throw new Error("当前音频素材不可用，请重新导入后再打轴");
  const response = await fetch(audioFile.objectUrl, { signal: options.signal });
  checkTask(options);
  if (!response.ok) throw new Error("读取当前音频素材失败");
  const source = await response.blob();
  checkTask(options);
  const AudioContextClass = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!AudioContextClass) throw new Error("当前浏览器不支持音频解码，无法提交精准打轴");
  const context = new AudioContextClass(1, 1, 44100);
  try {
    const decoded = await context.decodeAudioData((await source.arrayBuffer()).slice(0));
    checkTask(options);
    return audioBufferToWavBlob(decoded);
  } finally {
    if (typeof context.close === "function") await context.close().catch(() => {});
  }
}

export async function alignLrcViaProxy({
  audioFile,
  lyrics,
  title = "",
  artist = "",
  album = "",
  offsetMs,
  staPuncMode = 3,
} = {}, options = {}) {
  const wav = await normalizeAudioForAlignment(audioFile, options);
  const audioBase64 = arrayBufferToBase64(await wav.arrayBuffer());
  await waitForTask(0, options);
  const response = await fetch("/api/lrc/align", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: options.signal,
    body: JSON.stringify({
      audioBase64,
      lyrics,
      title,
      artist,
      album,
      offsetMs,
      staPuncMode,
    }),
  });
  const data = await response.json().catch(() => ({}));
  checkTask(options);
  if (!response.ok) throw new Error(data.error || "火山引擎 LRC 打轴失败");
  if (!data.lrc) throw new Error("火山引擎未返回 LRC 内容");
  return {
    ...data,
    downloadUri: buildLrcDownloadUri(data.lrc),
  };
}

export async function generateLrcViaProxy({
  lyrics,
  title = "",
  artist = "",
  album = "",
  durationSeconds,
  timingMode = "auto",
  offsetMs,
} = {}, options = {}) {
  checkTask(options);
  const resp = await fetch("/api/lrc/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: options.signal,
    body: JSON.stringify({ lyrics, title, artist, album, durationSeconds, timingMode, offsetMs }),
  });
  const data = await resp.json().catch(() => ({}));
  checkTask(options);
  if (!resp.ok) throw new Error(data.error || "LRC 歌词生成失败");
  if (!data.lrc) throw new Error("LRC 接口未返回歌词内容");
  return {
    ...data,
    downloadUri: buildLrcDownloadUri(data.lrc),
  };
}
