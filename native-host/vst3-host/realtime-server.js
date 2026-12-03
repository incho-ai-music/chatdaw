const crypto = require("crypto");
const http = require("http");
const { spawn } = require("child_process");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD = 32 * 1024 * 1024;
const PROTOCOL_MAGIC = Buffer.from("CDV3");
const MSG_AUDIO_IN = 1;
const MSG_PARAMS = 2;
const MSG_STOP = 3;
const MSG_READY = 101;
const MSG_AUDIO_OUT = 102;
const MSG_STATE = 103;
const MSG_ERROR = 199;
let nextRealtimeRouteGeneration = 1;

function startRealtimeVst3Server({
  port = 8806,
  binary,
  getPlugin,
  isPluginAllowed = () => true,
  persistentSessions = false,
  persistentSessionIdleMs = 5 * 60 * 1000,
} = {}) {
  const processRegistry = new Vst3ProcessRegistry({
    enabled: persistentSessions === true,
    idleMs: persistentSessionIdleMs,
  });
  const server = http.createServer((_req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("ChatDaw VST3 realtime bridge requires WebSocket");
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n"));
    const peer = createWebSocketPeer(socket);
    const session = new RealtimeWebSocketSession(peer, {
      binary,
      getPlugin,
      isPluginAllowed,
      processRegistry,
    });
    peer.onText = (text) => void session.handleText(text);
    peer.onBinary = (payload) => session.handleBinary(payload);
    peer.onClose = () => void session.close();
    peer.onError = () => void session.close();
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`ChatDaw VST3 realtime -> ws://127.0.0.1:${port}`);
  });
  server.on("close", () => void processRegistry.close());
  return server;
}

class RealtimeWebSocketSession {
  constructor(peer, options) {
    this.peer = peer;
    this.binary = options.binary;
    this.getPlugin = options.getPlugin;
    this.isPluginAllowed = options.isPluginAllowed;
    this.processRegistry = options.processRegistry;
    this.ownerId = crypto.randomUUID();
    this.children = [];
    this.running = false;
    this.closed = false;
    this.sampleRate = 0;
    this.channels = 2;
    this.blockFrames = 128;
    this.processingQueue = Promise.resolve();
    this.stopPromise = null;
    this.queuedBlocks = 0;
    this.maxQueuedBlocks = 48;
    this.sessionId = "";
    this.routeGeneration = 0;
  }

