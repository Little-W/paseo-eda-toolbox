import { z } from "zod";
import { mkdir as mkdir2, readFile as readFile2, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic, withFileLock } from "./atomic.js";
import { tessentSettings } from "../shared/tessent";
// src/eda-project/tcl.ts
function tclWord(value) {
  return `"${value
    .replace(/[\\"$\[\]]/g, (c) => `\\${c}`)
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}
function tclList(values) {
  return `[list ${values.map(tclWord).join(" ")}]`;
}
function comment(value) {
  return value.replace(/[\r\n]/g, " ");
}
function parseTcl(text2) {
  if (text2.includes("\0")) throw new Error("Tcl \u4E0D\u80FD\u5305\u542B NUL");
  const commands = [];
  let words = [],
    start = -1,
    line = 1,
    commandLine = 1,
    brace = 0;
  const frames = [false];
  const push2 = (end) => {
    if (start >= 0) {
      words.push({ raw: text2.slice(start, end), start, end });
      start = -1;
    }
  };
  const finish = (at) => {
    push2(at);
    if (words.length) commands.push({ words, line: commandLine });
    words = [];
  };
  for (let i = 0; i < text2.length; i++) {
    const c = text2[i];
    if (c === "\\") {
      if (text2[i + 1] === "\n") line++;
      if (start < 0) {
        start = i;
        if (!words.length) commandLine = line;
      }
      i++;
      continue;
    }
    if (!brace && frames.length === 1 && !frames[0] && start < 0 && !words.length && c === "#") {
      while (i < text2.length && text2[i] !== "\n") i++;
      line++;
      continue;
    }
    if (!brace && frames.length === 1 && !frames[0] && /\s|;/.test(c)) {
      if (c === "\n" || c === ";") finish(i);
      else push2(i);
      if (c === "\n") line++;
      continue;
    }
    if (start < 0) {
      start = i;
      if (!words.length) commandLine = line;
    }
    if (brace) {
      if (c === "{") brace++;
      else if (c === "}") brace--;
    } else if (c === '"') frames[frames.length - 1] = !frames.at(-1);
    else if (c === "[") frames.push(false);
    else if (c === "]" && frames.length > 1) frames.pop();
    else if (c === "{" && !frames.at(-1) && (i === start || /\s/.test(text2[i - 1]))) brace++;
    if (c === "\n") line++;
  }
  if (brace || frames.length > 1 || frames[0] || text2.endsWith("\\"))
    throw new Error(
      "Tcl \u8BED\u6CD5\u4E0D\u5B8C\u6574\uFF1A\u62EC\u53F7\u3001\u5F15\u53F7\u6216\u8F6C\u4E49\u672A\u95ED\u5408",
    );
  finish(text2.length);
  return commands;
}
function validateSingleCommand(command) {
  const parsed = parseTcl(command);
  if (parsed.length !== 1 || !parsed[0].words.length)
    throw new Error(
      "\u81EA\u5B9A\u4E49\u53C2\u6570\u987B\u7EC4\u6210\u4E00\u6761\u5B8C\u6574 Tcl \u6307\u4EE4\uFF1B\u591A\u884C\u811A\u672C\u8BF7\u767B\u8BB0\u4E3A\u9636\u6BB5\u6269\u5C55",
    );
  parseTcl(`if {1} {${command}}`);
}
function literal2(raw) {
  if (raw.startsWith("{") && raw.endsWith("}")) return raw.slice(1, -1);
  if (/(?<!\\)[$\[]/.test(raw)) return undefined;
  const value = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  return value
    .replace(/\\([\\"$\[\]])/g, "$1")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r");
}
var numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
function extractParameters(content) {
  const result = [],
    seen = /* @__PURE__ */ new Set();
  for (const command of parseTcl(content)) {
    const words = command.words,
      name2 = literal2(words[0].raw);
    if (!name2) continue;
    let token,
      key = "",
      kind = "sdc_command";
    if (name2 === "set" && words.length === 3 && /^[a-zA-Z_][a-zA-Z0-9_:]*$/.test(words[1].raw)) {
      token = words[2];
      key = words[1].raw;
      kind = "tcl_set";
    } else if (
      /^(create_clock|create_generated_clock|set_input_delay|set_output_delay|set_clock_uncertainty|set_clock_transition|set_clock_latency|set_multicycle_path|set_max_delay|set_min_delay|set_load|set_case_analysis)$/.test(
        name2,
      )
    ) {
      const period = words.findIndex((w) => w.raw === "-period");
      token =
        period >= 0
          ? words[period + 1]
          : words.slice(1).find((w) => numeric.test(literal2(w.raw) ?? ""));
      const n = words.findIndex((w) => w.raw === "-name");
      key = `${name2}:${n >= 0 ? literal2(words[n + 1]?.raw ?? "") : command.line}`;
    }
    if (!token) continue;
    const value = literal2(token.raw);
    if (value === undefined) continue;
    if (seen.has(key)) key += `:${command.line}`;
    seen.add(key);
    result.push({
      name: key,
      value,
      kind,
      line: command.line,
      numeric: numeric.test(value),
      start: token.start,
      end: token.end,
    });
  }
  return result;
}
function applyParameters(content, values) {
  const parameters = extractParameters(content),
    edits = [];
  for (const [name2, value] of Object.entries(values)) {
    const parameter = parameters.find((row) => row.name === name2);
    if (!parameter)
      throw new Error(
        `\u672A\u77E5\u6216\u4E0D\u53EF\u5B89\u5168\u4FEE\u6539\u7684\u53C2\u6570\uFF1A${name2}`,
      );
    if (typeof value !== "string" && typeof value !== "number")
      throw new Error(
        `\u53C2\u6570\u503C\u5FC5\u987B\u662F\u6587\u672C\u6216\u6570\u5B57\uFF1A${name2}`,
      );
    if (
      (parameter.numeric || parameter.kind === "sdc_command") &&
      (!numeric.test(String(value)) || !Number.isFinite(Number(value)))
    )
      throw new Error(`\u53C2\u6570\u5FC5\u987B\u662F\u6709\u9650\u6570\u503C\uFF1A${name2}`);
    if (parameter.name.startsWith("create_clock:") && Number(value) <= 0)
      throw new Error("\u65F6\u949F\u5468\u671F\u5FC5\u987B\u5927\u4E8E\u96F6");
    edits.push({
      start: parameter.start,
      end: parameter.end,
      value:
        parameter.numeric || parameter.kind === "sdc_command"
          ? String(value)
          : tclWord(String(value)),
    });
  }
  let next = content;
  for (const edit of edits.sort((a, b) => b.start - a.start))
    next = next.slice(0, edit.start) + edit.value + next.slice(edit.end);
  return { content: next, parameters: extractParameters(next), applied: Object.keys(values) };
}

// src/eda-project/toolbox-config.ts
var FLOW_STAGES = [
  "full",
  "read_link",
  "synthesis",
  "drc_check",
  "pre_insertion",
  "scan_insertion",
  "mbist_insertion",
  "mbist_simulation",
];
var EXTENSION_STAGES = [
  "before_analyze",
  "after_link",
  "pre",
  "constraints",
  "before_compile",
  "post",
  "before_synthesis_export",
  "dft_insertion",
  "after_test_protocol",
  "after_pre_drc",
  "before_scan_insertion",
  "after_scan_insertion",
  "dft_verification",
  "before_scan_export",
  "mbist_insertion",
  "tessent_dofile",
];
var ARGUMENT_TARGETS = [
  "compile",
  "set_scan_configuration",
  "create_test_protocol",
  "report_timing",
  "preview_dft",
  "insert_dft",
];
var text = z
  .string()
  .max(4096)
  .refine((v) => !v.includes("\0"), "\u6587\u672C\u4E0D\u80FD\u5305\u542B NUL");
var num = z.number().finite();
var nonnegative = num.min(0);
var positive = num.positive();
var strings = z.array(text).max(512).default([]);
var nullableNumber = nonnegative.nullable().default(null);
var edges = z
  .tuple([nonnegative, nonnegative])
  .refine(([a, b]) => a < b, "\u65F6\u949F\u8FB9\u6CBF\u5FC5\u987B\u9012\u589E");
var generationSchema = z
  .object({
    schema_version: z.literal(1).default(1),
    protocol_mode: z.enum(["generated", "custom"]).default("generated"),
    capture_procedure: z.enum(["default", "single_clock", "multi_clock"]).default("default"),
    custom_protocol_tcl: z.string().max(65536).default(""),
    test_default_period: nonnegative.default(0),
    test_default_delay: nullableNumber,
    test_default_strobe: nullableNumber,
    scan_clock_timing: z.union([edges, z.tuple([])]).default([]),
    scan_clocks: z
      .array(z.object({ port: text.min(1), timing: edges }).strict())
      .max(64)
      .default([]),
    clock_mixing: z.enum(["default", "no_mix", "mix_clocks", "mix_edges"]).default("default"),
    add_lockup: z.boolean().nullable().default(null),
    stil_multiclock_capture: z.boolean().nullable().default(null),
    uniquify: z.boolean().default(true),
    timing_report_max_paths: z.number().int().min(1).max(1e4).default(5),
    custom_fields: z
      .array(
        z
          .object({
            id: text.min(1),
            enabled: z.boolean().default(true),
            kind: z.enum(["command", "append_arguments"]),
            stage: text.default(""),
            command: text.min(1),
            arguments: text.default(""),
          })
          .strict(),
      )
      .max(128)
      .default([]),
  })
  .strict();
var timingSchema = z
  .object({
    active_mode: text.default("functional"),
    active_stage: text.default("synthesis"),
    clocks: z
      .array(
        z
          .object({
            name: text.min(1),
            source: text.min(1),
            period: positive,
            rise: nonnegative.default(0),
            fall: nonnegative.optional(),
            setup_uncertainty: nonnegative.default(0),
            hold_uncertainty: nonnegative.default(0),
            transition: nonnegative.default(0),
            source_latency: nonnegative.default(0),
            network_latency: nonnegative.default(0),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    generated_clocks: z
      .array(
        z
          .object({
            name: text.min(1),
            target: text.min(1),
            source: text.min(1),
            master: text.default(""),
            divide_by: z.number().int().positive().default(1),
            multiply_by: z.number().int().positive().default(1),
            invert: z.boolean().default(false),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    io_delays: z
      .array(
        z
          .object({
            direction: z.enum(["input", "output"]),
            ports: text.default("*"),
            selection: z.enum(["ports", "all"]).default("ports"),
            exclude_ports: strings,
            clock: text.min(1),
            min: num.nullable().default(null),
            max: num.nullable().default(null),
            add_delay: z.boolean().default(false),
          })
          .strict(),
      )
      .max(256)
      .default([]),
    max_transition: nullableNumber,
    max_fanout: nullableNumber,
    max_capacitance: nullableNumber,
    output_load: nullableNumber,
    input_transition: nullableNumber,
    case_analysis: z
      .array(
        z
          .object({
            signal: text.min(1),
            value: z.enum(["0", "1"]),
            mode: text.default("functional"),
          })
          .strict(),
      )
      .max(256)
      .default([]),
    networks: z
      .array(
        z
          .object({
            kind: z.enum(["ideal", "dont_touch"]),
            objects: text.min(1),
            reason: text.min(1),
          })
          .strict(),
      )
      .max(128)
      .default([]),
    clock_groups: z
      .array(
        z
          .object({
            relation: z.enum(["asynchronous", "logically_exclusive", "physically_exclusive"]),
            groups: z.array(z.array(text.min(1)).min(1)).min(2),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    timing_exceptions: z
      .array(
        z
          .object({
            id: text.min(1),
            mode: text.default("functional"),
            stage: text.default("synthesis"),
            approval_status: z.enum(["pending", "approved", "rejected"]).default("pending"),
            reason: text.min(1),
            approved_sdc: z.string().max(65536),
          })
          .strict(),
      )
      .max(128)
      .default([]),
    path_constraints: z
      .array(
        z
          .object({
            id: text.min(1),
            kind: z.enum(["false_path", "multicycle_path", "max_delay", "min_delay"]),
            from: text.default(""),
            to: text.default(""),
            through: text.default(""),
            from_kind: z.enum(["ports", "pins", "cells", "clocks"]).default("ports"),
            to_kind: z.enum(["ports", "pins", "cells", "clocks"]).default("ports"),
            value: nonnegative.default(1),
            check: z.enum(["setup", "hold"]).default("setup"),
            mode: text.default("functional"),
            stage: text.default("synthesis"),
            approval_status: z.enum(["pending", "approved", "rejected"]).default("pending"),
            reason: text.min(1),
          })
          .strict(),
      )
      .max(128)
      .default([]),
  })
  .strict();
var override = z
  .object({
    source: text.min(1),
    destination: text.min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  })
  .strict();
var synthesisSchema = z
  .object({
    max_cores: z.number().int().min(1).max(256).default(1),
    search_paths: strings,
    synthetic_libraries: strings,
    operating_condition: text.default(""),
    operating_library: text.default(""),
    wire_load_mode: z.enum(["default", "top", "enclosed", "segmented"]).default("default"),
    auto_wire_load_selection: z.boolean().nullable().default(null),
    max_area: nullableNumber,
    path_groups: z.boolean().default(true),
    multiple_clocks_per_reg: z.boolean().default(true),
    fix_hold: z.boolean().default(false),
    map_effort: z.enum(["default", "low", "medium", "high"]).default("default"),
    area_effort: z.enum(["default", "low", "medium", "high"]).default("default"),
    power_effort: z.enum(["default", "none", "low", "medium", "high"]).default("default"),
    gate_clock: z.boolean().default(false),
    no_autoungroup: z.boolean().default(false),
    no_boundary_optimization: z.boolean().default(false),
    no_seq_output_inversion: z.boolean().default(false),
    incremental: z.boolean().default(false),
    fix_multiple_port_nets: z
      .enum(["none", "buffer_constants", "exclude_clock_network"])
      .default("buffer_constants"),
    dont_use: strings,
    dont_touch: strings,
    rtl_parameters: z
      .array(z.object({ name: text.regex(/^[A-Za-z_][\w$]*$/), value: text.min(1) }).strict())
      .max(128)
      .default([]),
    svf: z.boolean().default(true),
    save_elaborated: z.boolean().default(true),
    uniquify_naming_style: text.default(""),
    verilogout_no_tri: z.boolean().default(true),
    show_unconnected_pins: z.boolean().default(true),
    rtl_drc_info: z.boolean().default(true),
    preserve_rtl_hier_names: z.boolean().default(true),
    shorten_module_names: z.boolean().default(true),
    module_name_limit: z.number().int().min(32).max(4096).default(256),
    simplified_verification: z.boolean().default(false),
    allow_rtl_pg: z.boolean().default(false),
    clock_gating: z
      .object({
        sequential_cell: z.enum(["latch", "flip_flop"]).default("latch"),
        minimum_bitwidth: z.number().int().min(1).default(3),
        max_fanout: z.number().int().min(1).default(2048),
        control_signal: text.default(""),
        control_point: z.enum(["before", "after"]).default("before"),
      })
      .strict()
      .prefault({}),
  })
  .strict();
var reportSchema = z
  .object({
    nworst: z.number().int().min(1).max(1e4).default(5),
    nets: z.boolean().default(true),
    input_pins: z.boolean().default(true),
    transition_time: z.boolean().default(true),
    capacitance: z.boolean().default(true),
    hold: z.boolean().default(true),
    area_hierarchy: z.boolean().default(true),
    power: z.boolean().default(true),
    power_hierarchy: z.boolean().default(true),
    design: z.boolean().default(true),
    references: z.boolean().default(true),
    clocks: z.boolean().default(true),
    resources: z.boolean().default(true),
    cell_usage: z.boolean().default(true),
    instances: z.boolean().default(true),
    clock_gating: z.boolean().default(true),
  })
  .strict();
var mmmcSchema = z
  .object({
    library_sets: z
      .array(z.object({ name: text.min(1), libs: strings }).strict())
      .max(64)
      .default([]),
    rc_corners: z
      .array(
        z
          .object({
            name: text.min(1),
            model_type: z.enum(["qx_tech_file", "cap_table"]).default("qx_tech_file"),
            model_file: text.default(""),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    delay_corners: z
      .array(
        z.object({ name: text.min(1), library_set: text.min(1), rc_corner: text.min(1) }).strict(),
      )
      .max(64)
      .default([]),
    constraint_modes: z
      .array(z.object({ name: text.min(1), sdc_files: strings }).strict())
      .max(64)
      .default([]),
    analysis_views: z
      .array(
        z
          .object({ name: text.min(1), constraint_mode: text.min(1), delay_corner: text.min(1) })
          .strict(),
      )
      .max(128)
      .default([]),
    setup_views: strings,
    hold_views: strings,
  })
  .strict()
  .prefault({});
var floorplanInitSchema = z
  .object({
    ui: z.literal("legacy").default("legacy"),
    site: text.default(""),
    core_size: z
      .tuple([positive, positive, nonnegative, nonnegative, nonnegative, nonnegative])
      .nullable()
      .default(null),
    pin_assignment_file: text.default(""),
  })
  .strict()
  .prefault({});
var backendSchema = z
  .object({
    enabled: z.boolean().default(false),
    start_mode: z
      .enum(["from_existing_floorplan", "from_netlist"])
      .default("from_existing_floorplan"),
    netlist: text.default(""),
    top_cell: text.default(""),
    tech_lef: text.default(""),
    cell_lefs: strings,
    mmmc_file: text.default(""),
    mmmc_config: mmmcSchema,
    floorplan_def: text.default(""),
    floorplan_init: floorplanInitSchema,
    scan_def: text.default(""),
    global_connect_file: text.default(""),
    streamout_map: text.default(""),
    power_net: text.default("VDD"),
    ground_net: text.default("VSS"),
    cpu_count: z.number().int().min(1).max(256).default(8),
    placement_density: z.number().positive().max(1).default(0.7),
    bottom_routing_layer: text.default(""),
    top_routing_layer: text.default(""),
    power_grid: z
      .object({
        enabled: z.boolean().default(false),
        vertical_layer: text.default(""),
        horizontal_layer: text.default(""),
        vertical_width: nullableNumber,
        horizontal_width: nullableNumber,
        spacing: nullableNumber,
        set_distance: nullableNumber,
        offset: nonnegative.default(0),
      })
      .strict()
      .prefault({}),
    endcap_cells: strings,
    tap_cell: text.default(""),
    tap_spacing: nullableNumber,
    tie_high_cell: text.default(""),
    tie_low_cell: text.default(""),
    cts_buffer_cells: strings,
    cts_inverter_cells: strings,
    cts_gating_cells: strings,
    cts_logic_cells: strings,
    cts_target_skew: nullableNumber,
    cts_max_transition: nullableNumber,
    cts_max_capacitance: nullableNumber,
    antenna_diode_cell: text.default(""),
    filler_cells: strings,
    decap_cells: strings,
    macro_placements: z
      .array(
        z
          .object({
            instance: text.min(1),
            x: nonnegative,
            y: nonnegative,
            orientation: z
              .enum(["R0", "R90", "R180", "R270", "MX", "MY", "MXR90", "MYR90"])
              .default("R0"),
            halo_left: nonnegative.default(0),
            halo_bottom: nonnegative.default(0),
            halo_right: nonnegative.default(0),
            halo_top: nonnegative.default(0),
          })
          .strict(),
      )
      .max(1024)
      .default([]),
    place_blockages: z
      .array(
        z
          .object({
            name: text.default(""),
            kind: z.enum(["hard", "soft", "partial"]).default("hard"),
            x1: nonnegative,
            y1: nonnegative,
            x2: positive,
            y2: positive,
            density: z.number().int().min(1).max(99).default(50),
          })
          .strict(),
      )
      .max(256)
      .default([]),
    output_def: z.boolean().default(true),
    output_netlist: z.boolean().default(true),
    output_gds: z.boolean().default(false),
  })
  .strict();
var toolboxSchema = z
  .object({
    language: z.enum(["sverilog", "verilog"]).default("sverilog"),
    source_files: strings,
    filelist: text.default(""),
    include_directories: strings,
    defines: strings,
    link_libraries: strings,
    constraint_file: text.default(""),
    compile_command: z.enum(["compile", "compile_ultra"]).default("compile_ultra"),
    modules: z
      .object({
        scan: z.boolean().default(false),
        mbist: z.boolean().default(false),
        atpg: z.boolean().default(false),
        timing: z.boolean().default(true),
        verification: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    backend: backendSchema.prefault({}),
    timing: timingSchema.prefault({}),
    generation: generationSchema.prefault({}),
    synthesis: synthesisSchema.prefault({}),
    reports: reportSchema.prefault({}),
    scan: z
      .object({
        reset: text.default(""),
        reset_kind: z.enum(["none", "synchronous", "asynchronous"]).default("none"),
        reset_active_state: z.union([z.literal(0), z.literal(1)]).default(0),
        port_mode: z.enum(["auto", "existing"]).default("auto"),
        scan_enable: text.default(""),
        enable_active_state: z.union([z.literal(0), z.literal(1)]).default(1),
        test_mode: text.default(""),
        chain_count: z.number().int().min(1).max(1e5).default(1),
        max_chain_length: z.number().int().min(1).max(1e6).default(500),
        ports: z
          .array(z.object({ input: text.min(1), output: text.min(1) }).strict())
          .max(1024)
          .default([]),
      })
      .strict()
      .prefault({}),
    atpg: z
      .object({
        backend: z.enum(["testmax", "tessent"]).default("testmax"),
        cell_models: strings,
        script: text.default(""),
        fault_models: z.array(z.string()).default(["stuck_at"]),
        abort_limit: z.number().int().min(1).max(1e6).default(100),
      })
      .strict()
      .prefault({}),
    mbist: z
      .object({
        vendor: text.default(""),
        version: text.default(""),
        insertion_script: text.default(""),
        simulation_script: text.default(""),
      })
      .strict()
      .prefault({}),
    tessent: tessentSettings.optional(),
    adapters: z
      .object({ pnr: text.default(""), verification: text.default("") })
      .strict()
      .prefault({}),
    tcl_overrides: z.array(override).max(256).default([]),
    source_replacements: z.array(override).max(512).default([]),
  })
  .strict();
function defaultToolbox() {
  return toolboxSchema.parse({});
}
function validateToolbox(value, projectPeriod) {
  const c = toolboxSchema.parse(value ?? {}),
    g = c.generation,
    period = g.test_default_period || projectPeriod;
  if (
    c.compile_command !== "compile_ultra" &&
    [
      c.synthesis.gate_clock,
      c.synthesis.no_autoungroup,
      c.synthesis.no_boundary_optimization,
      c.synthesis.no_seq_output_inversion,
    ].some(Boolean)
  )
    throw new Error(
      "\u5F53\u524D\u9AD8\u7EA7\u4F18\u5316\u9009\u9879\u9700\u8981 compile_ultra\uFF0C\u8BF7\u5207\u6362\u7F16\u8BD1\u547D\u4EE4\u6216\u5173\u95ED\u9009\u9879",
    );
  if (
    new Set(c.synthesis.rtl_parameters.map((row) => row.name)).size !==
    c.synthesis.rtl_parameters.length
  )
    throw new Error("RTL \u53C2\u6570\u540D\u79F0\u4E0D\u80FD\u91CD\u590D");
  if (
    c.synthesis.rtl_parameters.some(
      (row) => !/^(?:[-+]?\d+(?:\.\d+)?|\d*'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+)$/.test(row.value),
    )
  )
    throw new Error(
      "RTL \u53C2\u6570\u503C\u5E94\u4E3A\u6570\u503C\u6216 Verilog \u6570\u503C\u5B57\u9762\u91CF",
    );
  if (
    c.synthesis.uniquify_naming_style &&
    !/^[A-Za-z0-9_%$.-]+$/.test(c.synthesis.uniquify_naming_style)
  )
    throw new Error(
      "Uniquify \u547D\u540D\u53EA\u80FD\u5305\u542B\u82F1\u6587\u3001\u6570\u5B57\u548C\u683C\u5F0F\u5360\u4F4D\u7B26",
    );
  for (const delay of c.timing.io_delays) {
    if (delay.min === null && delay.max === null)
      throw new Error("I/O \u5EF6\u8FDF\u81F3\u5C11\u9700\u8981\u4E00\u4E2A min \u6216 max");
    if (delay.min !== null && delay.max !== null && delay.min > delay.max)
      throw new Error("I/O min \u5EF6\u8FDF\u4E0D\u80FD\u5927\u4E8E max");
    if (delay.selection === "ports" && !delay.ports.trim())
      throw new Error("I/O \u5EF6\u8FDF\u7F3A\u5C11\u7AEF\u53E3");
  }
  if (
    new Set(c.backend.macro_placements.map((row) => row.instance.trim())).size !==
    c.backend.macro_placements.length
  )
    throw new Error("\u5B8F\u5757\u5B9E\u4F8B\u540D\u79F0\u4E0D\u80FD\u91CD\u590D");
  if (c.backend.macro_placements.some((row) => !row.instance.trim()))
    throw new Error("\u5B8F\u5757\u5B9E\u4F8B\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
  if (c.backend.place_blockages.some((row) => row.x2 <= row.x1 || row.y2 <= row.y1))
    throw new Error(
      "\u7981\u653E\u533A\u5750\u6807\u9700\u8981\u6EE1\u8DB3 x2 > x1 \u4E14 y2 > y1",
    );
  for (const rule of c.timing.path_constraints) {
    if (!rule.from && !rule.to && !rule.through)
      throw new Error(
        "\u8DEF\u5F84\u4F8B\u5916\u81F3\u5C11\u9700\u8981\u8D77\u70B9\u3001\u7EC8\u70B9\u6216\u9014\u7ECF\u70B9",
      );
    if (rule.kind === "multicycle_path" && (!Number.isInteger(rule.value) || rule.value < 1))
      throw new Error(
        "\u591A\u5468\u671F\u8DEF\u5F84\u5FC5\u987B\u4F7F\u7528\u6B63\u6574\u6570\u5468\u671F",
      );
  }
  for (const key of ["source_files", "include_directories", "defines", "link_libraries"])
    c[key] = c[key].map((row) => row.trim()).filter(Boolean);
  c.atpg.cell_models = c.atpg.cell_models.map((row) => row.trim()).filter(Boolean);
  c.atpg.fault_models = c.atpg.fault_models.map((row) => row.trim()).filter(Boolean);
  for (const [key, n] of Object.entries({
    test_default_delay: g.test_default_delay,
    test_default_strobe: g.test_default_strobe,
  }))
    if (n !== null && n >= period)
      throw new Error(
        `${key} \u5FC5\u987B\u5C0F\u4E8E\u6709\u6548\u6D4B\u8BD5\u5468\u671F ${period}`,
      );
  const seen = /* @__PURE__ */ new Set();
  for (const row of g.scan_clocks) {
    if (seen.has(row.port))
      throw new Error(`\u91CD\u590D\u6D4B\u8BD5\u65F6\u949F\uFF1A${row.port}`);
    seen.add(row.port);
  }
  for (const e of [g.scan_clock_timing, ...g.scan_clocks.map((row) => row.timing)])
    if (e.length && e[1] >= period)
      throw new Error(
        "\u6D4B\u8BD5\u65F6\u949F\u8FB9\u6CBF\u5FC5\u987B\u5C0F\u4E8E\u6709\u6548\u6D4B\u8BD5\u5468\u671F",
      );
  if (g.protocol_mode === "custom" && !g.custom_protocol_tcl.trim())
    throw new Error("\u81EA\u5B9A\u4E49\u6D4B\u8BD5\u534F\u8BAE\u4E0D\u80FD\u4E3A\u7A7A");
  const ids = /* @__PURE__ */ new Set();
  for (const row of g.custom_fields) {
    if (ids.has(row.id))
      throw new Error(`\u91CD\u590D\u81EA\u5B9A\u4E49\u5B57\u6BB5 ID\uFF1A${row.id}`);
    ids.add(row.id);
    if (row.kind === "command" && !EXTENSION_STAGES.includes(row.stage))
      throw new Error(`\u672A\u77E5\u6269\u5C55\u9636\u6BB5\uFF1A${row.stage}`);
    if (row.kind === "append_arguments" && !ARGUMENT_TARGETS.includes(row.command))
      throw new Error(`\u672A\u77E5\u53C2\u6570\u76EE\u6807\uFF1A${row.command}`);
    if (!/^[a-zA-Z_][a-zA-Z0-9_:]*$/.test(row.command))
      throw new Error("\u81EA\u5B9A\u4E49\u547D\u4EE4\u540D\u79F0\u65E0\u6548");
    validateSingleCommand(`${row.command} ${row.arguments}`);
  }
  if (g.custom_protocol_tcl) parseTcl(g.custom_protocol_tcl);
  for (const row of c.timing.timing_exceptions) parseTcl(row.approved_sdc);
  for (const clock of c.timing.clocks)
    if (
      clock.rise >= (clock.fall ?? clock.period / 2) ||
      (clock.fall ?? clock.period / 2) >= clock.period
    )
      throw new Error(`\u65F6\u949F ${clock.name} \u8FB9\u6CBF\u65E0\u6548`);
  for (const kind of ["clocks", "generated_clocks"]) {
    const names = c.timing[kind].map((row) => row.name);
    if (new Set(names).size !== names.length) throw new Error(`\u91CD\u590D ${kind} \u540D\u79F0`);
  }
  return c;
}

// src/eda-project/metric-catalog.ts
var METRIC_CATALOG = [
  {
    id: "test_coverage",
    group: "ATPG",
    label: "\u6D4B\u8BD5\u8986\u76D6\u7387 / Test Coverage",
    unit: "%",
    operator: ">=",
    default: 99,
    definition:
      "\u6307\u5B9A\u6545\u969C\u6A21\u578B\u4E0B\uFF0C\u83B7\u5F97\u68C0\u6D4B\u8BA1\u5206\u7684\u6545\u969C\u6570 / \u5DE5\u5177\u5B9A\u4E49\u7684\u53EF\u6D4B\u6545\u969C\u6570 \xD7 100%\u3002\u53EF\u6D4B\u5206\u6BCD\u3001\u53EF\u80FD\u68C0\u6D4B\u8BA1\u5206\u548C AU \u6392\u9664\u7B56\u7565\u53D6\u51B3\u4E8E\u5DE5\u5177\u53CA\u914D\u7F6E\uFF1B\u4E0D\u80FD\u4EE3\u66FF Fault Coverage\u3002",
    evidence:
      "\u539F\u751F ATPG\uFF0F\u6545\u969C\u4EFF\u771F\u7EDF\u8BA1\uFF1B\u4FDD\u7559\u5DE5\u5177\u7248\u672C\u3001\u6545\u969C\u96C6\u3001collapsed/uncollapsed\u3001\u6392\u9664\u9879\u4E0E possible/AU credit\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "fault_coverage",
    group: "ATPG",
    label: "\u6545\u969C\u8986\u76D6\u7387 / Fault Coverage",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6545\u969C\u6A21\u578B\u4E0B\uFF0C\u83B7\u5F97\u68C0\u6D4B\u8BA1\u5206\u7684\u6545\u969C\u6570 / \u62A5\u544A\u6545\u969C\u5168\u96C6 \xD7 100%\u3002\u5168\u96C6\u5305\u542B\u4E0D\u53EF\u6D4B\u6545\u969C\uFF1B\u5DF2\u6392\u9664\u7684\u6545\u969C\u5FC5\u987B\u53E6\u884C\u8BF4\u660E\u3002\u4E0D\u662F\u7845\u7F3A\u9677\u68C0\u51FA\u7387\uFF0C\u4E5F\u4E0D\u662F RTL \u4EE3\u7801\u8986\u76D6\u7387\u3002",
    evidence:
      "\u539F\u751F fault coverage\uFF1B\u4E0D\u5F97\u4ECE test coverage\u3001EQ \u522B\u540D\u884C\u6570\u6216\u4E0D\u540C\u6A21\u578B\u767E\u5206\u6BD4\u63A8\u7B97\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "atpg_effectiveness",
    group: "ATPG",
    label: "ATPG \u6709\u6548\u6027 / ATPG Effectiveness",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u8861\u91CF ATPG \u5C06\u6545\u969C\u68C0\u6D4B\u6216\u6309\u5F53\u524D\u7EA6\u675F\u8BC1\u660E\u4E0D\u53EF\u6D4B\u7684\u5904\u7406\u80FD\u529B\u3002\u8BC1\u660E\u4E0D\u53EF\u6D4B\u53EF\u83B7\u5F97\u6709\u6548\u6027\u8BA1\u5206\uFF0C\u4F46\u4E0D\u4EE3\u8868\u88AB\u6D4B\u8BD5\u5411\u91CF\u68C0\u51FA\uFF1B\u5177\u4F53\u5206\u7C7B\u8BA1\u5206\u4EE5\u5DE5\u5177\u516C\u5F0F\u4E3A\u51C6\u3002",
    evidence:
      "\u539F\u751F effectiveness \u53CA\u6545\u969C\u5206\u7C7B\u3001\u5DE5\u5177\u7248\u672C\uFF1B\u4E0D\u5F97\u7528\u4E8E\u66FF\u4EE3\u8986\u76D6\u7387\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "critical_area_coverage",
    group: "ATPG",
    label: "\u5173\u952E\u9762\u79EF\u52A0\u6743\u8986\u76D6\u7387 / TCA Coverage",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u5728\u76F8\u540C\u7269\u7406\u7F3A\u9677\u6A21\u578B\u4E0E\u6743\u91CD\u4E0B\uFF0C\u88AB\u68C0\u51FA\u6545\u969C\u5BF9\u5E94\u7684\u5173\u952E\u9762\u79EF\u6743\u91CD / \u5168\u90E8\u76EE\u6807\u6545\u969C\u5173\u952E\u9762\u79EF\u6743\u91CD \xD7 100%\u3002\u4E0D\u662F\u6309\u6545\u969C\u6570\u91CF\u8BA1\u7B97\u7684\u8986\u76D6\u7387\u3002",
    evidence:
      "\u7248\u56FE\uFF0FUDFM \u7F3A\u9677\u6743\u91CD\u4E0E\u539F\u751F TCA \u62A5\u544A\uFF1B\u4E0D\u53EF\u4E0E\u666E\u901A\u8986\u76D6\u7387\u6DF7\u7528\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "lbist_fault_coverage",
    group: "ATPG",
    label: "LBIST \u6545\u969C\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6545\u969C\u6A21\u578B\u3001PRPG \u79CD\u5B50\u3001\u5B9E\u9645\u81EA\u6D4B\u5468\u671F\u548C MISR\uFF0FX \u5904\u7406\u7B56\u7565\u4E0B\u7684\u6545\u969C\u4EFF\u771F\u8986\u76D6\u7387\uFF1B\u786E\u5B9A\u6027 ATPG \u7684\u8986\u76D6\u7387\u4E0D\u80FD\u66FF\u4EE3\u3002",
    evidence:
      "LBIST fault simulation \u62A5\u544A\u3001\u79CD\u5B50\uFF0F\u5468\u671F\uFF0F\u7B7E\u540D\u914D\u7F6E\uFF1B\u522B\u540D\u98CE\u9669\u9700\u5355\u72EC\u8BC4\u4F30\u3002",
    modelKind: "logic",
    feature: "lbist",
    signed: false,
  },
  {
    id: "lbist_test_coverage",
    group: "ATPG",
    label: "LBIST \u6D4B\u8BD5\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A LBIST \u914D\u7F6E\u4E0B\uFF0C\u68C0\u6D4B\u8BA1\u5206 / \u5DE5\u5177\u5B9A\u4E49\u7684\u53EF\u6D4B\u6545\u969C\u6570 \xD7 100%\u3002\u4E0E LBIST fault coverage\u3001\u786E\u5B9A\u6027 ATPG test coverage \u5747\u72EC\u7ACB\u3002",
    evidence:
      "LBIST \u6545\u969C\u4EFF\u771F\u3001\u53EF\u6D4B\u6545\u969C\u96C6\u3001\u68C0\u6D4B\u8BA1\u5206\u53CA\u79CD\u5B50\uFF0F\u5468\u671F\u914D\u7F6E\u3002",
    modelKind: "logic",
    feature: "lbist",
    signed: false,
  },
  {
    id: "undetected_faults",
    group: "ATPG",
    label: "\u672A\u68C0\u6D4B\u6545\u969C\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u540C\u4E00\u6A21\u578B\u4E0E\u6545\u969C\u96C6\u5185\uFF0C\u539F\u751F\u672A\u68C0\u6D4B\u7C7B\u7684\u6545\u969C\u6570\u3002\u5FC5\u987B\u58F0\u660E ND/UD/AU \u7B49\u5206\u7C7B\u8BED\u4E49\uFF1B\u5382\u5546\u540C\u540D\u7F29\u5199\u672A\u5FC5\u7B49\u4E49\uFF0C\u4E0D\u53EF\u76F4\u63A5\u76F8\u52A0\u6216\u8DE8\u6A21\u578B\u76F8\u52A0\u3002",
    evidence:
      "\u539F\u751F\u6545\u969C\u5206\u7C7B\u7EDF\u8BA1\u53CA\u5206\u7C7B\u53E3\u5F84\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "aborted_faults",
    group: "ATPG",
    label: "\u641C\u7D22\u4E2D\u6B62\u6545\u969C\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u56E0\u641C\u7D22\u8D44\u6E90\uFF0Fabort limit \u7B49\u6761\u4EF6\u7EC8\u6B62\u4E14\u5C1A\u672A\u89E3\u51B3\u7684\u6545\u969C\u6570\u3002\u4E2D\u6B62\u4E0D\u7B49\u4E8E\u903B\u8F91\u4E0D\u53EF\u6D4B\uFF1B\u4E0D\u6309 AU \u7F29\u5199\u76F4\u63A5\u731C\u6D4B\u3002",
    evidence: "\u539F\u751F abort \u5206\u7C7B\u4E0E\u8D44\u6E90\u914D\u7F6E\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "scan_cell_coverage",
    group: "Scan",
    label: "\u626B\u63CF\u5355\u5143\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u5B9E\u9645\u8FDB\u5165\u6709\u6548\u626B\u63CF\u94FE\u7684\u76EE\u6807\u65F6\u5E8F\u5355\u5143\u6570 / \u660E\u786E\u89C4\u5B9A\u7684\u76EE\u6807\u65F6\u5E8F\u5355\u5143\u6570 \xD7 100%\u3002\u5206\u6BCD\u662F\u6240\u6709\u5355\u5143\u8FD8\u662F\u53EF\u626B\u63CF\u5355\u5143\u5FC5\u987B\u6CE8\u660E\uFF1B\u6392\u9664\u7684 latch\u3001DDR\u3001\u975E\u626B\u63CF\u5355\u5143\u53E6\u5217\u3002",
    evidence:
      "\u63D2\u5165\u540E scan path\u3001\u76EE\u6807\u5355\u5143\u6E05\u5355\u4E0E\u6392\u9664\u6E05\u5355\uFF1B\u4E0D\u662F ATPG \u6545\u969C\u8986\u76D6\u7387\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "scan_chain_count",
    group: "Scan",
    label: "\u626B\u63CF\u94FE\u6570\u91CF",
    unit: "count",
    operator: "==",
    default: 1,
    definition:
      "\u6307\u5B9A\u626B\u63CF\u6A21\u5F0F\uFF0F\u5206\u533A\u4E0B\u5B9E\u9645\u53EF\u8FFD\u8E2A\u7684\u5185\u90E8\u626B\u63CF\u94FE\u6761\u6570\uFF1B\u4E0D\u7B49\u4E8E\u5916\u90E8\u538B\u7F29\u901A\u9053\u6570\u3002",
    evidence:
      "\u63D2\u5165\u540E\u626B\u63CF\u94FE\u8FFD\u8E2A\u62A5\u544A\uFF0C\u6CE8\u660E\u6A21\u5F0F\u548C\u5C42\u7EA7\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "max_scan_chain_length",
    group: "Scan",
    label: "\u6700\u5927\u626B\u63CF\u94FE\u957F\u5EA6",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6A21\u5F0F\u5185\u5404\u94FE\u79FB\u4F4D\u5355\u5143\u6570\u91CF\u7684\u6700\u5927\u503C\uFF1Blockup\u3001wrapper \u4E0E\u65C1\u8DEF\u5355\u5143\u7684\u8BA1\u6570\u89C4\u5219\u9700\u660E\u786E\u3002",
    evidence:
      "\u63D2\u5165\u540E\u9010\u94FE\u957F\u5EA6\u62A5\u544A\uFF0C\u4E0D\u80FD\u7528\u914D\u7F6E\u671F\u671B\u503C\u4EE3\u66FF\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "chain_length_imbalance",
    group: "Scan",
    label: "\u626B\u63CF\u94FE\u957F\u5EA6\u5DEE",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u540C\u4E00\u53EF\u6BD4\u8F83\u626B\u63CF\u5206\u533A\u5185\uFF0C\u6700\u957F\u94FE\u957F\u5EA6\u51CF\u6700\u77ED\u94FE\u957F\u5EA6\u3002\u4E0D\u662F\u672A\u5B9A\u4E49\u7684\u767E\u5206\u6BD4\u5747\u8861\u5EA6\u3002",
    evidence:
      "\u540C\u4E00\u6A21\u5F0F\uFF0F\u5206\u533A\u7684\u9010\u94FE\u957F\u5EA6\u62A5\u544A\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "pre_dft_drc_violations",
    group: "DRC",
    label: "\u63D2\u5165\u524D DFT DRC \u8FDD\u89C4\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u5B9E\u9645\u5B8C\u6210\u63D2\u5165\u524D DFT \u89C4\u5219\u68C0\u67E5\u540E\u62A5\u544A\u7684\u8FDD\u89C4\u5B9E\u4F8B\u6570\uFF1B\u89C4\u5219\u79CD\u7C7B\u6570\u3001\u666E\u901A warning/error \u884C\u6570\u4E0D\u662F\u8FDD\u89C4\u5B9E\u4F8B\u6570\u3002",
    evidence:
      "\u5E26 pre-DFT \u9636\u6BB5\u53CA\u68C0\u67E5\u5B8C\u6210\u8BC1\u636E\u7684\u539F\u751F\u62A5\u544A\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "post_dft_drc_violations",
    group: "DRC",
    label: "\u63D2\u5165\u540E DFT DRC \u8FDD\u89C4\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u5B9E\u9645\u5B8C\u6210\u63D2\u5165\u540E DFT \u89C4\u5219\u68C0\u67E5\u7684\u8FDD\u89C4\u5B9E\u4F8B\u6570\u3002\u4E0D\u80FD\u7528\u63D2\u5165\u524D\u68C0\u67E5\u3001\u811A\u672C\u5B58\u5728\u6216\u8FDB\u7A0B\u9000\u51FA\u7801\u4EE3\u66FF\u3002",
    evidence:
      "\u5E26 post-DFT \u9636\u6BB5\u53CA\u68C0\u67E5\u5B8C\u6210\u8BC1\u636E\u7684\u539F\u751F\u62A5\u544A\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "atpg_drc_violations",
    group: "DRC",
    label: "ATPG DRC \u8FDD\u89C4\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "ATPG \u6A21\u578B\u6784\u5EFA\u53CA\u6D4B\u8BD5\u534F\u8BAE\u68C0\u67E5\u7684\u8FDD\u89C4\u5B9E\u4F8B\u6570\uFF1B\u4E0E\u7EFC\u5408\u5DE5\u5177\u7684 pre/post-DFT DRC \u72EC\u7ACB\u9A8C\u6536\u3002",
    evidence: "ATPG \u539F\u751F DRC \u62A5\u544A\u548C\u5B8C\u6210\u72B6\u6001\u3002",
    modelKind: "",
    feature: "atpg",
    signed: false,
  },
  {
    id: "mbist_memory_coverage",
    group: "MBIST",
    label: "MBIST \u5B9E\u4F8B\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u5DF2\u8FDE\u63A5\u4E14\u9A8C\u8BC1\u53EF\u6D4B\u8BD5\u7684\u76EE\u6807 memory \u5B9E\u4F8B\u6570 / \u8BA1\u5212\u5185\u76EE\u6807 memory \u5B9E\u4F8B\u6570 \xD7 100%\u3002\u4E0D\u662F\u6309 bit \u5BB9\u91CF\u52A0\u6743\uFF0C\u4E0D\u8BC1\u660E\u7B97\u6CD5\u68C0\u51FA\u4E86\u6240\u6709\u6545\u969C\u3002",
    evidence:
      "\u76EE\u6807 memory \u6E05\u5355\u3001\u63A7\u5236\u5668\u6620\u5C04\u3001\u6D4B\u8BD5\u8BBF\u95EE\u4E0E\u9A8C\u8BC1\u62A5\u544A\u3002",
    modelKind: "",
    feature: "mbist",
    signed: false,
  },
  {
    id: "mbist_bit_coverage",
    group: "MBIST",
    label: "MBIST \u5BB9\u91CF\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u5DF2\u9A8C\u8BC1\u53EF\u6D4B\u8BD5\u7684\u76EE\u6807 memory bit \u6570 / \u76EE\u6807 memory \u603B bit \u6570 \xD7 100%\u3002\u5BB9\u91CF\u6743\u91CD\u4E0E\u5B9E\u4F8B\u8986\u76D6\u7387\u72EC\u7ACB\uFF0C\u5197\u4F59\u4F4D\uFF0FECC \u4F4D\u8BA1\u6570\u9700\u58F0\u660E\u3002",
    evidence:
      "memory \u6DF1\u5EA6\u3001\u4F4D\u5BBD\u3001\u8986\u76D6\u8303\u56F4\u4E0E\u96C6\u6210\u9A8C\u8BC1\u62A5\u544A\u3002",
    modelKind: "",
    feature: "mbist",
    signed: false,
  },
  {
    id: "mbist_fault_coverage",
    group: "MBIST",
    label: "MBIST \u6545\u969C\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A memory \u6545\u969C\u6A21\u578B\u3001\u8BFB\u5199\uFF0F\u7AEF\u53E3\uFF0F\u65F6\u5E8F\u6761\u4EF6\u4E0B\uFF0C\u7B97\u6CD5\u5B9E\u9645\u68C0\u6D4B\u7684\u6CE8\u5165\u6545\u969C\u6570 / \u76EE\u6807\u6CE8\u5165\u6545\u969C\u6570 \xD7 100%\u3002March \u7B97\u6CD5\u540D\u79F0\u672C\u8EAB\u4E0D\u662F\u8986\u76D6\u7387\u5B9E\u6D4B\u8BC1\u636E\u3002",
    evidence:
      "\u5206\u6545\u969C\u6A21\u578B\u7684\u6545\u969C\u6CE8\u5165\uFF0F\u4EFF\u771F\u6216\u7ECF\u786E\u8BA4\u7684\u7B97\u6CD5\u9A8C\u8BC1\u62A5\u544A\uFF1BSAF\u3001TF\u3001AF\u3001CF\u3001retention \u7B49\u5206\u522B\u5904\u7406\u3002",
    modelKind: "memory",
    feature: "mbist",
    signed: false,
  },
  {
    id: "bisr_repair_success",
    group: "MBIST",
    label: "BISR \u4FEE\u590D\u9A8C\u8BC1\u6210\u529F\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "\u58F0\u660E\u7684\u6545\u969C\u6CE8\u5165\u6837\u672C\u96C6\u5408\u5185\uFF0C\u5B8C\u6210\u4FEE\u590D\u5E76\u901A\u8FC7\u590D\u6D4B\u7684\u6837\u672C\u6570 / \u5C1D\u8BD5\u4FEE\u590D\u6837\u672C\u6570 \xD7 100%\u3002\u9700\u533A\u5206\u4E0D\u53EF\u4FEE\u590D\u6837\u672C\uFF0C\u4E0D\u7B49\u4E8E\u91CF\u4EA7\u826F\u7387\u3002",
    evidence:
      "\u5197\u4F59\u8D44\u6E90\u914D\u7F6E\u3001\u6CE8\u5165\u96C6\u5408\u3001\u4FEE\u590D\u4FE1\u606F\u4E0E\u4FEE\u590D\u540E\u590D\u6D4B\u62A5\u544A\u3002",
    modelKind: "",
    feature: "bist_repair",
    signed: false,
  },
  {
    id: "mbist_test_time",
    group: "MBIST",
    label: "MBIST \u6D4B\u8BD5\u65BD\u52A0\u65F6\u95F4",
    unit: "s",
    operator: "<=",
    default: 0,
    definition:
      "\u58F0\u660E\u7684 memory \u96C6\u5408\u3001\u7B97\u6CD5\u3001\u65F6\u949F\u3001\u5206\u7EC4\u4E0E\u5E76\u884C\u8C03\u5EA6\u4E0B\u5B8C\u6210\u5168\u90E8\u6D4B\u8BD5\u6240\u9700\u65F6\u95F4\uFF0C\u542B\u58F0\u660E\u7684\u8BBF\u95EE\u4E0E\u7B49\u5F85\u5F00\u9500\uFF1B\u4E0D\u80FD\u76F4\u63A5\u628A\u5E76\u884C\u63A7\u5236\u5668\u65F6\u95F4\u76F8\u52A0\u3002",
    evidence:
      "memory \u8C03\u5EA6\u3001\u9891\u7387\u3001\u7B97\u6CD5\u5468\u671F\u6570\u53CA\u5B8C\u6574\u6D4B\u8BD5\u5B8C\u6210\u8BB0\u5F55\u3002",
    modelKind: "",
    feature: "mbist",
    signed: false,
  },
  {
    id: "structural_compression_ratio",
    group: "Compression",
    label: "\u7ED3\u6784\u94FE\uFF0F\u901A\u9053\u6BD4",
    unit: "ratio",
    operator: ">=",
    default: 0,
    definition:
      "\u540C\u4E00\u538B\u7F29\u914D\u7F6E\u4E0B\u5185\u90E8\u626B\u63CF\u94FE\u6570 / \u5916\u90E8\u626B\u63CF\u8F93\u5165\u901A\u9053\u6570\u3002\u8F93\u5165\u4E0E\u8F93\u51FA\u901A\u9053\u53E3\u5F84\u987B\u660E\u786E\uFF1B\u4E0D\u80FD\u636E\u6B64\u5BA3\u79F0\u6D4B\u8BD5\u6570\u636E\u6216\u65F6\u95F4\u540C\u6BD4\u4F8B\u7F29\u51CF\u3002",
    evidence:
      "\u5B9E\u9645\u538B\u7F29\u67B6\u6784\u62A5\u544A\u4E0E\u901A\u9053\u5B9A\u4E49\u3002",
    modelKind: "",
    feature: "compression",
    signed: false,
  },
  {
    id: "test_data_compression_ratio",
    group: "Compression",
    label: "\u6D4B\u8BD5\u6570\u636E\u538B\u7F29\u6BD4",
    unit: "ratio",
    operator: ">=",
    default: 0,
    definition:
      "\u76F8\u540C\u8BBE\u8BA1\u3001\u6545\u969C\u6A21\u578B\u3001\u8986\u76D6\u7387\u548C\u8F93\u51FA\u683C\u5F0F\u4E0B\uFF0C\u672A\u538B\u7F29\u57FA\u51C6\u6570\u636E\u91CF / \u538B\u7F29\u540E\u6570\u636E\u91CF\uFF1B\u8F93\u5165\uFF0F\u54CD\u5E94\uFF0Fmask \u7B49\u8BA1\u6570\u8303\u56F4\u4FDD\u6301\u4E00\u81F4\u3002",
    evidence:
      "\u53EF\u6BD4\u8F83\u7684\u57FA\u51C6\u4E0E\u538B\u7F29\u540E\u5B9E\u9645 pattern \u6570\u636E\u91CF\u3002",
    modelKind: "logic",
    feature: "compression",
    signed: false,
  },
  {
    id: "test_time_reduction",
    group: "Compression",
    label: "\u6D4B\u8BD5\u65F6\u95F4\u7F29\u51CF\u7387",
    unit: "%",
    operator: ">=",
    default: 0,
    definition:
      "(\u57FA\u51C6\u6D4B\u8BD5\u65F6\u95F4 - \u4F18\u5316\u540E\u6D4B\u8BD5\u65F6\u95F4) / \u57FA\u51C6\u6D4B\u8BD5\u65F6\u95F4 \xD7 100%\u3002\u987B\u4F7F\u7528\u76F8\u540C\u6545\u969C\u8D28\u91CF\u76EE\u6807\u4E0E ATE \u6761\u4EF6\uFF0C\u5305\u542B\u58F0\u660E\u7684\u88C5\u8F7D\u3001\u6355\u83B7\u53CA\u8BBF\u95EE\u5F00\u9500\u3002",
    evidence:
      "\u6210\u5BF9\u53EF\u6BD4\u7684\u6D4B\u8BD5\u5468\u671F\uFF0F\u9891\u7387\uFF0F\u8C03\u5EA6\u6216 ATE \u65F6\u95F4\u62A5\u544A\u3002",
    modelKind: "logic",
    feature: "compression",
    signed: true,
  },
  {
    id: "test_patterns",
    group: "Cost",
    label: "ATPG \u6D4B\u8BD5\u5411\u91CF\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6545\u969C\u6A21\u578B\u4E0E pattern \u96C6\u7684\u5B9E\u9645\u6D4B\u8BD5\u5411\u91CF\u6570\u91CF\u3002\u751F\u6210\u3001\u4EFF\u771F\u3001\u8F93\u51FA\uFF0Ftester pattern \u8BA1\u6570\u53EF\u80FD\u4E0D\u540C\uFF0C\u4E0D\u80FD\u9ED8\u8BA4\u7B49\u540C\u3002",
    evidence:
      "\u539F\u751F test/internal pattern \u7EDF\u8BA1\u53CA\u8F93\u51FA\u5411\u91CF\u6E05\u5355\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "test_data_bits",
    group: "Cost",
    label: "\u6D4B\u8BD5\u6570\u636E\u91CF",
    unit: "bit",
    operator: "<=",
    default: 0,
    definition:
      "\u58F0\u660E\u7684\u5B9E\u9645 tester \u6570\u636E\u96C6\u5408 bit \u603B\u91CF\uFF0C\u660E\u786E\u662F\u5426\u542B\u671F\u671B\u54CD\u5E94\u3001mask\u3001\u534F\u8BAE\uFF0F\u586B\u5145\u4E0E\u8BBF\u95EE\u6570\u636E\uFF1B\u4E0D\u662F\u6587\u4EF6\u5B57\u8282\u5927\u5C0F\u7684\u7B80\u5355\u7B49\u540C\u3002",
    evidence:
      "ATE\uFF0Fpattern \u7F16\u8BD1\u62A5\u544A\u4E0E\u6570\u636E\u8BA1\u6570\u89C4\u5219\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "test_application_time",
    group: "Cost",
    label: "\u6D4B\u8BD5\u65BD\u52A0\u65F6\u95F4",
    unit: "s",
    operator: "<=",
    default: 0,
    definition:
      "\u5B9E\u9645\u6D4B\u8BD5\u5E8F\u5217\u5728\u89C4\u5B9A shift/capture \u65F6\u949F\u4E0E\u8C03\u5EA6\u4E0B\u7684\u65BD\u52A0\u65F6\u95F4\uFF0C\u542B\u58F0\u660E\u7684\u521D\u59CB\u5316\u548C\u8BBF\u95EE\u5F00\u9500\uFF1B\u4E0D\u662F ATPG \u8F6F\u4EF6\u8FD0\u884C\u65F6\u95F4\u3002",
    evidence:
      "\u6D4B\u8BD5\u5468\u671F\u3001\u65F6\u949F\u3001\u8C03\u5EA6\u6216 ATE \u65F6\u95F4\u62A5\u544A\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "atpg_elapsed_time",
    group: "Cost",
    label: "ATPG \u5899\u949F\u65F6\u95F4",
    unit: "s",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u673A\u5668\uFF0F\u7EBF\u7A0B\uFF0F\u5206\u5E03\u5F0F\u914D\u7F6E\u4E0B ATPG \u7684 elapsed wall time\uFF1B\u4E0D\u80FD\u628A\u5404\u6838\u7D2F\u8BA1 CPU time \u5F53\u6210\u5899\u949F\u65F6\u95F4\u3002",
    evidence:
      "\u539F\u751F elapsed time \u6216\u53D7\u63A7\u4F5C\u4E1A\u8BA1\u65F6\uFF0C\u6CE8\u660E\u673A\u5668\u4E0E\u8D44\u6E90\u3002",
    modelKind: "logic",
    feature: "atpg",
    signed: false,
  },
  {
    id: "shift_power",
    group: "Power",
    label: "\u626B\u63CF\u79FB\u4F4D\u5CF0\u503C\u529F\u8017",
    unit: "mW",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A PVT\u3001\u7535\u538B\u3001\u79FB\u4F4D\u65F6\u949F\u3001\u6D3B\u52A8\u4E0E\u6D4B\u91CF\u7A97\u53E3\u4E0B\u7684\u5CF0\u503C shift power\uFF1B\u4E0D\u80FD\u7528\u5E73\u5747\u529F\u8017\u6216 toggle \u767E\u5206\u6BD4\u66FF\u4EE3\u3002",
    evidence:
      "\u6709\u6D3B\u52A8\u6765\u6E90\u7684\u529F\u8017\u5206\u6790\u62A5\u544A\uFF1B\u9700\u76F8\u5E94\u5DE5\u5177\u4E0E\u6A21\u578B\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "capture_power",
    group: "Power",
    label: "\u6355\u83B7\u5CF0\u503C\u529F\u8017",
    unit: "mW",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6355\u83B7\u5E8F\u5217\u3001PVT \u4E0E\u6D4B\u91CF\u7A97\u53E3\u4E0B\u7684\u5CF0\u503C capture power\uFF1B\u4E0E\u79FB\u4F4D\u529F\u8017\u72EC\u7ACB\uFF0C\u4E0D\u4ECE\u8986\u76D6\u7387\u6216\u5411\u91CF\u6570\u63A8\u7B97\u3002",
    evidence: "capture \u6D3B\u52A8\u4E0E\u529F\u8017\u5206\u6790\u62A5\u544A\u3002",
    modelKind: "",
    feature: "scan",
    signed: false,
  },
  {
    id: "total_cell_area",
    group: "PPA",
    label: "\u603B\u5355\u5143\u9762\u79EF",
    unit: "um2",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u5E93\u4E0E\u7EFC\u5408\uFF0F\u5B9E\u73B0\u9636\u6BB5\u7684 cell area \u603B\u548C\uFF1B\u4E0D\u662F die/core area\u3002\u4EC5\u5728\u5E93\u9762\u79EF\u5355\u4F4D\u786E\u8BA4\u540E\u6362\u7B97\u4E3A um\xB2\u3002",
    evidence: "\u539F\u751F area \u62A5\u544A\u3001\u5E93\u5355\u4F4D\u4E0E\u9636\u6BB5\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
  {
    id: "dft_area_overhead",
    group: "PPA",
    label: "DFT \u9762\u79EF\u5F00\u9500",
    unit: "%",
    operator: "<=",
    default: 0,
    definition:
      "(DFT \u540E cell area - \u529F\u80FD\u57FA\u51C6 cell area) / \u529F\u80FD\u57FA\u51C6 cell area \xD7 100%\u3002\u57FA\u51C6\u5FC5\u987B\u91C7\u7528\u53EF\u6BD4\u8F83\u7684\u5E93\u3001\u7EA6\u675F\u3001\u9636\u6BB5\u548C\u7EFC\u5408\u7B56\u7565\u3002",
    evidence:
      "\u6210\u5BF9\u53EF\u6BD4\u8F83\u7684\u529F\u80FD\uFF0FDFT \u9762\u79EF\u62A5\u544A\uFF1B\u57FA\u51C6\u4E3A\u96F6\u65F6\u672A\u5B9A\u4E49\u3002",
    modelKind: "",
    feature: "",
    signed: true,
  },
  {
    id: "setup_wns",
    group: "Timing",
    label: "Setup WNS",
    unit: "ns",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A\u6A21\u5F0F\uFF0Fcorner\uFF0Fpath group \u4E0B\u5DE5\u5177\u62A5\u544A\u7684\u6700\u5DEE setup \u88D5\u91CF\uFF1B\u90E8\u5206\u5DE5\u5177\u5C06\u65E0\u8FDD\u89C4 WNS \u622A\u4E3A 0\uFF0C\u53E6\u4E00\u4E9B\u4FDD\u7559\u6B63\u503C\u3002\u5FC5\u987B\u4FDD\u7559\u539F\u751F\u5B9A\u4E49\uFF0C\u4E0D\u6DF7\u5165 hold \u5E45\u503C\u3002",
    evidence:
      "setup \u65F6\u5E8F\u62A5\u544A\u53CA\u5355\u4F4D\u3001mode\u3001corner\u3001\u7EA6\u675F\uFF1BDC \u9884\u4F30\u4E0D\u662F\u5E03\u5C40\u540E STA \u7B7E\u6838\u3002",
    modelKind: "",
    feature: "sta",
    signed: true,
  },
  {
    id: "setup_tns",
    group: "Timing",
    label: "Setup TNS",
    unit: "ns",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A\u573A\u666F\u4E2D\u6309\u5DE5\u5177 endpoint \u8BA1\u6570\u89C4\u5219\u7D2F\u52A0\u7684 setup \u8D1F\u88D5\u91CF\uFF1B\u65E0\u8FDD\u89C4\u65F6\u4E3A 0\u3002\u4E0D\u5F97\u8DE8\u89D2\u6216\u8DE8\u5DE5\u5177\u91CD\u590D\u8BA1\u6570\u76F8\u52A0\u3002",
    evidence: "setup QoR\uFF0FSTA \u62A5\u544A\u4E0E\u573A\u666F\u3002",
    modelKind: "",
    feature: "sta",
    signed: true,
  },
  {
    id: "hold_worst_slack",
    group: "Timing",
    label: "Hold \u6700\u5DEE\u88D5\u91CF",
    unit: "ns",
    operator: ">=",
    default: 0,
    definition:
      "\u6307\u5B9A\u573A\u666F\u6700\u5DEE hold slack\uFF0C\u8D1F\u503C\u8868\u793A\u8FDD\u89C4\u3002\u67D0\u4E9B DC QoR \u7684 Hold WNS \u4E3A\u6B63\u8FDD\u89C4\u5E45\u503C\uFF0C\u4E0D\u80FD\u76F4\u63A5\u5F53\u4F5C\u5E26\u7B26\u53F7\u88D5\u91CF\u3002",
    evidence:
      "\u5E26\u7B26\u53F7 hold slack \u6216\u660E\u786E\u6709\u7B26\u53F7\u7684 Worst Hold Violation \u4E0E\u5355\u4F4D\u3002",
    modelKind: "",
    feature: "sta",
    signed: true,
  },
  {
    id: "unconstrained_endpoints",
    group: "Timing",
    label: "\u672A\u7EA6\u675F\u65F6\u5E8F\u7AEF\u70B9\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u76EE\u6807\u65F6\u5E8F\u573A\u666F\u4E2D\u672A\u53D7\u5230\u6709\u6548\u65F6\u5E8F\u7EA6\u675F\u7684 endpoint \u6570\u91CF\uFF1B\u8DEF\u5F84\u88AB false_path \u6392\u9664\u4E0D\u81EA\u52A8\u8BC1\u660E\u5176\u5408\u7406\u3002",
    evidence:
      "check_timing\uFF0Fanalysis coverage \u53CA\u7EA6\u675F\u5BA1\u6838\u62A5\u544A\u3002",
    modelKind: "",
    feature: "sta",
    signed: false,
  },
  {
    id: "pattern_simulation_mismatches",
    group: "Validation",
    label: "\u6D4B\u8BD5\u5411\u91CF\u4EFF\u771F\u5931\u914D\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u58F0\u660E\u7684\u4E32\u884C\uFF0F\u5E76\u884C\u3001\u95E8\u7EA7\uFF0FSDF \u573A\u666F\u4E0E\u5411\u91CF\u8303\u56F4\u4E2D\uFF0C\u5B9E\u9645\u6BD4\u8F83\u5F97\u5230\u7684\u54CD\u5E94\u5931\u914D\u6570\uFF1B\u672A\u6267\u884C\u4EFF\u771F\u4E0D\u662F 0\u3002",
    evidence:
      "\u4EFF\u771F\u5B8C\u6210\u3001\u5B9E\u9645\u5411\u91CF\u8303\u56F4\u3001testbench \u4E0E mismatch \u7EDF\u8BA1\u3002",
    modelKind: "",
    feature: "atpg",
    signed: false,
  },
  {
    id: "equivalence_failures",
    group: "Validation",
    label: "\u529F\u80FD\u7B49\u4EF7\u6027\u5931\u8D25\u70B9\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "DFT \u5173\u95ED\u7684\u529F\u80FD\u6A21\u5F0F\u4E0B\uFF0C\u7B49\u4EF7\u6027\u68C0\u67E5\u7684\u5931\u8D25 compare points \u6570\u3002\u672A\u8BC1\u660E\uFF0F\u4E2D\u6B62\u7684\u70B9\u5FC5\u987B\u53E6\u62A5\uFF0C\u4E0D\u80FD\u56E0\u5931\u8D25\u70B9\u4E3A\u96F6\u5C31\u5BA3\u79F0\u8BC1\u660E\u5B8C\u6210\u3002",
    evidence:
      "\u7B49\u4EF7\u6027\u5DE5\u5177\u5B8C\u6574 proven\uFF0Ffailed\uFF0Funproven \u7ED3\u679C\u53CA\u6A21\u5F0F\u7EA6\u675F\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
  {
    id: "ijtag_access_failures",
    group: "Validation",
    label: "IJTAG \u8BBF\u95EE\u9A8C\u8BC1\u5931\u8D25\u6570",
    unit: "count",
    operator: "<=",
    default: 0,
    definition:
      "\u58F0\u660E\u7684 instrument \u96C6\u5408\u3001ICL \u8FDE\u901A\u6027\uFF0FPDL retargeting \u4E0E\u8BBF\u95EE\u4EFF\u771F\u8303\u56F4\u5185\u7684\u5931\u8D25\u6570\uFF1B\u751F\u6210 ICL/PDL \u6587\u4EF6\u4E0D\u4EE3\u8868\u8BBF\u95EE\u6210\u529F\u3002",
    evidence:
      "\u5B9E\u9645 ICL\uFF0FPDL \u68C0\u67E5\u548C\u8BBF\u95EE\u9A8C\u8BC1\u5B8C\u6210\u62A5\u544A\u3002",
    modelKind: "",
    feature: "ijtag",
    signed: false,
  },
  {
    id: "test_escape_dppm",
    group: "Validation",
    label: "\u6D4B\u8BD5\u9003\u9038 DPPM",
    unit: "DPPM",
    operator: "<=",
    default: 0,
    definition:
      "\u660E\u786E\u751F\u4EA7\u603B\u4F53\u3001\u68C0\u6D4B\u65B9\u6CD5\u4E0E\u7EDF\u8BA1\u7A97\u53E3\u5185\uFF0C\u6D4B\u8BD5\u653E\u884C\u540E\u786E\u8BA4\u4ECD\u6709\u7F3A\u9677\u7684\u5668\u4EF6\u6570 / \u653E\u884C\u5668\u4EF6\u6570 \xD7 10\u2076\u3002\u4E0D\u662F (1 - fault coverage) \xD7 10\u2076\uFF0C\u4E5F\u4E0D\u662F\u529F\u80FD\u5B89\u5168\u8BCA\u65AD\u8986\u76D6\u7387\u3002",
    evidence:
      "\u91CF\u4EA7\uFF0F\u8D28\u91CF\u8FFD\u6EAF\u6570\u636E\u3001\u6837\u672C\u603B\u4F53\u4E0E\u7F6E\u4FE1\u5EA6\uFF1BATPG \u62A5\u544A\u4E0D\u80FD\u8BC1\u660E\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
  {
    id: "functional_coverage",
    group: "Validation",
    label: "\u529F\u80FD\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 100,
    definition:
      "\u6307\u5B9A\u573A\u666F\u548C\u8303\u56F4\u7684\u539F\u751F\u5DE5\u5177\u89C2\u6D4B\u503C\u3002",
    evidence:
      "\u5B9E\u9645\u6267\u884C\u5B8C\u6210\u7684\u62A5\u544A\u4E0E\u573A\u666F\u914D\u7F6E\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
  {
    id: "code_coverage",
    group: "Validation",
    label: "\u4EE3\u7801\u8986\u76D6\u7387",
    unit: "%",
    operator: ">=",
    default: 95,
    definition:
      "\u6307\u5B9A\u573A\u666F\u548C\u8303\u56F4\u7684\u539F\u751F\u5DE5\u5177\u89C2\u6D4B\u503C\u3002",
    evidence:
      "\u5B9E\u9645\u6267\u884C\u5B8C\u6210\u7684\u62A5\u544A\u4E0E\u573A\u666F\u914D\u7F6E\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
  {
    id: "total_power",
    group: "Power",
    label: "\u603B\u529F\u8017",
    unit: "mW",
    operator: "<=",
    default: 0,
    definition:
      "\u6307\u5B9A\u573A\u666F\u548C\u8303\u56F4\u7684\u539F\u751F\u5DE5\u5177\u89C2\u6D4B\u503C\u3002",
    evidence:
      "\u5B9E\u9645\u6267\u884C\u5B8C\u6210\u7684\u62A5\u544A\u4E0E\u573A\u666F\u914D\u7F6E\u3002",
    modelKind: "",
    feature: "",
    signed: false,
  },
];
var FAULT_MODELS = [
  {
    id: "stuck_at",
    label:
      "\u5355\u56FA\u5B9A\u6545\u969C\uFF1A\u76EE\u6807\u903B\u8F91\u8282\u70B9\u56FA\u5B9A\u4E3A 0 \u6216 1\u3002",
  },
  {
    id: "transition",
    label:
      "\u8F6C\u6362\u5EF6\u8FDF\u6545\u969C\uFF1A\u8282\u70B9\u6162\u4E0A\u5347\uFF0F\u6162\u4E0B\u964D\uFF1B\u9700\u8981 launch/capture \u65F6\u5E8F\u53CA LOC/LOS \u53E3\u5F84\u3002",
  },
  {
    id: "cell_aware_static",
    label:
      "\u5E93\u5355\u5143\u5185\u90E8\u7269\u7406\u7F3A\u9677\u7684\u9759\u6001\u6A21\u578B\uFF1B\u9700\u8981\u7ECF\u8868\u5F81\u7684\u5355\u5143\u7F3A\u9677\u5E93\u3002",
  },
  {
    id: "cell_aware_dynamic",
    label:
      "\u5E93\u5355\u5143\u5185\u90E8\u52A8\u6001\u7F3A\u9677\u6A21\u578B\uFF1B\u9700\u8981\u76F8\u5E94\u591A\u5468\u671F\u8868\u5F81\u4E0E\u6D4B\u8BD5\u6761\u4EF6\u3002",
  },
  {
    id: "bridging_static",
    label:
      "\u4E92\u8FDE\u6865\u63A5\u7684\u9759\u6001\u6545\u969C\u6A21\u578B\uFF1B\u7535\u6C14\u884C\u4E3A\u3001\u5019\u9009\u6865\u63A5\u96C6\u5408\u548C\u6743\u91CD\u5FC5\u987B\u58F0\u660E\u3002",
  },
  {
    id: "bridging_dynamic",
    label:
      "\u4E92\u8FDE\u6865\u63A5\u7684\u52A8\u6001\u6545\u969C\u6A21\u578B\uFF1B\u6FC0\u52B1\u5E8F\u5217\u4E0E\u65F6\u5E8F\u6761\u4EF6\u72EC\u7ACB\u5B9A\u4E49\u3002",
  },
  {
    id: "path_delay",
    label:
      "\u6307\u5B9A\u8DEF\u5F84\u7684\u5206\u5E03\u5F0F\u5EF6\u8FDF\u6545\u969C\uFF1B\u8DEF\u5F84\u96C6\u5408\u3001\u7A33\u5065\uFF0F\u975E\u7A33\u5065\u68C0\u6D4B\u6761\u4EF6\u5FC5\u987B\u660E\u786E\u3002",
  },
  {
    id: "small_delay",
    label:
      "\u5C0F\u5EF6\u8FDF\u7F3A\u9677\u6A21\u578B\uFF1B\u4F9D\u8D56\u8DEF\u5F84 slack\uFF0F\u65F6\u5E8F\u611F\u77E5\u6761\u4EF6\uFF0C\u4E0D\u7B49\u540C\u4E8E\u666E\u901A transition\u3002",
  },
  {
    id: "hold_time",
    label:
      "\u9488\u5BF9\u77ED\u8DEF\u5F84\uFF0F\u4FDD\u6301\u65F6\u95F4\u7684\u7F3A\u9677\u6D4B\u8BD5\u6A21\u578B\uFF1B\u4E0D\u7B49\u540C\u4E8E STA hold \u8FDD\u89C4\u7EDF\u8BA1\u3002",
  },
  {
    id: "iddq",
    label:
      "\u57FA\u4E8E\u9759\u6001\u7535\u6E90\u7535\u6D41\u5F02\u5E38\u7684\u6D4B\u8BD5\u6A21\u578B\uFF1B\u9700\u8981\u9759\u6001\u6761\u4EF6\u3001\u7535\u6D41\u9608\u503C\u4E0E\u5BF9\u5E94\u6A21\u578B\u3002",
  },
  {
    id: "memory_stuck_at",
    label:
      "Memory SAF\uFF1A\u5B58\u50A8\u5355\u5143\u56FA\u5B9A\u4E3A 0 \u6216 1\uFF1B\u4E0E\u903B\u8F91 ATPG stuck-at \u5206\u5F00\u3002",
  },
  {
    id: "memory_transition",
    label:
      "Memory TF\uFF1A\u5B58\u50A8\u5355\u5143\u4E0D\u80FD\u5B8C\u6210\u7279\u5B9A 0\u21921\uFF0F1\u21920 \u8F6C\u6362\u3002",
  },
  {
    id: "address_decoder",
    label:
      "Memory AF\uFF1A\u5730\u5740\u8BD1\u7801\uFF0F\u9009\u62E9\u5F02\u5E38\uFF1B\u6545\u969C\u5B50\u7C7B\u4E0E\u8BFB\u5199\u64CD\u4F5C\u6761\u4EF6\u9700\u660E\u786E\u3002",
  },
  {
    id: "coupling",
    label:
      "Memory CF\uFF1Aaggressor \u5355\u5143\u7684\u72B6\u6001\u6216\u64CD\u4F5C\u5F71\u54CD victim\uFF1B\u9700\u58F0\u660E inversion/idempotent/state \u7B49\u5177\u4F53\u5B50\u7C7B\u3002",
  },
  {
    id: "neighborhood_pattern",
    label:
      "Memory NPSF\uFF1A\u90BB\u57DF\u6570\u636E\u56FE\u6837\u654F\u611F\u6545\u969C\uFF1B\u9700\u58F0\u660E\u90BB\u57DF\u4E0E\u56FE\u6837\u6A21\u578B\u3002",
  },
  {
    id: "retention",
    label:
      "\u6570\u636E\u4FDD\u6301\u6545\u969C\uFF1A\u5728\u89C4\u5B9A\u7B49\u5F85\u65F6\u95F4\u3001PVT \u548C\u521D\u59CB\u56FE\u6837\u4E0B\u4E0D\u80FD\u4FDD\u6301\u6570\u636E\u3002",
  },
  {
    id: "read_disturb",
    label:
      "\u8BFB\u6270\u6545\u969C\uFF1A\u8BFB\u64CD\u4F5C\u6539\u53D8\u6570\u636E\u6216\u4EA7\u751F\u9519\u8BEF\u8BFB\u51FA\uFF1B\u9700\u58F0\u660E\u5177\u4F53\u6545\u969C\u539F\u8BED\u53CA\u64CD\u4F5C\u5E8F\u5217\u3002",
  },
];

// src/eda-project/project-types.ts
var EDA_STAGES = [
  .../* @__PURE__ */ new Set([
    "synthesis",
    "constraints",
    "dft",
    "timing",
    "pnr",
    "verification",
    "custom",
    ...EXTENSION_STAGES,
  ]),
];
var EDA_KINDS = ["tcl", "sdc", "do", "sh"];
function newEdaId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function defaultEdaProject(workspace) {
  const now = /* @__PURE__ */ new Date().toISOString();
  return {
    schemaVersion: 1,
    id: newEdaId("eda-project"),
    name: workspace.split(/[\\/]/).filter(Boolean).at(-1) ?? "EDA Project",
    workspace,
    root: workspace,
    rtlRoot: workspace,
    description: "",
    kind: "digital-ic",
    goal: "",
    notes: "",
    relatedDocuments: [],
    examples: [],
    archived: false,
    createdAt: now,
    revision: 0,
    toolbox: defaultToolbox(),
    technology: "",
    targetLibraries: [],
    design: { top: "top", clock: "clk", periodNs: 10 },
    targets: [
      {
        id: newEdaId("target"),
        metric: "setup_wns",
        operator: ">=",
        threshold: 0,
        unit: "ns",
        enabled: true,
      },
      {
        id: newEdaId("target"),
        metric: "total_cell_area",
        operator: "<=",
        threshold: 0,
        unit: "um2",
        enabled: false,
      },
      {
        id: newEdaId("target"),
        metric: "test_coverage",
        operator: ">=",
        threshold: 0,
        unit: "%",
        enabled: false,
      },
      {
        id: newEdaId("target"),
        metric: "functional_coverage",
        operator: ">=",
        threshold: 100,
        unit: "%",
        enabled: true,
      },
      {
        id: newEdaId("target"),
        metric: "total_power",
        operator: "<=",
        threshold: 0,
        unit: "mW",
        enabled: false,
      },
    ],
    scripts: [],
    workflow: { taskGoals: [] },
    updatedAt: now,
  };
}

// src/eda-project/project-store.ts
var EdaProjectStore = class _EdaProjectStore {
  file;
  constructor(dataDir) {
    this.file = path.join(dataDir, "eda-projects.json");
  }
  async load() {
    try {
      const value = JSON.parse(await readFile2(this.file, "utf8"));
      if (![1, 2].includes(value.schemaVersion) || !Array.isArray(value.projects))
        throw new Error(
          "EDA \u9879\u76EE\u5B58\u50A8\u683C\u5F0F\u65E0\u6548\uFF1B\u539F\u6587\u4EF6\u672A\u88AB\u8986\u76D6\u3002",
        );
      return {
        schemaVersion: 2,
        projects: value.projects.map(normalizeProject),
        bindings: value.bindings ?? {},
        ignoredWorkspaces: value.ignoredWorkspaces ?? [],
      };
    } catch (error62) {
      if (error62.code !== "ENOENT") throw error62;
      return { schemaVersion: 2, projects: [], bindings: {}, ignoredWorkspaces: [] };
    }
  }
  async transaction(fn) {
    await mkdir2(path.dirname(this.file), { recursive: true });
    return withFileLock(this.file, async () => {
      const doc = await this.load(),
        result = await fn(doc);
      await writeFileAtomic(this.file, JSON.stringify(doc, null, 2), { mode: 384 });
      return structuredClone(result);
    });
  }
  static canonicalWorkspace(value) {
    return path.resolve(String(value ?? "").trim() || process.cwd());
  }
  find(doc, key) {
    const byId = doc.projects.find((row) => row.id === key);
    if (byId) return byId;
    const matches = doc.projects.filter(
      (row) => row.workspace === _EdaProjectStore.canonicalWorkspace(key),
    );
    if (matches.length > 1)
      throw new Error(
        "EDA_PROJECT_AMBIGUOUS: \u6B64\u5DE5\u4F5C\u533A\u5173\u8054\u591A\u4E2A\u9879\u76EE\uFF0C\u8BF7\u6307\u5B9A projectId\u3002",
      );
    return matches[0];
  }
  async list() {
    return (await this.load()).projects;
  }
  async byId(id) {
    const row = (await this.load()).projects.find((row2) => row2.id === id);
    if (!row) throw new Error(`EDA_PROJECT_NOT_FOUND: ${id}`);
    return row;
  }
  async get(key) {
    const found = this.find(await this.load(), key);
    if (found) return found;
    if (key && !path.isAbsolute(key)) throw new Error(`EDA_PROJECT_NOT_FOUND: ${key}`);
    return this.transaction((doc) => {
      const existing = this.find(doc, key);
      if (existing) return existing;
      const created = defaultEdaProject(_EdaProjectStore.canonicalWorkspace(key));
      doc.projects.push(created);
      return created;
    });
  }
  async create(input2, seed) {
    if (!input2.name?.trim()) throw new Error("\u9879\u76EE\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
    if (!path.isAbsolute(input2.root))
      throw new Error(
        "\u9879\u76EE\u6E90\u7801\u8DEF\u5F84\u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84",
      );
    const root = await realpath(input2.root);
    if (!(await stat(root)).isDirectory())
      throw new Error("\u9879\u76EE\u6E90\u7801\u8DEF\u5F84\u5FC5\u987B\u662F\u76EE\u5F55");
    const id = newEdaId("eda-project"),
      workspace = input2.workspace?.trim() || path.join(root, "work", id);
    if (!path.isAbsolute(workspace))
      throw new Error(
        "\u9879\u76EE\u5DE5\u4F5C\u76EE\u5F55\u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84",
      );
    await mkdir2(workspace, { recursive: true });
    const now = /* @__PURE__ */ new Date().toISOString();
    const project = normalizeProject({
      ...(seed ?? defaultEdaProject(workspace)),
      ...input2,
      root,
      workspace: await realpath(workspace),
      rtlRoot: input2.rtlRoot || root,
      name: input2.name.trim(),
      id,
      revision: 1,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });
    return this.transaction((doc) => {
      doc.projects.push(project);
      return project;
    });
  }
  async save(input2) {
    return this.transaction((doc) => {
      const existing =
        doc.projects.find((row) => row.id === input2.id) ?? this.find(doc, input2.workspace);
      if (existing && input2.revision !== undefined && input2.revision !== existing.revision)
        throw new Error(
          "EDA_PROJECT_CONFLICT: \u914D\u7F6E\u5DF2\u88AB\u5176\u4ED6\u7F16\u8F91\u5668\u6216 Agent \u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u540E\u4FEE\u6539\u3002",
        );
      const value = normalizeProject({
        ...input2,
        revision: (existing?.revision ?? 0) + 1,
        updatedAt: /* @__PURE__ */ new Date().toISOString(),
      });
      if (existing) doc.projects[doc.projects.indexOf(existing)] = value;
      else doc.projects.push(value);
      return value;
    });
  }
  async update(key, fn) {
    await this.get(key);
    return this.transaction((doc) => {
      const project = this.find(doc, key);
      fn(project);
      const value = normalizeProject({
        ...project,
        revision: project.revision + 1,
        updatedAt: /* @__PURE__ */ new Date().toISOString(),
      });
      doc.projects[doc.projects.indexOf(project)] = value;
      return value;
    });
  }
  async remove(id) {
    return this.transaction((doc) => {
      const at = doc.projects.findIndex((row) => row.id === id);
      if (at < 0) return { deleted: false };
      doc.ignoredWorkspaces.push(doc.projects[at].workspace);
      doc.projects.splice(at, 1);
      return { deleted: true };
    });
  }
  async bootstrap(workspace) {
    return this.transaction((doc) => {
      if (!doc.projects.length && !doc.ignoredWorkspaces.includes(workspace))
        doc.projects.push(defaultEdaProject(workspace));
      return doc.projects;
    });
  }
  async bind(sessionId, projectId) {
    await this.byId(projectId);
    await this.transaction((doc) => {
      doc.bindings[sessionId] = projectId;
    });
  }
  async binding(sessionId) {
    return (await this.load()).bindings[sessionId];
  }
  async boundSessions(projectId) {
    return Object.entries((await this.load()).bindings)
      .filter(([, id]) => id === projectId)
      .map(([id]) => id);
  }
  async upsertScript(key, input2) {
    const id = input2.id || newEdaId("eda-script");
    const project = await this.update(key, (project2) => {
      const existing = project2.scripts.find((row) => row.id === id),
        now = /* @__PURE__ */ new Date().toISOString();
      const script = normalizeScript({
        ...existing,
        ...input2,
        id,
        enabled: input2.enabled ?? existing?.enabled ?? true,
        sortOrder: input2.sortOrder ?? existing?.sortOrder ?? project2.scripts.length,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      if (existing) project2.scripts[project2.scripts.indexOf(existing)] = script;
      else project2.scripts.push(script);
    });
    return { project, script: project.scripts.find((row) => row.id === id) };
  }
  async removeScript(key, id) {
    return this.update(key, (project) => {
      project.scripts = project.scripts
        .filter((row) => row.id !== id)
        .map((row, i) => ({ ...row, sortOrder: i }));
    });
  }
  async reorderScripts(key, ids) {
    return this.update(key, (project) => {
      if (
        new Set(ids).size !== ids.length ||
        ids.length !== project.scripts.length ||
        ids.some((id) => !project.scripts.some((row) => row.id === id))
      )
        throw new Error(
          "scriptIds \u5FC5\u987B\u5B8C\u6574\u4E14\u552F\u4E00\u5730\u5305\u542B\u5F53\u524D\u9879\u76EE\u7684\u6240\u6709\u811A\u672C",
        );
      project.scripts = ids.map((id, index) => ({
        ...project.scripts.find((row) => row.id === id),
        sortOrder: index,
      }));
    });
  }
};
function normalizeProject(value) {
  const workspace = EdaProjectStore.canonicalWorkspace(value.workspace),
    base = defaultEdaProject(workspace);
  if (!value.name?.trim()) throw new Error("\u9879\u76EE\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
  const period = value.design?.periodNs ?? base.design.periodNs;
  if (typeof period !== "number" || !Number.isFinite(period) || period <= 0)
    throw new Error("\u65F6\u949F\u5468\u671F\u5FC5\u987B\u662F\u6B63\u6570");
  const absolute = (v, fallback) => {
    const result = v || fallback;
    if (!path.isAbsolute(result))
      throw new Error(
        `\u9879\u76EE\u8DEF\u5F84\u5FC5\u987B\u4E3A\u7EDD\u5BF9\u8DEF\u5F84\uFF1A${result}`,
      );
    return path.normalize(result);
  };
  const scripts = (value.scripts ?? [])
    .map(normalizeScript)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  if (scripts.length > 256 || new Set(scripts.map((row) => row.id)).size !== scripts.length)
    throw new Error("\u811A\u672C\u6570\u91CF\u8D85\u8FC7 256 \u6216\u5B58\u5728\u91CD\u590D ID");
  const targets = value.targets ?? base.targets;
  if (targets.length > 128 || new Set(targets.map((row) => row.id)).size !== targets.length)
    throw new Error("\u76EE\u6807\u6570\u91CF\u8D85\u8FC7 128 \u6216\u5B58\u5728\u91CD\u590D ID");
  const identities = /* @__PURE__ */ new Set();
  for (const row of targets) {
    const definition = METRIC_CATALOG.find((metric) => metric.id === row.metric);
    if (
      typeof row.threshold !== "number" ||
      !Number.isFinite(row.threshold) ||
      ![">=", "<=", "=="].includes(row.operator) ||
      (row.enabled &&
        row.unit === "%" &&
        (row.metric === "dft_area_overhead"
          ? row.threshold < -100
          : (!definition?.signed && row.threshold < 0) || row.threshold > 100)) ||
      (row.enabled && definition && !definition.signed && row.threshold < 0) ||
      (row.enabled && row.unit === "count" && !Number.isInteger(row.threshold))
    )
      throw new Error(
        `\u76EE\u6807\u9608\u503C\u6216\u6BD4\u8F83\u7B26\u65E0\u6548\uFF1A${row.metric}`,
      );
    const identity2 = [row.metric, row.faultModel?.trim() || "", row.qualifier?.trim() || ""].join(
      "\n",
    );
    if (row.enabled && identities.has(identity2))
      throw new Error(
        `\u91CD\u590D\u7684\u6307\u6807 / \u6545\u969C\u6A21\u578B / \u5DE5\u51B5\u76EE\u6807\uFF1A${row.metric}`,
      );
    if (row.enabled) identities.add(identity2);
  }
  return {
    ...base,
    ...value,
    workspace,
    schemaVersion: 1,
    id: value.id || base.id,
    name: value.name.trim(),
    root: absolute(value.root, workspace),
    rtlRoot: absolute(value.rtlRoot, value.root || workspace),
    design: { ...base.design, ...value.design, periodNs: period },
    targetLibraries: (value.targetLibraries ?? []).map((row) => row.trim()).filter(Boolean),
    relatedDocuments: value.relatedDocuments ?? [],
    toolbox: validateToolbox(value.toolbox, period),
    targets,
    scripts,
    workflow: {
      templateId: value.workflow?.templateId || undefined,
      taskGoals: (value.workflow?.taskGoals ?? []).filter((row) => row.trim()),
    },
    revision: value.revision ?? 0,
  };
}
function normalizeScript(value) {
  if (!EDA_STAGES.includes(value.stage) || !EDA_KINDS.includes(value.kind))
    throw new Error("\u672A\u77E5\u811A\u672C\u9636\u6BB5\u6216\u683C\u5F0F");
  if (!value.name?.trim()) throw new Error("\u811A\u672C\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
  if (Buffer.byteLength(value.content ?? "") > 4 * 1024 * 1024 || value.content?.includes("\0"))
    throw new Error("\u811A\u672C\u4E0D\u80FD\u5305\u542B NUL \u6216\u8D85\u8FC7 4 MiB");
  return {
    ...value,
    id: value.id || newEdaId("eda-script"),
    name: value.name.trim(),
    content: value.content ?? "",
    enabled: value.enabled !== false,
    sourceMode: value.sourceMode ?? "inline",
    usage:
      value.usage ??
      (["synthesis", "dft", "timing", "pnr", "verification"].includes(value.stage)
        ? "driver"
        : "extension"),
    sortOrder: value.sortOrder ?? 0,
    createdAt: value.createdAt || /* @__PURE__ */ new Date().toISOString(),
    updatedAt: value.updatedAt || /* @__PURE__ */ new Date().toISOString(),
  };
}

// src/eda-project/synthesis-render.ts
function dcSetup(p) {
  const s = p.toolbox.synthesis;
  return [
    `set_host_options -max_cores ${s.max_cores}`,
    "report_host_options",
    ...(s.svf ? ["set_svf synthesis/design.svf"] : []),
    ...Object.entries({
      verilogout_no_tri: s.verilogout_no_tri,
      verilogout_show_unconnected_pins: s.show_unconnected_pins,
      hdlin_enable_rtldrc_info: s.rtl_drc_info,
      power_preserve_rtl_hier_names: s.preserve_rtl_hier_names,
      hdlin_shorten_long_module_name: s.shorten_module_names,
      hdlin_module_name_limit: s.module_name_limit,
      simplified_verification_mode: s.simplified_verification,
      dc_allow_rtl_pg: s.allow_rtl_pg,
    }).map(
      ([key, value]) =>
        `${key === "power_preserve_rtl_hier_names" ? "set" : "set_app_var"} ${key} ${value}`,
    ),
    ...(s.uniquify_naming_style
      ? [`set uniquify_naming_style ${tclWord(s.uniquify_naming_style)}`]
      : []),
  ];
}
function dcEnvironment(p) {
  const s = p.toolbox.synthesis,
    clocks = p.toolbox.timing.clocks.map((c) => c.source);
  const lines2 = ["# Design environment and library policy"];
  if (s.operating_condition)
    lines2.push(
      `set_operating_conditions${s.operating_library ? ` -library ${tclWord(s.operating_library)}` : ""} ${tclWord(s.operating_condition)}`,
    );
  if (s.auto_wire_load_selection !== null)
    lines2.push(`set auto_wire_load_selection ${s.auto_wire_load_selection}`);
  if (s.wire_load_mode !== "default") lines2.push(`set_wire_load_mode ${s.wire_load_mode}`);
  if (s.max_area !== null) lines2.push(`set_max_area ${s.max_area}`);
  lines2.push(`set timing_enable_multiple_clocks_per_reg ${s.multiple_clocks_per_reg}`);
  if (s.fix_hold) lines2.push("set_fix_hold [all_clocks]");
  if (s.path_groups)
    lines2.push(
      `set eda_clock_ports [get_ports -quiet ${tclList(clocks.length ? clocks : [p.design.clock])}]`,
      "group_path -name REGOUT -to [all_outputs]",
      "group_path -name REGIN -from [remove_from_collection [all_inputs] $eda_clock_ports]",
      "group_path -name FEEDTHROUGH -from [remove_from_collection [all_inputs] $eda_clock_ports] -to [all_outputs]",
    );
  for (const pattern2 of s.dont_use)
    lines2.push(
      `set eda_cells [get_lib_cells -quiet ${tclWord(pattern2)}]`,
      `if {[sizeof_collection $eda_cells] == 0} {error ${tclWord(`dont_use pattern did not match: ${pattern2}`)}}`,
      "set_dont_use $eda_cells",
    );
  for (const pattern2 of s.dont_touch)
    lines2.push(
      `set eda_cells [get_cells -quiet -hierarchical ${tclWord(pattern2)}]`,
      `if {[sizeof_collection $eda_cells] == 0} {error ${tclWord(`dont_touch pattern did not match: ${pattern2}`)}}`,
      "set_dont_touch $eda_cells",
    );
  if (s.fix_multiple_port_nets !== "none")
    lines2.push(`set_fix_multiple_port_nets -all -${s.fix_multiple_port_nets}`);
  if (s.gate_clock) {
    const c = s.clock_gating;
    lines2.push(
      `set_clock_gating_style -sequential_cell ${c.sequential_cell} -positive_edge_logic {integrated} -control_point ${c.control_point} -minimum_bitwidth ${c.minimum_bitwidth} -max_fanout ${c.max_fanout}${c.control_signal ? ` -control_signal ${tclWord(c.control_signal)}` : ""}`,
    );
  }
  return lines2;
}
function dcCompile(p, scan) {
  const s = p.toolbox.synthesis,
    command = p.toolbox.compile_command;
  const args = [command];
  if (scan) args.push("-scan");
  if (command === "compile")
    for (const key of ["map_effort", "area_effort", "power_effort"]) {
      if (s[key] !== "default") args.push(`-${key}`, s[key]);
    }
  if (command === "compile_ultra")
    for (const key of [
      "gate_clock",
      "no_autoungroup",
      "no_boundary_optimization",
      "no_seq_output_inversion",
    ]) {
      if (s[key]) args.push(`-${key}`);
    }
  if (s.incremental)
    args.push(command === "compile_ultra" ? "-incremental" : "-incremental_mapping");
  return args.join(" ");
}
function dcReports(p, timing) {
  const r = p.toolbox.reports;
  const reports = [
    ["check_design", "require_success [check_design] check_design_after_compile", true],
    ["check_timing", "check_timing", true],
    ["synthesis_qor", "report_qor", true],
    ["synthesis_area", `report_area${r.area_hierarchy ? " -hierarchy" : ""}`, true],
    ["synthesis_timing", timing, true],
    ["synthesis_constraints", "report_constraint -all_violators -verbose", true],
    ...(r.hold ? [["synthesis_hold", `${timing} -delay_type min`, true]] : []),
    ...(r.power
      ? [
          [
            "synthesis_power",
            `report_power${r.power_hierarchy ? " -hierarchy -verbose" : ""}`,
            false,
          ],
        ]
      : []),
    ...[
      ["design", "report_design"],
      ["references", "report_reference -hierarchy"],
      ["clocks", "report_clock"],
      ["resources", "report_resources -hierarchy"],
      ["cell_usage", "report_threshold_voltage_group"],
      ["instances", "puts [sizeof_collection [get_cells -hierarchical *]]"],
      ["clock_gating", "report_clock_gating -verbose -ungated"],
    ]
      .filter(([key]) => r[key])
      .map(([key, command]) => [`synthesis_${key}`, command, false]),
  ];
  return [
    "# Every report records its own success; optional tool/version capabilities never fake a pass.",
    "proc eda_report {name command critical} {",
    " set failed [catch {uplevel 1 [list redirect -tee reports/${name}.rpt $command]} message]",
    " set status [open logs/report_status.tsv a]",
    ' puts $status "$name	[expr {$failed ? {failed} : {written}}]	[string map {\\n { } \\r { }} $message]"; close $status',
    ' if {$failed} {if {$critical} {error "$name: $message"}; puts stderr "Warning: optional report $name unavailable: $message"}',
    "}",
    ...reports.map(
      ([name2, command, critical]) => `eda_report ${name2} ${tclWord(command)} ${critical}`,
    ),
  ];
}
function timingReportCommand(p) {
  const r = p.toolbox.reports;
  return `report_timing -max_paths ${p.toolbox.generation.timing_report_max_paths} -nworst ${r.nworst}${r.nets ? " -nets" : ""}${r.input_pins ? " -input_pins" : ""}${r.transition_time ? " -transition_time" : ""}${r.capacitance ? " -capacitance" : ""}`;
}

// src/eda-project/generator.ts
function shellWord(value) {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}
function append(c, target, command) {
  const result = [
    command,
    ...c.generation.custom_fields
      .filter((row) => row.enabled && row.kind === "append_arguments" && row.command === target)
      .map((row) => row.arguments.trim()),
  ]
    .filter(Boolean)
    .join(" ");
  validateSingleCommand(result);
  return result;
}
function hooks(c, inputs, stage) {
  return [
    ...(inputs.extensions[stage] ?? []).map((file2) => `source ${tclWord(file2)}`),
    ...c.generation.custom_fields
      .filter((row) => row.enabled && row.kind === "command" && row.stage === stage)
      .map((row) => {
        const command = `${row.command} ${row.arguments}`.trim();
        validateSingleCommand(command);
        return command;
      }),
  ];
}
function timingSdc(project) {
  const c = validateToolbox(project.toolbox, project.design.periodNs),
    t = c.timing;
  const clocks = t.clocks.length
    ? t.clocks
    : [
        {
          name: project.design.clock,
          source: project.design.clock,
          period: project.design.periodNs,
          rise: 0,
          fall: project.design.periodNs / 2,
          setup_uncertainty: 0,
          hold_uncertainty: 0,
          transition: 0,
          source_latency: 0,
          network_latency: 0,
        },
      ];
  const lines2 = [
    `# Project timing constraints: ${comment(project.name)}`,
    "# No timing exceptions are inferred or approved by the generator.",
    `set CLK_PERIOD ${project.design.periodNs}`,
  ];
  for (const clock of clocks) {
    if (!clock.name || !clock.source)
      throw new Error("\u4E3B\u65F6\u949F\u9700\u8981\u540D\u79F0\u548C\u7AEF\u53E3");
    lines2.push(
      `create_clock -name ${tclWord(clock.name)} -period ${clock.period} -waveform {${clock.rise} ${clock.fall ?? clock.period / 2}} [get_ports ${tclWord(clock.source)}]`,
    );
    for (const [key, command] of [
      ["setup_uncertainty", "set_clock_uncertainty -setup"],
      ["hold_uncertainty", "set_clock_uncertainty -hold"],
      ["transition", "set_clock_transition"],
      ["source_latency", "set_clock_latency -source"],
      ["network_latency", "set_clock_latency"],
    ])
      if (clock[key]) lines2.push(`${command} ${clock[key]} [get_clocks ${tclWord(clock.name)}]`);
  }
  for (const clock of t.generated_clocks)
    lines2.push(
      `create_generated_clock -name ${tclWord(clock.name)} -source [get_pins ${tclWord(clock.source)}]${clock.master ? ` -master_clock ${tclWord(clock.master)}` : ""} -divide_by ${clock.divide_by} -multiply_by ${clock.multiply_by}${clock.invert ? " -invert" : ""} [get_pins ${tclWord(clock.target)}]`,
    );
  for (const delay of t.io_delays) {
    let ports =
      delay.selection === "all"
        ? `[all_${delay.direction === "input" ? "inputs" : "outputs"}]`
        : `[get_ports ${tclWord(delay.ports)}]`;
    if (delay.exclude_ports.length)
      ports = `[remove_from_collection ${ports} [get_ports ${tclList(delay.exclude_ports)}]]`;
    for (const bound of ["min", "max"])
      if (delay[bound] !== null)
        lines2.push(
          `set_${delay.direction}_delay -${bound} ${delay[bound]} -clock [get_clocks ${tclWord(delay.clock)}]${delay.add_delay ? " -add_delay" : ""} ${ports}`,
        );
  }
  for (const key of ["max_transition", "max_fanout", "max_capacitance"])
    if (t[key] !== null) lines2.push(`set_${key} ${t[key]} [current_design]`);
  if (t.output_load !== null) lines2.push(`set_load ${t.output_load} [all_outputs]`);
  if (t.input_transition !== null)
    lines2.push(`set_input_transition ${t.input_transition} [all_inputs]`);
  for (const row of t.case_analysis)
    if (row.mode === t.active_mode)
      lines2.push(`set_case_analysis ${row.value} [get_ports ${tclWord(row.signal)}]`);
  for (const row of t.networks)
    lines2.push(
      `# Reason: ${comment(row.reason)}`,
      `${row.kind === "ideal" ? "set_ideal_network" : "set_dont_touch_network"} [get_ports ${tclWord(row.objects)}]`,
    );
  for (const row of t.clock_groups)
    lines2.push(
      `set_clock_groups -${row.relation} ${row.groups.map((group) => `-group [get_clocks ${tclList(group)}]`).join(" ")}`,
    );
  for (const rule of t.path_constraints)
    if (
      rule.approval_status === "approved" &&
      rule.mode === t.active_mode &&
      rule.stage === t.active_stage
    ) {
      const args = [
        rule.kind === "false_path" ? "" : String(rule.value),
        rule.kind === "multicycle_path" ? `-${rule.check}` : "",
        rule.from ? `-from [get_${rule.from_kind} ${tclWord(rule.from)}]` : "",
        rule.to ? `-to [get_${rule.to_kind} ${tclWord(rule.to)}]` : "",
        rule.through ? `-through [get_pins ${tclWord(rule.through)}]` : "",
      ].filter(Boolean);
      lines2.push(
        `# Approved ${comment(rule.id)}: ${comment(rule.reason)}`,
        `set_${rule.kind} ${args.join(" ")}`,
      );
    }
  for (const row of t.timing_exceptions)
    if (
      row.approval_status === "approved" &&
      row.mode === t.active_mode &&
      row.stage === t.active_stage
    ) {
      parseTcl(row.approved_sdc);
      lines2.push(
        `# Approved exception ${comment(row.id)}: ${comment(row.reason)}`,
        row.approved_sdc,
      );
    }
  return lines2.join("\n") + "\n";
}
function renderDc(project, inputs, stage, repairMode = "none") {
  const c = validateToolbox(project.toolbox, project.design.periodNs),
    g = c.generation,
    scan = c.modules.scan && !stage.startsWith("mbist_");
  if (!/^[a-zA-Z_][a-zA-Z0-9_$]*$/.test(project.design.top))
    throw new Error("\u8BBE\u8BA1\u9876\u5C42\u540D\u79F0\u65E0\u6548");
  if (!inputs.sources.length || !inputs.libraries.length)
    throw new Error(
      "\u751F\u6210\u5B8C\u6574 DC \u9A71\u52A8\u9700\u8981\u5B9E\u9645 RTL \u548C\u76EE\u6807\u5E93",
    );
  if (["drc_check", "pre_insertion", "scan_insertion"].includes(stage) && !c.modules.scan)
    throw new Error("\u9879\u76EE\u672A\u542F\u7528 Scan \u6A21\u5757");
  if (stage.startsWith("mbist_") && !c.modules.mbist)
    throw new Error("\u9879\u76EE\u672A\u542F\u7528 MBIST \u6A21\u5757");
  const lines2 = [
    `# Complete project driver: ${comment(project.name)}; stage=${stage}; generation does not execute EDA.`,
    "file mkdir reports synthesis mapped_scan mapped_mbist progress logs WORK",
    'proc require_success {result operation} {if {$result eq "0"} {error "$operation failed"}}',
    "proc eda_phase {name} {set f [open [file join progress ${name}.done] w]; puts $f $name; close $f}",
    "if {[catch {",
    ...dcSetup(project),
    `set DESIGN_TOP ${tclWord(project.design.top)}`,
    `set target_library ${tclList(inputs.libraries)}`,
    `set synthetic_library ${tclList(c.synthesis.synthetic_libraries)}`,
    `set link_library [concat [list *] $target_library $synthetic_library ${tclList(inputs.linkLibraries)}]`,
    `set search_path [concat $search_path ${tclList([...inputs.includes, ...c.synthesis.search_paths])}]`,
    "define_design_lib WORK -path ./WORK",
    ...hooks(c, inputs, "before_analyze"),
    `require_success [analyze -format ${c.language} -define ${tclList(["SYNTHESIS", ...c.defines])} ${tclList(inputs.sources)}] analyze`,
    `require_success [elaborate $DESIGN_TOP${c.synthesis.rtl_parameters.length ? ` -parameters ${tclWord(c.synthesis.rtl_parameters.map((row) => `${row.name}=${row.value}`).join(","))}` : ""}] elaborate`,
    "current_design $DESIGN_TOP",
    ...(g.uniquify ? ["uniquify -force"] : []),
    "require_success [link] link",
    ...(c.synthesis.save_elaborated
      ? [
          "require_success [write -format ddc -hierarchy -output synthesis/elaborated.ddc] write_elaborated",
        ]
      : []),
    ...hooks(c, inputs, "after_link"),
    "redirect -tee reports/check_design.rpt {require_success [check_design] check_design}",
    "eda_phase read_link",
  ];
  const finish = () =>
    [
      ...lines2,
      ...(c.synthesis.svf ? ["set_svf -off"] : []),
      '} message options]} {puts stderr "Error: $message"; exit 2}',
      "exit 0",
      "",
    ].join("\n");
  if (stage === "read_link") return finish();
  lines2.push(
    ...hooks(c, inputs, "pre"),
    `source ${tclWord(inputs.constraint || "input/constraints.sdc")}`,
    ...hooks(c, inputs, "constraints"),
    ...dcEnvironment(project),
  );
  if (scan) {
    const period = g.test_default_period || project.design.periodNs,
      edges2 = g.scan_clock_timing.length ? g.scan_clock_timing : [period * 0.05, period * 0.55];
    lines2.push(`set test_default_period ${period}`);
    if (g.test_default_delay !== null)
      lines2.push(`set test_default_delay ${g.test_default_delay}`);
    if (g.test_default_strobe !== null)
      lines2.push(`set test_default_strobe ${g.test_default_strobe}`);
    if (g.stil_multiclock_capture !== null)
      lines2.push(`set test_stil_multiclock_capture_procedures ${g.stil_multiclock_capture}`);
    const clocks = new Map([
      [project.design.clock, edges2],
      ...g.scan_clocks.map((row) => [row.port, row.timing]),
    ]);
    for (const [port, timing] of clocks)
      lines2.push(
        `set_dft_signal -view existing_dft -type ScanClock -port [get_ports ${tclWord(port)}] -timing {${timing.map((value) => Number(value.toPrecision(12))).join(" ")}}`,
      );
    if (c.scan.reset && c.scan.reset_kind === "asynchronous")
      lines2.push(
        `set_dft_signal -view existing_dft -type Reset -active_state ${c.scan.reset_active_state} -port [get_ports ${tclWord(c.scan.reset)}]`,
      );
    if (c.scan.reset && c.scan.reset_kind === "synchronous")
      lines2.push(
        `set_dft_signal -view spec -type TestData -port [get_ports ${tclWord(c.scan.reset)}]`,
      );
    if (c.scan.test_mode)
      lines2.push(
        `set_dft_signal -view spec -type TestMode -active_state 1 -port [get_ports ${tclWord(c.scan.test_mode)}]`,
      );
    if (c.scan.port_mode === "existing") {
      if (!c.scan.scan_enable || !c.scan.ports.length)
        throw new Error(
          "\u5DF2\u6709\u626B\u63CF\u7AEF\u53E3\u6A21\u5F0F\u9700\u8981 SE \u4E0E SI/SO \u7AEF\u53E3",
        );
      lines2.push(
        `set_dft_signal -view spec -type ScanEnable -active_state ${c.scan.enable_active_state} -port [get_ports ${tclWord(c.scan.scan_enable)}]`,
      );
      for (const ports of c.scan.ports)
        lines2.push(
          `set_dft_signal -view spec -type ScanDataIn -port [get_ports ${tclWord(ports.input)}]`,
          `set_dft_signal -view spec -type ScanDataOut -port [get_ports ${tclWord(ports.output)}]`,
        );
    }
    let command = `set_scan_configuration -style multiplexed_flip_flop -chain_count ${c.scan.chain_count} -max_length ${c.scan.max_chain_length}`;
    if (g.clock_mixing !== "default") command += ` -clock_mixing ${g.clock_mixing}`;
    if (g.add_lockup !== null) command += ` -add_lockup ${g.add_lockup}`;
    lines2.push(
      "set_dft_insertion_configuration -preserve_design_name true",
      append(c, "set_scan_configuration", command),
    );
    if (repairMode !== "none") {
      if (!c.scan.test_mode)
        throw new Error("DRC AutoFix \u9700\u8981\u660E\u786E\u914D\u7F6E test_mode \u7AEF\u53E3");
      const fix =
        repairMode === "clock_only"
          ? ["clock"]
          : repairMode === "reset_set"
            ? ["reset", "set"]
            : ["clock", "reset", "set"];
      lines2.push(`set_dft_configuration ${fix.map((type) => `-fix_${type} enable`).join(" ")}`);
      for (const type of fix)
        lines2.push(
          `set_autofix_configuration -type ${type} -control_signal ${tclWord(c.scan.test_mode)}`,
        );
    }
  }
  lines2.push(
    ...hooks(c, inputs, "before_compile"),
    `require_success [${append(c, "compile", dcCompile(project, scan))}] compile`,
  );
  if (c.synthesis.fix_hold) lines2.push("require_success [compile -only_hold_time] fix_hold");
  lines2.push(...hooks(c, inputs, "post"));
  lines2.push(...dcReports(project, append(c, "report_timing", timingReportCommand(project))));
  lines2.push(
    ...hooks(c, inputs, "before_synthesis_export"),
    "change_names -rules verilog -hierarchy",
    "require_success [write -format verilog -hierarchy -output synthesis/netlist.v] write_netlist",
    "require_success [write -format ddc -hierarchy -output synthesis/design.ddc] write_ddc",
    "write_sdc synthesis/constraints.sdc",
    "eda_phase synthesis",
  );
  if (stage === "synthesis") return finish();
  const insertMbist = () => {
    if (!inputs.mbistInsertion || !c.mbist.vendor || !c.mbist.version)
      throw new Error(
        "MBIST \u9700\u8981\u767B\u8BB0\u5177\u4F53\u5382\u5546\u3001\u7248\u672C\u548C\u63D2\u5165\u9002\u914D\u811A\u672C",
      );
    lines2.push(
      ...hooks(c, inputs, "mbist_insertion"),
      `source ${tclWord(inputs.mbistInsertion)}`,
      "write -format verilog -hierarchy -output mapped_mbist/netlist.v",
      "write -format ddc -hierarchy -output mapped_mbist/design.ddc",
      "eda_phase mbist_insertion",
    );
  };
  if (stage.startsWith("mbist_")) {
    insertMbist();
    return finish();
  }
  if (scan) {
    lines2.push(...hooks(c, inputs, "dft_insertion"));
    if (g.protocol_mode === "custom") {
      parseTcl(g.custom_protocol_tcl);
      lines2.push(g.custom_protocol_tcl);
    } else
      lines2.push(
        append(
          c,
          "create_test_protocol",
          `create_test_protocol${g.capture_procedure === "default" ? "" : ` -capture_procedure ${g.capture_procedure}`}`,
        ),
      );
    lines2.push(
      ...hooks(c, inputs, "after_test_protocol"),
      "redirect -tee reports/pre_dft_drc.rpt {dft_drc -pre_dft}",
      "eda_phase pre_dft_drc",
    );
    if (stage === "drc_check") return finish();
    lines2.push(
      ...hooks(c, inputs, "after_pre_drc"),
      `redirect -tee reports/preview_dft.rpt {${append(c, "preview_dft", "preview_dft -show scan_summary")}}`,
      "eda_phase preview_dft",
    );
    if (stage === "pre_insertion") return finish();
    lines2.push(
      ...hooks(c, inputs, "before_scan_insertion"),
      append(c, "insert_dft", "insert_dft"),
      ...hooks(c, inputs, "after_scan_insertion"),
      ...hooks(c, inputs, "dft_verification"),
      "redirect -tee reports/post_dft_drc.rpt {dft_drc}",
      "redirect -tee reports/scan_path.rpt {report_scan_path -view existing_dft}",
      "redirect -tee reports/dft_signal.rpt {report_dft_signal -view existing_dft}",
      ...hooks(c, inputs, "before_scan_export"),
      "write -format verilog -hierarchy -output mapped_scan/netlist.v",
      "write -format ddc -hierarchy -output mapped_scan/design.ddc",
      "write_test_protocol -output mapped_scan/design.spf",
      "write_sdc mapped_scan/constraints.sdc",
      "eda_phase scan_insertion",
    );
  }
  if (stage === "full" && c.modules.mbist) insertMbist();
  return finish();
}
function renderAtpg(project, inputs) {
  const c = project.toolbox;
  if (inputs.atpgScript)
    return `# Explicit project ATPG adapter
source ${tclWord(inputs.atpgScript)}
`;
  if (!c.modules.scan || !inputs.atpgModels.length)
    throw new Error(
      "\u81EA\u52A8 ATPG \u9700\u8981\u542F\u7528 Scan \u5E76\u914D\u7F6E\u5B9E\u9645 ATPG \u5355\u5143\u6A21\u578B",
    );
  if (c.atpg.fault_models.join(",") !== "stuck_at")
    throw new Error(
      "\u81EA\u52A8 ATPG \u9A71\u52A8\u4EC5\u652F\u6301 stuck_at\uFF1B\u5176\u4ED6\u6545\u969C\u6A21\u578B\u987B\u767B\u8BB0\u7ECF\u7248\u672C\u9A8C\u8BC1\u7684\u9002\u914D\u811A\u672C",
    );
  if (c.atpg.backend === "tessent") return tessentAtpg(project, inputs);
  return [
    "set_command noabort",
    "set_messages -log logs/agent_atpg.log -replace -level expert",
    ...inputs.atpgModels.map((file2) => `read_netlist ${tclWord(file2)}`),
    "read_netlist mapped_scan/netlist.v",
    "set_rule b5 warning",
    "run_build",
    "set_drc -nodisturb",
    "run_drc mapped_scan/design.spf",
    "add_faults -all",
    `set_atpg -abort_limit ${c.atpg.abort_limit}`,
    "run_atpg -auto",
    "report_summaries > reports/atpg_summary.rpt",
    "write_patterns mapped_scan/patterns.stil -format stil -replace",
    "quit -force",
    "",
  ].join("\n");
}
function tessentAtpg(project, inputs) {
  const g = project.toolbox.generation,
    period = g.test_default_period || project.design.periodNs;
  const edges2 = g.scan_clock_timing.length ? g.scan_clock_timing : [period * 0.05, period * 0.55];
  const rise = Number(edges2[0].toPrecision(12)),
    width = Number((edges2[1] - edges2[0]).toPrecision(12));
  return [
    "# Actual scan chains are read from the inserted design SPF at execution time.",
    "set spf mapped_scan/design.spf",
    'if {![file isfile $spf]} {error "Scan checkpoint missing; run Scan insertion first"}',
    "set f [open $spf r]; set text [read $f]; close $f",
    "set chains {}; set clocks {}; set enables {}",
    'foreach {match name body} [regexp -all -inline {ScanChain\\s+"([^"]+)"\\s*\\{([^{}]*)\\}} $text] {',
    " set chain [dict create name $name]",
    " foreach key {ScanIn ScanOut ScanEnable ScanMasterClock} {",
    '  if {![regexp [format {\\m%s\\s+"([^"]+)"\\s*;} $key] $body unused value]} {error "Scan chain $name lacks $key"}',
    '  if {[regexp {[{}$;\\\\\\n\\r]} $value]} {error "Unsafe SPF field"}',
    "  dict set chain $key $value",
    " }",
    ' if {![regexp {\\mScanLength\\s+(\\d+)\\s*;} $body unused length] || $length < 1} {error "Invalid ScanLength"}',
    " lappend chains $chain",
    " foreach {key listName} {ScanMasterClock clocks ScanEnable enables} {set value [dict get $chain $key]; if {[lsearch -exact [set $listName] $value] < 0} {lappend $listName $value}}",
    "}",
    'if {![llength $chains]} {error "No ScanChain declarations in SPF"}',
    `set procedure ${tclWord(`set time scale 1.000000 ns ;
timeplate eda_tp =
    force_pi ${g.test_default_delay ?? 0} ;
    measure_po ${g.test_default_strobe ?? Number((period * 0.9).toPrecision(12))} ;
`)}`,
    `foreach clock $clocks {append procedure "    pulse $clock ${rise} ${width} ;\\n"}`,
    `append procedure "    period ${period} ;\\nend;\\nprocedure shift =\\n    scan_group eda_group ;\\n    timeplate eda_tp ;\\n    cycle =\\n        force_sci ;\\n        measure_sco ;\\n"`,
    'foreach clock $clocks {append procedure "        pulse $clock ;\\n"}',
    'append procedure "    end;\\nend;\\nprocedure load_unload =\\n    scan_group eda_group ;\\n    timeplate eda_tp ;\\n    cycle =\\n"',
    'foreach clock $clocks {append procedure "        force $clock 0 ;\\n"}',
    ...(project.toolbox.scan.reset
      ? [
          `append procedure ${tclWord(`        force ${project.toolbox.scan.reset} ${1 - project.toolbox.scan.reset_active_state} ;
`)}`,
        ]
      : []),
    ...(project.toolbox.scan.test_mode
      ? [
          `append procedure ${tclWord(`        force ${project.toolbox.scan.test_mode} 1 ;
`)}`,
        ]
      : []),
    'foreach enable $enables {append procedure "        force $enable 1 ;\\n"}',
    'append procedure "    end;\\n    apply shift 2 ;\\nend;\\n"',
    "set f [open agent_scan.testproc w]; puts -nonewline $f $procedure; close $f",
    "set_context patterns -scan",
    ...inputs.atpgModels.map((file2) => `read_cell_library ${tclWord(file2)}`),
    "read_verilog mapped_scan/netlist.v",
    `set_current_design ${tclWord(project.design.top)}`,
    "add_black_boxes -auto",
    "foreach clock $clocks {add_clocks 0 $clock}",
    ...(project.toolbox.scan.reset
      ? [
          `add_input_constraints ${tclWord(project.toolbox.scan.reset)} -C${1 - project.toolbox.scan.reset_active_state}`,
        ]
      : []),
    ...(project.toolbox.scan.test_mode
      ? [`add_input_constraints ${tclWord(project.toolbox.scan.test_mode)} -C1`]
      : []),
    "add_scan_groups eda_group agent_scan.testproc",
    "foreach chain $chains {add_scan_chains [dict get $chain name] eda_group [dict get $chain ScanIn] [dict get $chain ScanOut]}",
    "set_system_mode analysis",
    "report_scan_chains > reports/tessent_scan_chains.rpt",
    "set_fault_type Stuck",
    `set_abort_limit ${project.toolbox.atpg.abort_limit}`,
    "create_patterns -coverage_effort high",
    "report_statistics > reports/atpg_statistics.rpt",
    "write_patterns mapped_scan/patterns.stil -STIL1999 -Replace",
    "exit",
    "",
  ].join("\n");
}
function renderTiming(project, inputs, scan) {
  const dir = scan ? "mapped_scan" : "synthesis";
  return [
    "file mkdir reports",
    `set search_path [concat $search_path ${tclList(inputs.includes)}]`,
    `set link_path [concat [list *] ${tclList([...inputs.libraries, ...inputs.linkLibraries])}]`,
    `read_verilog ${dir}/netlist.v`,
    `link_design ${tclWord(project.design.top)}`,
    `read_sdc ${dir}/constraints.sdc`,
    "check_timing -verbose > reports/check_timing.rpt",
    `report_timing -delay_type max -max_paths ${project.toolbox.generation.timing_report_max_paths} > reports/sta_setup.rpt`,
    "report_timing -delay_type min -max_paths 5 > reports/sta_hold.rpt",
    "report_constraint -all_violators > reports/sta_constraints.rpt",
    "report_power > reports/sta_power.rpt",
    "exit",
    "",
  ].join("\n");
}

