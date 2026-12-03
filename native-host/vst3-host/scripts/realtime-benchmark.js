#!/usr/bin/env node

const net = require("net");
const crypto = require("crypto");

const pluginId = process.argv[2];
const durationSeconds = Math.max(1, Number(process.argv[3]) || 20);
const blockFrames = Math.max(32, Number(process.argv[4]) || 512);
const sampleRate = Math.max(8000, Number(process.argv[5]) || 44100);
const port = Math.max(1, Number(process.env.CHATDAW_VST3_REALTIME_PORT) || 8806);
const channels = 2;
if (!pluginId) throw new Error("用法: realtime-benchmark.js <pluginId> [seconds] [blockFrames] [sampleRate]");

const socket = net.connect(port, "127.0.0.1");
const key = crypto.randomBytes(16).toString("base64");
let buffer = Buffer.alloc(0);
let upgraded = false;
let ready = null;
let outputs = 0;
let sent = 0;
let maxOutstanding = 0;
let nextDeadline = 0;
let timer = null;
let stopped = false;
let finished = false;
const errors = [];
const latencies = [];
const sentAt = [];

socket.on("connect", () => socket.write([
  "GET / HTTP/1.1",
  "Host: 127.0.0.1:8806",
  "Upgrade: websocket",
  "Connection: Upgrade",
  `Sec-WebSocket-Key: ${key}`,
  "Sec-WebSocket-Version: 13",
  "\r\n",
].join("\r\n")));

socket.on("data", (chunk) => {
  buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
  if (!upgraded) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const headers = buffer.subarray(0, end).toString("utf8");
    if (!headers.startsWith("HTTP/1.1 101")) return fail(new Error(headers));
    buffer = buffer.subarray(end + 4);
    upgraded = true;
    sendText(JSON.stringify({
      type: "start",
      sampleRate,
      channelCount: channels,
      blockFrames,
      inputCount: 1,
      plugins: [{ pluginId, effectId: "benchmark", params: {} }],
    }));
  }
  parseFrames();
});

socket.on("error", fail);
setTimeout(() => fail(new Error("benchmark timeout")), (durationSeconds + 20) * 1000).unref();

function parseFrames() {
  while (buffer.length >= 2) {
    const first = buffer[0];
    const second = buffer[1];
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return;
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
    if (buffer.length < offset + length) return;
    const opcode = first & 0x0f;
    const payload = buffer.subarray(offset, offset + length);
    buffer = buffer.subarray(offset + length);
    if (opcode === 1) handleText(payload.toString("utf8"));
    if (opcode === 2) {
      outputs += 1;
      const startedAt = sentAt.shift();
      if (startedAt) latencies.push(performance.now() - startedAt);
      if (stopped && outputs >= sent) finish();
    }
  }
}

function handleText(text) {
  const message = JSON.parse(text);
  if (message.type === "ready") {
    ready = message.bridge;
    startLoad();
  } else if (message.type === "error") {
    errors.push(message.error);
    finish();
  }
}

function startLoad() {
  const intervalMs = blockFrames / sampleRate * 1000;
  const total = Math.floor(durationSeconds * sampleRate / blockFrames);
  let phase = 0;
  nextDeadline = performance.now();
  const tick = () => {
    const now = performance.now();
    while (sent < total && nextDeadline <= now + 0.5) {
      const audio = Buffer.allocUnsafe(blockFrames * channels * 4);
      for (let frame = 0; frame < blockFrames; frame++) {
        const sample = Math.sin(phase) * 0.05;
        phase += 2 * Math.PI * 440 / sampleRate;
        audio.writeFloatLE(sample, frame * 8);
        audio.writeFloatLE(sample, frame * 8 + 4);
      }
      const payload = Buffer.allocUnsafe(8 + audio.length);
      payload.writeUInt32LE(blockFrames, 0);
      payload.writeUInt16LE(channels, 4);
      payload.writeUInt16LE(1, 6);
      audio.copy(payload, 8);
      sentAt.push(performance.now());
      sendFrame(2, payload);
      sent += 1;
      maxOutstanding = Math.max(maxOutstanding, sent - outputs);
      nextDeadline += intervalMs;
    }
    if (sent >= total) {
      stopped = true;
      if (outputs >= sent) finish();
      else setTimeout(finish, 5000);
      return;
    }
    timer = setTimeout(tick, Math.max(0, Math.min(4, nextDeadline - performance.now())));
  };
  tick();
}

function sendText(text) { sendFrame(1, Buffer.from(text)); }

function sendFrame(opcode, payload) {
  const mask = crypto.randomBytes(4);
  const lengthBytes = payload.length < 126 ? 0 : payload.length <= 0xffff ? 2 : 8;
  const header = Buffer.alloc(2 + lengthBytes + 4);
  header[0] = 0x80 | opcode;
  header[1] = 0x80 | (lengthBytes === 0 ? payload.length : lengthBytes === 2 ? 126 : 127);
  let offset = 2;
  if (lengthBytes === 2) { header.writeUInt16BE(payload.length, offset); offset += 2; }
  if (lengthBytes === 8) { header.writeBigUInt64BE(BigInt(payload.length), offset); offset += 8; }
  mask.copy(header, offset);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  socket.write(Buffer.concat([header, masked]));
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function finish() {
  if (finished) return;
  finished = true;
  if (timer) clearTimeout(timer);
  socket.destroy();
  const result = {
    ok: errors.length === 0 && outputs === sent,
    durationSeconds,
    sampleRate,
    blockFrames,
    port,
    ready,
    sent,
    outputs,
    missing: sent - outputs,
    maxOutstanding,
    latencyMs: {
      median: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: latencies.length ? Math.max(...latencies) : null,
    },
    errors,
  };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

function fail(error) {
  errors.push(error?.message || String(error));
  finish();
}
