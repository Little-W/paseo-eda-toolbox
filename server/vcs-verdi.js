import { execFile, spawn } from "node:child_process";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { computeSourceDigest, evaluateCheckerWitness } from "./checker-witness.js";
import { evaluateCoverageDrivenGate } from "./coverage-driver.js";

const execFileAsync = promisify(execFile);

async function runLoggedCommand(file, args, { cwd, env, timeout, log }) {
  const stream = await open(log, "w");
  try {
    return await new Promise((resolveExit, rejectSpawn) => {
      const child = spawn(file, args, { cwd, env, stdio: ["ignore", stream.fd, stream.fd] });
      const timer = setTimeout(() => {
        resolveExit({ exitCode: 124, timedOut: true, signal: null });
        child.kill("SIGKILL");
      }, timeout);
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectSpawn(error);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolveExit({ exitCode: code ?? 1, timedOut: false, signal });
      });
    });
  } catch (error) {
    await stream.writeFile(error.message + "\n");
    return { exitCode: 1, timedOut: false, signal: null };
  } finally {
    await stream.close();
  }
}

function classifyUrgFailure(text) {
  if (
    /Error-\[[^\]]*(?:LICENSE|LIC-[^\]]*)\]|(?:license|feature) checkout (?:failed|denied)|cannot (?:connect to|obtain) (?:a |the )?licen[sc]e|FLEX(?:net|lm) Licensing error/i.test(
      text,
    )
  ) {
    return "URG_LICENSE_ERROR";
  }
  return /Error-\[URG-LTFF\]/i.test(text) ? "URG_COVERAGE_LOAD_ERROR" : "URG_FAILED";
}

const STRIP_ENV_VARS = [
  "BASH_ENV",
  "ENV",
  "LD_LIBRARY_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "OPENAI_API_KEY",
  "UVM_MODEL_KEY",
];

/**
 * Cleanly load Linux site EDA tool environment by sourcing an optional setup script.
 * Probes vlogan, vcs, verdi, and urg executables.
 */
