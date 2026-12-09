import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  config,
  edaCancel,
  edaEnvironment,
  edaGenerate,
  edaJob,
  edaJobs,
  edaProjects,
  edaRead,
  edaRun,
  edaScripts,
  generateInput,
  jobId as jobIdSchema,
  jobRun,
  logInput,
  object,
  projectId as projectIdSchema,
  projectInput,
  scriptInput,
  tools,
} from "./shared/eda";
import { analyzeFloorplan, emitMacroTcl, optimizeFloorplan } from "./server/floorplan.js";
import { EdaJobs, synthesisSchema } from "./server/jobs.js";
import {
  canOverrideGeneratedFile,
  canReadGeneratedFile,
  readGeneratedFile,
  type GeneratedFileMeta,
} from "./server/generated-files.js";
import { createSkillReader, skillNames } from "./server/skills.js";
import { generateTessent } from "./server/tessent.js";
import { tessentStages } from "./shared/tessent";
import {
  EdaProjectStore,
  ProjectScripts,
  FLOW_STAGES,
  METRIC_CATALOG,
  generateBundle,
  importProjectDocument,
  workflowTaskBrief,
} from "./server/project.js";

const json = (value: unknown) => z.json().parse(JSON.parse(JSON.stringify(value)));
const record = (value: unknown) => object.parse(json(value));

function generatedFileDescriptor({
  content: _content,
  ...file
}: GeneratedFileMeta & { content?: string; file: string }) {
  return {
    ...file,
    previewable: canReadGeneratedFile(file),
    editable: canOverrideGeneratedFile(file.role),
  };
}

function inside(base: string, file: string) {
  const path = relative(base, file);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function workspacePath(paseo: AgentToolContext["paseo"], id: string) {
  const workspace = await paseo.workspaces.ref(id).refresh();
  if (!workspace?.workspaceDirectory || workspace.archivingAt)
    throw new Error("Choose an active workspace");
  return realpath(workspace.workspaceDirectory);
}

async function scopedPath(base: string, value: string, mayCreate: boolean) {
  const target = resolve(base, value);
  if (!inside(base, target)) throw new Error("Use a path inside the current workspace");
  let current = target;
  for (;;) {
    try {
      const canonical = await realpath(current);
      if (canonical !== base && !inside(base, canonical))
        throw new Error("The path resolves outside the workspace");
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !mayCreate) throw error;
      current = dirname(current);
    }
  }
}

