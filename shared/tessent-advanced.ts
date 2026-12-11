import { z } from "zod";
import { tessentVariables } from "./tessent-variables.gen.js";

const word = z
  .string()
  .max(4096)
  .refine((value) => !value.includes("\0"));
const words = z.array(word.min(1)).max(512);
const row = (...columns: string[]) =>
  z.tuple(columns.map((label) => word.min(1).describe(label)) as [typeof word, ...(typeof word)[]]);

const rows = {
  "config,subblock_list": row("Module", "TSDB directory", "Design ID", "View"),
  "mbist,clock_define": row("Clock", "Period with unit", "Label"),
  "mbist,tap_ports": row("TAP role", "Port"),
  "mbist,profile_assignments": row("Pattern target", "Profile"),
  "mbist,time_multipliers": row("Pattern target", "Multiplier"),
  "occ,clock_intercepts": row("Controller ID", "Clock intercept"),
  "atpg,static_signals": row("Signal", "Value"),
  "reta,subblock_list": row("Module", "TSDB directory", "Design ID"),
} as const;

const lists = new Set([
  "config,def",
  "config,is_hard_module",
  "config,compilation_options",
  "config,dc_before_compile",
  "config,dc_after_compile",
  "mbist,expected_instances",
  "mbist,unbsdl_port",
  "mbist,pattern_targets",
  "mbist,setup_patterns",
  "mbist,eco_before_drc",
  "mbist,mem_lvlib",
  "mbist,mem_v",
  "mbist,scan_ip_v",
  "sim,verilog_models",
  "edt,channel_in",
  "edt,channel_out",
  "scan,mem_tcd_scan",
  "scan,drc_warning_rules",
  "atpg,mem_std_celllib",
  "atpg,mem_std_v",
]);
const numeric = new Set([
  "mbist,max_power_per_step",
  "mbist,max_memories_per_step",
  "mbist,max_steps_per_controller",
  "mbist,max_test_time_per_controller",
  "mbist,use_multicycle_paths_period_threshold",
]);
const choices: Record<string, [string, ...string[]]> = {
  "config,design_syn_tool": ["DC"],
  "mbist,defaults_api": ["config_value", "defaults_value"],
  "mbist,bisr_policy": ["auto", "on", "off"],
  "mbist,use_multicycle_paths": ["auto", "on", "off"],
  "mbist,pattern_usage": ["signoff", "manufacturing"],
  "mbist,reduced_address_count": ["off", "on"],
  "reta,fault_type": ["stuck", "transition"],
};

function variableType(key: string, name: string, fallback: string): z.ZodType {
  const fields = rows[key as keyof typeof rows];
  if (fields) return z.array(fields).max(512);
  if (key === "edt,longest_chain_range")
    return z.tuple([
      z.number().int().positive().describe("Minimum"),
      z.number().int().positive().describe("Maximum"),
    ]);
  if (lists.has(key) || name.startsWith("commands_")) return words;
  if (choices[key]) return z.enum(choices[key]);
  if (["yes", "no"].includes(fallback) || name === "TEV_ENV_GEN_ONLY") return z.boolean();
  if (/^\d+$/.test(fallback)) return z.number().int().nonnegative();
  if (numeric.has(key)) return z.number().nonnegative();
  return word;
}

const groups: Record<string, Record<string, z.ZodType>> = {};
for (const [group, name, fallback, hint] of tessentVariables) {
  const key = `${group},${name}`;
  const schema = variableType(key, name, fallback);
  (groups[group] ??= {})[name] = schema.describe(hint).optional();
}

export const tessentAdvanced = z.strictObject(
  Object.fromEntries(
    Object.entries(groups).map(([name, fields]) => [name, z.strictObject(fields).optional()]),
  ),
);
