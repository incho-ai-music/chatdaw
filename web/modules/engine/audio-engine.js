/** Web Audio 播放引擎 */

import {
  estimateTrackLatencySamples,
  getEffectDefinition,
  getUnsupportedRealtimeEffects,
  normalizeEffectInstance,
  assertPluginAutomationSupported,
  getPluginParameterCapability,
} from "../plugins/catalog.js";
import { applyMidiOutputTiming, buildMidiClockEvents, normalizeMidiSync } from "../midi/clock.js";
import { getMidiEventsWithinRegions, getMidiNotesWithinRegions } from "../midi/regions.js";
import { RealtimeAUFrameBridge } from "../plugins/realtime-bridge.js";
import { beatRangeToSeconds, beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { clipPlaybackRate, sourceDurationForTimelineRange, sourceOffsetAtTimelineOffset } from "../audio/clip-edit.js";
import { analyzeMusicBuffer } from "../analysis/music.js";
import { createPiano, createPianoSeekVoice, loadPianoBuffers } from "../audio/piano.js";
import { scheduleDrumHit, drumHitDuration } from "../audio/drums.js";
import { createTrackEffectChain, syncTrackEffectChain } from "./effect-chain.js";
import { audioSourceState, clipRenderCacheKey, trackRenderState } from "./render-cache.js";

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("导出已取消");
  error.name = "AbortError";
  throw error;
}

export class AudioEngine {
  constructor(store) {
    this.store = store;
    this.ctx = null;
    this.playing = false;
    this.playStartCtxTime = 0;
    this.playStartBeat = 0;
    this.raf = 0;
    this.onTick = null;
    this.onMeters = null;
    this.trackNodes = new Map();
    this.masterNodes = null;
    this.returnNodes = null;
    this.bufferCache = new Map();
    this.musicAnalysisRequests = new Map();
    this.bufferOrigins = new WeakMap();
    this.nativeRenderClip = null;
    this.nativeRenderMix = null;
    this.nativeRenderMidiInstrument = null;
    this.nativePlaybackCache = new Map();
    this.nativePlaybackInflight = new Map();
    this.nativeMixPlaybackCache = new Map();
    this.nativeMixPlaybackInflight = new Map();
    this.nativeInstrumentPlaybackCache = new Map();
    this.nativeInstrumentPlaybackInflight = new Map();
    this.renderCacheGeneration = 0;
    this.activeSources = [];
    this.playRequestId = 0;
    this.loopRestarting = false;
    this.latencyLayout = null;
    this.lastOfflineAnalysis = null;
    this.metronomeBeatIndex = null;
    this.midiOutputAdapter = null;
    this.midiOutputTimers = [];
    this.midiClockTimers = [];
    this.realtimeAUBridgeConfig = null;
    this.realtimeAUBridgeConfigs = [];
    this.activeRealtimeAUBridgeConfigs = null;
    this.realtimeAUBridge = null;
    this.realtimeAUBridges = new Map();
    this.realtimeAUState = { state: "idle" };
    this.realtimeAUStates = new Map();
    this.onRealtimeAUState = null;
    this.realtimeAUAutomationValues = new Map();
    this.realtimeAUAutomationQueue = Promise.resolve();
    this.realtimeAUAutomationGeneration = 0;
    this.realtimeAUAutomationError = "";
    this.realtimeAURouteReconcileQueue = Promise.resolve();
    this.beforePlay = null;
    this.previewSource = null;
    this.previewGain = null;
    this.previewClipId = "";
    this.previewRequestId = 0;
    this.onPreviewState = null;
    this.store.subscribe?.(() => {
      this.invalidateRenderCaches();
      this.syncRealtimeMixState();
    });
  }

  invalidateRenderCaches() {
    this.renderCacheGeneration += 1;
    this.nativePlaybackCache.clear();
    this.nativeMixPlaybackCache.clear();
    this.nativeInstrumentPlaybackCache.clear();
  }

  setMidiOutputAdapter(adapter) {
    this.midiOutputAdapter = adapter || null;
  }

  setNativeRenderClip(renderer) {
    this.nativeRenderClip = typeof renderer === "function" ? renderer : null;
  }

  setNativeRenderMix(renderer) {
    this.nativeRenderMix = typeof renderer === "function" ? renderer : null;
  }

  setNativeRenderMidiInstrument(renderer) {
    this.nativeRenderMidiInstrument = typeof renderer === "function" ? renderer : null;
  }

  setBeforePlay(handler) {
    this.beforePlay = typeof handler === "function" ? handler : null;
  }

  setRealtimeAUBridge(plugin, options = {}) {
    this.realtimeAUBridgeConfig = plugin
      ? { plugin, ...options }
      : null;
    this.realtimeAUBridgeConfigs = this.realtimeAUBridgeConfig ? [this.realtimeAUBridgeConfig] : [];
    return this.realtimeAUBridgeConfig;
  }

  setRealtimeAURoutes(routes = []) {
    const nextRoutes = (Array.isArray(routes) ? routes : [])
      .filter((route) => route?.plugin || (Array.isArray(route?.plugins) && route.plugins.length))
      .map((route) => ({ ...route }));
    const masterRoutes = nextRoutes.filter((route) => !route.trackId);
    const targetIds = nextRoutes.filter((route) => route.trackId).map((route) => route.trackId);
    if (masterRoutes.length > 1) throw new Error("实时 AU 路由当前只允许一条主输出链");
    if (new Set(targetIds).size !== targetIds.length) throw new Error("同一音轨、Bus 或 Return 只能配置一条实时 AU 链");
    this.realtimeAUBridgeConfigs = nextRoutes;
    this.realtimeAUBridgeConfig = nextRoutes[0] || null;
    return this.realtimeAUBridgeConfigs;
  }

  getRealtimeAUBridgeConfigs() {
    const configured = this.realtimeAUBridgeConfigs.length
      ? this.realtimeAUBridgeConfigs
      : (this.realtimeAUBridgeConfig ? [this.realtimeAUBridgeConfig] : []);
    return [...(this.activeRealtimeAUBridgeConfigs || configured)];
  }

  buildRealtimeAUInstrumentRoutes(startBeat = 0) {
    const configured = this.getRealtimeAUBridgeConfigs();
    const byTrackId = new Map(configured.filter((route) => route.trackId).map((route) => [route.trackId, route]));
    const routes = [...configured];
    for (const track of this.store.project.tracks || []) {
      if (track.kind !== "midi" || track.instrumentConfig?.type !== "native-au-instrument") continue;
      const instrumentConfig = track.instrumentConfig;
      const instrument = {
        id: instrumentConfig.pluginId,
        pluginId: instrumentConfig.pluginId,
        effectId: `instrument:${track.id}`,
        name: instrumentConfig.name || "AU 音源",
        provider: instrumentConfig.provider,
        format: instrumentConfig.format,
        componentType: instrumentConfig.componentType,
        componentSubType: instrumentConfig.componentSubType,
        componentManufacturer: instrumentConfig.componentManufacturer,
        params: instrumentConfig.params || {},
      };
      const nativeAUEffects = getUnsupportedRealtimeEffects(track.effects)
        .filter((effect) => effect.provider === "native:au" && effect.format === "AU")
        .map((effect) => this.realtimeAUPluginFromEffect(effect));
      const existing = byTrackId.get(track.id);
      const route = existing || {
        routeId: `instrument-route:${track.id}`,
        trackId: track.id,
        channels: 2,
        blockFrames: 128,
        maxInFlight: 24,
      };
      const next = {
        ...route,
        instrument,
        midiEvents: this.buildRealtimeAUMidiEvents(track, startBeat),
        plugins: nativeAUEffects,
        plugin: nativeAUEffects[0] || null,
        inputCount: 0,
        sidechainInput: false,
        sidechainTargetEffectId: "",
      };
      if (existing) {
        const index = routes.indexOf(existing);
        if (index >= 0) routes[index] = next;
      } else {
        routes.push(next);
      }
    }
    return routes.filter((route) => route.instrument || route.plugin || (Array.isArray(route.plugins) && route.plugins.length));
  }

