import { writeFile } from "node:fs/promises";
import { createEmptyProject } from "../web/modules/project/store.js";
import { createMidiTrack, addMidiNote } from "../web/modules/editing/midi-commands.js";
import { addClipToTrack } from "../web/modules/editing/commands.js";
import { encodeFloat32Wav } from "../web/modules/audio/external-capture.js";
import { validateProjectBundle } from "../web/modules/project/bundle.js";

const target = process.argv[2];
if (!target) throw new Error("Provide a new output path ending in .chatdaw.json");

const project = createEmptyProject();
project.name = "ChatDaw · 四小节副歌";
project.tracks.forEach((track, i) => { track.name = `吉他 ${i ? "B" : "A"}`; });
const store = { project, emit() {}, getFile: id => project.files.find(file => file.id === id) };
const roots = [48, 45, 41, 43];
const names = ["C", "A", "F", "G"];
project.chordTrack = { events: roots.map((_, i) => ({
  id: `chorus-chord-${i}`, startBeat: 4 * i, durationBeats: 4,
  root: names[i], quality: i === 1 ? "minor" : "major",
})) };
project.songSections = { events: [{ id: "chorus", name: "副歌", type: "chorus", startBeat: 0, durationBeats: 16 }] };

const rate = 16000;
const durationSec = 8;
const files = [];
for (const [index, track] of project.tracks.entries()) {
  const samples = new Float32Array(rate * durationSec);
  for (let beat = 0; beat < 16; beat++) {
    const chord = Math.floor(beat / 4);
    const pitch = roots[chord] + (index === 0 ? [0, 7, 12, 7][beat % 4] : [12, 7, chord === 1 ? 3 : 4, 7][beat % 4]);
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(rate * (beat * 0.5 + index * 0.25));
    for (let i = 0; i < rate * 0.5 && start + i < samples.length; i++) {
      const time = i / rate;
      const envelope = Math.min(time * 320, 1) * Math.exp(-time * 13) * Math.min((0.5 - time) * 40, 1);
      const phase = 2 * Math.PI * hz * time;
      samples[start + i] += 0.18 * envelope * (Math.sin(phase) + 0.36 * Math.sin(phase * 2) + 0.14 * Math.sin(phase * 3));
    }
  }
  const wav = await encodeFloat32Wav([samples], [], rate).arrayBuffer();
  const item = { id: `chorus-audio-${index}`, name: `${track.name}.wav`, source: "local", durationSec };
  project.files.push(item);
  files.push({ ...item, mimeType: "audio/wav", audioBase64: Buffer.from(wav).toString("base64") });
  addClipToTrack(store, null, { fileId: item.id, trackId: track.id });
}

const midi = createMidiTrack(store, "钢琴 MIDI");
midi.instrumentConfig = { type: "builtin-piano", name: "内置钢琴", preset: "salamander" };
for (let i = 0; i < 16; i++) {
  addMidiNote(store, { trackId: midi.id, pitch: roots[Math.floor(i / 4)] + 12 + [4, 7, 12, 7][i % 4] - (i === 4 ? 1 : 0),
    startBeat: i, durationBeats: 0.75, velocity: [0.79, 0.51, 0.64, 0.44][i % 4] });
}
midi.selectedMidiNoteIds = [];
const version = project.schemaVersion;
const bundle = { format: "ChatDawProject", version, schemaVersion: version, project, files };
validateProjectBundle(bundle, version);
await writeFile(target, JSON.stringify(bundle) + "\n", { flag: "wx" });
