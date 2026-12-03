#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_ROOT"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "需要先安装 Node.js 18 或更高版本。"
  read -r -p "按回车关闭窗口…" _
  exit 1
fi

if [[ ! -d proxy/node_modules ]]; then
  echo "首次启动，正在安装依赖…"
  (cd proxy && npm ci)
fi

if bash proxy/scripts/start-chatdaw.sh; then
  open "http://localhost:${CHATDAW_PORT:-8793}"
  echo "浏览器已打开 ChatDaw。可以关闭此终端窗口，服务会继续运行。"
else
  echo "启动未完成，请查看上方错误信息。"
  read -r -p "按回车关闭窗口…" _
  exit 1
fi
