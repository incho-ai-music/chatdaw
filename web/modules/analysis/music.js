/** 本机音乐语义分析：节奏、主调/调式与三和弦时间线。原始音频不离开浏览器。 */
import { assertAnalysisNotAborted, prepareMusicInput, yieldAnalysis } from "./input.js";

const FFT_SIZE = 1024;
const HOP_SIZE = 512;
const MAX_ANALYSIS_SECONDS = 600;
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function pitchClass(value) {
  return ((value % 12) + 12) % 12;
}

function labelForKey(tonic, mode) {
  return `${NOTE_NAMES[pitchClass(tonic)]} ${mode === "minor" ? "小调" : "大调"}`;
}

function dot(a, b) {
  let total = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index++) total += a[index] * b[index];
  return total;
}

function l2Normalize(values) {
  const magnitude = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return magnitude > 1e-9 ? values.map((value) => value / magnitude) : values.map(() => 0);
}

function mean(values) {
  return values.reduce((total, value) => total + value, 0) / Math.max(1, values.length);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const midpoint = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[midpoint] : (sorted[midpoint - 1] + sorted[midpoint]) * 0.5;
}

function buildWindow(size) {
  const window = new Float32Array(size);
  for (let index = 0; index < size; index++) {
    window[index] = 0.5 - 0.5 * Math.cos((Math.PI * 2 * index) / (size - 1));
  }
  return window;
}

function buildBitReverse(size) {
  const result = new Uint16Array(size);
  const bits = Math.round(Math.log2(size));
  for (let index = 0; index < size; index++) {
    let source = index;
    let reversed = 0;
    for (let bit = 0; bit < bits; bit++) {
      reversed = (reversed << 1) | (source & 1);
      source >>>= 1;
    }
    result[index] = reversed;
  }
  return result;
}

function fft(real, imaginary, bitReverse) {
  const size = real.length;
  for (let index = 0; index < size; index++) {
    const reversed = bitReverse[index];
    if (reversed <= index) continue;
    [real[index], real[reversed]] = [real[reversed], real[index]];
    [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]];
  }
  for (let width = 2; width <= size; width *= 2) {
    const half = width / 2;
    const angle = (-2 * Math.PI) / width;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let offset = 0; offset < size; offset += width) {
      let twiddleReal = 1;
      let twiddleImaginary = 0;
      for (let index = 0; index < half; index++) {
        const even = offset + index;
        const odd = even + half;
        const oddReal = real[odd] * twiddleReal - imaginary[odd] * twiddleImaginary;
        const oddImaginary = real[odd] * twiddleImaginary + imaginary[odd] * twiddleReal;
        const evenReal = real[even];
        const evenImaginary = imaginary[even];
        real[even] = evenReal + oddReal;
        imaginary[even] = evenImaginary + oddImaginary;
        real[odd] = evenReal - oddReal;
        imaginary[odd] = evenImaginary - oddImaginary;
        const nextReal = twiddleReal * stepReal - twiddleImaginary * stepImaginary;
        twiddleImaginary = twiddleReal * stepImaginary + twiddleImaginary * stepReal;
        twiddleReal = nextReal;
      }
    }
  }
}

function createBinPitchClasses(sampleRate) {
  const classes = new Int8Array(FFT_SIZE / 2 + 1).fill(-1);
  const weights = new Float32Array(FFT_SIZE / 2 + 1);
  for (let bin = 1; bin < classes.length; bin++) {
    const frequency = (bin * sampleRate) / FFT_SIZE;
    if (frequency < 55 || frequency > 2100) continue;
    const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
    classes[bin] = pitchClass(midi);
    // 对低频作轻微补偿，避免高次谐波完全淹没根音。
    weights[bin] = clamp(1.35 - Math.log2(frequency / 55) * 0.13, 0.45, 1.25);
  }
  return { classes, weights };
}

