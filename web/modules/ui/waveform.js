/** 波形峰值缓存与绘制 */

const peakCache = new WeakMap();

export async function getPeaks(engine, fileId, buckets = 256) {
  const buf = await engine.getBuffer(fileId);
  if (!buf) return null;
  const cached = peakCache.get(buf);
  if (cached?.has(buckets)) return cached.get(buckets);
  const ch = buf.getChannelData(0);
  const block = Math.max(1, Math.floor(ch.length / buckets));
  const peaks = new Float32Array(buckets);
  for (let i = 0; i < buckets; i++) {
    let max = 0;
    const start = i * block;
    const end = Math.min(ch.length, start + block);
    for (let j = start; j < end; j++) {
      const v = Math.abs(ch[j]);
      if (v > max) max = v;
    }
    peaks[i] = max;
  }
  const sizes = cached || new Map();
  sizes.set(buckets, peaks);
  peakCache.set(buf, sizes);
  return peaks;
}

export function drawWaveform(canvas, peaks, opts = {}) {
  if (!canvas || !peaks) return;
  const {
    color = "rgba(255,255,255,0.95)",
    bg = "transparent",
    offsetRatio = 0,
    durationRatio = 1,
  } = opts;

  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 120;
  const h = canvas.clientHeight || 40;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (bg !== "transparent") {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }

  const start = Math.floor(offsetRatio * peaks.length);
  const len = Math.max(1, Math.floor(durationRatio * peaks.length));
  const mid = h / 2;
  const usableHeight = Math.max(8, h - 10);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
    const i = start + Math.floor((x / w) * len);
    const amp = (peaks[Math.min(peaks.length - 1, i)] || 0) * (usableHeight * 0.34);
    ctx.moveTo(x, mid - amp);
    ctx.lineTo(x, mid + amp);
  }
  ctx.stroke();
}

export const CLIP_PALETTE = [
  "#5CB8A6",
  "#E98576",
  "#D7B45A",
  "#6099D6",
  "#9A7BC8",
  "#64B77C",
  "#D9895F",
  "#5AAFC8",
];

export function colorForId(id) {
  let h = 0;
  const s = String(id || "");
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return CLIP_PALETTE[h % CLIP_PALETTE.length];
}
