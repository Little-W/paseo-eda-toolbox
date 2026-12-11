import type { z } from "zod";
import { object, tools } from "../shared/eda";
import type { useLabels } from "./labels";
import type { Colors } from "./ui";

export type RecordValue = z.output<typeof object>;
export type Tool = (typeof tools)[number];
export type Labels = ReturnType<typeof useLabels>;

export interface SharedProps {
  colors: Colors;
  compact: boolean;
  hostId: string;
  workspaceId: string;
  workflowRunId?: string;
  directory: string;
  tr: Labels;
  busy: boolean;
  act(action: () => Promise<unknown>): void;
}

export interface ToolDraft {
  name: Tool;
  args: string[];
  bundle: string;
  artifacts: string;
}

export const toolLabels: Record<Tool, string> = {
  dc: "Design Compiler",
  vcs: "VCS",
  verilator: "Verilator",
  iverilog: "Icarus Verilog",
  vvp: "vvp",
  vc_static: "VC Static",
  vc_formal: "VC Formal",
  innovus: "Innovus",
  pt: "PrimeTime",
  sta: "OpenSTA",
};

export function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function entries(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const result = object.safeParse(entry);
    return result.success ? [result.data] : [];
  });
}

export function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : {};
}
