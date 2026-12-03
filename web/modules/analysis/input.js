const TARGET_RATE = 5512;
const MAX_SECONDS = 600;

export function assertAnalysisNotAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("音乐分析已取消");
  error.name = "AbortError";
  throw error;
}

export async function yieldAnalysis(signal) {
  // Timers also run in hidden tabs, where requestAnimationFrame can be suspended.
  await new Promise(resolve => setTimeout(resolve, 0));
  assertAnalysisNotAborted(signal);
}

export async function prepareMusicInput({ channels, sampleRate, durationSec, maxAnalysisSeconds, signal }) {
  assertAnalysisNotAborted(signal);
  if (!Number.isFinite(sampleRate) || sampleRate < 1000 || sampleRate > 768000) throw new Error("采样率必须是 1000 至 768000 Hz 的有效数值");
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 32) throw new Error("音频需要 1 至 32 个 PCM 声道");
  if (channels.some(channel => !(Array.isArray(channel) || channel instanceof Float32Array || channel instanceof Float64Array))) throw new Error("PCM 声道必须是浮点数数组");
  const frames = channels[0].length;
  if (channels.some(channel => channel.length !== frames)) throw new Error("PCM 声道长度不一致");
  const duration = frames / sampleRate;
  if (duration <= 0.12) throw new Error("音频时长过短，无法分析主调与和弦");
  if (durationSec !== undefined && (!Number.isFinite(durationSec) || durationSec <= 0 || Math.abs(durationSec - duration) > Math.max(0.001, 1 / sampleRate))) throw new Error("声明时长与 PCM 实际时长不一致");
  if (!Number.isFinite(maxAnalysisSeconds) || maxAnalysisSeconds <= 0) throw new Error("分析时长上限必须是有效正数");
  const sourceFrames = Math.min(frames, Math.floor(Math.min(MAX_SECONDS, maxAnalysisSeconds) * sampleRate));
  const targetFrames = Math.floor(sourceFrames * TARGET_RATE / sampleRate);
  if (targetFrames < 1) throw new Error("音频时长过短，无法分析主调与和弦");
  const means = [], powers = [];
  for (const channel of channels) {
    let sum = 0, squares = 0;
    for (let start = 0; start < sourceFrames; start += 262144) {
      const end = Math.min(sourceFrames, start + 262144);
      for (let index = start; index < end; index++) {
        const value = channel[index];
        if (!Number.isFinite(value)) throw new Error("PCM 包含无效采样值，无法分析");
        sum += value; squares += value * value;
      }
      await yieldAnalysis(signal);
    }
    const average = sum / sourceFrames;
    const power = Math.max(0, squares / sourceFrames - average * average);
    if (!Number.isFinite(average) || !Number.isFinite(power)) throw new Error("PCM 数值超出有效浮点音频范围");
    means.push(average); powers.push(power);
  }
  const mono = new Float32Array(targetFrames);
  async function resample(selectedChannel = null) {
    let energy = 0;
    for (let start = 0; start < mono.length; start += 32768) {
      const end = Math.min(mono.length, start + 32768);
      for (let index = start; index < end; index++) {
        const position = Math.min(sourceFrames - 1, index * sampleRate / TARGET_RATE);
        const before = Math.floor(position), after = Math.min(sourceFrames - 1, before + 1), mix = position - before;
        let value = 0;
        for (let channelIndex = 0; channelIndex < channels.length; channelIndex++) {
          if (selectedChannel !== null && channelIndex !== selectedChannel) continue;
          const channel = channels[channelIndex];
          value += channel[before] + (channel[after] - channel[before]) * mix - means[channelIndex];
        }
        mono[index] = selectedChannel === null ? value / channels.length : value;
        if (!Number.isFinite(mono[index])) throw new Error("PCM 数值超出有效浮点音频范围");
        energy += mono[index] * mono[index];
      }
      await yieldAnalysis(signal);
    }
    return energy / mono.length;
  }
  let power = await resample();
  const strongest = powers.indexOf(Math.max(...powers));
  const cancelledChannels = channels.length > 1 && power < powers[strongest] * 0.01 && powers[strongest] > 1e-8;
  if (cancelledChannels) power = await resample(strongest);
  const sourceRms = Math.sqrt(power);
  if (!Number.isFinite(sourceRms) || sourceRms < 0.00012) throw new Error("音频信号过弱，无法判断主调与和弦");
  return {
    mono, duration, analyzedDuration: sourceFrames / sampleRate, sampleRate: TARGET_RATE,
    input: { sampleRate, channels: channels.length, frames, sourceRms, dcRemoved: true, downmix: cancelledChannels ? "strongest-channel" : "average", selectedChannel: cancelledChannels ? strongest : null },
    warnings: cancelledChannels ? ["声道混合存在明显抵消，改用能量最强的声道分析；请结合立体声原音复核。"] : [],
  };
}
