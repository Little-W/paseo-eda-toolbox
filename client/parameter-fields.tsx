import {
  Children,
  cloneElement,
  isValidElement,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Switch, View } from "react-native";
import {
  activeSdcName,
  initialValue,
  readValue,
  rowSchema,
  sdcNames,
  tessentFieldDefaults,
  type JsonValue,
  type ParameterSchema,
} from "../shared/flow-form";
import type { SharedProps } from "./model";
import { labelForParameter } from "./parameter-labels";
import { SlideIn } from "./motion";
import { PathField } from "./paths";
import { ContextPicker } from "./context-picker";
import { Button, Card, Copy, Field, FormCaption, formControlHeight, rail } from "./ui";

type Environment = Pick<SharedProps, "colors" | "compact" | "tr"> & {
  root: string;
  rtlRoot: string;
  document?: JsonValue;
};
interface ParameterProps {
  env: Environment;
  path: string;
  schema: ParameterSchema;
  value?: JsonValue;
  update(value: JsonValue | undefined): void;
  optional?: boolean;
  title?: string;
  alignCaption?: boolean;
}

const grid = { gap: 14, minWidth: 0 } as const;
const gridRow = { flexDirection: "row", alignItems: "flex-start", gap: 14 } as const;
const cell = { flex: 1, minWidth: 0 } as const;
const stack = { gap: 12 } as const;
const fieldStack = { gap: 5, minWidth: 0 } as const;
const multilineFields = new Set(["custom_protocol_tcl", "approved_sdc"]);

const tupleColumns: Record<string, string[]> = {
  core_size: [
    "Core width (µm)",
    "Core height (µm)",
    "Left margin (µm)",
    "Bottom margin (µm)",
    "Right margin (µm)",
    "Top margin (µm)",
  ],
  timing: ["Rising edge (ns)", "Falling edge (ns)"],
  scan_clock_timing: ["Rising edge (ns)", "Falling edge (ns)"],
};

const examples: Record<string, string> = {
  "design.top": "chip_top",
  "design.clock": "clk",
  "toolbox.scan.reset": "rst_n",
  "toolbox.scan.scan_enable": "scan_en",
  "toolbox.scan.test_mode": "test_mode",
  "toolbox.scan.ports.input": "scan_in",
  "toolbox.scan.ports.output": "scan_out",
  "toolbox.timing.clocks.name": "sys_clk",
  "toolbox.timing.clocks.source": "clk",
  "toolbox.timing.clocks.period": "10",
  "toolbox.timing.generated_clocks.target": "u_div/clk_out",
  "toolbox.timing.generated_clocks.source": "u_div/clk_in",
  "toolbox.timing.io_delays.ports": "data_in",
  "toolbox.timing.io_delays.clock": "sys_clk",
  "toolbox.timing.io_delays.min": "0.2",
  "toolbox.timing.io_delays.max": "0.5",
  "toolbox.timing.case_analysis.signal": "test_mode",
  "toolbox.timing.path_constraints.id": "ASYNC-RESET",
  "toolbox.timing.path_constraints.from": "rst_n",
  "toolbox.timing.path_constraints.reason": "Asynchronous reset input",
  "toolbox.timing.timing_exceptions.id": "RESET-CDC",
  "toolbox.timing.timing_exceptions.approved_sdc": "set_false_path -from [get_ports rst_n]",
  "toolbox.generation.custom_protocol_tcl":
    "set_dft_signal -view spec -type TestMode -active_state 1 -port [get_ports test_mode]\ncreate_test_protocol",
  "toolbox.synthesis.rtl_parameters.name": "DATA_WIDTH",
  "toolbox.synthesis.rtl_parameters.value": "32",
  "toolbox.backend.mmmc_config.library_sets.name": "typical_libs",
  "toolbox.backend.mmmc_config.rc_corners.name": "typical_rc",
  "toolbox.backend.mmmc_config.delay_corners.name": "typical",
  "toolbox.backend.mmmc_config.constraint_modes.name": "functional",
  "toolbox.backend.mmmc_config.analysis_views.name": "functional_typical",
};
const formatExamples: Record<string, string> = {
  "toolbox.timing.clocks":
    "Add the clock name, its source port and the period in ns. Example: sys_clk, clk, 10.",
  "toolbox.timing.io_delays": "Example: Input, data_in, sys_clk, minimum 0.2 ns, maximum 0.5 ns.",
  "toolbox.timing.case_analysis":
    "Example: set test_mode to 0 in the functional mode. Use the exact RTL port name.",
  "toolbox.timing.path_constraints":
    "Example: ASYNC-RESET, false_path, From rst_n. Set a reason and leave it pending until reviewed.",
  "toolbox.timing.timing_exceptions":
    "Enter complete SDC commands, one per line. Example: set_false_path -from [get_ports rst_n].",
  "toolbox.generation.custom_protocol_tcl":
    "Enter the Tcl that defines and creates the test protocol. The example uses a test mode port named test_mode.",
  "toolbox.scan.ports":
    "Add one pair per scan chain. Example: scan_in and scan_out. With existing ports, also enter the scan enable port.",
  "toolbox.tessent.advanced.config.subblock_list":
    "Example: u_core is an instance of module core, whose TSDB is at tsdb/core. Enter: core, tsdb/core, gate_scan, gate.",
  "toolbox.tessent.advanced.mbist.clock_define":
    "Example: u_mem/clk, 10ns, mem_clk. Use the design clock node and include a time unit.",
  "toolbox.tessent.advanced.mbist.tap_ports":
    "Add one role and port per entry. Example: tck, jtag_tck.",
  "toolbox.tessent.advanced.occ.clock_intercepts":
    "Example: u_occ, u_pll/clk_out. The second value is the actual source node intercepted by the OCC.",
  "toolbox.backend.mmmc_config.delay_corners":
    "Example: typical uses the typical_libs library set and the typical_rc RC corner.",
  "toolbox.backend.mmmc_config.analysis_views":
    "Example: functional_typical combines the functional constraint mode and the typical delay corner.",
};

