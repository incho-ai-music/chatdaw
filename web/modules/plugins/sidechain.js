export const NATIVE_SIDECHAIN_CONTRACT_VERSION = "0.1.0";

export function normalizeNativeSidechainPorts(audioPorts = {}) {
  const inputs = Array.isArray(audioPorts?.inputs) ? audioPorts.inputs : [];
  return inputs
    .map((port, index) => ({
      id: String(port?.id || `input-${index + 1}`),
      name: String(port?.name || `输入 ${index + 1}`),
      channels: Math.max(0, Math.min(32, Math.round(Number(port?.channels) || 0))),
      isAuxiliary: port?.isAuxiliary === true,
    }))
    .filter((port) => port.channels > 0);
}

export function validateNativeSidechainBuffer(buffer = {}) {
  const sampleRate = Math.round(Number(buffer.sampleRate) || 0);
  const channels = Math.round(Number(buffer.channels ?? buffer.channelCount) || 0);
  const frames = Math.round(Number(buffer.frames) || 0);
  const format = String(buffer.format || "");
  const ok = sampleRate > 0 && channels >= 1 && channels <= 32 && frames >= 0 && format === "float32-interleaved-le";
  return {
    ok,
    sampleRate,
    channels,
    frames,
    format,
    errorCode: ok ? "" : "NATIVE_SIDECHAIN_BUFFER_INVALID",
    error: ok ? "" : "Sidechain 缓冲必须是 Float32 interleaved、有效采样率和通道数",
  };
}

export function buildNativeSidechainContract({ format = "AU", plugin = {}, mainBuffer = {}, auxiliaryBuffer = {} } = {}) {
  const inputPorts = normalizeNativeSidechainPorts(plugin.audioPorts);
  const auxiliaryPorts = inputPorts.filter((port) => port.isAuxiliary);
  const main = validateNativeSidechainBuffer(mainBuffer);
  const auxiliary = validateNativeSidechainBuffer(auxiliaryBuffer);
  const hasAuxiliaryPort = auxiliaryPorts.length > 0;
  const buffersValid = main.ok && auxiliary.ok;
  const capability = plugin.sidechainCapability && typeof plugin.sidechainCapability === "object"
    ? plugin.sidechainCapability
    : {};
  const renderReady = hasAuxiliaryPort && buffersValid && capability.renderReady === true;
  const realtimeReady = renderReady && capability.realtimeReady === true;
  return {
    contractVersion: NATIVE_SIDECHAIN_CONTRACT_VERSION,
    format: String(format || "AU"),
    pluginId: String(plugin.id || plugin.pluginId || ""),
    state: renderReady ? "ready" : hasAuxiliaryPort ? "contract-only" : "unsupported",
    prepared: renderReady,
    renderReady,
    realtimeReady,
    inputPorts,
    auxiliaryPorts,
    buffersValid,
    mainBuffer: main,
    auxiliaryBuffer: auxiliary,
    errorCode: !hasAuxiliaryPort
      ? "NATIVE_SIDECHAIN_AUX_PORT_NOT_FOUND"
      : !buffersValid
        ? "NATIVE_SIDECHAIN_BUFFER_INVALID"
        : "NATIVE_SIDECHAIN_PROBE_REQUIRED",
    reason: !hasAuxiliaryPort
      ? "插件没有已识别的辅助输入端口"
      : !buffersValid
        ? "主输入或辅助输入缓冲格式不符合 Float32 回传合约"
        : !renderReady
          ? "已发现辅助输入；请先完成真实插件 Aux A/B probe，不能仅凭端口声明开放渲染"
          : realtimeReady
            ? "插件已通过真实 Aux A/B，可用于离线和逐块实时 Sidechain"
            : "插件已通过离线 Aux 验证，可用于离线 Sidechain",
  };
}
