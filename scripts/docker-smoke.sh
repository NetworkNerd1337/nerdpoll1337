#!/usr/bin/env bash
# Start an already-built image and check it the way an operator would run it:
# read-only root, no capabilities, uid 1001, data on a volume. Signs in,
# changes the first-start password, sets up the built-in admin's required
# two-factor sign-in, stores an SNMP credential, scans an SNMP
# agent that runs on the container's own loopback (nothing leaves the
# container), restarts, and checks that data persisted and secrets stayed
# encrypted. Removes only the containers, volume, and temp directory it creates.
#
#   scripts/docker-smoke.sh nerdpoll1337:local
set -euo pipefail

IMAGE="${1:-}"
if [ -z "$IMAGE" ]; then
  echo "usage: scripts/docker-smoke.sh <image>" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SUDO=""
if [ "$(id -u)" != "0" ]; then SUDO="sudo"; fi

NAME="nerdpoll-smoke-$$"
ROOT_NAME="${NAME}-root"
VOLUME="nerdpoll-smoke-$$"
PORT="${SMOKE_PORT:-18790}"
BASE="http://127.0.0.1:${PORT}"
JAR="$(mktemp)"
ROOT_DIR=""
# Placeholders only. Never a real password or community string.
FIRST_PASSWORD="Placeholder-Smoke-Pass-1"
NEW_PASSWORD="Placeholder-Smoke-Pass-2"
COMMUNITY="placeholder-smoke-community"

cleanup() {
  docker rm -f "$NAME" "$ROOT_NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
  rm -f "$JAR"
  if [ -n "$ROOT_DIR" ]; then $SUDO rm -rf "$ROOT_DIR"; fi
}
trap cleanup EXIT

fail() {
  echo "smoke failed: $*" >&2
  docker logs "$NAME" >&2 2>/dev/null || true
  exit 1
}

run_app() {
  local name="$1"
  shift
  docker run -d \
    --name "$name" \
    --read-only \
    --tmpfs /tmp \
    --security-opt no-new-privileges \
    --cap-drop ALL \
    -p "127.0.0.1:${PORT}:8790" \
    "$@" \
    "$IMAGE" >/dev/null
}

wait_http() {
  local i
  for i in $(seq 1 40); do
    if curl -fsS "${BASE}/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

wait_docker_health() {
  local i status=""
  for i in $(seq 1 60); do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$NAME")"
    if [ "$status" = "healthy" ]; then return 0; fi
    sleep 1
  done
  fail "container health is ${status:-missing}"
}

# api METHOD PATH [JSON]. Prints the body; fails on a non-2xx status.
api() {
  local method="$1" path="$2" body="${3:-}" out code
  out="$(mktemp)"
  local args=(-sS -o "$out" -w '%{http_code}' -X "$method" -b "$JAR" -c "$JAR" -H "Origin: ${BASE}")
  if [ -n "$body" ]; then args+=(-H "Content-Type: application/json" --data-binary "$body"); fi
  code="$(curl "${args[@]}" "${BASE}/api${path}")" || { rm -f "$out"; fail "curl ${method} ${path}"; }
  if [ "$code" -lt 200 ] || [ "$code" -ge 300 ]; then
    echo "HTTP ${code} from ${method} ${path}:" >&2
    cat "$out" >&2
    rm -f "$out"
    fail "${method} ${path}"
  fi
  cat "$out"
  rm -f "$out"
}

code_of() {
  curl -s -o /dev/null -w '%{http_code}' "$@"
}

# totp BASE32 [OFFSET_SECONDS]: the RFC 6238 code an authenticator app shows.
totp() {
  node -e '
const [secret, offset = "0"] = process.argv.slice(1);
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let bits = "";
for (const c of secret) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
const counter = Buffer.alloc(8);
counter.writeBigUInt64BE(BigInt(Math.floor((Date.now() / 1000 + Number(offset)) / 30)));
const h = require("node:crypto").createHmac("sha1", key).update(counter).digest();
const o = h[h.length - 1] & 15;
console.log(String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"));' "$@"
}

json() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const v=JSON.parse(s);const r=new Function("b","return ("+process.argv[1]+")")(v);if(r===false)process.exit(1);if(r!==true&&r!==undefined)console.log(r)})' "$1"
}

docker compose config --quiet
echo "compose config ok"

