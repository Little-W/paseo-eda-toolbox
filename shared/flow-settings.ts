import { z } from "zod";
import { tessentSettings } from "./tessent.js";

const text = z
  .string()
  .max(4096)
  .refine((v) => !v.includes("\0"), "\u6587\u672C\u4E0D\u80FD\u5305\u542B NUL");
const num = z.number().finite();
const nonnegative = num.min(0);
const positive = num.positive();
const strings = z.array(text).max(512).default([]);
const nullableNumber = nonnegative.nullable().default(null);
const edges = z
  .tuple([nonnegative, nonnegative])
  .refine(([a, b]) => a < b, "\u65F6\u949F\u8FB9\u6CBF\u5FC5\u987B\u9012\u589E");
const generationSchema = z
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
const timingSchema = z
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
const override = z
  .object({
    source: text.min(1),
    destination: text.min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  })
  .strict();
const synthesisSchema = z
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
const reportSchema = z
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
export const mmmcSchema = z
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
const floorplanInitSchema = z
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
export const backendSchema = z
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
export const toolboxSchema = z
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
export const designSettings = z.strictObject({
  top: text.min(1),
  clock: text,
  periodNs: positive,
});

export const flowConfiguration = z.strictObject({
  design: designSettings,
  targetLibraries: strings,
  toolbox: toolboxSchema,
  targets: z
    .array(
      z.strictObject({
        id: text.min(1),
        metric: text.min(1),
        operator: z.enum([">=", "<=", "=="]).default(">="),
        threshold: num,
        unit: text,
        enabled: z.boolean().default(true),
        faultModel: text.optional(),
        qualifier: text.optional(),
        customName: text.optional(),
      }),
    )
    .max(128)
    .optional(),
});