function fieldHelp(path: string, schema: ParameterSchema, tr: SharedProps["tr"]) {
  const help = formatExamples[path] ?? schema.description;
  return help ? tr(help) : "";
}

const files = new Set([
  "source_files",
  "filelist",
  "constraint_file",
  "targetLibraries",
  "link_libraries",
  "libs",
  "cell_models",
  "script",
  "insertion_script",
  "simulation_script",
  "pnr",
  "verification",
  "netlist",
  "tech_lef",
  "cell_lefs",
  "mmmc_file",
  "floorplan_def",
  "scan_def",
  "pin_assignment_file",
  "global_connect_file",
  "streamout_map",
  "model_file",
  "sdc_files",
  "cellLibrary",
  "cellLibraries",
  "functionalSdc",
  "dcSetup",
  "overlay",
  "pre_dft_tsdb",
  "def",
  "mem_lvlib",
  "mem_v",
  "scan_ip_v",
  "verilog_models",
  "mem_tcd_scan",
  "mem_std_celllib",
  "mem_std_v",
  "scan_sdc",
  "func_sdc",
  "design_netlist",
  "input_netlist",
  "mapped_netlist",
  "dc_launcher_mbist",
  "dc_launcher_edt",
  "dc_merged_mbist",
  "dc_merged_edt",
  "TEV_TEST_SETUP_SCRIPT_PDL",
  "TEV_ATPG_SETUP_SCRIPT_PDL",
]);
const directories = new Set([
  "include_directories",
  "search_paths",
  "tsdb_dir",
  "output_dir",
  "report_dir",
  "synthesis_outdir",
]);

function last(path: string) {
  return path.split(".").at(-1) ?? "";
}

function optionTitle(value: JsonValue, tr: SharedProps["tr"]) {
  if (value === false) return tr("Off");
  if (value === true) return tr("On");
  return tr(String(value));
}

