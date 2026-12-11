import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { tessentSettings } from "./tessent.js";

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
export const backendPhases = ["preflight", "mmmc", "inventory", "floorplan"] as const;
export const repairModes = ["none", "clock_only", "clock_reset_set", "reset_set"] as const;
export const tool = z.enum(tools);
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
const workflowRunId = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,160}$/)
  .optional();
export const toolboxTarget = z.object({
  runId: workflowRunId,
  section: z.literal("reports").optional(),
});
export const projectInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("sync_catalog") }),
  z.object({
    action: z.literal("sync_workspace"),
    workspaceId: z.string().min(1),
    name: z.string().trim().max(200).optional(),
  }),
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
  z.object({
    action: z.literal("import_file"),
    file: z.string().min(1).max(4096),
    baseDirectory: z.string(),
  }),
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
  configuration: object
    .optional()
    .describe(
      "One-run partial {design, targetLibraries, toolbox} settings; arrays replace their previous value.",
    ),
  tessent: tessentSettings.optional(),
  flowStage: z.enum(flowStages).optional(),
  backendOnly: z.boolean().optional(),
  backendMode: z.enum(["from_netlist", "from_existing_floorplan"]).optional(),
  backendPhase: z.enum(backendPhases).optional(),
  drcRepairMode: z.enum(repairModes).optional(),
  directory: z.string().optional(),
});
export const flowConfigurationInput = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("read"),
    projectId,
    page: z.string().min(1).optional(),
    includeSchema: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("validate"),
    projectId,
    changes: object,
    replace: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("save"),
    projectId,
    changes: object,
    replace: z.boolean().optional(),
    expectedRevision: z.number().int().nonnegative(),
  }),
]);
export const agentFlowConfigurationInput = z.discriminatedUnion("action", [
  flowConfigurationInput.options[0].partial({ projectId: true }),
  flowConfigurationInput.options[1].partial({ projectId: true }),
  flowConfigurationInput.options[2].partial({ projectId: true }),
]);
export const agentGenerateInput = generateInput.partial({ projectId: true });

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

export const ideListFilesInput = z.object({
  workspaceId,
  subdir: z.string().max(512).optional(),
  maxFiles: z.number().int().min(1).max(2000).default(500),
});
export const ideReadFileInput = z.object({
  workspaceId,
  path: z.string().min(1).max(1024),
});
export const ideWriteFileInput = z.object({
  workspaceId,
  path: z.string().min(1).max(1024),
  content: z.string().max(5 * 1024 * 1024),
});

export const openaiProviderInput = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  name: z.string().trim().max(120).optional(),
  baseUrl: z.string().url(),
  envKey: z.string().trim().max(128).optional(),
  apiKey: z.string().max(512).optional(),
  clearApiKey: z.boolean().optional(),
  model: z.string().trim().max(200).optional(),
  wireApi: z.enum(["chat", "responses"]).default("responses"),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  setAsActive: z.boolean().optional(),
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
export const edaFlowConfiguration = defineRpc({
  name: "eda.flow.configuration",
  input: z.object({ workspaceId, command: flowConfigurationInput }),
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
  input: jobRun.extend({ workspaceId, workflowRunId }),
  output: object,
});
export const edaJob = defineRpc({ name: "eda.job", input: z.object({ jobId }), output: object });
export const edaJobs = defineRpc({
  name: "eda.jobs",
  input: z.object({ workspaceId, workflowRunId }),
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
export const edaAnalyzeReport = defineRpc({
  name: "eda.analyze_report",
  input: z.object({ jobId }),
  output: object,
});

// Scoped IDE File RPCs
export const edaIdeListFiles = defineRpc({
  name: "eda.ide_list_files",
  input: ideListFilesInput,
  output: z.object({
    workspaceRoot: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        name: z.string(),
        kind: z.enum(["rtl", "script", "constraint", "report", "other"]),
        size: z.number(),
        modifiedAt: z.string(),
      }),
    ),
  }),
});
export const edaIdeReadFile = defineRpc({
  name: "eda.ide_read_file",
  input: ideReadFileInput,
  output: z.object({
    path: z.string(),
    content: z.string(),
    size: z.number(),
    language: z.string(),
    lineCount: z.number(),
  }),
});
export const edaIdeWriteFile = defineRpc({
  name: "eda.ide_write_file",
  input: ideWriteFileInput,
  output: z.object({
    path: z.string(),
    size: z.number(),
    savedAt: z.string(),
  }),
});