  buildRealtimeAUMidiEvents(track, startBeat = 0) {
    const sampleRate = this.ctx?.sampleRate || 44100;
    const baseSec = this.timelineBeatToSec(Math.max(0, Number(startBeat) || 0));
    const atSample = (beat) => Math.max(0, Math.round((this.timelineBeatToSec(Math.max(0, Number(beat) || 0)) - baseSec) * sampleRate));
    const channel = Math.max(0, Math.min(15, Math.round(Number(track.midiChannel) || 0)));
    const events = [];
    if (track.midiBankMsb !== null && track.midiBankMsb !== "" && Number.isFinite(Number(track.midiBankMsb))) {
      events.push({ sampleTime: 0, data: [0xb0 | channel, 0, Math.max(0, Math.min(127, Math.round(Number(track.midiBankMsb))))] });
    }
    if (track.midiBankLsb !== null && track.midiBankLsb !== "" && Number.isFinite(Number(track.midiBankLsb))) {
      events.push({ sampleTime: 0, data: [0xb0 | channel, 32, Math.max(0, Math.min(127, Math.round(Number(track.midiBankLsb))))] });
    }
    if (track.midiProgram !== null && track.midiProgram !== "" && Number.isFinite(Number(track.midiProgram))) {
      events.push({ sampleTime: 0, data: [0xc0 | channel, Math.max(0, Math.min(127, Math.round(Number(track.midiProgram))))] });
    }
    const previousPedals = buildMidiOutputEvents({
      events: getMidiEventsWithinRegions(track).filter(event => event.type === "cc" && Number(event.controller) === 64 && Number(event.beat) < startBeat),
      startBeat,
      channel,
    });
    for (const event of previousPedals) events.push({ sampleTime: 0, data: event.data });
    for (const event of getMidiEventsWithinRegions(track)) {
      const beat = Number(event.beat) || 0;
      if (beat < startBeat) continue;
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
      if (data) events.push({ sampleTime: atSample(beat), data });
    }
    for (const note of getPlayableMidiNotes(track, this.store.project)) {
      const noteChannel = Math.max(0, Math.min(15, Math.round(Number(note.channel ?? channel) || 0)));
      const pitch = Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60)));
      const noteStart = Math.max(0, Number(note.startBeat) || 0);
      const noteEnd = noteStart + Math.max(0.01, Number(note.durationBeats) || 0.25);
      if (noteEnd <= startBeat) continue;
      const velocity = Math.max(1, Math.min(127, Math.round((Number(note.velocity) || 0.85) * 127)));
      events.push({ sampleTime: noteStart < startBeat ? 0 : atSample(noteStart), data: [0x90 | noteChannel, pitch, velocity] });
      events.push({ sampleTime: atSample(noteEnd), data: [0x80 | noteChannel, pitch, 0] });
    }
    events.sort((left, right) => left.sampleTime - right.sampleTime || ((left.data[0] & 0xf0) === 0x80 ? -1 : 1));
    return events;
  }

  realtimeAURouteKey(config) {
    return config?.routeId || config?.trackId || "master";
  }

  getRealtimeAUEffectIdsForTrack(trackId) {
    if (!trackId) return new Set();
    const ids = new Set();
    for (const config of this.getRealtimeAUBridgeConfigs()) {
      if (config.trackId !== trackId) continue;
      const plugins = Array.isArray(config.plugins) && config.plugins.length
        ? config.plugins
        : (config.plugin ? [config.plugin] : []);
      for (const plugin of plugins) {
        const id = plugin?.effectId || plugin?.pluginId || plugin?.id;
        if (id) ids.add(id);
      }
    }
    return ids;
  }

  stripRealtimeAUEffects(track) {
    const ids = this.getRealtimeAUEffectIdsForTrack(track?.id);
    if (!ids.size) return track;
    return {
      ...track,
      effects: (track.effects || []).filter((effect) => !ids.has(effect.id || effect.effectId)),
    };
  }

  getRealtimeAUBridgeState() {
    return {
      ...this.realtimeAUState,
      automationError: this.realtimeAUAutomationError,
      routeCount: this.realtimeAUBridges.size,
      routes: Object.fromEntries(Array.from(this.realtimeAUStates.entries())),
    };
  }

  hasRealtimeAUBridgeForEffect(effectId) {
    if (!effectId) return false;
    return this.getRealtimeAUBridgeConfigs().some((config) => {
      const plugins = Array.isArray(config.plugins) && config.plugins.length
        ? config.plugins
        : (config.plugin ? [config.plugin] : []);
      if (!plugins.some((plugin) => (plugin?.effectId || plugin?.pluginId || plugin?.id) === effectId)) return false;
      return this.realtimeAUBridges.has(this.realtimeAURouteKey(config));
    });
  }

  async configureRealtimeAUBridge(plugin, options = {}) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    await this.stopRealtimeAUBridge({ preserveConfig: false });
    this.setRealtimeAUBridge(plugin, options);
    if (wasPlaying) return this.play();
    return { cancelled: false };
  }

  async configureRealtimeAURoutes(routes = []) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    await this.stopRealtimeAUBridge({ preserveConfig: false });
    this.setRealtimeAURoutes(routes);
    if (wasPlaying) return this.play();
    return { cancelled: false };
  }

  realtimeAUProjectTarget(trackId) {
    return [
      ...(this.store.project.tracks || []),
      ...(this.store.project.returns || []),
    ].find((track) => track.id === trackId) || null;
  }

  realtimeAUPluginFromEffect(effect, previous = {}) {
    const plugin = normalizeEffectInstance(effect);
    const effectId = plugin.id || plugin.effectId;
    return {
      ...previous,
      effectId,
      pluginId: plugin.pluginId,
      name: plugin.name,
      provider: plugin.provider,
      format: plugin.format,
      componentType: plugin.componentType,
      componentSubType: plugin.componentSubType,
      componentManufacturer: plugin.componentManufacturer,
      params: plugin.params || {},
    };
  }

  reconcileRealtimeAUConfig(config) {
    if (!config?.trackId) return config;
    const track = this.realtimeAUProjectTarget(config.trackId);
    if (!track) return null;
    const previousPlugins = Array.isArray(config.plugins) && config.plugins.length
      ? config.plugins
      : (config.plugin ? [config.plugin] : []);
    const previousByEffectId = new Map(previousPlugins.map((plugin) => [
      plugin?.effectId || plugin?.pluginId || plugin?.id,
      plugin,
    ]));
    const configuredProvider = previousPlugins[0]?.provider || config.plugin?.provider || "native:au";
    const plugins = (track.effects || [])
      .map((effect) => normalizeEffectInstance(effect))
      .filter((effect) => !effect.bypass && effect.provider === configuredProvider)
      .map((effect) => this.realtimeAUPluginFromEffect(effect, previousByEffectId.get(effect.id)));
    if (!plugins.length) return null;
    return {
      ...config,
      plugin: plugins[0],
      plugins,
    };
  }

  realtimeAURouteSignature(routes = []) {
    return (Array.isArray(routes) ? routes : []).map((route) => {
      const plugins = Array.isArray(route.plugins) && route.plugins.length
        ? route.plugins
        : (route.plugin ? [route.plugin] : []);
      return [
        this.realtimeAURouteKey(route),
        route.sidechainInput === true ? "sidechain" : "main",
        Number(route.inputCount) || 1,
        Number(route.port) || 8805,
        Number(route.blockFrames) || 128,
        Number(route.maxInFlight) || 24,
        Number(route.minOutputBlocks) || 0,
        Number(route.maxOutputBlocks) || 0,
        Number(route.maxQueued) || 0,
        route.sidechainTargetEffectId || "",
        ...plugins.map((plugin) => [
          plugin?.effectId || plugin?.id || "",
          plugin?.pluginId || "",
          plugin?.provider || "",
          plugin?.format || "",
          plugin?.componentType || "",
          plugin?.componentSubType || "",
          plugin?.componentManufacturer || "",
        ].join("~")),
      ].join(":");
    }).join("|");
  }

  async reconcileRealtimeAURoutes() {
    this.realtimeAURouteReconcileQueue = this.realtimeAURouteReconcileQueue
      .catch(() => {})
      .then(async () => {
        const current = this.getRealtimeAUBridgeConfigs();
        if (!current.length) return false;
        const next = current
          .map((config) => this.reconcileRealtimeAUConfig(config))
          .filter(Boolean);
        if (this.realtimeAURouteSignature(current) === this.realtimeAURouteSignature(next)) return false;
        await this.configureRealtimeAURoutes(next);
        return true;
      });
    return this.realtimeAURouteReconcileQueue;
  }

  async clearRealtimeAUBridge() {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    await this.stopRealtimeAUBridge({ preserveConfig: false });
    if (wasPlaying) return this.play();
    return { cancelled: false };
  }

  async setRealtimeAUBridgeParams(params, effectId = "", targetId = "") {
    const owners = [...(this.store.project.tracks || []), ...(this.store.project.returns || [])];
    const effect = owners.filter((track) => !targetId || track.id === targetId)
      .flatMap((track) => track.effects || []).find((item) => item.id === effectId);
    if (effect) {
      for (const paramId of Object.keys(params || {})) {
        const capability = getPluginParameterCapability(effect, paramId);
        if (!capability.realtime) throw new Error(capability.reason);
      }
    }
    let bridge = targetId ? this.realtimeAUBridges.get(targetId) : null;
    if (!bridge && effectId) {
      for (const [routeKey, config] of this.getRealtimeAUBridgeConfigs().map((item) => [this.realtimeAURouteKey(item), item])) {
        const plugins = Array.isArray(config.plugins) && config.plugins.length
          ? config.plugins
          : (config.plugin ? [config.plugin] : []);
        if (plugins.some((plugin) => (plugin?.effectId || plugin?.pluginId || plugin?.id) === effectId)) {
          bridge = this.realtimeAUBridges.get(routeKey);
          break;
        }
      }
    }
    bridge ||= this.realtimeAUBridge;
    if (!bridge) throw new Error("实时 AU 尚未接入播放图");
    return bridge.setParams(params, effectId);
  }

  getRealtimeAUAutomationUpdates(beat) {
    const tracks = [
      ...(this.store.project.tracks || []),
      ...(this.store.project.returns || []),
    ];
    const updates = [];
    for (const config of this.getRealtimeAUBridgeConfigs()) {
      if (!config.trackId) continue;
      const track = tracks.find((item) => item.id === config.trackId);
      if (!track) continue;
      const plugins = Array.isArray(config.plugins) && config.plugins.length
        ? config.plugins
        : (config.plugin ? [config.plugin] : []);
      for (const plugin of plugins) {
        const effectId = plugin?.effectId || plugin?.pluginId || plugin?.id;
        if (!effectId) continue;
        const automatedParams = track.automation?.plugins?.[effectId] || {};
        const params = {};
        const changedKeys = [];
        for (const [paramId, points] of Object.entries(automatedParams)) {
          const effect = track.effects?.find((item) => item.id === effectId) || plugin;
          if (!getPluginParameterCapability(effect, paramId).automatable) continue;
          const fallback = Number(plugin.params?.[paramId]);
          const value = automationValueAtBeat(points, beat, Number.isFinite(fallback) ? fallback : 0);
          const key = `${this.realtimeAURouteKey(config)}:${effectId}:${paramId}`;
          const previous = this.realtimeAUAutomationValues.get(key);
          if (previous !== undefined && Math.abs(previous - value) < 0.01) continue;
          params[paramId] = value;
          changedKeys.push([key, value]);
        }
        if (Object.keys(params).length) {
          updates.push({
            effectId,
            params,
            changedKeys,
            targetId: config.trackId,
          });
        }
      }
    }
    return updates;
  }

  syncRealtimeAUAutomation(beat, { strict = false } = {}) {
    const updates = this.getRealtimeAUAutomationUpdates(beat);
    if (!updates.length) return this.realtimeAUAutomationQueue;
    const generation = this.realtimeAUAutomationGeneration;
    let queue = this.realtimeAUAutomationQueue.catch(() => {});
    for (const update of updates) {
      for (const [key, value] of update.changedKeys) this.realtimeAUAutomationValues.set(key, value);
      queue = queue.then(async () => {
        if (generation !== this.realtimeAUAutomationGeneration || !this.playing) return;
        try {
          await this.setRealtimeAUBridgeParams(update.params, update.effectId, update.targetId);
          this.realtimeAUAutomationError = "";
        } catch (error) {
          for (const [key] of update.changedKeys) this.realtimeAUAutomationValues.delete(key);
          this.realtimeAUAutomationError = error?.message || String(error);
          throw error;
        }
      });
    }
    const result = queue.catch((error) => {
      if (strict) throw error;
      return undefined;
    });
    this.realtimeAUAutomationQueue = result;
    return result;
  }

  async stopRealtimeAUBridge({ preserveConfig = true } = {}) {
    this.realtimeAUAutomationGeneration += 1;
    this.realtimeAUAutomationValues.clear();
    this.realtimeAUAutomationError = "";
    const persistentRouteKeys = new Set(this.getRealtimeAUBridgeConfigs()
      .filter((config) => {
        const plugins = Array.isArray(config.plugins) && config.plugins.length
          ? config.plugins
          : (config.plugin ? [config.plugin] : []);
        return plugins.some((plugin) => plugin?.provider === "native:vst3");
      })
      .map((config) => this.realtimeAURouteKey(config)));
    const bridges = Array.from(this.realtimeAUBridges.entries());
    this.realtimeAUBridge = null;
    this.realtimeAUBridges.clear();
    this.realtimeAUStates.clear();
    this.activeRealtimeAUBridgeConfigs = null;
    await Promise.all(bridges.map(([routeKey, bridge]) => bridge.stop({
      preserveSession: preserveConfig && persistentRouteKeys.has(routeKey),
    })));
    this.realtimeAUState = { state: "idle" };
    this.onRealtimeAUState?.(this.getRealtimeAUBridgeState());
    if (!preserveConfig) {
      this.realtimeAUBridgeConfig = null;
      this.realtimeAUBridgeConfigs = [];
    }
  }

  async attachRealtimeAUBridge(config = this.realtimeAUBridgeConfig) {
    if (!config || !this.masterNodes) return;
    const routeKey = this.realtimeAURouteKey(config);
    if (this.realtimeAUBridges.has(routeKey)) return;
    const bridge = new RealtimeAUFrameBridge(this.ctx, {
      plugin: config.plugin,
      plugins: config.plugins,
      instrument: config.instrument,
      midiEvents: config.midiEvents,
      channels: config.channels || 2,
      inputCount: Number.isFinite(Number(config.inputCount))
        ? Number(config.inputCount)
        : (config.sidechainInput ? 2 : 1),
      sidechainInput: config.sidechainInput === true,
      sidechainTargetEffectId: config.sidechainTargetEffectId || "",
      blockFrames: config.blockFrames || 128,
      port: config.port || 8805,
      maxInFlight: config.maxInFlight || 24,
      maxQueued: config.maxQueued,
      minOutputBlocks: config.minOutputBlocks,
      maxOutputBlocks: config.maxOutputBlocks,
      onState: (state) => {
        const nextState = { ...state, targetId: config.trackId || "", routeKey };
        this.realtimeAUStates.set(routeKey, nextState);
        if (routeKey === this.realtimeAURouteKey(this.realtimeAUBridgeConfig)) {
          this.realtimeAUState = { ...this.realtimeAUState, ...nextState };
        }
        this.onRealtimeAUState?.(this.getRealtimeAUBridgeState());
      },
    });
    await bridge.start();
    const targetChain = config.trackId
      ? this.trackNodes.get(config.trackId) || this.returnNodes?.get(config.trackId)
      : null;
    if (config.trackId && !targetChain) {
      await bridge.stop();
      throw new Error(`未找到时间线实时原生插件目标轨道：${config.trackId}`);
    }
    const auxiliaryInput = config.sidechainInput ? targetChain?.sidechainInput : null;
    if (config.sidechainInput && !auxiliaryInput) {
      await bridge.stop();
      throw new Error("实时原生插件侧链需要目标音轨的辅助输入节点");
    }
    if (config.instrument && targetChain) {
      bridge.connect(null, targetChain.input);
    } else if (targetChain) {
      targetChain.analyser.disconnect();
      bridge.connect(targetChain.analyser, targetChain.latencyCompensation, auxiliaryInput);
    } else {
      this.masterNodes.brickwall.disconnect(this.masterNodes.analyser);
      bridge.connect(this.masterNodes.brickwall, this.masterNodes.analyser);
    }
    this.realtimeAUBridges.set(routeKey, bridge);
    this.realtimeAUStates.set(routeKey, { ...bridge.snapshot(), state: "running", targetId: config.trackId || "", routeKey });
    if (!this.realtimeAUBridge) this.realtimeAUBridge = bridge;
    if (routeKey === this.realtimeAURouteKey(this.realtimeAUBridgeConfig)) {
      this.realtimeAUState = { ...bridge.snapshot(), state: "running", targetId: config.trackId || "", routeKey };
    }
    this.onRealtimeAUState?.(this.getRealtimeAUBridgeState());
  }

  async ensureCtx() {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") await this.ctx.resume();
    return this.ctx;
  }

  async auditionMidiNote(track, pitch, velocity = 0.8, durationSec = 0.16) {
    if (track?.instrumentConfig?.type === "external-midi") return false;
    const ctx = await this.ensureCtx();
    if (track?.instrumentConfig?.type === "builtin-drums") {
      const output = ctx.createGain(); output.gain.value = Math.max(0, Math.min(1, Number(track.volume) || 0)); output.connect(ctx.destination);
      const hit = scheduleDrumHit(ctx, output, { pitch, velocity, time: ctx.currentTime });
      window.setTimeout(() => { hit?.disconnect(); output.disconnect(); }, (drumHitDuration(pitch) + 0.1) * 1000);
      return Boolean(hit);
    }
    if (track?.instrumentConfig?.type === "builtin-piano") {
      const output = ctx.createGain();
      output.gain.value = Math.max(0, Math.min(1, Number(track.volume) || 0));
      output.connect(ctx.destination);
      const piano = await createPiano(ctx, output);
      piano.start({ note: pitch, velocity: Math.round(velocity * 127), time: ctx.currentTime, duration: durationSec });
      window.setTimeout(() => { piano.dispose(); output.disconnect(); }, (durationSec + 0.2) * 1000);
      return true;
    }
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const level = Math.max(0.02, Math.min(1, Number(velocity) || 0.8)) * Math.max(0, Math.min(1, Number(track?.volume) || 0.85)) * 0.16;
    oscillator.type = ["sine", "triangle", "square", "sawtooth"].includes(track?.instrumentConfig?.waveform)
      ? track.instrumentConfig.waveform
      : "triangle";
    oscillator.frequency.value = 440 * 2 ** ((Math.max(0, Math.min(127, Number(pitch) || 60)) - 69) / 12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, level), now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.05, durationSec));
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(now);
    oscillator.stop(now + Math.max(0.06, durationSec) + 0.02);
    return true;
  }

  beatsToSec(beats) {
    return (beats * 60) / this.store.project.bpm;
  }

  secToBeats(sec) {
    return (sec * this.store.project.bpm) / 60;
  }

  timelineBeatToSec(beat) {
    return beatToSeconds(beat, this.store.project.tempoMap, this.store.project.bpm);
  }

  timelineSecToBeat(sec) {
    return secondsToBeat(sec, this.store.project.tempoMap, this.store.project.bpm);
  }

  beatRangeToSec(startBeat, endBeat) {
    return beatRangeToSeconds(startBeat, endBeat, this.store.project.tempoMap, this.store.project.bpm);
  }

  getPlayheadBeat() {
    if (!this.playing || !this.ctx) return this.playStartBeat;
    const elapsed = this.ctx.currentTime - this.playStartCtxTime;
    return this.timelineSecToBeat(this.timelineBeatToSec(this.playStartBeat) + elapsed);
  }

  setPlayheadBeat(beat) {
    const was = this.playing;
    if (was) this.pause();
    else this.playRequestId++;
    this.playStartBeat = Math.max(0, beat);
    if (this.onTick) this.onTick(this.playStartBeat);
    if (was) this.play();
  }

  async getBuffer(fileId) {
    const file = this.store.getFile(fileId);
    if (!file?.objectUrl) {
      this.bufferCache.delete(fileId);
      return null;
    }
    const sourceUrl = file.objectUrl;
    const cached = this.bufferCache.get(fileId);
    if (cached && this.bufferOrigins.get(cached) === sourceUrl) return cached;
    const ctx = await this.ensureCtx();
    try {
      const resp = await fetch(sourceUrl);
      if (!resp.ok) throw new Error(`音频读取失败：${resp.status}`);
      const ab = await resp.arrayBuffer();
      const buf = await ctx.decodeAudioData(ab.slice(0));
      // A pending decode from the previous project must not poison a reused logical file ID.
      if (this.store.getFile(fileId)?.objectUrl !== sourceUrl) return this.getBuffer(fileId);
      this.bufferCache.set(fileId, buf);
      this.bufferOrigins.set(buf, sourceUrl);
      return buf;
    } catch (error) {
      if (this.store.getFile(fileId)?.objectUrl !== sourceUrl) return this.getBuffer(fileId);
      throw error;
    }
  }

  async analyzeAudioFile(fileId) {
    const file = this.store.getFile(fileId);
    if (!file) throw new Error("音频素材不存在");
    const buffer = await this.getBuffer(fileId);
    if (!buffer) throw new Error("音频素材不可用");
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    const analysis = analyzePcmChannels({
      left,
      right,
      sampleRate: buffer.sampleRate,
    });
    return {
      fileId,
      name: file.name || fileId,
      durationSec: buffer.duration,
      channels: buffer.numberOfChannels,
      sampleRate: buffer.sampleRate,
      peakDb: analysis.peakDb,
      rmsDb: analysis.rmsDb,
      truePeakDb: analysis.truePeakDb,
      lufsIntegrated: analysis.lufsIntegrated,
      correlation: analysis.correlation,
      clipping: analysis.truePeakDb >= 0,
      spectrum: analysis.spectrum,
    };
  }

  async analyzeMusicFile(fileId, { onProgress, signal, maxAnalysisSeconds, onBeforeCommit } = {}) {
    if (signal?.aborted) { const error = new Error("音乐分析已取消"); error.name = "AbortError"; throw error; }
    const file = this.store.getFile(fileId);
    if (!file) throw new Error("音频素材不存在");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    this.musicAnalysisRequests.get(fileId)?.controller.abort();
    const request = { controller, project: this.store.project, source: file.objectUrl, analysis: JSON.stringify(file.musicAnalysis) };
    this.musicAnalysisRequests.set(fileId, request);
    const assertCurrent = () => {
      if (controller.signal.aborted) { const error = new Error("音乐分析已取消"); error.name = "AbortError"; throw error; }
      if (this.store.project !== request.project || this.store.getFile(fileId) !== file || file.objectUrl !== request.source || JSON.stringify(file.musicAnalysis) !== request.analysis) throw new Error("素材或分析结果已变化，本次分析未覆盖现有工程");
    };
    try {
      assertCurrent();
      const buffer = await this.getBuffer(fileId);
      assertCurrent();
      if (!buffer) throw new Error("音频素材不可用");
      const analysis = await analyzeMusicBuffer(buffer, { signal: controller.signal, maxAnalysisSeconds, onProgress: state => { assertCurrent(); onProgress?.(state); } });
      assertCurrent();
      let finishCommit;
      try { finishCommit = onBeforeCommit?.(); } catch { this.store.loadWarnings?.push("分析结果恢复信息未能记录"); }
      file.musicAnalysis = analysis;
      try { finishCommit?.(); } catch { this.store.loadWarnings?.push("分析结果已写入，但恢复信息未能记录"); }
      this.store.emit();
      return { fileId, name: file.name || fileId, ...analysis };
    } finally {
      signal?.removeEventListener("abort", abort);
      if (this.musicAnalysisRequests.get(fileId) === request) this.musicAnalysisRequests.delete(fileId);
    }
  }

  measureBufferRms(buffer, offsetSec = 0, durationSec = buffer?.duration || 0) {
    if (!buffer || !buffer.length || !buffer.numberOfChannels) return 0;
    const start = Math.max(0, Math.min(buffer.length - 1, Math.floor((Number(offsetSec) || 0) * buffer.sampleRate)));
    const frames = Math.max(1, Math.min(buffer.length - start, Math.floor((Number(durationSec) || buffer.duration) * buffer.sampleRate)));
    let sum = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let index = start; index < start + frames; index++) sum += data[index] * data[index];
    }
    return Math.sqrt(sum / (frames * buffer.numberOfChannels));
  }

  stopPreview({ notify = true } = {}) {
    this.previewRequestId += 1;
    const source = this.previewSource;
    this.previewSource = null;
    this.previewGain = null;
    this.previewClipId = "";
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* 已结束 */ }
      try { source.disconnect(); } catch { /* 已断开 */ }
    }
    if (notify) this.onPreviewState?.({ state: "idle", mode: "", message: "已停止预览" });
  }

  /**
   * 在工程副本上渲染一版混音。副本只在当前异步渲染期间挂到 engine.store，完成后立即恢复，
   * 因而试听方案不会写入工程，也不会污染当前播放链的项目引用。
   */
  async renderProjectSnapshot(project, { targetLufs = null, ceilingDb = -1, signal = null } = {}) {
    const currentProject = this.store.project;
    const currentAnalysis = this.lastOfflineAnalysis;
    this.store.project = structuredClone(project);
    try {
      const blob = await this.exportWav({
        targetLufs,
        ceilingDb,
        signal,
        renderNativeClip: this.nativeRenderClip,
        renderNativeMix: this.nativeRenderMix,
      });
      return {
        blob,
        analysis: this.lastOfflineAnalysis ? structuredClone(this.lastOfflineAnalysis) : null,
      };
    } finally {
      this.store.project = currentProject;
      this.lastOfflineAnalysis = currentAnalysis;
    }
  }

  async compareRenderedBlobs(sourceBlob, targetBlob) {
    const ctx = await this.ensureCtx();
    const decode = async (value) => {
      const blob = value?.blob instanceof Blob ? value.blob : value;
      if (!(blob instanceof Blob)) throw new Error("缺少可比较的混音版本");
      return ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
    };
    const [source, target] = await Promise.all([decode(sourceBlob), decode(targetBlob)]);
    const frameCount = Math.min(source.length, target.length);
    const channelCount = Math.min(source.numberOfChannels, target.numberOfChannels);
    if (!frameCount || !channelCount) return { changed: false, meanAbsDifference: 0, maxAbsDifference: 0, comparedSamples: 0 };
    let sum = 0;
    let max = 0;
    for (let channel = 0; channel < channelCount; channel++) {
      const sourceData = source.getChannelData(channel);
      const targetData = target.getChannelData(channel);
      for (let index = 0; index < frameCount; index++) {
        const difference = Math.abs(Number(sourceData[index]) - Number(targetData[index]));
        sum += difference;
        max = Math.max(max, difference);
      }
    }
    const comparedSamples = frameCount * channelCount;
    const meanAbsDifference = sum / comparedSamples;
    return {
      changed: meanAbsDifference > 0.00001 || max > 0.0001,
      meanAbsDifference,
      maxAbsDifference: max,
      comparedSamples,
      sourceDurationSec: source.duration,
      targetDurationSec: target.duration,
    };
  }

  async previewRenderedBlob(blob, {
    mode = "mix",
    message = "正在播放混音版本",
    referenceAnalysis = null,
    analysis = null,
  } = {}) {
    this.stopPreview({ notify: false });
    if (this.playing) this.pause();
    const requestId = ++this.previewRequestId;
    this.onPreviewState?.({ state: "loading", mode, message: "正在准备混音版本…" });
    try {
      const ctx = await this.ensureCtx();
      const sourceBlob = blob?.blob instanceof Blob ? blob.blob : blob;
      if (!(sourceBlob instanceof Blob)) throw new Error("混音版本没有可播放音频");
      const buffer = await ctx.decodeAudioData((await sourceBlob.arrayBuffer()).slice(0));
      if (requestId !== this.previewRequestId) return { cancelled: true };
      let previewGain = 1;
      let matchMessage = "";
      const referenceLufs = Number(referenceAnalysis?.lufsIntegrated);
      const actualLufs = Number(analysis?.lufsIntegrated);
      if (Number.isFinite(referenceLufs) && Number.isFinite(actualLufs)) {
        previewGain = Math.max(0.25, Math.min(4, 10 ** ((referenceLufs - actualLufs) / 20)));
        matchMessage = ` · 已匹配响度 ${(20 * Math.log10(previewGain)).toFixed(1)}dB`;
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = previewGain;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () => {
        if (this.previewSource !== source) return;
        this.previewSource = null;
        this.previewGain = null;
        this.previewClipId = "";
        try { source.disconnect(); } catch { /* 已断开 */ }
        try { gain.disconnect(); } catch { /* 已断开 */ }
        this.onPreviewState?.({ state: "ended", mode, message: "试听结束" });
      };
      this.previewSource = source;
      this.previewGain = gain;
      source.start();
      this.onPreviewState?.({ state: "playing", mode, durationSec: buffer.duration, message: `${message}${matchMessage}` });
      return { cancelled: false, mode, durationSec: buffer.duration, previewGain, analysis };
    } catch (error) {
      if (requestId === this.previewRequestId) this.onPreviewState?.({ state: "error", mode, message: error?.message || String(error) });
      throw error;
    }
  }

  async previewClip(clipId, { processed = true } = {}) {
    const found = this.store.findClip(clipId || this.store.project.selectedClipId);
    if (!found) throw new Error("请先选中片段");
    this.stopPreview({ notify: false });
    if (this.playing) this.pause();
    const requestId = ++this.previewRequestId;
    const mode = processed ? "processed" : "original";
    this.previewClipId = found.clip.id;
    this.onPreviewState?.({
      state: "loading",
      mode,
      message: processed ? "正在准备处理后版本…" : "正在准备原音版本…",
    });

    try {
      const ctx = await this.ensureCtx();
      let buffer;
      let offsetSec = 0;
      let durationSec = 0;
      let previewGain = Number(this.store.project.master?.volume) || 0.9;
      let matchMessage = "";
      if (processed) {
        const startBeat = Math.max(0, Number(found.clip.startBeat) || 0);
        const endBeat = startBeat + this.secToBeats(Math.max(0.01, Number(found.clip.durationSec) || 0.01));
        const rendered = await this.exportWav({
          range: { enabled: true, startBeat, endBeat },
          previewClipId: found.clip.id,
          renderNativeClip: this.nativeRenderClip,
          renderNativeMix: this.nativeRenderMix,
        });
        const blob = rendered?.blob || rendered;
        if (!(blob instanceof Blob)) throw new Error("处理后预览没有返回可播放音频");
        buffer = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
        durationSec = buffer.duration;
        const originalBuffer = await this.getBuffer(found.clip.fileId);
        const originalRms = this.measureBufferRms(originalBuffer, found.clip.offsetSec, found.clip.durationSec);
        const processedRms = this.measureBufferRms(buffer, 0, durationSec);
        if (originalRms > 0.000001 && processedRms > 0.000001) {
          const rawGain = (originalRms * (Number(this.store.project.master?.volume) || 0.9)) / processedRms;
          previewGain = Math.max(0.25, Math.min(4, rawGain));
          matchMessage = ` · 已匹配响度 ${(20 * Math.log10(previewGain)).toFixed(1)}dB`;
        }
      } else {
        buffer = await this.getBuffer(found.clip.fileId);
        if (!buffer) throw new Error("原音文件不可用");
        offsetSec = Math.max(0, Number(found.clip.offsetSec) || 0);
        durationSec = Math.min(Math.max(0.01, Number(found.clip.durationSec) || buffer.duration), buffer.duration - offsetSec);
      }
      if (requestId !== this.previewRequestId) return { cancelled: true };
      if (!(durationSec > 0)) throw new Error("片段没有可播放的音频内容");
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = previewGain;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () => {
        if (this.previewSource !== source) return;
        this.previewSource = null;
        this.previewGain = null;
        this.previewClipId = "";
        try { source.disconnect(); } catch { /* 已断开 */ }
        try { gain.disconnect(); } catch { /* 已断开 */ }
        this.onPreviewState?.({ state: "ended", mode, message: "预览结束" });
      };
      this.previewSource = source;
      this.previewGain = gain;
      source.start(0, offsetSec, durationSec);
      this.onPreviewState?.({
        state: "playing",
        mode,
        durationSec,
        message: processed ? `正在播放完整链路处理后版本${matchMessage}` : "正在播放原音版本",
      });
      return { cancelled: false, mode, durationSec };
    } catch (error) {
      if (requestId === this.previewRequestId) {
        this.onPreviewState?.({ state: "error", mode, message: error?.message || String(error) });
      }
      throw error;
    }
  }

  buildNativePlaybackCacheKey(track, clip, sampleRate = this.ctx?.sampleRate || 44100) {
    return clipRenderCacheKey(this.store.project, track, clip, sampleRate);
  }

  async getNativePlaybackBuffer(track, clip) {
    if (!this.nativeRenderClip) {
      throw new Error("本地 AU 音频宿主未接入播放链路");
    }
    const ctx = await this.ensureCtx();
    const key = this.buildNativePlaybackCacheKey(track, clip);
    if (this.nativePlaybackCache.has(key)) return this.nativePlaybackCache.get(key);
    if (this.nativePlaybackInflight.has(key)) return this.nativePlaybackInflight.get(key);
    const generation = this.renderCacheGeneration;

    const renderPromise = (async () => {
      const rendered = await this.nativeRenderClip({ track, clip });
      const blob = rendered?.blob || rendered;
      if (!(blob instanceof Blob)) throw new Error("本地插件宿主未返回可播放音频");
      const decoded = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
      const currentTrack = this.store.project.tracks.find(item => item.id === track.id);
      const currentClip = currentTrack?.clips?.find(item => item.id === clip.id);
      if (!currentClip || key !== this.buildNativePlaybackCacheKey(this.stripRealtimeAUEffects(currentTrack), currentClip)) throw new Error("渲染期间音频、插件或工程发生变化，请重新播放");
      if (generation === this.renderCacheGeneration) {
        this.nativePlaybackCache.set(key, decoded);
        while (this.nativePlaybackCache.size > 32) {
          this.nativePlaybackCache.delete(this.nativePlaybackCache.keys().next().value);
        }
      }
      return decoded;
    })();
    this.nativePlaybackInflight.set(key, renderPromise);
    try {
      return await renderPromise;
    } finally {
      this.nativePlaybackInflight.delete(key);
    }
  }

  buildNativeMixPlaybackCacheKey() {
    const project = this.store.project;
    const freezeTrack = track => {
      if (track.kind !== "midi") return trackRenderState(track);
      const snapshot = structuredClone(track);
      return trackRenderState(track, { notes: getPlayableMidiNotes(snapshot, project), events: getMidiEventsWithinRegions(snapshot) });
    };
    return JSON.stringify({
      sampleRate: this.ctx?.sampleRate || 44100,
      bpm: project.bpm,
      tempoMap: project.tempoMap,
      timelineBeats: project.timelineBeats,
      tracks: (project.tracks || []).map(freezeTrack),
      returns: (project.returns || []).map(freezeTrack),
      master: project.master,
      realtimeAU: {
        routes: this.getRealtimeAUBridgeConfigs().map((config) => ({
          routeKey: this.realtimeAURouteKey(config),
          trackId: config.trackId || "",
          effectIds: Array.from(this.getRealtimeAUEffectIdsForTrack(config.trackId || "")),
        })),
      },
      files: (project.files || []).map(audioSourceState),
    });
  }

  async prepareNativeMixPlaybackBuffers() {
    const project = this.store.project;
    const nativeBuses = (project.tracks || []).filter((track) =>
      track.kind === "bus" && !track.mute && getUnsupportedRealtimeEffects(this.stripRealtimeAUEffects(track).effects).length
    );
    const nativeReturns = (project.returns || []).filter((track) =>
      !track.mute && getUnsupportedRealtimeEffects(this.stripRealtimeAUEffects(track).effects).length
    );
    if (!nativeBuses.length && !nativeReturns.length) {
      return { buses: new Map(), returns: new Map() };
    }
    if (!this.nativeRenderClip || !this.nativeRenderMix) {
      throw new Error("本机 Bus 或 Return 需要播放前冻结渲染器，但当前宿主未接入");
    }

    const key = this.buildNativeMixPlaybackCacheKey();
    if (this.nativeMixPlaybackCache.has(key)) return this.nativeMixPlaybackCache.get(key);
    if (this.nativeMixPlaybackInflight.has(key)) return this.nativeMixPlaybackInflight.get(key);
    const generation = this.renderCacheGeneration;

    const renderPromise = (async () => {
      const renderedBuses = new Map();
      const renderedReturns = new Map();
      for (const busTrack of sortNativeBusesInnerFirst(project.tracks, nativeBuses)) {
        const renderTrack = this.stripRealtimeAUEffects(busTrack);
        const inputStem = await this.exportWav({
          renderNativeClip: this.nativeRenderClip,
          renderNativeMix: this.nativeRenderMix,
          captureBusId: busTrack.id,
          preRenderedBuses: renderedBuses,
          preRenderedReturns: renderedReturns,
        });
        renderedBuses.set(busTrack.id, await this.nativeRenderMix({
          track: renderTrack,
          source: { blob: inputStem, sampleRate: 44100, channels: 2 },
          startBeat: 0,
        }));
      }
      for (const returnTrack of nativeReturns) {
        const renderTrack = this.stripRealtimeAUEffects(returnTrack);
        const inputStem = await this.exportWav({
          renderNativeClip: this.nativeRenderClip,
          renderNativeMix: this.nativeRenderMix,
          captureReturnId: returnTrack.id,
          preRenderedBuses: renderedBuses,
          preRenderedReturns: renderedReturns,
        });
        renderedReturns.set(returnTrack.id, await this.nativeRenderMix({
          track: renderTrack,
          source: { blob: inputStem, sampleRate: 44100, channels: 2 },
          startBeat: 0,
        }));
      }

      const decodeEntries = async (entries) => new Map(await Promise.all(
        Array.from(entries.entries()).map(async ([id, rendered]) => {
          const blob = rendered?.blob || rendered;
          if (!(blob instanceof Blob)) throw new Error(`本机 ${id} 冻结未返回可播放音频`);
          const decoded = await this.ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
          return [id, decoded];
        }),
      ));
      const result = {
        buses: await decodeEntries(renderedBuses),
        returns: await decodeEntries(renderedReturns),
      };
      if (key !== this.buildNativeMixPlaybackCacheKey()) throw new Error("混音渲染期间工程发生变化，请重新播放");
      if (generation === this.renderCacheGeneration) {
        this.nativeMixPlaybackCache.set(key, result);
        while (this.nativeMixPlaybackCache.size > 8) {
          this.nativeMixPlaybackCache.delete(this.nativeMixPlaybackCache.keys().next().value);
        }
      }
      return result;
    })();
    this.nativeMixPlaybackInflight.set(key, renderPromise);
    try {
      return await renderPromise;
    } finally {
      this.nativeMixPlaybackInflight.delete(key);
    }
  }

  async prepareNativePlaybackBuffers() {
    const clips = new Map();
    const instruments = new Map();
    const mix = await this.prepareNativeMixPlaybackBuffers();
    const tracks = this.store.project.tracks || [];
    for (const track of tracks) {
      const realtimeInstrument = this.getRealtimeAUBridgeConfigs().some((route) => route.trackId === track.id && route.instrument);
      if (track.kind === "midi" && track.instrumentConfig?.type === "native-au-instrument" && !realtimeInstrument) {
        instruments.set(track.id, await this.getNativeInstrumentPlaybackBuffer(track));
      }
      const renderTrack = this.stripRealtimeAUEffects(track);
      const nativeEffects = getUnsupportedRealtimeEffects(renderTrack.effects);
      if (!nativeEffects.length) continue;
      if (track.kind === "bus") {
        continue;
      }
      for (const clip of track.clips || []) {
        clips.set(clip.id, await this.getNativePlaybackBuffer(renderTrack, clip));
      }
    }
    return { clips, instruments, ...mix };
  }

  buildNativeInstrumentCacheKey(track) {
    return JSON.stringify({
      sampleRate: this.ctx?.sampleRate || 44100,
      bpm: this.store.project.bpm,
      tempoMap: this.store.project.tempoMap,
      instrument: track.instrumentConfig,
      channel: track.midiChannel,
      program: track.midiProgram,
      bankMsb: track.midiBankMsb,
      bankLsb: track.midiBankLsb,
      notes: getPlayableMidiNotes(track, this.store.project),
      events: getMidiEventsWithinRegions(track),
    });
  }

  async getNativeInstrumentPlaybackBuffer(track) {
    if (!this.nativeRenderMidiInstrument) throw new Error("AU 音源宿主未接入播放链路");
    const ctx = await this.ensureCtx();
    const key = this.buildNativeInstrumentCacheKey(track);
    if (this.nativeInstrumentPlaybackCache.has(key)) return this.nativeInstrumentPlaybackCache.get(key);
    if (this.nativeInstrumentPlaybackInflight.has(key)) return this.nativeInstrumentPlaybackInflight.get(key);
    const generation = this.renderCacheGeneration;
    const promise = (async () => {
      const rendered = await this.nativeRenderMidiInstrument({ track });
      const blob = rendered?.blob || rendered;
      if (!(blob instanceof Blob)) throw new Error("AU 音源宿主未返回可播放音频");
      const decoded = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
      const currentTrack = this.store.project.tracks.find(item => item.id === track.id);
      if (!currentTrack || key !== this.buildNativeInstrumentCacheKey(currentTrack)) throw new Error("音源渲染期间 MIDI 或插件发生变化，请重新播放");
      if (generation === this.renderCacheGeneration) this.nativeInstrumentPlaybackCache.set(key, decoded);
      return decoded;
    })();
    this.nativeInstrumentPlaybackInflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.nativeInstrumentPlaybackInflight.delete(key);
    }
  }

  schedulePreRenderedPlaybackSource(buffer, destination, startBeat) {
    if (!buffer || !destination || !this.ctx) return;
    const offsetSec = Math.max(0, this.timelineBeatToSec(startBeat));
    const remaining = buffer.duration - offsetSec;
    if (remaining <= 0.01) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    try {
      source.start(this.ctx.currentTime, offsetSec, remaining);
      this.activeSources.push(source);
    } catch {
      /* invalid offset */
    }
  }

  invalidateBuffer(fileId) {
    this.bufferCache.delete(fileId);
  }

  buildMasterChain(ctx = this.ctx, destination = ctx.destination) {
    const gain = ctx.createGain();
    gain.gain.value = this.store.project.master?.volume ?? 0.9;
    const limiter = ctx.createDynamicsCompressor();
    configureMasterLimiter(limiter, this.store.project.master);
    const brickwall = ctx.createWaveShaper();
    configureBrickwall(brickwall, this.store.project.master);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    const spectrumAnalyser = ctx.createAnalyser();
    spectrumAnalyser.fftSize = 2048;
    spectrumAnalyser.smoothingTimeConstant = 0.78;
    spectrumAnalyser.minDecibels = -100;
    spectrumAnalyser.maxDecibels = 0;
    const splitter = ctx.createChannelSplitter(2);
    const leftAnalyser = ctx.createAnalyser();
    const rightAnalyser = ctx.createAnalyser();
    leftAnalyser.fftSize = 1024;
    rightAnalyser.fftSize = 1024;
    gain.connect(limiter);
    limiter.connect(brickwall);
    brickwall.connect(analyser);
    brickwall.connect(spectrumAnalyser);
    brickwall.connect(splitter);
    splitter.connect(leftAnalyser, 0);
    splitter.connect(rightAnalyser, 1);
    analyser.connect(destination);
    const lufsHistorySize = Math.max(1024, Math.ceil(ctx.sampleRate * 3));
    return {
      input: gain,
      limiter,
      brickwall,
      analyser,
      meterData: new Float32Array(analyser.fftSize),
      analysis: {
        spectrumAnalyser,
        splitter,
        leftAnalyser,
        rightAnalyser,
        spectrumData: new Float32Array(spectrumAnalyser.frequencyBinCount),
        leftData: new Float32Array(leftAnalyser.fftSize),
        rightData: new Float32Array(rightAnalyser.fftSize),
        lufsLeftHistory: new Float32Array(lufsHistorySize),
        lufsRightHistory: new Float32Array(lufsHistorySize),
        lufsHistoryCount: 0,
      },
    };
  }

  buildTrackChain(track, ctx = this.ctx, destination = ctx.destination, options = {}) {
    const {
      includeEffects = true,
      latencyCompensationSamples = 0,
      audible = !track.mute,
    } = options;
    const input = ctx.createGain();
    input.gain.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, Number(track.volume) || 0));
    const audibilityGain = ctx.createGain();
    audibilityGain.gain.value = audible ? 1 : 0;
    const preFaderAnalyser = ctx.createAnalyser();
    preFaderAnalyser.fftSize = 1024;
    const postFaderAnalyser = ctx.createAnalyser();
    postFaderAnalyser.fftSize = 1024;
    const sidechainGain = ctx.createGain();
    sidechainGain.gain.value = 1;
    sidechainGain.channelCount = 2;
    sidechainGain.channelCountMode = "explicit";
    const sidechainInput = ctx.createGain();
    const sidechainLowCut = ctx.createBiquadFilter();
    const sidechainHighCut = ctx.createBiquadFilter();
    const sidechainAnalyser = ctx.createAnalyser();
    sidechainAnalyser.fftSize = 1024;
    configureSidechainFilters(sidechainLowCut, sidechainHighCut, track.sidechain, ctx.sampleRate);
    const pan = ctx.createStereoPanner();
    pan.pan.value = track.pan;
    const latencyCompensation = ctx.createDelay(30);
    latencyCompensation.delayTime.value = Math.max(0, Number(latencyCompensationSamples) || 0) / ctx.sampleRate;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;

    input.connect(preFaderAnalyser);
    input.connect(gain);
    gain.connect(audibilityGain);
    audibilityGain.connect(postFaderAnalyser);
    audibilityGain.connect(sidechainGain);
    sidechainInput.connect(sidechainLowCut);
    sidechainLowCut.connect(sidechainHighCut);
    sidechainHighCut.connect(sidechainAnalyser);
    const effects = createTrackEffectChain(ctx, sidechainGain, pan, track, includeEffects);
    pan.connect(analyser);
    analyser.connect(latencyCompensation);
    latencyCompensation.connect(destination);
    return {
      input: input,
      fader: gain,
      audibilityGain,
      sidechainGain,
      sidechainInput,
      sidechainLowCut,
      sidechainHighCut,
      sidechainAnalyser,
      sidechainData: new Float32Array(sidechainAnalyser.fftSize),
      pan,
      latencyCompensation,
      latencySamples: estimateTrackLatencySamples(track),
      latencyCompensationSamples: Math.max(0, Number(latencyCompensationSamples) || 0),
      analyser,
      meterData: new Float32Array(analyser.fftSize),
      preFaderAnalyser,
      preFaderData: new Float32Array(preFaderAnalyser.fftSize),
      postFaderAnalyser,
      postFaderData: new Float32Array(postFaderAnalyser.fftSize),
      sidechainEnvelope: 1,
      ...effects,
    };
  }

  stopSources() {
    for (const timer of this.midiOutputTimers) clearTimeout(timer);
    this.midiOutputTimers = [];
    for (const timer of this.midiClockTimers) clearTimeout(timer);
    this.midiClockTimers = [];
    this.midiOutputAdapter?.panic?.();
    for (const s of this.activeSources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.activeSources = [];
    this.metronomeBeatIndex = null;
    for (const chain of this.trackNodes.values()) {
      try {
        chain.input.disconnect();
        chain.fader?.disconnect();
        chain.audibilityGain?.disconnect();
        chain.preFaderAnalyser?.disconnect();
        chain.postFaderAnalyser?.disconnect();
        chain.sidechainGain.disconnect();
        chain.fxNodes?.forEach(node => node.disconnect());
        chain.sidechainSourceGains?.forEach((gain) => gain.disconnect());
        chain.sidechainInput?.disconnect();
        chain.sidechainLowCut?.disconnect();
        chain.sidechainHighCut?.disconnect();
        chain.sidechainAnalyser?.disconnect();
        chain.pan.disconnect();
        chain.latencyCompensation?.disconnect();
        chain.analyser.disconnect();
      } catch {
        /* */
      }
    }
    this.trackNodes.clear();
    if (this.masterNodes) {
      try {
        this.masterNodes.input.disconnect();
        this.masterNodes.limiter?.disconnect();
        this.masterNodes.brickwall?.disconnect();
        this.masterNodes.analyser.disconnect();
        this.masterNodes.analysis?.spectrumAnalyser.disconnect();
        this.masterNodes.analysis?.splitter?.disconnect();
        this.masterNodes.analysis?.leftAnalyser.disconnect();
        this.masterNodes.analysis?.rightAnalyser.disconnect();
      } catch {
        /* */
      }
      this.masterNodes = null;
    }
    if (this.returnNodes) {
      for (const chain of this.returnNodes.values()) {
        try {
          chain.input.disconnect();
          chain.fader?.disconnect();
          chain.audibilityGain?.disconnect();
          chain.preFaderAnalyser?.disconnect();
          chain.postFaderAnalyser?.disconnect();
          chain.sidechainGain.disconnect();
          chain.fxNodes?.forEach(node => node.disconnect());
          chain.sidechainSourceGains?.forEach((gain) => gain.disconnect());
          chain.sidechainInput?.disconnect();
          chain.sidechainLowCut?.disconnect();
          chain.sidechainHighCut?.disconnect();
          chain.sidechainAnalyser?.disconnect();
          chain.pan.disconnect();
          chain.latencyCompensation?.disconnect();
          chain.analyser.disconnect();
        } catch {
          /* */
        }
      }
      this.returnNodes = null;
    }
    this.emitSilentMeters();
  }

  async play() {
    const requestId = ++this.playRequestId;
    assertPluginAutomationSupported([...(this.store.project.tracks || []), ...(this.store.project.returns || [])]);
    if (this.beforePlay) await this.beforePlay();
    if (requestId !== this.playRequestId) return { cancelled: true };
    assertPluginAutomationSupported([...(this.store.project.tracks || []), ...(this.store.project.returns || [])]);
    await this.ensureCtx();
    if (requestId !== this.playRequestId) return { cancelled: true };
    this.playing = false;
    cancelAnimationFrame(this.raf);
    await this.stopRealtimeAUBridge({ preserveConfig: true });
    this.stopSources();
    const startBeat = this.playStartBeat;
    this.activeRealtimeAUBridgeConfigs = this.buildRealtimeAUInstrumentRoutes(startBeat);
    let nativePlayback;
    try {
      if (this.store.project.tracks.some(track => track.instrumentConfig?.type === "builtin-piano")) await loadPianoBuffers(this.ctx);
      nativePlayback = await this.prepareNativePlaybackBuffers();
    } catch (error) {
      if (requestId !== this.playRequestId) return { cancelled: true };
      this.emitSilentMeters();
      throw error;
    }
    if (requestId !== this.playRequestId) return { cancelled: true };
    const nativePlaybackBuffers = nativePlayback.clips;
    const nativeInstrumentBuffers = nativePlayback.instruments;
    const preRenderedBuses = nativePlayback.buses;
    const preRenderedReturns = nativePlayback.returns;
    this.playing = true;
    this.playStartCtxTime = this.ctx.currentTime;
    this.metronomeBeatIndex = Math.floor(startBeat) - 1;
    this.latencyLayout = calculateProjectLatencyLayout(this.store.project, this.ctx.sampleRate);
    this.masterNodes = this.buildMasterChain();
    const realtimeRoutes = this.getRealtimeAUBridgeConfigs();
    try {
      for (const config of realtimeRoutes.filter((route) => !route.trackId)) {
        await this.attachRealtimeAUBridge(config);
      }
    } catch (error) {
      this.emitSilentMeters();
      throw error;
    }
    const returnTrackOverrides = new Map(
      Array.from(preRenderedReturns.keys()).map((returnId) => {
        const original = (this.store.project.returns || []).find((track) => track.id === returnId);
        if (!original) throw new Error(`预渲染 Return 不存在：${returnId}`);
        return [returnId, preRenderedTrackOverride(original)];
      }),
    );
    this.returnNodes = this.buildReturnGraph(this.ctx, this.masterNodes.input, {
      compensationById: this.latencyLayout.returnCompensation,
      trackOverrides: returnTrackOverrides,
      startBeat,
    });
    for (const config of realtimeRoutes.filter((route) => route.trackId && this.returnNodes.has(route.trackId))) {
      await this.attachRealtimeAUBridge(config);
    }
    scheduleMidiClock(this, startBeat);

    const frozenBusIds = new Set(preRenderedBuses.keys());
    const excludedReturnIds = new Set(preRenderedReturns.keys());
    const silentMainDestination = this.ctx.createGain();
    const busTrackOverrides = new Map(
      Array.from(preRenderedBuses.keys()).map((busId) => {
        const original = (this.store.project.tracks || []).find((track) => track.id === busId && track.kind === "bus");
        if (!original) throw new Error(`预渲染总线不存在：${busId}`);
        return [busId, preRenderedTrackOverride(original)];
      }),
    );
    const busNodes = new Map();
    for (const originalTrack of this.store.project.tracks.filter((item) => item.kind === "bus")) {
      const track = busTrackOverrides.get(originalTrack.id) || originalTrack;
      const chain = this.buildTrackChain(
        { ...track, mute: track.mute || !isBusAudible(track, this.store.project.tracks) },
        this.ctx,
        this.masterNodes.input,
        { latencyCompensationSamples: 0 },
      );
      chain.preRendered = preRenderedBuses.has(track.id);
      connectTrackSends(this.ctx, originalTrack, chain, this.returnNodes, { excludedReturnIds });
      scheduleTrackAutomation(this, track, chain, this.ctx.currentTime, startBeat);
      this.trackNodes.set(track.id, chain);
      for (const config of realtimeRoutes.filter((route) => route.trackId === track.id)) {
        await this.attachRealtimeAUBridge(config);
      }
      busNodes.set(track.id, chain);
    }

    connectBusRouting(this.store.project.tracks, busNodes, this.masterNodes.input);
    if (frozenBusIds.size) {
      for (const track of this.store.project.tracks.filter((item) => item.kind === "bus")) {
        if (!isRoutedThroughBus(track, frozenBusIds, this.store.project.tracks)) continue;
        const chain = busNodes.get(track.id);
        if (!chain?.latencyCompensation) continue;
        chain.latencyCompensation.disconnect();
        chain.latencyCompensation.connect(silentMainDestination);
      }
    }

    for (const track of this.store.project.tracks.filter((item) => item.kind !== "bus")) {
      const destination = isRoutedThroughBus(track, frozenBusIds, this.store.project.tracks)
        ? silentMainDestination
        : busNodes.get(track.busId)?.input || this.masterNodes.input;
      const chainTrack = usesNativePluginSidechain(track)
        ? { ...track, sidechain: { ...(track.sidechain || {}), enabled: false } }
        : track;
      const effectsRendered = (track.clips || []).some(clip => nativePlaybackBuffers.has(clip.id));
      const chain = this.buildTrackChain(chainTrack, this.ctx, destination, {
        includeEffects: !effectsRendered,
        latencyCompensationSamples: this.latencyLayout.trackCompensation.get(track.id) || 0,
        audible: isTrackAudible(track, this.store.project.tracks),
      });
      chain.effectsRendered = effectsRendered;
      connectTrackSends(this.ctx, track, chain, this.returnNodes, { excludedReturnIds });
      scheduleTrackAutomation(this, track, chain, this.ctx.currentTime, startBeat);
      this.trackNodes.set(track.id, chain);
      for (const config of realtimeRoutes.filter((route) => route.trackId === track.id)) {
        await this.attachRealtimeAUBridge(config);
      }

      if (track.kind === "midi") {
        const realtimeInstrument = realtimeRoutes.find((route) => route.trackId === track.id && route.instrument);
        if (realtimeInstrument) {
          scheduleMidiOutputTrack(this, track, startBeat);
          continue;
        }
        const instrumentBuffer = nativeInstrumentBuffers.get(track.id);
        if (instrumentBuffer) {
          const offsetSec = this.timelineBeatToSec(startBeat);
          const remainingSec = instrumentBuffer.duration - offsetSec;
          if (remainingSec > 0.01) {
            const source = this.ctx.createBufferSource();
            source.buffer = instrumentBuffer;
            source.connect(chain.input);
            source.start(this.ctx.currentTime, offsetSec, remainingSec);
            this.activeSources.push(source);
          }
        } else {
          await scheduleMidiTrack(this, track, chain, this.ctx.currentTime, startBeat);
        }
        scheduleMidiOutputTrack(this, track, startBeat);
        continue;
      }

      for (const clip of track.clips) {
        const renderedNativeBuffer = nativePlaybackBuffers.get(clip.id);
        const buf = renderedNativeBuffer || await this.getBuffer(clip.fileId);
        if (requestId !== this.playRequestId) return { cancelled: true };
        if (!buf) continue;

        const clipStartSec = this.timelineBeatToSec(clip.startBeat);
        const playheadSec = this.timelineBeatToSec(startBeat);
        const offsetIntoClip = playheadSec - clipStartSec;
        const timelineOffset = Math.max(0, offsetIntoClip);
        const stretchRate = clipPlaybackRate(clip);
        const localOffset = renderedNativeBuffer
          ? timelineOffset
          : sourceOffsetAtTimelineOffset(clip, timelineOffset);
        const remain = renderedNativeBuffer
          ? buf.duration - localOffset
          : clip.durationSec - timelineOffset;
        if (remain <= 0.01) continue;

        const when =
          this.ctx.currentTime + (offsetIntoClip < 0 ? -offsetIntoClip : 0);
        if (offsetIntoClip < 0 && clipStartSec < playheadSec) continue;

        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const startAt = Math.max(this.ctx.currentTime, when);
        if (renderedNativeBuffer) {
          // 预渲染源已包含片段裁剪与淡入淡出，重复套用会改变原始编辑结果。
          src.connect(chain.input);
        } else {
          connectClipSource(this.ctx, src, chain.input, clip, startAt, Math.max(0, offsetIntoClip), Math.max(0.01, remain));
          src.playbackRate.value = stretchRate;
        }
        try {
          src.start(
            startAt,
            Math.max(0, localOffset),
            Math.max(0.01, renderedNativeBuffer ? remain : sourceDurationForTimelineRange(clip, remain)),
          );
          this.activeSources.push(src);
        } catch {
          /* invalid offset */
        }
      }
    }

    for (const config of realtimeRoutes) {
      if (!this.realtimeAUBridges.has(this.realtimeAURouteKey(config))) {
        throw new Error(`未找到时间线实时 AU 目标轨道：${config.trackId || "主输出"}`);
      }
    }

    if (requestId !== this.playRequestId) return { cancelled: true };
    for (const [returnId, buffer] of preRenderedReturns.entries()) {
      const chain = this.returnNodes.get(returnId);
      if (!chain) throw new Error(`预渲染 Return 未加入播放图：${returnId}`);
      this.schedulePreRenderedPlaybackSource(buffer, chain.input, startBeat);
    }
    for (const [busId, buffer] of preRenderedBuses.entries()) {
      const chain = busNodes.get(busId);
      if (!chain) throw new Error(`预渲染总线未加入播放图：${busId}`);
      this.schedulePreRenderedPlaybackSource(buffer, chain.input, startBeat);
    }

    connectRealtimeSidechains(this.store.project.tracks, this.trackNodes);

    if (realtimeRoutes.length) {
      await this.syncRealtimeAUAutomation(startBeat, { strict: true });
    }

    const tick = () => {
      if (!this.playing) return;
      const beat = this.getPlayheadBeat();
      if (realtimeRoutes.length) void this.syncRealtimeAUAutomation(beat);
      if (this.onTick) this.onTick(beat);
      if (!this.playing) return;
      const loop = this.store.project.loop;
      if (loop?.enabled && beat >= loop.endBeat - 0.01) {
        void this.restartLoop();
        return;
      }
      this.tickMetronome(beat);
      this.emitMeters();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    return { cancelled: false };
  }

  pause() {
    this.playRequestId++;
    if (!this.playing) {
      void this.stopRealtimeAUBridge({ preserveConfig: true });
      this.stopSources();
      this.emitSilentMeters();
      return;
    }
    this.playStartBeat = this.getPlayheadBeat();
    this.playing = false;
    cancelAnimationFrame(this.raf);
    void this.stopRealtimeAUBridge({ preserveConfig: true });
    this.stopSources();
    if (this.onTick) this.onTick(this.playStartBeat);
  }

  async restartLoop() {
    if (this.loopRestarting || !this.playing) return;
    this.loopRestarting = true;
    const loop = this.store.project.loop;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopSources();
    this.playStartBeat = Math.max(0, Number(loop?.startBeat) || 0);
    try {
      await this.play();
    } finally {
      this.loopRestarting = false;
    }
  }

  stop() {
    this.pause();
    this.playStartBeat = 0;
    if (this.onTick) this.onTick(0);
  }

  toggle() {
    if (this.playing) this.pause();
    else return this.play();
  }

  /** 简易离线混音导出 WAV（按工程长度） */
  async exportWav(options = {}) {
    const p = this.store.project;
    throwIfAborted(options.signal);
    assertPluginAutomationSupported([...(p.tracks || []), ...(p.returns || [])]);
    const renderKey = this.buildNativeMixPlaybackCacheKey();
    const {
      range: rawRange = null,
      renderNativeClip = null,
      renderNativeMix = null,
      renderNativeInstrument = this.nativeRenderMidiInstrument,
      captureReturnId = "",
      captureBusId = "",
      captureTrackId = "",
      previewClipId = "",
      targetLufs = null,
      ceilingDb = -1,
      signal = null,
      onProgress = null,
      preRenderedReturns: rawPreRenderedReturns = new Map(),
      preRenderedBuses: rawPreRenderedBuses = new Map(),
    } = options;
    const previewTarget = previewClipId ? this.store.findClip(previewClipId) : null;
    if (previewClipId && !previewTarget) throw new Error("预览片段不存在");
    const previewTrackId = previewTarget?.track?.id || "";
    if (captureTrackId && !(p.tracks || []).some((track) => track.id === captureTrackId && track.kind !== "bus")) {
      throw new Error("只能导出音频或 MIDI 音轨分轨");
    }
    const reportProgress = (progress, phase, detail = "") => onProgress?.({ progress: Math.max(0, Math.min(1, progress)), phase, detail });
    throwIfAborted(signal);
    reportProgress(0.02, "prepare", "准备工程渲染图");
    const renderRange = rawRange?.enabled
      ? {
        startBeat: Math.max(0, Number(rawRange.startBeat) || 0),
        endBeat: Math.max(
          (Number(rawRange.startBeat) || 0) + 0.01,
          Number(rawRange.endBeat) || 0,
        ),
      }
      : null;
    const renderStartBeat = renderRange?.startBeat || 0;
    const renderEndBeat = renderRange?.endBeat || 0;
    const renderSpanBeat = renderRange ? Math.max(0.01, renderEndBeat - renderStartBeat) : null;
    const preRenderedReturns = rawPreRenderedReturns instanceof Map
      ? rawPreRenderedReturns
      : new Map(Object.entries(rawPreRenderedReturns || {}));
    const preRenderedBuses = rawPreRenderedBuses instanceof Map
      ? rawPreRenderedBuses
      : new Map(Object.entries(rawPreRenderedBuses || {}));
    if (!renderNativeClip) {
      this.assertRenderableEffects((p.tracks || []).filter((track) => track.kind !== "bus"));
    }
    if (!renderNativeMix) {
      this.assertRenderableEffects([
        ...(p.tracks || []).filter((track) => track.kind === "bus"),
        ...(p.returns || []),
      ]);
    }
    const nativeReturns = (p.returns || []).filter((track) =>
      !track.mute && getUnsupportedRealtimeEffects(track.effects).length
    );
    const nativeBuses = (p.tracks || []).filter((track) =>
      track.kind === "bus" && !track.mute && getUnsupportedRealtimeEffects(track.effects).length
    );
    const pendingNativeBuses = nativeBuses.filter((track) => !preRenderedBuses.has(track.id));
    const pendingNativeReturns = nativeReturns.filter((track) => !preRenderedReturns.has(track.id));
    if ((pendingNativeBuses.length || pendingNativeReturns.length) && !captureReturnId && !captureBusId && !captureTrackId) {
      if (!renderNativeMix) {
        throw new Error("Bus 或 Return 上的本机插件需要多阶段离线渲染器，当前宿主未接入");
      }
      const renderedBuses = new Map(preRenderedBuses);
      const renderedReturns = new Map(preRenderedReturns);
      const nativeStages = [...sortNativeBusesInnerFirst(p.tracks, pendingNativeBuses), ...pendingNativeReturns];
      let nativeStageIndex = 0;
      for (const busTrack of sortNativeBusesInnerFirst(p.tracks, pendingNativeBuses)) {
        throwIfAborted(signal);
        const inputStem = await this.exportWav({
          ...options,
          captureBusId: busTrack.id,
          preRenderedBuses: renderedBuses,
          preRenderedReturns: renderedReturns,
        });
        const renderedBus = await renderNativeMix({
          track: busTrack,
          source: { blob: inputStem, sampleRate: 44100, channels: 2 },
          startBeat: renderStartBeat,
          signal,
        });
        renderedBuses.set(busTrack.id, renderedBus);
        nativeStageIndex += 1;
        reportProgress(0.08 + (nativeStageIndex / Math.max(1, nativeStages.length)) * 0.24, "native", `已完成 ${busTrack.name}`);
      }
      for (const returnTrack of pendingNativeReturns) {
        throwIfAborted(signal);
        const inputStem = await this.exportWav({
          ...options,
          captureReturnId: returnTrack.id,
          preRenderedBuses: renderedBuses,
          preRenderedReturns: renderedReturns,
        });
        const renderedReturn = await renderNativeMix({
          track: returnTrack,
          source: { blob: inputStem, sampleRate: 44100, channels: 2 },
          startBeat: renderStartBeat,
          signal,
        });
        renderedReturns.set(returnTrack.id, renderedReturn);
        nativeStageIndex += 1;
        reportProgress(0.08 + (nativeStageIndex / Math.max(1, nativeStages.length)) * 0.24, "native", `已完成 ${returnTrack.name}`);
      }
      return this.exportWav({
        ...options,
        captureReturnId: "",
        captureBusId: "",
        preRenderedBuses: renderedBuses,
        preRenderedReturns: renderedReturns,
      });
    }
    if (renderNativeClip) {
      this.assertNativeEffectsOnlyOnClipTracks({
        allowedBusIds: new Set([
          ...nativeBuses.map((track) => track.id),
          ...preRenderedBuses.keys(),
          captureBusId,
        ].filter(Boolean)),
      });
    }
    reportProgress(0.34, "offline", "构建离线混音图");
    let maxBeat = renderRange ? renderSpanBeat : 4;
    for (const t of p.tracks) {
      if (captureTrackId && t.id !== captureTrackId) continue;
      for (const c of t.clips) {
        if (previewClipId && c.id !== previewClipId) continue;
        const clipStartBeat = Number(c.startBeat) || 0;
        const clipEndBeat = clipStartBeat + this.secToBeats(c.durationSec);
        if (!renderRange) {
          maxBeat = Math.max(maxBeat, clipEndBeat);
          continue;
        }
        maxBeat = Math.max(
          maxBeat,
          Math.min(renderEndBeat, clipEndBeat) - renderStartBeat,
        );
      }
      if (t.kind === "midi") {
        for (const note of getPlayableMidiNotes(t, p)) {
          const noteEndBeat = (Number(note.startBeat) || 0) + (Number(note.durationBeats) || 0.25);
          if (!renderRange) maxBeat = Math.max(maxBeat, noteEndBeat);
        }
      }
    }
    for (const rendered of preRenderedReturns.values()) {
      maxBeat = Math.max(
        maxBeat,
        renderRange
          ? Math.min(renderSpanBeat, this.secToBeats(Math.max(0, Number(rendered?.durationSec) || 0)))
          : this.secToBeats(Math.max(0, Number(rendered?.durationSec) || 0)),
      );
    }
    for (const rendered of preRenderedBuses.values()) {
      maxBeat = Math.max(
        maxBeat,
        renderRange
          ? Math.min(renderSpanBeat, this.secToBeats(Math.max(0, Number(rendered?.durationSec) || 0)))
          : this.secToBeats(Math.max(0, Number(rendered?.durationSec) || 0)),
      );
    }
    const sampleRate = 44100;
    const nativeRenderedInstruments = new Map();
    for (const track of p.tracks.filter((item) => item.kind === "midi" && item.instrumentConfig?.type === "native-au-instrument")) {
      if (captureTrackId && track.id !== captureTrackId) continue;
      if (!isTrackAudible(track, p.tracks)) continue;
      if (!renderNativeInstrument) throw new Error(`MIDI 音轨“${track.name}”使用 AU 音源，但宿主渲染器未接入`);
      throwIfAborted(signal);
      const rendered = await renderNativeInstrument({ track, signal });
      nativeRenderedInstruments.set(track.id, rendered);
      maxBeat = Math.max(maxBeat, this.secToBeats(Math.max(0, Number(rendered?.durationSec) || 0)));
    }
    const nativeRenderedClips = new Map();
    if (renderNativeClip) {
      for (const track of p.tracks.filter((item) => item.kind !== "bus")) {
        if (captureTrackId && track.id !== captureTrackId) continue;
        if (!getUnsupportedRealtimeEffects(track.effects).length) continue;
        for (const clip of track.clips) {
          if (previewClipId && clip.id !== previewClipId) continue;
          throwIfAborted(signal);
          const rendered = await renderNativeClip({ track, clip });
          nativeRenderedClips.set(clip.id, rendered);
          maxBeat = Math.max(
            maxBeat,
            renderRange
              ? Math.min(
                renderEndBeat,
                (Number(clip.startBeat) || 0) + this.secToBeats(Math.max(clip.durationSec, Number(rendered?.durationSec) || 0)),
              ) - renderStartBeat
              : clip.startBeat + this.secToBeats(Math.max(clip.durationSec, Number(rendered?.durationSec) || 0)),
          );
        }
      }
    }
    const latencyLayout = calculateProjectLatencyLayout(p, sampleRate);
    this.latencyLayout = latencyLayout;
    const duration = (renderRange ? this.beatRangeToSec(renderStartBeat, renderStartBeat + maxBeat + 1) : this.timelineBeatToSec(maxBeat + 1))
      + estimateProjectEffectTailSec(p)
      + latencyLayout.maxPathLatencySamples / sampleRate;
    const offline = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
    const masterDestination = captureReturnId || captureBusId || captureTrackId ? offline.createGain() : offline.destination;
    const master = this.buildMasterChain(offline, masterDestination);
    const returnTrackOverrides = new Map(
      Array.from(preRenderedReturns.keys()).map((returnId) => {
        const original = (p.returns || []).find((track) => track.id === returnId);
        if (!original) throw new Error(`预渲染 Return 不存在：${returnId}`);
        return [returnId, {
          ...original,
          effects: [],
          volume: 1,
          automation: {
            ...(original.automation || {}),
            volume: [],
            plugins: {},
          },
        }];
      }),
    );
    const busTrackOverrides = new Map(
      Array.from(preRenderedBuses.keys()).map((busId) => {
        const original = (p.tracks || []).find((track) => track.id === busId && track.kind === "bus");
        if (!original) throw new Error(`预渲染总线不存在：${busId}`);
        return [busId, {
          ...original,
          effects: [],
          volume: 1,
          automation: {
            ...(original.automation || {}),
            volume: [],
            plugins: {},
          },
        }];
      }),
    );
    const returns = this.buildReturnGraph(offline, master.input, {
      compensationById: latencyLayout.returnCompensation,
      trackOverrides: returnTrackOverrides,
      startBeat: renderStartBeat,
    });
    if (captureReturnId) {
      const captureTarget = returns.get(captureReturnId);
      if (!captureTarget) throw new Error(`未找到要捕获的 Return：${captureReturnId}`);
      captureTarget.input.connect(offline.destination);
    }
    const offlineTrackChains = new Map();
    const offlineSidechainSources = new Map();
    const excludedReturnIds = new Set(preRenderedReturns.keys());
    const frozenBusIds = new Set(preRenderedBuses.keys());
    const silentMainDestination = offline.createGain();

    const busNodes = new Map();
    for (const originalTrack of p.tracks.filter((item) => item.kind === "bus")) {
      const track = busTrackOverrides.get(originalTrack.id) || originalTrack;
      const chain = this.buildTrackChain(
        { ...track, mute: track.mute || !isBusAudible(track, p.tracks) },
        offline,
        master.input,
        { latencyCompensationSamples: 0 },
      );
      connectTrackSends(offline, originalTrack, chain, returns, { excludedReturnIds });
      scheduleTrackAutomation(this, track, chain, 0, renderStartBeat);
      offlineTrackChains.set(track.id, chain);
      busNodes.set(track.id, chain);
    }

    connectBusRouting(p.tracks, busNodes, master.input);
    if (captureBusId) {
      const captureTarget = busNodes.get(captureBusId);
      if (!captureTarget) throw new Error(`未找到要捕获的总线：${captureBusId}`);
      captureTarget.input.connect(offline.destination);
    }
    if (frozenBusIds.size) {
      for (const track of p.tracks.filter((item) => item.kind === "bus")) {
        if (!isRoutedThroughBus(track, frozenBusIds, p.tracks)) continue;
        const chain = busNodes.get(track.id);
        if (!chain?.latencyCompensation) continue;
        chain.latencyCompensation.disconnect();
        chain.latencyCompensation.connect(silentMainDestination);
      }
    }

    for (const track of p.tracks.filter((item) => item.kind !== "bus")) {
      throwIfAborted(signal);
      if (captureTrackId && track.id !== captureTrackId) continue;
      if (!isTrackAudible(track, p.tracks)) continue;
      const destination = captureTrackId === track.id
        ? offline.destination
        : (isRoutedThroughBus(track, frozenBusIds, p.tracks) || isRoutedThroughMutedBus(track, p.tracks))
          ? silentMainDestination
          : busNodes.get(track.busId)?.input || master.input;
      const shouldRenderNative = track.kind !== "bus" && track.kind !== "midi" && getUnsupportedRealtimeEffects(track.effects).length && renderNativeClip;
      const chainTrack = shouldRenderNative && usesNativePluginSidechain(track)
        ? { ...track, sidechain: { ...(track.sidechain || {}), enabled: false } }
        : track;
      const chain = this.buildTrackChain(chainTrack, offline, destination, {
        includeEffects: !shouldRenderNative,
        latencyCompensationSamples: latencyLayout.trackCompensation.get(track.id) || 0,
      });
      connectTrackSends(offline, track, chain, returns, { excludedReturnIds });
      scheduleTrackAutomation(this, track, chain, 0, renderStartBeat);
      offlineTrackChains.set(track.id, chain);

      if (track.kind === "midi" && (!previewClipId || track.id === previewTrackId)) {
        const renderedInstrument = nativeRenderedInstruments.get(track.id);
        if (renderedInstrument) {
          const instrumentBuffer = await decodeBlobInContext(offline, renderedInstrument.blob || renderedInstrument);
          const sourceOffsetSec = this.timelineBeatToSec(renderStartBeat);
          const availableSec = Math.max(0, instrumentBuffer.duration - sourceOffsetSec);
          const sourceDurationSec = renderRange
            ? Math.min(availableSec, this.beatRangeToSec(renderStartBeat, renderEndBeat))
            : availableSec;
          if (sourceDurationSec > 0.01) {
            const source = offline.createBufferSource();
            source.buffer = copyBufferToContext(offline, instrumentBuffer);
            source.connect(chain.input);
            source.start(0, sourceOffsetSec, sourceDurationSec);
          }
        } else {
          await scheduleMidiTrack(this, track, chain, 0, renderStartBeat, offline);
        }
      }

      for (const clip of track.clips) {
        if (previewClipId && clip.id !== previewClipId) continue;
        throwIfAborted(signal);
        const clipStartBeat = Number(clip.startBeat) || 0;
        const clipDurationBeat = this.secToBeats(Math.max(0, Number(clip.durationSec) || 0));
        const clipEndBeat = clipStartBeat + clipDurationBeat;
        const overlapStartBeat = renderRange
          ? Math.max(renderStartBeat, clipStartBeat)
          : clipStartBeat;
        const overlapEndBeat = renderRange
          ? Math.min(renderEndBeat, clipEndBeat)
          : clipEndBeat;
        if (overlapEndBeat <= overlapStartBeat) continue;
        const timelineOffsetSec = this.beatRangeToSec(renderStartBeat, overlapStartBeat);
        const clipOffsetSec = Math.max(0, this.beatRangeToSec(clipStartBeat, overlapStartBeat));
        const timelineDurationSec = Math.max(0.01, this.beatRangeToSec(overlapStartBeat, overlapEndBeat));
        const stretchRate = clipPlaybackRate(clip);
        const sourceOffsetSec = sourceOffsetAtTimelineOffset(clip, clipOffsetSec);
        const sourceDurationSec = sourceDurationForTimelineRange(clip, timelineDurationSec);
        const nativeResult = shouldRenderNative ? nativeRenderedClips.get(clip.id) : null;
        const liveBuf = shouldRenderNative
          ? await decodeBlobInContext(offline, nativeResult?.blob || nativeResult)
          : await this.getBuffer(clip.fileId);
        if (!liveBuf) continue;
        const buf = offline.createBuffer(
          liveBuf.numberOfChannels,
          liveBuf.length,
          liveBuf.sampleRate
        );
        for (let ch = 0; ch < liveBuf.numberOfChannels; ch++) {
          buf.copyToChannel(liveBuf.getChannelData(ch), ch);
        }
        const sourceClips = offlineSidechainSources.get(track.id) || [];
        sourceClips.push({
          buffer: buf,
          startSec: timelineOffsetSec,
          offsetSec: shouldRenderNative ? clipOffsetSec : sourceOffsetSec,
          durationSec: shouldRenderNative ? Math.min(buf.duration - clipOffsetSec, timelineDurationSec) : timelineDurationSec,
          playbackRate: shouldRenderNative ? 1 : stretchRate,
        });
        offlineSidechainSources.set(track.id, sourceClips);
        const src = offline.createBufferSource();
        src.buffer = buf;
        if (shouldRenderNative) {
          src.connect(chain.input);
        } else {
          connectClipSource(offline, src, chain.input, clip, timelineOffsetSec, clipOffsetSec, timelineDurationSec);
          src.playbackRate.value = stretchRate;
        }
        if (shouldRenderNative) {
          src.start(timelineOffsetSec, clipOffsetSec, Math.min(buf.duration - clipOffsetSec, timelineDurationSec));
        } else {
          src.start(
            timelineOffsetSec,
            sourceOffsetSec,
            sourceDurationSec,
          );
        }
      }
    }

    for (const [returnId, rendered] of preRenderedReturns.entries()) {
      const chain = returns.get(returnId);
      if (!chain) throw new Error(`预渲染 Return 未加入混音图：${returnId}`);
      const buffer = await decodeBlobInContext(offline, rendered?.blob || rendered);
      const src = offline.createBufferSource();
      src.buffer = copyBufferToContext(offline, buffer);
      src.connect(chain.input);
      src.start(0, 0, buffer.duration);
    }
    for (const [busId, rendered] of preRenderedBuses.entries()) {
      const chain = busNodes.get(busId);
      if (!chain) throw new Error(`预渲染总线未加入混音图：${busId}`);
      const buffer = await decodeBlobInContext(offline, rendered?.blob || rendered);
      const src = offline.createBufferSource();
      src.buffer = copyBufferToContext(offline, buffer);
      src.connect(chain.input);
      src.start(0, 0, buffer.duration);
    }

    scheduleOfflineSidechains(this, offline, p.tracks, offlineTrackChains, offlineSidechainSources);

    const rendered = await offline.startRendering();
    throwIfAborted(signal);
    reportProgress(0.96, "finalize", "写入 WAV");
    let outputAnalysis = analyzePcmChannels({
      left: rendered.getChannelData(0),
      right: rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0),
      sampleRate: rendered.sampleRate,
    });
    let loudnessGainDb = 0;
    const requestedTargetLufs = targetLufs == null || typeof targetLufs === "boolean" || String(targetLufs).trim() === ""
      ? NaN
      : Number(targetLufs);
    if (Number.isFinite(requestedTargetLufs)) {
      const requestedGainDb = requestedTargetLufs - Number(outputAnalysis.lufsIntegrated || -100);
      const safeCeilingDb = Math.max(-6, Math.min(-0.01, Number(ceilingDb) || -1));
      const peakGuardDb = safeCeilingDb - Number(outputAnalysis.truePeakDb || -100);
      loudnessGainDb = Math.max(-12, Math.min(12, requestedGainDb, peakGuardDb));
      const gain = 10 ** (loudnessGainDb / 20);
      for (let channel = 0; channel < rendered.numberOfChannels; channel++) {
        const data = rendered.getChannelData(channel);
        for (let index = 0; index < data.length; index++) data[index] *= gain;
      }
      outputAnalysis = analyzePcmChannels({
        left: rendered.getChannelData(0),
        right: rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0),
        sampleRate: rendered.sampleRate,
      });
    }
    const analysis = {
      ...outputAnalysis,
      targetLufs: Number.isFinite(requestedTargetLufs) ? requestedTargetLufs : null,
      loudnessGainDb,
    };
    reportProgress(1, "complete", captureReturnId || captureBusId || captureTrackId ? "阶段渲染完成" : "WAV 渲染完成");
    throwIfAborted(signal);
    if (p !== this.store.project || renderKey !== this.buildNativeMixPlaybackCacheKey()) throw new Error("导出期间工程发生变化，已丢弃不一致结果，请重新导出");
    this.lastOfflineAnalysis = analysis;
    return bufferToWavBlob(rendered);
  }

  async renderClipWithTrackEffects(clipId, { signal = null } = {}) {
    throwIfAborted(signal);
    const found = this.store.findClip(clipId);
    if (!found) throw new Error("片段不存在");
    const { track, clip } = found;
    this.assertRenderableEffects([track]);
    const project = this.store.project, key = this.buildNativePlaybackCacheKey(track, clip, 44100);
    const assertCurrent = () => {
      throwIfAborted(signal);
      const current = this.store.findClip(clipId);
      if (this.store.project !== project || !current || this.buildNativePlaybackCacheKey(current.track, current.clip, 44100) !== key) throw new Error("渲染期间目标音频或效果链发生变化，结果已丢弃");
    };
    const source = await this.renderClipSourceWav(clipId, { signal });
    assertCurrent();
    const rendered = await this.renderAudioBlobWithBuiltinEffects(source, {
      track,
      clip,
      effects: track.effects,
      signal,
    });
    assertCurrent();
    return rendered.blob;
  }

  async renderClipSourceWav(clipId, { signal = null, startOffsetSec = 0, durationSec = null, maxBytes = Infinity } = {}) {
    throwIfAborted(signal);
    const found = this.store.findClip(clipId);
    if (!found) throw new Error("片段不存在");
    const { clip } = found;
    const sourceFile = () => this.store.getFile?.(clip.fileId) || (this.store.project.files || []).find(file => file.id === clip.fileId);
    const project = this.store.project, signature = JSON.stringify(clip), sourceUrl = sourceFile()?.objectUrl;
    const assertCurrent = () => {
      throwIfAborted(signal);
      if (this.store.project !== project || JSON.stringify(this.store.findClip(clipId)?.clip) !== signature || sourceFile()?.objectUrl !== sourceUrl) throw new Error("参考片段或源音频发生变化，旧渲染已取消");
    };
    const lengthSec = durationSec ?? clip.durationSec;
    if (!Number.isFinite(startOffsetSec) || startOffsetSec < 0 || !Number.isFinite(lengthSec) || lengthSec <= 0 || startOffsetSec + lengthSec > clip.durationSec + 1e-6) throw new Error("片段渲染区间无效");
    const liveBuf = await this.getBuffer(clip.fileId);
    assertCurrent();
    if (!liveBuf) throw new Error("音频文件不可用");

    const sampleRate = 44100;
    const channels = Math.min(2, Math.max(1, liveBuf.numberOfChannels));
    if (44 + Math.ceil(lengthSec * sampleRate) * channels * 2 > maxBytes) throw new Error("参考音频超过 10MB，请缩短所选区间");
    const offline = new OfflineAudioContext(
      channels,
      Math.ceil(Math.max(0.01, lengthSec) * sampleRate),
      sampleRate
    );
    const src = offline.createBufferSource();
    const buf = offline.createBuffer(
      liveBuf.numberOfChannels,
      liveBuf.length,
      liveBuf.sampleRate
    );
    for (let ch = 0; ch < liveBuf.numberOfChannels; ch++) {
      buf.copyToChannel(liveBuf.getChannelData(ch), ch);
    }
    src.buffer = buf;
    connectClipSource(offline, src, offline.destination, clip, 0, startOffsetSec, lengthSec);
    src.playbackRate.value = clipPlaybackRate(clip);
    src.start(0, sourceOffsetAtTimelineOffset(clip, startOffsetSec), sourceDurationForTimelineRange(clip, lengthSec));
    const rendered = await offline.startRendering();
    assertCurrent();
    return {
      blob: bufferToWavBlob(rendered),
      sampleRate: rendered.sampleRate,
      channels: rendered.numberOfChannels,
      durationSec: rendered.duration,
    };
  }

  async renderMidiReference(trackId, { regionId, startBeat, endBeat, signal = null, maxBytes = 10 * 1024 * 1024 } = {}) {
    const project = this.store.project, track = project.tracks.find(item => item.id === trackId);
    if (!track || track.kind !== "midi" || track.freezeState?.status === "frozen") throw new Error("请选择可编辑的 MIDI 音轨");
    if (!["builtin-synth", "builtin-piano", "builtin-drums"].includes(track.instrumentConfig?.type)) throw new Error("MIDI 参考渲染目前使用内置合成器、钢琴或电子鼓；外部/AU 音源请先渲染或回录");
    if (![startBeat, endBeat].every(Number.isFinite) || startBeat < 0 || endBeat <= startBeat) throw new Error("MIDI 参考拍区间无效");
    const signature = JSON.stringify(track), tempo = JSON.stringify([project.bpm, project.tempoMap]);
    const assertCurrent = () => { throwIfAborted(signal); if (this.store.project !== project || JSON.stringify(project.tracks.find(item => item.id === trackId)) !== signature || JSON.stringify([project.bpm, project.tempoMap]) !== tempo) throw new Error("MIDI 或速度映射已变化，旧参考渲染已取消"); };
    assertCurrent();
    const copy = structuredClone(track), region = copy.midiRegions?.find(item => item.id === regionId);
    if (!region) throw new Error("请明确选择一个 MIDI Region");
    copy.midiRegions = [region]; copy.midiNotes = copy.midiNotes.filter(note => region.noteIds.includes(note.id));
    copy.midiEvents = (copy.midiEvents || []).filter(event => region.eventIds.includes(event.id));
    const snapshot = { ...structuredClone(project), tracks: [copy], returns: [], timelineBeats: endBeat };
    const isolated = new AudioEngine({ project: snapshot });
    if (!getPlayableMidiNotes(copy, snapshot).some(note => note.startBeat < endBeat && note.startBeat + note.durationBeats > startBeat)) throw new Error("所选 MIDI 区间没有可播放音符");
    const durationSec = isolated.beatRangeToSec(startBeat, endBeat), sampleRate = 44100, frames = Math.ceil(durationSec * sampleRate);
    if (frames < 1 || 44 + frames * 4 > maxBytes) throw new Error("MIDI 参考音频超过 10MB，请缩短 Region 或所选区间");
    const offline = new OfflineAudioContext(2, frames, sampleRate), input = offline.createGain(); input.connect(offline.destination);
    await scheduleMidiTrack(isolated, copy, { input }, 0, startBeat, offline);
    assertCurrent(); const rendered = await offline.startRendering(); assertCurrent();
    return { blob: bufferToWavBlob(rendered), sampleRate, channels: 2, durationSec: rendered.duration };
  }

  async renderMidiDraft(tracks, { startBeat, endBeat, signal = null } = {}) {
    throwIfAborted(signal);
    if (!Array.isArray(tracks) || !tracks.length || tracks.length > 8 || tracks.some(track => track.kind !== "midi" || !["builtin-piano", "builtin-synth", "builtin-drums"].includes(track.instrumentConfig?.type))) throw new Error("伴奏试听只支持内置音源 MIDI 草稿");
    if (![startBeat, endBeat].every(Number.isFinite) || startBeat < 0 || endBeat <= startBeat) throw new Error("伴奏试听区间无效");
    const project = this.store.project, tempo = JSON.stringify([project.bpm, project.tempoMap]);
    const assertCurrent = () => { throwIfAborted(signal); if (this.store.project !== project || JSON.stringify([project.bpm, project.tempoMap]) !== tempo) throw new Error("工程或速度映射已变化，旧伴奏试听已取消"); };
    const snapshot = { ...structuredClone(project), tracks: structuredClone(tracks), returns: [], timelineBeats: endBeat }, isolated = new AudioEngine({ project: snapshot });
    const durationSec = isolated.beatRangeToSec(startBeat, endBeat), sampleRate = 44100;
    if (durationSec > 30.001) throw new Error("伴奏试听最多 30 秒");
    const offline = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);
    for (const track of snapshot.tracks) {
      const input = offline.createGain(); input.gain.value = Math.max(0, Math.min(1, Number(track.volume) || 0)); input.connect(offline.destination);
      await scheduleMidiTrack(isolated, track, { input }, 0, startBeat, offline); assertCurrent();
    }
    const rendered = await offline.startRendering(); assertCurrent();
    return { blob: bufferToWavBlob(rendered), durationSec: rendered.duration, sampleRate, channels: 2 };
  }

  /**
   * 将目标轨道指定的 Sidechain 源混合为与原生插件输入同一时间窗口的辅助 WAV。
   * 与实时 Web Audio 一致：pre-fader 取轨道输入，post-fader 应用轨道推子自动化；
   * 轨道效果链不重复进入辅助输入。
   */
  async renderTrackSidechainWav({ targetTrack, startBeat = 0, durationSec = 0, sampleRate = 44100 } = {}) {
    const sidechain = targetTrack?.sidechain || {};
    const sourceEntries = normalizeSidechainSources(sidechain);
    if (!sidechain.enabled || !sourceEntries.length) return null;
    const duration = Math.max(0.01, Number(durationSec) || 0);
    const rate = Math.max(8000, Number(sampleRate) || 44100);
    const offline = new OfflineAudioContext(2, Math.ceil(duration * rate), rate);
    const mix = offline.createGain();
    let output = mix;
    if (sidechain.eq?.enabled) {
      const lowCut = offline.createBiquadFilter();
      const highCut = offline.createBiquadFilter();
      configureSidechainFilters(lowCut, highCut, sidechain, rate);
      mix.connect(lowCut);
      lowCut.connect(highCut);
      output = highCut;
    }
    output.connect(offline.destination);

    const windowStartSec = this.timelineBeatToSec(startBeat);
    const windowEndSec = windowStartSec + duration;
    const tracksById = new Map((this.store.project.tracks || []).map((track) => [track.id, track]));
    let renderedSources = 0;
    for (const entry of sourceEntries) {
      const sourceTrack = tracksById.get(entry.trackId);
      if (!sourceTrack) continue;
      if (sourceTrack.kind !== "audio") {
        throw new Error(`原生 Sidechain 暂只支持音频轨源：${sourceTrack.name}`);
      }
      if (sourceTrack.mute) continue;
      const weight = Math.max(0, Math.min(1, Number(entry.weight) || 0));
      if (!weight) continue;
      const sourceOutput = offline.createGain();
      sourceOutput.gain.value = weight;
      let clipDestination = sourceOutput;
      if (sidechain.sourceMode === "pre-fader") {
        sourceOutput.connect(mix);
      } else {
        const fader = offline.createGain();
        scheduleAutomationParam({
          param: fader.gain,
          points: sourceTrack.automation?.volume,
          fallback: sourceTrack.volume,
          engine: this,
          startTime: 0,
          startBeat,
        });
        fader.connect(sourceOutput);
        sourceOutput.connect(mix);
        clipDestination = fader;
      }
      for (const sourceClip of sourceTrack.clips || []) {
        const sourceStartSec = this.timelineBeatToSec(sourceClip.startBeat);
        const sourceEndSec = sourceStartSec + Math.max(0, Number(sourceClip.durationSec) || 0);
        const segmentStartSec = Math.max(windowStartSec, sourceStartSec);
        const segmentEndSec = Math.min(windowEndSec, sourceEndSec);
        if (segmentEndSec - segmentStartSec <= 0.0001) continue;
        const liveBuffer = await this.getBuffer(sourceClip.fileId);
        if (!liveBuffer) continue;
        const source = offline.createBufferSource();
        source.buffer = copyBufferToContext(offline, liveBuffer);
        const logicalOffset = segmentStartSec - sourceStartSec;
        const segmentDuration = segmentEndSec - segmentStartSec;
        const stretchRate = clipPlaybackRate(sourceClip);
        connectClipSource(
          offline,
          source,
          clipDestination,
          sourceClip,
          segmentStartSec - windowStartSec,
          logicalOffset,
          segmentDuration,
        );
        source.playbackRate.value = stretchRate;
        source.start(
          segmentStartSec - windowStartSec,
          sourceOffsetAtTimelineOffset(sourceClip, logicalOffset),
          sourceDurationForTimelineRange(sourceClip, segmentDuration),
        );
        renderedSources++;
      }
    }
    if (!renderedSources) return null;
    const rendered = await offline.startRendering();
    return {
      blob: bufferToWavBlob(rendered),
      sampleRate: rendered.sampleRate,
      channels: rendered.numberOfChannels,
      durationSec: rendered.duration,
    };
  }

  /**
   * 将一段已裁剪的音频交给连续的内置效果器处理。
   * 这只烘焙效果器本身，轨道推子、声像、发送和总线仍在工程混音阶段生效。
   */
  async renderAudioBlobWithBuiltinEffects(source, { track, clip, effects = [], signal = null } = {}) {
    throwIfAborted(signal);
    assertPluginAutomationSupported([{ ...track, effects }]);
    const activeEffects = effects
      .map((fx) => normalizeEffectInstance(fx))
      .filter((fx) => !fx.bypass && fx.provider === "builtin" && fx.audioReady !== false);
    if (!activeEffects.length) return source;
    if (!(source?.blob instanceof Blob)) throw new Error("内置效果器缺少可处理的音频输入");

    const probeRate = Math.max(8000, Number(source.sampleRate) || 44100);
    const probe = new OfflineAudioContext(1, 1, probeRate);
    const decoded = await decodeBlobInContext(probe, source.blob);
    throwIfAborted(signal);
    const sampleRate = decoded.sampleRate;
    const channels = Math.min(2, Math.max(1, decoded.numberOfChannels));
    const tailSec = estimateEffectTailSec(activeEffects);
    const durationSec = Math.max(0.1, decoded.duration + tailSec);
    const offline = new OfflineAudioContext(
      channels,
      Math.ceil(durationSec * sampleRate),
      sampleRate,
    );
    const processingTrack = {
      ...track,
      effects: activeEffects,
      mute: false,
      volume: 1,
      pan: 0,
      sends: {},
      sidechain: { ...(track?.sidechain || {}), enabled: false },
    };
    const chain = this.buildTrackChain(processingTrack, offline, offline.destination);
    schedulePluginAutomation(this, processingTrack, chain, 0, Number(clip?.startBeat) || 0);
    const src = offline.createBufferSource();
    const buf = copyBufferToContext(offline, decoded);
    src.buffer = buf;
    src.connect(chain.input);
    src.start(0, 0, decoded.duration);
    const rendered = await offline.startRendering();
    throwIfAborted(signal);
    return {
      ...source,
      blob: bufferToWavBlob(rendered),
      sampleRate: rendered.sampleRate,
      channels: rendered.numberOfChannels,
      durationSec: rendered.duration,
    };
  }

  /** 在需要交给原生插件前，先离线烘焙轨道推子及其自动化。 */
  async renderAudioBlobWithTrackFader(source, { track, startBeat = 0 } = {}) {
    if (!(source?.blob instanceof Blob)) throw new Error("轨道推子处理缺少可处理的音频输入");
    const probeRate = Math.max(8000, Number(source.sampleRate) || 44100);
    const probe = new OfflineAudioContext(1, 1, probeRate);
    const decoded = await decodeBlobInContext(probe, source.blob);
    const offline = new OfflineAudioContext(
      Math.min(2, Math.max(1, decoded.numberOfChannels)),
      Math.ceil(Math.max(0.1, decoded.duration) * decoded.sampleRate),
      decoded.sampleRate,
    );
    const gain = offline.createGain();
    scheduleAutomationParam({
      param: gain.gain,
      points: track?.automation?.volume,
      fallback: Number(track?.volume) || 0,
      engine: this,
      startTime: 0,
      startBeat,
    });
    const src = offline.createBufferSource();
    src.buffer = copyBufferToContext(offline, decoded);
    src.connect(gain);
    gain.connect(offline.destination);
    src.start(0, 0, decoded.duration);
    const rendered = await offline.startRendering();
    return {
      ...source,
      blob: bufferToWavBlob(rendered),
      sampleRate: rendered.sampleRate,
      channels: rendered.numberOfChannels,
      durationSec: rendered.duration,
    };
  }

  async inspectRenderedAudioSource(source) {
    if (!(source?.blob instanceof Blob)) throw new Error("原生插件宿主未返回可检查的音频");
    const sampleRate = Math.max(8000, Number(source.sampleRate) || 44100);
    const probe = new OfflineAudioContext(1, 1, sampleRate);
    const decoded = await decodeBlobInContext(probe, source.blob);
    return {
      ...source,
      sampleRate: decoded.sampleRate,
      channels: Math.min(2, Math.max(1, decoded.numberOfChannels)),
      durationSec: decoded.duration,
    };
  }

  assertRenderableEffects(tracks) {
    const unsupported = tracks.flatMap((track) =>
      getUnsupportedRealtimeEffects(track.effects).map((fx) => ({
        trackName: track.name,
        name: fx.name,
        format: fx.format,
      }))
    );
    if (!unsupported.length) return;
    const names = unsupported
      .slice(0, 3)
      .map((fx) => `${fx.trackName} / ${fx.name}${fx.format ? ` (${fx.format})` : ""}`)
      .join("、");
    throw new Error(`插件宿主未接管该插件链，暂不能离线渲染本机插件：${names}`);
  }

  assertNativeEffectsOnlyOnClipTracks({ allowedBusIds = new Set() } = {}) {
    const auxiliary = [
      ...(this.store.project.tracks || []).filter((track) =>
        track.kind === "bus" && !allowedBusIds.has(track.id)
      ),
    ].flatMap((track) => getUnsupportedRealtimeEffects(track.effects).map((fx) => ({
      trackName: track.name,
      name: fx.name,
      format: fx.format,
    })));
    if (!auxiliary.length) return;
    const names = auxiliary
      .slice(0, 3)
      .map((fx) => `${fx.trackName} / ${fx.name}${fx.format ? ` (${fx.format})` : ""}`)
      .join("、");
    throw new Error(`总线上的本机插件尚未接入多阶段离线渲染：${names}`);
  }

  rampRealtimeParam(param, value, rampSec = 0.012) {
    if (!param || !this.ctx || !Number.isFinite(Number(value))) return false;
    const now = this.ctx.currentTime;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
    else {
      const previous = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(previous, now);
    }
    param.setTargetAtTime(Number(value), now, rampSec);
    return true;
  }

  syncRealtimeMixState() {
    if (!this.playing || !this.ctx) return;
    const tracks = this.store.project.tracks || [];
    for (const track of [...tracks, ...(this.store.project.returns || [])]) {
      const chain = this.trackNodes.get(track.id) || this.returnNodes?.get(track.id);
      if (!chain) continue;
      const audible = tracks.includes(track)
        ? (track.kind === "bus" ? isBusAudible(track, tracks) : isTrackAudible(track, tracks))
        : !track.mute;
      this.rampRealtimeParam(chain.audibilityGain?.gain, audible ? 1 : 0, 0.006);
      // Pre-rendered buses already contain their automation and fader values.
      if (chain.preRendered) continue;
      syncTrackEffectChain(this, track, chain, () => {
        schedulePluginAutomation(this, track, chain, this.ctx.currentTime, this.getPlayheadBeat());
      });
      if (!track.automation?.volume?.length) this.setTrackVolumeRealtime(track.id, track.volume);
      if (!track.automation?.pan?.length) this.setTrackPanRealtime(track.id, track.pan);
    }
  }

  setTrackVolumeRealtime(trackId, volume) {
    const track = this.store.project.tracks.find((item) => item.id === trackId)
      || this.store.project.returns?.find((item) => item.id === trackId);
    const chain = this.trackNodes.get(trackId) || this.returnNodes?.get(trackId);
    if (!this.playing || !this.ctx || !chain?.fader?.gain || chain.preRendered || track?.automation?.volume?.length) return false;
    return this.rampRealtimeParam(chain.fader.gain, Math.max(0, Math.min(1, Number(volume) || 0)));
  }

  setTrackPanRealtime(trackId, pan) {
    const track = this.store.project.tracks.find((item) => item.id === trackId)
      || this.store.project.returns?.find((item) => item.id === trackId);
    const chain = this.trackNodes.get(trackId) || this.returnNodes?.get(trackId);
    if (!this.playing || !this.ctx || !chain?.pan?.pan || chain.preRendered || track?.automation?.pan?.length) return false;
    return this.rampRealtimeParam(chain.pan.pan, Math.max(-1, Math.min(1, Number(pan) || 0)));
  }

  setMasterVolume(volume) {
    if (this.masterNodes) {
      this.masterNodes.input.gain.value = Math.max(0, Math.min(1, Number(volume)));
    }
  }

  tickMetronome(beat) {
    if (!this.store.project.metronome || !this.ctx) return;
    const index = Math.floor(Math.max(0, beat) + 0.00001);
    if (this.metronomeBeatIndex == null) this.metronomeBeatIndex = index - 1;
    if (index <= this.metronomeBeatIndex) return;
    const barLength = Number(this.store.project.timeSignature?.[0]) || 4;
    for (let next = this.metronomeBeatIndex + 1; next <= index; next++) {
      const when = this.ctx.currentTime + Math.max(0, this.beatRangeToSec(beat, next));
      const oscillator = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = next % barLength === 0 ? 1400 : 950;
      gain.gain.setValueAtTime(next % barLength === 0 ? 0.09 : 0.055, when);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
      oscillator.connect(gain);
      gain.connect(this.ctx.destination);
      oscillator.start(when);
      oscillator.stop(when + 0.05);
      this.activeSources.push(oscillator);
    }
    this.metronomeBeatIndex = index;
  }

  setMasterLimiter(settings = {}) {
    if (this.masterNodes?.limiter) configureMasterLimiter(this.masterNodes.limiter, {
      ...this.store.project.master,
      ...settings,
    });
    if (this.masterNodes?.brickwall) configureBrickwall(this.masterNodes.brickwall, {
      ...this.store.project.master,
      ...settings,
    });
  }

  buildReturnGraph(ctx = this.ctx, destination = ctx.destination, options = {}) {
    const graph = new Map();
    for (const originalTrack of this.store.project.returns || []) {
      const returnTrack = options.trackOverrides?.get(originalTrack.id) || originalTrack;
      const chain = this.buildTrackChain(returnTrack, ctx, destination, {
        latencyCompensationSamples: options.compensationById?.get(returnTrack.id) || 0,
      });
      chain.preRendered = options.trackOverrides?.has(originalTrack.id) || false;
      scheduleTrackAutomation(this, returnTrack, chain, ctx.currentTime, options.startBeat || 0);
      graph.set(returnTrack.id, chain);
    }
    return graph;
  }

  emitMeters() {
    const tracks = {};
    for (const [trackId, chain] of this.trackNodes.entries()) {
      tracks[trackId] = readMeter(chain);
    }
    const returns = {};
    for (const [returnId, chain] of this.returnNodes?.entries() || []) {
      returns[returnId] = readMeter(chain);
    }
    this.applySidechainMeters(tracks);
    const master = this.masterNodes ? readMasterAnalysis(this.masterNodes) : silentMasterAnalysis();
    if (this.onMeters) this.onMeters({ master, tracks, returns });
  }

  emitSilentMeters() {
    const tracks = {};
    for (const track of this.store.project.tracks) {
      tracks[track.id] = { peak: 0, rms: 0 };
    }
    const returns = {};
    for (const returnTrack of this.store.project.returns || []) {
      returns[returnTrack.id] = { peak: 0, rms: 0 };
    }
    if (this.onMeters) this.onMeters({ master: silentMasterAnalysis(), tracks, returns });
  }

  applySidechainMeters(trackMeters) {
    const now = this.ctx?.currentTime || 0;
    for (const track of this.store.project.tracks) {
      if (usesNativePluginSidechain(track) || this.isRealtimeAUSidechain(track.id)) continue;
      const chain = this.trackNodes.get(track.id);
      if (!chain?.sidechainGain) continue;
      const sidechain = track.sidechain;
      let sampled = null;
      if (sidechain?.enabled && chain.sidechainAnalyser) {
        chain.sidechainAnalyser.getFloatTimeDomainData(chain.sidechainData);
        sampled = calculateMeter(chain.sidechainData);
      } else if (sidechain?.enabled) {
        sampled = calculateWeightedSidechainMeter(sidechain, trackMeters);
      }
      const amount = Math.max(0, Math.min(1, Number(sidechain?.amount) || 0));
      const targetGain = sampled ? calculateSidechainGain(sampled.rms, amount) : 1;
      const previousTime = Number(chain.sidechainUpdatedAt) || now - 1 / 60;
      const deltaSec = Math.max(1 / 44100, now - previousTime);
      const currentGain = Number(chain.sidechainEnvelope) || 1;
      const envelope = advanceSidechainEnvelope(
        currentGain,
        targetGain,
        deltaSec,
        sidechain?.attack,
        sidechain?.release,
      );
      chain.sidechainGain.gain.setTargetAtTime(envelope, now, 0.005);
      chain.sidechainEnvelope = envelope;
      chain.sidechainUpdatedAt = now;
    }
  }

  isRealtimeAUSidechain(trackId) {
    return this.getRealtimeAUBridgeConfigs().some((config) => (
      config?.trackId === trackId && config.sidechainInput === true
    ));
  }
}

