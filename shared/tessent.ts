import { z } from "zod";

const path = z
  .string()
  .trim()
  .max(4096)
  .refine(
    (value) => [...value].every((character) => character >= " " && character.charCodeAt(0) !== 127),
    "Paths cannot contain control characters",
  );

export const tessentSettings = z.strictObject({
  designName: z
    .string()
    .trim()
    .max(200)
    .regex(/^(?:[A-Za-z_][A-Za-z0-9_]*)?$/)
    .optional(),
  level: z.enum(["block", "top"]).optional(),
  mbist: z.boolean().optional(),
  netlist: path.optional(),
  functionalSdc: path.optional(),
  cellLibrary: path.optional(),
  dcSetup: path.optional(),
  overlay: path.optional(),
});
export type TessentSettings = z.output<typeof tessentSettings>;

export const tessentStages = [
  ["mbist_plan", "MBIST and boundary scan specification", "tessent"],
  ["mbist_pattern_plan", "MBIST pattern specification preview", "tessent"],
  ["mbist", "MBIST and boundary scan insertion", "tessent"],
  ["dc_mbist", "DC synthesis after MBIST", "tclsh"],
  ["accept_dc_mbist", "Register externally synthesized MBIST netlist", "tclsh"],
  ["edt_plan", "EDT and OCC specification", "tessent"],
  ["edt", "EDT and OCC insertion", "tessent"],
  ["dc_edt", "DC synthesis after EDT and OCC", "tclsh"],
  ["accept_dc_edt", "Register externally synthesized EDT netlist", "tclsh"],
  ["scan_plan", "Scan chain planning", "tessent"],
  ["scan", "Scan chain insertion", "tessent"],
  ["atpg_dc", "Stuck-at ATPG", "tessent"],
  ["atpg_ac", "Transition ATPG", "tessent"],
  ["reta", "Chip-level pattern retargeting", "tessent"],
  ["post_import", "Post-layout netlist import", "tessent"],
  ["atpg_post_dc", "Post-layout stuck-at ATPG", "tessent"],
  ["atpg_post_ac", "Post-layout transition ATPG", "tessent"],
] as const;
