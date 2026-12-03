#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
INSTANCE="$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex"))' "$PROJECT_ROOT")"
RUNTIME_DIR="${CHATDAW_RUNTIME_DIR:-${TMPDIR:-/tmp}/chatdaw-runtime-${INSTANCE:0:12}}"
PID_DIR="$RUNTIME_DIR/pids"
mkdir -p "$PID_DIR"
PROXY_DIR="$PROJECT_ROOT/proxy"
PORT="${CHATDAW_PORT:-8793}"
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then
  echo "ChatDaw 端口无效：$PORT" >&2
  exit 1
fi

check_instance() {
  node - "$PORT" "$INSTANCE" <<'NODE'
const [port, instance] = process.argv.slice(2);
fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2500) })
  .then(async response => {
    const data = await response.json();
    if (!response.ok || data.app !== "chatdaw" || data.instance !== instance || data.coreReady !== true) process.exitCode = 1;
  }).catch(() => { process.exitCode = 1; });
NODE
}

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  if check_instance; then
    echo "ChatDaw 本目录服务已运行：http://localhost:$PORT"
    exit 0
  fi
  echo "端口 $PORT 已被其他程序、其他目录或旧服务占用；未关闭任何已有进程。请核对后关闭旧服务，或设置 CHATDAW_PORT。" >&2
  exit 1
fi

echo "启动 ChatDaw 基础服务 -> $PORT"
node - "$PROXY_DIR" "$PID_DIR/proxy.pid" "$PORT" <<'NODE'
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const [proxyDir, pidfile, port] = process.argv.slice(2);
const child = spawn(process.execPath, [path.join(proxyDir, "server.js")], {
  cwd: proxyDir,
  env: { ...process.env, PORT: port, AUTO_START_NATIVE_SERVICES: process.env.AUTO_START_NATIVE_SERVICES || "0" },
  detached: true,
  stdio: "ignore",
});
child.once("error", () => { console.error("无法启动本地服务"); process.exitCode = 1; });
child.once("spawn", () => {
  try { fs.writeFileSync(pidfile, String(child.pid), { mode: 0o600 }); child.unref(); }
  catch (error) { child.kill("SIGTERM"); console.error(error.message); process.exitCode = 1; }
});
NODE
for _ in {1..20}; do
  if check_instance; then
    echo "ChatDaw 基础服务已就绪：http://localhost:$PORT"
    echo "可选原生宿主在后台检查，不阻断编辑播放；缺少构建产物时按启动说明构建后，在页面状态按钮重试。"
    echo "操作日志可在 ChatDaw 的「诊断」中查看。"
    exit 0
  fi
  sleep 0.2
done

echo "基础服务未能就绪。请核对 Node.js、端口和项目权限，再重试。" >&2
exit 1
