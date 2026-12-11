import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";

const maxTextBytes = 512 * 1024;
const maxManifestBytes = 8 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/i);
const fileRecord = z.object({
  destination: z.string(),
  size: z.number().int().nonnegative(),
  sha256: digest,
  role: z.string(),
  source: z.string().optional(),
});
const manifestRecord = z.object({
  projectId: z.string(),
  generationId: z.string(),
  files: z.array(fileRecord).max(8192),
});
export type GeneratedFileMeta = z.output<typeof fileRecord>;

export function canOverrideGeneratedFile(role: string) {
  return ["dc_driver", "timing_driver", "atpg_driver", "constraints"].includes(role);
}

export function canReadGeneratedFile(file: z.output<typeof fileRecord>) {
  return (
    file.size <= maxTextBytes &&
    /\.(tcl|sdc|do|sh|json|md|f)$/i.test(file.destination) &&
    (!file.source || canOverrideGeneratedFile(file.role))
  );
}

export function generatedFileDescriptor(file: GeneratedFileMeta) {
  return {
    ...file,
    previewable: canReadGeneratedFile(file),
  };
}

async function readUnder(root: string, destination: string, maxBytes: number) {
  const file = join(root, destination);
  const delta = relative(root, file);
  if (
    !delta ||
    delta === ".." ||
    delta.startsWith(".." + sep) ||
    isAbsolute(delta) ||
    isAbsolute(destination)
  )
    throw new Error("The file is outside the generated bundle.");
  if ((await realpath(file)) !== file) throw new Error("Generated files cannot be symbolic links.");
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new Error("The generated file is too large to preview.");
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > info.size)
      throw new Error("The generated file has changed. Generate it again.");
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readGeneratedFile(
  projectId: string,
  directory: string,
  input: { destination: string; generationId: string },
) {
  const root = await realpath(directory);
  const manifest = manifestRecord.parse(
    JSON.parse((await readUnder(root, "manifest.json", maxManifestBytes)).toString("utf8")),
  );
  if (manifest.projectId !== projectId || manifest.generationId !== input.generationId)
    throw new Error("This bundle has changed. Generate the scripts again.");
  const file = manifest.files.find(({ destination }) => destination === input.destination);
  if (!file || !canReadGeneratedFile(file))
    throw new Error("This file is not a previewable generated script or report.");
  const bytes = await readUnder(root, file.destination, maxTextBytes);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== file.sha256) throw new Error("The generated file has changed. Generate it again.");
  return {
    content: bytes.toString("utf8"),
    sha256: actual,
    path: join(root, file.destination),
    role: file.role,
  };
}