function connectRealtimeSidechains(tracks, trackNodes) {
  for (const target of tracks || []) {
    if (usesNativePluginSidechain(target)) continue;
    const targetChain = trackNodes.get(target.id);
    if (!targetChain?.sidechainInput) continue;
    targetChain.sidechainSourceGains = [];
    configureSidechainFilters(targetChain.sidechainLowCut, targetChain.sidechainHighCut, target.sidechain, targetChain.sidechainInput.context.sampleRate);
    for (const source of normalizeSidechainSources(target.sidechain)) {
      const sourceChain = trackNodes.get(source.trackId);
      if (!sourceChain || sourceChain === targetChain) continue;
      const sourceOutput = target.sidechain?.sourceMode === "pre-fader" ? sourceChain.input : sourceChain.fader;
      if (!sourceOutput) continue;
      const gain = sourceOutput.context.createGain();
      gain.gain.value = Math.max(0, Math.min(1, Number(source.weight) || 0));
      sourceOutput.connect(gain);
      gain.connect(targetChain.sidechainInput);
      targetChain.sidechainSourceGains.push(gain);
    }
  }
}

function normalizeSidechainSources(sidechain = {}) {
  const sources = Array.isArray(sidechain.sources) && sidechain.sources.length
    ? sidechain.sources
    : sidechain.sourceTrackId ? [{ trackId: sidechain.sourceTrackId, weight: 1 }] : [];
  return sources.filter((source) => source?.trackId).map((source) => ({
    trackId: source.trackId,
    weight: Math.max(0, Math.min(1, Number(source.weight) || 0)),
  }));
}

