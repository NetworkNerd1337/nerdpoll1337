#!/usr/bin/env bash
# Check the polling agent for network devices (docs/agent.md) as a device would
# run it: make its file in an already-built NerdPoll image, load that file into
# Docker, and start it with the run options a switch is given. It must join a
# real master with a join token in two parts, give up root, open no port, run a
# job, and keep its place over a restart. Nothing leaves this machine, and only
# what this script made is removed.
#
#   scripts/agent-smoke.sh nerdpoll1337:local
set -euo pipefail

IMAGE="${1:-}"
if [ -z "$IMAGE" ]; then
  echo "usage: scripts/agent-smoke.sh <image>" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NAME="nerdpoll-agent-smoke-$$"
OUT="$(mktemp -d)"
chmod 0777 "$OUT"
AGENT_IMAGE=""

cleanup() {
  docker rm -f "$NAME-master" "$NAME-agent" >/dev/null 2>&1 || true
  docker volume rm "$NAME" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  if [ -n "$AGENT_IMAGE" ]; then docker image rm "$AGENT_IMAGE" >/dev/null 2>&1 || true; fi
  rm -rf "$OUT"
}
trap cleanup EXIT

fail() {
  echo "agent smoke failed: $*" >&2
  docker logs "$NAME-master" >&2 || true
  docker logs "$NAME-agent" >&2 || true
  exit 1
}

wait_file() {
  local i
  for i in $(seq 1 120); do
    if [ -e "$OUT/$1" ]; then return 0; fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME-master")" != "true" ] && [ ! -e "$OUT/$1" ]; then return 1; fi
    sleep 1
  done
  return 1
}

field() { node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]))' "$OUT/package.json" "$1"; }

docker network create --internal "$NAME" >/dev/null
docker run -d --name "$NAME-master" --network "$NAME" --user 1001 --tmpfs /data:mode=0777 -v "$OUT:/out" \
  -v "$ROOT/scripts/agent-smoke-master.mjs:/smoke/master.mjs:ro" --entrypoint node "$IMAGE" --disable-warning=ExperimentalWarning /smoke/master.mjs >/dev/null
wait_file package.json || fail "the image did not make the agent's file"

FILE="$OUT/$(field name)"
[ "$(sha256sum "$FILE" | cut -d' ' -f1)" = "$(field sha256)" ] || fail "the file does not have the SHA-256 NerdPoll shows"
[ "$(stat -c %s "$FILE")" = "$(field size)" ] || fail "the file does not have the size NerdPoll shows"
docker load -i "$FILE" >/dev/null || fail "Docker does not load the file"
AGENT_IMAGE="$(field image)"
echo "ok: the file loads as $AGENT_IMAGE"

TOKEN="$(field token)"
# The options a switch is given: a folder that belongs to root, and the token in parts.
docker run -d --name "$NAME-agent" --network "$NAME" --memory 1024m --security-opt no-new-privileges -v "$NAME:/data" \
  -e NERDPOLL_NODE_NAME=switch-1 -e NERDPOLL_JOIN_1="${TOKEN:0:120}" -e NERDPOLL_JOIN_2="${TOKEN:120}" "$AGENT_IMAGE" >/dev/null
wait_file joined || fail "the agent did not join, or did not run a job"
echo "ok: it joined and ran a job"

in_agent() { docker exec "$NAME-agent" /bin/sh -c "$1"; }
for _ in 1 2 3 4 5 6 7 8 9 10; do
  # Read whole before grep -q, which stops at a match: in a pipe with pipefail, that counts as none.
  STATUS="$(in_agent status 2>/dev/null || true)"
  if grep -q "State: connected" <<<"$STATUS"; then break; fi
  sleep 1
done
grep -q "State: connected" <<<"$STATUS" || fail "status does not say that it is connected"
in_agent 'while read -r key real rest; do [ "$key" = "Uid:" ] && [ "$real" = 1001 ] && exit 0; done < /proc/1/status; exit 1' || fail "the agent still runs as root"
# State 0A is a listening socket. Docker's own DNS listens on 127.0.0.11 (0B00007F).
in_agent 'while read -r sl local remote state rest; do case "$state $local" in "0A 0B00007F:"*) ;; "0A "*) exit 1 ;; esac; done < /proc/net/tcp; [ -e /proc/net/tcp6 ] || exit 0; while read -r sl local remote state rest; do [ "$state" = 0A ] && exit 1; done < /proc/net/tcp6; exit 0' || fail "the agent listens on a port"
echo "ok: it gave up root and opened no port"
AGENT_LOG="$(docker logs "$NAME-agent" 2>&1)"
if grep -q "${TOKEN:0:60}" <<<"$AGENT_LOG"; then fail "the join token is in the agent's log"; fi

docker restart -t 15 "$NAME-agent" >/dev/null
touch "$OUT/restarted"
wait_file passed || fail "the agent did not come back after a restart"
echo "ok: it kept its place over a restart"
docker stats --no-stream --format 'memory: {{.MemUsage}}' "$NAME-agent"
