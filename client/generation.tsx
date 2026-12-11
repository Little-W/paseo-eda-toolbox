import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import {
  backendPhases,
  edaGenerate,
  edaProjects,
  edaScripts,
  flowStages,
  object,
  repairModes,
  tools,
} from "../shared/eda";
import { tessentSettings, type TessentSettings } from "../shared/tessent";
import type { generateInput } from "../shared/eda";
import type { z } from "zod";
import { ContextPicker } from "./context-picker";
import { SlideIn } from "./motion";
import {
  entries,
  text,
  toolLabels,
  type RecordValue,
  type SharedProps,
  type ToolDraft,
} from "./model";
import { downloadText, PathActions, PathField } from "./paths";
import { Button, Card, Code, Copy, Field, Item, Notice, Section, rail } from "./ui";

const flowChoices = ["dc", "tessent", "from_netlist", "from_existing_floorplan"] as const;
const flowLabels = ["DC / DFT", "Tessent DFT", "Innovus from netlist", "Innovus from existing DEF"];
const tessentPathFields = [
  ["netlist", "Mapped functional netlist"],
  ["functionalSdc", "Functional SDC"],
  ["cellLibrary", "Tessent cell library"],
  ["dcSetup", "Design Compiler startup Tcl"],
  ["overlay", "Project overlay Tcl (optional)"],
] as const;
const phaseLabels = ["Preflight", "MMMC", "Macro inventory", "Floorplan"];
const stageLabels = [
  "Complete flow",
  "Read and link",
  "Synthesis",
  "DFT rules check",
  "Before scan insertion",
  "Scan insertion",
  "MBIST insertion",
  "MBIST simulation",
];
const repairLabels = ["No DRC repair", "Clock only", "Clock, reset and set", "Reset and set"];
const defPhases = ["full", "preflight"] as const;
const defLabels = ["Complete physical design flow", "Preflight"];

type Flow = (typeof flowChoices)[number];
type Stage = (typeof flowStages)[number];
type Repair = (typeof repairModes)[number];
type Phase = (typeof backendPhases)[number];
type DefPhase = (typeof defPhases)[number];

function options<T extends string>(
  ids: readonly T[],
  labels: readonly string[],
  tr: SharedProps["tr"],
) {
  return ids.map((value, index) => ({ value, label: tr(labels[index] ?? value) }));
}

function settingsPage(flow: Flow, stage: Stage, phase: Phase) {
  if (flow === "tessent") return "tessent";
  if (flow === "from_netlist" && phase === "mmmc") return "corners";
  if (flow !== "dc") return "entry";
  if (stage.startsWith("mbist_")) return "atpg";
  if (stage === "drc_check" || stage.includes("insertion")) return "scan";
  return "synth-strategy";
}

interface GenerationProps extends SharedProps {
  project: RecordValue;
  review(draft: ToolDraft): void;
  reload(): Promise<void>;
  configure(page: string): void;
}

