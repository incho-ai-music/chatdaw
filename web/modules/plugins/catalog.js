import { parameterCapability } from "./parameter-capabilities.js";

export const BUILTIN_EFFECTS = [
  {
    id: "builtin:eq",
    legacyType: "eq",
    name: "EQ",
    shortName: "EQ",
    latencySamples: 0,
    latencyKnown: true,
    params: [
      { id: "frequency", label: "频率", min: 80, max: 12000, step: 10, value: 1000, unit: "Hz" },
      { id: "gain", label: "增益", min: -12, max: 12, step: 0.5, value: 3, unit: "dB" },
      { id: "q", label: "Q", min: 0.2, max: 10, step: 0.1, value: 1 },
    ],
  },
  {
    id: "builtin:delay",
    legacyType: "delay",
    name: "延迟",
    shortName: "DLY",
    latencySamples: 0,
    latencyKnown: true,
    params: [
      { id: "delayTime", label: "时间", min: 0.03, max: 1, step: 0.01, value: 0.25, unit: "s" },
      { id: "feedback", label: "反馈", min: 0, max: 0.85, step: 0.01, value: 0.25 },
      { id: "wet", label: "湿声", min: 0, max: 1, step: 0.01, value: 0.35 },
    ],
  },
  {
    id: "builtin:compressor",
    legacyType: "compressor",
    name: "压缩器",
    shortName: "COMP",
    latencySamples: 0,
    latencyKnown: true,
    params: [
      { id: "threshold", label: "阈值", min: -60, max: 0, step: 1, value: -24, unit: "dB" },
      { id: "knee", label: "软硬", min: 0, max: 40, step: 1, value: 18, unit: "dB" },
      { id: "ratio", label: "比率", min: 1, max: 20, step: 0.5, value: 4 },
      { id: "attack", label: "启动", min: 0, max: 1, step: 0.01, value: 0.01, unit: "s" },
      { id: "release", label: "释放", min: 0.01, max: 1, step: 0.01, value: 0.25, unit: "s" },
    ],
  },
  {
    id: "builtin:reverb",
    legacyType: "reverb",
    name: "混响",
    shortName: "REV",
    latencySamples: 0,
    latencyKnown: true,
    params: [
      { id: "seconds", label: "空间", min: 0.2, max: 6, step: 0.1, value: 1.8, unit: "s", automatable: false, automationReason: "空间需要重建混响响应，目前仅支持手动调整" },
      { id: "decay", label: "衰减", min: 0.5, max: 5, step: 0.1, value: 2.2, automatable: false, automationReason: "衰减需要重建混响响应，目前仅支持手动调整" },
      { id: "wet", label: "湿声", min: 0, max: 1, step: 0.01, value: 0.3 },
      { id: "dry", label: "干声", min: 0, max: 1, step: 0.01, value: 0.85 },
    ],
  },
];

const EFFECTS_BY_ID = new Map(BUILTIN_EFFECTS.map((fx) => [fx.id, fx]));
const LEGACY_TO_ID = new Map(BUILTIN_EFFECTS.map((fx) => [fx.legacyType, fx.id]));
const INSTRUMENTS_BY_ID = new Map();

export function getPluginParameterCapability(effect, paramOrId) {
  const definition = getEffectDefinition(normalizePluginId(effect?.pluginId || effect?.type));
  const param = typeof paramOrId === "object" && paramOrId
    ? paramOrId
    : definition?.params?.find((item) => String(item.id) === String(paramOrId));
  // Keep old unprobed native projects usable; absence of metadata is not proof of support.
  if (!param && definition?.params?.length) {
    return { writable: false, realtime: false, automatable: false, metadataKnown: false, capabilitySource: "unknown-parameter", reason: "参数不存在，请刷新插件参数信息" };
  }
  const builtin = String(effect?.pluginId || definition?.id || "").startsWith("builtin:") || Boolean(definition && !definition.provider);
  const declared = param && ["writable", "readOnly", "automatable", "realtime"].some((key) => typeof param[key] === "boolean");
  return { ...parameterCapability(param), capabilitySource: builtin ? "builtin" : declared ? "host-declared" : "legacy-assumed" };
}

