/** 外部 MIDI 往返延迟测量：从返回 PCM 中检测测试音符的首个稳定起音。 */

export const CALIBRATION_STIMULUS_MS = 250;
export const CALIBRATION_NOTE_DURATION_MS = 120;

export function buildCalibrationStimulus({ leadMs = CALIBRATION_STIMULUS_MS, durationMs = CALIBRATION_NOTE_DURATION_MS } = {}) {
  const start = Math.max(0, Number(leadMs) || CALIBRATION_STIMULUS_MS);
  const duration = Math.max(20, Number(durationMs) || CALIBRATION_NOTE_DURATION_MS);
  return {
    pitch: 60,
    velocity: 0.8,
    startMs: start,
    endMs: start + duration,
  };
}

export function detectAudioOnset(samples, sampleRate, {
  threshold = 0.06,
  frameSize = 128,
  consecutiveFrames = 2,
  skipMs = 20,
} = {}) {
  const data = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
  const rate = Math.max(1, Number(sampleRate) || 44100);
  const frame = Math.max(16, Math.round(Number(frameSize) || 128));
  const required = Math.max(1, Math.round(Number(consecutiveFrames) || 2));
  const skip = Math.max(0, Math.floor((Number(skipMs) || 0) * rate / 1000));
  if (!data.length || skip >= data.length) return null;
  let noiseSum = 0;
  const noiseEnd = Math.min(data.length, Math.max(frame, skip));
  for (let index = 0; index < noiseEnd; index++) noiseSum += data[index] * data[index];
  const noiseRms = Math.sqrt(noiseSum / Math.max(1, noiseEnd));
  const gate = Math.max(Math.abs(Number(threshold) || 0.06), noiseRms * 4);
  let above = 0;
  for (let start = skip; start < data.length; start += frame) {
    const end = Math.min(data.length, start + frame);
    let sum = 0;
    for (let index = start; index < end; index++) sum += data[index] * data[index];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    if (rms >= gate) above += 1;
    else above = 0;
    if (above >= required) {
      const onsetSample = Math.max(skip, start - (required - 1) * frame);
      return {
        onsetMs: onsetSample / rate * 1000,
        onsetSample,
        rms,
        threshold: gate,
      };
    }
  }
  return null;
}

export function estimateRoundtripLatencyMs({ onsetMs, stimulusMs = CALIBRATION_STIMULUS_MS } = {}) {
  const detected = Number(onsetMs);
  const stimulus = Number(stimulusMs) || CALIBRATION_STIMULUS_MS;
  if (!Number.isFinite(detected)) return null;
  return Math.max(0, detected - stimulus);
}

export function summarizeRoundtripMeasurements(measurements = [], { maxLatencyMs = 2000 } = {}) {
  const rawMeasurements = Array.isArray(measurements) ? measurements : [];
  const valid = rawMeasurements
    .map((item) => ({
      ...item,
      latencyMs: Number(item?.latencyMs ?? item?.roundtripLatencyMs),
    }))
    .filter((item) => Number.isFinite(item.latencyMs) && item.latencyMs >= 0 && item.latencyMs <= maxLatencyMs);
  if (!valid.length) {
    return { accepted: [], rejected: rawMeasurements.length, medianMs: null, meanMs: null, minMs: null, maxMs: null, jitterMs: null };
  }
  const sorted = valid.map((item) => item.latencyMs).sort((a, b) => a - b);
  const center = median(sorted);
  const deviations = sorted.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  const mad = median(deviations);
  const tolerance = Math.max(8, mad * 3.5);
  const accepted = valid.filter((item) => Math.abs(item.latencyMs - center) <= tolerance);
  const acceptedValues = accepted.map((item) => item.latencyMs);
  const meanMs = acceptedValues.reduce((sum, value) => sum + value, 0) / Math.max(1, acceptedValues.length);
  const jitterMs = Math.sqrt(acceptedValues.reduce((sum, value) => sum + (value - meanMs) ** 2, 0) / Math.max(1, acceptedValues.length));
  return {
    accepted,
    rejected: rawMeasurements.length - accepted.length,
    medianMs: median(acceptedValues.slice().sort((a, b) => a - b)),
    meanMs,
    minMs: Math.min(...acceptedValues),
    maxMs: Math.max(...acceptedValues),
    jitterMs,
  };
}

export function appendRoundtripMeasurement(history = [], measurement, maxHistory = 8) {
  const next = Array.isArray(history) ? history.filter(Boolean).map((item) => ({ ...item })) : [];
  if (measurement && Number.isFinite(Number(measurement.latencyMs ?? measurement.roundtripLatencyMs))) {
    next.push({
      latencyMs: Math.max(0, Number(measurement.latencyMs ?? measurement.roundtripLatencyMs)),
      onsetMs: Number.isFinite(Number(measurement.onsetMs)) ? Number(measurement.onsetMs) : null,
      stimulusMs: Number.isFinite(Number(measurement.stimulusMs)) ? Number(measurement.stimulusMs) : CALIBRATION_STIMULUS_MS,
      sampleRate: Number.isFinite(Number(measurement.sampleRate)) ? Number(measurement.sampleRate) : 0,
      measuredAt: typeof measurement.measuredAt === "string" ? measurement.measuredAt : new Date().toISOString(),
    });
  }
  return next.slice(-Math.max(1, Math.min(32, Number(maxHistory) || 8)));
}

function median(values) {
  if (!values.length) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) * 0.5;
}