// src/eda-project/project-scripts.ts
function generateEdaScript(project, stage) {
  if (stage === "constraints") return { kind: "sdc", content: timingSdc(project) };
  const absolute = (root, file2) => (file2.startsWith("/") ? file2 : `${root}/${file2}`);
  const c = project.toolbox;
  const inputs = {
    sources: c.source_files.map((file2) => absolute(project.rtlRoot, file2)),
    libraries: project.targetLibraries.map((file2) => absolute(project.root, file2)),
    linkLibraries: c.link_libraries.map((file2) => absolute(project.root, file2)),
    includes: c.include_directories.map((file2) => absolute(project.rtlRoot, file2)),
    constraint: c.constraint_file
      ? absolute(project.root, c.constraint_file)
      : "input/constraints.sdc",
    extensions: {},
    atpgModels: [],
  };
  if (stage === "synthesis" || stage === "dft")
    return {
      kind: "tcl",
      content: renderDc(project, inputs, stage === "dft" ? "scan_insertion" : "synthesis"),
    };
  if (stage === "timing")
    return { kind: "tcl", content: renderTiming(project, inputs, c.modules.scan) };
  if (stage === "pnr" || stage === "verification") {
    const adapter = c.adapters[stage];
    if (!adapter)
      throw new Error(
        `\u8BF7\u5148\u767B\u8BB0 ${stage} \u7684\u9879\u76EE\u9002\u914D\u811A\u672C`,
      );
    return stage === "pnr"
      ? {
          kind: "tcl",
          content: `source ${tclWord(absolute(project.root, adapter))}
`,
        }
      : {
          kind: "sh",
          content: `#!/bin/sh
set -eu
exec sh ${shellWord(absolute(project.root, adapter))}
`,
        };
  }
  return {
    kind: "tcl",
    content: `# ${comment(project.name)} \xB7 ${stage} extension
`,
  };
}
function workflowTaskBrief(project) {
  const enabled = project.targets.filter((target) => target.enabled);
  const scripts = project.scripts
    .filter((script) => script.enabled)
    .map(
      (script) =>
        `- ${script.name} (${script.stage}/${script.kind})${script.path ? `: ${script.path}` : ""}`,
    );
  return [
    `# EDA \u9879\u76EE\u76EE\u6807\uFF1A${project.name}`,
    "",
    `\u9879\u76EE ID\uFF1A\`${project.id}\`\uFF08\u914D\u7F6E\u7248\u672C ${project.revision}\uFF09`,
    `\u6E90\u7801\u76EE\u5F55\uFF1A\`${project.root}\`\uFF1BRTL\uFF1A\`${project.rtlRoot}\``,
    `\u5DE5\u4F5C\u533A\uFF1A\`${project.workspace}\``,
    ...(project.description ? [`\u9879\u76EE\u8BF4\u660E\uFF1A${project.description}`] : []),
    ...(project.relatedDocuments.length
      ? [
          "\u76F8\u5173\u6587\u6863\uFF08\u6267\u884C\u524D\u8BFB\u53D6\uFF09\uFF1A",
          ...project.relatedDocuments.map((file2) => `- ${file2}`),
        ]
      : []),
    ...(project.notes ? [`\u9879\u76EE\u5907\u6CE8\uFF1A${project.notes}`] : []),
    `\u8BBE\u8BA1\u9876\u5C42\uFF1A\`${project.design.top}\`\uFF0C\u65F6\u949F\uFF1A\`${project.design.clock}\`\uFF0C\u5468\u671F\uFF1A${project.design.periodNs} ns`,
    `\u5DE5\u827A/\u5E93\uFF1A${project.technology || "\u672A\u6307\u5B9A"}${project.targetLibraries.length ? `\uFF1B\u76EE\u6807\u5E93\uFF1A${project.targetLibraries.join(", ")}` : ""}`,
    "",
    "## \u9A8C\u6536\u76EE\u6807",
    ...(enabled.length
      ? enabled.map(
          (target) =>
            `- ${target.metric} ${target.operator} ${target.threshold}${target.unit ? ` ${target.unit}` : ""}${target.faultModel ? `\uFF1B\u6545\u969C\u6A21\u578B\uFF1A${target.faultModel}` : ""}${target.qualifier ? `\uFF08${target.qualifier}\uFF09` : ""}`,
        )
      : [
          "- \u6682\u65E0\u542F\u7528\u7684\u91CF\u5316\u76EE\u6807\uFF1B\u8BF7\u5728 EDA \u9879\u76EE\u8BBE\u7F6E\u4E2D\u8865\u5145\u3002",
        ]),
    "",
    "## \u4EFB\u52A1\u4E0E\u4EA4\u4ED8\u8981\u6C42",
    ...(project.goal ? [`- ${project.goal}`] : []),
    ...(project.workflow.taskGoals.filter((goal) => goal.trim()).length
      ? project.workflow.taskGoals.filter((goal) => goal.trim()).map((goal) => `- ${goal}`)
      : [
          "- \u9075\u5FAA\u6240\u9009\u5DE5\u4F5C\u6D41\u7684\u9636\u6BB5\u4EFB\u52A1\u4E0E\u4EA4\u4ED8\u8981\u6C42\u3002",
        ]),
    "",
    "## EDA \u811A\u672C\u5DE5\u5177\u7BB1",
    ...(scripts.length
      ? scripts
      : [
          "- \u5C1A\u672A\u6CE8\u518C\u811A\u672C\uFF1B\u53EF\u5148\u751F\u6210\u9ED8\u8BA4\u811A\u672C\u518D\u6309\u9879\u76EE\u4FEE\u6539\u3002",
        ]),
    "",
    "## \u6267\u884C\u8981\u6C42",
    "- \u4F7F\u7528 eda_project_get \u53EC\u56DE\u672C\u9879\u76EE\uFF0C\u518D\u7528 eda_project_generate_flow \u751F\u6210\u771F\u5B9E\u8F93\u5165\u5FEB\u7167\u3001DC/DFT/ATPG \u9A71\u52A8\u548C manifest\uFF1B\u751F\u6210\u4E0D\u662F\u6267\u884C\u6216\u9A8C\u6536\u3002",
    "- \u4F7F\u7528\u9879\u76EE\u914D\u7F6E\u7684\u811A\u672C\u3001\u5E93\u548C\u5DE5\u5177\uFF1B\u903B\u8F91\u7EFC\u5408\u4F7F\u7528 DC\uFF0C\u4E0D\u5F97\u9759\u9ED8\u66FF\u6362\u5DE5\u5177\u6216\u4F2A\u9020\u7ED3\u679C\u3002",
    "- \u9762\u79EF\u3001\u65F6\u5E8F\u3001\u529F\u8017\u3001DFT \u8986\u76D6\u7387\u7B49\u76EE\u6807\u4EE5\u5DE5\u5177\u539F\u751F\u62A5\u544A\u548C\u8BC1\u636E\u4E3A\u51C6\u3002",
    "- \u811A\u672C\u6539\u52A8\u5FC5\u987B\u4FDD\u7559\u7248\u672C\u3001\u547D\u4EE4\u3001\u9000\u51FA\u7801\u548C\u62A5\u544A\u8DEF\u5F84\u3002",
  ].join("\n");
}

