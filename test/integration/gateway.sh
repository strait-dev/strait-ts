#!/bin/bash
# Builds the Strait server, starts it with its Postgres and Redis, and runs the live tests of this folder against it:
# the worker of the packed SDK on Node 22, 24 and 26, Bun and Deno, over the real gateway, checkDeploy on runs that wait
# there, and `register` with every setting of a job and a workflow.
#
# For Linux, with bun, go, docker, git, curl and jq. It puts Node and Deno in $WORK when they are missing. Nothing is
# left running at the end.
#
#   STRAIT_SERVER_REF  the branch, tag or commit of strait-dev/strait to build (default: master)
#   STRAIT_TS_TARBALL  a tarball of the SDK to test, in place of one packed from this checkout
#   STRAIT_LIVE_TESTS  the test files to run (default: test/integration, all of them)
#   WORK               where the server and the runtimes go (default: ~/.cache/strait-gateway-test)
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
work=${WORK:-$HOME/.cache/strait-gateway-test}
ref=${STRAIT_SERVER_REF:-master}
log=$work/server.log
postgres=strait-gateway-test-postgres
redis=strait-gateway-test-redis
server=
objects=
mkdir -p "$work"

say() { printf '== %s\n' "$*"; }

cleanup() {
  local status=$?
  if [ -n "$server" ]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  if [ -n "$objects" ]; then
    kill "$objects" 2>/dev/null || true
  fi
  docker rm -f "$postgres" "$redis" >/dev/null 2>&1 || true
  if [ "$status" -ne 0 ] && [ -f "$log" ]; then
    say "the end of the server log"
    tail -40 "$log"
  fi
}
trap cleanup EXIT

case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unknown machine $(uname -m)" >&2; exit 1 ;;
esac

# Sets STRAIT_NODE_<major> to the newest Node of that major.
install_node() {
  local major=$1 dist file folder
  folder=$work/node-$major
  if [ ! -x "$folder/bin/node" ]; then
    dist=https://nodejs.org/dist/latest-v$major.x
    file=$(curl -fsSL "$dist/SHASUMS256.txt" | grep "linux-$arch.tar.gz\$")
    mkdir -p "$folder"
    (cd "$work" && curl -fsSLO "$dist/${file##* }" && echo "$file" | sha256sum -c --quiet -)
    tar -xzf "$work/${file##* }" -C "$folder" --strip-components=1
  fi
  export "STRAIT_NODE_$major=$folder/bin/node"
  "$folder/bin/node" --version
}

say "runtimes"
install_node 22
install_node 24
install_node 26
if [ -z "${STRAIT_DENO:-}" ]; then
  [ -x "$work/deno/bin/deno" ] ||
    (cd "$work" && curl -fsSL https://deno.land/install.sh | DENO_INSTALL=$work/deno sh -s -- --yes --no-modify-path >/dev/null 2>&1)
  export STRAIT_DENO=$work/deno/bin/deno
fi
"$STRAIT_DENO" --version | head -1
echo "bun $(bun --version)"

say "the Strait server at $ref"
[ -d "$work/strait/.git" ] || git clone -q --filter=blob:none --no-checkout https://github.com/strait-dev/strait "$work/strait"
git -C "$work/strait" fetch -q origin "$ref"
git -C "$work/strait" checkout -q --detach FETCH_HEAD
git -C "$work/strait" log -1 --format='%H %s'
(cd "$work/strait/apps/strait" && go build -o "$work/strait-server" ./cmd/strait)

say "Postgres and Redis"
docker rm -f "$postgres" "$redis" >/dev/null 2>&1 || true
docker run -d --name "$postgres" -p 127.0.0.1:25432:5432 \
  -e POSTGRES_USER=strait -e POSTGRES_PASSWORD=strait -e POSTGRES_DB=strait postgres:19.0 >/dev/null
docker run -d --name "$redis" -p 127.0.0.1:26379:6379 redis:8.12.2-alpine >/dev/null
for _ in $(seq 60); do
  # The first start of the image listens on its socket only, so ask over TCP.
  docker exec "$postgres" pg_isready -q -h 127.0.0.1 -U strait && break
  sleep 1
done

# Development values: the server and its data live only as long as this script.
export STRAIT_ENV=development MODE=all PORT=18080 LOG_FORMAT=text
export DATABASE_URL="postgres://strait:strait@127.0.0.1:25432/strait?sslmode=disable" DATABASE_ALLOW_INSECURE_LOCAL=true
export REDIS_URL=redis://127.0.0.1:26379
export INTERNAL_SECRET=local-dev-internal-secret-change-me
export JWT_SIGNING_KEY=local-dev-jwt-signing-key-change-me-32chars
export ENCRYPTION_KEY=0123456789abcdef0123456789abcdef
export GRPC_PORT=15051 GRPC_ALLOW_PLAINTEXT=true
# The server calls the `serve()` handler of the tests on 127.0.0.1.
export ALLOW_PRIVATE_ENDPOINTS=true
# The default is 10 triggers a minute, fewer than the tests make.
export RATE_LIMIT_REQUESTS=100000 TRIGGER_RATE_LIMIT_REQUESTS=1000

# Large values of runs go to a bucket in memory.
export BLOB_S3_BUCKET=values BLOB_S3_ENDPOINT=http://127.0.0.1:19000 BLOB_S3_REGION=us-east-1
export AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local

say "start"
bun "$root/test/integration/objects.ts" 19000 &
objects=$!
"$work/strait-server" serve >"$log" 2>&1 &
server=$!
for _ in $(seq 120); do
  curl -fsS "http://127.0.0.1:$PORT/health/ready" >/dev/null 2>&1 && break
  kill -0 "$server" 2>/dev/null || { echo "the server stopped" >&2; exit 1; }
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$PORT/health/ready"
echo
key=$("$work/strait-server" seed-dev 2>>"$log" | jq -r .api_key)

say "the live tests"
cd "$root"
[ -d node_modules ] || bun install --frozen-lockfile
STRAIT_TEST_INTEGRATION=1 STRAIT_API_URL=http://localhost:$PORT STRAIT_WORKER_ADDR=http://localhost:$GRPC_PORT \
  STRAIT_API_KEY=$key bun test ${STRAIT_LIVE_TESTS:-test/integration}
