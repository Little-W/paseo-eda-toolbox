import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PREFIX_RE = /^[a-z][a-z0-9_]*$/;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function validateUvmParams({ prefix, dutTop, tbTop, clock, reset, clockPeriodNs }) {
  if (typeof prefix !== "string" || !PREFIX_RE.test(prefix)) {
    throw new Error(`Invalid UVM prefix '${prefix}': must match /^[a-z][a-z0-9_]*$/`);
  }
  if (typeof dutTop !== "string" || !IDENT_RE.test(dutTop)) {
    throw new Error(`Invalid DUT top '${dutTop}': must be a valid Verilog identifier`);
  }
  if (typeof tbTop !== "string" || !IDENT_RE.test(tbTop)) {
    throw new Error(`Invalid TB top '${tbTop}': must be a valid Verilog identifier`);
  }
  if (typeof clock !== "string" || !IDENT_RE.test(clock)) {
    throw new Error(`Invalid clock signal '${clock}': must be a valid Verilog identifier`);
  }
  if (typeof reset !== "string" || !IDENT_RE.test(reset)) {
    throw new Error(`Invalid reset signal '${reset}': must be a valid Verilog identifier`);
  }
  if (clock === reset || dutTop === tbTop) {
    throw new Error("Clock and reset must be distinct, as must DUT and testbench tops");
  }
  if (!Number.isFinite(clockPeriodNs) || clockPeriodNs < 0.002) {
    throw new Error(
      `Invalid clockPeriodNs '${clockPeriodNs}': must be at least 0.002 ns at 1 ps precision`,
    );
  }
}

async function copyAndSubstitute(srcDir, destDir, substitute) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      [
        "instantiate.py",
        "template.json",
        "__pycache__",
        ".DS_Store",
        ".git",
        "logs",
        "csrc",
        "simv.daidir",
      ].includes(entry.name)
    )
      continue;
    const outName = substitute(entry.name);
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(destDir, outName);
    if (entry.isDirectory()) {
      await copyAndSubstitute(srcPath, dstPath, substitute);
    } else if (entry.isFile()) {
      const text = await readFile(srcPath, "utf8");
      await writeFile(dstPath, substitute(text), { mode: (await stat(srcPath)).mode & 0o777 });
    }
  }
}

async function collectFiles(dir, rootDir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push(relative(rootDir, full).split(sep).join("/"));
    }
  }
  return out;
}

/**
 * Instantiate the bundled UVM verification environment into destDir.
 * Uses bundled instantiate.py when python3 is available, with pure-JS fallback.
 * @param {{
 *   templateRoot: string;
 *   destDir: string;
 *   prefix: string;
 *   dutTop: string;
 *   tbTop?: string;
 *   clock?: string;
 *   reset?: string;
 *   clockPeriodNs?: number;
 *   rtlFiles?: string[];
 * }} options
 */
