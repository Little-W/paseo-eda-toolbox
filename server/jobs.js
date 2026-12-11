import { z } from "zod";
import { spawn } from "node:child_process";
import { constants, createReadStream as createReadStream2, createWriteStream } from "node:fs";
import {
  access,
  copyFile as copyFile2,
  mkdir as mkdir3,
  open as open2,
  readFile as readFile3,
  realpath as realpath2,
  rename as rename2,
  stat as stat3,
  writeFile as writeFile2,
} from "node:fs/promises";
import path3 from "node:path";
import { createHash as createHash3, randomUUID as randomUUID2 } from "node:crypto";
import { createInterface } from "node:readline";
import { analyzeJobReports, parseDrcReport, parseScanChainReport } from "./report-analyzer.js";

// src/eda/contracts.ts
var EDA_COMMANDS = [
  "dc",
  "vcs",
  "verilator",
  "iverilog",
  "vvp",
  "vc_static",
  "vc_formal",
  "innovus",
  "pt",
  "sta",
];
var absolute = z
  .string()
  .min(1)
  .refine((value) => /^(\/|[A-Za-z]:[\\/])/.test(value), "Use an absolute path");
var relative = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      value.split("/").every((part) => part && part !== ".." && part !== "."),
    "Use a job-relative output path",
  );
var runSchema = z
  .object({
    ownerSessionId: z.string().optional(),
    workingDirectory: absolute.optional().describe("Paseo working directory for job outputs."),
    bundleDirectory: absolute
      .optional()
      .describe(
        "Exact flowDirectory returned by eda_project_generate_flow. The manifest and hashes are verified and all inputs/scripts are snapshotted into this fresh job under flow/. Use the returned runRequests argument arrays.",
      ),
    tool: z.enum(EDA_COMMANDS),
    args: z.array(z.string().max(16384)).max(256),
    timeoutSeconds: z.number().int().min(1).max(86400).default(3600),
    expectedArtifacts: z.array(relative).max(64).default([]),
  })
  .strict();
var synthesisSchema = z
  .object({
    ownerSessionId: z.string().optional(),
    workingDirectory: absolute.optional(),
    top: z.string().regex(/^[A-Za-z_][A-Za-z0-9_$]*$/),
    sources: z.array(absolute).min(1).max(512),
    targetLibraries: z.array(absolute).min(1).max(64),
    linkLibraries: z.array(absolute).max(64).default([]),
    includeDirectories: z.array(absolute).max(64).default([]),
    sdc: absolute.optional(),
    clock: z
      .object({
        port: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        period: z
          .number()
          .positive()
          .max(1e6)
          .describe(
            "Clock period in the target library/DC native time units; do not assume nanoseconds. Prefer the project SDC when available.",
          ),
      })
      .strict()
      .optional(),
    language: z.enum(["sverilog", "verilog"]).default("sverilog"),
    compile: z.enum(["compile", "compile_ultra"]).default("compile"),
    timeoutSeconds: z.number().int().min(1).max(86400).default(3600),
  })
  .strict()
  .refine((input2) => input2.sdc || input2.clock, "Supply a real SDC file or clock constraint");
var jobSchema = z.object({ jobId: z.string().uuid() }).strict();
var readSchema = jobSchema.extend({
  file: relative.default("stdout.log"),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(65536).default(16384),
});