export function Generation(props: GenerationProps) {
  const { colors, compact, workspaceId, directory, project, tr, act, busy, reload, configure } =
    props;
  const generate = useRpc(edaGenerate);
  const projects = useRpc(edaProjects);
  const projectId = text(project.id);
  const toolbox = object.safeParse(project.toolbox).data;
  const modules = object.safeParse(toolbox?.modules).data;
  const top = text(object.safeParse(project.design).data?.top);
  const [tessentDraft, setTessentDraft] = useState<TessentSettings>();
  const savedTessent = useMemo(
    () => tessentSettings.safeParse(toolbox?.tessent).data ?? {},
    [toolbox?.tessent],
  );
  const tessent = tessentDraft ?? savedTessent;
  const saveTessent = useCallback(() => {
    act(async () => {
      await projects({
        command: {
          action: "save",
          projectId,
          expectedRevision: Number(project.revision),
          changes: {
            toolbox: { ...toolbox, tessent: object.parse(JSON.parse(JSON.stringify(tessent))) },
          },
        },
      });
      await reload();
      setTessentDraft(undefined);
    });
  }, [act, project.revision, projectId, projects, reload, tessent, toolbox]);
  const [flow, setFlow] = useState<Flow>("dc");
  const [stage, setStage] = useState<Stage>("full");
  const [repair, setRepair] = useState<Repair>("none");
  const [phase, setPhase] = useState<Phase>("preflight");
  const [defPhase, setDefPhase] = useState<DefPhase>("full");
  const [output, setOutput] = useState("");
  const [bundle, setBundle] = useState<RecordValue>();
  const [showResult, setShowResult] = useState(false);
  const flowOptions = useMemo(() => options(flowChoices, flowLabels, tr), [tr]);
  const stageOptions = useMemo(
    () =>
      options(flowStages, stageLabels, tr).filter(({ value }) => {
        if (value.startsWith("mbist_")) return modules?.mbist === true;
        if (["drc_check", "pre_insertion", "scan_insertion"].includes(value))
          return modules?.scan === true;
        return true;
      }),
    [modules?.mbist, modules?.scan, tr],
  );
  const repairOptions = useMemo(() => options(repairModes, repairLabels, tr), [tr]);
  const phaseOptions = useMemo(() => options(backendPhases, phaseLabels, tr), [tr]);
  const defOptions = useMemo(() => options(defPhases, defLabels, tr), [tr]);
  const chosenStage = stageOptions.some(({ value }) => value === stage) ? stage : "full";
  const back = useCallback(() => setShowResult(false), []);
  const previous = useCallback(() => setShowResult(true), []);
  const submit = useCallback(() => {
    act(async () => {
      let backendPhase: Phase | undefined;
      if (flow === "from_netlist") backendPhase = phase;
      if (flow === "from_existing_floorplan" && defPhase === "preflight")
        backendPhase = "preflight";
      let selection: z.input<typeof generateInput>;
      if (flow === "dc") selection = { projectId, flowStage: chosenStage, drcRepairMode: repair };
      else if (flow === "tessent") selection = { projectId, tessent };
      else selection = { projectId, backendOnly: true, backendMode: flow, backendPhase };
      const result = await generate({
        ...selection,
        workspaceId,
        directory: output.trim() || undefined,
      });
      setBundle(result);
      setShowResult(true);
    });
  }, [
    act,
    generate,
    workspaceId,
    projectId,
    output,
    flow,
    chosenStage,
    repair,
    phase,
    defPhase,
    tessent,
  ]);
  if (showResult && bundle) {
    return (
      <SlideIn key={text(bundle.generationId)} variant="result">
        <Bundle {...props} bundle={bundle} back={back} />
      </SlideIn>
    );
  }
  const configurationPage = settingsPage(flow, chosenStage, phase);
  return (
    <SlideIn key="generation-config" direction={bundle ? "back" : "forward"} variant="result">
      <Section
        colors={colors}
        label={tr("Generation")}
        hint={tr("Generate a script bundle for review. This step does not run an EDA program.")}
      >
        <Card colors={colors}>
          <SettingsSelect<Flow>
            label={tr("Flow")}
            value={flow}
            options={flowOptions}
            onValueChange={setFlow}
            disabled={busy}
          />
          {flow === "dc" && (
            <SettingsSelect<Stage>
              label={tr("Stage")}
              value={chosenStage}
              options={stageOptions}
              onValueChange={setStage}
              disabled={busy}
            />
          )}
          {flow === "dc" && (
            <SettingsSelect<Repair>
              label={tr("DRC repair")}
              value={repair}
              options={repairOptions}
              onValueChange={setRepair}
              disabled={busy}
            />
          )}
          {flow === "from_netlist" && (
            <SettingsSelect<Phase>
              label={tr("Stage")}
              value={phase}
              options={phaseOptions}
              onValueChange={setPhase}
              disabled={busy}
            />
          )}
          {flow === "from_existing_floorplan" && (
            <SettingsSelect<DefPhase>
              label={tr("Stage")}
              value={defPhase}
              options={defOptions}
              onValueChange={setDefPhase}
              disabled={busy}
            />
          )}
          {flow === "tessent" && (
            <TessentFields
              colors={colors}
              compact={compact}
              busy={busy}
              tr={tr}
              top={top}
              root={text(project.root) || directory}
              defaultSdc={text(toolbox?.constraint_file)}
              tessent={tessent}
              change={setTessentDraft}
            />
          )}
          <PathField
            colors={colors}
            compact={compact}
            label={tr("Output directory (optional)")}
            value={output}
            change={setOutput}
            base={directory}
          />
          <Copy colors={colors} quiet>
            {tr("Leave the directory blank to use the default location under the workspace.")}
          </Copy>
          <View style={rail}>
            <Button
              colors={colors}
              compact={compact}
              icon="Settings2"
              label={tr("Edit flow parameters")}
              onPress={() => configure(configurationPage)}
              disabled={busy}
            />
            <Button
              colors={colors}
              compact={compact}
              icon="Layers"
              primary
              label={tr("Generate scripts")}
              onPress={submit}
              disabled={busy}
            />
            {flow === "tessent" && (
              <Button
                colors={colors}
                compact={compact}
                icon="Save"
                label={tr("Save Tessent settings")}
                onPress={saveTessent}
                disabled={busy || !tessentDraft}
              />
            )}
            {bundle && (
              <Button
                colors={colors}
                compact={compact}
                label={tr("Previous result")}
                onPress={previous}
              />
            )}
          </View>
        </Card>
      </Section>
    </SlideIn>
  );
}

