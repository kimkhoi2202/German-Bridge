#!/usr/bin/env bash
set -euo pipefail

CHECKPOINT_ID="${1:-champion-pro-6p-fullstrength-v2-h768-bs2048-bw150-cal180-av16-e14}"
CHECKPOINT="${2:-ai-checkpoints/${CHECKPOINT_ID}.pt}"
BASELINE_PORTFOLIO="${BASELINE_PORTFOLIO:-ai-runs/fair-portfolio-screen-delta00417-antiunderbid-v1-cap10/manifest.json}"
EXPLOIT_DATASET="${EXPLOIT_DATASET:-ai-data/production-human-6p-champion-full-kh75sm60gsc78vnrpm7tq5dz5h875zyj.bidfix-v1.jsonl}"
PLAYERS="${PLAYERS:-6}"
MATCHES_PER_CONFIG="${MATCHES_PER_CONFIG:-512}"
SEED="${SEED:-7401}"
POLICY_LOGIT_WEIGHT="${POLICY_LOGIT_WEIGHT:-0.01}"
PYTHON="${PYTHON:-.venv-anyscale/bin/python}"

if [[ ! -f "${CHECKPOINT}" ]]; then
  echo "Checkpoint not found: ${CHECKPOINT}" >&2
  exit 1
fi

RUN_DIR="ai-runs/${CHECKPOINT_ID}"
mkdir -p "${RUN_DIR}"

"${PYTHON}" -m training.scripts.arena_eval \
  --checkpoint "${CHECKPOINT}" \
  --players "${PLAYERS}" \
  --matches-per-config "${MATCHES_PER_CONFIG}" \
  --seed "${SEED}" \
  --policy-logit-weight "${POLICY_LOGIT_WEIGHT}" \
  --out "${RUN_DIR}/arena-candidate-${PLAYERS}p-${MATCHES_PER_CONFIG}.json"

if [[ -f "${BASELINE_PORTFOLIO}" ]]; then
  "${PYTHON}" -m training.scripts.portfolio_arena_eval \
    --manifest "${BASELINE_PORTFOLIO}" \
    --players "${PLAYERS}" \
    --matches-per-config "${MATCHES_PER_CONFIG}" \
    --seed "${SEED}" \
    --out "${RUN_DIR}/arena-production-portfolio-${PLAYERS}p-${MATCHES_PER_CONFIG}.json"
fi

if [[ -f "${BASELINE_PORTFOLIO}" && -f "${EXPLOIT_DATASET}" ]]; then
  "${PYTHON}" -m training.scripts.human_exploit_benchmark \
    --dataset "${EXPLOIT_DATASET}" \
    --baseline-portfolio "${BASELINE_PORTFOLIO}" \
    --baseline-label production-portfolio \
    --candidate-checkpoint "${CHECKPOINT}" \
    --candidate-label "${CHECKPOINT_ID}" \
    --players "${PLAYERS}" \
    --policy-logit-weight "${POLICY_LOGIT_WEIGHT}" \
    --out "${RUN_DIR}/human-exploit-vs-production-portfolio.json"
fi
