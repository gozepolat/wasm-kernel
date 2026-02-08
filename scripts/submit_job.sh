#!/usr/bin/env bash
set -euo pipefail

# Wrapper to submit a job from the repo root.
BUILD_IMAGE=${BUILD_IMAGE:-"yes"}
NNODES=${NNODES:-1}
NGPUS=${NGPUS:-1}
SCRIPT_PATH=${SCRIPT_PATH:-scripts/web.sh}
SUFFIX=${SUFFIX:-"manual"}
DEBUG_MODE=${DEBUG_MODE:-"true"}

export BUILD_IMAGE NNODES NGPUS SCRIPT_PATH SUFFIX DEBUG_MODE

bash run.sh