function configureSidechainFilters(lowCut, highCut, sidechain = {}, sampleRate = 44100) {
  if (!lowCut || !highCut) return;
  const eq = sidechain.eq || {};
  const nyquist = Math.max(21, sampleRate * 0.5 - 1);
  const lowCutHz = Math.max(20, Math.min(Math.max(20, nyquist - 10), Number(eq.lowCutHz) || 20));
  const highCutHz = Math.max(lowCutHz + 10, Math.min(nyquist, Number(eq.highCutHz) || nyquist));
  lowCut.type = "highpass";
  lowCut.frequency.value = Boolean(eq.enabled) ? lowCutHz : 20;
  lowCut.Q.value = 0.707;
  highCut.type = "lowpass";
  highCut.frequency.value = Boolean(eq.enabled) ? highCutHz : nyquist;
  highCut.Q.value = 0.707;
}

function calculateWeightedSidechainMeter(sidechain, trackMeters = {}) {
  const levels = normalizeSidechainSources(sidechain).map((source) => {
    const meter = trackMeters[source.trackId];
    if (!meter) return 0;
    const sampled = sidechain.sourceMode === "pre-fader" ? meter.preFader || meter : meter.postFader || meter;
    return Math.max(0, Number(sampled.rms) || 0) * source.weight;
  });
  return levels.length ? { rms: Math.min(1, Math.hypot(...levels)), peak: Math.min(1, Math.max(...levels)) } : null;
}

