import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Loading, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { edaScripts, object } from "../shared/eda";
import { entries, text, type SharedProps } from "./model";
import { downloadText, PathActions, PathField } from "./paths";
import { Button, Card, Code, Copy, Field, Item, Notice, Section, rail } from "./ui";

const stages = [
  "synthesis",
  "constraints",
  "dft",
  "timing",
  "pnr",
  "verification",
  "custom",
  "before_analyze",
  "after_link",
  "pre",
  "before_compile",
  "post",
  "before_synthesis_export",
  "dft_insertion",
  "after_test_protocol",
  "after_pre_drc",
  "before_scan_insertion",
  "after_scan_insertion",
  "dft_verification",
  "before_scan_export",
  "mbist_insertion",
  "tessent_dofile",
] as const;
const builtInStages = ["constraints", "synthesis", "dft", "timing", "pnr", "verification"] as const;
const kinds = ["tcl", "sdc", "do", "sh"] as const;
const kindOptions = kinds.map((value) => ({ value, label: value.toUpperCase() }));
const split = { ...rail, alignItems: "flex-start", gap: 16 } as const;
const side = { flexGrow: 1, flexBasis: 220, minWidth: 0 } as const;
const body = { flexGrow: 2, flexBasis: 440, minWidth: 0 } as const;

interface Script {
  id: string;
  name: string;
  stage: string;
  kind: string;
  content: string;
  usage: "extension" | "driver";
  sourceMode: "inline" | "file";
  path: string;
  enabled: boolean;
}
const fresh: Script = {
  id: "",
  name: "",
  stage: "constraints",
  kind: "sdc",
  content: "",
  usage: "extension",
  sourceMode: "inline",
  path: "",
  enabled: true,
};

function scriptRecord(value: unknown) {
  const item = object.parse(value);
  const script: Script = {
    id: text(item.id),
    name: text(item.name),
    stage: text(item.stage),
    kind: text(item.kind),
    content: text(item.content),
    usage: item.usage === "driver" ? "driver" : "extension",
    sourceMode: item.sourceMode === "file" ? "file" : "inline",
    path: text(item.path),
    enabled: item.enabled !== false,
  };
  return script;
}

interface ScriptsProps extends SharedProps {
  projectId: string;
  active: boolean;
  root: string;
}

