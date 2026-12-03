const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { createDiagnostics, MAX_BYTES } = require("../modules/diagnostics");

async function main() {
  const directory = await fs.mkdtemp(join(tmpdir(), "chatdaw-log-test-"));
  try {
    const unit = join(directory, "unit");
    const settings = { directory: unit, version: "test", capacity: 4096 };
    const a = createDiagnostics(settings);
    await a.start();
    for (let i = 0; i < 120; i++) await a.browser(i ? "audio_import" : "midi_import", "ok");
    assert.ok((await a.read()).bytes <= 4096);
    assert.equal((await a.read({ all: true })).events.some(item => item.event === "midi_import"), false);
    assert.equal(await a.browser("sk-private-key", "ok"), false);
    assert.equal(await a.browser("audio_import", "/Users/private/file.wav"), false);
    const mode = (await fs.stat(join(unit, "events-0.ndjson"))).mode & 0o777;
    assert.equal(mode, 0o600);
    await a.stop();

    const b = createDiagnostics(settings);
    await b.start();
    assert.equal((await b.read()).report, null);
    await b.host("vst3", true);
    assert.equal((await b.read()).report.cause.event, "host_exit");
    await b.clear();
    assert.equal((await b.read()).report, null);
    await b.stop();

    const full = join(directory, "full");
    const c = createDiagnostics({ directory: full, version: "test" });
    await c.start();
    const segmentLimit = Math.floor((MAX_BYTES - 512) / 4);
    for (let i = 0; i < 4; i++) await fs.writeFile(join(full, `events-${i}.ndjson`), Buffer.alloc(segmentLimit, 0x0a), { mode: 0o600 });
    assert.equal(await c.browser("wav_export", "error"), true);
    const data = await c.read({ all: true });
    assert.ok(data.bytes <= MAX_BYTES);
    assert.equal(data.events.at(-1).event, "wav_export");
    await c.stop();

    const bad = join(directory, "not-a-directory");
    await fs.writeFile(bad, "fixture");
    const d = createDiagnostics({ directory: join(bad, "disabled"), version: "test" });
    await d.start();
    assert.equal(await d.browser("project_save", "ok"), false);
    assert.deepEqual(await d.read(), { available: false });
    console.log("PASS: 4 MB retention, eviction, permission, shutdown, managed host, clear, and fail-open");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