export function calculateSidechainGain(rms, amount = 0.55) {
  const normalizedRms = Math.max(0, Number(rms) || 0);
  const normalizedAmount = Math.max(0, Math.min(1, Number(amount) || 0));
  const reduction = Math.min(0.9, normalizedRms * normalizedAmount * 2.4);
  return Math.max(0.1, 1 - reduction);
}

function normalizeSidechainTime(value, fallback, min, max) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(min, Math.min(max, numeric)) : fallback;
}

export function calculateProjectLatencyLayout(project, sampleRate = 44100) {
  const tracks = Array.isArray(project?.tracks) ? project.tracks : [];
  const returns = Array.isArray(project?.returns) ? project.returns : [];
  const buses = new Map(tracks.filter((track) => track.kind === "bus").map((track) => [track.id, track]));
  const trackCompensation = new Map();
  const returnCompensation = new Map();
  const effectiveTrackLatency = new Map();
  const resolving = new Set();

  function pathLatency(track) {
    if (!track) return 0;
    if (effectiveTrackLatency.has(track.id)) return effectiveTrackLatency.get(track.id);
    if (resolving.has(track.id)) return 0;
    resolving.add(track.id);
    const parent = track.busId ? buses.get(track.busId) : null;
    const latency = estimateTrackLatencySamples(track) + pathLatency(parent);
    resolving.delete(track.id);
    effectiveTrackLatency.set(track.id, latency);
    return latency;
  }

  for (const track of tracks) {
    pathLatency(track);
  }

  const returnLatencies = returns.map((returnTrack) => estimateTrackLatencySamples(returnTrack));
  const maxPathLatencySamples = Math.max(
    0,
    ...effectiveTrackLatency.values(),
    ...returnLatencies,
  );

  for (const track of tracks) {
    const pathLatency = effectiveTrackLatency.get(track.id) || 0;
    trackCompensation.set(
      track.id,
      Math.max(0, maxPathLatencySamples - pathLatency),
    );
  }
  returns.forEach((returnTrack, index) => {
    returnCompensation.set(
      returnTrack.id,
      Math.max(0, maxPathLatencySamples - (returnLatencies[index] || 0)),
    );
  });

  return {
    sampleRate,
    maxPathLatencySamples,
    maxPathLatencySec: maxPathLatencySamples / sampleRate,
    effectiveTrackLatency,
    trackCompensation,
    returnCompensation,
  };
}