export function Scripts(props: ScriptsProps) {
  const { colors, compact, hostId, workspaceId, projectId, active, root, tr, busy, act } = props;
  const call = useRpc(edaScripts);
  const list = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, projectId, "scripts"],
    queryFn: async () =>
      entries(object.parse(await call({ workspaceId, projectId, action: "list" })).scripts),
    enabled: active,
  });
  const [script, setScript] = useState(fresh);
  const [params, setParams] = useState<Record<string, string>>();
  const [fileHash, setFileHash] = useState("");
  const [saved, setSaved] = useState("");
  const rows = list.data ?? [];
  const order = rows.map((item) => text(item.id));
  const index = order.indexOf(script.id);
  const controls = useMemo(
    () => ({
      stages: stages.map((value) => ({ value, label: tr(value) })),
      usage: [
        { value: "extension", label: tr("Stage extension") },
        { value: "driver", label: tr("Standalone driver") },
      ] as const,
      modes: [
        { value: "inline", label: tr("Inline content") },
        { value: "file", label: tr("Registered file") },
      ] as const,
    }),
    [tr],
  );
  const request = useCallback(
    (action: Parameters<typeof call>[0]["action"], args: Record<string, unknown> = {}) =>
      call({ workspaceId, projectId, action, args: object.parse(args) }),
    [call, workspaceId, projectId],
  );
  const accept = useCallback((value: unknown) => {
    setScript(scriptRecord(object.parse(value).script));
    setFileHash("");
    setParams(undefined);
  }, []);
  const update = useCallback((fields: Partial<Script>) => {
    setScript((current) => ({ ...current, ...fields }));
    setSaved("");
  }, []);
  const editName = useCallback((name: string) => update({ name }), [update]);
  const editStage = useCallback((stage: string) => update({ stage }), [update]);
  const editKind = useCallback((kind: string) => update({ kind }), [update]);
  const editUsage = useCallback((usage: Script["usage"]) => update({ usage }), [update]);
  const editMode = useCallback(
    (sourceMode: Script["sourceMode"]) => update({ sourceMode }),
    [update],
  );
  const editEnabled = useCallback((enabled: boolean) => update({ enabled }), [update]);
  const editContents = useCallback((content: string) => update({ content }), [update]);
  const { refetch } = list;
  const reload = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const open = useCallback(
    (id: string) =>
      act(async () => {
        accept(await request("read", { scriptId: id }));
        setSaved("");
      }),
    [act, accept, request],
  );
  function button(label: string, onPress: () => void, disabled = false, primary = false) {
    return (
      <Button
        colors={colors}
        compact={compact}
        label={tr(label)}
        onPress={onPress}
        disabled={busy || disabled}
        primary={primary}
      />
    );
  }
  function step(offset: number) {
    act(async () => {
      const next = [...order];
      [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
      await request("reorder", { scriptIds: next });
      await list.refetch();
    });
  }
  const begin = useCallback(() => {
    setScript(fresh);
    setParams(undefined);
    setFileHash("");
    setSaved("");
  }, []);
  const newScriptAction = useCallback(
    () => (
      <Button
        colors={colors}
        compact={compact}
        label={tr("New script")}
        disabled={busy}
        onPress={begin}
      />
    ),
    [colors, compact, tr, busy, begin],
  );
  const importPath = useCallback(
    (path: string) => {
      setFileHash("");
      update({ path });
    },
    [update],
  );
  const removeScript = useCallback(async () => {
    await request("delete", { scriptId: script.id });
    begin();
    await reload();
  }, [request, script.id, begin, reload]);
  function save() {
    act(async () => {
      const { id, ...values } = script;
      const lookup = id ? { scriptId: id } : {};
      accept(await request("save", { ...values, ...lookup }));
      await list.refetch();
    });
  }

  return (
    <>
      <View style={split}>
        <View style={side}>
          <Section colors={colors} label={tr("Scripts")} actions={newScriptAction}>
            <Card colors={colors}>
              {list.isPending && <Loading />}
              {list.error && (
                <Notice colors={colors} error>
                  {list.error.message}
                </Notice>
              )}
              {list.data?.length === 0 && (
                <Copy colors={colors} quiet>
                  {tr("No saved scripts.")}
                </Copy>
              )}
              {rows.map((item) => (
                <ScriptChoice
                  key={text(item.id)}
                  colors={colors}
                  id={text(item.id)}
                  title={text(item.name)}
                  detail={tr(text(item.stage))}
                  selected={script.id === item.id}
                  open={open}
                />
              ))}
              {button(
                "Import script",
                () =>
                  act(async () => {
                    const imported = await chooseTextScript();
                    if (!imported) return;
                    const kind =
                      kinds.find((value) => imported.name.toLowerCase().endsWith("." + value)) ??
                      "tcl";
                    setScript({
                      ...fresh,
                      name: imported.name,
                      content: imported.content,
                      stage: kind === "sdc" ? "constraints" : "custom",
                      kind,
                    });
                  }),
                typeof globalThis.document === "undefined",
              )}
            </Card>
          </Section>
        </View>
        <View style={body}>
          <Section colors={colors} label={tr("Script editor")}>
            <Card colors={colors}>
              <Field
                colors={colors}
                label={tr("Script name")}
                value={script.name}
                onChange={editName}
              />
              <SettingsSelect
                label={tr("Script stage")}
                value={script.stage}
                options={controls.stages}
                onValueChange={editStage}
              />
              <SettingsSelect
                label={tr("Script format")}
                value={script.kind}
                options={kindOptions}
                onValueChange={editKind}
              />
              <SettingsSelect<Script["usage"]>
                label={tr("Script usage")}
                value={script.usage}
                options={controls.usage}
                onValueChange={editUsage}
              />
              <SettingsSelect<Script["sourceMode"]>
                label={tr("Script source")}
                value={script.sourceMode}
                options={controls.modes}
                onValueChange={editMode}
              />
              <SettingsSwitch
                label={tr("Include in generation")}
                value={script.enabled}
                onValueChange={editEnabled}
              />
              {script.sourceMode === "file" && (
                <PathField
                  colors={colors}
                  compact={compact}
                  directory={false}
                  label={tr("Registered script path")}
                  value={script.path}
                  base={root}
                  change={importPath}
                />
              )}
              <Field
                colors={colors}
                label={tr("Script content")}
                value={script.content}
                onChange={editContents}
                multiline
                code
              />
              <View style={rail}>
                {button(
                  "Save script",
                  save,
                  !script.name.trim() || (script.sourceMode === "file" && !script.path.trim()),
                  true,
                )}
                {button(
                  "Download script",
                  () => act(() => downloadText(script.name, script.content)),
                  !script.content,
                )}
                {button("Move up", () => step(-1), index <= 0)}
                {button("Move down", () => step(1), index < 0 || index >= order.length - 1)}
              </View>
              {script.sourceMode === "file" && (
                <View style={rail}>
                  {button(
                    "Read registered file",
                    () =>
                      act(async () => {
                        const result = object.parse(
                          await request("file_read", { path: script.path }),
                        );
                        update({ content: text(result.content) });
                        setFileHash(text(result.sha256));
                      }),
                    !script.path.trim(),
                  )}
                  {button(
                    "Write registered file",
                    () =>
                      act(async () => {
                        const result = object.parse(
                          await request("file_save", {
                            path: script.path,
                            expectedHash: fileHash,
                            content: script.content,
                          }),
                        );
                        setFileHash(text(result.sha256));
                        setSaved(tr("Script file saved."));
                      }),
                    !fileHash || !script.id,
                  )}
                </View>
              )}
              <View style={rail}>
                {button(
                  "Extract parameters",
                  () =>
                    act(async () => {
                      const result = object.parse(
                        await request("extract", { content: script.content }),
                      );
                      const values = Object.fromEntries(
                        entries(result.parameters).map((item) => [
                          text(item.name),
                          text(item.value),
                        ]),
                      );
                      setParams(values);
                    }),
                  script.kind === "sh" || !script.content,
                )}
                {Boolean(script.id) && <RemoveButton {...props} remove={removeScript} />}
              </View>
              {params !== undefined && (
                <>
                  {Object.keys(params).length === 0 && (
                    <Copy colors={colors} quiet>
                      {tr("No editable literal parameters found.")}
                    </Copy>
                  )}
                  {Object.entries(params).map(([name, value]) => (
                    <Field
                      key={name}
                      colors={colors}
                      compact={compact}
                      label={name}
                      value={value}
                      onChange={(next) => setParams({ ...params, [name]: next })}
                      code
                    />
                  ))}
                  {button(
                    "Apply parameters",
                    () =>
                      act(async () => {
                        accept(
                          await request("apply_parameters", {
                            scriptId: script.id,
                            values: params,
                            content: script.content,
                          }),
                        );
                        await list.refetch();
                      }),
                    !script.id || script.sourceMode === "file" || !Object.keys(params).length,
                  )}
                </>
              )}
              {Boolean(saved) && <Notice colors={colors}>{saved}</Notice>}
            </Card>
          </Section>
        </View>
      </View>
      <Utilities {...props} reload={reload} onScript={accept} />
    </>
  );
}

