const FRAME_HEADER_BYTES = 8;

export class RealtimeAUFrameBridge {
  constructor(ctx, options = {}) {
    this.ctx = ctx;
    this.plugin = options.plugin || null;
    this.instrument = options.instrument || null;
    this.midiEvents = Array.isArray(options.midiEvents) ? options.midiEvents : [];
    const configuredPlugins = Array.isArray(options.plugins) && options.plugins.length
      ? options.plugins
      : (this.plugin ? [this.plugin] : []);
    this.plugins = configuredPlugins.map((plugin, index) => ({
      ...plugin,
      effectId: plugin?.effectId || plugin?.id || plugin?.pluginId || `browser-au-${index + 1}`,
    }));
    this.channels = Math.max(1, Math.min(2, Number(options.channels) || 2));
    const requestedInputCount = Number(options.inputCount);
    this.inputCount = Number.isFinite(requestedInputCount)
      ? Math.max(0, Math.min(2, Math.round(requestedInputCount)))
      : (options.sidechainInput ? 2 : 1);
    this.sidechainTargetEffectId = String(options.sidechainTargetEffectId || "");
    this.blockFrames = Math.max(32, Math.min(2048, Number(options.blockFrames) || 128));
    this.port = Number(options.port) || 8805;
    this.url = options.url || `ws://${location.hostname || "127.0.0.1"}:${this.port}`;
    this.maxInFlight = Math.max(2, Number(options.maxInFlight) || 24);
    this.maxQueued = Math.max(this.maxInFlight, Math.min(32, Number(options.maxQueued) || this.maxInFlight * 2));
    this.minOutputBlocks = Math.max(2, Math.min(32, Number(options.minOutputBlocks) || 4));
    this.maxOutputBlocks = Math.max(this.minOutputBlocks + 4, Math.min(96, Number(options.maxOutputBlocks) || 24));
    this.startSuspended = options.startSuspended === true;
    this.activated = !this.startSuspended;
    this.maxReconnectAttempts = Math.max(0, Number(options.maxReconnectAttempts) || 4);
    this.reconnectBaseDelayMs = Math.max(50, Number(options.reconnectBaseDelayMs) || 250);
    this.onState = typeof options.onState === "function" ? options.onState : () => {};
    this.onInputBlock = typeof options.onInputBlock === "function" ? options.onInputBlock : () => {};
    this.onOutputBlock = typeof options.onOutputBlock === "function" ? options.onOutputBlock : () => {};
    this.socket = null;
    this.node = null;
    this.queue = [];
    this.inFlight = 0;
    this.sequence = 0;
    this.inputBlocks = 0;
    this.outputBlocks = 0;
    this.droppedBlocks = 0;
    this.underrunFrames = 0;
    this.protocolErrors = 0;
    this.lastError = "";
    this.state = "idle";
    this._startPromise = null;
    this._stopPromise = null;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
    this._reconnects = 0;
    this._manualStop = false;
    this._sessionRequest = null;
    this._lastDisconnectAt = "";
    this._lastReconnectAt = "";
    this.nativeSessionId = "";
    this.nativeRouteSessionId = "";
    this.nativeRouteGeneration = 0;
    this.nativePersistentSessions = false;
    this.nativeProcesses = [];
    this.nativeLatencySamples = 0;
  }

  async start() {
    if (this.state === "running") return this;
    if (this._startPromise) return this._startPromise;
    this._manualStop = false;
    this._reconnectAttempts = 0;
    this._startPromise = this._start().finally(() => {
      this._startPromise = null;
    });
    return this._startPromise;
  }

