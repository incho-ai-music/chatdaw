export function buildDrumPattern({ segments, timeSignature = [4, 4], barOriginBeat = 0, pattern = "eighth", density = "normal", velocity = 0.72 } = {}) {
  if (!["eighth", "sixteenth"].includes(pattern) || !["low", "normal", "high"].includes(density)) throw new Error("鼓组模板或密度无效");
  const [numerator, denominator] = timeSignature;
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 16 || ![2, 4, 8, 16].includes(denominator) || !Number.isFinite(barOriginBeat) || barOriginBeat < 0 || barOriginBeat > 1e6) throw new Error("鼓组拍号或起拍位置无效");
  if (!Number.isFinite(velocity) || velocity < 0.1 || velocity > 1 || !Array.isArray(segments) || !segments.length || segments.length > 1600) throw new Error("鼓组区间或力度无效");
  let last = -1;
  for (const s of segments) { if (!Number.isFinite(s.startBeat) || !Number.isFinite(s.endBeat) || s.startBeat < 0 || s.startBeat < last - 1e-7 || s.endBeat <= s.startBeat || s.endBeat > 1e6 || typeof s.active !== "boolean") throw new Error("鼓组区间无效或重叠"); last = s.endBeat; }
  if (last - segments[0].startBeat > 4096) throw new Error("鼓组跨度最多 4096 拍");
  const notes = [], bar = numerator * 4 / denominator, compound = denominator === 8 && numerator % 3 === 0, pulse = compound ? 1.5 : 4 / denominator;
  const hatStep = (pattern === "eighth" ? 0.5 : 0.25) * (density === "low" ? 2 : density === "high" ? 0.5 : 1);
  const active = [], left = segments[0].startBeat, right = last;
  for (const s of segments.filter(s => s.active)) { const previous = active.at(-1); if (previous && Math.abs(previous.endBeat - s.startBeat) < 1e-7) previous.endBeat = s.endBeat; else active.push({ ...s }); }
  let index = 0;
  const add = (pitch, beat, strength) => {
    while (index < active.length && active[index].endBeat <= beat + 1e-7) index++;
    const s = active[index];
    if (!s || beat < s.startBeat - 1e-7 || beat < left - 1e-7 || beat >= right - 1e-7) return;
    const durationBeats = Math.min(0.125, s.endBeat - beat); if (durationBeats < 1 / 16 - 1e-7) return;
    notes.push({ pitch, startBeat: beat, durationBeats, velocity: Math.max(1 / 127, Math.round(velocity * strength * 127) / 127) });
    if (notes.length > 20000) throw new Error("鼓组超过 20000 个音符，请缩短区间或降低密度");
  };
  // Absolute bar phase is independent of harmony boundaries. Merge active ranges for note tails.
  const events = [];
  for (let b = Math.floor((left - barOriginBeat) / bar); barOriginBeat + b * bar < right - 1e-7; b++) {
    const start = barOriginBeat + b * bar;
    for (let i = 0; i * pulse < bar - 1e-7; i++) events.push({ pitch: i % 2 ? 38 : 36, beat: start + i * pulse, strength: i % 2 ? 0.9 : 1 });
    for (let i = 0; i * hatStep < bar - 1e-7; i++) events.push({ pitch: 42, beat: start + i * hatStep, strength: i % 2 ? 0.45 : 0.65 });
  }
  events.sort((a, b) => a.beat - b.beat || a.pitch - b.pitch).forEach(e => add(e.pitch, e.beat, e.strength));
  return notes;
}