type TessentFieldsProps = Pick<SharedProps, "colors" | "compact" | "busy" | "tr"> & {
  top: string;
  root: string;
  defaultSdc: string;
  tessent: TessentSettings;
  change(next: TessentSettings): void;
};

function TessentFields({
  colors,
  compact,
  busy,
  tr,
  top,
  root,
  defaultSdc,
  tessent,
  change,
}: TessentFieldsProps) {
  const levels = useMemo(
    () => options(["block", "top"] as const, ["Physical block", "Chip top"], tr),
    [tr],
  );
  const mbistOptions = useMemo(
    () => options(["on", "off"] as const, ["Include MBIST", "Boundary scan only"], tr),
    [tr],
  );
  const changeTop = useCallback(
    (designName: string) => change({ ...tessent, designName }),
    [change, tessent],
  );
  const changeLevel = useCallback(
    (level: "block" | "top") => change({ ...tessent, level }),
    [change, tessent],
  );
  const changeMbist = useCallback(
    (value: "on" | "off") => change({ ...tessent, mbist: value === "on" }),
    [change, tessent],
  );
  const paths = useMemo(
    () =>
      tessentPathFields.map(([key, label]) => ({
        key,
        label: tr(label),
        value: tessent[key] ?? (key === "functionalSdc" ? defaultSdc : ""),
        onChange: (value: string) => change({ ...tessent, [key]: value }),
      })),
    [tr, tessent, defaultSdc, change],
  );
  return (
    <>
      <Copy colors={colors} quiet>
        {tr(
          "Generate all 17 stages. Edit the complete DFT configuration under Projects. The Tcl overlay is optional.",
        )}
      </Copy>
      <Field
        colors={colors}
        label={tr("Tessent top module")}
        value={tessent.designName ?? ""}
        placeholder={top}
        onChange={changeTop}
      />
      <SettingsSelect<"block" | "top">
        label={tr("Tessent design level")}
        value={tessent.level ?? "block"}
        options={levels}
        onValueChange={changeLevel}
        disabled={busy}
      />
      {tessent.level === "top" && (
        <SettingsSelect<"on" | "off">
          label={tr("Chip-level MBIST")}
          value={tessent.mbist === false ? "off" : "on"}
          options={mbistOptions}
          onValueChange={changeMbist}
          disabled={busy}
        />
      )}
      {paths.map(({ key, label, value, onChange }) => (
        <PathField
          key={key}
          colors={colors}
          compact={compact}
          label={label}
          value={value}
          change={onChange}
          base={root}
          directory={false}
        />
      ))}
    </>
  );
}

