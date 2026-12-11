import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const SV_KEYWORDS = new Set([
  "always",
  "always_comb",
  "always_ff",
  "always_latch",
  "and",
  "assign",
  "begin",
  "bit",
  "case",
  "casex",
  "casez",
  "default",
  "disable",
  "edge",
  "else",
  "end",
  "endcase",
  "endfunction",
  "endgenerate",
  "endmodule",
  "endtask",
  "enum",
  "for",
  "function",
  "generate",
  "genvar",
  "if",
  "iff",
  "initial",
  "inout",
  "input",
  "int",
  "integer",
  "localparam",
  "logic",
  "module",
  "nand",
  "negedge",
  "nor",
  "not",
  "or",
  "output",
  "parameter",
  "posedge",
  "reg",
  "return",
  "signed",
  "struct",
  "task",
  "typedef",
  "unsigned",
  "var",
  "void",
  "while",
  "wire",
  "xnor",
  "xor",
]);

/**
 * Convert a VCD binary string (e.g. "0101", "10x0") into compact hex or x/z notation.
 */
export function binaryToHex(raw) {
  if (raw == null || raw === "") return "-";
  const value = String(raw).trim().toLowerCase();
  if (value.length === 1) return value;
  if (/[xz]/.test(value)) {
    if (/^x+$/.test(value)) return "x";
    if (/^z+$/.test(value)) return "z";
    return `b${value}`;
  }
  const padded = value.padStart(Math.ceil(value.length / 4) * 4, "0");
  let hex = "";
  for (let i = 0; i < padded.length; i += 4) {
    hex += Number.parseInt(padded.slice(i, i + 4), 2).toString(16);
  }
  return hex.replace(/^0+(?=[0-9a-f])/, "") || "0";
}

/**
 * Parse IEEE 1364 VCD text into signals, hierarchy, and time-value series.
 */