export async function loadSiteToolEnvironment(setupScript = null) {
  const baseEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1" };
  for (const key of STRIP_ENV_VARS) delete baseEnv[key];

  let toolEnv = baseEnv;
  if (setupScript) {
    if (process.platform !== "linux") {
      throw new Error("Site EDA setup script sourcing is supported on Linux hosts only.");
    }
    const { stdout } = await execFileAsync(
      "/bin/bash",
      ["-c", 'source "$1" >/dev/null && exec /usr/bin/env -0', "eda-vcs", setupScript],
      { env: baseEnv, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
    );
    toolEnv = {};
    for (const item of stdout.split("\0")) {
      if (!item) continue;
      const idx = item.indexOf("=");
      if (idx > 0) toolEnv[item.slice(0, idx)] = item.slice(idx + 1);
    }
  }

  const probeTool = async (name) => {
    try {
      const { stdout } = await execFileAsync("which", [name], { env: toolEnv, timeout: 5_000 });
      return stdout.trim() || null;
    } catch {
      return null;
    }
  };

  const [vlogan, vcs, verdi, urg] = await Promise.all([
    probeTool("vlogan"),
    probeTool("vcs"),
    probeTool("verdi"),
    probeTool("urg"),
  ]);

  return {
    env: toolEnv,
    tools: { vlogan, vcs, verdi, urg },
  };
}

/**
 * Run a Linux VCS simulation with FSDB dump, coverage collection, pre/post SHA-256 tamper detection,
 * and cross-verified Checker Witness gate.
 * @param {{
 *   workspaceDir: string;
 *   workspaceId?: string;
 *   workflowRunId?: string;
 *   projectDirectory?: string;
 *   tbTop?: string;
 *   sequence?: string;
 *   enableVcd?: boolean;
 *   caseName: string;
 *   verificationMode?: "directed" | "constrained_random" | "cdv";
 *   seed?: number;
 *   rtlFilelist?: string;
 *   verifFilelist?: string;
 *   uvmTestname?: string | null;
 *   enableFsdb?: boolean;
 *   enableCoverage?: boolean;
 *   setupScript?: string | null;
 *   checkerPattern?: string | null;
 *   secondaryWitnessPattern?: string | null;
 *   minObservations?: number;
 *   coverageTargets?: Record<string, number>;
 *   timeoutSeconds?: number;
 *   extraVcsArgs?: string[];
 *   extraSimArgs?: string[];
 * }} options
 */
export async function runVcsCase({
  workspaceDir,
  workspaceId,
  workflowRunId,
  projectDirectory,
  tbTop,
  sequence,
  enableVcd = false,
  caseName,
  verificationMode = "cdv",
  seed = 1,
  rtlFilelist = "vcs_com/rtl.f",
  verifFilelist = "vcs_com/verif.f",
  uvmTestname = null,
  enableFsdb = true,
  enableCoverage = true,
  setupScript = null,
  checkerPattern = null,
  secondaryWitnessPattern = null,
  minObservations = 1,
  coverageTargets = {},
  timeoutSeconds = 600,
  extraVcsArgs = [],
  extraSimArgs = [],
}) {
  if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(caseName)) {
    throw new Error(`Invalid caseName '${caseName}'`);
  }
  if (!Number.isInteger(seed) || seed < 1 || seed > 2_147_483_647) {
    throw new Error(`Invalid seed '${seed}': expected integer in [1, 2147483647]`);
  }

  const { env, tools } = await loadSiteToolEnvironment(
    setupScript ? resolve(workspaceDir, setupScript) : null,
  );
  if (!tools.vcs) {
    throw new Error(
      "VCS executable not found in PATH or setupScript environment. Configure a Linux site setup script or ensure vcs is installed.",
    );
  }

  const runsRoot = join(workspaceDir, "eda-vcs-runs");
  const runId = `${caseName}_s${seed}_${Date.now()}`;
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });

  const effectiveCoverage = verificationMode === "cdv" ? true : enableCoverage;
  const startedAt = new Date().toISOString();

  const compileDirectory = projectDirectory ?? workspaceDir;
  const rtlF = resolve(compileDirectory, rtlFilelist);
  const verifF = resolve(compileDirectory, verifFilelist);
  const compileInputs = [rtlF, verifF];
  const vipF = join(compileDirectory, "vcs_com", "vip.f");
  if (
    projectDirectory &&
    (await stat(vipF).then(
      (entry) => entry.isFile(),
      () => false,
    ))
  ) {
    compileInputs.push(vipF);
  }
  const sourceRoots = ["rtl", "hdl", "tb", "env", "seq_lib", "vcs_com"];
  const relativeProject = relative(workspaceDir, compileDirectory);
  if (relativeProject) sourceRoots.push(...sourceRoots.map((root) => join(relativeProject, root)));
  // Include the concrete sources listed by the generated RTL filelist.
  const rtlEntries = await readFile(rtlF, "utf8").catch(() => "");
  const rtlSources = rtlEntries.split(/\r?\n/).flatMap((line) => {
    const source = line.trim().replace(/^"(.*)"$/, "$1");
    return /^[^+-].*\.(?:svh?|vh?)$/i.test(source) && !source.startsWith("//")
      ? [resolve(compileDirectory, source)]
      : [];
  });
  const digest = () =>
    computeSourceDigest(workspaceDir, sourceRoots, [...compileInputs, ...rtlSources]);
  const preDigest = await digest();
  const simvPath = join(runDir, "simv");
  const vdbPath = join(runDir, "simv.vdb");
  const fsdbPath = join(runDir, `${caseName}_s${seed}.fsdb`);
  const vcdPath = join(runDir, "wave.vcd");
  const compileLogPath = join(runDir, "vcs_compile.log");
  const simLogPath = join(runDir, `${caseName}.log`);

  const vcsArgs = [
    "-full64",
    "-sverilog",
    "-ntb_opts",
    "uvm-1.2",
    "-timescale=1ns/1ps",
    "-debug_access+all",
    "-kdb",
    "-lca",
    "-l",
    compileLogPath,
    "-o",
    simvPath,
    `-Mdir=${join(runDir, "csrc")}`,
    ...compileInputs.flatMap((file) => ["-f", file]),
  ];
  if (tbTop) vcsArgs.push("-top", tbTop);
  if (enableFsdb) {
    vcsArgs.push("+define+DUMP_FSDB", `+define+FSDB_FILE=\\"${fsdbPath}\\"`);
  }
  if (effectiveCoverage) {
    vcsArgs.push("-cm", "line+cond+fsm+tgl+branch+assert", "-cm_dir", vdbPath);
  }
  vcsArgs.push(...extraVcsArgs);

  const compileConsole = join(runDir, "vcs_console.log");
  const compile = await runLoggedCommand(tools.vcs, vcsArgs, {
    cwd: compileDirectory,
    env,
    timeout: timeoutSeconds * 1000,
    log: compileConsole,
  });
  const compileExit = compile.exitCode;
  const compileLog = (await stat(compileLogPath).catch(() => null))?.size
    ? compileLogPath
    : compileConsole;
  let simulation = null;
  let resultLog = compileLog;

  if (compileExit === 0) {
    const simArgs = [`+ntb_random_seed=${seed}`, "-l", simLogPath];
    if (uvmTestname) simArgs.push(`+UVM_TESTNAME=${uvmTestname}`);
    if (sequence) simArgs.push(`+SEQ=${sequence}`);
    if (enableVcd) simArgs.push(`+vcdfile=${vcdPath}`);
    if (enableFsdb) simArgs.push(`+fsdbfile=${fsdbPath}`, `+fsdbfile+${fsdbPath}`);
    if (effectiveCoverage)
      simArgs.push("-cm", "line+cond+fsm+tgl+branch+assert", "-cm_dir", vdbPath);
    simArgs.push(...extraSimArgs);

    const simConsole = join(runDir, "sim_console.log");
    simulation = await runLoggedCommand(simvPath, simArgs, {
      cwd: runDir,
      env,
      timeout: timeoutSeconds * 1000,
      log: simConsole,
    });
    resultLog = (await stat(simLogPath).catch(() => null))?.size ? simLogPath : simConsole;
  }
  const simLogText = await readFile(resultLog, "utf8");
  const simExit = simulation?.exitCode ?? null;

  let urgReportPath = null;
  let urgLogPath = null;
  let urgExit = null;
  let urgIssue = effectiveCoverage ? "URG_NOT_RUN" : null;
  if (compileExit === 0 && simExit === 0 && effectiveCoverage) {
    urgIssue = "URG_UNAVAILABLE";
    if (tools.urg) {
      const urgOutDir = join(runDir, "urgReport");
      urgLogPath = join(runDir, "urg.log");
      const urg = await runLoggedCommand(
        tools.urg,
        ["-full64", "-dir", vdbPath, "-format", "text", "-report", urgOutDir],
        { cwd: runDir, env, timeout: 120_000, log: urgLogPath },
      );
      urgExit = urg.exitCode;
      if (urgExit === 0) {
        const dashboard = join(urgOutDir, "dashboard.txt");
        const info = await stat(dashboard).catch(() => null);
        urgIssue = info?.isFile() && info.size > 0 ? null : "URG_REPORT_MISSING";
        if (!urgIssue) urgReportPath = dashboard;
      } else {
        urgIssue = urg.timedOut
          ? "URG_TIMEOUT"
          : classifyUrgFailure(await readFile(urgLogPath, "utf8"));
      }
    }
  }

  const postDigest = await digest();

  const witness = evaluateCheckerWitness({
    logText: simLogText,
    file: relative(workspaceDir, resultLog).split(sep).join("/"),
    exitCode: compileExit !== 0 ? compileExit : simExit,
    checkerPattern,
    secondaryWitnessPattern,
    minObservations,
    preRunSourceSha256: preDigest.sha256,
    postRunSourceSha256: postDigest.sha256,
  });

  const coverage = await evaluateCoverageDrivenGate({
    coverageText: urgReportPath ? await readFile(urgReportPath, "utf8") : simLogText,
    reportIssue: verificationMode === "cdv" ? urgIssue : null,
    witnessResult: witness,
    targets: coverageTargets,
    verificationMode,
    historyPath: join(runsRoot, "coverage-history.json"),
    runId,
  });

  // Discover FSDB waveform & simv.daidir
  const runEntries = await readdir(runDir).catch(() => []);
  const hasData = async (file) =>
    stat(file).then(
      (entry) => entry.isFile() && entry.size > 0,
      () => false,
    );
  const fsdbFile = runEntries.find((f) => f.toLowerCase().endsWith(".fsdb"));
  const fsdbReady = fsdbFile && (await hasData(join(runDir, fsdbFile)));
  const vcdReady = await hasData(vcdPath);
  const daidirExists = await stat(join(runDir, "simv.daidir"))
    .then((s) => s.isDirectory())
    .catch(() => false);

  const report = {
    runId,
    ...(workspaceId && { workspaceId }),
    ...(workflowRunId && { workflowRunId }),
    caseName,
    seed,
    verificationMode,
    projectDirectory: relativeProject || ".",
    tbTop,
    sequence,
    uvmTestname,
    startedAt,
    endedAt: new Date().toISOString(),
    directory: relative(workspaceDir, runDir).split(sep).join("/"),
    compileExit,
    compileTimedOut: compile.timedOut,
    compileSignal: compile.signal,
    simExit,
    simTimedOut: simulation?.timedOut ?? false,
    simSignal: simulation?.signal ?? null,
    status: witness.verdict,
    compileConsole: relative(workspaceDir, compileConsole).split(sep).join("/"),
    compileLog: relative(workspaceDir, compileLog).split(sep).join("/"),
    preRunSourceSha256: preDigest.sha256,
    postRunSourceSha256: postDigest.sha256,
    sourceChangedDuringRun: witness.sourceTampered,
    vcdPath: vcdReady ? relative(workspaceDir, vcdPath).split(sep).join("/") : null,
    fsdbPath: fsdbReady
      ? relative(workspaceDir, join(runDir, fsdbFile)).split(sep).join("/")
      : null,
    dbDir: daidirExists
      ? relative(workspaceDir, join(runDir, "simv.daidir")).split(sep).join("/")
      : null,
    simLog: relative(workspaceDir, resultLog).split(sep).join("/"),
    urgExit,
    urgIssue,
    urgLog: urgLogPath ? relative(workspaceDir, urgLogPath).split(sep).join("/") : null,
    urgReport: urgReportPath ? relative(workspaceDir, urgReportPath).split(sep).join("/") : null,
    tools,
    witness,
    coverage,
  };

  await writeFile(join(runDir, "report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  return report;
}

/**
 * List recent VCS runs recorded under <workspace>/eda-vcs-runs.
 */
export async function listVcsRuns(workspaceDir, limit = 30, workspaceId, workflowRunId) {
  const runsRoot = join(workspaceDir, "eda-vcs-runs");
  const entries = await readdir(runsRoot, { withFileTypes: true }).catch(() => []);
  const reports = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const reportPath = join(runsRoot, entry.name, "report.json");
    try {
      const parsed = JSON.parse(await readFile(reportPath, "utf8"));
      if (workspaceId && parsed.workspaceId && parsed.workspaceId !== workspaceId) continue;
      if (workflowRunId && parsed.workflowRunId !== workflowRunId) continue;
      reports.push(parsed);
    } catch {
      // ignore incomplete directories
    }
  }
  reports.sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
  return reports.slice(0, limit);
}

