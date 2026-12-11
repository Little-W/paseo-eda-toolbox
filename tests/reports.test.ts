import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyReportLine,
  distributionMarkers,
  nearestMarker,
  scanReportMarkers,
} from "../report-editor/markers";
import {
  listWorkspaceReports,
  readWorkspaceReport,
  reportKind,
  reportPreviewBytes,
} from "../server/report-library";

test("groups report formats without indexing ordinary workspace files", () => {
  assert.equal(reportKind("run/reports/setup_timing.rpt"), "timing");
  assert.equal(reportKind("run/qor.rpt"), "synthesis");
  assert.equal(reportKind("run/reports/tessent_faults_au.txt"), "dft");
  assert.equal(reportKind("run/innovus.log1"), "physical");
  assert.equal(reportKind("run/urg/coverage.csv"), "simulation");
  assert.equal(reportKind("run/run_reports/eda.md"), "summary");
  assert.equal(reportKind("README.md"), undefined);
  assert.equal(reportKind("reports/secret.v"), undefined);
  assert.equal(reportKind(".git/reports/log.rpt"), undefined);
});

test("lists and opens only regular reports inside the current workspace", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eda-report-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const outsider = join(root, "outside");
  await mkdir(join(workspace, "reports"), { recursive: true });
  await mkdir(outsider);
  const report = "WNS -0.12\nTest coverage 98.9%\n";
  await writeFile(join(workspace, "reports", "ab_timing.rpt"), report);
  await writeFile(join(workspace, "README.md"), "ordinary documentation");
  await writeFile(join(workspace, "reports", "binary.rpt"), Buffer.from([0xff, 0x00, 0x41]));
  await writeFile(join(workspace, "reports", "large.rpt"), "");
  await truncate(join(workspace, "reports", "large.rpt"), reportPreviewBytes + 1);
  await writeFile(join(outsider, "outside.rpt"), "outside");
  await symlink(join(outsider, "outside.rpt"), join(workspace, "reports", "alias.rpt"));
  await symlink(outsider, join(workspace, "linked-reports"));
  const indexed = await listWorkspaceReports(workspace);
  assert.deepEqual(indexed.reports.map(({ path }) => path).sort(), [
    "reports/ab_timing.rpt",
    "reports/binary.rpt",
    "reports/large.rpt",
  ]);
  assert.equal(indexed.limited, false);
  const content = await readWorkspaceReport(workspace, join(workspace, "reports", "ab_timing.rpt"));
  assert.equal(content.status, "ready");
  if (content.status === "ready") assert.equal(content.text, report);
  assert.equal((await readWorkspaceReport(workspace, "reports/binary.rpt")).status, "not-text");
  assert.equal((await readWorkspaceReport(workspace, "reports/large.rpt")).status, "too-large");
  await assert.rejects(readWorkspaceReport(workspace, "../outside/outside.rpt"), /inside/);
  await assert.rejects(readWorkspaceReport(workspace, "reports/alias.rpt"), /links/);
  await assert.rejects(readWorkspaceReport(workspace, "linked-reports/outside.rpt"), /links/);
  await assert.rejects(readWorkspaceReport(workspace, "README.md"), /not a recognized/);
});

test("distinguishes EDA diagnostics, timing sign and metric fields", () => {
  const rows = [
    ["\u001b[31m** Error: failed to load netlist\u001b[0m", "error"],
    ["[tool] WARNING: duplicate clock", "warning"],
    ["UVM_WARNING : 0 UVM_ERROR : 12", "error"],
    ["UVM_ERROR : 0 UVM_FATAL : 0", undefined],
    ["UVM_WARNING : 2", "warning"],
    ["0 out of 2590 sequential cells have violations", "drc"],
    ["0 DRC violations", "drc"],
    ["WNS = -0.00", "timing"],
    ["WNS = -.05", "error"],
    ["slack (VIOLATED) -0.09", "error"],
    ["Design (Hold) 0.03", "timing"],
    ["Fault coverage 98.49%", "coverage"],
    ["Total cell area: 45038.986683", "area"],
    ["Total dynamic power: 1.12 mW", "area"],
    ["DRC passed", "success"],
    ["dc_shell> echo Error", undefined],
    ["set delays slack", undefined],
  ] as const;
  for (const [line, kind] of rows) assert.equal(classifyReportLine(line), kind, line);
});

test("preserves precise line numbers through newline formats and long reports", () => {
  const lines = Array.from({ length: 85_000 }, (_, index) => {
    if (index === 3) return "Warning: check clock";
    if (index === 44_000) return "WNS -0.05";
    if (index === 84_998) return "Test coverage 98.90%";
    return "detail";
  });
  const { markers, lineCount } = scanReportMarkers(lines.join("\n"));
  assert.equal(lineCount, lines.length);
  assert.deepEqual(markers, [
    { line: 4, kind: "warning" },
    { line: 44_001, kind: "error" },
    { line: 84_999, kind: "coverage" },
  ]);
  assert.equal(nearestMarker(markers, 40_000)?.line, 44_001);
  assert.equal(nearestMarker(markers, lineCount)?.line, 84_999);
  const dense = Array.from({ length: 10_000 }, (_, index) => ({
    line: index + 1,
    kind: "warning" as const,
  }));
  const sampled = distributionMarkers(dense, dense.length, 100);
  assert.equal(sampled.length, 100);
  assert.equal(sampled.at(-1)?.line, 9_901);
  assert.deepEqual(scanReportMarkers("a\r\nWarning: x\rWNS 0.01\n").markers, [
    { line: 2, kind: "warning" },
    { line: 3, kind: "timing" },
  ]);
});
