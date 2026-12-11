import { useRpc } from "@getpaseo/plugin/client";
import { useState } from "react";
import { View } from "react-native";
import { edaAnalyzeReport } from "../shared/eda";
import { entries, record, text, type RecordValue, type SharedProps } from "./model";
import { Button, Card, Copy, Item, Section, rail } from "./ui";
import type { WorkflowTarget } from "./workflows";

export function jobSummary(job: RecordValue, status: string) {
  const percent = record(job.progress).percent;
  return [
    status,
    typeof percent === "number" ? percent + "%" : "",
    text(record(job.analysis).verdict),
  ]
    .filter(Boolean)
    .join(" · ");
}

function metricValue(value: unknown) {
  return typeof value === "number" ? String(value) : "—";
}

export function JobResults({
  job,
  colors,
  compact,
  tr,
  busy,
  act,
  openFile,
  openWorkflow,
}: Pick<SharedProps, "colors" | "compact" | "tr" | "busy" | "act"> & {
  job: RecordValue;
  openFile(path: string, line?: number): void;
  openWorkflow(target: WorkflowTarget): void;
}) {
  const analyze = useRpc(edaAnalyzeReport);
  const [review, setReview] = useState<RecordValue>();
  const analysis = review ?? record(job.analysis);
  const progress = record(job.progress);
  const metrics = record(analysis.metrics);
  const scan = record(metrics.scan);
  const timing = record(metrics.timing);
  const atpg = record(metrics.atpg);
  const area = record(metrics.area);
  const runId = text(job.workflowRunId);
  const directory = text(job.directory);
  const reportFile = (relative: string, line?: number) => {
    if (directory && relative) openFile(directory.replace(/[/\\]+$/u, "") + "/" + relative, line);
  };
  return (
    <>
      {Boolean(runId) && (
        <Button
          colors={colors}
          compact={compact}
          icon="Workflow"
          label={tr("Open workflow run")}
          onPress={() => openWorkflow({ runId })}
        />
      )}
      {typeof progress.percent === "number" && (
        <Section colors={colors} label={tr("DFT progress")} hint={progress.percent + "%"}>
          <Card colors={colors}>
            <View
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: progress.percent }}
              style={{
                height: 4,
                backgroundColor: colors.surface2,
                borderRadius: 2,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  height: 4,
                  width: `${Math.max(0, Math.min(100, progress.percent))}%`,
                  backgroundColor: colors.accent,
                }}
              />
            </View>
            {entries(progress.stages).map((stage) => (
              <View key={text(stage.id)} style={{ ...rail, justifyContent: "space-between" }}>
                <Copy colors={colors}>
                  {tr(stage.id === "synthesis" ? "synthesis" : text(stage.label))}
                </Copy>
                <Copy colors={colors} quiet>
                  {tr(
                    (
                      { running: "Running", completed: "Completed", failed: "Failed" } as Record<
                        string,
                        string
                      >
                    )[text(stage.status)] ?? text(stage.status),
                  )}
                </Copy>
              </View>
            ))}
          </Card>
        </Section>
      )}
      <Section
        colors={colors}
        label={tr("Report analysis")}
        actions={() => (
          <Button
            colors={colors}
            compact={compact}
            icon="FileSearch"
            label={tr("Analyze reports")}
            disabled={busy || job.status === "running"}
            onPress={() => act(async () => setReview(await analyze({ jobId: text(job.id) })))}
          />
        )}
      >
        {analysis.verdict ? (
          <Card colors={colors}>
            <Copy colors={colors} strong>
              {text(analysis.verdict)}
              {typeof analysis.score === "number" ? " · " + analysis.score + "/100" : ""}
            </Copy>
            <View style={rail}>
              {[
                ["DRC violations", record(metrics.drc).violations],
                ["Scan chains", scan.chainCount],
                ["Scan cells", scan.totalScanCells],
                ["WNS", timing.wns],
                ["TNS", timing.tns],
                ["Cell area", area.totalCellArea ?? area.totalArea],
                ["Stuck-at test coverage (%)", record(atpg.stuckAt).testCoverage],
                ["Stuck-at fault coverage (%)", record(atpg.stuckAt).faultCoverage],
                ["Transition test coverage (%)", record(atpg.transition).testCoverage],
                ["Transition fault coverage (%)", record(atpg.transition).faultCoverage],
              ].map(([label, value]) => (
                <Copy key={String(label)} colors={colors} quiet>
                  {tr(String(label))} · {metricValue(value)}
                </Copy>
              ))}
            </View>
            {Array.isArray(analysis.recommendations) &&
              analysis.recommendations
                .filter((v): v is string => typeof v === "string")
                .map((v) => (
                  <Copy key={v} colors={colors}>
                    {v}
                  </Copy>
                ))}
            {entries(analysis.findings).map((f) => (
              <Item
                key={text(f.id)}
                colors={colors}
                title={text(f.title)}
                status={text(f.severity)}
                detail={text(f.file) + (typeof f.lineNumber === "number" ? ":" + f.lineNumber : "")}
                onPress={() =>
                  reportFile(
                    text(f.file),
                    typeof f.lineNumber === "number" ? f.lineNumber : undefined,
                  )
                }
              />
            ))}
            {Array.isArray(analysis.reportsScanned) &&
              analysis.reportsScanned
                .filter((v): v is string => typeof v === "string")
                .map((path) => (
                  <Button
                    key={path}
                    colors={colors}
                    compact={compact}
                    icon="FileText"
                    label={path}
                    onPress={() => reportFile(path)}
                  />
                ))}
          </Card>
        ) : (
          <Copy colors={colors} quiet>
            {tr("No report analysis yet.")}
          </Copy>
        )}
      </Section>
    </>
  );
}
