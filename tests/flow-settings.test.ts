import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  configurationSections,
  fillFlowDefaults,
  flowParameterSchema,
  initialValue,
  schemaAt,
  sdcMatches,
  sdcNames,
  writeValue,
  type ParameterSchema,
} from "../shared/flow-form.js";
import { flowConfiguration } from "../shared/flow-settings.js";
import { tessentVariables } from "../shared/tessent-variables.gen.js";

function leaves(schema: ParameterSchema, path = ""): string[] {
  if (schema.properties)
    return Object.entries(schema.properties).flatMap(([key, child]) =>
      leaves(child, path ? `${path}.${key}` : key),
    );
  if (schema.items) return leaves(schema.items, path + "[]");
  if (schema.prefixItems?.length)
    return schema.prefixItems.flatMap((item, index) => leaves(item, `${path}.${index}`));
  return [path];
}

test("each generation setting belongs to exactly one visual page", () => {
  const paths = configurationSections.flatMap((section) =>
    section.pages.flatMap(({ fields }) => fields),
  );
  const actual = paths.flatMap((path) => {
    const schema = schemaAt(path);
    assert.ok(schema, `Unknown visual parameter ${path}`);
    return leaves(schema, path);
  });
  assert.equal(new Set(actual).size, actual.length);
  assert.deepEqual(actual.toSorted(), leaves(flowParameterSchema).toSorted());
  assert.ok(actual.length >= 300);
  assert.deepEqual(
    initialValue(schemaAt("toolbox.backend.floorplan_init.core_size")!),
    [1, 1, 0, 0, 0, 0],
  );
  const settings = { toolbox: { backend: { cpu_count: 8, top_cell: "demo" } } };
  assert.deepEqual(writeValue(settings, ["toolbox", "backend", "cpu_count"], 12), {
    toolbox: { backend: { cpu_count: 12, top_cell: "demo" } },
  });
  assert.deepEqual(writeValue(settings, ["toolbox", "backend", "cpu_count"], undefined), {
    toolbox: { backend: { top_cell: "demo" } },
  });
});

test("each public Tessent template variable has a structured project field", async () => {
  const source = await readFile(
    new URL("../templates/tessent/top_setup.tcl", import.meta.url),
    "utf8",
  );
  const templateVariables = [
    ...source
      .split(/^source /m)[0]!
      .matchAll(/^set (?:TVAR\(([a-z0-9_]+),([a-z0-9_]+)\)|(TEV_[A-Z_]+))/gm),
  ].map(([, category, name, env]) => [category ?? "simulation", name ?? env].join("."));
  const basics = [
    "config.design_name",
    "config.design_netlist",
    "config.func_sdc",
    "config.design_mbist",
    "config.design_wrapper",
    "config.synthesis_file",
    "mbist.celllib",
  ];
  const advanced = tessentVariables.map(([group, name]) => {
    assert.ok(schemaAt(`toolbox.tessent.advanced.${group}.${name}`));
    return `${group}.${name}`;
  });
  assert.equal(new Set(advanced).size, advanced.length);
  assert.deepEqual([...advanced, ...basics].toSorted(), templateVariables.toSorted());
});

test("standard defaults preserve project inputs, disabled options and custom values", () => {
  const project = {
    design: { top: "chip_top", clock: "clk_test", periodNs: 50 },
    toolbox: {
      compile_command: "compile",
      generation: { add_lockup: false },
      timing: { active_mode: "", active_stage: "post_scan" },
      tessent: { advanced: { edt: { scan_chain_count: 12 }, mbist: { run_simulation: true } } },
    },
  };
  const filled = flowConfiguration.parse(fillFlowDefaults(project));
  assert.deepEqual(filled.design, project.design);
  assert.equal(filled.toolbox.compile_command, "compile");
  assert.equal(filled.toolbox.generation.add_lockup, false);
  assert.equal(filled.toolbox.timing.active_mode, "functional");
  assert.equal(filled.toolbox.timing.active_stage, "post_scan");
  assert.equal(filled.toolbox.tessent?.advanced?.edt?.scan_chain_count, 12);
  assert.equal(filled.toolbox.tessent?.advanced?.mbist?.run_simulation, true);
  assert.equal(filled.toolbox.tessent?.advanced?.config?.design_id_edt, "rtl_edt");
  assert.deepEqual(filled.toolbox.tessent?.advanced?.config?.compilation_options, ["-scan"]);
  assert.equal(filled.toolbox.tessent?.advanced?.simulation?.TEV_ENV_GEN_ONLY, false);
  assert.equal(filled.toolbox.tessent?.netlist, undefined);
  assert.equal(filled.toolbox.tessent?.advanced?.edt?.input_netlist, undefined);
});

test("SDC choices preserve custom names and counts follow approval, mode and stage", () => {
  const project = {
    toolbox: {
      timing: {
        active_mode: "scan_shift",
        active_stage: "post_scan",
        case_analysis: [{ mode: "scan_shift" }, { mode: "SCAN_SHIFT" }, {}],
        path_constraints: [
          { mode: "scan_shift", stage: "post_scan", approval_status: "approved" },
          { mode: "scan_shift", stage: "synthesis", approval_status: "approved" },
        ],
        timing_exceptions: [{ mode: "scan_shift", stage: "post_scan", approval_status: "pending" }],
      },
    },
  };
  assert.deepEqual(sdcNames(project, "mode"), ["functional", "scan_shift", "SCAN_SHIFT"]);
  assert.deepEqual(sdcNames(project, "stage"), ["synthesis", "post_scan"]);
  assert.deepEqual(sdcMatches(project), { caseAnalysis: 1, pathConstraints: 1, exceptions: 0 });
  project.toolbox.timing.active_stage = "post_route";
  assert.deepEqual(sdcMatches(project), { caseAnalysis: 1, pathConstraints: 0, exceptions: 0 });
});