// src/eda-project/service.ts
import { mkdir as mkdir5, readFile as readFile5, realpath as realpath3 } from "node:fs/promises";
import path6 from "node:path";
import { createHash as createHash3 } from "node:crypto";

// src/eda-project/bundle.ts
import { createHash as createHash2, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat as lstat2,
  mkdir as mkdir3,
  readFile as readFile3,
  readdir,
  realpath as realpath2,
  rm as rm2,
  stat as stat3,
} from "node:fs/promises";
import path3 from "node:path";

// src/eda-project/backend-generator.ts
var join = (...parts) => `[file join $root ${parts.map(tclWord).join(" ")}]`;
var lines = (...rows) =>
  rows
    .flatMap((row) => row ?? [])
    .filter(Boolean)
    .join("\n") + "\n";
function checkpoint(name2, top) {
  return [`restoreDesign ${join("save", `${name2}.enc.dat`)} ${tclWord(top)}`];
}
function renderBackend(project, input2, mode = "from_existing_floorplan", phase = "inventory") {
  const c = project.toolbox.backend;
  if (!c.enabled)
    throw new Error("\u8BF7\u5148\u542F\u7528 Innovus \u540E\u7AEF\u811A\u672C\u751F\u6210");
  if (phase === "preflight" || phase === "mmmc")
    throw new Error(
      "BACKEND_PHASE_INVALID: readiness/MMMC-only phases are handled before the PNR renderer",
    );
  if (!c.top_cell || !input2.netlist)
    throw new Error(
      "MISSING_NETLIST: \u540E\u7AEF\u6D41\u7A0B\u9700\u8981\u9876\u5C42\u540D\u79F0\u548C\u771F\u5B9E\u7EFC\u5408\u7F51\u8868",
    );
  if (!input2.techLef) throw new Error("MISSING_TECH_LEF: \u7F3A\u5C11\u771F\u5B9E Tech LEF");
  if (!input2.cellLefs.length)
    throw new Error("MISSING_TECH_LEF: \u7F3A\u5C11\u6807\u51C6\u5355\u5143\u6216 Macro LEF");
  if (!input2.mmmc)
    throw new Error(
      "MISSING_RCMODEL: \u7F3A\u5C11\u5DF2\u751F\u6210\u7684\u5B8C\u6574 MMMC \u8F93\u5165\uFF1B\u4E0D\u5F97\u7528\u7A7A RC \u6A21\u578B\u66FF\u4EE3",
    );
  if (mode === "from_existing_floorplan" && !input2.floorplanDef)
    throw new Error(
      "INVALID_FLOORPLAN: from_existing_floorplan \u9700\u8981\u6709\u6548 Floorplan DEF",
    );
  if (
    mode === "from_netlist" &&
    phase === "floorplan" &&
    (!input2.floorplanInit?.site.trim() || !input2.floorplanInit.core_size)
  )
    throw new Error(
      "INVALID_FLOORPLAN: \u751F\u6210\u5019\u9009 Floorplan \u524D\u5FC5\u987B\u663E\u5F0F\u63D0\u4F9B\u7ECF LEF \u6838\u5B9E\u7684 Site\u3001Core \u5C3A\u5BF8\u548C margins",
    );
  if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(c.top_cell))
    throw new Error(
      "INVALID_NETLIST_TOP: Innovus \u9876\u5C42\u6A21\u5757\u540D\u79F0\u65E0\u6548",
    );
  if (
    mode === "from_existing_floorplan" &&
    c.power_grid.enabled &&
    (!c.power_grid.vertical_layer ||
      !c.power_grid.horizontal_layer ||
      c.power_grid.vertical_width === null ||
      c.power_grid.horizontal_width === null ||
      c.power_grid.spacing === null ||
      c.power_grid.set_distance === null)
  )
    throw new Error(
      "\u542F\u7528 PG Stripe \u540E\u9700\u8981\u586B\u5199\u65B9\u5411\u91D1\u5C5E\u5C42\u3001\u7EBF\u5BBD\u3001\u95F4\u8DDD\u548C\u91CD\u590D\u8DDD\u79BB",
    );
  const top = c.top_cell,
    header = (stage) => [
      `# ${comment(project.name)} \xB7 Innovus ${stage}`,
      `set root [file dirname [file normalize [info script]]]`,
      `set saveDir [file join $root save]`,
      `set reportDir [file join $root reports ${stage}]`,
      "set dataDir [file join $root data]",
      "file mkdir $saveDir $reportDir $dataDir",
      `setMultiCpuUsage -localCpu ${c.cpu_count} -cpuAutoAdjust true`,
    ];
  const result = [];
  const add = (name2, role2, body2) => {
    const content = lines(header(name2), body2);
    parseTcl(content);
    result.push({ destination: `backend/${name2}.tcl`, content, role: role2 });
  };
  const bundleInput = (file2) => join("..", "input", "backend", file2);
  const globals = [
    `set init_lef_file [list ${[input2.techLef, ...input2.cellLefs].map(bundleInput).join(" ")}]`,
    `set init_verilog ${bundleInput(input2.netlist)}`,
    `set init_top_cell ${tclWord(top)}`,
    `set init_mmmc_file ${bundleInput(input2.mmmc)}`,
    `set init_pwr_net ${tclWord(c.power_net)}`,
    `set init_gnd_net ${tclWord(c.ground_net)}`,
  ];
  result.push({
    destination: "backend/innovus_globals.tcl",
    content: lines([`# Project Innovus initialization for ${comment(project.name)}`, ...globals]),
    role: "innovus_configuration",
  });
  const macroInventory = lines([
    `# Read-only inventory of hard macros in ${comment(project.name)}`,
    "set root [file dirname [file normalize [info script]]]",
    "file mkdir [file join $root reports]",
    "source [file join $root innovus_globals.tcl]",
    `cd [file dirname [file normalize ${bundleInput(input2.mmmc)}]]`,
    "init_design",
    "set report [open [file join $root reports macro_instances.rpt] w]",
    'puts $report "instance	master	size	status	x	y	orientation	connected_nets"',
    "foreach inst [dbGet top.insts] {",
    "  set master [dbGet $inst.cell.name]",
    "  set baseClass [dbGet $inst.cell.baseClass]",
    '  if {$baseClass eq "block"} {',
    "    set size [dbGet $inst.cell.size]",
    "    set nets [dbGet $inst.instTerms.net.name]",
    '    puts $report "[dbGet $inst.name]	$master	$size	[dbGet $inst.pStatus]	[dbGet $inst.pt.x]	[dbGet $inst.pt.y]	[dbGet $inst.orient]	$nets"',
    "  }",
    "}",
    "close $report",
    "exit",
  ]);
  parseTcl(macroInventory);
  result.push({
    destination: "backend/inspect_macro_instances.tcl",
    content: macroInventory,
    role: "innovus_macro_inventory",
  });
  const manualFloorplan =
    [
      `# Manual macro and channel constraints for ${comment(project.name)}`,
      "# Coordinates are lower-left placement coordinates in the design database units (usually microns).",
      ...c.macro_placements.flatMap((row) => [
        `placeInstance ${tclWord(row.instance)} ${row.x} ${row.y} ${row.orientation}`,
        `setInstancePlacementStatus -name ${tclWord(row.instance)} -status fixed`,
        ...(row.halo_left || row.halo_bottom || row.halo_right || row.halo_top
          ? [
              `addHaloToBlock ${row.halo_left} ${row.halo_bottom} ${row.halo_right} ${row.halo_top} ${tclWord(row.instance)}`,
            ]
          : []),
      ]),
      ...c.place_blockages.map(
        (row, index) =>
          `createPlaceBlockage -type ${row.kind}${row.name.trim() ? ` -name ${tclWord(row.name.trim())}` : ` -name manual_channel_${index + 1}`} -box {${row.x1} ${row.y1} ${row.x2} ${row.y2}}${row.kind === "partial" ? ` -density ${row.density}` : ""}`,
      ),
      "checkFPlan -reportUtil",
    ].join("\n") + "\n";
  parseTcl(manualFloorplan);
  result.push({
    destination: "backend/manual_floorplan.tcl",
    content: manualFloorplan,
    role: "innovus_manual_floorplan",
  });
  if (mode === "from_netlist") {
    if (phase === "inventory") return result;
    if (input2.floorplanInit?.ui !== "legacy")
      throw new Error(
        "UNSUPPORTED_INNOVUS_UI: \u5F53\u524D Floorplan \u521D\u59CB\u5316\u751F\u6210\u5668\u4EC5\u652F\u6301\u5DF2\u786E\u8BA4\u7684 Legacy Innovus Tcl",
      );
    const coreSize = input2.floorplanInit.core_size;
    const body2 = [
      "source [file join $root innovus_globals.tcl]",
      `cd [file dirname [file normalize ${bundleInput(input2.mmmc)}]]`,
      "init_design",
      "checkDesign -netlist",
      `floorPlan -site ${tclWord(input2.floorplanInit.site)} -s {${coreSize.join(" ")}} -coreMarginsBy die`,
      "source [file join $root manual_floorplan.tcl]",
      ...(input2.pinAssignmentFile ? [`source ${bundleInput(input2.pinAssignmentFile)}`] : []),
      "checkFPlan -reportUtil -outFile [file join $reportDir floorplan_check.rpt]",
      "set coreReport [open [file join $reportDir core_box.rpt] w]",
      "puts $coreReport [dbGet top.fplan.coreBox]",
      "close $coreReport",
      "defOut -floorplan [file join $dataDir floorplan_candidate.def]",
      "writeFPlanScript -fileName [file join $dataDir floorplan_rebuild.tcl] -legacy",
      "saveDesign [file join $saveDir floorplan.enc]",
      "exit",
    ];
    add("00_floorplan_from_netlist", "innovus_floorplan_init", body2);
    return result;
  }
  add("01_import", "innovus_import", [
    "source [file join $root innovus_globals.tcl]",
    `cd [file dirname [file normalize ${bundleInput(input2.mmmc)}]]`,
    "init_design",
    "checkDesign -netlist",
    "saveDesign [file join $saveDir init_design.enc]",
  ]);
  const floorplan = [
    ...checkpoint("init_design", top),
    `defIn ${bundleInput(input2.floorplanDef)}`,
    "source [file join $root manual_floorplan.tcl]",
  ];
  if (c.endcap_cells.length)
    floorplan.push(
      "setEndCapMode -reset",
      `setEndCapMode -leftEdge ${tclWord(c.endcap_cells[0])} -rightEdge ${tclWord(c.endcap_cells[0])} -topEdge ${tclWord(c.endcap_cells[0])} -bottomEdge ${tclWord(c.endcap_cells[0])} -prefix ENDCAP`,
      "addEndCap",
    );
  if (c.tap_cell)
    floorplan.push(
      `set_well_tap_mode -rule 30 -bottom_tap_cell ${tclWord(c.tap_cell)} -top_tap_cell ${tclWord(c.tap_cell)}`,
      `addWellTap -cell ${tclWord(c.tap_cell)}${c.tap_spacing ? ` -cellInterval ${c.tap_spacing}` : ""} -prefix WELLTAP`,
    );
  floorplan.push("saveDesign [file join $saveDir floorplan.enc]");
  add("02_floorplan", "innovus_floorplan", floorplan);
  const power = [...checkpoint("floorplan", top), "clearGlobalNets"];
  if (input2.globalConnect) power.push(`source ${bundleInput(input2.globalConnect)}`);
  power.push(
    `globalNetConnect ${tclWord(c.power_net)} -type pgpin -pin ${tclWord(c.power_net)} -inst *`,
    `globalNetConnect ${tclWord(c.power_net)} -type tiehi -pin ${tclWord(c.power_net)} -inst *`,
    `globalNetConnect ${tclWord(c.power_net)} -type net -net ${tclWord(c.power_net)}`,
    `globalNetConnect ${tclWord(c.ground_net)} -type pgpin -pin ${tclWord(c.ground_net)} -inst *`,
    `globalNetConnect ${tclWord(c.ground_net)} -type tielo -pin ${tclWord(c.ground_net)} -inst *`,
    `globalNetConnect ${tclWord(c.ground_net)} -type net -net ${tclWord(c.ground_net)}`,
  );
  if (c.power_grid.enabled)
    power.push(
      `addStripe -nets ${tclList([c.power_net, c.ground_net])} -layer ${tclWord(c.power_grid.vertical_layer)} -direction vertical -set_to_set_distance ${c.power_grid.set_distance} -spacing ${c.power_grid.spacing} -width ${c.power_grid.vertical_width} -start_from left -start_offset ${c.power_grid.offset} -extend_to design_boundary`,
      `addStripe -nets ${tclList([c.power_net, c.ground_net])} -layer ${tclWord(c.power_grid.horizontal_layer)} -direction horizontal -set_to_set_distance ${c.power_grid.set_distance} -spacing ${c.power_grid.spacing} -width ${c.power_grid.horizontal_width} -start_from bottom -start_offset ${c.power_grid.offset} -extend_to design_boundary`,
    );
  power.push(
    `sroute -connect {corePin} -nets ${tclList([c.power_net, c.ground_net])} -allowJogging 1 -allowLayerChange 1`,
    "verifyConnectivity -type special -noAntenna -noWeakConnect -noUnroutedNet -error 1000 -warning 50",
    "verify_drc",
    "saveDesign [file join $saveDir powerplan.enc]",
  );
  add("03_powerplan", "innovus_powerplan", power);
  const place = [
    ...checkpoint("powerplan", top),
    `setPlaceMode -place_global_cong_effort high -place_global_max_density ${c.placement_density} -place_detail_use_check_drc true`,
    ...(input2.scanDef ? [`defIn ${tclWord(input2.scanDef)}`] : []),
    ...(c.bottom_routing_layer && c.top_routing_layer
      ? [
          `setDesignMode -bottomRoutingLayer ${tclWord(c.bottom_routing_layer)} -topRoutingLayer ${tclWord(c.top_routing_layer)}`,
        ]
      : []),
    "place_opt_design -out_dir $reportDir -prefix place",
    "reportCongestion -overflow -hotSpot",
    ...(c.tie_high_cell || c.tie_low_cell
      ? [
          `set tieCells [list ${[c.tie_high_cell, c.tie_low_cell].filter(Boolean).map(tclWord).join(" ")}]`,
          "setTieHiLoMode -prefix Tie -maxFanout 8 -cell $tieCells",
          "addTieHiLo",
        ]
      : []),
    "timeDesign -preCTS -pathReports -drvReports -slackReports -numPaths 50 -outDir $reportDir",
    "optDesign -preCTS -drv",
    "optDesign -preCTS",
    "saveDesign [file join $saveDir placement.enc]",
  ];
  add("04_place", "innovus_place", place);
  const cts = [...checkpoint("placement", top)];
  for (const [key, value] of [
    ["buffer_cells", c.cts_buffer_cells],
    ["inverter_cells", c.cts_inverter_cells],
    ["clock_gating_cells", c.cts_gating_cells],
    ["logic_cells", c.cts_logic_cells],
  ])
    if (value.length) cts.push(`set_ccopt_property ${key} ${tclList(value)}`);
  if (c.cts_target_skew !== null) cts.push(`set_ccopt_property target_skew ${c.cts_target_skew}`);
  if (c.cts_max_transition !== null)
    cts.push(`set_ccopt_property target_max_trans ${c.cts_max_transition}`);
  if (c.cts_max_capacitance !== null)
    cts.push(`set_ccopt_property target_max_capacitance ${c.cts_max_capacitance}`);
  cts.push(
    "create_ccopt_clock_tree_spec -file [file join $root clock.spec]",
    "source [file join $root clock.spec]",
    "ccopt_design -cts",
    "report_ccopt_skew_groups > [file join $reportDir skew_groups.rpt]",
    "timeDesign -postCTS -pathReports -drvReports -slackReports -numPaths 50 -outDir $reportDir",
    "saveDesign [file join $saveDir cts.enc]",
  );
  add("05_cts", "innovus_cts", cts);
  add("06_cts_opt", "innovus_cts_opt", [
    ...checkpoint("cts", top),
    "setExtractRCMode -engine preRoute",
    "setAnalysisMode -analysisType onChipVariation -cppr both",
    "timeDesign -postCTS -pathReports -drvReports -slackReports -numPaths 50 -outDir $reportDir",
    "optDesign -postCTS -setup",
    "optDesign -postCTS -hold",
    "timeDesign -postCTS -hold -pathReports -slackReports -numPaths 50 -outDir $reportDir",
    "checkFPlan -reportUtil",
    "saveDesign [file join $saveDir postCTS.enc]",
  ]);
  const route = [...checkpoint("postCTS", top)];
  if (c.bottom_routing_layer)
    route.push(
      `setDesignMode -bottomRoutingLayer ${tclWord(c.bottom_routing_layer)}${c.top_routing_layer ? ` -topRoutingLayer ${tclWord(c.top_routing_layer)}` : ""}`,
    );
  route.push(
    "setNanoRouteMode -quiet -routeWithTimingDriven true",
    "setNanoRouteMode -quiet -routeWithSiDriven true",
    "setNanoRouteMode -quiet -routeSiEffort medium",
    ...(c.antenna_diode_cell
      ? [
          "setNanoRouteMode -quiet -drouteFixAntenna true",
          "setNanoRouteMode -quiet -routeInsertAntennaDiode true",
          `setNanoRouteMode -quiet -routeAntennaCellName ${tclWord(c.antenna_diode_cell)}`,
        ]
      : []),
    "routeDesign -globalDetail",
    "ecoRoute",
    "saveDesign [file join $saveDir route.enc]",
  );
  add("07_route", "innovus_route", route);
  add("08_route_opt", "innovus_route_opt", [
    ...checkpoint("route", top),
    "setExtractRCMode -engine postRoute",
    "setAnalysisMode -analysisType onChipVariation -cppr both",
    "timeDesign -postRoute -pathReports -drvReports -slackReports -numPaths 50 -outDir $reportDir",
    "optDesign -postRoute -setup",
    "optDesign -postRoute -hold",
    "timeDesign -postRoute -hold -pathReports -slackReports -numPaths 50 -outDir $reportDir",
    "saveDesign [file join $saveDir postRoute.enc]",
  ]);
  const finish = [...checkpoint("postRoute", top), "verify_drc"];
  if (c.decap_cells.length)
    finish.push(
      `setFillerMode -diffCellViol true -doDRC true -fitGap false -corePrefix Decap -core ${tclList(c.decap_cells)}`,
      "addFiller",
    );
  if (c.filler_cells.length)
    finish.push(
      `setFillerMode -diffCellViol true -doDRC true -fitGap false -corePrefix Filler -core ${tclList(c.filler_cells)}`,
      "addFiller",
    );
  finish.push("verifyConnectivity -type all -error 1000 -warning 50", "verify_drc");
  if (c.output_def)
    finish.push(`defout -floorplan -netlist -routing [file join $root data ${top}.def]`);
  if (c.output_netlist) finish.push(`saveNetlist [file join $root data ${top}.vg]`);
  if (c.output_gds) {
    if (!input2.streamoutMap)
      throw new Error(
        "\u542F\u7528 GDS \u5BFC\u51FA\u65F6\u9700\u8981\u914D\u7F6E StreamOut map \u6587\u4EF6",
      );
    finish.push(
      "setStreamOutMode -version 600",
      "setStreamOutMode -virtualConnection true",
      `streamOut [file join $root data ${top}.gds] -mapFile ${bundleInput(input2.streamoutMap)} -libName DesignLib -units 1000 -mode ALL`,
    );
  }
  finish.push("saveDesign [file join $saveDir chipfinish.enc]");
  add("09_chipfinish", "innovus_finish", finish);
  result.push({
    destination: "backend/run_backend.tcl",
    role: "innovus_driver",
    content: lines([
      `# ${comment(project.name)} \xB7 Innovus backend flow`,
      "set root [file dirname [file normalize [info script]]]",
      ...[
        "01_import",
        "02_floorplan",
        "03_powerplan",
        "04_place",
        "05_cts",
        "06_cts_opt",
        "07_route",
        "08_route_opt",
        "09_chipfinish",
      ].map((name2) => `source [file join $root ${name2}.tcl]`),
      "exit",
    ]),
  });
  return result;
}