export function parseVcd(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const scopes = [];
  const idToRefs = new Map();
  const refToMeta = new Map();
  const idToValues = new Map();
  const timestamps = [];

  let timescale = "1ns";
  let inHeader = true;
  let expectingTimescale = false;
  let currentTime = 0;
  let sawTime = false;

  const pushChange = (id, value) => {
    if (!idToValues.has(id)) idToValues.set(id, []);
    const series = idToValues.get(id);
    if (series.length > 0 && series[series.length - 1].time === currentTime) {
      series[series.length - 1].value = value;
    } else {
      series.push({ time: currentTime, value });
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (inHeader) {
      if (expectingTimescale) {
        const cleaned = line.replace(/\$end/g, "").trim();
        if (cleaned) timescale = cleaned;
        if (line.includes("$end") || cleaned) expectingTimescale = false;
        continue;
      }
      if (line.startsWith("$timescale")) {
        const inline = line.replace("$timescale", "").replace("$end", "").trim();
        if (inline) {
          timescale = inline;
        } else {
          expectingTimescale = true;
        }
        continue;
      }
      if (line.startsWith("$scope")) {
        const parts = line.split(/\s+/);
        if (parts.length >= 3) scopes.push(parts[2]);
        continue;
      }
      if (line.startsWith("$upscope")) {
        scopes.pop();
        continue;
      }
      if (line.startsWith("$var")) {
        const parts = line.split(/\s+/);
        // $var <type> <size> <id> <reference> [bitrange] $end
        if (parts.length >= 5) {
          const varType = parts[1];
          const width = Number.parseInt(parts[2], 10) || 1;
          const id = parts[3];
          const endIdx = parts.indexOf("$end");
          const refTokens = parts.slice(4, endIdx > 4 ? endIdx : undefined);
          const leafName = refTokens.join("");
          const fullName = scopes.length ? `${scopes.join(".")}.${leafName}` : leafName;
          const baseName = leafName.replace(/\[[^\]]+\]$/, "");
          if (!idToRefs.has(id)) idToRefs.set(id, []);
          idToRefs.get(id).push(fullName);
          if (!refToMeta.has(fullName)) {
            refToMeta.set(fullName, {
              id,
              fullName,
              leafName,
              baseName,
              scope: scopes.join("."),
              type: varType,
              width,
            });
          }
          if (!idToValues.has(id)) idToValues.set(id, []);
        }
        continue;
      }
      if (line.startsWith("$enddefinitions")) {
        inHeader = false;
        continue;
      }
      continue;
    }

    if (line.startsWith("$")) {
      // Ignore $dumpvars, $dumpoff, $dumpon, $dumpall, $comment, $end
      continue;
    }

    if (line.startsWith("#")) {
      const parsedTime = Number.parseInt(line.slice(1), 10);
      if (Number.isFinite(parsedTime)) {
        currentTime = parsedTime;
        if (!sawTime || timestamps[timestamps.length - 1] !== currentTime) {
          timestamps.push(currentTime);
        }
        sawTime = true;
      }
      continue;
    }

    const first = line[0];
    if (
      first === "0" ||
      first === "1" ||
      first === "x" ||
      first === "X" ||
      first === "z" ||
      first === "Z"
    ) {
      const id = line.slice(1).trim();
      if (id) pushChange(id, first.toLowerCase());
      continue;
    }

    if (first === "b" || first === "B" || first === "r" || first === "R") {
      const spaceIdx = line.search(/\s+/);
      if (spaceIdx > 1) {
        const val = line.slice(1, spaceIdx).trim().toLowerCase();
        const id = line.slice(spaceIdx).trim();
        if (id) pushChange(id, val);
      }
    }
  }

  const endTime = timestamps.length > 0 ? timestamps[timestamps.length - 1] : 0;
  const signals = [];
  const xzHazards = [];
  const clockCandidates = [];

  for (const meta of refToMeta.values()) {
    const tv = idToValues.get(meta.id) ?? [];
    let hasX = false;
    let hasZ = false;
    let firstXTime = null;
    let firstZTime = null;
    for (const point of tv) {
      if (point.value.includes("x")) {
        if (!hasX) firstXTime = point.time;
        hasX = true;
      }
      if (point.value.includes("z")) {
        if (!hasZ) firstZTime = point.time;
        hasZ = true;
      }
    }
    const transitionCount = Math.max(0, tv.length - 1);
    const info = {
      ...meta,
      transitionCount,
      hasX,
      hasZ,
      firstXTime,
      firstZTime,
    };
    signals.push(info);

    if (hasX || hasZ) {
      xzHazards.push({
        signal: meta.fullName,
        hasX,
        hasZ,
        firstXTime,
        firstZTime,
      });
    }
    if (
      meta.width === 1 &&
      transitionCount >= 4 &&
      /(^|\.|_)(clk|clock|hclk|pclk|aclk|sclk|tck)(\d|_|$)/i.test(meta.baseName)
    ) {
      clockCandidates.push(meta.fullName);
    }
  }

  return {
    timescale,
    endTime,
    timestamps,
    signals,
    clockCandidates,
    xzHazards,
    refToMeta,
    idToValues,
  };
}

/**
 * Sample a VCD signal's value at a specific timestamp using binary search.
 */
export function valueAtTime(tv, time) {
  if (!tv || tv.length === 0) return "-";
  let lo = 0;
  let hi = tv.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tv[mid].time <= time) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? tv[ans].value : "-";
}

function findMatchingSignals(vcd, requestedSignals = []) {
  if (!requestedSignals || requestedSignals.length === 0) {
    return vcd.signals.slice(0, 16);
  }
  const matched = [];
  const seen = new Set();
  for (const query of requestedSignals) {
    const q = String(query).trim();
    if (!q) continue;
    const exact = vcd.signals.filter(
      (s) =>
        s.fullName === q ||
        s.leafName === q ||
        s.baseName === q ||
        s.baseName === `${q}_dut` ||
        s.baseName === `${q}_ref` ||
        s.baseName === `${q}_tb`,
    );
    const candidates =
      exact.length > 0
        ? exact
        : vcd.signals.filter(
            (s) =>
              s.fullName.endsWith(`.${q}`) || s.baseName.toLowerCase().includes(q.toLowerCase()),
          );
    for (const sig of candidates) {
      if (!seen.has(sig.fullName)) {
        seen.add(sig.fullName);
        matched.push(sig);
      }
    }
  }
  return matched.length > 0 ? matched : vcd.signals.slice(0, 16);
}

