/** 外部音频回传输入设备：设备枚举、采集约束和通道校验。 */

export function normalizeAudioInputSettings(settings = {}) {
  const source = settings && typeof settings === "object" ? settings : {};
  const requestedChannels = Math.max(1, Math.min(2, Math.round(Number(source.channelCount) || 2)));
  const actualChannels = Math.max(0, Math.min(32, Math.round(Number(source.actualChannelCount) || 0)));
  return {
    provider: source.provider === "native-audio-return" ? "native-audio-return" : "browser-media-capture",
    deviceId: String(source.deviceId || ""),
    deviceLabel: String(source.deviceLabel || "默认输入"),
    channelCount: requestedChannels,
    actualChannelCount: actualChannels,
    sampleRate: Math.max(0, Math.round(Number(source.sampleRate) || 0)),
    lastCaptureAt: typeof source.lastCaptureAt === "string" ? source.lastCaptureAt : "",
    lastCaptureFormat: String(source.lastCaptureFormat || ""),
    permission: ["unknown", "prompt", "granted", "denied"].includes(source.permission)
      ? source.permission
      : "unknown",
  };
}

export async function listAudioInputDevices(mediaDevices = globalThis.navigator?.mediaDevices) {
  if (!mediaDevices?.enumerateDevices) throw new Error("当前浏览器不支持音频输入设备枚举");
  const devices = await mediaDevices.enumerateDevices();
  return (Array.isArray(devices) ? devices : [])
    .filter((device) => device?.kind === "audioinput")
    .map((device, index) => ({
      id: String(device.deviceId || ""),
      label: String(device.label || `音频输入 ${index + 1}`),
      groupId: String(device.groupId || ""),
      kind: "audioinput",
    }))
    .filter((device) => device.id);
}

export function buildAudioInputConstraints(settings = {}) {
  const normalized = normalizeAudioInputSettings(settings);
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: normalized.channelCount },
  };
  if (normalized.deviceId) audio.deviceId = { exact: normalized.deviceId };
  return { audio };
}

export function inspectAudioInputStream(stream, settings = {}) {
  const normalized = normalizeAudioInputSettings(settings);
  const track = stream?.getAudioTracks?.()[0] || stream?.getTracks?.().find((item) => item?.kind === "audio") || null;
  const trackSettings = track?.getSettings?.() || {};
  const actualChannelCount = Math.max(0, Math.round(Number(trackSettings.channelCount) || 0));
  const sampleRate = Math.max(0, Math.round(Number(trackSettings.sampleRate) || 0));
  const deviceId = String(trackSettings.deviceId || normalized.deviceId || "");
  const deviceLabel = String(track?.label || normalized.deviceLabel || "默认输入");
  const channelCountKnown = actualChannelCount > 0;
  const channelsValid = !channelCountKnown || actualChannelCount >= normalized.channelCount;
  return {
    ok: channelsValid,
    deviceId,
    deviceLabel,
    requestedChannelCount: normalized.channelCount,
    actualChannelCount,
    channelCountKnown,
    sampleRate,
    settings: trackSettings,
    error: channelsValid
      ? ""
      : `输入设备只有 ${actualChannelCount} 个通道，低于请求的 ${normalized.channelCount} 个通道`,
  };
}

export function audioInputStatusText(settings = {}) {
  const normalized = normalizeAudioInputSettings(settings);
  const channels = normalized.actualChannelCount
    ? `${normalized.actualChannelCount}ch`
    : `${normalized.channelCount}ch 请求`;
  if (normalized.permission === "denied") return "音频输入权限被拒绝";
  if (normalized.lastCaptureAt) return `${normalized.deviceLabel} · ${channels} · Float32 WAV`;
  return `${normalized.deviceLabel} · ${channels}`;
}
