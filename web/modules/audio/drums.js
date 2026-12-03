const HITS = { 36: { seconds: 0.5, name: "底鼓" }, 38: { seconds: 0.24, name: "军鼓" }, 42: { seconds: 0.09, name: "闭合踩镲" } };
const buffers = new WeakMap();

export function drumHitDuration(pitch) { return Number.isInteger(pitch) ? HITS[pitch]?.seconds || 0 : 0; }

export function createDrumPcm(pitch, sampleRate = 44100) {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error("鼓组采样率无效");
  if (!Number.isInteger(pitch) || !Object.hasOwn(HITS, pitch)) return new Float32Array(0);
  const result = new Float32Array(Math.ceil(HITS[pitch].seconds * sampleRate));
  let seed = pitch * 12345, phase = 0, previousNoise = 0;
  for (let i = 0; i < result.length; i++) {
    const t = i / sampleRate;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1, high = (noise - previousNoise) * 0.5; previousNoise = noise;
    const attack = Math.min(1, t / 0.0015), end = Math.min(1, (result.length - 1 - i) / (sampleRate * 0.004));
    if (pitch === 36) {
      phase += 2 * Math.PI * (48 + 110 * Math.exp(-t * 45)) / sampleRate;
      result[i] = attack * end * (0.85 * Math.sin(phase) * Math.exp(-t * 12) + 0.06 * high * Math.exp(-t * 90));
    } else if (pitch === 38) result[i] = attack * end * (0.5 * high * Math.exp(-t * 23) + 0.25 * Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t * 35));
    else result[i] = attack * end * 0.45 * high * Math.exp(-t * 70);
  }
  return result;
}

export function scheduleDrumHit(ctx, destination, { pitch, velocity = 0.8, time = 0, offsetSec = 0 } = {}) {
  if (!Number.isFinite(time) || time < 0 || !Number.isFinite(offsetSec) || offsetSec < 0 || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) throw new Error("鼓声调度参数无效");
  const duration = drumHitDuration(pitch);
  if (!duration || offsetSec >= duration || velocity === 0) return null;
  let bank = buffers.get(ctx); if (!bank) { bank = new Map(); buffers.set(ctx, bank); }
  if (!bank.has(pitch)) {
    const pcm = createDrumPcm(pitch, ctx.sampleRate), buffer = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
    buffer.copyToChannel(pcm, 0); bank.set(pitch, buffer);
  }
  const source = ctx.createBufferSource(), gain = ctx.createGain(); source.buffer = bank.get(pitch);
  gain.gain.value = velocity; source.connect(gain).connect(destination);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
  source.start(time, offsetSec);
  return { stop() { try { source.stop(); } catch {} }, disconnect() { source.disconnect(); gain.disconnect(); } };
}
