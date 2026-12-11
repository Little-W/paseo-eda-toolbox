import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  classifySequentialBehavior,
  inspectVcdFile,
  traceWaveformRootCause,
} from "./waveform-analyzer.js";
import { analyzeUvmLog, generateUvmEnvironment } from "./uvm-verifier.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UVM_TEMPLATE_ROOT = path.resolve(
  __dirname,
  "../skills/uvm-environment-template/framework/uvm_template",
);

test("End-to-end iverilog/vvp VCD inspection and VerilogCoder AST root-cause waveform tracing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-wave-trace-"));
  try {
    const rtlPath = path.join(dir, "counter_dut.sv");
    const tbPath = path.join(dir, "tb.sv");
    const vvpPath = path.join(dir, "sim.vvp");
    const vcdPath = path.join(dir, "wave.vcd");

    // Deliberately buggy DUT: increments by 2 instead of 1 when en=1
    await writeFile(
      rtlPath,
      [
        "module counter_dut(",
        "  input logic clk,",
        "  input logic rst_n,",
        "  input logic en,",
        "  output logic [3:0] count_out",
        ");",
        "  logic [3:0] next_cnt;",
        "  assign next_cnt = en ? (count_out + 4'd2) : count_out;",
        "  always_ff @(posedge clk or negedge rst_n) begin",
        "    if (!rst_n)",
        "      count_out <= 4'd0;",
        "    else",
        "      count_out <= next_cnt;",
        "  end",
        "endmodule",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      tbPath,
      [
        "`timescale 1ns/1ps",
        "module tb;",
        "  logic clk = 0;",
        "  logic rst_n = 0;",
        "  logic en = 0;",
        "  logic [3:0] count_out_dut;",
        "  logic [3:0] count_out_ref;",
        "  always #5 clk = ~clk;",
        "  counter_dut u_dut(.clk(clk), .rst_n(rst_n), .en(en), .count_out(count_out_dut));",
        "  always_ff @(posedge clk or negedge rst_n) begin",
        "    if (!rst_n) count_out_ref <= 4'd0;",
        "    else if (en) count_out_ref <= count_out_ref + 4'd1;",
        "  end",
        "  initial begin",
        `    $dumpfile("${vcdPath}");`,
        "    $dumpvars(0, tb);",
        "    #12 rst_n = 1;",
        "    #10 en = 1;",
        "    #40 $finish;",
        "  end",
        "endmodule",
      ].join("\n"),
      "utf8",
    );

    await execFileAsync("iverilog", ["-g2012", "-s", "tb", "-o", vvpPath, rtlPath, tbPath]);
    await execFileAsync("vvp", [vvpPath], { cwd: dir });

    // 1. Inspect VCD directly
    const inspection = await inspectVcdFile(vcdPath);
    assert.ok(inspection.signalCount >= 5, "Expected at least 5 VCD signals");
    assert.ok(inspection.endTime >= 60, `Expected endTime >= 60, got ${inspection.endTime}`);
    assert.ok(
      inspection.clockCandidates.some((c) => c.endsWith(".clk") || c === "clk"),
      "Expected clk to be detected as clock candidate",
    );
    assert.equal(inspection.dutRefMismatches.length, 1);
    assert.equal(inspection.dutRefMismatches[0].signal, "count_out");
    assert.equal(inspection.dutRefMismatches[0].dutValue, "2");
    assert.equal(inspection.dutRefMismatches[0].refValue, "1");
    assert.ok(inspection.tabular.tableText.includes("count_out_dut"));

    // 2. VerilogCoder-style AST + VCD Root-Cause Tracing
    const trace = await traceWaveformRootCause({
      vcdPath,
      rtlPaths: [{ relativePath: "rtl/counter_dut.sv", absolutePath: rtlPath }],
      targetSignals: ["count_out"],
      traceLevel: 2,
      windowSize: 10,
    });

    assert.equal(trace.mismatchTime, inspection.dutRefMismatches[0].firstMismatchTime);
    assert.ok(trace.tracedSignals.includes("count_out"), "Expected count_out in traced signals");
    assert.ok(trace.tracedSignals.includes("next_cnt"), "Expected next_cnt traced at hop 1");
    assert.ok(trace.tracedSignals.includes("en"), "Expected en traced at hop 2");
    assert.ok(
      trace.codeAnchors.some((a) => a.signal === "next_cnt" && a.startLine === 8),
      "Expected exact 1-based RTL anchor for next_cnt at line 8",
    );
    assert.ok(
      trace.codeAnchors.some((a) => a.signal === "count_out" && a.startLine === 13),
      "Expected exact 1-based RTL anchor for count_out at line 13",
    );
    assert.ok(trace.tabular.tableText.includes("time("));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Sequential classifier distinguishes posedge FF, active-high latch, and combinational logic", () => {
  const posedgeFf = classifySequentialBehavior({
    signalName: "q_ff",
    clockWaveform: "0 1 1 0 0 1 1 0 0 1",
    signalWaveform: "0 1 1 1 1 0 0 0 0 1",
  });
  assert.equal(posedgeFf.classification, "posedge_ff");

  const highLatch = classifySequentialBehavior({
    signalName: "q_latch",
    clockWaveform: "0 1 1 1 0 0 1 1 0 0",
    signalWaveform: "0 0 1 0 0 0 0 1 1 1",
  });
  assert.equal(highLatch.classification, "active_high_latch");

  const comb = classifySequentialBehavior({
    signalName: "y_comb",
    clockWaveform: "0 0 1 1 0 0 1 1",
    signalWaveform: "0 1 1 0 0 1 1 0",
  });
  assert.equal(comb.classification, "combinational_or_async");
});

