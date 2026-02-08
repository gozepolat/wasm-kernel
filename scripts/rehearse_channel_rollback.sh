#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "[rehearse_channel_rollback] running phase6 channel rollback rehearsal"
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --workdir /workspace \
  --volume "${ROOT_DIR}:/workspace" \
  node:22-alpine \
  sh -lc "npm run build && node --test --test-name-pattern '^phase6: channel rollback rehearsal reuses immutable artifacts without rewrite$' tests/phase6.hardening-lanes.test.mjs"
