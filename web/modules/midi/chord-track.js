import { ACCOMPANIMENT_QUALITIES } from "./accompaniment.js";

export const CHORD_ROOTS = Object.freeze(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]);
const suffixes = { major: "", minor: "m", major7: "maj7", minor7: "m7", dominant7: "7" };

export function chordLabel(chord) {
  return chord.root === null ? "N.C." : `${chord.root}${suffixes[chord.quality] ?? "?"}`;
}

// Validate before persistence/import; invalid harmony must never be silently discarded.
export function validateChordTrack(track) {
  if (!track || typeof track !== "object" || Array.isArray(track) || Object.keys(track).some(k => k !== "events") || !Array.isArray(track.events) || track.events.length > 1024) throw new Error("和弦轨格式无效，最多支持 1024 段和弦");
  const ids = new Set();
  const events = track.events.map(event => {
    if (!event || typeof event !== "object" || Array.isArray(event) || Object.keys(event).some(k => !["id", "root", "quality", "startBeat", "durationBeats"].includes(k))
      || typeof event.id !== "string" || !event.id.trim() || event.id.length > 200 || ids.has(event.id)) throw new Error("和弦段 ID 无效或重复");
    ids.add(event.id);
    if (!(event.root === null && event.quality === "none" || CHORD_ROOTS.includes(event.root) && ACCOMPANIMENT_QUALITIES.includes(event.quality))) throw new Error("和弦支持大小三和弦、大七、小七、属七及 N.C.");
    if (!Number.isFinite(event.startBeat) || event.startBeat < 0 || !Number.isFinite(event.durationBeats) || event.durationBeats < 1 / 16 || event.durationBeats > 4096 || event.startBeat + event.durationBeats > 1e6) throw new Error("和弦位置或时值无效；时值须为 1/16–4096 拍");
    return { ...event };
  }).sort((a, b) => a.startBeat - b.startBeat);
  for (let i = 1; i < events.length; i++) if (events[i].startBeat < events[i - 1].startBeat + events[i - 1].durationBeats - 1e-9) throw new Error("和弦段不能重叠，请调整起始拍或时值");
  return { events };
}

export function validateChordCopyArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(k => !["sourceRange", "startBeat", "copies"].includes(k))) throw new Error("和弦复制参数无效");
  const r = args.sourceRange, copies = args.copies === undefined ? 1 : args.copies;
  if (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some(k => !["startBeat", "endBeat"].includes(k)) || !Number.isFinite(r.startBeat) || !Number.isFinite(r.endBeat)
    || r.startBeat < 0 || r.endBeat > 1e6 || r.endBeat - r.startBeat < 1 / 16 || r.endBeat - r.startBeat > 4096) throw new Error("来源须为明确的 1/16–4096 拍区间");
  if (!Number.isFinite(args.startBeat) || args.startBeat < 0 || !Number.isInteger(copies) || copies < 1 || copies > 32 || args.startBeat + (r.endBeat - r.startBeat) * copies > 1e6) throw new Error("目标起点或新增副本数无效；副本数须为 1–32，目标终点不超过 1000000 拍");
  return { sourceRange: { startBeat: r.startBeat, endBeat: r.endBeat }, startBeat: args.startBeat, copies };
}

export function buildChordRangeCopies(track, input) {
  const args = validateChordCopyArgs(input), original = validateChordTrack(track).events, { sourceRange: r, startBeat, copies } = args;
  const duration = r.endBeat - r.startBeat, endBeat = startBeat + duration * copies;
  const source = original.map(e => ({ root: e.root, quality: e.quality, startBeat: Math.max(e.startBeat, r.startBeat), endBeat: Math.min(e.startBeat + e.durationBeats, r.endBeat) })).filter(e => e.endBeat > e.startBeat);
  if (!source.length) throw new Error("来源区间没有可复制的和弦");
  if (source.some(e => e.endBeat - e.startBeat < 1 / 16)) throw new Error("来源边界截出短于 1/16 拍的和弦，请调整范围");
  if (original.length + source.length * copies > 1024) throw new Error("复制后超过 1024 段和弦，请减少副本或范围");
  // Protect the entire destination, including silence between copied events.
  if (original.some(e => e.startBeat < endBeat - 1e-9 && e.startBeat + e.durationBeats > startBeat + 1e-9)) throw new Error("目标区间已有和弦，不能重叠或覆盖，请调整目标位置");
  const events = [];
  for (let index = 0; index < copies; index++) for (const e of source) events.push({ root: e.root, quality: e.quality, startBeat: startBeat + index * duration + e.startBeat - r.startBeat, durationBeats: e.endBeat - e.startBeat });
  return { ...args, sourceCount: source.length, endBeat, events };
}
