import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { analyzeUvmLog } from "./uvm-verifier.js";

const DEFAULT_TARGETS = {
  functional: 90,
  line: 90,
  toggle: 85,
  branch: 85,
  assertion: 90,
};

/**
 * Parse VCS URG dashboard/groups text or simulation log for coverage metrics & uncovered bins.
 */
export function parseCoverageReport(text) {
  const raw = String(text ?? "");
  const logCov = analyzeUvmLog(raw).coverage;
  const metrics = {
    functional: logCov.functional,
    line: logCov.line,
    toggle: logCov.toggle,
    branch: logCov.branch,
    assertion: logCov.assertion,
    cond: null,
    fsm: null,
  };

  const lines = raw.split(/\r?\n/);
  const uncoveredBins = [];

  // VCS URG dashboard table row:
  // SCORE   LINE   COND   TOGGLE FSM    BRANCH ASSERT GROUP
  // 88.50   92.10  84.00  86.50  90.00  85.20  95.00  82.40
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/\bLINE\b.*\bTOGGLE\b.*\bBRANCH\b/i.test(line)) {
      const cols = line
        .trim()
        .split(/\s+/)
        .map((c) => c.toUpperCase());
      const next = (lines[i + 1] || "").trim().split(/\s+/);
      if (next.length >= cols.length) {
        const readCol = (name) => {
          const idx = cols.indexOf(name);
          if (idx === -1) return null;
          const val = Number.parseFloat(next[idx]);
          return Number.isFinite(val) ? val : null;
        };
        if (metrics.line === null) metrics.line = readCol("LINE");
        if (metrics.cond === null) metrics.cond = readCol("COND");
        if (metrics.toggle === null) metrics.toggle = readCol("TOGGLE");
        if (metrics.fsm === null) metrics.fsm = readCol("FSM");
        if (metrics.branch === null) metrics.branch = readCol("BRANCH");
        if (metrics.assertion === null) metrics.assertion = readCol("ASSERT");
        if (metrics.functional === null) metrics.functional = readCol("GROUP");
      }
      continue;
    }

    // Explicit URG / coverpoint uncovered bin lines:
    // bin <name> [0/1] (0.00%)  OR  UNCOVERED bin <cp>.<bin> hits=0
    const binMatch =
      line.match(
        /\b(?:UNCOVERED\s+)?bin\s+([a-zA-Z0-9_.:/\[\]-]+)\s+(?:\[(\d+)\/(\d+)\]|hits\s*=\s*(\d+))/i,
      ) || line.match(/coverpoint\s+([a-zA-Z0-9_.:-]+)\s+.*?(?:0(?:\.0+)?%|hits\s*=\s*0)/i);
    if (binMatch) {
      const name = binMatch[1];
      const hits =
        binMatch[2] !== undefined
          ? Number.parseInt(binMatch[2], 10)
          : binMatch[4] !== undefined
            ? Number.parseInt(binMatch[4], 10)
            : 0;
      const goal = binMatch[3] !== undefined ? Number.parseInt(binMatch[3], 10) : 1;
      if (hits < goal) {
        uncoveredBins.push({
          bin: name,
          hits,
          goal,
          lineNumber: i + 1,
          raw: line.trim().slice(0, 240),
        });
      }
    }
  }

  return { metrics, uncoveredBins };
}

function classifyBinGap(binName) {
  const lower = String(binName).toLowerCase();
  if (/(err|error|fault|inject|corrupt|invalid|illegal|timeout|parity|crc|abort)/.test(lower)) {
    return {
      category: "error_injection_missing",
      action: `Add directed negative/error-injection UVM sequence targeting '${binName}'.`,
    };
  }
  if (
    /(full|empty|max|min|zero|wrap|overflow|underflow|boundary|corner|back2back|b2b)/.test(lower)
  ) {
    return {
      category: "corner_boundary",
      action: `Add boundary stress constraint weights (dist/solve-before) to hit '${binName}'.`,
    };
  }
  if (/(fsm|state|trans|reset|abort|idle)/.test(lower)) {
    return {
      category: "fsm_transition_or_unreachable",
      action: `Inspect RTL FSM reachability for '${binName}'; if reachable add state-transition sequence, otherwise document formal unreachable waiver.`,
    };
  }
  if (/(cross|x_|_x_)/.test(lower)) {
    return {
      category: "constraint_conflict",
      action: `Add cross-targeted constrained-random sequence combining orthogonal fields for '${binName}'.`,
    };
  }
  return {
    category: "unexcited_stimulus",
    action: `Increase constrained-random seed diversity or add targeted sequence item for '${binName}'.`,
  };
}