/**
 * One-click Verdi launcher on Linux for an FSDB waveform + optional simv.daidir.
 * @param {{
 *   fsdbAbsolutePath: string;
 *   dbDirAbsolutePath?: string | null;
 *   setupScript?: string | null;
 *   dryRun?: boolean;
 * }} options
 */
export async function launchVerdi({
  fsdbAbsolutePath,
  dbDirAbsolutePath = null,
  setupScript = null,
  dryRun = false,
}) {
  if (!fsdbAbsolutePath || !fsdbAbsolutePath.toLowerCase().endsWith(".fsdb")) {
    throw new Error("Verdi launch requires a valid .fsdb waveform file.");
  }
  const fsdbInfo = await stat(fsdbAbsolutePath).catch(() => null);
  if (!fsdbInfo || !fsdbInfo.isFile() || fsdbInfo.size === 0) {
    throw new Error(`FSDB waveform not found or empty: ${basename(fsdbAbsolutePath)}`);
  }

  let effectiveDbDir = dbDirAbsolutePath;
  if (!effectiveDbDir) {
    const candidate = join(resolve(fsdbAbsolutePath, ".."), "simv.daidir");
    const exists = await stat(candidate)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (exists) effectiveDbDir = candidate;
  }

  const args = ["-ssf", fsdbAbsolutePath];
  if (effectiveDbDir) args.push("-dbdir", effectiveDbDir);

  if (dryRun) {
    return {
      launched: false,
      dryRun: true,
      command: ["verdi", ...args],
      fsdbPath: fsdbAbsolutePath,
      dbDir: effectiveDbDir,
    };
  }

  if (process.platform !== "linux") {
    throw new Error("Verdi GUI launch is supported on Linux X11/Wayland hosts only.");
  }

  const { env, tools } = await loadSiteToolEnvironment(setupScript);
  if (!env.DISPLAY) {
    throw new Error(
      "DISPLAY environment variable is not set; Verdi requires an active X11 graphical session.",
    );
  }
  if (!tools.verdi) {
    throw new Error("verdi executable not found in PATH or setupScript environment.");
  }

  const workDir = resolve(fsdbAbsolutePath, "..");
  const child = spawn(tools.verdi, args, {
    cwd: workDir,
    env,
    detached: true,
    stdio: "ignore",
  });

  // Verify Verdi stays alive for at least 800ms
  const earlyExitCode = await new Promise((resolvePromise) => {
    const timer = setTimeout(() => resolvePromise(null), 800);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolvePromise(code ?? 1);
    });
    child.once("error", () => {
      clearTimeout(timer);
      resolvePromise(1);
    });
  });

  if (earlyExitCode !== null) {
    throw new Error(`Verdi exited prematurely with code ${earlyExitCode}.`);
  }

  child.unref();
  return {
    launched: true,
    pid: child.pid,
    command: [tools.verdi, ...args],
    fsdbPath: fsdbAbsolutePath,
    dbDir: effectiveDbDir,
  };
}
