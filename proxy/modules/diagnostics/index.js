const fs = require("node:fs/promises");
const os = require("node:os");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");

const MAX_BYTES = 4_000_000;
const SEGMENTS = 4;
const BROWSER_EVENTS = new Set(["audio_import", "midi_import", "midi_export", "project_import", "project_export", "project_save", "wav_export", "browser_error"]);
const RESULTS = new Set(["ok", "error", "cancelled"]);
const SERVICES = new Set(["app", "native", "gui", "vst3", "audioReturn"]);
const REPORT_EVENTS = new Set(["abnormal_exit", "host_exit"]);
const SYSTEM_EVENTS = new Set(["started", "stopped", "service_exit", "service_start", ...REPORT_EVENTS]);

function createDiagnostics({ directory, version, capacity = MAX_BYTES }) {
  const segmentLimit = Math.floor((capacity - 512) / SEGMENTS);
  const file = index => join(directory, `events-${index}.ndjson`);
  const marker = join(directory, "run.json");
  let chain = Promise.resolve();
  let queued = 0;
  let available = false;
  let session = null;

  function exclusive(work, { drop = false } = {}) {
    if (drop && queued >= 80) return Promise.resolve(false);
    queued++;
    const task = chain.then(work, work);
    chain = task.catch(() => {});
    return task.finally(() => queued--);
  }
  async function present(path) {
    try { return await fs.stat(path); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  async function append(event, result, service) {
    const entry = { time: new Date().toISOString(), event, result, ...(service ? { service } : {}),
      ...(REPORT_EVENTS.has(event) ? { reportId: randomUUID() } : {}) };
    const row = Buffer.from(JSON.stringify(entry) + "\n");
    const size = (await present(file(0)))?.size || 0;
    if (size + row.length + 1 > segmentLimit) {
      await fs.rm(file(SEGMENTS - 1), { force: true });
      for (let index = SEGMENTS - 2; index >= 0; index--) {
        try { await fs.rename(file(index), file(index + 1)); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
    }
    // A leading newline isolates any incomplete row left by a hard termination.
    await fs.appendFile(file(0), Buffer.concat([Buffer.from("\n"), row]), { mode: 0o600 });
  }
  async function recordMarker(state) {
    await fs.writeFile(marker, JSON.stringify({ state, session }), { mode: 0o600 });
  }
  async function readRows() {
    const events = [];
    let bytes = (await present(marker))?.size || 0;
    for (let index = SEGMENTS - 1; index >= 0; index--) {
      const size = (await present(file(index)))?.size || 0;
      if (!size) continue;
      bytes += size;
      if (size > segmentLimit) continue;
      for (const row of (await fs.readFile(file(index), "utf8")).split("\n")) {
        if (!row) continue;
        try {
          const { time, event, result, service, reportId } = JSON.parse(row);
          if (typeof time !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time)
              || (!BROWSER_EVENTS.has(event) && !SYSTEM_EVENTS.has(event)) || !RESULTS.has(result)) continue;
          events.push({ time, event, result, ...(SERVICES.has(service) ? { service } : {}),
            ...(REPORT_EVENTS.has(event) && typeof reportId === "string" && /^[0-9a-f-]{36}$/.test(reportId) ? { reportId } : {}) });
        } catch { /* Ignore damaged lines without exposing them. */ }
      }
    }
    return { events, bytes };
  }
  const fire = (event, result, service) => exclusive(async () => {
    if (!available) return false;
    await append(event, result, service);
    return true;
  }, { drop: !REPORT_EVENTS.has(event) }).catch(() => false);

  return {
    async start() {
      return exclusive(async () => {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        let previous;
        try { previous = JSON.parse(await fs.readFile(marker, "utf8")); }
        catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
        session = randomUUID();
        if (previous?.state === "running") await append("abnormal_exit", "error", "app");
        await append("started", "ok", "app");
        await recordMarker("running");
        available = true;
      }).catch(() => {});
    },
    stop() {
      return exclusive(async () => {
        if (!available) return;
        await recordMarker("stopped");
        available = false;
        await append("stopped", "ok", "app");
      }).catch(() => {});
    },
    browser(event, result) {
      if (!BROWSER_EVENTS.has(event) || !RESULTS.has(result)) return Promise.resolve(false);
      return fire(event, result);
    },
    host(service, failed, starting = false) {
      if (!SERVICES.has(service) || service === "app") return;
      return fire(starting ? "service_start" : failed ? "host_exit" : "service_exit", failed ? "error" : "ok", service);
    },
    read({ all = false } = {}) {
      return exclusive(async () => {
        if (!available) return { available: false };
        const { events, bytes } = await readRows();
        const latest = events.findLastIndex(event => event.reportId);
        const crash = events[latest];
        return { available: true, bytes, maxBytes: capacity, events: all ? events : events.slice(-80),
          report: crash ? { version, platform: os.platform(), release: os.release(), architecture: os.arch(), cause: crash, events: events.slice(Math.max(0, latest - 29), latest + 1) } : null };
      }).catch(() => ({ available: false }));
    },
    clear() {
      return exclusive(async () => {
        if (!available) return false;
        for (let index = 0; index < SEGMENTS; index++) await fs.rm(file(index), { force: true });
        return true;
      }).catch(() => false);
    },
  };
}

function registerDiagnostics(app, diagnostics) {
  app.get("/api/diagnostics", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await diagnostics.read({ all: req.query.all === "1" }));
  });
  app.post("/api/diagnostics/events", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const body = req.body;
    if (!req.is("application/json") || !body || Object.keys(body).sort().join(",") !== "event,result"
        || !BROWSER_EVENTS.has(body.event) || !RESULTS.has(body.result)) return res.sendStatus(400);
    res.sendStatus(await diagnostics.browser(body.event, body.result) ? 204 : 503);
  });
  app.delete("/api/diagnostics", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!req.is("application/json") || req.body?.confirm !== true) return res.sendStatus(400);
    res.sendStatus(await diagnostics.clear() ? 204 : 503);
  });
}

module.exports = { createDiagnostics, registerDiagnostics, MAX_BYTES };