/**
 * Evaluate Coverage-Driven Verification (CDV) gate & generate targeted closure plan.
 * Enforces G4->G5 rule: coverage can NEVER pass when Checker Witness gate failed or was blocked!
 */

/**
 * Greedy CDV test/seed ranking & grading: orders runs by marginal new unique bin coverage,
 * flagging redundant zero-gain seeds so regressions stay lean.
 */
export function rankSeedRuns(seedRuns = []) {
  const remaining = seedRuns.map((run) => ({
    testName: String(run.testName || "unnamed"),
    seed: Number(run.seed || 1),
    runtimeSec: typeof run.runtimeSec === "number" ? run.runtimeSec : null,
    bins: new Set((run.hitBins || []).map((b) => String(b))),
  }));

  const covered = new Set();
  const ranked = [];

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestGain = -1;
    for (let i = 0; i < remaining.length; i += 1) {
      let gain = 0;
      for (const b of remaining[i].bins) {
        if (!covered.has(b)) gain += 1;
      }
      if (gain > bestGain) {
        bestGain = gain;
        bestIdx = i;
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0];
    for (const b of chosen.bins) covered.add(b);
    ranked.push({
      rank: ranked.length + 1,
      testName: chosen.testName,
      seed: chosen.seed,
      totalHitBins: chosen.bins.size,
      marginalNewBins: bestGain,
      cumulativeUniqueBins: covered.size,
      redundant: bestGain === 0,
      runtimeSec: chosen.runtimeSec,
    });
  }

  return {
    totalUniqueBins: covered.size,
    redundantSeedCount: ranked.filter((r) => r.redundant).length,
    rankedRuns: ranked,
  };
}

function buildConstraintWeightHint(gap) {
  switch (gap.category) {
    case "error_injection_missing":
      return {
        target: gap.target,
        strategy: "directed_negative_test",
        svSnippet: `// Directed negative sequence for ${gap.target}\n\`uvm_do_with(req, { inject_err == 1'b1; })`,
      };
    case "corner_boundary":
      return {
        target: gap.target,
        strategy: "dist_boundary_weight",
        svSnippet: `// Boost boundary probability for ${gap.target}\nconstraint c_${gap.target.replace(/[^a-zA-Z0-9_]/g, "_")} { val dist { 0 := 30, [1:MAX-1] := 20, MAX := 50 }; }`,
      };
    case "constraint_conflict":
      return {
        target: gap.target,
        strategy: "solve_before_cross",
        svSnippet: `// Break cross-constraint bias for ${gap.target}\nconstraint c_order { solve mode before burst_len; }`,
      };
    case "fsm_transition_or_unreachable":
      return {
        target: gap.target,
        strategy: "formal_unr_or_fsm_seq",
        svSnippet: `// Verify reachability via Formal UNR; if reachable, drive state sequence for ${gap.target}`,
      };
    default:
      return {
        target: gap.target,
        strategy: "multi_seed_random",
        svSnippet: `// Expand constrained-random seed diversity (+ntb_random_seed_automatic) for ${gap.target}`,
      };
  }
}