function valueText(value: JsonValue | undefined) {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function namedChoices(schema: ParameterSchema): JsonValue[] | undefined {
  const variants = schema.anyOf ?? schema.oneOf;
  if (schema.enum) return schema.enum;
  if (schema.type === "boolean") return [true, false];
  const defined = variants?.filter((variant) => variant.type !== "null");
  if (defined?.length && defined.every((variant) => variant.const !== undefined)) {
    return defined.map((variant) => variant.const!);
  }
}

function references(env: Environment, path: string) {
  const lists: Record<string, string> = {
    "delay_corners.library_set": "library_sets",
    "delay_corners.rc_corner": "rc_corners",
    "analysis_views.constraint_mode": "constraint_modes",
    "analysis_views.delay_corner": "delay_corners",
    setup_views: "analysis_views",
    hold_views: "analysis_views",
  };
  const suffix = path.split("mmmc_config.")[1];
  if (!suffix || !lists[suffix]) return undefined;
  const rows = readValue(env.document, ["toolbox", "backend", "mmmc_config", lists[suffix]]);
  if (!Array.isArray(rows)) return undefined;
  return [
    ...new Set(
      rows
        .map((entry) => readValue(entry, ["name"]))
        .filter((name): name is string => typeof name === "string" && !!name.trim()),
    ),
  ];
}

function indexTitle(value: JsonValue) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  for (const name of ["name", "id", "port", "instance", "input", "signal", "source", "clock"]) {
    if (typeof value[name] === "string" && value[name]) return value[name];
  }
  return "";
}

function controlFrame(colors: Environment["colors"], compact: boolean) {
  return {
    ...rail,
    flexWrap: "nowrap",
    justifyContent: "space-between",
    minHeight: formControlHeight(compact),
    paddingHorizontal: 10,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface0,
  } as const;
}

function fullWidth(field: ReactNode) {
  if (!isValidElement<ParameterProps>(field) || field.type !== ParameterField) return true;
  const shape = rowSchema(field.props.schema);
  return (
    shape.type === "array" || shape.type === "object" || multilineFields.has(last(field.props.path))
  );
}

export function ParameterGrid({ children, compact }: { children: ReactNode; compact?: boolean }) {
  const [availableWidth, setAvailableWidth] = useState<number>();
  const twoColumns = !compact && (availableWidth === undefined || availableWidth >= 510);
  const rows: { wide: boolean; fields: ReactNode[] }[] = [];
  for (const field of Children.toArray(children)) {
    const wide = !twoColumns || fullWidth(field);
    const prior = rows.at(-1);
    if (!wide && prior && !prior.wide && prior.fields.length === 1) prior.fields.push(field);
    else rows.push({ wide, fields: [field] });
  }
  return (
    <View
      style={grid}
      onLayout={(event) => setAvailableWidth(Math.floor(event.nativeEvent.layout.width))}
    >
      {rows.map(({ wide, fields }) => {
        const first = fields[0] as ReactElement;
        return wide ? (
          <View key={first.key}>{first}</View>
        ) : (
          <View key={first.key} style={gridRow}>
            {fields.map((field) => {
              const input = field as ReactElement<ParameterProps>;
              return (
                <View key={input.key} style={cell}>
                  {cloneElement(input, { alignCaption: true })}
                </View>
              );
            })}
            {fields.length === 1 && <View style={cell} />}
          </View>
        );
      })}
    </View>
  );
}

function SdcNameField({ env, path, value, update, alignCaption }: ParameterProps) {
  const { colors, compact, tr, document } = env;
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const mode = path.endsWith("mode");
  const kind = mode ? "mode" : "stage";
  const label = tr(mode ? "SDC constraint mode" : "SDC constraint stage");
  const current = typeof value === "string" ? value : activeSdcName(document, kind);
  const options = sdcNames(document, kind).map((option) => ({
    value: JSON.stringify(option),
    label: option || tr("Empty name"),
  }));
  return (
    <View style={fieldStack}>
      <ContextPicker
        colors={colors}
        compact={compact}
        formControl
        alignCaption={alignCaption}
        label={label}
        value={JSON.stringify(current)}
        options={[...options, { value: "custom", label: tr("Add a name") }]}
        onChange={(next) => {
          setAdding(next === "custom");
          setName("");
          if (next !== "custom") update(JSON.parse(next));
        }}
      />
      {adding && (
        <>
          <Field
            colors={colors}
            compact={compact}
            label={tr("New name")}
            value={name}
            onChange={setName}
            placeholder={mode ? "scan_shift" : "post_scan"}
          />
          <View style={rail}>
            <Button
              colors={colors}
              compact={compact}
              disabled={!name.trim()}
              label={tr("Use this name")}
              onPress={() => {
                update(name.trim());
                setAdding(false);
              }}
            />
            <Button
              colors={colors}
              compact={compact}
              label={tr("Cancel")}
              onPress={() => setAdding(false)}
            />
          </View>
        </>
      )}
      <Copy colors={colors} quiet>
        {tr(
          mode
            ? "Matches the mode on port constants, path constraints and timing exceptions. Use the exact stored name."
            : "Matches the stage on approved path constraints and timing exceptions. Use the exact stored name.",
        )}
      </Copy>
    </View>
  );
}

