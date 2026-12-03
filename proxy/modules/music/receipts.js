const fs = require("node:fs/promises");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");

const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{16,100}$/.test(value);
async function saveReceipt(directory, receipt) {
  const temporary = join(directory, `${randomUUID()}.tmp`);
  try {
    const file = await fs.open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(receipt)); await file.sync(); }
    finally { await file.close(); }
    await fs.rename(temporary, join(directory, "receipt.json"));
    const folder = await fs.open(directory, "r");
    try { await folder.sync(); } finally { await folder.close(); }
  } finally { await fs.rm(temporary, { force: true }); }
}

async function readReceipt(directory) {
  try { return JSON.parse(await fs.readFile(join(directory, "receipt.json"), "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    try { await fs.stat(directory); return { state: "unknown" }; }
    catch (missing) { if (missing.code === "ENOENT") return null; throw missing; }
  }
}

function sendReceipt(res, requestId, receipt) {
  const status = receipt.state === "accepted" ? 200 : receipt.state === "submitting" ? 202 : 409;
  return res.status(status).json({
    requestId, submissionState: receipt.state,
    ...(receipt.taskId ? { data: { taskId: receipt.taskId } } : {}),
    ...(["unknown", "rejected"].includes(receipt.state) ? { error: receipt.error || "提交结果待核对；不会自动重发。" } : {}),
  });
}

module.exports = { validId, saveReceipt, readReceipt, sendReceipt };