run_app "$NAME" -v "${VOLUME}:/data" -e NERDPOLL_ADMIN_PASSWORD="$FIRST_PASSWORD"
wait_http || fail "health did not answer on ${BASE}"
wait_docker_health
api GET /health | json 'b.ok === true && b.name === "NerdPoll1337" && b.install === "docker"'
echo "health ok"

echo "headers and refusals"
HEADERS="$(curl -sSI "${BASE}/")"
grep -qi "^content-security-policy: default-src 'self'" <<<"$HEADERS" || fail "CSP header"
grep -qi "^x-frame-options: DENY" <<<"$HEADERS" || fail "X-Frame-Options"
test "$(code_of "${BASE}/api/devices")" = "401" || fail "unauthenticated API not refused"
test "$(code_of -X POST -H 'Content-Type: application/json' -H 'Origin: http://evil.example' --data '{}' "${BASE}/api/auth/login")" = "403" \
  || fail "cross-origin write not refused"

echo "runtime: Node.js 24.11 or later with OpenSSL 3.5 (post-quantum TLS key exchange)"
docker exec "$NAME" node -e '
const [major, minor] = process.versions.node.split(".").map(Number);
const [sslMajor, sslMinor] = process.versions.openssl.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 11)) { console.error("node " + process.versions.node); process.exit(1); }
if (sslMajor < 3 || (sslMajor === 3 && sslMinor < 5)) { console.error("openssl " + process.versions.openssl); process.exit(1); }' \
  || fail "the image's Node.js or OpenSSL is too old"

echo "process and file permissions"
test "$(docker exec "$NAME" id -u)" = "1001" || fail "not uid 1001"
test "$(docker exec "$NAME" awk '/^Uid:/ {print $2; exit}' /proc/1/status)" = "1001" || fail "PID 1 not uid 1001"
test "$(docker exec "$NAME" stat -c %a /data)" = "700" || fail "/data mode"
for file in nerdpoll.db secret.key; do
  test "$(docker exec "$NAME" stat -c %a "/data/$file")" = "600" || fail "/data/$file mode"
done
if docker exec "$NAME" sh -c 'test -e /app/server/node_modules/typescript -o -e /app/server/src -o -e /app/server/test -o -e /ccr-ca.crt'; then
  fail "dev tools, source, or tests are in the runtime image"
fi
if docker exec "$NAME" sh -c 'touch /app/server/dist/index.js' >/dev/null 2>&1; then
  fail "the application tree is writable"
fi

echo "sign in, forced password change"
api POST /auth/login "{\"username\":\"admin\",\"password\":\"${FIRST_PASSWORD}\"}" | json 'b.user && b.user.mustChangePassword === true'
test "$(code_of -b "$JAR" "${BASE}/api/devices")" = "403" || fail "API open before the password change"
api POST /profile/password "{\"currentPassword\":\"${FIRST_PASSWORD}\",\"newPassword\":\"${NEW_PASSWORD}\"}" >/dev/null
api GET /auth/me | json 'b.user.username === "admin" && b.user.mustChangePassword === false && b.user.mfaSetupRequired === true'

echo "the built-in admin must set up two-factor sign-in"
test "$(code_of -b "$JAR" "${BASE}/api/devices")" = "403" || fail "API open before two-factor setup"
MFA_SECRET="$(api POST /profile/mfa/setup "{\"password\":\"${NEW_PASSWORD}\"}" | json 'b.secret')"
RECOVERY_CODE="$(api POST /profile/mfa/enable "{\"code\":\"$(totp "$MFA_SECRET" -30)\"}" | json 'b.user.mfaEnabled === true && b.user.mfaSetupRequired === false ? b.recoveryCodes[0] : false')"
test "$(code_of -b "$JAR" "${BASE}/api/devices")" = "200" || fail "API still closed after two-factor setup"

echo "credential is stored encrypted and never returned"
CRED_ID="$(api POST /credentials "{\"name\":\"Smoke v2c\",\"kind\":\"snmp_v2c\",\"secrets\":{\"secret\":\"${COMMUNITY}\"}}" | json '(b.credential || b).id')"
if api GET /credentials | grep -q "$COMMUNITY"; then fail "the API returned a community string"; fi
docker exec "$NAME" node -e '
const fs = require("node:fs");
const needle = process.argv[1];
for (const name of fs.readdirSync("/data")) {
  if (fs.readFileSync("/data/" + name).includes(needle)) { console.error("plaintext secret in /data/" + name); process.exit(1); }
}' "$COMMUNITY" || fail "a secret is stored in plain text"