export function ParameterField(props: ParameterProps) {
  const { env, path, schema, value, update, optional, alignCaption } = props;
  const { colors, compact, tr } = env;
  const key = last(path);
  const label = props.title ?? tr(labelForParameter(key));
  const field = rowSchema(schema);
  const hasNull = schema.anyOf?.some((variant) => variant.type === "null") === true;
  const available = references(env, path);
  const choices =
    namedChoices(schema) ??
    namedChoices(field) ??
    (available?.length
      ? [...new Set([...(typeof value === "string" && value ? [value] : []), ...available])]
      : undefined);
  const fallback = schema.default ?? tessentFieldDefaults.get(path);
  const help = fieldHelp(path, schema, tr);
  const placeholder =
    examples[path] ??
    (fallback === undefined || fallback === null || fallback === "" ? undefined : String(fallback));
  if (path === "toolbox.timing.active_mode" || path === "toolbox.timing.active_stage") {
    return <SdcNameField {...props} />;
  }
  if (field.type === "object") {
    return (
      <View style={fieldStack}>
        <Card colors={colors}>
          <Copy colors={colors} strong>
            {label}
          </Copy>
          <ObjectFields {...props} schema={field} />
        </Card>
      </View>
    );
  }
  if (field.type === "array") {
    return (
      <View style={fieldStack}>
        {field.prefixItems?.length ? (
          <TupleFields
            {...props}
            field={field}
            label={label}
            canClear={
              hasNull ||
              optional ||
              schema.anyOf?.some(
                (variant) =>
                  variant.prefixItems?.length === 0 ||
                  variant.maxItems === 0 ||
                  variant.items === false,
              )
            }
          />
        ) : (
          <ArrayFields {...props} field={field} label={label} />
        )}
      </View>
    );
  }
  let control: React.ReactNode;
  if (field.const !== undefined && !choices) {
    control = (
      <View style={fieldStack}>
        <FormCaption colors={colors} label={label} align={alignCaption} />
        <View style={controlFrame(colors, compact)}>
          <Copy colors={colors}>{optionTitle(field.const, tr)}</Copy>
        </View>
      </View>
    );
  } else if (field.type === "boolean" && !optional && !hasNull) {
    control = (
      <View style={fieldStack}>
        <FormCaption colors={colors} label={label} align={alignCaption} />
        <View style={controlFrame(colors, compact)}>
          <Copy colors={colors} quiet>
            {tr(value === true ? "On" : "Off")}
          </Copy>
          <Switch
            accessibilityLabel={label}
            value={value === true}
            onValueChange={update}
            trackColor={{ false: colors.border, true: colors.accent }}
          />
        </View>
      </View>
    );
  } else if (choices) {
    control = (
      <ContextPicker
        colors={colors}
        compact={compact}
        formControl
        alignCaption={alignCaption}
        label={label}
        value={value === undefined || value === null ? "" : JSON.stringify(value)}
        options={[
          ...(optional || hasNull
            ? [{ value: "", label: tr(hasNull ? "Use tool setting" : "Use default") }]
            : []),
          ...choices.map((choice) => ({
            value: JSON.stringify(choice),
            label: optionTitle(choice, tr),
          })),
        ]}
        onChange={(next) => {
          if (next === "") update(hasNull ? null : undefined);
          else update(choices.find((choice) => JSON.stringify(choice) === next));
        }}
      />
    );
  } else if (
    field.type === "string" &&
    (files.has(key) || directories.has(key) || key.startsWith("commands_"))
  ) {
    const rtl = ["source_files", "filelist", "include_directories"].includes(key);
    control = (
      <PathField
        colors={colors}
        compact={compact}
        alignCaption={alignCaption}
        label={label}
        value={valueText(value)}
        change={(next) => update(optional && !next ? undefined : next)}
        base={rtl ? env.rtlRoot : env.root}
        directory={directories.has(key)}
        relative={rtl}
      />
    );
  } else {
    const multiline = multilineFields.has(key);
    const numeric = field.type === "number" || field.type === "integer";
    const change = (next: string) => {
      if (!next.trim() && (hasNull || optional)) return update(hasNull ? null : undefined);
      if (
        numeric &&
        /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(next.trim()) &&
        Number.isFinite(Number(next))
      )
        return update(Number(next));
      update(next);
    };
    control = (
      <Field
        colors={colors}
        label={label}
        value={valueText(value)}
        onChange={change}
        placeholder={placeholder}
        multiline={multiline}
        code={multiline}
        numeric={numeric}
        compact={compact}
        alignCaption={alignCaption}
      />
    );
  }
  return (
    <View style={fieldStack}>
      {control}
      {help && help !== label && (
        <Copy colors={colors} quiet>
          {help}
        </Copy>
      )}
    </View>
  );
}

