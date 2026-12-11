export const markerKinds = [
  "error",
  "warning",
  "timing",
  "drc",
  "coverage",
  "area",
  "success",
] as const;
export type MarkerKind = (typeof markerKinds)[number];
export interface ReportMarker {
  line: number;
  kind: MarkerKind;
}

const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-?]*[ -/]*[@-~]", "g");
export const stripAnsi = (text: string) => text.replace(ansi, "");
const prefix = /^\s*(?:(?:\/\/|\*{1,2}|#)\s*)*(?:\[[^\]\r\n]{1,80}\]\s*)?/;
const command =
  /^(?:[$%]\s|(?:dc_shell|tmax|tessent|sta|yosys)[^>]{0,80}>|#@|(?:set|puts|echo|source|report_\w+|dft_drc|compile(?:_ultra)?)\b)/i;
const error =
  /^(?:%?error|fatal(?:_error)?|UVM_ERROR|UVM_FATAL|FAIL(?:ED)?)\b|^\w+:\s*\*[EF],|\b(?:segmentation fault|license checkout failed|failed to (?:open|read|load|link)|test failed|simulation failed)\b/i;
const warning = /^(?:%?warning|UVM_WARNING)\b|^\w+:\s*\*W,/i;
const counts =
  /\b((?:UVM_)?(?:errors?|fatals?|warnings?)|failures?|violations?)\s*[:=]\s*(\d[\d,]*)\b/gi;
const violations =
  /\b(\d[\d,]*)\s+(?:(?:out\s+of|of)\s+\d[\d,]*\s+(?:sequential\s+)?cells?\s+(?:have|has|with)\s+)?(?:(?:DRC|DFT|design rule|setup|hold)\s+)?violations?\b/i;
const negativeSlack =
  /\b(?:WNS|TNS|(?:worst\s+)?slack)\b[^\d\r\n+-]{0,40}-(\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/gi;
const timing =
  /\b(?:WNS|TNS|slack|startpoint|endpoint|path group|path type|critical path|data (?:arrival|required) time|setup time|hold time|violating paths)\b|\bDesign\s*\((?:Setup|Hold)\)|\bReport\s*:\s*timing\b/i;
const drc = /\b(?:DRC|LVS|design rule (?:check|violation)|rule check|shorted nets?)\b/i;
const coverage =
  /\b(?:coverage|ATPG effectiveness|fault classes|total faults|faults (?:detected|untestable)|patterns?|scan chains?|chain length|scan cells?)\b/i;
const area =
  /\b(?:area|utili[sz]ation|number of cells|power dissipation|(?:dynamic|leakage|switching|internal|total) power)\b/i;
const success =
  /^(?:PASS(?:ED)?)\b|^\s*(?:no (?:DRC |DFT )?(?:errors?|violations?|warnings?))\b|\b(?:all tests passed|test passed|completed successfully|(?:DRC|DFT|LVS)(?: check)? (?:passed|clean))\b/i;
const positiveCount = (text: string) => /[1-9]/.test(text);

function diagnosticCount(line: string): MarkerKind | undefined {
  let warningCount = false;
  for (const match of line.matchAll(counts)) {
    if (!positiveCount(match[2]!)) continue;
    if (/warn/i.test(match[1]!)) warningCount = true;
    else if (!/violation/i.test(match[1]!)) return "error";
    else if (!timing.test(line)) return "drc";
  }
  return warningCount ? "warning" : undefined;
}

export function classifyReportLine(value: string): MarkerKind | undefined {
  const line = stripAnsi(value.slice(0, 4096)).replace(prefix, "");
  if (!line || command.test(line)) return undefined;
  const diagnostic = diagnosticCount(line);
  if (diagnostic === "error" || diagnostic === "drc") return diagnostic;
  const startsWithCount = /^(?:UVM_)?(?:errors?|fatals?|warnings?)\s*[:=]\s*\d/i.test(line);
  if (!startsWithCount && error.test(line)) return "error";
  if (diagnostic === "warning" || (!startsWithCount && warning.test(line))) return "warning";
  if (
    /\(VIOLATED\)|\bslack\s+VIOLATED\b/i.test(line) ||
    Array.from(line.matchAll(negativeSlack)).some((match) => positiveCount(match[1]!))
  )
    return "error";
  if (success.test(line)) return "success";
  if (timing.test(line)) return "timing";
  if (drc.test(line) || violations.test(line)) return "drc";
  if (coverage.test(line)) return "coverage";
  if (area.test(line)) return "area";
  return undefined;
}

export function scanReportMarkers(text: string): { markers: ReportMarker[]; lineCount: number } {
  const lines = text.split(/\r\n|\r|\n/);
  const markers: ReportMarker[] = [];
  for (const [index, line] of lines.entries()) {
    const kind = classifyReportLine(line);
    if (kind) markers.push({ line: index + 1, kind });
  }
  return { markers, lineCount: lines.length };
}

export function nearestMarker(markers: readonly ReportMarker[], line: number) {
  let low = 0;
  let high = markers.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (markers[middle]!.line < line) low = middle + 1;
    else high = middle;
  }
  const before = markers[low - 1];
  const after = markers[low];
  return before && (!after || line - before.line <= after.line - line) ? before : after;
}

export function distributionMarkers(
  markers: readonly ReportMarker[],
  lineCount: number,
  bins: number,
) {
  if (lineCount <= bins) return markers;
  const binsPerKind = new Set<string>();
  return markers.filter(({ kind, line }) => {
    const key = kind + ":" + Math.floor(((line - 1) / lineCount) * bins);
    if (binsPerKind.has(key)) return false;
    binsPerKind.add(key);
    return true;
  });
}
