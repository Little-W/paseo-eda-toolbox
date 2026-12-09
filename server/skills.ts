import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic.js";
import { skillResources } from "./skills.gen.js";

export const skillNames = ["uvm-environment-template", "innovus-floorplan-assist"] as const;
type SkillName = (typeof skillNames)[number];

export function createSkillReader(dataDirectory: string) {
  const directories = new Map<SkillName, Promise<string>>();

  async function install(name: SkillName) {
    const skill = skillResources[name];
    const directory = join(dataDirectory, "skills", name, skill.version);
    await Promise.all(
      skill.files.map(({ path, text, executable }) =>
        writeFileAtomic(join(directory, path), text, {
          mode: executable ? 0o700 : 0o600,
          dirMode: 0o700,
        }),
      ),
    );
    return directory;
  }

  return async (name: SkillName) => {
    let pending = directories.get(name);
    if (!pending) {
      pending = install(name).catch((error) => {
        directories.delete(name);
        throw error;
      });
      directories.set(name, pending);
    }
    const directory = await pending;
    const templateRoot =
      name === "uvm-environment-template"
        ? join(directory, "framework", "uvm_template")
        : undefined;
    const guide = await readFile(join(directory, "SKILL.md"), "utf8");
    return {
      directory,
      ...(templateRoot ? { templateRoot } : {}),
      content: templateRoot ? guide.replaceAll("{{UVM_TEMPLATE_ROOT}}", templateRoot) : guide,
    };
  };
}