function ObjectFields({ env, path, schema, value, update }: ParameterProps) {
  const data = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return (
    <ParameterGrid compact={env.compact}>
      {Object.entries(schema.properties ?? {}).map(([key, field]) => (
        <ParameterField
          key={key}
          env={env}
          path={`${path}.${key}`}
          schema={field}
          value={data[key]}
          optional={!schema.required?.includes(key) && field.default === undefined}
          update={(next) => {
            const row = { ...data };
            if (next === undefined) delete row[key];
            else row[key] = next;
            update(row);
          }}
        />
      ))}
    </ParameterGrid>
  );
}

type CollectionProps = ParameterProps & { field: ParameterSchema; label: string };

function TupleFields({
  env,
  path,
  schema,
  value,
  update,
  field,
  label,
  canClear,
}: CollectionProps & { canClear?: boolean }) {
  const { colors, compact, tr } = env;
  const current = Array.isArray(value) ? value : [];
  const valid = current.length > 0;
  const clearTo =
    schema.default ?? (schema.anyOf?.some((variant) => variant.type === "null") ? null : undefined);
  const columns = tupleColumns[last(path)];
  return (
    <Card colors={colors}>
      <View style={rail}>
        <View style={{ flex: 1 }}>
          <Copy colors={colors} strong>
            {label}
          </Copy>
        </View>
        {canClear && (
          <Button
            colors={colors}
            compact={compact}
            icon={valid ? "X" : "Plus"}
            label={tr(valid ? "Use default" : "Set values")}
            onPress={() => update(valid ? clearTo : initialValue(field))}
          />
        )}
      </View>
      {(!canClear || valid) && (
        <SlideIn variant="reveal" style={stack}>
          <ParameterGrid compact={compact}>
            {field.prefixItems?.map((child, index) => (
              <ParameterField
                key={index}
                env={env}
                path={path}
                schema={child}
                value={current[index]}
                title={tr(child.description || columns?.[index] || `Value ${index + 1}`)}
                update={(next) =>
                  update(
                    (field.prefixItems ?? []).map((item, at) =>
                      at === index
                        ? (next ?? initialValue(item))
                        : (current[at] ?? initialValue(item)),
                    ),
                  )
                }
              />
            ))}
          </ParameterGrid>
        </SlideIn>
      )}
    </Card>
  );
}

