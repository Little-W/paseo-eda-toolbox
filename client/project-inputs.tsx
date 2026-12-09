import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { object } from "../shared/eda";
import { entries, text, type RecordValue, type SharedProps } from "./model";
import { PathField } from "./paths";
import { Button, Copy, rail } from "./ui";

interface KeyPath {
  key: readonly (string | number)[];
  label: string;
  root?: "rtl";
  many?: boolean;
  directory?: boolean;
}
const paths: Record<string, readonly KeyPath[]> = {
  Project: [{ key: ["targetLibraries"], label: "Target libraries", many: true }],
  Toolbox: [
    { key: ["source_files"], label: "RTL sources", many: true, root: "rtl" },
    { key: ["filelist"], label: "RTL file list", root: "rtl" },
    {
      key: ["include_directories"],
      label: "RTL include directories",
      many: true,
      directory: true,
      root: "rtl",
    },
    { key: ["constraint_file"], label: "SDC constraints file" },
    { key: ["link_libraries"], label: "Link libraries", many: true },
    { key: ["atpg", "cell_models"], label: "ATPG cell models", many: true },
    { key: ["atpg", "script"], label: "ATPG adapter script" },
    { key: ["mbist", "insertion_script"], label: "MBIST insertion adapter" },
    { key: ["mbist", "simulation_script"], label: "MBIST simulation adapter" },
    { key: ["adapters", "pnr"], label: "Physical design adapter" },
    { key: ["adapters", "verification"], label: "Verification adapter" },
  ],
  "Physical design": [
    { key: ["netlist"], label: "Synthesized netlist" },
    { key: ["tech_lef"], label: "Technology LEF" },
    { key: ["cell_lefs"], label: "Cell and macro LEF files", many: true },
    { key: ["mmmc_file"], label: "MMMC Tcl file" },
    { key: ["floorplan_def"], label: "Floorplan DEF" },
    { key: ["scan_def"], label: "Scan DEF" },
    { key: ["floorplan_init", "pin_assignment_file"], label: "Pin assignment file" },
    { key: ["global_connect_file"], label: "Global connection script" },
    { key: ["streamout_map"], label: "Stream-out layer map" },
  ],
};
const fields = { gap: 12 } as const;
type Key = KeyPath["key"];

function read(document: unknown, key: Key): unknown {
  if (key.length === 0) return document;
  const [first, ...tail] = key;
  if (typeof first === "number" && Array.isArray(document)) return read(document[first], tail);
  if (typeof first === "string") return read(object.safeParse(document).data?.[first], tail);
  return undefined;
}

function write(document: unknown, key: Key, value: string | string[]): unknown {
  if (key.length === 0) return value;
  const [first, ...tail] = key;
  if (typeof first === "number" && Array.isArray(document))
    return document.map((entry, index) => (index === first ? write(entry, tail, value) : entry));
  if (typeof first !== "string") return document;
  const base = object.safeParse(document).data ?? {};
  return { ...base, [first]: write(base[first], tail, value) };
}

function mmmcPaths(config: RecordValue) {
  const groups = [
    { block: "library_sets", field: "libs", label: "Liberty files", many: true },
    { block: "rc_corners", field: "model_file", label: "RC model", many: false },
    { block: "constraint_modes", field: "sdc_files", label: "SDC constraints files", many: true },
  ];
  return groups.flatMap(({ block, field, label, many }) =>
    entries(config[block]).map((row, index) => ({
      key: [block, index, field],
      label: label + " · " + text(row.name),
      many,
    })),
  );
}

