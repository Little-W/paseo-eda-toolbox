import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeUvmLog, generateUvmEnvironment } from "./uvm-verifier.js";
import { evaluateCheckerWitness } from "./checker-witness.js";

const exec = promisify(execFile);
const templateRoot = fileURLToPath(
  new URL("../skills/uvm-environment-template/framework/uvm_template/", import.meta.url),
);
const options = { templateRoot, prefix: "bus", dutTop: "register_dut" };
const clean = [
  "--- UVM Report Summary ---",
  "UVM_INFO : 5",
  "UVM_WARNING : 0",
  "UVM_ERROR : 0",
  "UVM_FATAL : 0",
].join("\n");

async function directory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "eda-uvm-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("generation preserves a populated destination and publishes one complete project under contention", async (t) => {
  const cwd = await directory(t);
  const destDir = path.join(cwd, "project");
  const results = await Promise.allSettled(
    [1, 2].map(() => generateUvmEnvironment({ ...options, destDir })),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const top = path.join(destDir, "tb/bus_tb.sv");
  await writeFile(top, "user content");
  await assert.rejects(generateUvmEnvironment({ ...options, destDir }), /not empty/);
  assert.equal(await readFile(top, "utf8"), "user content");
  assert.deepEqual(await readdir(cwd), ["project"]);
});

test("Python and JavaScript produce the same files and executable launchers and propagate generation errors", async (t) => {
  const cwd = await directory(t);
  const jsDest = path.join(cwd, "js");
  const pythonDest = path.join(cwd, "python");
  const expected = await generateUvmEnvironment({ ...options, destDir: pythonDest });
  assert.equal(expected.engine, "instantiate.py");
  const code = `import {generateUvmEnvironment} from ${JSON.stringify(new URL("./uvm-verifier.js", import.meta.url))}; console.log(JSON.stringify(await generateUvmEnvironment(JSON.parse(process.argv[1]))));`;
  const { stdout } = await exec(
    process.execPath,
    ["--input-type=module", "-e", code, JSON.stringify({ ...options, destDir: jsDest })],
    { env: { ...process.env, PATH: cwd } },
  );
  const js = JSON.parse(stdout);
  assert.equal(js.engine, "js-fallback");
  assert.deepEqual(js.files, expected.files);
  for (const file of js.files)
    assert.deepEqual(
      await readFile(path.join(jsDest, file)),
      await readFile(path.join(pythonDest, file)),
    );
  for (const dest of [jsDest, pythonDest]) {
    await access(path.join(dest, "scripts/run_case.sh"), constants.X_OK);
    await access(path.join(dest, "scripts/run_sim.sh"), constants.X_OK);
  }

  const broken = path.join(cwd, "broken");
  await cp(templateRoot, broken, { recursive: true });
  await writeFile(
    path.join(broken, "scripts/instantiate.py"),
    "raise SystemExit('generation failed')\n",
  );
  const destDir = path.join(cwd, "result");
  await assert.rejects(
    generateUvmEnvironment({ ...options, templateRoot: broken, destDir }),
    /generation failed/,
  );
  await assert.rejects(access(destDir), { code: "ENOENT" });
});

test("UVM and RTL logs require completion and preserve diagnostics before and after the summary", () => {
  for (const log of [
    "",
    "compiled successfully",
    "UVM_INFO @ 0: reporter [RNTST] Running test",
    clean.split("UVM_FATAL")[0],
  ]) {
    assert.equal(analyzeUvmLog(log).verdict, "INCOMPLETE");
  }
  const checked =
    "UVM_INFO top.sv(1) @ 10ns: top [SMOKE_READBACK] address=0x0000 readback=0x00000001";
  assert.equal(evaluateCheckerWitness({ logText: checked + "\n" + clean }).verdict, "PASS");
  assert.equal(
    analyzeUvmLog("Output 'q' has 1 mismatch. First mismatch occurred at time 2us")
      .firstFailureTimeNs,
    2000,
  );
  assert.equal(analyzeUvmLog(clean).verdict, "PASS");
  assert.equal(analyzeUvmLog(clean.replace("WARNING : 0", "WARNING : 1")).verdict, "WARN");
  assert.equal(analyzeUvmLog(clean.replace("FATAL : 0", "FATAL : 2")).counts.fatal, 2);
  const log = `# UVM_ERROR dut.sv(4) @ 700fs: top [CHECK] readback failure\n${clean}\nAssertion transfer failed at time 14ps in top.sv:8`;
  const report = analyzeUvmLog(log);
  assert.equal(report.verdict, "FAIL");
  assert.equal(report.counts.error, 1);
  assert.equal(report.counts.assertionsFailed, 1);
  assert.ok(Math.abs(report.firstFailureTimeNs - 0.0007) < 1e-12);
  assert.equal(report.findings.at(-1).timeNs, 0.014);
  assert.equal(analyzeUvmLog("UVM_FATAL @ 123: reporter [CHECK] Error").firstFailureTimeNs, null);
  for (const failure of [
    "%Error: simulation aborted",
    "** Fatal: stopped",
    "Error-[SE] Syntax error",
    "xrun: *E,ELBERR",
    "ERROR: tb.sv:3: failed",
  ]) {
    assert.equal(analyzeUvmLog(clean + "\n" + failure).verdict, "FAIL");
  }
  assert.equal(
    analyzeUvmLog("Hint: Total mismatched samples is 1 out of 20 samples").verdict,
    "FAIL",
  );
  assert.equal(
    analyzeUvmLog("Hint: Total mismatched samples is 0 out of 20 samples").verdict,
    "PASS",
  );
  assert.equal(
    analyzeUvmLog("Output 'q' has 0 mismatches.\nMismatches: 0 in 12 samples").findings.length,
    0,
  );
  assert.equal(
    evaluateCheckerWitness({ logText: clean + "\n%Error: stopped", minObservations: 0 }).verdict,
    "FAIL",
  );
  assert.equal(
    evaluateCheckerWitness({ logText: clean.split("UVM_FATAL")[0], minObservations: 0 })
      .simulationCompleted,
    false,
  );
});

