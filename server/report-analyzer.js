import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const REPORT_EXTS = new Set([".rpt", ".log", ".txt", ".summary"]);
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_FINDINGS_PER_CATEGORY = 30;

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

async function collectReportFiles(rootDir, currentDir = rootDir, acc = []) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "WORK" || entry.name === "node_modules" || entry.name === "inputs") {
        continue;
      }
      await collectReportFiles(rootDir, fullPath, acc);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (REPORT_EXTS.has(ext)) {
        const info = await stat(fullPath).catch(() => null);
        if (info && info.size > 0 && info.size <= MAX_REPORT_BYTES) {
          acc.push({
            relativePath: toPosix(path.relative(rootDir, fullPath)),
            absolutePath: fullPath,
            name: entry.name.toLowerCase(),
          });
        }
      }
    }
  }
  return acc;
}

function classifyReport(relativePath, content) {
  const lower = relativePath.toLowerCase();
  const sample = content.slice(0, 4096).toLowerCase();
  const categories = new Set();

  if (
    lower.includes("drc") ||
    lower.includes("check-design") ||
    lower.includes("check_design") ||
    /\bdft_drc\b|\bpre[-_]?drc\b|\bpost[-_]?drc\b|\bdrc\s+violation/i.test(sample)
  ) {
    categories.add("drc");
  }
  if (
    lower.includes("scan") ||
    lower.includes("chain") ||
    /\bscan\s+chain|\bscan_chain|\breport_scan_path/i.test(sample)
  ) {
    categories.add("scan");
  }
  if (
    lower.includes("timing") ||
    lower.includes("qor") ||
    lower.includes("constraint") ||
    /\bslack\s*\((?:MET|VIOLATED)\)|\bdata arrival time\b/i.test(sample)
  ) {
    categories.add("timing");
  }
  if (lower.includes("area") || /\btotal\s+cell\s+area\b|\bcombinational\s+area\b/i.test(sample)) {
    categories.add("area");
  }
  if (
    lower.includes("atpg") ||
    lower.includes("fault") ||
    lower.includes("tmax") ||
    lower.includes("coverage") ||
    /\bfault\s+coverage\b|\btest\s+coverage\b|\bstuck[-_\s]?at\b|\btransition\s+fault/i.test(sample)
  ) {
    categories.add("atpg");
  }
  if (categories.size === 0 && (lower === "stdout.log" || lower === "stderr.log")) {
    if (/\bslack\s*\((?:MET|VIOLATED)\)/i.test(content)) categories.add("timing");
    if (/\bfault\s+coverage\b|\btest\s+coverage\b/i.test(content)) categories.add("atpg");
    if (/\bscan\s+chain/i.test(content)) categories.add("scan");
    if (/\bdrc\b|\bviolation\b/i.test(content)) categories.add("drc");
    if (/\btotal\s+cell\s+area\b/i.test(content)) categories.add("area");
  }
  return categories;
}

