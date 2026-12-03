import { automationValueForPoints, getPlayableMidiNotes } from '../engine/audio-engine.js';
import { normalizeEffectInstance, getPluginSidechainCapability, assertPluginAutomationSupported } from '../plugins/catalog.js';
import { getMidiEventsWithinRegions } from '../midi/regions.js';

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("原生渲染已取消");
  error.name = "AbortError";
  throw error;
}

function paramsWithAutomationAtBeat(track, fx, beat) {
  const normalized = normalizeEffectInstance(fx);
  const next = { ...(normalized.params || {}) };
  const automated = track.automation?.plugins?.[normalized.id] || {};
  for (const [paramId, points] of Object.entries(automated)) {
    next[paramId] = automationValueForPoints(points, beat, Number(next[paramId]) || 0);
  }
  return next;
}

export function paramEventsForClip(track, fx, clip, engine, sampleRate) {
  assertPluginAutomationSupported([{ ...track, effects: [fx] }]);
  const automated = track.automation?.plugins?.[fx.id] || {};
  const startSec = engine.timelineBeatToSec(clip.startBeat);
  const clipEndBeat = engine.timelineSecToBeat(startSec + clip.durationSec);
  const clipFrames = Math.max(1, Math.ceil(Math.max(0, Number(clip.durationSec) || 0) * sampleRate));
  const stepFrames = 256;
  const events = [];
  for (const [paramId, points] of Object.entries(automated)) {
    const sorted = (Array.isArray(points) ? points : [])
      .filter((point) => Number.isFinite(Number(point.beat)) && Number.isFinite(Number(point.value)))
      .sort((a, b) => a.beat - b.beat);
    if (!sorted.length) continue;
    const fallback = Number(fx.params?.[paramId]) || 0;
    for (let time = stepFrames; time < clipFrames; time += stepFrames) {
      const beat = engine.timelineSecToBeat(startSec + time / sampleRate);
      if (beat <= clip.startBeat || beat >= clipEndBeat) continue;
      events.push({
        id: String(paramId),
        time,
        value: automationValueForPoints(sorted, beat, fallback),
      });
    }
    for (const point of sorted) {
      if (point.beat <= clip.startBeat || point.beat >= clipEndBeat) continue;
      const time = Math.max(1, Math.round(engine.beatRangeToSec(clip.startBeat, point.beat) * sampleRate));
      if (time >= clipFrames) continue;
      events.push({
        id: String(paramId),
        time,
        value: Number(point.value) || 0,
      });
    }
  }
  const unique = new Map();
  for (const event of events) unique.set(`${event.id}:${event.time}`, event);
  return Array.from(unique.values()).sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

export function createEffectRenderSegments(effects = []) {
  const segments = [];
  for (const rawEffect of effects) {
    const effect = normalizeEffectInstance(rawEffect);
    if (effect.bypass) continue;
    const kind = effect.provider === "builtin" && effect.audioReady !== false
      ? "builtin"
      : "native";
    const previous = segments[segments.length - 1];
    if (previous?.kind === kind) previous.effects.push(effect);
    else segments.push({ kind, effects: [effect] });
  }
  return segments;
}

export async function renderClipWithNativeHost(engine, found, { signal = null } = {}) {
  throwIfAborted(signal);
  assertPluginAutomationSupported([found.track]);
  const source = await engine.renderClipSourceWav(found.clip.id, { signal });
  throwIfAborted(signal);
  return renderEffectChainWithNativeHost(engine, {
    track: found.track,
    clip: found.clip,
    source,
  }, { signal });
}

export async function renderMixNodeWithNativeHost(engine, { track, source, startBeat = 0 } = {}, { signal = null } = {}) {
  throwIfAborted(signal);
  assertPluginAutomationSupported([track]);
  const faderRendered = await engine.renderAudioBlobWithTrackFader(source, { track, startBeat });
  throwIfAborted(signal);
  return renderEffectChainWithNativeHost(engine, {
    track,
    clip: {
      startBeat,
      durationSec: faderRendered.durationSec,
    },
    source: faderRendered,
  }, { signal });
}

export async function renderMidiInstrumentWithNativeHost(engine, { track } = {}, { signal = null } = {}) {
  const instrument = track?.instrumentConfig;
  if (!track || track.kind !== "midi" || instrument?.type !== "native-au-instrument") {
    throw new Error("请选择已配置 AU 音源的 MIDI 音轨");
  }
  if (signal?.aborted) {
    const error = new Error("AU 音源渲染已取消");
    error.name = "AbortError";
    throw error;
  }
  const sampleRate = engine.ctx?.sampleRate || 44100;
  const channel = Math.max(0, Math.min(15, Math.round(Number(track.midiChannel) || 0)));
  const atSample = (beat) => Math.max(0, Math.round(engine.timelineBeatToSec(Math.max(0, Number(beat) || 0)) * sampleRate));
  const midiEvents = [];
  if (track.midiBankMsb !== null && track.midiBankMsb !== "" && Number.isFinite(Number(track.midiBankMsb))) {
    midiEvents.push({ sampleTime: 0, data: [0xb0 | channel, 0, Math.max(0, Math.min(127, Math.round(Number(track.midiBankMsb))))] });
  }
  if (track.midiBankLsb !== null && track.midiBankLsb !== "" && Number.isFinite(Number(track.midiBankLsb))) {
    midiEvents.push({ sampleTime: 0, data: [0xb0 | channel, 32, Math.max(0, Math.min(127, Math.round(Number(track.midiBankLsb))))] });
  }
  if (track.midiProgram !== null && track.midiProgram !== "" && Number.isFinite(Number(track.midiProgram))) {
    midiEvents.push({ sampleTime: 0, data: [0xc0 | channel, Math.max(0, Math.min(127, Math.round(Number(track.midiProgram))))] });
  }
  for (const event of getMidiEventsWithinRegions(track)) {
    const eventChannel = Math.max(0, Math.min(15, Math.round(Number(event.channel ?? channel) || 0)));
    const value = Math.max(0, Math.min(127, Math.round(Number(event.value) || 0)));
    let data = null;
    if (event.type === "cc") data = [0xb0 | eventChannel, Math.max(0, Math.min(127, Math.round(Number(event.controller) || 0))), value];
    if (event.type === "program-change") data = [0xc0 | eventChannel, value];
    if (event.type === "channel-pressure") data = [0xd0 | eventChannel, value];
    if (event.type === "poly-aftertouch") data = [0xa0 | eventChannel, Math.max(0, Math.min(127, Math.round(Number(event.pitch) || 60))), value];
    if (event.type === "pitch-bend") {
      const bend = Math.max(0, Math.min(16383, Math.round(Number(event.value) || 0) + 8192));
      data = [0xe0 | eventChannel, bend & 0x7f, (bend >> 7) & 0x7f];
    }
    if (data) midiEvents.push({ sampleTime: atSample(event.beat), data });
  }
  let endBeat = 0;
  for (const note of getPlayableMidiNotes(track, engine.store.project)) {
    const noteChannel = Math.max(0, Math.min(15, Math.round(Number(note.channel ?? channel) || 0)));
    const pitch = Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60)));
    const startBeat = Math.max(0, Number(note.startBeat) || 0);
    const noteEndBeat = startBeat + Math.max(0.01, Number(note.durationBeats) || 0.25);
    const velocity = Math.max(1, Math.min(127, Math.round((Number(note.velocity) || 0.85) * 127)));
    midiEvents.push({ sampleTime: atSample(startBeat), data: [0x90 | noteChannel, pitch, velocity] });
    midiEvents.push({ sampleTime: atSample(noteEndBeat), data: [0x80 | noteChannel, pitch, 0] });
    endBeat = Math.max(endBeat, noteEndBeat);
  }
  for (const event of getMidiEventsWithinRegions(track)) endBeat = Math.max(endBeat, Number(event.beat) || 0);
  midiEvents.sort((left, right) => left.sampleTime - right.sampleTime || ((left.data[0] & 0xf0) === 0x80 ? -1 : 1));
  const durationSec = Math.max(1, engine.timelineBeatToSec(endBeat) + 2);
  const response = await fetch("/api/native-host/render-instrument", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      sampleRate,
      channels: 2,
      durationSec,
      midiEvents,
      instrument: {
        id: instrument.pluginId,
        pluginId: instrument.pluginId,
        name: instrument.name,
        provider: instrument.provider,
        format: instrument.format,
        componentType: instrument.componentType,
        componentSubType: instrument.componentSubType,
        componentManufacturer: instrument.componentManufacturer,
        params: instrument.params || {},
      },
    }),
  });
  const data = await response.json().catch(() => ({}));
  throwIfAborted(signal);
  if (!response.ok) throw new Error(data.detail || data.error || "AU 音源渲染失败");
  if (!data.audioBase64) throw new Error("AU 音源宿主没有返回音频");
  return {
    blob: base64ToWavBlob(data.audioBase64, data.mimeType || "audio/wav"),
    durationSec: Number(data.durationSec) || durationSec,
    sampleRate: Number(data.sampleRate) || sampleRate,
    channels: Number(data.channels) || 2,
    appliedMidiEvents: Number(data.appliedMidiEvents) || midiEvents.length,
  };
}