export function assertPluginParameterWritable(effect, paramId, { automation = false } = {}) {
  const capability = getPluginParameterCapability(effect, paramId);
  if (automation ? !capability.automatable : !capability.writable) {
    const error = new Error(capability.reason);
    error.code = "plugin-parameter-unsupported";
    throw error;
  }
  return capability;
}

export function getUnsupportedPluginAutomation(tracks = []) {
  const issues = [];
  for (const track of tracks) {
    for (const effect of track?.effects || []) {
      if (effect.bypass) continue;
      const definition = getEffectDefinition(normalizePluginId(effect.pluginId || effect.type));
      for (const [paramId, points] of Object.entries(track.automation?.plugins?.[effect.id] || {})) {
        if (!Array.isArray(points) || !points.length) continue;
        const capability = getPluginParameterCapability(effect, paramId);
        if (capability.automatable) continue;
        const param = definition?.params?.find((item) => String(item.id) === paramId);
        issues.push({
          level: "error", code: "plugin-automation-unsupported", trackId: track.id,
          effectId: effect.id, paramId,
          message: `${track.name || "通道"} / ${effect.name || definition?.name || "插件"} / ${param?.label || paramId}：${capability.reason}。请清空该曲线或旁路插件后重试；原有数据已保留。`,
        });
      }
    }
  }
  return issues;
}

export function assertPluginAutomationSupported(tracks) {
  const issue = getUnsupportedPluginAutomation(tracks)[0];
  if (!issue) return;
  const error = new Error(issue.message);
  error.code = issue.code;
  throw error;
}

export function listEffectPlugins() {
  return Array.from(EFFECTS_BY_ID.values()).map((fx) => ({
    id: fx.id,
    name: fx.name,
    shortName: fx.shortName,
    provider: fx.provider || "builtin",
    format: fx.format,
    path: fx.path,
    audioReady: fx.audioReady !== false,
    loadState: fx.loadState || "ready",
    hostManaged: Boolean(fx.hostManaged),
    realtimeReady: Boolean(fx.realtimeReady),
    realtimePort: Number.isFinite(Number(fx.realtimePort)) ? Number(fx.realtimePort) : null,
    componentType: fx.componentType,
    componentSubType: fx.componentSubType,
    componentManufacturer: fx.componentManufacturer,
    audioPorts: fx.audioPorts,
    sidechainCapability: fx.sidechainCapability,
    guiAvailable: Boolean(fx.guiAvailable),
    latencySamples: normalizeLatencySamples(fx.latencySamples),
    latencyKnown: fx.latencyKnown !== false,
    note: fx.note,
    params: (fx.params || []).map((param) => ({ ...param })),
  }));
}

export function registerEffectPlugins(plugins = []) {
  clearNativeEffectPlugins();
  for (const plugin of plugins) {
    if (!plugin?.id) continue;
    if (plugin.kind === "instrument" || plugin.isInstrument === true) upsertInstrumentPlugin(plugin);
    else if (!EFFECTS_BY_ID.has(plugin.id)) upsertEffectPlugin(plugin);
  }
}

export function upsertEffectPlugin(plugin) {
  if (!plugin?.id) return null;
  if (plugin.kind === "instrument" || plugin.isInstrument === true) return upsertInstrumentPlugin(plugin);
  const next = {
    id: plugin.id,
    legacyType: plugin.type || "native",
    name: plugin.name || plugin.id,
    shortName: plugin.shortName || plugin.name || "FX",
    provider: plugin.provider || "native",
    format: plugin.format || "Native",
    path: plugin.path || "",
    audioReady: Boolean(plugin.audioReady),
    loadState: plugin.loadState || "scanned",
    hostManaged: Boolean(plugin.hostManaged),
    realtimeReady: Boolean(plugin.realtimeReady),
    realtimePort: Number.isFinite(Number(plugin.realtimePort)) ? Number(plugin.realtimePort) : null,
    componentType: plugin.componentType,
    componentSubType: plugin.componentSubType,
    componentManufacturer: plugin.componentManufacturer,
    audioPorts: plugin.audioPorts,
    sidechainCapability: plugin.sidechainCapability || inferSidechainCapability(plugin.audioPorts),
    guiAvailable: Boolean(plugin.guiAvailable),
    latencySamples: normalizeLatencySamples(plugin.latencySamples),
    latencyKnown: plugin.latencyKnown === true,
    note: plugin.note || "",
    params: normalizePluginParams(plugin.params),
  };
  EFFECTS_BY_ID.set(plugin.id, next);
  return next;
}

