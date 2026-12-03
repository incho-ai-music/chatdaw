/** 可替换的 Web MIDI 输出适配器，默认实现只依赖浏览器 Web MIDI API。 */

export class MidiOutputAdapter {
  constructor({ requestAccess } = {}) {
    this.requestAccess = requestAccess || (() => navigator.requestMIDIAccess?.());
    this.access = null;
    this.outputId = "";
  }

  async ensureAccess() {
    if (this.access) return this.access;
    if (!this.requestAccess) return null;
    try {
      this.access = await this.requestAccess();
    } catch {
      this.access = null;
    }
    return this.access;
  }

  setAccess(access) {
    this.access = access || null;
    if (this.outputId && !this.listOutputs().some((output) => output.id === this.outputId)) {
      this.outputId = "";
    }
  }

  listOutputs() {
    return this.access ? Array.from(this.access.outputs?.values?.() || []) : [];
  }

  select(outputId) {
    const output = this.listOutputs().find((item) => item.id === outputId);
    this.outputId = output?.id || "";
    return output || null;
  }

  selectedOutput() {
    return this.listOutputs().find((output) => output.id === this.outputId) || null;
  }

  send(data, timestamp) {
    const output = this.selectedOutput();
    if (!output?.send) return false;
    try {
      output.send(data, timestamp);
      return true;
    } catch {
      return false;
    }
  }

  sendNoteOn(pitch, velocity = 0.8, channel = 0) {
    return this.send([0x90 | (Number(channel) & 0x0f), clampMidi(pitch), clampMidi(Math.round(Number(velocity) * 127))]);
  }

  sendNoteOff(pitch, channel = 0) {
    return this.send([0x80 | (Number(channel) & 0x0f), clampMidi(pitch), 0]);
  }

  sendClockStart() {
    return this.send([0xfa]);
  }

  sendClockContinue() {
    return this.send([0xfb]);
  }

  sendClockStop() {
    return this.send([0xfc]);
  }

  sendClock() {
    return this.send([0xf8]);
  }

  sendSongPosition(position = 0) {
    const value = Math.max(0, Math.min(0x3fff, Math.round(Number(position) || 0)));
    return this.send([0xf2, value & 0x7f, (value >> 7) & 0x7f]);
  }

  panic() {
    let sent = this.sendClockStop();
    for (let channel = 0; channel < 16; channel++) {
      sent = this.send([0xb0 | channel, 123, 0]) || sent;
    }
    return sent;
  }
}

function clampMidi(value) {
  return Math.max(0, Math.min(127, Math.round(Number(value) || 0)));
}
