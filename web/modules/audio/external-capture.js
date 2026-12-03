/** 外部音频回传采集：通过浏览器音频输入把外部音源录回素材区。 */

import { buildAudioInputConstraints, inspectAudioInputStream } from "./input.js";

export function calculateExternalCaptureWindow({
  startBeat = 0,
  endBeat = 16,
  bpm = 120,
  outputLatencyMs = 0,
  tailMs = 250,
} = {}) {
  const safeBpm = Math.max(1, Number(bpm) || 120);
  const latencyBeats = Math.max(0, Number(outputLatencyMs) || 0) * safeBpm / 60000;
  const captureStartBeat = Math.max(0, (Number(startBeat) || 0) - latencyBeats);
  const captureEndBeat = Math.max(captureStartBeat + 0.0625, (Number(endBeat) || 0) + Math.max(0, Number(tailMs) || 0) * safeBpm / 60000);
  return {
    captureStartBeat,
    captureEndBeat,
    durationSec: (captureEndBeat - captureStartBeat) * 60 / safeBpm,
  };
}

export function chooseCaptureMimeType(MediaRecorderCtor = globalThis.MediaRecorder) {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg"];
  return candidates.find((mimeType) => MediaRecorderCtor?.isTypeSupported?.(mimeType)) || "";
}

export class ExternalAudioCapture {
  constructor({
    mediaDevices = globalThis.navigator?.mediaDevices,
    MediaRecorderCtor = globalThis.MediaRecorder,
    AudioContextCtor = globalThis.AudioContext,
    setTimeoutFn = (...args) => globalThis.setTimeout(...args),
    clearTimeoutFn = timer => globalThis.clearTimeout(timer),
  } = {}) {
    this.mediaDevices = mediaDevices;
    this.MediaRecorderCtor = MediaRecorderCtor;
    this.AudioContextCtor = AudioContextCtor;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.stream = null;
    this.recorder = null;
    this.timer = null;
    this.audioContext = null;
    this.pcmSource = null;
    this.pcmProcessor = null;
    this.pcmMute = null;
    this.monitorSource = null;
    this.monitorGain = null;
    this.monitoring = false;
    this.recordStartedAt = 0;
    this.pcmChunks = null;
    this.pcmFinish = null;
  }

  async record(options = {}) {
    const canCapturePcm = this.AudioContextCtor
      && typeof this.AudioContextCtor.prototype?.createMediaStreamSource === "function"
      && typeof this.AudioContextCtor.prototype?.createScriptProcessor === "function";
    if (options.format !== "compressed" && canCapturePcm) return this.recordPcm(options);
    return this.recordMediaRecorder(options);
  }