export function listInstrumentPlugins() {
  return Array.from(INSTRUMENTS_BY_ID.values()).map((instrument) => ({
    ...instrument,
    params: (instrument.params || []).map((param) => ({ ...param })),
  }));
}

export function getInstrumentDefinition(pluginId) {
  return INSTRUMENTS_BY_ID.get(pluginId) || null;
}

export function upsertInstrumentPlugin(plugin) {
  if (!plugin?.id) return null;
  const next = {
    id: plugin.id,
    pluginId: plugin.pluginId || plugin.id,
    kind: "instrument",
    isInstrument: true,
    name: plugin.name || plugin.id,
    shortName: plugin.shortName || plugin.name || "INST",
    provider: plugin.provider || "native:au",
    format: plugin.format || "AU",
    audioReady: Boolean(plugin.audioReady),
    loadState: plugin.loadState || "scanned",
    hostManaged: Boolean(plugin.hostManaged),
    componentType: plugin.componentType,
    componentSubType: plugin.componentSubType,
    componentManufacturer: plugin.componentManufacturer,
    guiAvailable: Boolean(plugin.guiAvailable),
    note: plugin.note || "",
    params: normalizePluginParams(plugin.params),
  };
  INSTRUMENTS_BY_ID.set(next.id, next);
  return next;
}

export function getPluginSidechainCapability(effect = {}) {
  const audioPorts = effect.audioPorts || {};
  const inputs = Array.isArray(audioPorts.inputs) ? audioPorts.inputs : [];
  const inferredPorts = inputs.filter(isAuxiliaryAudioPort);
  const explicit = effect.sidechainCapability && typeof effect.sidechainCapability === "object"
    ? effect.sidechainCapability
    : {};
  const inputPorts = Array.isArray(explicit.inputPorts) && explicit.inputPorts.length
    ? explicit.inputPorts
    : inferredPorts;
  const detected = explicit.detected === true || inputPorts.length > 0;
  const renderReady = explicit.renderReady === true;
  const realtimeReady = explicit.realtimeReady === true;
  if (explicit.state === "unknown") {
    return {
      detected,
      renderReady,
      realtimeReady,
      inputPorts,
      label: "尚未完成探测",
      reason: explicit.reason || "当前宿主只验证了主音频输入，辅助输入探测尚未完成。",
      statusClass: "warning",
    };
  }
  if (renderReady) {
    return {
      detected: true,
      renderReady,
      realtimeReady,
      inputPorts,
      label: realtimeReady ? "已验证 · 实时 + 离线" : "已验证 · 离线",
      reason: explicit.reason || (realtimeReady
        ? "插件已通过真实 Aux A/B，可用于离线和时间线实时 Sidechain。"
        : "插件已通过离线 Aux 验证，可用于离线 Sidechain。"),
      statusClass: "ready",
    };
  }
  if (detected) {
    return {
      detected: true,
      renderReady,
      realtimeReady,
      inputPorts,
      label: "已发现端口，待验证",
      reason: explicit.reason || "已发现辅助音频输入；完成真实 Aux A/B probe 后才允许离线或实时注入。",
      statusClass: "warning",
    };
  }
  return {
    detected: false,
    renderReady,
    realtimeReady,
    inputPorts: [],
    label: "未发现",
    reason: explicit.reason || "当前宿主只暴露主音频输入，不能建立插件原生 sidechain bus。",
    statusClass: "muted",
  };
}