  async handleText(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      this.sendError("VST3 realtime JSON 消息无效");
      return;
    }
    try {
      if (message.type === "start") {
        await this.start(message);
        return;
      }
      if (message.type === "params") {
        if (!this.running) throw new Error("VST3 realtime 尚未启动");
        const effectId = String(message.effectId || "");
        const targets = effectId
          ? this.children.filter((child) => child.effectId === effectId)
          : this.children;
        if (!targets.length) throw new Error(`找不到实时 VST3 effect：${effectId}`);
        await Promise.all(targets.map((child) => child.setParams(message.params || {})));
        this.peer.sendText(JSON.stringify({
          type: "state",
          bridge: this.snapshot(),
        }));
        return;
      }
      if (message.type === "stop") {
        await this.stop({ preserveSessions: message.preserveSession === true });
        this.peer.sendText(JSON.stringify({ type: "stopped", bridge: this.snapshot() }));
        return;
      }
    } catch (error) {
      this.sendError(error?.message || String(error));
    }
  }

  async start(message) {
    await this.stop({ preserveSessions: this.processRegistry.enabled });
    this.sessionId = crypto.randomUUID();
    this.routeGeneration = nextRealtimeRouteGeneration++;
    const sampleRate = Number(message.sampleRate);
    const channels = Math.max(1, Math.min(2, Number(message.channelCount) || 2));
    const blockFrames = Math.max(32, Math.min(2048, Number(message.blockFrames) || 128));
    const inputCount = Math.max(1, Number(message.inputCount) || 1);
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
      throw new Error("VST3 realtime sampleRate 无效");
    }
    if (inputCount !== 1 || message.sidechainInput === true) {
      throw new Error("VST3 realtime 第一版暂不支持原生 Sidechain；请先关闭 plugin-aux sidechain");
    }
    const requested = Array.isArray(message.plugins) && message.plugins.length
      ? message.plugins
      : (message.plugin ? [message.plugin] : []);
    if (!requested.length) throw new Error("VST3 realtime 缺少插件链");
    if (requested.length > 8) throw new Error("VST3 realtime 第一版最多支持 8 个串联插件");

    const children = [];
    try {
      for (let index = 0; index < requested.length; index++) {
        const fx = requested[index] || {};
        const plugin = await this.getPlugin(String(fx.pluginId || fx.id || ""));
        if (!plugin?.path) throw new Error(`找不到 VST3 插件：${fx.name || fx.pluginId || index + 1}`);
        const allowed = this.isPluginAllowed(plugin);
        if (allowed !== true) throw new Error(typeof allowed === "string" ? allowed : `VST3 插件不支持实时处理：${plugin.name}`);
        const lease = await this.processRegistry.acquire({
          binary: this.binary,
          plugin,
          effectId: String(fx.effectId || fx.id || fx.pluginId || `vst3-${index + 1}`),
          sampleRate,
          channels,
          blockFrames,
        }, this.ownerId);
        const child = lease.process;
        child.reusedForRoute = lease.reused;
        children.push(child);
        if (fx.params && Object.keys(fx.params).length) await child.setParams(fx.params);
      }
    } catch (error) {
      await Promise.all(children.map((child) => this.processRegistry.release(child, this.ownerId, { preserve: false }).catch(() => {})));
      throw error;
    }

    this.children = children;
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.blockFrames = blockFrames;
    this.running = true;
    this.peer.sendText(JSON.stringify({ type: "ready", bridge: this.snapshot() }));
  }

  handleBinary(payload) {
    if (!this.running || this.closed) return;
    if (payload.length < 8) {
      this.sendError("VST3 realtime 音频帧头不完整");
      return;
    }
    const frames = payload.readUInt32LE(0);
    const channels = payload.readUInt16LE(4);
    const inputCount = payload.readUInt16LE(6);
    if (frames !== this.blockFrames || channels !== this.channels || inputCount !== 1) {
      this.sendError(`VST3 realtime 音频格式不匹配：${frames}f/${channels}ch/${inputCount} inputs`);
      return;
    }
    const expectedBytes = frames * channels * 4;
    if (payload.length !== 8 + expectedBytes) {
      this.sendError(`VST3 realtime Float32 block 长度不匹配：${payload.length - 8}/${expectedBytes}`);
      return;
    }
    if (this.queuedBlocks >= this.maxQueuedBlocks) {
      this.sendError("VST3 realtime 处理跟不上播放速度，已停止以避免持续爆音");
      void this.stop();
      return;
    }
    const audio = Buffer.from(payload.subarray(8));
    this.queuedBlocks += 1;
    this.processingQueue = this.processingQueue
      .catch(() => {})
      .then(async () => {
        let current = audio;
        for (const child of this.children) current = await child.processBlock(current);
        const frame = Buffer.allocUnsafe(8 + current.length);
        frame.writeUInt32LE(frames, 0);
        frame.writeUInt16LE(channels, 4);
        frame.writeUInt16LE(1, 6);
        current.copy(frame, 8);
        this.peer.sendBinary(frame);
      })
      .catch((error) => {
        this.sendError(error?.message || String(error));
        void this.stop();
      })
      .finally(() => {
        this.queuedBlocks = Math.max(0, this.queuedBlocks - 1);
      });
  }

  snapshot() {
    return {
      state: this.running ? "running" : "idle",
      provider: "native:vst3",
      sampleRate: this.sampleRate,
      channels: this.channels,
      blockFrames: this.blockFrames,
      pluginCount: this.children.length,
      effectIds: this.children.map((child) => child.effectId),
      queuedBlocks: this.queuedBlocks,
      latencySamples: this.children.reduce((sum, child) => sum + Number(child.ready?.latencySamples || 0), 0),
      nativeSessionId: this.children[0]?.sessionId || "",
      nativeRouteSessionId: this.sessionId,
      nativeRouteGeneration: this.routeGeneration,
      nativePersistentSessions: this.processRegistry.enabled,
      nativeProcesses: this.children.map((child) => ({
        effectId: child.effectId,
        pluginId: child.plugin?.id || "",
        processId: Number(child.child?.pid) || 0,
        sessionId: child.sessionId,
        reused: child.reusedForRoute === true,
        latencySamples: Number(child.ready?.latencySamples || 0),
      })),
    };
  }

  sendError(error) {
    if (this.closed) return;
    this.peer.sendText(JSON.stringify({ type: "error", error: String(error || "VST3 realtime error") }));
  }

  async stop({ preserveSessions = false } = {}) {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopAfterQueue({ preserveSessions }).finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  async stopAfterQueue({ preserveSessions = false } = {}) {
    this.running = false;
    await this.processingQueue.catch(() => {});
    const children = this.children;
    this.children = [];
    this.queuedBlocks = 0;
    this.processingQueue = Promise.resolve();
    await Promise.all(children.map((child) => this.processRegistry
      .release(child, this.ownerId, { preserve: preserveSessions })
      .catch(() => {})));
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.stop({ preserveSessions: this.processRegistry.enabled });
  }
}