function chromaForFrame(samples, start, state) {
  const { window, real, imaginary, bitReverse, binPitchClasses } = state;
  let energy = 0;
  for (let index = 0; index < FFT_SIZE; index++) {
    const sample = samples[start + index] || 0;
    real[index] = sample * window[index];
    imaginary[index] = 0;
    energy += sample * sample;
  }
  fft(real, imaginary, bitReverse);
  const chroma = new Float32Array(12);
  let total = 0;
  for (let bin = 1; bin < real.length / 2; bin++) {
    const targetClass = binPitchClasses.classes[bin];
    if (targetClass < 0) continue;
    const magnitude = Math.sqrt(real[bin] * real[bin] + imaginary[bin] * imaginary[bin]);
    const weighted = Math.pow(magnitude / FFT_SIZE, 0.72) * binPitchClasses.weights[bin];
    chroma[targetClass] += weighted;
    total += weighted;
  }
  if (total > 1e-8) {
    for (let index = 0; index < chroma.length; index++) chroma[index] /= total;
  }
  return { chroma, rms: Math.sqrt(energy / FFT_SIZE) };
}

function buildKeyCandidates(globalChroma) {
  const chroma = l2Normalize([...globalChroma]);
  const candidates = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [["major", MAJOR_PROFILE], ["minor", MINOR_PROFILE]]) {
      const rotated = profile.map((_, index) => profile[pitchClass(index - tonic)]);
      candidates.push({
        tonic: NOTE_NAMES[tonic],
        tonicIndex: tonic,
        mode,
        label: labelForKey(tonic, mode),
        score: dot(chroma, l2Normalize(rotated)),
      });
    }
  }
  candidates.sort((left, right) => right.score - left.score);
  const best = candidates[0] || { tonic: "C", tonicIndex: 0, mode: "major", label: "C 大调", score: 0 };
  const next = candidates[1]?.score ?? 0;
  const confidence = clamp((best.score - next) * 4.8 + Math.max(0, best.score) * 0.34, 0.05, 0.96);
  return {
    best: { tonic: best.tonic, mode: best.mode, label: best.label, confidence: round(confidence) },
    candidates: candidates.slice(0, 3).map((item) => ({
      tonic: item.tonic,
      mode: item.mode,
      label: item.label,
      confidence: round(clamp((item.score + 1) / 2, 0, 1)),
    })),
  };
}

