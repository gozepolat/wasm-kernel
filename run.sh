#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKERFILE="${ROOT_DIR}/docker_build/Dockerfile"
IMAGE_NAME="${IMAGE_NAME:-web-kernel-phase0}"
PORT="${PORT:-8080}"
MODE="${1:-loop}"

usage() {
  cat <<EOF
Usage: ./run.sh [loop|test|build|serve|serve-performance|hardening|clean]

  loop   Build and run smoke tests in Docker (default)
  test   Alias for loop
  build  Build dist locally inside a disposable Node container
  serve  Build runtime image and serve dist on http://localhost:${PORT}
  serve-performance  Serve dist with COOP/COEP headers for performance mode on http://localhost:${PORT}
  hardening  Run Phase 6 hardening drill scripts (storage eviction, rollback rehearsal, signature policy validation)
  clean  Remove local dist output
EOF
}

docker_build_test_stage() {
  docker build \
    --file "${DOCKERFILE}" \
    --target test \
    --tag "${IMAGE_NAME}:test" \
    "${ROOT_DIR}"
}

docker_build_runtime_stage() {
  docker build \
    --file "${DOCKERFILE}" \
    --target runtime \
    --tag "${IMAGE_NAME}:runtime" \
    "${ROOT_DIR}"
}

port_in_use() {
  local port="$1"
  ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$"
}

pick_available_port() {
  local requested="$1"
  local candidate="${requested}"
  local max_tries=100
  local tries=0

  while port_in_use "${candidate}"; do
    tries=$((tries + 1))
    if [ "${tries}" -ge "${max_tries}" ]; then
      return 1
    fi
    candidate=$((candidate + 1))
  done

  echo "${candidate}"
}

case "${MODE}" in
  loop|test)
    echo "[run.sh] build -> test in Docker"
    docker_build_test_stage
    ;;
  build)
    echo "[run.sh] building dist inside Node container"
    docker run --rm \
      --user "$(id -u):$(id -g)" \
      --workdir /workspace \
      --volume "${ROOT_DIR}:/workspace" \
      node:22-alpine \
      npm run build
    ;;
  serve|serve-performance)
    echo "[run.sh] building runtime image and starting server"
    docker_build_runtime_stage
    SERVE_PORT="${PORT}"
    if port_in_use "${SERVE_PORT}"; then
      ALT_PORT="$(pick_available_port "${SERVE_PORT}" || true)"
      if [ -z "${ALT_PORT}" ]; then
        echo "[run.sh] no available host port found starting from ${SERVE_PORT}"
        exit 1
      fi
      echo "[run.sh] host port ${SERVE_PORT} is in use, using ${ALT_PORT} instead"
      SERVE_PORT="${ALT_PORT}"
    fi
    echo "[run.sh] serving on http://localhost:${SERVE_PORT}"
    if [ "${MODE}" = "serve-performance" ]; then
      echo "[run.sh] enabling COOP/COEP headers (performance mode)"
      docker run --rm \
        -e WEB_KERNEL_PERF_HEADERS=1 \
        -p "${SERVE_PORT}:8080" \
        "${IMAGE_NAME}:runtime"
    else
      docker run --rm -p "${SERVE_PORT}:8080" "${IMAGE_NAME}:runtime"
    fi
    ;;
  hardening)
    echo "[run.sh] running phase6 hardening drills"
    "${ROOT_DIR}/scripts/storage_eviction_drill.sh"
    "${ROOT_DIR}/scripts/rehearse_channel_rollback.sh"
    "${ROOT_DIR}/scripts/validate_signature_policy.sh" "config/signature-policy.release.json" "release"
    "${ROOT_DIR}/scripts/validate_signature_policy.sh" "config/signature-policy.dev.json" "dev"
    ;;
  clean)
    echo "[run.sh] removing dist"
    rm -rf "${ROOT_DIR}/dist"
    ;;
  *)
    usage
    exit 1
    ;;
esac
