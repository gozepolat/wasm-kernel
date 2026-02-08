#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "[storage_eviction_drill] running phase6 storage eviction recovery drill"
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --workdir /workspace \
  --volume "${ROOT_DIR}:/workspace" \
  node:22-alpine \
  sh -lc "npm run build && node --test --test-name-pattern '^phase6: storage eviction drill validates /pkg re-fetch and /data import restore$' tests/phase6.hardening-lanes.test.mjs"
