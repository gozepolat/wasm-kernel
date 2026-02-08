#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
POLICY_PATH="${1:-config/signature-policy.release.json}"

echo "[validate_signature_policy] validating ${POLICY_PATH}"
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --workdir /workspace \
  --volume "${ROOT_DIR}:/workspace" \
  node:22-alpine \
  sh -lc "node tools/validate-signature-policy.mjs ${POLICY_PATH}"
