/** 非破坏性音频时间伸缩与瞬态编辑的通用数学模型。 */

const MIN_DURATION_SEC = 0.05;
const MIN_PLAYBACK_RATE = 0.25;
const MAX_PLAYBACK_RATE = 4;

export function clipSourceDurationSec(clip = {}) {
  return Math.max(MIN_DURATION_SEC, Number(clip.sourceDurationSec) || Number(clip.durationSec) || MIN_DURATION_SEC);
}

export function clipTimelineDurationSec(clip = {}) {
  return Math.max(MIN_DURATION_SEC, Number(clip.durationSec) || clipSourceDurationSec(clip));
}

export function clipPlaybackRate(clip = {}) {
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, clipSourceDurationSec(clip) / clipTimelineDurationSec(clip)));
}

export function sourceOffsetAtTimelineOffset(clip, timelineOffsetSec = 0) {
  return Math.max(0, Number(clip?.offsetSec) || 0) + Math.max(0, Number(timelineOffsetSec) || 0) * clipPlaybackRate(clip);
}

export function sourceDurationForTimelineRange(clip, timelineDurationSec = 0) {
  return Math.max(MIN_DURATION_SEC, Math.max(0, Number(timelineDurationSec) || 0) * clipPlaybackRate(clip));
}

export function clampStretchedTimelineDuration(sourceDurationSec, targetDurationSec) {
  const source = Math.max(MIN_DURATION_SEC, Number(sourceDurationSec) || MIN_DURATION_SEC);
  return Math.max(source / MAX_PLAYBACK_RATE, Math.min(source / MIN_PLAYBACK_RATE, Number(targetDurationSec) || source));
}

export function timelineOffsetForSourceTime(clip, sourceTimeSec = 0) {
  return Math.max(0, (Math.max(0, Number(sourceTimeSec) || 0) - Math.max(0, Number(clip?.offsetSec) || 0)) / clipPlaybackRate(clip));
}

export function detectMonoTransients(samples, sampleRate, {
  frameSize = 1024,
  hopSize = 256,
  minSeparationSec = 0.045,
  maxMarkers = 96,
} = {}) {
  const source = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const rate = Math.max(8000, Number(sampleRate) || 44100);
  const frame = Math.max(64, Math.round(Number(frameSize) || 1024));
  const hop = Math.max(16, Math.min(frame, Math.round(Number(hopSize) || Math.floor(frame / 4))));
  if (source.length < frame) return [];

  const frames = [];
  let previousEnergy = 0;
  for (let start = 0; start + frame <= source.length; start += hop) {
    let energy = 0;
    for (let index = start; index < start + frame; index++) {
      const sample = Number(source[index]) || 0;
      energy += sample * sample;
    }
    const rms = Math.sqrt(energy / frame);
    const novelty = Math.max(0, rms - previousEnergy * 0.72);
    frames.push({ timeSec: start / rate, rms, novelty });
    previousEnergy = rms;
  }
  const positive = frames.map((item) => item.novelty).filter((value) => value > 0).sort((left, right) => left - right);
  if (!positive.length) return [];
  const middle = Math.floor(positive.length / 2);
  const median = positive.length % 2 ? positive[middle] : (positive[middle - 1] + positive[middle]) / 2;
  const mean = positive.reduce((sum, value) => sum + value, 0) / positive.length;
  const variance = positive.reduce((sum, value) => sum + (value - mean) ** 2, 0) / positive.length;
  const threshold = Math.max(0.0015, median * 2.4, mean + Math.sqrt(variance) * 1.25);
  const separation = Math.max(0.01, Number(minSeparationSec) || 0.045);
  const markers = [];
  for (let index = 1; index < frames.length - 1; index++) {
    const current = frames[index];
    if (current.novelty < threshold || current.rms < 0.002) continue;
    if (current.novelty < frames[index - 1].novelty || current.novelty < frames[index + 1].novelty) continue;
    const previous = markers.at(-1);
    if (previous && current.timeSec - previous.timeSec < separation) {
      if (current.novelty > previous.strength) markers[markers.length - 1] = { timeSec: current.timeSec, strength: current.novelty };
      continue;
    }
    markers.push({ timeSec: current.timeSec, strength: current.novelty });
    if (markers.length >= maxMarkers) break;
  }
  return markers;
}

export function detectBufferTransients(buffer, options = {}) {
  if (!buffer?.getChannelData || !buffer.length || !buffer.sampleRate) return [];
  const left = buffer.getChannelData(0);
  if (buffer.numberOfChannels < 2) return detectMonoTransients(left, buffer.sampleRate, options);
  const right = buffer.getChannelData(1);
  const mono = new Float32Array(Math.min(left.length, right.length));
  for (let index = 0; index < mono.length; index++) mono[index] = (left[index] + right[index]) * 0.5;
  return detectMonoTransients(mono, buffer.sampleRate, options);
}