  async _start() {
    this.lastError = "";
    this.activated = !this.startSuspended;
    this.setState("starting");
    try {
      await this.ctx.audioWorklet.addModule(new URL("./realtime-worklet.js", import.meta.url));
      const socket = await openSocket(this.url);
      this.socket = socket;
      this.bindSocket(socket);
      const request = {
        type: "start",
        sampleRate: this.ctx.sampleRate,
        channelCount: this.channels,
        blockFrames: this.blockFrames,
        inputCount: this.inputCount,
        sidechainInput: this.inputCount > 1,
        sidechainTargetEffectId: this.sidechainTargetEffectId,
        plugins: this.plugins,
        plugin: this.plugins[0] || this.plugin,
        ...(this.instrument ? { instrument: this.instrument, midiEvents: this.midiEvents } : {}),
      };
      this._sessionRequest = request;
      const ready = await sendJsonAndWait(socket, request, "ready");
      this.captureNativeState(ready.bridge);
      this.node = new AudioWorkletNode(this.ctx, "chatdaw-realtime-au-frame-bridge", {
        numberOfInputs: this.inputCount,
        numberOfOutputs: 1,
        outputChannelCount: [this.channels],
        processorOptions: {
          channels: this.channels,
          blockFrames: this.blockFrames,
          inputCount: this.inputCount,
          minOutputBlocks: this.minOutputBlocks,
          maxOutputBlocks: this.maxOutputBlocks,
          startSuspended: this.startSuspended,
        },
      });
      this.node.port.onmessage = (event) => this.handleWorkletMessage(event);
      this.setState("running", ready.bridge || {});
      return this;
    } catch (error) {
      const socket = this.socket;
      this.socket = null;
      this.node?.port.postMessage({ type: "reset" });
      this.disconnect();
      this.node = null;
      this.queue = [];
      this.inFlight = 0;
      this.lastError = error?.message || String(error);
      this.setState("failed", { lastError: this.lastError });
      if (socket?.readyState === WebSocket.OPEN) socket.close();
      throw error;
    }
  }

  bindSocket(socket) {
    socket.addEventListener("message", (event) => this.handleSocketMessage(event));
    socket.addEventListener("close", () => this.handleSocketClose(socket), { once: true });
  }

