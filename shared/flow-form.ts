import { z } from "zod";
import { flowConfiguration, toolboxSchema } from "./flow-settings.js";
import { tessentVariables } from "./tessent-variables.gen.js";

export type JsonValue = z.output<ReturnType<typeof z.json>>;
export type JsonObject = Record<string, JsonValue>;
export type FieldPath = readonly (string | number)[];

export interface ParameterSchema {
  type?: string;
  enum?: JsonValue[];
  const?: JsonValue;
  default?: JsonValue;
  description?: string;
  properties?: Record<string, ParameterSchema>;
  required?: string[];
  items?: ParameterSchema | false;
  prefixItems?: ParameterSchema[];
  anyOf?: ParameterSchema[];
  oneOf?: ParameterSchema[];
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
}

export const flowParameterSchema = z.toJSONSchema(flowConfiguration, {
  io: "input",
  target: "draft-2020-12",
}) as ParameterSchema;

const fieldsAt = (prefix: string, ...keys: string[]) =>
  keys.map((key) => (prefix ? `${prefix}.${key}` : key));
const allExcept = (prefix: string, ...keys: string[]) =>
  fieldsAt(
    prefix,
    ...Object.keys(schemaAt(prefix)!.properties!).filter((key) => !keys.includes(key)),
  );

export function schemaAt(path: string): ParameterSchema | undefined {
  let schema: ParameterSchema | undefined = flowParameterSchema;
  if (!path) return schema;
  for (const key of path.split(".")) schema = schema?.properties?.[key];
  return schema;
}

export interface ConfigurationPage {
  id: string;
  title: string;
  fields: string[];
}
export interface ConfigurationSection {
  id: string;
  title: string;
  icon: string;
  pages: ConfigurationPage[];
}
const page = (id: string, title: string, fields: string[]): ConfigurationPage => ({
  id,
  title,
  fields,
});
const field = "toolbox";
const synth = "toolbox.synthesis";
const timing = "toolbox.timing";
const backend = "toolbox.backend";
const mmmc = "toolbox.backend.mmmc_config";
const advanced = "toolbox.tessent.advanced";
const routing = fieldsAt(
  backend,
  "power_net",
  "ground_net",
  "global_connect_file",
  "bottom_routing_layer",
  "top_routing_layer",
  "power_grid",
);
const floorplan = fieldsAt(backend, "floorplan_init", "macro_placements", "place_blockages");
const cells = fieldsAt(
  backend,
  "endcap_cells",
  "tap_cell",
  "tap_spacing",
  "tie_high_cell",
  "tie_low_cell",
  "cts_buffer_cells",
  "cts_inverter_cells",
  "cts_gating_cells",
  "cts_logic_cells",
  "cts_target_skew",
  "cts_max_transition",
  "cts_max_capacitance",
  "antenna_diode_cell",
  "filler_cells",
  "decap_cells",
);
const outputs = fieldsAt(backend, "streamout_map", "output_def", "output_netlist", "output_gds");
const physicalInputs = allExcept(
  backend,
  ...[...routing, ...floorplan, ...cells, ...outputs, mmmc].map((key) => key.split(".").at(-1)!),
);
const libraries = [
  "search_paths",
  "synthetic_libraries",
  "operating_condition",
  "operating_library",
  "wire_load_mode",
  "auto_wire_load_selection",
  "dont_use",
  "dont_touch",
];
const delivery = ["svf", "save_elaborated", "verilogout_no_tri", "show_unconnected_pins"];
const clockFields = ["active_mode", "active_stage", "clocks", "generated_clocks", "clock_groups"];
const exceptions = ["case_analysis", "networks", "timing_exceptions", "path_constraints"];
const dftPages: [string, string, string[]][] = [
  ["tessent-insertion", "Tessent settings and synthesis", ["config"]],
  ["tessent-mbist", "Tessent MBIST and boundary scan", ["mbist", "bscan", "sim", "simulation"]],
  ["tessent-edt", "Tessent EDT and OCC", ["edt", "occ"]],
  ["tessent-scan", "Tessent scan and test points", ["scan", "tpi", "scan_tpi"]],
  [
    "tessent-atpg",
    "Tessent ATPG and retargeting",
    ["atpg", "atpg_dc", "atpg_ac", "reta", "reta_ac"],
  ],
  ["tessent-post", "Tessent post-layout test", ["layout", "atpg_post"]],
];

