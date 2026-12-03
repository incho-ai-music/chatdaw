import { Sampler } from "../../vendor/smplr/index.mjs";

const names = ["C", "Cs", "D", "Ds", "E", "F", "Fs", "G", "Gs", "A", "As", "B"];
const encoded = new Map();
const decoded = new Map();
export const PIANO_KEYS = Array.from({ length: 30 }, (_, i) => 21 + i * 3);

export async function loadPianoBuffers(ctx) {
  const rate = ctx.sampleRate;
  if (decoded.has(rate)) return decoded.get(rate);
  const promise = (async () => {
    const buffers = {};
    for (const midi of PIANO_KEYS) {
      if (!encoded.has(midi)) {
        const file = `${names[midi % 12]}${Math.floor(midi / 12) - 1}.mp3`;
        encoded.set(midi, fetch(new URL(`../../assets/piano/salamander/${file}`, import.meta.url))
          .then(response => {
            if (!response.ok) throw new Error(`钢琴采样加载失败：${file}`);
            return response.arrayBuffer();
          }).catch(error => { encoded.delete(midi); throw error; }));
      }
      const buffer = await ctx.decodeAudioData((await encoded.get(midi)).slice(0));
      if (!buffer.length) throw new Error("钢琴采样为空");
      buffers[midi] = buffer;
    }
    return buffers;
  })().catch(error => { decoded.delete(rate); throw error; });
  decoded.set(rate, promise);
  while (decoded.size > 2) decoded.delete(decoded.keys().next().value);
  return promise;
}

export async function createPiano(ctx, destination) {
  const buffers = Object.fromEntries(Object.entries(await loadPianoBuffers(ctx)).map(([key, buffer]) => {
    const midi = Number(key);
    return [`${names[midi % 12].replace("s", "#")}${Math.floor(midi / 12) - 1}`, buffer];
  }));
  const sampler = Sampler(ctx, { buffers, destination, volume: 127, decayTime: 0.12, detune: 0, lpfCutoffHz: 20000 });
  await sampler.ready;
  return sampler;
}

export async function createPianoSeekVoice(ctx, destination, pitch, elapsedSec) {
  const buffers = await loadPianoBuffers(ctx);
  const root = PIANO_KEYS.reduce((nearest, key) => Math.abs(key - pitch) < Math.abs(nearest - pitch) ? key : nearest);
  const source = buffers[root];
  const offset = Math.floor(elapsedSec * 2 ** ((pitch - root) / 12) * source.sampleRate);
  if (offset >= source.length) return null;
  const cropped = ctx.createBuffer(source.numberOfChannels, source.length - offset, source.sampleRate);
  const fadeFrames = Math.max(1, Math.round(source.sampleRate * 0.005));
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const samples = cropped.getChannelData(channel);
    samples.set(source.getChannelData(channel).subarray(offset));
    for (let i = 0; i < Math.min(fadeFrames, samples.length); i++) samples[i] *= i / fadeFrames;
  }
  const name = `${names[root % 12].replace("s", "#")}${Math.floor(root / 12) - 1}`;
  const sampler = Sampler(ctx, { buffers: { [name]: cropped }, destination, volume: 127, decayTime: 0.12, detune: 0, lpfCutoffHz: 20000 });
  await sampler.ready;
  return sampler;
}