export async function loadNativeEffectPlugins({ refresh = false, timeoutMs = 15000 } = {}) {
  try {
    const resp = await fetch(`/api/plugins/scan${refresh ? "?refresh=1" : ""}`, { signal: AbortSignal.timeout(Math.max(100, Math.min(60000, Number(timeoutMs) || 15000))) });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "插件扫描失败");
    registerEffectPlugins(data.plugins || []);
    return data;
  } catch (err) {
    return { plugins: [], scanned: [], error: String(err.message || err) };
  }
}

export async function blacklistEffectPlugin(plugin, reason = "user-hidden") {
  const resp = await fetch("/api/plugins/blacklist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: plugin.id,
      name: plugin.name,
      reason,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "加入插件黑名单失败");
  EFFECTS_BY_ID.delete(plugin.id);
  INSTRUMENTS_BY_ID.delete(plugin.id);
  return data;
}

export async function probeEffectPlugin(plugin, { timeoutMs = 8000 } = {}) {
  const resp = await fetch("/api/plugins/probe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pluginId: plugin.pluginId || plugin.id,
      timeoutMs,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || data.plugin?.probeError || "插件探测失败");
  if (data.plugin) upsertEffectPlugin(data.plugin);
  return data.plugin;
}

export async function openNativePluginGui(plugin) {
  if (!plugin || !["native:au", "native:vst3"].includes(plugin.provider)) {
    throw new Error("当前原生界面仅支持 AU 或 VST3 插件");
  }
  const resp = await fetch("/api/native-host/gui/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: plugin.provider,
      pluginId: plugin.pluginId || plugin.id,
      effectId: plugin.id,
      name: plugin.name,
      format: plugin.format,
      componentType: plugin.componentType,
      componentSubType: plugin.componentSubType,
      componentManufacturer: plugin.componentManufacturer,
      parameters: plugin.params || {},
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "原生插件界面打开失败");
  return data;
}

export async function closeNativePluginGui() {
  const resp = await fetch("/api/native-host/gui/close", { method: "POST" });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "原生插件界面关闭失败");
  return data;
}

export async function getNativePluginGuiState() {
  const resp = await fetch("/api/native-host/gui/state");
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "原生界面状态读取失败");
  return data;
}

export async function setNativePluginGuiParameters(parameters = {}) {
  const resp = await fetch("/api/native-host/gui/parameters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parameters }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "原生界面参数写入失败");
  return data;
}

function clearNativeEffectPlugins() {
  for (const [id, plugin] of EFFECTS_BY_ID.entries()) {
    if ((plugin.provider || "builtin") !== "builtin") EFFECTS_BY_ID.delete(id);
  }
  INSTRUMENTS_BY_ID.clear();
}

export function getEffectDefinition(pluginIdOrType) {
  const id = normalizePluginId(pluginIdOrType);
  return EFFECTS_BY_ID.get(id) || null;
}

export function normalizePluginId(pluginIdOrType) {
  return LEGACY_TO_ID.get(pluginIdOrType) || pluginIdOrType;
}

export function createEffectInstance(pluginIdOrType, id) {
  const pluginId = normalizePluginId(pluginIdOrType);
  const def = getEffectDefinition(pluginId);
  if (!def) throw new Error(`效果器不存在: ${pluginIdOrType}`);
  return {
    id,
    pluginId,
    type: def.legacyType,
    name: def.name,
    provider: def.provider || "builtin",
    format: def.format,
    audioReady: def.audioReady !== false,
    hostManaged: Boolean(def.hostManaged),
    componentType: def.componentType,
    componentSubType: def.componentSubType,
    componentManufacturer: def.componentManufacturer,
    audioPorts: def.audioPorts,
    sidechainCapability: def.sidechainCapability,
    guiAvailable: Boolean(def.guiAvailable),
    latencySamples: normalizeLatencySamples(def.latencySamples),
    latencyKnown: def.latencyKnown !== false,
    note: def.note,
    bypass: false,
    params: defaultParams(def),
  };
}

export function normalizeEffectInstance(effect) {
  const pluginId = normalizePluginId(effect.pluginId || effect.type);
  const def = getEffectDefinition(pluginId);
  if (!def) return effect;
  return {
    ...effect,
    pluginId,
    type: def.legacyType,
    name: effect.name || def.name,
    provider: effect.provider || def.provider || "builtin",
    format: effect.format || def.format,
    audioReady: def.audioReady !== false,
    hostManaged: Boolean(effect.hostManaged || def.hostManaged),
    componentType: effect.componentType || def.componentType,
    componentSubType: effect.componentSubType || def.componentSubType,
    componentManufacturer: effect.componentManufacturer || def.componentManufacturer,
    audioPorts: effect.audioPorts || def.audioPorts,
    sidechainCapability: effect.sidechainCapability || def.sidechainCapability,
    guiAvailable: Boolean(effect.guiAvailable || def.guiAvailable),
    latencySamples: normalizeLatencySamples(effect.latencySamples ?? def.latencySamples),
    latencyKnown: effect.latencyKnown ?? def.latencyKnown !== false,
    note: effect.note || def.note,
    bypass: Boolean(effect.bypass),
    params: {
      ...defaultParams(def),
      ...(effect.params || {}),
    },
  };
}

export function normalizeLatencySamples(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(4_000_000, Math.round(numeric))) : 0;
}