// src/eda-project/mmmc-generator.ts
var identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
function requireName(value, what) {
  if (!identifier.test(value))
    throw new Error(`INVALID_MMMC: ${what} \u540D\u79F0\u65E0\u6548\uFF1A${value}`);
}
function unique(rows, what) {
  const names = /* @__PURE__ */ new Set();
  for (const row of rows) {
    requireName(row.name, what);
    if (names.has(row.name))
      throw new Error(`INVALID_MMMC: ${what} \u540D\u79F0\u91CD\u590D\uFF1A${row.name}`);
    names.add(row.name);
  }
}
function renderMmmc(config2, resolveFile) {
  if (!config2.rc_corners.length || config2.rc_corners.some((row) => !row.model_file.trim()))
    throw new Error(
      "MISSING_RCMODEL: \u5FC5\u987B\u63D0\u4F9B\u7ECF\u9879\u76EE/PDK\u786E\u8BA4\u7684 QRC tech file \u6216 capacitance table",
    );
  if (
    !config2.library_sets.length ||
    config2.library_sets.some((row) => !row.libs.length || row.libs.some((file2) => !file2.trim()))
  )
    throw new Error(
      "MISSING_LIBERTY: \u6BCF\u4E2A Library Set \u5FC5\u987B\u5217\u51FA\u81F3\u5C11\u4E00\u4E2A\u771F\u5B9E Liberty \u6587\u4EF6",
    );
  if (
    !config2.constraint_modes.length ||
    config2.constraint_modes.some(
      (row) => !row.sdc_files.length || row.sdc_files.some((file2) => !file2.trim()),
    )
  )
    throw new Error(
      "MISSING_SDC: \u6BCF\u4E2A Constraint Mode \u5FC5\u987B\u5217\u51FA\u81F3\u5C11\u4E00\u4E2A\u771F\u5B9E SDC",
    );
  if (
    !config2.delay_corners.length ||
    !config2.analysis_views.length ||
    !config2.setup_views.length ||
    !config2.hold_views.length
  )
    throw new Error(
      "NO_ACTIVE_ANALYSIS_VIEW: \u5FC5\u987B\u5B9A\u4E49 Delay Corner\u3001Analysis View \u53CA\u81F3\u5C11\u4E00\u4E2A\u6D3B\u52A8 Setup/Hold View",
    );
  unique(config2.library_sets, "Library Set");
  unique(config2.rc_corners, "RC Corner");
  unique(config2.delay_corners, "Delay Corner");
  unique(config2.constraint_modes, "Constraint Mode");
  unique(config2.analysis_views, "Analysis View");
  const librarySets = new Set(config2.library_sets.map((row) => row.name));
  const rcCorners = new Set(config2.rc_corners.map((row) => row.name));
  const constraintModes = new Set(config2.constraint_modes.map((row) => row.name));
  const delayCorners = new Set(config2.delay_corners.map((row) => row.name));
  const views = new Set(config2.analysis_views.map((row) => row.name));
  for (const row of config2.delay_corners)
    if (!librarySets.has(row.library_set) || !rcCorners.has(row.rc_corner))
      throw new Error(
        `INVALID_MMMC: Delay Corner ${row.name} \u5F15\u7528\u4E86\u672A\u5B9A\u4E49\u7684 Library Set \u6216 RC Corner`,
      );
  for (const row of config2.analysis_views)
    if (!constraintModes.has(row.constraint_mode) || !delayCorners.has(row.delay_corner))
      throw new Error(
        `INVALID_MMMC: Analysis View ${row.name} \u5F15\u7528\u4E86\u672A\u5B9A\u4E49\u7684 Constraint Mode \u6216 Delay Corner`,
      );
  for (const name2 of [...config2.setup_views, ...config2.hold_views])
    if (!views.has(name2))
      throw new Error(
        `NO_ACTIVE_ANALYSIS_VIEW: \u6D3B\u52A8\u89C6\u56FE\u672A\u5B9A\u4E49\uFF1A${name2}`,
      );
  if (
    new Set(config2.setup_views).size !== config2.setup_views.length ||
    new Set(config2.hold_views).size !== config2.hold_views.length
  )
    throw new Error(
      "NO_ACTIVE_ANALYSIS_VIEW: \u6D3B\u52A8 Setup/Hold View \u5217\u8868\u542B\u91CD\u590D\u540D\u79F0",
    );
  const ref = (file2) => `[file join $mmmcDir ${tclWord(resolveFile(file2))}]`;
  const out = [
    "# Generated from explicit project-supplied Liberty, RC and SDC inputs.",
    "# PDK compatibility, coverage and signoff must be confirmed by Innovus and STA.",
    "set mmmcDir [file dirname [file normalize [info script]]]",
  ];
  for (const row of config2.library_sets)
    out.push(
      `create_library_set -name ${tclWord(row.name)} -timing [list ${row.libs.map(ref).join(" ")}]`,
    );
  for (const row of config2.rc_corners)
    out.push(
      `create_rc_corner -name ${tclWord(row.name)} -${row.model_type} ${ref(row.model_file)}`,
    );
  for (const row of config2.delay_corners)
    out.push(
      `create_delay_corner -name ${tclWord(row.name)} -library_set ${tclWord(row.library_set)} -rc_corner ${tclWord(row.rc_corner)}`,
    );
  for (const row of config2.constraint_modes)
    out.push(
      `create_constraint_mode -name ${tclWord(row.name)} -sdc_files [list ${row.sdc_files.map(ref).join(" ")}]`,
    );
  for (const row of config2.analysis_views)
    out.push(
      `create_analysis_view -name ${tclWord(row.name)} -constraint_mode ${tclWord(row.constraint_mode)} -delay_corner ${tclWord(row.delay_corner)}`,
    );
  out.push(
    `set_analysis_view -setup [list ${config2.setup_views.map(tclWord).join(" ")}] -hold [list ${config2.hold_views.map(tclWord).join(" ")}]`,
    "",
  );
  const content = out.join("\n");
  parseTcl(content);
  return content;
}