// src/eda/dc.ts
function tclWord(value) {
  return `"${value
    .replace(/[\\"$\[\]]/g, (character) => `\\${character}`)
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}
var list = (values) => `[list ${values.map(tclWord).join(" ")}]`;
var DC_ARTIFACTS = [
  "netlist.v",
  "design.ddc",
  "constraints.sdc",
  "reports/check-design.rpt",
  "reports/timing.rpt",
  "reports/area.rpt",
  "reports/qor.rpt",
  "reports/constraints.rpt",
];
function synthesisScript(input2) {
  return [
    "file mkdir reports",
    'proc require_success {value operation} {if {$value eq "0"} {error "$operation failed"}}',
    "if {[catch {",
    `set target_library ${list(input2.targetLibraries)}`,
    `set link_library [concat [list *] $target_library ${list(input2.linkLibraries)}]`,
    `set search_path [concat $search_path ${list(input2.includeDirectories)}]`,
    "define_design_lib WORK -path ./WORK",
    "puts {[DFT_STAGE:read_link]}",
    `require_success [analyze -format ${input2.language} ${list(input2.sources)}] analyze`,
    `require_success [elaborate ${tclWord(input2.top)}] elaborate`,
    `current_design ${tclWord(input2.top)}`,
    "require_success [link] link",
    "redirect -tee reports/check-design.rpt {require_success [check_design] check_design}",
    input2.sdc
      ? `read_sdc ${tclWord(input2.sdc)}`
      : `create_clock -name ${tclWord(input2.clock.port)} -period ${input2.clock.period} [get_ports ${tclWord(input2.clock.port)}]`,
    "puts {[DFT_STAGE:synthesis]}",
    `require_success [${input2.compile}] ${input2.compile}`,
    "redirect -tee reports/timing.rpt {report_timing -max_paths 20}",
    "redirect -tee reports/area.rpt {report_area -hierarchy}",
    "redirect -tee reports/qor.rpt {report_qor}",
    "redirect -tee reports/constraints.rpt {report_constraint -all_violators}",
    "change_names -rules verilog -hierarchy",
    "require_success [write -format verilog -hierarchy -output netlist.v] write_netlist",
    "require_success [write -format ddc -hierarchy -output design.ddc] write_ddc",
    "write_sdc constraints.sdc",
    '} message]} {puts stderr "Error: $message"; exit 2}',
    "exit 0",
    "",
  ].join("\n");
}

// src/eda-project/bundle.ts
import { createHash as createHash2, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat as lstat2,
  mkdir as mkdir2,
  readFile as readFile2,
  readdir,
  realpath,
  rm as rm2,
  stat as stat2,
} from "node:fs/promises";
import path2 from "node:path";

import { writeFileAtomic } from "./atomic.js";
// src/eda-project/backend-readiness.ts
import { stat } from "node:fs/promises";
import path from "node:path";

// src/eda-project/bundle.ts
async function fileHash(file2) {
  const hash2 = createHash2("sha256");
  for await (const bytes of createReadStream(file2)) hash2.update(bytes);
  return hash2.digest("hex");
}
function safeRelative(file2) {
  if (
    !file2 ||
    path2.isAbsolute(file2) ||
    file2.includes("\\") ||
    file2.split("/").some((part) => !part || part === ".." || part === ".")
  )
    throw new Error(`\u65E0\u6548\u7684\u76F8\u5BF9\u6587\u4EF6\u8DEF\u5F84\uFF1A${file2}`);
  return file2;
}
function inside(root, file2) {
  const rel = path2.relative(root, file2);
  return (
    rel === "" || (!path2.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path2.sep}`))
  );
}
async function snapshotBundle(source, target, signal, tool) {
  const directory = await realpath(source),
    manifest = JSON.parse(await readFile2(path2.join(directory, "manifest.json"), "utf8"));
  if (
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > 4096
  )
    throw new Error("EDA_BUNDLE_INVALID: manifest \u683C\u5F0F\u65E0\u6548");
  await mkdir2(target, { recursive: true });
  for (const file2 of manifest.files) {
    signal?.throwIfAborted();
    const relative2 = safeRelative(file2.destination),
      sourceFile = path2.join(directory, relative2),
      targetFile = path2.join(target, relative2);
    if (
      (await lstat2(sourceFile)).isSymbolicLink() ||
      !inside(directory, await realpath(sourceFile))
    )
      throw new Error("EDA_BUNDLE_INVALID: \u8F93\u5165\u7B26\u53F7\u94FE\u63A5\u8D8A\u754C");
    await mkdir2(path2.dirname(targetFile), { recursive: true });
    await copyFile(sourceFile, targetFile);
    if ((await fileHash(targetFile)) !== file2.sha256)
      throw new Error(
        `EDA_BUNDLE_STALE: ${relative2} \u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u751F\u6210\u6216\u767B\u8BB0\u8986\u76D6`,
      );
  }
  if (tool === "pt" || tool === "sta") {
    const job = JSON.parse(
      await readFile2(path2.join(directory, "..", "job.json"), "utf8").catch(
        () => '{"status":"missing"}',
      ),
    );
    const inputs = JSON.parse(
      await readFile2(path2.join(directory, "..", "inputs.json"), "utf8").catch(() => "{}"),
    );
    if (
      job.status !== "completed" ||
      job.tool !== "dc" ||
      inputs.generationId !== manifest.generationId
    )
      throw new Error(
        "EDA_BUNDLE_STAGE_REQUIRED: \u65F6\u5E8F\u5206\u6790\u987B\u4F7F\u7528\u672C\u6B21\u5DF2\u5B8C\u6210 DC \u4F5C\u4E1A\u7684 flow \u76EE\u5F55",
      );
    const modules = manifest.sourceSummary.modules;
    const outputs =
      modules?.scan && ["full", "scan_insertion"].includes(manifest.flowStage)
        ? "mapped_scan"
        : "synthesis";
    for (const relative2 of [`${outputs}/netlist.v`, `${outputs}/constraints.sdc`]) {
      const input2 = path2.join(directory, relative2),
        output2 = path2.join(target, relative2);
      if ((await lstat2(input2)).isSymbolicLink() || !inside(directory, await realpath(input2)))
        throw new Error("EDA_BUNDLE_INVALID: \u524D\u7F6E\u9636\u6BB5\u8F93\u51FA\u8D8A\u754C");
      await mkdir2(path2.dirname(output2), { recursive: true });
      await copyFile(input2, output2);
      manifest.files.push({
        destination: relative2,
        file: output2,
        source: input2,
        size: (await stat2(output2)).size,
        sha256: await fileHash(output2),
        role: "prior_stage_output",
      });
    }
  }
  await writeFileAtomic(path2.join(target, "manifest.json"), JSON.stringify(manifest, null, 2), {
    mode: 384,
  });
  return manifest;
}