/**
 * Build VerilogCoder-style aligned tabular waveform trace around a target time or range.
 */
export function buildTabularWaveform(
  vcd,
  {
    signals: requestedSignals = [],
    centerTime = null,
    startTime = null,
    endTime = null,
    windowSize = 12,
    clockSignal = null,
    format = "hex",
  } = {},
) {
  const selected = findMatchingSignals(vcd, requestedSignals);
  const allTimes = vcd.timestamps.length > 0 ? vcd.timestamps : [0];

  let sampleTimes = allTimes;
  if (clockSignal) {
    const clkMeta = vcd.signals.find(
      (s) => s.fullName === clockSignal || s.baseName === clockSignal || s.leafName === clockSignal,
    );
    if (clkMeta) {
      const clkTv = vcd.idToValues.get(clkMeta.id) ?? [];
      const edges = [];
      for (let i = 1; i < clkTv.length; i += 1) {
        if (clkTv[i - 1].value === "0" && clkTv[i].value === "1") {
          edges.push(clkTv[i].time);
        }
      }
      if (edges.length > 0) sampleTimes = edges;
    }
  }

  if (startTime !== null || endTime !== null) {
    const lo = startTime ?? 0;
    const hi = endTime ?? vcd.endTime;
    sampleTimes = sampleTimes.filter((t) => t >= lo && t <= hi);
  } else if (centerTime !== null && Number.isFinite(centerTime)) {
    let idx = sampleTimes.findIndex((t) => t >= centerTime);
    if (idx === -1) idx = sampleTimes.length - 1;
    const halfBefore = Math.max(2, Math.floor((windowSize * 2) / 3));
    const halfAfter = Math.max(2, windowSize - halfBefore);
    const startIdx = Math.max(0, idx - halfBefore);
    const endIdx = Math.min(sampleTimes.length, idx + halfAfter + 1);
    sampleTimes = sampleTimes.slice(startIdx, endIdx);
  } else if (sampleTimes.length > windowSize) {
    sampleTimes = sampleTimes.slice(0, windowSize);
  }

  const headers = selected.map((s) =>
    selected.filter((other) => other.leafName === s.leafName).length > 1 ? s.fullName : s.leafName,
  );
  const colWidths = headers.map((h) => Math.max(h.length, 6));
  const rows = [];

  for (const t of sampleTimes) {
    const values = {};
    const cells = [];
    for (let i = 0; i < selected.length; i += 1) {
      const sig = selected[i];
      const raw = valueAtTime(vcd.idToValues.get(sig.id), t);
      const formatted = format === "bin" ? raw : binaryToHex(raw);
      values[headers[i]] = formatted;
      cells.push(formatted);
      if (formatted.length > colWidths[i]) colWidths[i] = formatted.length;
    }
    rows.push({ time: t, values, cells });
  }

  const timeColWidth = Math.max(10, ...sampleTimes.map((t) => `${t}`.length + 2));
  const headerLine =
    `time(${vcd.timescale})`.padEnd(timeColWidth) +
    " | " +
    headers.map((h, i) => h.padEnd(colWidths[i])).join(" | ");
  const sepLine =
    "-".repeat(timeColWidth) + "-+-" + colWidths.map((w) => "-".repeat(w)).join("-+-");
  const bodyLines = rows.map((r) => {
    const marker = centerTime !== null && r.time === centerTime ? "*" : " ";
    return (
      `${r.time}${marker}`.padEnd(timeColWidth) +
      " | " +
      r.cells.map((c, i) => c.padEnd(colWidths[i])).join(" | ")
    );
  });

  const tableText = [headerLine, sepLine, ...bodyLines].join("\n");
  return {
    timescale: vcd.timescale,
    headers,
    sampleTimes,
    rows: rows.map(({ time, values }) => ({ time, values })),
    tableText,
  };
}

