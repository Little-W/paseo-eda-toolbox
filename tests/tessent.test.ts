import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readGeneratedFile } from "../server/generated-files";
import { generateTessent } from "../server/tessent";

async function setup(t: { after(callback: () => Promise<void>): void }) {
  const workspace = await mkdtemp(join(tmpdir(), "paseo-tessent-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const root = join(workspace, "source [error should_not_execute] $revision");
  const directory = join(workspace, "new bundles");
  await mkdir(root);
  const project = {
    id: "example",
    revision: 9,
    root,
    rtlRoot: root,
    workspace,
    design: { top: "demo" },
    toolbox: { constraint_file: "func.sdc" },
  };
  return { workspace, root, directory, project };
}

test("generates isolated, previewable bundles and rejects paths outside the workspace", async (t) => {
  const { workspace, directory, project } = await setup(t);
  const args = { directory, cwd: workspace, settings: { level: "top" as const, mbist: false } };
  const [bundle, other] = await Promise.all([
    generateTessent(project, args),
    generateTessent(project, args),
  ]);
  assert.equal(bundle.executed, false);
  assert.equal(bundle.projectRevision, 9);
  assert.notEqual(bundle.flowDirectory, other.flowDirectory);
  assert.equal(bundle.tessentStages.length, 17);
  assert.equal(bundle.tessentStages[0]?.command, "bash run.sh mbist_plan");
  assert.equal(bundle.tessentStages[16]?.command, "bash run.sh atpg_post_ac");
  assert.deepEqual(bundle.sourceSummary.configFieldsMissing, ["netlist", "cellLibrary", "dcSetup"]);
  const config = await readGeneratedFile(project.id, bundle.flowDirectory, {
    destination: "config/project.tcl",
    generationId: bundle.generationId,
  });
  assert.match(config.content, /set TVAR\(config,design_name\) "demo"/);
  assert.match(config.content, /set TVAR\(config,design_mbist\) no/);
  const sha256 = createHash("sha256").update(config.content).digest("hex");
  assert.equal(config.sha256, sha256);
  assert.equal((await readdir(bundle.flowDirectory)).includes("tsdb_outdir"), false);
  const escaped = join(workspace, "outside");
  await symlink(tmpdir(), escaped);
  await assert.rejects(generateTessent(project, { ...args, directory: escaped }), /outside/);
  await assert.rejects(generateTessent(project, { ...args, directory: workspace }), /inside/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(generateTessent(project, { ...args, signal: controller.signal }), {
    name: "AbortError",
  });
});

test("runs all generated stages and protects synthesis and post-layout handoffs", async (t) => {
  const { workspace, directory, root, project } = await setup(t);
  const mock = fileURLToPath(new URL("./mock-tessent.tcl", import.meta.url));
  const bin = join(workspace, "mock tessent");
  await writeFile(
    bin,
    '#!/bin/bash\nset -eu\nwhile [[ "$1" != -dofile ]]; do shift; done\nunset DFT_STAGE TVAR_SETUP\nexec tclsh "$MOCK_TESSENT_TCL" "$2"\n',
    { mode: 0o700 },
  );
  for (const file of [
    "functional.v",
    "func.sdc",
    "standard.tcelllib",
    "mem.tcd",
    "mem.v",
    "dc.tcl",
    "post.v",
    "scan.sdc",
  ]) {
    await writeFile(join(root, file), "module demo(); endmodule\n");
  }
  const overlay = join(root, "project setup.tcl");
  await writeFile(
    overlay,
    [
      "set fixture [file dirname [info script]]",
      "set TVAR(mbist,mem_lvlib) [list [file join $fixture mem.tcd]]",
      "set TVAR(mbist,mem_v) [list [file join $fixture mem.v]]",
      "set TVAR(mbist,expected_instances) {u_sram}",
      "set TVAR(mbist,clock_define) {{clk 10ns mem_clk}}",
      "set TVAR(mbist,pattern_targets) {Patterns(MemoryBist_P1)/TestStep(run_time_prog)/MemoryBist}",
      "set TVAR(mbist,tap_ports) {{tck tck} {tms tms} {tdi tdi} {tdo tdo}}",
      "set TVAR(edt,scan_en) {scan_en}",
      "set TVAR(edt,test_clock) {scan_clk}",
      "set TVAR(edt,edt_update) {edt_update}",
      "set TVAR(edt,channel_in) {edt_in0 edt_in1}",
      "set TVAR(edt,channel_out) {edt_out0}",
      "set TVAR(edt,scan_chain_count) 40",
      "set TVAR(edt,longest_chain_range) {85 115}",
      "set TVAR(occ,clock_intercepts) {{occ_clk clk}}",
      "set TVAR(layout,design_netlist) [file join $fixture post.v]",
      "set TVAR(atpg_post,scan_sdc) [file join $fixture scan.sdc]",
      "set TVAR(reta,subblock_list) {{core tsdb_outdir gate_scan}}",
      "set TVAR(reta,core_instance) u_core",
      "set TVAR(reta,core_module) core",
      "set TVAR(reta,core_mode) atpg_dc",
      "set TVAR(reta,commands_before_drc) {hooks/reset_inactive.example.tcl}",
    ].join("\n"),
  );
  const bundle = await generateTessent(project, {
    cwd: workspace,
    directory,
    settings: {
      level: "top",
      netlist: "functional.v",
      cellLibrary: "standard.tcelllib",
      dcSetup: "dc.tcl",
      overlay,
    },
  });
  const run = (stage: string, options: { env?: Record<string, string>; error?: RegExp } = {}) => {
    const result = spawnSync("bash", [join(bundle.flowDirectory, "run.sh"), stage], {
      cwd: workspace,
      env: { ...process.env, TESSENT_BIN: bin, MOCK_TESSENT_TCL: mock, ...options.env },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.error, undefined);
    if (options.error) {
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, options.error);
    } else assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
  assert.match(run("list"), /17\s+atpg_post_ac/);
  run("99", { error: /Unknown Tessent DFT stage/ });
  run("edt", { error: /Missing or unreadable input/ });
  const dft = join(bundle.flowDirectory, "output");
  const plans = run("01");
  assert.match(plans, /CALL\|process_dft_specification\|/);
  run("mbist_pattern_plan");
  await assert.rejects(readFile(join(dft, ".mbist.receipt")), { code: "ENOENT" });
  run("mbist");
  const first = join(bundle.flowDirectory, "results/demo.rtl_mbist.mapped.v");
  await mkdir(dirname(first));
  await writeFile(first, "module wrong(); endmodule\n");
  run("accept_dc_mbist", { error: /has no complete module demo/ });
  await rm(first);
  run("dc_mbist", { env: { MOCK_DC_RESULT: first } });
  run("accept_dc_mbist");
  const valid = await readFile(first, "utf8");
  await writeFile(first, valid + "// changed\n");
  run("edt_plan", { error: /input has changed/ });
  await writeFile(first, valid);
  run("edt_plan");
  run("edt");
  const second = join(bundle.flowDirectory, "results/demo.rtl_edt.mapped.v");
  run("dc_edt", { env: { MOCK_DC_RESULT: second } });
  run("accept_dc_edt");
  run("scan_plan");
  run("scan");
  for (const [flag, error] of [
    ["MOCK_EMPTY_STIL", /No STIL pattern declaration/],
    ["MOCK_EMPTY_COVERAGE", /No fault or test coverage percentage/],
  ] as const) {
    run("atpg_dc", { env: { [flag]: "1" }, error });
    await assert.rejects(readFile(join(dft, ".atpg_dc.receipt")), { code: "ENOENT" });
    for (const parent of [dft, join(bundle.flowDirectory, "Must_check")]) {
      await rename(join(parent, "atpg_dc"), join(parent, `atpg_dc-${flag}`));
    }
  }
  run("atpg_dc");
  run("atpg_ac", { error: /Review OCC/ });
  run("reta");
  run("post_import", { error: /Confirm final chain order/ });
  await writeFile(
    join(bundle.flowDirectory, "config/local.tcl"),
    [
      "set TVAR(atpg,fast_capture_reviewed) yes",
      "set TVAR(atpg_post,scan_modes_reviewed) yes",
    ].join("\n"),
  );
  run("atpg_ac");
  run("post_import");
  run("atpg_post_dc");
  run("atpg_post_ac");
  for (const stage of ["atpg_dc", "atpg_ac", "atpg_post_dc", "atpg_post_ac"])
    assert.match(
      await readFile(join(dft, stage, "patterns.stil"), "utf8"),
      /STIL 1\.0;\s+Pattern "sample"/,
    );
  assert.match(
    await readFile(join(dft, "reta/retarget.stil"), "utf8"),
    /STIL 1\.0;\s+Pattern "sample"/,
  );
});

test("Tessent visual values preserve nested Tcl lists, flags and exact literal values", async (t) => {
  const { workspace, directory, project } = await setup(t);
  const payload = "u_mem \$name [error executed]";
  const bundle = await generateTessent(project, {
    directory,
    cwd: workspace,
    settings: {
      cellLibraries: ["lib/slow.tcelllib", "lib/fast.tcelllib"],
      advanced: {
        mbist: { expected_instances: [payload], clock_define: [["clk", "8ns", "mbist_clk"]] },
        edt: { scan_chain_count: 32, channel_in: ["edt0", "edt1"], shared_pad_channels: false },
        occ: { clock_intercepts: [["occ0", "clk"]] },
        atpg: { fast_capture_reviewed: true },
        simulation: { TEV_ENV_GEN_ONLY: true },
      },
    },
  });
  const check = join(bundle.flowDirectory, "check.tcl");
  await writeFile(
    check,
    [
      "source config/project.tcl",
      "puts [lindex $TVAR(mbist,expected_instances) 0]",
      "puts [lindex $TVAR(mbist,clock_define) 0 1]",
      "puts [lindex $TVAR(occ,clock_intercepts) 0 0]",
      "puts [llength $TVAR(mbist,celllib)]",
      "puts $TVAR(edt,scan_chain_count)",
      "puts $TVAR(edt,shared_pad_channels)",
      "puts $TVAR(atpg,fast_capture_reviewed)",
      "puts $TEV_ENV_GEN_ONLY",
    ].join("\n"),
  );
  const result = spawnSync("tclsh", [check], { cwd: bundle.flowDirectory, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    [payload, "8ns", "occ0", "2", "32", "no", "yes", "1"].join("\n"),
  );
});
