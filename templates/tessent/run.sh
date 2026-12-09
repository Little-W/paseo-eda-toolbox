#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")" && pwd -P)
stages=(
@STAGES@
)

menu() {
    printf 'Usage: bash run.sh <stage number | stage name | list>\n\n'
    local i=1 entry
    for entry in "${stages[@]}"; do
        printf '%2s  %-23s %s\n' "$i" "${entry%%|*}" "${entry##*|}"
        i=$((i + 1))
    done
}

if [[ $# -ne 1 ]]; then
    menu >&2
    exit 2
fi
case "$1" in
    list|-h|--help) menu; exit 0 ;;
esac

stage=
if [[ "$1" =~ ^[0-9]{1,2}$ ]]; then
    index=$((10#$1))
    if (( index >= 1 && index <= ${#stages[@]} )); then
        stage=${stages[index-1]%%|*}
    fi
else
    for entry in "${stages[@]}"; do
        if [[ "$1" == "${entry%%|*}" ]]; then
            stage=$1
            break
        fi
    done
fi
if [[ -z "$stage" ]]; then
    printf 'Unknown Tessent DFT stage: %s\n' "$1" >&2
    exit 2
fi

cd -- "$root/block_script"
mkdir -p ../logfiles
exec 9>../.dft-run.lock
if ! flock -n 9; then
    printf 'A DFT stage is already running in %s\n' "$root" >&2
    exit 1
fi
log="../logfiles/$stage.$(date -u +%Y%m%dT%H%M%S).$$.log"
entry="run_$stage.tcl"
case "$stage" in
    dc_mbist|dc_edt|accept_dc_mbist|accept_dc_edt)
        "${TCLSH_BIN:-tclsh}" "$entry" 2>&1 | tee "$log"
        ;;
    *)
        "${TESSENT_BIN:-tessent}" -shell -log "$log" -dofile "$entry"
        ;;
esac