// src/eda-project/backend-readiness.ts
import { stat as stat2 } from "node:fs/promises";
import path2 from "node:path";
async function backendReadiness(project, mode, phase = "preflight") {
  const b = project.toolbox.backend,
    issues = [];
  const add = (severity, code, field, message, file2) =>
    issues.push({
      severity,
      code,
      field,
      message,
      ...(file2 ? { path: path2.resolve(project.root, file2) } : {}),
    });
  const checkFile = async (field, file2, code, label) => {
    if (!file2.trim()) {
      add("error", code, field, `${label}\u672A\u914D\u7F6E`);
      return;
    }
    try {
      const info = await stat2(path2.resolve(project.root, file2));
      if (!info.isFile() || !info.size)
        add(
          "error",
          code,
          field,
          `${label}\u4E0D\u5B58\u5728\u3001\u4E3A\u7A7A\u6216\u4E0D\u662F\u666E\u901A\u6587\u4EF6`,
          file2,
        );
    } catch {
      add("error", code, field, `${label}\u4E0D\u53EF\u8BFB\u6216\u4E0D\u5B58\u5728`, file2);
    }
  };
  if (!b.top_cell.trim())
    add(
      "error",
      "MISSING_NETLIST",
      "backend.top_cell",
      "\u7F3A\u5C11\u9876\u5C42 cell \u540D\u79F0",
    );
  await checkFile("backend.netlist", b.netlist, "MISSING_NETLIST", "\u7EFC\u5408\u7F51\u8868");
  await checkFile("backend.tech_lef", b.tech_lef, "MISSING_TECH_LEF", "Technology LEF");
  if (!b.cell_lefs.length)
    add(
      "error",
      "MISSING_TECH_LEF",
      "backend.cell_lefs",
      "\u672A\u767B\u8BB0\u6807\u51C6\u5355\u5143/Macro LEF",
    );
  for (let i = 0; i < b.cell_lefs.length; i++)
    await checkFile(
      `backend.cell_lefs[${i}]`,
      b.cell_lefs[i],
      "MISSING_TECH_LEF",
      "\u6807\u51C6\u5355\u5143/Macro LEF",
    );
  if (mode === "from_existing_floorplan") {
    await checkFile(
      "backend.mmmc_file",
      b.mmmc_file,
      "MISSING_RCMODEL",
      "MMMC Tcl\uFF08\u987B\u542B\u7ECF\u786E\u8BA4\u7684 RC/PVT/SDC \u4E0E\u6D3B\u52A8\u89C6\u56FE\uFF09",
    );
    await checkFile(
      "backend.floorplan_def",
      b.floorplan_def,
      "INVALID_FLOORPLAN",
      "\u73B0\u6709 Floorplan DEF",
    );
  } else {
    const m = b.mmmc_config;
    if (!m.rc_corners.length || m.rc_corners.some((row) => !row.model_file.trim()))
      add(
        "error",
        "MISSING_RCMODEL",
        "backend.mmmc_config.rc_corners",
        "\u672A\u63D0\u4F9B\u7ECF PDK/\u9879\u76EE\u786E\u8BA4\u7684 RC tech file \u6216 capacitance table",
      );
    for (let i = 0; i < m.rc_corners.length; i++)
      if (m.rc_corners[i].model_file.trim())
        await checkFile(
          `backend.mmmc_config.rc_corners[${i}].model_file`,
          m.rc_corners[i].model_file,
          "MISSING_RCMODEL",
          "RC \u6A21\u578B",
        );
    if (!m.library_sets.length || m.library_sets.some((row) => !row.libs.length))
      add(
        "error",
        "MISSING_LIBERTY",
        "backend.mmmc_config.library_sets",
        "\u672A\u63D0\u4F9B Liberty Library Set",
      );
    for (let i = 0; i < m.library_sets.length; i++)
      for (let j = 0; j < m.library_sets[i].libs.length; j++)
        if (m.library_sets[i].libs[j].trim())
          await checkFile(
            `backend.mmmc_config.library_sets[${i}].libs[${j}]`,
            m.library_sets[i].libs[j],
            "MISSING_LIBERTY",
            "Liberty \u6587\u4EF6",
          );
    if (!m.constraint_modes.length || m.constraint_modes.some((row) => !row.sdc_files.length))
      add(
        "error",
        "MISSING_SDC",
        "backend.mmmc_config.constraint_modes",
        "\u672A\u63D0\u4F9B\u529F\u80FD/\u6D4B\u8BD5 Constraint Mode \u7684\u6709\u6548 SDC",
      );
    for (let i = 0; i < m.constraint_modes.length; i++)
      for (let j = 0; j < m.constraint_modes[i].sdc_files.length; j++)
        if (m.constraint_modes[i].sdc_files[j].trim())
          await checkFile(
            `backend.mmmc_config.constraint_modes[${i}].sdc_files[${j}]`,
            m.constraint_modes[i].sdc_files[j],
            "MISSING_SDC",
            "SDC \u6587\u4EF6",
          );
    if (b.mmmc_file.trim())
      add(
        "error",
        "MMMC_SOURCE_AMBIGUOUS",
        "backend.mmmc_file",
        "from_netlist \u4ECE mmmc_config \u751F\u6210 MMMC\uFF1B\u8BF7\u6E05\u9664\u65E7 MMMC \u6587\u4EF6\u5B57\u6BB5",
      );
    if (
      !m.delay_corners.length ||
      !m.analysis_views.length ||
      !m.setup_views.length ||
      !m.hold_views.length
    )
      add(
        "error",
        "NO_ACTIVE_ANALYSIS_VIEW",
        "backend.mmmc_config.analysis_views",
        "Delay Corner\u3001Setup/Hold Analysis View \u53CA\u6D3B\u52A8\u89C6\u56FE\u5217\u8868\u5FC5\u987B\u5B8C\u6574",
      );
    if (phase === "floorplan") {
      if (
        b.floorplan_init.ui !== "legacy" ||
        !b.floorplan_init.site.trim() ||
        !b.floorplan_init.core_size
      )
        add(
          "error",
          "INVALID_FLOORPLAN",
          "backend.floorplan_init",
          "\u9700\u63D0\u4F9B\u7ECF LEF \u6838\u5B9E\u7684 Legacy Site\u3001Core \u5BBD\u9AD8\u4E0E\u56DB\u4FA7 margins",
        );
      if (!b.macro_placements.length)
        add(
          "warning",
          "MACRO_PLACEMENT_REVIEW",
          "backend.macro_placements",
          "\u672A\u767B\u8BB0\u5B8F\u6446\u653E\uFF1B\u5148\u6838\u5BF9 inventory \u62A5\u544A\u53CA\u5168\u90E8 hard macro \u7684\u5750\u6807/\u671D\u5411/Halo",
        );
      if (!b.floorplan_init.pin_assignment_file.trim())
        add(
          "warning",
          "PIN_PLACEMENT_REVIEW",
          "backend.floorplan_init.pin_assignment_file",
          "\u672A\u767B\u8BB0 pin \u89C4\u5212 Tcl\uFF1BDEF \u53EA\u80FD\u89C6\u4E3A\u5019\u9009\uFF0C\u9700\u4EBA\u5DE5\u786E\u8BA4 IO/pin \u8BA1\u5212",
        );
      else
        await checkFile(
          "backend.floorplan_init.pin_assignment_file",
          b.floorplan_init.pin_assignment_file,
          "INVALID_FLOORPLAN",
          "Pin assignment Tcl",
        );
    }
    if (project.toolbox.modules.scan)
      add(
        "warning",
        "SCAN_MODE_COVERAGE_REVIEW",
        "toolbox.modules.scan",
        "Scan \u5DF2\u542F\u7528\uFF1B\u9700\u663E\u5F0F\u786E\u8BA4 Shift/Capture SDC \u4E0E\u6D3B\u52A8\u5206\u6790\u89C6\u56FE\u8986\u76D6\uFF0C\u4E0D\u4ECE\u7AEF\u53E3\u540D\u79F0\u63A8\u65AD",
      );
  }
  if (!b.global_connect_file.trim())
    add(
      "warning",
      "PG_MAPPING_REVIEW",
      "backend.global_connect_file",
      "\u672A\u767B\u8BB0\u9879\u76EE\u7EA7 PG pin/net \u6620\u5C04 Tcl\uFF1BSRAM \u4E13\u7528\u7535\u6E90 pin \u4E0D\u5E94\u5047\u8BBE\u7B49\u540C VDD/VSS",
    );
  if (mode === "from_netlist" && phase !== "floorplan")
    add(
      "warning",
      "MACRO_INVENTORY_REQUIRED",
      "backend.start_mode",
      "\u5148\u6267\u884C init_design \u5E76\u68C0\u67E5 macro_instances.rpt\uFF1B\u4E0D\u8981\u5728 inventory \u524D\u731C\u5B8F\u5B9E\u4F8B\u8DEF\u5F84/\u5750\u6807",
    );
  return {
    projectId: project.id,
    projectName: project.name,
    topCell: b.top_cell,
    backendMode: mode,
    requestedPhase: phase,
    status: issues.some((row) => row.severity === "error")
      ? "blocked"
      : "inputs_present_pending_eda_validation",
    generatedAt: /* @__PURE__ */ new Date().toISOString(),
    issues,
    verificationBoundary:
      "\u6587\u4EF6\u5B58\u5728\u6027\u548C\u914D\u7F6E\u5B8C\u6574\u5EA6\u68C0\u67E5\u4E0D\u8BC1\u660E PDK/RC/PVT/Liberty/LEF \u4E00\u81F4\u6027\u3001Innovus Tcl \u7248\u672C\u517C\u5BB9\u3001init_design \u6210\u529F\u3001Floorplan \u5408\u6CD5\u3001DEF \u53EF\u6062\u590D\u3001STA/DRC/LVS/PG \u6216\u7B7E\u6838\u3002\u771F\u5B9E\u517C\u5BB9\u6027\u987B\u7531\u76EE\u6807 Innovus/STA \u65E5\u5FD7\u548C\u62A5\u544A\u786E\u8BA4\u3002",
  };
}
function renderBackendReadinessMarkdown(report) {
  const rows = report.issues.length
    ? report.issues.map(
        (row) =>
          `| ${row.severity} | ${row.code} | ${row.field} | ${row.message}${row.path ? ` (${row.path})` : ""} |`,
      )
    : [
        "| warning | NONE | \u2014 | \u5F53\u524D\u5DF2\u767B\u8BB0\u5FC5\u9700\u9879\u5747\u6709\u914D\u7F6E\uFF1B\u4ECD\u9700 EDA \u5DE5\u5177\u9A8C\u8BC1\u517C\u5BB9\u6027 |",
      ];
  return [
    `# Innovus backend readiness \xB7 ${report.projectName}`,
    "",
    `- Project: ${report.projectId}`,
    `- Top: ${report.topCell || "(missing)"}`,
    `- Start mode: ${report.backendMode}`,
    `- Requested phase: ${report.requestedPhase}`,
    `- Status: ${report.status}`,
    `- Generated: ${report.generatedAt}`,
    "",
    "| Severity | Code | Field | Finding |",
    "|---|---|---|---|",
    ...rows,
    "",
    "## Verification boundary",
    "",
    report.verificationBoundary,
    "",
  ].join("\n");
}