function ArrayFields({ env, path, schema, value, update, field, label }: CollectionProps) {
  const { colors, compact, tr } = env;
  const help = fieldHelp(path, schema, tr);
  const [row, select] = useState<string>("");
  const [listDraft, setListDraft] = useState<string>();
  const current = Array.isArray(value) ? value : [];
  const available = references(env, path);
  const item = available?.length ? { type: "string", enum: available } : field.items || {};
  const itemShape = rowSchema(item);
  const scalarList =
    itemShape.type === "string" &&
    !itemShape.enum &&
    !files.has(last(path)) &&
    !directories.has(last(path)) &&
    !last(path).startsWith("commands_");
  if (scalarList) {
    const lines = (input: string) =>
      input
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
    const committed = current.map(valueText).join("\n");
    const raw =
      listDraft !== undefined && lines(listDraft).join("\n") === committed ? listDraft : committed;
    return (
      <View style={stack}>
        <Field
          colors={colors}
          label={label}
          value={raw}
          multiline
          compact={compact}
          placeholder={tr("One value per line")}
          onChange={(next) => {
            setListDraft(next);
            update(lines(next));
          }}
        />
        {help && (
          <Copy colors={colors} quiet>
            {help}
          </Copy>
        )}
      </View>
    );
  }

  const selected = current.length
    ? Math.min(Math.max(Number(row) || 0, 0), current.length - 1)
    : -1;
  const rows = current.map((entry, index) => ({
    value: String(index),
    label: indexTitle(entry) || `${tr("Entry")} ${index + 1}`,
  }));
  const add = () => {
    select(String(current.length));
    const value = initialValue(item);
    const entry =
      path === "targets" && value && typeof value === "object" && !Array.isArray(value)
        ? {
            ...value,
            id: `target-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          }
        : value;
    update([...current, entry]);
  };
  const remove = () => {
    update(current.filter((_, at) => at !== selected));
    select(String(Math.max(0, selected - 1)));
  };
  const move = (delta: number) => {
    const destination = selected + delta;
    const next = [...current];
    [next[destination], next[selected]] = [next[selected]!, next[destination]!];
    select(String(destination));
    update(next);
  };
  return (
    <Card colors={colors}>
      <View style={rail}>
        <View style={{ flex: 1 }}>
          <Copy colors={colors} strong>
            {label}
          </Copy>
        </View>
        <Button
          colors={colors}
          compact={compact}
          icon="Plus"
          label={tr("Add entry")}
          onPress={add}
          accessibleLabel={`${tr("Add entry")} · ${label}`}
          disabled={current.length >= (field.maxItems ?? 512)}
        />
      </View>
      {help && (
        <Copy colors={colors} quiet>
          {help}
        </Copy>
      )}
      {selected < 0 ? (
        <Copy colors={colors} quiet>
          {tr("No entries configured.")}
        </Copy>
      ) : (
        <>
          {current.length > 1 && (
            <ContextPicker
              colors={colors}
              compact={compact}
              formControl
              label={label}
              value={String(selected)}
              options={rows}
              onChange={select}
            />
          )}
          <SlideIn key={selected} variant="reveal" style={stack}>
            <ParameterGrid compact={compact}>
              {itemShape.type === "object" ? (
                <ObjectFields
                  env={env}
                  path={path}
                  schema={itemShape}
                  value={current[selected]}
                  update={(next) =>
                    update(current.map((entry, at) => (at === selected ? (next ?? {}) : entry)))
                  }
                />
              ) : (
                <ParameterField
                  env={env}
                  path={path}
                  schema={item}
                  value={current[selected]}
                  title={`${tr("Entry")} ${selected + 1}`}
                  update={(next) =>
                    update(current.map((entry, at) => (at === selected ? (next ?? "") : entry)))
                  }
                />
              )}
            </ParameterGrid>
          </SlideIn>
          <View style={rail}>
            <Button
              colors={colors}
              compact={compact}
              icon="ArrowUp"
              label={tr("Move up")}
              onPress={() => move(-1)}
              disabled={selected === 0}
            />
            <Button
              colors={colors}
              compact={compact}
              icon="ArrowDown"
              label={tr("Move down")}
              onPress={() => move(1)}
              disabled={selected === current.length - 1}
            />
            <Button
              colors={colors}
              compact={compact}
              icon="Trash2"
              label={tr("Remove entry")}
              onPress={remove}
            />
          </View>
        </>
      )}
    </Card>
  );
}