/**
 * Detect first mismatch between paired <sig>_dut / <sig>_ref signals in a VCD.
 */
export function detectDutRefMismatches(vcd) {
  const dutMap = new Map();
  const refMap = new Map();
  for (const sig of vcd.signals) {
    if (sig.baseName.endsWith("_dut")) {
      dutMap.set(sig.baseName.slice(0, -4), sig);
    } else if (sig.baseName.endsWith("_ref")) {
      refMap.set(sig.baseName.slice(0, -4), sig);
    }
  }
  const mismatches = [];
  for (const [rawName, dutSig] of dutMap.entries()) {
    const refSig = refMap.get(rawName);
    if (!refSig) continue;
    const dutTv = vcd.idToValues.get(dutSig.id) ?? [];
    const refTv = vcd.idToValues.get(refSig.id) ?? [];
    for (const t of vcd.timestamps) {
      const dv = valueAtTime(dutTv, t);
      const rv = valueAtTime(refTv, t);
      if (dv !== rv) {
        mismatches.push({
          signal: rawName,
          dutSignal: dutSig.fullName,
          refSignal: refSig.fullName,
          firstMismatchTime: t,
          dutValue: binaryToHex(dv),
          refValue: binaryToHex(rv),
          dutBinary: dv,
          refBinary: rv,
        });
        break;
      }
    }
  }
  mismatches.sort((a, b) => a.firstMismatchTime - b.firstMismatchTime);
  return mismatches;
}

/**
 * Parse VerilogCoder-style or UVM simulation output for mismatched signals and timestamps.
 */
export function parseSimulationMismatches(logText) {
  const signals = new Set();
  let firstMismatchTime = null;
  const lines = String(logText ?? "").split(/\r?\n/);

  for (const line of lines) {
    // VerilogEval / VerilogCoder format:
    // Output 'q' has 12 mismatches. First mismatch occurred at time 35.
    const vcMatch = line.match(/Output\s+'([^']+)'[^]*?First mismatch occurred at time\s+(\d+)/i);
    if (vcMatch) {
      signals.add(vcMatch[1]);
      const t = Number.parseInt(vcMatch[2], 10);
      if (firstMismatchTime === null || t < firstMismatchTime) firstMismatchTime = t;
      continue;
    }

    // UVM_ERROR / UVM_FATAL / assertion format:
    // UVM_ERROR tb/dut_scb.sv(88) @ 125ns: ... signal=out_valid expected=1 actual=0
    const uvmTimeMatch = line.match(
      /(?:UVM_ERROR|UVM_FATAL|ASSERTION|MISMATCH)[^@\n]*@\s*(\d+(?:\.\d+)?)\s*(?:ps|ns|us)?/i,
    );
    if (uvmTimeMatch) {
      const t = Math.round(Number.parseFloat(uvmTimeMatch[1]));
      if (Number.isFinite(t) && (firstMismatchTime === null || t < firstMismatchTime)) {
        firstMismatchTime = t;
      }
      const sigMatch = line.match(
        /(?:signal|port|output|field)\s*[=:]\s*['"]?([a-zA-Z_][a-zA-Z0-9_]*)['"]?/i,
      );
      if (sigMatch) signals.add(sigMatch[1]);
    }
  }

  return {
    signals: [...signals],
    firstMismatchTime,
  };
}

function stripVerilogComments(line) {
  return line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, " ");
}

function extractIdentifiers(expr) {
  if (!expr) return [];
  const cleaned = expr.replace(/\d+'[bBoOdDhH][0-9a-fA-FxXzZ_?]+/g, " ").replace(/"[^"]*"/g, " ");
  const ids = new Set();
  for (const match of cleaned.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g)) {
    const id = match[1];
    if (!SV_KEYWORDS.has(id)) ids.add(id);
  }
  return [...ids];
}

/**
 * Build a lightweight RTL signal control & dataflow dependency graph from Verilog/SV source files.
 * Inspired by NVlabs/VerilogCoder DebugGraph.
 */