echo "real SNMP scan against an agent on the container's loopback"
docker exec -d "$NAME" node -e '
const snmp = require("/app/server/node_modules/net-snmp");
const agent = snmp.createAgent({ port: 16161, address: "127.0.0.1" }, () => {});
agent.getAuthorizer().addCommunity(process.argv[1]);
const mib = agent.getMib();
const T = snmp.ObjectType;
for (const [name, oid, type, value] of [
  ["sysDescr", "1.3.6.1.2.1.1.1", T.OctetString, "Arista Networks EOS version 4.32.2F running on an Arista DCS-7050SX3-48YC8"],
  ["sysObjectID", "1.3.6.1.2.1.1.2", T.OID, "1.3.6.1.4.1.30065.1.3011.7050.3741.48"],
  ["sysUpTime", "1.3.6.1.2.1.1.3", T.TimeTicks, 360000],
  ["sysName", "1.3.6.1.2.1.1.5", T.OctetString, "leaf1.example.com"],
]) {
  mib.registerProvider({ name, type: snmp.MibProviderType.Scalar, oid, scalarType: type, maxAccess: snmp.MaxAccess["read-only"] });
  mib.setScalarValue(name, value);
}
setTimeout(() => process.exit(0), 120000);' "$COMMUNITY"
sleep 1
NET_ID="$(api POST /networks "{\"name\":\"Smoke loopback\",\"targets\":\"127.0.0.1\",\"snmpCredentialIds\":[${CRED_ID}],\"snmpPort\":16161,\"snmpTimeoutMs\":1000,\"snmpRetries\":0}" | json '(b.network || b).id')"
RUN_ID="$(api POST "/networks/${NET_ID}/scan" '{}' | json '(b.run || b).id')"
STATUS=""
for i in $(seq 1 30); do
  STATUS="$(api GET "/scans/${RUN_ID}" | json 'b.run.status')"
  case "$STATUS" in queued|running) sleep 1 ;; *) break ;; esac
done
test "$STATUS" = "completed" || fail "scan ended ${STATUS}"
api GET "/devices?search=leaf1" | json 'b.total === 1 && b.items[0].vendor === "Arista Networks" && /EOS/.test(b.items[0].platform)'
if docker logs "$NAME" 2>&1 | grep -q -e "$COMMUNITY" -e "$NEW_PASSWORD" -e "$FIRST_PASSWORD" -e "$MFA_SECRET"; then
  fail "a secret appeared in the container log"
fi

echo "SIGTERM stops cleanly and data persists"
docker stop "$NAME" >/dev/null
test "$(docker inspect -f '{{.State.ExitCode}}' "$NAME")" = "0" || fail "exit code after SIGTERM"
docker start "$NAME" >/dev/null
wait_http || fail "health after restart"
rm -f "$JAR"
JAR="$(mktemp)"
api POST /auth/login "{\"username\":\"admin\",\"password\":\"${NEW_PASSWORD}\"}" | json 'b.mfaRequired === true'
api POST /auth/mfa "{\"code\":\"${RECOVERY_CODE}\"}" | json 'b.user.mustChangePassword === false && b.user.mfaEnabled === true'
api GET "/devices?search=leaf1" | json 'b.total === 1'

echo "a root-owned bind mount stops with a clear message"
docker stop "$NAME" >/dev/null
ROOT_DIR="$(mktemp -d)"
$SUDO chown root:root "$ROOT_DIR"
$SUDO chmod 755 "$ROOT_DIR"
docker run --name "$ROOT_NAME" --read-only --tmpfs /tmp --cap-drop ALL -v "${ROOT_DIR}:/data" "$IMAGE" >/dev/null 2>&1 || true
test "$(docker inspect -f '{{.State.ExitCode}}' "$ROOT_NAME")" = "1" || fail "unwritable data dir did not exit 1"
docker logs "$ROOT_NAME" 2>&1 | grep -q "1001:1001" || fail "no chown hint for an unwritable data dir"
if [ -n "$(find "$ROOT_DIR" -mindepth 1 -print -quit)" ]; then fail "the root-owned bind mount was modified"; fi

echo "smoke ok (${IMAGE})"