// Real-time 7-stage DFT flow progress tracking
var DFT_FLOW_STAGES = [
  { id: "read_link", label: "Read & Link", percent: 14 },
  { id: "synthesis", label: "Synthesis", percent: 32 },
  { id: "pre_drc", label: "Pre-DRC", percent: 46 },
  { id: "scan_preview", label: "Scan Preview", percent: 58 },
  { id: "scan_insertion", label: "Scan Insertion", percent: 74 },
  { id: "post_drc", label: "Post-DRC", percent: 86 },
  { id: "atpg", label: "ATPG", percent: 100 },
];

function createInitialProgress(nowIso = new Date().toISOString()) {
  return {
    percent: 0,
    currentStage: null,
    updatedAt: nowIso,
    stages: [],
  };
}

function detectFlowStageFromLine(line, currentIndex = -1, markersOnly = false) {
  if (!line || typeof line !== "string") return null;
  const marker = /^\s*\[DFT_STAGE:([a-z_]+)\]\s*$/i.exec(line);
  if (marker) {
    const id = marker[1].toLowerCase();
    return DFT_FLOW_STAGES.some((stage) => stage.id === id) ? id : null;
  }
  if (markersOnly) return null;
  const command = line.trim().replace(/^dc_shell(?:-\w+)?\s*>\s*/i, "");
  if (/^(?:run_atpg|create_patterns|write_patterns)\b/i.test(command)) return "atpg";
  if (/^insert_dft\b/i.test(command)) return "scan_insertion";
  if (/^preview_dft\b/i.test(command)) return "scan_preview";
  if (/^dft_drc\b/i.test(command)) return currentIndex >= 4 ? "post_drc" : "pre_drc";
  if (/^compile(?:_ultra)?\b/i.test(command)) return "synthesis";
  if (
    /^(?:analyze\s+-format|elaborate|read_verilog|read_sverilog|current_design|link)\b/i.test(
      command,
    )
  ) {
    return "read_link";
  }
  return null;
}

