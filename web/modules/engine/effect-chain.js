import { connectBuiltinEffect, getEffectDefinition, normalizeEffectInstance } from "../plugins/catalog.js";

function builtinEffects(track) {
  return (track.effects || []).map(normalizeEffectInstance)
    .filter(effect => !effect.bypass && effect.provider === "builtin" && effect.audioReady !== false)
    .map(effect => ({
      ...effect,
      params: Object.fromEntries((getEffectDefinition(effect.pluginId)?.params || []).map(spec => {
        const value = Number(effect.params?.[spec.id]);
        return [spec.id, Math.max(spec.min, Math.min(spec.max, Number.isFinite(value) ? value : spec.value))];
      })),
    }));
}

const topologyKey = effects => JSON.stringify(effects.map(effect => [effect.id, effect.pluginId]));
const automationKey = track => JSON.stringify(track.automation?.plugins || {});

function rebuild(state, effects) {
  state.input.disconnect();
  for (const node of state.nodes) node.disconnect();
  state.nodes.length = 0;
  state.params.clear(); state.updates.clear();
  let node = state.input;
  for (const effect of effects) {
    const connected = connectBuiltinEffect(state.ctx, node, effect);
    node = connected.output;
    state.nodes.push(...connected.nodes);
    state.params.set(effect.id, connected.params || {});
    if (connected.update) state.updates.set(effect.id, connected.update);
  }
  node.connect(state.output);
  state.key = topologyKey(effects);
  state.effects = effects;
}

export function createTrackEffectChain(ctx, input, output, track, enabled = true) {
  const state = { ctx, input, output, enabled, nodes: [], params: new Map(), updates: new Map(), automationKey: automationKey(track) };
  rebuild(state, enabled ? builtinEffects(track) : []);
  return { effectState: state, fxNodes: state.nodes, fxParams: state.params };
}

export function syncTrackEffectChain(engine, track, chain, rescheduleAutomation) {
  const state = chain.effectState;
  if (!state?.enabled || chain.preRendered || chain.effectsRendered) return;
  const effects = builtinEffects(track), nextAutomation = automationKey(track);
  if (state.key !== topologyKey(effects)) {
    rebuild(state, effects);
    rescheduleAutomation();
  } else if (state.automationKey !== nextAutomation) {
    rescheduleAutomation();
  } else {
    for (const [index, effect] of effects.entries()) {
      const previous = state.effects[index];
      for (const [paramId, param] of Object.entries(state.params.get(effect.id) || {})) {
        if (effect.params[paramId] === previous.params[paramId] || track.automation?.plugins?.[effect.id]?.[paramId]?.length) continue;
        engine.rampRealtimeParam(param, effect.params[paramId]);
      }
    }
  }
  for (const [index, effect] of effects.entries()) {
    const previous = state.effects[index];
    if (effect.pluginId === "builtin:reverb" && (effect.params.seconds !== previous?.params.seconds || effect.params.decay !== previous?.params.decay)) {
      state.updates.get(effect.id)?.(effect.params);
    }
  }
  state.effects = effects;
  state.automationKey = nextAutomation;
}