export function estimateEffectLatencySamples(effect) {
  const normalized = normalizeEffectInstance(effect || {});
  if (normalized.bypass || normalized.pluginId === "builtin:delay") return 0;
  return normalizeLatencySamples(normalized.latencySamples);
}

export function estimateEffectsLatencySamples(effects = []) {
  return (Array.isArray(effects) ? effects : [])
    .reduce((total, effect) => total + estimateEffectLatencySamples(effect), 0);
}

export function estimateTrackLatencySamples(track) {
  return estimateEffectsLatencySamples(track?.effects || []);
}

export function formatParamValue(param, value) {
  const n = Number(value);
  const step = Number(param.step) > 0 ? Number(param.step) : 0.01;
  const rounded = Number.isInteger(n) ? String(n) : n.toFixed(step < 0.1 ? 2 : 1);
  return param.unit ? `${rounded}${param.unit}` : rounded;
}

export function normalizePluginParams(params = []) {
  return (Array.isArray(params) ? params : [])
    .map((param, index) => {
      const min = Number.isFinite(Number(param.min)) ? Number(param.min) : 0;
      const rawMax = Number.isFinite(Number(param.max)) ? Number(param.max) : min + 1;
      const max = Math.max(min, rawMax);
      const step = Number(param.step) > 0 ? Number(param.step) : 0.01;
      const fallback = Number.isFinite(Number(param.value)) ? Number(param.value) : min;
      const value = Math.max(min, Math.min(max, fallback));
      return {
        ...param,
        id: String(param.id ?? index),
        label: param.label || String(param.id ?? index),
        min,
        max,
        step,
        value,
      };
    });
}

