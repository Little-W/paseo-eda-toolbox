import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { analyzeUvmLog, generateUvmEnvironment } from "./uvm-verifier.js";

const execute = promisify(execFile);
const templateRoot = fileURLToPath(
  new URL("../skills/uvm-environment-template/framework/uvm_template/", import.meta.url),
);
const dut = fileURLToPath(new URL("./testdata/uvm/register_dut.sv", import.meta.url));

test(
  "generated register-bus UVM environment compiles and checks accepted transfers",
  {
    skip: process.env.UVM_HOME ? false : "Set UVM_HOME to a Verilator-compatible UVM source tree",
  },
  async (t) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "uvm-simulation-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await generateUvmEnvironment({
      templateRoot,
      destDir: cwd,
      prefix: "bus",
      dutTop: "register_dut",
      clock: "pclk",
      reset: "presetn",
      tbTop: "register_testbench",
      rtlFiles: [dut],
    });

    const src = path.resolve(process.env.UVM_HOME, "src");
    const verilator = process.env.VERILATOR || "verilator";
    const inputs = [
      "--timing",
      "--timescale",
      "1ns/1ps",
      "-Wno-fatal",
      "+define+UVM_NO_DPI",
      `+incdir+${src}`,
      path.join(src, "uvm_pkg.sv"),
      "-f",
      "vcs_com/rtl.f",
      "-f",
      "vcs_com/verif.f",
    ];
    const options = { cwd, timeout: 600_000, maxBuffer: 32 * 1024 * 1024 };
    await assert.rejects(
      execute(verilator, ["--lint-only", ...inputs, "--top-module", "absent_tb"], options),
      (err) => err.code > 0 && analyzeUvmLog(err.stderr).verdict === "FAIL",
    );
    await execute(
      verilator,
      ["--binary", "-j", "3", ...inputs, "--top-module", "register_testbench"],
      options,
    );

    const simv = "SIMV=obj_dir/Vregister_testbench";
    for (const [name, args, expected, finding] of [
      ["delayed", ["run"], "PASS", "SMOKE_READBACK"],
      ["always_ready", ["regress", "PLUSARGS=+ALWAYS_READY"], "PASS", "SMOKE_READBACK"],
      ["readback", ["run", "PLUSARGS=+BAD_DATA"], "FAIL", "SMOKE_MISMATCH"],
      ["timeout", ["run", "PLUSARGS=+STALL"], "FAIL", "BUS_TIMEOUT"],
      ["unknown_sequence", ["run", "SEQ=missing_sequence"], "FAIL", "BAD_SEQ"],
    ]) {
      await t.test(name, async () => {
        const logDir = path.join("logs", name);
        const run = execute("make", [...args, simv, `LOG_DIR=${logDir}`], { cwd, timeout: 30_000 });
        if (expected === "FAIL") await assert.rejects(run, (err) => err.code === 2);
        else await run;
        const log = await readFile(
          path.join(cwd, logDir, args[0] === "regress" ? "smoke.log" : "bus_smoke_test.log"),
          "utf8",
        );
        const report = analyzeUvmLog(log);
        assert.equal(report.verdict, expected);
        assert.equal(report.counts.simulatorErrors, 0);
        if (expected === "PASS") {
          assert.deepEqual(log.match(/^DUT_ACCEPT .+$/gm), [
            "DUT_ACCEPT write=1 addr=0000",
            "DUT_ACCEPT write=0 addr=0000",
          ]);
          assert.match(log, /\[SMOKE_READBACK\] address=0x0000 readback=0x00000001/);
        } else {
          assert.ok(report.findings.some((entry) => entry.messageId === finding));
        }
      });
    }
  },
);
