#!/bin/bash

set -a
[ -f .env ] && source .env

VERSION=$(grep -i 'version' pyproject.toml | sed 's/^ *version *= *//g' | tr -d '"')

#$(basename "$(pwd)")
DEBUG_PORT=${DEBUG_PORT:-5669}
HYDRA_FULL_ERROR=1
DEBUG_MODE=${DEBUG_MODE:-"false"}

WANDB_INIT_MODE=${WANDB_INIT_MODE:-"disabled"}

IMAGE_BASE=${IMAGE_BASE:-"web"}
IMAGE_HOST=${IMAGE_HOST:-"a4-p1-k8-03:5000"}
PLATFORM=${PLATFORM:-linux/amd64}

set +a