class Vst3ProcessRegistry {
  constructor({ enabled = false, idleMs = 5 * 60 * 1000 } = {}) {
    this.enabled = enabled === true;
    this.idleMs = Math.max(1000, Number(idleMs) || 5 * 60 * 1000);
    this.entries = new Map();
  }

  signature(options) {
    return [
      options.plugin?.id || options.plugin?.path || "",
      Number(options.sampleRate) || 0,
      Number(options.channels) || 0,
      Number(options.blockFrames) || 0,
    ].join("|");
  }

  async acquire(options, ownerId) {
    if (!this.enabled) {
      const process = new RealtimeVst3Process(options);
      await process.start();
      return { process, reused: false };
    }

    const key = String(options.effectId || "");
    const signature = this.signature(options);
    let entry = this.entries.get(key);
    if (entry?.ownerId && entry.ownerId !== ownerId) {
      await this.waitForRelease(entry);
      entry = this.entries.get(key);
      if (entry?.ownerId && entry.ownerId !== ownerId) {
        throw new Error(`VST3 persistent session 正被另一条路由使用：${key}`);
      }
    }
    if (entry && (entry.signature !== signature || entry.process.stopped || !entry.process.child)) {
      await this.destroyEntry(key, entry);
      entry = null;
    }
    if (!entry) {
      const process = new RealtimeVst3Process(options);
      await process.start();
      entry = { process, signature, ownerId: "", idleTimer: null, releaseWaiters: new Set() };
      this.entries.set(key, entry);
    }
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    const reused = entry.process.routeUseCount > 0;
    entry.process.routeUseCount += 1;
    entry.ownerId = ownerId;
    return { process: entry.process, reused };
  }

  async release(process, ownerId, { preserve = false } = {}) {
    if (!this.enabled) {
      await process.stop();
      return;
    }
    const key = String(process.effectId || "");
    const entry = this.entries.get(key);
    if (!entry || entry.process !== process) {
      await process.stop();
      return;
    }
    if (entry.ownerId && entry.ownerId !== ownerId) return;
    entry.ownerId = "";
    this.notifyReleased(entry);
    if (!preserve) {
      await this.destroyEntry(key, entry);
      return;
    }
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => void this.destroyEntry(key, entry), this.idleMs);
    entry.idleTimer.unref?.();
  }

  async destroyEntry(key, expectedEntry) {
    const entry = this.entries.get(key);
    if (!entry || entry !== expectedEntry) return;
    this.entries.delete(key);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    this.notifyReleased(entry);
    await entry.process.stop().catch(() => {});
  }

  waitForRelease(entry, timeoutMs = 2000) {
    if (!entry.ownerId) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        entry.releaseWaiters?.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      entry.releaseWaiters ??= new Set();
      entry.releaseWaiters.add(finish);
    });
  }

  notifyReleased(entry) {
    const waiters = Array.from(entry.releaseWaiters || []);
    entry.releaseWaiters?.clear();
    for (const resolve of waiters) resolve();
  }

  async close() {
    const entries = Array.from(this.entries.entries());
    this.entries.clear();
    await Promise.all(entries.map(async ([, entry]) => {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      this.notifyReleased(entry);
      await entry.process.stop().catch(() => {});
    }));
  }
}

