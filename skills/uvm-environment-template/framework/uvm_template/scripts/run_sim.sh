#!/usr/bin/env bash
set -euo pipefail

sim=${SIMV:-./simv}
[[ "$sim" == */* ]] || sim="./$sim"
log=${LOG_FILE:-logs/simulation.log}
mkdir -p -- "$(dirname -- "$log")"
"$sim" "$@" 2>&1 | tee "$log"

awk '
  /--- UVM Report Summary ---/ { summary = 1; totals = 0; delete seen; next }
  /^UVM_(ERROR|FATAL)[[:space:]]+[^[:space:]:]/ { failed = 1 }
  /^(%Error|Error-|Error:|Fatal:|\*\* (Error|Fatal))/ { failed = 1 }
  summary && /^UVM_(INFO|WARNING|ERROR|FATAL)[[:space:]]*:[[:space:]]*[0-9]+[[:space:]]*$/ {
    split($0, fields, ":")
    severity = fields[1]
    gsub(/[[:space:]]/, "", severity)
    if (!(severity in seen)) { seen[severity] = 1; totals++ }
    if ((severity == "UVM_ERROR" || severity == "UVM_FATAL") && fields[2] + 0 > 0) failed = 1
  }
  END {
    if (!summary || totals != 4) print "Incomplete UVM report summary" > "/dev/stderr"
    exit (failed || !summary || totals != 4)
  }
' "$log"