  handleSocketClose(socket) {
    if (socket !== this.socket) return;
    this.socket = null;
    this.droppedBlocks += this.inFlight;
    this.inFlight = 0;
    this._lastDisconnectAt = new Date().toISOString();
    this.node?.port.postMessage({ type: "reset" });
    if (this._manualStop || this.state === "stopping" || this.state === "idle" || this.state === "failed") return;
    this.setState("disconnected");
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this._manualStop || this._reconnectTimer || this.state === "failed") return;
    if (this._reconnectAttempts >= this.maxReconnectAttempts) {
      this.setState("failed", { reconnectAttempts: this._reconnectAttempts });
      return;
    }
    const attempt = this._reconnectAttempts + 1;
    const delayMs = Math.min(4_000, this.reconnectBaseDelayMs * (2 ** (attempt - 1)));
    this._reconnectAttempts = attempt;
    this.setState("reconnecting", { reconnectAttempts: attempt, reconnectDelayMs: delayMs });
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = null;
      void this.reconnect();
    }, delayMs);
  }

  async reconnect() {
    if (this._manualStop || !this._sessionRequest || this.socket) return;
    try {
      const socket = await openSocket(this.url);
      if (this._manualStop) {
        socket.close();
        return;
      }
      this.socket = socket;
      this.bindSocket(socket);
      const ready = await sendJsonAndWait(socket, this._sessionRequest, "ready");
      this.captureNativeState(ready.bridge);
      if (this._manualStop) {
        socket.close();
        return;
      }
      this._reconnects += 1;
      this._reconnectAttempts = 0;
      this._lastReconnectAt = new Date().toISOString();
      this.setState("running", { ...ready.bridge, reconnected: true });
      this.pump();
    } catch (error) {
      if (this.socket && this.socket.readyState !== WebSocket.OPEN) this.socket = null;
      this.setState("disconnected", { reconnectError: error?.message || String(error) });
      this.scheduleReconnect();
    }
  }

  connect(input, output, auxiliaryInput = null) {
    if (!this.node) throw new Error("实时原生插件帧桥尚未启动");
    input?.connect(this.node, 0, 0);
    if (this.inputCount > 1) auxiliaryInput?.connect(this.node, 0, 1);
    if (output) this.node.connect(output);
    return this.node;
  }

  activate() {
    if (!this.node || this.activated) return;
    this.activated = true;
    this.node.port.postMessage({ type: "activate" });
    this.onState(this.snapshot());
  }

  disconnect() {
    try { this.node?.disconnect(); } catch { /* already disconnected */ }
  }

  async setParams(params, effectId = "") {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("实时原生插件帧桥未连接");
    }
    return sendJsonAndWait(this.socket, {
      type: "params",
      params: params || {},
      ...(effectId ? { effectId } : {}),
    }, "state");
  }

  async stop(options = {}) {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = this._stop(options).finally(() => {
      this._stopPromise = null;
    });
    return this._stopPromise;
  }

  async _stop({ preserveSession = false } = {}) {
    this._manualStop = true;
    if (this._reconnectTimer) {
      window.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    const socket = this.socket;
    this.setState("stopping");
    if (socket?.readyState === WebSocket.OPEN) {
      try { await sendJsonAndWait(socket, { type: "stop", preserveSession: preserveSession === true }, "stopped"); } catch { /* close below */ }
      socket.close();
    }
    this.socket = null;
    this.queue = [];
    this.inFlight = 0;
    this.node?.port.postMessage({ type: "reset" });
    this.disconnect();
    this.node = null;
    this.setState("idle");
  }

  handleWorkletMessage(event) {
    const message = event.data || {};
    if (message.type === "input" && message.samples) {
      this.inputBlocks += 1;
      this.onInputBlock(this.inputBlocks);
      this.enqueue(message.samples, message.inputCount || this.inputCount);
    }
    if (message.type === "underrun") {
      this.underrunFrames = Number(message.frames) || this.underrunFrames;
      this.onState(this.snapshot());
    }
  }

  enqueue(samples, inputCount = this.inputCount) {
    const values = samples instanceof Float32Array ? samples : new Float32Array(samples);
    const expectedLength = this.blockFrames * this.channels * this.inputCount;
    if (Number(inputCount) !== this.inputCount) {
      this.failProtocol(new Error(`AudioWorklet 输入 Bus 数不匹配：收到 ${inputCount}，需要 ${this.inputCount}`));
      return;
    }
    if (values.length !== expectedLength) {
      this.failProtocol(new Error(`AudioWorklet Float32 block 长度不匹配：收到 ${values.length}，需要 ${expectedLength}`));
      return;
    }
    if (this.queue.length >= this.maxQueued) {
      this.queue.shift();
      this.droppedBlocks += 1;
    }
    this.queue.push(values);
    this.pump();
  }

  pump() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    while (this.queue.length && this.inFlight < this.maxInFlight) {
      const samples = this.queue.shift();
      this.socket.send(makeFrame(samples, this.blockFrames, this.channels, this.inputCount));
      this.inFlight += 1;
    }
  }

  handleSocketMessage(event) {
    if (typeof event.data === "string") return;
    let frame;
    try {
      frame = readFrame(event.data, this.channels, this.blockFrames);
    } catch (error) {
      this.failProtocol(error);
      return;
    }
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.outputBlocks += 1;
    this.onOutputBlock(frame.samples, this.outputBlocks);
    this.node?.port.postMessage({ type: "output", samples: frame.samples }, [frame.samples.buffer]);
    this.pump();
    this.onState(this.snapshot());
  }

  setState(state, bridge = {}) {
    this.state = state;
    this.onState({ ...this.snapshot(), ...bridge, state });
  }

  failProtocol(error) {
    this.protocolErrors += 1;
    this.lastError = error?.message || String(error);
    this.setState("failed", { protocolErrors: this.protocolErrors, lastError: this.lastError });
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.close();
  }

  captureNativeState(bridge = {}) {
    const processes = Array.isArray(bridge.nativeProcesses)
      ? bridge.nativeProcesses.map((process) => ({ ...process }))
      : [];
    this.nativeSessionId = String(processes[0]?.sessionId || bridge.nativeSessionId || "");
    this.nativeRouteSessionId = String(bridge.nativeRouteSessionId || bridge.nativeSessionId || "");
    this.nativeRouteGeneration = Number(bridge.nativeRouteGeneration) || 0;
    this.nativePersistentSessions = bridge.nativePersistentSessions === true;
    this.nativeProcesses = processes;
    this.nativeLatencySamples = Number(bridge.latencySamples) || 0;
  }

  snapshot() {
    return {
      state: this.state,
      inputBlocks: this.inputBlocks,
      outputBlocks: this.outputBlocks,
      inFlight: this.inFlight,
      queuedBlocks: this.queue.length,
      droppedBlocks: this.droppedBlocks,
      underrunFrames: this.underrunFrames,
      protocolErrors: this.protocolErrors,
      lastError: this.lastError,
      pluginCount: this.plugins.length + (this.instrument ? 1 : 0),
      effectIds: [
        ...(this.instrument ? [this.instrument.effectId || this.instrument.pluginId || this.instrument.id || "au-instrument"] : []),
        ...this.plugins.map((plugin, index) => plugin?.effectId || plugin?.pluginId || `browser-au-${index + 1}`),
      ],
      instrumentMode: Boolean(this.instrument),
      inputCount: this.inputCount,
      sidechainInput: this.inputCount > 1,
      sidechainTargetEffectId: this.sidechainTargetEffectId,
      reconnectAttempts: this._reconnectAttempts,
      reconnects: this._reconnects,
      blockFrames: this.blockFrames,
      minOutputBlocks: this.minOutputBlocks,
      maxOutputBlocks: this.maxOutputBlocks,
      maxInFlight: this.maxInFlight,
      maxQueued: this.maxQueued,
      startupGateActive: !this.activated,
      lastDisconnectAt: this._lastDisconnectAt,
      lastReconnectAt: this._lastReconnectAt,
      nativeSessionId: this.nativeSessionId,
      nativeRouteSessionId: this.nativeRouteSessionId,
      nativeRouteGeneration: this.nativeRouteGeneration,
      nativePersistentSessions: this.nativePersistentSessions,
      nativeProcesses: this.nativeProcesses.map((process) => ({ ...process })),
      nativeLatencySamples: this.nativeLatencySamples,
    };
  }
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    const timeout = window.setTimeout(() => {
      socket.close();
      reject(new Error(`连接本机实时帧桥超时：${url}`));
    }, 2000);
    const fail = () => {
      window.clearTimeout(timeout);
      reject(new Error(`无法连接本机实时帧桥：${url}`));
    };
    socket.addEventListener("open", () => {
      window.clearTimeout(timeout);
      resolve(socket);
    }, { once: true });
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener("close", fail, { once: true });
  });
}