// src/eda-project/bundle.ts
async function fileHash(file2) {
  const hash2 = createHash2("sha256");
  for await (const bytes of createReadStream(file2)) hash2.update(bytes);
  return hash2.digest("hex");
}
function safeRelative(file2) {
  if (
    !file2 ||
    path3.isAbsolute(file2) ||
    file2.includes("\\") ||
    file2.split("/").some((part) => !part || part === ".." || part === ".")
  )
    throw new Error(`\u65E0\u6548\u7684\u76F8\u5BF9\u6587\u4EF6\u8DEF\u5F84\uFF1A${file2}`);
  return file2;
}
function inside(root, file2) {
  const rel = path3.relative(root, file2);
  return (
    rel === "" || (!path3.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path3.sep}`))
  );
}
async function readScript(file2) {
  const info = await stat3(file2);
  if (!info.isFile() || info.size > 4 * 1024 * 1024)
    throw new Error(
      `\u811A\u672C\u4E0D\u662F\u666E\u901A\u6587\u4EF6\u6216\u8D85\u8FC7 4 MiB\uFF1A${file2}`,
    );
  return readFile3(file2, "utf8");
}
function fileTokens(text2) {
  const result = text2.match(/"(?:\\.|[^"\\])*"|'[^']*'|[^\s]+/g) ?? [];
  return result.map((token) =>
    token.startsWith('"') || token.startsWith("'")
      ? token.slice(1, -1).replace(/\\(["\\])/g, "$1")
      : token,
  );
}
async function resolveInputs(project) {
  const c = project.toolbox,
    sources = c.source_files.map((file2) => path3.resolve(project.rtlRoot, file2)),
    includes = c.include_directories.map((file2) => path3.resolve(project.rtlRoot, file2)),
    defines = [...c.defines];
  const active = /* @__PURE__ */ new Set();
  const parse3 = async (file2, base) => {
    const resolved = await realpath2(file2);
    if (active.has(resolved)) throw new Error(`filelist \u5FAA\u73AF\u5F15\u7528\uFF1A${resolved}`);
    active.add(resolved);
    const raw = await readScript(resolved),
      tokens = fileTokens(
        raw
          .replace(/\\\r?\n/g, " ")
          .split("\n")
          .map((line) => line.replace(/^\s*(?:#|\/\/).*$/, "").replace(/\s+\/\/.*$/, ""))
          .join("\n"),
      );
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "-f" || token === "-F") {
        const next = tokens[++i];
        if (!next) throw new Error(`filelist ${token} \u7F3A\u5C11\u8DEF\u5F84`);
        const nested = path3.resolve(base, next);
        await parse3(nested, token === "-F" ? path3.dirname(nested) : base);
      } else if (token.startsWith("+incdir+"))
        includes.push(
          ...token
            .slice(8)
            .split("+")
            .filter(Boolean)
            .map((file3) => path3.resolve(base, file3)),
        );
      else if (token.startsWith("+define+"))
        defines.push(...token.slice(8).split("+").filter(Boolean));
      else if (token.startsWith("-") || token.startsWith("+"))
        throw new Error(
          `\u4E0D\u652F\u6301\u7684 filelist \u9009\u9879 ${token}\uFF0C\u8BF7\u8F6C\u6362\u4E3A\u9879\u76EE\u8F93\u5165\u914D\u7F6E\uFF0C\u4E0D\u80FD\u9759\u9ED8\u5FFD\u7565`,
        );
      else sources.push(path3.resolve(base, token));
    }
    active.delete(resolved);
  };
  if (c.filelist) await parse3(path3.resolve(project.rtlRoot, c.filelist), project.rtlRoot);
  if (!sources.length)
    throw new Error("\u672A\u914D\u7F6E RTL \u6E90\u6587\u4EF6\u6216\u6709\u6548 filelist");
  return {
    sources: [...new Set(sources)],
    includes: [...new Set(includes)],
    defines: [...new Set(defines)],
  };
}
async function generateBundle(project, options = {}) {
  project = structuredClone(project);
  project.toolbox = validateToolbox(project.toolbox, project.design.periodNs);
  const c = project.toolbox,
    stage = options.backendOnly ? "backend" : (options.flowStage ?? "full");
  if (!options.backendOnly && !FLOW_STAGES.includes(stage))
    throw new Error("\u65E0\u6548\u7684\u751F\u6210\u9636\u6BB5");
  if (project.archived)
    throw new Error("\u9879\u76EE\u5DF2\u5F52\u6863\uFF0C\u8BF7\u5148\u6062\u590D\u9879\u76EE");
  const base = path3.resolve(options.workingDirectory || project.workspace),
    directory = path3.resolve(
      options.directory ||
        path3.join(base, "eda-scripts", project.id, stage === "backend" ? "backend" : "flow"),
    );
  await mkdir3(base, { recursive: true });
  const canonicalBase = await realpath2(base),
    workspace = await realpath2(project.workspace);
  if (
    (!inside(canonicalBase, directory) && !inside(workspace, directory)) ||
    [canonicalBase, workspace, project.root, project.rtlRoot].includes(directory)
  )
    throw new Error(
      "\u751F\u6210\u76EE\u5F55\u987B\u4F4D\u4E8E\u4F1A\u8BDD\u6216\u9879\u76EE\u5DE5\u4F5C\u76EE\u5F55\u7684\u5B50\u76EE\u5F55\u5185\uFF0C\u4E0D\u80FD\u8986\u76D6\u6E90\u7801\u6839\u76EE\u5F55",
    );
  await mkdir3(directory, { recursive: true });
  const output2 = await realpath2(directory);
  if (!inside(canonicalBase, output2) && !inside(workspace, output2))
    throw new Error(
      "\u751F\u6210\u76EE\u5F55\u7684\u7B26\u53F7\u94FE\u63A5\u8D8A\u8FC7\u4E86\u9879\u76EE\u5DE5\u4F5C\u76EE\u5F55",
    );
  return withFileLock(
    path3.join(output2, ".generation"),
    async () => {
      options.signal?.throwIfAborted();
      try {
        const previous = JSON.parse(await readFile3(path3.join(output2, "manifest.json"), "utf8"));
        if (previous.projectId !== project.id)
          throw new Error(
            "\u751F\u6210\u76EE\u5F55\u5DF2\u5C5E\u4E8E\u53E6\u4E00\u4E2A\u9879\u76EE",
          );
      } catch (error62) {
        if (error62.code !== "ENOENT") throw error62;
      }
      const id = randomUUID(),
        temp = path3.join(output2, `.pending-${id}`);
      await mkdir3(temp);
      const files = [],
        occupied = /* @__PURE__ */ new Set(),
        sourceMap = /* @__PURE__ */ new Map();
      const put = async (destination, content, role2, source) => {
        options.signal?.throwIfAborted();
        safeRelative(destination);
        if (occupied.has(destination))
          throw new Error(`\u751F\u6210\u6587\u4EF6\u51B2\u7A81\uFF1A${destination}`);
        occupied.add(destination);
        const target = path3.join(temp, destination);
        await writeFileAtomic(target, content, { mode: 384 });
        files.push({
          destination,
          file: path3.join(output2, destination),
          size: Buffer.byteLength(content),
          sha256: createHash2("sha256").update(content).digest("hex"),
          role: role2,
          ...(source ? { source } : {}),
          ...(role2 !== "rtl" && Buffer.byteLength(content) < 512 * 1024 ? { content } : {}),
        });
      };
      const freeze = async (source, destination, role2, expectedHash) => {
        options.signal?.throwIfAborted();
        safeRelative(destination);
        if (occupied.has(destination))
          throw new Error(`\u8F93\u5165\u5FEB\u7167\u8DEF\u5F84\u51B2\u7A81\uFF1A${destination}`);
        occupied.add(destination);
        const info = await stat3(source);
        if (!info.isFile() || !info.size)
          throw new Error(
            `\u8F93\u5165\u4E0D\u5B58\u5728\u3001\u4E3A\u7A7A\u6216\u4E0D\u662F\u6587\u4EF6\uFF1A${source}`,
          );
        if (inside(output2, await realpath2(source)) && !expectedHash)
          throw new Error(
            "\u751F\u6210\u76EE\u5F55\u4E2D\u7684\u8F93\u5165\u5FC5\u987B\u901A\u8FC7\u54C8\u5E0C\u6821\u9A8C\u7684\u8986\u76D6\u8BB0\u5F55\u663E\u5F0F\u9009\u62E9",
          );
        const target = path3.join(temp, destination);
        await mkdir3(path3.dirname(target), { recursive: true });
        await copyFile(source, target);
        const hash2 = await fileHash(target);
        if (expectedHash && hash2 !== expectedHash.toLowerCase())
          throw new Error(`\u8F93\u5165\u54C8\u5E0C\u4E0D\u5339\u914D\uFF1A${source}`);
        files.push({
          destination,
          file: path3.join(output2, destination),
          source,
          size: info.size,
          sha256: hash2,
          role: role2,
        });
        return destination;
      };
      const commit = async (bundle) => {
        for (const file2 of files) {
          const target = path3.join(output2, file2.destination),
            parent = path3.dirname(target);
          await mkdir3(parent, { recursive: true });
          if (!inside(output2, await realpath2(parent)))
            throw new Error(
              "\u751F\u6210\u76EE\u6807\u5B58\u5728\u8D8A\u754C\u7B26\u53F7\u94FE\u63A5",
            );
          await writeFileAtomic(target, await readFile3(path3.join(temp, file2.destination)), {
            mode: 384,
          });
        }
        await writeFileAtomic(
          path3.join(output2, "manifest.json"),
          JSON.stringify({ ...bundle, files: files.map(({ content, ...row }) => row) }, null, 2),
          { mode: 384 },
        );
        return bundle;
      };
      try {
        if (options.backendOnly) {
          const b = c.backend,
            mode = options.backendMode ?? b.start_mode,
            phase = options.backendPhase ?? "inventory";
          if (phase === "preflight") {
            const readiness = await backendReadiness(project, mode, "preflight");
            await put(
              "backend/readiness.json",
              JSON.stringify(readiness, null, 2),
              "backend_readiness",
            );
            await put(
              "backend/readiness.md",
              renderBackendReadinessMarkdown(readiness),
              "backend_readiness",
            );
            await put("project.json", JSON.stringify(project, null, 2), "project_configuration");
            const bundle3 = {
              schemaVersion: 1,
              projectId: project.id,
              projectRevision: project.revision,
              generationId: id,
              flowStage: "backend",
              flowDirectory: output2,
              generatedAt: /* @__PURE__ */ new Date().toISOString(),
              executed: false,
              priorOutputsPreserved: true,
              files,
              runRequests: [],
              sourceSummary: {
                backendMode: mode,
                backendPhase: "preflight",
                readiness,
                unsupportedEvidence: readiness.verificationBoundary,
              },
            };
            return await commit(bundle3);
          }
          if (mode === "from_existing_floorplan" && options.backendPhase)
            throw new Error(
              "BACKEND_PHASE_INVALID: backendPhase \u4EC5\u7528\u4E8E from_netlist \u6216 preflight",
            );
          if (mode === "from_netlist" && phase !== "mmmc" && b.mmmc_file.trim())
            throw new Error(
              "MMMC_SOURCE_AMBIGUOUS: from_netlist \u7531 mmmc_config \u751F\u6210 MMMC\uFF1B\u8BF7\u6E05\u9664 mmmc_file \u6216\u9009\u62E9 from_existing_floorplan",
            );
          const libertyFiles = b.mmmc_config.library_sets.flatMap((row) => row.libs);
          const rcFiles = b.mmmc_config.rc_corners.map((row) => row.model_file).filter(Boolean);
          const sdcFiles = b.mmmc_config.constraint_modes.flatMap((row) => row.sdc_files);
          const mmmcInputs = [...libertyFiles, ...rcFiles, ...sdcFiles];
          const configured =
            mode === "from_netlist"
              ? phase === "mmmc"
                ? mmmcInputs.filter(Boolean)
                : [
                    b.netlist,
                    b.tech_lef,
                    ...b.cell_lefs,
                    ...mmmcInputs,
                    ...(phase === "floorplan" ? [b.floorplan_init.pin_assignment_file] : []),
                  ].filter(Boolean)
              : [
                  b.netlist,
                  b.tech_lef,
                  ...b.cell_lefs,
                  b.mmmc_file,
                  b.floorplan_def,
                  b.scan_def,
                  b.global_connect_file,
                  b.streamout_map,
                ].filter(Boolean);
          const resolvedInputs = {};
          for (const file2 of [...new Set(configured)]) {
            const source = path3.resolve(project.root, file2);
            const destination = `input/backend/${files.length}-${path3.basename(file2)}`;
            try {
              await freeze(source, destination, "innovus_input");
            } catch (error62) {
              const code = rcFiles.includes(file2)
                ? "MISSING_RCMODEL"
                : libertyFiles.includes(file2)
                  ? "MISSING_LIBERTY"
                  : sdcFiles.includes(file2)
                    ? "MISSING_SDC"
                    : file2 === b.tech_lef
                      ? "MISSING_TECH_LEF"
                      : file2 === b.netlist
                        ? "MISSING_NETLIST"
                        : "MISSING_BACKEND_INPUT";
              throw new Error(`${code}: ${String(error62)}`);
            }
            resolvedInputs[file2] = path3.posix.basename(destination);
          }
          const get = (file2) => (file2 ? resolvedInputs[file2] : "");
          if (mode === "from_netlist" && phase === "mmmc") {
            const content = renderMmmc(b.mmmc_config, (file2) => {
              const snapshot2 = resolvedInputs[file2];
              if (!snapshot2)
                throw new Error(
                  `MISSING_MMMC_INPUT: MMMC \u5F15\u7528\u4E86\u672A\u5FEB\u7167\u7684\u8F93\u5165 ${file2}`,
                );
              return path3.posix.join("..", "input", "backend", snapshot2);
            });
            await put("backend/generated_mmmc.tcl", content, "innovus_mmmc");
            await put("project.json", JSON.stringify(project, null, 2), "project_configuration");
            const bundle3 = {
              schemaVersion: 1,
              projectId: project.id,
              projectRevision: project.revision,
              generationId: id,
              flowStage: "backend",
              flowDirectory: output2,
              generatedAt: /* @__PURE__ */ new Date().toISOString(),
              executed: false,
              priorOutputsPreserved: true,
              files,
              runRequests: [],
              sourceSummary: {
                backendMode: mode,
                backendPhase: "mmmc",
                inputFiles: files
                  .filter((file2) => file2.role === "innovus_input")
                  .map(({ destination, sha256, size, source }) => ({
                    destination,
                    sha256,
                    size,
                    source,
                  })),
                unsupportedEvidence:
                  "Standalone MMMC Tcl generation only validates configuration references and snapshots. It does not prove Liberty/PVT/RC compatibility, SDC coverage, Innovus acceptance or signoff.",
              },
            };
            return await commit(bundle3);
          }
          let mmmc = get(b.mmmc_file);
          if (mode === "from_netlist") {
            const content = renderMmmc(b.mmmc_config, get);
            await put("input/backend/generated_mmmc.tcl", content, "innovus_mmmc");
            mmmc = "generated_mmmc.tcl";
          }
          const generated2 = renderBackend(
            project,
            {
              netlist: get(b.netlist),
              techLef: get(b.tech_lef),
              cellLefs: b.cell_lefs.map(get),
              mmmc,
              floorplanDef: mode === "from_existing_floorplan" ? get(b.floorplan_def) : "",
              scanDef: get(b.scan_def) || undefined,
              globalConnect: get(b.global_connect_file) || undefined,
              streamoutMap: get(b.streamout_map) || undefined,
              pinAssignmentFile: get(b.floorplan_init.pin_assignment_file) || undefined,
              floorplanInit: b.floorplan_init,
            },
            mode,
            phase,
          );
          for (const row of generated2) await put(row.destination, row.content, row.role);
          await put("project.json", JSON.stringify(project, null, 2), "project_configuration");
          let runRequests;
          if (mode === "from_netlist" && phase === "inventory") {
            runRequests = [
              {
                tool: "innovus",
                bundleDirectory: output2,
                args: ["-files", "flow/backend/inspect_macro_instances.tcl"],
                expectedArtifacts: ["flow/backend/reports/macro_instances.rpt"],
              },
            ];
          } else if (mode === "from_netlist") {
            runRequests = [
              {
                tool: "innovus",
                bundleDirectory: output2,
                args: ["-files", "flow/backend/00_floorplan_from_netlist.tcl"],
                expectedArtifacts: [
                  "flow/backend/data/floorplan_candidate.def",
                  "flow/backend/data/floorplan_rebuild.tcl",
                  "flow/backend/reports/00_floorplan_from_netlist/floorplan_check.rpt",
                  "flow/backend/reports/00_floorplan_from_netlist/core_box.rpt",
                ],
              },
            ];
          } else {
            const expected2 = ["flow/backend/reports/09_chipfinish/*"];
            if (b.output_def) expected2.push(`flow/backend/data/${b.top_cell}.def`);
            if (b.output_netlist) expected2.push(`flow/backend/data/${b.top_cell}.vg`);
            if (b.output_gds) expected2.push(`flow/backend/data/${b.top_cell}.gds`);
            runRequests = [
              {
                tool: "innovus",
                bundleDirectory: output2,
                args: ["-files", "flow/backend/inspect_macro_instances.tcl"],
                expectedArtifacts: ["flow/backend/reports/macro_instances.rpt"],
              },
              {
                tool: "innovus",
                bundleDirectory: output2,
                args: ["-files", "flow/backend/run_backend.tcl"],
                expectedArtifacts: expected2.filter((item) => !item.endsWith("/*")),
              },
            ];
          }
          const bundle2 = {
            schemaVersion: 1,
            projectId: project.id,
            projectRevision: project.revision,
            generationId: id,
            flowStage: "backend",
            flowDirectory: output2,
            generatedAt: /* @__PURE__ */ new Date().toISOString(),
            executed: false,
            priorOutputsPreserved: true,
            files,
            runRequests,
            sourceSummary: {
              backend: b,
              backendMode: mode,
              backendPhase: mode === "from_netlist" ? phase : undefined,
              manualFloorplan: {
                macroPlacements: b.macro_placements.length,
                placeBlockages: b.place_blockages.length,
              },
              inputFiles: files
                .filter((file2) => file2.role === "innovus_input" || file2.role === "innovus_mmmc")
                .map(({ destination, sha256, size, source, role: role2 }) => ({
                  destination,
                  sha256,
                  size,
                  source,
                  role: role2,
                })),
              unsupportedEvidence:
                "Generation does not prove PDK compatibility, Innovus legality, complete macro/Pin planning, DEF recovery, DRC/LVS, timing, power, IR drop or signoff. The from_netlist DEF is named candidate and must be reviewed before a separate from_existing_floorplan flow.",
            },
          };
          return await commit(bundle2);
        }
        const resolved = await resolveInputs(project);
        c.defines = resolved.defines;
        const sourceDestination = (source) =>
          inside(project.rtlRoot, source)
            ? `rtl/${path3.relative(project.rtlRoot, source).split(path3.sep).join("/")}`
            : `rtl/external/${createHash2("sha256").update(path3.dirname(source)).digest("hex").slice(0, 12)}/${path3.basename(source)}`;
        const sourceOverrides = new Map(
          c.source_replacements.map((row) => [safeRelative(row.destination), row]),
        );
        const stageSource = async (source) => {
          const canonical = await realpath2(source);
          if (sourceMap.has(canonical)) return sourceMap.get(canonical);
          const destination = sourceDestination(path3.resolve(source)),
            selected =
              sourceOverrides.get(destination.replace(/^rtl\//, "")) ??
              sourceOverrides.get(destination);
          sourceMap.set(canonical, destination);
          await freeze(
            selected ? path3.resolve(project.root, selected.source) : canonical,
            destination,
            "rtl",
            selected?.sha256,
          );
          const content = await readScript(path3.join(temp, destination));
          for (const match of content.matchAll(/^\s*`include\s+"([^"]+)"/gm)) {
            let found = "";
            for (const root of [path3.dirname(canonical), ...resolved.includes, project.rtlRoot]) {
              const candidate = path3.resolve(root, match[1]);
              try {
                if ((await stat3(candidate)).isFile()) {
                  found = candidate;
                  break;
                }
              } catch {}
            }
            if (!found)
              throw new Error(
                `\u65E0\u6CD5\u89E3\u6790 RTL include\uFF1A${match[1]}\uFF08${source}\uFF09`,
              );
            await stageSource(found);
          }
          return destination;
        };
        const sources = [];
        for (const file2 of resolved.sources) sources.push(await stageSource(file2));
        for (const replacement of sourceOverrides.keys())
          if (
            !files.some(
              (file2) =>
                file2.destination === replacement || file2.destination === `rtl/${replacement}`,
            )
          )
            throw new Error(
              `source_replacements \u672A\u5339\u914D\u4EFB\u4F55\u8F93\u5165\uFF1A${replacement}`,
            );
        const includes = /* @__PURE__ */ new Set([
          "rtl",
          ...files
            .filter((file2) => file2.role === "rtl")
            .map((file2) => path3.posix.dirname(file2.destination)),
        ]);
        for (const root of resolved.includes) {
          if (!(await stat3(root)).isDirectory())
            throw new Error(`include \u8DEF\u5F84\u4E0D\u662F\u76EE\u5F55\uFF1A${root}`);
          const walk = async (directory2) => {
            for (const entry of await readdir(directory2, { withFileTypes: true })) {
              if (entry.isSymbolicLink())
                throw new Error(
                  `include \u76EE\u5F55\u5185\u4E0D\u5141\u8BB8\u7B26\u53F7\u94FE\u63A5\uFF1A${entry.name}`,
                );
              if (files.length > 4096)
                throw new Error(
                  "\u8F93\u5165\u5FEB\u7167\u8D85\u8FC7 4096 \u4E2A\u6587\u4EF6\uFF0C\u8BF7\u6536\u7A84 include \u76EE\u5F55",
                );
              const file2 = path3.join(directory2, entry.name);
              if (entry.isDirectory()) {
                if (
                  ![".git", "node_modules", "work", "eda-jobs", "eda-scripts"].includes(entry.name)
                )
                  await walk(file2);
              } else if (/\.(svh|vh|h|inc|mem|hex|dat)$/i.test(entry.name))
                await stageSource(file2);
            }
          };
          await walk(root);
          includes.add(
            path3.posix.dirname(sourceDestination(path3.join(root, "__include_anchor__"))),
          );
        }
        if (!project.targetLibraries.length)
          throw new Error("\u672A\u914D\u7F6E DC \u76EE\u6807 DB \u5E93");
        const libraries = [],
          linkLibraries = [];
        for (const [values, outputValues, role2] of [
          [project.targetLibraries, libraries, "target_library"],
          [c.link_libraries, linkLibraries, "link_library"],
        ])
          for (const file2 of values)
            outputValues.push(
              await freeze(
                path3.resolve(project.root, file2),
                `input/libraries/${files.length}-${path3.basename(file2)}`,
                role2,
              ),
            );
        let constraint = "input/constraints.sdc";
        const timingScript = project.scripts.find(
          (script) => script.enabled && script.generatedRole === "timing_constraints",
        );
        const constraintOverride = c.tcl_overrides.find((row) => row.destination === constraint);
        if (constraintOverride)
          await freeze(
            path3.resolve(project.root, constraintOverride.source),
            constraint,
            "constraints",
            constraintOverride.sha256,
          );
        else if (c.constraint_file)
          await freeze(path3.resolve(project.root, c.constraint_file), constraint, "constraints");
        else if (timingScript) {
          const saved =
            timingScript.sourceMode === "file" && timingScript.path
              ? await readScript(path3.resolve(project.root, timingScript.path))
              : timingScript.content;
          const customized =
            !timingScript.generatedHash ||
            createHash2("sha256").update(saved).digest("hex") !== timingScript.generatedHash;
          await put(constraint, customized ? saved : timingSdc(project), "constraints");
        } else await put(constraint, timingSdc(project), "constraints");
        const extensions = {};
        for (const script of project.scripts
          .filter(
            (row) =>
              row.enabled && row.usage !== "driver" && row.generatedRole !== "timing_constraints",
          )
          .sort((a, b) => a.sortOrder - b.sortOrder)) {
          if (script.kind === "sh")
            throw new Error(
              "Shell \u6269\u5C55\u4E0D\u80FD\u4F5C\u4E3A Tcl \u9636\u6BB5 source\uFF0C\u8BF7\u4F7F\u7528\u9A8C\u8BC1\u9002\u914D\u811A\u672C",
            );
          const destination = `extensions/${script.sortOrder}-${script.id}.${script.kind}`;
          if (script.sourceMode === "file") {
            if (!script.path)
              throw new Error(
                `\u6587\u4EF6\u811A\u672C\u7F3A\u5C11\u8DEF\u5F84\uFF1A${script.name}`,
              );
            await freeze(path3.resolve(project.root, script.path), destination, "extension");
          } else await put(destination, script.content, "extension");
          (extensions[script.stage] ??= []).push(destination);
        }
        const inputs = {
          sources,
          libraries,
          linkLibraries,
          includes: [...includes],
          constraint,
          extensions,
          atpgModels: [],
        };
        const adapter = async (file2, name2) =>
          file2
            ? freeze(
                path3.resolve(project.root, file2),
                `adapters/${name2}${path3.extname(file2) || ".tcl"}`,
                "adapter",
              )
            : undefined;
        if (c.modules.mbist && (stage === "full" || stage.startsWith("mbist_")))
          inputs.mbistInsertion = await adapter(c.mbist.insertion_script, "mbist_insert");
        if (stage === "mbist_simulation") {
          inputs.mbistSimulation = await adapter(c.mbist.simulation_script, "mbist_sim");
          if (!inputs.mbistSimulation)
            throw new Error(
              "MBIST \u4EFF\u771F\u9700\u8981\u767B\u8BB0\u5382\u5546\u9A8C\u8BC1\u811A\u672C",
            );
        }
        const generated = [
          {
            destination: "agent_dc.tcl",
            kind: "tcl",
            content: renderDc(project, inputs, stage, options.drcRepairMode),
            role: "dc_driver",
          },
        ];
        if (stage === "full" && c.modules.atpg) {
          inputs.atpgScript = await adapter(c.atpg.script, "atpg");
          for (const model of c.atpg.cell_models)
            inputs.atpgModels.push(
              await freeze(
                path3.resolve(project.root, model),
                `input/atpg/${inputs.atpgModels.length}-${path3.basename(model)}`,
                "atpg_model",
              ),
            );
          generated.push({
            destination: "agent_atpg.tcl",
            kind: "tcl",
            content: renderAtpg(project, inputs),
            role: "atpg_driver",
          });
        }
        const hasOutputs = !["read_link", "drc_check", "pre_insertion"].includes(stage);
        if (c.modules.timing && hasOutputs)
          generated.push({
            destination: "agent_timing.tcl",
            kind: "tcl",
            content: renderTiming(
              project,
              inputs,
              c.modules.scan && ["full", "scan_insertion"].includes(stage),
            ),
            role: "timing_driver",
          });
        if (stage === "mbist_simulation")
          generated.push({
            destination: "agent_mbist_sim.sh",
            kind: "sh",
            role: "mbist_simulation",
            content: `#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec sh ${shellWord(inputs.mbistSimulation || "")}
`,
          });
        if (c.modules.verification) {
          const file2 = c.adapters.verification;
          if (!file2)
            throw new Error(
              "\u542F\u7528\u4E86\u9A8C\u8BC1\u6A21\u5757\u4F46\u6CA1\u6709\u767B\u8BB0\u9A8C\u8BC1\u9002\u914D\u811A\u672C",
            );
          const snapshot2 = await adapter(file2, "verification");
          generated.push({
            destination: "agent_verification.sh",
            kind: "sh",
            role: "verification",
            content: `#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec sh ${shellWord(snapshot2 || "")}
`,
          });
        }
        const overrides = new Map(
          c.tcl_overrides.map((row) => [safeRelative(row.destination), row]),
        );
        for (const row of generated) {
          const override2 = overrides.get(row.destination);
          if (override2)
            await freeze(
              path3.resolve(project.root, override2.source),
              row.destination,
              row.role,
              override2.sha256,
            );
          else {
            if (row.kind === "tcl") parseTcl(row.content);
            await put(
              row.destination,
              row.kind === "tcl"
                ? `cd [file dirname [file normalize [info script]]]
${row.content}`
                : row.content,
              row.role,
            );
          }
        }
        for (const destination of overrides.keys())
          if (
            destination !== constraint &&
            !generated.some((row) => row.destination === destination)
          )
            throw new Error(`tcl_overrides \u76EE\u6807\u672A\u751F\u6210\uFF1A${destination}`);
        await put(
          "input/rtl.f",
          [
            ...c.defines.map((value) => `+define+${value}`),
            ...[...includes].map((value) => `+incdir+${JSON.stringify(value)}`),
            ...sources.map((value) => JSON.stringify(value)),
          ].join("\n") + "\n",
          "filelist",
        );
        await put("project.json", JSON.stringify(project, null, 2), "project_configuration");
        const expected = ["flow/reports/check_design.rpt"];
        if (stage !== "read_link")
          expected.push(
            "flow/reports/synthesis_qor.rpt",
            "flow/reports/synthesis_timing.rpt",
            "flow/synthesis/netlist.v",
            "flow/synthesis/design.ddc",
            "flow/synthesis/constraints.sdc",
          );
        if (
          c.modules.scan &&
          ["drc_check", "pre_insertion", "scan_insertion", "full"].includes(stage)
        )
          expected.push("flow/reports/pre_dft_drc.rpt");
        if (c.modules.scan && ["pre_insertion", "scan_insertion", "full"].includes(stage))
          expected.push("flow/reports/preview_dft.rpt");
        if (c.modules.scan && ["scan_insertion", "full"].includes(stage))
          expected.push(
            "flow/reports/post_dft_drc.rpt",
            "flow/mapped_scan/netlist.v",
            "flow/mapped_scan/design.spf",
          );
        if (c.modules.mbist && (stage === "full" || stage.startsWith("mbist_")))
          expected.push("flow/mapped_mbist/netlist.v", "flow/mapped_mbist/design.ddc");
        const bundle = {
          schemaVersion: 1,
          projectId: project.id,
          projectRevision: project.revision,
          generationId: id,
          flowStage: stage,
          flowDirectory: output2,
          generatedAt: /* @__PURE__ */ new Date().toISOString(),
          executed: false,
          priorOutputsPreserved: true,
          files,
          runRequests: [
            {
              tool: "dc",
              bundleDirectory: output2,
              args: ["-f", "flow/agent_dc.tcl"],
              expectedArtifacts: expected,
            },
            ...(generated.some((row) => row.role === "timing_driver")
              ? [
                  {
                    tool: "pt",
                    bundleDirectory: output2,
                    args: ["-f", "flow/agent_timing.tcl"],
                    expectedArtifacts: ["flow/reports/sta_setup.rpt", "flow/reports/sta_hold.rpt"],
                  },
                ]
              : []),
          ],
          sourceSummary: {
            rtlFiles: sources,
            libraries,
            script_generation: c.generation,
            modules: c.modules,
            drc_repair_mode: options.drcRepairMode ?? "none",
            unsupportedEvidence:
              "Generation does not verify tool versions, licenses, DRC, timing, area, power or coverage.",
          },
        };
        for (const file2 of files) {
          const target = path3.join(output2, file2.destination);
          const parent = path3.dirname(target);
          await mkdir3(parent, { recursive: true });
          if (!inside(output2, await realpath2(parent)))
            throw new Error(
              "\u751F\u6210\u76EE\u6807\u5B58\u5728\u8D8A\u754C\u7B26\u53F7\u94FE\u63A5",
            );
          await writeFileAtomic(target, await readFile3(path3.join(temp, file2.destination)), {
            mode: 384,
          });
        }
        await writeFileAtomic(
          path3.join(output2, "manifest.json"),
          JSON.stringify({ ...bundle, files: files.map(({ content, ...row }) => row) }, null, 2),
          { mode: 384 },
        );
        return bundle;
      } finally {
        await rm2(temp, { recursive: true, force: true });
      }
    },
    { signal: options.signal },
  );
}

