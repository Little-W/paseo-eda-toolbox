import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { analyzeJobReports } from "./report-analyzer.js";
import {
  deleteOpenAiProvider,
  maskApiKey,
  readOpenAiConfig,
  saveOpenAiProvider,
} from "./openai-config.js";

test("Automatic EDA Report Analyzer parses DRC, Scan, Timing, Area, and ATPG with exact 1-based lineNumbers", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-report-analyzer-"));
  try {
    const reportsDir = path.join(dir, "reports");
    await mkdir(reportsDir, { recursive: true });

    await writeFile(
      path.join(reportsDir, "post_drc.rpt"),
      [
        "DFT DRC Report",
        "Checking clock and reset controllability...",
        "D1 violation: Clock 'clk_gated' is not controllable at pin U_CG/CK",
        "Warning: Test clock skew exceeds 0.15ns on domain clk_core",
        "Total DRC violations: 1",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "scan_chains.rpt"),
      [
        "Scan Path Report",
        "Number of scan chains: 2",
        "Scan chain 'chain_0' length: 240",
        "Scan chain 'chain_1' length: 120",
        "Total scan cells: 360",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "timing.rpt"),
      [
        "Startpoint: u_alu/reg_a",
        "Endpoint: u_alu/reg_out",
        "  data required time                                   2.00",
        "  data arrival time                                   -2.35",
        "  slack (VIOLATED)                                    -0.35",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "area.rpt"),
      [
        "Combinational area: 12540.50",
        "Noncombinational area: 8420.25",
        "Number of cells: 4120",
        "Total cell area: 20960.75",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      path.join(reportsDir, "atpg_summary.rpt"),
      [
        "Stuck-At Fault Summary",
        "Total faults: 120000",
        "Detected faults: 118200",
        "Test Coverage: 98.80%",
        "Fault Coverage: 98.50%",
        "Total patterns: 642",
        "",
        "Transition Fault Summary",
        "Total faults: 120000",
        "Detected faults: 105600",
        "Test Coverage: 91.20%",
        "Fault Coverage: 88.00%",
        "Total patterns: 1180",
      ].join("\n"),
      "utf8",
    );

    const analysis = await analyzeJobReports(dir);
    assert.equal(analysis.verdict, "FAIL");
    assert.equal(analysis.score, 61);
    assert.equal(analysis.metrics.drc.violations, 1);
    assert.equal(analysis.metrics.scan.chainCount, 2);
    assert.equal(analysis.metrics.scan.totalScanCells, 360);
    assert.equal(analysis.metrics.scan.balanceRatio, 0.5);
    assert.equal(analysis.metrics.timing.wns, -0.35);
    assert.equal(analysis.metrics.timing.tns, -0.35);
    assert.equal(analysis.metrics.timing.violatingPaths, 1);
    assert.equal(analysis.metrics.area.totalCellArea, 20960.75);
    assert.equal(analysis.metrics.atpg.stuckAt.testCoverage, 98.8);
    assert.equal(analysis.metrics.atpg.stuckAt.faultCoverage, 98.5);
    assert.equal(analysis.metrics.atpg.transition.testCoverage, 91.2);
    assert.equal(analysis.metrics.atpg.transition.faultCoverage, 88.0);

    // Verify exact 1-based lineNumber anchors
    const drcFinding = analysis.findings.find(
      (f) => f.category === "drc" && f.detail.includes("D1 violation"),
    );
    assert.ok(drcFinding, "Expected D1 DRC finding");
    assert.equal(drcFinding.lineNumber, 3);
    assert.equal(drcFinding.file, "reports/post_drc.rpt");

    const timingFinding = analysis.findings.find((f) => f.category === "timing");
    assert.ok(timingFinding, "Expected timing finding");
    assert.equal(timingFinding.lineNumber, 5);
    assert.equal(timingFinding.file, "reports/timing.rpt");

    const scanFinding = analysis.findings.find((f) => f.category === "scan");
    assert.ok(scanFinding, "Expected scan imbalance finding");
    assert.equal(scanFinding.lineNumber, 3);

    const safFinding = analysis.findings.find(
      (f) => f.category === "atpg" && f.title.startsWith("Stuck-At"),
    );
    assert.ok(safFinding, "Expected Stuck-At ATPG finding");
    assert.equal(safFinding.lineNumber, 5);

    const tdfFinding = analysis.findings.find(
      (f) => f.category === "atpg" && f.title.startsWith("Transition"),
    );
    assert.ok(tdfFinding, "Expected Transition ATPG finding");
    assert.equal(tdfFinding.lineNumber, 12);

    assert.ok(analysis.recommendations.length >= 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Automatic EDA Report Analyzer returns PASS (score 100) for clean DFT reports", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-report-pass-"));
  try {
    const reportsDir = path.join(dir, "reports");
    await mkdir(reportsDir, { recursive: true });
    await writeFile(path.join(reportsDir, "post_drc.rpt"), "Total DRC violations: 0\n", "utf8");
    await writeFile(
      path.join(reportsDir, "timing.rpt"),
      "  slack (MET)                                          0.42\n",
      "utf8",
    );
    await writeFile(
      path.join(reportsDir, "atpg.rpt"),
      "Stuck-At Fault Summary\nTest Coverage: 99.4%\nFault Coverage: 99.1%\nTransition Fault Summary\nTest Coverage: 93.5%\nFault Coverage: 91.0%\n",
      "utf8",
    );
    const analysis = await analyzeJobReports(dir);
    assert.equal(analysis.verdict, "PASS");
    assert.equal(analysis.score, 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("OpenAI Custom API TOML config reads, upserts, masks keys, preserves unrelated sections, and deletes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agent-core-toml-"));
  try {
    const configPath = path.join(dir, "config.toml");
    await writeFile(
      configPath,
      [
        "# User comment preserved",
        'approval_policy = "on-request"',
        "",
        "[sandbox]",
        'mode = "workspace-write"',
        "",
      ].join("\n"),
      "utf8",
    );

    const saved = await saveOpenAiProvider(
      {
        id: "deepseek",
        name: "DeepSeek API",
        baseUrl: "https://api.deepseek.com/v1",
        envKey: "DEEPSEEK_API_KEY",
        apiKey: "sk-1234567890abcdef",
        model: "deepseek-reasoner",
        wireApi: "responses",
        contextWindow: 128000,
        setAsActive: true,
      },
      configPath,
    );

    assert.equal(saved.activeProvider, "deepseek");
    assert.equal(saved.activeModel, "deepseek-reasoner");
    assert.equal(saved.providers.length, 1);
    assert.equal(saved.providers[0].maskedApiKey, maskApiKey("sk-1234567890abcdef"));
    assert.equal(saved.providers[0].hasApiKey, true);
    assert.equal(saved.providers[0].wireApi, "responses");
    assert.equal(saved.providers[0].contextWindow, 128000);

    // Ensure raw TOML preserved unrelated sections
    const raw = await readFile(configPath, "utf8");
    assert.ok(raw.includes("[sandbox]"));
    assert.ok(raw.includes('mode = "workspace-write"'));
    assert.ok(raw.includes("[model_providers.deepseek]"));

    // Updating without apiKey preserves existing key
    const updated = await saveOpenAiProvider(
      {
        id: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        wireApi: "responses",
      },
      configPath,
    );
    assert.equal(updated.providers[0].wireApi, "responses");
    assert.equal(updated.providers[0].hasApiKey, true);

    const afterDelete = await deleteOpenAiProvider("deepseek", configPath);
    assert.equal(afterDelete.providers.length, 0);
    assert.equal(afterDelete.activeProvider, null);

    const reread = await readOpenAiConfig(configPath);
    assert.equal(reread.providers.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("EDA jobs publish DFT progress only for observed DC stages", async (t) => {
  const { EdaJobs, detectFlowStageFromLine } = await import("./jobs.js");
  assert.equal(detectFlowStageFromLine("insert_dft", -1, true), null);
  assert.equal(detectFlowStageFromLine("[DFT_STAGE:read_link]", -1, true), "read_link");
  const jobsDir = await mkdtemp(path.join(os.tmpdir(), "eda-dft-progress-"));
  t.after(() => rm(jobsDir, { recursive: true, force: true }));
  async function execute(tool, commands, expectedArtifacts = []) {
    let resolveJob;
    const finished = new Promise((resolve) => {
      resolveJob = resolve;
    });
    const events = [];
    const jobs = new EdaJobs(
      { jobsDir, maxConcurrent: 1, commands: { [tool]: process.execPath } },
      resolveJob,
      (event) => events.push(event),
    );
    try {
      const started = await jobs.run({ tool, args: ["-e", commands], expectedArtifacts });
      await finished;
      return { job: await jobs.job(started.id), events };
    } finally {
      await jobs.close();
    }
  }
  const generic = await execute("iverilog", 'console.log("[DFT_STAGE:atpg]")');
  assert.equal(generic.job.status, "completed");
  assert.equal(generic.job.progress, null);
  assert.deepEqual(generic.events, []);
  const short = await execute("dc", 'console.log("[DFT_STAGE:read_link]")');
  assert.equal(short.job.status, "completed");
  assert.deepEqual(
    short.job.progress.stages.map((s) => [s.id, s.status]),
    [["read_link", "completed"]],
  );
  assert.equal(short.job.progress.percent, 14);
  const failed = await execute(
    "dc",
    'console.log("[DFT_STAGE:pre_drc]"); console.error("Error: DRC failed")',
  );
  assert.equal(failed.job.status, "failed");
  assert.deepEqual(
    failed.job.progress.stages.map((s) => [s.id, s.status]),
    [["pre_drc", "failed"]],
  );
  assert.equal(failed.job.analysis.verdict, "FAIL");
  const drcPath = "flow/reports/pre_dft_drc.rpt";
  const drc = await execute(
    "dc",
    `const fs = require("fs"); fs.mkdirSync("flow/reports", {recursive:true}); fs.writeFileSync("${drcPath}", "Total DRC violations: 2");`,
    [drcPath],
  );
  assert.equal(drc.job.status, "failed");
  assert.match(drc.job.acceptance.issues.join("\n"), /2 DFT violations/);
  const scanPath = "flow/reports/scan_path.rpt";
  const scan = await execute(
    "dc",
    `const fs = require("fs"); fs.mkdirSync("flow/reports", {recursive:true}); fs.writeFileSync("${scanPath}", "Number of scan chains: 0");`,
    [scanPath],
  );
  assert.equal(scan.job.status, "failed");
  assert.match(scan.job.acceptance.issues.join("\n"), /no populated scan chain/);
});

test("DFT report analysis distinguishes absent results, fault models and a failed job", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-dft-results-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await analyzeJobReports(dir)).verdict, "WARN");
  await writeFile(path.join(dir, "post_drc.rpt"), "DFT design rule checks starting\n");
  assert.equal((await analyzeJobReports(dir)).score, 0);
  const ac = path.join(dir, "Must_check", "atpg_post_ac");
  await mkdir(ac, { recursive: true });
  await writeFile(path.join(ac, "coverage.rpt"), "test_coverage 95.75%\nfault_coverage 91.5%\n");
  const analysis = await analyzeJobReports(dir);
  assert.equal(analysis.metrics.atpg.transition.testCoverage, 95.75);
  assert.equal(analysis.metrics.atpg.transition.faultCoverage, 91.5);
  assert.equal(analysis.metrics.atpg.stuckAt.testCoverage, null);
  await writeFile(path.join(dir, "job.json"), JSON.stringify({ status: "failed" }));
  assert.equal((await analyzeJobReports(dir)).verdict, "FAIL");
});

test("DC reports count built scan chains and ignore the cell inventory and requested paths", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-dc-scan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = path.join(dir, "scan_path.rpt");
  const header = "Scan_path    Len   ScanDataIn  ScanDataOut ScanEnable  MasterClock SlaveClock";
  const requested = [
    "AS SPECIFIED BY USER",
    header,
    "planned      8     si          so          se          clk         -",
  ];
  await writeFile(report, requested.join("\n"));
  assert.equal((await analyzeJobReports(dir)).metrics.scan.totalScanCells, 0);
  const inventory = [
    "AS BUILT BY insert_dft",
    header,
    "-----------  ----- ----------- ----------- ----------- ----------- -----------",
    "I 1          4     scan_in     scan_out    scan_enable clk         -",
    "",
    "Scan_path     Cell_#    Instance_name            Clocks",
    "I 1           0         q_reg[0]                 clk",
  ];
  await writeFile(report, [...requested, ...inventory, ...inventory].join("\n"));
  await writeFile(
    path.join(dir, "stdout.log"),
    "Total DRC violations: 0\nWorst Hold Violation: 0.00\nTotal Hold Violation: 0.00\n",
  );
  const { metrics } = await analyzeJobReports(dir);
  assert.equal(metrics.drc.violations, 0);
  assert.deepEqual(metrics.scan, {
    chainCount: 1,
    totalScanCells: 4,
    minLength: 4,
    maxLength: 4,
    balanceRatio: 1,
  });
});
