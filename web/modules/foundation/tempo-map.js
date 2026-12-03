/** Tempo Map 与时间轴秒数之间的确定性换算。 */

export function normalizeTempoMap(tempoMap = [], fallbackBpm = 120) {
  const safeFallback = Math.max(1, Number(fallbackBpm) || 120);
  const byBeat = new Map();
  for (const item of Array.isArray(tempoMap) ? tempoMap : []) {
    const beat = Math.max(0, Number(item?.beat) || 0);
    const bpm = Math.max(1, Number(item?.bpm) || safeFallback);
    byBeat.set(beat, { beat, bpm });
  }
  if (!byBeat.has(0)) byBeat.set(0, { beat: 0, bpm: safeFallback });
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}

export function beatToSeconds(beat, tempoMap = [], fallbackBpm = 120) {
  const target = Math.max(0, Number(beat) || 0);
  const points = normalizeTempoMap(tempoMap, fallbackBpm);
  let seconds = 0;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    if (target <= point.beat) break;
    const endBeat = Math.min(target, points[index + 1]?.beat ?? target);
    seconds += Math.max(0, endBeat - point.beat) * 60 / point.bpm;
    if (endBeat >= target) break;
  }
  return seconds;
}

export function secondsToBeat(seconds, tempoMap = [], fallbackBpm = 120) {
  let remaining = Math.max(0, Number(seconds) || 0);
  const points = normalizeTempoMap(tempoMap, fallbackBpm);
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    const nextBeat = points[index + 1]?.beat;
    if (!Number.isFinite(nextBeat)) return point.beat + remaining * point.bpm / 60;
    const segmentSeconds = (nextBeat - point.beat) * 60 / point.bpm;
    if (remaining <= segmentSeconds) return point.beat + remaining * point.bpm / 60;
    remaining -= segmentSeconds;
  }
  return 0;
}

export function beatRangeToSeconds(startBeat, endBeat, tempoMap = [], fallbackBpm = 120) {
  const start = beatToSeconds(startBeat, tempoMap, fallbackBpm);
  const end = beatToSeconds(endBeat, tempoMap, fallbackBpm);
  return end - start;
}