function estimateTempo(rmsValues, frameDuration) {
  if (rmsValues.length < 8) return { bpm: 120, confidence: 0.05, beatOffsetSec: 0 };
  const average = mean(rmsValues);
  const onset = rmsValues.map((value, index) => Math.max(0, value - (rmsValues[index - 1] ?? average)));
  const onsetAverage = mean(onset);
  const onsetDeviation = Math.sqrt(mean(onset.map((value) => (value - onsetAverage) ** 2)));
  const minLag = Math.max(2, Math.floor(60 / (180 * frameDuration)));
  const peakThreshold = onsetAverage + onsetDeviation * 0.42;
  const rawPeaks = [];
  for (let index = 1; index < onset.length - 1; index++) {
    if (onset[index] >= peakThreshold && onset[index] >= onset[index - 1] && onset[index] > onset[index + 1]) rawPeaks.push(index);
  }
  const peaks = [];
  for (const index of rawPeaks) {
    const previous = peaks.at(-1);
    if (previous === undefined || index - previous >= Math.max(2, Math.floor(minLag * 0.72))) {
      peaks.push(index);
    } else if (onset[index] > onset[previous]) {
      peaks[peaks.length - 1] = index;
    }
  }
  const intervals = peaks.slice(1).map((index, position) => index - peaks[position]).filter((value) => value >= minLag);
  if (intervals.length >= 3) {
    // 取平均而非单一帧间隔中位数，降低 FFT hop 的量化误差。
    const pulseLag = mean(intervals);
    const dispersion = median(intervals.map((value) => Math.abs(value - pulseLag)));
    const bpm = 60 / (pulseLag * frameDuration);
    const confidence = clamp((1 - dispersion / Math.max(1, pulseLag)) * Math.min(0.88, 0.35 + intervals.length / 20), 0.1, 0.9);
    if (bpm >= 60 && bpm <= 180 && confidence >= 0.35) {
      return { bpm: round(bpm, 1), confidence: round(confidence), beatOffsetSec: round(peaks[0] * frameDuration) };
    }
  }
  const centered = onset.map((value) => value - onsetAverage);
  const maxLag = Math.min(centered.length - 2, Math.ceil(60 / (60 * frameDuration)));
  let best = { lag: Math.round(60 / (120 * frameDuration)), score: -Infinity };
  const scores = [];
  let scoreSum = 0;
  let scoreCount = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let value = 0;
    for (let index = lag; index < centered.length; index++) value += centered[index] * centered[index - lag];
    value /= Math.max(1, centered.length - lag);
    scores.push({ lag, score: value });
    scoreSum += Math.max(0, value);
    scoreCount += 1;
    if (value > best.score) best = { lag, score: value };
  }
  // 自相关常把 120 BPM 的整拍重复误判为 60 BPM。若半拍候选仍有足够的周期性，
  // 优先保留更接近实际律动密度的较短周期。
  const halfLag = Math.max(minLag, Math.round(best.lag / 2));
  const halfCandidate = scores.find((item) => item.lag === halfLag);
  if (halfCandidate && halfCandidate.score > 0 && halfCandidate.score >= best.score * 0.52) best = halfCandidate;
  const bpm = clamp(60 / (best.lag * frameDuration), 60, 180);
  const base = Math.max(1e-9, scoreSum / Math.max(1, scoreCount));
  const confidence = clamp((best.score / base - 1) / 5, 0.05, 0.9);
  let peakIndex = 0;
  for (let index = 1; index < onset.length; index++) {
    if (onset[index] > onset[peakIndex]) peakIndex = index;
  }
  return { bpm: round(bpm, 1), confidence: round(confidence), beatOffsetSec: round(peakIndex * frameDuration) };
}

function scoreChord(chroma, tonic, quality) {
  const third = pitchClass(tonic + (quality === "minor" ? 3 : 4));
  const fifth = pitchClass(tonic + 7);
  let score = chroma[tonic] * 1.16 + chroma[third] * 1.02 + chroma[fifth] * 0.86;
  let nonChord = 0;
  for (let index = 0; index < 12; index++) {
    if (![tonic, third, fifth].includes(index)) nonChord += chroma[index];
  }
  score -= nonChord * 0.22;
  return score;
}

function bestChord(chroma, signal) {
  if (signal < 1e-5) return { symbol: "N.C.", root: null, quality: "none", score: 0, confidence: 0 };
  const candidates = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const quality of ["major", "minor"]) {
      candidates.push({ tonic, quality, score: scoreChord(chroma, tonic, quality) });
    }
  }
  candidates.sort((left, right) => right.score - left.score);
  const best = candidates[0];
  const second = candidates[1] || { score: 0 };
  const confidence = clamp((best.score - second.score) * 5 + best.score * 0.45, 0.08, 0.95);
  return {
    symbol: `${NOTE_NAMES[best.tonic]}${best.quality === "minor" ? "m" : ""}`,
    root: NOTE_NAMES[best.tonic],
    quality: best.quality,
    score: best.score,
    confidence: round(confidence),
  };
}