function ScriptChoice({
  colors,
  id,
  title,
  detail,
  selected,
  open,
}: {
  colors: SharedProps["colors"];
  id: string;
  title: string;
  detail: string;
  selected: boolean;
  open(id: string): void;
}) {
  const onPress = useCallback(() => open(id), [open, id]);
  return (
    <Item colors={colors} title={title} detail={detail} selected={selected} onPress={onPress} />
  );
}

function RemoveButton({
  colors,
  compact,
  busy,
  tr,
  act,
  remove,
}: ScriptsProps & { remove(): Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const close = useCallback(() => setConfirm(false), []);
  const proceed = useCallback(() => {
    if (!confirm) {
      setConfirm(true);
      return;
    }
    act(async () => {
      await remove();
      setConfirm(false);
    });
  }, [confirm, act, remove]);
  return (
    <>
      <Button
        colors={colors}
        compact={compact}
        label={tr(confirm ? "Confirm script removal" : "Delete script")}
        disabled={busy}
        onPress={proceed}
      />
      {confirm && <Button colors={colors} compact={compact} label={tr("Close")} onPress={close} />}
    </>
  );
}

function Utilities({
  colors,
  compact,
  workspaceId,
  projectId,
  directory,
  tr,
  act,
  busy,
  reload,
  onScript,
}: ScriptsProps & { reload(): Promise<void>; onScript(value: unknown): void }) {
  const call = useRpc(edaScripts);
  const [stage, setStage] = useState<string>("constraints");
  const [output, setOutput] = useState("");
  const [content, setContent] = useState("");
  const [exported, setExported] = useState("");
  const [notice, setNotice] = useState("");
  const options = useMemo(() => builtInStages.map((value) => ({ value, label: tr(value) })), [tr]);
  function button(label: string, operation: () => Promise<unknown>) {
    return (
      <UtilityButton
        colors={colors}
        compact={compact}
        label={tr(label)}
        disabled={busy}
        act={act}
        operation={operation}
      />
    );
  }
  async function generate(save: boolean) {
    const result = object.parse(
      await call({ workspaceId, projectId, action: "generate", args: { stage, save } }),
    );
    setContent(text(object.safeParse(result.generated).data?.content));
    setNotice(text(result.message));
    if (save) {
      onScript(result);
      await reload();
    }
  }

  return (
    <Section colors={colors} label={tr("Generate, synchronize and export")}>
      <Card colors={colors}>
        <SettingsSelect
          label={tr("Script stage")}
          value={stage}
          options={options}
          onValueChange={setStage}
        />
        <View style={rail}>
          {button("Preview script", () => generate(false))}
          {button("Generate and save script", () => generate(true))}
          {button("Synchronize timing", async () => {
            const result = await call({ workspaceId, projectId, action: "sync_timing" });
            setNotice(text(object.parse(result).message));
            onScript(result);
            await reload();
          })}
          {button("Preview extension wrapper", async () => {
            const result = object.parse(await call({ workspaceId, projectId, action: "wrapper" }));
            setContent(text(result.content));
          })}
        </View>
        {Boolean(notice) && <Notice colors={colors}>{notice}</Notice>}
        {Boolean(content) && <Code colors={colors}>{content}</Code>}
        <PathField
          colors={colors}
          compact={compact}
          label={tr("Export directory (optional)")}
          value={output}
          base={directory}
          change={setOutput}
        />
        <View style={rail}>
          {button("Export enabled scripts", async () => {
            const result = object.parse(
              await call({
                workspaceId,
                projectId,
                action: "export",
                args: output.trim() ? { directory: output.trim() } : {},
              }),
            );
            setExported(text(result.directory));
          })}
          <PathActions colors={colors} compact={compact} value={exported} />
        </View>
        {Boolean(exported) && (
          <Copy colors={colors} quiet>
            {exported}
          </Copy>
        )}
      </Card>
    </Section>
  );
}

function UtilityButton({
  colors,
  compact,
  label,
  disabled,
  act,
  operation,
}: Pick<SharedProps, "colors" | "compact" | "act"> & {
  label: string;
  disabled: boolean;
  operation(): Promise<unknown>;
}) {
  const run = useCallback(() => act(operation), [act, operation]);
  return (
    <Button colors={colors} compact={compact} label={label} disabled={disabled} onPress={run} />
  );
}

function chooseTextScript() {
  const document = globalThis.document;
  return new Promise<{ name: string; content: string } | null>((resolve, reject) => {
    if (!document) return resolve(null);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".tcl,.sdc,.do,.sh,.txt";
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.addEventListener(
      "change",
      () => {
        const file = input.files?.[0];
        if (!file) return resolve(null);
        if (file.size > 4 * 1024 * 1024) return reject(new Error("The file is larger than 4 MiB."));
        void file.text().then((content) => resolve({ name: file.name, content }), reject);
      },
      { once: true },
    );
    input.click();
  });
}