export function parseDrcReport(content, fileMeta) {
  const lines = content.split(/\r?\n/);
  const findings = [];
  let violations = 0;
  let warnings = 0;
  let declaredTotal = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    const totalMatch =
      /(?:total\s+(?:drc\s+)?violations?|drc\s+violations?\s+found)\s*[:=]\s*(\d+)/i.exec(line);
    const summary =
      /^\s*(?:Info:\s*)?(?:There (?:are|were)\s+)?(no|\d+)\s+(?:(?:test|design|dft|drc|rule)\s+)*violations?\b(?:\s+(?:(?:were|was)\s+)?(?:found|detected|reported))?\s*[.!]?\s*$/i.exec(
        line,
      );
    const clean =
      /^\s*(?:Info:\s*)?(?:DFT|Test design) rule checking (?:was successful|completed successfully)\s*[.!]?\s*$/i.test(
        line,
      );
    if (totalMatch || summary || clean) {
      const value = totalMatch?.[1] ?? summary?.[1] ?? "0";
      const count = value.toLowerCase() === "no" ? 0 : Number(value);
      declaredTotal = Math.max(declaredTotal ?? 0, count);
      if (count > 0 && findings.length < MAX_FINDINGS_PER_CATEGORY) {
        findings.push({
          id: `drc-total-${fileMeta.relativePath}-${lineNumber}`,
          category: "drc",
          severity: "error",
          title: `DRC reported ${count} total violation(s)`,
          detail: line.trim(),
          file: fileMeta.relativePath,
          absolutePath: fileMeta.absolutePath,
          lineNumber,
        });
      }
      continue;
    }

    const ruleViolation =
      /^\s*(?:Error:|Violation\b|(?:D|C|S|T|V|Z)\d+\s+(?:violation|error|clock|reset|set|latch))/i.test(
        line,
      );
    if (ruleViolation && !/\b(?:no|0)\s+violations?/i.test(line)) {
      violations += 1;
      if (findings.length < MAX_FINDINGS_PER_CATEGORY) {
        findings.push({
          id: `drc-${fileMeta.relativePath}-${lineNumber}`,
          category: "drc",
          severity: "error",
          title: "DRC Violation",
          detail: line.trim().slice(0, 240),
          file: fileMeta.relativePath,
          absolutePath: fileMeta.absolutePath,
          lineNumber,
        });
      }
      continue;
    }

    if (/^\s*Warning:/i.test(line) && /(?:drc|clock|reset|scan|test|latch)/i.test(line)) {
      warnings += 1;
      if (findings.length < MAX_FINDINGS_PER_CATEGORY) {
        findings.push({
          id: `drc-warn-${fileMeta.relativePath}-${lineNumber}`,
          category: "drc",
          severity: "warning",
          title: "DRC Warning",
          detail: line.trim().slice(0, 240),
          file: fileMeta.relativePath,
          absolutePath: fileMeta.absolutePath,
          lineNumber,
        });
      }
    }
  }

  const effectiveViolations =
    declaredTotal !== null ? Math.max(declaredTotal, violations) : violations;
  return {
    violations: effectiveViolations,
    warnings,
    declaredTotal,
    findings,
  };
}

