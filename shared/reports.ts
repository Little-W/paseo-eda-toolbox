import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const reportKinds = [
  "timing",
  "synthesis",
  "dft",
  "physical",
  "simulation",
  "summary",
  "other",
] as const;
export const reportFile = z.object({
  path: z.string(),
  name: z.string(),
  kind: z.enum(reportKinds),
  size: z.number().nonnegative(),
  modifiedAt: z.number(),
});
export type ReportFile = z.infer<typeof reportFile>;

const workspace = z.object({ workspaceId: z.string().min(1) });
export const edaReportList = defineRpc({
  name: "eda.reports.list",
  input: workspace,
  output: z.object({ reports: z.array(reportFile), limited: z.boolean() }),
});
export const edaReportRead = defineRpc({
  name: "eda.reports.read",
  input: workspace.extend({ path: z.string().min(1).max(4096) }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      file: reportFile,
      absolutePath: z.string(),
      text: z.string(),
    }),
    z.object({
      status: z.enum(["too-large", "not-text"]),
      file: reportFile,
      absolutePath: z.string(),
    }),
  ]),
});
export const edaReportEditor = defineRpc({
  name: "eda.reports.editor",
  input: z.object({}),
  output: z.object({ html: z.string() }),
});