  async recordPcm({ durationMs = 1000, onStarted, audioInput = {}, monitor = false } = {}) {
    if (!this.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持音频输入采集");
    this.stream = await this.mediaDevices.getUserMedia(buildAudioInputConstraints(audioInput));
    const inputInfo = inspectAudioInputStream(this.stream, audioInput);
    if (!inputInfo.ok) {
      this.cleanup();
      throw new Error(inputInfo.error);
    }
    try {
      this.audioContext = new this.AudioContextCtor();
      this.pcmSource = this.audioContext.createMediaStreamSource(this.stream);
      this.pcmProcessor = this.audioContext.createScriptProcessor(1024, 2, 2);
      this.pcmMute = this.audioContext.createGain();
      this.pcmMute.gain.value = 0;
      this.monitorGain = this.audioContext.createGain();
      this.monitorGain.gain.value = monitor ? 1 : 0;
      this.pcmChunks = { left: [], right: [], frames: 0 };
      this.pcmSource.connect(this.pcmProcessor);
      this.pcmProcessor.connect(this.pcmMute);
      this.pcmMute.connect(this.audioContext.destination);
      this.pcmSource.connect(this.monitorGain);
      this.monitorGain.connect(this.audioContext.destination);
    } catch (error) {
      this.cleanup();
      throw error;
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (handler, value) => {
        if (settled) return;
        settled = true;
        if (handler === resolve) {
          const blob = encodeFloat32Wav(this.pcmChunks?.left || [], this.pcmChunks?.right || [], this.audioContext?.sampleRate || 44100);
          value = {
            blob,
            durationMs: this.pcmChunks?.frames ? this.pcmChunks.frames / (this.audioContext?.sampleRate || 44100) * 1000 : Math.max(0, Number(durationMs) || 0),
            format: "pcm-float32-wav",
            input: {
              ...inputInfo,
              actualChannelCount: inputInfo.actualChannelCount || (this.pcmChunks?.right?.length ? 2 : 1),
              sampleRate: this.audioContext?.sampleRate || inputInfo.sampleRate || 44100,
            },
          };
        }
        this.pcmFinish = null;
        this.cleanup();
        handler(value);
      };
      this.pcmFinish = () => finish(resolve, null);
      this.pcmProcessor.onaudioprocess = (event) => {
        const chunks = this.pcmChunks;
        if (settled || !chunks) return;
        const input = event.inputBuffer;
        const frames = input.length;
        const left = Float32Array.from(input.getChannelData(0));
        const right = input.numberOfChannels > 1 ? Float32Array.from(input.getChannelData(1)) : left;
        chunks.left.push(left);
        chunks.right.push(right);
        chunks.frames += frames;
      };
      try {
        Promise.resolve(onStarted?.()).catch((error) => finish(reject, error));
        if (Number.isFinite(Number(durationMs)) && Number(durationMs) > 0) {
          this.timer = this.setTimeoutFn(() => this.stop(), Math.max(100, Number(durationMs)));
        }
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  async recordMediaRecorder({ durationMs = 1000, onStarted, audioInput = {}, monitor = false } = {}) {
    if (!this.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持音频输入采集");
    if (!this.MediaRecorderCtor) throw new Error("当前浏览器不支持 MediaRecorder");
    this.stream = await this.mediaDevices.getUserMedia(buildAudioInputConstraints(audioInput));
    const inputInfo = inspectAudioInputStream(this.stream, audioInput);
    if (!inputInfo.ok) {
      this.cleanup();
      throw new Error(inputInfo.error);
    }
    const mimeType = chooseCaptureMimeType(this.MediaRecorderCtor);
    this.recorder = mimeType ? new this.MediaRecorderCtor(this.stream, { mimeType }) : new this.MediaRecorderCtor(this.stream);
    this.recordStartedAt = Date.now();
    if (monitor) await this.attachMonitor(this.stream);
    const chunks = [];
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (handler, value) => {
        if (settled) return;
        settled = true;
        this.cleanup();
        handler(value);
      };
      this.recorder.ondataavailable = (event) => {
        if (event.data?.size) chunks.push(event.data);
      };
      this.recorder.onerror = () => finish(reject, new Error("外部音频采集失败"));
      this.recorder.onstop = () => finish(resolve, {
        blob: new Blob(chunks, { type: this.recorder?.mimeType || mimeType || "audio/webm" }),
        durationMs: Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
          ? Number(durationMs)
          : Math.max(0, Date.now() - this.recordStartedAt),
        format: "media-recorder",
        input: inputInfo,
      });
      try {
        this.recorder.start(100);
        Promise.resolve(onStarted?.()).catch((error) => {
          this.stop();
          finish(reject, error);
        });
        if (Number.isFinite(Number(durationMs)) && Number(durationMs) > 0) {
          this.timer = this.setTimeoutFn(() => this.stop(), Math.max(100, Number(durationMs)));
        }
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  stop() {
    if (this.timer) this.clearTimeoutFn(this.timer);
    this.timer = null;
    if (this.pcmFinish) {
      this.pcmFinish();
      return;
    }
    if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
  }

  async startMonitor({ audioInput = {} } = {}) {
    if (!this.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持音频输入监听");
    this.stream = await this.mediaDevices.getUserMedia(buildAudioInputConstraints(audioInput));
    const inputInfo = inspectAudioInputStream(this.stream, audioInput);
    if (!inputInfo.ok) {
      this.cleanup();
      throw new Error(inputInfo.error);
    }
    try {
      await this.attachMonitor(this.stream);
      this.monitoring = true;
      return inputInfo;
    } catch (error) {
      this.cleanup();
      throw error;
    }
  }

  stopMonitor() {
    if (!this.monitoring) return;
    this.monitoring = false;
    this.cleanup();
  }

  async attachMonitor(stream) {
    if (!this.AudioContextCtor) throw new Error("当前浏览器不支持音频监听");
    this.audioContext ||= new this.AudioContextCtor();
    this.monitorSource = this.audioContext.createMediaStreamSource(stream);
    this.monitorGain = this.audioContext.createGain();
    this.monitorGain.gain.value = 1;
    this.monitorSource.connect(this.monitorGain);
    this.monitorGain.connect(this.audioContext.destination);
  }

  cleanup() {
    if (this.timer) this.clearTimeoutFn(this.timer);
    this.timer = null;
    if (this.pcmProcessor) this.pcmProcessor.onaudioprocess = null;
    this.pcmProcessor?.disconnect?.();
    this.pcmSource?.disconnect?.();
    this.monitorSource?.disconnect?.();
    this.pcmMute?.disconnect?.();
    this.monitorGain?.disconnect?.();
    this.audioContext?.close?.().catch?.(() => {});
    this.pcmProcessor = null;
    this.pcmSource = null;
    this.pcmMute = null;
    this.monitorSource = null;
    this.monitorGain = null;
    this.monitoring = false;
    this.audioContext = null;
    this.pcmChunks = null;
    this.recordStartedAt = 0;
    for (const track of this.stream?.getTracks?.() || []) track.stop();
    this.stream = null;
    this.recorder = null;
  }
}

export function encodeFloat32Wav(leftChunks = [], rightChunks = [], sampleRate = 44100) {
  const left = concatFloat32(leftChunks);
  const right = rightChunks.length ? concatFloat32(rightChunks) : left;
  const frames = Math.min(left.length, right.length);
  const channels = 2;
  const dataSize = frames * channels * 4;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, Math.max(1, Number(sampleRate) || 44100), true);
  view.setUint32(28, Math.max(1, Number(sampleRate) || 44100) * channels * 4, true);
  view.setUint16(32, channels * 4, true);
  view.setUint16(34, 32, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let index = 0; index < frames; index++) {
    view.setFloat32(offset, left[index] || 0, true);
    view.setFloat32(offset + 4, right[index] || 0, true);
    offset += 8;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

function concatFloat32(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

function writeAscii(view, offset, value) {
  for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
}
