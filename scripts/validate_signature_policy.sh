#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
POLICY_PATH="${1:-config/signature-policy.release.json}"
PROFILE="${2:-}"

if [ -z "${PROFILE}" ]; then
  case "${POLICY_PATH}" in
    *signature-policy.release.json)
      PROFILE="release"
      ;;
    *signature-policy.dev.json)
      PROFILE="dev"
      ;;
    *)
      PROFILE="custom"
      ;;
  esac
fi

echo "[validate_signature_policy] validating ${POLICY_PATH} (profile=${PROFILE})"
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --workdir /workspace \
  --volume "${ROOT_DIR}:/workspace" \
  node:22-alpine \
  node tools/validate-signature-policy.mjs "${POLICY_PATH}" "${PROFILE}"
