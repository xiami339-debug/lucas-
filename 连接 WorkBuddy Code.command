#!/bin/zsh
set -u
cd -- "$(dirname -- "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/ChatGPT.app/Contents/Resources:$PATH"
export CODEBUDDY_CONFIG_DIR="$PWD/.workspace/workbuddy-code/account"
export CODEBUDDY_DISABLE_PROXY_CONFIG_FILE=1
export DISABLE_AUTOUPDATER=1
cli="$PWD/.workspace/workbuddy-code/node_modules/.bin/codebuddy"
if [[ ! -x "$cli" ]]; then
  print '本机工作台没有找到 WorkBuddy Code CLI。'
  print "期望路径：$cli"
  print '这个文件由工作台自带，若已丢失，请让 Codex 重新生成包装器。'
  read -r '?按回车关闭窗口。'
  exit 1
fi
mkdir -p -- "$CODEBUDDY_CONFIG_DIR"
print '即将进入 WorkBuddy Code。'
print ''
print '请在窗口里输入  /login  并回车，按提示在浏览器完成授权。'
print '登录成功后输入  /exit  退出，然后回到工作台选择「WorkBuddy Code 直连」。'
print ''
cd -- "$CODEBUDDY_CONFIG_DIR"
"$cli" --tools StructuredOutput --strict-mcp-config --setting-sources '' --permission-mode dontAsk
status=$?
print ''
if (( status == 0 )); then
  print 'WorkBuddy Code 已正常退出。'
else
  print "WorkBuddy Code 退出码 $status。若登录失败，请把上面几行报错发给 Codex。"
fi
read -r '?按回车关闭窗口。'
