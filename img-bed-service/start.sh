#!/usr/bin/env bash
#
# img-bed-service 启动脚本
#
#   ./start.sh [start]     后台启动（默认；nohup，PID/日志在 .run 目录）
#   ./start.sh run         前台运行（Ctrl+C 退出，适合调试或交给 systemd 托管）
#   ./start.sh stop        停止后台进程
#   ./start.sh restart     重启
#   ./start.sh status      查看运行状态（含 /healthz 探测）
#
# 配置读取同目录 .env（可用 IMG_ENV_FILE 指定其它文件）；shell 里已有的同名
# 环境变量优先于 .env。运行时文件（pid / log）放在 .run/，已被 .gitignore 忽略。
#
# 常用覆盖示例：
#   IMG_PORT=8799 ./start.sh run
#   IMG_LOG_FILE=/var/log/img-bed.log ./start.sh start

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${IMG_ENV_FILE:-$DIR/.env}"
RUN_DIR="${IMG_RUN_DIR:-$DIR/.run}"
PID_FILE="${IMG_PID_FILE:-$RUN_DIR/img-bed.pid}"
LOG_FILE="${IMG_LOG_FILE:-$RUN_DIR/img-bed.log}"
DEFAULT_PORT=8787

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
}

# 找 node：优先 PATH，其次 nvm 当前版本
resolve_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  local candidate="${NVM_DIR:-$HOME/.nvm}/versions/node"
  if [ -d "$candidate" ]; then
    local latest
    latest="$(ls -1 "$candidate" 2>/dev/null | sort -V | tail -n 1)"
    if [ -n "$latest" ] && [ -x "$candidate/$latest/bin/node" ]; then
      echo "$candidate/$latest/bin/node"
      return 0
    fi
  fi
  return 1
}

NODE_BIN="$(resolve_node || true)"

# 从 .env 读一个键的值（只做简单解析，用来取端口做探测；真正加载交给 node --env-file）
env_value() {
  local key="$1" fallback="$2" value=""
  if [ -f "$ENV_FILE" ]; then
    value="$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//")"
  fi
  if [ -n "${!key:-}" ]; then
    value="${!key}"
  fi
  echo "${value:-$fallback}"
}

port() { env_value "IMG_PORT" "$DEFAULT_PORT"; }
host() { env_value "IMG_HOST" "127.0.0.1"; }

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

health() {
  local h p
  h="$(host)"
  p="$(port)"
  [ "$h" = "0.0.0.0" ] || [ "$h" = "::" ] && h="127.0.0.1"
  if command -v curl >/dev/null 2>&1; then
    curl --noproxy '*' -fsS -m 3 "http://${h}:${p}/healthz" 2>/dev/null
  elif command -v node >/dev/null 2>&1; then
    "$NODE_BIN" -e "fetch('http://${h}:${p}/healthz').then(r=>r.text()).then(t=>process.stdout.write(t)).catch(()=>process.exit(1))" 2>/dev/null
  fi
}

check_env() {
  if [ -z "$NODE_BIN" ]; then
    echo "[start.sh] 找不到 node（需要 Node >= 20）。请把 node 加入 PATH 或安装 nvm。" >&2
    exit 1
  fi
  if [ ! -f "$ENV_FILE" ]; then
    echo "[start.sh] 找不到配置文件 $ENV_FILE" >&2
    echo "[start.sh] 先执行：cp .env.example .env，并至少填写 IMG_UPLOAD_TOKEN" >&2
    exit 1
  fi
  if ! grep -qE '^IMG_UPLOAD_TOKEN=.+' "$ENV_FILE" && [ -z "${IMG_UPLOAD_TOKEN:-}" ]; then
    echo "[start.sh] $ENV_FILE 里没有 IMG_UPLOAD_TOKEN，服务会启动失败" >&2
    exit 1
  fi
}

do_start() {
  check_env
  if is_running; then
    echo "[start.sh] 已在运行 (pid $(cat "$PID_FILE"))，监听 $(host):$(port)"
    return 0
  fi
  mkdir -p "$(dirname "$PID_FILE")" "$(dirname "$LOG_FILE")"
  rm -f "$PID_FILE"
  (
    cd "$DIR"
    nohup "$NODE_BIN" --env-file="$ENV_FILE" "$DIR/src/server.js" >>"$LOG_FILE" 2>&1 &
    echo $! >"$PID_FILE"
  )
  # 等端口就绪（启动时会先尝试同步远端仓库，可能稍慢）；期间进程退出说明启动失败
  local ready=""
  for _ in $(seq 1 50); do
    if ! is_running; then break; fi
    if ready="$(health)"; then break; fi
    sleep 0.2
  done
  if ! is_running; then
    echo "[start.sh] 启动失败，最近日志：" >&2
    tail -n 20 "$LOG_FILE" 2>/dev/null >&2 || true
    rm -f "$PID_FILE"
    exit 1
  fi
  local h p
  h="$(host)"
  p="$(port)"
  echo "[start.sh] 已启动 (pid $(cat "$PID_FILE"))，日志 $LOG_FILE"
  echo "[start.sh] 上传接口：http://${h}:${p}/   探活：/healthz"
  if [ -n "$ready" ]; then
    echo "[start.sh] /healthz: $ready"
  fi
}

do_run() {
  check_env
  echo "[start.sh] 前台运行，Ctrl+C 退出"
  cd "$DIR"
  exec "$NODE_BIN" --env-file="$ENV_FILE" "$DIR/src/server.js"
}

do_stop() {
  if ! is_running; then
    echo "[start.sh] 未在运行"
    rm -f "$PID_FILE"
    return 0
  fi
  local pid
  pid="$(cat "$PID_FILE")"
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
    sleep 0.2
  fi
  rm -f "$PID_FILE"
  echo "[start.sh] 已停止 (pid $pid)"
}

do_status() {
  if is_running; then
    echo "[start.sh] 运行中 (pid $(cat "$PID_FILE"))，监听 $(host):$(port)"
    local body
    if body="$(health)"; then
      echo "[start.sh] /healthz: $body"
    else
      echo "[start.sh] /healthz 无响应"
    fi
  else
    echo "[start.sh] 未在运行"
    return 1
  fi
}

case "${1:-start}" in
  start) do_start ;;
  run|fg) do_run ;;
  stop) do_stop ;;
  restart)
    do_stop
    do_start
    ;;
  status) do_status ;;
  -h|--help|help) usage ;;
  *)
    echo "[start.sh] 未知命令: $1" >&2
    usage >&2
    exit 2
    ;;
esac