test("UVM environment generator instantiates bundled framework and populates rtl.f", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-uvm-gen-"));
  try {
    const destDir = path.join(dir, "spi_tb");
    const result = await generateUvmEnvironment({
      templateRoot: UVM_TEMPLATE_ROOT,
      destDir,
      prefix: "spi",
      dutTop: "spi_ctrl_top",
      clock: "pclk",
      reset: "presetn",
      clockPeriodNs: 8,
      rtlFiles: ["rtl/spi_ctrl_top.sv", "rtl/spi_fifo.sv"],
    });

    assert.ok(result.fileCount >= 20, `Expected >= 20 generated UVM files, got ${result.fileCount}`);
    assert.ok(result.files.includes("tb/spi_if.sv"));
    assert.ok(result.files.includes("tb/spi_tb.sv"));
    assert.ok(result.files.includes("env/agent/spi_driver.sv"));
    assert.ok(result.files.includes("vcs_com/rtl.f"));

    const tbContent = await readFile(path.join(destDir, "tb/spi_tb.sv"), "utf8");
    assert.ok(!tbContent.includes("__PREFIX__"), "All __PREFIX__ tokens should be substituted");
    assert.ok(!tbContent.includes("__DUT_TOP__"), "All __DUT_TOP__ tokens should be substituted");

    const rtlF = await readFile(path.join(destDir, "vcs_com/rtl.f"), "utf8");
    assert.ok(rtlF.includes("rtl/spi_ctrl_top.sv"));
    assert.ok(rtlF.includes("rtl/spi_fifo.sv"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UVM log analyzer extracts UVM_ERROR/FATAL, SVA failures, coverage, and exact file:line anchors", () => {
  const sampleLog = [
    "UVM_INFO @ 0ns: reporter [RNTST] Running test spi_smoke_test...",
    "UVM_WARNING tb/spi_mon.sv(34) @ 45ns: uvm_test_top.env.agent.mon [MON_WARN] Idle gap exceeded threshold",
    "UVM_ERROR env/spi_scb.sv(88) @ 125ns: uvm_test_top.env.scb [SCB_MISMATCH] Expected 0xA5 got 0xA4 on signal=rx_data",
    "Assertion SVA_RX_VALID failed at time 140ns in tb/bind/spi_bind.sv:52",
    "Functional Coverage: 82.5%",
    "Line Coverage: 91.2%",
    "--- UVM Report Summary ---",
    "UVM_INFO :    14",
    "UVM_WARNING :    1",
    "UVM_ERROR :    1",
    "UVM_FATAL :    0",
  ].join("\n");

  const report = analyzeUvmLog(sampleLog, { file: "sim/uvm.log", vcdPath: "sim/wave.vcd" });
  assert.equal(report.verdict, "FAIL");
  assert.equal(report.counts.info, 14);
  assert.equal(report.counts.warning, 1);
  assert.equal(report.counts.error, 1);
  assert.equal(report.counts.fatal, 0);
  assert.equal(report.counts.assertionsFailed, 1);
  assert.equal(report.firstFailureTimeNs, 125);
  assert.deepEqual(report.suggestedTraceSignals, ["rx_data"]);
  assert.equal(report.coverage.functional, 82.5);
  assert.equal(report.coverage.line, 91.2);

  const errFinding = report.findings.find((f) => f.level === "UVM_ERROR");
  assert.ok(errFinding);
  assert.equal(errFinding.file, "env/spi_scb.sv");
  assert.equal(errFinding.lineNumber, 88);

  const svaFinding = report.findings.find((f) => f.level === "ASSERTION_FAIL");
  assert.ok(svaFinding);
  assert.equal(svaFinding.file, "tb/bind/spi_bind.sv");
  assert.equal(svaFinding.lineNumber, 52);
});
