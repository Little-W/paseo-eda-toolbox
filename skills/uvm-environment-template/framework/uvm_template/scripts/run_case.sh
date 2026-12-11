#!/usr/bin/env bash
set -euo pipefail
case_name="${1:?usage: run_case.sh <case> [plusargs]}"
shift
tc="test_lib/${case_name}/${case_name}.tc"
[[ -f "$tc" ]] || { echo "Missing $tc" >&2; exit 2; }
args=()
while IFS= read -r line || [[ -n "$line" ]]; do
  read -r -a fields <<< "${line#+SIM+}"
  args+=("${fields[@]}")
done < "$tc"
LOG_FILE="${LOG_FILE:-${LOG_DIR:-logs}/${case_name}.log}" exec ./scripts/run_sim.sh "${args[@]}" "$@"
