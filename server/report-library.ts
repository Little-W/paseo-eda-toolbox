import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ReportFile } from "../shared/reports";

export const reportPreviewBytes = 3 * 1024 * 1024;
const maxReports = 1_000;
const maxEntries = 60_000;
const maxDepth = 24;
const excludedDirectories = /^(?:node_modules|simv\.daidir|csrc|__pycache__|\.paseo)$/i;
const reportDirectory = /^(?:reports?|run[_-]reports|summaries|logs?|results?|artifacts?)$/i;
const reportName =
  /(?:^|[._ -])(?:reports?|summary|summaries|qor|wns|tns|timing|slack|area|power|utili[sz]ation|drc|lvs|scan(?:chains?)?|atpg|faults?|coverage|congestion|cts|routing|verification)(?:[._ -]|$)/i;
const plainExtension = /\.(?:txt|md|markdown|json|csv|tsv|html?|out|sum)$/i;
const primaryExtension = /\.(?:rpt|report|log)(?:[.-]?\d+)?$/i;

function ignored(part: string) {
  return part.startsWith(".") || excludedDirectories.test(part);
}

export function reportKind(path: string): ReportFile["kind"] | undefined {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (parts.some(ignored)) return undefined;
  if (
    !primaryExtension.test(name) &&
    !(
      plainExtension.test(name) &&
      (reportName.test(name) || parts.slice(0, -1).some((part) => reportDirectory.test(part)))
    )
  )
    return undefined;
  const tags = path.toLowerCase().replace(/[._/ -]+/g, " ");
  if (/\b(?:timing|sta|wns|tns|slack|setup|hold)\b/.test(tags)) return "timing";
  if (/\b(?:dft|atpg|tessent|testmax|tmax|scan|scanchains?|faults?|mbist|ijtag)\b/.test(tags))
    return "dft";
  if (
    /\b(?:innovus|icc2?|fusion|physical|floorplan|placement|place|cts|route|routing|congestion|lvs)\b/.test(
      tags,
    )
  )
    return "physical";
  if (/\bdrc\b/.test(tags)) return "dft";
  if (/\b(?:vcs|simv|simulation|urg|uvm|coverage|verilator)\b/.test(tags)) return "simulation";
  if (/\b(?:dc|synthesis|synth|yosys|area|qor|power|utilization)\b/.test(tags)) return "synthesis";
  if (/\b(?:summary|summaries|run reports?)\b/.test(tags)) return "summary";
  return "other";
}

function scopedRelative(root: string, target: string) {
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw new Error("The report must be inside the current workspace.");
  return rel.split(sep).join("/");
}

function toReport(
  path: string,
  kind: ReportFile["kind"],
  info: { size: number; mtimeMs: number },
): ReportFile {
  return { path, name: basename(path), kind, size: info.size, modifiedAt: info.mtimeMs };
}

export async function listWorkspaceReports(root: string) {
  const reports: ReportFile[] = [];
  let entries = 0;
  let limited = false;
  // Visit likely report directories first, then descend into less specific workspace paths.
  const queues: [Array<{ dir: string; depth: number }>, Array<{ dir: string; depth: number }>] = [
    [],
    [{ dir: root, depth: 0 }],
  ];
  while (queues.some((queue) => queue.length)) {
    const item = queues[0].pop() ?? queues[1].pop();
    if (!item) break;
    const directory = await (async () => {
      if ((await realpath(item.dir)) !== item.dir) return null;
      return opendir(item.dir);
    })().catch((error: NodeJS.ErrnoException) => {
      if (item.depth === 0 || !["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code ?? ""))
        throw error;
      limited ||= error.code === "EACCES" || error.code === "EPERM";
      return null;
    });
    if (!directory) continue;
    for await (const entry of directory) {
      if (++entries > maxEntries) {
        limited = true;
        break;
      }
      if (ignored(entry.name) || entry.isSymbolicLink()) continue;
      const absolute = join(item.dir, entry.name);
      if (entry.isDirectory()) {
        if (item.depth >= maxDepth) {
          limited = true;
          continue;
        }
        queues[reportDirectory.test(entry.name) ? 0 : 1].push({
          dir: absolute,
          depth: item.depth + 1,
        });
        continue;
      }
      if (!entry.isFile()) continue;
      const path = scopedRelative(root, absolute);
      const kind = reportKind(path);
      if (!kind) continue;
      const info = await lstat(absolute).catch(() => null);
      if (info?.isFile()) reports.push(toReport(path, kind, info));
    }
    if (entries > maxEntries) break;
  }
  reports.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
  return { reports: reports.slice(0, maxReports), limited: limited || reports.length > maxReports };
}

export async function readWorkspaceReport(root: string, requestedPath: string) {
  if (requestedPath.includes("\0")) throw new Error("Invalid report path.");
  const absolutePath = resolve(root, requestedPath);
  const path = scopedRelative(root, absolutePath);
  const kind = reportKind(path);
  if (!kind) throw new Error("This file is not a recognized workspace report.");
  if ((await realpath(absolutePath)) !== absolutePath)
    throw new Error("Symbolic links are not followed in the report library.");
  const handle = await open(
    absolutePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    const actual = await realpath(
      process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : absolutePath,
    );
    if (actual !== absolutePath || !info.isFile())
      throw new Error("The report must be a regular file inside the current workspace.");
    const file = toReport(path, kind, info);
    if (info.size > reportPreviewBytes) return { status: "too-large" as const, file, absolutePath };
    const buffer = Buffer.alloc(info.size);
    let count = 0;
    while (count < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, count, buffer.byteLength - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, count));
    } catch {
      return { status: "not-text" as const, file, absolutePath };
    }
    if (text.includes("\0")) return { status: "not-text" as const, file, absolutePath };
    return { status: "ready" as const, file, absolutePath, text };
  } finally {
    await handle.close();
  }
}
