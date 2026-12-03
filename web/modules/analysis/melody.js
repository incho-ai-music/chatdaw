import { PitchDetector } from "./vendor/pitchy.mjs";

export const HUMMING_MAX_SECONDS = 60;
const abortIfNeeded = signal => { if (signal?.aborted) throw new DOMException("旋律识别已取消", "AbortError"); };
const yieldTurn = () => new Promise(resolve => setTimeout(resolve, 0));

export async function analyzeHummingPcm({ samples, sampleRate }, { signal, onProgress } = {}) {
  abortIfNeeded(signal);
  if (!(samples instanceof Float32Array || samples instanceof Float64Array) || !samples.length
    || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error("无效的哼唱音频采样");
  const durationSec = samples.length / sampleRate;
  if (durationSec > HUMMING_MAX_SECONDS + 0.001) throw new Error("哼唱音频最长支持 60 秒，请先裁剪后导入");
  if (durationSec < 0.15) throw new Error("音频太短，无法识别旋律");
  let energy = 0;
  for (const value of samples) {
    if (!Number.isFinite(value)) throw new Error("哼唱采样包含无效数值");
    energy += value * value;
  }
  const rms = Math.sqrt(energy / samples.length);
  if (rms < 0.003) throw new Error("音频音量过低或没有声音，未生成 MIDI");
  // Average downsampling limits high-frequency energy before local pitch analysis.
  const rate = Math.min(16000, sampleRate), ratio = sampleRate / rate;
  const pcm = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < pcm.length; i++) {
    const from = Math.floor(i * ratio), to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0; for (let j = from; j < to; j++) sum += samples[j];
    pcm[i] = sum / (to - from);
  }
  const size = 2 ** Math.ceil(Math.log2(rate * 0.064)), hop = Math.round(rate * 0.01);
  const detector = PitchDetector.forFloat32Array(size), frame = new Float32Array(size), frames = [];
  detector.minVolumeAbsolute = 0.003;
  const gate = Math.max(0.003, Math.min(0.02, rms * 0.18));
  onProgress?.(0);
  for (let offset = 0, index = 0; offset < pcm.length; offset += hop, index++) {
    if (index % 32 === 0) { await yieldTurn(); abortIfNeeded(signal); onProgress?.(offset / pcm.length); }
    frame.fill(0); frame.set(pcm.subarray(offset, Math.min(pcm.length, offset + size)));
    let mean = 0; for (const value of frame) mean += value; mean /= size;
    let level = 0; for (let i = 0; i < size; i++) { frame[i] -= mean; level += frame[i] * frame[i]; }
    level = Math.sqrt(level / size);
    let midi = null, clarity = 0;
    if (level >= gate) {
      const [hz, quality] = detector.findPitch(frame, rate);
      const pitch = 69 + 12 * Math.log2(hz / 440);
      const rounded = Math.round(pitch);
      if (quality >= 0.86 && Number.isFinite(pitch) && rounded >= 36 && rounded <= 84) { midi = rounded; clarity = quality; }
    }
    frames.push({ time: Math.min(durationSec, (offset + size / 2) / rate), midi, level, clarity });
  }
  const smoothed = frames.map((frame, i) => {
    if (frame.midi === null) return frame;
    const neighbors = frames.slice(Math.max(0, i - 2), i + 3).filter(f => f.midi !== null).map(f => f.midi).sort((a, b) => a - b);
    return { ...frame, midi: neighbors[Math.floor(neighbors.length / 2)] };
  });
  const runs = []; let active = null;
  for (const frame of smoothed) {
    const time = Math.max(0, frame.time - hop / rate / 2);
    if (active && frame.midi !== active.pitch) { active.endSec = Math.min(durationSec, time); runs.push(active); active = null; }
    if (frame.midi !== null) {
      if (!active) active = { pitch: frame.midi, startSec: time, endSec: time, energy: 0, clarity: 0, frames: 0 };
      active.endSec = Math.min(durationSec, time + hop / rate); active.energy += frame.level; active.clarity += frame.clarity; active.frames++;
    }
  }
  if (active) runs.push(active);
  const merged = [];
  for (const run of runs.filter(run => run.endSec - run.startSec >= 0.04)) {
    const last = merged.at(-1);
    if (last && last.pitch === run.pitch && run.startSec - last.endSec <= 0.06) {
      last.endSec = run.endSec; last.energy += run.energy; last.clarity += run.clarity; last.frames += run.frames;
    } else merged.push({ ...run });
  }
  const stable = merged.filter(run => run.endSec - run.startSec >= 0.08);
  if (!stable.length) throw new Error("没有识别到稳定的单声部旋律，未生成 MIDI");
  const loudest = Math.max(...stable.map(run => run.energy / run.frames));
  const notes = stable.map(run => ({ pitch: run.pitch, startSec: run.startSec, durationSec: run.endSec - run.startSec,
    velocity: Math.max(1 / 127, Math.min(1, Math.round((0.25 + 0.7 * Math.sqrt(run.energy / run.frames / loudest)) * 127) / 127)),
    clarity: run.clarity / run.frames }));
  abortIfNeeded(signal); onProgress?.(1);
  return { method: "pitchy-mpm-4.1.0", durationSec, notes, minPitch: Math.min(...notes.map(n => n.pitch)), maxPitch: Math.max(...notes.map(n => n.pitch)),
    voicedRatio: Math.min(1, notes.reduce((sum, n) => sum + n.durationSec, 0) / durationSec), rms };
}