function advanceProgressToStage(progress, stageId, nowIso = new Date().toISOString()) {
  const targetIdx = DFT_FLOW_STAGES.findIndex((s) => s.id === stageId);
  if (targetIdx === -1) return false;
  const currentIdx = progress.currentStage
    ? DFT_FLOW_STAGES.findIndex((s) => s.id === progress.currentStage)
    : -1;
  if (targetIdx <= currentIdx) return false;

  const previous = progress.stages.at(-1);
  if (previous?.status === "running") {
    previous.finishedAt = nowIso;
    previous.status = "completed";
  }
  progress.stages.push({
    id: stageId,
    label: DFT_FLOW_STAGES[targetIdx].label,
    status: "running",
    startedAt: nowIso,
    finishedAt: null,
  });
  progress.currentStage = stageId;
  progress.percent = Math.max(
    progress.percent,
    Math.max(5, DFT_FLOW_STAGES[targetIdx].percent - 8),
  );
  progress.updatedAt = nowIso;
  return true;
}

function finalizeProgress(progress, status, nowIso = new Date().toISOString()) {
  if (!progress || !Array.isArray(progress.stages)) return;
  for (const stage of progress.stages) {
    if (stage.status !== "running") continue;
    stage.finishedAt = nowIso;
    stage.status = status === "completed" ? "completed" : "failed";
    if (stage.status === "completed")
      progress.percent = DFT_FLOW_STAGES.find((item) => item.id === stage.id).percent;
  }
  progress.updatedAt = nowIso;
}