function readMeter(chain) {
  chain.analyser.getFloatTimeDomainData(chain.meterData);
  const meter = calculateMeter(chain.meterData);
  if (chain.preFaderAnalyser && chain.preFaderData) {
    chain.preFaderAnalyser.getFloatTimeDomainData(chain.preFaderData);
    meter.preFader = calculateMeter(chain.preFaderData);
  }
  if (chain.postFaderAnalyser && chain.postFaderData) {
    chain.postFaderAnalyser.getFloatTimeDomainData(chain.postFaderData);
    meter.postFader = calculateMeter(chain.postFaderData);
  }
  return meter;
}

function configureMasterLimiter(node, settings = {}) {
  const enabled = Boolean(settings.limiterEnabled);
  const ceilingDb = Math.max(-6, Math.min(-0.01, Number(settings.limiterCeilingDb) || -0.1));
  const release = Math.max(0.01, Math.min(1, Number(settings.limiterRelease) || 0.1));
  node.threshold.value = enabled ? ceilingDb : 0;
  node.knee.value = 0;
  node.ratio.value = enabled ? 20 : 1;
  node.attack.value = 0.001;
  node.release.value = release;
}

function configureBrickwall(node, settings = {}) {
  const enabled = Boolean(settings.limiterEnabled);
  const ceiling = enabled
    ? Math.pow(10, Math.max(-6, Math.min(-0.01, Number(settings.limiterCeilingDb) || -0.1)) / 20)
    : 1;
  const curve = new Float32Array(4097);
  for (let index = 0; index < curve.length; index++) {
    const sample = (index / (curve.length - 1)) * 2 - 1;
    curve[index] = Math.max(-ceiling, Math.min(ceiling, sample));
  }
  node.curve = curve;
  node.oversample = "4x";
}

function calculateMeter(data) {
  let peak = 0;
  let sum = 0;
  for (const sample of data) {
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
    sum += sample * sample;
  }
  return {
    peak: Math.min(1, peak),
    rms: Math.min(1, Math.sqrt(sum / Math.max(1, data.length))),
  };
}

function readMasterAnalysis(chain) {
  const meter = readMeter(chain);
  const nodes = chain.analysis;
  if (!nodes) return { ...meter, analysis: analyzeMasterFrame({ timeData: chain.meterData }) };
  nodes.spectrumAnalyser.getFloatFrequencyData(nodes.spectrumData);
  nodes.leftAnalyser.getFloatTimeDomainData(nodes.leftData);
  nodes.rightAnalyser.getFloatTimeDomainData(nodes.rightData);
  const history = appendAnalysisHistory(nodes);
  const analysis = analyzeMasterFrame({
    timeData: chain.meterData,
    leftData: history.left,
    rightData: history.right,
    frequencyData: nodes.spectrumData,
    sampleRate: chain.analysis.leftAnalyser.context?.sampleRate || 44100,
    minDecibels: nodes.spectrumAnalyser.minDecibels,
    maxDecibels: nodes.spectrumAnalyser.maxDecibels,
  });
  chain.peakHoldDb = Math.max(Number(chain.peakHoldDb) || -100, analysis.peakDb);
  return { ...meter, ...analysis, peakHoldDb: chain.peakHoldDb, analysis: { ...analysis, peakHoldDb: chain.peakHoldDb } };
}

function silentMasterAnalysis() {
  const analysis = analyzeMasterFrame({ timeData: [], leftData: [], rightData: [] });
  return { peak: 0, rms: 0, ...analysis, peakHoldDb: -100, analysis: { ...analysis, peakHoldDb: -100 } };
}

function appendAnalysisHistory(nodes) {
  const size = nodes.lufsLeftHistory.length;
  const incoming = nodes.leftData.length;
  const count = Math.min(size, nodes.lufsHistoryCount);
  const incomingCount = Math.min(size, incoming);
  if (incomingCount >= size) {
    nodes.lufsLeftHistory.set(nodes.leftData.subarray(incoming - size));
    nodes.lufsRightHistory.set(nodes.rightData.subarray(incoming - size));
    nodes.lufsHistoryCount = size;
    return { left: nodes.lufsLeftHistory, right: nodes.lufsRightHistory };
  }
  const keep = Math.min(count, size - incomingCount);
  if (keep > 0) {
    nodes.lufsLeftHistory.copyWithin(0, count - keep, count);
    nodes.lufsRightHistory.copyWithin(0, count - keep, count);
  }
  nodes.lufsLeftHistory.set(nodes.leftData.subarray(0, incomingCount), keep);
  nodes.lufsRightHistory.set(nodes.rightData.subarray(0, incomingCount), keep);
  nodes.lufsHistoryCount = keep + incomingCount;
  return {
    left: nodes.lufsLeftHistory.subarray(0, nodes.lufsHistoryCount),
    right: nodes.lufsRightHistory.subarray(0, nodes.lufsHistoryCount),
  };
}

export function analyzeMasterFrame({
  timeData = [],
  leftData = timeData,
  rightData = leftData,
  frequencyData = [],
  sampleRate = 44100,
  minDecibels = -100,
  maxDecibels = 0,
  truePeakOversample = 4,
} = {}) {
  const time = Array.from(timeData || []);
  const left = Array.from(leftData || []);
  const right = Array.from(rightData || []);
  const frameCount = Math.min(left.length || time.length, right.length || time.length);
  const samples = time.length ? time : left.slice(0, frameCount).map((value, index) => (value + (right[index] ?? value)) * 0.5);
  let peak = 0;
  let sum = 0;
  for (const sample of samples) {
    const abs = Math.abs(Number(sample) || 0);
    peak = Math.max(peak, abs);
    sum += abs * abs;
  }
  const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
  const truePeak = calculateTruePeak(left.length ? left : samples, right.length ? right : samples, truePeakOversample);
  const correlation = calculateCorrelation(left, right, frameCount);
  const peakDb = linearToDb(peak);
  const rmsDb = linearToDb(rms);
  const analysisLeft = left.length ? left : samples;
  const analysisRight = right.length ? right : samples;
  const lufsApprox = calculateLufsApprox(analysisLeft, analysisRight, sampleRate);
  const formalLufs = calculateFormalLufs(analysisLeft, analysisRight, sampleRate);
  const truePeakDb = linearToDb(truePeak);
  return {
    peak,
    rms,
    peakDb,
    rmsDb,
    lufsApprox,
    lufsMomentary: formalLufs.momentary,
    lufsShortTerm: formalLufs.shortTerm,
    lufsIntegrated: formalLufs.integrated,
    lufsIntegratedBlocks: formalLufs.blocks,
    lufsMomentaryWindowMs: Math.min(400, Math.min(analysisLeft.length, analysisRight.length) / Math.max(1, sampleRate) * 1000),
    lufsShortTermWindowMs: Math.min(3000, Math.min(analysisLeft.length, analysisRight.length) / Math.max(1, sampleRate) * 1000),
    lufsWindowMs: Math.min(left.length || samples.length, right.length || samples.length) / Math.max(1, sampleRate) * 1000,
    peakHoldDb: peakDb,
    truePeak,
    truePeakDb,
    correlation,
    sampleRate,
    spectrum: normalizeSpectrum(frequencyData, minDecibels, maxDecibels),
  };
}

export function analyzePcmChannels({ left = [], right = left, sampleRate = 44100, fftSize = 1024 } = {}) {
  const frameCount = Math.min(left.length, right.length);
  const mono = new Float32Array(frameCount);
  for (let index = 0; index < frameCount; index++) {
    mono[index] = (Number(left[index]) + Number(right[index])) * 0.5;
  }
  return analyzeMasterFrame({
    timeData: mono,
    leftData: left,
    rightData: right,
    frequencyData: calculateDftSpectrum(mono, fftSize),
    sampleRate,
    minDecibels: -100,
    maxDecibels: 0,
  });
}

function calculateTruePeak(left, right, oversample = 4) {
  const frameCount = Math.min(left.length, right.length);
  const steps = Math.max(1, Math.min(16, Math.round(Number(oversample) || 4)));
  let peak = 0;
  for (let index = 0; index < frameCount; index++) {
    for (const channel of [left, right]) {
      const current = Number(channel[index]) || 0;
      const previous = Number(channel[index - 1]) || 0;
      for (let step = 0; step < steps; step++) {
        peak = Math.max(peak, Math.abs(previous + (current - previous) * (step / steps)));
      }
    }
  }
  return Math.min(4, peak);
}

function calculateLufsApprox(left, right, sampleRate) {
  const frameCount = Math.min(left.length, right.length);
  if (!frameCount) return -100;
  const windowSamples = Math.max(1, Math.min(frameCount, Math.round(Math.max(0.1, 0.4) * sampleRate)));
  const start = frameCount - windowSamples;
  let power = 0;
  for (let index = start; index < frameCount; index++) {
    const l = Number(left[index]) || 0;
    const r = Number(right[index]) || 0;
    power += (l * l + r * r) * 0.5;
  }
  return -0.691 + 10 * Math.log10(Math.max(1e-10, power / windowSamples));
}

function calculateFormalLufs(left, right, sampleRate) {
  const frameCount = Math.min(left.length, right.length);
  if (!frameCount) return { momentary: -100, shortTerm: -100, integrated: -100, blocks: 0 };
  const momentarySamples = Math.max(1, Math.min(frameCount, Math.round(sampleRate * 0.4)));
  const shortTermSamples = Math.max(1, Math.min(frameCount, Math.round(sampleRate * 3)));
  const momentary = lufsFromSlice(left, right, frameCount - momentarySamples, frameCount, sampleRate);
  const shortTerm = lufsFromSlice(left, right, frameCount - shortTermSamples, frameCount, sampleRate);
  const blockSamples = Math.max(1, Math.round(sampleRate * 0.4));
  const blockPowers = [];
  for (let start = 0; start < frameCount; start += blockSamples) {
    const end = Math.min(frameCount, start + blockSamples);
    if (end - start < Math.max(1, Math.round(sampleRate * 0.1))) continue;
    const power = calculateKWeightedPower(left, right, start, end, sampleRate);
    const lufs = -0.691 + 10 * Math.log10(Math.max(1e-10, power));
    if (lufs >= -70) blockPowers.push({ power, lufs });
  }
  if (!blockPowers.length) return { momentary, shortTerm, integrated: -100, blocks: 0 };
  const ungatedPower = blockPowers.reduce((sum, block) => sum + block.power, 0) / blockPowers.length;
  const relativeGate = -0.691 + 10 * Math.log10(Math.max(1e-10, ungatedPower)) - 10;
  const gated = blockPowers.filter((block) => block.lufs >= relativeGate);
  const integratedPower = (gated.length ? gated : blockPowers).reduce((sum, block) => sum + block.power, 0) / Math.max(1, (gated.length ? gated : blockPowers).length);
  return {
    momentary,
    shortTerm,
    integrated: -0.691 + 10 * Math.log10(Math.max(1e-10, integratedPower)),
    blocks: blockPowers.length,
  };
}

