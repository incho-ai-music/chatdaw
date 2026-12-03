/** Standard MIDI File (SMF) 解析与导出，保持浏览器端零依赖。 */

const DEFAULT_DIVISION = 480;
const DEFAULT_BPM = 120;

export function parseMidiFile(input) {
  const bytes = toBytes(input);
  if (bytes.length < 14 || ascii(bytes, 0, 4) !== "MThd") {
    throw new Error("不是有效的 Standard MIDI File");
  }

  const headerLength = readU32(bytes, 4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) {
    throw new Error("MIDI 文件头不完整");
  }
  const format = readU16(bytes, 8);
  const trackCount = readU16(bytes, 10);
  const division = readU16(bytes, 12);
  if (division & 0x8000) throw new Error("暂不支持 SMPTE 时间基准的 MIDI 文件");
  if (!division) throw new Error("MIDI 文件的时间基准无效");

  let offset = 8 + headerLength;
  const tracks = [];
  const tempoMap = [];
  const timeSignatureMap = [];
  let name = "";
  let parsedTracks = 0;
  for (let trackIndex = 0; trackIndex < trackCount && offset + 8 <= bytes.length; trackIndex++) {
    if (ascii(bytes, offset, 4) !== "MTrk") throw new Error("MIDI 音轨块无效");
    const length = readU32(bytes, offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) throw new Error("MIDI 音轨数据不完整");
    const parsed = parseTrack(bytes, start, end, division);
    tracks.push({
      index: trackIndex,
      name: parsed.name || `MIDI ${trackIndex + 1}`,
      channel: parsed.channel,
      program: parsed.program,
      bankMsb: parsed.bankMsb,
      bankLsb: parsed.bankLsb,
      notes: parsed.notes,
      events: parsed.events,
    });
    tempoMap.push(...parsed.tempoMap);
    timeSignatureMap.push(...parsed.timeSignatureMap);
    if (!name && parsed.name) name = parsed.name;
    offset = end;
    parsedTracks++;
  }

  const notes = tracks.flatMap((track) => track.notes)
    .sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  const tempos = uniqueMapEvents(tempoMap, "bpm");
  const signatures = uniqueMapEvents(timeSignatureMap, "numerator", "denominator");
  if (parsedTracks !== trackCount) throw new Error("MIDI 音轨数量与文件头不一致");
  return {
    format,
    trackCount: parsedTracks,
    division,
    bpm: tempos[0]?.bpm || DEFAULT_BPM,
    tempoMap: tempos.length ? tempos : [{ beat: 0, bpm: DEFAULT_BPM }],
    timeSignatureMap: signatures.length ? signatures : [{ beat: 0, numerator: 4, denominator: 4 }],
    name,
    tracks,
    notes,
  };
}

export function writeMidiFile({
  notes = [],
  tracks = null,
  bpm = DEFAULT_BPM,
  division = DEFAULT_DIVISION,
  trackName = "ChatDaw MIDI",
  tempoMap = null,
  timeSignatureMap = null,
  format = null,
} = {}) {
  const ticksPerBeat = clampInt(division, 1, 0x7fff, DEFAULT_DIVISION);
  const safeBpm = clampNumber(bpm, 1, 999, DEFAULT_BPM);
  const sourceSpecs = Array.isArray(tracks) && tracks.length
    ? tracks
    : [{ name: trackName, notes }];
  const outputFormat = format !== null && format !== undefined && Number(format) === 0
    ? 0
    : format !== null && format !== undefined && Number(format) === 1
      ? 1
      : sourceSpecs.length > 1 ? 1 : 0;
  const specs = outputFormat === 0 && sourceSpecs.length > 1
    ? [{
        name: trackName,
        channel: sourceSpecs[0]?.channel || 0,
        notes: sourceSpecs.flatMap((track) => (track.notes || []).map(note => ({ ...note, channel: note.channel ?? track.channel ?? 0 }))),
        events: sourceSpecs.flatMap(eventsWithInitialVoice),
      }]
    : sourceSpecs;
  const microseconds = clampInt(Math.round(60000000 / safeBpm), 1, 0xffffff, 500000);
  const trackChunks = specs.map((track, index) => {
    const trackData = buildTrackData(track, {
      ticksPerBeat,
      includeTempo: index === 0,
      microseconds,
      tempoMap,
      timeSignatureMap,
    });
    return [
      0x4d, 0x54, 0x72, 0x6b,
      (trackData.length >>> 24) & 0xff,
      (trackData.length >>> 16) & 0xff,
      (trackData.length >>> 8) & 0xff,
      trackData.length & 0xff,
      ...trackData,
    ];
  });

  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, outputFormat,
    (specs.length >> 8) & 0xff, specs.length & 0xff,
    (ticksPerBeat >> 8) & 0xff, ticksPerBeat & 0xff,
  ];
  return Uint8Array.from([header, ...trackChunks].flat());
}