/**
 * @param {{
 *   coverageText?: string;
 *   coverageReportPath?: string | null;
 *   reportIssue?: string | null;
 *   verificationMode?: "directed" | "constrained_random" | "cdv";
 *   witnessResult?: { verdict?: string } | null;
 *   targets?: Partial<Record<"functional" | "line" | "toggle" | "branch" | "assertion", number>>;
 *   waivers?: Array<{ target: string; reason?: string; approved?: boolean }>;
 *   unrExclusions?: Array<{ bin: string; proofTool?: string; reason?: string }>;
 *   vplanItems?: Array<{ featureId: string; description?: string; coverpoints?: string[] }>;
 *   seedRuns?: Array<{ testName: string; seed: number; hitBins?: string[]; runtimeSec?: number }>;
 *   historyPath?: string | null;
 *   runId?: string | null;
 * }} options
 */
export async function evaluateCoverageDrivenGate({
  coverageText = "",
  coverageReportPath = null,
  reportIssue = null,
  verificationMode = "cdv",
  witnessResult = null,
  targets = {},
  waivers = [],
  unrExclusions = [],
  vplanItems = [],
  seedRuns = [],
  historyPath = null,
  runId = null,
}) {
  let rawText = coverageText;
  if (!rawText && coverageReportPath) {
    rawText = await readFile(coverageReportPath, "utf8");
  }

  const effectiveTargets = { ...DEFAULT_TARGETS, ...targets };
  const parsed = parseCoverageReport(rawText);

  // Check G4 prerequisite: if witnessResult is provided and not PASS, G5 is strictly BLOCKED.
  const g4Passed =
    witnessResult?.verdict === "PASS" || (verificationMode !== "cdv" && !witnessResult);
  const waivedSet = new Set(
    waivers
      .filter((w) => w?.approved === true && w.target)
      .map((w) => String(w.target).toLowerCase()),
  );

  const metricEvaluations = [];
  const gaps = [];
  let measuredCount = 0;

  for (const [metricName, targetPct] of Object.entries(effectiveTargets)) {
    if (targetPct === null || targetPct === undefined) continue;
    const measured = parsed.metrics[metricName] ?? null;
    const waived = waivedSet.has(metricName.toLowerCase());
    if (measured !== null) measuredCount += 1;

    const met = measured !== null ? measured >= targetPct : false;
    metricEvaluations.push({
      metric: metricName,
      measured,
      target: targetPct,
      deltaToTarget: measured !== null ? Number((targetPct - measured).toFixed(2)) : null,
      waived,
      status: met ? "PASS" : waived ? "WAIVED" : measured === null ? "MISSING" : "GAP",
    });

    if (!met && !waived) {
      gaps.push({
        kind: "metric",
        target: metricName,
        category: measured === null ? "tool_data_missing" : "unexcited_stimulus",
        measured,
        goal: targetPct,
        action:
          measured === null
            ? `Enable VCS -cm ${metricName} or functional covergroup sampling and run urg -dir simv.vdb.`
            : `Close ${Number((targetPct - measured).toFixed(2))}% gap on ${metricName} coverage (${measured}% -> ${targetPct}%) via targeted UVM sequences / additional seeds.`,
      });
    }
  }

  const unrSet = new Set(
    unrExclusions.filter((u) => u && u.bin).map((u) => String(u.bin).toLowerCase()),
  );
  const formalUnrExcludedBins = [];
  const riskWaivedBins = [];

  for (const bin of parsed.uncoveredBins) {
    const key = bin.bin.toLowerCase();
    if (unrSet.has(key)) {
      formalUnrExcludedBins.push(bin.bin);
      continue;
    }
    if (waivedSet.has(key)) {
      riskWaivedBins.push(bin.bin);
      continue;
    }
    const classified = classifyBinGap(bin.bin);
    gaps.push({
      kind: "bin",
      target: bin.bin,
      category: classified.category,
      hits: bin.hits,
      goal: bin.goal,
      lineNumber: bin.lineNumber,
      action: classified.action,
    });
  }

  let status = "PASS";
  const reasonCodes = [];
  if (!g4Passed) {
    status = "BLOCKED";
    reasonCodes.push("G4_CHECKER_WITNESS_NOT_PASSED");
  } else if (reportIssue) {
    status = "BLOCKED";
    reasonCodes.push(reportIssue);
  } else if (measuredCount === 0) {
    status = "BLOCKED";
    reasonCodes.push("NO_COVERAGE_DATA_COLLECTED");
  } else if (metricEvaluations.some((m) => m.status === "MISSING")) {
    status = "BLOCKED";
    reasonCodes.push("REQUIRED_COVERAGE_METRIC_MISSING");
  } else if (metricEvaluations.some((m) => m.status === "GAP")) {
    status = "FAIL";
    reasonCodes.push("COVERAGE_BELOW_TARGET");
  } else if (
    parsed.uncoveredBins.some(
      (b) => !waivedSet.has(b.bin.toLowerCase()) && !unrSet.has(b.bin.toLowerCase()),
    )
  ) {
    status = "WARN";
    reasonCodes.push("UNCOVERED_BINS_REMAIN");
  }

  // Optional CDV iteration history tracking & delta calculation
  let previousSnapshot = null;
  let iterationDelta = null;
  if (historyPath) {
    let history = [];
    try {
      await stat(historyPath);
      const parsedHist = JSON.parse(await readFile(historyPath, "utf8"));
      if (Array.isArray(parsedHist)) history = parsedHist;
    } catch {
      history = [];
    }
    if (history.length > 0) {
      previousSnapshot = history[history.length - 1];
      iterationDelta = {};
      for (const key of Object.keys(parsed.metrics)) {
        const cur = parsed.metrics[key];
        const prev = previousSnapshot?.metrics?.[key];
        if (typeof cur === "number" && typeof prev === "number") {
          iterationDelta[key] = Number((cur - prev).toFixed(2));
        }
      }
    }
    const entry = {
      timestamp: new Date().toISOString(),
      runId,
      status,
      metrics: parsed.metrics,
      gapCount: gaps.length,
    };
    history.push(entry);
    await mkdir(dirname(historyPath), { recursive: true });
    await writeFile(historyPath, JSON.stringify(history.slice(-50), null, 2) + "\n", "utf8");
  }

  const closureRecommendations = gaps.slice(0, 12).map((g) => g.action);
  if (!g4Passed) {
    closureRecommendations.unshift(
      "Coverage closure is blocked because Checker Witness gate did not PASS. Fix simulation failures or false-pass witness issues first.",
    );
  }

  const actionableBinGaps = gaps.filter((g) => g.kind === "bin");
  const constraintWeightHints = actionableBinGaps.slice(0, 12).map(buildConstraintWeightHint);
  const seedRanking = seedRuns.length > 0 ? rankSeedRuns(seedRuns) : null;
  const uncoveredLowerSet = new Set(actionableBinGaps.map((g) => g.target.toLowerCase()));
  const vplanTraceability = vplanItems.map((item) => {
    const cps = item.coverpoints || [];
    const openCoverpoints = cps.filter((cp) => {
      const low = cp.toLowerCase();
      for (const u of uncoveredLowerSet) {
        if (u === low || u.includes(low) || low.includes(u)) return true;
      }
      return false;
    });
    return {
      featureId: item.featureId,
      description: item.description ?? "",
      totalCoverpoints: cps.length,
      openCoverpoints,
      status: openCoverpoints.length === 0 ? "CLOSED" : "OPEN",
    };
  });

  return {
    gate: "G5_COVERAGE",
    verificationMode,
    status,
    g4PrerequisitePassed: g4Passed,
    reasonCodes,
    metrics: parsed.metrics,
    metricEvaluations,
    uncoveredBinCount: parsed.uncoveredBins.length,
    actionableUncoveredBinCount: actionableBinGaps.length,
    formalUnrExcludedBins,
    riskWaivedBins,
    gaps,
    constraintWeightHints,
    seedRanking,
    vplanTraceability,
    iterationDelta,
    closureRecommendations,
    evaluatedAt: new Date().toISOString(),
  };
}