export function parseScanChainReport(content, fileMeta) {
  const lines = content.split(/\r?\n/);
  const findings = [];
  const chainLengths = [];
  let chainCount = 0;
  let totalScanCells = 0;
  let firstChainLine = null;
  let builtSection = false;
  let builtTable = null;
  let largestBuiltTable = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (/^\s*AS BUILT BY insert_dft\s*$/i.test(line)) builtSection = true;
    if (/^\s*(?:AS SPECIFIED BY USER|TEST MODE:)/i.test(line)) builtSection = false;
    if (builtSection && /^\s*Scan_path\s+Len\s+ScanDataIn\s+ScanDataOut\b/i.test(line)) {
      builtTable = [];
      continue;
    }
    if (builtTable) {
      if (/^\s*[-\s]+$/.test(line) && line.includes("-")) continue;
      const row = /^\s*(\S+(?:\s+\S+)*?)\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s*$/.exec(line);
      if (row) {
        builtTable.push({ name: row[1], length: Number(row[2]), lineNumber });
        if (builtTable.length > largestBuiltTable.length) largestBuiltTable = builtTable;
        continue;
      }
      builtTable = null;
    }

    const countMatch =
      /(?:number\s+of\s+scan\s+chains?|total\s+scan\s+chains?)\s*[:=]\s*(\d+)/i.exec(line);
    if (countMatch) {
      chainCount = Math.max(chainCount, Number.parseInt(countMatch[1], 10));
      if (firstChainLine === null) firstChainLine = lineNumber;
    }

    const cellsMatch =
      /(?:total\s+scan\s+cells?|total\s+chained\s+cells?|scan\s+flip[- ]?flops?)\s*[:=]\s*(\d+)/i.exec(
        line,
      );
    if (cellsMatch) {
      totalScanCells = Math.max(totalScanCells, Number.parseInt(cellsMatch[1], 10));
      if (firstChainLine === null) firstChainLine = lineNumber;
    }

    const chainRowMatch =
      /(?:scan\s+chain|chain)\s+[#']?([A-Za-z0-9_.-]+)'?.*?(?:length|cells?)\s*[:=]\s*(\d+)/i.exec(
        line,
      );
    if (chainRowMatch) {
      const len = Number.parseInt(chainRowMatch[2], 10);
      if (Number.isFinite(len) && len >= 0) {
        chainLengths.push({ name: chainRowMatch[1], length: len, lineNumber });
        if (firstChainLine === null) firstChainLine = lineNumber;
      }
    }
  }

  if (largestBuiltTable.length) {
    chainLengths.splice(0, chainLengths.length, ...largestBuiltTable);
    firstChainLine = largestBuiltTable[0].lineNumber;
  }
  if (chainLengths.length > 0) {
    chainCount = Math.max(chainCount, chainLengths.length);
    const sumCells = chainLengths.reduce((acc, item) => acc + item.length, 0);
    totalScanCells = Math.max(totalScanCells, sumCells);
  }

  const maxLength = chainLengths.length ? Math.max(...chainLengths.map((c) => c.length)) : null;
  const minLength = chainLengths.length ? Math.min(...chainLengths.map((c) => c.length)) : null;
  const balanceRatio =
    maxLength && minLength !== null && maxLength > 0
      ? Number((minLength / maxLength).toFixed(3))
      : null;

  if (balanceRatio !== null && balanceRatio < 0.8) {
    const longest = chainLengths.find((c) => c.length === maxLength);
    findings.push({
      id: `scan-imbalance-${fileMeta.relativePath}-${longest?.lineNumber ?? firstChainLine ?? 1}`,
      category: "scan",
      severity: "warning",
      title: `Unbalanced scan chains (min=${minLength}, max=${maxLength}, ratio=${balanceRatio})`,
      detail: `Chain '${longest?.name ?? "unknown"}' has ${maxLength} cells vs shortest chain ${minLength} cells.`,
      file: fileMeta.relativePath,
      absolutePath: fileMeta.absolutePath,
      lineNumber: longest?.lineNumber ?? firstChainLine ?? 1,
    });
  } else if (chainCount > 0 && firstChainLine !== null) {
    findings.push({
      id: `scan-summary-${fileMeta.relativePath}-${firstChainLine}`,
      category: "scan",
      severity: "info",
      title: `Scan chains verified (${chainCount} chains, ${totalScanCells} scan cells)`,
      detail:
        maxLength !== null
          ? `Max length ${maxLength}, min length ${minLength}, balance ratio ${balanceRatio}.`
          : `Detected ${chainCount} scan chain(s).`,
      file: fileMeta.relativePath,
      absolutePath: fileMeta.absolutePath,
      lineNumber: firstChainLine,
    });
  }

  return {
    chainCount,
    totalScanCells,
    maxLength,
    minLength,
    balanceRatio,
    findings,
  };
}

