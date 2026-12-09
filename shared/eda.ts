import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { tessentSettings } from "./tessent";

export const tools = [
  "dc",
  "vcs",
  "verilator",
  "iverilog",
  "vvp",
  "vc_static",
  "vc_formal",
  "innovus",
  "pt",
  "sta",
] as const;
export const tool = z.enum(tools);
export const flowStages = [
  "full",
  "read_link",
  "synthesis",
  "drc_check",
  "pre_insertion",
  "scan_insertion",
  "mbist_insertion",
  "mbist_simulation",
] as const;
export const repairModes = ["none", "clock_only", "clock_reset_set", "reset_set"] as const;
export const backendPhases = ["preflight", "mmmc", "inventory", "floorplan"] as const;
export const config = defineSettings({
  id: "toolbox",
  scope: "host",
  version: 1,
  schema: z.object({
    agentTools: z.boolean().default(false),
    commands: z.partialRecord(tool, z.string().trim().max(4096)).default({}),
    maxConcurrent: z.number().int().min(1).max(16).default(2),
  }),
});
export const object = z.record(z.string(), z.json());
export const projectId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const workspaceId = z.string().min(1);
export const projectInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("read"), projectId }),
  z.object({
    action: z.literal("create"),
    name: z.string().trim().min(1).max(200),
    root: z.string().min(1),
    rtlRoot: z.string().optional(),
  }),
  z.object({
    action: z.literal("save"),
    projectId,
    expectedRevision: z.number().int().nonnegative(),
    changes: object,
  }),
  z.object({ action: z.literal("import"), document: object, baseDirectory: z.string() }),
  z.object({ action: z.literal("clone"), projectId, name: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal("archive"), projectId, archived: z.boolean() }),
  z.object({
    action: z.literal("delete"),
    projectId,
    expectedRevision: z.number().int().nonnegative(),
  }),
]);
export const generateInput = z.object({
  projectId,
  tessent: tessentSettings.optional(),
  flowStage: z.enum(flowStages).optional(),
  backendOnly: z.boolean().optional(),
  backendMode: z.enum(["from_netlist", "from_existing_floorplan"]).optional(),
  backendPhase: z.enum(backendPhases).optional(),
  drcRepairMode: z.enum(repairModes).optional(),
  directory: z.string().optional(),
});
export const scriptInput = z.object({
  projectId,
  action: z.enum([
    "list",
    "read",
    "save",
    "delete",
    "reorder",
    "extract",
    "apply_parameters",
    "generate",
    "sync_timing",
    "wrapper",
    "export",
    "file_read",
    "file_save",
    "generated_read",
    "generated_edit",
  ]),
  args: object.default({}),
});
export const jobId = z.string().uuid();
export const logInput = z.object({
  jobId,
  file: z.string().min(1).max(512).default("stdout.log"),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(65536).default(16384),
});
export const jobRun = z.object({
  tool,
  args: z.array(z.string().max(16384)).max(256),
  bundleDirectory: z.string().optional(),
  timeoutSeconds: z.number().int().min(1).max(86400).default(3600),
  expectedArtifacts: z.array(z.string()).max(64).default([]),
});
export const edaProjects = defineRpc({
  name: "eda.projects",
  input: z.object({ command: projectInput, workspaceId: workspaceId.optional() }),
  output: z.json(),
});
export const edaGenerate = defineRpc({
  name: "eda.generate",
  input: generateInput.extend({ workspaceId }),
  output: object,
});
export const edaScripts = defineRpc({
  name: "eda.scripts",
  input: scriptInput.extend({ workspaceId }),
  output: z.json(),
});
export const edaEnvironment = defineRpc({
  name: "eda.environment",
  input: z.object({}),
  output: object,
});
export const edaRun = defineRpc({
  name: "eda.run",
  input: jobRun.extend({ workspaceId }),
  output: object,
});
export const edaJob = defineRpc({ name: "eda.job", input: z.object({ jobId }), output: object });
export const edaJobs = defineRpc({
  name: "eda.jobs",
  input: z.object({ workspaceId }),
  output: z.array(object),
});
export const edaRead = defineRpc({
  name: "eda.read",
  input: logInput,
  output: z.object({
    jobId: z.string(),
    file: z.string(),
    offset: z.number(),
    nextOffset: z.number(),
    size: z.number(),
    complete: z.boolean(),
    text: z.string(),
  }),
});
export const edaCancel = defineRpc({
  name: "eda.cancel",
  input: z.object({ jobId }),
  output: object,
});
