#!/bin/zsh
set -eu
cd -- "$(dirname -- "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
# Finder 启动时不会继承应用内的 Node.js 路径。
if ! command -v node >/dev/null && [ -x "/Applications/ChatGPT.app/Contents/Resources/node" ]; then
  export PATH="/Applications/ChatGPT.app/Contents/Resources:$PATH"
fi
if [ -f "$PWD/config.env" ]; then
  set -a
  source "$PWD/config.env"
  set +a
fi
# Node 的 fetch 默认不读取 macOS 系统代理（Clash / VPN 等），会导致 Figma 导入报 fetch failed。
# 没有显式配置代理环境变量时，读取系统 HTTP/HTTPS 代理，并用 --use-env-proxy 交给 Node。
if [[ -z "${HTTPS_PROXY:-${https_proxy:-}}" ]]; then
  system_proxy=$(scutil --proxy 2>/dev/null | awk '/HTTPSEnable/{on=$3} /HTTPSProxy/{host=$3} /HTTPSPort/{port=$3} END{if(on=="1"&&host!=""&&port!="")print host":"port}')
  if [[ -n "$system_proxy" ]]; then
    export HTTPS_PROXY="http://$system_proxy" HTTP_PROXY="http://$system_proxy"
    export https_proxy="$HTTPS_PROXY" http_proxy="$HTTPS_PROXY"
  fi
fi
node_flags=()
if [[ -n "${HTTPS_PROXY:-${https_proxy:-}}" ]]; then
  existing_no_proxy=${NO_PROXY:-${no_proxy:-}}
  export NO_PROXY="127.0.0.1,localhost,::1${existing_no_proxy:+,$existing_no_proxy}"
  export no_proxy="$NO_PROXY"
  node_flags+=(--use-env-proxy)
fi
port=${VIBE_PORT:-8266}
address="http://127.0.0.1:$port"
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  print '需要 Node.js 22 或更新版本。安装后再次双击此文件。'
  read -r '?按回车关闭窗口。'
  exit 1
fi
# 用不随品牌/标题变化的页面结构识别工作台，避免改名后误判成「未启动」。
page=$(curl -fsS --max-time 2 "$address" 2>/dev/null || true)
if [[ "$page" == *'id="engine-global"'* ]]; then
  expected=$(sed -n 's/.*<title>\([^<]*\)<\/title>.*/\1/p' "$PWD/index.html" | head -1)
  if [[ -z "$expected" || "$page" == *"<title>$expected</title>"* ]]; then
    open "$address"
    exit 0
  fi
  # 端口上还挂着改代码 / 改名前的旧实例：关掉它再启动，才能看到最新界面。
  old_pid=$(lsof -ti tcp:"$port" -sTCP:LISTEN 2>/dev/null | head -1 || true)
  if [[ -n "$old_pid" ]]; then
    print "检测到旧版工作台仍在运行，正在重启以加载最新版本…"
    kill "$old_pid" 2>/dev/null || true
    for attempt in {1..20}; do
      curl -fsS --max-time 1 "$address" >/dev/null 2>&1 || break
      sleep 0.25
    done
  fi
  if curl -fsS --max-time 1 "$address" >/dev/null 2>&1; then
    open "$address"
    exit 0
  fi
fi
node "${node_flags[@]}" server.mjs &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
trap 'exit 0' INT TERM
for attempt in {1..30}; do
  if curl -fsS --max-time 1 "$address" >/dev/null 2>&1; then
    open "$address"
    wait "$server_pid"
    exit
  fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    wait "$server_pid"
  fi
  sleep 0.25
done
print "工作台启动超时。请确认端口 $port 未被占用。"
exit 1