function lufsFromSlice(left, right, start, end, sampleRate) {
  return -0.691 + 10 * Math.log10(Math.max(1e-10, calculateKWeightedPower(left, right, Math.max(0, start), end, sampleRate)));
}

function calculateKWeightedPower(left, right, start, end, sampleRate) {
  const leftFiltered = kWeight(left.slice(start, end), sampleRate);
  const rightFiltered = kWeight(right.slice(start, end), sampleRate);
  let power = 0;
  for (let index = 0; index < Math.min(leftFiltered.length, rightFiltered.length); index++) {
    power += (leftFiltered[index] * leftFiltered[index] + rightFiltered[index] * rightFiltered[index]) * 0.5;
  }
  return power / Math.max(1, Math.min(leftFiltered.length, rightFiltered.length));
}

function kWeight(samples, sampleRate) {
  return biquadFilter(biquadFilter(samples, highPassCoefficients(sampleRate, 38.135470876, 0.500327)), highShelfCoefficients(sampleRate, 1681.974451, 0.500327, 4));
}

function highPassCoefficients(sampleRate, frequency, q) {
  const omega = 2 * Math.PI * frequency / sampleRate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / (2 * q);
  return normalizeBiquad({ b0: (1 + cosine) / 2, b1: -(1 + cosine), b2: (1 + cosine) / 2, a0: 1 + alpha, a1: -2 * cosine, a2: 1 - alpha });
}

function highShelfCoefficients(sampleRate, frequency, q, gainDb) {
  const omega = 2 * Math.PI * frequency / sampleRate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / (2 * q);
  const a = Math.pow(10, gainDb / 40);
  const twoSqrtAlpha = 2 * Math.sqrt(a) * alpha;
  return normalizeBiquad({
    b0: a * ((a + 1) + (a - 1) * cosine + twoSqrtAlpha),
    b1: -2 * a * ((a - 1) + (a + 1) * cosine),
    b2: a * ((a + 1) + (a - 1) * cosine - twoSqrtAlpha),
    a0: (a + 1) - (a - 1) * cosine + twoSqrtAlpha,
    a1: 2 * ((a - 1) - (a + 1) * cosine),
    a2: (a + 1) - (a - 1) * cosine - twoSqrtAlpha,
  });
}

function normalizeBiquad(coefficients) {
  const a0 = coefficients.a0 || 1;
  return Object.fromEntries(Object.entries(coefficients).map(([key, value]) => [key, key.startsWith("a") ? value / a0 : value / a0]));
}

function biquadFilter(samples, coefficients) {
  const output = new Float32Array(samples.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let index = 0; index < samples.length; index++) {
    const x0 = Number(samples[index]) || 0;
    const y0 = coefficients.b0 * x0 + coefficients.b1 * x1 + coefficients.b2 * x2 - coefficients.a1 * y1 - coefficients.a2 * y2;
    output[index] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return output;
}

export function calculateLimiterTargetGain(peak, ceilingDb = -0.1) {
  const normalizedPeak = Math.max(0, Number(peak) || 0);
  const ceiling = Math.pow(10, Math.max(-6, Math.min(-0.01, Number(ceilingDb) || -0.1)) / 20);
  return normalizedPeak > ceiling ? ceiling / normalizedPeak : 1;
}

export function applyBrickwallCeiling(samples, ceilingDb = -0.1) {
  const ceiling = Math.pow(10, Math.max(-6, Math.min(-0.01, Number(ceilingDb) || -0.1)) / 20);
  return Float32Array.from(samples || [], (sample) => Math.max(-ceiling, Math.min(ceiling, Number(sample) || 0)));
}

function calculateCorrelation(left, right, frameCount) {
  if (!frameCount) return 0;
  let sumLeft = 0;
  let sumRight = 0;
  let sumBoth = 0;
  for (let index = 0; index < frameCount; index++) {
    const l = Number(left[index]) || 0;
    const r = Number(right[index]) || 0;
    sumLeft += l * l;
    sumRight += r * r;
    sumBoth += l * r;
  }
  const denominator = Math.sqrt(sumLeft * sumRight);
  return denominator > 1e-9 ? Math.max(-1, Math.min(1, sumBoth / denominator)) : 0;
}

function normalizeSpectrum(values, minDecibels, maxDecibels) {
  const span = Math.max(1, maxDecibels - minDecibels);
  return Array.from(values || []).map((value) =>
    Math.max(0, Math.min(1, (Number(value) - minDecibels) / span))
  );
}

function calculateDftSpectrum(samples, fftSize) {
  const size = Math.max(64, Math.min(2048, Number(fftSize) || 1024));
  const bins = Math.floor(size / 2);
  const start = Math.max(0, samples.length - size);
  const frame = new Float32Array(size);
  for (let index = 0; index < size; index++) {
    const sample = Number(samples[start + index]) || 0;
    frame[index] = sample * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, size - 1)));
  }
  const spectrum = new Float32Array(bins);
  for (let bin = 0; bin < bins; bin++) {
    let real = 0;
    let imaginary = 0;
    for (let index = 0; index < size; index++) {
      const angle = (2 * Math.PI * bin * index) / size;
      real += frame[index] * Math.cos(angle);
      imaginary -= frame[index] * Math.sin(angle);
    }
    spectrum[bin] = linearToDb((2 * Math.sqrt(real * real + imaginary * imaginary)) / size);
  }
  return spectrum;
}

function linearToDb(value) {
  return 20 * Math.log10(Math.max(1e-5, Number(value) || 0));
}

function connectClipSource(ctx, source, destination, clip, startAt, logicalOffsetSec, sourceDurationSec) {
  const gain = ctx.createGain();
  const duration = Math.max(0.01, Number(clip.durationSec) || sourceDurationSec || 0.01);
  const offset = Math.max(0, Math.min(duration, Number(logicalOffsetSec) || 0));
  const sourceDuration = Math.max(0.01, Number(sourceDurationSec) || duration - offset);
  const fadeIn = Math.max(0, Math.min(duration * 0.5, Number(clip.fadeInSec) || 0));
  const fadeOut = Math.max(0, Math.min(duration * 0.5, Number(clip.fadeOutSec) || 0));
  const fadeOutStart = duration - fadeOut;
  const initialIn = fadeIn > 0 && offset < fadeIn ? offset / fadeIn : 1;
  const initialOut = fadeOut > 0 && offset > fadeOutStart
    ? Math.max(0, (duration - offset) / fadeOut)
    : 1;
  const initial = Math.max(0.0001, Math.min(1, initialIn, initialOut));

  gain.gain.setValueAtTime(initial, startAt);
  if (fadeIn > 0 && offset < fadeIn) {
    gain.gain.linearRampToValueAtTime(1, startAt + fadeIn - offset);
  }
  if (fadeOut > 0 && offset < fadeOutStart && offset + sourceDuration > fadeOutStart) {
    gain.gain.setValueAtTime(1, startAt + fadeOutStart - offset);
  }
  if (fadeOut > 0 && offset + sourceDuration > fadeOutStart) {
    gain.gain.linearRampToValueAtTime(0.0001, startAt + Math.max(0.01, duration - offset));
  }
  source.connect(gain);
  gain.connect(destination);
  return gain;
}

function scheduleTrackAutomation(engine, track, chain, startTime, startBeat) {
  scheduleAutomationParam({
    param: chain.fader?.gain || chain.input.gain,
    points: track.automation?.volume,
    fallback: track.volume,
    engine,
    startTime,
    startBeat,
  });
  scheduleAutomationParam({
    param: chain.pan.pan,
    points: track.automation?.pan,
    fallback: track.pan,
    engine,
    startTime,
    startBeat,
  });
  schedulePluginAutomation(engine, track, chain, startTime, startBeat);
}

function schedulePluginAutomation(engine, track, chain, startTime, startBeat) {
  const automation = track.automation?.plugins || {};
  for (const fx of track.effects || []) {
    const normalized = normalizeEffectInstance(fx);
    const paramTargets = chain.fxParams?.get(normalized.id);
    if (!paramTargets) continue;
    const automatedParams = automation[normalized.id] || {};
    for (const [paramId, param] of Object.entries(paramTargets)) {
      const points = automatedParams[paramId] || [];
      const spec = getEffectDefinition(normalized.pluginId)?.params.find(item => item.id === paramId);
      const raw = Number(normalized.params?.[paramId]);
      const fallback = spec
        ? Math.max(spec.min, Math.min(spec.max, Number.isFinite(raw) ? raw : spec.value))
        : (Number.isFinite(raw) ? raw : param.value);
      scheduleAutomationParam({
        param,
        points,
        fallback,
        engine,
        startTime,
        startBeat,
      });
    }
  }
}

function connectTrackSends(ctx, track, chain, returns, options = {}) {
  const excludedReturnIds = options.excludedReturnIds || new Set();
  for (const [returnId, rawAmount] of Object.entries(track.sends || {})) {
    if (excludedReturnIds.has(returnId)) continue;
    const returnChain = returns?.get(returnId)
      || (returnId === "reverb" ? returns?.get("return-reverb") : null);
    const amount = Math.max(0, Math.min(1, Number(rawAmount) || 0));
    if (!amount || !returnChain?.input) continue;
    const send = ctx.createGain();
    send.gain.value = amount;
    chain.pan.connect(send);
    send.connect(returnChain.input);
    chain.sendGains ||= new Map();
    chain.sendGains.set(returnId, send);
  }
}

function connectBusRouting(tracks, busNodes, masterInput) {
  for (const bus of (tracks || []).filter((track) => track.kind === "bus")) {
    const chain = busNodes.get(bus.id);
    if (!chain?.latencyCompensation) continue;
    const parent = bus.busId ? busNodes.get(bus.busId) : null;
    chain.latencyCompensation.disconnect();
    chain.latencyCompensation.connect(parent?.input || masterInput);
  }
}

function preRenderedTrackOverride(track) {
  return {
    ...track,
    effects: [],
    volume: 1,
    automation: {
      ...(track.automation || {}),
      volume: [],
      plugins: {},
    },
  };
}

function isRoutedThroughBus(track, targetBusIds, tracks) {
  if (!targetBusIds?.size) return false;
  const byId = new Map((tracks || []).map((item) => [item.id, item]));
  const visited = new Set();
  let nextId = track.busId;
  while (nextId && !visited.has(nextId)) {
    if (targetBusIds.has(nextId)) return true;
    visited.add(nextId);
    nextId = byId.get(nextId)?.busId || null;
  }
  return false;
}

function isRoutedThroughMutedBus(track, tracks) {
  const byId = new Map((tracks || []).map((item) => [item.id, item]));
  const visited = new Set();
  let nextId = track?.busId || null;
  while (nextId && !visited.has(nextId)) {
    visited.add(nextId);
    const bus = byId.get(nextId);
    if (!bus || bus.kind !== "bus") return false;
    if (bus.mute || !isBusAudible(bus, tracks)) return true;
    nextId = bus.busId || null;
  }
  return false;
}

function sortNativeBusesInnerFirst(tracks, nativeBuses) {
  const byId = new Map((tracks || []).filter((track) => track.kind === "bus").map((track) => [track.id, track]));
  const depthFor = (track) => {
    let depth = 0;
    let current = track;
    const visited = new Set([track.id]);
    while (current?.busId && !visited.has(current.busId)) {
      visited.add(current.busId);
      current = byId.get(current.busId);
      if (current) depth++;
    }
    return depth;
  };
  return [...(nativeBuses || [])].sort((left, right) => depthFor(right) - depthFor(left));
}

function usesNativePluginSidechain(track) {
  if (track?.kind !== "audio" || !track.sidechain?.enabled || track.sidechain?.mode !== "plugin-aux") return false;
  const nativeEffects = getUnsupportedRealtimeEffects(track.effects);
  return nativeEffects.length > 0 && nativeEffects.every((effect) => {
    const normalized = normalizeEffectInstance(effect);
    return ["native:vst3", "native:clap"].includes(normalized.provider)
      && normalized.sidechainCapability?.renderReady === true;
  });
}

function usesNativeAUSidechain(track) {
  if (track?.kind !== "audio" || !track.sidechain?.enabled || track.sidechain?.mode !== "plugin-aux") return false;
  const nativeEffects = getUnsupportedRealtimeEffects(track.effects);
  const configuredTargetId = String(track.sidechain?.targetEffectId || "");
  return nativeEffects.some((effect) => {
    const normalized = normalizeEffectInstance(effect);
    if (normalized.provider !== "native:au" || normalized.sidechainCapability?.renderReady !== true) return false;
    return !configuredTargetId || normalized.id === configuredTargetId;
  });
}

function scheduleOfflineSidechains(engine, ctx, tracks, chains, sourceBuffers = new Map()) {
  const frameSize = 128;
  const frameCount = Math.ceil((ctx.length || 0) / frameSize);
  const sourceCache = new Map();
  for (const target of tracks) {
    if (usesNativePluginSidechain(target) || usesNativeAUSidechain(target)) continue;
    const sidechain = target.sidechain;
    const chain = chains.get(target.id);
    const sourceEntries = normalizeSidechainSources(sidechain);
    if (!sidechain?.enabled || !sourceEntries.length || !chain?.sidechainGain) continue;
    const levels = new Float32Array(frameCount);
    for (const sourceEntry of sourceEntries) {
      const source = tracks.find((item) => item.id === sourceEntry.trackId);
      if (!source) continue;
      const cacheKey = `${source.id}:${sidechain.sourceMode || "post-fader"}:${sidechainEqKey(sidechain.eq)}`;
      if (!sourceCache.has(cacheKey)) {
        sourceCache.set(cacheKey, buildSidechainSourceLevels({
          source,
          tracks,
          sourceBuffers,
          frameCount,
          frameSize,
          sampleRate: ctx.sampleRate,
          bpm: engine.store.project.bpm,
          sourceMode: sidechain.sourceMode,
          sidechainEq: sidechain.eq,
          cache: sourceCache,
        }));
      }
      const sourceLevels = sourceCache.get(cacheKey);
      const weight = Math.max(0, Math.min(1, Number(sourceEntry.weight) || 0));
      for (let index = 0; index < levels.length; index++) levels[index] = Math.min(1, Math.hypot(levels[index], sourceLevels[index] * weight));
    }
    const gains = calculateSidechainEnvelope(levels, ctx.sampleRate, {
      amount: sidechain.amount,
      attack: sidechain.attack,
      release: sidechain.release,
      frameSize,
    });
    const param = chain.sidechainGain.gain;
    param.cancelScheduledValues(0);
    param.setValueAtTime(1, 0);
    for (let index = 0; index < gains.length; index++) {
      const time = Math.max(0, (index + 1) * frameSize / ctx.sampleRate);
      param.linearRampToValueAtTime(gains[index], time);
    }
  }
}

export function calculateSidechainEnvelope(levels = [], sampleRate = 44100, {
  amount = 0.55,
  attack = 0.01,
  release = 0.18,
  frameSize = 128,
} = {}) {
  const output = new Float32Array(levels.length);
  let current = 1;
  const deltaSec = Math.max(1 / sampleRate, frameSize / sampleRate);
  for (let index = 0; index < levels.length; index++) {
    const target = calculateSidechainGain(levels[index], amount);
    const time = target < current
      ? normalizeSidechainTime(attack, 0.01, 0.001, 1)
      : normalizeSidechainTime(release, 0.18, 0.01, 2);
    current += (target - current) * (1 - Math.exp(-deltaSec / time));
    output[index] = current;
  }
  return output;
}

export function advanceSidechainEnvelope(current = 1, target = 1, deltaSec = 1 / 60, attack = 0.01, release = 0.18) {
  const previous = Math.max(0.1, Math.min(1, Number(current) || 1));
  const next = Math.max(0.1, Math.min(1, Number(target) || 1));
  const time = next < previous
    ? normalizeSidechainTime(attack, 0.01, 0.001, 1)
    : normalizeSidechainTime(release, 0.18, 0.01, 2);
  const delta = Math.max(1 / 44100, Number(deltaSec) || 1 / 60);
  return previous + (next - previous) * (1 - Math.exp(-delta / time));
}