// Codex OpenAI-compatible API source configuration.
export const edaOpenAiConfigGet = defineRpc({
  name: "eda.openai_config_get",
  input: z.object({}),
  output: object,
});
export const edaOpenAiConfigSave = defineRpc({
  name: "eda.openai_config_save",
  input: openaiProviderInput,
  output: object,
});
export const edaOpenAiConfigDelete = defineRpc({
  name: "eda.openai_config_delete",
  input: z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }),
  output: object,
});

// Waveform Analysis & VerilogCoder-style AST Root-Cause Tracing RPCs
export const waveformInspectInput = z.object({
  vcdPath: z.string().min(1).max(1024),
  signals: z.array(z.string().min(1).max(256)).max(64).optional(),
  centerTime: z.number().nonnegative().optional(),
  startTime: z.number().nonnegative().optional(),
  endTime: z.number().nonnegative().optional(),
  windowSize: z.number().int().min(2).max(100).default(12),
  clockSignal: z.string().max(256).optional(),
  format: z.enum(["hex", "bin"]).default("hex"),
});

export const waveformTraceInput = z.object({
  vcdPath: z.string().min(1).max(1024),
  rtlPaths: z.array(z.string().min(1).max(1024)).max(32).default([]),
  targetSignals: z.array(z.string().min(1).max(256)).max(32).default([]),
  mismatchTime: z.number().nonnegative().optional(),
  logText: z.string().max(200_000).optional(),
  traceLevel: z.number().int().min(1).max(6).default(2),
  windowSize: z.number().int().min(2).max(100).default(12),
  clockSignal: z.string().max(256).optional(),
});

export const waveformClassifyInput = z.object({
  signalName: z.string().min(1).max(256),
  clockWaveform: z.string().min(1).max(4096),
  signalWaveform: z.string().min(1).max(4096),
});

export const uvmGenerateInput = z.object({
  dest: z.string().min(1).max(512).default("uvm_tb"),
  prefix: z.string().regex(/^[a-z][a-z0-9_]*$/),
  dutTop: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
  tbTop: z
    .string()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .optional(),
  clock: z
    .string()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .default("clk"),
  reset: z
    .string()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .default("rst_n"),
  clockPeriodNs: z.number().min(0.002).default(10),
  rtlFiles: z.array(z.string().min(1).max(1024)).max(128).default([]),
});

export const uvmAnalyzeLogInput = z.object({
  logPath: z.string().min(1).max(1024),
  vcdPath: z.string().max(1024).optional(),
});

export const edaWaveformInspect = defineRpc({
  name: "eda.waveform_inspect",
  input: waveformInspectInput.extend({ workspaceId }),
  output: object,
});

export const edaWaveformTrace = defineRpc({
  name: "eda.waveform_trace",
  input: waveformTraceInput.extend({ workspaceId }),
  output: object,
});

export const edaUvmGenerate = defineRpc({
  name: "eda.uvm_generate",
  input: uvmGenerateInput.extend({ workspaceId }),
  output: object,
});

export const edaUvmAnalyzeLog = defineRpc({
  name: "eda.uvm_analyze_log",
  input: uvmAnalyzeLogInput.extend({ workspaceId }),
  output: object,
});

// Verification methodology mode selector (Directed, Constrained-Random, Coverage-Driven Verification)
export const verificationModeSchema = z.enum(["directed", "constrained_random", "cdv"]);
export type VerificationMode = z.infer<typeof verificationModeSchema>;