export function buildRtlSignalGraph(rtlEntries) {
  const inputPorts = new Set();
  const outputPorts = new Set();
  const inoutPorts = new Set();
  const drivers = new Map(); // targetSignal -> Set<driverSignal>
  const spans = new Map(); // targetSignal -> Array<{ file, startLine, endLine, kind, snippet }>

  const addDriver = (target, src) => {
    if (!target || !src || target === src || SV_KEYWORDS.has(target) || SV_KEYWORDS.has(src))
      return;
    if (!drivers.has(target)) drivers.set(target, new Set());
    drivers.get(target).add(src);
  };
  const addSpan = (target, span) => {
    if (!target || SV_KEYWORDS.has(target)) return;
    if (!spans.has(target)) spans.set(target, []);
    const list = spans.get(target);
    if (!list.some((s) => s.file === span.file && s.startLine === span.startLine)) {
      list.push(span);
    }
  };

  for (const entry of rtlEntries) {
    const fileLabel = entry.file || "rtl.sv";
    const lines = String(entry.content ?? "").split(/\r?\n/);

    let inAlways = false;
    let alwaysStartLine = 0;
    let alwaysControlStack = [];
    let beginDepth = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const lineNo = i + 1;
      const raw = lines[i];
      const clean = stripVerilogComments(raw).trim();
      if (!clean) continue;

      // Port declarations
      const portMatch = clean.match(
        /\b(input|output|inout)\b(?:\s+(?:wire|reg|logic|signed|unsigned))*(?:\s*\[[^\]]+\])*\s+([^;)]+)/,
      );
      if (portMatch) {
        const dir = portMatch[1];
        const names = portMatch[2]
          .split(",")
          .map((part) =>
            part
              .trim()
              .split(/\s+/)[0]
              ?.replace(/\[[^\]]+\]$/, ""),
          )
          .filter((name) => name && !SV_KEYWORDS.has(name) && /^[a-zA-Z_]/.test(name));
        for (const name of names) {
          if (dir === "input") inputPorts.add(name);
          else if (dir === "output") outputPorts.add(name);
          else inoutPorts.add(name);
        }
      }

      // Continuous assign
      const assignMatch = clean.match(
        /^\bassign\b\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\[[^\]]+\])?\s*=\s*(.+?);?$/,
      );
      if (assignMatch) {
        const lhs = assignMatch[1];
        const rhsIds = extractIdentifiers(assignMatch[2]);
        for (const id of rhsIds) addDriver(lhs, id);
        addSpan(lhs, {
          file: fileLabel,
          startLine: lineNo,
          endLine: lineNo,
          kind: "assign",
          snippet: raw.trim(),
        });
        continue;
      }

      // Always block start
      if (/^\balways(?:_ff|_comb|_latch)?\b/.test(clean)) {
        inAlways = true;
        alwaysStartLine = lineNo;
        alwaysControlStack = [];
        beginDepth = 0;
        const sensMatch = clean.match(/@\s*\(([^)]+)\)/);
        if (sensMatch) {
          const sensIds = extractIdentifiers(sensMatch[1]);
          if (sensIds.length > 0) alwaysControlStack.push({ depth: 0, signals: sensIds });
        }
      }

      if (inAlways) {
        const begins = (clean.match(/\bbegin\b/g) ?? []).length;
        const ends = (clean.match(/\bend\b/g) ?? []).length;
        beginDepth += begins;

        const condMatch =
          clean.match(/\b(?:else\s+)?if\s*\((.+)\)/) || clean.match(/\bcase[xz]?\s*\((.+)\)/);
        if (condMatch) {
          const condIds = extractIdentifiers(condMatch[1]);
          if (condIds.length > 0) {
            alwaysControlStack.push({ depth: beginDepth, signals: condIds });
          }
        }

        // Blocking or non-blocking assignment inside always
        const stmtMatch = clean.match(
          /^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\[[^\]]+\])?\s*(<=|=)\s*(.+?);?$/,
        );
        if (stmtMatch && !/^\b(?:localparam|parameter|wire|reg|logic|int|integer)\b/.test(clean)) {
          const lhs = stmtMatch[1];
          const rhsIds = extractIdentifiers(stmtMatch[3]);
          for (const id of rhsIds) addDriver(lhs, id);
          for (const ctx of alwaysControlStack) {
            for (const ctrl of ctx.signals) addDriver(lhs, ctrl);
          }
          addSpan(lhs, {
            file: fileLabel,
            startLine: lineNo,
            endLine: lineNo,
            kind: stmtMatch[2] === "<=" ? "nonblocking_assign" : "blocking_assign",
            snippet: raw.trim(),
            blockStartLine: alwaysStartLine,
          });
        }

        if (ends > 0) {
          beginDepth = Math.max(0, beginDepth - ends);
          alwaysControlStack = alwaysControlStack.filter((ctx) => ctx.depth <= beginDepth);
          if (beginDepth === 0) {
            inAlways = false;
            alwaysControlStack = [];
          }
        }
      }
    }
  }

  return {
    inputPorts: [...inputPorts],
    outputPorts: [...outputPorts],
    inoutPorts: [...inoutPorts],
    drivers,
    spans,
  };
}