class RealtimeVst3Process {
  constructor({ binary, plugin, effectId, sampleRate, channels, blockFrames }) {
    this.binary = binary;
    this.plugin = plugin;
    this.effectId = effectId;
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.blockFrames = blockFrames;
    this.child = null;
    this.input = null;
    this.output = null;
    this.buffer = Buffer.alloc(0);
    this.waiters = new Map();
    this.error = "";
    this.ready = null;
    this.stopped = false;
    this.sessionId = crypto.randomUUID();
    this.routeUseCount = 0;
    this.reusedForRoute = false;
  }

  async start() {
    const child = spawn(this.binary, [
      "--realtime",
      this.plugin.path,
      String(this.sampleRate),
      String(this.channels),
      String(this.blockFrames),
    ], { stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"] });
    this.child = child;
    this.input = child.stdio[3];
    this.output = child.stdio[4];
    this.output.on("data", (chunk) => this.handleProtocolData(chunk));
    child.stdout?.on("data", (chunk) => {
      const text = String(chunk || "").trim();
      if (text) console.log(`[VST3 realtime ${this.plugin.name}] ${text}`);
    });
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk || "").trim();
      if (text) this.error = text;
    });
    child.on("exit", (code, signal) => {
      const detail = this.error || `VST3 realtime 进程退出 code=${code} signal=${signal || ""}`;
      if (this.child === child) {
        this.child = null;
        this.stopped = true;
      }
      this.rejectAll(new Error(detail));
    });
    const readyPayload = await this.waitFor(MSG_READY, 12000);
    try {
      this.ready = JSON.parse(readyPayload.toString("utf8"));
    } catch {
      throw new Error("VST3 realtime READY 响应无效");
    }
    return this.ready;
  }

  async setParams(params) {
    if (!this.child || this.stopped) throw new Error("VST3 realtime 进程未运行");
    const body = Buffer.from(JSON.stringify(params || {}), "utf8");
    const state = this.waitFor(MSG_STATE, 5000);
    this.writeMessage(MSG_PARAMS, body);
    await state;
  }

  async processBlock(audio) {
    if (!this.child || this.stopped) throw new Error("VST3 realtime 进程未运行");
    const output = this.waitFor(MSG_AUDIO_OUT, 5000);
    this.writeMessage(MSG_AUDIO_IN, audio);
    return output;
  }

  handleProtocolData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
    while (this.buffer.length >= 12) {
      if (!this.buffer.subarray(0, 4).equals(PROTOCOL_MAGIC)) {
        this.rejectAll(new Error("VST3 realtime 原生协议失步"));
        this.stop().catch(() => {});
        return;
      }
      const type = this.buffer.readUInt32LE(4);
      const length = this.buffer.readUInt32LE(8);
      if (length > 16 * 1024 * 1024) {
        this.rejectAll(new Error("VST3 realtime 原生协议 payload 过大"));
        void this.stop();
        return;
      }
      if (this.buffer.length < 12 + length) return;
      const payload = Buffer.from(this.buffer.subarray(12, 12 + length));
      this.buffer = this.buffer.subarray(12 + length);
      if (type === MSG_ERROR) {
        let detail = payload.toString("utf8");
        try { detail = JSON.parse(detail).error || detail; } catch {}
        this.rejectAll(new Error(detail || "VST3 realtime 原生处理失败"));
        continue;
      }
      const waiters = this.waiters.get(type) || [];
      const waiter = waiters.shift();
      if (waiters.length) this.waiters.set(type, waiters);
      else this.waiters.delete(type);
      waiter?.resolve(payload);
    }
  }

  waitFor(type, timeoutMs) {
    return new Promise((resolve, reject) => {
      const waiter = { resolve: null, reject, timer: null };
      waiter.resolve = (value) => {
        clearTimeout(waiter.timer);
        resolve(value);
      };
      waiter.reject = (error) => {
        clearTimeout(waiter.timer);
        reject(error);
      };
      waiter.timer = setTimeout(() => {
        const queue = this.waiters.get(type) || [];
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
        if (queue.length) this.waiters.set(type, queue);
        else this.waiters.delete(type);
        reject(new Error(`VST3 realtime 等待原生响应超时 type=${type}`));
      }, timeoutMs);
      const queue = this.waiters.get(type) || [];
      queue.push(waiter);
      this.waiters.set(type, queue);
    });
  }

  writeMessage(type, payload = Buffer.alloc(0)) {
    if (!this.input?.writable) throw new Error("VST3 realtime 原生管道不可写");
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    const header = Buffer.allocUnsafe(12);
    PROTOCOL_MAGIC.copy(header, 0);
    header.writeUInt32LE(type, 4);
    header.writeUInt32LE(body.length, 8);
    this.input.write(header);
    if (body.length) this.input.write(body);
  }

  rejectAll(error) {
    for (const queue of this.waiters.values()) {
      for (const waiter of queue) waiter.reject(error);
    }
    this.waiters.clear();
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    const child = this.child;
    this.child = null;
    try { if (this.input?.writable) this.writeMessage(MSG_STOP); } catch {}
    await new Promise((resolve) => {
      if (!child || child.exitCode != null) {
        resolve();
        return;
      }
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      child.once("exit", finish);
      setTimeout(() => {
        try { child.kill("SIGTERM"); } catch {}
        finish();
      }, 500);
    });
    this.rejectAll(new Error("VST3 realtime 已停止"));
  }
}