export function connectBuiltinEffect(ctx, input, effect) {
  const normalized = normalizeEffectInstance(effect);
  if (normalized.bypass) return { output: input, nodes: [], params: {} };
  if (normalized.audioReady === false || normalized.provider !== "builtin") {
    return { output: input, nodes: [], params: {}, blocked: normalized };
  }

  if (normalized.pluginId === "builtin:eq") {
    const eq = ctx.createBiquadFilter();
    eq.type = "peaking";
    eq.frequency.value = clampParam(normalized, "frequency");
    eq.gain.value = clampParam(normalized, "gain");
    eq.Q.value = clampParam(normalized, "q");
    input.connect(eq);
    return { output: eq, nodes: [eq], params: { frequency: eq.frequency, gain: eq.gain, q: eq.Q } };
  }

  if (normalized.pluginId === "builtin:delay") {
    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = clampParam(normalized, "delayTime");
    const fb = ctx.createGain();
    fb.gain.value = clampParam(normalized, "feedback");
    const wet = ctx.createGain();
    wet.gain.value = clampParam(normalized, "wet");
    const merge = ctx.createGain();

    input.connect(delay);
    delay.connect(fb);
    fb.connect(delay);
    delay.connect(wet);
    input.connect(merge);
    wet.connect(merge);
    return { output: merge, nodes: [delay, fb, wet, merge], params: { delayTime: delay.delayTime, feedback: fb.gain, wet: wet.gain } };
  }

  if (normalized.pluginId === "builtin:compressor") {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = clampParam(normalized, "threshold");
    compressor.knee.value = clampParam(normalized, "knee");
    compressor.ratio.value = clampParam(normalized, "ratio");
    compressor.attack.value = clampParam(normalized, "attack");
    compressor.release.value = clampParam(normalized, "release");
    input.connect(compressor);
    return {
      output: compressor,
      nodes: [compressor],
      params: {
        threshold: compressor.threshold,
        knee: compressor.knee,
        ratio: compressor.ratio,
        attack: compressor.attack,
        release: compressor.release,
      },
    };
  }

  if (normalized.pluginId === "builtin:reverb") {
    const convolver = ctx.createConvolver();
    convolver.buffer = makeImpulse(
      ctx,
      clampParam(normalized, "seconds"),
      clampParam(normalized, "decay")
    );
    const wet = ctx.createGain();
    wet.gain.value = clampParam(normalized, "wet");
    const dry = ctx.createGain();
    dry.gain.value = clampParam(normalized, "dry");
    const merge = ctx.createGain();

    input.connect(dry);
    input.connect(convolver);
    convolver.connect(wet);
    dry.connect(merge);
    wet.connect(merge);
    return {
      output: merge, nodes: [convolver, wet, dry, merge], params: { wet: wet.gain, dry: dry.gain },
      update: ({ seconds, decay }) => { convolver.buffer = makeImpulse(ctx, seconds, decay); },
    };
  }

  return { output: input, nodes: [], params: {} };
}

export function getUnsupportedRealtimeEffects(effects = []) {
  return effects
    .map((fx) => normalizeEffectInstance(fx))
    .filter((fx) => !fx.bypass && (fx.audioReady === false || fx.provider !== "builtin"));
}

export function isKnownUnsupportedNativePlugin(effect) {
  const normalized = normalizeEffectInstance(effect || {});
  return normalized.provider === "native:vst3"
    && normalized.format === "VST3"
    && String(normalized.name || "").trim() === "Ozone 11";
}

function defaultParams(def) {
  const isAppleHipass = def.provider === "native:au"
    && def.componentManufacturer === "appl"
    && def.componentSubType === "hpas";
  return Object.fromEntries((def.params || []).map((param) => {
    if (isAppleHipass && String(param.id) === "0") return [param.id, 80];
    if (isAppleHipass && String(param.id) === "1") return [param.id, 0];
    return [param.id, param.value];
  }));
}

function inferSidechainCapability(audioPorts) {
  const inputs = Array.isArray(audioPorts?.inputs) ? audioPorts.inputs : [];
  const inputPorts = inputs.filter(isAuxiliaryAudioPort);
  return {
    detected: inputPorts.length > 0,
    renderReady: false,
    realtimeReady: false,
    inputPorts,
    reason: inputPorts.length
      ? "已发现辅助音频输入；尚未完成真实 Aux A/B probe。"
      : "当前原生宿主未暴露可映射的辅助音频输入。",
  };
}

function isAuxiliaryAudioPort(port) {
  if (port?.isAuxiliary === true) return true;
  return /sidechain|auxiliary|\baux\b|key(?:\s*input)?|detector|external/i.test(
    `${port?.id || ""} ${port?.name || ""} ${port?.type || ""}`,
  );
}

function clampParam(effect, paramId) {
  const def = getEffectDefinition(effect.pluginId);
  const param = def?.params.find((p) => p.id === paramId);
  if (!param) return Number(effect.params?.[paramId]) || 0;
  const raw = Number(effect.params?.[paramId]);
  const value = Number.isFinite(raw) ? raw : param.value;
  return Math.max(param.min, Math.min(param.max, value));
}

function makeImpulse(ctx, seconds, decay) {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * seconds));
  const impulse = ctx.createBuffer(2, length, rate);
  let seed = 2166136261;
  for (const character of `${rate}:${seconds}:${decay}`) seed = Math.imul(seed ^ character.charCodeAt(0), 16777619) >>> 0;
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      data[i] = (seed / 4294967296 * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}
