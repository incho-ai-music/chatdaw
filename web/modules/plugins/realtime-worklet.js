class ChatDawRealtimeAUFrameBridgeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const processorOptions = options.processorOptions || {};
    this.channels = Math.max(1, Number(processorOptions.channels) || 2);
    this.blockFrames = Math.max(32, Number(processorOptions.blockFrames) || 128);
    const requestedInputCount = Number(processorOptions.inputCount);
    this.inputCount = Number.isFinite(requestedInputCount)
      ? Math.max(0, Math.min(2, Math.round(requestedInputCount)))
      : 1;
    this.minOutputBlocks = Math.max(1, Number(processorOptions.minOutputBlocks) || 4);
    this.maxOutputBlocks = Math.max(this.minOutputBlocks + 2, Number(processorOptions.maxOutputBlocks) || 24);
    this.active = processorOptions.startSuspended !== true;
    this.inputSamples = Array.from({ length: this.inputCount }, () => new Float32Array(this.blockFrames * this.channels));
    this.inputFill = 0;
    this.outputQueue = [];
    this.outputBlock = null;
    this.outputOffset = 0;
    this.outputStarted = false;
    this.underrunFrames = 0;
    this.lastOutputFrame = new Float32Array(this.channels);
    this.underrunFadeFrames = 64;
    this.underrunFadeRemaining = 0;
    this.recoveryFadeRemaining = 0;
    this.wasUnderrun = false;
    this.lastReportedUnderrunFrames = 0;
    this.statsCountdownFrames = 0;
    this.port.onmessage = (event) => {
      const message = event.data || {};
      if (message.type === "output" && message.samples) {
        const samples = message.samples instanceof Float32Array
          ? message.samples
          : new Float32Array(message.samples);
        this.outputQueue.push(samples);
        while (this.outputQueue.length > this.maxOutputBlocks) this.outputQueue.shift();
      }
      if (message.type === "reset") this.resetOutput();
      if (message.type === "activate") {
        this.resetOutput();
        this.active = true;
      }
    };
  }

  resetOutput() {
    this.outputQueue = [];
    this.outputBlock = null;
    this.outputOffset = 0;
    this.outputStarted = false;
    this.inputFill = 0;
    this.inputSamples = Array.from({ length: this.inputCount }, () => new Float32Array(this.blockFrames * this.channels));
    this.lastOutputFrame.fill(0);
    this.underrunFadeRemaining = 0;
    this.recoveryFadeRemaining = 0;
    this.wasUnderrun = false;
  }

  process(inputs, outputs) {
    const output = outputs[0] || [];
    const frames = output[0]?.length || 128;
    if (!this.active) {
      for (const channel of output) channel.fill(0);
      return true;
    }
    for (let frame = 0; frame < frames; frame++) {
      for (let inputIndex = 0; inputIndex < this.inputCount; inputIndex++) {
        const input = inputs[inputIndex] || [];
        for (let channel = 0; channel < this.channels; channel++) {
          const source = input[channel] || input[0];
          this.inputSamples[inputIndex][this.inputFill * this.channels + channel] = source?.[frame] || 0;
        }
      }
      this.inputFill += 1;
      if (this.inputFill >= this.blockFrames) {
        const blockLength = this.blockFrames * this.channels;
        const block = new Float32Array(blockLength * this.inputCount);
        for (let inputIndex = 0; inputIndex < this.inputCount; inputIndex++) {
          block.set(this.inputSamples[inputIndex], inputIndex * blockLength);
        }
        this.port.postMessage({ type: "input", samples: block, inputCount: this.inputCount }, [block.buffer]);
        this.inputSamples = Array.from({ length: this.inputCount }, () => new Float32Array(blockLength));
        this.inputFill = 0;
      }
      const outputBlockFinished = !this.outputBlock || this.outputOffset >= this.outputBlock.length / this.channels;
      const canStartOutput = this.outputStarted || this.outputQueue.length >= this.minOutputBlocks;
      if (outputBlockFinished && canStartOutput) {
        this.outputBlock = this.outputQueue.shift() || null;
        this.outputOffset = 0;
      }
      const hasOutput = this.outputBlock && this.outputOffset < this.outputBlock.length / this.channels;
      if (hasOutput && !this.outputStarted) this.recoveryFadeRemaining = this.underrunFadeFrames;
      if (!hasOutput && this.outputStarted && !this.wasUnderrun) {
        this.wasUnderrun = true;
        this.underrunFadeRemaining = this.underrunFadeFrames;
        this.recoveryFadeRemaining = 0;
      }
      if (hasOutput && this.wasUnderrun && this.recoveryFadeRemaining === 0) {
        this.recoveryFadeRemaining = this.underrunFadeFrames;
        this.wasUnderrun = false;
      }
      for (let channel = 0; channel < output.length; channel++) {
        const sourceChannel = Math.min(channel, this.channels - 1);
        let sample = 0;
        if (hasOutput) {
          sample = this.outputBlock[this.outputOffset * this.channels + sourceChannel] || 0;
          if (this.recoveryFadeRemaining > 0) sample *= Math.max(0, Math.min(1, 1 - this.recoveryFadeRemaining / this.underrunFadeFrames));
          this.lastOutputFrame[sourceChannel] = sample;
        } else if (this.outputStarted && this.underrunFadeRemaining > 0) {
          sample = this.lastOutputFrame[sourceChannel] * Math.max(0, Math.min(1, this.underrunFadeRemaining / this.underrunFadeFrames));
        }
        output[channel][frame] = sample;
      }
      if (hasOutput) this.outputStarted = true;
      if (!hasOutput && this.outputStarted) {
        this.underrunFrames += 1;
        if (this.underrunFadeRemaining > 0) this.underrunFadeRemaining -= 1;
      }
      if (hasOutput && this.recoveryFadeRemaining > 0) this.recoveryFadeRemaining -= 1;
      if (hasOutput) this.outputOffset += 1;
    }
    this.statsCountdownFrames += frames;
    if (this.statsCountdownFrames >= sampleRate / 4) {
      this.statsCountdownFrames = 0;
      if (this.underrunFrames !== this.lastReportedUnderrunFrames) {
        this.lastReportedUnderrunFrames = this.underrunFrames;
        this.port.postMessage({ type: "underrun", frames: this.underrunFrames });
      }
    }
    return true;
  }
}

registerProcessor("chatdaw-realtime-au-frame-bridge", ChatDawRealtimeAUFrameBridgeProcessor);
