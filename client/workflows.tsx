import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { edaJobs } from "../shared/eda";
import { type SharedProps } from "./model";
import { Button, Card, Copy, Item, Notice, Section } from "./ui";

export type WorkflowTarget = { runId?: string; templateId?: string };
const templates = [
  ["tpl-builtin-dft-7stage-flow", "DFT seven-stage flow"],
  ["tpl-builtin-uvm-waveform-debug-flow", "UVM waveform debugging"],
  ["tpl-builtin-cdv-vcs-witness-flow", "Coverage-driven UVM verification"],
] as const;

export function Workflows({
  colors,
  compact,
  hostId,
  workspaceId,
  workflowRunId,
  tr,
  projectTemplate,
  open,
  showJobs,
  showVerification,
}: SharedProps & {
  projectTemplate: string;
  open(target: WorkflowTarget): void;
  showJobs(): void;
  showVerification(): void;
}) {
  const jobs = useRpc(edaJobs);
  const query = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "jobs", workflowRunId],
    queryFn: () => jobs({ workspaceId, workflowRunId }),
    refetchInterval: 4000,
  });
  const counts = new Map<string, number>();
  for (const item of query.data ?? []) {
    const id = item.workflowRunId;
    if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return (
    <>
      <Section
        colors={colors}
        label={tr("Workflow runs")}
        actions={() => (
          <Button
            colors={colors}
            compact={compact}
            icon="Workflow"
            label={tr("Open workflow editor")}
            onPress={() => open({})}
          />
        )}
      >
        <Card colors={colors}>
          {query.isLoading && <Loading />}
          {query.error && (
            <Notice colors={colors} error>
              {query.error.message}
            </Notice>
          )}
          {workflowRunId ? (
            <>
              <Item
                colors={colors}
                title={tr("Open workflow run")}
                detail={workflowRunId}
                onPress={() => open({ runId: workflowRunId })}
              />
              <Button
                colors={colors}
                compact={compact}
                label={tr("View tool jobs")}
                onPress={showJobs}
              />
              <Button
                colors={colors}
                compact={compact}
                label={tr("View simulations")}
                onPress={showVerification}
              />
            </>
          ) : (
            [...counts].map(([id, count]) => (
              <Item
                key={id}
                colors={colors}
                title={id}
                detail={tr("Tool jobs") + " · " + count}
                onPress={() => open({ runId: id })}
              />
            ))
          )}
          {!workflowRunId && query.isSuccess && !counts.size && (
            <Copy colors={colors} quiet>
              {tr("No workflow jobs in this workspace.")}
            </Copy>
          )}
        </Card>
      </Section>
      <Section colors={colors} label={tr("Workflow templates")}>
        <Card colors={colors}>
          {Boolean(projectTemplate) && !templates.some(([id]) => id === projectTemplate) && (
            <Item
              colors={colors}
              title={tr("Project workflow")}
              detail={projectTemplate}
              onPress={() => open({ templateId: projectTemplate })}
            />
          )}
          {templates.map(([id, label]) => (
            <Item
              key={id}
              colors={colors}
              title={tr(label)}
              detail={id === projectTemplate ? tr("Project workflow") : undefined}
              onPress={() => open({ templateId: id })}
            />
          ))}
        </Card>
      </Section>
    </>
  );
}
