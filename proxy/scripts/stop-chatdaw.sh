#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
INSTANCE="$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("hex"))' "$PROJECT_ROOT")"
RUNTIME_DIR="${CHATDAW_RUNTIME_DIR:-${TMPDIR:-/tmp}/chatdaw-runtime-${INSTANCE:0:12}}"
PID_DIR="$RUNTIME_DIR/pids"

for name in proxy audio-return vst3-host clap-host au-gui au-host; do
  pidfile="$PID_DIR/$name.pid"
  [[ -f "$pidfile" ]] || continue
  pid="$(cat "$pidfile")"
  command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [[ "$command" == *"$PROJECT_ROOT/"* && ( "$command" == *"chatdaw-au-host"* || "$command" == *"chatdaw-au-gui"* || "$command" == *"clap-host.js"* || "$command" == *"vst3-host.js"* || "$command" == *"chatdaw-audio-return-host"* || "$command" == *"audio-return-host.js"* || "$command" == *"proxy/server.js"* ) ]]; then
    kill "$pid" 2>/dev/null || true
    echo "已停止 $name ($pid)"
  else
    echo "跳过 ${name}：PID $pid 不是 ChatDaw 进程"
  fi
  rm -f "$pidfile"
done