export const configurationSections: ConfigurationSection[] = [
  {
    id: "inputs",
    title: "Design inputs",
    icon: "Files",
    pages: [
      page("rtl", "RTL and top module", [
        "design",
        ...fieldsAt(
          field,
          "language",
          "source_files",
          "filelist",
          "include_directories",
          "defines",
        ),
      ]),
      page("inputs", "Libraries and adapters", [
        "targetLibraries",
        ...fieldsAt(field, "link_libraries", "constraint_file", "adapters"),
      ]),
      page("stages", "Output drivers", fieldsAt(field, "modules")),
    ],
  },
  {
    id: "synthesis",
    title: "Synthesis",
    icon: "Cpu",
    pages: [
      page("synth-libraries", "Libraries and operating conditions", fieldsAt(synth, ...libraries)),
      page("synth-strategy", "Compile and optimization", [
        ...fieldsAt(field, "compile_command"),
        ...fieldsAt("toolbox.generation", "uniquify"),
        ...allExcept(synth, ...libraries, ...delivery, "rtl_parameters", "clock_gating"),
      ]),
      page(
        "synth-rtl",
        "RTL parameters and clock gating",
        fieldsAt(synth, "rtl_parameters", "clock_gating"),
      ),
      page("synth-reports", "Synthesis reports and outputs", [
        ...fieldsAt(synth, ...delivery),
        "toolbox.generation.timing_report_max_paths",
        "toolbox.reports",
      ]),
    ],
  },
  {
    id: "timing",
    title: "Timing constraints",
    icon: "Timer",
    pages: [
      page("clocks", "Clocks and clock groups", fieldsAt(timing, ...clockFields)),
      page(
        "io",
        "I/O delays and electrical limits",
        allExcept(timing, ...clockFields, ...exceptions),
      ),
      page("exceptions", "Timing exceptions and modes", fieldsAt(timing, ...exceptions)),
    ],
  },
  {
    id: "dft",
    title: "DFT and ATPG",
    icon: "ListChecks",
    pages: [
      page("scan", "Scan chains", fieldsAt(field, "scan")),
      page(
        "protocol",
        "DFT test protocol",
        allExcept("toolbox.generation", "uniquify", "timing_report_max_paths", "custom_fields"),
      ),
      page("atpg", "ATPG and MBIST adapters", fieldsAt(field, "atpg", "mbist")),
      page("tessent", "Tessent project inputs", allExcept("toolbox.tessent", "advanced")),
      ...dftPages.map(([id, title, groups]) => page(id, title, fieldsAt(advanced, ...groups))),
    ],
  },
  {
    id: "physical",
    title: "Physical design",
    icon: "Layers",
    pages: [
      page("entry", "Entry and physical inputs", physicalInputs),
      page("floorplan", "Floorplan and macro placement", floorplan),
      page("power", "Power and routing", routing),
      page("cts", "Cells and clock tree", cells),
      page("physical-output", "Physical output files", outputs),
    ],
  },
  {
    id: "mmmc",
    title: "MMMC",
    icon: "GitBranch",
    pages: [
      page("corners", "Library sets and RC corners", fieldsAt(mmmc, "library_sets", "rc_corners")),
      page(
        "sdc",
        "Delay corners and constraints",
        fieldsAt(mmmc, "delay_corners", "constraint_modes"),
      ),
      page(
        "views",
        "Analysis views",
        fieldsAt(mmmc, "analysis_views", "setup_views", "hold_views"),
      ),
    ],
  },
  {
    id: "extensions",
    title: "Script extensions",
    icon: "FileCode",
    pages: [
      page("commands", "Commands and arguments", ["toolbox.generation.custom_fields"]),
      page(
        "overrides",
        "Script and source overrides",
        fieldsAt(field, "tcl_overrides", "source_replacements"),
      ),
    ],
  },
  {
    id: "targets",
    title: "Design targets",
    icon: "Target",
    pages: [page("targets", "Metrics and thresholds", ["targets"])],
  },
];

export function readValue(value: JsonValue | undefined, path: FieldPath): JsonValue | undefined {
  let current = value;
  for (const key of path) {
    if (typeof key === "number" && Array.isArray(current)) current = current[key];
    else if (
      typeof key === "string" &&
      current &&
      typeof current === "object" &&
      !Array.isArray(current)
    )
      current = current[key];
    else return undefined;
  }
  return current;
}

export function writeValue(
  value: JsonValue | undefined,
  path: FieldPath,
  updated: JsonValue | undefined,
): JsonValue | undefined {
  const [key, ...rest] = path;
  if (key === undefined) return updated;
  if (typeof key === "number") {
    const array = Array.isArray(value) ? [...value] : [];
    array[key] = writeValue(array[key], rest, updated) ?? null;
    return array;
  }
  const row = value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  const next = writeValue(row[key], rest, updated);
  if (next === undefined) delete row[key];
  else row[key] = next;
  return row;
}

export function rowSchema(schema: ParameterSchema): ParameterSchema {
  // Unset or empty variants are handled by the form. The editable shape is
  // the non-null branch that declares the most fields.
  const variants = schema.anyOf ?? schema.oneOf;
  if (!variants) return schema;
  const editable =
    variants.find((item) => item.prefixItems?.length) ??
    variants.find((item) => item.type !== "null" && item.type) ??
    variants[0];
  return { ...schema, ...editable };
}