// src/eda-project/project-import.ts
import path4 from "node:path";
function importProjectDocument(document, baseDirectory) {
  const rows = Array.isArray(document?.projects)
    ? document.projects
    : [document?.project ?? document];
  if (!rows.length || rows.length > 256)
    throw new Error(
      "\u5BFC\u5165\u6587\u4EF6\u5FC5\u987B\u5305\u542B 1\u2013256 \u4E2A\u9879\u76EE",
    );
  return rows.map((row) => {
    if (!row || typeof row !== "object" || !row.name)
      throw new Error("\u9879\u76EE JSON \u7F3A\u5C11 name");
    const root = path4.resolve(baseDirectory, String(row.root || row.workspace || "."));
    if (row.toolbox && row.design)
      return {
        project: normalizeProject({
          ...row,
          root,
          rtlRoot: path4.resolve(root, row.rtlRoot || "."),
          workspace: path4.resolve(baseDirectory, row.workspace),
        }),
        warnings: [],
      };
    const metadata = row.metadata ?? {},
      exec = metadata.dft_execution ?? row.dftExecution ?? {},
      modules = metadata.flow_modules ?? row.flowModules ?? {};
    const workspace = exec.workspace_path
      ? path4.resolve(
          baseDirectory,
          exec.workspace_path,
          `${row.id || "project"}${exec.workspace_suffix ? `_${exec.workspace_suffix}` : ""}`,
        )
      : path4.join(root, "work", row.id || newEdaId("import"));
    const project = defaultEdaProject(workspace),
      c = defaultToolbox(),
      warnings = [];
    const known = (values, defaults, label) => {
      const result = { ...defaults };
      for (const [key, value] of Object.entries(values ?? {})) {
        if (key in result) result[key] = value;
        else
          warnings.push(
            `${label}.${key} \u5DF2\u4FDD\u7559\u5728\u539F\u59CB\u5143\u6570\u636E\u4E2D\uFF0C\u5C1A\u672A\u4F5C\u4E3A\u751F\u6210\u53C2\u6570\u4F7F\u7528`,
          );
      }
      return result;
    };
    c.language = exec.language || "sverilog";
    c.source_files = exec.source_files || [];
    c.filelist = exec.filelist || "";
    c.constraint_file = exec.constraint_file || "";
    c.include_directories = exec.include_directories || [];
    c.link_libraries = exec.macro_library_files || [];
    const synthesis = exec.synthesis_settings || {},
      timing = exec.timing_settings || synthesis;
    c.compile_command = synthesis.compile_command || exec.compile_command || "compile_ultra";
    c.timing = known(timing, c.timing, "timing");
    c.generation = known(exec.script_generation, c.generation, "script_generation");
    c.modules = {
      ...c.modules,
      scan: modules.scan === true || (modules.dft === true && modules.scan !== false),
      mbist: modules.mbist === true,
      atpg: modules.atpg === true,
      timing: modules.timing !== false,
    };
    c.scan = {
      ...c.scan,
      reset: exec.reset || exec.reset_port || "",
      reset_kind: exec.reset_kind || "none",
      reset_active_state: exec.reset_active_state ?? 0,
      port_mode: exec.scan_port_mode || "auto",
      scan_enable: exec.scan_enable_port || "",
      enable_active_state: exec.scan_enable_active_state ?? 1,
      chain_count: exec.scan_chain_count || 1,
      max_chain_length: exec.max_chain_length || 500,
      test_mode: exec.test_mode_port || "",
      ports: (exec.scan_ports || []).map((p) => ({
        input: p.input || p.scan_in,
        output: p.output || p.scan_out,
      })),
    };
    const atpg = exec.atpg_settings || exec.atpg || {};
    c.atpg = {
      ...c.atpg,
      backend: atpg.backend || "testmax",
      cell_models: atpg.cell_model_files || [],
      script: atpg.dofile || atpg.script || "",
      fault_models: atpg.fault_models || ["stuck_at"],
      abort_limit: atpg.abort_limit || 100,
    };
    for (const key of ["tcl_overrides", "source_replacements"])
      c[key] = (exec[key] || []).map((item) => ({
        source: item.source || item.file,
        destination: item.destination,
        sha256: item.sha256,
      }));
    const scripts = (exec.script_toolbox?.scripts || []).map((script, i) => ({
      id: script.script_id || newEdaId("eda-script"),
      name: script.name,
      stage: script.stage,
      kind: script.kind || "tcl",
      path: script.path || undefined,
      content: script.content || "",
      enabled: script.enabled !== false,
      sortOrder: script.sort_order ?? i,
      sourceMode: script.path && !script.content ? "file" : "inline",
      usage: "extension",
      generatedRole: script.generated_role,
      generatedHash: script.generated_content_sha256,
      createdAt: script.created_at || project.createdAt,
      updatedAt: script.updated_at || project.updatedAt,
    }));
    const targets = (metadata.metric_targets || exec.metric_targets || []).map((target) => ({
      id: target.id || newEdaId("target"),
      metric: target.metric,
      operator: target.operator || ">=",
      threshold: target.threshold,
      unit: target.unit || METRIC_CATALOG.find((row2) => row2.id === target.metric)?.unit || "",
      enabled: target.enabled !== false,
      faultModel: target.fault_model || "",
      qualifier: target.qualifier || "",
    }));
    return {
      project: normalizeProject({
        ...project,
        id: row.id || project.id,
        name: row.name,
        root,
        rtlRoot: path4.resolve(root, row.rtl_root || row.rtlRoot || "."),
        description: row.description || "",
        kind: row.kind || "digital-ic",
        goal: row.goal || "",
        notes: row.notes || "",
        relatedDocuments: row.related_documents || row.relatedDocuments || [],
        technology: row.library_profile || row.libraryProfile || "",
        design: {
          top: row.top || "top",
          clock: exec.clock || exec.clock_port || "clk",
          periodNs: exec.clock_period_ns || 10,
        },
        targetLibraries: [
          row.library_file || row.libraryFile,
          ...(exec.target_libraries || []),
        ].filter(Boolean),
        toolbox: c,
        scripts,
        targets: targets.length ? targets : project.targets,
        legacy: structuredClone(row),
      }),
      warnings,
    };
  });
}