export async function generateUvmEnvironment({
  templateRoot,
  destDir,
  prefix,
  dutTop,
  tbTop,
  clock = "clk",
  reset = "rst_n",
  clockPeriodNs = 10,
  rtlFiles = [],
}) {
  const effectiveTbTop = tbTop || `${prefix}_tb`;
  validateUvmParams({
    prefix,
    dutTop,
    tbTop: effectiveTbTop,
    clock,
    reset,
    clockPeriodNs,
  });

  const rtlPaths = rtlFiles.map((file) => {
    if (typeof file !== "string" || !file || /[\r\n\0"]/.test(file) || /^[+-]/.test(file)) {
      throw new Error("Expected an RTL source path in rtlFiles");
    }
    return /\s/.test(file) ? `"${file}"` : file;
  });
  const root = await realpath(templateRoot);
  destDir = resolve(destDir);
  if (destDir === root || destDir.startsWith(root + sep)) {
    throw new Error("Choose a destination outside the template");
  }
  await mkdir(dirname(destDir), { recursive: true });
  const parent = await realpath(dirname(destDir));
  if (parent === root || parent.startsWith(root + sep) || destDir === root) {
    throw new Error("Choose a destination outside the template");
  }
  try {
    if ((await readdir(destDir)).length) throw new Error(`Destination is not empty: ${destDir}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const staging = await mkdtemp(join(parent, ".uvm-"));
  let engine = "instantiate.py";
  let createdFiles;
  try {
    const script = join(root, "scripts", "instantiate.py");
    await stat(script);
    try {
      await execFileAsync(
        "python3",
        [
          script,
          "--dest",
          staging,
          "--prefix",
          prefix,
          "--dut-top",
          dutTop,
          "--tb-top",
          effectiveTbTop,
          "--clock",
          clock,
          "--reset",
          reset,
          "--clock-period-ns",
          String(clockPeriodNs),
        ],
        { timeout: 30_000 },
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      engine = "js-fallback";
      const replacements = {
        __PREFIX__: prefix,
        __DUT_TOP__: dutTop,
        __TB_TOP__: effectiveTbTop,
        __CLOCK__: clock,
        __RESET__: reset,
        __CLOCK_PERIOD_NS__: String(clockPeriodNs),
      };
      const tokens = new RegExp(Object.keys(replacements).join("|"), "g");
      await copyAndSubstitute(root, staging, (text) =>
        text.replace(tokens, (token) => replacements[token]),
      );
      await writeFile(
        join(staging, ".uvm_template.json"),
        JSON.stringify(
          {
            template: "generic-uvm-environment",
            source_template: root,
            prefix,
            dut_top: dutTop,
            tb_top: effectiveTbTop,
            clock,
            reset,
            clock_period_ns: String(clockPeriodNs),
          },
          null,
          2,
        ) + "\n",
      );
    }
    if (rtlPaths.length) {
      await writeFile(join(staging, "vcs_com", "rtl.f"), rtlPaths.join("\n") + "\n");
    }
    createdFiles = await collectFiles(staging, staging);
    if (process.platform === "win32") {
      await rmdir(destDir).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    await rename(staging, destDir);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  createdFiles.sort();
  return {
    destDir,
    engine,
    prefix,
    dutTop,
    tbTop: effectiveTbTop,
    clock,
    reset,
    clockPeriodNs,
    fileCount: createdFiles.length,
    files: createdFiles,
    keyFiles: {
      interface: `tb/${prefix}_if.sv`,
      testbench: `tb/${prefix}_tb.sv`,
      driver: `env/agent/${prefix}_driver.sv`,
      monitor: `env/agent/${prefix}_monitor.sv`,
      smokeTest: `seq_lib/${prefix}_smoke_test.sv`,
      rtlFilelist: "vcs_com/rtl.f",
      verifFilelist: "vcs_com/verif.f",
    },
    nextSteps: [
      `Check ${dutTop} port connections in tb/${prefix}_tb.sv against the design interface.`,
      `Adapt the driver, monitor and readback sequence if the DUT differs from the example register bus.`,
      `Run make comp and make run with VCS and UVM 1.2. Analyze the run log with eda_uvm_analyze_log.`,
    ],
  };
}

function timeInNs(value, unit) {
  const scale = { fs: 1e-6, ps: 1e-3, ns: 1, us: 1e3, ms: 1e6, s: 1e9 };
  return Number.isFinite(value) && unit ? value * scale[unit.toLowerCase()] : null;
}

/**
 * Analyze a UVM or RTL simulation log (VCS, Xcelium, Questa, Verilator, iverilog/vvp).
 */
export function analyzeUvmLog(logText, { file = "simulation.log", vcdPath = null } = {}) {
  const lines = String(logText ?? "").split(/\r?\n/);

  const counts = {
    info: 0,
    warning: 0,
    error: 0,
    fatal: 0,
    assertionsFailed: 0,
    mismatches: 0,
    simulatorErrors: 0,
  };
  let summaryCounts = null;
  let rtlChecksCompleted = false;
  let sawUvm = false;

  const coverage = {
    functional: null,
    line: null,
    toggle: null,
    branch: null,
    assertion: null,
  };

  const findings = [];
  const suggestedSignals = new Set();
  let firstFailureTimeNs = null;
  let findingCounter = 0;

  const recordFailureTime = (t) => {
    if (Number.isFinite(t) && (firstFailureTimeNs === null || t < firstFailureTimeNs)) {
      firstFailureTimeNs = t;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i].trim().replace(/^#\s*/, "");

    if (/---\s*UVM Report Summary\s*---/i.test(line)) {
      sawUvm = true;
      summaryCounts = {};
      continue;
    }
    const total = line.match(/^UVM_(INFO|WARNING|ERROR|FATAL)\s*:\s*(\d+)\s*$/);
    if (total) {
      sawUvm = true;
      const severity = total[1].toLowerCase();
      const value = Number(total[2]);
      if (summaryCounts) summaryCounts[severity] = value;
      counts[severity] = Math.max(counts[severity], value);
      continue;
    }

    // Standard UVM message:
    // UVM_ERROR tb/dut_scb.sv(45) @ 120ns: uvm_test_top.env.scb [SCB_ERR] Data mismatch on signal=out_data
    const uvmMatch = line.match(
      /^(UVM_INFO|UVM_WARNING|UVM_ERROR|UVM_FATAL)\s+(?:([^\s(]+)\((\d+)\)\s+)?@\s*([\d.]+)\s*(fs|ps|ns|us|ms|s)?\s*:\s*([^\[]+)\[([^\]]+)\]\s*(.*)$/,
    );
    if (uvmMatch) {
      sawUvm = true;
      const level = uvmMatch[1];
      const sourceFile = uvmMatch[2] || null;
      const sourceLine = uvmMatch[3] ? Number.parseInt(uvmMatch[3], 10) : null;
      const rawTime = Number.parseFloat(uvmMatch[4]);
      const timeNs = timeInNs(rawTime, uvmMatch[5]);
      const component = uvmMatch[6].trim();
      const msgId = uvmMatch[7].trim();
      const detail = uvmMatch[8].trim();

      if (level === "UVM_INFO") counts.info += 1;
      else if (level === "UVM_WARNING") counts.warning += 1;
      else if (level === "UVM_ERROR") counts.error += 1;
      else if (level === "UVM_FATAL") counts.fatal += 1;

      if (level === "UVM_ERROR" || level === "UVM_FATAL" || level === "UVM_WARNING") {
        if (level !== "UVM_WARNING") recordFailureTime(timeNs);
        const sigMatch = detail.match(
          /(?:signal|port|output|reg|wire)\s*[=:]\s*['"]?([a-zA-Z_][a-zA-Z0-9_]*)['"]?/i,
        );
        if (sigMatch) suggestedSignals.add(sigMatch[1]);
        findingCounter += 1;
        findings.push({
          id: `uvm-${findingCounter}`,
          category: "uvm",
          severity: level === "UVM_WARNING" ? "warning" : "error",
          level,
          title: `${level} [${msgId}] @ ${uvmMatch[4]}${uvmMatch[5] || ""}`,
          detail: `${component}: ${detail}`,
          timeNs,
          component,
          messageId: msgId,
          file: sourceFile || file,
          lineNumber: sourceLine || lineNo,
          logLineNumber: lineNo,
        });
      }
      continue;
    }

    // SVA / $error / assertion failure
    if (/\b(?:Assertion|SVA)\b.*\b(?:failed|failure|error)\b/i.test(line)) {
      counts.assertionsFailed += 1;
      const tMatch = line.match(/(?:@|at\s+time)\s*([\d.]+)\s*(fs|ps|ns|us|ms|s)?/i);
      const timeNs = tMatch ? timeInNs(Number(tMatch[1]), tMatch[2]) : null;
      if (timeNs !== null) recordFailureTime(timeNs);
      const locMatch = line.match(/([a-zA-Z0-9_./-]+\.(?:sv|svh|v)):(\d+)/);
      findingCounter += 1;
      findings.push({
        id: `sva-${findingCounter}`,
        category: "assertion",
        severity: "error",
        level: "ASSERTION_FAIL",
        title: `SVA / Assertion failure${timeNs !== null ? ` @ ${timeNs}ns` : ""}`,
        detail: line.trim(),
        timeNs,
        file: locMatch ? locMatch[1] : file,
        lineNumber: locMatch ? Number.parseInt(locMatch[2], 10) : lineNo,
        logLineNumber: lineNo,
      });
      continue;
    }

    const otherUvm = line.match(/^UVM_(ERROR|FATAL|WARNING|INFO)\b/);
    if (otherUvm) {
      sawUvm = true;
      counts[otherUvm[1].toLowerCase()]++;
    }
    const simulatorFailure =
      /^(?:\*\*\s+(?:Error|Fatal)\b|(?:\[\d+\]\s*)?%Error\b|(?:Error|Fatal)(?:-|:)|(?:xrun|xmelab|xmvlog|xmsim):\s*\*[EF],|.+:\d+:\s*(?:syntax error|error:))/i.test(
        line,
      );
    if (simulatorFailure || (otherUvm && /ERROR|FATAL/.test(otherUvm[1]))) {
      if (simulatorFailure) counts.simulatorErrors++;
      findings.push({
        id: `log-${++findingCounter}`,
        category: otherUvm ? "uvm" : "simulator",
        severity: "error",
        level: otherUvm ? otherUvm[0] : "SIMULATOR_ERROR",
        title: line,
        detail: line,
        file,
        lineNumber: lineNo,
        logLineNumber: lineNo,
      });
      continue;
    }
    const rtlSummary =
      line.match(/^(?:Hint:\s*)?Mismatches:\s*(\d+)\s+in\s+([1-9]\d*)\s+samples\b/i) ||
      line.match(/^Hint:\s*Total mismatched samples is (\d+) out of ([1-9]\d*) samples\b/i);
    if (rtlSummary) {
      rtlChecksCompleted = true;
      counts.mismatches = Math.max(counts.mismatches, Number(rtlSummary[1]));
    }

    // VerilogEval / Icarus Verilog mismatch line
    const mismatchMatch = line.match(
      /Output\s+'([^']+)'\s+has\s+(\d+)\s+mismatch(?:es)?\.?\s*(?:First mismatch occurred at time\s+(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)?)?/i,
    );
    if (mismatchMatch) {
      const sig = mismatchMatch[1];
      const count = Number.parseInt(mismatchMatch[2], 10);
      if (!count) continue;
      const t = timeInNs(Number(mismatchMatch[3]), mismatchMatch[4]);
      counts.mismatches += count;
      suggestedSignals.add(sig);
      if (t !== null) recordFailureTime(t);
      findingCounter += 1;
      findings.push({
        id: `sim-mismatch-${findingCounter}`,
        category: "waveform_mismatch",
        severity: "error",
        level: "MISMATCH",
        title: `Output '${sig}' mismatch (${count} samples${t !== null ? `, first @ ${t}` : ""})`,
        detail: line.trim(),
        timeNs: t,
        file,
        lineNumber: lineNo,
        logLineNumber: lineNo,
      });
      continue;
    }

    // Coverage extraction
    const funcCov = line.match(/Functional\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (funcCov) coverage.functional = Number.parseFloat(funcCov[1]);
    const lineCov = line.match(/Line\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (lineCov) coverage.line = Number.parseFloat(lineCov[1]);
    const toggleCov = line.match(/Toggle\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (toggleCov) coverage.toggle = Number.parseFloat(toggleCov[1]);
    const branchCov = line.match(/Branch\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (branchCov) coverage.branch = Number.parseFloat(branchCov[1]);
    const assertCov = line.match(/Assertion\s+Coverage\s*[:=]\s*([\d.]+)\s*%/i);
    if (assertCov) coverage.assertion = Number.parseFloat(assertCov[1]);
  }

  const completed = sawUvm
    ? summaryCounts !== null &&
      ["info", "warning", "error", "fatal"].every((key) => key in summaryCounts)
    : rtlChecksCompleted;

  let score = 100;
  score -= counts.fatal * 40;
  score -= (counts.error + counts.simulatorErrors) * 15;
  score -= counts.assertionsFailed * 15;
  score -=
    counts.mismatches > 0 ? Math.min(35, 15 + Math.ceil(Math.log2(counts.mismatches + 1)) * 5) : 0;
  score -= Math.min(15, counts.warning * 3);
  if (coverage.functional !== null && coverage.functional < 85) score -= 10;
  score = Math.max(0, Math.min(100, score));

  const hasHardFailure =
    counts.simulatorErrors > 0 ||
    counts.fatal > 0 ||
    counts.error > 0 ||
    counts.assertionsFailed > 0 ||
    counts.mismatches > 0;
  const verdict = hasHardFailure
    ? "FAIL"
    : !completed
      ? "INCOMPLETE"
      : counts.warning > 0 || (coverage.functional !== null && coverage.functional < 90)
        ? "WARN"
        : "PASS";

  const recommendations = [];
  if (hasHardFailure) {
    recommendations.push(
      `Simulation failed with ${counts.fatal} UVM_FATAL, ${counts.error} UVM_ERROR, ${counts.assertionsFailed} assertion failure(s), ${counts.simulatorErrors} simulator error(s), and ${counts.mismatches} output mismatch(es).`,
    );
    if (firstFailureTimeNs !== null) {
      recommendations.push(
        `Run eda_waveform_trace centered at time ${firstFailureTimeNs}ns${
          suggestedSignals.size > 0 ? ` for signal(s) [${[...suggestedSignals].join(", ")}]` : ""
        }${vcdPath ? ` on ${vcdPath}` : ""} to backtrace driving RTL logic.`,
      );
    }
  } else if (!completed) {
    recommendations.push("Supply the complete UVM report summary or RTL mismatch summary.");
  } else if (verdict === "WARN") {
    recommendations.push(
      "Simulation passed without errors, but warnings or sub-90% coverage remain. Expand constrained-random sequences or review UVM_WARNING items.",
    );
  } else {
    recommendations.push("The simulation summary reports no failures.");
  }

  return {
    file,
    vcdPath,
    verdict,
    completed,
    isUvm: sawUvm,
    score: verdict === "INCOMPLETE" ? null : score,
    counts,
    coverage,
    firstFailureTimeNs,
    suggestedTraceSignals: [...suggestedSignals],
    findings,
    recommendations,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Read a UVM/simulation log file from disk and analyze it.
 */
export async function analyzeUvmLogFile(logPath, options = {}) {
  const text = await readFile(logPath, "utf8");
  return analyzeUvmLog(text, { ...options, file: options.file || logPath });
}
