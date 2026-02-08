#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKERFILE="${ROOT_DIR}/docker_build/Dockerfile"
IMAGE_NAME="${IMAGE_NAME:-web-kernel-phase0}"
PORT="${PORT:-8080}"
MODE="${1:-loop}"

usage() {
  cat <<EOF
Usage: ./run.sh [loop|test|build|serve|clean]

  loop   Build and run smoke tests in Docker (default)
  test   Alias for loop
  build  Build dist locally inside a disposable Node container
  serve  Build runtime image and serve dist on http://localhost:${PORT}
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
  serve)
    echo "[run.sh] building runtime image and starting server"
    docker_build_runtime_stage
    docker run --rm -p "${PORT}:8080" "${IMAGE_NAME}:runtime"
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
