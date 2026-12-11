import { z } from "zod";
import {
  configurationSections,
  flowParameterSchema,
  readValue,
  schemaAt,
  type JsonObject,
} from "../shared/flow-form.js";
import { flowConfiguration } from "../shared/flow-settings.js";
import { normalizeProject } from "./project.js";

type Project = ReturnType<typeof normalizeProject>;

export function configuredFlow(project: Project) {
  const { top, clock, periodNs } = project.design;
  return flowConfiguration.parse({
    design: { top, clock, periodNs },
    targetLibraries: project.targetLibraries,
    toolbox: project.toolbox,
    targets: project.targets,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function merge(current: unknown, changes: Record<string, unknown>): Record<string, unknown> {
  const fields = isRecord(current) ? current : {};
  const patched = Object.entries(changes).map(([key, value]) => {
    if (["__proto__", "prototype", "constructor"].includes(key))
      throw new Error("Invalid configuration field");
    return [key, isRecord(value) ? merge(fields[key], value) : value];
  });
  return { ...fields, ...Object.fromEntries(patched) };
}

export function candidateFlow(project: Project, changes: JsonObject, replace = false) {
  try {
    const configuration = flowConfiguration.parse(
      replace ? changes : merge(configuredFlow(project), changes),
    );
    const candidate = normalizeProject({
      ...project,
      design: { ...project.design, ...configuration.design },
      targetLibraries: configuration.targetLibraries,
      toolbox: configuration.toolbox,
      targets: configuration.targets ?? project.targets,
    });
    return { valid: true as const, candidate, configuration: configuredFlow(candidate) };
  } catch (error) {
    return {
      valid: false as const,
      issues:
        error instanceof z.ZodError
          ? error.issues.map(({ path, message }) => ({ field: path.join("."), message }))
          : [
              {
                field: "",
                message: error instanceof Error ? error.message : "Invalid flow configuration",
              },
            ],
    };
  }
}

export function describeFlowConfiguration(
  project: Project,
  pageId?: string,
  includeSchema?: boolean,
) {
  const configuration = z.json().parse(JSON.parse(JSON.stringify(configuredFlow(project))));
  const base = { projectId: project.id, revision: project.revision };
  if (!pageId)
    return {
      ...base,
      configuration,
      sections: configurationSections,
      ...(includeSchema ? { schema: flowParameterSchema } : {}),
    };
  const page = configurationSections
    .flatMap((section) => section.pages)
    .find((item) => item.id === pageId);
  if (!page) throw new Error("Unknown parameter page. Read the available sections first.");
  return {
    ...base,
    page,
    parameters: page.fields.map((field) => ({
      field,
      value: readValue(configuration, field.split(".")),
      schema: schemaAt(field),
    })),
  };
}
