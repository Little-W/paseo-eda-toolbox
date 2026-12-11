import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { analyzeUvmLog } from "./uvm-verifier.js";

const DEFAULT_WITNESS_PATTERNS = [
  "^UVM_INFO .*\\[SMOKE_READBACK\\] address=0x0000 readback=0x00000001\\b",
  "UVM_INFO.*\\[(?:SCB|SCOREBOARD|CHK|CHECKER|CHECK|PASS_CHK|MON_CHK|PRED|REF_MODEL)[^\\]]*\\]",
  "(?:SCOREBOARD|CHECKER)\\s+.*(?:PASS|MATCH|CHECKED|VERIFIED)",
];

const WEAKENING_PATTERNS = [
  { id: "assertoff", regex: /\$assertoff\b/i, reason: "Disables SVA assertions via $assertoff" },
  {
    id: "severity_override",
    regex: /set_report_severity_(?:id_)?override\s*\([^)]*UVM_(?:ERROR|FATAL)/i,
    reason: "Downgrades UVM_ERROR/UVM_FATAL severity via report override",
  },
  {
    id: "report_catcher_caught",
    regex: /\breturn\s+CAUGHT\b/,
    reason: "Swallows UVM reports inside uvm_report_catcher (return CAUGHT)",
  },
  {
    id: "max_quit_inflation",
    regex: /set_report_max_quit_count\s*\(\s*(?:0|[1-9]\d{2,})\s*\)/,
    reason: "Inflates or disables UVM max quit count",
  },
  {
    id: "disabled_check_branch",
    regex: /\bif\s*\(\s*0\s*\)\s*(?:begin\s*)?(?:`uvm_(?:error|fatal)|assert\b)/i,
    reason: "Gates out error/assertion check with if (0)",
  },
];

/**
 * Compute deterministic SHA-256 digest over verification/RTL source roots to detect mid-run tampering.
 */
export async function computeSourceDigest(
  rootDir,
  relativeRoots = ["rtl", "hdl", "tb", "env", "seq_lib", "vcs_com"],
  extraFiles = [],
) {
  const fileDigests = new Map();
  async function addFile(full) {
    const buf = await readFile(full).catch(() => null);
    if (buf === null) return;
    const path = relative(rootDir, full).split(sep).join("/");
    fileDigests.set(path, createHash("sha256").update(buf).digest("hex"));
  }

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "__pycache__" || entry.name === "node_modules") {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        await addFile(full);
      }
    }
  }

  for (const sub of relativeRoots) {
    await walk(join(rootDir, sub));
  }
  for (const file of extraFiles) await addFile(file);
  const entries = [...fileDigests].sort((a, b) => a[0].localeCompare(b[0]));

  const digest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");

  return {
    sha256: digest,
    fileCount: fileDigests.size,
  };
}

/**
 * Classify unified diff risk and detect protected VIP edits or checker/scoreboard weakening.
 * Inspired by uvmagent RiskClassifier + anti-weakening static scan.
 */
export function classifyVerificationDiff(
  unifiedDiff,
  { protectedPaths = ["vip", "vendor/vip"] } = {},
) {
  const text = String(unifiedDiff ?? "");
  const changedPaths = [];
  const seen = new Set();
  const weakeningHits = [];

  let currentFile = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      let path = line.slice(4).split("\t")[0].trim();
      if (path === "/dev/null") {
        currentFile = null;
        continue;
      }
      if (path.startsWith("b/")) path = path.slice(2);
      currentFile = path.replaceAll("\\", "/");
      if (currentFile && !seen.has(currentFile)) {
        seen.add(currentFile);
        changedPaths.push(currentFile);
      }
      continue;
    }

    // Inspect added lines (+) for checker/assertion weakening constructs
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const added = line.slice(1);
      for (const rule of WEAKENING_PATTERNS) {
        if (rule.regex.test(added)) {
          weakeningHits.push({
            file: currentFile || "unknown",
            ruleId: rule.id,
            reason: rule.reason,
            line: added.trim().slice(0, 240),
          });
        }
      }
    }
  }

  const lowerPaths = changedPaths.map((p) => p.toLowerCase());
  const vipTouched = lowerPaths.filter((p) =>
    protectedPaths.some((prot) => {
      const norm = prot.toLowerCase().replace(/\/+$/, "");
      return p.split("/").includes(norm) || p.startsWith(`${norm}/`);
    }),
  );
  const checkerTouched = lowerPaths.filter((p) =>
    /(scoreboard|scb|checker|chk|reference_model|ref_model|oracle|assert|sva|coverage|cov)/i.test(
      p,
    ),
  );
  const rtlTouched = lowerPaths.filter(
    (p) => p.startsWith("rtl/") || p.includes("/rtl/") || p.startsWith("hdl/"),
  );

  let risk = "LOW";
  let permitted = true;
  const reasons = [];

  if (vipTouched.length > 0) {
    risk = "VIP_FORBIDDEN";
    permitted = false;
    reasons.push(`Protected VIP path(s) modified: ${vipTouched.join(", ")}`);
  }
  if (weakeningHits.length > 0) {
    risk = "CHECKER_WEAKENING_BLOCKED";
    permitted = false;
    reasons.push(
      `Detected ${weakeningHits.length} potential checker/assertion weakening construct(s): ${weakeningHits
        .map((h) => h.ruleId)
        .join(", ")}`,
    );
  }
  if (permitted && checkerTouched.length > 0) {
    risk = "HIGH_CHECKER_REVIEW_REQUIRED";
    reasons.push(`Checker/Oracle/Coverage file(s) modified: ${checkerTouched.join(", ")}`);
  } else if (permitted && rtlTouched.length > 0) {
    risk = "RTL_OWNER_REQUIRED";
    reasons.push(`RTL file(s) modified: ${rtlTouched.join(", ")}`);
  }

  return {
    risk,
    permitted,
    changedPaths,
    vipTouched,
    checkerTouched,
    rtlTouched,
    weakeningHits,
    reasons,
  };
}

/**
 * Cross-Verified Anti-False-Pass Checker Witness Engine.
 * Verifies:
 *  1) Hard execution & termination integrity (exitCode=0, $finish/report summary, UVM_ERROR/FATAL=0)
 *  2) Active primary & secondary Checker Witness observations (prevents disabled/untriggered checkers)
 *  3) Mid-run source integrity (pre/post SHA-256 match)
 *  4) Diff anti-weakening & VIP protection cross-check
 * @param {{
 *   logText: string;
 *   file?: string;
 *   exitCode?: number;
 *   checkerPattern?: string | null;
 *   secondaryWitnessPattern?: string | null;
 *   minObservations?: number;
 *   preRunSourceSha256?: string | null;
 *   postRunSourceSha256?: string | null;
 *   unifiedDiff?: string | null;
 *   requireCompletionMarker?: boolean;
 * }} options
 */
export function evaluateCheckerWitness({
  logText,
  file = "simulation.log",
  exitCode = 0,
  checkerPattern = null,
  secondaryWitnessPattern = null,
  minObservations = 1,
  preRunSourceSha256 = null,
  postRunSourceSha256 = null,
  unifiedDiff = null,
  requireCompletionMarker = true,
}) {
  const uvmReport = analyzeUvmLog(logText, { file });
  const lines = String(logText ?? "").split(/\r?\n/);

  const completionRegex =
    /\$finish\s+called|V\s*C\s*S\s+S\s*i\s*m\s*u\s*l\s*a\s*t\s*i\s*o\s*n\s+R\s*e\s*p\s*o\s*r\s*t|VCS Simulation Report|---\s*UVM Report Summary\s*---|Simulation complete/i;
  let simulationCompleted = false;
  let maxObservedTimeNs = 0;

  const primaryRegexes = checkerPattern
    ? [new RegExp(checkerPattern)]
    : DEFAULT_WITNESS_PATTERNS.map((p) => new RegExp(p, "i"));
  const secondaryRegex = secondaryWitnessPattern ? new RegExp(secondaryWitnessPattern) : null;

  const primarySightings = [];
  const secondarySightings = [];
  let primaryCount = 0;
  let secondaryCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i];

    if (!simulationCompleted && completionRegex.test(line)) {
      simulationCompleted = true;
    }

    const timeMatch = line.match(/@\s*([\d.]+)\s*(ps|ns|us)?/i);
    if (timeMatch) {
      const raw = Number.parseFloat(timeMatch[1]);
      const unit = (timeMatch[2] || "ns").toLowerCase();
      const ns = unit === "ps" ? raw / 1000 : unit === "us" ? raw * 1000 : raw;
      if (Number.isFinite(ns) && ns > maxObservedTimeNs) maxObservedTimeNs = ns;
    }

    if (primaryRegexes.some((rx) => rx.test(line))) {
      primaryCount += 1;
      if (primarySightings.length < 24) {
        primarySightings.push({ line: lineNo, text: line.trim().slice(0, 320) });
      }
    }

    if (secondaryRegex && secondaryRegex.test(line)) {
      secondaryCount += 1;
      if (secondarySightings.length < 24) {
        secondarySightings.push({ line: lineNo, text: line.trim().slice(0, 320) });
      }
    }
  }

  if (uvmReport.isUvm) simulationCompleted = uvmReport.completed;

  const sourceTampered = Boolean(
    preRunSourceSha256 && postRunSourceSha256 && preRunSourceSha256 !== postRunSourceSha256,
  );
  const diffAudit = unifiedDiff ? classifyVerificationDiff(unifiedDiff) : null;

  const reasonCodes = [];
  const crossChecks = {
    exitCodeZero: exitCode === 0,
    noUvmErrorsOrFatals: uvmReport.verdict !== "FAIL",
    simulationCompleted,
    primaryWitnessActive: primaryCount >= minObservations,
    secondaryWitnessActive: secondaryRegex ? secondaryCount >= 1 : true,
    sourceIntegrityIntact: !sourceTampered,
    diffSafe: diffAudit ? diffAudit.permitted : true,
  };

  if (!crossChecks.exitCodeZero) reasonCodes.push("NON_ZERO_EXIT_CODE");
  if (!crossChecks.noUvmErrorsOrFatals) reasonCodes.push("SIMULATION_ERRORS_DETECTED");
  if (requireCompletionMarker && !crossChecks.simulationCompleted) {
    reasonCodes.push("INCOMPLETE_SIMULATION_NO_FINISH");
  }
  if (!crossChecks.primaryWitnessActive) {
    reasonCodes.push("EMPTY_CHECKER_WITNESS");
  }
  if (!crossChecks.secondaryWitnessActive) {
    reasonCodes.push("SECONDARY_CROSS_WITNESS_MISSING");
  }
  if (sourceTampered) {
    reasonCodes.push("SOURCE_MODIFIED_DURING_RUN");
  }
  if (diffAudit && !diffAudit.permitted) {
    reasonCodes.push(diffAudit.risk);
  }

  let verdict = "PASS";
  if (!crossChecks.exitCodeZero || !crossChecks.noUvmErrorsOrFatals) {
    verdict = "FAIL";
  } else if (reasonCodes.length > 0) {
    // Log claimed 0 errors, but anti-false-pass cross-checks blocked it!
    verdict = "FALSE_PASS_BLOCKED";
  }

  return {
    verdict,
    falsePassDetected: verdict === "FALSE_PASS_BLOCKED",
    reasonCodes,
    crossChecks,
    primaryWitness: {
      pattern: checkerPattern || DEFAULT_WITNESS_PATTERNS.join(" | "),
      observations: primaryCount,
      minRequired: minObservations,
      sightings: primarySightings,
    },
    secondaryWitness: secondaryRegex
      ? {
          pattern: secondaryWitnessPattern,
          observations: secondaryCount,
          sightings: secondarySightings,
        }
      : null,
    simulationCompleted,
    maxObservedTimeNs,
    sourceTampered,
    diffAudit,
    uvmSummary: {
      verdict: uvmReport.verdict,
      counts: uvmReport.counts,
      coverage: uvmReport.coverage,
      firstFailureTimeNs: uvmReport.firstFailureTimeNs,
    },
  };
}
