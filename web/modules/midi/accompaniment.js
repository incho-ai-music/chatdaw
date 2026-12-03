const STYLES = new Set(["sustain", "arpeggio", "pulse"]);
const finite = value => typeof value === "number" && Number.isFinite(value);
const ROOTS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const INTERVALS = { major: [0, 4, 7], minor: [0, 3, 7], major7: [0, 4, 7, 11], minor7: [0, 3, 7, 10], dominant7: [0, 4, 7, 10] };
export const ACCOMPANIMENT_QUALITIES = Object.freeze(Object.keys(INTERVALS));

export function getAccompanimentChordPitches(chord) {
  if (chord?.root === null && chord.quality === "none") return [];
  const root = ROOTS.indexOf(chord?.root);
  if (root < 0 || !ACCOMPANIMENT_QUALITIES.includes(chord?.quality)) throw new Error("伴奏只支持大小三和弦、大七、小七、属七和弦及 N.C.");
  return INTERVALS[chord.quality].map(interval => 48 + root + interval);
}

function voiceChord(pitches, previous) {
  const candidates = [];
  for (let inversion = 0; inversion < pitches.length; inversion++) for (const shift of [-12, 0, 12]) {
    const notes = pitches.slice(inversion).concat(pitches.slice(0, inversion).map(pitch => pitch + 12)).map(pitch => pitch + shift);
    if (notes.every(pitch => pitch >= 48 && pitch <= 84)) candidates.push(notes);
  }
  const target = pitches.map((_, i) => previous?.[i] ?? [60, 64, 67, 71][i]);
  return candidates.sort((a, b) => a.reduce((sum, pitch, i) => sum + Math.abs(pitch - target[i]), 0) - b.reduce((sum, pitch, i) => sum + Math.abs(pitch - target[i]), 0))[0] || pitches;
}

export function buildAccompanimentPattern({ segments, style = "arpeggio", parts = ["chords", "bass"], velocity = 0.72, timeSignature = [4, 4] } = {}) {
  if (!STYLES.has(style)) throw new Error("伴奏织体无效");
  if (!Array.isArray(parts) || !parts.length || parts.some(part => !["chords", "bass"].includes(part)) || new Set(parts).size !== parts.length) throw new Error("请选择和弦或贝斯声部");
  if (!finite(velocity) || velocity < 0.1 || velocity > 1) throw new Error("伴奏力度必须在 0.1 到 1 之间");
  const [numerator, denominator] = timeSignature;
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 16 || ![2, 4, 8, 16].includes(denominator)) throw new Error("当前拍号暂不支持伴奏草稿");
  if (!Array.isArray(segments) || !segments.length || segments.length > 1600) throw new Error("和弦需要 1 到 1600 段");
  let lastEnd = -1;
  for (const segment of segments) {
    if (!finite(segment.startBeat) || !finite(segment.endBeat) || segment.startBeat < 0 || segment.endBeat <= segment.startBeat || segment.startBeat < lastEnd - 1e-7 || segment.endBeat > 1e6) throw new Error("和弦拍区间无效或重叠");
    if (!Array.isArray(segment.pitches) || ![0, 3, 4].includes(segment.pitches.length) || segment.pitches.some(pitch => !Number.isInteger(pitch) || pitch < 24 || pitch > 100)) throw new Error("和弦音高无效");
    if (segment.pitches.some((pitch, i, values) => i > 0 && pitch <= values[i - 1])) throw new Error("和弦音高必须按升序排列");
    lastEnd = segment.endBeat;
  }
  if (lastEnd - segments[0].startBeat > 4096) throw new Error("伴奏跨度过长，请缩短和弦区间");
  const result = Object.fromEntries(parts.map(part => [part, []])), beatsPerBar = numerator * 4 / denominator;
  let previous = null, count = 0;
  function add(part, pitch, startBeat, endBeat, strength) {
    if (!result[part] || endBeat - startBeat < 1 / 16 - 1e-9) return;
    if (++count > 20000) throw new Error("伴奏超过 20000 个音符，请缩短区间");
    result[part].push({ pitch, startBeat, durationBeats: endBeat - startBeat, velocity: Math.max(1 / 127, Math.min(1, Math.round(strength * 127) / 127)) });
  }
  for (const segment of segments) {
    if (!segment.pitches.length) continue;
    const voiced = voiceChord(segment.pitches, previous); previous = voiced;
    const length = segment.endBeat - segment.startBeat;
    if (style === "sustain") for (const pitch of voiced) add("chords", pitch, segment.startBeat, segment.endBeat, velocity * 0.85);
    else {
      const step = style === "arpeggio" ? 0.5 : (denominator === 8 && numerator % 3 === 0 ? 1.5 : 1);
      for (let i = 0; i * step < length - 1e-7; i++) {
        const start = segment.startBeat + i * step, end = Math.min(segment.endBeat, start + step * 0.85);
        const accent = i * step % beatsPerBar < 1e-7 ? 1 : 0.82;
        if (style === "arpeggio") add("chords", voiced[(voiced.length === 4 ? [0, 1, 2, 3] : [0, 1, 2, 1])[i % 4]], start, end, velocity * accent);
        else for (const pitch of voiced) add("chords", pitch, start, end, velocity * accent * 0.85);
      }
    }
    const root = segment.pitches[0] - 12, step = denominator === 8 && numerator % 3 === 0 ? 1.5 : numerator === 4 ? 2 : 1;
    for (let i = 0; i * step < length - 1e-7; i++) {
      const start = segment.startBeat + i * step;
      add("bass", root + (i % 2 ? 7 : 0), start, Math.min(segment.endBeat, start + step * 0.9), velocity * (i % 2 ? 0.88 : 1));
    }
  }
  if (!count) throw new Error("和弦区间没有可生成的音符");
  return { parts: result, noteCount: count, startBeat: segments[0].startBeat, endBeat: lastEnd, style, timeSignature: [...timeSignature] };
}
