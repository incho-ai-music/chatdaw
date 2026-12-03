const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdtemp, stat, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const express = require("express");
const { createMusicSettings } = require("../modules/music/settings.js");
const { registerMusicGeneration } = require("../modules/music/generation.js");
const { downloadAudio, httpsAudioUrl } = require("../modules/music/audio-download.js");

const urls = { yinchao: "https://open.yinchaoyongxian.com/api/v1", suno: "https://api.sunoapi.org", minimax: "https://api.minimax.io/v1" };
const audio = "https://public-cdn.example/song.mp3?signature=private";
const audioBytes = Buffer.from("ID3test-audio-routing");
const tracks = ["first", "second"].map(id => ({ id, title: id, status: "done", audio_url: audio }));
const calls = [], downloads = [];
const fixture = { fail: false, denied: false, ready: true };
const fetchImpl = async (url, options) => {
  calls.push({ url, options, body: options.body && JSON.parse(options.body) });
  if (fixture.fail) throw new Error("simulated submit failure");
  if (fixture.denied) return Response.json({ error: "fake private upstream details" }, { status: 403 });
  switch (url.pathname) {
    case "/api/v1/song/generate": return Response.json({ id: "yinchao-remote" });
    case "/api/v1/task/query": return Response.json({ choices: fixture.ready ? tracks : [] });
    case "/api/v1/generate": return Response.json({ code: 200, data: { taskId: "suno-remote" } });
    case "/api/v1/generate/record-info":
      return Response.json({ code: 200, data: { status: fixture.ready ? "SUCCESS" : "FIRST_SUCCESS", response: { sunoData: tracks } } });
    case "/v1/music_generation": return Response.json({ base_resp: { status_code: 0 }, data: { status: 2, audio } });
    default: throw new Error("unexpected upstream request");
  }
};

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "chatdaw-music-"));
  const legacy = { sunoKey: "original-key", sunoModel: "V4_5ALL", callbackUrl: "https://example.com/original" };
  let settings = createMusicSettings({ directory, legacy });
  assert.equal(settings.current().apiKey, "original-key");
  assert.deepEqual({ ...settings.status(), revision: "" }, { configured: true, baseUrl: "", model: "", revision: "" });
  const app = express();
  app.use(express.json());
  registerMusicGeneration(app, {
    settings: { current: () => settings.current() }, requestDirectory: join(directory, "requests"), fetchImpl,
    fetchAudio: async url => { downloads.push(url); return audioBytes; },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/music/jobs/`;
  const submit = (id, body) => fetch(base + id, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const query = (id, suffix = "") => fetch(base + id + suffix);
  try {
    const legacyID = randomUUID();
    assert.equal((await submit(legacyID, { revision: settings.status().revision, confirmed: true, prompt: "Legacy" })).status, 200);
    assert.equal(calls[0].options.headers.Authorization, "Bearer original-key");
    assert.equal(calls[0].body.callBackUrl, legacy.callbackUrl);
    assert.equal(calls[0].body.model, legacy.sunoModel);
    for (const baseUrl of ["http://localhost/v1", "https://api.minimax.io.evil.test", "https://open.yinchaoyongxian.com?key=x"]) {
      await assert.rejects(settings.save({ baseUrl, apiKey: "test-key" }), { status: 400 });
    }
    assert.throws(() => httpsAudioUrl("https://127.0.0.1/song.mp3"));
    assert.throws(() => httpsAudioUrl("http://public-cdn.example/song.mp3"));
    assert.throws(() => httpsAudioUrl("https://user:secret@public-cdn.example/song.mp3"));
    await assert.rejects(downloadAudio("https://localhost/song.mp3"), /non-public address/);
    for (const [provider, baseUrl] of Object.entries(urls)) {
      const previous = settings.status().revision;
      const status = await settings.save({ baseUrl, apiKey: "test-key-" + provider });
      assert.doesNotMatch(JSON.stringify(status), /test-key|apiKey/);
      assert.equal((await stat(join(directory, "music-model.json"))).mode & 0o777, 0o600);
      const requestId = randomUUID(), body = { prompt: "Song about Shanghai", title: "Test song", revision: status.revision, confirmed: true };
      const before = calls.length;
      assert.equal((await submit(randomUUID(), { ...body, revision: previous })).status, 409);
      assert.equal((await submit(randomUUID(), { ...body, confirmed: false })).status, 409);
      assert.equal((await query(requestId, "/audio/0?url=https://public-cdn.example/other.mp3")).status, 404);
      assert.equal(calls.length, before);
      const submitted = await Promise.all([submit(requestId, body), submit(requestId, body)]);
      assert.ok(submitted.some(r => r.status === 200));
      assert.equal(calls.length, before + 1);
      assert.equal(calls[before].options.headers.Authorization, "Bearer test-key-" + provider);
      assert.equal(calls[before].options.redirect, "error");
      assert.equal((await submit(requestId, { ...body, prompt: "Different" })).status, 409);
      settings = createMusicSettings({ directory, legacy });
      assert.equal(settings.status().revision, status.revision);
      assert.equal((await query(requestId)).status, 200);
      if (provider !== "minimax") {
        fixture.ready = false;
        assert.equal((await (await query(requestId, "/status")).json()).state, "pending");
        fixture.ready = true;
      }
      const result = await (await query(requestId, "/status")).json();
      assert.equal(result.state, "ready");
      assert.equal(result.tracks.length, provider === "minimax" ? 1 : 2);
      assert.doesNotMatch(JSON.stringify(result), /signature|audio_url/);
      for (const track of result.tracks) {
        const reply = await query(requestId, "/audio/" + track.index);
        assert.equal(reply.headers.get("content-type"), "audio/mpeg");
        assert.deepEqual(Buffer.from(await reply.arrayBuffer()), audioBytes);
      }
      assert.ok(downloads.every(url => url === audio));
      if (provider === "minimax") assert.equal(calls.length, before + 1, "synchronous adapter must not poll upstream");
    }
    const old = settings.status();
    await assert.rejects(settings.save({ baseUrl: urls.yinchao, apiKey: "" }), { status: 400 });
    assert.deepEqual(settings.status(), old);
    fixture.denied = true;
    const denied = await submit(randomUUID(), { prompt: "Denied", revision: old.revision, confirmed: true });
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).submissionState, "rejected");
    fixture.denied = false;
    fixture.fail = true;
    const id = randomUUID(), body = { prompt: "Uncertain", revision: old.revision, confirmed: true };
    const before = calls.length;
    assert.equal((await submit(id, body)).status, 409);
    assert.equal((await query(id)).status, 409);
    assert.equal((await submit(id, body)).status, 409);
    assert.equal(calls.length, before + 1, "must never resubmit an uncertain request");
    console.log("PASS: three music adapters, legacy settings, confirmation, restart, deduplication, restricted downloads");
  } finally {
    await new Promise(done => server.close(done));
    await rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
