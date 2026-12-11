import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { defaultEdaProject } from "./project.js";

async function canonicalDirectory(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) {
    throw new Error("Paseo project must have an absolute project directory");
  }
  const canonical = await realpath(directory);
  if (!(await stat(canonical)).isDirectory())
    throw new Error("Paseo project path must be a directory");
  return canonical;
}

function rebaseRoot(directory, oldRoot, newRoot) {
  const suffix = relative(oldRoot, directory);
  return suffix === ".." || suffix.startsWith(".." + sep) || isAbsolute(suffix)
    ? directory
    : resolve(newRoot, suffix);
}

async function sameDirectory(left, right) {
  return left === right || (await realpath(left).catch(() => null)) === right;
}

export async function syncPaseoProject(store, { projectId, projectRootPath, projectDisplayName }) {
  const directory = await canonicalDirectory(projectRootPath);
  const name = projectDisplayName?.trim() || basename(directory) || "EDA project";
  if (!projectId) throw new Error("A Paseo project ID is required");
  const current = (await store.list()).find((project) => project.paseoProjectId === projectId);
  if (current?.root === directory && current.workspace === directory && current.name === name) {
    return { project: current, created: false };
  }

  return store.transaction(async (doc) => {
    let project = doc.projects.find((entry) => entry.paseoProjectId === projectId);
    if (!project) {
      // Reuse an existing configuration in the shared project directory. Custom
      // profiles with a different source root remain available separately.
      for (const entry of doc.projects) {
        if (entry.paseoProjectId || !(await sameDirectory(entry.workspace, directory))) continue;
        if (await sameDirectory(entry.root, directory)) {
          project = entry;
          break;
        }
      }
    }
    if (!project) {
      project = {
        ...defaultEdaProject(directory),
        name,
        paseoProjectId: projectId,
        revision: 1,
      };
      doc.projects.push(project);
      return { project, created: true };
    }
    const managed = project.paseoProjectId === projectId;
    if (
      !managed ||
      project.root !== directory ||
      project.workspace !== directory ||
      project.name !== name
    ) {
      if (project.root !== directory)
        project.rtlRoot = rebaseRoot(project.rtlRoot, project.root, directory);
      if (
        !managed &&
        /^Synced with frontend workspace(?: \([^)]+\))?$/u.test(project.description)
      ) {
        project.description = "";
      }
      project.paseoProjectId = projectId;
      project.name = name;
      project.root = directory;
      project.workspace = directory;
      project.revision += 1;
      project.updatedAt = new Date().toISOString();
    }
    return { project, created: false };
  });
}

export async function belongsToProject(project, scope) {
  if (project.paseoProjectId) return project.paseoProjectId === scope.projectId;
  return (
    (await sameDirectory(project.workspace, scope.directory)) ||
    (scope.root !== scope.directory && (await sameDirectory(project.workspace, scope.root)))
  );
}