function sendJsonAndWait(socket, body, expectedType) {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      socket.removeEventListener("message", onMessage);
      reject(new Error(`实时帧桥等待 ${expectedType} 超时`));
    }, 5000);
    const onMessage = (event) => {
      if (typeof event.data !== "string") return;
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === "error") {
        window.clearTimeout(timeout);
        socket.removeEventListener("message", onMessage);
        reject(new Error(data.error || "实时帧桥失败"));
        return;
      }
      if (data.type !== expectedType) return;
      window.clearTimeout(timeout);
      socket.removeEventListener("message", onMessage);
      resolve(data);
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify(body));
  });
}

function makeFrame(samples, frames, channels, inputCount = 1) {
  const buffer = new ArrayBuffer(FRAME_HEADER_BYTES + frames * channels * inputCount * 4);
  const view = new DataView(buffer);
  view.setUint32(0, frames, true);
  view.setUint16(4, channels, true);
  view.setUint16(6, inputCount, true);
  new Float32Array(buffer, FRAME_HEADER_BYTES).set(samples);
  return buffer;
}

function readFrame(raw, channels, blockFrames) {
  const buffer = raw instanceof ArrayBuffer ? raw : raw.buffer;
  const view = new DataView(buffer);
  const frames = view.getUint32(0, true);
  const receivedChannels = view.getUint16(4, true);
  if (frames !== blockFrames || receivedChannels !== channels) {
    throw new Error(`实时帧桥返回格式不匹配：${frames}f/${receivedChannels}ch`);
  }
  return { frames, channels: receivedChannels, samples: new Float32Array(buffer, FRAME_HEADER_BYTES, frames * receivedChannels) };
}