export function parseTimingReport(content, fileMeta) {
  const lines = content.split(/\r?\n/);
  const findings = [];
  const slacks = [];
  let explicitWns = null;
  let explicitTns = null;
  let violatingPaths = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    const wnsMatch =
      /(?:WNS|Worst\s+Negative\s+Slack|Critical\s+Path\s+Slack)\s*[:=]\s*(-?[\d.]+)/i.exec(line);
    if (wnsMatch) {
      const val = Number(wnsMatch[1]);
      if (Number.isFinite(val)) {
        explicitWns = explicitWns === null ? val : Math.min(explicitWns, val);
        if (val < 0 && findings.length < MAX_FINDINGS_PER_CATEGORY) {
          findings.push({
            id: `timing-wns-${fileMeta.relativePath}-${lineNumber}`,
            category: "timing",
            severity: "error",
            title: `Negative WNS (${val})`,
            detail: line.trim(),
            file: fileMeta.relativePath,
            absolutePath: fileMeta.absolutePath,
            lineNumber,
          });
        }
      }
    }

    const tnsMatch = /(?:TNS|Total\s+Negative\s+Slack)\s*[:=]\s*(-?[\d.]+)/i.exec(line);
    if (tnsMatch) {
      const val = Number(tnsMatch[1]);
      if (Number.isFinite(val)) {
        explicitTns = explicitTns === null ? val : Math.min(explicitTns, val);
      }
    }

    const slackMatch = /slack\s*\((MET|VIOLATED)\)\s*(-?[\d.]+)/i.exec(line);
    if (slackMatch) {
      const status = slackMatch[1].toUpperCase();
      const val = Number(slackMatch[2]);
      if (Number.isFinite(val)) {
        slacks.push({ status, val, lineNumber, text: line.trim() });
        if (status === "VIOLATED" || val < 0) {
          violatingPaths += 1;
          if (findings.length < MAX_FINDINGS_PER_CATEGORY) {
            findings.push({
              id: `timing-slack-${fileMeta.relativePath}-${lineNumber}`,
              category: "timing",
              severity: "error",
              title: `Timing violation (slack ${val})`,
              detail: line.trim(),
              file: fileMeta.relativePath,
              absolutePath: fileMeta.absolutePath,
              lineNumber,
            });
          }
        }
      }
    }
  }

  const computedWns = slacks.length ? Math.min(...slacks.map((s) => s.val)) : null;
  const computedTns = slacks.length
    ? Number(
        slacks
          .filter((s) => s.val < 0)
          .reduce((acc, s) => acc + s.val, 0)
          .toFixed(4),
      )
    : null;

  const wns = explicitWns !== null ? explicitWns : computedWns;
  const tns = explicitTns !== null ? explicitTns : computedTns;

  if (wns !== null && wns >= 0 && slacks.length > 0 && findings.length === 0) {
    findings.push({
      id: `timing-met-${fileMeta.relativePath}-${slacks[0].lineNumber}`,
      category: "timing",
      severity: "info",
      title: `Timing MET (WNS = ${wns})`,
      detail: `${slacks.length} path(s) checked, 0 violations.`,
      file: fileMeta.relativePath,
      absolutePath: fileMeta.absolutePath,
      lineNumber: slacks[0].lineNumber,
    });
  }

  return {
    wns,
    tns,
    violatingPaths,
    checkedPaths: slacks.length,
    findings,
  };
}

export function parseAreaReport(content, fileMeta) {
  const lines = content.split(/\r?\n/);
  const findings = [];
  let combinationalArea = null;
  let sequentialArea = null;
  let totalCellArea = null;
  let totalArea = null;
  let cellCount = null;
  let anchorLine = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    const comb = /\bCombinational\s+area\s*[:=]\s*([\d.]+)/i.exec(line);
    if (comb) {
      combinationalArea = Number(comb[1]);
      if (anchorLine === null) anchorLine = lineNumber;
    }
    const seq = /(?:Noncombinational|Sequential)\s+area\s*[:=]\s*([\d.]+)/i.exec(line);
    if (seq) {
      sequentialArea = Number(seq[1]);
      if (anchorLine === null) anchorLine = lineNumber;
    }
    const totalCell = /Total\s+cell\s+area\s*[:=]\s*([\d.]+)/i.exec(line);
    if (totalCell) {
      totalCellArea = Number(totalCell[1]);
      anchorLine = lineNumber;
    }
    const total = /^Total\s+area\s*[:=]\s*([\d.]+)/i.exec(line.trim());
    if (total) {
      totalArea = Number(total[1]);
      if (anchorLine === null) anchorLine = lineNumber;
    }
    const cells = /Number\s+of\s+cells\s*[:=]\s*(\d+)/i.exec(line);
    if (cells) {
      cellCount = Number.parseInt(cells[1], 10);
      if (anchorLine === null) anchorLine = lineNumber;
    }
  }

  if (totalCellArea !== null || totalArea !== null) {
    findings.push({
      id: `area-summary-${fileMeta.relativePath}-${anchorLine ?? 1}`,
      category: "area",
      severity: "info",
      title: `Total cell area: ${totalCellArea ?? totalArea}`,
      detail: [
        combinationalArea !== null ? `Comb=${combinationalArea}` : null,
        sequentialArea !== null ? `Seq=${sequentialArea}` : null,
        cellCount !== null ? `Cells=${cellCount}` : null,
      ]
        .filter(Boolean)
        .join(", "),
      file: fileMeta.relativePath,
      absolutePath: fileMeta.absolutePath,
      lineNumber: anchorLine ?? 1,
    });
  }

  return {
    combinationalArea,
    sequentialArea,
    totalCellArea,
    totalArea,
    cellCount,
    findings,
  };
}