function buildChordTimeline(frames, tempo, durationSec) {
  const secondsPerBeat = 60 / Math.max(1, tempo.bpm || 120);
  const segmentSeconds = clamp(secondsPerBeat * 2, 0.62, 2.2);
  const startOffset = Math.max(0, tempo.beatOffsetSec || 0);
  const ranges = [];
  for (let startSec = 0; startSec < durationSec - 0.05; startSec += segmentSeconds) {
    const endSec = Math.min(durationSec, startSec + segmentSeconds);
    const chroma = new Array(12).fill(0);
    let signal = 0;
    let count = 0;
    for (const frame of frames) {
      if (frame.timeSec < startSec || frame.timeSec >= endSec) continue;
      signal += frame.rms;
      count += 1;
      for (let index = 0; index < 12; index++) chroma[index] += frame.chroma[index];
    }
    if (!count) continue;
    for (let index = 0; index < 12; index++) chroma[index] /= count;
    ranges.push({ startSec, endSec, chord: bestChord(chroma, signal / count) });
  }
  // 简单平滑：去除夹在同一和弦之间的单段抖动。
  for (let index = 1; index < ranges.length - 1; index++) {
    const previous = ranges[index - 1].chord;
    const current = ranges[index].chord;
    const next = ranges[index + 1].chord;
    if (previous.symbol === next.symbol && previous.symbol !== current.symbol && current.confidence < 0.45) {
      ranges[index].chord = { ...previous, confidence: Math.min(previous.confidence, next.confidence) };
    }
  }
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && previous.symbol === range.chord.symbol) {
      previous.endSec = range.endSec;
      previous.endAnalysisBeat = (range.endSec - startOffset) / secondsPerBeat;
      previous.confidence = round((previous.confidence + range.chord.confidence) * 0.5);
      continue;
    }
    merged.push({
      startSec: range.startSec,
      endSec: range.endSec,
      startAnalysisBeat: (range.startSec - startOffset) / secondsPerBeat,
      endAnalysisBeat: (range.endSec - startOffset) / secondsPerBeat,
      symbol: range.chord.symbol,
      root: range.chord.root,
      quality: range.chord.quality,
      confidence: range.chord.confidence,
    });
  }
  return merged
    .filter((item) => item.endSec - item.startSec >= 0.12)
    .map((item) => ({ ...item, startSec: round(item.startSec), endSec: round(item.endSec), startAnalysisBeat: round(item.startAnalysisBeat), endAnalysisBeat: round(item.endAnalysisBeat) }));
}

function summarizeChords(chords) {
  const durations = new Map();
  for (const chord of chords) {
    if (chord.symbol === "N.C.") continue;
    durations.set(chord.symbol, (durations.get(chord.symbol) || 0) + (chord.endSec - chord.startSec));
  }
  return [...durations.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([symbol, durationSec]) => ({ symbol, durationSec: round(durationSec) }));
}

/**
 * 分析任意 PCM 声道数据。该出口也用于离线测试；不会访问 DOM 或网络。
 */