// src/eda/jobs.ts
var EdaJobs = class {
  constructor(config3, settled, onProgress) {
    this.config = config3;
    this.settled = settled;
    this.onProgress = onProgress;
  }
  config;
  active = /* @__PURE__ */ new Map();
  closed = false;
  submitting = 0;
  ownerToken = randomUUID2();
  async executable(tool) {
    if (!this.config.commands[tool])
      throw new Error(`EDA_TOOL_DISABLED: ${tool} is disabled in EDA Toolbox settings`);
    const command = this.config.commands[tool];
    const candidates = path3.isAbsolute(command)
      ? [command]
      : command.includes(path3.sep)
        ? []
        : (process.env.PATH || "")
            .split(path3.delimiter)
            .map((directory) => path3.join(directory, command));
    for (const candidate of candidates) {
      try {
        await access(candidate, constants.X_OK);
        if ((await stat3(candidate)).isFile()) return path3.resolve(candidate);
      } catch {}
    }
    throw new Error(
      `EDA_TOOL_UNAVAILABLE: ${tool} executable ${JSON.stringify(command)} is missing. Configure its executable in EDA Toolbox settings; no substitute was run.`,
    );
  }
  async environment() {
    const tools = await Promise.all(
      EDA_COMMANDS.map(async (tool) => {
        if (!this.config.commands[tool])
          return {
            tool,
            enabled: false,
            available: false,
            error: "disabled in EDA Toolbox settings",
          };
        try {
          return { tool, enabled: true, available: true, executable: await this.executable(tool) };
        } catch (error62) {
          return { tool, enabled: true, available: false, error: String(error62) };
        }
      }),
    );
    return {
      tools,
      jobsDir: path3.resolve(this.config.jobsDir),
      maxConcurrent: this.config.maxConcurrent,
      activeJobs: this.active.size,
      activeJobIds: [...this.active.keys()],
      licenseChecked: false,
      synthesisTool: "Synopsys Design Compiler",
      substitutesAllowed: false,
    };
  }
  async run(raw, signal, origin = {}) {
    const input2 = runSchema.parse(raw);
    return this.submit(
      input2.tool,
      input2.args,
      input2.timeoutSeconds,
      input2.expectedArtifacts,
      undefined,
      signal,
      input2.workingDirectory,
      input2.ownerSessionId,
      input2.bundleDirectory,
      origin,
    );
  }
  async synthesize(raw, signal, origin = {}) {
    const input2 = synthesisSchema.parse(raw);
    for (const file2 of [
      ...input2.sources,
      ...input2.targetLibraries,
      ...input2.linkLibraries,
      ...(input2.sdc ? [input2.sdc] : []),
    ]) {
      if (!(await stat3(file2)).isFile())
        throw new Error(`EDA_INPUT_INVALID: not a file: ${file2}`);
      await access(file2, constants.R_OK);
    }
    for (const directory of input2.includeDirectories)
      if (!(await stat3(directory)).isDirectory())
        throw new Error(`EDA_INPUT_INVALID: not a directory: ${directory}`);
    return this.submit(
      "dc",
      ["-f", "synthesis.tcl"],
      input2.timeoutSeconds,
      DC_ARTIFACTS,
      input2,
      signal,
      input2.workingDirectory,
      input2.ownerSessionId,
      undefined,
      origin,
    );
  }
  async save(job) {
    const temporary = path3.join(job.directory, `.${randomUUID2()}.json`);
    await writeFile2(temporary, JSON.stringify(job, null, 2), { mode: 384, flag: "wx" });
    await rename2(temporary, path3.join(job.directory, "job.json"));
  }
  async submit(
    tool,
    args,
    timeout,
    expectedArtifacts,
    synthesis,
    signal,
    workingDirectory,
    ownerSessionId,
    bundleDirectory,
    origin = {},
  ) {
    signal?.throwIfAborted();
    if (this.closed) throw new Error("EDA_SHUTTING_DOWN: no new jobs are accepted");
    if (this.active.size + this.submitting >= this.config.maxConcurrent)
      throw new Error("EDA_BUSY: wait for an existing job before submitting another");
    this.submitting++;
    try {
      const executable = await this.executable(tool),
        id = randomUUID2();
      const outputRoot = workingDirectory
        ? path3.join(await realpath2(workingDirectory), "eda-jobs")
        : this.config.jobsDir;
      const directory = path3.resolve(outputRoot, id);
      await mkdir3(this.config.jobsDir, { recursive: true });
      await mkdir3(outputRoot, { recursive: true });
      await mkdir3(directory, { mode: 448 });
      if (workingDirectory)
        await writeFile2(
          path3.join(this.config.jobsDir, `${id}.location.json`),
          JSON.stringify({ directory }),
          { mode: 384, flag: "wx" },
        );
      if (bundleDirectory) {
        const bundle = await snapshotBundle(
          bundleDirectory,
          path3.join(directory, "flow"),
          signal,
          tool,
        );
        const required =
          bundle.runRequests.find((request) => request.tool === tool)?.expectedArtifacts ?? [];
        expectedArtifacts = [...new Set([...required, ...expectedArtifacts])];
        await writeFile2(
          path3.join(directory, "inputs.json"),
          JSON.stringify(
            {
              bundleDirectory,
              generationId: bundle.generationId,
              projectId: bundle.projectId,
              projectRevision: bundle.projectRevision,
              files: bundle.files.map(({ content, ...file2 }) => file2),
            },
            null,
            2,
          ),
          { flag: "wx" },
        );
      }
      if (synthesis) {
        const files = [];
        const freeze = async (source) => {
          const target = path3.join(
            directory,
            "inputs",
            `${files.length}-${path3.basename(source)}`,
          );
          await copyFile2(source, target, constants.COPYFILE_FICLONE);
          const hash2 = createHash3("sha256");
          for await (const chunk of createReadStream2(target)) hash2.update(chunk);
          files.push({
            source,
            snapshot: target,
            size: (await stat3(target)).size,
            sha256: hash2.digest("hex"),
          });
          return target;
        };
        await mkdir3(path3.join(directory, "inputs"));
        const frozen = { ...synthesis, sources: [], targetLibraries: [], linkLibraries: [] };
        for (const file2 of synthesis.sources) frozen.sources.push(await freeze(file2));
        for (const file2 of synthesis.targetLibraries)
          frozen.targetLibraries.push(await freeze(file2));
        for (const file2 of synthesis.linkLibraries) frozen.linkLibraries.push(await freeze(file2));
        if (synthesis.sdc) frozen.sdc = await freeze(synthesis.sdc);
        await writeFile2(path3.join(directory, "synthesis.tcl"), synthesisScript(frozen), {
          flag: "wx",
        });
        await writeFile2(
          path3.join(directory, "inputs.json"),
          JSON.stringify(
            {
              requested: synthesis,
              frozen,
              files,
              unsnapshottedIncludeDirectories: synthesis.includeDirectories,
            },
            null,
            2,
          ),
          { flag: "wx" },
        );
      }
      const job = {
        id,
        tool,
        executable,
        args,
        directory,
        status: "running",
        ownerPid: process.pid,
        ownerToken: this.ownerToken,
        createdAt: /* @__PURE__ */ new Date().toISOString(),
        expectedArtifacts,
        artifacts: [],
        acceptance: { checked: false, passed: false, issues: [] },
        progress: null,
        analysis: null,
      };
      if (ownerSessionId) job.ownerSessionId = ownerSessionId;
      if (origin.workspaceId) job.workspaceId = origin.workspaceId;
      if (origin.workflowRunId) job.workflowRunId = origin.workflowRunId;
      await this.save(job);
      if (this.closed || signal?.aborted) {
        job.status = "cancelled";
        job.error = "Submission cancelled before process launch";
        await this.save(job);
        return job;
      }
      const stdout = createWriteStream(path3.join(directory, "stdout.log"), { flags: "wx" }),
        stderr = createWriteStream(path3.join(directory, "stderr.log"), { flags: "wx" });
      const child = spawn(executable, args, {
        cwd: directory,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      });
      child.stdout.pipe(stdout);
      child.stderr.pipe(stderr);
      let saveProgressChain = Promise.resolve();
      const handleLogLine = (line) => {
        if (tool !== "dc") return;
        const currentIdx = job.progress?.currentStage
          ? DFT_FLOW_STAGES.findIndex((s) => s.id === job.progress.currentStage)
          : -1;
        const detectedStage = detectFlowStageFromLine(
          line,
          currentIdx,
          !!bundleDirectory || !!synthesis,
        );
        if (!detectedStage) return;
        job.progress ??= createInitialProgress();
        if (advanceProgressToStage(job.progress, detectedStage)) {
          this.onProgress?.({
            jobId: job.id,
            tool: job.tool,
            status: job.status,
            progress: structuredClone(job.progress),
          });
          saveProgressChain = saveProgressChain.then(() => this.save(job)).catch(() => {});
        }
      };
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", handleLogLine);
      createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", handleLogLine);
      let reason, killTimer;
      const kill = (signal2) => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, signal2);
          else if (child.exitCode === null && child.signalCode === null) child.kill(signal2);
        } catch (error62) {
          if (error62.code !== "ESRCH") job.error = String(error62);
        }
      };
      const stop2 = (why) => {
        if (reason) return;
        reason = why;
        kill("SIGTERM");
        killTimer = setTimeout(() => {
          if (this.active.has(id)) kill("SIGKILL");
        }, 3e3);
        killTimer.unref();
      };
      const timer = setTimeout(() => stop2("timed_out"), timeout * 1e3);
      timer.unref();
      const done = new Promise((resolve) => {
        child.once("error", (error62) => {
          job.error = String(error62);
        });
        stdout.on("error", (error62) => {
          job.error = String(error62);
          stop2("cancelled");
        });
        stderr.on("error", (error62) => {
          job.error = String(error62);
          stop2("cancelled");
        });
        child.once("close", (code, signal2) => {
          clearTimeout(timer);
          clearTimeout(killTimer);
          void (async () => {
            await Promise.all([
              new Promise((r) => {
                if (stdout.writableFinished || stdout.destroyed) r();
                else stdout.once("finish", r).once("close", r);
              }),
              new Promise((r) => {
                if (stderr.writableFinished || stderr.destroyed) r();
                else stderr.once("finish", r).once("close", r);
              }),
            ]);
            job.exitCode = code;
            job.signal = signal2;
            job.finishedAt = /* @__PURE__ */ new Date().toISOString();
            job.status = reason ?? (code === 0 && !job.error ? "completed" : "failed");
            await saveProgressChain;
            if (job.status === "completed") {
              await this.inspectArtifacts(
                job,
                !!synthesis ||
                  (!!bundleDirectory &&
                    tool === "dc" &&
                    expectedArtifacts.includes("flow/synthesis/netlist.v")),
                !!bundleDirectory,
              );
              if (job.acceptance.checked && !job.acceptance.passed) job.status = "failed";
            }
            finalizeProgress(job.progress, job.status, job.finishedAt);
            if (job.progress)
              this.onProgress?.({
                jobId: job.id,
                tool: job.tool,
                status: job.status,
                progress: structuredClone(job.progress),
              });
            try {
              job.analysis = await analyzeJobReports(job.directory, job.status);
              await writeFileAtomic(
                path3.join(job.directory, "analysis.json"),
                JSON.stringify(job.analysis, null, 2),
                { mode: 384 },
              );
            } catch {
              job.analysis = null;
            }
            await this.save(job);
          })()
            .catch(async (error62) => {
              job.status = "failed";
              job.error = String(error62);
              await this.save(job).catch(() => {});
            })
            .finally(() => {
              this.active.delete(id);
              resolve();
              this.settled?.(job);
            });
        });
      });
      this.active.set(id, { process: child, done, stop: stop2 });
      return structuredClone(job);
    } finally {
      this.submitting--;
    }
  }
  async inspectArtifacts(job, dc, bundle = false) {
    job.acceptance.checked = job.expectedArtifacts.length > 0;
    for (const file2 of job.expectedArtifacts) {
      try {
        const location = await this.outputPath(job, file2),
          info = await stat3(location);
        if (!info.isFile() || !info.size) throw new Error("empty output");
        const hash2 = createHash3("sha256");
        for await (const chunk of createReadStream2(location)) hash2.update(chunk);
        job.artifacts.push({ path: file2, size: info.size, sha256: hash2.digest("hex") });
        if (job.tool === "dc" && file2 === "flow/reports/scan_path.rpt") {
          const scan = parseScanChainReport(await readFile3(location, "utf8"), {
            relativePath: file2,
            absolutePath: location,
          });
          if (!scan.chainCount || !scan.totalScanCells)
            job.acceptance.issues.push(`${file2}: no populated scan chain was found`);
        }
        if (job.tool === "dc" && /^flow\/reports\/(?:pre|post)_dft_drc\.rpt$/.test(file2)) {
          const drc = parseDrcReport(await readFile3(location, "utf8"), {
            relativePath: file2,
            absolutePath: location,
          });
          if (drc.violations > 0) {
            job.acceptance.issues.push(`${file2}: ${drc.violations} DFT violations`);
          } else if (drc.declaredTotal === null) {
            job.acceptance.issues.push(`${file2}: no DFT rule-check result was found`);
          }
        }
      } catch {
        job.acceptance.issues.push(`Missing, empty or unreadable artifact: ${file2}`);
      }
    }
    if (job.tool === "dc") {
      for (const file2 of ["stdout.log", "stderr.log"]) {
        const lines = createInterface({
          input: createReadStream2(path3.join(job.directory, file2)),
          crlfDelay: Infinity,
        });
        let count = 0;
        for await (const line of lines)
          if (/^\s*(?:Error:|Fatal:|.*\*\*\s*ERROR)/i.test(line) && count++ < 20)
            job.acceptance.issues.push(line.slice(0, 2e3));
      }
      if (job.acceptance.issues.length) job.acceptance.checked = true;
    }
    if (dc) {
      const timing = await readFile3(
        path3.join(
          job.directory,
          bundle ? "flow/reports/synthesis_timing.rpt" : "reports/timing.rpt",
        ),
        "utf8",
      ).catch(() => "");
      const slacks = [...timing.matchAll(/slack\s*\((?:MET|VIOLATED)\)\s*(-?[\d.]+)/gi)]
        .map((match) => Number(match[1]))
        .filter(Number.isFinite);
      if (slacks.length) {
        job.acceptance.timingSlack = Math.min(...slacks);
        if (job.acceptance.timingSlack < 0)
          job.acceptance.issues.push("DC reports negative timing slack");
      } else
        job.acceptance.issues.push(
          "DC timing report has no recognizable constrained slack; inspect clocks and paths",
        );
      const netlist = await this.read(
        job.id,
        bundle ? "flow/synthesis/netlist.v" : "netlist.v",
        0,
        65536,
      )
        .then((result) => result.text)
        .catch(() => "");
      if (!/\bmodule\s+[A-Za-z_]/.test(netlist))
        job.acceptance.issues.push("DC output is not a Verilog module");
    }
    job.acceptance.passed = job.acceptance.checked && !job.acceptance.issues.length;
  }
  async job(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("EDA_BAD_JOB_ID");
    let directory = path3.resolve(this.config.jobsDir, id);
    try {
      directory = JSON.parse(
        await readFile3(path3.join(this.config.jobsDir, `${id}.location.json`), "utf8"),
      ).directory;
    } catch (error62) {
      if (error62.code !== "ENOENT") throw error62;
    }
    if (!path3.isAbsolute(directory) || path3.basename(directory) !== id)
      throw new Error("EDA_INVALID_JOB_LOCATION");
    const job = JSON.parse(await readFile3(path3.join(directory, "job.json"), "utf8"));
    if (job.id !== id) throw new Error("EDA_INVALID_JOB_LOCATION");
    job.directory = directory;
    if (job.tool !== "dc") job.progress = null;
    if (job.status === "running" && !this.active.has(id)) {
      let ownerAlive = false;
      if (job.ownerPid) {
        try {
          process.kill(job.ownerPid, 0);
          ownerAlive = true;
        } catch {}
      }
      return {
        ...job,
        status: ownerAlive ? "unobserved" : "interrupted",
        error: ownerAlive
          ? "Another MCP process owns this job; stored running state is not a live observation. Query its original owner; cancellation here cannot stop it."
          : "The owning MCP process is unavailable; inspect retained evidence before retrying.",
      };
    }
    return job;
  }
  async outputPath(job, file2) {
    const target = await realpath2(path3.resolve(job.directory, file2)),
      root = await realpath2(job.directory),
      relative2 = path3.relative(root, target);
    if (
      !relative2 ||
      relative2 === ".." ||
      relative2.startsWith(`..${path3.sep}`) ||
      path3.isAbsolute(relative2)
    )
      throw new Error("EDA_PATH_OUTSIDE_JOB");
    return target;
  }
  async read(id, file2, offset, limit) {
    const job = await this.job(id),
      target = await this.outputPath(job, file2),
      handle = await open2(target, "r");
    try {
      const size = (await handle.stat()).size,
        buffer = Buffer.alloc(limit),
        result = await handle.read(buffer, 0, limit, offset);
      return {
        jobId: id,
        file: file2,
        offset,
        nextOffset: offset + result.bytesRead,
        size,
        complete: offset + result.bytesRead >= size,
        text: buffer.subarray(0, result.bytesRead).toString("utf8"),
      };
    } finally {
      await handle.close();
    }
  }
  async cancel(id) {
    const job = await this.job(id),
      running = this.active.get(id);
    running?.stop("cancelled");
    return { jobId: id, cancellationRequested: !!running, status: job.status };
  }
  async close() {
    this.closed = true;
    for (const running of this.active.values()) running.stop("cancelled");
    await Promise.all([...this.active.values()].map((running) => running.done));
  }
};

export {
  EdaJobs,
  DFT_FLOW_STAGES,
  createInitialProgress,
  detectFlowStageFromLine,
  advanceProgressToStage,
  finalizeProgress,
  runSchema,
  synthesisSchema,
  jobSchema,
  readSchema,
};