/**
 * BFS k-hop backward control/data signal tracing from target signals.
 */
export function backtraceControlSignals(graph, targetSignals, traceLevel = 2) {
  const depthLimit = Math.max(1, Math.min(6, Number(traceLevel) || 2));
  const visited = new Set();
  const levelRelations = [];
  const codeAnchors = [];
  const seenAnchors = new Set();

  let frontier = [];
  for (const sig of targetSignals) {
    const clean = String(sig)
      .trim()
      .replace(/\[[^\]]+\]$/, "");
    if (!clean || visited.has(clean)) continue;
    visited.add(clean);
    frontier.push(clean);
    for (const span of graph.spans.get(clean) ?? []) {
      const key = `${span.file}:${span.startLine}:${clean}`;
      if (!seenAnchors.has(key)) {
        seenAnchors.add(key);
        codeAnchors.push({ signal: clean, level: 0, ...span });
      }
    }
  }

  for (let level = 1; level <= depthLimit; level += 1) {
    const nextFrontier = [];
    const relations = [];
    for (const target of frontier) {
      const preds = graph.drivers.get(target);
      if (!preds) continue;
      for (const pred of preds) {
        relations.push(`${pred} -> ${target}`);
        if (!visited.has(pred)) {
          visited.add(pred);
          nextFrontier.push(pred);
          for (const span of graph.spans.get(pred) ?? []) {
            const key = `${span.file}:${span.startLine}:${pred}`;
            if (!seenAnchors.has(key)) {
              seenAnchors.add(key);
              codeAnchors.push({ signal: pred, level, ...span });
            }
          }
        }
      }
    }
    if (relations.length > 0) {
      levelRelations.push({ level, relations });
    }
    frontier = nextFrontier;
    if (frontier.length === 0) break;
  }

  return {
    tracedSignals: [...visited],
    levelRelations,
    codeAnchors,
  };
}

/**
 * VerilogCoder-inspired sequential element classifier (FF vs Latch vs Combinational).
 */