export default function contribute(server: PluginServerContext) {
  const dataDirectory =
    server.dataDirectory ??
    join(
      resolve(process.env.PASEO_HOME || join(homedir(), ".paseo")),
      "plugin-data",
      "eda-toolbox",
    );
  const jobsDir = join(dataDirectory, "jobs");
  const store = new EdaProjectStore(dataDirectory);
  const readSkill = createSkillReader(dataDirectory);
  const options: { jobsDir: string; commands: Record<string, string>; maxConcurrent: number } = {
    jobsDir,
    commands: {},
    maxConcurrent: 2,
  };
  const jobs = new EdaJobs(
    options,
    (job: { id: string; tool: string; status: string; ownerSessionId?: string }) => {
      void server.notifications
        .send({
          key: `eda-job/${job.id}`,
          title: `EDA job ${job.status}`,
          body: `${job.tool} · ${job.id}`,
          open: job.ownerSessionId ? { type: "agent", agentId: job.ownerSessionId } : undefined,
        })
        .catch((error) => {
          console.error("Could not publish the EDA job notification", error);
        });
    },
  );
  const preferences = server.registerSettings(config);
  async function settings() {
    const state = await preferences.read();
    if (state.status !== "ready") throw new Error(state.error);
    const commands: Record<string, string> = {};
    for (const name of tools) {
      const executable = state.values.commands[name];
      if (executable) {
        if (!isAbsolute(executable))
          throw new Error(`Configure ${name} with an absolute executable path`);
        commands[name] = executable;
      }
    }
    options.commands = commands;
    options.maxConcurrent = state.values.maxConcurrent;
    return state.values;
  }

  async function projectOperation(
    command: z.output<typeof projectInput>,
    agent?: AgentToolContext["agent"],
    workspaceDirectory?: string,
  ) {
    if (command.action === "list")
      return (await store.list()).filter(
        (row: { workspace: string }) => !agent || row.workspace === agent.cwd,
      );
    if (command.action === "create") {
      if (agent) throw new Error("Create projects in the EDA Toolbox panel");
      return store.create(
        {
          name: command.name,
          root: command.root,
          rtlRoot: command.rtlRoot,
          workspace: workspaceDirectory,
        },
        undefined,
      );
    }
    if (command.action === "import") {
      if (agent || !isAbsolute(command.baseDirectory))
        throw new Error("Import projects in the panel with an absolute base directory");
      const rows = importProjectDocument(command.document, command.baseDirectory);
      return Promise.all(
        rows.map(
          async ({
            project,
            warnings,
          }: {
            project: { name: string; root: string; workspace: string; rtlRoot: string };
            warnings: string[];
          }) => {
            const { name, root, workspace, rtlRoot } = project;
            return {
              project: await store.create({ name, root, workspace, rtlRoot }, project),
              warnings,
            };
          },
        ),
      );
    }
    const project = await store.byId(command.projectId);
    if (agent && project.workspace !== (await realpath(agent.cwd)))
      throw new Error("The project is outside this agent's workspace");
    if (command.action === "read") return project;
    if (command.action === "clone") {
      if (agent) throw new Error("Clone projects in the EDA Toolbox panel");
      return store.create(
        { name: command.name, root: project.root, rtlRoot: project.rtlRoot },
        project,
      );
    }
    if (command.action === "delete") {
      if (agent) throw new Error("Delete projects in the EDA Toolbox panel");
      return store.transaction(
        (doc: {
          projects: { id: string; revision: number }[];
          bindings: Record<string, string>;
        }) => {
          const current = doc.projects.find((row: { id: string }) => row.id === command.projectId);
          if (!current || current.revision !== command.expectedRevision)
            throw new Error("Project changed. Open it again before deleting.");
          doc.projects = doc.projects.filter((row: { id: string }) => row.id !== command.projectId);
          for (const [id, binding] of Object.entries(doc.bindings))
            if (binding === project.id) delete doc.bindings[id];
          return { deleted: true };
        },
      );
    }
    if (command.action === "archive") return store.save({ ...project, archived: command.archived });
    if (project.revision !== command.expectedRevision)
      throw new Error("Project changed. Open it again before saving.");
    const { changes } = command;
    if (agent && ["root", "rtlRoot", "workspace"].some((key) => key in changes))
      throw new Error("Edit project directories in the EDA Toolbox panel");
    for (const key of ["root", "rtlRoot", "workspace"]) {
      const value = changes[key];
      if (
        value !== undefined &&
        (typeof value !== "string" || !isAbsolute(value) || !(await stat(value)).isDirectory())
      ) {
        throw new Error(`${key} must be an existing absolute directory`);
      }
    }
    return store.save({
      ...project,
      ...changes,
      id: project.id,
      revision: command.expectedRevision,
    });
  }

  async function projectFor(id: string, agent?: AgentToolContext["agent"]) {
    const project = await store.byId(id);
    if (project.archived)
      throw new Error("Restore this project before generating or editing scripts");
    if (agent && project.workspace !== (await realpath(agent.cwd)))
      throw new Error("The project is outside this agent's workspace");
    return project;
  }

  async function generate(
    input: z.output<typeof generateInput>,
    cwd: string,
    agent?: AgentToolContext["agent"],
    signal?: AbortSignal,
  ) {
    const project = await projectFor(input.projectId, agent);
    let flowFolder = "flow";
    if (input.backendOnly) flowFolder = "backend";
    if (input.tessent) flowFolder = "tessent";
    const directory = await scopedPath(
      cwd,
      input.directory || join("eda-scripts", project.id, flowFolder),
      true,
    );
    if (
      input.tessent &&
      (input.backendOnly ||
        input.backendMode ||
        input.backendPhase ||
        input.flowStage ||
        input.drcRepairMode)
    )
      throw new Error("Select either Tessent DFT or a DC or Innovus flow.");
    const bundle = input.tessent
      ? await generateTessent(project, { directory, cwd, settings: input.tessent, signal })
      : await generateBundle(project, { ...input, directory, workingDirectory: cwd, signal });

    return {
      ...bundle,
      files: bundle.files.map(generatedFileDescriptor),
    };
  }

  async function scripts(
    input: z.output<typeof scriptInput>,
    cwd: string,
    agent?: AgentToolContext["agent"],
  ) {
    const project = await projectFor(input.projectId, agent);
    const args = { ...input.args };
    if (input.action === "export" && args.directory === undefined) {
      args.directory = join("eda-scripts", project.id, "extensions-export");
    }
    if (
      input.action === "export" ||
      input.action === "generated_edit" ||
      input.action === "generated_read"
    ) {
      if (typeof args.directory !== "string")
        throw new Error("Supply an output directory inside the workspace");
      args.directory = await scopedPath(cwd, args.directory, input.action === "export");
    }
    if (input.action === "generated_read" || input.action === "generated_edit") {
      const selected = z
        .object({ destination: z.string().min(1), generationId: z.string().min(1).optional() })
        .parse(args);
      if (input.action === "generated_read" && !selected.generationId)
        throw new Error("Select a generated bundle first.");
      if (selected.generationId) {
        const file = await readGeneratedFile(project.id, String(args.directory), {
          destination: selected.destination,
          generationId: selected.generationId,
        });
        if (input.action === "generated_read") return file;
        if (!canOverrideGeneratedFile(file.role) || args.expectedHash !== file.sha256)
          throw new Error("The generated file is not editable or has changed.");
      }
    }
    if (input.action === "save" && args.sourceMode === "file") {
      if (typeof args.path !== "string") throw new Error("Supply a registered project script path");
      await scopedPath(await realpath(project.root), args.path, false);
    }
    if (input.action === "file_read" || input.action === "file_save") {
      if (typeof args.path !== "string") throw new Error("Supply a registered project script path");
      args.path = await scopedPath(await realpath(project.root), args.path, false);
    }
    return new ProjectScripts(store, project, cwd).script(input.action, args);
  }

  async function jobFor(id: string, agent?: AgentToolContext["agent"]) {
    const job = await jobs.job(id);
    if (agent && job.ownerSessionId !== agent.id)
      throw new Error("This job belongs to another agent");
    return job;
  }
  async function start(
    input: z.output<typeof jobRun>,
    cwd: string,
    ownerSessionId?: string,
    signal?: AbortSignal,
  ) {
    await settings();
    const bundleDirectory = input.bundleDirectory
      ? await scopedPath(cwd, input.bundleDirectory, false)
      : undefined;
    return jobs.run({ ...input, bundleDirectory, workingDirectory: cwd, ownerSessionId }, signal);
  }

  server.handle(edaProjects, async ({ command, workspaceId }, { paseo }) =>
    json(
      await projectOperation(
        command,
        undefined,
        workspaceId && command.action === "create"
          ? await workspacePath(paseo, workspaceId)
          : undefined,
      ),
    ),
  );
  server.handle(edaGenerate, async ({ workspaceId, ...input }, { paseo }) =>
    record(await generate(input, await workspacePath(paseo, workspaceId))),
  );
  server.handle(edaScripts, async ({ workspaceId, ...input }, { paseo }) =>
    json(await scripts(input, await workspacePath(paseo, workspaceId))),
  );
  server.handle(edaEnvironment, async () => {
    await settings();
    return record(await jobs.environment());
  });
  server.handle(edaRun, async ({ workspaceId, ...input }, { paseo }) =>
    record(await start(input, await workspacePath(paseo, workspaceId))),
  );
  server.handle(edaJob, async ({ jobId }) => record(await jobs.job(jobId)));
  server.handle(edaRead, ({ jobId, file, offset, limit }) => jobs.read(jobId, file, offset, limit));
  server.handle(edaCancel, async ({ jobId }) => record(await jobs.cancel(jobId)));
  server.handle(edaJobs, async ({ workspaceId }, { paseo }) => {
    const cwd = await workspacePath(paseo, workspaceId);
    const locations = await readdir(join(cwd, "eda-jobs")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const results = await Promise.allSettled(
      locations
        .filter((entry) => jobIdSchema.safeParse(entry).success)
        .slice(-256)
        .map((entry) => jobs.job(entry)),
    );
    return results
      .flatMap((entry) =>
        entry.status === "fulfilled" && inside(join(cwd, "eda-jobs"), entry.value.directory)
          ? [record(entry.value)]
          : [],
      )
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  });

  function agentTool<Schema extends z.ZodType>(
    name: string,
    description: string,
    schema: Schema,
    execute: (input: z.output<Schema>, context: AgentToolContext) => Promise<unknown>,
  ) {
    return defineAgentTool({
      name,
      description,
      input: schema,
      async execute(input, context) {
        try {
          if (!(await settings()).agentTools) throw new Error("EDA agent tools are disabled");
          const value = json(await execute(input, context));
          return { text: JSON.stringify(value), structuredContent: value };
        } catch (error) {
          return { isError: true, text: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }
  const agentTools = [
    agentTool(
      "eda_environment",
      "List configured EDA executables and check whether they are available.",
      z.object({}),
      () => jobs.environment(),
    ),
    agentTool(
      "eda_run",
      "Start a configured EDA executable with an argument array in a separate job directory. For generated flows use the exact run request and flow directory.",
      jobRun,
      (input, { agent, signal }) => start(input, agent.cwd, agent.id, signal),
    ),
    agentTool(
      "eda_synthesize",
      "Submit Synopsys Design Compiler synthesis with explicit RTL, libraries and timing constraints.",
      synthesisSchema,
      (input, { agent, signal }) =>
        jobs.synthesize(
          { ...input, workingDirectory: agent.cwd, ownerSessionId: agent.id },
          signal,
        ),
    ),
    agentTool(
      "eda_job",
      "Read the status and declared output checks of an EDA job submitted by this agent.",
      z.object({ jobId: jobIdSchema }),
      ({ jobId }, { agent }) => jobFor(jobId, agent),
    ),
    agentTool(
      "eda_read",
      "Read a page of a log or artifact belonging to this agent's job.",
      logInput,
      async ({ jobId, file, offset, limit }, { agent }) => {
        await jobFor(jobId, agent);
        return jobs.read(jobId, file, offset, limit);
      },
    ),
    agentTool(
      "eda_cancel",
      "Request cancellation of this agent's running EDA job.",
      z.object({ jobId: jobIdSchema }),
      async ({ jobId }, { agent }) => {
        await jobFor(jobId, agent);
        return jobs.cancel(jobId);
      },
    ),
    agentTool(
      "eda_project_list",
      "List EDA projects registered to this workspace.",
      z.object({}),
      (_, { agent }) => projectOperation({ action: "list" }, agent),
    ),
    agentTool(
      "eda_project_get",
      "Read a project, metric catalog and project brief.",
      z.object({ projectId: projectIdSchema }),
      async ({ projectId }, { agent }) => {
        const project = await projectOperation({ action: "read", projectId }, agent);
        return {
          project,
          workflowBrief: workflowTaskBrief(project),
          metricCatalog: METRIC_CATALOG,
          flowStages: FLOW_STAGES,
          tessentStages: tessentStages.map(([stage]) => stage),
        };
      },
    ),
    agentTool(
      "eda_project_manage",
      "Read or change a project in this workspace. Supply its current revision when saving.",
      z.object({
        action: z.enum(["list", "read", "save"]),
        projectId: projectIdSchema.optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        changes: object.optional(),
      }),
      (input, { agent }) => projectOperation(projectInput.parse(input), agent),
    ),
    agentTool(
      "eda_project_generate_flow",
      "Generate DC, Innovus or staged Tessent DFT scripts. Pass tessent: {} to use the project Tessent settings. No EDA process is launched.",
      generateInput,
      (input, { agent, signal }) => generate(input, agent.cwd, agent, signal),
    ),
    agentTool(
      "eda_project_script_manage",
      "Read, edit, synchronize, or export a project's registered scripts.",
      scriptInput,
      (input, { agent }) => scripts(input, agent.cwd, agent),
    ),
    agentTool(
      "eda_project_floorplan_assist",
      "Check geometry or propose bounded macro placements from supplied LEF/DEF geometry. Returns a Tcl preview and does not run Innovus.",
      z.object({
        plan: object,
        operation: z.enum(["check", "optimize"]),
        ui: z.enum(["legacy", "stylus"]),
        iterations: z.number().int().min(1).max(2000).default(400),
      }),
      async ({ plan, operation, ui, iterations }) => {
        const candidate =
          operation === "optimize" ? optimizeFloorplan(plan, iterations, 7, 5, 50).plan : plan;
        const report = analyzeFloorplan(candidate);
        return {
          plan: candidate,
          report,
          tclPreview: report.valid ? emitMacroTcl(candidate, ui) : null,
        };
      },
    ),
    agentTool(
      "eda_skill",
      "Read a bundled EDA guide and locate its supporting files.",
      z.object({ name: z.enum(skillNames) }),
      ({ name }) => readSkill(name),
    ),
  ];
  server.addHook("agent.open.before", async ({ request }) => {
    const state = await preferences.read();
    if (request.purpose !== "interactive" || state.status !== "ready" || !state.values.agentTools)
      return;
    return { ...request, tools: [...request.tools, ...agentTools] };
  });
  return () => jobs.close();
}
