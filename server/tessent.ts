import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  tessentDependencies,
  tessentSettings,
  tessentStages,
  type TessentSettings,
} from "../shared/tessent.js";
import { tessentResources } from "./tessent.gen.js";

interface TessentProject {
  id: string;
  revision: number;
  workspace: string;
  root: string;
  rtlRoot: string;
  archived?: boolean;
  design: { top: string };
  toolbox: { constraint_file?: string; tessent?: TessentSettings };
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function word(value: string) {
  return `"${value
    .replace(/[\\"$[\]]/g, "\\$&")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

function valueWord(value: unknown, booleanOn: string, booleanOff: string): string {
  if (Array.isArray(value))
    return `[list ${value.map((item) => valueWord(item, booleanOn, booleanOff)).join(" ")}]`;
  if (typeof value === "boolean") return value ? booleanOn : booleanOff;
  return word(String(value));
}

function advancedTcl(advanced: TessentSettings["advanced"]) {
  return Object.entries(advanced ?? {}).flatMap(([group, values]) =>
    Object.entries(values ?? {}).map(([key, val]) => {
      const environment = key.startsWith("TEV_");
      const variable = environment ? key : `TVAR(${group},${key})`;
      return `set ${variable} ${valueWord(val, environment ? "1" : "yes", environment ? "0" : "no")}`;
    }),
  );
}

function isChild(base: string, file: string) {
  const path = relative(base, file);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function renderProject(project: TessentProject, setup: TessentSettings) {
  const name = setup.designName || project.design.top;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new Error("Set the Tessent top module to a Verilog identifier.");
  const inputPath = (value: string | undefined) => (value ? resolve(project.root, value) : "");
  const level = setup.level ?? "block";
  const mbist = level === "block" || (setup.mbist ?? true);
  const netlist = inputPath(setup.netlist);
  const functionalSdc = inputPath(setup.functionalSdc ?? project.toolbox.constraint_file);
  const cellLibraries = [
    ...new Set([setup.cellLibrary, ...(setup.cellLibraries ?? [])].filter(Boolean).map(inputPath)),
  ];
  const dcSetup = inputPath(setup.dcSetup);
  const overlay = inputPath(setup.overlay);

  const tcl = [
    "# EDA Toolbox project configuration.",
    `set TVAR(config,design_name) ${word(name)}`,
    `set TVAR(config,design_wrapper) ${level}`,
    `set TVAR(config,design_mbist) ${mbist ? "yes" : "no"}`,
    `set TVAR(config,design_netlist) ${word(netlist)}`,
    `set TVAR(config,func_sdc) ${word(functionalSdc)}`,
    `set TVAR(mbist,celllib) ${valueWord(cellLibraries, "yes", "no")}`,
    `set TVAR(config,synthesis_file) ${word(dcSetup)}`,
    `set project_overlay ${word(overlay)}`,
    ...advancedTcl(setup.advanced),
    "",
  ].join("\n");
  const configFieldsMissing = Object.entries({
    netlist,
    functionalSdc,
    cellLibrary: cellLibraries[0],
    dcSetup,
  })
    .filter(([, value]) => !value)
    .map(([key]) => key);
  return {
    tcl,
    summary: {
      design: name,
      level,
      mbist,
      inputPaths: {
        netlist,
        functionalSdc,
        cellLibrary: cellLibraries[0] ?? "",
        cellLibraries,
        dcSetup,
        overlay,
      },
      advanced: setup.advanced,
      configFieldsMissing,
    },
  };
}

export async function generateTessent(
  project: TessentProject,
  {
    directory,
    cwd,
    settings,
    signal,
  }: { directory: string; cwd: string; settings: TessentSettings; signal?: AbortSignal },
) {
  if (project.archived) throw new Error("Restore this project before generating scripts.");
  signal?.throwIfAborted();
  const setup = tessentSettings.parse({ ...project.toolbox.tessent, ...settings });
  const base = await realpath(cwd);
  const parent = resolve(directory);
  if (!isChild(base, parent) || [project.root, project.rtlRoot].includes(parent))
    throw new Error("Choose a Tessent output folder inside the current workspace.");
  await mkdir(parent, { recursive: true });
  const canonical = await realpath(parent);
  if (!isChild(base, canonical) || [project.root, project.rtlRoot].includes(canonical))
    throw new Error("The Tessent output folder resolves outside the permitted directory.");

  const generationId = randomUUID();
  const flowDirectory = join(canonical, `tessent-${generationId}`);
  const temporary = join(canonical, `.pending-${generationId}`);
  const { tcl, summary } = renderProject(project, setup);
  const contents = new Map<string, string>(Object.entries(tessentResources));
  contents.set("config/project.tcl", tcl);
  contents.set(
    "run.sh",
    tessentResources["run.sh"].replace(
      "@STAGES@",
      tessentStages.map(([stage, label]) => `    "${stage}|${label}"`).join("\n"),
    ),
  );
  for (const [stage] of tessentStages) {
    contents.set(
      `block_script/run_${stage}.tcl`,
      [
        `set ::env(DFT_STAGE) ${stage}`,
        "set ::env(TVAR_SETUP) [file join [file dirname [file normalize [info script]]] .. top_setup.tcl]",
        "source [file join [file dirname [file normalize [info script]]] run_stage.tcl]",
        "",
      ].join("\n"),
    );
  }

  const files = [];
  await mkdir(temporary, { mode: 0o700 });
  try {
    for (const [destination, content] of contents) {
      signal?.throwIfAborted();
      const path = join(temporary, destination);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, {
        mode: destination === "run.sh" ? 0o700 : 0o600,
        flag: "wx",
      });
      files.push({
        destination,
        file: join(flowDirectory, destination),
        size: Buffer.byteLength(content),
        sha256: hash(content),
        role: destination === "README.md" ? "tessent_readme" : "tessent_script",
      });
    }
    const bundle = {
      schemaVersion: 1,
      projectId: project.id,
      projectRevision: project.revision,
      generationId,
      flowStage: "tessent_dft",
      flowDirectory,
      executed: false,
      files,
      runRequests: [],
      sourceSummary: summary,
      tessentStages: tessentStages.map(([id, label, program], index) => ({
        id,
        number: index + 1,
        label,
        program,
        command: `bash run.sh ${id}`,
        requiresAnyOf: tessentDependencies[id],
      })),
    };
    await writeFile(join(temporary, "manifest.json"), JSON.stringify(bundle, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    signal?.throwIfAborted();
    if ((await realpath(canonical)) !== canonical || !(await lstat(temporary)).isDirectory())
      throw new Error("The Tessent output folder changed while creating scripts.");
    await rename(temporary, flowDirectory);
    return bundle;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
