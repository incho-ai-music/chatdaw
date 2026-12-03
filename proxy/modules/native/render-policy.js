function shouldAutoBlacklistRenderFailure(upstream) {
  if (!upstream || upstream.ok || upstream.status === 501 || upstream.status < 500) return false;
  const detail = `${String(upstream.body?.error || "")} ${String(upstream.body?.detail || "")} ${String(upstream.body?.errorCode || "")}`;
  if (detail.includes("未连接") || detail.includes("未启动")) return false;
  if (detail.includes("SIDECHAIN_") || detail.includes("PARAM_EVENT_")) return false;
  return true;
}

module.exports = { shouldAutoBlacklistRenderFailure };