function eventsWithInitialVoice(track) {
  const channel = clampInt(track?.channel, 0, 15, 0);
  const voice = [];
  const hasValue = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  if (hasValue(track?.bankMsb)) voice.push({ type: "cc", controller: 0, beat: 0, channel, value: clampInt(track.bankMsb, 0, 127, 0) });
  if (hasValue(track?.bankLsb)) voice.push({ type: "cc", controller: 32, beat: 0, channel, value: clampInt(track.bankLsb, 0, 127, 0) });
  if (hasValue(track?.program)) voice.push({ type: "program-change", beat: 0, channel, value: clampInt(track.program, 0, 127, 0) });
  // Track-level voice settings replace matching initialization events, not later automation.
  const events = (Array.isArray(track?.events) ? track.events : []).filter(event => {
    if (Number(event.beat) > 0 || clampInt(event.channel, 0, 15, channel) !== channel) return true;
    return !voice.some(initial => initial.type === event.type && (initial.type !== "cc" || initial.controller === Number(event.controller)));
  }).map(event => ({ ...event, channel: event.channel ?? channel }));
  return [...voice, ...events];
}

function buildTrackData(track, { ticksPerBeat, includeTempo, microseconds, tempoMap, timeSignatureMap }) {
  const events = [];
  const nameBytes = encodeText(track?.name || "ChatDaw MIDI");
  events.push({ tick: 0, order: 0, data: [0xff, 0x03, ...writeVarLen(nameBytes.length), ...nameBytes] });
  if (includeTempo) {
    const tempos = Array.isArray(tempoMap) && tempoMap.length ? tempoMap : [{ beat: 0, bpm: 60000000 / microseconds }];
    for (const tempo of tempos) {
      const micros = clampInt(Math.round(60000000 / clampNumber(tempo.bpm, 1, 999, DEFAULT_BPM)), 1, 0xffffff, microseconds);
      events.push({ tick: beatToTick(tempo.beat, ticksPerBeat), order: 0, data: [0xff, 0x51, 0x03, (micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff] });
    }
    const signatures = Array.isArray(timeSignatureMap) && timeSignatureMap.length
      ? timeSignatureMap
      : [{ beat: 0, numerator: 4, denominator: 4 }];
    for (const signature of signatures) {
      const numerator = clampInt(signature.numerator, 1, 32, 4);
      const denominator = [1, 2, 4, 8, 16, 32].includes(Number(signature.denominator)) ? Number(signature.denominator) : 4;
      events.push({ tick: beatToTick(signature.beat, ticksPerBeat), order: 0, data: [0xff, 0x58, 0x04, numerator, Math.log2(denominator), 0x18, 0x08] });
    }
  }
  const channel = clampInt(track?.channel, 0, 15, 0);
  for (const note of Array.isArray(track?.notes) ? track.notes : []) {
    const noteChannel = clampInt(note.channel, 0, 15, channel);
    const pitch = clampInt(note.pitch, 0, 127, 60);
    const start = Math.max(0, Math.round(Number(note.startBeat) * ticksPerBeat));
    const duration = Math.max(1, Math.round(Number(note.durationBeats || 0.25) * ticksPerBeat));
    const velocity = clampInt(Math.round(Number(note.velocity ?? 0.85) * 127), 1, 127, 100);
    events.push({ tick: start, order: 3, data: [0x90 | noteChannel, pitch, velocity] });
    events.push({ tick: start + duration, order: 2, data: [0x80 | noteChannel, pitch, 0] });
  }
  for (const event of eventsWithInitialVoice(track)) {
    const eventChannel = clampInt(event.channel, 0, 15, channel);
    const tick = beatToTick(event.beat, ticksPerBeat);
    const value = clampInt(event.value, 0, 127, 0);
    if (event.type === "cc") events.push({ tick, order: 1, data: [0xb0 | eventChannel, clampInt(event.controller, 0, 127, 0), value] });
    if (event.type === "pitch-bend") {
      const bend = clampInt(Number(event.value) + 8192, 0, 16383, 8192);
      events.push({ tick, order: 1, data: [0xe0 | eventChannel, bend & 0x7f, (bend >> 7) & 0x7f] });
    }
    if (event.type === "channel-pressure") events.push({ tick, order: 1, data: [0xd0 | eventChannel, value] });
    if (event.type === "poly-aftertouch") events.push({ tick, order: 1, data: [0xa0 | eventChannel, clampInt(event.pitch, 0, 127, 60), value] });
    if (event.type === "program-change") events.push({ tick, order: 1, data: [0xc0 | eventChannel, value] });
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const trackData = [];
  let cursor = 0;
  for (const event of events) {
    trackData.push(...writeVarLen(Math.max(0, event.tick - cursor)), ...event.data);
    cursor = event.tick;
  }
  trackData.push(0x00, 0xff, 0x2f, 0x00);
  return trackData;
}

function parseTrack(bytes, start, end, division) {
  let offset = start;
  let tick = 0;
  let runningStatus = 0;
  let name = "";
  const channels = new Set();
  const programs = new Map();
  const bankMsbs = new Map();
  const bankLsbs = new Map();
  const active = new Map();
  const notes = [];
  const events = [];
  const tempoMap = [];
  const timeSignatureMap = [];

  while (offset < end) {
    const delta = readVarLen(bytes, offset, end);
    tick += delta.value;
    offset = delta.offset;
    if (offset >= end) break;

    let status = bytes[offset++];
    if (status < 0x80) {
      if (!runningStatus) throw new Error("MIDI running status 无效");
      offset--;
      status = runningStatus;
    } else if (status < 0xf0) {
      runningStatus = status;
    }

    if (status === 0xff) {
      if (offset >= end) throw new Error("MIDI 元事件不完整");
      const type = bytes[offset++];
      const length = readVarLen(bytes, offset, end);
      offset = length.offset;
      if (offset + length.value > end) throw new Error("MIDI 元事件数据不完整");
      const data = bytes.slice(offset, offset + length.value);
      offset += length.value;
      if (type === 0x51 && data.length === 3) {
        const micros = (data[0] << 16) | (data[1] << 8) | data[2];
        if (micros > 0) tempoMap.push({ beat: tick / division, bpm: 60000000 / micros });
      }
      if (type === 0x58 && data.length >= 2) timeSignatureMap.push({ beat: tick / division, numerator: data[0], denominator: 2 ** data[1] });
      if (type === 0x03 && data.length) name = decodeText(data);
      if (type === 0x2f) break;
      continue;
    }
    if (status === 0xf0 || status === 0xf7) {
      const length = readVarLen(bytes, offset, end);
      offset = length.offset + length.value;
      if (offset > end) throw new Error("MIDI SysEx 数据不完整");
      continue;
    }
    if (status >= 0xf0) {
      const length = status === 0xf1 || status === 0xf3 ? 1 : status === 0xf2 ? 2 : 0;
      offset += length;
      if (offset > end) throw new Error("MIDI 系统消息不完整");
      continue;
    }

    const command = status >> 4;
    const channel = status & 0x0f;
    channels.add(channel);
    const dataLength = command === 0xc || command === 0xd ? 1 : 2;
    if (offset + dataLength > end) throw new Error("MIDI 通道事件不完整");
    const data1 = bytes[offset++];
    const data2 = dataLength === 2 ? bytes[offset++] : 0;
    if (command === 0xc) {
      if (tick === 0) programs.set(channel, data1);
      events.push({ type: "program-change", beat: tick / division, channel, value: data1 });
    }
    if (command === 0xb) {
      if (tick === 0 && data1 === 0) bankMsbs.set(channel, data2);
      if (tick === 0 && data1 === 32) bankLsbs.set(channel, data2);
      events.push({ type: "cc", beat: tick / division, channel, controller: data1, value: data2 });
    }
    if (command === 0xe) events.push({ type: "pitch-bend", beat: tick / division, channel, value: ((data2 << 7) | data1) - 8192 });
    if (command === 0xd) events.push({ type: "channel-pressure", beat: tick / division, channel, value: data1 });
    if (command === 0xa) events.push({ type: "poly-aftertouch", beat: tick / division, channel, pitch: data1, value: data2 });
    if (command === 0x9 && data2 > 0) {
      const key = `${channel}:${data1}`;
      const stack = active.get(key) || [];
      stack.push({ tick, velocity: data2 / 127 });
      active.set(key, stack);
    } else if (command === 0x8 || (command === 0x9 && data2 === 0)) {
      const key = `${channel}:${data1}`;
      const stack = active.get(key);
      const started = stack?.pop();
      if (started) {
        notes.push({
          pitch: data1,
          startBeat: started.tick / division,
          durationBeats: Math.max(1 / division, (tick - started.tick) / division),
          velocity: started.velocity,
          channel,
        });
      }
    }
  }

  for (const [key, stack] of active.entries()) {
    const pitch = Number(key.split(":")[1]);
    for (const started of stack) {
      notes.push({
        pitch,
        startBeat: started.tick / division,
        durationBeats: Math.max(1 / division, (tick - started.tick) / division),
        velocity: started.velocity,
        channel: Number(key.split(":")[0]),
      });
    }
  }
  const channel = channels.size ? [...channels][0] : 0;
  return {
    notes,
    events,
    tempoMap,
    timeSignatureMap,
    name,
    channel,
    program: programs.get(channel) ?? null,
    bankMsb: bankMsbs.get(channel) ?? null,
    bankLsb: bankLsbs.get(channel) ?? null,
  };
}

function beatToTick(beat, division) {
  return Math.max(0, Math.round((Number(beat) || 0) * division));
}

function uniqueMapEvents(items, ...valueKeys) {
  const seen = new Set();
  return [...items].sort((a, b) => a.beat - b.beat).filter((item) => {
    const key = [item.beat, ...valueKeys.map((field) => item[field])].join(":");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error("MIDI 输入必须是 ArrayBuffer 或 Uint8Array");
}

function readU16(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes, offset) {
  return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function readVarLen(bytes, offset, end) {
  let value = 0;
  let count = 0;
  while (offset < end && count < 4) {
    const byte = bytes[offset++];
    value = (value << 7) | (byte & 0x7f);
    count++;
    if (!(byte & 0x80)) return { value, offset };
  }
  throw new Error("MIDI 可变长度值无效");
}

function writeVarLen(value) {
  let buffer = value & 0x7f;
  const result = [];
  while ((value >>= 7)) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    result.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return result;
}

function encodeText(value) {
  return Array.from(new TextEncoder().encode(String(value)));
}

function decodeText(bytes) {
  return new TextDecoder().decode(bytes);
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function clampInt(value, min, max, fallback) {
  return Math.round(clampNumber(value, min, max, fallback));
}