async function renderEffectChainWithNativeHost(engine, { track, clip, source }, { signal = null } = {}) {
  let currentSource = source;
  let latencySamples = 0;
  let signalVerification = null;
  for (const segment of createEffectRenderSegments(track.effects)) {
    throwIfAborted(signal);
    if (segment.kind === "builtin") {
      currentSource = await engine.renderAudioBlobWithBuiltinEffects(currentSource, {
        track,
        clip,
        effects: segment.effects,
        signal,
      });
      throwIfAborted(signal);
      continue;
    }
    const rendered = await renderNativeEffectSegment(engine, { track, clip }, currentSource, segment.effects, { signal });
    latencySamples += rendered.latencySamples;
    signalVerification = rendered.signalVerification || signalVerification;
    currentSource = await engine.inspectRenderedAudioSource({
      ...currentSource,
      blob: rendered.blob,
    });
    throwIfAborted(signal);
  }
  return {
    blob: currentSource.blob,
    latencySamples,
    durationSec: currentSource.durationSec,
    signalVerification,
  };
}

async function renderNativeEffectSegment(engine, found, source, effects, { signal = null } = {}) {
  if (signal?.aborted) {
    const error = new Error("导出已取消");
    error.name = "AbortError";
    throw error;
  }
  const audioBase64 = await blobToBase64(source.blob);
  const normalizedEffects = effects
    .map((fx) => normalizeEffectInstance(fx))
    .filter((fx) => !fx.bypass && (fx.audioReady === false || fx.provider !== "builtin"));
  const project = engine.store.project;
  const inputState = fx => JSON.stringify({ pluginId: normalizeEffectInstance(fx).pluginId, params: normalizeEffectInstance(fx).params, automation: found.track.automation?.plugins?.[fx.id] });
  const expectedState = new Map(normalizedEffects.map(fx => [fx.id, inputState(fx)]));
  const chain = normalizedEffects
    .map((fx) => ({
      effectId: fx.id,
      pluginId: fx.pluginId,
      name: fx.name,
      provider: fx.provider,
      format: fx.format,
      componentType: fx.componentType,
      componentSubType: fx.componentSubType,
      componentManufacturer: fx.componentManufacturer,
      params: paramsWithAutomationAtBeat(found.track, fx, found.clip.startBeat),
      paramEvents: paramEventsForClip(found.track, fx, { ...found.clip, durationSec: source.durationSec }, engine, source.sampleRate),
    }));
  if (!chain.length) return { blob: source.blob, latencySamples: 0 };
  const allTrackEffects = (found.track.effects || [])
    .map((fx) => normalizeEffectInstance(fx))
    .filter((fx) => !fx.bypass && fx.provider !== "builtin");
  const configuredTargetId = found.track.sidechain?.targetEffectId || null;
  const eligibleTargets = allTrackEffects.filter((fx) => getPluginSidechainCapability(fx).renderReady);
  const sidechainTarget = configuredTargetId
    ? eligibleTargets.find((fx) => fx.id === configuredTargetId) || null
    : eligibleTargets[0] || null;
  const supportsNativeSidechain = found.track.kind === "audio"
    && found.track.sidechain?.mode === "plugin-aux"
    && found.track.sidechain?.enabled
    && Boolean(sidechainTarget)
    && normalizedEffects.some((fx) => fx.id === sidechainTarget.id);
  const sidechainSource = supportsNativeSidechain
    ? await engine.renderTrackSidechainWav({
      targetTrack: found.track,
      startBeat: found.clip.startBeat,
      durationSec: source.durationSec,
      sampleRate: source.sampleRate,
    })
    : null;
  const sidechainAudioBase64 = sidechainSource ? await blobToBase64(sidechainSource.blob) : "";
  const resp = await fetch("/api/native-host/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      audioBase64,
      sampleRate: source.sampleRate,
      channels: source.channels,
      durationSec: source.durationSec,
      chain,
      ...(sidechainAudioBase64 ? { sidechainAudioBase64 } : {}),
      ...(sidechainTarget ? {
        sidechainTargetEffectId: sidechainTarget.id,
        sidechainTargetPluginId: sidechainTarget.pluginId,
      } : {}),
    }),
  });
  const data = await resp.json().catch(() => ({}));
  throwIfAborted(signal);
  if (!resp.ok) {
    throw new Error(data.detail || data.error || "本地插件宿主渲染失败");
  }
  if (!data.audioBase64) {
    throw new Error("本地插件宿主未返回音频结果");
  }
  const requestedAUEvents = chain.filter(fx => fx.provider === "native:au" || fx.format === "AU")
    .reduce((sum, fx) => sum + fx.paramEvents.length, 0);
  const confirmedAUEvents = Object.hasOwn(data, "appliedAUAutomationEvents") ? data.appliedAUAutomationEvents : data.appliedAutomationEvents;
  if (requestedAUEvents && (!Number.isInteger(confirmedAUEvents) || confirmedAUEvents !== requestedAUEvents)) {
    throw new Error("AU 宿主未确认参数自动化已完整执行，请重启新版 AU 宿主后重试");
  }
  const latencySamples = Number(data.latencySamples);
  const reportedByPlugin = new Map(
    (Array.isArray(data.renderedPlugins) ? data.renderedPlugins : [])
      .filter((item) => Number.isFinite(Number(item.latencySamples)))
      .map((item) => [item.pluginId, Math.max(0, Math.round(Number(item.latencySamples)))])
  );
  const reportedByEffect = new Map((Array.isArray(data.renderedPlugins) ? data.renderedPlugins : [])
    .filter(item => item.effectId && Number.isFinite(Number(item.latencySamples)))
    .map(item => [item.effectId, Math.max(0, Math.round(Number(item.latencySamples)))]));
  const renderedEffectIds = new Set(chain.map((fx) => fx.effectId));
  const liveTrack = [...(engine.store.project.tracks || []), ...(engine.store.project.returns || [])].find(track => track.id === found.track.id);
  let updated = false;
  for (const fx of found.track.effects || []) {
    if (!renderedEffectIds.has(fx.id)) continue;
    if (project !== engine.store.project || !liveTrack?.effects?.includes(fx) || expectedState.get(fx.id) !== inputState(fx)) continue;
    const reported = reportedByEffect.get(fx.id)
      ?? (chain.filter(item => item.pluginId === fx.pluginId).length === 1 ? reportedByPlugin.get(fx.pluginId) : null)
      ?? (chain.length === 1 && Number.isFinite(latencySamples) ? latencySamples : null);
    if (data.signalVerification) { fx.lastRenderVerification = data.signalVerification; updated = true; }
    if (reported == null) continue;
    fx.latencySamples = Math.max(0, Math.round(reported));
    fx.latencyKnown = true;
    updated = true;
  }
  if (updated) engine.store.emit({ history: false });
  return {
    blob: base64ToWavBlob(data.audioBase64, data.mimeType || "audio/wav"),
    latencySamples: Number.isFinite(latencySamples) ? Math.max(0, Math.round(latencySamples)) : 0,
    signalVerification: data.signalVerification || null,
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function base64ToWavBlob(base64, mimeType) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}
