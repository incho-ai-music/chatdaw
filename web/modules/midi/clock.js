/** 标准 MIDI Clock 事件与输出延迟补偿。 */

import { beatRangeToSeconds } from "../foundation/tempo-map.js";

export const MIDI_CLOCK_PPQN = 24;

export function normalizeMidiSync(sync = {}) {
  return {
    clockEnabled: Boolean(sync?.clockEnabled),
    startDelayMs: clamp(Number(sync?.startDelayMs), -2000, 2000, 0),
    outputLatencyMs: clamp(Number(sync?.outputLatencyMs), 0, 2000, 0),
    roundtripLatencyMs: clamp(Number(sync?.roundtripLatencyMs), 0, 2000, 0),
    lastMeasuredAt: typeof sync?.lastMeasuredAt === "string" ? sync.lastMeasuredAt : "",
    latencyMeasurements: Array.isArray(sync?.latencyMeasurements)
      ? sync.latencyMeasurements.slice(-8).map((item) => ({
        latencyMs: clamp(Number(item?.latencyMs ?? item?.roundtripLatencyMs), 0, 2000, 0),
        onsetMs: Number.isFinite(Number(item?.onsetMs)) ? Math.max(0, Number(item.onsetMs)) : null,
        stimulusMs: clamp(Number(item?.stimulusMs), 0, 10000, 250),
        sampleRate: Math.max(0, Number(item?.sampleRate) || 0),
        measuredAt: typeof item?.measuredAt === "string" ? item.measuredAt : "",
      }))
      : [],
    ppqn: MIDI_CLOCK_PPQN,
  };
}

export function applyMidiOutputTiming(timeMs, { startDelayMs = 0, outputLatencyMs = 0 } = {}) {
  return Math.max(0, Number(timeMs) + Number(startDelayMs || 0) - Math.max(0, Number(outputLatencyMs) || 0));
}

export function buildMidiClockEvents({
  startBeat = 0,
  endBeat = 64,
  bpm = 120,
  tempoMap = null,
  startDelayMs = 0,
  outputLatencyMs = 0,
  includeStop = true,
} = {}) {
  const safeStart = Math.max(0, Number(startBeat) || 0);
  const safeEnd = Math.max(safeStart, Number(endBeat) || 0);
  const safeBpm = Math.max(1, Number(bpm) || 120);
  const timing = { startDelayMs, outputLatencyMs };
  const events = [];
  if (safeStart > 0.0001) {
    const songPosition = Math.max(0, Math.min(0x3fff, Math.round(safeStart * 4)));
    events.push({ type: "song-position", data: [0xf2, songPosition & 0x7f, (songPosition >> 7) & 0x7f], timeMs: applyMidiOutputTiming(0, timing) });
    events.push({ type: "continue", data: [0xfb], timeMs: applyMidiOutputTiming(0, timing) });
  } else {
    events.push({ type: "start", data: [0xfa], timeMs: applyMidiOutputTiming(0, timing) });
  }
  const clockCount = Math.max(0, Math.ceil((safeEnd - safeStart) * MIDI_CLOCK_PPQN));
  for (let index = 0; index < clockCount; index++) {
    events.push({
      type: "clock",
      data: [0xf8],
      timeMs: applyMidiOutputTiming(beatRangeToSeconds(safeStart, safeStart + index / MIDI_CLOCK_PPQN, tempoMap, safeBpm) * 1000, timing),
    });
  }
  if (includeStop) {
    events.push({
      type: "stop",
      data: [0xfc],
      timeMs: applyMidiOutputTiming(beatRangeToSeconds(safeStart, safeEnd, tempoMap, safeBpm) * 1000, timing),
    });
  }
  const order = { start: 0, "song-position": 0, continue: 1, clock: 2, stop: 3 };
  return events.sort((a, b) => a.timeMs - b.timeMs || (order[a.type] ?? 9) - (order[b.type] ?? 9));
}

function clamp(value, min, max, fallback) {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : fallback));
}