export function parseAtpgReport(content, fileMeta) {
  const lines = content.split(/\r?\n/);
  const findings = [];

  const stuckAt = {
    faultCoverage: null,
    testCoverage: null,
    patterns: null,
    totalFaults: null,
    detectedFaults: null,
    lineNumber: null,
  };
  const transition = {
    faultCoverage: null,
    testCoverage: null,
    patterns: null,
    totalFaults: null,
    detectedFaults: null,
    lineNumber: null,
  };

  const filename = fileMeta.relativePath.toLowerCase();
  let activeModel = null;
  if (/(?:atpg_(?:post_)?ac(?:\/|$)|transition|\btdf\b)/.test(filename)) {
    activeModel = "transition";
  } else if (
    /(?:atpg_(?:post_)?dc(?:\/|$)|stuck[-_ ]?at|atpg_(?:summary|statistics)\.rpt$)/.test(filename)
  ) {
    activeModel = "stuckAt";
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (/\btransition\b|\bat[-_ ]?speed\b|\btdf\b/i.test(line) && !/stuck/i.test(line)) {
      activeModel = "transition";
    } else if (/\bstuck[-_ ]?at\b|\bsaf\b/i.test(line)) {
      activeModel = "stuckAt";
    }

    if (!activeModel) continue;
    const bucket = activeModel === "transition" ? transition : stuckAt;

    const faultCov = /fault[\s_]+coverage\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i.exec(line);
    if (faultCov && Number(faultCov[1]) <= 100) {
      bucket.faultCoverage = Number(faultCov[1]);
      bucket.lineNumber = lineNumber;
    }

    const testCov = /test[\s_]+coverage\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i.exec(line);
    if (testCov && Number(testCov[1]) <= 100) {
      bucket.testCoverage = Number(testCov[1]);
      if (bucket.lineNumber === null) bucket.lineNumber = lineNumber;
    }

    const patternMatch =
      /(?:total\s+patterns?|patterns?\s+generated|atpg\s+patterns?)\s*[:=]\s*(\d+)/i.exec(line);
    if (patternMatch) {
      bucket.patterns = Number.parseInt(patternMatch[1], 10);
    }

    const totalFaultsMatch = /total\s+faults?\s*[:=]\s*(\d+)/i.exec(line);
    if (totalFaultsMatch) {
      bucket.totalFaults = Number.parseInt(totalFaultsMatch[1], 10);
    }

    const detectedMatch = /detected\s+faults?\s*[:=]\s*(\d+)/i.exec(line);
    if (detectedMatch) {
      bucket.detectedFaults = Number.parseInt(detectedMatch[1], 10);
    }
  }

  const evaluateBucket = (label, data, targetTestCov, targetFaultCov) => {
    if (data.testCoverage === null && data.faultCoverage === null) return;
    const anchor = data.lineNumber ?? 1;
    const primaryCov = data.testCoverage ?? data.faultCoverage;
    const severity =
      primaryCov < targetFaultCov - 10 ? "error" : primaryCov < targetTestCov ? "warning" : "info";
    findings.push({
      id: `atpg-${label.toLowerCase().replace(/\s+/g, "-")}-${fileMeta.relativePath}-${anchor}`,
      category: "atpg",
      severity,
      title: `${label} ATPG: Test Cov ${data.testCoverage ?? "N/A"}% / Fault Cov ${data.faultCoverage ?? "N/A"}%`,
      detail: [
        data.testCoverage !== null ? `Test Coverage=${data.testCoverage}%` : null,
        data.faultCoverage !== null ? `Fault Coverage=${data.faultCoverage}%` : null,
        data.patterns !== null ? `Patterns=${data.patterns}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      file: fileMeta.relativePath,
      absolutePath: fileMeta.absolutePath,
      lineNumber: anchor,
    });
  };

  evaluateBucket("Stuck-At", stuckAt, 98.0, 95.0);
  evaluateBucket("Transition", transition, 90.0, 85.0);

  return { stuckAt, transition, findings };
}

/** @param {string} jobDirectory @param {string} [status] */
export async function analyzeJobReports(jobDirectory, status) {
  if (status === undefined) {
    const saved = await readFile(path.join(jobDirectory, "job.json"), "utf8").catch(() => null);
    if (saved) status = JSON.parse(saved).status;
  }
  const files = await collectReportFiles(jobDirectory);
  const findings = [];
  const reportsScanned = [];
  let hasDrcTotal = false;

  const metrics = {
    drc: { violations: 0, warnings: 0 },
    scan: {
      chainCount: 0,
      totalScanCells: 0,
      maxLength: null,
      minLength: null,
      balanceRatio: null,
    },
    timing: { wns: null, tns: null, violatingPaths: 0, checkedPaths: 0 },
    area: {
      combinationalArea: null,
      sequentialArea: null,
      totalCellArea: null,
      totalArea: null,
      cellCount: null,
    },
    atpg: {
      stuckAt: { faultCoverage: null, testCoverage: null, patterns: null },
      transition: { faultCoverage: null, testCoverage: null, patterns: null },
    },
  };

  for (const fileMeta of files) {
    const content = await readFile(fileMeta.absolutePath, "utf8").catch(() => "");
    if (!content) continue;
    const categories = classifyReport(fileMeta.relativePath, content);
    if (categories.size === 0) continue;
    reportsScanned.push(fileMeta.relativePath);

    if (categories.has("drc")) {
      const res = parseDrcReport(content, fileMeta);
      if (res.declaredTotal !== null) hasDrcTotal = true;
      metrics.drc.violations += res.violations;
      metrics.drc.warnings += res.warnings;
      findings.push(...res.findings);
    }
    if (categories.has("scan")) {
      const res = parseScanChainReport(content, fileMeta);
      if (res.chainCount > metrics.scan.chainCount) metrics.scan.chainCount = res.chainCount;
      if (res.totalScanCells > metrics.scan.totalScanCells)
        metrics.scan.totalScanCells = res.totalScanCells;
      if (res.maxLength !== null) metrics.scan.maxLength = res.maxLength;
      if (res.minLength !== null) metrics.scan.minLength = res.minLength;
      if (res.balanceRatio !== null) metrics.scan.balanceRatio = res.balanceRatio;
      findings.push(...res.findings);
    }
    if (categories.has("timing")) {
      const res = parseTimingReport(content, fileMeta);
      if (res.wns !== null) {
        metrics.timing.wns =
          metrics.timing.wns === null ? res.wns : Math.min(metrics.timing.wns, res.wns);
      }
      if (res.tns !== null) {
        metrics.timing.tns =
          metrics.timing.tns === null ? res.tns : Math.min(metrics.timing.tns, res.tns);
      }
      metrics.timing.violatingPaths += res.violatingPaths;
      metrics.timing.checkedPaths += res.checkedPaths;
      findings.push(...res.findings);
    }
    if (categories.has("area")) {
      const res = parseAreaReport(content, fileMeta);
      if (res.combinationalArea !== null) metrics.area.combinationalArea = res.combinationalArea;
      if (res.sequentialArea !== null) metrics.area.sequentialArea = res.sequentialArea;
      if (res.totalCellArea !== null) metrics.area.totalCellArea = res.totalCellArea;
      if (res.totalArea !== null) metrics.area.totalArea = res.totalArea;
      if (res.cellCount !== null) metrics.area.cellCount = res.cellCount;
      findings.push(...res.findings);
    }
    if (categories.has("atpg")) {
      const res = parseAtpgReport(content, fileMeta);
      if (res.stuckAt.faultCoverage !== null)
        metrics.atpg.stuckAt.faultCoverage = res.stuckAt.faultCoverage;
      if (res.stuckAt.testCoverage !== null)
        metrics.atpg.stuckAt.testCoverage = res.stuckAt.testCoverage;
      if (res.stuckAt.patterns !== null) metrics.atpg.stuckAt.patterns = res.stuckAt.patterns;
      if (res.transition.faultCoverage !== null)
        metrics.atpg.transition.faultCoverage = res.transition.faultCoverage;
      if (res.transition.testCoverage !== null)
        metrics.atpg.transition.testCoverage = res.transition.testCoverage;
      if (res.transition.patterns !== null)
        metrics.atpg.transition.patterns = res.transition.patterns;
      findings.push(...res.findings);
    }
  }

  // Score calculation (0..100) and verdict (PASS / WARN / FAIL)
  let score = 100;
  const recommendations = [];

  if (metrics.drc.violations > 0) {
    score -= Math.min(40, metrics.drc.violations * 10);
    recommendations.push(
      `Resolve ${metrics.drc.violations} DFT DRC violation(s) (check clock/reset controllability or enable auto-fix).`,
    );
  }
  if (metrics.drc.warnings > 0) {
    score -= Math.min(10, metrics.drc.warnings * 2);
  }
  if (metrics.timing.wns !== null && metrics.timing.wns < 0) {
    score -= Math.min(35, Math.ceil(Math.abs(metrics.timing.wns) * 20) + 10);
    recommendations.push(
      `Fix negative timing slack (WNS=${metrics.timing.wns}, TNS=${metrics.timing.tns ?? "N/A"}) via constraint review or retiming/pipelining.`,
    );
  }
  if (metrics.scan.balanceRatio !== null && metrics.scan.balanceRatio < 0.8) {
    score -= 10;
    recommendations.push(
      `Rebalance scan chains (ratio=${metrics.scan.balanceRatio}); adjust scan chain count or set_scan_configuration -max_length.`,
    );
  }
  const safCov = metrics.atpg.stuckAt.testCoverage ?? metrics.atpg.stuckAt.faultCoverage;
  if (safCov !== null && safCov < 98.0) {
    score -= safCov < 90.0 ? 25 : 10;
    recommendations.push(
      `Improve Stuck-At coverage (Test=${metrics.atpg.stuckAt.testCoverage ?? "N/A"}%, Fault=${metrics.atpg.stuckAt.faultCoverage ?? "N/A"}%) by inserting test points or reviewing AU/ND faults.`,
    );
  }
  const tdfCov = metrics.atpg.transition.testCoverage ?? metrics.atpg.transition.faultCoverage;
  if (tdfCov !== null && tdfCov < 90.0) {
    score -= tdfCov < 80.0 ? 20 : 10;
    recommendations.push(
      `Improve Transition Fault coverage (Test=${metrics.atpg.transition.testCoverage ?? "N/A"}%, Fault=${metrics.atpg.transition.faultCoverage ?? "N/A"}%) by verifying OCC / launch-on-capture clocks.`,
    );
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const hasErrors = metrics.drc.violations > 0 || findings.some((f) => f.severity === "error");
  const hasWarnings = findings.some((f) => f.severity === "warning");
  const hasResults =
    hasDrcTotal ||
    findings.length > 0 ||
    metrics.timing.wns !== null ||
    metrics.timing.tns !== null ||
    metrics.scan.totalScanCells > 0;
  const failedJob = ["failed", "timed_out", "cancelled"].includes(status);
  let verdict = hasErrors || score < 60 ? "FAIL" : hasWarnings || score < 85 ? "WARN" : "PASS";
  if (!hasResults || (status === "running" && verdict === "PASS")) verdict = "WARN";
  if (failedJob) {
    verdict = "FAIL";
    score = 0;
    recommendations.push(
      `The EDA job ended with status ${status}. Inspect its log and output checks.`,
    );
  }
  if (!hasResults) {
    score = 0;
    recommendations.push(
      "No DFT or timing results could be read. Check the tool log and report paths.",
    );
  }

  return {
    analyzedAt: new Date().toISOString(),
    verdict,
    score,
    reportsScanned,
    metrics,
    findings,
    recommendations,
  };
}