type Base = Pick<SharedProps, "colors" | "compact" | "tr">;
export function InputPaths({
  colors,
  compact,
  tr,
  section,
  raw,
  root,
  rtlRoot,
  change,
}: Base & {
  section: string;
  raw: string;
  root: string;
  rtlRoot: string;
  change(value: string): void;
}) {
  const [expanded, toggle] = useState(false);
  const open = useCallback(() => toggle(true), []);
  const close = useCallback(() => toggle(false), []);
  if (!expanded)
    return (
      <Button
        colors={colors}
        compact={compact}
        icon="FolderOpen"
        label={tr("Input file paths")}
        onPress={open}
      />
    );
  let current: RecordValue;
  try {
    current = object.parse(JSON.parse(raw));
  } catch {
    return (
      <Copy colors={colors} quiet>
        {tr("Complete the configuration JSON to edit paths.")}
      </Copy>
    );
  }
  const selected: readonly KeyPath[] =
    section === "MMMC" ? mmmcPaths(current) : (paths[section] ?? []);
  return (
    <View style={fields}>
      <Button
        colors={colors}
        compact={compact}
        label={tr("Hide input file paths")}
        onPress={close}
      />
      {selected.length === 0 && (
        <Copy colors={colors} quiet>
          {tr("Define MMMC groups in JSON to edit their paths here.")}
        </Copy>
      )}
      {selected.map((entry) => (
        <ProjectPath
          key={entry.key.join(".")}
          colors={colors}
          compact={compact}
          tr={tr}
          entry={entry}
          root={entry.root === "rtl" ? rtlRoot : root}
          document={current}
          change={change}
        />
      ))}
    </View>
  );
}

function ProjectPath({
  colors,
  compact,
  tr,
  entry,
  root,
  document,
  change,
}: Base & { entry: KeyPath; root: string; document: RecordValue; change(value: string): void }) {
  const { key, directory = false } = entry;
  const value = useMemo(() => read(document, key), [document, key]);
  const changePath = useCallback(
    (next: string | string[]) => change(JSON.stringify(write(document, key, next), null, 2)),
    [change, document, key],
  );
  const [heading, detail] = entry.label.split(" · ");
  const label = detail ? tr(heading!) + " · " + detail : tr(entry.label);
  const list = useMemo(() => (Array.isArray(value) ? value.map(text) : emptyPaths), [value]);
  if (entry.many)
    return (
      <PathList
        colors={colors}
        compact={compact}
        tr={tr}
        label={label}
        base={root}
        directory={directory}
        value={list}
        change={changePath}
      />
    );
  return (
    <PathField
      colors={colors}
      compact={compact}
      label={label}
      base={root}
      directory={directory}
      value={text(value)}
      change={changePath}
    />
  );
}

const emptyPaths: string[] = [];

function PathList({
  colors,
  compact,
  tr,
  label,
  base,
  directory,
  value,
  change,
}: Base & {
  label: string;
  base: string;
  directory: boolean;
  value: string[];
  change(value: string[]): void;
}) {
  // Order identifies each field so editing a path does not remount the input or move focus.
  const rows = value.map((path, slot) => ({ id: label + "-" + slot, path, slot }));
  const add = useCallback(() => change([...value, ""]), [change, value]);
  const replace = useCallback(
    (slot: number, next: string) =>
      change(value.map((previous, index) => (index === slot ? next : previous))),
    [change, value],
  );
  const remove = useCallback(
    (slot: number) => change(value.filter((_, index) => index !== slot)),
    [change, value],
  );
  return (
    <View style={fields}>
      <Copy colors={colors} strong>
        {label}
      </Copy>
      {rows.map(({ id, path, slot }) => (
        <PathRow
          key={id}
          colors={colors}
          compact={compact}
          tr={tr}
          label={label}
          base={base}
          directory={directory}
          slot={slot}
          path={path}
          replace={replace}
          remove={remove}
        />
      ))}
      <View style={rail}>
        <Button
          colors={colors}
          compact={compact}
          label={tr("Add path")}
          icon="Plus"
          onPress={add}
        />
      </View>
    </View>
  );
}

function PathRow({
  colors,
  compact,
  tr,
  label,
  base,
  directory,
  slot,
  path,
  replace,
  remove,
}: Base & {
  label: string;
  base: string;
  directory: boolean;
  slot: number;
  path: string;
  replace(slot: number, value: string): void;
  remove(slot: number): void;
}) {
  const change = useCallback((next: string) => replace(slot, next), [replace, slot]);
  const clear = useCallback(() => remove(slot), [remove, slot]);
  return (
    <View style={fields}>
      <PathField
        colors={colors}
        compact={compact}
        label={label + " " + String(slot + 1)}
        base={base}
        directory={directory}
        value={path}
        change={change}
      />
      <Button colors={colors} compact={compact} label={tr("Remove path")} onPress={clear} />
    </View>
  );
}
