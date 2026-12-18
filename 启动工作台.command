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
port=${VIBE_PORT:-8267}
export VIBE_PORT="$port"
address="http://127.0.0.1:$port"
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  print '需要 Node.js 22 或更新版本。安装后再次双击此文件。'
  read -r '?按回车关闭窗口。'
  exit 1
fi
# 同一个端口保留浏览器里的本机项目。只在本目录的旧服务空闲时更新。
if response=$(curl -fsi --max-time 2 "$address" 2>/dev/null); then
  if [[ "$response" != *'id="engine-global"'* ]]; then
    print "端口 $port 正由其他服务使用，请在 config.env 里指定 VIBE_PORT。"
    exit 1
  fi
  expected=$(node --input-type=module -e 'import {workbenchBuildId} from "./lib/workbench-build.mjs"; console.log(await workbenchBuildId())')
  running=$(print -r -- "$response" | awk 'tolower($1)=="x-lucas-build:" {gsub(/\r/, "", $2); print $2; exit}')
  if [[ "$running" == "$expected" ]]; then
    open "$address"
    exit 0
  fi
  old_pid=$(lsof -ti tcp:"$port" -sTCP:LISTEN 2>/dev/null | head -1 || true)
  old_cwd=''
  if [[ -n "$old_pid" ]]; then
    old_cwd=$(lsof -a -p "$old_pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
  fi
  if [[ "$old_cwd" != "$(pwd -P)" ]]; then
    print "这个端口的工作台来自其他目录，请从对应目录启动。"
    open "$address"
    exit 0
  fi
  token=$(print -r -- "$response" | sed -n "s/^const token = '\([^']*\)';/\1/p" | head -1)
  active=$(curl -fsS --max-time 2 -H "X-Workbench-Session: $token" "$address/jobs/active" 2>/dev/null || true)
  android=$(curl -fsS --max-time 2 -H "X-Workbench-Session: $token" "$address/android/api/environment" 2>/dev/null || true)
  if ! print -r -- "$active" | node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{process.exit(JSON.parse(s).job===null?0:1)}catch{process.exit(1)}})' ||
     ! print -r -- "$android" | node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const d=JSON.parse(s);process.exit(d.busy===null&&!d.activePlans?0:1)}catch{process.exit(1)}})'; then
    print "当前工作台可能仍有任务。等任务结束后再次启动即可加载新版。"
    open "$address"
    exit 0
  fi
  print "正在加载新版工作台…"
  kill "$old_pid"
  for attempt in {1..20}; do
    curl -fsS --max-time 1 "$address" >/dev/null 2>&1 || break
    sleep 0.25
  done
  if curl -fsS --max-time 1 "$address" >/dev/null 2>&1; then
    print "旧工作台仍在退出，请稍后重试。"
    exit 1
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