function createWebSocketPeer(socket) {
  const peer = {
    socket,
    buffer: Buffer.alloc(0),
    closed: false,
    onText: () => {},
    onBinary: () => {},
    onClose: () => {},
    onError: () => {},
    sendText(text) { sendWebSocketFrame(socket, 0x1, Buffer.from(String(text), "utf8")); },
    sendBinary(payload) { sendWebSocketFrame(socket, 0x2, Buffer.from(payload)); },
    close() {
      if (peer.closed) return;
      peer.closed = true;
      try { sendWebSocketFrame(socket, 0x8, Buffer.alloc(0)); } catch {}
      socket.end();
      peer.onClose();
    },
  };
  socket.on("data", (chunk) => {
    try {
      peer.buffer = peer.buffer.length ? Buffer.concat([peer.buffer, chunk]) : Buffer.from(chunk);
      parseWebSocketFrames(peer);
    } catch (error) {
      peer.onError(error);
      peer.close();
    }
  });
  socket.on("end", () => peer.close());
  socket.on("close", () => peer.close());
  socket.on("error", (error) => {
    peer.onError(error);
    peer.close();
  });
  return peer;
}

function parseWebSocketFrames(peer) {
  while (peer.buffer.length >= 2) {
    const first = peer.buffer[0];
    const second = peer.buffer[1];
    const fin = Boolean(first & 0x80);
    const opcode = first & 0x0f;
    const masked = Boolean(second & 0x80);
    let length = second & 0x7f;
    let offset = 2;
    if (!fin) throw new Error("VST3 realtime 暂不支持 fragmented WebSocket frame");
    if (length === 126) {
      if (peer.buffer.length < offset + 2) return;
      length = peer.buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      if (peer.buffer.length < offset + 8) return;
      const big = peer.buffer.readBigUInt64BE(offset);
      if (big > BigInt(MAX_WS_PAYLOAD)) throw new Error("WebSocket payload 过大");
      length = Number(big);
      offset += 8;
    }
    if (length > MAX_WS_PAYLOAD) throw new Error("WebSocket payload 过大");
    const maskBytes = masked ? 4 : 0;
    if (peer.buffer.length < offset + maskBytes + length) return;
    const mask = masked ? peer.buffer.subarray(offset, offset + 4) : null;
    offset += maskBytes;
    const payload = Buffer.from(peer.buffer.subarray(offset, offset + length));
    peer.buffer = peer.buffer.subarray(offset + length);
    if (mask) for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
    if (opcode === 0x8) {
      peer.close();
      return;
    }
    if (opcode === 0x9) {
      sendWebSocketFrame(peer.socket, 0xA, payload);
      continue;
    }
    if (opcode === 0x1) peer.onText(payload.toString("utf8"));
    else if (opcode === 0x2) peer.onBinary(payload);
  }
}

function sendWebSocketFrame(socket, opcode, payload) {
  if (!socket.writable) return;
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = length;
  } else if (length <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  socket.write(header);
  if (length) socket.write(payload);
}

module.exports = { startRealtimeVst3Server };