export {
  EdaProjectStore,
  EDA_STAGES,
  EDA_KINDS,
  METRIC_CATALOG,
  FLOW_STAGES,
  readScript,
  defaultEdaProject,
  generateBundle,
  importProjectDocument,
  normalizeProject,
  workflowTaskBrief,
};

export class ProjectScripts {
  constructor(store, project, workingDirectory) {
    this.store = store;
    this.record = project;
    this.baseDirectory = workingDirectory;
  }
  async project() {
    return this.record;
  }
  async directory() {
    return this.baseDirectory;
  }
  async script(action, args, exec = {}) {
    const project = await this.project(args, exec),
      key = project.id;
    const read = async () => {
      const script = project.scripts.find((row) => row.id === args.scriptId);
      if (!script) throw new Error(`EDA_SCRIPT_NOT_FOUND: ${args.scriptId}`);
      const content =
        script.sourceMode === "file" && script.path
          ? await readScript(path6.resolve(project.root, script.path))
          : script.content;
      return {
        ...script,
        content,
        parameters: script.kind === "sh" ? [] : extractParameters(content),
      };
    };
    if (action === "list")
      return {
        projectId: key,
        scripts: project.scripts.map(({ content, ...script }) => ({
          ...script,
          contentBytes: Buffer.byteLength(content),
        })),
      };
    if (action === "read") return { script: await read() };
    if (action === "save")
      return this.store.upsertScript(key, {
        ...args.script,
        ...args,
        id: args.scriptId || args.script?.id,
      });
    if (action === "delete") return this.store.removeScript(key, args.scriptId);
    if (action === "reorder") return this.store.reorderScripts(key, args.scriptIds);
    if (action === "extract")
      return { parameters: extractParameters(args.content ?? (await read()).content) };
    if (action === "apply_parameters") {
      const script = await read(),
        applied = applyParameters(
          typeof args.content === "string" ? args.content : script.content,
          args.values,
        );
      const result = await this.store.upsertScript(key, {
        ...script,
        content: applied.content,
        sourceMode: "inline",
      });
      return { ...result, parameters: applied.parameters, applied: applied.applied };
    }
    if (action === "generate") {
      const preview = structuredClone(project);
      if (["synthesis", "dft"].includes(args.stage)) {
        const resolved = await resolveInputs(project);
        preview.toolbox.source_files = resolved.sources;
        preview.toolbox.include_directories = resolved.includes;
        preview.toolbox.defines = resolved.defines;
      }
      const generated = generateEdaScript(preview, args.stage);
      if (!args.save) return { generated, saved: false };
      if (args.stage === "constraints")
        return { generated, saved: true, ...(await this.script("sync_timing", args, exec)) };
      return {
        generated,
        saved: true,
        ...(await this.store.upsertScript(key, {
          name: args.name || `${args.stage}.${generated.kind}`,
          stage: args.stage,
          kind: generated.kind,
          content: generated.content,
          usage: "driver",
        })),
      };
    }
    if (action === "sync_timing") {
      const old = project.scripts.find((row) => row.generatedRole === "timing_constraints"),
        hash2 = (value) => createHash3("sha256").update(value).digest("hex");
      if (old?.generatedHash && hash2(old.content) !== old.generatedHash && !args.force)
        return {
          project,
          script: old,
          status: "customized_preserved",
          message:
            "\u5DF2\u4FDD\u7559\u4EBA\u5DE5\u4FEE\u6539\uFF1B\u672A\u7528\u8868\u5355\u8986\u76D6\u3002",
        };
      const content = timingSdc(project);
      return {
        ...(await this.store.upsertScript(key, {
          ...old,
          name: old?.name && /^[\x20-\x7e]+$/.test(old.name) ? old.name : "timing_constraints.sdc",
          stage: "constraints",
          kind: "sdc",
          content,
          generatedRole: "timing_constraints",
          generatedHash: hash2(content),
          sourceMode: "inline",
          usage: "extension",
        })),
        status: "generated",
      };
    }
    if (action === "generated_edit") {
      const directory = await realpath3(String(args.directory)),
        destination = safeRelative(String(args.destination));
      const manifest = JSON.parse(await readFile5(path6.join(directory, "manifest.json"), "utf8"));
      if (
        manifest.projectId !== project.id ||
        !manifest.files.some(
          (row) =>
            row.destination === destination &&
            ["dc_driver", "timing_driver", "atpg_driver", "constraints"].includes(row.role),
        )
      )
        throw new Error(
          "\u53EA\u80FD\u4FEE\u6539\u672C\u9879\u76EE\u751F\u6210\u6E05\u5355\u4E2D\u7684\u9A71\u52A8\u6216\u7EA6\u675F\u811A\u672C",
        );
      const file2 = path6.join(directory, destination);
      if ((await fileHash(file2)) !== args.expectedHash)
        throw new Error(
          "\u751F\u6210\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6",
        );
      if (typeof args.content !== "string" || Buffer.byteLength(args.content) > 4 * 1024 * 1024)
        throw new Error("\u811A\u672C\u5185\u5BB9\u65E0\u6548\u6216\u8FC7\u5927");
      const actual = await realpath3(file2);
      if (actual !== file2)
        throw new Error(
          "\u751F\u6210\u6587\u4EF6\u4E0D\u5141\u8BB8\u901A\u8FC7\u7B26\u53F7\u94FE\u63A5\u7F16\u8F91",
        );
      const hash2 = createHash3("sha256").update(args.content).digest("hex");
      const source = path6.join(project.workspace, "eda-overrides", project.id, destination);
      await writeFileAtomic(source, args.content, { mode: 384 });
      const saved = await this.store.update(project.id, (row) => {
        row.toolbox.tcl_overrides = [
          ...row.toolbox.tcl_overrides.filter((item) => item.destination !== destination),
          { source, destination, sha256: hash2 },
        ];
      });
      return { project: saved, source, destination, sha256: hash2 };
    }
    if (action === "file_read" || action === "file_save") {
      const file2 = path6.resolve(project.root, String(args.path || ""));
      if (!/\.(tcl|sdc|do|sh)$/i.test(file2))
        throw new Error("\u4EC5\u652F\u6301 Tcl / SDC / DO / Shell \u6587\u4EF6");
      const content = await readScript(file2);
      if (action === "file_read")
        return {
          path: file2,
          content,
          parameters: /\.sh$/i.test(file2) ? [] : extractParameters(content),
          sha256: createHash3("sha256").update(content).digest("hex"),
        };
      if (
        !project.scripts.some(
          (script) => script.path && path6.resolve(project.root, script.path) === file2,
        )
      )
        throw new Error(
          "\u5199\u5165\u524D\u8BF7\u5148\u5C06\u6B64\u6587\u4EF6\u767B\u8BB0\u4E3A\u9879\u76EE\u811A\u672C",
        );
      if (args.expectedHash !== createHash3("sha256").update(content).digest("hex"))
        throw new Error("\u6587\u4EF6\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6");
      if (typeof args.content !== "string" || Buffer.byteLength(args.content) > 4 * 1024 * 1024)
        throw new Error("\u811A\u672C\u5185\u5BB9\u65E0\u6548\u6216\u8D85\u8FC7 4 MiB");
      await writeFileAtomic(file2, args.content, { mode: 384 });
      return { path: file2, sha256: createHash3("sha256").update(args.content).digest("hex") };
    }
    if (action === "wrapper" || action === "export") {
      const ordered = project.scripts
          .filter((row) => row.enabled)
          .sort((a, b) => a.sortOrder - b.sortOrder),
        blocks = ["# Ordered extensions only; this is not the complete EDA flow driver."];
      const files = ordered.map((script, i) => ({
        script,
        destination: `extensions/${i}-${script.id}.${script.kind}`,
      }));
      for (const { script, destination } of files) {
        if (script.kind === "sh") continue;
        blocks.push(
          `# ${script.name.replace(/[\r\n]/g, " ")}`,
          action === "export" || (script.sourceMode === "file" && script.path)
            ? `source ${tclWord(action === "export" ? destination : path6.resolve(project.root, script.path))}`
            : script.content,
        );
      }
      if (action === "wrapper")
        return {
          content: blocks.join("\n") + "\n",
          enabledCount: ordered.length,
          completeFlow: false,
        };
      const base = await this.directory(project, exec),
        directory = path6.resolve(
          args.directory || path6.join(base, "eda-scripts", project.id, "extensions-export"),
        );
      const relative = path6.relative(base, directory);
      if (!relative || relative.startsWith("..") || path6.isAbsolute(relative))
        throw new Error(
          "\u5BFC\u51FA\u76EE\u5F55\u987B\u4F4D\u4E8E\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u7684\u5B50\u76EE\u5F55",
        );
      const written = [];
      for (const { script, destination } of files) {
        const content =
          script.sourceMode === "file" && script.path
            ? await readScript(path6.resolve(project.root, script.path))
            : script.content;
        const file2 = path6.join(directory, safeRelative(destination));
        await writeFileAtomic(file2, content, { mode: 384 });
        written.push({ file: file2, sha256: createHash3("sha256").update(content).digest("hex") });
      }
      await writeFileAtomic(path6.join(directory, "extensions.tcl"), blocks.join("\n") + "\n", {
        mode: 384,
      });
      return { directory, written, completeFlow: false };
    }
    throw new Error(`\u672A\u77E5\u811A\u672C\u64CD\u4F5C\uFF1A${action}`);
  }
}