// Linux VCS + FSDB + Verdi, Cross-Verified Checker Witness, and Coverage-Driven Verification RPCs
export const vcsRunInput = z.object({
  caseName: z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/),
  verificationMode: verificationModeSchema.default("cdv"),
  projectDirectory: z.string().min(1).max(1024).optional(),
  tbTop: z
    .string()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .optional(),
  sequence: z
    .string()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)
    .optional(),
  enableVcd: z.boolean().default(false),
  seed: z.number().int().min(1).max(2_147_483_647).default(1),
  rtlFilelist: z.string().min(1).max(1024).default("vcs_com/rtl.f"),
  verifFilelist: z.string().min(1).max(1024).default("vcs_com/verif.f"),
  uvmTestname: z.string().max(256).optional(),
  enableFsdb: z.boolean().default(true),
  enableCoverage: z.boolean().default(true),
  setupScript: z.string().max(1024).optional(),
  checkerPattern: z.string().max(512).optional(),
  secondaryWitnessPattern: z.string().max(512).optional(),
  minObservations: z.number().int().min(1).max(10000).default(1),
  coverageTargets: z
    .object({
      functional: z.number().min(0).max(100).optional(),
      line: z.number().min(0).max(100).optional(),
      toggle: z.number().min(0).max(100).optional(),
      branch: z.number().min(0).max(100).optional(),
      assertion: z.number().min(0).max(100).optional(),
    })
    .default({}),
  timeoutSeconds: z.number().int().min(1).max(86400).default(600),
});

export const verdiLaunchInput = z.object({
  fsdbPath: z.string().min(1).max(1024),
  dbDir: z.string().max(1024).optional(),
  setupScript: z.string().max(1024).optional(),
  dryRun: z.boolean().default(false),
});

export const witnessVerifyInput = z.object({
  logPath: z.string().min(1).max(1024),
  exitCode: z.number().int().default(0),
  checkerPattern: z.string().max(512).optional(),
  secondaryWitnessPattern: z.string().max(512).optional(),
  minObservations: z.number().int().min(1).max(10000).default(1),
  unifiedDiff: z.string().max(500_000).optional(),
  requireCompletionMarker: z.boolean().default(true),
});

export const coverageEvaluateInput = z.object({
  coverageReportPath: z.string().min(1).max(1024),
  verificationMode: verificationModeSchema.default("cdv"),
  logPath: z.string().max(1024).optional(),
  checkerPattern: z.string().max(512).optional(),
  secondaryWitnessPattern: z.string().max(512).optional(),
  targets: z
    .object({
      functional: z.number().min(0).max(100).optional(),
      line: z.number().min(0).max(100).optional(),
      toggle: z.number().min(0).max(100).optional(),
      branch: z.number().min(0).max(100).optional(),
      assertion: z.number().min(0).max(100).optional(),
    })
    .default({}),
  waivers: z
    .array(
      z.object({
        target: z.string().min(1).max(256),
        reason: z.string().max(512).optional(),
        approved: z.boolean().default(true),
      }),
    )
    .max(64)
    .default([]),
  unrExclusions: z
    .array(
      z.object({
        bin: z.string().min(1).max(256),
        proofTool: z.string().max(128).optional(),
        reason: z.string().max(512).optional(),
      }),
    )
    .max(128)
    .default([]),
  vplanItems: z
    .array(
      z.object({
        featureId: z.string().min(1).max(128),
        description: z.string().max(512).optional(),
        coverpoints: z.array(z.string().min(1).max(256)).max(32).default([]),
      }),
    )
    .max(128)
    .default([]),
  seedRuns: z
    .array(
      z.object({
        testName: z.string().min(1).max(128),
        seed: z.number().int().min(1),
        hitBins: z.array(z.string().min(1).max(256)).max(2000).default([]),
        runtimeSec: z.number().nonnegative().optional(),
      }),
    )
    .max(128)
    .default([]),
});

export const edaVcsRun = defineRpc({
  name: "eda.vcs_run",
  input: vcsRunInput.extend({ workspaceId, workflowRunId }),
  output: object,
});

export const edaVcsRuns = defineRpc({
  name: "eda.vcs_runs",
  input: z.object({ workspaceId, workflowRunId }),
  output: z.array(object),
});

export const edaVerdiLaunch = defineRpc({
  name: "eda.verdi_launch",
  input: verdiLaunchInput.extend({ workspaceId }),
  output: object,
});

export const edaWitnessVerify = defineRpc({
  name: "eda.witness_verify",
  input: witnessVerifyInput.extend({ workspaceId }),
  output: object,
});

export const edaCoverageEvaluate = defineRpc({
  name: "eda.coverage_evaluate",
  input: coverageEvaluateInput.extend({ workspaceId }),
  output: object,
});