export async function analyzeMusicPcm({ channels = [], sampleRate = 44100, durationSec, onProgress, maxAnalysisSeconds = MAX_ANALYSIS_SECONDS, signal } = {}) {
  assertAnalysisNotAborted(signal);
  onProgress?.({ progress: 0.03, stage: "正在准备本机音频分析" });
  const prepared = await prepareMusicInput({ channels, sampleRate, durationSec, maxAnalysisSeconds, signal });
  const { mono, duration, analyzedDuration: cappedDuration, sampleRate: analysisRate } = prepared;
  if (mono.length < FFT_SIZE) throw new Error("音频时长过短，无法分析主调与和弦");

  const state = {
    window: buildWindow(FFT_SIZE),
    real: new Float32Array(FFT_SIZE),
    imaginary: new Float32Array(FFT_SIZE),
    bitReverse: buildBitReverse(FFT_SIZE),
    binPitchClasses: createBinPitchClasses(analysisRate),
  };
  const frameCount = Math.max(1, Math.floor((mono.length - FFT_SIZE) / HOP_SIZE) + 1);
  const frames = [];
  const globalChroma = new Float64Array(12);
  const rmsValues = [];
  for (let index = 0; index < frameCount; index++) {
    const start = index * HOP_SIZE;
    const result = chromaForFrame(mono, start, state);
    const timeSec = (start + FFT_SIZE * 0.5) / analysisRate;
    frames.push({ timeSec, chroma: result.chroma, rms: result.rms });
    rmsValues.push(result.rms);
    for (let chromaIndex = 0; chromaIndex < 12; chromaIndex++) globalChroma[chromaIndex] += result.chroma[chromaIndex] * Math.max(0.02, result.rms);
    if (index % 24 === 0) {
      onProgress?.({ progress: 0.08 + index / frameCount * 0.78, stage: "正在识别节奏、主调与和弦" });
      await yieldAnalysis(signal);
    }
  }
  onProgress?.({ progress: 0.9, stage: "正在整理和弦时间线" });
  assertAnalysisNotAborted(signal);
  if (![...globalChroma].every(Number.isFinite)) throw new Error("音频特征数值无效，无法生成分析结果");
  const key = buildKeyCandidates(globalChroma);
  const tempo = estimateTempo(rmsValues, HOP_SIZE / analysisRate);
  const chords = buildChordTimeline(frames, tempo, cappedDuration);
  const chordConfidence = median(chords.filter((item) => item.symbol !== "N.C.").map((item) => item.confidence));
  const warnings = [
    "结果基于本机音频特征估算，请以耳听和乐谱复核。",
    "拍号暂按 4/4 作为工程显示默认值，未做可靠拍号识别。",
    ...prepared.warnings,
  ];
  if (duration > cappedDuration + 0.01) warnings.push(`本次仅分析前 ${round(cappedDuration, 2)} 秒，素材总长 ${round(duration, 2)} 秒。`);
  if (key.best.confidence < 0.42) warnings.push("主调置信度较低，可能存在转调、弱调性或复杂和声。");
  if (tempo.confidence < 0.35) warnings.push("节奏周期性较弱，速度可能有半速或倍速歧义，请试听复核。");
  if (!chords.some((item) => item.symbol !== "N.C.")) warnings.push("未得到稳定的三和弦结果，建议改用人工和弦标注。 ");
  onProgress?.({ progress: 1, stage: "分析完成" });
  assertAnalysisNotAborted(signal);
  return {
    version: 1,
    provider: "browser-local",
    analyzedAt: new Date().toISOString(),
    durationSec: round(duration),
    analyzedDurationSec: round(cappedDuration),
    input: prepared.input,
    tempo: { ...tempo, source: "estimated" },
    meter: { numerator: 4, denominator: 4, confidence: 0, source: "default" },
    key: key.best,
    keyCandidates: key.candidates,
    chords,
    summary: {
      chordCount: chords.filter((item) => item.symbol !== "N.C.").length,
      chordConfidence: round(chordConfidence || 0),
      dominantChords: summarizeChords(chords),
    },
    warnings,
  };
}

export async function analyzeMusicBuffer(buffer, options = {}) {
  if (!buffer || typeof buffer.getChannelData !== "function") throw new Error("音频缓冲区不可用");
  if (!Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1 || buffer.numberOfChannels > 32) throw new Error("音频需要 1 至 32 个 PCM 声道");
  const channels = [];
  for (let index = 0; index < buffer.numberOfChannels; index++) channels.push(buffer.getChannelData(index));
  return analyzeMusicPcm({
    channels,
    sampleRate: buffer.sampleRate,
    durationSec: buffer.duration,
    ...options,
  });
}

export function chordToMidiPitches(chord, octave = 3) {
  if (!chord?.root || !["major", "minor"].includes(chord.quality)) return [];
  const root = NOTE_NAMES.indexOf(chord.root);
  if (root < 0) return [];
  const base = 12 * (Math.round(octave) + 1) + root;
  return [base, base + (chord.quality === "minor" ? 3 : 4), base + 7];
}
