#!/usr/bin/env bash
# Restart the local Juno server with an empty store so every take starts clean.
# Run from the repo root. Needs a built app (.output) and the API keys in the environment.
set -e
pkill -f "^node .output/server" || true
sleep 1
rm -f demo/juno-ndemo/.store.json
NODE_USE_ENV_PROXY=1 PORT=3123 EVE_STORE_FILE="$PWD/demo/juno-ndemo/.store.json" AUTH_SECRET=demo-only \
  setsid nohup node .output/server/index.mjs > demo/juno-ndemo/.server.log 2>&1 < /dev/null &
for i in $(seq 1 40); do curl -s --noproxy '*' -o /dev/null http://localhost:3123/ && exit 0; sleep 0.5; done
echo "server did not start" >&2; exit 1
