
SCRIPT_PATH=${1:-scripts/web.sh}

export EXP_NAME="${SLURM_JOB_ID}_${EXP_NAME}"

echo "$RDZV_ENDPOINT_IP"
echo "Running script: $SCRIPT_PATH with NNODES=$NNODES NGPUS=$NGPUS for EXP_NAME=$EXP_NAME"

export WANDB_DIR=${WANDB_DIR:-"artifacts/${VERSION}/${PROBLEM_NAME}/${EXP_NAME}"}
mkdir -p "$WANDB_DIR"

export ARTIFACTS_DIR=${ARTIFACTS_DIR:-"artifacts/${VERSION}/${PROBLEM_NAME}/${EXP_NAME}"}
mkdir -p "${ARTIFACTS_DIR}"

export EXP_ARGS
export WANDB_INIT_MODE

export PYANNOTE_METRICS_ENABLED=0

bash ${SCRIPT_PATH} 2>&1 | tee -a \
   "${ARTIFACTS_DIR}/${EXP_NAME}.log"