export function buildSidechainSourceLevels({
  source,
  tracks = [],
  sourceBuffers = new Map(),
  frameCount = 0,
  frameSize = 128,
  sampleRate = 44100,
  bpm = 120,
  sourceMode = "post-fader",
  sidechainEq = {},
  cache = new Map(),
} = {}) {
  if (!source || !frameCount) return new Float32Array(frameCount);
  const cacheKey = `${source.id}:${sourceMode}:${sidechainEqKey(sidechainEq)}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const levels = new Float32Array(frameCount);
  if (source.kind === "bus") {
    for (const child of tracks.filter((track) => track.busId === source.id)) {
      const childLevels = buildSidechainSourceLevels({
        source: child,
        tracks,
        sourceBuffers,
        frameCount,
        frameSize,
        sampleRate,
        bpm,
        sourceMode,
        sidechainEq,
        cache,
      });
      for (let index = 0; index < levels.length; index++) {
        levels[index] = Math.min(1, Math.hypot(levels[index], childLevels[index]));
      }
    }
    if (sourceMode !== "pre-fader") applySidechainFader(levels, source);
  } else if (source.kind === "midi") {
    for (const note of source.midiNotes || []) {
      const start = Math.max(0, Math.floor((Number(note.startBeat) || 0) * 60 / Math.max(1, bpm) * sampleRate / frameSize));
      const duration = Math.max(1, Math.ceil((Number(note.durationBeats) || 0.5) * 60 / Math.max(1, bpm) * sampleRate / frameSize));
      const pitchHz = 440 * Math.pow(2, (Math.round(Number(note.pitch) || 60) - 69) / 12);
      const eqGain = sidechainEqGainForFrequency(pitchHz, sidechainEq);
      const level = Math.max(0, Math.min(1, Number(note.velocity) || 0.85)) * 0.18 * eqGain;
      for (let index = start; index < Math.min(levels.length, start + duration); index++) {
        levels[index] = Math.max(levels[index], level);
      }
    }
    if (sourceMode !== "pre-fader") applySidechainFader(levels, source);
  } else {
    for (const clip of sourceBuffers.get(source.id) || []) {
      addClipRmsToSidechainLevels(levels, clip, frameSize, sampleRate, sidechainEq);
    }
    if (sourceMode !== "pre-fader") applySidechainFader(levels, source);
  }
  cache.set(cacheKey, levels);
  return levels;
}

function sidechainEqKey(eq = {}) {
  return `${Boolean(eq?.enabled) ? 1 : 0}:${Math.round(Number(eq?.lowCutHz) || 20)}:${Math.round(Number(eq?.highCutHz) || 20000)}`;
}

function sidechainEqGainForFrequency(frequency, eq = {}) {
  if (!eq?.enabled) return 1;
  const low = Math.max(20, Number(eq.lowCutHz) || 20);
  const high = Math.max(low + 10, Number(eq.highCutHz) || 20000);
  return frequency >= low && frequency <= high ? 1 : 0;
}

function addClipRmsToSidechainLevels(levels, clip, frameSize, sampleRate, sidechainEq = {}) {
  const buffer = clip.buffer;
  if (!buffer) return;
  const startSec = Math.max(0, Number(clip.startSec) || 0);
  const durationSec = Math.max(0, Number(clip.durationSec) || 0);
  const endSec = startSec + durationSec;
  const firstFrame = Math.max(0, Math.floor(startSec * sampleRate / frameSize));
  const lastFrame = Math.min(levels.length - 1, Math.ceil(endSec * sampleRate / frameSize));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  for (let frame = firstFrame; frame <= lastFrame; frame++) {
    const frameStart = frame * frameSize / sampleRate;
    const frameEnd = (frame + 1) * frameSize / sampleRate;
    const overlapStart = Math.max(startSec, frameStart);
    const overlapEnd = Math.min(endSec, frameEnd);
    if (overlapEnd <= overlapStart) continue;
    const firstSample = Math.max(0, Math.floor((Number(clip.offsetSec) || 0) * sampleRate + (overlapStart - startSec) * sampleRate));
    const lastSample = Math.min(buffer.length, Math.ceil((Number(clip.offsetSec) || 0) * sampleRate + (overlapEnd - startSec) * sampleRate));
    const rms = calculateSidechainFrameRms(channels, firstSample, lastSample, sampleRate, sidechainEq);
    levels[frame] = Math.min(1, Math.hypot(levels[frame], rms));
  }
}

function calculateSidechainFrameRms(channels, firstSample, lastSample, sampleRate, eq = {}) {
  let sum = 0;
  let count = 0;
  let previousInput = 0;
  let highPassed = 0;
  let lowPassed = 0;
  const enabled = Boolean(eq?.enabled);
  const lowCut = Math.max(20, Number(eq?.lowCutHz) || 20);
  const highCut = Math.max(lowCut + 10, Number(eq?.highCutHz) || 20000);
  const dt = 1 / Math.max(1, sampleRate);
  const highPassAlpha = (1 / (2 * Math.PI * lowCut)) / ((1 / (2 * Math.PI * lowCut)) + dt);
  const lowPassAlpha = (1 / (2 * Math.PI * highCut)) / ((1 / (2 * Math.PI * highCut)) + dt);
  for (let sample = firstSample; sample < lastSample; sample++) {
    let mono = 0;
    for (const channel of channels) mono += Number(channel[sample]) || 0;
    mono /= Math.max(1, channels.length);
    if (enabled) {
      highPassed = highPassAlpha * (highPassed + mono - previousInput);
      previousInput = mono;
      lowPassed += lowPassAlpha * (highPassed - lowPassed);
      mono = lowPassed;
    }
    sum += mono * mono;
    count++;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function applySidechainFader(levels, track) {
  const fader = track.mute ? 0 : Math.max(0, Math.min(1, Number(track.volume) || 0));
  for (let index = 0; index < levels.length; index++) levels[index] = Math.min(1, levels[index] * fader);
}

function midiEventChannel(event, track) {
  const fallback = Math.max(0, Math.min(15, Math.round(Number(track?.midiChannel) || 0)));
  return Math.max(0, Math.min(15, Math.round(Number(event?.channel ?? fallback) || 0)));
}

function midiNoteChannel(note, track) {
  const fallback = Math.max(0, Math.min(15, Math.round(Number(track?.midiChannel) || 0)));
  return Math.max(0, Math.min(15, Math.round(Number(note?.channel ?? fallback) || 0)));
}

function sustainPedalEventsForNote(track, note) {
  const channel = midiNoteChannel(note, track);
  return getMidiEventsWithinRegions(track)
    .filter((event) => event?.type === "cc"
      && Number(event.controller) === 64
      && midiEventChannel(event, track) === channel)
    .map((event) => ({
      beat: Math.max(0, Number(event.beat) || 0),
      value: Math.max(0, Math.min(127, Math.round(Number(event.value) || 0))),
      channel,
    }))
    .sort((a, b) => a.beat - b.beat);
}

export function resolveMidiSustainWindow(track, note, project = {}) {
  const noteStartBeat = Math.max(0, Number(note?.startBeat) || 0);
  const keyEndBeat = noteStartBeat + Math.max(0.0625, Number(note?.durationBeats) || 0.25);
  const events = sustainPedalEventsForNote(track, note);
  let pedalDown = false;
  for (const event of events) {
    if (event.beat > keyEndBeat) break;
    pedalDown = event.value >= 64;
  }
  if (!pedalDown) {
    return {
      noteStartBeat,
      keyEndBeat,
      pedalHeldAtNoteOff: false,
      pedalReleaseBeat: keyEndBeat,
    };
  }

  const release = events.find((event) => event.beat > keyEndBeat && event.value < 64);
  const projectEndBeat = Math.max(keyEndBeat, Number(project?.timelineBeats) || keyEndBeat);
  return {
    noteStartBeat,
    keyEndBeat,
    pedalHeldAtNoteOff: true,
    pedalReleaseBeat: release ? release.beat : projectEndBeat,
  };
}

function builtinMidiSustainTiming(engine, track, note, pitch = 60) {
  const window = resolveMidiSustainWindow(track, note, engine.store.project);
  const keyEndSec = engine.timelineBeatToSec(window.keyEndBeat);
  const requestedReleaseSec = engine.timelineBeatToSec(window.pedalReleaseBeat);
  // Limit synthetic sustain to its natural decay rather than an unbounded held tone.
  const naturalTailSec = Math.max(1.6, Math.min(4.1, 3.45 - (pitch - 48) * 0.022));
  const pedalReleaseSec = window.pedalHeldAtNoteOff
    ? Math.min(requestedReleaseSec, keyEndSec + naturalTailSec)
    : keyEndSec;
  return { ...window, keyEndSec, pedalReleaseSec, naturalTailSec };
}

function normalizeMidiVelocityValue(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0.85;
  if (numeric > 1) return Math.max(0.01, Math.min(1, numeric / 127));
  return Math.max(0.01, Math.min(1, numeric));
}

async function scheduleMidiTrack(engine, track, chain, startTime, startBeat, ctx = engine.ctx) {
  if (["external-midi", "native-au-instrument"].includes(track.instrumentConfig?.type)) return;
  const notes = getPlayableMidiNotes(track, engine.store.project);
  if (track.instrumentConfig?.type === "builtin-drums") {
    const from = engine.timelineBeatToSec(startBeat);
    for (const note of notes) {
      const onset = engine.timelineBeatToSec(note.startBeat), offsetSec = Math.max(0, from - onset);
      const hit = scheduleDrumHit(ctx, chain.input, { pitch: note.pitch, velocity: normalizeMidiVelocityValue(note.velocity), time: startTime + Math.max(0, onset - from), offsetSec });
      if (hit && ctx === engine.ctx) engine.activeSources.push(hit);
    }
    return;
  }
  if (track.instrumentConfig?.type === "builtin-piano") {
    const piano = await createPiano(ctx, chain.input);
    if (ctx === engine.ctx) engine.activeSources.push({ stop() { piano.dispose(); }, disconnect() {} });
    for (const note of notes) {
      const window = resolveMidiSustainWindow(track, note, engine.store.project);
      const end = engine.timelineBeatToSec(window.pedalReleaseBeat);
      const from = engine.timelineBeatToSec(startBeat);
      const noteStart = engine.timelineBeatToSec(note.startBeat);
      if (end <= from) continue;
      const voice = noteStart < from ? await createPianoSeekVoice(ctx, chain.input, note.pitch, from - noteStart) : piano;
      if (!voice) continue;
      if (voice !== piano && ctx === engine.ctx) engine.activeSources.push({ stop() { voice.dispose(); }, disconnect() {} });
      voice.start({ note: note.pitch, velocity: Math.round(normalizeMidiVelocityValue(note.velocity) * 127),
        time: startTime + Math.max(0, noteStart - from), duration: end - Math.max(from, noteStart), stopId: note.id });
    }
    return;
  }

  for (const note of notes) {
    const noteStartSec = engine.timelineBeatToSec(Number(note.startBeat) || 0);
    const pitch = Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60)));
    const sustain = builtinMidiSustainTiming(engine, track, note, pitch);
    const keyEndSec = sustain.keyEndSec;
    const pedalReleaseSec = sustain.pedalReleaseSec;
    const playheadSec = engine.timelineBeatToSec(startBeat);
    const normalReleaseSec = 0.075;
    const pedalDamperReleaseSec = 0.14;
    const audibleEndSec = sustain.pedalHeldAtNoteOff
      ? pedalReleaseSec + pedalDamperReleaseSec
      : keyEndSec + normalReleaseSec;
    if (playheadSec >= audibleEndSec) continue;

    const scheduleTimelineSec = Math.max(playheadSec, noteStartSec);
    const when = startTime + Math.max(0, noteStartSec - playheadSec);
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    const velocity = normalizeMidiVelocityValue(note.velocity);
    const peakGain = Math.max(0.002, velocity * 0.18);
    const attack = 0.012;
    const waveform = track.instrumentConfig?.type === "builtin-synth"
      ? track.instrumentConfig.waveform
      : "triangle";
    oscillator.type = ["sine", "triangle", "square", "sawtooth"].includes(waveform)
      ? waveform
      : "triangle";
    oscillator.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12);

    // 从工程中间开始播放时，也要恢复“当前应有的”延音响度，而不是只认原 Note 时值。
    let initialGain = peakGain;
    if (scheduleTimelineSec >= keyEndSec && sustain.pedalHeldAtNoteOff) {
      const pedalElapsed = Math.max(0, scheduleTimelineSec - keyEndSec);
      const decayTau = Math.max(0.82, Math.min(1.75, 1.48 - (pitch - 60) * 0.012));
      initialGain = Math.max(
        0.00015,
        peakGain * 0.72 * Math.exp(-pedalElapsed / decayTau),
      );
    }

    envelope.gain.cancelScheduledValues(when);
    if (scheduleTimelineSec <= noteStartSec + 1e-6) {
      envelope.gain.setValueAtTime(0.0001, when);
      envelope.gain.linearRampToValueAtTime(peakGain, when + attack);
    } else {
      envelope.gain.setValueAtTime(Math.max(0.00015, initialGain), when);
    }

    if (scheduleTimelineSec < keyEndSec) {
      const keyEndWhen = when + (keyEndSec - scheduleTimelineSec);
      envelope.gain.setValueAtTime(peakGain, Math.max(when + attack, keyEndWhen));
      if (sustain.pedalHeldAtNoteOff && pedalReleaseSec > keyEndSec + 1e-5) {
        const pedalHoldSec = pedalReleaseSec - keyEndSec;
        const decayTau = Math.max(0.82, Math.min(1.75, 1.48 - (pitch - 60) * 0.012));
        const tailGain = Math.max(
          0.00015,
          peakGain * 0.72 * Math.exp(-pedalHoldSec / decayTau),
        );
        const pedalReleaseWhen = keyEndWhen + pedalHoldSec;
        envelope.gain.exponentialRampToValueAtTime(tailGain, pedalReleaseWhen);
        envelope.gain.exponentialRampToValueAtTime(0.0001, pedalReleaseWhen + pedalDamperReleaseSec);
      } else {
        envelope.gain.linearRampToValueAtTime(0.0001, keyEndWhen + normalReleaseSec);
      }
    } else if (sustain.pedalHeldAtNoteOff && scheduleTimelineSec < pedalReleaseSec) {
      const remainingPedalSec = pedalReleaseSec - scheduleTimelineSec;
      const decayTau = Math.max(0.82, Math.min(1.75, 1.48 - (pitch - 60) * 0.012));
      const tailGain = Math.max(
        0.00015,
        initialGain * 0.72 * Math.exp(-remainingPedalSec / decayTau),
      );
      const pedalReleaseWhen = when + remainingPedalSec;
      envelope.gain.exponentialRampToValueAtTime(tailGain, pedalReleaseWhen);
      envelope.gain.exponentialRampToValueAtTime(0.0001, pedalReleaseWhen + pedalDamperReleaseSec);
    } else {
      envelope.gain.linearRampToValueAtTime(0.0001, when + 0.04);
    }

    oscillator.connect(envelope);
    envelope.connect(chain.input);
    oscillator.start(when);
    oscillator.stop(when + Math.max(0.05, audibleEndSec - scheduleTimelineSec) + 0.02);
    engine.activeSources.push(oscillator);
  }
}

function scheduleMidiOutputTrack(engine, track, startBeat) {
  const adapter = engine.midiOutputAdapter;
  if (!adapter) return;
  const events = buildMidiOutputEvents({
    notes: getPlayableMidiNotes(track, engine.store.project),
    events: getMidiEventsWithinRegions(track),
    startBeat,
    bpm: engine.store.project.bpm,
    tempoMap: engine.store.project.tempoMap,
    channel: track.midiChannel,
    program: track.midiProgram,
    bankMsb: track.midiBankMsb,
    bankLsb: track.midiBankLsb,
  });
  const sync = normalizeMidiSync(engine.store.project.midiSync);
  for (const event of events) {
    const timer = setTimeout(() => {
      if (event.type === "on") adapter.sendNoteOn(event.pitch, event.velocity, event.channel);
      else if (event.type === "off") adapter.sendNoteOff(event.pitch, event.channel);
      else adapter.send(event.data);
    }, applyMidiOutputTiming(event.delayMs, sync));
    engine.midiOutputTimers.push(timer);
  }
}

function scheduleMidiClock(engine, startBeat) {
  const adapter = engine.midiOutputAdapter;
  const sync = normalizeMidiSync(engine.store.project.midiSync);
  if (!adapter?.selectedOutput?.() || !sync.clockEnabled) return;
  const loop = engine.store.project.loop;
  const endBeat = loop?.enabled ? Number(loop.endBeat) || 16 : Number(engine.store.project.timelineBeats) || 64;
  const events = buildMidiClockEvents({
    startBeat,
    endBeat: Math.max(startBeat, endBeat),
    bpm: engine.store.project.bpm,
    tempoMap: engine.store.project.tempoMap,
    startDelayMs: sync.startDelayMs,
    outputLatencyMs: sync.outputLatencyMs,
  });
  for (const event of events) {
    const timer = setTimeout(() => adapter.send(event.data), event.timeMs);
    engine.midiClockTimers.push(timer);
  }
}

export function buildMidiOutputEvents({
  notes = [],
  events: midiEvents = [],
  startBeat = 0,
  bpm = 120,
  tempoMap = null,
  channel = 0,
  program = null,
  bankMsb = null,
  bankLsb = null,
} = {}) {
  const safeBpm = Math.max(1, Number(bpm) || 120);
  const safeStart = Math.max(0, Number(startBeat) || 0);
  const safeChannel = Math.max(0, Math.min(15, Math.round(Number(channel) || 0)));
  const events = [];
  const pushRawEvent = (data, beat, order = 1) => {
    if (!Array.isArray(data) || beat < safeStart) return;
    events.push({
      type: "raw",
      data,
      delayMs: Math.max(0, beatRangeToSeconds(safeStart, beat, tempoMap, safeBpm) * 1000),
      order,
    });
  };
  const previousPedals = new Map();
  for (const event of [...(Array.isArray(midiEvents) ? midiEvents : [])].sort((a, b) => Number(a.beat) - Number(b.beat))) {
    if (event.type !== "cc" || Number(event.controller) !== 64 || Number(event.beat) >= safeStart) continue;
    const eventChannel = Math.max(0, Math.min(15, Math.round(Number(event.channel ?? safeChannel) || 0)));
    previousPedals.set(eventChannel, Math.max(0, Math.min(127, Math.round(Number(event.value) || 0))));
  }
  for (const [eventChannel, value] of previousPedals) pushRawEvent([0xb0 | eventChannel, 64, value], safeStart, 0);
  if (bankMsb !== null && bankMsb !== "" && Number.isFinite(Number(bankMsb))) pushRawEvent([0xb0 | safeChannel, 0, Math.max(0, Math.min(127, Math.round(Number(bankMsb))))], safeStart, 0);
  if (bankLsb !== null && bankLsb !== "" && Number.isFinite(Number(bankLsb))) pushRawEvent([0xb0 | safeChannel, 32, Math.max(0, Math.min(127, Math.round(Number(bankLsb))))], safeStart, 0);
  if (program !== null && program !== "" && Number.isFinite(Number(program))) pushRawEvent([0xc0 | safeChannel, Math.max(0, Math.min(127, Math.round(Number(program))))], safeStart, 0);
  for (const event of Array.isArray(midiEvents) ? midiEvents : []) {
    const beat = Number(event?.beat) || 0;
    const eventChannel = Math.max(0, Math.min(15, Math.round(Number(event?.channel ?? safeChannel) || 0)));
    const value = Math.max(0, Math.min(127, Math.round(Number(event?.value) || 0)));
    let data = null;
    if (event?.type === "cc") data = [0xb0 | eventChannel, Math.max(0, Math.min(127, Math.round(Number(event.controller) || 0))), value];
    if (event?.type === "program-change") data = [0xc0 | eventChannel, value];
    if (event?.type === "channel-pressure") data = [0xd0 | eventChannel, value];
    if (event?.type === "poly-aftertouch") data = [0xa0 | eventChannel, Math.max(0, Math.min(127, Math.round(Number(event.pitch) || 60))), value];
    if (event?.type === "pitch-bend") {
      const bend = Math.max(0, Math.min(16383, Math.round(Number(event.value) || 0) + 8192));
      data = [0xe0 | eventChannel, bend & 0x7f, (bend >> 7) & 0x7f];
    }
    if (data) pushRawEvent(data, beat, 1);
  }
  for (const note of Array.isArray(notes) ? notes : []) {
    const noteStart = Math.max(0, Number(note.startBeat) || 0);
    const duration = Math.max(0.0625, Number(note.durationBeats) || 0.25);
    const noteEnd = noteStart + duration;
    const offset = noteStart - safeStart;
    if (offset + duration <= 0) continue;
    events.push({
      type: "on",
      pitch: Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60))),
      velocity: Math.max(0.02, Math.min(1, Number(note.velocity) || 0.85)),
      channel: Math.max(0, Math.min(15, Math.round(Number(note.channel ?? safeChannel) || 0))),
      delayMs: Math.max(0, beatRangeToSeconds(safeStart, noteStart, tempoMap, safeBpm) * 1000),
      order: 2,
    });
    events.push({
      type: "off",
      pitch: Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60))),
      channel: Math.max(0, Math.min(15, Math.round(Number(note.channel ?? safeChannel) || 0))),
      delayMs: Math.max(0, beatRangeToSeconds(safeStart, noteEnd, tempoMap, safeBpm) * 1000),
      order: 1,
    });
  }
  return events.sort((a, b) => a.delayMs - b.delayMs || (a.order ?? (a.type === "off" ? 1 : 2)) - (b.order ?? (b.type === "off" ? 1 : 2)));
}

export function getPlayableMidiNotes(track, project = {}) {
  const notes = getMidiNotesWithinRegions(track);
  const takes = Array.isArray(track?.takes) ? track.takes : [];
  const muted = new Set(takes.filter((take) => take.muted || take.hidden).map((take) => take.id));
  const unmutedNotes = notes.filter((note) => !note.takeId || !muted.has(note.takeId));
  if (track?.takeMode !== "replace" && track?.takeMode !== "loop") return unmutedNotes;
  const selectedId = track.selectedTakeId || takes.find((take) => !take.muted)?.id;
  if (!selectedId) return unmutedNotes;
  const selected = unmutedNotes.filter((note) => !note.takeId || note.takeId === selectedId);
  if (track.takeMode !== "loop") return selected;
  const take = takes.find((item) => item.id === selectedId);
  const length = Math.max(0, (take?.endBeat || 0) - (take?.startBeat || 0));
  if (!length) return selected;
  const maxBeat = Math.max(length, Number(project.timelineBeats) || 64);
  const repeated = [];
  for (let cycle = 0; cycle * length < maxBeat; cycle++) {
    const shift = cycle * length;
    for (const note of selected) {
      const startBeat = (Number(note.startBeat) || 0) + shift;
      if (startBeat >= maxBeat) continue;
      repeated.push({ ...note, startBeat });
    }
  }
  return repeated;
}

async function decodeBlobInContext(ctx, blob) {
  return ctx.decodeAudioData(await blob.arrayBuffer());
}

function copyBufferToContext(ctx, source) {
  const buffer = ctx.createBuffer(
    source.numberOfChannels,
    source.length,
    source.sampleRate,
  );
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    buffer.copyToChannel(source.getChannelData(channel), channel);
  }
  return buffer;
}

function scheduleAutomationParam({ param, points = [], fallback, engine, startTime, startBeat }) {
  const sorted = (Array.isArray(points) ? points : [])
    .filter((point) => Number.isFinite(point.beat) && Number.isFinite(point.value))
    .sort((a, b) => a.beat - b.beat);
  param.cancelScheduledValues(startTime);
  if (!sorted.length) {
    param.setValueAtTime(fallback, startTime);
    return;
  }

  const startValue = automationValueAtBeat(sorted, startBeat, fallback);
  param.setValueAtTime(startValue, startTime);
  for (const point of sorted) {
    if (point.beat < startBeat) continue;
    const time = startTime + engine.beatRangeToSec(startBeat, point.beat);
    param.linearRampToValueAtTime(point.value, time);
  }
}

function automationValueAtBeat(points, beat, fallback) {
  if (!points.length || beat <= points[0].beat) return points[0]?.value ?? fallback;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const next = points[i];
    if (beat <= next.beat) {
      const span = Math.max(0.0001, next.beat - prev.beat);
      const ratio = (beat - prev.beat) / span;
      return prev.value + (next.value - prev.value) * ratio;
    }
  }
  return points[points.length - 1].value;
}

export function automationValueForPoints(points = [], beat, fallback) {
  const sorted = (Array.isArray(points) ? points : [])
    .filter((point) => Number.isFinite(point.beat) && Number.isFinite(point.value))
    .sort((a, b) => a.beat - b.beat);
  return automationValueAtBeat(sorted, beat, fallback);
}

function isTrackAudible(track, tracks) {
  if (track.kind === "bus") return !track.mute;
  const anySoloTrack = tracks.some((t) => t.kind !== "bus" && t.solo);
  const soloBusIds = new Set(tracks.filter((t) => t.kind === "bus" && t.solo).map((t) => t.id));
  if (anySoloTrack || soloBusIds.size) {
    return !track.mute && (Boolean(track.solo) || soloBusIds.has(track.busId));
  }
  return !track.mute;
}

function isBusAudible(bus, tracks) {
  if (bus.mute) return false;
  const anySoloTrack = tracks.some((track) => track.kind !== "bus" && track.solo);
  const anySoloBus = tracks.some((track) => track.kind === "bus" && track.solo);
  if (!anySoloTrack && !anySoloBus) return true;
  return Boolean(bus.solo) || tracks.some((track) => track.kind !== "bus" && track.solo && track.busId === bus.id);
}

export function estimateProjectEffectTailSec(project = {}) {
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  const returns = Array.isArray(project.returns) ? project.returns : [];
  const audibleTrackEffects = tracks
    .filter((track) => track.kind === "bus" ? !track.mute : isTrackAudible(track, tracks))
    .flatMap((track) => track.effects || []);
  const returnEffects = returns
    .filter((track) => !track.mute)
    .flatMap((track) => track.effects || []);
  return estimateEffectTailSec([...audibleTrackEffects, ...returnEffects]);
}

function estimateEffectTailSec(effects = []) {
  let tail = 0;
  for (const fx of effects) {
    const normalized = normalizeEffectInstance(fx);
    if (normalized.bypass) continue;
    if (normalized.pluginId === "builtin:reverb") {
      tail = Math.max(tail, Number(normalized.params?.seconds) || 1.8);
    }
    if (normalized.pluginId === "builtin:delay") {
      tail = Math.max(tail, 1.2);
    }
  }
  return Math.min(6, tail);
}

function bufferToWavBlob(buffer) {
  const numChan = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const samples = buffer.length;
  const dataLength = samples * numChan * 2;
  const ab = new ArrayBuffer(44 + dataLength);
  const view = new DataView(ab);
  writeStr(view, 0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeStr(view, 8, "WAVE");
  writeStr(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChan, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChan * 2, true);
  view.setUint16(32, numChan * 2, true);
  view.setUint16(34, 16, true);
  writeStr(view, 36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  const chans = [];
  for (let c = 0; c < numChan; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < samples; i++) {
    for (let c = 0; c < numChan; c++) {
      let s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: "audio/wav" });
}

function writeStr(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}