function Bundle(props: GenerationProps & { bundle: RecordValue; back(): void }) {
  const {
    colors,
    compact,
    workspaceId,
    hostId,
    project,
    tr,
    act,
    busy,
    bundle,
    back,
    review,
    reload,
  } = props;
  const call = useRpc(edaScripts);
  const folder = text(bundle.flowDirectory);
  const generationId = text(bundle.generationId);
  const projectId = text(project.id);
  const allFiles = useMemo(() => entries(bundle.files), [bundle.files]);
  const files = useMemo(() => allFiles.filter((file) => file.previewable), [allFiles]);
  const choices = useMemo(
    () =>
      files.map((file) => ({
        value: text(file.destination),
        label: text(file.destination),
        detail: text(file.sha256),
      })),
    [files],
  );
  const [selected, select] = useState(
    text(
      (
        files.find((file) => file.role === "dc_driver" || file.role === "tessent_readme") ??
        files[0]
      )?.destination,
    ),
  );
  const [draft, edit] = useState<string>();
  const [showManifest, setManifest] = useState(false);
  const [saved, setSaved] = useState("");
  const metadata = files.find((item) => item.destination === selected);
  const preview = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, generationId, selected, "generated-file"],
    enabled: selected.length > 0,
    queryFn: async () =>
      object.parse(
        await call({
          workspaceId,
          projectId,
          action: "generated_read",
          args: { directory: folder, generationId, destination: selected },
        }),
      ),
    retry: false,
  });
  const content = text(preview.data?.content);
  const body = draft ?? content;
  const manifest = JSON.stringify(bundle, null, 2);

  const choose = useCallback((value: string) => {
    select(value);
    edit(undefined);
    setSaved("");
  }, []);
  const saveOverride = useCallback(() => {
    act(async () => {
      await call({
        workspaceId,
        projectId,
        action: "generated_edit",
        args: {
          directory: folder,
          generationId,
          destination: selected,
          content: body,
          expectedHash: text(preview.data?.sha256),
        },
      });
      setSaved(tr("Override saved for the next generation. The current bundle is unchanged."));
      await reload();
    });
  }, [
    act,
    call,
    workspaceId,
    projectId,
    folder,
    generationId,
    selected,
    body,
    preview.data?.sha256,
    tr,
    reload,
  ]);
  const configuration = useCallback(
    () => (
      <Button colors={colors} compact={compact} label={tr("Generation settings")} onPress={back} />
    ),
    [colors, compact, tr, back],
  );
  const downloadManifest = useCallback(
    () => act(() => downloadText("manifest.json", manifest)),
    [act, manifest],
  );
  const toggleManifest = useCallback(() => setManifest((open) => !open), []);
  const downloadFile = useCallback(
    () => act(() => downloadText(selected, body)),
    [act, selected, body],
  );

  return (
    <Section colors={colors} label={tr("Generated bundle")} hint={folder} actions={configuration}>
      <Card colors={colors}>
        <View style={rail}>
          <PathActions colors={colors} compact={compact} value={folder} />
          <Button
            colors={colors}
            compact={compact}
            icon="Download"
            label={tr("Download manifest")}
            onPress={downloadManifest}
          />
          <Button
            colors={colors}
            compact={compact}
            label={tr(showManifest ? "Hide file manifest" : "Show file manifest")}
            onPress={toggleManifest}
          />
        </View>
        {bundle.flowStage === "tessent_dft" && (
          <Copy colors={colors} quiet>
            {tr("From the generated folder, run bash run.sh list to see the stages.")}
          </Copy>
        )}
        {showManifest && <Code colors={colors}>{manifest}</Code>}
        {entries(bundle.runRequests).map((request) => (
          <RunRequest
            key={JSON.stringify([request.tool, request.args])}
            colors={colors}
            label={tr("Review command in Jobs")}
            request={request}
            review={review}
          />
        ))}
      </Card>
      {files.length > 0 && (
        <Card colors={colors}>
          <ContextPicker
            colors={colors}
            compact={compact}
            label={tr("Generated file")}
            value={selected}
            options={choices}
            onChange={choose}
          />
          {preview.isPending && <Loading />}
          {preview.error && (
            <Notice colors={colors} error>
              {preview.error.message}
            </Notice>
          )}
          {metadata && preview.data && (
            <>
              <Copy colors={colors} quiet>
                {text(preview.data.sha256)}
              </Copy>
              {metadata.editable ? (
                <Field
                  colors={colors}
                  label={tr("Generated script content")}
                  value={body}
                  onChange={edit}
                  multiline
                  code
                />
              ) : (
                <Code colors={colors}>{content}</Code>
              )}
              <View style={rail}>
                <PathActions
                  colors={colors}
                  compact={compact}
                  value={text(preview.data.path)}
                  directory={false}
                />
                <Button
                  colors={colors}
                  compact={compact}
                  label={tr("Download generated file")}
                  icon="Download"
                  onPress={downloadFile}
                />
                {metadata.editable && (
                  <Button
                    colors={colors}
                    compact={compact}
                    label={tr("Save script override")}
                    primary
                    onPress={saveOverride}
                    disabled={busy || draft === undefined || draft === content}
                  />
                )}
              </View>
              {Boolean(saved) && <Notice colors={colors}>{saved}</Notice>}
            </>
          )}
        </Card>
      )}
      <Overrides {...props} />
    </Section>
  );
}