test("generated launchers propagate simulator exit codes and reject incomplete and failed UVM reports", async (t) => {
  const cwd = await directory(t);
  await generateUvmEnvironment({ ...options, destDir: cwd });
  const simv = path.join(cwd, "simv");
  await writeFile(simv, '#!/bin/sh\ncat run.log\nexit "${SIM_EXIT:-0}"\n');
  await chmod(simv, 0o755);
  for (const [log, simExit, expected] of [
    [clean, 0, 0],
    [clean, 17, 17],
    [clean.replace("ERROR : 0", "ERROR : 1"), 0, 1],
    ["", 0, 1],
  ]) {
    await writeFile(path.join(cwd, "run.log"), log + "\n");
    const run = exec("./scripts/run_case.sh", ["smoke"], {
      cwd,
      env: { ...process.env, SIM_EXIT: String(simExit) },
    });
    if (expected) await assert.rejects(run, { code: expected });
    else await run;
  }
});

test("RPC and agent tools instantiate installed resources and resolve RTL from the workspace", async (t) => {
  const { default: contribute } = await import("../index.server.ts");
  const cwd = await directory(t);
  const handlers = new Map();
  let open;
  const close = contribute({
    dataDirectory: path.join(cwd, "plugin-data"),
    handle(contract, fn) {
      handlers.set(contract.name, (input, context) => fn(contract.input.parse(input), context));
    },
    registerSettings() {
      return {
        read: async () => ({
          status: "ready",
          values: { agentTools: true, commands: {}, maxConcurrent: 2 },
        }),
      };
    },
    addHook(name, hook) {
      if (name === "agent.open.before") open = hook;
    },
  });
  t.after(close);
  const { tools } = await open({ request: { purpose: "interactive", tools: [] } });
  assert.equal(tools.filter((tool) => tool.name === "eda_skill").length, 1);
  const context = {
    agent: { cwd },
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }) } },
  };
  await mkdir(path.join(cwd, "rtl"));
  await writeFile(path.join(cwd, "rtl/top.sv"), "module top; endmodule\n");
  const args = { prefix: "unit", dutTop: "top", rtlFiles: ["rtl/top.sv"] };
  const gen = tools.find((tool) => tool.name === "eda_uvm_generate");
  const a = await gen.execute(gen.input.parse({ ...args, dest: "tb/agent" }), context);
  assert.equal(a.isError, undefined, a.text);
  const b = await handlers.get("eda.uvm_generate")(
    { ...args, workspaceId: "ws", dest: "tb/rpc" },
    context,
  );
  assert.deepEqual(a.structuredContent.files, b.files);
  for (const dest of ["tb/agent", "tb/rpc"]) {
    assert.equal(
      await readFile(path.join(cwd, dest, "vcs_com/rtl.f"), "utf8"),
      "../../rtl/top.sv\n",
    );
  }
  await writeFile(path.join(cwd, "uvm.log"), clean);
  const analyze = tools.find((tool) => tool.name === "eda_uvm_analyze_log");
  assert.equal(
    (await analyze.execute(analyze.input.parse({ logPath: "uvm.log" }), context)).structuredContent
      .verdict,
    "PASS",
  );
  assert.equal(
    (await handlers.get("eda.uvm_analyze_log")({ workspaceId: "ws", logPath: "uvm.log" }, context))
      .verdict,
    "PASS",
  );
  const missing = await gen.execute(
    gen.input.parse({ ...args, dest: "missing", rtlFiles: ["rtl/missing.sv"] }),
    context,
  );
  assert.ok(missing.isError);
  await assert.rejects(access(path.join(cwd, "missing")), { code: "ENOENT" });
});