export function initialValue(schema: ParameterSchema): JsonValue {
  const editable = rowSchema(schema);
  if (editable.default !== undefined && editable.default !== null) return editable.default;
  if (editable.enum) return editable.enum[0] ?? null;
  if (editable.const !== undefined) return editable.const;
  if (editable.type === "object") {
    const fields = editable.properties ?? {};
    return Object.fromEntries(
      Object.entries(fields).flatMap(([key, child]) =>
        child.default !== undefined || editable.required?.includes(key)
          ? [[key, initialValue(child)]]
          : [],
      ),
    );
  }
  if (editable.type === "array") return editable.prefixItems?.map(initialValue) ?? [];
  if (editable.type === "boolean") return false;
  if (editable.type === "integer" || editable.type === "number") {
    return (
      editable.minimum ??
      (editable.exclusiveMinimum === undefined ? 0 : editable.exclusiveMinimum + 1)
    );
  }
  return "";
}

export const tessentFieldDefaults = new Map(
  tessentVariables.map(([group, name, fallback]) => [`${advanced}.${group}.${name}`, fallback]),
);

const sdcTiming = ["toolbox", "timing"] as const;
type SdcSelector = "mode" | "stage";
const sdcDefault = { mode: "functional", stage: "synthesis" } as const;

function sdcRows(document: JsonValue | undefined, key: string) {
  const rows = readValue(document, [...sdcTiming, key]);
  return Array.isArray(rows) ? rows : [];
}

export function activeSdcName(document: JsonValue | undefined, kind: SdcSelector) {
  const value = readValue(document, [...sdcTiming, `active_${kind}`]);
  return typeof value === "string" ? value : sdcDefault[kind];
}

export function sdcNames(document: JsonValue | undefined, kind: SdcSelector) {
  const tables = ["path_constraints", "timing_exceptions"];
  if (kind === "mode") tables.unshift("case_analysis");
  return [
    ...new Set(
      [
        sdcDefault[kind],
        activeSdcName(document, kind),
        ...tables.flatMap((table) =>
          sdcRows(document, table).map((entry) => readValue(entry, [kind])),
        ),
      ].filter((value): value is string => typeof value === "string"),
    ),
  ];
}

export function sdcMatches(document: JsonValue | undefined) {
  const mode = activeSdcName(document, "mode");
  const stage = activeSdcName(document, "stage");
  const matchesMode = (row: JsonValue) => (readValue(row, ["mode"]) ?? sdcDefault.mode) === mode;
  const matchesApproved = (row: JsonValue) =>
    matchesMode(row) &&
    (readValue(row, ["stage"]) ?? sdcDefault.stage) === stage &&
    readValue(row, ["approval_status"]) === "approved";
  return {
    caseAnalysis: sdcRows(document, "case_analysis").filter(matchesMode).length,
    pathConstraints: sdcRows(document, "path_constraints").filter(matchesApproved).length,
    exceptions: sdcRows(document, "timing_exceptions").filter(matchesApproved).length,
  };
}

function fillMissing(current: JsonValue | undefined, defaults: JsonValue): JsonValue {
  if (current === undefined || current === "") return defaults;
  if (Array.isArray(current))
    return current.length === 0 && Array.isArray(defaults) ? defaults : current;
  if (
    defaults &&
    typeof defaults === "object" &&
    !Array.isArray(defaults) &&
    current &&
    typeof current === "object"
  ) {
    const result = { ...current };
    for (const [key, value] of Object.entries(defaults))
      result[key] = fillMissing(result[key], value);
    return result;
  }
  return current;
}

function tessentStandardDefaults() {
  const groups: Record<string, JsonObject> = {};
  for (const [group, key, fallback] of tessentVariables) {
    if (!fallback) continue;
    const schema = schemaAt(`toolbox.tessent.advanced.${group}.${key}`);
    const shape = schema && rowSchema(schema);
    let value: JsonValue;
    if (shape?.type === "boolean") value = ["yes", "1"].includes(fallback);
    else if (shape?.type === "integer" || shape?.type === "number") {
      if (!/^\d+$/u.test(fallback)) continue;
      value = Number(fallback);
    } else if (shape?.type === "array") {
      if (group !== "config" || key !== "compilation_options") continue;
      value = [fallback];
    } else if (shape?.type === "string") value = fallback;
    else continue;
    (groups[group] ??= {})[key] = value;
  }
  return { level: "block", mbist: true, advanced: groups };
}

export function fillFlowDefaults(document: JsonObject): JsonObject {
  const defaults = z.json().parse(toolboxSchema.parse({}));
  const toolbox = fillMissing(document.toolbox, defaults) as JsonObject;
  toolbox.tessent = fillMissing(toolbox.tessent, tessentStandardDefaults());
  return { ...document, toolbox };
}