export function classifySequentialBehavior({ signalName, clockWaveform, signalWaveform }) {
  const clk = Array.isArray(clockWaveform)
    ? clockWaveform.map(String)
    : String(clockWaveform ?? "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
  const sig = Array.isArray(signalWaveform)
    ? signalWaveform.map(String)
    : String(signalWaveform ?? "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);

  if (clk.length < 4 || sig.length < 4) {
    return {
      signalName,
      classification: "insufficient_data",
      summary:
        "Provide at least 4 time points (>= 2 clock cycles) to classify sequential behavior.",
    };
  }
  const len = Math.min(clk.length, sig.length);
  let posedge = false;
  let negedge = false;
  let activeHigh = false;
  let activeLow = false;

  for (let t = 0; t < len - 1; t += 1) {
    if (sig[t] === sig[t + 1]) continue;
    if (clk[t] === "0" && clk[t + 1] === "1") posedge = true;
    else if (clk[t] === "1" && clk[t + 1] === "0") negedge = true;
    else if (clk[t] === "1" && clk[t + 1] === "1") activeHigh = true;
    else if (clk[t] === "0" && clk[t + 1] === "0") activeLow = true;
  }

  if (posedge && !negedge && !activeHigh && !activeLow) {
    return {
      signalName,
      classification: "posedge_ff",
      summary: `${signalName} behaves as a posedge-triggered flip-flop.`,
    };
  }
  if (negedge && !posedge && !activeHigh && !activeLow) {
    return {
      signalName,
      classification: "negedge_ff",
      summary: `${signalName} behaves as a negedge-triggered flip-flop.`,
    };
  }
  if (activeHigh && !activeLow && !negedge) {
    return {
      signalName,
      classification: "active_high_latch",
      summary: `${signalName} behaves as an active-high (clk=1) transparent latch — verify whether a latch was intended.`,
    };
  }
  if (activeLow && !activeHigh && !posedge) {
    return {
      signalName,
      classification: "active_low_latch",
      summary: `${signalName} behaves as an active-low (clk=0) transparent latch — verify whether a latch was intended.`,
    };
  }
  return {
    signalName,
    classification: "combinational_or_async",
    summary: `${signalName} transitions across multiple clock phases (combinational logic, async reset, or dual-edge element).`,
  };
}

/**
 * Inspect a VCD file on disk and return metadata, X/Z hazards, auto-detected mismatches, and tabular slice.
 */
export async function inspectVcdFile(vcdPath, options = {}) {
  const raw = await readFile(vcdPath, "utf8");
  const vcd = parseVcd(raw);
  const dutRefMismatches = detectDutRefMismatches(vcd);
  const centerTime =
    options.centerTime ??
    (dutRefMismatches.length > 0 ? dutRefMismatches[0].firstMismatchTime : null);
  const tabular = buildTabularWaveform(vcd, {
    signals: options.signals,
    centerTime,
    startTime: options.startTime ?? null,
    endTime: options.endTime ?? null,
    windowSize: options.windowSize ?? 12,
    clockSignal: options.clockSignal ?? null,
    format: options.format ?? "hex",
  });

  return {
    vcdPath,
    fileName: basename(vcdPath),
    timescale: vcd.timescale,
    endTime: vcd.endTime,
    timestampCount: vcd.timestamps.length,
    signalCount: vcd.signals.length,
    clockCandidates: vcd.clockCandidates,
    xzHazardCount: vcd.xzHazards.length,
    xzHazards: vcd.xzHazards.slice(0, 32),
    dutRefMismatches,
    signals: vcd.signals.map((s) => ({
      fullName: s.fullName,
      leafName: s.leafName,
      width: s.width,
      type: s.type,
      transitionCount: s.transitionCount,
      hasX: s.hasX,
      hasZ: s.hasZ,
    })),
    tabular,
  };
}

/**
 * End-to-end VerilogCoder-style AST + VCD waveform root-cause tracing.
 * @param {{
 *   vcdPath: string;
 *   rtlPaths?: Array<string | { relativePath: string; absolutePath: string }>;
 *   targetSignals?: string[];
 *   mismatchTime?: number | null;
 *   logText?: string;
 *   traceLevel?: number;
 *   windowSize?: number;
 *   clockSignal?: string | null;
 * }} options
 */
export async function traceWaveformRootCause({
  vcdPath,
  rtlPaths = [],
  targetSignals = [],
  mismatchTime = null,
  logText = "",
  traceLevel = 2,
  windowSize = 12,
  clockSignal = null,
}) {
  const vcdRaw = await readFile(vcdPath, "utf8");
  const vcd = parseVcd(vcdRaw);

  const parsedLog = logText
    ? parseSimulationMismatches(logText)
    : { signals: [], firstMismatchTime: null };
  const dutRefMismatches = detectDutRefMismatches(vcd);

  const seedSignals = new Set(targetSignals.filter(Boolean));
  for (const s of parsedLog.signals) seedSignals.add(s);
  if (seedSignals.size === 0 && dutRefMismatches.length > 0) {
    for (const m of dutRefMismatches.slice(0, 4)) seedSignals.add(m.signal);
  }

  const effectiveMismatchTime =
    mismatchTime ??
    parsedLog.firstMismatchTime ??
    (dutRefMismatches.length > 0 ? dutRefMismatches[0].firstMismatchTime : null);

  const rtlEntries = [];
  for (const rtl of rtlPaths) {
    const filePath = typeof rtl === "string" ? rtl : rtl.absolutePath;
    const displayPath = typeof rtl === "string" ? rtl : rtl.relativePath || rtl.absolutePath;
    const content = await readFile(filePath, "utf8");
    rtlEntries.push({ file: displayPath, content });
  }

  const graph = buildRtlSignalGraph(rtlEntries);
  const backtrace = backtraceControlSignals(graph, [...seedSignals], traceLevel);

  const waveformSignals = new Set(backtrace.tracedSignals);
  for (const port of graph.inputPorts) waveformSignals.add(port);

  const effectiveClock = clockSignal || vcd.clockCandidates[0] || null;
  const tabular = buildTabularWaveform(vcd, {
    signals: [...waveformSignals],
    centerTime: effectiveMismatchTime,
    windowSize,
    clockSignal: null, // keep exact transition visibility around mismatch
  });

  // Classify sequential behavior of seed signals if a clock exists in VCD
  const sequentialClassifications = [];
  if (effectiveClock) {
    const clkMeta = vcd.signals.find(
      (s) => s.fullName === effectiveClock || s.baseName === effectiveClock,
    );
    if (clkMeta) {
      const clkTv = vcd.idToValues.get(clkMeta.id) ?? [];
      const sampleTimes = vcd.timestamps.slice(0, 64);
      const clkWave = sampleTimes.map((t) => valueAtTime(clkTv, t));
      for (const sigName of [...seedSignals].slice(0, 6)) {
        const sigMeta = vcd.signals.find(
          (s) =>
            s.baseName === sigName || s.baseName === `${sigName}_dut` || s.fullName === sigName,
        );
        if (!sigMeta) continue;
        const sigWave = sampleTimes.map((t) => valueAtTime(vcd.idToValues.get(sigMeta.id), t));
        sequentialClassifications.push(
          classifySequentialBehavior({
            signalName: sigMeta.fullName,
            clockWaveform: clkWave,
            signalWaveform: sigWave,
          }),
        );
      }
    }
  }

  const hints = [];
  if (effectiveMismatchTime !== null && effectiveMismatchTime <= 5) {
    hints.push(
      "Mismatch occurred near time 0 (<= 5): check reset polarity, initial values, and uninitialized registers.",
    );
  }
  if (vcd.xzHazards.length > 0) {
    hints.push(
      `Detected X/Z values on ${vcd.xzHazards.length} signal(s) (e.g. ${vcd.xzHazards
        .slice(0, 3)
        .map((h) => h.signal)
        .join(", ")}). Verify reset and default branch assignments.`,
    );
  }
  for (const cls of sequentialClassifications) {
    if (cls.classification === "active_high_latch" || cls.classification === "active_low_latch") {
      hints.push(cls.summary);
    }
  }
  if (backtrace.levelRelations.length > 0) {
    hints.push(
      `Traced ${backtrace.tracedSignals.length} related signal(s) across ${backtrace.levelRelations.length} RTL hop(s). Increase traceLevel if deeper upstream logic is needed.`,
    );
  }

  return {
    vcdPath,
    timescale: vcd.timescale,
    endTime: vcd.endTime,
    targetSignals: [...seedSignals],
    mismatchTime: effectiveMismatchTime,
    traceLevel,
    clockSignal: effectiveClock,
    inputPorts: graph.inputPorts,
    outputPorts: graph.outputPorts,
    dutRefMismatches,
    tracedSignals: backtrace.tracedSignals,
    levelRelations: backtrace.levelRelations,
    codeAnchors: backtrace.codeAnchors,
    sequentialClassifications,
    xzHazardCount: vcd.xzHazards.length,
    tabular,
    hints,
  };
}