function RunRequest({
  colors,
  label,
  request,
  review,
}: {
  colors: SharedProps["colors"];
  label: string;
  request: RecordValue;
  review(draft: ToolDraft): void;
}) {
  const tool = tools.find((value) => value === request.tool);
  const show = useCallback(() => {
    if (!tool) return;
    review({
      name: tool,
      args: Array.isArray(request.args)
        ? request.args.filter((arg): arg is string => typeof arg === "string")
        : [],
      bundle: text(request.bundleDirectory),
      artifacts: Array.isArray(request.expectedArtifacts)
        ? request.expectedArtifacts.join(", ")
        : "",
    });
  }, [review, request, tool]);
  return tool ? (
    <Item colors={colors} title={toolLabels[tool]} detail={label} onPress={show} />
  ) : null;
}

const overrideKinds = ["tcl_overrides", "source_replacements"] as const;
type OverrideKind = (typeof overrideKinds)[number];

function Overrides({ colors, compact, project, tr, act, reload, busy }: GenerationProps) {
  const call = useRpc(edaProjects);
  const toolbox = useMemo(() => object.safeParse(project.toolbox).data ?? {}, [project.toolbox]);
  const current = overrideKinds.flatMap((kind) =>
    entries(toolbox[kind]).map((row) => ({ kind, row })),
  );
  const remove = useCallback(
    (kind: OverrideKind, destination: string) => {
      const retained = entries(toolbox[kind]).filter((item) => item.destination !== destination);
      act(async () => {
        await call({
          command: {
            action: "save",
            projectId: text(project.id),
            expectedRevision: Number(project.revision),
            changes: { toolbox: { ...toolbox, [kind]: retained } },
          },
        });
        await reload();
      });
    },
    [toolbox, act, call, project.id, project.revision, reload],
  );
  return (
    <Card colors={colors}>
      <Copy colors={colors} strong>
        {tr("Project overrides")}
      </Copy>
      {current.length === 0 && (
        <Copy colors={colors} quiet>
          {tr("No script or RTL overrides are registered.")}
        </Copy>
      )}
      {current.map(({ kind, row }) => (
        <OverrideRow
          key={kind + text(row.destination)}
          colors={colors}
          compact={compact}
          label={tr("Remove override")}
          kind={kind}
          row={row}
          root={text(project.root)}
          remove={remove}
          busy={busy}
        />
      ))}
    </Card>
  );
}

function OverrideRow({
  colors,
  compact,
  label,
  kind,
  row,
  root,
  remove,
  busy,
}: {
  colors: SharedProps["colors"];
  compact: boolean;
  label: string;
  kind: OverrideKind;
  row: RecordValue;
  root: string;
  remove(kind: OverrideKind, name: string): void;
  busy: boolean;
}) {
  const name = text(row.destination);
  const clear = useCallback(() => remove(kind, name), [remove, kind, name]);
  return (
    <View style={rail}>
      <Copy colors={colors}>{name}</Copy>
      <PathActions
        colors={colors}
        compact={compact}
        value={text(row.source)}
        base={root}
        directory={false}
      />
      <Button colors={colors} compact={compact} label={label} disabled={busy} onPress={clear} />
    </View>
  );
}
